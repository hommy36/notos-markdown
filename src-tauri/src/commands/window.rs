//! 窗口相关命令：启动参数、窗口效果、新建窗口、关闭确认。

use std::path::{Path, PathBuf};

use tauri::{AppHandle, State};

use super::{strip_verbatim_prefix, AppState};

/// 事件名：需要打开的文件。
pub const EVENT_OPEN_FILES: &str = "notos://open-files";
/// 事件名：主窗口关闭请求。
pub const EVENT_CLOSE_REQUESTED: &str = "notos://close-requested";

/// 收集进程启动参数中的 Markdown 文件（应用自身路径除外）。
pub fn collect_launch_args() -> Vec<String> {
    let args: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    parse_launch_args(&args, &cwd)
}

/// 解析启动参数：跳过可执行文件本身与 `-` / `--` 开头的参数，只挑出 Markdown 路径。
pub fn parse_launch_args(args: &[String], cwd: &Path) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .filter(|arg| is_markdown_path(Path::new(arg)))
        .map(|arg| absolutize(Path::new(arg), cwd))
        .collect()
}

/// 是否是 Markdown 路径。
pub fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_ascii_lowercase();
            lower == "md" || lower == "markdown"
        })
        .unwrap_or(false)
}

/// 转为绝对路径。
pub fn absolutize(path: &Path, cwd: &Path) -> String {
    if path.is_absolute() {
        match path.canonicalize() {
            Ok(canonical) => return strip_verbatim_prefix(canonical).to_string_lossy().to_string(),
            Err(_) => return path.to_string_lossy().to_string(),
        }
    }
    match cwd.join(path).canonicalize() {
        Ok(canonical) => strip_verbatim_prefix(canonical).to_string_lossy().to_string(),
        Err(_) => cwd.join(path).to_string_lossy().to_string(),
    }
}

/// 读取当前窗口启动时捕获或待打开的 Markdown 文件路径。
#[tauri::command]
pub fn get_launch_args(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    if window.label() == crate::MAIN_WINDOW {
        Ok(state.launch_args().to_vec())
    } else {
        Ok(state.take_pending_files(window.label()))
    }
}

/// 设置当前窗口材质效果（非 Windows 或系统不支持时静默降级）。
#[tauri::command]
pub fn set_window_effect(
    window: tauri::WebviewWindow,
    effect: String,
    dark: Option<bool>,
) -> Result<(), String> {
    use tauri::window::{Effect, EffectState, EffectsBuilder};

    if let Some(is_dark) = dark {
        let theme = if is_dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        };
        let _ = window.set_theme(Some(theme));
    }

    let requested = effect.trim().to_ascii_lowercase();
    match requested.as_str() {
        "mica" => {
            #[cfg(windows)]
            prepare_win_backdrop(&window, true);
            let mica_effect = match dark {
                Some(true) => Effect::MicaDark,
                Some(false) => Effect::MicaLight,
                None => Effect::Mica,
            };
            let effects = EffectsBuilder::new()
                .effect(mica_effect)
                .state(EffectState::Active)
                .build();
            let _ = window.set_effects(effects);
        }
        "acrylic" => {
            #[cfg(windows)]
            prepare_win_backdrop(&window, true);
            // 色调不透明度越高，桌面透出越少；与前端 70% 的外框底色叠加后次要文字仍 ≥3:1
            let tint = match dark {
                Some(true) => tauri::window::Color(24, 24, 27, 96),
                _ => tauri::window::Color(250, 250, 252, 96),
            };
            let effects = EffectsBuilder::new()
                .effect(Effect::Acrylic)
                .state(EffectState::Active)
                .color(tint)
                .build();
            let _ = window.set_effects(effects);
        }
        "none" => {
            #[cfg(windows)]
            prepare_win_backdrop(&window, false);
            let _ = window.set_effects(None::<tauri::utils::config::WindowEffectsConfig>);
        }
        other => return Err(format!("不支持的窗口效果：{}", other)),
    }

    Ok(())
}

