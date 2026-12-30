//! 工作区图片资产扫描器：识别全部图片、孤立未引用图片与失效引用（含行号）。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use regex::Regex;
use serde::Serialize;

use crate::commands::{canonicalize_existing, is_within, mtime_ms};

/// 扫描识别的图片扩展名（小写）。
pub const SCANNABLE_IMAGE_EXTS: [&str; 8] = ["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp"];

#[derive(Clone, Debug, Serialize)]
pub struct WorkspaceAsset {
    pub abs_path: String,
    pub rel_path: String,
    pub name: String,
    pub size: u64,
    pub mtime_ms: i64,
    pub ref_count: usize,
    pub referenced_by: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BrokenAssetRef {
    pub doc_path: String,
    pub doc_rel_path: String,
    pub raw_src: String,
    pub line: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct WorkspaceAssetsReport {
    pub root: String,
    pub assets: Vec<WorkspaceAsset>,
    pub broken_refs: Vec<BrokenAssetRef>,
    pub total_size: u64,
    pub orphan_count: usize,
    pub orphan_size: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct TrashAssetFailure {
    pub path: String,
    pub error: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct TrashAssetsResult {
    pub trashed: Vec<String>,
    pub failed: Vec<TrashAssetFailure>,
}

pub fn is_scannable_image(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|s| s.to_str())
            .map(|ext| SCANNABLE_IMAGE_EXTS.contains(&ext.to_ascii_lowercase().as_str()))
            .unwrap_or(false)
}

fn is_markdown_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|s| s.to_str())
            .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown"))
            .unwrap_or(false)
}

fn should_skip_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist")
}

fn rel_display(root: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(root).unwrap_or(path);
    rel.to_string_lossy().replace('\\', "/")
}

