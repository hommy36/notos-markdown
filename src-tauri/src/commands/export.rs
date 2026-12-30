//! 导出命令（v0.1：独立 HTML）。

use tauri::State;

use super::{resolve_target, AppState};
use crate::commands::fs::atomic_write;

/// 原子写出 HTML 文件。
#[tauri::command]
pub fn export_html(state: State<'_, AppState>, path: String, html: String) -> Result<(), String> {
    let roots = state.roots();
    let canonical = resolve_target(&path, &roots)?;
    atomic_write(&canonical, html.as_bytes()).map_err(|e| format!("导出失败：{}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::commands::fs::atomic_write;
    use std::path::PathBuf;

    #[test]
    fn html_export_writes_atomically() {
        let dir = crate::commands::test_temp_dir("export");
        let target: PathBuf = dir.join("out.html");

        atomic_write(&target, b"<h1>Notos</h1>").unwrap();
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "<h1>Notos</h1>"
        );

        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".notos-tmp-"))
            .collect();
        assert!(leftovers.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
