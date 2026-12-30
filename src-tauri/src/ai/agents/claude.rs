//! Claude Code headless stream-json adapter with host-side permission prompts.
//!
//! Runs `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`
//! so tool approvals (`can_use_tool`), clarifying questions (`AskUserQuestion`) and plan
//! approval (`ExitPlanMode`) are surfaced as cards and answered over the control protocol.

use super::{finish_process, join_text, CliResponse, CliTurnRequest, TurnCtx};
use crate::ai::types::*;
use crate::ai::opencode::{AgentEvent, TurnOutcome};
use crate::ai::util::{now_ms, truncate_chars};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::ChildStdin;
use std::sync::atomic::Ordering;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

pub(super) fn claude_tokens(v: &Value) -> TokenUsage {
    let g = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    TokenUsage {
        input: g("input_tokens"),
        output: g("output_tokens"),
        reasoning: 0,
        cache_read: g("cache_read_input_tokens"),
        cache_write: g("cache_creation_input_tokens"),
    }
}

#[derive(Clone, Copy, PartialEq)]
enum BlockKind {
    Text,
    Thinking,
    Tool,
}

struct ClaudeBlock {
    kind: BlockKind,
    part_idx: usize,
    buf: String,
}

#[derive(Clone, Copy, PartialEq)]
enum PendingKind {
    Permission,
    Plan,
    Form,
}

struct PendingReq {
    control_id: String,
    kind: PendingKind,
    input: Value,
    suggestions: Value,
    questions: Value,
}

struct ClaudeState {
    messages: Vec<ChatMessage>,
    blocks: HashMap<u64, ClaudeBlock>,
    msg_idx: Option<usize>,
    tool_loc: HashMap<String, (usize, usize)>,
    finished: bool,
    last_error: Option<String>,
    cli_model: String,
    pending: HashMap<String, PendingReq>,
    pending_perms: Vec<PermissionRequest>,
    pending_forms: Vec<FormRequest>,
}

pub(super) fn run_claude_turn(ctx: TurnCtx, req: &CliTurnRequest, new_sid: Option<String>) {
    let TurnCtx { mut em, title, stdout, stdin, child_arc, cancelled, stderr_buf, responses, prompt } = ctx;
    let model = req.model.clone().unwrap_or_else(|| "claude".into());
    let messages = vec![ChatMessage {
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
    }];
    // New session: session id is known upfront (we generated it), bind immediately.
    if let Some(sid) = new_sid {
        em.bind(SessionRef {
            id: sid,
            cli: "claude".into(),
            project_path: req.cwd.clone(),
            title,
            created_at: now_ms(),
            updated_at: now_ms(),
            parent_id: None,
            cost: 0.0,
            tokens: TokenUsage::default(),
        });
    }
    em.emit(AgentEvent::TurnStarted { key: em.key.clone(), message_id: None });
    em.emit(AgentEvent::Messages { key: em.key.clone(), messages: messages.clone() });

    let mut st = ClaudeState {
        messages,
        blocks: HashMap::new(),
        msg_idx: None,
        tool_loc: HashMap::new(),
        finished: false,
        last_error: None,
        cli_model: model,
        pending: HashMap::new(),
        pending_perms: Vec::new(),
        pending_forms: Vec::new(),
    };

    let mut stdin = stdin;
    // Streaming-input protocol: send the prompt as a single user frame and keep stdin open for
    // control responses until the turn's result arrives.
    write_json(&mut stdin, &json!({
        "type": "user",
        "session_id": "",
        "message": { "role": "user", "content": [{ "type": "text", "text": prompt }] },
        "parent_tool_use_id": null
    }));

    let Some(out) = stdout else {
        let msg = "Claude Code 标准输出不可用".to_string();
        fail_turn(&mut em, &mut st, &mut stdin, msg);
        let _ = finish_process(&child_arc);
        return;
    };
    let (line_tx, line_rx) = std::sync::mpsc::channel::<String>();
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
                    if line_tx.send(l.to_string()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let mut responses = responses;

    loop {
        if let Some(rx) = responses.as_mut() {
            while let Ok(resp) = rx.try_recv() {
                handle_cli_response(resp, &mut st, &mut stdin, &em);
            }
        }
        match line_rx.recv_timeout(Duration::from_millis(40)) {
            Ok(line) => {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    match ty {
                        "control_request" => handle_control_request(&v, &mut st, &mut stdin, &em),
                        "control_cancel_request" => handle_cancel(&v, &mut st, &em),
                        _ => handle_line_value(v, &em, &mut st),
                    }
                }
                if st.finished {
                    break;
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if cancelled.load(Ordering::SeqCst) {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    // Close stdin so the CLI can exit cleanly after the result.
    drop(stdin.take());
    let code = finish_process(&child_arc);
    if !st.pending_perms.is_empty() {
        st.pending_perms.clear();
        em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: Vec::new() });
    }
    if !st.pending_forms.is_empty() {
        st.pending_forms.clear();
        em.emit(AgentEvent::Forms { key: em.key.clone(), forms: Vec::new() });
    }
    if !st.finished {
        if cancelled.load(Ordering::SeqCst) {
            em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
        } else {
            let stderr = stderr_buf.lock().trim().to_string();
            let last_text_err = st
                .last_error
                .take()
                .or_else(|| stderr.lines().last().map(|s| s.to_string()))
                .unwrap_or_default();
            let has_output = st.messages.iter().any(|m| m.role == Role::Assistant && m.has_visible_content());
            if code == Some(0) && has_output {
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Succeeded, error: None });
            } else {
                let err = if last_text_err.is_empty() {
                    format!("Claude Code 意外退出（code={:?}）", code)
                } else {
                    truncate_chars(&last_text_err, 400)
                };
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(err) });
            }
        }
    }
}

