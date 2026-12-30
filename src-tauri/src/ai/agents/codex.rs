//! Codex CLI app-server (JSON-RPC over stdio) adapter.
//!
//! Runs `codex app-server --stdio` and drives one turn per process:
//! `initialize` → `thread/start` or `thread/resume` → `turn/start`, while answering
//! server requests for command/file approvals, extra permissions and `request_user_input`
//! questions. Plan collaboration mode ends with a plan approval card before the turn settles.

use super::{finish_process, join_text, CliResponse, CliTurnRequest, Emitter, TurnCtx};
use crate::ai::types::*;
use crate::ai::opencode::{AgentEvent, TurnOutcome};
use crate::ai::permission;
use crate::ai::util::{now_ms, truncate_chars};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::ChildStdout;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::Arc;
use std::time::Duration;

/// Token breakdown from an app-server `TokenUsageBreakdown` (`inputTokens`, `cachedInputTokens`,
/// `outputTokens`, `reasoningOutputTokens`). Cached and reasoning tokens are split out so they
/// match the OpenAI-style accounting used elsewhere.
pub(super) fn codex_token_breakdown(v: &Value) -> TokenUsage {
    let g = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let input_total = g("inputTokens");
    let cached = g("cachedInputTokens");
    let output_total = g("outputTokens");
    let reasoning = g("reasoningOutputTokens");
    TokenUsage {
        input: input_total.saturating_sub(cached),
        output: output_total.saturating_sub(reasoning),
        reasoning,
        cache_read: cached,
        cache_write: 0,
    }
}

/// Legacy `codex exec --json` token usage shape used when reading rollout history.
pub(super) fn codex_usage(v: &Value) -> TokenUsage {
    let g = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let input_total = g("input_tokens");
    let cached = g("cached_input_tokens");
    let output_total = g("output_tokens");
    let reasoning = g("reasoning_output_tokens");
    TokenUsage {
        input: input_total.saturating_sub(cached),
        output: output_total.saturating_sub(reasoning),
        reasoning,
        cache_read: cached,
        cache_write: 0,
    }
}

/// Text of a rollout reasoning item (`text` or `summary` array), used by the history loader.
pub(super) fn codex_item_text(item: &Value) -> String {
    if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
        return t.to_string();
    }
    if let Some(arr) = item.get("summary").and_then(|x| x.as_array()) {
        return arr
            .iter()
            .filter_map(|s| s.get("text").and_then(|t| t.as_str()).or_else(|| s.as_str()))
            .collect::<Vec<_>>()
            .join("\n");
    }
    String::new()
}

fn map_codex_status(s: &str) -> ToolStatus {
    match s {
        "completed" | "success" => ToolStatus::Completed,
        "failed" | "declined" | "error" => ToolStatus::Error,
        "inProgress" | "in_progress" | "running" => ToolStatus::Running,
        _ => ToolStatus::Pending,
    }
}

struct PendingReq {
    control_id: Value,
    method: String,
    params: Value,
}

struct CodexState {
    messages: Vec<ChatMessage>,
    /// `item id → message index` for agentMessage / reasoning items.
    msg_loc: HashMap<String, usize>,
    /// `item id → (message index, part index)` for tool-like items.
    tool_loc: HashMap<String, (usize, usize)>,
    /// Dedicated assistant message holding this turn's tool parts.
    step_msg: Option<usize>,
    tool_names: HashMap<String, String>,
    last_error: Option<String>,
    finished: bool,
    got_message: bool,
    bound: bool,
    model: String,
    title: String,
    cwd: String,
    plan_mode: bool,
    plan_text: String,
    usage: Option<TokenUsage>,
    pending: HashMap<String, PendingReq>,
    pending_perms: Vec<PermissionRequest>,
    pending_forms: Vec<FormRequest>,
    plan_wait: Option<String>,
    seq: u64,
}

impl CodexState {
    fn new_assistant_msg(&mut self, id: String, provider: &str) -> usize {
        self.messages.push(ChatMessage {
            id,
            role: Role::Assistant,
            created_at: now_ms(),
            completed_at: None,
            parts: Vec::new(),
            agent: None,
            model: Some(self.model.clone()),
            provider: Some(provider.into()),
            tokens: None,
            cost: 0.0,
            error: None,
            finish: None,
            attachments: Vec::new(),
            changed_files: Vec::new(),
        });
        self.messages.len() - 1
    }

    /// Find or create an assistant message keyed by item id. `reasoning` selects the part kind.
    fn ensure_msg(&mut self, key: &str, fallback_id: String, reasoning: bool) -> usize {
        if let Some(&mi) = self.msg_loc.get(key) {
            return mi;
        }
        let mid = if key.is_empty() { fallback_id } else { key.to_string() };
        let mi = self.new_assistant_msg(mid, "openai");
        if reasoning {
            self.messages[mi].parts.push(Part::Reasoning { text: String::new() });
        } else {
            self.messages[mi].parts.push(Part::Text { text: String::new() });
        }
        self.msg_loc.insert(key.to_string(), mi);
        mi
    }

    fn ensure_step_msg(&mut self) -> usize {
        if let Some(i) = self.step_msg {
            if i < self.messages.len() {
                return i;
            }
        }
        let i = self.new_assistant_msg(format!("codex-step-{}", uuid::Uuid::new_v4().simple()), "openai");
        self.step_msg = Some(i);
        i
    }

