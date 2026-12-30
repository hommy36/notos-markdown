//! Notos AI module: adapts the four local CLI agents (OpenCode / Claude Code /
//! Codex CLI / Kimi Code) to Tauri commands + `notos://ai-event` events.
//!
//! The protocol adapters under `agents/` and `opencode.rs` are ported from
//! CovibeHub's core (bidirectional permission / plan / form protocols); this file
//! is the Notos facade that maps turn ids, enforces default/full-access permission
//! semantics and handles thread persistence.

pub mod agents;
pub mod cli;
pub mod cli_models;
pub mod direct;
pub mod opencode;
pub mod permission;
pub mod protocol;
pub mod types;
pub mod util;

pub use cli_models::{CliModel, CliModelCatalog};
pub use permission::PermissionModeOption;
pub use protocol::{AiTurnRequest, FrontendEvent, OpencodeState};
pub use types::{
    Attachment, ChatMessage, CliInfo, CliKind, FormFieldDef, FormRequest, Part, PermissionRequest,
    TokenUsage, ToolPart, ToolStatus,
};

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::ai::agents::{AgentManager, CliResponse, CliTurnRequest};
use crate::ai::opencode::{AgentEvent as CoreEvent, ModelRef, OpenCode, TurnOutcome};
use crate::ai::protocol::FrontendEvent as Fe;
use crate::ai::types::ModelInfo;
use crate::ai::util::{first_line, truncate_chars, write_atomic};

pub const AI_EVENT: &str = "notos://ai-event";
const SERVER_TURN_ID: &str = "__opencode_server__";

#[derive(Clone)]
pub struct AiManager {
    inner: Arc<AiInner>,
}

struct TurnRec {
    epoch: u64,
    cli: CliKind,
    kind: String,
    full_access: bool,
    keys: Vec<String>,
    ended: bool,
}

#[derive(Default)]
struct Registry {
    turns: HashMap<String, TurnRec>,
    key_to_turn: HashMap<String, String>,
    next_epoch: u64,
}

struct AiInner {
    app: AppHandle,
    agents: AgentManager,
    opencode: OpenCode,
    registry: Mutex<Registry>,
    direct_tasks: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    threads_path: PathBuf,
    fallback_threads_path: PathBuf,
}

fn emit_app(inner: &AiInner, ev: Fe) {
    let _ = inner.app.emit(AI_EVENT, ev);
}

fn cli_from_key(key: &str) -> CliKind {
    let prefix = key.split(':').next().unwrap_or("");
    CliKind::from_id(prefix)
}

fn resolve_threads_paths(app: &AppHandle) -> (PathBuf, PathBuf) {
    let fallback = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join("notos-data").join("ai").join("threads.json")))
        .unwrap_or_else(|| std::env::temp_dir().join("notos-ai-threads.json"));
    let primary = app
        .path()
        .app_local_data_dir()
        .map(|d| d.join("ai").join("threads.json"))
        .unwrap_or_else(|_| fallback.clone());
    (primary, fallback)
}

fn sanitize_messages(messages: Vec<ChatMessage>) -> Vec<ChatMessage> {
    messages
        .into_iter()
        .map(|mut m| {
            if let Some(err) = m.error.as_mut() {
                if err.chars().count() > 4000 {
                    *err = truncate_chars(err, 4000);
                }
            }
            for part in m.parts.iter_mut() {
                if let Part::Tool(tool) = part {
                    if tool.output.chars().count() > 20_000 {
                        tool.output = truncate_chars(&tool.output, 20_000);
                    }
                }
            }
            m
        })
        .collect()
}

fn parse_opencode_model(model: Option<&str>, effort: Option<&str>) -> Option<ModelRef> {
    let raw = model?.trim();
    if raw.is_empty() {
        return None;
    }
    let (provider_id, id) = raw.split_once('/')?;
    if provider_id.is_empty() || id.is_empty() {
        return None;
    }
    let variant = effort
        .map(str::trim)
        .filter(|e| cli_models::is_valid_effort(e))
        .map(|e| e.to_string());
    Some(ModelRef {
        id: id.to_string(),
        provider_id: provider_id.to_string(),
        variant,
    })
}