fn fail_turn(em: &mut super::Emitter, st: &mut ClaudeState, stdin: &mut Option<ChildStdin>, msg: String) {
    let _ = stdin;
    if !st.pending_perms.is_empty() {
        st.pending_perms.clear();
        em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: Vec::new() });
    }
    if !st.pending_forms.is_empty() {
        st.pending_forms.clear();
        em.emit(AgentEvent::Forms { key: em.key.clone(), forms: Vec::new() });
    }
    let m = truncate_chars(&msg, 400);
    em.emit(AgentEvent::Error { key: Some(em.key.clone()), message: m.clone() });
    em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(m) });
    st.finished = true;
}

fn write_json(stdin: &mut Option<ChildStdin>, v: &Value) {
    let Some(sin) = stdin.as_mut() else { return };
    let mut data = v.to_string();
    data.push('\n');
    let _ = sin.write_all(data.as_bytes());
    let _ = sin.flush();
}

fn control_response_frame(request_id: &str, payload: Value) -> Value {
    json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": payload }
    })
}

fn write_control_response(stdin: &mut Option<ChildStdin>, request_id: &str, payload: Value) {
    write_json(stdin, &control_response_frame(request_id, payload));
}

/// Build the `can_use_tool` allow/deny payload for a permission or plan request.
fn permission_payload(kind: PendingKind, decision: &str, input: &Value, suggestions: &Value) -> Value {
    match kind {
        PendingKind::Plan => match decision {
            "once" | "always" => {
                let has_suggestions = suggestions.as_array().map(|a| !a.is_empty()).unwrap_or(false);
                let upd = if has_suggestions {
                    suggestions.clone()
                } else {
                    json!([{ "type": "setMode", "mode": "acceptEdits", "destination": "session" }])
                };
                json!({ "behavior": "allow", "updatedInput": input, "updatedPermissions": upd })
            }
            "revise" => json!({
                "behavior": "deny",
                "message": "用户希望继续修改计划，请等待用户的下一条消息后再调整计划。"
            }),
            _ => json!({ "behavior": "deny", "message": "用户拒绝退出计划模式。" }),
        },
        PendingKind::Permission => match decision {
            "once" => json!({ "behavior": "allow", "updatedInput": input }),
            "always" => {
                let mut payload = json!({ "behavior": "allow", "updatedInput": input });
                if suggestions.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
                    payload["updatedPermissions"] = suggestions.clone();
                }
                payload
            }
            _ => json!({ "behavior": "deny", "message": "用户拒绝了该操作。" }),
        },
        PendingKind::Form => json!({ "behavior": "deny", "message": "用户跳过了提问。" }),
    }
}