    fn ensure_tool(&mut self, item_id: &str, name: &str, input: Value) -> (usize, usize) {
        if let Some(&(mi, pi)) = self.tool_loc.get(item_id) {
            if let Some(Part::Tool(tp)) = self.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                if tp.input.is_null() || tp.input == json!({}) {
                    tp.input = input;
                }
                tp.name = name.to_string();
            }
            return (mi, pi);
        }
        let mi = self.ensure_step_msg();
        self.messages[mi].parts.push(Part::Tool(ToolPart {
            id: item_id.to_string(),
            name: name.to_string(),
            status: ToolStatus::Running,
            input,
            output: String::new(),
            error: None,
            metadata: Value::Null,
            created_at: Some(now_ms()),
            completed_at: None,
        }));
        let pi = self.messages[mi].parts.len() - 1;
        self.tool_loc.insert(item_id.to_string(), (mi, pi));
        self.tool_names.insert(item_id.to_string(), name.to_string());
        (mi, pi)
    }

    fn with_tool<F: FnOnce(&mut ToolPart)>(&mut self, item_id: &str, f: F) {
        if let Some(&(mi, pi)) = self.tool_loc.get(item_id) {
            if let Some(Part::Tool(tp)) = self.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                f(tp);
            }
        }
    }
}

pub(super) fn run_codex_turn(ctx: TurnCtx, req: &CliTurnRequest) {
    let TurnCtx { mut em, title, prompt, stdout, mut stdin, child_arc, cancelled, stderr_buf, mut responses, .. } = ctx;
    let model = req.model.clone().unwrap_or_default();
    let mode = permission::normalize(CliKind::Codex, req.sandbox_mode.as_deref().unwrap_or("workspace-write"));
    let plan_mode = mode == "plan";
    let sandbox = if plan_mode { "read-only" } else { mode };
    let approval = if sandbox == "danger-full-access" { "never" } else { "on-request" };
    let effort = req.effort.clone().map(|e| e.trim().to_string()).filter(|e| crate::ai::cli_models::is_valid_effort(e));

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
    let is_new = req.session_id.is_none();
    em.emit(AgentEvent::TurnStarted { key: em.key.clone(), message_id: None });
    em.emit(AgentEvent::Messages { key: em.key.clone(), messages: messages.clone() });

    let mut st = CodexState {
        messages,
        msg_loc: HashMap::new(),
        tool_loc: HashMap::new(),
        step_msg: None,
        tool_names: HashMap::new(),
        last_error: None,
        finished: false,
        got_message: false,
        bound: !is_new,
        model: model.clone(),
        title,
        cwd: req.cwd.clone(),
        plan_mode,
        plan_text: String::new(),
        usage: None,
        pending: HashMap::new(),
        pending_perms: Vec::new(),
        pending_forms: Vec::new(),
        plan_wait: None,
        seq: 0,
    };

    let fail = |em: &mut Emitter, st: &mut CodexState, msg: String| {
        clear_cards(st, em);
        let short = truncate_chars(&msg, 400);
        st.last_error = Some(short.clone());
        em.emit(AgentEvent::Error { key: Some(em.key.clone()), message: short.clone() });
        em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(short) });
        st.finished = true;
    };

    let Some(out) = stdout else {
        fail(&mut em, &mut st, "Codex 标准输出不可用".into());
        let _ = finish_process(&child_arc);
        return;
    };
    let (line_tx, line_rx) = std::sync::mpsc::channel::<String>();
    spawn_stdout_reader(out, line_tx);

    // ---- initialize ----
    let init = rpc_call(
        &mut stdin, &line_rx, &mut st, &mut em, &cancelled,
        "initialize",
        json!({
            "clientInfo": { "name": "covibe-hub", "title": "Covibe Hub", "version": env!("CARGO_PKG_VERSION") },
            "capabilities": { "experimentalApi": true }
        }),
        false,
    );
    if let Err(e) = init {
        if e != "__cancelled__" {
            fail(&mut em, &mut st, format!("Codex 初始化失败：{e}"));
        } else {
            em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
            st.finished = true;
        }
        drop(stdin.take());
        let _ = finish_process(&child_arc);
        return;
    }
    write_json(&mut stdin, &json!({ "jsonrpc": "2.0", "method": "initialized" }));

    // ---- thread/start or thread/resume ----
    let mut resolved_model = st.model.clone();
    let mut resolved_effort = effort.clone();
    let thread_result = if let Some(sid) = req.session_id.as_deref() {
        let mut params = json!({
            "threadId": sid,
            "cwd": st.cwd,
            "approvalPolicy": approval,
            "sandbox": sandbox,
        });
        if !st.model.is_empty() {
            params["model"] = json!(st.model);
        }
        match rpc_call(&mut stdin, &line_rx, &mut st, &mut em, &cancelled, "thread/resume", params, false) {
            Ok(v) => Ok(v),
            Err(e) if e != "__cancelled__" => {
                // Resume failed (deleted / incompatible thread): fall back to a fresh thread.
                st.bound = false;
                let mut p = json!({ "cwd": st.cwd, "approvalPolicy": approval, "sandbox": sandbox });
                if !st.model.is_empty() {
                    p["model"] = json!(st.model);
                }
                rpc_call(&mut stdin, &line_rx, &mut st, &mut em, &cancelled, "thread/start", p, false)
            }
            Err(e) => Err(e),
        }
    } else {
        let mut p = json!({ "cwd": st.cwd, "approvalPolicy": approval, "sandbox": sandbox });
        if !st.model.is_empty() {
            p["model"] = json!(st.model);
        }
        rpc_call(&mut stdin, &line_rx, &mut st, &mut em, &cancelled, "thread/start", p, false)
    };
    let thread_res = match thread_result {
        Ok(v) => v,
        Err(e) => {
            if e == "__cancelled__" {
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
            } else {
                fail(&mut em, &mut st, format!("Codex 创建线程失败：{e}"));
            }
            drop(stdin.take());
            let _ = finish_process(&child_arc);
            return;
        }
    };
    let thread_id = thread_res
        .pointer("/thread/id")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .or_else(|| req.session_id.clone())
        .unwrap_or_default();
    if let Some(m) = thread_res.get("model").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
        if resolved_model.is_empty() {
            resolved_model = m.to_string();
        }
        st.model = m.to_string();
    }
    if resolved_effort.is_none() {
        if let Some(e) = thread_res.get("reasoningEffort").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
            resolved_effort = Some(e.to_string());
        }
    }
    if !st.bound && !thread_id.is_empty() {
        st.bound = true;
        em.bind(SessionRef {
            id: thread_id.clone(),
            cli: "codex".into(),
            project_path: st.cwd.clone(),
            title: st.title.clone(),
            created_at: now_ms(),
            updated_at: now_ms(),
            parent_id: None,
            cost: 0.0,
            tokens: TokenUsage::default(),
        });
    }

    // ---- turn/start ----
    let mut turn_params = json!({
        "threadId": thread_id,
        "input": [{ "type": "text", "text": prompt }],
        "cwd": st.cwd,
        "approvalPolicy": approval,
    });
    if !resolved_model.is_empty() {
        turn_params["model"] = json!(resolved_model);
    }
    if let Some(e) = &resolved_effort {
        turn_params["effort"] = json!(e);
    }
    if !resolved_model.is_empty() {
        turn_params["collaborationMode"] = json!({
            "mode": if plan_mode { "plan" } else { "default" },
            "settings": {
                "model": resolved_model,
                "reasoning_effort": resolved_effort,
                "developer_instructions": Value::Null
            }
        });
    }
    if let Err(e) = rpc_call(&mut stdin, &line_rx, &mut st, &mut em, &cancelled, "turn/start", turn_params, true) {
        if e == "__cancelled__" {
            em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
        } else {
            fail(&mut em, &mut st, format!("Codex 启动回合失败：{e}"));
        }
        drop(stdin.take());
        let _ = finish_process(&child_arc);
        return;
    }

    // ---- event loop ----
    loop {
        if let Some(rx) = responses.as_mut() {
            while let Ok(resp) = rx.try_recv() {
                handle_cli_response(resp, &mut st, &mut stdin, &em);
            }
        }
        match line_rx.recv_timeout(Duration::from_millis(40)) {
            Ok(line) => {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    dispatch_message(v, &mut stdin, &mut st, &em);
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
    // Late responses arriving right as the turn settles.
    if let Some(rx) = responses.as_mut() {
        while let Ok(resp) = rx.try_recv() {
            handle_cli_response(resp, &mut st, &mut stdin, &em);
        }
    }

    drop(stdin.take());
    let code = finish_process(&child_arc);
    clear_cards(&mut st, &em);
    if !st.finished {
        if cancelled.load(Ordering::SeqCst) {
            em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
        } else if code == Some(0) && st.got_message {
            emit_usage(&mut st, &em);
            em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Succeeded, error: None });
        } else {
            let stderr = stderr_buf.lock().trim().to_string();
            let err = st
                .last_error
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| stderr.lines().rev().find(|l| !l.trim().is_empty()).map(|s| s.to_string()))
                .unwrap_or_else(|| format!("Codex 异常退出（code={:?}）", code));
            em.emit(AgentEvent::TurnEnded {
                key: em.key.clone(),
                outcome: TurnOutcome::Failed,
                error: Some(truncate_chars(&err, 400)),
            });
        }
    }
}

