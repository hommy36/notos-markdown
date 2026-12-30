//! Kimi Code adapter over its Agent Client Protocol server (`kimi acp`).
//!
//! One `kimi acp` process handles a turn: initialize → session/new | session/load → optional
//! set_config_option (model/thinking) → set_mode (default/plan/auto/yolo) → session/prompt.
//! `session/update` notifications stream reasoning/text deltas, tool calls and plan updates, while
//! `session/request_permission` server requests become UI permission cards (tool approvals and
//! ExitPlanMode plan previews). UI decisions travel back through `CliResponse` and are translated
//! to the matching ACP option ids.

use super::{augment_prompt, kill_process_tree, CliResponse, CliTurnRequest, Emitter, TurnCtx};
use crate::ai::types::*;
use crate::ai::opencode::{AgentEvent, TurnOutcome};
use crate::ai::util::{now_ms, truncate_chars};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::process::ChildStdin;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;

pub(super) fn kimi_usage(v: &Value) -> TokenUsage {
    let g = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    TokenUsage {
        input: g("inputOther"),
        output: g("output"),
        reasoning: 0,
        cache_read: g("inputCacheRead"),
        cache_write: g("inputCacheCreation"),
    }
}

#[allow(dead_code)]
pub(super) fn kimi_usage_flex(v: &Value) -> TokenUsage {
    let u = kimi_usage(v);
    if u.total() > 0 {
        return u;
    }
    let g = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let cached = v.pointer("/prompt_tokens_details/cached_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
    let reasoning = v.pointer("/completion_tokens_details/reasoning_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
    TokenUsage {
        input: g("prompt_tokens").saturating_sub(cached),
        output: g("completion_tokens").saturating_sub(reasoning),
        reasoning,
        cache_read: cached,
        cache_write: 0,
    }
}

/// Extract the last reasoning-step usage recorded in Kimi's wire log at/after `since_ms`.
fn latest_step_usage(text: &str, since_ms: i64) -> Option<TokenUsage> {
    let mut out: Option<TokenUsage> = None;
    for line in text.lines() {
        if !line.contains("\"step.end\"") || !line.contains("\"usage\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let time = v.get("time").and_then(|x| x.as_i64()).unwrap_or(0);
        if time < since_ms {
            continue;
        }
        let Some(ev) = v.get("event") else { continue };
        if ev.get("type").and_then(|x| x.as_str()) != Some("step.end") {
            continue;
        }
        if let Some(u) = ev.get("usage") {
            let parsed = kimi_usage(u);
            if parsed.total() > 0 {
                out = Some(parsed);
            }
        }
    }
    out
}

struct KimiState {
    messages: Vec<ChatMessage>,
    tool_loc: HashMap<String, (usize, usize)>,
    msg_seq: usize,
    session_id: Option<String>,
    model: Option<String>,
    cwd: String,
    title: String,
    is_new: bool,
    bound: bool,
    /// Index of the assistant message currently receiving text/tool parts.
    cur_msg: Option<usize>,
}

enum AcpEvt {
    Line(Value),
    Resp(CliResponse),
    Eof,
}

/// A pending ACP question bridge, either a form-mode `elicitation/create` request or the
/// permission fallback (`AskUserQuestion` delivered through `session/request_permission`).
struct FormPending {
    jsonrpc_id: Value,
    elicitation: bool,
    fields: Vec<FormFieldDef>,
    /// Fallback only: `(optionId, label)` pairs for the first question (`q0_opt_N`).
    options: Vec<(String, String)>,
}

struct AcpSession {
    em: Emitter,
    st: KimiState,
    sin: Option<ChildStdin>,
    next_id: i64,
    pending_perms: Vec<PermissionRequest>,
    /// UI permission id → (JSON-RPC request id, ACP option list).
    perm_map: HashMap<String, (Value, Vec<Value>)>,
    pending_forms: Vec<FormRequest>,
    /// UI form id → pending ACP question bridge.
    form_map: HashMap<String, FormPending>,
}

fn acp_write(s: &mut AcpSession, v: &Value) -> bool {
    let Some(sin) = s.sin.as_mut() else { return false };
    let mut line = serde_json::to_string(v).unwrap_or_default();
    line.push('\n');
    sin.write_all(line.as_bytes()).is_ok() && sin.flush().is_ok()
}

fn next_id(s: &mut AcpSession) -> i64 {
    s.next_id += 1;
    s.next_id
}

fn acp_content_text(content: Option<&Value>) -> String {
    let Some(arr) = content.and_then(|c| c.as_array()) else {
        return content.and_then(|c| c.get("text")).and_then(|t| t.as_str()).unwrap_or("").to_string();
    };
    let mut parts: Vec<String> = Vec::new();
    for item in arr {
        let text = if item.get("type").and_then(|x| x.as_str()) == Some("content") {
            item.get("content")
                .and_then(|c| c.get("text"))
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .to_string()
        } else if let Some(t) = item.get("text").and_then(|t| t.as_str()) {
            t.to_string()
        } else if let Some(t) = item.get("content").and_then(|c| c.get("text")).and_then(|t| t.as_str()) {
            t.to_string()
        } else {
            String::new()
        };
        if !text.is_empty() {
            parts.push(text);
        }
    }
    parts.join("\n")
}

fn ensure_assistant(s: &mut AcpSession) -> usize {
    if let Some(i) = s.st.cur_msg {
        if i < s.st.messages.len() {
            return i;
        }
    }
    s.st.msg_seq += 1;
    let mid = format!("kimi-msg-{}-{}", now_ms(), s.st.msg_seq);
    let idx = s.st.messages.len();
    s.st.messages.push(ChatMessage {
        id: mid,
        role: Role::Assistant,
        created_at: now_ms(),
        completed_at: None,
        parts: Vec::new(),
        agent: None,
        model: s.st.model.clone(),
        provider: Some("moonshot".into()),
        tokens: None,
        cost: 0.0,
        error: None,
        finish: None,
        attachments: Vec::new(),
        changed_files: Vec::new(),
    });
    s.st.cur_msg = Some(idx);
    idx
}

fn append_part_text(msg: &mut ChatMessage, reasoning: bool, delta: &str) {
    if reasoning {
        match msg.parts.iter_mut().find_map(|p| if let Part::Reasoning { text } = p { Some(text) } else { None }) {
            Some(t) => t.push_str(delta),
            None => msg.parts.push(Part::Reasoning { text: delta.to_string() }),
        }
    } else {
        match msg.parts.iter_mut().rev().find_map(|p| if let Part::Text { text } = p { Some(text) } else { None }) {
            Some(t) => t.push_str(delta),
            None => msg.parts.push(Part::Text { text: delta.to_string() }),
        }
    }
}

fn tool_status(status: &str) -> ToolStatus {
    match status {
        "completed" => ToolStatus::Completed,
        "failed" | "error" | "cancelled" => ToolStatus::Error,
        _ => ToolStatus::Running,
    }
}

fn handle_tool_call(s: &mut AcpSession, u: &Value) {
    let id = u.get("toolCallId").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let title = u.get("title").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
    let kind = u.get("kind").and_then(|x| x.as_str()).unwrap_or("other").to_string();
    let status = u.get("status").and_then(|x| x.as_str()).unwrap_or("pending");
    let input = u.get("rawInput").cloned().filter(|v| v.is_object()).unwrap_or_else(|| json!({ "title": title, "kind": kind }));
    let idx = ensure_assistant(s);
    let msg = &mut s.st.messages[idx];
    let pi = msg.parts.len();
    msg.parts.push(Part::Tool(ToolPart {
        id: id.clone(),
        name: title.to_lowercase(),
        status: tool_status(status),
        input,
        output: String::new(),
        error: None,
        metadata: json!({ "title": title, "kind": kind }),
        created_at: Some(now_ms()),
        completed_at: if status == "completed" || status == "failed" { Some(now_ms()) } else { None },
    }));
    if !id.is_empty() {
        s.st.tool_loc.insert(id, (idx, pi));
    }
    s.em.emit(AgentEvent::Messages { key: s.em.key.clone(), messages: s.st.messages.clone() });
}

fn handle_tool_update(s: &mut AcpSession, u: &Value) {
    let id = u.get("toolCallId").and_then(|x| x.as_str()).unwrap_or("");
    let status = u.get("status").and_then(|x| x.as_str()).unwrap_or("");
    let text = acp_content_text(u.get("content"));
    let raw_input = u.get("rawInput").filter(|v| v.is_object()).cloned();
    let Some((mi, pi)) = s.st.tool_loc.get(id).copied() else { return };
    let terminal = matches!(status, "completed" | "failed" | "error" | "cancelled");
    let mut parsed_input: Option<Value> = None;
    if let Some(Part::Tool(tp)) = s.st.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
        if let Some(raw) = raw_input {
            tp.input = raw;
        }
        if terminal {
            tp.status = tool_status(status);
            if tp.status == ToolStatus::Error {
                tp.error = Some(if text.is_empty() { "工具执行失败".into() } else { text.clone() });
            }
            if !text.is_empty() {
                tp.output = text.clone();
            }
            tp.completed_at = Some(now_ms());
        } else {
            tp.status = ToolStatus::Running;
            // Streaming tool arguments arrive as cumulative JSON text; previews (e.g. terminal
            // output) may also stream as plain text.
            if !text.is_empty() {
                if let Ok(v) = serde_json::from_str::<Value>(&text) {
                    if v.is_object() {
                        parsed_input = Some(v);
                    }
                } else {
                    tp.output = text.clone();
                }
            }
        }
        if let Some(v) = parsed_input.take() {
            tp.input = v;
        }
    }
    if terminal {
        if mi < s.st.messages.len() {
            s.st.messages[mi].completed_at.get_or_insert_with(now_ms);
        }
        s.st.cur_msg = None;
        s.em.emit(AgentEvent::Messages { key: s.em.key.clone(), messages: s.st.messages.clone() });
    }
}

fn handle_update(s: &mut AcpSession, params: &Value) {
    let Some(u) = params.get("update") else { return };
    let kind = u.get("sessionUpdate").and_then(|x| x.as_str()).unwrap_or("");
    match kind {
        "agent_thought_chunk" | "agent_message_chunk" => {
            let reasoning = kind == "agent_thought_chunk";
            let text = acp_content_text(u.get("content"));
            if text.is_empty() {
                return;
            }
            let idx = ensure_assistant(s);
            let mid = s.st.messages[idx].id.clone();
            append_part_text(&mut s.st.messages[idx], reasoning, &text);
            s.em.emit(AgentEvent::Delta { key: s.em.key.clone(), message_id: mid, reasoning, delta: text });
        }
        "tool_call" => handle_tool_call(s, u),
        "tool_call_update" => handle_tool_update(s, u),
        _ => {}
    }
}

fn choose_option(options: &[Value], decision: &str) -> Option<String> {
    let opts: Vec<(String, String)> = options
        .iter()
        .map(|o| (
            o.get("optionId").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            o.get("kind").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        ))
        .collect();
    let by_kind = |kinds: &[&str]| opts.iter().find(|(_, k)| kinds.iter().any(|kk| k.eq_ignore_ascii_case(kk))).map(|(id, _)| id.clone());
    let by_id = |ids: &[&str]| opts.iter().find(|(id, _)| ids.iter().any(|ii| id.eq_ignore_ascii_case(ii))).map(|(id, _)| id.clone());
    match decision {
        "once" | "approve" => by_kind(&["allow_once"])
            .or_else(|| by_id(&["plan_approve"]))
            .or_else(|| by_kind(&["allow_always"]))
            .or_else(|| by_kind(&["allow"]))
            .or_else(|| opts.first().map(|(id, _)| id.clone())),
        "always" => by_kind(&["allow_always"])
            .or_else(|| by_kind(&["allow_once"]))
            .or_else(|| by_id(&["plan_approve"]))
            .or_else(|| opts.first().map(|(id, _)| id.clone())),
        "revise" => by_id(&["plan_revise"]),
        "reject" | "deny" => by_id(&["plan_reject_and_exit"])
            .or_else(|| by_kind(&["reject_once"]))
            .or_else(|| by_kind(&["reject_always"]))
            .or_else(|| by_kind(&["reject"])),
        _ => None,
    }
}

/// Ordered schema property keys (`q0`, `q1`, …), sorted numerically by their `qN` suffix.
fn ordered_question_keys(props: &serde_json::Map<String, Value>) -> Vec<String> {
    let mut keys: Vec<String> = props.keys().cloned().collect();
    keys.sort_by_key(|k| k.trim_start_matches('q').parse::<usize>().unwrap_or(usize::MAX));
    keys
}

/// Extract selectable option labels from a JSON-schema property (`oneOf`/`anyOf`/`enum`).
fn schema_options(prop: &Value) -> Vec<String> {
    let list = prop
        .get("oneOf")
        .or_else(|| prop.get("anyOf"))
        .or_else(|| prop.get("items").and_then(|it| it.get("oneOf")))
        .or_else(|| prop.get("items").and_then(|it| it.get("anyOf")));
    let mut out: Vec<String> = Vec::new();
    if let Some(arr) = list.and_then(|x| x.as_array()) {
        for opt in arr {
            let val = opt
                .get("const")
                .and_then(|x| x.as_str())
                .or_else(|| opt.get("enum").and_then(|e| e.as_array()).and_then(|a| a.first()).and_then(|x| x.as_str()))
                .or_else(|| opt.get("title").and_then(|x| x.as_str()));
            if let Some(v) = val.map(str::trim).filter(|s| !s.is_empty()) {
                if !out.iter().any(|x| x == v) {
                    out.push(v.to_string());
                }
            }
        }
    }
    if out.is_empty() {
        if let Some(arr) = prop.get("enum").and_then(|x| x.as_array()) {
            for v in arr {
                if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if !out.iter().any(|x| x == s) {
                        out.push(s.to_string());
                    }
                }
            }
        }
    }
    out
}

/// Convert an ACP `elicitation/create` form payload (Kimi `questionRequestToElicitationParams`)
/// into the unified question form. Field names stay `q0`, `q1`, … so answers can be forwarded as
/// the elicitation `content` object unchanged.
fn elicitation_form(params: &Value) -> Option<(String, Vec<FormFieldDef>)> {
    let schema = params.get("requestedSchema")?;
    let props = schema.get("properties")?.as_object()?;
    let keys = ordered_question_keys(props);
    if keys.is_empty() {
        return None;
    }
    let msg = params.get("message").and_then(|x| x.as_str()).unwrap_or("");
    let lines: Vec<&str> = msg.split('\n').collect();
    let aligned = lines.len() == keys.len();
    let mut fields = Vec::new();
    for (i, key) in keys.iter().enumerate() {
        let prop = props.get(key).cloned().unwrap_or(Value::Null);
        let title = prop.get("title").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let desc = prop.get("description").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let line = if aligned { lines.get(i).copied().unwrap_or("").trim() } else { "" };
        let label = if line.is_empty() {
            if title.is_empty() { key.clone() } else { title.clone() }
        } else {
            line.to_string()
        };
        let description = desc;
        let multiple = prop.get("type").and_then(|x| x.as_str()) == Some("array");
        let options = schema_options(&prop);
        let kind = if multiple { "multiselect" } else if options.is_empty() { "text" } else { "select" };
        fields.push(FormFieldDef {
            name: key.clone(),
            label,
            kind: kind.into(),
            options,
            multiple,
            required: true,
            description,
        });
    }
    // Prefer Kimi's short question header (schema `title`) as the card title when it differs
    // from the question text, so the header and the field label don't repeat each other.
    let first_key = &keys[0];
    let first_prop = props.get(first_key).cloned().unwrap_or(Value::Null);
    let header = first_prop.get("title").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let title = if !header.is_empty() && header != fields[0].label {
        truncate_chars(&header, 48)
    } else {
        lines
            .first()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && *s != fields[0].label.as_str())
            .map(|s| truncate_chars(s, 48))
            .unwrap_or_else(|| "需要你的选择".into())
    };
    Some((title, fields))
}

