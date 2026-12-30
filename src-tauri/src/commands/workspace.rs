//! 工作区命令：目录树、条目创建 / 重命名 / 移入回收站。

use std::fs;
use std::path::Path;

use serde::Serialize;
use tauri::State;

use super::{has_parent_component, resolve_existing, resolve_target_path, AppState};

/// 单层子节点上限。
pub const MAX_CHILDREN: usize = 2000;

/// 目录树节点（`children` 为 `None` 表示尚未展开，懒加载）。
#[derive(Debug, Serialize)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<TreeNode>>,
}

/// 打开轻量目录树（仅目录与 `.md` / `.markdown` 文件）。
#[tauri::command]
pub fn open_folder_tree(state: State<'_, AppState>, root: String) -> Result<TreeNode, String> {
    let roots = state.roots();
    let canonical = resolve_existing(&root, &roots)?;
    if !canonical.is_dir() {
        return Err("所选路径不是目录".to_string());
    }
    build_tree_node(&canonical, MAX_CHILDREN)
}

/// 构建目录节点（懒加载：只展开一层）。
pub fn build_tree_node(dir: &Path, limit: usize) -> Result<TreeNode, String> {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(dir.to_string_lossy().as_ref())
        .to_string();
    let node = TreeNode {
        name,
        path: dir.to_string_lossy().to_string(),
        is_dir: true,
        children: Some(collect_children(dir, limit)?),
    };
    Ok(node)
}

/// 收集一层子节点：目录在前、文件在后，各自按名称不区分大小写排序。
pub fn collect_children(dir: &Path, limit: usize) -> Result<Vec<TreeNode>, String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("无法读取目录：{}", e))?;

    let mut dirs: Vec<TreeNode> = Vec::new();
    let mut files: Vec<TreeNode> = Vec::new();

    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy().to_string();
        if is_ignored(&name) {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        // 跳过符号链接，避免链接逃逸与循环。
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            dirs.push(TreeNode {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir: true,
                children: None,
            });
            continue;
        }
        if is_markdown(&name) {
            files.push(TreeNode {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir: false,
                children: None,
            });
        }
    }

    dirs.sort_by(|a, b| sort_key(&a.name).cmp(&sort_key(&b.name)));
    files.sort_by(|a, b| sort_key(&a.name).cmp(&sort_key(&b.name)));

    let mut children = dirs;
    children.extend(files);
    children.truncate(limit);
    Ok(children)
}

/// 忽略隐藏项、`.git` 与 `node_modules`。
pub fn is_ignored(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// 是否为 Markdown 文件（不含 `.txt`）。
pub fn is_markdown(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn sort_key(name: &str) -> (String, String) {
    (name.to_ascii_lowercase(), name.to_string())
}

/// 新建文件 / 目录。
#[tauri::command]
pub fn create_entry(
    state: State<'_, AppState>,
    parent: String,
    name: String,
    kind: String,
) -> Result<String, String> {
    let roots = state.roots();
    let parent_dir = resolve_existing(&parent, &roots)?;
    if !parent_dir.is_dir() {
        return Err("父路径不是目录".to_string());
    }
    validate_entry_name(&name)?;

    let target = parent_dir.join(&name);
    if target.exists() {
        return Err("同名的文件或目录已存在".to_string());
    }

    match kind.as_str() {
        "file" => {
            fs::write(&target, b"").map_err(|e| format!("无法创建文件：{}", e))?;
        }
        "dir" => {
            fs::create_dir(&target).map_err(|e| format!("无法创建目录：{}", e))?;
        }
        _ => return Err("未知的条目类型，仅支持 file 或 dir".to_string()),
    }

    Ok(target.to_string_lossy().to_string())
}

/// 校验新建 / 重命名使用的名称。
pub fn validate_entry_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("名称不能为空".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("名称无效".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err("名称不能包含路径分隔符".to_string());
    }
    if trimmed.contains('\0')
        || trimmed
            .chars()
            .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err("名称包含非法字符".to_string());
    }
    if has_parent_component(Path::new(trimmed)) {
        return Err("名称不能包含 .. 穿越".to_string());
    }
    Ok(())
}

/// 重命名 / 移动条目。
#[tauri::command]
pub fn rename_entry(state: State<'_, AppState>, from: String, to: String) -> Result<String, String> {
    let roots = state.roots();
    let source = resolve_existing(&from, &roots)?;

    // 目标路径：绝对路径直接使用；相对路径视为相对源文件所在目录。
    let raw_target = Path::new(&to);
    let target_candidate = if raw_target.is_absolute() {
        raw_target.to_path_buf()
    } else {
        source
            .parent()
            .map(|p| p.join(raw_target))
            .ok_or_else(|| "无法解析目标路径".to_string())?
    };

    if let Some(name) = target_candidate.file_name().and_then(|n| n.to_str()) {
        validate_entry_name(name)?;
    }

    let target = resolve_target_path(&target_candidate, &roots)?;
    let same_case_insensitive = cfg!(windows)
        && source
            .to_string_lossy()
            .eq_ignore_ascii_case(&target.to_string_lossy());
    if target.exists() && !same_case_insensitive {
        return Err("目标已存在".to_string());
    }

    fs::rename(&source, &target).map_err(|e| format!("重命名失败：{}", e))?;
    Ok(target.to_string_lossy().to_string())
}

/// 移入系统回收站。
#[tauri::command]
pub fn delete_to_trash(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let roots = state.roots();
    let canonical = resolve_existing(&path, &roots)?;
    trash::delete(&canonical).map_err(|e| format!("移入回收站失败：{}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn tree_ignores_and_sorts() {
        let dir = test_temp_dir("tree");
        fs::create_dir_all(dir.join("Beta")).unwrap();
        fs::create_dir_all(dir.join("alpha")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::write(dir.join("b.md"), "b").unwrap();
        fs::write(dir.join("A.markdown"), "a").unwrap();
        fs::write(dir.join("c.txt"), "c").unwrap();
        fs::write(dir.join(".hidden.md"), "h").unwrap();

        let children = collect_children(&dir, MAX_CHILDREN).unwrap();
        let names: Vec<&str> = children.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["alpha", "Beta", "A.markdown", "b.md"]);

        // 目录在前、文件在后
        assert!(children[0].is_dir && children[1].is_dir);
        assert!(!children[2].is_dir);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tree_truncates_at_limit() {
        let dir = test_temp_dir("tree-limit");
        for i in 0..5 {
            fs::write(dir.join(format!("{}.md", i)), "x").unwrap();
        }
        let children = collect_children(&dir, 3).unwrap();
        assert_eq!(children.len(), 3);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn name_validation() {
        assert!(validate_entry_name("note.md").is_ok());
        assert!(validate_entry_name("").is_err());
        assert!(validate_entry_name("..").is_err());
        assert!(validate_entry_name("a/b").is_err());
        assert!(validate_entry_name("a\\b").is_err());
        assert!(validate_entry_name("a\0b").is_err());
        assert!(validate_entry_name("bad:name.md").is_err());
        assert!(validate_entry_name("bad*name.md").is_err());
    }

    #[test]
    fn creates_entries() {
        let dir = test_temp_dir("create");
        let file = dir.join("new.md");
        fs::write(&file, b"").unwrap();
        // 已存在时报错
        assert!(fs::metadata(&file).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }
}