fn spawn_stdout_reader(out: ChildStdout, tx: std::sync::mpsc::Sender<String>) {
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
                    if tx.send(l.to_string()).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

fn write_json(stdin: &mut Option<std::process::ChildStdin>, v: &Value) {
    let Some(sin) = stdin.as_mut() else { return };
    let mut data = v.to_string();
    data.push('\n');
    let _ = sin.write_all(data.as_bytes());
    let _ = sin.flush();
}

fn write_rpc_result(stdin: &mut Option<std::process::ChildStdin>, id: &Value, result: Value) {
    write_json(stdin, &json!({ "jsonrpc": "2.0", "id": id, "result": result }));
}

fn write_rpc_error(stdin: &mut Option<std::process::ChildStdin>, id: &Value, code: i64, message: &str) {
    write_json(stdin, &json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }));
}

/// Send one client request and pump incoming frames until its response arrives.
fn rpc_call(
    stdin: &mut Option<std::process::ChildStdin>,
    rx: &std::sync::mpsc::Receiver<String>,
    st: &mut CodexState,
    em: &mut Emitter,
    cancelled: &Arc<AtomicBool>,
    method: &str,
    params: Value,
    allow_turn_events: bool,
) -> Result<Value, String> {
    st.seq += 1;
    let id = st.seq;
    write_json(stdin, &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
    loop {
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(line) => {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                let is_response = v.get("method").is_none() && v.get("id").is_some();
                if is_response && v.get("id").and_then(|x| x.as_u64()) == Some(id) {
                    if let Some(err) = v.get("error").filter(|e| !e.is_null()) {
                        let msg = err
                            .get("message")
                            .and_then(|m| m.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| err.to_string());
                        return Err(msg);
                    }
                    return Ok(v.get("result").cloned().unwrap_or(Value::Null));
                }
                if allow_turn_events && v.get("method").is_some() {
                    dispatch_message(v, stdin, st, em);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if cancelled.load(Ordering::SeqCst) {
                    return Err("__cancelled__".into());
                }
            }
            Err(RecvTimeoutError::Disconnected) => return Err("Codex app-server 已退出".into()),
        }
    }
}

fn clear_cards(st: &mut CodexState, em: &Emitter) {
    if !st.pending_perms.is_empty() || st.plan_wait.is_some() {
        st.pending_perms.clear();
        em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: Vec::new() });
    }
    if !st.pending_forms.is_empty() {
        st.pending_forms.clear();
        em.emit(AgentEvent::Forms { key: em.key.clone(), forms: Vec::new() });
    }
}

fn emit_usage(st: &mut CodexState, em: &Emitter) {
    if let Some(tokens) = st.usage.take() {
        let last_mid = st
            .messages
            .iter()
            .rev()
            .find(|m| m.role == Role::Assistant)
            .map(|m| m.id.clone())
            .unwrap_or_else(|| "turn".into());
        em.emit(AgentEvent::StepUsage {
            key: em.key.clone(),
            message_id: last_mid,
            tokens,
            cost: 0.0,
            model: if st.model.is_empty() { None } else { Some(st.model.clone()) },
        });
    }
}

