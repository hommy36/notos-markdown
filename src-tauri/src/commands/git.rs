//! 轻量 Git 命令层（C2）：所有入口统一经 `AppState` 允许根校验后委托给 `crate::git`。

use std::path::PathBuf;

use tauri::State;

use crate::commands::{resolve_existing, resolve_target, AppState};
use crate::git::{self, GitCommandOutput, GitFileStatus, GitRepoInfo};

async fn require_repo_root(state: &AppState, raw_root: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = resolve_existing(raw_root, &state.roots())?;
    let info = git::repo_info(&root).await;
    if !info.is_repo {
        return Err("当前目录不是 Git 仓库".to_string());
    }
    let repo_root = PathBuf::from(info.repo_root.unwrap_or_default());
    Ok((root, repo_root))
}

#[tauri::command]
pub async fn git_repo_info(
    state: State<'_, AppState>,
    root: String,
) -> Result<GitRepoInfo, String> {
    let resolved = resolve_existing(&root, &state.roots())?;
    Ok(git::repo_info(&resolved).await)
}

#[tauri::command]
pub async fn git_status(
    state: State<'_, AppState>,
    root: String,
) -> Result<Vec<GitFileStatus>, String> {
    let resolved = resolve_existing(&root, &state.roots())?;
    git::status(&resolved).await
}

#[tauri::command]
pub async fn git_file_head(
    state: State<'_, AppState>,
    root: String,
    path: String,
) -> Result<String, String> {
    let (_ws_root, repo_root) = require_repo_root(&state, &root).await?;
    let target = resolve_target(&path, &state.roots())?;
    git::file_head(&repo_root, &target).await
}

#[tauri::command]
pub async fn git_discard_file(
    state: State<'_, AppState>,
    root: String,
    path: String,
) -> Result<(), String> {
    let (_ws_root, repo_root) = require_repo_root(&state, &root).await?;
    let target = resolve_target(&path, &state.roots())?;
    git::discard_file(&repo_root, &target).await
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    root: String,
    paths: Vec<String>,
    message: String,
) -> Result<GitCommandOutput, String> {
    let (_ws_root, repo_root) = require_repo_root(&state, &root).await?;
    let roots = state.roots();
    let mut targets = Vec::with_capacity(paths.len());
    for raw in &paths {
        targets.push(resolve_target(raw, &roots)?);
    }
    git::commit_files(&repo_root, &targets, &message).await
}

#[tauri::command]
pub async fn git_pull(
    state: State<'_, AppState>,
    root: String,
) -> Result<GitCommandOutput, String> {
    let (_ws_root, repo_root) = require_repo_root(&state, &root).await?;
    git::run_remote(&repo_root, "pull").await
}

#[tauri::command]
pub async fn git_push(
    state: State<'_, AppState>,
    root: String,
) -> Result<GitCommandOutput, String> {
    let (_ws_root, repo_root) = require_repo_root(&state, &root).await?;
    git::run_remote(&repo_root, "push").await
}
