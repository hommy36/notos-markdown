//! 文件读写相关命令：允许根登记、Markdown 读写、原子保存、监听、二进制读取、资源管理器定位。

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::Serialize;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

use super::{
    canonicalize_existing, has_parent_component, mtime_ms, resolve_existing, resolve_target,
    strip_verbatim_prefix, AppState,
};

/// 单个二进制文件的大小上限（50 MB）。
pub const MAX_BINARY_BYTES: u64 = 50 * 1024 * 1024;

/// 允许读取的文本扩展名。
const TEXT_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];

/// 读取 Markdown 的结果。
#[derive(Debug, Serialize)]
pub struct ReadMarkdownResult {
    pub text: String,
    pub mtime_ms: i64,
    pub size: u64,
    pub bom: bool,
    pub eol: String,
}

/// 写入冲突信息。
#[derive(Debug, Serialize)]
pub struct WriteConflict {
    pub disk_mtime_ms: i64,
}

/// 原子写入的结果。
#[derive(Debug, Serialize)]
pub struct WriteMarkdownResult {
    pub mtime_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict: Option<WriteConflict>,
}

/// 将用户传入的默认路径拆分并应用到保存对话框（若父目录存在则设为起始目录）。
fn apply_default_path<R: tauri::Runtime>(
    mut builder: tauri_plugin_dialog::FileDialogBuilder<R>,
    default_path: Option<String>,
) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    if let Some(raw) = default_path {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = Path::new(trimmed);
            if let Some(parent) = p.parent() {
                if !parent.as_os_str().is_empty() && parent.is_dir() {
                    builder = builder.set_directory(parent);
                }
            }
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if !name.is_empty() {
                    builder = builder.set_file_name(name);
                }
            }
        }
    }
    builder
}

fn path_buf_from_dialog(fp: tauri_plugin_dialog::FilePath) -> Result<PathBuf, String> {
    fp.into_path()
        .map_err(|_| "不支持的非本地文件路径".to_string())
}

/// 打开「选择 Markdown 文件」原生对话框，并在用户确认后由后端登记父目录授权。
#[tauri::command]
pub async fn pick_open_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog
            .dialog()
            .file()
            .add_filter("Markdown", &["md", "markdown", "txt"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| format!("打开文件对话框失败：{}", e))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = path_buf_from_dialog(file_path)?;
    if let Some(state) = app.try_state::<AppState>() {
        super::register_file_parent(&app, &state, &path);
    }
    Ok(Some(strip_verbatim_prefix(path).to_string_lossy().to_string()))
}

/// 打开「选择文件夹」原生对话框，并在用户确认后由后端登记目录授权。
#[tauri::command]
pub async fn pick_open_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("打开文件夹对话框失败：{}", e))?;

    let Some(folder_path) = picked else {
        return Ok(None);
    };
    let dir = path_buf_from_dialog(folder_path)?;
    let state = app.try_state::<AppState>().ok_or_else(|| "应用状态不可用".to_string())?;
    let canonical = state.authorize_root(&app, &dir)?;
    Ok(Some(canonical.to_string_lossy().to_string()))
}

/// 打开「保存 Markdown」原生对话框，并在用户确认后由后端登记父目录授权。
#[tauri::command]
pub async fn pick_save_markdown(
    app: tauri::AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let builder = app_for_dialog
            .dialog()
            .file()
            .add_filter("Markdown", &["md", "markdown"]);
        apply_default_path(builder, default_path).blocking_save_file()
    })
    .await
    .map_err(|e| format!("打开保存对话框失败：{}", e))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = path_buf_from_dialog(file_path)?;
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析目标目录".to_string())?;
    let state = app.try_state::<AppState>().ok_or_else(|| "应用状态不可用".to_string())?;
    let canonical_parent = state.authorize_root(&app, parent)?;
    let final_path = match path.file_name() {
        Some(name) => canonical_parent.join(name),
        None => path,
    };
    Ok(Some(final_path.to_string_lossy().to_string()))
}

/// 打开「导出 HTML」原生对话框，并在用户确认后由后端登记父目录授权。
#[tauri::command]
pub async fn pick_export_html(
    app: tauri::AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let builder = app_for_dialog
            .dialog()
            .file()
            .add_filter("HTML", &["html"]);
        apply_default_path(builder, default_path).blocking_save_file()
    })
    .await
    .map_err(|e| format!("打开导出对话框失败：{}", e))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = path_buf_from_dialog(file_path)?;
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析目标目录".to_string())?;
    let state = app.try_state::<AppState>().ok_or_else(|| "应用状态不可用".to_string())?;
    let canonical_parent = state.authorize_root(&app, parent)?;
    let final_path = match path.file_name() {
        Some(name) => canonical_parent.join(name),
        None => path,
    };
    Ok(Some(final_path.to_string_lossy().to_string()))
}