fn settle_message(st: &mut CodexState, id: &str) {
    if let Some(&mi) = st.msg_loc.get(id) {
        if let Some(m) = st.messages.get_mut(mi) {
            if m.completed_at.is_none() {
                m.completed_at = Some(now_ms());
            }
        }
    }
}

fn dispatch_message(v: Value, stdin: &mut Option<std::process::ChildStdin>, st: &mut CodexState, em: &Emitter) {
    let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
    let has_id = v.get("id").map(|x| !x.is_null()).unwrap_or(false);
    if method.is_empty() {
        return;
    }
    let params = v.get("params").cloned().unwrap_or(Value::Null);
    if has_id {
        let id = v.get("id").cloned().unwrap_or(Value::Null);
        handle_server_request(id, &method, params, stdin, st, em);
    } else {
        handle_notification(&method, params, st, em);
    }
}

fn rid_string(id: &Value) -> String {
    match id {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn push_res(res: &mut Vec<String>, s: Option<&str>, max: usize) {
    if let Some(s) = s.map(str::trim).filter(|s| !s.is_empty()) {
        let t = truncate_chars(s, max);
        if !res.iter().any(|x| x == &t) {
            res.push(t);
        }
    }
}

fn describe_permissions(params: &Value) -> Vec<String> {
    let mut res = Vec::new();
    let perms = params.get("permissions").cloned().unwrap_or(Value::Null);
    if let Some(fs) = perms.get("fileSystem") {
        if let Some(entries) = fs.get("entries").and_then(|x| x.as_array()) {
            for e in entries {
                let access = e.get("access").and_then(|x| x.as_str()).unwrap_or("read");
                let path = e
                    .pointer("/path/path")
                    .or_else(|| e.pointer("/path/pattern"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("");
                if !path.is_empty() {
                    push_res(&mut res, Some(&format!("{access} · {path}")), 180);
                }
            }
        }
        for key in ["read", "write"] {
            if let Some(arr) = fs.get(key).and_then(|x| x.as_array()) {
                for p in arr {
                    if let Some(s) = p.as_str() {
                        push_res(&mut res, Some(&format!("{key} · {s}")), 180);
                    }
                }
            }
        }
    }
    if perms.pointer("/network/enabled").and_then(|x| x.as_bool()) == Some(true) {
        push_res(&mut res, Some("网络访问"), 60);
    }
    push_res(&mut res, params.get("cwd").and_then(|x| x.as_str()), 160);
    res
}

fn handle_server_request(
    id: Value,
    method: &str,
    params: Value,
    stdin: &mut Option<std::process::ChildStdin>,
    st: &mut CodexState,
    em: &Emitter,
) {
    match method {
        "item/commandExecution/requestApproval" => {
            let ui_id = format!("codex-req-{}", rid_string(&id));
            let mut resources = Vec::new();
            push_res(&mut resources, params.get("command").and_then(|x| x.as_str()), 200);
            push_res(&mut resources, params.get("cwd").and_then(|x| x.as_str()), 160);
            let message = params
                .get("reason")
                .and_then(|x| x.as_str())
                .map(|s| truncate_chars(s.trim(), 300))
                .filter(|s| !s.is_empty());
            st.pending.insert(ui_id.clone(), PendingReq { control_id: id, method: method.to_string(), params: params.clone() });
            st.pending_perms.push(PermissionRequest {
                id: ui_id,
                session_id: em.key.clone(),
                action: "执行命令".into(),
                resources,
                message,
                kind: Some("permission".into()),
                plan: None,
            });
            em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
        }
        "item/fileChange/requestApproval" => {
            let ui_id = format!("codex-req-{}", rid_string(&id));
            let mut resources = Vec::new();
            if let Some(item_id) = params.get("itemId").and_then(|x| x.as_str()) {
                if let Some(&(mi, pi)) = st.tool_loc.get(item_id) {
                    if let Some(Part::Tool(tp)) = st.messages.get(mi).and_then(|m| m.parts.get(pi)) {
                        if let Some(changes) = tp.input.get("changes").and_then(|c| c.as_array()) {
                            for c in changes {
                                push_res(&mut resources, c.get("path").and_then(|x| x.as_str()), 160);
                            }
                        }
                    }
                }
            }
            if resources.is_empty() {
                if let Some(root) = params.get("grantRoot").and_then(|x| x.as_str()) {
                    push_res(&mut resources, Some(&format!("写入根目录 {root}")), 180);
                }
            }
            let message = params
                .get("reason")
                .and_then(|x| x.as_str())
                .map(|s| truncate_chars(s.trim(), 300))
                .filter(|s| !s.is_empty());
            st.pending.insert(ui_id.clone(), PendingReq { control_id: id, method: method.to_string(), params: params.clone() });
            st.pending_perms.push(PermissionRequest {
                id: ui_id,
                session_id: em.key.clone(),
                action: "修改文件".into(),
                resources,
                message,
                kind: Some("permission".into()),
                plan: None,
            });
            em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
        }
        "item/permissions/requestApproval" => {
            let ui_id = format!("codex-req-{}", rid_string(&id));
            let resources = describe_permissions(&params);
            let message = params
                .get("reason")
                .and_then(|x| x.as_str())
                .map(|s| truncate_chars(s.trim(), 300))
                .filter(|s| !s.is_empty());
            st.pending.insert(ui_id.clone(), PendingReq { control_id: id, method: method.to_string(), params: params.clone() });
            st.pending_perms.push(PermissionRequest {
                id: ui_id,
                session_id: em.key.clone(),
                action: "申请额外权限".into(),
                resources,
                message,
                kind: Some("permission".into()),
                plan: None,
            });
            em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
        }
        "item/tool/requestUserInput" => {
            let ui_id = format!("codex-req-{}", rid_string(&id));
            let questions = params.get("questions").cloned().unwrap_or_else(|| json!([]));
            let fields = build_codex_form_fields(&questions);
            if fields.is_empty() {
                write_rpc_result(stdin, &id, json!({ "answers": {} }));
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
            st.pending.insert(ui_id.clone(), PendingReq { control_id: id, method: method.to_string(), params: params.clone() });
            st.pending_forms.push(FormRequest { id: ui_id, session_id: em.key.clone(), title, fields });
            em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
        }
        "applyPatchApproval" | "execCommandApproval" => {
            let ui_id = format!("codex-req-{}", rid_string(&id));
            let (action, resources) = if method == "applyPatchApproval" {
                let mut res = Vec::new();
                if let Some(obj) = params.get("fileChanges").and_then(|x| x.as_object()) {
                    for k in obj.keys() {
                        push_res(&mut res, Some(k), 160);
                    }
                }
                ("修改文件", res)
            } else {
                let mut res = Vec::new();
                let cmd = params
                    .get("command")
                    .and_then(|c| c.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "))
                    .or_else(|| params.get("command").and_then(|x| x.as_str()).map(|s| s.to_string()))
                    .unwrap_or_default();
                push_res(&mut res, Some(&cmd), 200);
                push_res(&mut res, params.get("cwd").and_then(|x| x.as_str()), 160);
                ("执行命令", res)
            };
            let message = params
                .get("reason")
                .and_then(|x| x.as_str())
                .map(|s| truncate_chars(s.trim(), 300))
                .filter(|s| !s.is_empty());
            st.pending.insert(ui_id.clone(), PendingReq { control_id: id, method: method.to_string(), params: params.clone() });
            st.pending_perms.push(PermissionRequest {
                id: ui_id,
                session_id: em.key.clone(),
                action: action.into(),
                resources,
                message,
                kind: Some("permission".into()),
                plan: None,
            });
            em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
        }
        "mcpServer/elicitation/request" => {
            // Not rendered as a card yet: decline so the MCP server can move on.
            write_rpc_result(stdin, &id, json!({ "action": "decline" }));
        }
        "item/tool/call" => write_rpc_error(stdin, &id, -32601, "dynamic tools are not supported by this host"),
        _ => write_rpc_error(stdin, &id, -32601, "unsupported server request"),
    }
}

fn build_codex_form_fields(questions: &Value) -> Vec<FormFieldDef> {
    let mut fields = Vec::new();
    let Some(arr) = questions.as_array() else { return fields };
    for q in arr {
        let id = q.get("id").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let question = q.get("question").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if id.is_empty() && question.is_empty() {
            continue;
        }
        let name = if id.is_empty() { question.clone() } else { id };
        let header = q.get("header").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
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
        let kind = if options.is_empty() { "text" } else { "select" };
        fields.push(FormFieldDef {
            name,
            label: question,
            kind: kind.into(),
            options,
            multiple: false,
            required: true,
            description: header,
        });
    }
    fields
}

fn handle_cli_response(resp: CliResponse, st: &mut CodexState, stdin: &mut Option<std::process::ChildStdin>, em: &Emitter) {
    match resp {
        CliResponse::Permission { request_id, decision } => {
            if st.plan_wait.as_deref() == Some(request_id.as_str()) {
                st.plan_wait = None;
                st.pending_perms.retain(|p| p.id != request_id);
                em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: Vec::new() });
                // Whether approved, revised or rejected the turn is over; on approval the UI
                // dispatches a follow-up turn in the post-plan mode.
                settle_message(st, "");
                emit_usage(st, em);
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Succeeded, error: None });
                st.finished = true;
                return;
            }
            let Some(p) = st.pending.remove(&request_id) else { return };
            st.pending_perms.retain(|x| x.id != request_id);
            em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
            let result = approval_result(&p.method, &decision, &p.params);
            write_rpc_result(stdin, &p.control_id, result);
        }
        CliResponse::Form { form_id, answer } => {
            let Some(p) = st.pending.remove(&form_id) else { return };
            st.pending_forms.retain(|x| x.id != form_id);
            em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
            let answers = build_codex_answers(&p.params, Some(&answer));
            write_rpc_result(stdin, &p.control_id, json!({ "answers": answers }));
        }
        CliResponse::FormDismiss { form_id } => {
            let Some(p) = st.pending.remove(&form_id) else { return };
            st.pending_forms.retain(|x| x.id != form_id);
            em.emit(AgentEvent::Forms { key: em.key.clone(), forms: st.pending_forms.clone() });
            let answers = build_codex_answers(&p.params, None);
            write_rpc_result(stdin, &p.control_id, json!({ "answers": answers }));
        }
    }
}

/// Map a UI decision (`once` | `always` | `reject`) onto the app-server's response payload.
fn approval_result(method: &str, decision: &str, params: &Value) -> Value {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            let d = match decision {
                "once" => "accept",
                "always" => "acceptForSession",
                _ => "decline",
            };
            json!({ "decision": d })
        }
        "item/permissions/requestApproval" => match decision {
            "once" => json!({ "permissions": params.get("permissions").cloned().unwrap_or(json!({})), "scope": "turn" }),
            "always" => json!({ "permissions": params.get("permissions").cloned().unwrap_or(json!({})), "scope": "session" }),
            _ => json!({ "permissions": {}, "scope": "turn" }),
        },
        "applyPatchApproval" | "execCommandApproval" => {
            let d = match decision {
                "once" => "approved",
                "always" => "approved_for_session",
                _ => "denied",
            };
            json!({ "decision": d })
        }
        _ => json!({}),
    }
}

