//! 基于 `notify` 的文件监听器。
//!
//! - 后台线程接收原始事件，按路径做 250ms 去抖合并后通过 `notos://fs-changed` 事件抛给前端。
//! - 递归监听目录时忽略 `.git`、`node_modules` 以及以 `.` 开头的隐藏项。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use notify::event::{ModifyKind, RenameMode};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// 监听去抖间隔。
pub const DEBOUNCE: Duration = Duration::from_millis(250);

/// 文件变更类型（序列化后为 `create` / `modify` / `remove`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FsChangeKind {
    Create,
    Modify,
    Remove,
}

/// 推送给前端的文件变更事件。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FsChange {
    pub path: String,
    pub kind: FsChangeKind,
    pub mtime_ms: i64,
}

#[derive(Clone, Copy, Debug)]
struct Pending {
    kind: FsChangeKind,
    mtime_ms: i64,
    last_seen: Instant,
}

/// 纯逻辑去抖器：同路径的连续事件合并为一次，取最后一次的 kind 与 mtime。
pub struct Debouncer {
    delay: Duration,
    pending: HashMap<PathBuf, Pending>,
}

impl Debouncer {
    pub fn new(delay: Duration) -> Self {
        Self {
            delay,
            pending: HashMap::new(),
        }
    }

    /// 记录一次变更；`now` 由调用方注入，便于单测模拟时间流逝。
    pub fn push(&mut self, path: PathBuf, kind: FsChangeKind, mtime_ms: i64, now: Instant) {
        self.pending.insert(
            path,
            Pending {
                kind,
                mtime_ms,
                last_seen: now,
            },
        );
    }

    /// 取出所有已静默超过 `delay` 的变更（按路径排序，便于断言）。
    pub fn due(&mut self, now: Instant) -> Vec<FsChange> {
        let delay = self.delay;
        let ready: Vec<PathBuf> = self
            .pending
            .iter()
            .filter(|(_, pending)| now.duration_since(pending.last_seen) >= delay)
            .map(|(path, _)| path.clone())
            .collect();

        let mut changes: Vec<FsChange> = Vec::with_capacity(ready.len());
        for path in ready {
            if let Some(pending) = self.pending.remove(&path) {
                changes.push(FsChange {
                    path: path.to_string_lossy().to_string(),
                    kind: pending.kind,
                    mtime_ms: pending.mtime_ms,
                });
            }
        }
        changes.sort_by(|a, b| a.path.cmp(&b.path));
        changes
    }

    /// 当前待合并的路径数量。
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.pending.len()
    }
}

/// 是否忽略该目录项名称。
pub fn is_ignored_name(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

fn same_path(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        return a
            .to_string_lossy()
            .replace('/', "\\")
            .eq_ignore_ascii_case(&b.to_string_lossy().replace('/', "\\"));
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

fn path_starts_with(path: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let p = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        let r = root
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase();
        return p == r || p.starts_with(&format!("{}\\", r));
    }
    #[cfg(not(windows))]
    {
        path.starts_with(root)
    }
}

fn relative_is_ignored(path: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let p_str = path.to_string_lossy().replace('/', "\\");
        let r_str = root
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_string();
        if p_str.len() > r_str.len() && p_str[..r_str.len()].eq_ignore_ascii_case(&r_str) {
            let rest = &p_str[r_str.len()..];
            return Path::new(rest)
                .components()
                .filter_map(|c| c.as_os_str().to_str())
                .any(is_ignored_name);
        }
        return false;
    }
    #[cfg(not(windows))]
    match path.strip_prefix(root) {
        Ok(rest) => rest
            .components()
            .filter_map(|c| c.as_os_str().to_str())
            .any(is_ignored_name),
        Err(_) => false,
    }
}

