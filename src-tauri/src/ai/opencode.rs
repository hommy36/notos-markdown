//! OpenCode v2 adapter: singleton `opencode serve` process, Basic-auth REST client,
//! global SSE event loop, watchdog-friendly turn mapping.

use crate::ai::types::*;
use crate::ai::util::now_ms;
use base64::Engine;
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnOutcome {
    Succeeded,
    Failed,
    Interrupted,
}

/// Full session key (`"<cli>:<id>"`) used by every event variant.
pub fn oc_akey(sid: &str) -> String {
    format!("opencode:{sid}")
}

#[derive(Clone, Debug)]
pub enum AgentEvent {
    Server { ready: bool, error: Option<String>, version: Option<String> },
    /// A newly started CLI session learned its real id: remap `temp_key` → `session.key()`.
    SessionBound { temp_key: String, session: SessionRef },
    TurnStarted { key: String, message_id: Option<String> },
    StepStarted { key: String, message_id: String, agent: Option<String>, model: Option<String> },
    Delta { key: String, message_id: String, reasoning: bool, delta: String },
    Messages { key: String, messages: Vec<ChatMessage> },
    TurnEnded { key: String, outcome: TurnOutcome, error: Option<String> },
    StepUsage { key: String, message_id: String, tokens: TokenUsage, cost: f64, model: Option<String> },
    SessionUsage { key: String, tokens: TokenUsage, cost: f64 },
    Permissions { key: String, requests: Vec<PermissionRequest> },
    Forms { key: String, forms: Vec<FormRequest> },
    SessionsChanged,
    Error { key: Option<String>, message: String },
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ServerState {
    pub ready: bool,
    pub port: u16,
    pub password: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
    pub exe: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelRef {
    pub id: String,
    #[serde(rename = "providerID")]
    pub provider_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

struct Inner {
    http: reqwest::Client,
    sse_http: reqwest::Client,
    state: RwLock<ServerState>,
    child: Mutex<Option<Child>>,
    events: broadcast::Sender<AgentEvent>,
    shutting_down: AtomicBool,
    proxy_port: AtomicU16,
    sync_gen: Mutex<HashMap<String, u64>>,
}

#[derive(Clone)]
pub struct OpenCode {
    inner: Arc<Inner>,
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

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(4096)
}

fn basic_auth(password: &str) -> String {
    let raw = format!("opencode:{password}");
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(raw.as_bytes()))
}

impl Inner {
    fn base(&self) -> Option<String> {
        let st = self.state.read();
        if st.ready && st.port != 0 {
            Some(format!("http://127.0.0.1:{}", st.port))
        } else {
            None
        }
    }
    fn auth(&self) -> Option<String> {
        self.state.read().password.as_deref().map(basic_auth)
    }
    fn emit(&self, ev: AgentEvent) {
        let _ = self.events.send(ev);
    }

    async fn request(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
        let base = self.base().ok_or_else(|| "OpenCode 服务尚未就绪".to_string())?;
        let auth = self.auth().ok_or_else(|| "OpenCode 服务尚未就绪".to_string())?;
        let url = format!("{base}{path}");
        let mut req = self.http.request(method, &url).header("Authorization", auth);
        if let Some(b) = body {
            req = req.header("Content-Type", "application/json").body(b.to_string());
        }
        let resp = req.send().await.map_err(|e| format!("请求失败: {e}"))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| {
                    v.get("message").and_then(|m| m.as_str()).map(|s| s.to_string())
                        .or_else(|| v.get("error").and_then(|m| m.as_str()).map(|s| s.to_string()))
                        .or_else(|| v.get("data").and_then(|d| d.get("message")).and_then(|m| m.as_str()).map(|s| s.to_string()))
                })
                .unwrap_or_else(|| text.chars().take(240).collect());
            return Err(format!("{status}: {msg}"));
        }
        if text.trim().is_empty() {
            Ok(Value::Null)
        } else {
            serde_json::from_str(&text).map_err(|e| format!("响应解析失败: {e}"))
        }
    }
    async fn get(&self, path: &str) -> Result<Value, String> {
        self.request(reqwest::Method::GET, path, None).await
    }
    async fn post(&self, path: &str, body: Value) -> Result<Value, String> {
        self.request(reqwest::Method::POST, path, Some(body)).await
    }
    async fn patch(&self, path: &str, body: Value) -> Result<Value, String> {
        self.request(reqwest::Method::PATCH, path, Some(body)).await
    }