fn build_codex_answers(params: &Value, answer: Option<&Value>) -> Value {
    let mut map = serde_json::Map::new();
    let questions = params.get("questions").and_then(|q| q.as_array());
    if let Some(arr) = questions {
        for q in arr {
            let Some(qid) = q.get("id").and_then(|x| x.as_str()) else { continue };
            let mut vals: Vec<String> = Vec::new();
            if let Some(ans) = answer.and_then(|a| a.get(qid)) {
                match ans {
                    Value::String(s) => {
                        let t = s.trim();
                        if !t.is_empty() {
                            vals.push(t.to_string());
                        }
                    }
                    Value::Array(items) => {
                        for it in items {
                            if let Some(s) = it.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                                vals.push(s.to_string());
                            }
                        }
                    }
                    Value::Number(n) => vals.push(n.to_string()),
                    Value::Bool(b) => vals.push(b.to_string()),
                    _ => {}
                }
            }
            map.insert(qid.to_string(), json!({ "answers": vals }));
        }
    }
    Value::Object(map)
}

fn handle_notification(method: &str, params: Value, st: &mut CodexState, em: &Emitter) {
    match method {
        "item/started" | "item/completed" => {
            let done = method == "item/completed";
            let item = params.get("item").cloned().unwrap_or(Value::Null);
            let iid = item.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let itype = item.get("type").and_then(|x| x.as_str()).unwrap_or("");
            handle_item(itype, &iid, &item, done, st, em);
        }
        "item/agentMessage/delta" => {
            let Some(iid) = params.get("itemId").and_then(|x| x.as_str()) else { return };
            let delta = params.get("delta").and_then(|x| x.as_str()).unwrap_or("");
            if delta.is_empty() {
                return;
            }
            let mi = st.ensure_msg(iid, iid.to_string(), false);
            if let Some(Part::Text { text }) = st.messages[mi].parts.first_mut() {
                text.push_str(delta);
            }
            st.got_message = true;
            em.emit(AgentEvent::Delta {
                key: em.key.clone(),
                message_id: iid.to_string(),
                reasoning: false,
                delta: delta.to_string(),
            });
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            let Some(iid) = params.get("itemId").and_then(|x| x.as_str()) else { return };
            let delta = params.get("delta").and_then(|x| x.as_str()).unwrap_or("");
            if delta.is_empty() {
                return;
            }
            let mi = st.ensure_msg(iid, iid.to_string(), true);
            if let Some(Part::Reasoning { text }) = st.messages[mi].parts.first_mut() {
                text.push_str(delta);
            }
            em.emit(AgentEvent::Delta {
                key: em.key.clone(),
                message_id: iid.to_string(),
                reasoning: true,
                delta: delta.to_string(),
            });
        }
        "item/commandExecution/outputDelta" => {
            let Some(iid) = params.get("itemId").and_then(|x| x.as_str()) else { return };
            let delta = params.get("delta").and_then(|x| x.as_str()).unwrap_or("");
            if !delta.is_empty() {
                st.with_tool(iid, |tp| tp.output.push_str(delta));
            }
        }
        "thread/tokenUsage/updated" => {
            if let Some(last) = params.pointer("/tokenUsage/last") {
                st.usage = Some(codex_token_breakdown(last));
            }
        }
        "turn/plan/updated" => {
            let todos: Vec<Value> = params
                .get("plan")
                .and_then(|p| p.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|s| {
                            let status = match s.get("status").and_then(|x| x.as_str()).unwrap_or("pending") {
                                "completed" => "completed",
                                "inProgress" => "in_progress",
                                _ => "pending",
                            };
                            json!({ "content": s.get("step").and_then(|x| x.as_str()).unwrap_or(""), "status": status })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let turn_id = params.get("turnId").and_then(|x| x.as_str()).unwrap_or("");
            let pid = format!("plan-{turn_id}");
            let (mi, pi) = st.ensure_tool(&pid, "todowrite", json!({ "todos": todos.clone() }));
            if let Some(Part::Tool(t)) = st.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                t.input = json!({ "todos": todos });
                t.status = ToolStatus::Completed;
                t.completed_at = Some(now_ms());
            }
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "turn/completed" => {
            let turn = params.get("turn").cloned().unwrap_or(Value::Null);
            let status = turn.get("status").and_then(|x| x.as_str()).unwrap_or("completed");
            let err = turn
                .pointer("/error/message")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .or_else(|| st.last_error.clone());
            match status {
                "failed" => {
                    let msg = err.unwrap_or_else(|| "Codex 执行失败".into());
                    let short = truncate_chars(&msg, 400);
                    if let Some(last) = st.messages.iter_mut().rev().find(|m| m.role == Role::Assistant) {
                        last.error = Some(short.clone());
                        last.completed_at = Some(now_ms());
                    }
                    for m in st.messages.iter_mut() {
                        if m.role == Role::Assistant && m.completed_at.is_none() {
                            m.completed_at = Some(now_ms());
                        }
                    }
                    em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
                    clear_cards(st, em);
                    emit_usage(st, em);
                    em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(short) });
                    st.finished = true;
                }
                "interrupted" => {
                    clear_cards(st, em);
                    emit_usage(st, em);
                    em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Interrupted, error: None });
                    st.finished = true;
                }
                _ => {
                    for m in st.messages.iter_mut() {
                        if m.role == Role::Assistant && m.completed_at.is_none() {
                            m.completed_at = Some(now_ms());
                        }
                    }
                    em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
                    let plan = st.plan_text.trim().to_string();
                    if st.plan_mode && !plan.is_empty() {
                        let ui_id = format!("codex-plan-{}", uuid::Uuid::new_v4().simple());
                        st.plan_wait = Some(ui_id.clone());
                        st.pending_perms.push(PermissionRequest {
                            id: ui_id,
                            session_id: em.key.clone(),
                            action: "退出计划模式".into(),
                            resources: Vec::new(),
                            message: Some("计划已生成，确认后开始执行".into()),
                            kind: Some("plan".into()),
                            plan: Some(plan),
                        });
                        em.emit(AgentEvent::Permissions { key: em.key.clone(), requests: st.pending_perms.clone() });
                        // Stay in the event loop until the plan card is answered.
                    } else {
                        emit_usage(st, em);
                        em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Succeeded, error: None });
                        st.finished = true;
                    }
                }
            }
        }
        "error" => {
            let msg = params
                .pointer("/error/message")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .or_else(|| params.get("message").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| "Codex 错误".into());
            st.last_error = Some(msg.clone());
            let short = truncate_chars(&msg, 400);
            let will_retry = params.get("willRetry").and_then(|x| x.as_bool()).unwrap_or(false);
            if !will_retry {
                em.emit(AgentEvent::Error { key: Some(em.key.clone()), message: short.clone() });
            }
            // Auth / balance failures are retried by Codex with long backoff; fail fast instead.
            let fatal = msg.contains("INSUFFICIENT_BALANCE")
                || msg.contains("403 Forbidden")
                || msg.contains("401 Unauthorized")
                || msg.contains("invalid_api_key")
                || msg.contains("Invalid API key");
            if fatal && !st.finished && st.plan_wait.is_none() {
                for m in st.messages.iter_mut() {
                    if m.role == Role::Assistant && m.completed_at.is_none() {
                        m.completed_at = Some(now_ms());
                    }
                }
                if let Some(last) = st.messages.iter_mut().rev().find(|m| m.role == Role::Assistant) {
                    last.error = Some(short.clone());
                }
                em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
                clear_cards(st, em);
                em.emit(AgentEvent::TurnEnded { key: em.key.clone(), outcome: TurnOutcome::Failed, error: Some(short) });
                st.finished = true;
            }
        }
        _ => {}
    }
}