/// 让无边框窗口使用 Windows 11 的标准圆角（非 Windows 平台为空操作）。
pub fn apply_round_corners(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let raw = hwnd.0 as isize;
            let _ = window.run_on_main_thread(move || {
                win_dwm::set_round_corners(raw as *mut std::ffi::c_void);
            });
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// 关闭 WebView2 的浏览器保留快捷键（Ctrl+Tab、F5/Ctrl+R、Ctrl+±、Alt+←/→ 等）。
///
/// 这些键默认被 WebView2 的浏览器层吞掉，页面 JS 收不到 keydown，导致页面层注册的
/// Ctrl+Tab / Ctrl+Shift+Tab 标签切换无效。关闭后这些键会作为普通按键到达页面；
/// 编辑类按键（Ctrl+C/V/X/A/Z 等）不受影响。应用已在页面层接管 Ctrl+F / Ctrl+H /
/// Ctrl+P / Ctrl+S 等，禁用浏览器层后行为不变（且避免 F5 误刷新丢失未保存内容）。
pub fn disable_browser_accelerator_keys(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        let result = window.with_webview(|webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
            use windows_core::Interface;
            unsafe {
                let applied = (|| -> windows_core::Result<()> {
                    let core = webview.controller().CoreWebView2()?;
                    let settings = core.Settings()?;
                    let settings3 = settings.cast::<ICoreWebView2Settings3>()?;
                    settings3.SetAreBrowserAcceleratorKeysEnabled(false)
                })();
                if let Err(err) = applied {
                    eprintln!("[notos] 关闭 WebView2 浏览器加速键失败: {err}");
                }
            }
        });
        if let Err(err) = result {
            eprintln!("[notos] 无法访问 WebView2 设置: {err}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// 窗口尺寸或最大化状态变化后重新确认 `WS_SYSMENU` 已清除，防止原生控制按钮回显。
pub fn ensure_caption_buttons_hidden(window: &tauri::Window) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let raw = hwnd.0 as isize;
            let _ = window.run_on_main_thread(move || {
                win_dwm::hide_system_caption_buttons(raw as *mut std::ffi::c_void);
            });
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

#[cfg(windows)]
fn prepare_win_backdrop(window: &tauri::WebviewWindow, extend: bool) {
    if let Ok(hwnd) = window.hwnd() {
        let raw = hwnd.0 as isize;
        let _ = window.run_on_main_thread(move || {
            win_dwm::set_client_backdrop(raw as *mut std::ffi::c_void, extend);
        });
    }
}

#[cfg(windows)]
mod win_dwm {
    use std::ffi::c_void;

    #[repr(C)]
    struct Margins {
        cx_left_width: i32,
        cx_right_width: i32,
        cy_top_height: i32,
        cy_bottom_height: i32,
    }

    #[repr(C)]
    struct DwmBlurBehind {
        dw_flags: u32,
        f_enable: i32,
        h_rgn_blur: *mut c_void,
        f_transition_on_maximized: i32,
    }

    #[repr(C)]
    struct StyleStruct {
        style_old: u32,
        style_new: u32,
    }

    type SubclassProc = unsafe extern "system" fn(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        uid_subclass: usize,
        dw_ref_data: usize,
    ) -> isize;

    const DWM_BB_ENABLE: u32 = 0x0000_0001;
    const GWL_STYLE: i32 = -16;
    const WS_SYSMENU: isize = 0x0008_0000;
    const WM_STYLECHANGING: u32 = 0x007C;
    const WM_NCDESTROY: u32 = 0x0082;
    const SUBCLASS_ID: usize = 0x4E4F_544F;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmExtendFrameIntoClientArea(hwnd: *mut c_void, margins: *const Margins) -> i32;
        fn DwmEnableBlurBehindWindow(hwnd: *mut c_void, blur_behind: *const DwmBlurBehind) -> i32;
        fn DwmSetWindowAttribute(hwnd: *mut c_void, attr: i32, value: *const c_void, size: u32) -> i32;
    }

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            uid_subclass: usize,
            dw_ref_data: usize,
        ) -> i32;
        fn DefSubclassProc(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn RemoveWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            uid_subclass: usize,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: *mut c_void, index: i32) -> isize;
        #[cfg(target_pointer_width = "64")]
        fn SetWindowLongPtrW(hwnd: *mut c_void, index: i32, new_long: isize) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn GetWindowLongW(hwnd: *mut c_void, index: i32) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn SetWindowLongW(hwnd: *mut c_void, index: i32, new_long: isize) -> isize;
        fn SetWindowPos(
            hwnd: *mut c_void,
            insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
    }

    const DWMWA_WINDOW_CORNER_PREFERENCE: i32 = 33;
    const DWMWCP_ROUND: i32 = 2;

    unsafe extern "system" fn style_guard_proc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        uid_subclass: usize,
        _dw_ref_data: usize,
    ) -> isize {
        if msg == WM_STYLECHANGING && (wparam as i32) == GWL_STYLE && lparam != 0 {
            let styles = &mut *(lparam as *mut StyleStruct);
            styles.style_new &= !(WS_SYSMENU as u32);
        } else if msg == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, style_guard_proc, uid_subclass);
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    /// 去掉 `WS_SYSMENU`，并挂载子类回调阻止最大化或样式刷新时重新写回 `WS_SYSMENU`。
    /// 保留 `WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX`，边缘缩放与贴边分屏不受影响。
    pub fn hide_system_caption_buttons(hwnd: *mut c_void) {
        if hwnd.is_null() {
            return;
        }
        unsafe {
            let _ = SetWindowSubclass(hwnd, style_guard_proc, SUBCLASS_ID, 0);

            #[cfg(target_pointer_width = "64")]
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            #[cfg(target_pointer_width = "32")]
            let style = GetWindowLongW(hwnd, GWL_STYLE);

            if (style & WS_SYSMENU) != 0 {
                let next = style & !WS_SYSMENU;
                #[cfg(target_pointer_width = "64")]
                let _ = SetWindowLongPtrW(hwnd, GWL_STYLE, next);
                #[cfg(target_pointer_width = "32")]
                let _ = SetWindowLongW(hwnd, GWL_STYLE, next);
                let _ = SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
        }
    }

    /// 无边框（WS_POPUP）窗口默认是直角，需显式请求 Win11 的标准圆角。
    pub fn set_round_corners(hwnd: *mut c_void) {
        if hwnd.is_null() {
            return;
        }
        hide_system_caption_buttons(hwnd);
        let preference: i32 = DWMWCP_ROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &preference as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }

    /// 无边框透明窗口在 Win11 下需关闭空 blur-behind 并把 DWM 边框扩展到全客户区，
    /// 否则系统 Acrylic / Mica 材质无法透出。
    pub fn set_client_backdrop(hwnd: *mut c_void, extend: bool) {
        if hwnd.is_null() {
            return;
        }
        hide_system_caption_buttons(hwnd);
        unsafe {
            if extend {
                let bb = DwmBlurBehind {
                    dw_flags: DWM_BB_ENABLE,
                    f_enable: 0,
                    h_rgn_blur: std::ptr::null_mut(),
                    f_transition_on_maximized: 0,
                };
                let _ = DwmEnableBlurBehindWindow(hwnd, &bb);
                let margins = Margins {
                    cx_left_width: -1,
                    cx_right_width: -1,
                    cy_top_height: -1,
                    cy_bottom_height: -1,
                };
                let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
            } else {
                let margins = Margins {
                    cx_left_width: 0,
                    cx_right_width: 0,
                    cy_top_height: 0,
                    cy_bottom_height: 1,
                };
                let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
            }
        }
    }
}

/// 新建一个与主窗口同配置的窗口。
#[tauri::command]
pub fn open_new_window(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<(), String> {
    let label = format!("notos-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);

    if let Some(target) = path {
        super::register_file_parent(&app, &state, Path::new(&target));
        state.push_pending_files(&label, vec![target]);
    }

    let result = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::default())
        .title("Notos")
        .inner_size(1200.0, 800.0)
        .min_inner_size(720.0, 480.0)
        .decorations(false)
        .transparent(true)
        .resizable(true)
        .build();

    let window = match result {
        Ok(window) => window,
        Err(err) => {
            let _ = state.take_pending_files(&label);
            return Err(format!("无法创建新窗口：{}", err));
        }
    };
    apply_round_corners(&window);
    disable_browser_accelerator_keys(&window);

    Ok(())
}

/// 前端确认「未保存文档已处理」后销毁当前窗口。
#[tauri::command]
pub fn confirm_window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .destroy()
        .map_err(|e| format!("无法关闭窗口：{}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_markdown_paths() {
        let cwd = std::env::temp_dir();
        let args: Vec<String> = vec![
            "C:/apps/notos.exe".to_string(),
            "--flag".to_string(),
            "-v".to_string(),
            "C:/docs/readme.md".to_string(),
            "C:/docs/notes.markdown".to_string(),
            "C:/docs/image.png".to_string(),
            "C:/docs/plain.txt".to_string(),
        ];
        let parsed = parse_launch_args(&args, &cwd);
        assert_eq!(parsed.len(), 2);
        assert!(parsed[0].ends_with("readme.md"));
        assert!(parsed[1].ends_with("notes.markdown"));
    }

    #[test]
    fn relative_paths_become_absolute() {
        let cwd = std::env::temp_dir();
        let args = vec!["notos.exe".to_string(), "note.md".to_string()];
        let parsed = parse_launch_args(&args, &cwd);
        assert_eq!(parsed.len(), 1);
        assert!(Path::new(&parsed[0]).is_absolute());
    }

    #[test]
    fn markdown_detection() {
        assert!(is_markdown_path(Path::new("a.md")));
        assert!(is_markdown_path(Path::new("A.MD")));
        assert!(is_markdown_path(Path::new("a.markdown")));
        assert!(!is_markdown_path(Path::new("a.txt")));
        assert!(!is_markdown_path(Path::new("a")));
    }
}