/// Build the `AskUserQuestion` allow payload: `updatedInput` carries the answers keyed by question.
fn answers_payload(input: &Value, questions: &Value, answer: Option<&Value>) -> Value {
    let mut answers = serde_json::Map::new();
    if let Some(obj) = answer.and_then(|a| a.as_object()) {
        for (k, v) in obj {
            let s = match v {
                Value::String(s) => s.clone(),
                Value::Array(arr) => arr.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", "),
                Value::Bool(b) => b.to_string(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if !s.trim().is_empty() {
                answers.insert(k.clone(), Value::String(s));
            }
        }
    }
    let mut updated = if input.is_object() { input.clone() } else { json!({}) };
    if questions.is_array() {
        updated["questions"] = questions.clone();
    }
    updated["answers"] = Value::Object(answers);
    json!({ "behavior": "allow", "updatedInput": updated })
}

fn write_control_error(stdin: &mut Option<ChildStdin>, request_id: &str, error: &str) {
    write_json(stdin, &json!({
        "type": "control_response",
        "response": { "subtype": "error", "request_id": request_id, "error": error }
    }));
}

fn handle_cancel(v: &Value, st: &mut ClaudeState, em: &super::Emitter) {
    let rid = v.get("request_id").and_then(|x| x.as_str()).unwrap_or("");
    if rid.is_empty() {
        return;
    }
    let ui_id = format!("claude-{rid}");
    if st.pending.remove(&ui_id).is_none() {
        return;
    }
    let before_p = st.pending_perms.len();
    st.pending_perms.retain(|p| p.id != ui_id);
    if st.pending_perms.len() != before_p {
        em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
    }
    let before_f = st.pending_forms.len();
    st.pending_forms.retain(|f| f.id != ui_id);
    if st.pending_forms.len() != before_f {
        em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
    }
}

fn handle_control_request(v: &Value, st: &mut ClaudeState, stdin: &mut Option<ChildStdin>, em: &super::Emitter) {
    let rid = v.get("request_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let req = v.get("request").cloned().unwrap_or(Value::Null);
    let subtype = req.get("subtype").and_then(|x| x.as_str()).unwrap_or("");
    if rid.is_empty() {
        return;
    }
    match subtype {
        "can_use_tool" => {
            let tool = req.get("tool_name").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
            let input = req.get("input").cloned().unwrap_or_else(|| json!({}));
            let suggestions = req.get("permission_suggestions").cloned().unwrap_or(Value::Null);
            let ui_id = format!("claude-{rid}");
            if tool == "AskUserQuestion" {
                let questions = input.get("questions").cloned().unwrap_or_else(|| json!([]));
                let fields = build_form_fields(&questions);
                if fields.is_empty() {
                    write_control_response(stdin, &rid, json!({ "behavior": "deny", "message": "无法解析提问内容" }));
                    return;
                }
                let title = questions
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|q| q.get("header"))
                    .and_then(|h| h.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "需要你的选择".into());
                st.pending.insert(ui_id.clone(), PendingReq {
                    control_id: rid,
                    kind: PendingKind::Form,
                    input: input.clone(),
                    suggestions,
                    questions: questions.clone(),
                });
                st.pending_forms.push(FormRequest { id: ui_id, session_id: em.key.clone(), title, fields });
                em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
            } else if tool == "ExitPlanMode" {
                let plan = extract_plan(&input, &req);
                let message = req
                    .get("description")
                    .and_then(|x| x.as_str())
                    .map(|s| truncate_chars(s.trim(), 240))
                    .filter(|s| !s.is_empty());
                st.pending.insert(ui_id.clone(), PendingReq {
                    control_id: rid,
                    kind: PendingKind::Plan,
                    input: input.clone(),
                    suggestions,
                    questions: Value::Null,
                });
                st.pending_perms.push(PermissionRequest {
                    id: ui_id,
                    session_id: em.key.clone(),
                    action: "退出计划模式".into(),
                    resources: Vec::new(),
                    message,
                    kind: Some("plan".into()),
                    plan: Some(plan),
                });
                em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
            } else {
                let (action, resources) = describe_tool(&tool, &input);
                let message = req
                    .get("description")
                    .and_then(|x| x.as_str())
                    .or_else(|| req.get("decision_reason").and_then(|x| x.as_str()))
                    .map(|s| truncate_chars(s.trim(), 300))
                    .filter(|s| !s.is_empty());
                st.pending.insert(ui_id.clone(), PendingReq {
                    control_id: rid,
                    kind: PendingKind::Permission,
                    input: input.clone(),
                    suggestions,
                    questions: Value::Null,
                });
                st.pending_perms.push(PermissionRequest {
                    id: ui_id,
                    session_id: em.key.clone(),
                    action,
                    resources,
                    message,
                    kind: Some("permission".into()),
                    plan: None,
                });
                em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
            }
        }
        "hook_callback" => {
            // No hooks are registered by this host; refuse so the CLI does not wait on us.
            write_control_error(stdin, &rid, "hooks are not supported by this host");
        }
        _ => {
            write_control_error(stdin, &rid, "unsupported control request");
        }
    }
}

fn handle_cli_response(resp: CliResponse, st: &mut ClaudeState, stdin: &mut Option<ChildStdin>, em: &super::Emitter) {
    match resp {
        CliResponse::Permission { request_id, decision } => {
            let Some(p) = st.pending.remove(&request_id) else { return };
            st.pending_perms.retain(|x| x.id != request_id);
            em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
            let payload = permission_payload(p.kind, &decision, &p.input, &p.suggestions);
            write_control_response(stdin, &p.control_id, payload);
        }
        CliResponse::Form { form_id, answer } => {
            let Some(p) = st.pending.remove(&form_id) else { return };
            st.pending_forms.retain(|x| x.id != form_id);
            em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
            let payload = answers_payload(&p.input, &p.questions, Some(&answer));
            write_control_response(stdin, &p.control_id, payload);
        }
        CliResponse::FormDismiss { form_id } => {
            let Some(p) = st.pending.remove(&form_id) else { return };
            st.pending_forms.retain(|x| x.id != form_id);
            em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
            write_control_response(stdin, &p.control_id, json!({ "behavior": "deny", "message": "用户跳过了提问。" }));
        }
    }
}

/// Convert Claude `AskUserQuestion` questions into unified form fields. Field names are the
/// question text so the answer object can be forwarded as `answers[question]` unchanged.
fn build_form_fields(questions: &Value) -> Vec<FormFieldDef> {
    let mut fields = Vec::new();
    let Some(arr) = questions.as_array() else { return fields };
    for q in arr {
        let question = q.get("question").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if question.is_empty() {
            continue;
        }
        let header = q.get("header").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let multi = q.get("multiSelect").and_then(|x| x.as_bool()).unwrap_or(false);
        let options: Vec<String> = q
            .get("options")
            .and_then(|o| o.as_array())
            .map(|opts| {
                opts.iter()
                    .filter_map(|opt| {
                        let label = opt.get("label").and_then(|x| x.as_str()).unwrap_or("").trim();
                        if label.is_empty() { None } else { Some(label.to_string()) }
                    })
                    .collect()
            })
            .unwrap_or_default();
        fields.push(FormFieldDef {
            name: question.clone(),
            label: question,
            kind: if multi { "multiselect".into() } else { "select".into() },
            options,
            multiple: multi,
            required: true,
            description: header,
        });
    }
    fields
}

fn extract_plan(input: &Value, req: &Value) -> String {
    if let Some(p) = input.get("plan").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
        return p.to_string();
    }
    if let Some(p) = req.get("plan").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
        return p.to_string();
    }
    if let Some(d) = req.get("description").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
        return d.to_string();
    }
    String::new()
}