fn handle_item(itype: &str, iid: &str, item: &Value, done: bool, st: &mut CodexState, em: &Emitter) {
    match itype {
        "agentMessage" => {
            let mi = st.ensure_msg(iid, format!("codex-msg-{}", uuid::Uuid::new_v4().simple()), false);
            let text = item.get("text").and_then(|x| x.as_str()).unwrap_or("");
            if done || !text.is_empty() {
                if let Some(Part::Text { text: t }) = st.messages[mi].parts.first_mut() {
                    if done || t.is_empty() {
                        *t = text.to_string();
                    }
                }
            }
            st.got_message = true;
            if done {
                st.messages[mi].completed_at = Some(now_ms());
            }
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "reasoning" => {
            let mi = st.ensure_msg(iid, iid.to_string(), true);
            if done {
                let text = reasoning_text(item);
                if !text.is_empty() {
                    if let Some(Part::Reasoning { text: t }) = st.messages[mi].parts.first_mut() {
                        *t = text;
                    }
                }
                st.messages[mi].completed_at = Some(now_ms());
                em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
            }
        }
        "commandExecution" => {
            let command = item.get("command").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let cwd = item.get("cwd").cloned().unwrap_or(Value::Null);
            let (mi, pi) = st.ensure_tool(iid, "bash", json!({ "command": command, "cwd": cwd }));
            let status_s = item.get("status").and_then(|x| x.as_str()).unwrap_or(if done { "completed" } else { "inProgress" });
            let agg = item.get("aggregatedOutput").and_then(|x| x.as_str()).unwrap_or("");
            let exit = item.get("exitCode").and_then(|x| x.as_i64());
            let failed = status_s == "failed";
            let declined = status_s == "declined";
            if let Some(Part::Tool(tp)) = st.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                if !agg.is_empty() {
                    tp.output = agg.to_string();
                }
                tp.status = map_codex_status(status_s);
                if failed {
                    tp.error = Some(match exit {
                        Some(c) => format!("exit code {c}"),
                        None => "命令执行失败".into(),
                    });
                } else if declined {
                    tp.error = Some("用户拒绝了该命令".into());
                }
                if done || tp.status != ToolStatus::Running {
                    tp.completed_at = Some(now_ms());
                }
            }
            st.got_message = true;
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "fileChange" => {
            let changes = item.get("changes").cloned().unwrap_or_else(|| json!([]));
            let first_path = changes
                .as_array()
                .and_then(|a| a.first())
                .and_then(|c| c.get("path"))
                .and_then(|x| x.as_str())
                .unwrap_or("");
            let (mi, pi) = st.ensure_tool(iid, "edit", json!({ "file_path": first_path, "changes": changes }));
            let status_s = item.get("status").and_then(|x| x.as_str()).unwrap_or(if done { "completed" } else { "inProgress" });
            if let Some(Part::Tool(tp)) = st.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                let mut out = String::new();
                if let Some(arr) = tp.input.get("changes").and_then(|c| c.as_array()) {
                    for c in arr {
                        let path = c.get("path").and_then(|x| x.as_str()).unwrap_or("");
                        let diff = c.get("diff").and_then(|x| x.as_str()).unwrap_or("");
                        if !path.is_empty() {
                            out.push_str(&format!("{path}\n"));
                        }
                        if !diff.is_empty() {
                            out.push_str(diff);
                            if !diff.ends_with('\n') {
                                out.push('\n');
                            }
                        }
                    }
                }
                tp.output = out;
                tp.status = map_codex_status(status_s);
                if status_s == "failed" {
                    tp.error = Some("应用文件修改失败".into());
                } else if status_s == "declined" {
                    tp.error = Some("用户拒绝了该修改".into());
                }
                if done || tp.status != ToolStatus::Running {
                    tp.completed_at = Some(now_ms());
                }
            }
            st.got_message = true;
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "mcpToolCall" | "dynamicToolCall" => {
            let tool = item.get("tool").and_then(|x| x.as_str()).unwrap_or("tool");
            let name = match item.get("server").and_then(|x| x.as_str()) {
                Some(s) if itype == "mcpToolCall" => format!("mcp:{s}:{tool}"),
                _ => format!("mcp:{tool}"),
            };
            let args = item.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let (mi, pi) = st.ensure_tool(iid, &name, args);
            let status_s = item
                .get("status")
                .and_then(|x| x.as_str())
                .unwrap_or(if done { "completed" } else { "inProgress" });
            let output = if itype == "mcpToolCall" {
                item.get("result").map(|r| {
                    let t = join_text(r);
                    if t.is_empty() { truncate_chars(&r.to_string(), 4000) } else { t }
                }).unwrap_or_default()
            } else {
                item.get("contentItems").map(join_text).unwrap_or_default()
            };
            let err_msg = item.pointer("/error/message").and_then(|x| x.as_str()).map(|s| s.to_string());
            if let Some(Part::Tool(tp)) = st.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                if !output.is_empty() {
                    tp.output = output;
                }
                if let Some(e) = err_msg {
                    tp.error = Some(e);
                }
                tp.status = if tp.error.is_some() { ToolStatus::Error } else { map_codex_status(status_s) };
                if done {
                    tp.completed_at = Some(now_ms());
                }
            }
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "webSearch" => {
            let query = item.get("query").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let (mi, pi) = st.ensure_tool(iid, "websearch", json!({ "query": query }));
            if let Some(Part::Tool(tp)) = st.messages.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                if done {
                    tp.output = item.get("action").map(|a| truncate_chars(&a.to_string(), 2000)).unwrap_or_default();
                    tp.status = ToolStatus::Completed;
                    tp.completed_at = Some(now_ms());
                }
            }
            em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
        }
        "plan" => {
            let text = item.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if !text.trim().is_empty() {
                st.plan_text = text.clone();
            }
            if !st.plan_mode && !text.trim().is_empty() && done {
                let mid = if iid.is_empty() { format!("codex-plan-{}", uuid::Uuid::new_v4().simple()) } else { format!("codex-plan-{iid}") };
                let mi = st.ensure_msg(&mid, mid.clone(), false);
                if let Some(Part::Text { text: t }) = st.messages[mi].parts.first_mut() {
                    *t = text;
                }
                st.messages[mi].completed_at = Some(now_ms());
                st.got_message = true;
                em.emit(AgentEvent::Messages { key: em.key.clone(), messages: st.messages.clone() });
            }
        }
        _ => {}
    }
}

