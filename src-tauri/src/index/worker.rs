//! 索引线程：增量更新（`notify` 变更）与全量比对扫描。
//!
//! 全量扫描只在 `index_workspace` 时执行：逐文件比对 `mtime` / `size`，
//! 未变化的文件不重解析；同时删除库中已不存在的文件行，修复漏掉的事件。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Weak};

use tauri::{AppHandle, Emitter};

use super::{parse, query, IndexJob, IndexProgressPayload, IndexRegistry, IndexUpdatedPayload,
            WorkspaceIndex, EVENT_INDEX_PROGRESS, EVENT_INDEX_UPDATED, MAX_FILE_BYTES};
use crate::commands::workspace::{is_ignored, is_markdown};
use crate::commands::mtime_ms;
use crate::fs_watcher::FsChangeKind;

/// 一次最多合并处理的任务数。
const MAX_BATCH: usize = 256;
/// 进度事件的最小间隔（文件数）。
const PROGRESS_EVERY: usize = 25;

/// 扫描到的 Markdown 文件。
pub struct ScannedFile {
    pub abs: PathBuf,
    pub rel: String,
    pub mtime: i64,
    pub size: i64,
}

/// 计算 `path` 相对 `root` 的 `a/b.md` 形式；不在根内返回 `None`。
pub fn rel_path_of(root: &Path, path: &Path) -> Option<String> {
    let root_text = root.to_string_lossy().replace('\\', "/");
    let root_trimmed = root_text.trim_end_matches('/');
    let path_text = path.to_string_lossy().replace('\\', "/");
    let path_trimmed = path_text.trim_end_matches('/');

    let root_segs: Vec<&str> = if root_trimmed.is_empty() {
        Vec::new()
    } else {
        root_trimmed.split('/').collect()
    };
    let path_segs: Vec<&str> = if path_trimmed.is_empty() {
        Vec::new()
    } else {
        path_trimmed.split('/').collect()
    };
    if path_segs.len() < root_segs.len() {
        return None;
    }
    let matches = root_segs.iter().zip(path_segs.iter()).all(|(a, b)| {
        if cfg!(windows) {
            a.to_lowercase() == b.to_lowercase()
        } else {
            a == b
        }
    });
    if !matches {
        return None;
    }
    Some(path_segs[root_segs.len()..].join("/"))
}

/// 递归收集 `start` 子树内的 Markdown 文件（跳过隐藏项、`node_modules`、符号链接与超大文件），
/// `rel` 始终相对 `root` 计算。
pub fn collect_markdown_files_under(root: &Path, start: &Path) -> Result<Vec<ScannedFile>, String> {
    let mut out: Vec<ScannedFile> = Vec::new();
    let mut stack: Vec<PathBuf> = vec![start.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_ignored(&name) {
                continue;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                stack.push(path);
                continue;
            }
            if !is_markdown(&name) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.len() > MAX_FILE_BYTES {
                continue;
            }
            let Some(rel) = rel_path_of(root, &path) else {
                continue;
            };
            if rel.is_empty() {
                continue;
            }
            out.push(ScannedFile {
                abs: path,
                rel,
                mtime: mtime_ms(&meta),
                size: meta.len() as i64,
            });
        }
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(out)
}

/// 递归收集工作区内的 Markdown 文件（跳过隐藏项、`node_modules`、符号链接与超大文件）。
pub fn collect_markdown_files(root: &Path) -> Result<Vec<ScannedFile>, String> {
    collect_markdown_files_under(root, root)
}

/// 读盘 + 解析（锁外）。
fn read_and_parse(abs: &Path, rel: &str) -> Result<(String, parse::ParsedDoc), String> {
    let bytes = std::fs::read(abs).map_err(|e| format!("无法读取文件：{}", e))?;
    let text = String::from_utf8_lossy(&bytes).to_string();
    let doc = parse::parse_document(&text, &super::stem_of(rel));
    Ok((text, doc))
}

