//! AI 相关 Tauri 命令薄封装：校验工作目录后转发给 `AiManager`。

use std::collections::HashMap;

use serde_json::Value;
use tauri::State;

use crate::ai::{
    direct::{self, DirectTestResult},
    AiManager, AiTurnRequest, CliInfo, CliKind, CliModelCatalog, OpencodeState, PermissionModeOption,
};
use crate::commands::{resolve_existing, AppState};

#[tauri::command]
pub async fn ai_detect_clis() -> Result<Vec<CliInfo>, String> {
    tauri::async_runtime::spawn_blocking(crate::ai::cli::detect_clis)
        .await
        .map_err(|e| format!("检测 CLI 失败：{e}"))
}

#[tauri::command]
pub fn ai_permission_options(
    ai: State<'_, AiManager>,
) -> HashMap<CliKind, Vec<PermissionModeOption>> {
    ai.inner().permission_options()
}

#[tauri::command]
pub async fn ai_list_models(
    state: State<'_, AppState>,
    ai: State<'_, AiManager>,
    cli: CliKind,
    dir: Option<String>,
) -> Result<CliModelCatalog, String> {
    let validated_dir = dir.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let roots = state.roots();
        let path = resolve_existing(trimmed, &roots).ok()?;
        let target = if path.is_dir() {
            path
        } else {
            path.parent()?.to_path_buf()
        };
        Some(target.to_string_lossy().to_string())
    });
    let mgr = ai.inner().clone();
    mgr.list_models(cli, validated_dir).await
}

#[tauri::command]
pub fn ai_start_turn(
    state: State<'_, AppState>,
    ai: State<'_, AiManager>,
    req: AiTurnRequest,
) -> Result<(), String> {
    let cwd_text = if req.cli == CliKind::Direct {
        String::new()
    } else {
        let roots = state.roots();
        let cwd = resolve_existing(req.cwd.trim(), &roots)?;
        if !cwd.is_dir() {
            return Err("工作目录不存在或不是文件夹".into());
        }
        cwd.to_string_lossy().to_string()
    };
    ai.inner().start_turn(req, cwd_text)
}

#[tauri::command]
pub fn ai_cancel_turn(ai: State<'_, AiManager>, turn_id: String) -> bool {
    ai.inner().cancel_turn(&turn_id)
}

#[tauri::command]
pub async fn ai_reply_permission(
    ai: State<'_, AiManager>,
    turn_id: String,
    request_id: String,
    decision: String,
) -> Result<(), String> {
    ai.inner().reply_permission(&turn_id, &request_id, &decision).await
}

#[tauri::command]
pub async fn ai_reply_form(
    ai: State<'_, AiManager>,
    turn_id: String,
    form_id: String,
    answer: Option<Value>,
) -> Result<(), String> {
    ai.inner().reply_form(&turn_id, &form_id, answer).await
}

#[tauri::command]
pub fn ai_opencode_state(ai: State<'_, AiManager>) -> OpencodeState {
    ai.inner().opencode_state()
}

#[tauri::command]
pub fn ai_restart_opencode(ai: State<'_, AiManager>) -> Result<(), String> {
    ai.inner().restart_opencode();
    Ok(())
}

#[tauri::command]
pub fn ai_load_threads(ai: State<'_, AiManager>) -> Vec<Value> {
    ai.inner().load_threads()
}

#[tauri::command]
pub fn ai_save_threads(ai: State<'_, AiManager>, threads: Vec<Value>) -> Result<(), String> {
    ai.inner().save_threads(threads)
}

#[tauri::command]
pub fn ai_direct_has_key() -> Result<bool, String> {
    direct::has_api_key()
}

#[tauri::command]
pub fn ai_direct_set_key(key: String) -> Result<(), String> {
    direct::set_api_key(&key)
}

#[tauri::command]
pub fn ai_direct_delete_key() -> Result<(), String> {
    direct::delete_api_key()
}

#[tauri::command]
pub async fn ai_direct_test(
    base_url: String,
    model: Option<String>,
) -> Result<DirectTestResult, String> {
    direct::test_connection(&base_url, model.as_deref()).await
}