/// Build the `content` payload for an accepted elicitation from the unified form answer.
fn elicitation_answer_content(fields: &[FormFieldDef], answer: &Value) -> Value {
    let mut content = serde_json::Map::new();
    for f in fields {
        let Some(v) = answer.get(&f.name) else { continue };
        if f.multiple {
            let arr: Vec<Value> = match v {
                Value::Array(items) => items
                    .iter()
                    .filter_map(|x| x.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| Value::String(s.to_string()))
                    .collect(),
                Value::String(s) if !s.trim().is_empty() => s
                    .split(',')
                    .map(|p| p.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| Value::String(s.to_string()))
                    .collect(),
                _ => Vec::new(),
            };
            if !arr.is_empty() {
                content.insert(f.name.clone(), Value::Array(arr));
            }
        } else {
            let s = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Array(items) => items.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", "),
                Value::Bool(b) => b.to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            if !s.is_empty() {
                content.insert(f.name.clone(), Value::String(s));
            }
        }
    }
    Value::Object(content)
}

/// Fallback bridge: without the `elicitation.form` capability Kimi sends `AskUserQuestion` as a
/// `session/request_permission` request (`toolCall.title == "AskUserQuestion"`, options
/// `q0_opt_N` + `q0_skip`). Turn it into a single-question form.
fn ask_user_permission_form(question: &str, options: &[Value]) -> Option<(FormFieldDef, Vec<(String, String)>)> {
    let mut labels: Vec<String> = Vec::new();
    let mut pairs: Vec<(String, String)> = Vec::new();
    for o in options {
        let id = o.get("optionId").and_then(|x| x.as_str()).unwrap_or("");
        let name = o.get("name").and_then(|x| x.as_str()).unwrap_or("");
        let kind = o.get("kind").and_then(|x| x.as_str()).unwrap_or("");
        if id.ends_with("_skip") || kind == "reject_once" || id.is_empty() || name.is_empty() {
            continue;
        }
        labels.push(name.to_string());
        pairs.push((id.to_string(), name.to_string()));
    }
    if labels.is_empty() {
        return None;
    }
    let field = FormFieldDef {
        name: "q0".into(),
        label: if question.trim().is_empty() { "需要你的选择".into() } else { question.trim().to_string() },
        kind: "select".into(),
        options: labels,
        multiple: false,
        required: true,
        description: String::new(),
    };
    Some((field, pairs))
}

