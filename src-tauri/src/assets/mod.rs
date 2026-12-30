//! 图片落盘与图床抽象。
//!
//! v0.1 只提供本地落盘实现（`LocalImageUploader`）；
//! v0.4 可基于 `ImageUploader` trait 接入 PicGo / S3 / Cloudflare R2。

pub mod scanner;
pub mod uploader;

use std::path::{Path, PathBuf};

use serde::Serialize;

/// 默认的图片落盘模板（相对文档所在目录）。
pub const DEFAULT_TEMPLATE: &str = "./assets/{doc_slug}-{yyyyMMddHHmmss}.{ext}";

/// 允许的图片扩展名。
pub const ALLOWED_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "webp", "gif", "svg"];

/// 图片保存结果。
#[derive(Clone, Debug, Serialize)]
pub struct SavedImage {
    /// 相对文档所在目录的路径，使用 `/` 分隔并以 `./` 开头。
    pub rel_path: String,
    /// 绝对路径。
    pub abs_path: String,
}

/// 一次图片保存请求。
pub struct SaveImageRequest {
    /// 文档所在目录。
    pub doc_dir: PathBuf,
    /// 文档文件名（含扩展名）。
    pub doc_name: String,
    /// 图片二进制内容。
    pub data: Vec<u8>,
    /// 图片扩展名（不含点）。
    pub ext: String,
    /// 自定义落盘模板，`None` 时使用 `DEFAULT_TEMPLATE`。
    pub template: Option<String>,
}

/// 图片落盘抽象，便于 v0.4 挂载图床。
pub trait ImageUploader: Send + Sync {
    fn save(&self, request: &SaveImageRequest) -> Result<SavedImage, String>;
}

/// 本地落盘实现。
#[derive(Default)]
pub struct LocalImageUploader;

impl ImageUploader for LocalImageUploader {
    fn save(&self, request: &SaveImageRequest) -> Result<SavedImage, String> {
        save_image_locally(request)
    }
}

/// 规范化扩展名：小写并校验白名单。
pub fn normalize_ext(ext: &str) -> Result<String, String> {
    let normalized = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    if normalized.is_empty() {
        return Err("图片扩展名不能为空".to_string());
    }
    if !ALLOWED_EXTENSIONS.contains(&normalized.as_str()) {
        return Err(format!(
            "不支持的图片格式：{}（仅支持 png / jpg / jpeg / webp / gif / svg）",
            normalized
        ));
    }
    Ok(normalized)
}

/// 生成文档 slug：去掉扩展名，连续非法字符折叠为单个 `-`，若为空回退为 `image`。
pub fn slugify(doc_name: &str) -> String {
    let stem = Path::new(doc_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(doc_name);
    let mut out = String::with_capacity(stem.len());
    let mut prev_dash = false;
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c);
            prev_dash = c == '-';
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "image".to_string()
    } else {
        trimmed
    }
}

/// 渲染落盘模板中的占位符。
pub fn render_template(template: &str, slug: &str, ext: &str, timestamp: &str) -> String {
    template
        .replace("{doc_slug}", slug)
        .replace("{ext}", ext)
        .replace("{yyyyMMddHHmmss}", timestamp)
        .replace("{timestamp}", timestamp)
}

/// 把相对路径规范成 `./` 前缀 + `/` 分隔的形式。
pub fn to_rel_path(relative: &Path) -> String {
    let text = relative.to_string_lossy().replace('\\', "/");
    let trimmed = text.trim_start_matches("./").to_string();
    format!("./{}", trimmed)
}

/// 本地保存图片（纯逻辑实现，路径安全由调用方保证）。
pub fn save_image_locally(request: &SaveImageRequest) -> Result<SavedImage, String> {
    if request.data.is_empty() {
        return Err("图片内容为空".to_string());
    }
    let ext = normalize_ext(&request.ext)?;
    let template = request
        .template
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or(DEFAULT_TEMPLATE);

    let slug = slugify(&request.doc_name);
    let timestamp = chrono::Local::now().format("%Y%m%d%H%M%S%3f").to_string();
    let rendered = render_template(template, &slug, &ext, &timestamp);

    let relative = Path::new(&rendered);
    if relative.is_absolute() {
        return Err("图片模板必须是相对路径".to_string());
    }
    if relative
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("图片模板不能包含 .. 穿越".to_string());
    }

    // 模板若未带上扩展名，则补齐。
    let mut relative = relative.to_path_buf();
    let file_name = relative
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "图片模板无效".to_string())?
        .to_string();
    if !file_name.to_ascii_lowercase().ends_with(&format!(".{}", ext)) {
        relative.set_file_name(format!("{}.{}", file_name, ext));
    }

    // 若目标文件已存在（同毫秒并发或自定义模板无时间戳），自动追加自增序号避免覆盖。
    let abs_path = unique_target_path(&request.doc_dir, &mut relative, &ext);
    if let Some(parent) = abs_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建图片目录：{}", e))?;
    }
    std::fs::write(&abs_path, &request.data).map_err(|e| format!("无法保存图片：{}", e))?;

    Ok(SavedImage {
        rel_path: to_rel_path(&relative),
        abs_path: abs_path.to_string_lossy().to_string(),
    })
}