/// 从 notify 事件中提取变更类型；重命名成对路径按 Remove / Create 拆分。
pub fn kind_from_event(kind: &EventKind) -> Option<FsChangeKind> {
    match kind {
        EventKind::Create(_) => Some(FsChangeKind::Create),
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => Some(FsChangeKind::Remove),
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => Some(FsChangeKind::Create),
        EventKind::Modify(_) => Some(FsChangeKind::Modify),
        EventKind::Remove(_) => Some(FsChangeKind::Remove),
        _ => None,
    }
}

fn event_changes(event: Event) -> Vec<(PathBuf, FsChangeKind)> {
    if matches!(event.kind, EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
        && event.paths.len() >= 2
    {
        return vec![
            (
                crate::commands::strip_verbatim_prefix(event.paths[0].clone()),
                FsChangeKind::Remove,
            ),
            (
                crate::commands::strip_verbatim_prefix(event.paths[1].clone()),
                FsChangeKind::Create,
            ),
        ];
    }
    let Some(kind) = kind_from_event(&event.kind) else {
        return Vec::new();
    };
    event
        .paths
        .into_iter()
        .map(|p| (crate::commands::strip_verbatim_prefix(p), kind))
        .collect()
}

struct WatcherInner {
    watcher: RecommendedWatcher,
}

/// 文件监听器句柄。
pub struct FsWatcher {
    inner: Mutex<WatcherInner>,
    watches: Arc<Mutex<HashMap<PathBuf, RecursiveMode>>>,
    _thread: Mutex<Option<JoinHandle<()>>>,
}

impl FsWatcher {
    pub fn new(app: AppHandle) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let _ = tx.send(res);
        })
        .map_err(|e| format!("初始化文件监听失败：{}", e))?;

        let watches: Arc<Mutex<HashMap<PathBuf, RecursiveMode>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let thread_watches = Arc::clone(&watches);

        let handle = std::thread::Builder::new()
            .name("notos-fs-watcher".to_string())
            .spawn(move || {
                let mut debouncer = Debouncer::new(DEBOUNCE);
                loop {
                    match rx.recv_timeout(Duration::from_millis(50)) {
                        Ok(Ok(event)) => {
                            let now = Instant::now();
                            let root_map = match thread_watches.lock() {
                                Ok(map) => map.clone(),
                                Err(_) => break,
                            };
                            for (path, kind) in event_changes(event) {
                                let Some(root) = longest_watch_root(&path, &root_map) else {
                                    continue;
                                };
                                if relative_is_ignored(&path, &root) {
                                    continue;
                                }
                                let mtime_ms = if kind == FsChangeKind::Remove {
                                    0
                                } else {
                                    std::fs::metadata(&path)
                                        .ok()
                                        .map(|m| super::commands::mtime_ms(&m))
                                        .unwrap_or(0)
                                };
                                debouncer.push(path, kind, mtime_ms, now);
                            }
                        }
                        Ok(Err(_)) => {}
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => break,
                    }

                    let now = Instant::now();
                    for change in debouncer.due(now) {
                        let _ = app.emit("notos://fs-changed", &change);
                        // 同一批去抖结果同时投递给索引线程（增量更新），两者互不等待。
                        crate::index::submit_fs_change(&app, Path::new(&change.path), change.kind);
                    }
                }
            })
            .map_err(|e| format!("启动监听线程失败：{}", e))?;

        Ok(Self {
            inner: Mutex::new(WatcherInner { watcher }),
            watches,
            _thread: Mutex::new(Some(handle)),
        })
    }

    /// 注册监听，重复注册幂等。
    pub fn watch(&self, path: PathBuf, recursive: bool) -> Result<(), String> {
        let mode = if recursive {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        };

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "文件监听器状态异常".to_string())?;
        let mut watches = self
            .watches
            .lock()
            .map_err(|_| "文件监听器状态异常".to_string())?;

        if let Some(existing_key) = watches.keys().find(|k| same_path(k, &path)).cloned() {
            let existing = watches.get(&existing_key).unwrap();
            let same = matches!(
                (existing, mode),
                (RecursiveMode::Recursive, RecursiveMode::Recursive)
                    | (RecursiveMode::NonRecursive, RecursiveMode::NonRecursive)
            );
            if same {
                return Ok(());
            }
            let _ = inner.watcher.unwatch(&existing_key);
            watches.remove(&existing_key);
        }

        inner
            .watcher
            .watch(&path, mode)
            .map_err(|e| format!("监听失败：{}", e))?;
        watches.insert(path, mode);
        Ok(())
    }

    /// 注销监听；未注册时静默成功。
    pub fn unwatch(&self, path: &Path) {
        if let Ok(mut inner) = self.inner.lock() {
            if let Ok(mut watches) = self.watches.lock() {
                if let Some(key) = watches.keys().find(|k| same_path(k, path)).cloned() {
                    watches.remove(&key);
                    let _ = inner.watcher.unwatch(&key);
                }
            }
        }
    }
}