fn handle_elicitation_request(s: &mut AcpSession, msg: &Value) {
    let Some(req_id) = msg.get("id").cloned() else { return };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let Some((title, fields)) = elicitation_form(&params) else {
        acp_write(s, &json!({ "jsonrpc": "2.0", "id": req_id, "result": { "action": "decline" } }));
        return;
    };
    let rid = req_id
        .as_str()
        .map(|x| x.to_string())
        .or_else(|| req_id.as_i64().map(|n| n.to_string()))
        .unwrap_or_else(|| "0".into());
    let ui_id = format!("kimi-form-{rid}");
    s.form_map.insert(ui_id.clone(), FormPending {
        jsonrpc_id: req_id,
        elicitation: true,
        fields: fields.clone(),
        options: Vec::new(),
    });
    s.pending_forms.push(FormRequest {
        id: ui_id,
        session_id: s.st.session_id.clone().unwrap_or_default(),
        title,
        fields,
    });
    s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: s.pending_forms.clone() });
}

/// Remove ACP's trailing "Requesting approval to …" boilerplate, both as whole lines and when a
/// CLI appended it inline after the real content.
fn strip_approval_boilerplate(text: &str) -> String {
    let mut out = String::new();
    for line in text.lines() {
        if line.trim_start().starts_with("Requesting approval to") {
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
    }
    if let Some(idx) = out.rfind("Requesting approval to") {
        out.truncate(idx);
    }
    out.trim_end().to_string()
}

fn handle_permission_request(s: &mut AcpSession, msg: &Value) {
    let Some(req_id) = msg.get("id").cloned() else { return };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let options = params.get("options").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    let tc = params.get("toolCall").cloned().unwrap_or(Value::Null);
    let title = tc.get("title").and_then(|x| x.as_str()).unwrap_or("工具调用").to_string();
    let content = acp_content_text(tc.get("content"));
    // ACP appends a boilerplate "Requesting approval to …" line to approval payloads; drop it from
    // the plan preview and card message so only the author's text is shown.
    let content = strip_approval_boilerplate(&content);
    let is_plan = title.eq_ignore_ascii_case("ExitPlanMode");
    let rid_str = req_id
        .as_str()
        .map(|s| s.to_string())
        .or_else(|| req_id.as_i64().map(|n| n.to_string()))
        .unwrap_or_else(|| "0".into());
    // Kimi's fallback question bridge: AskUserQuestion arrives as a permission request with
    // q0_opt_N / q0_skip options. Render it as the unified question card instead.
    if title.eq_ignore_ascii_case("AskUserQuestion") {
        if let Some((field, pairs)) = ask_user_permission_form(&content, &options) {
            let ui_id = format!("kimi-form-{rid_str}");
            let title_text = truncate_chars(&field.label, 48);
            s.form_map.insert(ui_id.clone(), FormPending {
                jsonrpc_id: req_id,
                elicitation: false,
                fields: vec![field.clone()],
                options: pairs,
            });
            s.pending_forms.push(FormRequest {
                id: ui_id,
                session_id: s.st.session_id.clone().unwrap_or_default(),
                title: title_text,
                fields: vec![field],
            });
            s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: s.pending_forms.clone() });
            return;
        }
    }
    let ui_id = format!("kimi-acp-{rid_str}");
    let (kind, plan, action, resources, message) = if is_plan {
        let mut md = content.clone();
        if let Some(rest) = md.strip_prefix("Plan saved to:") {
            if let Some(i) = rest.find('\n') {
                md = rest[i + 1..].to_string();
            } else {
                md = String::new();
            }
        }
        // Strip again after extracting the plan body in case the boilerplate was glued to the last
        // markdown line without a separating newline.
        md = strip_approval_boilerplate(&md);
        (
            Some("plan".to_string()),
            Some(md.trim().to_string()),
            "退出计划模式".to_string(),
            Vec::new(),
            Some("Kimi 已生成执行计划；批准后将切回默认权限模式并继续执行。".to_string()),
        )
    } else {
        let mut res: Vec<String> = Vec::new();
        if let Some(locs) = tc.get("locations").and_then(|x| x.as_array()) {
            for l in locs {
                if let Some(p) = l.get("path").and_then(|x| x.as_str()) {
                    res.push(p.to_string());
                }
            }
        }
        if let Some(raw) = tc.get("rawInput") {
            if let Some(cmd) = raw.get("command").and_then(|x| x.as_str()) {
                res.push(cmd.to_string());
            }
        }
        if res.is_empty() && !content.trim().is_empty() {
            res.push(truncate_chars(content.trim(), 160));
        }
        let msg_opt = {
            let t = content.trim();
            if t.is_empty() { None } else { Some(truncate_chars(t, 200)) }
        };
        (Some("permission".to_string()), None, title.clone(), res, msg_opt)
    };
    let pr = PermissionRequest {
        id: ui_id.clone(),
        session_id: s.st.session_id.clone().unwrap_or_default(),
        action,
        resources,
        message,
        kind,
        plan,
    };
    s.perm_map.insert(ui_id, (req_id, options));
    s.pending_perms.push(pr);
    s.em.emit(AgentEvent::Permissions { key: s.em.key.clone(), requests: s.pending_perms.clone() });
}

