//! Notos 后端库入口：负责 Builder、插件注册、命令注册与窗口事件处理。

mod commands;
mod fs_watcher;

pub mod ai;
pub mod assets;
pub mod export;
pub mod git;
pub mod index;

use std::path::PathBuf;

use tauri::{Emitter, Manager, WindowEvent};

use commands::window::{EVENT_CLOSE_REQUESTED, EVENT_OPEN_FILES};
use commands::AppState;

/// 主窗口 label。
pub const MAIN_WINDOW: &str = "main";

/// Windows 显示器工作区与窗口还原位置的修正工具。
/// tauri-plugin-window-state 只检查保存的窗口矩形“与显示器相交”（哪怕只相交几像素）就照搬坐标，
/// 显示器布局变化后会把窗口还原到屏幕外；退出最大化时系统又回到这个越界的还原矩形。
#[cfg(windows)]
mod win_bounds {
    use std::ffi::c_void;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    #[repr(C)]
    struct WindowPlacement {
        length: u32,
        flags: u32,
        show_cmd: u32,
        pt_min_position: Point,
        pt_max_position: Point,
        rc_normal_position: Rect,
    }

    #[link(name = "user32")]
    extern "system" {
        fn MonitorFromPoint(pt: Point, flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, info: *mut MonitorInfo) -> i32;
        fn GetWindowPlacement(hwnd: *mut c_void, placement: *mut WindowPlacement) -> i32;
        fn SetWindowPlacement(hwnd: *mut c_void, placement: *const WindowPlacement) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, rect: *mut Rect) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn IsZoomed(hwnd: *mut c_void) -> i32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
    }

    /// 把矩形 (x, y, w, h) 夹进离它最近的显示器工作区，返回修正后的矩形。
    pub fn clamp_to_nearest_work_area(x: i32, y: i32, w: i32, h: i32) -> Option<(i32, i32, i32, i32)> {
        if w <= 0 || h <= 0 {
            return None;
        }
        let center = Point {
            x: x + w / 2,
            y: y + h / 2,
        };
        // MONITOR_DEFAULTTONEAREST = 2
        let monitor = unsafe { MonitorFromPoint(center, 2) };
        if monitor.is_null() {
            return None;
        }
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect { left: 0, top: 0, right: 0, bottom: 0 },
            rc_work: Rect { left: 0, top: 0, right: 0, bottom: 0 },
            dw_flags: 0,
        };
        if unsafe { GetMonitorInfoW(monitor, &mut info) } == 0 {
            return None;
        }
        let work = info.rc_work;
        let work_w = (work.right - work.left).max(1);
        let work_h = (work.bottom - work.top).max(1);
        let new_w = w.min(work_w);
        let new_h = h.min(work_h);
        let new_x = x.clamp(work.left, (work.right - new_w).max(work.left));
        let new_y = y.clamp(work.top, (work.bottom - new_h).max(work.top));
        Some((new_x, new_y, new_w, new_h))
    }

    /// 修正系统里窗口的“还原矩形”（最大化时写在 WINDOWPLACEMENT.rcNormalPosition 里），
    /// 并夹紧未最大化窗口的当前位置，确保退出最大化或启动时窗口整体落在显示器工作区内。
    pub fn fix_window_placement(hwnd_raw: isize) {
        let hwnd = hwnd_raw as *mut c_void;
        if hwnd.is_null() {
            return;
        }
        unsafe {
            let mut placement: WindowPlacement = std::mem::zeroed();
            placement.length = std::mem::size_of::<WindowPlacement>() as u32;
            if GetWindowPlacement(hwnd, &mut placement) == 0 {
                return;
            }
            let maximized = IsZoomed(hwnd) != 0 || placement.show_cmd == 3; // SW_SHOWMAXIMIZED
            let rect = if maximized {
                placement.rc_normal_position
            } else {
                let mut current = Rect { left: 0, top: 0, right: 0, bottom: 0 };
                if GetWindowRect(hwnd, &mut current) == 0 {
                    return;
                }
                current
            };
            let w = rect.right - rect.left;
            let h = rect.bottom - rect.top;
            let Some((new_x, new_y, new_w, new_h)) = clamp_to_nearest_work_area(rect.left, rect.top, w, h)
            else {
                return;
            };
            if new_x == rect.left && new_y == rect.top && new_w == w && new_h == h {
                return;
            }
            if maximized {
                placement.rc_normal_position = Rect {
                    left: new_x,
                    top: new_y,
                    right: new_x + new_w,
                    bottom: new_y + new_h,
                };
                let _ = SetWindowPlacement(hwnd, &placement);
            } else if IsIconic(hwnd) == 0 {
                // SWP_NOZORDER = 0x0004，SWP_NOACTIVATE = 0x0010
                let _ = SetWindowPos(hwnd, std::ptr::null_mut(), new_x, new_y, new_w, new_h, 0x0004 | 0x0010);
            }
        }
    }
}

