//! 图床上传适配器：PicGo Server 与 S3 / Cloudflare R2（纯 Rust AWS SigV4）。
//! S3 / R2 密钥仅存入系统凭据管理器（Windows Credential Manager），不落盘明文。

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::assets::{normalize_ext, slugify};

#[cfg(windows)]
const KEYRING_SERVICE: &str = "com.notos.markdown";
#[cfg(windows)]
const S3_ACCESS_USER: &str = "image-s3-access-key";
#[cfg(windows)]
const S3_SECRET_USER: &str = "image-s3-secret-key";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PicGoConfig {
    pub endpoint: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct S3Config {
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    #[serde(default)]
    pub path_prefix: String,
    #[serde(default)]
    pub public_base_url: String,
    #[serde(default = "default_true")]
    pub force_path_style: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageUploadTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
}

/* ---------- RFC 2104 HMAC-SHA256 & AWS SigV4 ---------- */

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex_lower(&sha256_bytes(data))
}

pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut k_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = sha256_bytes(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_digest);
    let outer_digest = outer.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer_digest);
    out
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(s, "{b:02x}");
    }
    s
}

/// AWS SigV4 URI 路径编码（保留 `/` 与未保留字符）。
fn uri_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for b in path.bytes() {
        let unreserved = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/');
        if unreserved {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

pub fn build_s3_urls(config: &S3Config, object_key: &str) -> Result<(String, String, String, String), String> {
    let endpoint = config.endpoint.trim().trim_end_matches('/');
    if endpoint.is_empty() {
        return Err("S3 Endpoint 不能为空".into());
    }
    let bucket = config.bucket.trim();
    if bucket.is_empty() {
        return Err("S3 Bucket 不能为空".into());
    }
    let (scheme, rest) = if let Some(r) = endpoint.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = endpoint.strip_prefix("http://") {
        ("http", r)
    } else {
        return Err("S3 Endpoint 必须以 http:// 或 https:// 开头".into());
    };
    let authority = rest.split('/').next().unwrap_or(rest).trim();
    if authority.is_empty() {
        return Err("S3 Endpoint 主机无效".into());
    }
    let key = object_key.trim_start_matches('/');
    let encoded_key = uri_encode_path(key);
    let (host, canonical_uri, request_url) = if config.force_path_style {
        let uri = if key.is_empty() {
            format!("/{bucket}")
        } else {
            format!("/{bucket}/{encoded_key}")
        };
        (
            authority.to_string(),
            uri.clone(),
            format!("{scheme}://{authority}{uri}"),
        )
    } else {
        let vhost = format!("{bucket}.{authority}");
        let uri = if key.is_empty() {
            "/".to_string()
        } else {
            format!("/{encoded_key}")
        };
        (
            vhost.clone(),
            uri.clone(),
            format!("{scheme}://{vhost}{uri}"),
        )
    };
    let public_base = config.public_base_url.trim().trim_end_matches('/');
    let public_url = if !public_base.is_empty() {
        format!("{public_base}/{encoded_key}")
    } else {
        request_url.clone()
    };
    Ok((host, canonical_uri, request_url, public_url))
}

pub fn generate_object_key(prefix: &str, doc_name: &str, ext: &str) -> String {
    let clean_prefix = prefix.trim().trim_matches('/');
    let slug = slugify(doc_name);
    let ts = chrono::Local::now().format("%Y%m%d%H%M%S%3f").to_string();
    if clean_prefix.is_empty() {
        format!("{slug}-{ts}.{ext}")
    } else {
        format!("{clean_prefix}/{slug}-{ts}.{ext}")
    }
}

pub fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

/// 计算 AWS SigV4 Authorization 头（返回 `(amz_date, payload_hash, authorization)`）。
#[allow(clippy::too_many_arguments)]
pub fn sign_s3_request(
    method: &str,
    host: &str,
    canonical_uri: &str,
    canonical_query: &str,
    region: &str,
    access_key: &str,
    secret_key: &str,
    payload: &[u8],
    content_type: Option<&str>,
    now_utc: chrono::DateTime<chrono::Utc>,
) -> (String, String, String) {
    let amz_date = now_utc.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now_utc.format("%Y%m%d").to_string();
    let payload_hash = sha256_hex(payload);

    let (canonical_headers, signed_headers) = match content_type {
        Some(ct) => (
            format!(
                "content-type:{ct}\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
            ),
            "content-type;host;x-amz-content-sha256;x-amz-date",
        ),
        None => (
            format!("host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"),
            "host;x-amz-content-sha256;x-amz-date",
        ),
    };

    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );
    let credential_scope = format!("{date_stamp}/{region}/s3/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );

    let k_date = hmac_sha256(format!("AWS4{secret_key}").as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex_lower(&hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let auth = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );
    (amz_date, payload_hash, auth)
}

/* ---------- S3 / R2 凭据管理（Windows 凭据管理器） ---------- */

#[cfg(windows)]
fn entry(user: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, user)
        .map_err(|e| format!("无法访问系统凭据管理器：{e}"))
}

#[cfg(windows)]
pub fn s3_has_keys() -> Result<bool, String> {
    let a = match entry(S3_ACCESS_USER)?.get_password() {
        Ok(v) => !v.trim().is_empty(),
        Err(keyring::Error::NoEntry) => false,
        Err(e) => return Err(format!("读取 Access Key 状态失败：{e}")),
    };
    let s = match entry(S3_SECRET_USER)?.get_password() {
        Ok(v) => !v.trim().is_empty(),
        Err(keyring::Error::NoEntry) => false,
        Err(e) => return Err(format!("读取 Secret Key 状态失败：{e}")),
    };
    Ok(a && s)
}

#[cfg(windows)]
pub fn s3_get_keys() -> Result<Option<(String, String)>, String> {
    let access = match entry(S3_ACCESS_USER)?.get_password() {
        Ok(v) if !v.trim().is_empty() => v.trim().to_string(),
        Ok(_) | Err(keyring::Error::NoEntry) => return Ok(None),
        Err(e) => return Err(format!("读取 Access Key 失败：{e}")),
    };
    let secret = match entry(S3_SECRET_USER)?.get_password() {
        Ok(v) if !v.trim().is_empty() => v.trim().to_string(),
        Ok(_) | Err(keyring::Error::NoEntry) => return Ok(None),
        Err(e) => return Err(format!("读取 Secret Key 失败：{e}")),
    };
    Ok(Some((access, secret)))
}

#[cfg(windows)]
pub fn s3_set_keys(access_key: &str, secret_key: &str) -> Result<(), String> {
    let a = access_key.trim();
    let s = secret_key.trim();
    if a.is_empty() || s.is_empty() {
        return Err("Access Key 与 Secret Key 均不能为空".into());
    }
    entry(S3_ACCESS_USER)?
        .set_password(a)
        .map_err(|e| format!("保存 Access Key 失败：{e}"))?;
    entry(S3_SECRET_USER)?
        .set_password(s)
        .map_err(|e| format!("保存 Secret Key 失败：{e}"))?;
    Ok(())
}

#[cfg(windows)]
pub fn s3_delete_keys() -> Result<(), String> {
    match entry(S3_ACCESS_USER)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(e) => return Err(format!("删除 Access Key 失败：{e}")),
    }
    match entry(S3_SECRET_USER)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(e) => return Err(format!("删除 Secret Key 失败：{e}")),
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn s3_has_keys() -> Result<bool, String> {
    Ok(false)
}
#[cfg(not(windows))]
pub fn s3_get_keys() -> Result<Option<(String, String)>, String> {
    Ok(None)
}
#[cfg(not(windows))]
pub fn s3_set_keys(_access_key: &str, _secret_key: &str) -> Result<(), String> {
    Err("当前平台暂未接入系统凭据管理器".into())
}
#[cfg(not(windows))]
pub fn s3_delete_keys() -> Result<(), String> {
    Ok(())
}

/* ---------- PicGo Server 上传 ---------- */

struct TempFileGuard(PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn parse_picgo_response(json: &Value) -> Result<String, String> {
    let success = json.get("success").and_then(Value::as_bool).unwrap_or(false);
    if !success {
        let msg = json
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("PicGo 上传失败");
        return Err(msg.to_string());
    }
    json.get("result")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "PicGo 未返回图片 URL".into())
}

pub async fn upload_via_picgo(
    config: &PicGoConfig,
    bytes: &[u8],
    ext: &str,
) -> Result<String, String> {
    let endpoint = config.endpoint.trim();
    if !endpoint.starts_with("http://") && !endpoint.starts_with("https://") {
        return Err("PicGo Endpoint 必须以 http:// 或 https:// 开头".into());
    }
    let clean_ext = normalize_ext(ext)?;
    let tmp_path = std::env::temp_dir().join(format!("notos-upload-{}.{}", uuid::Uuid::new_v4(), clean_ext));
    std::fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时图片失败：{e}"))?;
    let _guard = TempFileGuard(tmp_path.clone());

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let resp = client
        .post(endpoint)
        .json(&json!({ "list": [tmp_path.to_string_lossy().to_string()] }))
        .send()
        .await
        .map_err(|e| format!("连接 PicGo Server 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("PicGo Server 返回 HTTP {}", resp.status().as_u16()));
    }
    let json = resp
        .json::<Value>()
        .await
        .map_err(|e| format!("解析 PicGo 响应失败：{e}"))?;
    parse_picgo_response(&json)
}

pub async fn test_picgo(config: &PicGoConfig) -> Result<ImageUploadTestResult, String> {
    let endpoint = config.endpoint.trim();
    if !endpoint.starts_with("http://") && !endpoint.starts_with("https://") {
        return Err("PicGo Endpoint 必须以 http:// 或 https:// 开头".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let started = Instant::now();
    // PicGo Server 对 /heartbeat 或空 POST 均有快速响应
    match client.post(endpoint).json(&json!({ "list": [] })).send().await {
        Ok(resp) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let code = resp.status().as_u16();
            if code < 500 {
                Ok(ImageUploadTestResult {
                    ok: true,
                    latency_ms,
                    message: format!("已连接 PicGo Server（{latency_ms}ms · HTTP {code}）"),
                })
            } else {
                Ok(ImageUploadTestResult {
                    ok: false,
                    latency_ms,
                    message: format!("PicGo Server 异常（HTTP {code}）"),
                })
            }
        }
        Err(e) => Ok(ImageUploadTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            message: format!("无法连接 PicGo Server：{e}"),
        }),
    }
}

/* ---------- S3 / Cloudflare R2 上传 ---------- */

pub async fn upload_via_s3(
    config: &S3Config,
    doc_name: &str,
    bytes: &[u8],
    ext: &str,
) -> Result<String, String> {
    let clean_ext = normalize_ext(ext)?;
    let (access_key, secret_key) =
        s3_get_keys()?.ok_or_else(|| "请先在设置中保存 S3 / R2 Access Key 与 Secret Key".to_string())?;
    let region = if config.region.trim().is_empty() {
        "auto"
    } else {
        config.region.trim()
    };
    let object_key = generate_object_key(&config.path_prefix, doc_name, &clean_ext);
    let (host, canonical_uri, request_url, public_url) = build_s3_urls(config, &object_key)?;
    let content_type = mime_for_ext(&clean_ext);
    let (amz_date, payload_hash, auth) = sign_s3_request(
        "PUT",
        &host,
        &canonical_uri,
        "",
        region,
        &access_key,
        &secret_key,
        bytes,
        Some(content_type),
        chrono::Utc::now(),
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let resp = client
        .put(&request_url)
        .header("Content-Type", content_type)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", amz_date)
        .header("Authorization", auth)
        .body(bytes.to_vec())
        .send()
        .await
        .map_err(|e| format!("S3 / R2 上传请求失败：{e}"))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let brief: String = body.chars().take(180).collect();
        return Err(format!("S3 / R2 上传失败（HTTP {code}）：{}", brief.trim()));
    }
    Ok(public_url)
}

pub async fn test_s3(config: &S3Config) -> Result<ImageUploadTestResult, String> {
    let (access_key, secret_key) =
        s3_get_keys()?.ok_or_else(|| "尚未保存 S3 / R2 Access Key 与 Secret Key".to_string())?;
    let region = if config.region.trim().is_empty() {
        "auto"
    } else {
        config.region.trim()
    };
    let (host, canonical_uri, request_url, _) = build_s3_urls(config, "")?;
    let (amz_date, payload_hash, auth) = sign_s3_request(
        "HEAD",
        &host,
        &canonical_uri,
        "",
        region,
        &access_key,
        &secret_key,
        &[],
        None,
        chrono::Utc::now(),
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let started = Instant::now();
    match client
        .head(&request_url)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", amz_date)
        .header("Authorization", auth)
        .send()
        .await
    {
        Ok(resp) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let code = resp.status().as_u16();
            if resp.status().is_success() {
                Ok(ImageUploadTestResult {
                    ok: true,
                    latency_ms,
                    message: format!("S3 / R2 连接成功（{latency_ms}ms）"),
                })
            } else {
                Ok(ImageUploadTestResult {
                    ok: false,
                    latency_ms,
                    message: format!("S3 / R2 鉴权或桶检查失败（HTTP {code}）"),
                })
            }
        }
        Err(e) => Ok(ImageUploadTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            message: format!("连接 S3 / R2 失败：{e}"),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_sha256_matches_rfc4231_vector_2() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex_lower(&mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn builds_path_and_virtual_hosted_s3_urls() {
        let path_cfg = S3Config {
            endpoint: "https://example.r2.cloudflarestorage.com/".into(),
            region: "auto".into(),
            bucket: "notes".into(),
            path_prefix: "notos/".into(),
            public_base_url: "https://img.example.com/".into(),
            force_path_style: true,
        };
        let (host, uri, req_url, pub_url) = build_s3_urls(&path_cfg, "notos/a b.png").unwrap();
        assert_eq!(host, "example.r2.cloudflarestorage.com");
        assert_eq!(uri, "/notes/notos/a%20b.png");
        assert_eq!(req_url, "https://example.r2.cloudflarestorage.com/notes/notos/a%20b.png");
        assert_eq!(pub_url, "https://img.example.com/notos/a%20b.png");

        let vhost_cfg = S3Config { force_path_style: false, public_base_url: "".into(), ..path_cfg };
        let (host2, uri2, req_url2, pub_url2) = build_s3_urls(&vhost_cfg, "notos/a.png").unwrap();
        assert_eq!(host2, "notes.example.r2.cloudflarestorage.com");
        assert_eq!(uri2, "/notos/a.png");
        assert_eq!(req_url2, "https://notes.example.r2.cloudflarestorage.com/notos/a.png");
        assert_eq!(pub_url2, req_url2);
    }

    #[test]
    fn sigv4_produces_deterministic_authorization_header() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let (date, hash, auth) = sign_s3_request(
            "PUT",
            "s3.amazonaws.com",
            "/bucket/test.png",
            "",
            "us-east-1",
            "AKIAEXAMPLE",
            "SECRETEXAMPLE",
            b"hello",
            Some("image/png"),
            now,
        );
        assert_eq!(date, "20260102T030405Z");
        assert_eq!(hash, sha256_hex(b"hello"));
        assert!(auth.starts_with("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20260102/us-east-1/s3/aws4_request,"));
        assert!(auth.contains("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature="));
    }

    #[test]
    fn parses_picgo_success_and_error_responses() {
        let ok = json!({ "success": true, "result": ["https://cdn.example.com/a.png"] });
        assert_eq!(parse_picgo_response(&ok).unwrap(), "https://cdn.example.com/a.png");
        let err = json!({ "success": false, "message": "token invalid" });
        assert_eq!(parse_picgo_response(&err).unwrap_err(), "token invalid");
    }
}