fn handle_cli_response(s: &mut AcpSession, resp: CliResponse) {
    match resp {
        CliResponse::Permission { request_id, decision } => {
            let Some((jsonrpc_id, options)) = s.perm_map.remove(&request_id) else { return };
            s.pending_perms.retain(|p| p.id != request_id);
            s.em.emit(AgentEvent::Permissions { key: s.em.key.clone(), requests: s.pending_perms.clone() });
            let result = match choose_option(&options, &decision) {
                Some(option_id) => json!({ "outcome": { "outcome": "selected", "optionId": option_id } }),
                None => json!({ "outcome": { "outcome": "cancelled" } }),
            };
            acp_write(s, &json!({ "jsonrpc": "2.0", "id": jsonrpc_id, "result": result }));
        }
        CliResponse::Form { form_id, answer } => {
            let Some(fp) = s.form_map.remove(&form_id) else { return };
            s.pending_forms.retain(|f| f.id != form_id);
            s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: s.pending_forms.clone() });
            if fp.elicitation {
                let content = elicitation_answer_content(&fp.fields, &answer);
                let has = content.as_object().map(|o| !o.is_empty()).unwrap_or(false);
                let result = if has {
                    json!({ "action": "accept", "content": content })
                } else {
                    json!({ "action": "decline" })
                };
                acp_write(s, &json!({ "jsonrpc": "2.0", "id": fp.jsonrpc_id, "result": result }));
            } else {
                let picked = answer.get("q0").and_then(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Array(a) => a.first().and_then(|x| x.as_str()).map(|s| s.to_string()),
                    _ => None,
                });
                let opt = picked
                    .as_deref()
                    .and_then(|p| fp.options.iter().find(|(_, name)| name == p).map(|(id, _)| id.clone()))
                    .or_else(|| fp.options.first().map(|(id, _)| id.clone()));
                let result = match opt {
                    Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
                    None => json!({ "outcome": { "outcome": "cancelled" } }),
                };
                acp_write(s, &json!({ "jsonrpc": "2.0", "id": fp.jsonrpc_id, "result": result }));
            }
        }
        CliResponse::FormDismiss { form_id } => {
            let Some(fp) = s.form_map.remove(&form_id) else { return };
            s.pending_forms.retain(|f| f.id != form_id);
            s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: s.pending_forms.clone() });
            let result = if fp.elicitation {
                json!({ "action": "decline" })
            } else {
                json!({ "outcome": { "outcome": "cancelled" } })
            };
            acp_write(s, &json!({ "jsonrpc": "2.0", "id": fp.jsonrpc_id, "result": result }));
        }
    }
}

