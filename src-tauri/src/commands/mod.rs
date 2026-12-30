//! Notos 后端命令层。
//!
//! 模块划分：
//! - `fs`：文件读写、原子保存、监听、二进制读取。
//! - `workspace`：目录树、条目增删改。
//! - `asset`：图片落盘与资源路径解析。
//! - `window`：启动参数、窗口效果、新建窗口、关闭确认。
//! - `export`：导出（v0.1 仅 HTML）。

pub mod ai;
pub mod asset;
pub mod export;
pub mod fs;
pub mod git;
pub mod history;
pub mod index;
pub mod template;
pub mod theme;
pub mod window;
pub mod workspace;

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, RwLock};

use crate::fs_watcher::FsWatcher;
use crate::index::IndexRegistry;

/// 把目录加入 asset 协议的运行时作用域（WebView 通过 `convertFileSrc` 读取本地图片）。
/// 作用域不持久化：每次登记允许根时重新授予。
pub fn grant_asset_dir(app: &tauri::AppHandle, path: &Path) {
    use tauri::Manager;
    if let Err(error) = app.asset_protocol_scope().allow_directory(path, true) {
        eprintln!(
            "[notos] 无法授予资源目录访问权限 {}: {}",
            path.display(),
            error
        );
    }
}

/// 把单个文件加入 asset 协议的运行时作用域。
pub fn grant_asset_file(app: &tauri::AppHandle, path: &Path) {
    use tauri::Manager;
    if let Err(error) = app.asset_protocol_scope().allow_file(path) {
        eprintln!("[notos] 无法授予资源文件访问权限 {}: {}", path.display(), error);
    }
}

/// 信任根目录持久化上限（防止无限增长）。
const MAX_TRUSTED_ROOTS: usize = 128;

/// 从 JSON 文件读取已持久化的信任根目录列表（忽略无效或已不存在的路径）。
pub fn load_trusted_roots(path: &Path) -> Vec<PathBuf> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(list) = serde_json::from_str::<Vec<String>>(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for entry in list {
        let candidate = Path::new(&entry);
        if entry.trim().is_empty() || has_parent_component(candidate) {
            continue;
        }
        let Ok(canonical) = canonicalize_existing(candidate) else {
            continue;
        };
        if !canonical.is_dir() || canonical.parent().is_none() {
            continue;
        }
        if seen.insert(canonical.clone()) {
            out.push(canonical);
            if out.len() >= MAX_TRUSTED_ROOTS {
                break;
            }
        }
    }
    out
}