    async fn sse_loop(self: Arc<Self>) {
        loop {
            if self.shutting_down.load(Ordering::SeqCst) {
                return;
            }
            let (Some(base), Some(auth)) = (self.base(), self.auth()) else {
                tokio::time::sleep(Duration::from_millis(250)).await;
                continue;
            };
            let resp = self
                .sse_http
                .get(format!("{base}/api/event"))
                .header("Authorization", auth)
                .header("Accept", "text/event-stream")
                .send()
                .await;
            match resp {
                Ok(r) if r.status().is_success() => {
                    use futures_util::StreamExt;
                    let mut stream = r.bytes_stream();
                    let mut buf = String::new();
                    while let Some(chunk) = stream.next().await {
                        let Ok(bytes) = chunk else { break };
                        buf.push_str(&String::from_utf8_lossy(&bytes));
                        while let Some(pos) = buf.find('\n') {
                            let line: String = buf.drain(..=pos).collect();
                            let line = line.trim_end_matches(['\r', '\n']);
                            if let Some(data) = line.strip_prefix("data:") {
                                let data = data.trim();
                                if data.is_empty() { continue; }
                                if let Ok(v) = serde_json::from_str::<Value>(data) {
                                    self.map_event(&v);
                                }
                            }
                        }
                    }
                }
                _ => {
                    tokio::time::sleep(Duration::from_millis(900)).await;
                }
            }
        }
    }

