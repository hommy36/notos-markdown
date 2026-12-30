//! 轻量直连适配器（BYOK OpenAI 兼容 API / 本地 Ollama）：
//! - API Key 仅存储在操作系统凭据管理器（Windows Credential Manager）中，绝不落盘明文；
//! - 通过 `reqwest` 流式代理 SSE 响应，并转换为与本机 CLI 完全一致的 `FrontendEvent`。

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ai::types::TokenUsage;

#[cfg(windows)]
const KEYRING_SERVICE: &str = "com.notos.markdown";
#[cfg(windows)]
const KEYRING_USER: &str = "ai-direct-api-key";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectConfig {
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub preset: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DirectMessage {
    pub role: String,
    pub content: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    pub models: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SseParsed {
    Ignore,
    Done,
    Chunk {
        text: Option<String>,
        reasoning: Option<String>,
        usage: Option<TokenUsage>,
    },
}

/// 校验并规范化 OpenAI 兼容接口 Base URL（仅允许 http / https，去掉末尾斜杠与 `/chat/completions`）。
pub fn normalize_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Base URL 不能为空".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("Base URL 必须以 http:// 或 https:// 开头".into());
    }
    let stripped = trimmed
        .strip_suffix("/chat/completions")
        .or_else(|| trimmed.strip_suffix("/models"))
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    Ok(stripped.to_string())
}

pub fn chat_completions_url(base_url: &str) -> Result<String, String> {
    Ok(format!("{}/chat/completions", normalize_base_url(base_url)?))
}

pub fn models_url(base_url: &str) -> Result<String, String> {
    Ok(format!("{}/models", normalize_base_url(base_url)?))
}

/// 解析单条 SSE `data:` 行（兼容 OpenAI、DeepSeek `reasoning_content`、Ollama OpenAI 兼容格式）。
pub fn parse_sse_data_line(line: &str) -> SseParsed {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return SseParsed::Ignore;
    }
    let Some(payload) = trimmed.strip_prefix("data:") else {
        return SseParsed::Ignore;
    };
    let data = payload.trim();
    if data.is_empty() {
        return SseParsed::Ignore;
    }
    if data == "[DONE]" {
        return SseParsed::Done;
    }
    let Ok(json) = serde_json::from_str::<Value>(data) else {
        return SseParsed::Ignore;
    };
    let delta = json
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("delta"));
    let text = delta
        .and_then(|d| d.get("content"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let reasoning = delta
        .and_then(|d| d.get("reasoning_content").or_else(|| d.get("reasoning")))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let usage = json.get("usage").map(|u| {
        let input = u.get("prompt_tokens").and_then(Value::as_u64).unwrap_or(0);
        let output = u.get("completion_tokens").and_then(Value::as_u64).unwrap_or(0);
        let reasoning_tok = u
            .get("completion_tokens_details")
            .and_then(|d| d.get("reasoning_tokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        TokenUsage {
            input,
            output,
            reasoning: reasoning_tok,
            cache_read: 0,
            cache_write: 0,
        }
    });
    if text.is_none() && reasoning.is_none() && usage.is_none() {
        SseParsed::Ignore
    } else {
        SseParsed::Chunk { text, reasoning, usage }
    }
}

/* ---------- API Key（Windows 凭据管理器） ---------- */

#[cfg(windows)]
fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| format!("无法访问系统凭据管理器：{e}"))
}

#[cfg(windows)]
pub fn has_api_key() -> Result<bool, String> {
    match keyring_entry()?.get_password() {
        Ok(value) => Ok(!value.trim().is_empty()),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(e) => Err(format!("读取凭据状态失败：{e}")),
    }
}

#[cfg(windows)]
pub fn get_api_key() -> Result<Option<String>, String> {
    match keyring_entry()?.get_password() {
        Ok(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() { Ok(None) } else { Ok(Some(trimmed)) }
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取 API Key 失败：{e}")),
    }
}

#[cfg(windows)]
pub fn set_api_key(key: &str) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return delete_api_key();
    }
    keyring_entry()?
        .set_password(trimmed)
        .map_err(|e| format!("写入系统凭据管理器失败：{e}"))
}

#[cfg(windows)]
pub fn delete_api_key() -> Result<(), String> {
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除 API Key 失败：{e}")),
    }
}

#[cfg(not(windows))]
pub fn has_api_key() -> Result<bool, String> {
    Ok(false)
}
#[cfg(not(windows))]
pub fn get_api_key() -> Result<Option<String>, String> {
    Ok(None)
}
#[cfg(not(windows))]
pub fn set_api_key(_key: &str) -> Result<(), String> {
    Err("当前平台暂未接入系统凭据管理器".into())
}
#[cfg(not(windows))]
pub fn delete_api_key() -> Result<(), String> {
    Ok(())
}

/* ---------- 连通性测试 ---------- */