/// 读取 Markdown / 纯文本文件。
#[tauri::command]
pub fn read_markdown(
    state: State<'_, AppState>,
    path: String,
) -> Result<ReadMarkdownResult, String> {
    let roots = state.roots();
    let canonical = resolve_existing(&path, &roots)?;
    read_markdown_at(&canonical)
}

/// 读取 Markdown 的纯函数实现（路径已完成安全校验）。
pub fn read_markdown_at(path: &Path) -> Result<ReadMarkdownResult, String> {
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !TEXT_EXTENSIONS.contains(&extension.as_str()) {
        return Err("只支持 .md / .markdown / .txt 文件".to_string());
    }

    let meta = fs::metadata(path).map_err(|e| format!("无法读取文件信息：{}", e))?;
    let bytes = fs::read(path).map_err(|e| format!("无法读取文件：{}", e))?;

    let (bom, body) = match bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        Some(rest) => (true, rest),
        None => (false, bytes.as_slice()),
    };

    let text = String::from_utf8(body.to_vec())
        .map_err(|_| "文件不是有效的 UTF-8 文本".to_string())?;
    let eol = if text.contains("\r\n") { "crlf" } else { "lf" };

    Ok(ReadMarkdownResult {
        text,
        mtime_ms: mtime_ms(&meta),
        size: meta.len(),
        bom,
        eol: eol.to_string(),
    })
}

/// 原子写入 Markdown 文件（带外部修改冲突检测）。
#[tauri::command]
pub fn write_markdown_atomic(
    state: State<'_, AppState>,
    path: String,
    text: String,
    expected_mtime_ms: Option<i64>,
) -> Result<WriteMarkdownResult, String> {
    let roots = state.roots();
    let canonical = resolve_target(&path, &roots)?;
    write_text_atomic(&canonical, &text, expected_mtime_ms)
}

/// 原子写入的纯函数实现（路径已完成安全校验）。
pub fn write_text_atomic(
    path: &Path,
    text: &str,
    expected_mtime_ms: Option<i64>,
) -> Result<WriteMarkdownResult, String> {
    if let Ok(meta) = fs::metadata(path) {
        let disk_mtime = mtime_ms(&meta);
        if let Some(expected) = expected_mtime_ms {
            if (disk_mtime - expected).abs() > 1 {
                // 磁盘已被其他程序修改：不写盘，直接回报冲突。
                return Ok(WriteMarkdownResult {
                    mtime_ms: disk_mtime,
                    conflict: Some(WriteConflict {
                        disk_mtime_ms: disk_mtime,
                    }),
                });
            }
        }
    }

    atomic_write(path, text.as_bytes()).map_err(|e| format!("写入失败：{}", e))?;
    let meta = fs::metadata(path).map_err(|e| format!("写入后无法读取文件信息：{}", e))?;
    Ok(WriteMarkdownResult {
        mtime_ms: mtime_ms(&meta),
        conflict: None,
    })
}

/// 原子写入：同目录临时文件 -> `sync_all` -> 原子 rename 覆盖目标。
pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "路径缺少父目录"))?;
    let tmp = dir.join(format!(".notos-tmp-{}", uuid::Uuid::new_v4()));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// 注册文件 / 目录监听，重复注册幂等。
#[tauri::command]
pub fn watch_path(
    state: State<'_, AppState>,
    path: String,
    recursive: bool,
) -> Result<(), String> {
    let roots = state.roots();
    let canonical = resolve_existing(&path, &roots)?;
    state.watcher().watch(canonical, recursive)
}

/// 注销监听；文件已被重命名或删除时仍可安全注销，未注册时静默成功。
#[tauri::command]
pub fn unwatch_path(state: State<'_, AppState>, path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("路径不能为空".to_string());
    }
    let raw = Path::new(&path);
    if has_parent_component(raw) {
        return Err(super::ERR_TRAVERSAL.to_string());
    }
    let target = canonicalize_existing(raw)
        .unwrap_or_else(|_| strip_verbatim_prefix(raw.to_path_buf()));
    state.watcher().unwatch(&target);
    Ok(())
}

/// 读取二进制文件并返回标准 base64。
#[tauri::command]
pub fn read_binary_base64(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let roots = state.roots();
    let canonical = resolve_existing(&path, &roots)?;
    read_binary_base64_at(&canonical)
}