fn unique_target_path(doc_dir: &Path, relative: &mut PathBuf, ext: &str) -> PathBuf {
    let initial = doc_dir.join(&*relative);
    if !initial.exists() {
        return initial;
    }
    let stem = relative
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image")
        .to_string();
    for seq in 1..10_000 {
        relative.set_file_name(format!("{}-{}.{}", stem, seq, ext));
        let candidate = doc_dir.join(&*relative);
        if !candidate.exists() {
            return candidate;
        }
    }
    initial
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_rules() {
        assert_eq!(slugify("My  Note!.md"), "My-Note");
        assert_eq!(slugify("a_b-c.markdown"), "a_b-c");
        assert_eq!(slugify("中文.md"), "image");
    }

    #[test]
    fn avoids_overwrite_on_duplicate_target() {
        let dir = crate::commands::test_temp_dir("asset-dup");
        let req1 = SaveImageRequest {
            doc_dir: dir.clone(),
            doc_name: "note.md".to_string(),
            data: vec![1, 2],
            ext: "png".to_string(),
            template: Some("./assets/fixed.png".to_string()),
        };
        let req2 = SaveImageRequest {
            doc_dir: dir.clone(),
            doc_name: "note.md".to_string(),
            data: vec![3, 4],
            ext: "png".to_string(),
            template: Some("./assets/fixed.png".to_string()),
        };
        let first = LocalImageUploader.save(&req1).unwrap();
        let second = LocalImageUploader.save(&req2).unwrap();
        assert_ne!(first.rel_path, second.rel_path);
        assert_eq!(std::fs::read(&first.abs_path).unwrap(), vec![1, 2]);
        assert_eq!(std::fs::read(&second.abs_path).unwrap(), vec![3, 4]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn template_rendering() {
        let rendered = render_template(DEFAULT_TEMPLATE, "doc", "png", "20260101120000");
        assert_eq!(rendered, "./assets/doc-20260101120000.png");
    }

    #[test]
    fn extension_allowlist() {
        assert!(normalize_ext("PNG").is_ok());
        assert!(normalize_ext(".webp").is_ok());
        assert!(normalize_ext("svg").is_ok());
        assert!(normalize_ext(".SVG").is_ok());
        assert!(normalize_ext("exe").is_err());
        assert!(normalize_ext("").is_err());
    }

    #[test]
    fn saves_with_template_and_creates_dirs() {
        let dir = crate::commands::test_temp_dir("asset");
        let request = SaveImageRequest {
            doc_dir: dir.clone(),
            doc_name: "My Note.md".to_string(),
            data: vec![1, 2, 3],
            ext: "PNG".to_string(),
            template: Some("./assets/{doc_slug}-{yyyyMMddHHmmss}.{ext}".to_string()),
        };
        let saved = LocalImageUploader.save(&request).unwrap();
        assert!(saved.rel_path.starts_with("./assets/My-Note-"));
        assert!(saved.rel_path.ends_with(".png"));
        assert!(saved.rel_path.contains('/'));
        assert!(Path::new(&saved.abs_path).exists());
        assert_eq!(std::fs::read(&saved.abs_path).unwrap(), vec![1, 2, 3]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_empty_data_and_bad_template() {
        let dir = crate::commands::test_temp_dir("asset");

        let request = SaveImageRequest {
            doc_dir: dir.clone(),
            doc_name: "a.md".to_string(),
            data: vec![],
            ext: "png".to_string(),
            template: None,
        };
        assert!(LocalImageUploader.save(&request).is_err());

        let request = SaveImageRequest {
            doc_dir: dir.clone(),
            doc_name: "a.md".to_string(),
            data: vec![1],
            ext: "png".to_string(),
            template: Some("../escape/{ext}".to_string()),
        };
        assert!(LocalImageUploader.save(&request).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