fn read_response(s: &mut AcpSession, rx: &Receiver<AcpEvt>, want: i64, timeout: Option<Duration>) -> Result<Value, String> {
    loop {
        let ev = match timeout {
            Some(t) => rx.recv_timeout(t).map_err(|e| match e {
                RecvTimeoutError::Timeout => "Kimi ACP 响应超时".to_string(),
                RecvTimeoutError::Disconnected => "Kimi ACP 连接已断开".to_string(),
            })?,
            None => rx.recv().map_err(|_| "Kimi ACP 连接已断开".to_string())?,
        };
        match ev {
            AcpEvt::Line(v) => {
                if let Some(method) = v.get("method").and_then(|m| m.as_str()) {
                    match method {
                        "session/request_permission" => handle_permission_request(s, &v),
                        "elicitation/create" => handle_elicitation_request(s, &v),
                        "session/update" => {
                            // `read_response` 仅在 `setup_session`（`session/prompt` 发出之前）调用；
                            // 此时到达的 `session/update` 是 `session/load` 回放的历史消息，
                            // 前端已保留历史前缀，必须忽略，否则会把上一轮回复追加到本轮新 user 消息后面。
                        }
                        _ => {
                            if let Some(id) = v.get("id") {
                                acp_write(s, &json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("unsupported request: {method}") } }));
                            }
                        }
                    }
                    continue;
                }
                if v.get("id").and_then(|x| x.as_i64()) == Some(want) {
                    if let Some(err) = v.get("error") {
                        return Err(format!(
                            "Kimi ACP 错误（{}）：{}",
                            err.get("code").and_then(|x| x.as_i64()).unwrap_or(-1),
                            err.get("message").and_then(|x| x.as_str()).unwrap_or("unknown")
                        ));
                    }
                    return Ok(v.get("result").cloned().unwrap_or(Value::Null));
                }
            }
            AcpEvt::Resp(r) => handle_cli_response(s, r),
            AcpEvt::Eof => return Err("Kimi ACP 进程提前退出".into()),
        }
    }
}

fn send_request(s: &mut AcpSession, rx: &Receiver<AcpEvt>, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
    let id = next_id(s);
    let req = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
    if !acp_write(s, &req) {
        return Err("无法写入 Kimi ACP 进程".into());
    }
    read_response(s, rx, id, Some(timeout))
}

fn config_value(result: &Value, id: &str) -> Option<String> {
    result
        .get("configOptions")
        .and_then(|x| x.as_array())
        .and_then(|arr| arr.iter().find(|c| c.get("id").and_then(|x| x.as_str()) == Some(id)))
        .and_then(|c| c.get("currentValue"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

fn setup_session(s: &mut AcpSession, rx: &Receiver<AcpEvt>, req: &CliTurnRequest) -> Result<(), String> {
    let _ = send_request(
        s,
        rx,
        "initialize",
        // Declaring `elicitation.form` makes Kimi bridge AskUserQuestion as an `elicitation/create`
        // form (all questions, options and multi-select preserved) instead of degrading it to a
        // single-question permission prompt.
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false,
                "elicitation": { "form": {} }
            }
        }),
        Duration::from_secs(20),
    )?;
    let cwd = if s.st.cwd.is_empty() {
        std::env::current_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| ".".into())
    } else {
        s.st.cwd.clone()
    };
    let result: Value;
    if let Some(sid) = req.session_id.clone() {
        match send_request(s, rx, "session/load", json!({ "sessionId": sid, "cwd": cwd, "mcpServers": [] }), Duration::from_secs(20)) {
            Ok(r) => {
                result = r;
                s.st.session_id = Some(sid);
            }
            Err(_) => {
                let r = send_request(s, rx, "session/new", json!({ "cwd": cwd, "mcpServers": [] }), Duration::from_secs(20))?;
                if let Some(id) = r.get("sessionId").and_then(|x| x.as_str()) {
                    s.st.session_id = Some(id.to_string());
                }
                result = r;
            }
        }
    } else {
        let r = send_request(s, rx, "session/new", json!({ "cwd": cwd, "mcpServers": [] }), Duration::from_secs(20))?;
        if let Some(id) = r.get("sessionId").and_then(|x| x.as_str()) {
            s.st.session_id = Some(id.to_string());
        }
        result = r;
    }
    let Some(sid) = s.st.session_id.clone() else {
        return Err("Kimi ACP 未返回会话 ID".into());
    };
    if s.st.is_new && !s.st.bound {
        s.st.bound = true;
        s.em.bind(SessionRef {
            id: sid.clone(),
            cli: "kimi".into(),
            project_path: s.st.cwd.clone(),
            title: s.st.title.clone(),
            created_at: now_ms(),
            updated_at: now_ms(),
            parent_id: None,
            cost: 0.0,
            tokens: TokenUsage::default(),
        });
    }
    // Model override (Kimi aliases such as opencode-go/deepseek-v4.1-flash).
    if let Some(model) = req.model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
        let cur = if config_value(&result, "model").is_none() { Some(model.to_string()) } else { config_value(&result, "model") };
        if cur.as_deref() != Some(model) {
            send_request(s, rx, "session/set_config_option", json!({ "sessionId": sid, "configId": "model", "value": model }), Duration::from_secs(15))?;
        }
    }
    // Thinking level: off | low | high | max.
    if let Some(effort) = req.effort.as_deref().map(str::trim).filter(|e| matches!(*e, "off" | "low" | "high" | "max")) {
        let _ = send_request(s, rx, "session/set_config_option", json!({ "sessionId": sid, "configId": "thinking", "value": effort }), Duration::from_secs(15));
    }
    // Approval mode: default (manual approvals) | plan | auto | yolo.
    if let Some(mode) = req.permission_mode.as_deref().map(str::trim).filter(|m| matches!(*m, "default" | "plan" | "auto" | "yolo")) {
        let cur = result.pointer("/modes/currentModeId").and_then(|x| x.as_str()).map(|s| s.to_string()).or_else(|| config_value(&result, "mode"));
        if cur.as_deref() != Some(mode) {
            send_request(s, rx, "session/set_mode", json!({ "sessionId": sid, "modeId": mode }), Duration::from_secs(15))?;
        }
    }
    Ok(())
}

