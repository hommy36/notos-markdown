//! 图片相关命令：粘贴图片落盘、Markdown 内图片路径解析。

use std::path::{Path, PathBuf};

use base64::Engine;
use tauri::State;

use super::{
    is_within, resolve_existing, resolve_existing_within_roots, resolve_target_path, AppState,
};
use crate::assets::{
    scanner::{
        self, TrashAssetFailure, TrashAssetsResult, WorkspaceAssetsReport,
    },
    uploader::{
        self, ImageUploadTestResult, PicGoConfig, S3Config,
    },
    ImageUploader, LocalImageUploader, SaveImageRequest, SavedImage,
};

/// 将文档中图片的 `src` 解析为绝对路径；`http(s)` / `data:` 原样返回。
#[tauri::command]
pub fn resolve_asset_path(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    doc_path: String,
    src: String,
) -> Result<String, String> {
    let trimmed = src.trim();
    if trimmed.is_empty() {
        return Err("图片路径不能为空".to_string());
    }
    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
    {
        return Ok(trimmed.to_string());
    }

    let roots = state.roots();
    let doc = resolve_target_path(Path::new(&doc_path), &roots)?;
    let doc_dir = doc_dir_of(&doc)?;

    let candidate = {
        let raw = Path::new(trimmed);
        if raw.is_absolute() {
            raw.to_path_buf()
        } else {
            doc_dir.join(raw)
        }
    };

    let canonical = resolve_existing_within_roots(&candidate, &roots)?;
    // 通过安全校验的文件才允许 WebView 用 asset 协议读取。
    super::grant_asset_file(&app, &canonical);
    Ok(canonical.to_string_lossy().to_string())
}

/// 保存粘贴 / 拖入的图片到文档所在目录下的 `./assets`。
#[tauri::command]
pub fn save_pasted_image(
    state: State<'_, AppState>,
    doc_path: String,
    base64: String,
    ext: String,
    template: Option<String>,
) -> Result<SavedImage, String> {
    let roots = state.roots();
    let doc = resolve_target_path(Path::new(&doc_path), &roots)?;
    let doc_dir = doc_dir_of(&doc)?;

    // 允许根可能是"文档所在目录"，也可能是"文档本身"（此时其所在目录同样可用）。
    let doc_allowed = roots
        .iter()
        .any(|root| is_within(root, &doc_dir) || is_within(root, &doc));
    if !doc_allowed {
        return Err(super::ERR_OUT_OF_SCOPE.to_string());
    }

    let data = decode_base64(&base64)?;
    let doc_name = doc
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document")
        .to_string();

    let request = SaveImageRequest {
        doc_dir,
        doc_name,
        data,
        ext,
        template,
    };
    LocalImageUploader.save(&request)
}

/// 解码标准 base64（兼容带 `data:...;base64,` 前缀的写法）。
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let payload = match input.find(";base64,") {
        Some(index) => &input[index + ";base64,".len()..],
        None => input,
    };
    let payload = payload.trim();
    if payload.is_empty() {
        return Err("图片内容为空".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|_| "图片数据不是有效的 base64".to_string())?;
    if bytes.is_empty() {
        return Err("图片内容为空".to_string());
    }
    Ok(bytes)
}

/// 供测试与其它模块复用：得到文档所在目录。
pub fn doc_dir_of(doc: &Path) -> Result<PathBuf, String> {
    doc.parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "无法解析文档所在目录".to_string())
}

/* ---------- B1：工作区图片资产扫描与回收站清理 ---------- */

#[tauri::command]
pub async fn scan_workspace_assets(
    state: State<'_, AppState>,
    root: String,
) -> Result<WorkspaceAssetsReport, String> {
    let roots = state.roots();
    let canon = resolve_existing(root.trim(), &roots)?;
    tauri::async_runtime::spawn_blocking(move || scanner::scan_directory(&canon))
        .await
        .map_err(|e| format!("扫描图片资产失败：{e}"))?
}