fn reasoning_text(item: &Value) -> String {
    let collect = |key: &str| -> String {
        let mut out = String::new();
        if let Some(arr) = item.get(key).and_then(|x| x.as_array()) {
            for el in arr {
                let t = el.get("text").and_then(|x| x.as_str()).or_else(|| el.as_str()).unwrap_or("");
                if !t.is_empty() {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(t);
                }
            }
        }
        out
    };
    let s = collect("summary");
    if !s.is_empty() { s } else { collect("content") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_breakdown_splits_cached_and_reasoning() {
        let u = codex_token_breakdown(&json!({
            "inputTokens": 1000,
            "cachedInputTokens": 600,
            "outputTokens": 250,
            "reasoningOutputTokens": 50,
            "totalTokens": 1250
        }));
        assert_eq!(u.input, 400);
        assert_eq!(u.cache_read, 600);
        assert_eq!(u.output, 200);
        assert_eq!(u.reasoning, 50);
        assert_eq!(u.total(), 1250);
    }

    #[test]
    fn form_fields_use_question_id_as_name() {
        let questions = json!([{
            "id": "db",
            "header": "Database",
            "question": "Which database?",
            "options": [
                { "label": "PostgreSQL", "description": "Relational" },
                { "label": "SQLite", "description": "Embedded" }
            ]
        }, {
            "id": "note",
            "header": "Note",
            "question": "Anything else?"
        }]);
        let fields = build_codex_form_fields(&questions);
        assert_eq!(fields.len(), 2);
        assert_eq!(fields[0].name, "db");
        assert_eq!(fields[0].label, "Which database?");
        assert_eq!(fields[0].options, vec!["PostgreSQL", "SQLite"]);
        assert_eq!(fields[0].kind, "select");
        assert_eq!(fields[1].kind, "text");
    }

    #[test]
    fn answers_wrap_question_ids_in_arrays() {
        let params = json!({ "questions": [ { "id": "db" }, { "id": "feat" }, { "id": "other" } ] });
        let ans = json!({ "db": "PostgreSQL", "feat": ["A", "B"] });
        let out = build_codex_answers(&params, Some(&ans));
        assert_eq!(out, json!({
            "db": { "answers": ["PostgreSQL"] },
            "feat": { "answers": ["A", "B"] },
            "other": { "answers": [] }
        }));
    }

    #[test]
    fn approval_results_follow_protocol() {
        assert_eq!(approval_result("item/commandExecution/requestApproval", "once", &json!({})), json!({"decision": "accept"}));
        assert_eq!(approval_result("item/fileChange/requestApproval", "always", &json!({})), json!({"decision": "acceptForSession"}));
        assert_eq!(approval_result("item/fileChange/requestApproval", "reject", &json!({})), json!({"decision": "decline"}));
        let params = json!({ "permissions": { "network": { "enabled": true } } });
        assert_eq!(approval_result("item/permissions/requestApproval", "once", &params), json!({"permissions": params["permissions"], "scope": "turn"}));
        assert_eq!(approval_result("item/permissions/requestApproval", "always", &params), json!({"permissions": params["permissions"], "scope": "session"}));
        assert_eq!(approval_result("item/permissions/requestApproval", "reject", &params), json!({"permissions": {}, "scope": "turn"}));
        assert_eq!(approval_result("execCommandApproval", "once", &json!({})), json!({"decision": "approved"}));
        assert_eq!(approval_result("execCommandApproval", "always", &json!({})), json!({"decision": "approved_for_session"}));
        assert_eq!(approval_result("execCommandApproval", "reject", &json!({})), json!({"decision": "denied"}));
    }
}