/// 把单个文件或目录变更应用到索引；返回索引是否发生变化。
pub(crate) fn apply_change(
    index: &WorkspaceIndex,
    path: &Path,
    kind: FsChangeKind,
) -> Result<bool, String> {
    let Some(rel) = rel_path_of(&index.root, path) else {
        return Ok(false);
    };
    if rel.is_empty() || rel.split('/').any(is_ignored) {
        return Ok(false);
    }
    if is_markdown(&rel) {
        return match kind {
            FsChangeKind::Remove => index.remove_file(&rel),
            _ => {
                let Ok(meta) = std::fs::metadata(path) else {
                    // 文件已经不在了（竞态）：按删除处理
                    return index.remove_file(&rel);
                };
                if meta.is_dir() {
                    return Ok(false);
                }
                if meta.len() > MAX_FILE_BYTES {
                    return Ok(false);
                }
                let (_, doc) = read_and_parse(path, &rel)?;
                index.upsert_document(&rel, path, mtime_ms(&meta), meta.len() as i64, &doc)?;
                Ok(true)
            }
        };
    }

    // 非 Markdown 路径：处理目录重命名 / 删除 / 新建（Windows 下改名文件夹只触发目录事件）。
    match kind {
        FsChangeKind::Remove => Ok(index.remove_dir_prefix(&rel)? > 0),
        _ => {
            let Ok(meta) = std::fs::metadata(path) else {
                return Ok(index.remove_dir_prefix(&rel)? > 0);
            };
            if !meta.is_dir() {
                return Ok(false);
            }
            let files = collect_markdown_files_under(&index.root, path)?;
            let mut changed = false;
            for file in files {
                match read_and_parse(&file.abs, &file.rel) {
                    Ok((_, doc)) => {
                        index.upsert_document(
                            &file.rel,
                            &file.abs,
                            file.mtime,
                            file.size,
                            &doc,
                        )?;
                        changed = true;
                    }
                    Err(e) => eprintln!("[notos] 解析失败 {}：{}", file.rel, e),
                }
            }
            Ok(changed)
        }
    }
}

/// 发 `notos://index-updated`。
pub fn emit_updated(app: &AppHandle, index: &WorkspaceIndex) {
    if let Ok((files, links, tags)) = index.with_conn(|conn| query::counts(conn)) {
        let _ = app.emit(
            EVENT_INDEX_UPDATED,
            IndexUpdatedPayload {
                root: index.root.to_string_lossy().to_string(),
                files,
                links,
                tags,
            },
        );
    }
}

/// 全量比对扫描 + 补链接（进度通过回调上报，便于单测）。`force` 为 true 时忽略 mtime/size 缓存强制重解析。
pub fn scan_index(
    index: &WorkspaceIndex,
    force: bool,
    on_progress: &mut dyn FnMut(usize, usize),
) -> Result<(), String> {
    let files = collect_markdown_files(&index.root)?;
    let existing: Vec<(String, i64, i64)> =
        index.with_conn(|conn| query::file_signatures(conn))?;
    let existing_map: HashMap<String, (i64, i64)> = existing
        .iter()
        .map(|(rel, mtime, size)| (rel.to_lowercase(), (*mtime, *size)))
        .collect();

    let total = files.len();
    on_progress(0, total);

    let mut seen: HashSet<String> = HashSet::with_capacity(total);
    for (i, file) in files.iter().enumerate() {
        let key = file.rel.to_lowercase();
        seen.insert(key.clone());
        let unchanged = !force
            && existing_map
                .get(&key)
                .map(|(mtime, size)| *mtime == file.mtime && *size == file.size)
                .unwrap_or(false);
        if !unchanged {
            match read_and_parse(&file.abs, &file.rel) {
                Ok((_, doc)) => {
                    if let Err(e) =
                        index.upsert_document(&file.rel, &file.abs, file.mtime, file.size, &doc)
                    {
                        eprintln!("[notos] 写入索引失败 {}：{}", file.rel, e);
                    }
                }
                Err(e) => eprintln!("[notos] 解析失败 {}：{}", file.rel, e),
            }
        }
        let done = i + 1;
        if done % PROGRESS_EVERY == 0 || done == total {
            on_progress(done, total);
        }
    }

    // 删除库中已不存在的文件
    for (rel, _, _) in &existing {
        if !seen.contains(&rel.to_lowercase()) {
            if let Err(e) = index.remove_file(rel) {
                eprintln!("[notos] 清理索引失败 {}：{}", rel, e);
            }
        }
    }

    index.relink()?;
    Ok(())
}

