//! Headless CLI agent adapters (Claude Code / Codex CLI / Kimi Code).
//!
//! Each turn spawns one CLI process in stream mode, parses its JSONL events, and
//! emits the same `AgentEvent` stream the UI already consumes for OpenCode. History
//! loaders read each CLI's own transcript files (read-only).

mod claude;
mod codex;
mod history;
mod kimi;

pub use history::{
    load_claude_messages, load_cli_history, load_codex_messages, load_kimi_messages,
    parse_claude_jsonl, parse_codex_jsonl, parse_kimi_jsonl,
};

use crate::ai::cli::resolve_cli_exe;
use crate::ai::types::*;
use crate::ai::opencode::{AgentEvent, TurnOutcome};
use crate::ai::util::{first_line, truncate_chars};
use base64::Engine;
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;

pub(super) type ChildSlot = Arc<Mutex<Option<Child>>>;
type ShutdownHandle = (u32, ChildSlot, Arc<AtomicBool>);

#[derive(Clone, Debug)]
pub struct CliTurnRequest {
    pub cli: CliKind,
    /// Current session key (`cli:id`); may be a provisional `local_*` key for new sessions.
    pub key: String,
    /// Existing CLI session id to resume; `None` starts a new CLI session.
    pub session_id: Option<String>,
    pub cwd: String,
    pub prompt: String,
    pub attachments: Vec<Attachment>,
    pub model: Option<String>,
    /// Permission / planning mode: Claude `--permission-mode` value (`manual` | `acceptEdits` |
    /// `plan` | `auto` | `dontAsk` | `bypassPermissions`) or Kimi ACP mode.
    pub permission_mode: Option<String>,
    /// Reasoning effort override (Claude `--effort`, Codex `effort`, Kimi thinking level).
    pub effort: Option<String>,
    /// Codex mode (`read-only` | `workspace-write` | `plan` | `danger-full-access`).
    pub sandbox_mode: Option<String>,
    /// Local HTTP proxy port (`0` = direct / inherit environment).
    pub proxy_port: u16,
}

/// Responses from the UI back into a running CLI turn (ACP / stream-json host protocols).
#[derive(Clone, Debug)]
pub enum CliResponse {
    /// `decision`: `once` | `always` | `reject` | `revise`.
    Permission { request_id: String, decision: String },
    /// Structured answer for a question form (e.g. AskUserQuestion).
    Form { form_id: String, answer: serde_json::Value },
    /// The user dismissed a question form without answering.
    FormDismiss { form_id: String },
}

struct RunHandle {
    pid: u32,
    child: ChildSlot,
    cancelled: Arc<AtomicBool>,
}

struct MgrInner {
    events: broadcast::Sender<AgentEvent>,
    runs: Mutex<HashMap<String, RunHandle>>,
    by_key: Mutex<HashMap<String, String>>,
    responders: Mutex<HashMap<String, tokio::sync::mpsc::UnboundedSender<CliResponse>>>,
}

#[derive(Clone)]
pub struct AgentManager {
    inner: Arc<MgrInner>,
}

pub(super) struct Emitter {
    inner: Arc<MgrInner>,
    run_id: String,
    pub(super) key: String,
    cancelled: Arc<AtomicBool>,
}