fn stop_child(child_arc: &super::ChildSlot) {
    let mut g = child_arc.lock();
    if let Some(mut c) = g.take() {
        kill_process_tree(&mut c);
        let _ = c.wait();
    }
}

/// After a successful Kimi turn, mirror the step usage Kimi wrote to its own session log into the
/// transcript and usage ledger, so the context ring and cost footer are accurate immediately.
fn backfill_usage(em: &Emitter, st: &mut KimiState, since_ms: i64, baseline: Option<&(PathBuf, u64)>) {
    let Some(sid) = st.session_id.as_deref() else { return };
    let Some(path) = super::history::find_kimi_wire(sid) else { return };
    // ACP may send the prompt response a few milliseconds before flushing `step.end` to the wire
    // log, so poll briefly for the appended usage record instead of reading once.
    let mut usage: Option<TokenUsage> = None;
    for attempt in 0..20 {
        let mut appended = String::new();
        if let Some((base_path, len)) = baseline {
            if base_path == &path {
                if let Ok(mut f) = std::fs::File::open(&path) {
                    if f.seek(SeekFrom::Start(*len)).is_ok() {
                        let _ = f.read_to_string(&mut appended);
                    }
                }
            }
        }
        let text = if appended.trim().is_empty() {
            match std::fs::read_to_string(&path) {
                Ok(t) => t,
                Err(_) => return,
            }
        } else {
            appended
        };
        if let Some(u) = latest_step_usage(&text, since_ms) {
            usage = Some(u);
            break;
        }
        if attempt < 19 {
            std::thread::sleep(Duration::from_millis(80));
        }
    }
    let Some(usage) = usage else { return };
    let Some(last) = st.messages.iter_mut().rev().find(|m| m.role == Role::Assistant) else { return };
    last.tokens = Some(usage.clone());
    if last.completed_at.is_none() {
        last.completed_at = Some(now_ms());
    }
    let mid = last.id.clone();
    em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
    em.emit(AgentEvent::StepUsage {
        key: em.key.clone(),
        message_id: mid,
        tokens: usage,
        cost: 0.0,
        model: st.model.clone(),
    });
}