/// 读取并修正已保存的窗口状态：位置或尺寸超出显示器工作区时夹回最近的显示器。
/// 须在 window-state 插件加载状态文件之前调用，避免把越界坐标交给插件还原。
#[cfg(windows)]
fn sanitize_saved_window_state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let path = dir.join(".window-state.json");
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(mut json) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    let Some(main) = json.get_mut("main").and_then(|v| v.as_object_mut()) else {
        return;
    };

    let get_i32 = |key: &str| -> Option<i32> {
        main.get(key).and_then(serde_json::Value::as_i64).map(|v| v as i32)
    };
    let (Some(width), Some(height), Some(x), Some(y)) =
        (get_i32("width"), get_i32("height"), get_i32("x"), get_i32("y"))
    else {
        return;
    };
    if width <= 0 || height <= 0 {
        return;
    }
    let prev_x = get_i32("prev_x").unwrap_or(x);
    let prev_y = get_i32("prev_y").unwrap_or(y);
    let maximized = main
        .get("maximized")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    // 与插件保持一致：最大化状态下还原的是最大化前的位置（prev_x / prev_y）
    let target_x = if maximized { prev_x } else { x };
    let target_y = if maximized { prev_y } else { y };
    let Some((new_x, new_y, new_w, new_h)) =
        win_bounds::clamp_to_nearest_work_area(target_x, target_y, width, height)
    else {
        return;
    };
    if new_w == width
        && new_h == height
        && new_x == x
        && new_y == y
        && new_x == prev_x
        && new_y == prev_y
    {
        return;
    }
    main.insert("width".into(), serde_json::Value::from(new_w));
    main.insert("height".into(), serde_json::Value::from(new_h));
    main.insert("x".into(), serde_json::Value::from(new_x));
    main.insert("y".into(), serde_json::Value::from(new_y));
    main.insert("prev_x".into(), serde_json::Value::from(new_x));
    main.insert("prev_y".into(), serde_json::Value::from(new_y));
    if let Ok(buf) = serde_json::to_vec_pretty(&json) {
        let _ = std::fs::write(&path, buf);
    }
}

#[cfg(not(windows))]
fn sanitize_saved_window_state<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}