/// 将信任根目录列表原子写入 JSON 文件。
pub fn save_trusted_roots(path: &Path, roots: &[PathBuf]) {
    let Some(parent) = path.parent() else {
        return;
    };
    let _ = std::fs::create_dir_all(parent);
    let mut serialized: Vec<String> = roots
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    if serialized.len() > MAX_TRUSTED_ROOTS {
        let start = serialized.len() - MAX_TRUSTED_ROOTS;
        serialized = serialized.split_off(start);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(&serialized) {
        let _ = fs::atomic_write(path, &bytes);
    }
}

/// 进程内全局状态：允许根集合 + 文件监听器 + 启动参数 + 附属窗口待打开队列 + 索引注册表。
pub struct AppState {
    allowed_roots: RwLock<HashSet<PathBuf>>,
    trusted_roots_order: Mutex<Vec<PathBuf>>,
    trusted_roots_path: Option<PathBuf>,
    watcher: FsWatcher,
    launch_args: Vec<String>,
    pending_open_files: Mutex<HashMap<String, Vec<String>>>,
    index: std::sync::Arc<IndexRegistry>,
}

impl AppState {
    pub fn new(launch_args: Vec<String>, app: tauri::AppHandle) -> Result<Self, String> {
        use tauri::Manager;
        // 索引注册表要先于监听器创建：监听线程产出的变更会投递给索引线程。
        let index = IndexRegistry::new(app.clone());
        let trusted_roots_path = app
            .path()
            .app_config_dir()
            .ok()
            .map(|dir| dir.join("trusted-roots.json"));
        let initial_roots = trusted_roots_path
            .as_deref()
            .map(load_trusted_roots)
            .unwrap_or_default();
        let mut allowed_set = HashSet::new();
        for root in &initial_roots {
            allowed_set.insert(root.clone());
            grant_asset_dir(&app, root);
        }
        Ok(Self {
            allowed_roots: RwLock::new(allowed_set),
            trusted_roots_order: Mutex::new(initial_roots),
            trusted_roots_path,
            watcher: FsWatcher::new(app)?,
            launch_args,
            pending_open_files: Mutex::new(HashMap::new()),
            index,
        })
    }

    /// 索引注册表（每个工作区一个索引库 + 后台索引线程）。
    pub fn index(&self) -> &std::sync::Arc<IndexRegistry> {
        &self.index
    }

    /// 校验并登记一个可信目录：拒绝 `..` 与磁盘根目录，授予定位与 asset 协议权限并持久化。
    pub fn authorize_root(&self, app: &tauri::AppHandle, path: &Path) -> Result<PathBuf, String> {
        if path.as_os_str().is_empty() {
            return Err("路径不能为空".to_string());
        }
        if has_parent_component(path) {
            return Err(ERR_TRAVERSAL.to_string());
        }
        let canonical = canonicalize_existing(path)?;
        if !canonical.is_dir() {
            return Err("授权路径不是目录".to_string());
        }
        if canonical.parent().is_none() {
            return Err("不允许直接授权磁盘根目录".to_string());
        }
        let added = if let Ok(mut roots) = self.allowed_roots.write() {
            roots.insert(canonical.clone())
        } else {
            false
        };
        if added {
            grant_asset_dir(app, &canonical);
        }
        if let Ok(mut order) = self.trusted_roots_order.lock() {
            let changed = match order.iter().position(|item| item == &canonical) {
                Some(idx) if idx + 1 == order.len() => false,
                Some(idx) => {
                    let item = order.remove(idx);
                    order.push(item);
                    true
                }
                None => {
                    order.push(canonical.clone());
                    if order.len() > MAX_TRUSTED_ROOTS {
                        let overflow = order.len() - MAX_TRUSTED_ROOTS;
                        order.drain(0..overflow);
                    }
                    true
                }
            };
            if changed {
                if let Some(store_path) = self.trusted_roots_path.as_deref() {
                    save_trusted_roots(store_path, &order);
                }
            }
        }
        Ok(canonical)
    }

    /// 返回允许根快照（调用方不得长期持有锁）。
    pub fn roots(&self) -> Vec<PathBuf> {
        self.allowed_roots
            .read()
            .map(|roots| roots.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn watcher(&self) -> &FsWatcher {
        &self.watcher
    }

    pub fn launch_args(&self) -> &[String] {
        &self.launch_args
    }

    /// 记录指定窗口初始化完成后要打开的文件列表。
    pub fn push_pending_files(&self, label: &str, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        if let Ok(mut map) = self.pending_open_files.lock() {
            map.entry(label.to_string()).or_default().extend(paths);
        }
    }

    /// 取出并清空指定窗口的待打开文件列表。
    pub fn take_pending_files(&self, label: &str) -> Vec<String> {
        if let Ok(mut map) = self.pending_open_files.lock() {
            return map.remove(label).unwrap_or_default();
        }
        Vec::new()
    }
}

/// 登记文件所在目录为允许根，并授予 asset 协议访问权限（跳过磁盘根目录）。
pub fn register_file_parent(app: &tauri::AppHandle, state: &AppState, file_path: &Path) {
    let Some(parent) = file_path.parent() else {
        return;
    };
    let _ = state.authorize_root(app, parent);
}

/// 登记系统拖放进窗口的路径（目录登记本身，文件登记其父目录）。
pub fn register_dropped_paths(app: &tauri::AppHandle, state: &AppState, paths: &[PathBuf]) {
    for path in paths {
        if path.is_dir() {
            let _ = state.authorize_root(app, path);
        } else {
            register_file_parent(app, state, path);
        }
    }
}

// ---------------------------------------------------------------------------
// 路径安全
// ---------------------------------------------------------------------------

/// 路径超出已登记的允许根。
pub const ERR_OUT_OF_SCOPE: &str = "路径不在允许访问的范围内";
/// 路径包含 `..` 穿越片段。
pub const ERR_TRAVERSAL: &str = "路径包含 .. 穿越，已拒绝";

/// 判断路径中是否含有 `..` 片段。
pub fn has_parent_component(path: &Path) -> bool {
    path.components()
        .any(|c| matches!(c, Component::ParentDir))
}

/// Windows 上 `canonicalize` 会返回 `\\?\` 前缀的 verbatim 路径，
/// 去掉前缀以便与前端 / notify 的普通路径保持一致。
pub fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy().to_string();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(rest.to_string());
        }
    }
    path
}

/// 对已存在的路径做 canonicalize。
pub fn canonicalize_existing(path: &Path) -> Result<PathBuf, String> {
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("无法访问路径：{}", e))?;
    Ok(strip_verbatim_prefix(canonical))
}

/// 对可能尚不存在的路径做 canonicalize：canonicalize 父目录后再拼接文件名。
pub fn canonicalize_target(path: &Path) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无效的路径".to_string())?;
    let name = path
        .file_name()
        .ok_or_else(|| "无效的路径".to_string())?;
    let canonical_parent = canonicalize_existing(parent)?;
    Ok(canonical_parent.join(name))
}

/// 判断 `path` 是否位于 `root` 之内（组件级比较，`root` 本身视为在内）。
pub fn is_within(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
}