fn catalog_from_opencode(models: Vec<ModelInfo>) -> CliModelCatalog {
    let mut out: Vec<CliModel> = models
        .into_iter()
        .map(|m| {
            let id = m.key();
            let supports_thinking = !m.variants.is_empty();
            CliModel {
                id,
                name: m.name.clone(),
                provider: if m.provider_name.is_empty() { m.provider_id.clone() } else { m.provider_name.clone() },
                model: Some(m.id.clone()),
                context_limit: if m.context_limit > 0 { Some(m.context_limit) } else { None },
                supports_images: m.supports_images,
                supports_thinking,
                efforts: m.variants.clone(),
                default_effort: None,
                description: None,
                is_default: false,
            }
        })
        .collect();
    let default_model = out.first().map(|m| m.id.clone());
    if let Some(d) = default_model.as_ref() {
        if let Some(m) = out.iter_mut().find(|m| &m.id == d) {
            m.is_default = true;
        }
    }
    CliModelCatalog {
        cli: "opencode".into(),
        models: out,
        default_model,
        default_effort: None,
        provider_name: None,
        source: "opencode /api/model".into(),
        error: None,
    }
}

impl AiManager {
    pub fn new(app: AppHandle) -> Self {
        let agents = AgentManager::new();
        let opencode = OpenCode::new(0);
        let (threads_path, fallback_threads_path) = resolve_threads_paths(&app);
        let inner = Arc::new(AiInner {
            app,
            agents,
            opencode,
            registry: Mutex::new(Registry::default()),
            direct_tasks: Mutex::new(HashMap::new()),
            threads_path,
            fallback_threads_path,
        });

        // Relay CLI adapter events (blocking broadcast -> async recv).
        {
            let mut rx = inner.agents.subscribe();
            let relay_inner = inner.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(ev) => handle_core_event(&relay_inner, ev),
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });
        }
        // Relay OpenCode SSE events.
        {
            let mut rx = inner.opencode.subscribe();
            let relay_inner = inner.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(ev) => handle_core_event(&relay_inner, ev),
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });
        }

        Self { inner }
    }

    pub fn detect_clis(&self) -> Vec<CliInfo> {
        cli::detect_clis()
    }

    pub fn permission_options(&self) -> HashMap<CliKind, Vec<PermissionModeOption>> {
        let mut map = HashMap::new();
        for cli in CliKind::all() {
            map.insert(cli, permission::options_for_frontend(cli));
        }
        map
    }

    pub fn opencode_state(&self) -> OpencodeState {
        let st = self.inner.opencode.state();
        OpencodeState {
            ready: st.ready,
            port: st.port,
            version: st.version,
            error: st.error,
            exe: st.exe,
        }
    }

    pub fn restart_opencode(&self) {
        self.inner.opencode.restart();
    }

    async fn ensure_opencode_ready(&self) -> Result<(), String> {
        if self.inner.opencode.state().ready {
            return Ok(());
        }
        self.inner.opencode.start();
        // Imminent failures (missing exe / spawn error) set error synchronously.
        let st = self.inner.opencode.state();
        if !st.ready {
            if let Some(err) = st.error.clone() {
                return Err(err);
            }
        }
        for _ in 0..60 {
            let st = self.inner.opencode.state();
            if st.ready {
                return Ok(());
            }
            if st.error.is_some() && st.password.is_none() {
                return Err(st.error.unwrap_or_else(|| "OpenCode 服务启动失败".into()));
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        let st = self.inner.opencode.state();
        Err(st.error.unwrap_or_else(|| "OpenCode 服务启动超时".into()))
    }

    pub async fn list_models(&self, cli: CliKind, dir: Option<String>) -> Result<CliModelCatalog, String> {
        match cli {
            CliKind::OpenCode => {
                self.ensure_opencode_ready().await?;
                let dir = dir.unwrap_or_default();
                let models = self
                    .inner
                    .opencode
                    .models(&dir)
                    .await
                    .map_err(|e| format!("获取 OpenCode 模型失败：{e}"))?;
                Ok(catalog_from_opencode(models))
            }
            other => tauri::async_runtime::spawn_blocking(move || cli_models::load_cli_models(other))
                .await
                .map_err(|e| format!("加载模型目录失败：{e}")),
        }
    }

    pub fn start_turn(&self, req: AiTurnRequest, cwd: String) -> Result<(), String> {
        if req.turn_id.trim().is_empty() {
            return Err("turn_id 不能为空".into());
        }
        if req.prompt.trim().is_empty() {
            return Err("提示词不能为空".into());
        }
        let cli = req.cli;
        let kind = if req.kind == "rewrite" { "rewrite" } else { "chat" }.to_string();
        let (mode, full_access) = if kind == "rewrite" {
            // Inline rewrites must never inherit writable / skip-permission chat modes.
            (permission::rewrite_safe_id(cli).to_string(), false)
        } else {
            let m = permission::normalize(cli, req.permission_mode.as_deref().unwrap_or("")).to_string();
            let full = permission::is_full_access(cli, &m);
            (m, full)
        };
        let turn_id = req.turn_id.clone();

        // Duplicate turn_id: cancel the previous run first.
        let exists = self.inner.registry.lock().unwrap().turns.contains_key(&turn_id);
        if exists {
            self.cancel_turn(&turn_id);
        }

        let initial_key = format!("{}:local_{}", cli.id(), turn_id);
        let epoch = {
            let mut reg = self.inner.registry.lock().unwrap();
            reg.next_epoch = reg.next_epoch.wrapping_add(1);
            let epoch = reg.next_epoch;
            let keys = if cli == CliKind::OpenCode { Vec::new() } else { vec![initial_key.clone()] };
            reg.turns.insert(
                turn_id.clone(),
                TurnRec { epoch, cli, kind, full_access, keys, ended: false },
            );
            if cli != CliKind::OpenCode {
                reg.key_to_turn.insert(initial_key.clone(), turn_id.clone());
            }
            epoch
        };
        let _ = epoch;
        emit_app(&self.inner, Fe::TurnStarted { turn_id: turn_id.clone(), cli });

        match cli {
            CliKind::OpenCode => {
                let inner = self.inner.clone();
                let req2 = req.clone();
                tauri::async_runtime::spawn(async move {
                    run_opencode_turn(inner, req2, cwd, mode).await;
                });
                Ok(())
            }
            CliKind::Direct => {
                let config = req
                    .direct_config
                    .clone()
                    .ok_or_else(|| "缺少直连 API 配置（Base URL / Model）".to_string())?;
                let messages = req
                    .direct_messages
                    .clone()
                    .filter(|m| !m.is_empty())
                    .unwrap_or_else(|| {
                        vec![direct::DirectMessage {
                            role: "user".into(),
                            content: req.prompt.clone(),
                        }]
                    });
                let inner = self.inner.clone();
                let tid = turn_id.clone();
                let model_name = config.model.clone();
                let msg_id = format!("direct_{tid}");
                let handle = tauri::async_runtime::spawn(async move {
                    let inner_start = inner.clone();
                    let tid_start = tid.clone();
                    let mid_start = msg_id.clone();
                    let model_start = model_name.clone();
                    let inner_text = inner.clone();
                    let tid_text = tid.clone();
                    let mid_text = msg_id.clone();
                    let inner_reason = inner.clone();
                    let tid_reason = tid.clone();
                    let mid_reason = msg_id.clone();
                    let inner_usage = inner.clone();
                    let tid_usage = tid.clone();
                    let mid_usage = msg_id.clone();
                    let model_usage = model_name.clone();
                    let res = direct::run_stream(
                        config,
                        messages,
                        move || {
                            emit_app(
                                &inner_start,
                                Fe::StepStarted {
                                    turn_id: tid_start,
                                    cli: CliKind::Direct,
                                    message_id: mid_start,
                                    agent: Some("direct".into()),
                                    model: Some(model_start),
                                },
                            );
                        },
                        move |delta| {
                            emit_app(
                                &inner_text,
                                Fe::Delta {
                                    turn_id: tid_text.clone(),
                                    cli: CliKind::Direct,
                                    message_id: mid_text.clone(),
                                    reasoning: false,
                                    delta,
                                },
                            );
                        },
                        move |delta| {
                            emit_app(
                                &inner_reason,
                                Fe::Delta {
                                    turn_id: tid_reason.clone(),
                                    cli: CliKind::Direct,
                                    message_id: mid_reason.clone(),
                                    reasoning: true,
                                    delta,
                                },
                            );
                        },
                        move |tokens| {
                            emit_app(
                                &inner_usage,
                                Fe::StepUsage {
                                    turn_id: tid_usage.clone(),
                                    cli: CliKind::Direct,
                                    message_id: mid_usage.clone(),
                                    tokens,
                                    cost: 0.0,
                                    model: Some(model_usage.clone()),
                                },
                            );
                        },
                    )
                    .await;
                    if let Ok(mut map) = inner.direct_tasks.lock() {
                        map.remove(&tid);
                    }
                    let maybe_epoch = {
                        let mut reg = inner.registry.lock().unwrap();
                        let Some(rec) = reg.turns.get_mut(&tid) else { return; };
                        if rec.ended {
                            return;
                        }
                        rec.ended = true;
                        Some(rec.epoch)
                    };
                    if let Some(ep) = maybe_epoch {
                        match res {
                            Ok(()) => emit_app(
                                &inner,
                                Fe::TurnEnded {
                                    turn_id: tid.clone(),
                                    cli: CliKind::Direct,
                                    outcome: TurnOutcome::Succeeded,
                                    error: None,
                                },
                            ),
                            Err(err) => emit_app(
                                &inner,
                                Fe::TurnEnded {
                                    turn_id: tid.clone(),
                                    cli: CliKind::Direct,
                                    outcome: TurnOutcome::Failed,
                                    error: Some(err),
                                },
                            ),
                        }
                        schedule_cleanup(inner, tid, ep);
                    }
                });
                if let Ok(mut map) = self.inner.direct_tasks.lock() {
                    map.insert(turn_id, handle);
                }
                Ok(())
            }
            _ => {
                let cli_req = CliTurnRequest {
                    cli,
                    key: initial_key,
                    session_id: req.session_id.filter(|s| !s.trim().is_empty()),
                    cwd,
                    prompt: req.prompt,
                    attachments: Vec::new(),
                    model: req.model.filter(|s| !s.trim().is_empty()),
                    permission_mode: if cli == CliKind::Codex { None } else { Some(mode.clone()) },
                    effort: req.effort.filter(|s| !s.trim().is_empty()),
                    sandbox_mode: if cli == CliKind::Codex { Some(mode.clone()) } else { None },
                    proxy_port: 0,
                };
                self.inner.agents.start_turn(cli_req);
                Ok(())
            }
        }
    }

    pub fn cancel_turn(&self, turn_id: &str) -> bool {
        let info = {
            let mut reg = self.inner.registry.lock().unwrap();
            let Some(rec) = reg.turns.get_mut(turn_id) else { return false; };
            if rec.ended {
                return false;
            }
            rec.ended = true;
            (rec.epoch, rec.cli, rec.keys.clone())
        };
        let (epoch, cli, keys) = info;
        if cli == CliKind::OpenCode {
            for key in &keys {
                let sid = key.strip_prefix("opencode:").unwrap_or(key).to_string();
                let oc = self.inner.opencode.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = oc.interrupt(&sid).await;
                });
            }
        } else if cli == CliKind::Direct {
            if let Ok(mut map) = self.inner.direct_tasks.lock() {
                if let Some(handle) = map.remove(turn_id) {
                    handle.abort();
                }
            }
        } else {
            for key in &keys {
                let _ = self.inner.agents.cancel(key);
            }
        }
        emit_app(
            &self.inner,
            Fe::TurnEnded {
                turn_id: turn_id.to_string(),
                cli,
                outcome: TurnOutcome::Interrupted,
                error: None,
            },
        );
        schedule_cleanup(self.inner.clone(), turn_id.to_string(), epoch);
        true
    }

    pub async fn reply_permission(&self, turn_id: &str, request_id: &str, decision: &str) -> Result<(), String> {
        let decision = decision.trim();
        if !matches!(decision, "once" | "always" | "reject" | "revise") {
            return Err("无效的权限应答".into());
        }
        let (cli, key) = {
            let reg = self.inner.registry.lock().unwrap();
            let Some(rec) = reg.turns.get(turn_id) else {
                return Err("当前没有等待应答的回合".into());
            };
            if rec.ended {
                return Err("回合已结束，卡片已失效".into());
            }
            let key = rec.keys.last().cloned().ok_or_else(|| "回合尚未绑定会话".to_string())?;
            (rec.cli, key)
        };
        if cli == CliKind::OpenCode {
            let sid = key.strip_prefix("opencode:").unwrap_or(&key).to_string();
            self.inner
                .opencode
                .reply_permission(&sid, request_id, decision)
                .await
                .map_err(|e| format!("OpenCode 权限应答失败：{e}"))
        } else {
            let sent = self.inner.agents.respond(
                &key,
                CliResponse::Permission { request_id: request_id.to_string(), decision: decision.to_string() },
            );
            if sent { Ok(()) } else { Err("当前没有等待应答的 CLI 回合".into()) }
        }
    }

    pub async fn reply_form(
        &self,
        turn_id: &str,
        form_id: &str,
        answer: Option<serde_json::Value>,
    ) -> Result<(), String> {
        let (cli, key) = {
            let reg = self.inner.registry.lock().unwrap();
            let Some(rec) = reg.turns.get(turn_id) else {
                return Err("当前没有等待应答的回合".into());
            };
            if rec.ended {
                return Err("回合已结束，表单已失效".into());
            }
            let key = rec.keys.last().cloned().ok_or_else(|| "回合尚未绑定会话".to_string())?;
            (rec.cli, key)
        };
        if cli == CliKind::OpenCode {
            let sid = key.strip_prefix("opencode:").unwrap_or(&key).to_string();
            match answer {
                Some(a) => self.inner.opencode.reply_form(&sid, form_id, a).await,
                None => self.inner.opencode.delete_form(&sid, form_id).await,
            }
            .map_err(|e| format!("OpenCode 表单应答失败：{e}"))
        } else {
            let resp = match answer {
                Some(answer) => CliResponse::Form { form_id: form_id.to_string(), answer },
                None => CliResponse::FormDismiss { form_id: form_id.to_string() },
            };
            let sent = self.inner.agents.respond(&key, resp);
            if sent { Ok(()) } else { Err("当前没有等待应答的 CLI 回合".into()) }
        }
    }

    pub fn load_threads(&self) -> Vec<serde_json::Value> {
        let try_read = |path: &std::path::Path| -> Option<Vec<serde_json::Value>> {
            let text = std::fs::read_to_string(path).ok()?;
            let v: serde_json::Value = serde_json::from_str(&text).ok()?;
            let arr = if v.is_array() {
                v.as_array().cloned().unwrap_or_default()
            } else if let Some(arr) = v.get("threads").and_then(|t| t.as_array()) {
                arr.clone()
            } else {
                return Some(Vec::new());
            };
            Some(arr)
        };
        if let Some(list) = try_read(&self.inner.threads_path) {
            return list;
        }
        // Corrupt primary file: keep a backup copy for the user, then fall back.
        if self.inner.threads_path.is_file() {
            let mut bak = self.inner.threads_path.clone();
            bak.set_extension("json.bak");
            let _ = std::fs::copy(&self.inner.threads_path, &bak);
        }
        try_read(&self.inner.fallback_threads_path).unwrap_or_default()
    }

    pub fn save_threads(&self, mut threads: Vec<serde_json::Value>) -> Result<(), String> {
        if threads.len() > 30 {
            threads.truncate(30);
        }
        let payload = serde_json::json!({ "version": 1, "threads": threads });
        let bytes = serde_json::to_vec_pretty(&payload).map_err(|e| format!("序列化会话失败：{e}"))?;
        match write_atomic(&self.inner.threads_path, &bytes) {
            Ok(()) => Ok(()),
            Err(primary_err) => {
                if self.inner.threads_path != self.inner.fallback_threads_path {
                    write_atomic(&self.inner.fallback_threads_path, &bytes)
                        .map_err(|fallback_err| format!("写入会话记录失败：{primary_err}；回退路径也失败：{fallback_err}"))
                } else {
                    Err(format!("写入会话记录失败：{primary_err}"))
                }
            }
        }
    }

    pub fn shutdown(&self) {
        self.inner.agents.shutdown();
        self.inner.opencode.shutdown();
        if let Ok(mut reg) = self.inner.registry.lock() {
            reg.turns.clear();
            reg.key_to_turn.clear();
        }
    }
}