pub(super) fn run_kimi_turn(ctx: TurnCtx, req: &CliTurnRequest) {
    let TurnCtx { em, title, stdout, stdin, child_arc, cancelled, stderr_buf, responses, .. } = ctx;
    let is_new = req.session_id.is_none();
    let user_msg = ChatMessage {
        id: format!("local_{}", uuid::Uuid::new_v4().simple()),
        role: Role::User,
        created_at: now_ms(),
        completed_at: None,
        parts: vec![Part::Text { text: req.prompt.clone() }],
        agent: None,
        model: None,
        provider: None,
        tokens: None,
        cost: 0.0,
        error: None,
        finish: None,
        attachments: req.attachments.clone(),
        changed_files: Vec::new(),
    };
    em.emit(AgentEvent::TurnStarted { key: em.key.clone(), message_id: None });
    em.emit(AgentEvent::Messages { key: em.key.clone(), messages: vec![user_msg.clone()] });

    let st = KimiState {
        messages: vec![user_msg],
        tool_loc: HashMap::new(),
        msg_seq: 0,
        session_id: req.session_id.clone(),
        model: req.model.clone(),
        cwd: req.cwd.clone(),
        title,
        is_new,
        bound: !is_new,
        cur_msg: None,
    };
    let mut s = AcpSession {
        em,
        st,
        sin: stdin,
        next_id: 0,
        pending_perms: Vec::new(),
        perm_map: HashMap::new(),
        pending_forms: Vec::new(),
        form_map: HashMap::new(),
    };

    let fail = |s: &mut AcpSession, msg: String| {
        if !s.pending_perms.is_empty() {
            s.pending_perms.clear();
            s.em.emit(AgentEvent::Permissions { key: s.em.key.clone(), requests: Vec::new() });
        }
        if !s.pending_forms.is_empty() {
            s.pending_forms.clear();
            s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: Vec::new() });
        }
        let m = truncate_chars(&msg, 400);
        s.em.emit(AgentEvent::Error { key: Some(s.em.key.clone()), message: m.clone() });
        s.em.emit(AgentEvent::TurnEnded { key: s.em.key.clone(), outcome: TurnOutcome::Failed, error: Some(m) });
    };

    let Some(out) = stdout else {
        fail(&mut s, "Kimi ACP 标准输出不可用".into());
        stop_child(&child_arc);
        return;
    };
    let (evt_tx, evt_rx) = std::sync::mpsc::channel::<AcpEvt>();
    {
        let tx = evt_tx.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(out);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let l = line.trim();
                        if l.is_empty() {
                            continue;
                        }
                        if let Ok(v) = serde_json::from_str::<Value>(l) {
                            if tx.send(AcpEvt::Line(v)).is_err() {
                                break;
                            }
                        }
                    }
                }
            }
            let _ = tx.send(AcpEvt::Eof);
        });
    }
    if let Some(mut rx) = responses {
        let tx = evt_tx.clone();
        std::thread::spawn(move || {
            while let Some(r) = rx.blocking_recv() {
                if tx.send(AcpEvt::Resp(r)).is_err() {
                    break;
                }
            }
        });
    }
    drop(evt_tx);

    if let Err(e) = setup_session(&mut s, &evt_rx, req) {
        if cancelled.load(Ordering::SeqCst) {
            s.em.emit(AgentEvent::TurnEnded { key: s.em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
        } else {
            let stderr = stderr_buf.lock().trim().to_string();
            let msg = if stderr.is_empty() { e } else { format!("{e}（{}）", truncate_chars(stderr.lines().last().unwrap_or(""), 200)) };
            fail(&mut s, msg);
        }
        stop_child(&child_arc);
        return;
    }

    let prompt_text = augment_prompt(&req.prompt, &req.attachments);
    let pid = next_id(&mut s);
    let prompt_req = json!({
        "jsonrpc": "2.0",
        "id": pid,
        "method": "session/prompt",
        "params": { "sessionId": s.st.session_id.clone().unwrap_or_default(), "prompt": [{ "type": "text", "text": prompt_text }] }
    });
    if !acp_write(&mut s, &prompt_req) {
        fail(&mut s, "无法向 Kimi ACP 发送提示词".into());
        stop_child(&child_arc);
        return;
    }
    let wire_baseline = s.st.session_id.as_deref().and_then(super::history::find_kimi_wire).and_then(|p| std::fs::metadata(&p).ok().map(|m| (p, m.len())));
    let turn_started_ms = now_ms();

    let mut outcome = TurnOutcome::Failed;
    let mut error_msg: Option<String> = None;
    let mut succeeded = false;
    loop {
        if cancelled.load(Ordering::SeqCst) {
            outcome = TurnOutcome::Interrupted;
            break;
        }
        match evt_rx.recv_timeout(Duration::from_millis(150)) {
            Ok(AcpEvt::Line(v)) => {
                if let Some(method) = v.get("method").and_then(|m| m.as_str()) {
                    match method {
                        "session/request_permission" => handle_permission_request(&mut s, &v),
                        "elicitation/create" => handle_elicitation_request(&mut s, &v),
                        "session/update" => {
                            if let Some(p) = v.get("params") {
                                handle_update(&mut s, p);
                            }
                        }
                        other => {
                            if let Some(id) = v.get("id") {
                                acp_write(&mut s, &json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("unsupported request: {other}") } }));
                            }
                        }
                    }
                } else if v.get("id").and_then(|x| x.as_i64()) == Some(pid) {
                    if let Some(err) = v.get("error") {
                        error_msg = Some(format!(
                            "Kimi 错误：{}",
                            err.get("message").and_then(|x| x.as_str()).unwrap_or("unknown")
                        ));
                        outcome = TurnOutcome::Failed;
                        break;
                    }
                    let stop = v.pointer("/result/stopReason").and_then(|x| x.as_str()).unwrap_or("end_turn");
                    match stop {
                        "cancelled" | "interrupted" => outcome = TurnOutcome::Interrupted,
                        "refusal" => {
                            outcome = TurnOutcome::Failed;
                            error_msg = Some("Kimi 拒绝了本轮请求".into());
                        }
                        _ => {
                            succeeded = true;
                            outcome = TurnOutcome::Succeeded;
                        }
                    }
                    break;
                }
            }
            Ok(AcpEvt::Resp(r)) => handle_cli_response(&mut s, r),
            Ok(AcpEvt::Eof) => {
                if cancelled.load(Ordering::SeqCst) {
                    outcome = TurnOutcome::Interrupted;
                } else {
                    let stderr = stderr_buf.lock().trim().to_string();
                    let last = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("Kimi ACP 进程意外退出");
                    outcome = TurnOutcome::Failed;
                    error_msg = Some(truncate_chars(last, 300));
                }
                break;
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if succeeded {
        if let Some(last) = s.st.messages.iter_mut().rev().find(|m| m.role == Role::Assistant) {
            if last.completed_at.is_none() {
                last.completed_at = Some(now_ms());
            }
        }
        if !s.st.messages.is_empty() {
            s.em.emit(AgentEvent::Messages { key: s.em.key.clone(), messages: s.st.messages.clone() });
        }
        if !s.pending_perms.is_empty() {
            s.pending_perms.clear();
            s.em.emit(AgentEvent::Permissions { key: s.em.key.clone(), requests: Vec::new() });
        }
        if !s.pending_forms.is_empty() {
            s.pending_forms.clear();
            s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: Vec::new() });
        }
        backfill_usage(&s.em, &mut s.st, turn_started_ms, wire_baseline.as_ref());
        s.em.emit(AgentEvent::TurnEnded { key: s.em.key.clone(), outcome: TurnOutcome::Succeeded, error: None });
    } else if outcome == TurnOutcome::Interrupted {
        if !s.pending_perms.is_empty() {
            s.pending_perms.clear();
            s.em.emit(AgentEvent::Permissions { key: s.em.key.clone(), requests: Vec::new() });
        }
        if !s.pending_forms.is_empty() {
            s.pending_forms.clear();
            s.em.emit(AgentEvent::Forms { key: s.em.key.clone(), forms: Vec::new() });
        }
        s.em.emit(AgentEvent::TurnEnded { key: s.em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
    } else {
        let msg = error_msg.unwrap_or_else(|| {
            let stderr = stderr_buf.lock().trim().to_string();
            stderr.lines().rev().find(|l| !l.trim().is_empty()).map(|l| l.to_string()).unwrap_or_else(|| "Kimi 回合失败".into())
        });
        fail(&mut s, msg);
    }
    stop_child(&child_arc);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_boilerplate_is_stripped_line_and_inline() {
        let inline = "# Plan\n- step 1\n- step 2Requesting approval to Presenting plan and exiting plan mode";
        assert_eq!(strip_approval_boilerplate(inline), "# Plan\n- step 1\n- step 2");
        let line = "Plan body\n\nRequesting approval to run cargo test\n";
        assert_eq!(strip_approval_boilerplate(line), "Plan body");
        assert_eq!(strip_approval_boilerplate("plain text"), "plain text");
    }

    #[test]
    fn elicitation_form_maps_kimi_question_schema() {
        // Mirrors kimi acp-server questionRequestToElicitationParams for two questions:
        // q0 single-select with a header + body, q1 multi-select.
        let params = json!({
            "sessionId": "session_1",
            "toolCallId": "turn_1:ask-user",
            "mode": "form",
            "message": "Which language should the CLI use?\nWhich features should be enabled?",
            "requestedSchema": {
                "type": "object",
                "properties": {
                    "q0": {
                        "type": "string",
                        "title": "Language",
                        "description": "Pick one",
                        "oneOf": [
                            { "const": "Rust", "title": "Rust", "description": "Native" },
                            { "const": "Python", "title": "Python", "description": "Scripting" }
                        ]
                    },
                    "q1": {
                        "type": "array",
                        "title": "Features",
                        "description": "Pick any",
                        "minItems": 1,
                        "items": { "anyOf": [
                            { "const": "ACP", "title": "ACP", "description": "" },
                            { "const": "MCP", "title": "MCP", "description": "" }
                        ] }
                    }
                },
                "required": ["q0", "q1"]
            }
        });
        let (title, fields) = elicitation_form(&params).expect("form");
        assert_eq!(title, "Language");
        assert_eq!(fields.len(), 2);
        assert_eq!(fields[0].name, "q0");
        assert_eq!(fields[0].label, "Which language should the CLI use?");
        assert_eq!(fields[0].description, "Pick one");
        assert_eq!(fields[0].options, vec!["Rust", "Python"]);
        assert_eq!(fields[0].kind, "select");
        assert!(!fields[0].multiple);
        assert_eq!(fields[1].name, "q1");
        assert!(fields[1].multiple);
        assert_eq!(fields[1].kind, "multiselect");
        assert_eq!(fields[1].options, vec!["ACP", "MCP"]);

        let answer = json!({ "q0": "Rust", "q1": ["ACP", "MCP"] });
        let content = elicitation_answer_content(&fields, &answer);
        assert_eq!(content, json!({ "q0": "Rust", "q1": ["ACP", "MCP"] }));
        // Missing answers are omitted so Kimi treats them as unanswered.
        assert_eq!(elicitation_answer_content(&fields, &json!({ "q0": "Python", "q1": [] })), json!({ "q0": "Python" }));
    }

    #[test]
    fn elicitation_keys_sort_numerically() {
        let mut props = serde_json::Map::new();
        for k in ["q10", "q2", "q0", "q1"] {
            props.insert(k.to_string(), json!({ "type": "string" }));
        }
        assert_eq!(ordered_question_keys(&props), vec!["q0", "q1", "q2", "q10"]);
    }

    #[test]
    fn fallback_ask_user_question_becomes_single_form() {
        let options = json!([
            { "optionId": "q0_opt_0", "name": "Rust", "kind": "allow_once" },
            { "optionId": "q0_opt_1", "name": "Python", "kind": "allow_once" },
            { "optionId": "q0_skip", "name": "Skip", "kind": "reject_once" }
        ]);
        let (field, pairs) = ask_user_permission_form("Which language?", options.as_array().unwrap()).expect("form");
        assert_eq!(field.name, "q0");
        assert_eq!(field.label, "Which language?");
        assert_eq!(field.options, vec!["Rust", "Python"]);
        assert_eq!(pairs, vec![
            ("q0_opt_0".to_string(), "Rust".to_string()),
            ("q0_opt_1".to_string(), "Python".to_string())
        ]);
    }

    #[test]
    fn latest_step_usage_reads_only_the_current_turn() {
        let text = concat!(
            r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"step.end","turnId":"0","step":1,"finishReason":"end_turn","usage":{"inputOther":10,"output":2,"inputCacheRead":0,"inputCacheCreation":0}},"time":1000}"#, "\n",
            r#"{"type":"turn.prompt","agentId":"main","input":[{"type":"text","text":"PING"}],"time":4500}"#, "\n",
            r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"step.end","turnId":"1","step":1,"finishReason":"end_turn","usage":{"inputOther":75946,"output":4,"inputCacheRead":1792,"inputCacheCreation":16}},"time":5000}"#, "\n",
            r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"step.end","turnId":"1","step":2,"finishReason":"error","model":"k3"},"time":6000}"#, "\n",
        );
        let u = latest_step_usage(text, 4000).expect("usage after since_ms");
        assert_eq!(u.input, 75946);
        assert_eq!(u.output, 4);
        assert_eq!(u.cache_read, 1792);
        assert_eq!(u.cache_write, 16);
        assert_eq!(u.total(), 75946 + 4 + 1792 + 16);
        assert!(latest_step_usage(text, 7000).is_none());
        assert!(latest_step_usage(text, 5010).is_none());
    }

    #[test]
    fn acp_permission_option_mapping() {
        let opts = vec![
            json!({"optionId":"approve_once","kind":"allow_once","name":"Approve once"}),
            json!({"optionId":"approve_always","kind":"allow_always","name":"Approve for this session"}),
            json!({"optionId":"reject","kind":"reject_once","name":"Reject"}),
        ];
        assert_eq!(choose_option(&opts, "once").as_deref(), Some("approve_once"));
        assert_eq!(choose_option(&opts, "always").as_deref(), Some("approve_always"));
        assert_eq!(choose_option(&opts, "reject").as_deref(), Some("reject"));
        let plan = vec![
            json!({"optionId":"plan_approve","kind":"allow_once","name":"Approve"}),
            json!({"optionId":"plan_revise","kind":"reject_once","name":"Revise"}),
            json!({"optionId":"plan_reject_and_exit","kind":"reject_once","name":"Reject and Exit"}),
        ];
        assert_eq!(choose_option(&plan, "once").as_deref(), Some("plan_approve"));
        assert_eq!(choose_option(&plan, "revise").as_deref(), Some("plan_revise"));
        assert_eq!(choose_option(&plan, "reject").as_deref(), Some("plan_reject_and_exit"));
    }

    #[test]
    fn read_response_ignores_session_load_history_replay() {
        let user_msg = ChatMessage {
            id: "local_new".into(),
            role: Role::User,
            created_at: 100,
            completed_at: None,
            parts: vec![Part::Text { text: "新提问".into() }],
            agent: None,
            model: None,
            provider: None,
            tokens: None,
            cost: 0.0,
            error: None,
            finish: None,
            attachments: Vec::new(),
            changed_files: Vec::new(),
        };
        let mut s = AcpSession {
            em: Emitter::for_test("kimi:test".into()),
            st: KimiState {
                messages: vec![user_msg],
                tool_loc: HashMap::new(),
                msg_seq: 0,
                session_id: Some("sid-1".into()),
                model: None,
                cwd: String::new(),
                title: String::new(),
                is_new: false,
                bound: true,
                cur_msg: None,
            },
            sin: None,
            next_id: 1,
            pending_perms: Vec::new(),
            perm_map: HashMap::new(),
            pending_forms: Vec::new(),
            form_map: HashMap::new(),
        };
        let (tx, rx) = std::sync::mpsc::channel::<AcpEvt>();
        // 模拟 session/load 返回结果前推送历史回放的 agent_message_chunk
        tx.send(AcpEvt::Line(json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "sid-1",
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": "上一轮的历史回复" }
                }
            }
        })))
        .unwrap();
        tx.send(AcpEvt::Line(json!({
            "jsonrpc": "2.0",
            "id": 2,
            "result": { "sessionId": "sid-1" }
        })))
        .unwrap();

        let res = read_response(&mut s, &rx, 2, Some(Duration::from_secs(2))).unwrap();
        assert_eq!(res.get("sessionId").and_then(|v| v.as_str()), Some("sid-1"));
        assert_eq!(s.st.messages.len(), 1);
        assert_eq!(s.st.messages[0].id, "local_new");
        assert!(s.st.cur_msg.is_none());
    }
}