/// 校验路径位于某个允许根之内。
pub fn ensure_within_roots(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if roots.iter().any(|root| is_within(root, path)) {
        Ok(path.to_path_buf())
    } else {
        Err(ERR_OUT_OF_SCOPE.to_string())
    }
}

/// 解析一个"已存在的路径"：拒绝 `..`、canonicalize、校验允许根。
pub fn resolve_existing_path(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if has_parent_component(path) {
        return Err(ERR_TRAVERSAL.to_string());
    }
    let canonical = canonicalize_existing(path)?;
    ensure_within_roots(&canonical, roots)
}

/// 解析一个"已存在的资源路径"：允许相对路径中出现 `..`，
/// 先由操作系统 `canonicalize` 解析 `..` 与符号链接，再校验最终真实路径位于允许根之内。
pub fn resolve_existing_within_roots(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    let canonical = canonicalize_existing(path)?;
    ensure_within_roots(&canonical, roots)
}

/// 解析一个"可能尚不存在的路径"：拒绝 `..`、canonicalize 父目录、校验允许根。
/// 若目标本身存在（例如是符号链接），会完整 canonicalize，从而阻断链接逃逸。
pub fn resolve_target_path(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if has_parent_component(path) {
        return Err(ERR_TRAVERSAL.to_string());
    }
    let canonical = match path.canonicalize() {
        Ok(existing) => strip_verbatim_prefix(existing),
        Err(_) => canonicalize_target(path)?,
    };
    ensure_within_roots(&canonical, roots)
}

/// 解析用户传入的字符串路径（已存在）。
pub fn resolve_existing(raw: &str, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if raw.trim().is_empty() {
        return Err("路径不能为空".to_string());
    }
    resolve_existing_path(Path::new(raw), roots)
}

/// 解析用户传入的字符串路径（可能尚不存在）。
pub fn resolve_target(raw: &str, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if raw.trim().is_empty() {
        return Err("路径不能为空".to_string());
    }
    resolve_target_path(Path::new(raw), roots)
}

/// 读取文件的修改时间（毫秒 Unix 时间戳）。
pub fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}


/// 测试用临时目录：优先使用系统临时目录；若该目录不可写（例如被主机安全策略限制），
/// 回退到 `target/notos-test-tmp` 下，保证测试始终可运行。
#[cfg(test)]
pub fn test_temp_dir(tag: &str) -> PathBuf {
    let name = format!("notos-test-{}-{}", tag, uuid::Uuid::new_v4());
    let system = std::env::temp_dir().join(&name);
    if std::fs::create_dir_all(&system).is_ok() {
        return strip_verbatim_prefix(system.canonicalize().unwrap_or(system));
    }
    let fallback = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("target")
        .join("notos-test-tmp")
        .join(&name);
    std::fs::create_dir_all(&fallback).expect("无法创建测试临时目录");
    strip_verbatim_prefix(fallback.canonicalize().unwrap_or(fallback))
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn rejects_parent_components() {
        let dir = test_temp_dir("parent");
        let p = dir.join("..").join("escape.txt");
        assert!(has_parent_component(&p));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn is_within_is_component_aware() {
        let root = PathBuf::from(r"C:\a");
        assert!(is_within(&root, Path::new(r"C:\a\b\c.md")));
        assert!(!is_within(&root, Path::new(r"C:\ab\c.md")));
    }

    #[test]
    fn mtime_is_milliseconds() {
        let dir = test_temp_dir("mtime");
        let file = dir.join("a.md");
        std::fs::write(&file, "hi").unwrap();
        let meta = std::fs::metadata(&file).unwrap();
        assert!(mtime_ms(&meta) > 1_600_000_000_000);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn trusted_roots_roundtrip_and_filtering() {
        let dir = test_temp_dir("trusted-roots");
        let valid_a = dir.join("a");
        let valid_b = dir.join("b");
        std::fs::create_dir_all(&valid_a).unwrap();
        std::fs::create_dir_all(&valid_b).unwrap();
        let file = dir.join("note.md");
        std::fs::write(&file, "hi").unwrap();
        let store = dir.join("config").join("trusted-roots.json");

        save_trusted_roots(&store, &[valid_a.clone(), valid_b.clone()]);
        assert_eq!(load_trusted_roots(&store), vec![valid_a.clone(), valid_b.clone()]);

        // 注入不存在目录、文件路径、含 .. 的条目，加载时应自动过滤
        let dirty = serde_json::json!([
            valid_a.to_string_lossy(),
            dir.join("missing").to_string_lossy(),
            file.to_string_lossy(),
            valid_a.join("..").join("b").to_string_lossy(),
            valid_b.to_string_lossy(),
            valid_a.to_string_lossy(),
        ]);
        std::fs::write(&store, serde_json::to_vec(&dirty).unwrap()).unwrap();
        assert_eq!(load_trusted_roots(&store), vec![valid_a, valid_b]);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
