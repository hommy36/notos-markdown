//! 自定义主题与本机字体命令（B3）。
//!
//! 主题存放在 `{app_local_data_dir}/themes/*.css`，仅支持 `--notos-*` 变量体系；
//! 读取与保存前统一经 `sanitize_theme_css` 过滤危险指令（`@import` / `javascript:` / `expression(`）。

use std::path::{Path, PathBuf};

use regex::Regex;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::{
    canonicalize_existing, fs::atomic_write, has_parent_component, is_within, AppState,
};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct CustomThemeMeta {
    pub id: String,
    pub name: String,
    pub dark: bool,
    pub path: String,
}

fn themes_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用数据目录：{e}"))?;
    Ok(base.join("themes"))
}

pub fn sanitize_theme_name(raw: &str) -> Result<String, String> {
    let mut name = raw.trim().to_string();
    if let Some(stem) = name
        .strip_prefix("custom:")
        .map(str::to_string)
    {
        name = stem;
    }
    if let Some(stripped) = name.strip_suffix(".css").or_else(|| name.strip_suffix(".CSS")) {
        name = stripped.trim().to_string();
    }
    if name.is_empty() {
        return Err("主题名称不能为空".into());
    }
    if name == "." || name == ".." || name.contains("..") {
        return Err("主题名称不能包含 ..".into());
    }
    const FORBIDDEN: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    if name.chars().any(|c| c.is_control() || FORBIDDEN.contains(&c)) {
        return Err("主题名称包含非法字符".into());
    }
    if name.chars().count() > 64 {
        return Err("主题名称过长（最多 64 个字符）".into());
    }
    Ok(name)
}

/// 解析主题 CSS 头部可选注释：`/* @name: 名称 */`、`/* @scheme: dark|light */`。
pub fn parse_theme_header(css: &str, fallback_name: &str) -> (String, bool) {
    let name_re = Regex::new(r"(?i)@name\s*:\s*([^\r\n*]+)").unwrap();
    let scheme_re = Regex::new(r"(?i)@scheme\s*:\s*(dark|light)").unwrap();
    let head: String = css.chars().take(1024).collect();
    let name = name_re
        .captures(&head)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_name.to_string());
    let dark = scheme_re
        .captures(&head)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().eq_ignore_ascii_case("dark"))
        .unwrap_or(false);
    (name, dark)
}

/// 过滤主题 CSS 中可能带来安全或布局风险的指令。
pub fn sanitize_theme_css(raw: &str) -> String {
    let import_re = Regex::new(r"(?i)@import\b[^;]*;?").unwrap();
    let expr_re = Regex::new(r"(?i)expression\s*\([^)]*\)").unwrap();
    let js_url_re = Regex::new(r"(?i)url\(\s*['\x22]?\s*javascript:[^)]*\)").unwrap();
    let remote_url_re = Regex::new(r"(?i)url\(\s*['\x22]?\s*https?://[^)]*\)").unwrap();
    let s1 = import_re.replace_all(raw, "");
    let s2 = expr_re.replace_all(&s1, "none");
    let s3 = js_url_re.replace_all(&s2, "none");
    remote_url_re.replace_all(&s3, "none").to_string()
}