/// 启动 Notos。
pub fn run() {
    let launch_args = commands::window::collect_launch_args();

    let builder = tauri::Builder::default()
        // 单实例插件必须最先注册：第二次启动时把新的 .md 文件转交给已运行的实例并聚焦窗口。
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let cwd = PathBuf::from(cwd);
            let paths = commands::window::parse_launch_args(&argv, &cwd);
            if let Some(state) = app.try_state::<AppState>() {
                for p in &paths {
                    commands::register_file_parent(app, &state, std::path::Path::new(p));
                }
            }
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.unminimize();
                let _ = window.set_focus();
                if !paths.is_empty() {
                    let _ = window.emit_to(MAIN_WINDOW, EVENT_OPEN_FILES, paths);
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // 必须先于 window-state 插件执行：在其读取 .window-state.json 之前把越界的位置/尺寸夹回显示器工作区
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("window-state-guard")
                .setup(|app, _api| {
                    sanitize_saved_window_state(app);
                    Ok(())
                })
                .build(),
        )
        .plugin(tauri_plugin_window_state::Builder::default().build())
        // 必须晚于 window-state 插件执行：插件还原（可能越界的）状态后，立刻修正窗口的还原矩形与当前位置
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("window-placement-guard")
                .on_window_ready(|window| {
                    #[cfg(windows)]
                    if let Ok(hwnd) = window.hwnd() {
                        win_bounds::fix_window_placement(hwnd.0 as isize);
                    }
                    #[cfg(not(windows))]
                    let _ = window;
                })
                .build(),
        )
        .setup(move |app| {
            let handle = app.handle().clone();
            let state = AppState::new(launch_args.clone(), handle.clone())
                .map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            for arg in &launch_args {
                commands::register_file_parent(&handle, &state, std::path::Path::new(arg));
            }
            app.manage(state);
            app.manage(ai::AiManager::new(handle.clone()));
            // 配置里声明的窗口此时已创建，统一打开系统圆角，并让页面能收到 Ctrl+Tab 等浏览器保留键
            for window in app.webview_windows().values() {
                commands::window::apply_round_corners(window);
                commands::window::disable_browser_accelerator_keys(window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::pick_open_file,
            commands::fs::pick_open_folder,
            commands::fs::pick_save_markdown,
            commands::fs::pick_export_html,
            commands::fs::read_markdown,
            commands::fs::write_markdown_atomic,
            commands::fs::watch_path,
            commands::fs::unwatch_path,
            commands::fs::read_binary_base64,
            commands::fs::reveal_in_explorer,
            commands::workspace::open_folder_tree,
            commands::workspace::create_entry,
            commands::workspace::rename_entry,
            commands::workspace::delete_to_trash,
            commands::template::list_templates,
            commands::template::read_template,
            commands::template::save_global_template,
            commands::template::delete_global_template,
            commands::template::open_templates_dir,
            commands::asset::save_pasted_image,
            commands::asset::resolve_asset_path,
            commands::asset::scan_workspace_assets,
            commands::asset::trash_workspace_assets,
            commands::asset::upload_image_bytes,
            commands::asset::upload_local_image,
            commands::asset::image_s3_has_keys,
            commands::asset::image_s3_set_keys,
            commands::asset::image_s3_delete_keys,
            commands::asset::test_image_uploader,
            commands::theme::list_system_fonts,
            commands::theme::list_custom_themes,
            commands::theme::read_custom_theme,
            commands::theme::save_custom_theme,
            commands::theme::pick_import_theme_css,
            commands::theme::delete_custom_theme,
            commands::theme::open_themes_dir,
            commands::theme::watch_themes_dir,
            commands::history::history_create_snapshot,
            commands::history::history_list_snapshots,
            commands::history::history_read_snapshot,
            commands::history::history_clear,
            commands::git::git_repo_info,
            commands::git::git_status,
            commands::git::git_file_head,
            commands::git::git_discard_file,
            commands::git::git_commit,
            commands::git::git_pull,
            commands::git::git_push,
            commands::window::get_launch_args,
            commands::window::set_window_effect,
            commands::window::open_new_window,
            commands::window::confirm_window_close,
            commands::export::export_html,
            commands::index::index_workspace,
            commands::index::index_status,
            commands::index::list_workspace_files,
            commands::index::search_workspace,
            commands::index::get_backlinks,
            commands::index::get_outlinks,
            commands::index::get_tags,
            commands::index::get_graph_data,
            commands::ai::ai_detect_clis,
            commands::ai::ai_permission_options,
            commands::ai::ai_list_models,
            commands::ai::ai_start_turn,
            commands::ai::ai_cancel_turn,
            commands::ai::ai_reply_permission,
            commands::ai::ai_reply_form,
            commands::ai::ai_opencode_state,
            commands::ai::ai_restart_opencode,
            commands::ai::ai_load_threads,
            commands::ai::ai_save_threads,
            commands::ai::ai_direct_has_key,
            commands::ai::ai_direct_set_key,
            commands::ai::ai_direct_delete_key,
            commands::ai::ai_direct_test,
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // 由对应窗口前端确认「未保存文档已处理」后再调用 confirm_window_close。
                api.prevent_close();
                let _ = window.emit_to(window.label(), EVENT_CLOSE_REQUESTED, ());
            }
            WindowEvent::Resized(_) => {
                commands::window::ensure_caption_buttons_hidden(window);
            }
            WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                if let Some(state) = window.try_state::<AppState>() {
                    commands::register_dropped_paths(window.app_handle(), &state, paths);
                }
            }
            _ => {}
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("无法启动 Notos");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(ai) = app_handle.try_state::<ai::AiManager>() {
                ai.shutdown();
            }
        }
    });
}