/// 全量比对扫描 + 发进度 / 更新事件。
pub fn full_scan(index: &WorkspaceIndex, app: &AppHandle, force: bool) -> Result<(), String> {
    let root_text = index.root.to_string_lossy().to_string();
    scan_index(index, force, &mut |done, total| {
        let _ = app.emit(
            EVENT_INDEX_PROGRESS,
            IndexProgressPayload {
                root: root_text.clone(),
                done,
                total,
            },
        );
    })?;
    emit_updated(app, index);
    Ok(())
}

/// 索引线程主循环：合并一批变更后统一补链接并广播一次更新事件。
pub fn run(registry: Weak<IndexRegistry>, rx: Receiver<IndexJob>) {
    loop {
        let Ok(first) = rx.recv() else {
            break;
        };
        let Some(registry) = registry.upgrade() else {
            break;
        };

        let mut jobs = vec![first];
        while jobs.len() < MAX_BATCH {
            match rx.try_recv() {
                Ok(job) => jobs.push(job),
                Err(_) => break,
            }
        }

        let mut touched: Vec<Arc<WorkspaceIndex>> = Vec::new();
        for job in jobs {
            let IndexJob::FsChange { path, kind } = job;
            for index in registry.indexed() {
                match apply_change(&index, &path, kind) {
                    Ok(true) => {
                        if !touched.iter().any(|t| t.root == index.root) {
                            touched.push(index.clone());
                        }
                    }
                    Ok(false) => {}
                    Err(e) => eprintln!("[notos] 增量索引失败 {}：{}", path.display(), e),
                }
            }
        }

        for index in touched {
            if let Err(e) = index.relink() {
                eprintln!("[notos] 补链接失败：{}", e);
            }
            emit_updated(registry.app(), &index);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn rel_path_of_is_case_insensitive_on_windows() {
        let root = PathBuf::from(r"C:\ws");
        assert_eq!(
            rel_path_of(&root, Path::new(r"c:\WS\notes\a.md")).as_deref(),
            Some("notes/a.md")
        );
        assert_eq!(rel_path_of(&root, Path::new(r"C:\other\a.md")), None);
        assert_eq!(rel_path_of(&root, &root).as_deref(), Some(""));
    }

    #[test]
    fn collect_skips_ignored_and_non_markdown() {
        let dir = test_temp_dir("collect");
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(dir.join("a.md"), "# A").unwrap();
        std::fs::write(dir.join("sub/b.markdown"), "# B").unwrap();
        std::fs::write(dir.join("c.txt"), "x").unwrap();
        std::fs::write(dir.join(".git/d.md"), "x").unwrap();

        let files = collect_markdown_files(&dir).unwrap();
        let rels: Vec<&str> = files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, vec!["a.md", "sub/b.markdown"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn index_for(dir: &Path) -> WorkspaceIndex {
        WorkspaceIndex::open(dir, &dir.join("index.db")).expect("打开索引库")
    }

    #[test]
    fn rel_path_of_handles_unicode_case_safely() {
        let root = PathBuf::from(r"C:\ws\İ");
        assert_eq!(
            rel_path_of(&root, Path::new(r"C:\ws\i̇\note.md")).as_deref(),
            Some("note.md")
        );
    }

    #[test]
    fn scan_indexes_and_reparses_changed_files() {
        let dir = test_temp_dir("scan");
        std::fs::write(dir.join("a.md"), "# 标题\n\n中文内容 alpha\n").unwrap();
        let index = index_for(&dir);
        scan_index(&index, false, &mut |_, _| {}).unwrap();

        let (files, _, _) = index.with_conn(|c| query::counts(c)).unwrap();
        assert_eq!(files, 1);

        let hits = index
            .with_conn(|c| query::search(c, index.fts, "中文", 10))
            .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].rel_path, "a.md");

        // 内容变长 → size 变化 → 重新扫描必须重解析
        std::fs::write(dir.join("a.md"), "# 标题\n\n新的内容 beta beta beta\n").unwrap();
        scan_index(&index, false, &mut |_, _| {}).unwrap();
        let old = index
            .with_conn(|c| query::search(c, index.fts, "中文", 10))
            .unwrap();
        assert!(old.is_empty(), "旧内容不应再命中");
        let new = index
            .with_conn(|c| query::search(c, index.fts, "beta", 10))
            .unwrap();
        assert!(!new.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_skips_unchanged_files_unless_forced() {
        let dir = test_temp_dir("scan-skip");
        std::fs::write(dir.join("a.md"), "# A\n\n#tag\n").unwrap();
        let index = index_for(&dir);
        scan_index(&index, false, &mut |_, _| {}).unwrap();

        // 人为清空标签：mtime / size 未变且 force=false 时不应重新解析
        index
            .with_conn(|c| {
                c.execute("DELETE FROM tags", rusqlite::params![])
                    .map(|_| ())
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        scan_index(&index, false, &mut |_, _| {}).unwrap();
        let tags = index.with_conn(|c| query::tags(c)).unwrap();
        assert!(tags.is_empty(), "未变化的文件不应重新解析");

        // force=true 时必须强制重解析
        scan_index(&index, true, &mut |_, _| {}).unwrap();
        let tags_after_force = index.with_conn(|c| query::tags(c)).unwrap();
        assert_eq!(tags_after_force.len(), 1);
        assert_eq!(tags_after_force[0].tag, "tag");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_removes_deleted_files() {
        let dir = test_temp_dir("scan-remove");
        std::fs::write(dir.join("a.md"), "# A\n").unwrap();
        std::fs::write(dir.join("b.md"), "# B\n").unwrap();
        let index = index_for(&dir);
        scan_index(&index, false, &mut |_, _| {}).unwrap();
        assert_eq!(index.with_conn(|c| query::counts(c)).unwrap().0, 2);

        std::fs::remove_file(dir.join("b.md")).unwrap();
        scan_index(&index, false, &mut |_, _| {}).unwrap();
        assert_eq!(index.with_conn(|c| query::counts(c)).unwrap().0, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_change_handles_directory_rename_and_remove() {
        let dir = test_temp_dir("apply-dir");
        let index = index_for(&dir);
        let sub = dir.join("old");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("note.md"), "# Note\n").unwrap();
        std::fs::write(dir.join("other.md"), "# Other\n").unwrap();
        scan_index(&index, false, &mut |_, _| {}).unwrap();
        assert_eq!(index.with_conn(|c| query::counts(c)).unwrap().0, 2);

        let renamed = dir.join("new");
        std::fs::rename(&sub, &renamed).unwrap();
        assert!(apply_change(&index, &sub, FsChangeKind::Remove).unwrap());
        assert_eq!(index.with_conn(|c| query::counts(c)).unwrap().0, 1);

        assert!(apply_change(&index, &renamed, FsChangeKind::Create).unwrap());
        let files = index.with_conn(|c| query::list_files(c, 10)).unwrap();
        let rels: Vec<&str> = files.iter().map(|f| f.rel_path.as_str()).collect();
        assert_eq!(rels, vec!["new/note.md", "other.md"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_change_handles_create_and_remove() {
        let dir = test_temp_dir("apply");
        let index = index_for(&dir);
        let a = dir.join("a.md");
        let b = dir.join("b.md");
        std::fs::write(&a, "# A\n\n参见 [[b]]\n").unwrap();

        assert!(apply_change(&index, &a, FsChangeKind::Create).unwrap());
        let (files, links, _) = index.with_conn(|c| query::counts(c)).unwrap();
        assert_eq!(files, 1);
        assert_eq!(links, 0, "目标尚未存在，链接保持未解析");

        std::fs::write(&b, "# B\n").unwrap();
        assert!(apply_change(&index, &b, FsChangeKind::Create).unwrap());
        index.relink().unwrap();
        let (_, links, _) = index.with_conn(|c| query::counts(c)).unwrap();
        assert_eq!(links, 1, "新建目标后 relink 应当解析成功");

        std::fs::remove_file(&a).unwrap();
        assert!(apply_change(&index, &a, FsChangeKind::Remove).unwrap());
        assert_eq!(index.with_conn(|c| query::counts(c)).unwrap().0, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