/// 找到覆盖该事件路径的最具体的监听根。
fn longest_watch_root(path: &Path, watches: &HashMap<PathBuf, RecursiveMode>) -> Option<PathBuf> {
    watches
        .keys()
        .filter(|root| path_starts_with(path, root))
        .max_by_key(|root| root.components().count())
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debounce_merges_rapid_changes() {
        let mut debouncer = Debouncer::new(DEBOUNCE);
        let start = Instant::now();
        let path = PathBuf::from("C:/tmp/doc.md");

        debouncer.push(path.clone(), FsChangeKind::Create, 100, start);
        debouncer.push(
            path.clone(),
            FsChangeKind::Modify,
            200,
            start + Duration::from_millis(20),
        );
        debouncer.push(
            path.clone(),
            FsChangeKind::Modify,
            300,
            start + Duration::from_millis(40),
        );

        // 尚未静默 250ms，不应该产出事件
        assert!(debouncer.due(start + Duration::from_millis(200)).is_empty());

        // 静默超过 250ms 后只产出一次，且取最后一次的 kind / mtime
        let due = debouncer.due(start + Duration::from_millis(400));
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].kind, FsChangeKind::Modify);
        assert_eq!(due[0].mtime_ms, 300);
        assert_eq!(debouncer.len(), 0);
    }

    #[test]
    fn debounce_keeps_distinct_paths_apart() {
        let mut debouncer = Debouncer::new(DEBOUNCE);
        let start = Instant::now();
        debouncer.push(PathBuf::from("a.md"), FsChangeKind::Create, 1, start);
        debouncer.push(PathBuf::from("b.md"), FsChangeKind::Remove, 2, start);
        let due = debouncer.due(start + Duration::from_millis(300));
        assert_eq!(due.len(), 2);
        assert_eq!(due[0].path, "a.md");
        assert_eq!(due[1].path, "b.md");
    }

    #[test]
    fn ignore_rules() {
        assert!(is_ignored_name(".git"));
        assert!(is_ignored_name(".notos-tmp-123"));
        assert!(is_ignored_name("node_modules"));
        assert!(!is_ignored_name("notes.md"));

        let root = PathBuf::from("C:/ws");
        assert!(relative_is_ignored(&PathBuf::from("C:/ws/.git/config"), &root));
        assert!(relative_is_ignored(
            &PathBuf::from("C:/ws/node_modules/x/y.md"),
            &root
        ));
        assert!(!relative_is_ignored(&PathBuf::from("C:/ws/docs/a.md"), &root));
    }

    #[test]
    fn kind_mapping() {
        assert_eq!(
            kind_from_event(&EventKind::Create(notify::event::CreateKind::File)),
            Some(FsChangeKind::Create)
        );
        assert_eq!(
            kind_from_event(&EventKind::Modify(notify::event::ModifyKind::Data(
                notify::event::DataChange::Content
            ))),
            Some(FsChangeKind::Modify)
        );
        assert_eq!(
            kind_from_event(&EventKind::Remove(notify::event::RemoveKind::File)),
            Some(FsChangeKind::Remove)
        );
        assert_eq!(kind_from_event(&EventKind::Any), None);
    }
}