#[tauri::command]
pub fn trash_workspace_assets(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<TrashAssetsResult, String> {
    let roots = state.roots();
    let mut trashed = Vec::new();
    let mut failed = Vec::new();
    for raw in paths {
        let safe = match resolve_existing(raw.trim(), &roots) {
            Ok(p) => p,
            Err(err) => {
                failed.push(TrashAssetFailure { path: raw, error: err });
                continue;
            }
        };
        if !scanner::is_scannable_image(&safe) {
            failed.push(TrashAssetFailure {
                path: raw,
                error: "仅允许移入图片文件".into(),
            });
            continue;
        }
        match trash::delete(&safe) {
            Ok(()) => trashed.push(safe.to_string_lossy().to_string()),
            Err(e) => failed.push(TrashAssetFailure {
                path: raw,
                error: format!("移入回收站失败：{e}"),
            }),
        }
    }
    Ok(TrashAssetsResult { trashed, failed })
}

/* ---------- B2：图床上传（PicGo / S3 / R2） ---------- */

async fn upload_bytes_dispatch(
    uploader_kind: &str,
    doc_name: &str,
    bytes: &[u8],
    ext: &str,
    picgo: Option<PicGoConfig>,
    s3: Option<S3Config>,
) -> Result<String, String> {
    match uploader_kind.trim() {
        "picgo" => {
            let cfg = picgo.ok_or_else(|| "缺少 PicGo 配置".to_string())?;
            uploader::upload_via_picgo(&cfg, bytes, ext).await
        }
        "s3" => {
            let cfg = s3.ok_or_else(|| "缺少 S3 / R2 配置".to_string())?;
            uploader::upload_via_s3(&cfg, doc_name, bytes, ext).await
        }
        _ => Err("未启用远程图床上传器".into()),
    }
}

#[tauri::command]
pub async fn upload_image_bytes(
    doc_path: String,
    base64: String,
    ext: String,
    uploader_kind: String,
    picgo: Option<PicGoConfig>,
    s3: Option<S3Config>,
) -> Result<String, String> {
    let bytes = decode_base64(&base64)?;
    let doc_name = Path::new(&doc_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image");
    upload_bytes_dispatch(&uploader_kind, doc_name, &bytes, &ext, picgo, s3).await
}

#[tauri::command]
pub async fn upload_local_image(
    state: State<'_, AppState>,
    doc_path: String,
    src: String,
    uploader_kind: String,
    picgo: Option<PicGoConfig>,
    s3: Option<S3Config>,
) -> Result<String, String> {
    let roots = state.roots();
    let doc = resolve_target_path(Path::new(&doc_path), &roots)?;
    let doc_dir = doc_dir_of(&doc)?;
    let candidate = {
        let p = Path::new(src.trim());
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            doc_dir.join(p)
        }
    };
    let abs = resolve_existing_within_roots(&candidate, &roots)?;
    let ext = abs
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png")
        .to_string();
    let bytes = std::fs::read(&abs).map_err(|e| format!("读取本地图片失败：{e}"))?;
    let doc_name = doc
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image");
    upload_bytes_dispatch(&uploader_kind, doc_name, &bytes, &ext, picgo, s3).await
}

#[tauri::command]
pub fn image_s3_has_keys() -> Result<bool, String> {
    uploader::s3_has_keys()
}

#[tauri::command]
pub fn image_s3_set_keys(access_key: String, secret_key: String) -> Result<(), String> {
    uploader::s3_set_keys(&access_key, &secret_key)
}

#[tauri::command]
pub fn image_s3_delete_keys() -> Result<(), String> {
    uploader::s3_delete_keys()
}

#[tauri::command]
pub async fn test_image_uploader(
    uploader_kind: String,
    picgo: Option<PicGoConfig>,
    s3: Option<S3Config>,
) -> Result<ImageUploadTestResult, String> {
    match uploader_kind.trim() {
        "picgo" => {
            let cfg = picgo.ok_or_else(|| "缺少 PicGo 配置".to_string())?;
            uploader::test_picgo(&cfg).await
        }
        "s3" => {
            let cfg = s3.ok_or_else(|| "缺少 S3 / R2 配置".to_string())?;
            uploader::test_s3(&cfg).await
        }
        _ => Err("请选择 PicGo 或 S3 / R2 后再测试".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;


    #[test]
    fn decodes_plain_and_data_url_base64() {
        assert_eq!(decode_base64("YWJj").unwrap(), b"abc");
        assert_eq!(decode_base64("data:image/png;base64,YWJj").unwrap(), b"abc");
        assert!(decode_base64("").is_err());
        assert!(decode_base64("!!!not-base64!!!").is_err());
    }

    #[test]
    fn resolves_relative_asset_path_against_doc_dir() {
        let dir = test_temp_dir("resolve");
        let doc = dir.join("note.md");
        std::fs::write(&doc, b"# hi").unwrap();
        let img = dir.join("assets");
        std::fs::create_dir_all(&img).unwrap();
        let image = img.join("a.png");
        std::fs::write(&image, b"x").unwrap();

        let roots: Vec<PathBuf> = vec![dir.clone()];

        let candidate = doc_dir_of(&doc).unwrap().join("./assets/a.png");
        let resolved = resolve_existing_within_roots(&candidate, &roots).unwrap();
        assert_eq!(resolved, image);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_parent_relative_asset_within_workspace() {
        let workspace = test_temp_dir("resolve-parent-ok");
        let sub = workspace.join("sub");
        let assets = workspace.join("assets");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::create_dir_all(&assets).unwrap();
        let doc = sub.join("note.md");
        std::fs::write(&doc, b"# hi").unwrap();
        let image = assets.join("a.png");
        std::fs::write(&image, b"png").unwrap();

        let roots: Vec<PathBuf> = vec![workspace.clone()];
        let candidate = doc_dir_of(&doc).unwrap().join("../assets/a.png");
        let resolved = resolve_existing_within_roots(&candidate, &roots).unwrap();
        assert_eq!(resolved, image);

        let _ = std::fs::remove_dir_all(&workspace);
    }

    #[test]
    fn rejects_parent_relative_asset_escaping_workspace() {
        let outer = test_temp_dir("resolve-parent-escape");
        let workspace = outer.join("workspace");
        let sub = workspace.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        let doc = sub.join("note.md");
        std::fs::write(&doc, b"# hi").unwrap();
        let outside = outer.join("outside.png");
        std::fs::write(&outside, b"secret").unwrap();

        let roots: Vec<PathBuf> = vec![workspace.clone()];
        let candidate = doc_dir_of(&doc).unwrap().join("../../outside.png");
        let err = resolve_existing_within_roots(&candidate, &roots).unwrap_err();
        assert_eq!(err, crate::commands::ERR_OUT_OF_SCOPE);

        let _ = std::fs::remove_dir_all(&outer);
    }
}