pub async fn test_connection(base_url: &str, model: Option<&str>) -> Result<DirectTestResult, String> {
    let url = models_url(base_url)?;
    let api_key = get_api_key().ok().flatten();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let mut req = client.get(&url);
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let started = Instant::now();
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(DirectTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("连接失败：{e}"),
                models: Vec::new(),
            });
        }
    };
    let latency_ms = started.elapsed().as_millis() as u64;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let brief: String = body.chars().take(160).collect();
        return Ok(DirectTestResult {
            ok: false,
            latency_ms,
            message: format!("HTTP {}: {}", status.as_u16(), brief.trim()),
            models: Vec::new(),
        });
    }
    let json = resp.json::<Value>().await.unwrap_or(Value::Null);
    let mut models: Vec<String> = json
        .get("data")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("id").and_then(Value::as_str).map(str::to_string))
                .take(40)
                .collect()
        })
        .unwrap_or_default();
    models.sort();
    let target_model = model.map(str::trim).filter(|s| !s.is_empty());
    let message = match target_model {
        Some(m) if !models.is_empty() && !models.iter().any(|item| item == m) => {
            format!("已连接（{latency_ms}ms），但列表未包含模型 {m}")
        }
        _ if !models.is_empty() => format!("连接成功（{latency_ms}ms · {} 个模型）", models.len()),
        _ => format!("连接成功（{latency_ms}ms）"),
    };
    Ok(DirectTestResult { ok: true, latency_ms, message, models })
}

/* ---------- 流式对话执行 ---------- */

pub async fn run_stream(
    config: DirectConfig,
    messages: Vec<DirectMessage>,
    on_start: impl FnOnce(),
    mut on_text: impl FnMut(String),
    mut on_reasoning: impl FnMut(String),
    mut on_usage: impl FnMut(TokenUsage),
) -> Result<(), String> {
    let url = chat_completions_url(&config.base_url)?;
    let model = config.model.trim();
    if model.is_empty() {
        return Err("请先在设置中填写直连模型名称".into());
    }
    let api_key = get_api_key().ok().flatten();
    let is_local = url.contains("://localhost") || url.contains("://127.0.0.1");
    if api_key.is_none() && !is_local && config.preset.as_deref() != Some("ollama") {
        // 允许无 Key 的内网自定义网关，但若远端返回 401 会给出明确提示
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let payload = json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    let mut req = client.post(&url).json(&payload);
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求直连接口失败：{e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let brief: String = body.chars().take(240).collect();
        return Err(format!("直连接口返回 HTTP {}: {}", status.as_u16(), brief.trim()));
    }

    on_start();
    let mut stream = resp.bytes_stream();
    let mut buffer = String::new();
    let mut saw_done = false;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("读取流式响应失败：{e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].to_string();
            buffer.drain(..=pos);
            match parse_sse_data_line(&line) {
                SseParsed::Ignore => {}
                SseParsed::Done => {
                    saw_done = true;
                    break;
                }
                SseParsed::Chunk { text, reasoning, usage } => {
                    if let Some(r) = reasoning {
                        on_reasoning(r);
                    }
                    if let Some(t) = text {
                        on_text(t);
                    }
                    if let Some(u) = usage {
                        on_usage(u);
                    }
                }
            }
        }
        if saw_done {
            break;
        }
    }
    if !saw_done && !buffer.trim().is_empty() {
        if let SseParsed::Chunk { text, reasoning, usage } = parse_sse_data_line(&buffer) {
            if let Some(r) = reasoning {
                on_reasoning(r);
            }
            if let Some(t) = text {
                on_text(t);
            }
            if let Some(u) = usage {
                on_usage(u);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls_and_rejects_bad_schemes() {
        assert_eq!(
            normalize_base_url("http://localhost:11434/v1/").unwrap(),
            "http://localhost:11434/v1"
        );
        assert_eq!(
            chat_completions_url("https://api.deepseek.com/v1/chat/completions").unwrap(),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            models_url("https://api.openai.com/v1/").unwrap(),
            "https://api.openai.com/v1/models"
        );
        assert!(normalize_base_url("ftp://example.com").is_err());
        assert!(normalize_base_url("").is_err());
    }

    #[test]
    fn parses_sse_content_reasoning_usage_and_done() {
        assert_eq!(parse_sse_data_line(""), SseParsed::Ignore);
        assert_eq!(parse_sse_data_line(": keep-alive"), SseParsed::Ignore);
        assert_eq!(parse_sse_data_line("data: [DONE]"), SseParsed::Done);
        assert_eq!(parse_sse_data_line("data: {broken json"), SseParsed::Ignore);

        let line = r#"data: {"choices":[{"delta":{"reasoning_content":"先分析","content":"你好"}}],"usage":{"prompt_tokens":12,"completion_tokens":5}}"#;
        assert_eq!(
            parse_sse_data_line(line),
            SseParsed::Chunk {
                text: Some("你好".into()),
                reasoning: Some("先分析".into()),
                usage: Some(TokenUsage {
                    input: 12,
                    output: 5,
                    reasoning: 0,
                    cache_read: 0,
                    cache_write: 0,
                }),
            }
        );
    }
}