async fn run_opencode_turn(inner: Arc<AiInner>, req: AiTurnRequest, cwd: String, mode: String) {
    let cli = CliKind::OpenCode;
    let turn_id = req.turn_id.clone();
    let agent = if mode == "plan" { "plan" } else { "build" };
    let model_ref = parse_opencode_model(req.model.as_deref(), req.effort.as_deref());
    let title = truncate_chars(first_line(&req.prompt), 36);

    if let Err(e) = ensure_opencode_ready(&inner).await {
        fail_turn(&inner, &turn_id, cli, format!("OpenCode 服务未就绪：{e}"));
        return;
    }

    let sid = match req.session_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s.to_string(),
        None => match inner.opencode.create_session(&cwd, Some(&title), Some(agent), model_ref.clone()).await {
            Ok(sess) => sess.id,
            Err(e) => {
                fail_turn(&inner, &turn_id, cli, format!("创建 OpenCode 会话失败：{e}"));
                return;
            }
        },
    };

    let key = format!("opencode:{sid}");
    {
        let mut reg = inner.registry.lock().unwrap();
        let epoch = match reg.turns.get(&turn_id) {
            Some(rec) if !rec.ended => rec.epoch,
            Some(rec) => rec.epoch,
            None => return,
        };
        if let Some(rec) = reg.turns.get_mut(&turn_id) {
            if rec.ended {
                return;
            }
            if !rec.keys.contains(&key) {
                rec.keys.push(key.clone());
            }
        }
        reg.key_to_turn.insert(key, turn_id.clone());
        let _ = epoch;
    }
    emit_app(
        &inner,
        Fe::SessionBound { turn_id: turn_id.clone(), cli, session_id: sid.clone() },
    );

    if let Err(e) = inner
        .opencode
        .prompt(&sid, &req.prompt, Vec::new(), model_ref.as_ref(), Some(agent))
        .await
    {
        fail_turn(&inner, &turn_id, cli, format!("发送 OpenCode 提示失败：{e}"));
    }
}