fn push_res(res: &mut Vec<String>, s: Option<&str>, max: usize) {
    if let Some(s) = s.map(str::trim).filter(|s| !s.is_empty()) {
        let t = truncate_chars(s, max);
        if !res.iter().any(|x| x == &t) {
            res.push(t);
        }
    }
}

/// Human-friendly action label and resource list for a `can_use_tool` request.
fn describe_tool(tool: &str, input: &Value) -> (String, Vec<String>) {
    let mut res: Vec<String> = Vec::new();
    let action = match tool {
        "Bash" | "PowerShell" => {
            push_res(&mut res, input.get("command").and_then(|x| x.as_str()), 200);
            push_res(&mut res, input.get("description").and_then(|x| x.as_str()), 120);
            "执行命令".to_string()
        }
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "FileEdit" | "FileWrite" => {
            push_res(
                &mut res,
                input
                    .get("file_path")
                    .or_else(|| input.get("notebook_path"))
                    .or_else(|| input.get("path"))
                    .and_then(|x| x.as_str()),
                160,
            );
            "修改文件".to_string()
        }
        "Read" | "FileRead" => {
            push_res(&mut res, input.get("file_path").or_else(|| input.get("path")).and_then(|x| x.as_str()), 160);
            "读取文件".to_string()
        }
        "WebFetch" => {
            push_res(&mut res, input.get("url").and_then(|x| x.as_str()), 160);
            "访问网页".to_string()
        }
        "WebSearch" => {
            push_res(&mut res, input.get("query").and_then(|x| x.as_str()), 160);
            "网络搜索".to_string()
        }
        "Glob" | "Grep" | "Search" => {
            push_res(&mut res, input.get("pattern").and_then(|x| x.as_str()), 120);
            push_res(&mut res, input.get("path").and_then(|x| x.as_str()), 120);
            "搜索文件".to_string()
        }
        "Task" | "Agent" => {
            push_res(&mut res, input.get("description").and_then(|x| x.as_str()), 120);
            "启动子代理".to_string()
        }
        "Skill" => {
            push_res(&mut res, input.get("skill").or_else(|| input.get("name")).and_then(|x| x.as_str()), 80);
            "调用技能".to_string()
        }
        "TodoWrite" | "TaskCreate" | "TaskUpdate" => "更新任务列表".to_string(),
        _ => {
            for key in ["command", "file_path", "path", "url", "query", "pattern", "description", "name"] {
                if let Some(s) = input.get(key).and_then(|x| x.as_str()) {
                    push_res(&mut res, Some(s), 160);
                    if res.len() >= 2 {
                        break;
                    }
                }
            }
            format!("调用工具 {tool}")
        }
    };
    (action, res)
}