    fn map_event(self: &Arc<Self>, v: &Value) {
        let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let data = v.get("data").cloned().unwrap_or(Value::Null);
        let sid = data.get("sessionID").and_then(|s| s.as_str()).map(|s| s.to_string());
        match ty {
            "session.execution.started" => {
                if let Some(sid) = sid {
                    self.emit(AgentEvent::TurnStarted { key: oc_akey(&sid), message_id: None });
                }
            }
            "session.step.started" => {
                if let (Some(sid), Some(mid)) = (sid.clone(), data.get("assistantMessageID").and_then(|s| s.as_str())) {
                    self.emit(AgentEvent::StepStarted {
                        key: oc_akey(&sid),
                        message_id: mid.to_string(),
                        agent: data.get("agent").and_then(|s| s.as_str()).map(|s| s.to_string()),
                        model: data.get("model").and_then(|m| m.get("id")).and_then(|s| s.as_str()).map(|s| s.to_string()),
                    });
                }
            }
            "session.text.delta" | "session.reasoning.delta" => {
                if let (Some(sid), Some(mid), Some(delta)) = (
                    sid.clone(),
                    data.get("assistantMessageID").and_then(|s| s.as_str()),
                    data.get("delta").and_then(|s| s.as_str()),
                ) {
                    self.emit(AgentEvent::Delta {
                        key: oc_akey(&sid),
                        message_id: mid.to_string(),
                        reasoning: ty == "session.reasoning.delta",
                        delta: delta.to_string(),
                    });
                }
            }
            "session.step.ended" => {
                if let (Some(sid), Some(mid)) = (sid.clone(), data.get("assistantMessageID").and_then(|s| s.as_str())) {
                    let tokens = TokenUsage::from_json(data.get("tokens").unwrap_or(&Value::Null));
                    let cost = data.get("cost").and_then(|c| c.as_f64()).unwrap_or(0.0);
                    self.emit(AgentEvent::StepUsage { key: oc_akey(&sid), message_id: mid.to_string(), tokens, cost, model: None });
                }
                if let Some(sid) = sid {
                    self.schedule_sync(&sid);
                }
            }
            "session.usage.updated" => {
                if let Some(sid) = sid {
                    let tokens = TokenUsage::from_json(data.get("tokens").unwrap_or(&Value::Null));
                    let cost = data.get("cost").and_then(|c| c.as_f64()).unwrap_or(0.0);
                    self.emit(AgentEvent::SessionUsage { key: oc_akey(&sid), tokens, cost });
                }
            }
            "session.execution.succeeded" => {
                if let Some(sid) = sid {
                    self.sync_soon(&sid, 60);
                    self.emit(AgentEvent::TurnEnded { key: oc_akey(&sid), outcome: TurnOutcome::Succeeded, error: None });
                }
            }
            "session.execution.failed" => {
                if let Some(sid) = sid {
                    let msg = data
                        .get("error")
                        .and_then(|e| {
                            e.get("message").and_then(|m| m.as_str())
                                .or_else(|| e.get("data").and_then(|d| d.get("message")).and_then(|m| m.as_str()))
                                .or_else(|| e.as_str())
                        })
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| "执行失败".to_string());
                    self.sync_soon(&sid, 60);
                    self.emit(AgentEvent::TurnEnded { key: oc_akey(&sid), outcome: TurnOutcome::Failed, error: Some(msg) });
                }
            }
            "session.execution.interrupted" => {
                if let Some(sid) = sid {
                    self.sync_soon(&sid, 60);
                    self.emit(AgentEvent::TurnEnded { key: oc_akey(&sid), outcome: TurnOutcome::Interrupted, error: None });
                }
            }
            t if t.starts_with("session.tool.") || t == "session.step.first-token" => {
                if let Some(sid) = sid {
                    self.schedule_sync(&sid);
                }
            }
            "permission.asked" | "permission.replied" => {
                if let Some(sid) = sid.or_else(|| data.get("request").and_then(|r| r.get("sessionID")).and_then(|s| s.as_str()).map(|s| s.to_string())) {
                    let inner = self.clone();
                    tokio::spawn(async move {
                        if let Ok(list) = inner.permissions(&sid).await {
                            inner.emit(AgentEvent::Permissions { key: oc_akey(&sid), requests: list });
                        }
                    });
                }
            }
            "form.created" | "form.replied" | "form.cancelled" => {
                if let Some(sid) = sid {
                    let inner = self.clone();
                    tokio::spawn(async move {
                        if let Ok(list) = inner.forms(&sid).await {
                            inner.emit(AgentEvent::Forms { key: oc_akey(&sid), forms: list });
                        }
                    });
                }
            }
            "session.created" | "session.renamed" | "session.deleted" | "session.archived" | "session.unarchived"
            | "session.forked" | "session.moved" | "session.updated" => {
                self.emit(AgentEvent::SessionsChanged);
            }
            "session.idle" => {
                if let Some(sid) = sid {
                    self.schedule_sync(&sid);
                    self.emit(AgentEvent::TurnEnded { key: oc_akey(&sid), outcome: TurnOutcome::Succeeded, error: None });
                }
            }
            _ => {}
        }
    }

    fn schedule_sync(self: &Arc<Self>, sid: &str) {
        let gen = {
            let mut g = self.sync_gen.lock();
            let e = g.entry(sid.to_string()).or_insert(0);
            *e += 1;
            *e
        };
        let inner = self.clone();
        let sid_owned = sid.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let current = inner.sync_gen.lock().get(&sid_owned).copied();
            if current == Some(gen) {
                inner.sync_messages(&sid_owned).await;
            }
        });
    }
    fn sync_soon(self: &Arc<Self>, sid: &str, delay_ms: u64) {
        let gen = {
            let mut g = self.sync_gen.lock();
            let e = g.entry(sid.to_string()).or_insert(0);
            *e += 1;
            *e
        };
        let inner = self.clone();
        let sid_owned = sid.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            let current = inner.sync_gen.lock().get(&sid_owned).copied();
            if current == Some(gen) {
                inner.sync_messages(&sid_owned).await;
            }
        });
    }

    async fn sync_messages(self: &Arc<Self>, sid: &str) {
        match self.messages(sid).await {
            Ok(messages) => self.emit(AgentEvent::Messages { key: oc_akey(sid), messages }),
            Err(e) => self.emit(AgentEvent::Error { key: Some(oc_akey(sid)), message: e }),
        }
    }

    async fn messages(&self, sid: &str) -> Result<Vec<ChatMessage>, String> {
        let v = self.get(&format!("/api/session/{sid}/message?limit=200&order=asc")).await?;
        Ok(messages_from_json(&v))
    }

    async fn permissions(&self, sid: &str) -> Result<Vec<PermissionRequest>, String> {
        let v = self.get(&format!("/api/session/{sid}/permission")).await?;
        Ok(v.get("data").and_then(|d| d.as_array()).map(|arr| {
            arr.iter().map(|p| PermissionRequest {
                id: p.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                session_id: p.get("sessionID").and_then(|x| x.as_str()).unwrap_or(sid).to_string(),
                action: p.get("action").and_then(|x| x.as_str()).unwrap_or("permission").to_string(),
                resources: p.get("resources").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|r| r.as_str().map(|s| s.to_string())).collect()).unwrap_or_default(),
                message: p.get("message").and_then(|x| x.as_str()).map(|s| s.to_string()),
                kind: None,
                plan: None,
            }).collect()
        }).unwrap_or_default())
    }

    async fn forms(&self, sid: &str) -> Result<Vec<FormRequest>, String> {
        let v = self.get(&format!("/api/session/{sid}/form")).await?;
        Ok(v.get("data").and_then(|d| d.as_array()).map(|arr| arr.iter().map(form_from_json).collect()).unwrap_or_default())
    }

    async fn models(&self, dir: &str) -> Result<Vec<ModelInfo>, String> {
        let _ = dir;
        let v = self.get("/api/model").await?;
        // provider display names (best-effort)
        let mut provider_names: HashMap<String, String> = HashMap::new();
        if let Ok(pv) = self.get("/api/provider").await {
            if let Some(arr) = pv.get("data").and_then(|d| d.as_array()) {
                for p in arr {
                    if let (Some(id), Some(name)) = (p.get("id").and_then(|x| x.as_str()), p.get("name").and_then(|x| x.as_str())) {
                        provider_names.insert(id.to_string(), name.to_string());
                    }
                }
            }
        }
        let mut out = Vec::new();
        for m in v.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default() {
            let id = m.get("modelID").or_else(|| m.get("id")).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let provider_id = m.get("providerID").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if id.is_empty() || provider_id.is_empty() { continue; }
            if m.get("type").and_then(|t| t.as_str()).map(|t| t != "chat").unwrap_or(false) { continue; }
            if m.get("enabled").and_then(|b| b.as_bool()) == Some(false) { continue; }
            if m.get("status").and_then(|b| b.as_str()) == Some("deprecated") { continue; }
            let name = m.get("name").and_then(|x| x.as_str()).unwrap_or(&id).to_string();
            let variants: Vec<String> = m.get("variants").and_then(|x| x.as_array()).map(|a| {
                a.iter().filter_map(|v| v.get("id").and_then(|i| i.as_str()).map(|s| s.to_string())).collect()
            }).unwrap_or_default();
            let supports_images = m.pointer("/capabilities/input").and_then(|x| x.as_array())
                .map(|a| a.iter().any(|i| i.as_str() == Some("image"))).unwrap_or(false);
            let context_limit = m.pointer("/limit/context").and_then(|x| x.as_u64()).unwrap_or(128_000);
            let cost_input = m.pointer("/cost/0/input").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let cost_output = m.pointer("/cost/0/output").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let provider_name = provider_names.get(&provider_id).cloned().unwrap_or_else(|| pretty_provider(&provider_id));
            out.push(ModelInfo { id, provider_id, provider_name, name, context_limit, supports_images, variants, cost_input, cost_output });
        }
        Ok(out)
    }
}