async fn ensure_opencode_ready(inner: &Arc<AiInner>) -> Result<(), String> {
    if inner.opencode.state().ready {
        return Ok(());
    }
    inner.opencode.start();
    let st = inner.opencode.state();
    if !st.ready {
        if let Some(err) = st.error.clone() {
            return Err(err);
        }
    }
    for _ in 0..60 {
        let st = inner.opencode.state();
        if st.ready {
            return Ok(());
        }
        if st.error.is_some() && st.password.is_none() {
            return Err(st.error.unwrap_or_else(|| "OpenCode 服务启动失败".into()));
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    let st = inner.opencode.state();
    Err(st.error.unwrap_or_else(|| "OpenCode 服务启动超时".into()))
}

fn fail_turn(inner: &Arc<AiInner>, turn_id: &str, cli: CliKind, message: String) {
    emit_app(inner, Fe::Error { turn_id: Some(turn_id.to_string()), cli: Some(cli), message: message.clone() });
    end_turn(inner, turn_id, cli, TurnOutcome::Failed, Some(message));
}

fn end_turn(inner: &Arc<AiInner>, turn_id: &str, cli: CliKind, outcome: TurnOutcome, error: Option<String>) {
    let epoch = {
        let mut reg = inner.registry.lock().unwrap();
        match reg.turns.get_mut(turn_id) {
            Some(rec) if !rec.ended => {
                rec.ended = true;
                rec.epoch
            }
            _ => return,
        }
    };
    emit_app(inner, Fe::TurnEnded { turn_id: turn_id.to_string(), cli, outcome, error });
    schedule_cleanup(inner.clone(), turn_id.to_string(), epoch);
}

fn schedule_cleanup(inner: Arc<AiInner>, turn_id: String, epoch: u64) {
    // Keep the key -> turn mapping briefly so late Messages / usage snapshots from
    // OpenCode / CLI adapters still reach the frontend after TurnEnded.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        let mut reg = inner.registry.lock().unwrap();
        let matches = reg.turns.get(&turn_id).map(|r| r.epoch == epoch).unwrap_or(false);
        if matches {
            reg.turns.remove(&turn_id);
            reg.key_to_turn.retain(|_, v| v != &turn_id);
        }
    });
}