fn scan_themes_dir(dir: &Path) -> Vec<CustomThemeMeta> {
    if !dir.is_dir() {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_css = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("css"))
            .unwrap_or(false);
        if !is_css {
            continue;
        }
        let Ok(canon) = canonicalize_existing(&path) else {
            continue;
        };
        let Some(stem) = canon.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(content) = std::fs::read_to_string(&canon) else {
            continue;
        };
        let (name, dark) = parse_theme_header(&content, stem);
        out.push(CustomThemeMeta {
            id: format!("custom:{stem}"),
            name,
            dark,
            path: canon.to_string_lossy().to_string(),
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn save_theme_in_dir(dir: &Path, raw_name: &str, raw_css: &str) -> Result<CustomThemeMeta, String> {
    let stem = sanitize_theme_name(raw_name)?;
    let safe_css = sanitize_theme_css(raw_css);
    std::fs::create_dir_all(dir).map_err(|e| format!("创建主题目录失败：{e}"))?;
    let target = dir.join(format!("{stem}.css"));
    atomic_write(&target, safe_css.as_bytes()).map_err(|e| format!("保存主题失败：{e}"))?;
    let canon = canonicalize_existing(&target).unwrap_or(target);
    let (name, dark) = parse_theme_header(&safe_css, &stem);
    Ok(CustomThemeMeta {
        id: format!("custom:{stem}"),
        name,
        dark,
        path: canon.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn list_custom_themes(app: AppHandle) -> Result<Vec<CustomThemeMeta>, String> {
    let dir = themes_dir(&app)?;
    Ok(scan_themes_dir(&dir))
}

#[tauri::command]
pub fn read_custom_theme(app: AppHandle, id: String) -> Result<String, String> {
    let stem = sanitize_theme_name(&id)?;
    let dir = canonicalize_existing(&themes_dir(&app)?)?;
    let target = dir.join(format!("{stem}.css"));
    if has_parent_component(&target) {
        return Err("路径包含 .. 穿越，已拒绝".into());
    }
    let canon = canonicalize_existing(&target)?;
    if !is_within(&dir, &canon) {
        return Err("主题路径越界".into());
    }
    let raw = std::fs::read_to_string(&canon).map_err(|e| format!("读取主题失败：{e}"))?;
    Ok(sanitize_theme_css(&raw))
}

#[tauri::command]
pub fn save_custom_theme(
    app: AppHandle,
    name: String,
    css: String,
) -> Result<CustomThemeMeta, String> {
    let dir = themes_dir(&app)?;
    save_theme_in_dir(&dir, &name, &css)
}

#[tauri::command]
pub async fn pick_import_theme_css(app: AppHandle) -> Result<Option<CustomThemeMeta>, String> {
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog
            .dialog()
            .file()
            .add_filter("CSS 主题", &["css"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| format!("打开文件对话框失败：{e}"))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|_| "不支持的非本地文件路径".to_string())?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法读取主题文件名".to_string())?
        .to_string();
    let css = std::fs::read_to_string(&path).map_err(|e| format!("读取 CSS 文件失败：{e}"))?;
    let dir = themes_dir(&app)?;
    let meta = save_theme_in_dir(&dir, &stem, &css)?;
    Ok(Some(meta))
}

#[tauri::command]
pub fn delete_custom_theme(app: AppHandle, id: String) -> Result<(), String> {
    let stem = sanitize_theme_name(&id)?;
    let dir = canonicalize_existing(&themes_dir(&app)?)?;
    let target = dir.join(format!("{stem}.css"));
    let canon = canonicalize_existing(&target)?;
    if !is_within(&dir, &canon) {
        return Err("主题路径越界".into());
    }
    if trash::delete(&canon).is_err() {
        std::fs::remove_file(&canon).map_err(|e| format!("删除主题失败：{e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_themes_dir(app: AppHandle) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = themes_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败：{e}"))?;
    let dir_str = dir.to_string_lossy().to_string();
    app.opener()
        .open_path(&dir_str, None::<&str>)
        .map_err(|e| format!("无法打开主题目录：{e}"))?;
    Ok(dir_str)
}

#[tauri::command]
pub fn watch_themes_dir(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let dir = themes_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败：{e}"))?;
    let canon = canonicalize_existing(&dir).unwrap_or(dir);
    state.watcher().watch(canon.clone(), false)?;
    Ok(canon.to_string_lossy().to_string())
}

/* ---------- 本机已安装字体枚举（Windows GDI + 进程内缓存） ---------- */

#[cfg(windows)]
mod fonts {
    use std::collections::BTreeSet;
    use std::ffi::c_void;
    use std::sync::OnceLock;

    const LF_FACESIZE: usize = 32;
    const DEFAULT_CHARSET: u8 = 1;

    #[repr(C)]
    struct LogFontW {
        lf_height: i32,
        lf_width: i32,
        lf_escapement: i32,
        lf_orientation: i32,
        lf_weight: i32,
        lf_italic: u8,
        lf_underline: u8,
        lf_strike_out: u8,
        lf_char_set: u8,
        lf_out_precision: u8,
        lf_clip_precision: u8,
        lf_quality: u8,
        lf_pitch_and_family: u8,
        lf_face_name: [u16; LF_FACESIZE],
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn EnumFontFamiliesExW(
            hdc: *mut c_void,
            lp_logfont: *mut LogFontW,
            lp_proc: extern "system" fn(*const LogFontW, *const c_void, u32, isize) -> i32,
            l_param: isize,
            dw_flags: u32,
        ) -> i32;
    }

    extern "system" fn enum_proc(
        lf: *const LogFontW,
        _tm: *const c_void,
        _font_type: u32,
        l_param: isize,
    ) -> i32 {
        unsafe {
            let set = &mut *(l_param as *mut BTreeSet<String>);
            let name_buf = &(*lf).lf_face_name;
            let len = name_buf.iter().position(|&c| c == 0).unwrap_or(name_buf.len());
            if len > 0 {
                let name = String::from_utf16_lossy(&name_buf[..len]);
                if !name.starts_with('@') && !name.trim().is_empty() {
                    set.insert(name);
                }
            }
        }
        1
    }

    pub fn list() -> Vec<String> {
        static CACHE: OnceLock<Vec<String>> = OnceLock::new();
        CACHE
            .get_or_init(|| {
                let mut set = BTreeSet::new();
                unsafe {
                    let hdc = GetDC(std::ptr::null_mut());
                    if !hdc.is_null() {
                        let mut lf: LogFontW = std::mem::zeroed();
                        lf.lf_char_set = DEFAULT_CHARSET;
                        EnumFontFamiliesExW(
                            hdc,
                            &mut lf,
                            enum_proc,
                            (&mut set as *mut BTreeSet<String>) as isize,
                            0,
                        );
                        ReleaseDC(std::ptr::null_mut(), hdc);
                    }
                }
                set.into_iter().collect()
            })
            .clone()
    }
}

#[cfg(not(windows))]
mod fonts {
    pub fn list() -> Vec<String> {
        Vec::new()
    }
}

#[tauri::command]
pub async fn list_system_fonts() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(fonts::list)
        .await
        .map_err(|e| format!("枚举系统字体失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn sanitizes_theme_names_and_css() {
        assert_eq!(sanitize_theme_name("custom:my-paper.css").unwrap(), "my-paper");
        assert!(sanitize_theme_name("../evil").is_err());
        assert!(sanitize_theme_name("a/b").is_err());

        let dirty = r#"
/* @name: 暖茶 */
/* @scheme: dark */
@import url("https://evil.example/x.css");
[data-notos-theme="custom:tea"] {
  --notos-accent: #7aa2f7;
  background-image: url("https://tracker.example/p.png");
  width: expression(alert(1));
  background: url("javascript:alert(1)");
}
"#;
        let (name, dark) = parse_theme_header(dirty, "tea");
        assert_eq!(name, "暖茶");
        assert!(dark);

        let cleaned = sanitize_theme_css(dirty);
        assert!(!cleaned.to_lowercase().contains("@import"));
        assert!(!cleaned.to_lowercase().contains("expression("));
        assert!(!cleaned.to_lowercase().contains("javascript:"));
        assert!(!cleaned.to_lowercase().contains("https://tracker"));
        assert!(cleaned.contains("--notos-accent: #7aa2f7;"));
    }

    #[test]
    fn saves_and_scans_custom_themes() {
        let dir = test_temp_dir("themes");
        let meta = save_theme_in_dir(
            &dir,
            "my-theme",
            "/* @name: 我的主题 */\n/* @scheme: light */\n[data-notos-theme=\"custom:my-theme\"] { --notos-accent: #2255cc; }\n",
        )
        .unwrap();
        assert_eq!(meta.id, "custom:my-theme");
        assert_eq!(meta.name, "我的主题");
        assert!(!meta.dark);

        let list = scan_themes_dir(&dir);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "custom:my-theme");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