fn handle_line_value(v: Value, em: &super::Emitter, st: &mut ClaudeState) {
    let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match ty {
        "system" => {
            if v.get("subtype").and_then(|s| s.as_str()) == Some("init") {
                if let Some(m) = v.get("model").and_then(|m| m.as_str()) {
                    if !m.is_empty() {
                        st.cli_model = m.to_string();
                    }
                }
            }
        }
        "stream_event" => {
            let ev = v.get("event").cloned().unwrap_or(Value::Null);
            let et = ev.get("type").and_then(|t| t.as_str()).unwrap_or("");
            match et {
                "message_start" => {
                    let m = ev.get("message").cloned().unwrap_or(Value::Null);
                    let mid = m.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let mid = if mid.is_empty() { format!("claude_msg_{}", st.messages.len()) } else { mid };
                    let model = m
                        .get("model")
                        .and_then(|x| x.as_str())
                        .map(|s| s.to_string())
                        .or_else(|| Some(st.cli_model.clone()));
                    if let Some(i) = st.messages.iter().position(|x| x.id == mid) {
                        st.messages[i].parts.clear();
                        st.msg_idx = Some(i);
                    } else {
                        st.messages.push(ChatMessage {
                            id: mid,
                            role: Role::Assistant,
                            created_at: now_ms(),
                            completed_at: None,
                            parts: Vec::new(),
                            agent: None,
                            model,
                            provider: Some("anthropic".into()),
                            tokens: None,
                            cost: 0.0,
                            error: None,
                            finish: None,
                            attachments: Vec::new(),
                            changed_files: Vec::new(),
                        });
                        st.msg_idx = Some(st.messages.len() - 1);
                    }
                    st.blocks.clear();
                }
                "content_block_start" => {
                    let Some(mi) = st.msg_idx else { return };
                    let index = ev.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                    let cb = ev.get("content_block").cloned().unwrap_or(Value::Null);
                    let btype = cb.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    let part_idx = st.messages[mi].parts.len();
                    match btype {
                        "text" => {
                            let init = cb.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            st.messages[mi].parts.push(Part::Text { text: init.clone() });
                            st.blocks.insert(index, ClaudeBlock { kind: BlockKind::Text, part_idx, buf: String::new() });
                            if !init.is_empty() {
                                em.emit(AgentEvent::Delta {
                                    key: em.key.clone(),
                                    message_id: st.messages[mi].id.clone(),
                                    reasoning: false,
                                    delta: init,
                                });
                            }
                        }
                        "thinking" => {
                            let init = cb.get("thinking").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            st.messages[mi].parts.push(Part::Reasoning { text: init.clone() });
                            st.blocks.insert(index, ClaudeBlock { kind: BlockKind::Thinking, part_idx, buf: String::new() });
                            if !init.is_empty() {
                                em.emit(AgentEvent::Delta {
                                    key: em.key.clone(),
                                    message_id: st.messages[mi].id.clone(),
                                    reasoning: true,
                                    delta: init,
                                });
                            }
                        }
                        "tool_use" => {
                            let id = cb.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            let name = cb.get("name").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
                            let start_input = cb
                                .get("input")
                                .cloned()
                                .filter(|x| x.is_object() && x.as_object().map(|o| !o.is_empty()).unwrap_or(false))
                                .unwrap_or(json!({}));
                            st.messages[mi].parts.push(Part::Tool(ToolPart {
                                id: id.clone(),
                                name,
                                status: ToolStatus::Running,
                                input: start_input,
                                output: String::new(),
                                error: None,
                                metadata: Value::Null,
                                created_at: Some(now_ms()),
                                completed_at: None,
                            }));
                            st.blocks.insert(index, ClaudeBlock { kind: BlockKind::Tool, part_idx, buf: String::new() });
                            st.tool_loc.insert(id, (mi, part_idx));
                        }
                        _ => {
                            st.blocks.insert(index, ClaudeBlock { kind: BlockKind::Text, part_idx, buf: String::new() });
                        }
                    }
                }
                "content_block_delta" => {
                    let Some(mi) = st.msg_idx else { return };
                    let index = ev.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                    let delta = ev.get("delta").cloned().unwrap_or(Value::Null);
                    let dtype = delta.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    let Some(blk) = st.blocks.get_mut(&index) else { return };
                    match dtype {
                        "text_delta" => {
                            let t = delta.get("text").and_then(|x| x.as_str()).unwrap_or("");
                            if let Some(Part::Text { text }) = st.messages[mi].parts.get_mut(blk.part_idx) {
                                text.push_str(t);
                            }
                            if !t.is_empty() {
                                em.emit(AgentEvent::Delta {
                                    key: em.key.clone(),
                                    message_id: st.messages[mi].id.clone(),
                                    reasoning: false,
                                    delta: t.to_string(),
                                });
                            }
                        }
                        "thinking_delta" => {
                            let t = delta.get("thinking").and_then(|x| x.as_str()).unwrap_or("");
                            if let Some(Part::Reasoning { text }) = st.messages[mi].parts.get_mut(blk.part_idx) {
                                text.push_str(t);
                            }
                            if !t.is_empty() {
                                em.emit(AgentEvent::Delta {
                                    key: em.key.clone(),
                                    message_id: st.messages[mi].id.clone(),
                                    reasoning: true,
                                    delta: t.to_string(),
                                });
                            }
                        }
                        "input_json_delta" => {
                            if let Some(pj) = delta.get("partial_json").and_then(|x| x.as_str()) {
                                blk.buf.push_str(pj);
                            }
                        }
                        _ => {}
                    }
                }
                "content_block_stop" => {
                    let Some(mi) = st.msg_idx else { return };
                    let index = ev.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                    if let Some(blk) = st.blocks.remove(&index) {
                        if blk.kind == BlockKind::Tool {
                            if let Some(Part::Tool(tp)) = st.messages[mi].parts.get_mut(blk.part_idx) {
                                if !blk.buf.trim().is_empty() {
                                    if let Ok(parsed) = serde_json::from_str::<Value>(&blk.buf) {
                                        tp.input = parsed;
                                    }
                                }
                                tp.status = ToolStatus::Running;
                            }
                            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
                        }
                    }
                }
                _ => {}
            }
        }
        "assistant" => {
            let m = v.get("message").cloned().unwrap_or(Value::Null);
            let mid = m.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if mid.is_empty() {
                return;
            }
            let mi = if let Some(i) = st.messages.iter().position(|x| x.id == mid) {
                i
            } else {
                st.messages.push(ChatMessage {
                    id: mid.clone(),
                    role: Role::Assistant,
                    created_at: now_ms(),
                    completed_at: None,
                    parts: Vec::new(),
                    agent: None,
                    model: None,
                    provider: Some("anthropic".into()),
                    tokens: None,
                    cost: 0.0,
                    error: None,
                    finish: None,
                    attachments: Vec::new(),
                    changed_files: Vec::new(),
                });
                st.messages.len() - 1
            };
            // rebuild canonical parts but keep tool statuses/results already tracked
            let prev_tools: HashMap<String, ToolPart> = st.messages[mi]
                .parts
                .iter()
                .filter_map(|p| if let Part::Tool(tp) = p { Some((tp.id.clone(), tp.clone())) } else { None })
                .collect();
            let mut parts: Vec<Part> = Vec::new();
            let content = m.get("content").and_then(|c| c.as_array()).cloned().unwrap_or_default();
            for c in content {
                match c.get("type").and_then(|x| x.as_str()).unwrap_or("") {
                    "text" => {
                        let t = c.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        if !t.trim().is_empty() {
                            parts.push(Part::Text { text: t });
                        }
                    }
                    "thinking" => {
                        let t = c.get("thinking").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        if !t.trim().is_empty() {
                            parts.push(Part::Reasoning { text: t });
                        }
                    }
                    "tool_use" => {
                        let id = c.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        let name = c.get("name").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
                        let input = c.get("input").cloned().unwrap_or(json!({}));
                        let mut tp = prev_tools.get(&id).cloned().unwrap_or(ToolPart {
                            id: id.clone(),
                            name,
                            status: ToolStatus::Running,
                            input: input.clone(),
                            output: String::new(),
                            error: None,
                            metadata: Value::Null,
                            created_at: Some(now_ms()),
                            completed_at: None,
                        });
                        tp.input = input;
                        if tp.status == ToolStatus::Pending {
                            tp.status = ToolStatus::Running;
                        }
                        st.tool_loc.insert(id, (mi, parts.len()));
                        parts.push(Part::Tool(tp));
                    }
                    _ => {}
                }
            }
            st.messages[mi].parts = parts;
            st.messages[mi].model = m
                .get("model")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(st.cli_model.clone()));
            if let Some(u) = m.get("usage") {
                st.messages[mi].tokens = Some(claude_tokens(u));
            }
            let stop = m.get("stop_reason").and_then(|x| x.as_str()).map(|s| s.to_string());
            if stop.as_deref() != Some("tool_use") {
                st.messages[mi].completed_at = Some(now_ms());
            }
            st.messages[mi].finish = stop.clone();
            st.msg_idx = Some(mi);
            // The CLI retries terminal API errors (quota / auth) with long backoff; surface them at once.
            // Only a standalone error message emitted by the CLI counts — never ordinary answer text.
            let sole_text = st.messages[mi].parts.len() == 1 && matches!(st.messages[mi].parts.first(), Some(Part::Text { .. }));
            let fatal = if sole_text && (stop.is_none() || stop.as_deref() == Some("end_turn")) {
                st.messages[mi].parts.iter().find_map(|p| {
                    if let Part::Text { text } = p {
                        let t = text.trim();
                        let cli_err = (t.starts_with("API Error: 403") || t.starts_with("API Error: 401"))
                            || (t.starts_with("API Error: ")
                                && (t.contains("Insufficient user balance")
                                    || t.contains("INSUFFICIENT_BALANCE")
                                    || t.contains("authentication_error")
                                    || t.contains("invalid x-api-key")
                                    || t.contains("credit balance is too low")));
                        if cli_err {
                            Some(truncate_chars(t, 400))
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                })
            } else {
                None
            };
            if let Some(e) = fatal {
                st.messages[mi].error = Some(e.clone());
                st.messages[mi].completed_at = Some(now_ms());
                em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(e) });
                st.finished = true;
                return;
            }
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "user" => {
            let m = v.get("message").cloned().unwrap_or(Value::Null);
            let content = m.get("content").cloned().unwrap_or(Value::Null);
            let mut touched = false;
            if let Value::Array(items) = content {
                for it in items {
                    if it.get("type").and_then(|x| x.as_str()) == Some("tool_result") {
                        let tid = it.get("tool_use_id").and_then(|x| x.as_str()).unwrap_or("");
                        let is_err = it.get("is_error").and_then(|x| x.as_bool()).unwrap_or(false);
                        let out = it.get("content").map(join_text).unwrap_or_default();
                        if let Some((mi, pi)) = st.tool_loc.get(tid).copied() {
                            if let Some(Part::Tool(tp)) = st.messages.get_mut(mi).and_then(|mm| mm.parts.get_mut(pi)) {
                                tp.output = out.clone();
                                tp.status = if is_err { ToolStatus::Error } else { ToolStatus::Completed };
                                if is_err {
                                    tp.error = Some(out);
                                }
                                tp.completed_at = Some(now_ms());
                                touched = true;
                            }
                        }
                    }
                }
            }
            if touched {
                em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
            }
        }
        "result" => {
            let is_err = v.get("is_error").and_then(|x| x.as_bool()).unwrap_or(false);
            let subtype = v.get("subtype").and_then(|x| x.as_str()).unwrap_or("success");
            let cost = v.get("total_cost_usd").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let tokens = v.get("usage").map(claude_tokens).unwrap_or_default();
            let last_mid = st
                .messages
                .iter()
                .rev()
                .find(|m| m.role == Role::Assistant)
                .map(|m| m.id.clone())
                .unwrap_or_else(|| "result".into());
            em.emit(AgentEvent::StepUsage {
                key: em.key.clone(),
                message_id: last_mid,
                tokens,
                cost,
                model: Some(st.cli_model.clone()),
            });
            if is_err || subtype != "success" {
                let mut msg = String::new();
                if let Some(r) = v.get("result").and_then(|x| x.as_str()) {
                    if !r.trim().is_empty() {
                        msg = r.trim().to_string();
                    }
                }
                if msg.is_empty() {
                    if let Some(arr) = v.get("errors").and_then(|x| x.as_array()) {
                        msg = arr.iter().filter_map(|e| e.as_str()).collect::<Vec<_>>().join("; ");
                    }
                }
                if msg.is_empty() {
                    msg = format!("Claude Code 执行失败（{subtype}）");
                }
                let short = truncate_chars(&msg, 400);
                if let Some(last) = st.messages.iter_mut().rev().find(|m| m.role == Role::Assistant) {
                    last.error = Some(short.clone());
                    last.completed_at = Some(now_ms());
                }
                em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(short) });
                st.finished = true;
            } else {
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Succeeded, error: None });
                st.finished = true;
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_fields_map_question_and_options() {
        let questions = json!([{
            "question": "Which database?",
            "header": "Database",
            "multiSelect": false,
            "options": [
                { "label": "PostgreSQL", "description": "Relational" },
                { "label": "SQLite", "description": "Embedded" }
            ]
        }, {
            "question": "Pick features",
            "header": "Features",
            "multiSelect": true,
            "options": [ { "label": "A", "description": "" }, { "label": "B", "description": "" } ]
        }]);
        let fields = build_form_fields(&questions);
        assert_eq!(fields.len(), 2);
        assert_eq!(fields[0].name, "Which database?");
        assert_eq!(fields[0].label, "Which database?");
        assert_eq!(fields[0].description, "Database");
        assert!(!fields[0].multiple);
        assert_eq!(fields[0].options, vec!["PostgreSQL", "SQLite"]);
        assert!(fields[1].multiple);
        assert_eq!(fields[1].kind, "multiselect");
    }

    #[test]
    fn tool_descriptions_are_friendly() {
        let (a, r) = describe_tool("Bash", &json!({"command": "cargo test", "description": "run tests"}));
        assert_eq!(a, "执行命令");
        assert_eq!(r[0], "cargo test");
        let (a, r) = describe_tool("Write", &json!({"file_path": "src/main.rs"}));
        assert_eq!(a, "修改文件");
        assert_eq!(r, vec!["src/main.rs"]);
        let (a, _) = describe_tool("SomeMcp", &json!({}));
        assert_eq!(a, "调用工具 SomeMcp");
    }

    #[test]
    fn permission_payloads_follow_control_protocol() {
        let input = json!({ "command": "cargo test" });
        let allow = permission_payload(PendingKind::Permission, "once", &input, &Value::Null);
        assert_eq!(allow, json!({ "behavior": "allow", "updatedInput": input }));
        let deny = permission_payload(PendingKind::Permission, "reject", &input, &Value::Null);
        assert_eq!(deny["behavior"], "deny");
        assert!(deny["message"].as_str().unwrap().contains("拒绝"));
        let sugg = json!([{ "type": "addRules", "rules": ["Bash(cargo test)"] }]);
        let always = permission_payload(PendingKind::Permission, "always", &input, &sugg);
        assert_eq!(always["updatedPermissions"], sugg);
        // Plan approval without suggestions falls back to switching to acceptEdits.
        let plan = permission_payload(PendingKind::Plan, "once", &json!({"plan": "# p"}), &Value::Null);
        assert_eq!(plan["behavior"], "allow");
        assert_eq!(plan["updatedPermissions"][0]["type"], "setMode");
        assert_eq!(plan["updatedPermissions"][0]["mode"], "acceptEdits");
        let revise = permission_payload(PendingKind::Plan, "revise", &Value::Null, &Value::Null);
        assert_eq!(revise["behavior"], "deny");
        assert!(revise["message"].as_str().unwrap().contains("修改计划"));
    }

    #[test]
    fn answers_payload_maps_question_text_to_labels() {
        let input = json!({
            "questions": [
                { "question": "Which db?", "header": "DB", "options": [{"label": "SQLite"}], "multiSelect": false },
                { "question": "Features?", "header": "F", "options": [{"label": "A"}, {"label": "B"}], "multiSelect": true }
            ]
        });
        let questions = input["questions"].clone();
        let answer = json!({ "Which db?": "SQLite", "Features?": ["A", "B"] });
        let payload = answers_payload(&input, &questions, Some(&answer));
        assert_eq!(payload["behavior"], "allow");
        assert_eq!(payload["updatedInput"]["answers"]["Which db?"], "SQLite");
        assert_eq!(payload["updatedInput"]["answers"]["Features?"], "A, B");
        assert_eq!(payload["updatedInput"]["questions"], questions);
        let frame = control_response_frame("req-1", payload);
        assert_eq!(frame["type"], "control_response");
        assert_eq!(frame["response"]["subtype"], "success");
        assert_eq!(frame["response"]["request_id"], "req-1");
    }

    #[test]
    fn plan_extraction_prefers_plan_input() {
        let plan = extract_plan(&json!({"plan": "# Plan\n- step"}), &json!({"description": "Exit plan mode?"}));
        assert!(plan.starts_with("# Plan"));
        let fallback = extract_plan(&json!({}), &json!({"description": "fallback text"}));
        assert_eq!(fallback, "fallback text");
    }
}