fn lookup_turn(inner: &Arc<AiInner>, key: &str) -> Option<(String, CliKind, bool, bool, String)> {
    let reg = inner.registry.lock().unwrap();
    let tid = reg.key_to_turn.get(key)?.clone();
    let rec = reg.turns.get(&tid)?;
    Some((tid, rec.cli, rec.full_access, rec.ended, rec.kind.clone()))
}

fn auto_reply_permission(inner: &Arc<AiInner>, key: &str, cli: CliKind, request_id: &str, decision: &str) {
    if cli == CliKind::OpenCode {
        let sid = key.strip_prefix("opencode:").unwrap_or(key).to_string();
        let oc = inner.opencode.clone();
        let request_id = request_id.to_string();
        let decision = decision.to_string();
        tauri::async_runtime::spawn(async move {
            let _ = oc.reply_permission(&sid, &request_id, &decision).await;
        });
    } else {
        let _ = inner.agents.respond(
            key,
            CliResponse::Permission { request_id: request_id.to_string(), decision: decision.to_string() },
        );
    }
}

fn auto_dismiss_form(inner: &Arc<AiInner>, key: &str, cli: CliKind, form_id: &str) {
    if cli == CliKind::OpenCode {
        let sid = key.strip_prefix("opencode:").unwrap_or(key).to_string();
        let oc = inner.opencode.clone();
        let form_id = form_id.to_string();
        tauri::async_runtime::spawn(async move {
            let _ = oc.delete_form(&sid, &form_id).await;
        });
    } else {
        let _ = inner.agents.respond(key, CliResponse::FormDismiss { form_id: form_id.to_string() });
    }
}