impl Emitter {
    #[cfg(test)]
    pub(super) fn for_test(key: String) -> Self {
        let (events, _) = broadcast::channel(16);
        Self {
            inner: Arc::new(MgrInner {
                events,
                runs: Mutex::new(HashMap::new()),
                by_key: Mutex::new(HashMap::new()),
                responders: Mutex::new(HashMap::new()),
            }),
            run_id: "test-run".into(),
            key,
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(super) fn emit(&self, ev: AgentEvent) {
        if self.cancelled.load(Ordering::SeqCst) {
            return;
        }
        let _ = self.inner.events.send(ev);
    }

    /// Bind the provisional session key to the real session id learned from the CLI.
    pub(super) fn bind(&mut self, session: SessionRef) -> String {
        if self.cancelled.load(Ordering::SeqCst) {
            return self.key.clone();
        }
        let temp = std::mem::replace(&mut self.key, session.key());
        {
            let mut by = self.inner.by_key.lock();
            // Keep the provisional key mapped to this run until cleanup: a stop or watchdog
            // firing in the binding window may still reference the temporary key.
            by.insert(self.key.clone(), self.run_id.clone());
        }
        let new_key = self.key.clone();
        let _ = self.inner.events.send(AgentEvent::SessionBound { temp_key: temp, session });
        new_key
    }
}

pub(super) struct TurnCtx {
    pub(super) em: Emitter,
    pub(super) title: String,
    /// Prompt with attachment references appended, ready for the protocol's input frame.
    pub(super) prompt: String,
    pub(super) stdout: Option<ChildStdout>,
    /// Child stdin for bidirectional protocols (Kimi ACP, Claude stream-json, Codex app-server).
    pub(super) stdin: Option<std::process::ChildStdin>,
    pub(super) child_arc: ChildSlot,
    pub(super) cancelled: Arc<AtomicBool>,
    pub(super) stderr_buf: Arc<Mutex<String>>,
    /// UI responses (permission decisions / question answers) routed to this turn.
    pub(super) responses: Option<tokio::sync::mpsc::UnboundedReceiver<CliResponse>>,
}

fn kill_process_tree_pid(pid: u32) {
    #[cfg(windows)]
    {
        let mut c = Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/T", "/F"]);
        hidden(&mut c);
        let _ = c.stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

pub(super) fn kill_process_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let pid = child.id();
        kill_process_tree_pid(pid);
    }
    let _ = child.kill();
}

/// Remove cached temporary attachments older than 24 hours.
pub fn cleanup_stale_attachments() {
    let dir = std::env::temp_dir().join("covibe-hub-attachments");
    let Ok(rd) = std::fs::read_dir(&dir) else { return };
    let cutoff = std::time::SystemTime::now() - Duration::from_secs(24 * 60 * 60);
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| t < cutoff)
            .unwrap_or(false);
        if stale {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(windows)]
fn hidden(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW)
}
#[cfg(not(windows))]
fn hidden(cmd: &mut Command) -> &mut Command {
    cmd
}

fn cli_exe(kind: CliKind) -> Option<String> {
    if kind == CliKind::OpenCode { None } else { resolve_cli_exe(kind) }
}

fn valid_cwd(cwd: &str) -> PathBuf {
    let p = PathBuf::from(cwd);
    if p.is_dir() {
        return p;
    }
    directories::BaseDirs::new()
        .map(|b| b.home_dir().to_path_buf())
        .unwrap_or_else(std::env::temp_dir)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hi = (b[i + 1] as char).to_digit(16);
            let lo = (b[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn file_uri_to_path(uri: &str) -> String {
    let rest = uri.strip_prefix("file://").unwrap_or(uri);
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let decoded = percent_decode(rest);
    let decoded = decoded
        .strip_prefix('/')
        .filter(|_| decoded.len() > 2 && decoded.as_bytes()[2] == b':')
        .unwrap_or(&decoded)
        .to_string();
    decoded.replace('/', "\\")
}

/// Convert attachments into local files and append a compact reference block to the prompt.
pub(super) fn augment_prompt(prompt: &str, attachments: &[Attachment]) -> String {
    if attachments.is_empty() {
        return prompt.to_string();
    }
    let mut extra = String::new();
    let dir = std::env::temp_dir().join("covibe-hub-attachments");
    for a in attachments {
        if a.uri.starts_with("data:") {
            // data:<mime>;base64,<payload>
            if let Some((head, payload)) = a.uri.split_once(',') {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(payload.trim()) {
                    let ext = if head.contains("jpeg") {
                        "jpg"
                    } else if head.contains("png") {
                        "png"
                    } else if head.contains("gif") {
                        "gif"
                    } else if head.contains("webp") {
                        "webp"
                    } else {
                        "bin"
                    };
                    let _ = std::fs::create_dir_all(&dir);
                    let name = format!("{}.{}", uuid::Uuid::new_v4().simple(), ext);
                    let path = dir.join(&name);
                    if std::fs::write(&path, &bytes).is_ok() {
                        extra.push_str(&format!("\n- {}", path.to_string_lossy()));
                    }
                }
            }
        } else if a.uri.starts_with("file://") {
            extra.push_str(&format!("\n- {}", file_uri_to_path(&a.uri)));
        } else if !a.uri.is_empty() {
            extra.push_str(&format!("\n- {}", a.uri));
        }
    }
    if extra.is_empty() {
        prompt.to_string()
    } else {
        format!("{prompt}\n\n附件文件（可直接读取）：{extra}")
    }
}

pub(super) fn parse_iso_ms(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
}

pub(super) fn join_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(arr) => arr
            .iter()
            .filter_map(|x| x.get("text").and_then(|t| t.as_str()).or_else(|| x.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

impl Default for AgentManager {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentManager {
    pub fn new() -> AgentManager {
        std::thread::spawn(cleanup_stale_attachments);
        let (tx, _) = broadcast::channel(8192);
        AgentManager {
            inner: Arc::new(MgrInner {
                events: tx,
                runs: Mutex::new(HashMap::new()),
                by_key: Mutex::new(HashMap::new()),
                responders: Mutex::new(HashMap::new()),
            }),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AgentEvent> {
        self.inner.events.subscribe()
    }

    /// Kill the running CLI process tree for a session (user pressed stop or watchdog fired).
    pub fn cancel(&self, key: &str) -> bool {
        let run_id = self.inner.by_key.lock().remove(key);
        let Some(run_id) = run_id else { return false };
        let handle = self
            .inner
            .runs
            .lock()
            .get(&run_id)
            .map(|h| (h.pid, h.child.clone(), h.cancelled.clone()));
        if let Some((pid, child, cancelled)) = handle {
            cancelled.store(true, Ordering::SeqCst);
            std::thread::spawn(move || {
                kill_process_tree_pid(pid);
                if let Some(c) = child.lock().as_mut() {
                    let _ = c.kill();
                }
            });
            return true;
        }
        false
    }

    /// Synchronously terminate all active CLI process trees (called on app exit).
    pub fn shutdown(&self) {
        self.inner.by_key.lock().clear();
        let handles: Vec<ShutdownHandle> = self
            .inner
            .runs
            .lock()
            .values()
            .map(|h| (h.pid, h.child.clone(), h.cancelled.clone()))
            .collect();
        for (pid, child, cancelled) in handles {
            cancelled.store(true, Ordering::SeqCst);
            kill_process_tree_pid(pid);
            if let Some(c) = child.lock().as_mut() {
                let _ = c.kill();
            }
        }
    }

    pub fn is_running(&self, key: &str) -> bool {
        self.inner.by_key.lock().contains_key(key)
    }

    /// Deliver a UI response (permission decision / question answer) to the running CLI turn for `key`.
    /// Returns `false` when no interactive turn is active for that session.
    pub fn respond(&self, key: &str, resp: CliResponse) -> bool {
        let run_id = self.inner.by_key.lock().get(key).cloned();
        let Some(run_id) = run_id else { return false };
        let tx = self.inner.responders.lock().get(&run_id).cloned();
        match tx {
            Some(t) => t.send(resp).is_ok(),
            None => false,
        }
    }

    /// Spawn one CLI turn. Returns immediately; events arrive on `subscribe()`.
    pub fn start_turn(&self, req: CliTurnRequest) {
        // Guard against duplicate concurrent runs for the same session key.
        if self.is_running(&req.key) {
            self.cancel(&req.key);
        }
        let Some(exe) = cli_exe(req.cli) else {
            let key = req.key.clone();
            let msg = format!("未找到 {} 可执行文件，请先安装并确保其在 PATH 中", req.cli.label());
            let _ = self.inner.events.send(AgentEvent::Error { key: Some(key.clone()), message: msg.clone() });
            let _ = self.inner.events.send(AgentEvent::TurnEnded { key, outcome: TurnOutcome::Failed, error: Some(msg) });
            return;
        };
        let cwd = valid_cwd(&req.cwd);
        let prompt = augment_prompt(&req.prompt, &req.attachments);
        let title = truncate_chars(first_line(&req.prompt), 36);

        // ---- build command ----
        let mut claude_new_sid: Option<String> = None;
        let mut cmd = Command::new(&exe);
        match req.cli {
            CliKind::ClaudeCode => {
                // Streaming input + stdio permission host: approvals, AskUserQuestion and
                // ExitPlanMode arrive as control_request frames and are answered on stdin.
                let perm = crate::ai::permission::claude_flag(req.permission_mode.as_deref().unwrap_or("acceptEdits"));
                cmd.args([
                    "-p",
                    "--output-format", "stream-json",
                    "--input-format", "stream-json",
                    "--verbose",
                    "--include-partial-messages",
                    "--permission-prompt-tool", "stdio",
                    "--permission-mode", perm,
                ]);
                if let Some(sid) = &req.session_id {
                    cmd.args(["--resume", sid]);
                } else {
                    let sid = uuid::Uuid::new_v4().to_string();
                    cmd.args(["--session-id", &sid]);
                    claude_new_sid = Some(sid);
                }
                if let Some(m) = &req.model {
                    cmd.args(["--model", m]);
                }
                if let Some(e) = req.effort.as_deref().map(str::trim).filter(|e| crate::ai::cli_models::is_valid_effort(e)) {
                    cmd.args(["--effort", e]);
                }
            }
            CliKind::Codex => {
                // Codex runs through its app-server JSON-RPC endpoint so command/file approvals,
                // request_user_input questions and plan collaboration mode are interactive.
                // Model, effort, sandbox, approval policy and mode are sent in the RPC params.
                cmd.args(["app-server", "--stdio"]);
            }
            CliKind::KimiCode => {
                // Kimi runs through its Agent Client Protocol server so turns can surface permission
                // cards, plan approval and thinking levels. Model/mode/effort are configured over ACP.
                cmd.arg("acp");
            }
            CliKind::OpenCode | CliKind::Direct => {
                let _ = self.inner.events.send(AgentEvent::TurnEnded {
                    key: req.key.clone(),
                    outcome: TurnOutcome::Failed,
                    error: Some("该后端由专用适配器处理".into()),
                });
                return;
            }
        }
        cmd.current_dir(&cwd);
        if req.proxy_port != 0 {
            let p = format!("http://127.0.0.1:{}", req.proxy_port);
            cmd.env("HTTP_PROXY", &p)
                .env("HTTPS_PROXY", &p)
                .env("ALL_PROXY", &p)
                .env("NO_PROXY", "127.0.0.1,localhost")
                .env("no_proxy", "127.0.0.1,localhost");
        }
        let use_stdin = matches!(req.cli, CliKind::ClaudeCode | CliKind::Codex | CliKind::KimiCode);
        cmd.stdin(if use_stdin { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        hidden(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let msg = format!("无法启动 {}: {e}", req.cli.label());
                let _ = self.inner.events.send(AgentEvent::Error { key: Some(req.key.clone()), message: msg.clone() });
                let _ = self.inner.events.send(AgentEvent::TurnEnded { key: req.key.clone(), outcome: TurnOutcome::Failed, error: Some(msg) });
                return;
            }
        };
        let stdin = if use_stdin { child.stdin.take() } else { None };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let run_id = uuid::Uuid::new_v4().simple().to_string();
        let pid = child.id();
        let child_arc = Arc::new(Mutex::new(Some(child)));
        let cancelled = Arc::new(AtomicBool::new(false));
        {
            let mut runs = self.inner.runs.lock();
            runs.insert(run_id.clone(), RunHandle { pid, child: child_arc.clone(), cancelled: cancelled.clone() });
            self.inner.by_key.lock().insert(req.key.clone(), run_id.clone());
        }
        let (resp_tx, resp_rx) = tokio::sync::mpsc::unbounded_channel::<CliResponse>();
        self.inner.responders.lock().insert(run_id.clone(), resp_tx);

        let inner = self.inner.clone();
        let em = Emitter {
            inner: inner.clone(),
            run_id: run_id.clone(),
            key: req.key.clone(),
            cancelled: cancelled.clone(),
        };

        std::thread::spawn(move || {
            // Every headless CLI now speaks a bidirectional protocol on stdin (ACP / stream-json /
            // app-server); the adapter itself writes the prompt frame and waits for responses.
            let stderr_buf = Arc::new(Mutex::new(String::new()));
            let err_thread = stderr.map(|se| {
                let buf = stderr_buf.clone();
                std::thread::spawn(move || {
                    let mut r = BufReader::new(se);
                    let mut line = String::new();
                    loop {
                        line.clear();
                        match r.read_line(&mut line) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let l = line.trim();
                                if l.is_empty() {
                                    continue;
                                }
                                tracing::debug!(target: "cli-agent", "{l}");
                                let mut b = buf.lock();
                                if b.len() > 8000 {
                                    let mut cut = b.len() - 6000;
                                    while cut < b.len() && !b.is_char_boundary(cut) {
                                        cut += 1;
                                    }
                                    b.drain(0..cut);
                                }
                                b.push_str(l);
                                b.push('\n');
                            }
                        }
                    }
                })
            });
            // Watch for the main CLI exiting. If it leaves descendants holding our pipes open,
            // kill the process tree so the stdout/stderr readers reach EOF.
            let worker_done = Arc::new(AtomicBool::new(false));
            {
                let worker_done = worker_done.clone();
                let child_watch = child_arc.clone();
                std::thread::spawn(move || {
                    loop {
                        if worker_done.load(Ordering::SeqCst) {
                            return;
                        }
                        let exited = {
                            let mut g = child_watch.lock();
                            match g.as_mut() {
                                Some(child) => matches!(child.try_wait(), Ok(Some(_))),
                                None => true,
                            }
                        };
                        if exited {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(120));
                    }
                    // Grace period for the worker to drain buffered output by itself.
                    for _ in 0..10 {
                        if worker_done.load(Ordering::SeqCst) {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    if !worker_done.load(Ordering::SeqCst) {
                        kill_process_tree_pid(pid);
                    }
                });
            }
            let ctx = TurnCtx {
                em,
                title,
                prompt,
                stdout,
                stdin,
                child_arc,
                cancelled,
                stderr_buf,
                responses: Some(resp_rx),
            };
            match req.cli {
                CliKind::ClaudeCode => claude::run_claude_turn(ctx, &req, claude_new_sid),
                CliKind::Codex => codex::run_codex_turn(ctx, &req),
                CliKind::KimiCode => kimi::run_kimi_turn(ctx, &req),
                CliKind::OpenCode | CliKind::Direct => {}
            }
            // Detach pipe threads: a lingering grandchild holding our pipes must not block the
            // worker from emitting TurnEnded and releasing the run registry.
            drop(err_thread);
            worker_done.store(true, Ordering::SeqCst);
            // cleanup registry
            {
                let mut runs = inner.runs.lock();
                runs.remove(&run_id);
                let mut by = inner.by_key.lock();
                by.retain(|_, v| v != &run_id);
                inner.responders.lock().remove(&run_id);
            }
        });
    }
}

pub(super) fn finish_process(child_arc: &ChildSlot) -> Option<i32> {
    // Give the process a short moment to exit after stdout closed, then reap it.
    for _ in 0..40 {
        {
            let mut g = child_arc.lock();
            let c = g.as_mut()?;
            if let Ok(Some(status)) = c.try_wait() {
                return status.code();
            }
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let mut g = child_arc.lock();
    if let Some(c) = g.as_mut() {
        kill_process_tree(c);
        if let Ok(status) = c.wait() {
            return status.code();
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn percent_decode_and_file_uri_windows() {
        assert_eq!(percent_decode("hello%20world%2Ftest"), "hello world/test");
        assert_eq!(file_uri_to_path("file:///D:/AI/My%20App/main.rs"), "D:\\AI\\My App\\main.rs");
    }

    #[test]
    fn codex_usage_subtracts_cached_and_reasoning() {
        let v = json!({
            "inputTokens": 1000,
            "cachedInputTokens": 600,
            "outputTokens": 250,
            "reasoningOutputTokens": 50
        });
        let u = codex::codex_token_breakdown(&v);
        assert_eq!(u.input, 400);
        assert_eq!(u.cache_read, 600);
        assert_eq!(u.output, 200);
        assert_eq!(u.reasoning, 50);
        assert_eq!(u.total(), 1250);
    }

    #[test]
    fn parse_claude_history_merges_tool_result() {
        let sample = [
            r#"{"type":"user","timestamp":"2026-12-01T10:00:00Z","uuid":"u1","message":{"content":"hi"}}"#,
            r#"{"type":"assistant","timestamp":"2026-12-01T10:00:01Z","message":{"id":"a1","model":"claude-sonnet","usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":5},"content":[{"type":"thinking","thinking":"plan"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}],"stop_reason":"tool_use"}}"#,
            r#"{"type":"user","timestamp":"2026-12-01T10:00:02Z","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}}"#,
            r#"{"type":"assistant","timestamp":"2026-12-01T10:00:03Z","message":{"id":"a2","content":[{"type":"text","text":"done"}],"stop_reason":"end_turn"}}"#,
        ]
        .join("\n");
        let msgs = parse_claude_jsonl(&sample);
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].role, Role::User);
        assert_eq!(msgs[1].role, Role::Assistant);
        assert_eq!(msgs[1].tokens.as_ref().unwrap().total(), 35);
        match &msgs[1].parts[1] {
            Part::Tool(tp) => {
                assert_eq!(tp.status, ToolStatus::Completed);
                assert_eq!(tp.output, "ok");
            }
            _ => panic!("expected tool part"),
        }
        assert_eq!(msgs[2].text(), "done");
    }

    #[test]
    fn parse_codex_history_detects_exit_error_and_tokens() {
        let sample = [
            r#"{"type":"event_msg","timestamp":"2026-12-01T10:00:00Z","payload":{"type":"user_message","message":"run"}}"#,
            r#"{"type":"response_item","timestamp":"2026-12-01T10:00:01Z","payload":{"type":"function_call","name":"shell","call_id":"c1","arguments":"{\"command\":\"false\"}"}}"#,
            r#"{"type":"response_item","timestamp":"2026-12-01T10:00:02Z","payload":{"type":"function_call_output","call_id":"c1","output":"{\"output\":\"boom\",\"metadata\":{\"exit_code\":2}}"}}"#,
            r#"{"type":"response_item","timestamp":"2026-12-01T10:00:03Z","payload":{"type":"message","role":"assistant","id":"m1","content":[{"type":"output_text","text":"failed"}]}}"#,
            r#"{"type":"event_msg","timestamp":"2026-12-01T10:00:03Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":100,"cached_input_tokens":20,"output_tokens":30,"reasoning_output_tokens":10}}}}"#,
        ]
        .join("\n");
        let msgs = parse_codex_jsonl(&sample);
        assert_eq!(msgs.len(), 3);
        match &msgs[1].parts[0] {
            Part::Tool(tp) => {
                assert_eq!(tp.status, ToolStatus::Error);
                assert_eq!(tp.error.as_deref(), Some("exit code 2"));
            }
            _ => panic!("expected tool part"),
        }
        assert_eq!(msgs[2].tokens.as_ref().unwrap().total(), 130);
    }

    #[test]
    fn parse_kimi_history_and_flex_usage() {
        let sample = [
            r#"{"type":"context.append_message","time":1000,"message":{"id":"u1","role":"user","origin":{"kind":"user"},"content":"ping"}}"#,
            r#"{"type":"context.append_loop_event","time":1001,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"think","think":"hm"}}}"#,
            r#"{"type":"context.append_loop_event","time":1002,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"pong"}}}"#,
            r#"{"type":"context.append_loop_event","time":1003,"event":{"type":"step.end","usage":{"inputOther":12,"output":8,"inputCacheRead":4,"inputCacheCreation":0},"finishReason":"end_turn"}}"#,
        ]
        .join("\n");
        let msgs = parse_kimi_jsonl(&sample);
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1].text(), "pong");
        assert_eq!(msgs[1].tokens.as_ref().unwrap().total(), 24);
        let openai = kimi::kimi_usage_flex(&json!({"prompt_tokens": 100, "completion_tokens": 40, "prompt_tokens_details": {"cached_tokens": 25}}));
        assert_eq!(openai.input, 75);
        assert_eq!(openai.cache_read, 25);
        assert_eq!(openai.output, 40);
    }
}