/// 读取二进制的纯函数实现。
pub fn read_binary_base64_at(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("无法读取文件信息：{}", e))?;
    if meta.len() > MAX_BINARY_BYTES {
        return Err("文件超过 50 MB 上限".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("无法读取文件：{}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

/// 在系统文件管理器中定位该路径。
#[tauri::command]
pub fn reveal_in_explorer(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let roots = state.roots();
    let canonical = resolve_existing(&path, &roots)?;
    reveal_path(&canonical)
}

/// 在文件管理器中定位（委托 tauri-plugin-opener 跨平台实现）。
pub fn reveal_path(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(path)
        .map_err(|e| format!("无法打开文件管理器：{}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ERR_OUT_OF_SCOPE;
    use crate::commands::test_temp_dir;
    use std::path::PathBuf;

    fn roots_for(dir: &Path) -> Vec<PathBuf> {
        vec![dir.to_path_buf()]
    }

    #[test]
    fn atomic_write_creates_and_overwrites() {
        let dir = test_temp_dir("atomic");
        let file = dir.join("a.md");

        atomic_write(&file, b"hello").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "hello");

        atomic_write(&file, b"world").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "world");

        // 临时文件不残留
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".notos-tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "临时文件残留: {:?}", leftovers);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_is_detected_and_disk_untouched() {
        let dir = test_temp_dir("conflict");
        let file = dir.join("a.md");
        atomic_write(&file, b"original").unwrap();
        let meta = fs::metadata(&file).unwrap();
        let disk_mtime = mtime_ms(&meta);

        // 期望值与磁盘不一致 -> 冲突，且不写盘
        let result = write_text_atomic(&file, "overwritten", Some(disk_mtime + 5000)).unwrap();
        assert!(result.conflict.is_some());
        assert_eq!(result.conflict.unwrap().disk_mtime_ms, disk_mtime);
        assert_eq!(fs::read_to_string(&file).unwrap(), "original");

        // 期望值与磁盘一致 -> 正常写入
        let result = write_text_atomic(&file, "updated", Some(disk_mtime)).unwrap();
        assert!(result.conflict.is_none());
        assert_eq!(fs::read_to_string(&file).unwrap(), "updated");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_allows_one_millisecond_jitter() {
        let dir = test_temp_dir("jitter");
        let file = dir.join("a.md");
        atomic_write(&file, b"x").unwrap();
        let disk_mtime = mtime_ms(&fs::metadata(&file).unwrap());

        let result = write_text_atomic(&file, "y", Some(disk_mtime + 1)).unwrap();
        assert!(result.conflict.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_markdown_detects_bom_and_eol() {
        let dir = test_temp_dir("read");
        let file = dir.join("a.md");
        fs::write(&file, b"\xEF\xBB\xBFline1\r\nline2").unwrap();

        let result = read_markdown_at(&file).unwrap();
        assert!(result.bom);
        assert_eq!(result.text, "line1\r\nline2");
        assert_eq!(result.eol, "crlf");
        assert_eq!(result.size, 15);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_markdown_rejects_other_extensions() {
        let dir = test_temp_dir("ext");
        let file = dir.join("a.exe");
        fs::write(&file, b"x").unwrap();
        assert!(read_markdown_at(&file).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_safety_rejects_traversal_and_unregistered_roots() {
        let dir = test_temp_dir("safety");
        let inside = dir.join("inside.md");
        fs::write(&inside, b"ok").unwrap();
        let roots = roots_for(&dir);

        // .. 穿越
        let traversal = dir.join("..").join("outside.md");
        assert!(resolve_existing(traversal.to_str().unwrap(), &roots).is_err());

        // 未登记根
        let other = test_temp_dir("safety-other");
        let outside = other.join("outside.md");
        fs::write(&outside, b"x").unwrap();
        assert!(resolve_existing(outside.to_str().unwrap(), &roots).is_err());

        // 合法路径放行
        assert!(resolve_existing(inside.to_str().unwrap(), &roots).is_ok());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&other);
    }

    #[test]
    fn path_safety_rejects_symlink_escape() {
        let dir = test_temp_dir("symlink-root");
        let outside = test_temp_dir("symlink-outside");
        let secret = outside.join("secret.md");
        fs::write(&secret, b"secret").unwrap();

        let link = dir.join("link.md");
        #[cfg(windows)]
        {
            if let Err(err) = std::os::windows::fs::symlink_file(&secret, &link) {
                // 创建符号链接需要「开发者模式」或管理员特权，缺失时跳过该断言。
                eprintln!("跳过符号链接逃逸测试：无法创建符号链接（{:?}）", err);
                let _ = std::fs::remove_dir_all(&dir);
                let _ = std::fs::remove_dir_all(&outside);
                return;
            }
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, &link).unwrap();
        }

        let roots = roots_for(&dir);
        let resolved = resolve_existing(link.to_str().unwrap(), &roots);
        assert!(resolved.is_err(), "符号链接逃逸必须被拒绝");

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn binary_read_is_base64_and_size_limited() {
        let dir = test_temp_dir("binary");
        let file = dir.join("a.png");
        fs::write(&file, b"abc").unwrap();
        let encoded = read_binary_base64_at(&file).unwrap();
        assert_eq!(encoded, "YWJj");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn out_of_scope_error_is_generic() {
        assert_eq!(ERR_OUT_OF_SCOPE, "路径不在允许访问的范围内");
    }
}