fn handle_core_event(inner: &Arc<AiInner>, ev: CoreEvent) {
    match ev {
        CoreEvent::Server { ready, error, version } => {
            emit_app(
                inner,
                Fe::Server {
                    turn_id: SERVER_TURN_ID.into(),
                    cli: CliKind::OpenCode,
                    ready,
                    error,
                    version,
                },
            );
        }
        CoreEvent::SessionBound { temp_key, session } => {
            let new_key = session.key();
            let info = {
                let mut reg = inner.registry.lock().unwrap();
                let Some(tid) = reg.key_to_turn.get(&temp_key).cloned() else { return; };
                let cli = reg
                    .turns
                    .get(&tid)
                    .map(|r| r.cli)
                    .unwrap_or_else(|| cli_from_key(&new_key));
                if let Some(rec) = reg.turns.get_mut(&tid) {
                    if !rec.keys.contains(&new_key) {
                        rec.keys.push(new_key.clone());
                    }
                }
                reg.key_to_turn.insert(new_key, tid.clone());
                (tid, cli)
            };
            emit_app(
                inner,
                Fe::SessionBound { turn_id: info.0, cli: info.1, session_id: session.id },
            );
        }
        CoreEvent::TurnStarted { .. } => {
            // Wrapper emits TurnStarted when the turn is registered.
        }
        CoreEvent::StepStarted { key, message_id, agent, model } => {
            let Some((tid, cli, _, _, _)) = lookup_turn(inner, &key) else { return; };
            emit_app(inner, Fe::StepStarted { turn_id: tid, cli, message_id, agent, model });
        }
        CoreEvent::Delta { key, message_id, reasoning, delta } => {
            let Some((tid, cli, _, _, _)) = lookup_turn(inner, &key) else { return; };
            emit_app(inner, Fe::Delta { turn_id: tid, cli, message_id, reasoning, delta });
        }
        CoreEvent::Messages { key, messages } => {
            let Some((tid, cli, _, _, _)) = lookup_turn(inner, &key) else { return; };
            emit_app(
                inner,
                Fe::Messages { turn_id: tid, cli, messages: sanitize_messages(messages) },
            );
        }
        CoreEvent::StepUsage { key, message_id, tokens, cost, model } => {
            let Some((tid, cli, _, _, _)) = lookup_turn(inner, &key) else { return; };
            emit_app(inner, Fe::StepUsage { turn_id: tid, cli, message_id, tokens, cost, model });
        }
        CoreEvent::SessionUsage { .. } | CoreEvent::SessionsChanged => {}
        CoreEvent::TurnEnded { key, outcome, error } => {
            let Some((tid, cli, _, _, _)) = lookup_turn(inner, &key) else { return; };
            end_turn(inner, &tid, cli, outcome, error);
        }
        CoreEvent::Permissions { key, requests } => {
            let Some((tid, cli, full, ended, kind)) = lookup_turn(inner, &key) else { return; };
            if ended {
                return;
            }
            if kind == "rewrite" {
                for r in &requests {
                    auto_reply_permission(inner, &key, cli, &r.id, "reject");
                }
                return;
            }
            let mut remaining = Vec::new();
            for r in requests {
                let is_plan = r.kind.as_deref() == Some("plan");
                if full && !is_plan {
                    auto_reply_permission(inner, &key, cli, &r.id, "once");
                } else {
                    remaining.push(r);
                }
            }
            if !full || !remaining.is_empty() {
                emit_app(inner, Fe::Permissions { turn_id: tid, cli, requests: remaining });
            }
        }
        CoreEvent::Forms { key, forms } => {
            let Some((tid, cli, _, ended, kind)) = lookup_turn(inner, &key) else { return; };
            if ended {
                return;
            }
            if kind == "rewrite" {
                for f in &forms {
                    auto_dismiss_form(inner, &key, cli, &f.id);
                }
                return;
            }
            emit_app(inner, Fe::Forms { turn_id: tid, cli, forms });
        }
        CoreEvent::Error { key, message } => {
            // Errors may arrive before/without a turn mapping (e.g. server error).
            match key.as_deref().and_then(|k| lookup_turn(inner, k)) {
                Some((tid, cli, _, _, _)) => {
                    emit_app(inner, Fe::Error { turn_id: Some(tid), cli: Some(cli), message });
                }
                None => {
                    let cli = key.as_deref().map(cli_from_key);
                    let tid = key.as_deref().and_then(|k| inner.registry.lock().unwrap().key_to_turn.get(k).cloned());
                    emit_app(inner, Fe::Error { turn_id: tid, cli, message });
                }
            }
        }
    }
}
