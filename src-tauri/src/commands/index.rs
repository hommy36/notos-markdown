//! 本地知识库索引命令（v0.2）。
//!
//! 所有命令先做路径校验（canonicalize + 允许根），再把索引操作放到阻塞线程池执行，
//! 避免全量扫描或检索阻塞主线程 / 异步运行时。

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};

use super::{resolve_existing, AppState};
use crate::index::query as index_query;
use crate::index::{
    worker, FileEntry, GraphData, IndexStatus, LinkRef, SearchHit, TagCount, WorkspaceIndex,
    DEFAULT_FILE_LIMIT, DEFAULT_GRAPH_LIMIT, DEFAULT_SEARCH_LIMIT, MAX_LIMIT,
};

/// 在阻塞线程池里执行索引操作。
async fn blocking<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("索引任务执行失败：{}", e))?
}

/// 校验并规范化工作区根。
fn canonical_root(state: &AppState, root: &str) -> Result<PathBuf, String> {
    let roots = state.roots();
    let canonical = resolve_existing(root, &roots)?;
    if !canonical.is_dir() {
        return Err("所选路径不是目录".to_string());
    }
    Ok(canonical)
}

struct Opened {
    index: Arc<WorkspaceIndex>,
}

fn open_index(state: &AppState, root: &str) -> Result<Opened, String> {
    let canonical = canonical_root(state, root)?;
    let registry = state.index().clone();
    let index = registry.get_or_open(&canonical)?;
    Ok(Opened { index })
}

/// 目标文档相对工作区根的路径；不在根内时返回 None。
fn rel_of(index: &WorkspaceIndex, target: &std::path::Path) -> Option<String> {
    let rel = worker::rel_path_of(&index.root, target)?;
    if rel.is_empty() {
        None
    } else {
        Some(rel)
    }
}

/// 建立（或复用）工作区索引：全量比对扫描 + 补链接。`force` 为 true 时强制重解析所有文件。
#[tauri::command]
pub async fn index_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    root: String,
    force: Option<bool>,
) -> Result<IndexStatus, String> {
    let canonical = canonical_root(&state, &root)?;
    let registry = state.index().clone();
    let force = force.unwrap_or(false);
    blocking(move || {
        let index = match registry.get_or_open(&canonical) {
            Ok(index) => index,
            Err(error) => {
                let location = registry
                    .db_path_for(&canonical)
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default();
                return Ok(IndexStatus::unavailable(&canonical, &location, error));
            }
        };
        worker::full_scan(&index, &app, force)?;
        index.status()
    })
    .await
}

/// 读取索引状态（不触发重建）。
#[tauri::command]
pub async fn index_status(state: State<'_, AppState>, root: String) -> Result<IndexStatus, String> {
    let canonical = canonical_root(&state, &root)?;
    let registry = state.index().clone();
    blocking(move || match registry.get_or_open(&canonical) {
        Ok(index) => index.status(),
        Err(error) => {
            let location = registry
                .db_path_for(&canonical)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            Ok(IndexStatus::unavailable(&canonical, &location, error))
        }
    })
    .await
}

/// 工作区文件列表（快速跳转 / wikilink 补全）。
#[tauri::command]
pub async fn list_workspace_files(
    state: State<'_, AppState>,
    root: String,
    limit: Option<usize>,
) -> Result<Vec<FileEntry>, String> {
    let opened = open_index(&state, &root)?;
    let limit = limit.unwrap_or(DEFAULT_FILE_LIMIT).clamp(1, MAX_LIMIT);
    blocking(move || opened.index.with_conn(|conn| index_query::list_files(conn, limit))).await
}

/// 全文检索（支持任意位置的 `tag:名称` 过滤）。
#[tauri::command]
pub async fn search_workspace(
    state: State<'_, AppState>,
    root: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    let opened = open_index(&state, &root)?;
    let limit = limit.unwrap_or(DEFAULT_SEARCH_LIMIT).clamp(1, MAX_LIMIT);
    let fts = opened.index.fts;
    blocking(move || {
        let plan = opened
            .index
            .with_conn(|conn| index_query::search_candidates(conn, fts, &query, limit))?;
        Ok(index_query::hydrate_search_hits(plan, limit))
    })
    .await
}

/// 反链：哪些文档链接到了 path。
#[tauri::command]
pub async fn get_backlinks(
    state: State<'_, AppState>,
    root: String,
    path: String,
) -> Result<Vec<LinkRef>, String> {
    let opened = open_index(&state, &root)?;
    let roots = state.roots();
    let target = resolve_existing(&path, &roots)?;
    blocking(move || {
        let Some(rel) = rel_of(&opened.index, &target) else {
            return Ok(Vec::new());
        };
        let rows = opened
            .index
            .with_conn(|conn| index_query::backlink_rows(conn, &rel))?;
        Ok(index_query::hydrate_backlinks(rows))
    })
    .await
}

/// 出链：path 链接到了哪些文档（含未解析目标）。
#[tauri::command]
pub async fn get_outlinks(
    state: State<'_, AppState>,
    root: String,
    path: String,
) -> Result<Vec<LinkRef>, String> {
    let opened = open_index(&state, &root)?;
    let roots = state.roots();
    let target = resolve_existing(&path, &roots)?;
    blocking(move || {
        let Some(rel) = rel_of(&opened.index, &target) else {
            return Ok(Vec::new());
        };
        let plan = opened
            .index
            .with_conn(|conn| index_query::outlink_rows(conn, &rel))?;
        Ok(index_query::hydrate_outlinks(plan))
    })
    .await
}

/// 标签聚合。
#[tauri::command]
pub async fn get_tags(state: State<'_, AppState>, root: String) -> Result<Vec<TagCount>, String> {
    let opened = open_index(&state, &root)?;
    blocking(move || opened.index.with_conn(|conn| index_query::tags(conn))).await
}

/// 关系图谱数据。
#[tauri::command]
pub async fn get_graph_data(
    state: State<'_, AppState>,
    root: String,
    limit: Option<usize>,
) -> Result<GraphData, String> {
    let opened = open_index(&state, &root)?;
    let limit = limit.unwrap_or(DEFAULT_GRAPH_LIMIT).clamp(1, MAX_LIMIT);
    blocking(move || opened.index.with_conn(|conn| index_query::graph(conn, limit))).await
}