fn pretty_provider(id: &str) -> String {
    let mut s = String::new();
    let mut upper = true;
    for c in id.chars() {
        if c == '-' || c == '_' {
            s.push(' ');
            upper = true;
        } else if upper {
            s.extend(c.to_uppercase());
            upper = false;
        } else {
            s.push(c);
        }
    }
    s
}

fn urlencoding(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

impl OpenCode {
    pub fn new(proxy_port: u16) -> OpenCode {
        let http = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let sse_http = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let (tx, _) = broadcast::channel(4096);
        OpenCode {
            inner: Arc::new(Inner {
                http,
                sse_http,
                state: RwLock::new(ServerState::default()),
                child: Mutex::new(None),
                events: tx,
                shutting_down: AtomicBool::new(false),
                proxy_port: AtomicU16::new(proxy_port),
                sync_gen: Mutex::new(HashMap::new()),
            }),
        }
    }

    pub fn set_proxy_port(&self, port: u16) {
        self.inner.proxy_port.store(port, Ordering::SeqCst);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AgentEvent> {
        self.inner.events.subscribe()
    }
    pub fn state(&self) -> ServerState {
        self.inner.state.read().clone()
    }

    /// Start the singleton server (idempotent). Safe to call from any thread.
    pub fn start(&self) {
        let inner = self.inner.clone();
        if inner.child.lock().is_some() || inner.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        inner.shutting_down.store(false, Ordering::SeqCst);
        let Some(exe) = crate::ai::cli::resolve_opencode_exe() else {
            let err = "未找到 opencode 可执行文件，请先安装 OpenCode CLI".to_string();
            inner.state.write().error = Some(err.clone());
            inner.emit(AgentEvent::Server { ready: false, error: Some(err), version: None });
            return;
        };
        let port = free_port();
        let version = {
            let mut c = Command::new(&exe);
            c.arg("--version");
            hidden(&mut c);
            c.output().ok().and_then(|o| {
                let stdout = String::from_utf8_lossy(&o.stdout);
                crate::ai::cli::parse_version_output(&stdout).or_else(|| {
                    let stderr = String::from_utf8_lossy(&o.stderr);
                    crate::ai::cli::parse_version_output(&stderr)
                })
            })
        };
        {
            let mut st = inner.state.write();
            st.ready = false;
            st.port = port;
            st.error = None;
            st.version = version.clone();
            st.exe = Some(exe.clone());
            st.password = None;
        }
        let mut cmd = Command::new(&exe);
        cmd.args(["serve", "--hostname", "127.0.0.1", "--port", &port.to_string(), "--log-level", "error"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let proxy_port = inner.proxy_port.load(Ordering::SeqCst);
        if proxy_port != 0 {
            let p = format!("http://127.0.0.1:{proxy_port}");
            cmd.env("HTTP_PROXY", &p)
                .env("HTTPS_PROXY", &p)
                .env("ALL_PROXY", &p)
                .env("NO_PROXY", "127.0.0.1,localhost")
                .env("no_proxy", "127.0.0.1,localhost");
        }
        hidden(&mut cmd);
        match cmd.spawn() {
            Ok(mut child) => {
                let stdout = child.stdout.take();
                let stderr = child.stderr.take();
                *inner.child.lock() = Some(child);
                let inner2 = inner.clone();
                std::thread::spawn(move || {
                    use std::io::{BufRead, BufReader};
                    let Some(out) = stdout else { return };
                    let mut started_sse = false;
                    for line in BufReader::new(out).lines().map_while(Result::ok) {
                        let l = line.trim();
                        if l.starts_with("server password") {
                            if let Some(pw) = l.split_whitespace().last() {
                                {
                                    let mut st = inner2.state.write();
                                    st.password = Some(pw.to_string());
                                    st.ready = true;
                                    st.error = None;
                                }
                                inner2.emit(AgentEvent::Server { ready: true, error: None, version: inner2.state.read().version.clone() });
                                if !started_sse {
                                    started_sse = true;
                                    let sse_inner = inner2.clone();
                                    std::thread::spawn(move || {
                                        if let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() {
                                            rt.block_on(sse_inner.sse_loop());
                                        }
                                    });
                                }
                            }
                        }
                    }
                    // stdout closed → process exited
                    let mut st = inner2.state.write();
                    if st.ready || st.password.is_some() {
                        st.ready = false;
                        st.password = None;
                        st.error = Some(st.error.clone().unwrap_or_else(|| "OpenCode 服务已停止".to_string()));
                        let err = st.error.clone();
                        let ver = st.version.clone();
                        drop(st);
                        inner2.emit(AgentEvent::Server { ready: false, error: err, version: ver });
                    }
                });
                let inner3 = inner.clone();
                std::thread::spawn(move || {
                    use std::io::{BufRead, BufReader};
                    let Some(err) = stderr else { return };
                    // Multi-line JSON errors end with "}" — keep the most informative line
                    // instead of letting the last punctuation-only line overwrite it.
                    let mut picked = false;
                    for line in BufReader::new(err).lines().map_while(Result::ok) {
                        let l = line.trim();
                        if l.is_empty() { continue }
                        if !inner3.state.read().ready {
                            let noise = matches!(l, "{" | "}" | "[" | "]" | "," | "}," | "]," | "};" | ");");
                            if !noise {
                                let low = l.to_ascii_lowercase();
                                let strong = low.contains("error")
                                    || low.contains("permission")
                                    || low.contains("denied")
                                    || low.contains("failed")
                                    || low.contains("panic")
                                    || low.contains("message");
                                if strong || !picked {
                                    let text: String = l.chars().take(240).collect();
                                    inner3.state.write().error = Some(text);
                                    picked = true;
                                }
                            }
                        }
                        tracing::debug!(target: "opencode", "{l}");
                    }
                });
            }
            Err(e) => {
                let err = format!("无法启动 OpenCode 服务: {e}");
                inner.state.write().error = Some(err.clone());
                inner.emit(AgentEvent::Server { ready: false, error: Some(err), version });
            }
        }
    }

    /// Restart the server cleanly (clears `shutting_down` so `start()` proceeds).
    pub fn restart(&self) {
        self.shutdown();
        self.inner.shutting_down.store(false, Ordering::SeqCst);
        self.start();
    }

    /// Kill the server and all child processes (called on app exit).
    pub fn shutdown(&self) {
        self.inner.shutting_down.store(true, Ordering::SeqCst);
        if let Some(mut child) = self.inner.child.lock().take() {
            let pid = child.id();
            #[cfg(windows)]
            {
                let mut c = Command::new("taskkill");
                c.args(["/PID", &pid.to_string(), "/T", "/F"]);
                hidden(&mut c);
                let _ = c.stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
            #[cfg(not(windows))]
            {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        let mut st = self.inner.state.write();
        st.ready = false;
        st.password = None;
    }

    pub async fn list_projects(&self) -> Result<Vec<ProjectRef>, String> {
        let v = self.inner.get("/api/project").await?;
        let arr = v.as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for p in arr {
            let Some(path) = p.get("canonical").and_then(|c| c.as_str()) else { continue };
            let updated = p.pointer("/time/active").or_else(|| p.pointer("/time/updated")).and_then(|t| t.as_i64()).unwrap_or(0);
            let name = std::path::Path::new(path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| path.to_string());
            out.push(ProjectRef { path: path.to_string(), name, cli: "opencode".into(), updated_at: updated, sessions: Vec::new() });
        }
        Ok(out)
    }

    pub async fn list_sessions(&self, limit: usize) -> Result<Vec<SessionRef>, String> {
        let v = self.inner.get(&format!("/api/session?limit={limit}&order=desc")).await?;
        let arr = v.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
        Ok(arr.iter().map(session_from_json).collect())
    }

    pub async fn models(&self, dir: &str) -> Result<Vec<ModelInfo>, String> {
        // OpenCode warms up its per-location config right after boot; early calls may return an empty list.
        for i in 0..8 {
            let v = self.inner.models(dir).await?;
            if !v.is_empty() || i == 7 { return Ok(v); }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        Ok(Vec::new())
    }
    pub async fn agents(&self, _dir: &str) -> Result<Vec<AgentInfo>, String> {
        let mut v = Value::Null;
        for i in 0..8 {
            v = self.inner.get("/api/agent").await?;
            if v.get("data").and_then(|d| d.as_array()).map(|a| !a.is_empty()).unwrap_or(false) || i == 7 { break; }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        Ok(v.get("data").and_then(|d| d.as_array()).map(|arr| arr.iter().filter_map(|a| {
            let id = a.get("id").and_then(|x| x.as_str())?.to_string();
            if a.get("hidden").and_then(|h| h.as_bool()) == Some(true) { return None; }
            Some(AgentInfo {
                name: a.get("name").and_then(|x| x.as_str()).unwrap_or(&id).to_string(),
                description: a.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                mode: a.get("mode").and_then(|x| x.as_str()).unwrap_or("primary").to_string(),
                id,
            })
        }).collect()).unwrap_or_default())
    }
    pub async fn commands(&self, _dir: &str) -> Result<Vec<CommandInfo>, String> {
        let mut v = Value::Null;
        for i in 0..8 {
            v = self.inner.get("/api/command").await?;
            if v.get("data").and_then(|d| d.as_array()).map(|a| !a.is_empty()).unwrap_or(false) || i == 7 { break; }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        Ok(v.get("data").and_then(|d| d.as_array()).map(|arr| arr.iter().filter_map(|c| Some(CommandInfo {
            name: c.get("name").and_then(|x| x.as_str())?.to_string(),
            description: c.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        })).collect()).unwrap_or_default())
    }
    pub async fn create_session(&self, dir: &str, title: Option<&str>, agent: Option<&str>, model: Option<ModelRef>) -> Result<SessionRef, String> {
        let mut body = json!({ "location": { "directory": dir } });
        if let Some(t) = title { body["title"] = json!(t); }
        if let Some(a) = agent { body["agent"] = json!(a); }
        if let Some(m) = model { body["model"] = json!(m); }
        let v = self.inner.post("/api/session", body).await?;
        let data = v.get("data").cloned().ok_or_else(|| "创建会话失败：响应缺少 data".to_string())?;
        let mut s = session_from_json(&data);
        if s.project_path.is_empty() { s.project_path = dir.to_string(); }
        Ok(s)
    }
    pub async fn set_model(&self, sid: &str, model: &ModelRef) -> Result<(), String> {
        self.inner.post(&format!("/api/session/{sid}/model"), json!({ "model": model })).await.map(|_| ())
    }
    pub async fn set_agent(&self, sid: &str, agent: &str) -> Result<(), String> {
        self.inner.post(&format!("/api/session/{sid}/agent"), json!({ "agent": agent })).await.map(|_| ())
    }
    /// Send a prompt. Steers into the session inbox; events flow over SSE.
    pub async fn prompt(&self, sid: &str, text: &str, files: Vec<Value>, model: Option<&ModelRef>, agent: Option<&str>) -> Result<(), String> {
        if let Some(m) = model {
            let _ = self.set_model(sid, m).await;
        }
        if let Some(a) = agent {
            let _ = self.set_agent(sid, a).await;
        }
        let mut body = json!({ "text": text });
        if !files.is_empty() { body["files"] = Value::Array(files); }
        self.inner.post(&format!("/api/session/{sid}/prompt"), body).await.map(|_| ())
    }
    pub async fn interrupt(&self, sid: &str) -> Result<(), String> {
        self.inner.post(&format!("/api/session/{sid}/interrupt?resume=false"), json!({})).await.map(|_| ())
    }
    pub async fn fork(&self, sid: &str, before: Option<&str>) -> Result<SessionRef, String> {
        let body = match before { Some(b) => json!({ "before": b }), None => json!({}) };
        let v = self.inner.post(&format!("/api/session/{sid}/fork"), body).await?;
        let data = v.get("data").cloned().ok_or_else(|| "分支失败：响应缺少 data".to_string())?;
        Ok(session_from_json(&data))
    }
    pub async fn delete_session(&self, sid: &str) -> Result<(), String> {
        self.inner.request(reqwest::Method::DELETE, &format!("/api/session/{sid}"), None).await.map(|_| ())
    }
    pub async fn rename_session(&self, sid: &str, title: &str) -> Result<(), String> {
        self.inner.patch(&format!("/api/session/{sid}"), json!({ "title": title })).await.map(|_| ())
    }
    pub async fn messages(&self, sid: &str) -> Result<Vec<ChatMessage>, String> {
        self.inner.messages(sid).await
    }
    pub async fn refresh_messages(&self, sid: &str) -> Result<(), String> {
        self.inner.sync_messages(sid).await;
        Ok(())
    }
    pub async fn permissions(&self, sid: &str) -> Result<Vec<PermissionRequest>, String> {
        self.inner.permissions(sid).await
    }
    pub async fn reply_permission(&self, sid: &str, request_id: &str, decision: &str) -> Result<(), String> {
        self.inner.post(&format!("/api/session/{sid}/permission/{request_id}/reply"), json!({ "decision": decision })).await.map(|_| ())
    }
    pub async fn forms(&self, sid: &str) -> Result<Vec<FormRequest>, String> {
        self.inner.forms(sid).await
    }
    pub async fn delete_form(&self, sid: &str, form_id: &str) -> Result<(), String> {
        self.inner.request(reqwest::Method::DELETE, &format!("/api/session/{sid}/form/{form_id}"), None).await.map(|_| ())
    }
    pub async fn reply_form(&self, sid: &str, form_id: &str, answer: Value) -> Result<(), String> {
        self.inner.post(&format!("/api/session/{sid}/form/{form_id}/reply"), json!({ "answer": answer })).await.map(|_| ())
    }
    pub async fn session_diff(&self, sid: &str, from: Option<&str>) -> Result<Vec<FileDiff>, String> {
        let mut path = format!("/api/session/{sid}/diff");
        if let Some(f) = from { path.push_str(&format!("?from={}", urlencoding(f))); }
        let v = self.inner.get(&path).await?;
        Ok(v.get("data").and_then(|d| d.as_array()).map(|arr| arr.iter().filter_map(|d| Some(FileDiff {
            file: d.get("file").and_then(|x| x.as_str())?.to_string(),
            patch: d.get("patch").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            additions: d.get("additions").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
            deletions: d.get("deletions").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
            status: d.get("status").and_then(|x| x.as_str()).unwrap_or("modified").to_string(),
        })).collect()).unwrap_or_default())
    }
}

// ---------------- JSON → domain conversions ----------------

pub fn session_from_json(s: &Value) -> SessionRef {
    let time = s.get("time").cloned().unwrap_or(Value::Null);
    let created = time.get("created").and_then(|t| t.as_i64()).unwrap_or(0);
    let updated = time.get("updated").and_then(|t| t.as_i64()).unwrap_or(created);
    let dir = s.pointer("/location/directory").or_else(|| s.get("directory")).and_then(|d| d.as_str()).unwrap_or("").to_string();
    SessionRef {
        id: s.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        cli: "opencode".into(),
        project_path: dir,
        title: s.get("title").and_then(|x| x.as_str()).map(|t| t.to_string()).filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| "新会话".to_string()),
        created_at: created,
        updated_at: updated,
        parent_id: s.get("parentID").and_then(|x| x.as_str()).map(|t| t.to_string()),
        cost: s.get("cost").and_then(|x| x.as_f64()).unwrap_or(0.0),
        tokens: TokenUsage::from_json(s.get("tokens").unwrap_or(&Value::Null)),
    }
}

fn structured_error(v: &Value) -> Option<String> {
    if v.is_null() { return None; }
    if let Some(s) = v.as_str() { return Some(s.to_string()); }
    let msg = v.get("message").and_then(|m| m.as_str())
        .or_else(|| v.pointer("/data/message").and_then(|m| m.as_str()))
        .or_else(|| v.get("name").and_then(|m| m.as_str()))
        .unwrap_or("未知错误");
    Some(msg.to_string())
}

fn tool_from_json(c: &Value) -> ToolPart {
    let state = c.get("state").cloned().unwrap_or(Value::Null);
    let status_str = state.get("status").and_then(|s| s.as_str()).unwrap_or("pending");
    let status = match status_str {
        "completed" => ToolStatus::Completed,
        "error" => ToolStatus::Error,
        "running" => ToolStatus::Running,
        _ => ToolStatus::Pending,
    };
    let input = state.get("input").cloned().unwrap_or(Value::Null);
    let metadata = state.get("metadata").cloned().unwrap_or(Value::Null);
    let mut output = String::new();
    if let Some(arr) = state.get("content").and_then(|c| c.as_array()) {
        let parts: Vec<String> = arr.iter().filter_map(|p| {
            p.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
                .or_else(|| p.get("content").and_then(|t| t.as_str()).map(|s| format!("[文件] {s}")))
                .or_else(|| p.get("url").and_then(|t| t.as_str()).map(|s| s.to_string()))
        }).collect();
        output = parts.join("\n");
    }
    if output.is_empty() {
        if let Some(o) = state.get("output") {
            if let Some(s) = o.as_str() { output = s.to_string(); } else if !o.is_null() { output = o.to_string(); }
        }
    }
    let error = state.get("error").and_then(structured_error);
    let time = c.get("time").cloned().unwrap_or(Value::Null);
    ToolPart {
        id: c.get("id").and_then(|x| x.as_str()).unwrap_or("tool").to_string(),
        name: c.get("name").and_then(|x| x.as_str()).unwrap_or("tool").to_string(),
        status,
        input,
        output,
        error,
        metadata,
        created_at: time.get("created").and_then(|t| t.as_i64()),
        completed_at: time.get("completed").and_then(|t| t.as_i64()),
    }
}

pub fn messages_from_json(v: &Value) -> Vec<ChatMessage> {
    let arr = v.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for m in arr {
        let ty = m.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let id = m.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let time = m.get("time").cloned().unwrap_or(Value::Null);
        let created = time.get("created").and_then(|t| t.as_i64()).unwrap_or(0);
        match ty {
            "user" => {
                let text = m.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string();
                let attachments = m.get("files").and_then(|f| f.as_array()).map(|a| a.iter().filter_map(|f| {
                    let uri = f.get("uri").and_then(|u| u.as_str())?.to_string();
                    let name = f.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()).unwrap_or_else(|| {
                        let base = uri.rsplit('/').next().unwrap_or("附件");
                        let base = base.split('?').next().unwrap_or(base);
                        if base.starts_with("data:") { "粘贴的图片".to_string() } else { base.to_string() }
                    });
                    let is_image = uri.starts_with("data:image") || name.to_ascii_lowercase().ends_with(".png") || name.to_ascii_lowercase().ends_with(".jpg");
                    Some(Attachment { uri, name, is_image })
                }).collect()).unwrap_or_default();
                out.push(ChatMessage {
                    id, role: Role::User, created_at: created, completed_at: None,
                    parts: vec![Part::Text { text }], agent: None, model: None, provider: None,
                    tokens: None, cost: 0.0, error: None, finish: None, attachments, changed_files: Vec::new(),
                });
            }
            "assistant" => {
                let mut parts = Vec::new();
                if let Some(content) = m.get("content").and_then(|c| c.as_array()) {
                    for c in content {
                        match c.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                            "text" => {
                                let t = c.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string();
                                if !t.is_empty() { parts.push(Part::Text { text: t }); }
                            }
                            "reasoning" => {
                                let t = c.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string();
                                if !t.is_empty() { parts.push(Part::Reasoning { text: t }); }
                            }
                            "tool" => parts.push(Part::Tool(tool_from_json(c))),
                            _ => {}
                        }
                    }
                }
                let model = m.get("model").and_then(|mm| mm.get("id")).and_then(|x| x.as_str()).map(|s| s.to_string());
                let provider = m.get("model").and_then(|mm| mm.get("providerID")).and_then(|x| x.as_str()).map(|s| s.to_string());
                let tokens = m.get("tokens").map(TokenUsage::from_json);
                let error = m.get("error").and_then(structured_error);
                let snapshot_files: Vec<String> = m.pointer("/snapshot/files").and_then(|f| f.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
                let changed_files = snapshot_files.into_iter().map(|file| FileDiff { file, patch: String::new(), additions: 0, deletions: 0, status: "modified".into() }).collect();
                out.push(ChatMessage {
                    id, role: Role::Assistant, created_at: created,
                    completed_at: time.get("completed").and_then(|t| t.as_i64()),
                    parts,
                    agent: m.get("agent").and_then(|x| x.as_str()).map(|s| s.to_string()),
                    model, provider, tokens, cost: m.get("cost").and_then(|c| c.as_f64()).unwrap_or(0.0),
                    error, finish: m.get("finish").and_then(|f| f.as_str()).map(|s| s.to_string()),
                    attachments: Vec::new(), changed_files,
                });
            }
            _ => {}
        }
    }
    out
}

pub fn form_from_json(f: &Value) -> FormRequest {
    let fields = f.get("fields").and_then(|x| x.as_array()).map(|arr| arr.iter().map(|fd| {
        let name = fd.get("name").and_then(|x| x.as_str()).or_else(|| fd.get("key").and_then(|x| x.as_str())).or_else(|| fd.get("id").and_then(|x| x.as_str())).unwrap_or("").to_string();
        let kind = fd.get("type").and_then(|x| x.as_str()).or_else(|| fd.get("kind").and_then(|x| x.as_str())).unwrap_or("string").to_string();
        let options: Vec<String> = fd.get("options").and_then(|o| o.as_array()).map(|a| a.iter().filter_map(|o| {
            o.as_str().map(|s| s.to_string()).or_else(|| o.get("label").and_then(|l| l.as_str()).map(|s| s.to_string())).or_else(|| o.get("value").and_then(|l| l.as_str()).map(|s| s.to_string()))
        }).collect()).unwrap_or_default();
        FormFieldDef {
            label: fd.get("label").and_then(|x| x.as_str()).or_else(|| fd.get("title").and_then(|x| x.as_str())).unwrap_or(&name).to_string(),
            description: fd.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            multiple: fd.get("multiple").and_then(|x| x.as_bool()).unwrap_or(false) || kind.to_ascii_lowercase().contains("multi"),
            required: fd.get("required").and_then(|x| x.as_bool()).unwrap_or(false),
            name, kind, options,
        }
    }).collect()).unwrap_or_default();
    FormRequest {
        id: f.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        session_id: f.get("sessionID").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        title: f.get("title").and_then(|x| x.as_str()).unwrap_or("需要你的确认").to_string(),
        fields,
    }
}

#[allow(dead_code)]
pub fn unused_now() -> i64 { now_ms() }
