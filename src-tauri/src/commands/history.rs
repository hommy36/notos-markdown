//! 本地历史快照命令（C1，全目录通用）。
//!
//! 存放在 `{app_local_data_dir}/history/{doc_hash}/`：
//! - `index.json`：按时间倒序存储 `Vec<HistoryEntry>`；
//! - `{id}.md`：每次产生变化的正文快照（SHA-256 与最新一条一致时去重）。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

use crate::commands::{fs::atomic_write, resolve_target, AppState};

/// 一天的毫秒数。
const MS_PER_DAY: i64 = 86_400_000;

/// 单份历史快照的元数据。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HistoryEntry {
    pub id: String,
    pub timestamp_ms: i64,
    pub size: u64,
    pub sha256: String,
    /// `"save" | "auto" | "restore"`
    pub reason: String,
}

fn history_root_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用数据目录：{e}"))?;
    Ok(base.join("history"))
}

/// 将文档路径规范化为稳定哈希键（Windows 下大小写不敏感且统一 `/` 分隔）。
pub fn path_hash_key(doc_path: &str) -> String {
    let mut normalized = doc_path.trim().replace('\\', "/");
    #[cfg(windows)]
    {
        normalized = normalized.to_lowercase();
    }
    sha256_hex(normalized.as_bytes())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn doc_history_dir(history_root: &Path, doc_path: &str) -> PathBuf {
    history_root.join(path_hash_key(doc_path))
}

fn index_path(dir: &Path) -> PathBuf {
    dir.join("index.json")
}

fn is_valid_snapshot_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn normalize_reason(reason: &str) -> String {
    match reason.trim() {
        "auto" => "auto".to_string(),
        "restore" => "restore".to_string(),
        _ => "save".to_string(),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn read_index(dir: &Path) -> Vec<HistoryEntry> {
    let Ok(raw) = std::fs::read_to_string(index_path(dir)) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<HistoryEntry>>(&raw).unwrap_or_default()
}

fn write_index(dir: &Path, entries: &[HistoryEntry]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("无法创建历史目录：{e}"))?;
    let bytes = serde_json::to_vec_pretty(entries).map_err(|e| format!("序列化历史索引失败：{e}"))?;
    atomic_write(&index_path(dir), &bytes).map_err(|e| format!("写入历史索引失败：{e}"))
}

fn remove_snapshot_file(dir: &Path, id: &str) {
    if is_valid_snapshot_id(id) {
        let _ = std::fs::remove_file(dir.join(format!("{id}.md")));
    }
}

/// 在指定历史根目录下为 `doc_path` 创建一条去重快照并按条数与天数裁剪。
pub fn create_snapshot_in_dir(
    history_root: &Path,
    doc_path: &str,
    content: &str,
    reason: &str,
    max_snapshots: usize,
    max_days: u32,
) -> Result<Option<HistoryEntry>, String> {
    let dir = doc_history_dir(history_root, doc_path);
    let mut entries = read_index(&dir);
    let hash = sha256_hex(content.as_bytes());

    if entries
        .first()
        .map(|latest| latest.sha256 == hash)
        .unwrap_or(false)
    {
        return Ok(None);
    }

    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建历史目录：{e}"))?;

    let ts = now_ms();
    let uuid_part = uuid::Uuid::new_v4().simple().to_string();
    let id = format!("{ts}-{}", &uuid_part[..8]);
    let entry = HistoryEntry {
        id: id.clone(),
        timestamp_ms: ts,
        size: content.len() as u64,
        sha256: hash,
        reason: normalize_reason(reason),
    };

    atomic_write(&dir.join(format!("{id}.md")), content.as_bytes())
        .map_err(|e| format!("写入历史快照失败：{e}"))?;
    entries.insert(0, entry.clone());

    let keep_count = max_snapshots.clamp(1, 500);
    let max_age_ms = (max_days.clamp(1, 3650) as i64).saturating_mul(MS_PER_DAY);
    let cutoff = ts.saturating_sub(max_age_ms);

    let mut kept = Vec::with_capacity(entries.len().min(keep_count));
    for (idx, item) in entries.into_iter().enumerate() {
        if idx < keep_count && item.timestamp_ms >= cutoff {
            kept.push(item);
        } else {
            remove_snapshot_file(&dir, &item.id);
        }
    }

    write_index(&dir, &kept)?;
    Ok(Some(entry))
}

/// 列出指定文档的全部历史快照（按时间倒序）。
pub fn list_snapshots_in_dir(history_root: &Path, doc_path: &str) -> Result<Vec<HistoryEntry>, String> {
    let dir = doc_history_dir(history_root, doc_path);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    Ok(read_index(&dir))
}

/// 读取指定快照正文内容（严格校验 `snapshot_id` 防止路径穿越）。
pub fn read_snapshot_in_dir(
    history_root: &Path,
    doc_path: &str,
    snapshot_id: &str,
) -> Result<String, String> {
    if !is_valid_snapshot_id(snapshot_id) {
        return Err("无效的快照 ID".to_string());
    }
    let dir = doc_history_dir(history_root, doc_path);
    let file = dir.join(format!("{snapshot_id}.md"));
    std::fs::read_to_string(&file).map_err(|e| format!("无法读取历史快照：{e}"))
}

/// 清空指定文档的所有历史快照。
pub fn clear_snapshots_in_dir(history_root: &Path, doc_path: &str) -> Result<(), String> {
    let dir = doc_history_dir(history_root, doc_path);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("清空历史记录失败：{e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn history_create_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    content: String,
    reason: String,
    max_snapshots: Option<usize>,
    max_days: Option<u32>,
) -> Result<Option<HistoryEntry>, String> {
    let resolved = resolve_target(&path, &state.roots())?;
    let root = history_root_dir(&app)?;
    create_snapshot_in_dir(
        &root,
        &resolved.to_string_lossy(),
        &content,
        &reason,
        max_snapshots.unwrap_or(50),
        max_days.unwrap_or(30),
    )
}

#[tauri::command]
pub fn history_list_snapshots(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<HistoryEntry>, String> {
    let resolved = resolve_target(&path, &state.roots())?;
    let root = history_root_dir(&app)?;
    list_snapshots_in_dir(&root, &resolved.to_string_lossy())
}

#[tauri::command]
pub fn history_read_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    snapshot_id: String,
) -> Result<String, String> {
    let resolved = resolve_target(&path, &state.roots())?;
    let root = history_root_dir(&app)?;
    read_snapshot_in_dir(&root, &resolved.to_string_lossy(), &snapshot_id)
}

#[tauri::command]
pub fn history_clear(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let resolved = resolve_target(&path, &state.roots())?;
    let root = history_root_dir(&app)?;
    clear_snapshots_in_dir(&root, &resolved.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn roundtrip_save_list_read_and_clear() {
        let dir = test_temp_dir("history-roundtrip");
        let doc = r"D:\Notes\demo.md";

        let first = create_snapshot_in_dir(&dir, doc, "# v1", "save", 50, 30)
            .unwrap()
            .expect("first snapshot");
        let second = create_snapshot_in_dir(&dir, doc, "# v2", "auto", 50, 30)
            .unwrap()
            .expect("second snapshot");
        assert_eq!(first.reason, "save");
        assert_eq!(second.reason, "auto");

        let list = list_snapshots_in_dir(&dir, doc).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, second.id);
        assert_eq!(list[1].id, first.id);

        assert_eq!(read_snapshot_in_dir(&dir, doc, &first.id).unwrap(), "# v1");
        assert_eq!(read_snapshot_in_dir(&dir, doc, &second.id).unwrap(), "# v2");

        clear_snapshots_in_dir(&dir, doc).unwrap();
        assert!(list_snapshots_in_dir(&dir, doc).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deduplicates_identical_latest_content() {
        let dir = test_temp_dir("history-dedup");
        let doc = r"D:\Notes\same.md";

        assert!(create_snapshot_in_dir(&dir, doc, "hello", "save", 50, 30)
            .unwrap()
            .is_some());
        assert!(create_snapshot_in_dir(&dir, doc, "hello", "auto", 50, 30)
            .unwrap()
            .is_none());
        // 内容变化后又改回旧内容，应与最新条不同，故正常记录
        assert!(create_snapshot_in_dir(&dir, doc, "world", "save", 50, 30)
            .unwrap()
            .is_some());
        assert!(create_snapshot_in_dir(&dir, doc, "hello", "restore", 50, 30)
            .unwrap()
            .is_some());
        assert_eq!(list_snapshots_in_dir(&dir, doc).unwrap().len(), 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prunes_by_max_count() {
        let dir = test_temp_dir("history-prune-count");
        let doc = r"D:\Notes\many.md";

        let mut ids = Vec::new();
        for i in 0..6 {
            let entry = create_snapshot_in_dir(&dir, doc, &format!("v{i}"), "save", 3, 30)
                .unwrap()
                .unwrap();
            ids.push(entry.id);
        }

        let list = list_snapshots_in_dir(&dir, doc).unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].id, ids[5]);
        assert_eq!(list[2].id, ids[3]);
        // 被裁剪的旧快照文件也应已删除
        assert!(read_snapshot_in_dir(&dir, doc, &ids[0]).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prunes_by_max_days() {
        let dir = test_temp_dir("history-prune-days");
        let doc = r"D:\Notes\old.md";
        let hist_dir = doc_history_dir(&dir, doc);
        std::fs::create_dir_all(&hist_dir).unwrap();

        let old_ts = now_ms() - 40 * MS_PER_DAY;
        let old_id = format!("{old_ts}-deadbeef");
        std::fs::write(hist_dir.join(format!("{old_id}.md")), "stale").unwrap();
        write_index(
            &hist_dir,
            &[HistoryEntry {
                id: old_id.clone(),
                timestamp_ms: old_ts,
                size: 5,
                sha256: sha256_hex(b"stale"),
                reason: "save".to_string(),
            }],
        )
        .unwrap();

        let fresh = create_snapshot_in_dir(&dir, doc, "fresh", "save", 50, 30)
            .unwrap()
            .unwrap();
        let list = list_snapshots_in_dir(&dir, doc).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, fresh.id);
        assert!(!hist_dir.join(format!("{old_id}.md")).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_traversal_snapshot_id() {
        let dir = test_temp_dir("history-traversal");
        let doc = r"D:\Notes\sec.md";

        assert!(read_snapshot_in_dir(&dir, doc, "../secret").is_err());
        assert!(read_snapshot_in_dir(&dir, doc, "a/b").is_err());
        assert!(read_snapshot_in_dir(&dir, doc, "a\\b").is_err());
        assert!(read_snapshot_in_dir(&dir, doc, "").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