fn is_remote_or_data(src: &str) -> bool {
    let lower = src.trim().to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("asset:")
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 清理 Markdown 图片目标：剥离 `<...>`、可选 `"title"`、`#anchor` / `?query` 与 URL 编码。
fn clean_image_target(raw: &str) -> String {
    let mut s = raw.trim();
    if s.starts_with('<') {
        if let Some(end) = s.find('>') {
            s = &s[1..end];
        }
    } else if let Some(idx) = s.find(|c: char| c.is_whitespace()) {
        s = &s[..idx];
    }
    if let Some(idx) = s.find(['#', '?']) {
        s = &s[..idx];
    }
    percent_decode(s.trim())
}

/// 剥离单行中的行内代码段（避免把 `` `![x](y.png)` `` 误判为图片引用）。
fn strip_inline_code(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - start;
            let rest = &line[i..];
            let needle = "`".repeat(tick_len);
            if let Some(close) = rest.find(&needle) {
                i += close + tick_len;
                continue;
            }
            out.push_str(&line[start..i]);
        } else {
            let ch = line[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// 提取 Markdown 正文中的全部相对图片引用 `(raw_src, 1-based line)`。
pub fn extract_image_refs(markdown: &str) -> Vec<(String, usize)> {
    let md_img_re = Regex::new(r#"!\[[^\]]*\]\((<[^>]+>|[^)\s]+(?:\s+"[^"]*")?)\)"#).unwrap();
    let html_img_re = Regex::new(r#"(?i)<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))"#).unwrap();

    let mut refs = Vec::new();
    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;

    for (idx, line) in markdown.lines().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap();
            let count = trimmed.chars().take_while(|c| *c == ch).count();
            if !in_fence {
                in_fence = true;
                fence_char = ch;
                fence_len = count;
                continue;
            } else if ch == fence_char && count >= fence_len && trimmed[count..].trim().is_empty() {
                in_fence = false;
                continue;
            }
        }
        if in_fence {
            continue;
        }
        let cleaned_line = strip_inline_code(line);
        let line_no = idx + 1;
        for cap in md_img_re.captures_iter(&cleaned_line) {
            if let Some(m) = cap.get(1) {
                let target = clean_image_target(m.as_str());
                if !target.is_empty() && !is_remote_or_data(&target) {
                    refs.push((target, line_no));
                }
            }
        }
        for cap in html_img_re.captures_iter(&cleaned_line) {
            let raw = cap
                .get(1)
                .or_else(|| cap.get(2))
                .or_else(|| cap.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");
            let target = clean_image_target(raw);
            if !target.is_empty() && !is_remote_or_data(&target) {
                refs.push((target, line_no));
            }
        }
    }
    refs
}

fn collect_files(dir: &Path, images: &mut Vec<PathBuf>, docs: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !should_skip_dir(&name) {
                collect_files(&path, images, docs);
            }
        } else if is_scannable_image(&path) {
            images.push(path);
        } else if is_markdown_file(&path) {
            docs.push(path);
        }
    }
}

fn lookup_key(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

/// 扫描整个工作区目录，产出图片清单、孤立统计与失效引用列表。
pub fn scan_directory(root: &Path) -> Result<WorkspaceAssetsReport, String> {
    let canon_root = canonicalize_existing(root)?;
    if !canon_root.is_dir() {
        return Err("扫描目标不是目录".into());
    }

    let mut image_paths = Vec::new();
    let mut doc_paths = Vec::new();
    collect_files(&canon_root, &mut image_paths, &mut doc_paths);

    let mut asset_map: HashMap<String, WorkspaceAsset> = HashMap::new();
    for img in image_paths {
        let Ok(canon) = canonicalize_existing(&img) else {
            continue;
        };
        let Ok(meta) = std::fs::metadata(&canon) else {
            continue;
        };
        let key = lookup_key(&canon);
        let rel_path = rel_display(&canon_root, &canon);
        let name = canon
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        asset_map.insert(
            key,
            WorkspaceAsset {
                abs_path: canon.to_string_lossy().to_string(),
                rel_path,
                name,
                size: meta.len(),
                mtime_ms: mtime_ms(&meta),
                ref_count: 0,
                referenced_by: Vec::new(),
            },
        );
    }

    let mut ref_doc_sets: HashMap<String, HashSet<String>> = HashMap::new();
    let mut broken_refs = Vec::new();

    for doc in doc_paths {
        let Ok(canon_doc) = canonicalize_existing(&doc) else {
            continue;
        };
        let Ok(content) = std::fs::read_to_string(&canon_doc) else {
            continue;
        };
        let Some(doc_dir) = canon_doc.parent() else {
            continue;
        };
        let doc_rel = rel_display(&canon_root, &canon_doc);
        let doc_abs = canon_doc.to_string_lossy().to_string();

        for (raw_src, line) in extract_image_refs(&content) {
            let candidate = {
                let p = Path::new(&raw_src);
                if p.is_absolute() {
                    p.to_path_buf()
                } else {
                    doc_dir.join(p)
                }
            };
            if let Ok(resolved) = canonicalize_existing(&candidate) {
                if is_within(&canon_root, &resolved) {
                    let key = lookup_key(&resolved);
                    if let Some(asset) = asset_map.get_mut(&key) {
                        asset.ref_count += 1;
                        ref_doc_sets.entry(key).or_default().insert(doc_rel.clone());
                        continue;
                    }
                    // 引用指向了工作区内存在的文件（例如被跳过目录或非图片）则不算失效
                    if resolved.exists() {
                        continue;
                    }
                }
            }
            broken_refs.push(BrokenAssetRef {
                doc_path: doc_abs.clone(),
                doc_rel_path: doc_rel.clone(),
                raw_src,
                line,
            });
        }
    }

    let mut total_size = 0u64;
    let mut orphan_count = 0usize;
    let mut orphan_size = 0u64;
    let mut assets: Vec<WorkspaceAsset> = asset_map
        .into_iter()
        .map(|(key, mut asset)| {
            if let Some(docs) = ref_doc_sets.remove(&key) {
                let mut list: Vec<String> = docs.into_iter().collect();
                list.sort();
                asset.referenced_by = list;
            }
            total_size += asset.size;
            if asset.ref_count == 0 {
                orphan_count += 1;
                orphan_size += asset.size;
            }
            asset
        })
        .collect();

    // 孤立图片优先，其次按修改时间倒序
    assets.sort_by(|a, b| {
        let ao = a.ref_count == 0;
        let bo = b.ref_count == 0;
        bo.cmp(&ao)
            .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });
    broken_refs.sort_by(|a, b| a.doc_rel_path.cmp(&b.doc_rel_path).then_with(|| a.line.cmp(&b.line)));

    Ok(WorkspaceAssetsReport {
        root: canon_root.to_string_lossy().to_string(),
        assets,
        broken_refs,
        total_size,
        orphan_count,
        orphan_size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn scans_refs_orphans_broken_and_skips_code() {
        let dir = test_temp_dir("asset-scan");
        let assets = dir.join("assets");
        let sub = dir.join("sub");
        std::fs::create_dir_all(&assets).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(assets.join("used.png"), b"1234").unwrap();
        std::fs::write(assets.join("html.jpg"), b"12").unwrap();
        std::fs::write(assets.join("orphan.webp"), b"123456").unwrap();

        let doc = [
            "# Test",
            "![ok](./assets/used.png)",
            "![space](<./assets/used.png>)",
            "```md",
            "![ignored](./assets/missing-in-code.png)",
            "```",
            "inline `![ignored2](./assets/orphan.webp)`",
            r#"<img src="./assets/html.jpg" alt="x" />"#,
            "![remote](https://example.com/a.png)",
            "![broken](./assets/gone.png)",
        ]
        .join("\n");
        std::fs::write(dir.join("index.md"), doc).unwrap();
        std::fs::write(sub.join("nested.md"), "![rel](../assets/used.png)\n").unwrap();

        let report = scan_directory(&dir).unwrap();
        assert_eq!(report.assets.len(), 3);
        assert_eq!(report.orphan_count, 1);
        assert_eq!(report.orphan_size, 6);
        assert_eq!(report.assets[0].name, "orphan.webp");

        let used = report.assets.iter().find(|a| a.name == "used.png").unwrap();
        assert_eq!(used.ref_count, 3);
        assert_eq!(used.referenced_by, vec!["index.md", "sub/nested.md"]);

        assert_eq!(report.broken_refs.len(), 1);
        assert_eq!(report.broken_refs[0].raw_src, "./assets/gone.png");
        assert_eq!(report.broken_refs[0].line, 10);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
