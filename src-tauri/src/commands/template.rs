//! 文档模板库命令：管理工作区 `.notos/templates/*.md` 与全局 `{app_local_data_dir}/templates/*.md`。

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::{
    canonicalize_existing, fs::atomic_write, has_parent_component, is_within, resolve_existing,
    AppState,
};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct TemplateMeta {
    pub id: String,
    pub name: String,
    pub scope: String,
    pub path: String,
}

fn global_templates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用数据目录：{e}"))?;
    Ok(base.join("templates"))
}

/// 清洗模板名称：禁止路径分隔符、`..`、控制字符与 Windows 非法字符。
pub fn sanitize_template_name(raw: &str) -> Result<String, String> {
    let mut name = raw.trim().to_string();
    if let Some(stripped) = name.strip_suffix(".md").or_else(|| name.strip_suffix(".MD")) {
        name = stripped.trim().to_string();
    }
    if name.is_empty() {
        return Err("模板名称不能为空".into());
    }
    if name == "." || name == ".." || name.contains("..") {
        return Err("模板名称不能包含 ..".into());
    }
    const FORBIDDEN: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    if name.chars().any(|c| c.is_control() || FORBIDDEN.contains(&c)) {
        return Err("模板名称包含非法字符".into());
    }
    if name.chars().count() > 80 {
        return Err("模板名称过长（最多 80 个字符）".into());
    }
    Ok(name)
}

fn is_markdown_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|s| s.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
}

fn scan_template_dir(dir: &Path, scope: &str) -> Vec<TemplateMeta> {
    if !dir.is_dir() {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_markdown_file(&path) {
            continue;
        }
        let Ok(canonical) = canonicalize_existing(&path) else {
            continue;
        };
        let Some(stem) = canonical.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let name = stem.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let path_str = canonical.to_string_lossy().to_string();
        out.push(TemplateMeta {
            id: format!("{scope}:{name}"),
            name,
            scope: scope.to_string(),
            path: path_str,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn allowed_template_dirs(app: &AppHandle, state: &AppState) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(global_dir) = global_templates_dir(app) {
        if let Ok(canon) = canonicalize_existing(&global_dir) {
            dirs.push(canon);
        }
    }
    for root in state.roots() {
        let ws_tpl = root.join(".notos").join("templates");
        if let Ok(canon) = canonicalize_existing(&ws_tpl) {
            dirs.push(canon);
        }
    }
    dirs
}

fn ensure_template_path_safe(path: &Path, allowed_dirs: &[PathBuf]) -> Result<PathBuf, String> {
    if has_parent_component(path) {
        return Err("路径包含 .. 穿越，已拒绝".into());
    }
    let canonical = canonicalize_existing(path)?;
    if !is_markdown_file(&canonical) {
        return Err("仅允许读取 .md 模板文件".into());
    }
    if !allowed_dirs.iter().any(|dir| is_within(dir, &canonical)) {
        return Err("模板路径不在允许的模板目录内".into());
    }
    Ok(canonical)
}

#[tauri::command]
pub fn list_templates(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_root: Option<String>,
) -> Result<Vec<TemplateMeta>, String> {
    let mut out = Vec::new();
    if let Some(raw_root) = workspace_root.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let roots = state.roots();
        if let Ok(ws_root) = resolve_existing(raw_root, &roots) {
            out.extend(scan_template_dir(&ws_root.join(".notos").join("templates"), "workspace"));
        }
    }
    let global_dir = global_templates_dir(&app)?;
    out.extend(scan_template_dir(&global_dir, "global"));
    Ok(out)
}

#[tauri::command]
pub fn read_template(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("模板路径不能为空".into());
    }
    let allowed = allowed_template_dirs(&app, &state);
    let safe_path = ensure_template_path_safe(Path::new(path.trim()), &allowed)?;
    std::fs::read_to_string(&safe_path).map_err(|e| format!("读取模板失败：{e}"))
}

fn save_template_in_dir(dir: &Path, raw_name: &str, content: &str) -> Result<TemplateMeta, String> {
    let name = sanitize_template_name(raw_name)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建模板目录失败：{e}"))?;
    let target = dir.join(format!("{name}.md"));
    atomic_write(&target, content.as_bytes()).map_err(|e| format!("写入模板失败：{e}"))?;
    let canon = canonicalize_existing(&target).unwrap_or(target);
    Ok(TemplateMeta {
        id: format!("global:{name}"),
        name,
        scope: "global".into(),
        path: canon.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn save_global_template(
    app: AppHandle,
    name: String,
    content: String,
) -> Result<TemplateMeta, String> {
    let dir = global_templates_dir(&app)?;
    save_template_in_dir(&dir, &name, &content)
}

#[tauri::command]
pub fn delete_global_template(app: AppHandle, name: String) -> Result<(), String> {
    let clean = sanitize_template_name(&name)?;
    let dir = global_templates_dir(&app)?;
    let canon_dir = canonicalize_existing(&dir)?;
    let target = canon_dir.join(format!("{clean}.md"));
    let safe = ensure_template_path_safe(&target, &[canon_dir])?;
    if trash::delete(&safe).is_err() {
        std::fs::remove_file(&safe).map_err(|e| format!("删除模板失败：{e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_templates_dir(app: AppHandle) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = global_templates_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建模板目录失败：{e}"))?;
    let dir_str = dir.to_string_lossy().to_string();
    app.opener()
        .open_path(&dir_str, None::<&str>)
        .map_err(|e| format!("无法打开模板目录：{e}"))?;
    Ok(dir_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn sanitize_rejects_traversal_and_illegal_chars() {
        assert_eq!(sanitize_template_name("会议纪要.md").unwrap(), "会议纪要");
        assert_eq!(sanitize_template_name("  weekly  ").unwrap(), "weekly");
        assert!(sanitize_template_name("").is_err());
        assert!(sanitize_template_name("..").is_err());
        assert!(sanitize_template_name("a/b").is_err());
        assert!(sanitize_template_name(r"a\b").is_err());
        assert!(sanitize_template_name("a:b").is_err());
        assert!(sanitize_template_name("a..b").is_err());
    }

    #[test]
    fn save_scan_and_safe_read_roundtrip() {
        let dir = test_temp_dir("templates");
        let allowed = dir.join("global");
        let outside = dir.join("secret.md");
        std::fs::write(&outside, "secret").unwrap();

        let meta = save_template_in_dir(&allowed, "周报", "# {{title}}\n").unwrap();
        assert_eq!(meta.name, "周报");

        let list = scan_template_dir(&allowed, "global");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "周报");

        let canon_allowed = canonicalize_existing(&allowed).unwrap();
        assert!(ensure_template_path_safe(Path::new(&meta.path), &[canon_allowed.clone()]).is_ok());
        assert!(ensure_template_path_safe(&outside, &[canon_allowed.clone()]).is_err());
        assert!(ensure_template_path_safe(&allowed.join("../secret.md"), &[canon_allowed]).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
