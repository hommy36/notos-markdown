//! Per-CLI model catalogs discovered from each CLI's own configuration / metadata.
//!
//! OpenCode exposes its model list over the local HTTP API; the headless CLIs are queried
//! through their own read-only commands and config files so the UI can show real model
//! pickers (aliases, context size, reasoning efforts, defaults) for every CLI.

use crate::ai::cli::resolve_cli_exe;
use crate::ai::types::CliKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::process::{Command, Stdio};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CliModel {
    /// Value passed to the CLI (--model / -m).
    pub id: String,
    /// Human-friendly display name.
    pub name: String,
    /// Grouping label in pickers.
    pub provider: String,
    /// Underlying model name when it differs from the alias.
    pub model: Option<String>,
    pub context_limit: Option<u64>,
    pub supports_images: bool,
    pub supports_thinking: bool,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub description: Option<String>,
    /// True when this is the CLI's currently configured default model.
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct CliModelCatalog {
    pub cli: String,
    pub models: Vec<CliModel>,
    /// CLI-configured default model id (if known).
    pub default_model: Option<String>,
    /// CLI-configured default reasoning effort (if known).
    pub default_effort: Option<String>,
    /// Display name of the custom provider (e.g. Codex custom provider name).
    pub provider_name: Option<String>,
    pub source: String,
    pub error: Option<String>,
}

impl CliModelCatalog {
    pub fn find(&self, id: &str) -> Option<&CliModel> {
        self.models.iter().find(|m| m.id == id)
    }

    /// Effective model when the user selected an override (or falls back to the CLI default).
    pub fn effective<'a>(&'a self, override_id: Option<&'a str>) -> Option<&'a CliModel> {
        if let Some(id) = override_id.filter(|s| !s.trim().is_empty()) {
            if let Some(m) = self.find(id) {
                return Some(m);
            }
        }
        if let Some(def) = self.default_model.as_deref().filter(|s| !s.trim().is_empty()) {
            if let Some(m) = self.find(def) {
                return Some(m);
            }
        }
        None
    }

    pub fn context_limit(&self, override_id: Option<&str>) -> Option<u64> {
        self.effective(override_id).and_then(|m| m.context_limit)
    }

    pub fn display_name(&self, override_id: Option<&str>) -> Option<String> {
        if let Some(id) = override_id.filter(|s| !s.trim().is_empty()) {
            if let Some(m) = self.find(id) {
                return Some(m.name.clone());
            }
            return Some(id.to_string());
        }
        if let Some(def) = self.default_model.as_deref().filter(|s| !s.trim().is_empty()) {
            if let Some(m) = self.find(def) {
                return Some(m.name.clone());
            }
            return Some(def.to_string());
        }
        None
    }

    /// Supported efforts for the effective model; falls back to the union of all known efforts.
    pub fn efforts_for(&self, override_id: Option<&str>) -> Vec<String> {
        if let Some(m) = self.effective(override_id) {
            if !m.efforts.is_empty() {
                return m.efforts.clone();
            }
        }
        let mut all: Vec<String> = Vec::new();
        for m in &self.models {
            for e in &m.efforts {
                if !all.contains(e) {
                    all.push(e.clone());
                }
            }
        }
        all
    }

    pub fn default_effort_for(&self, override_id: Option<&str>) -> Option<String> {
        if let Some(m) = self.effective(override_id) {
            if m.default_effort.is_some() {
                return m.default_effort.clone();
            }
        }
        self.default_effort.clone()
    }

    /// True when the user's saved effort is no longer valid for the effective model.
    pub fn clamp_effort(&self, override_id: Option<&str>, effort: Option<&str>) -> Option<String> {
        let e = effort?.trim();
        if e.is_empty() {
            return None;
        }
        let opts = self.efforts_for(override_id);
        if opts.is_empty() || opts.iter().any(|x| x == e) {
            Some(e.to_string())
        } else {
            None
        }
    }
}

fn home() -> std::path::PathBuf {
    directories::BaseDirs::new()
        .map(|b| b.home_dir().to_path_buf())
        .unwrap_or_else(|| std::path::PathBuf::from("."))
}

#[cfg(windows)]
fn hidden(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW)
}
#[cfg(not(windows))]
fn hidden(cmd: &mut Command) -> &mut Command {
    cmd
}

fn run_capture(kind: CliKind, args: &[&str]) -> Result<String, String> {
    let exe = resolve_cli_exe(kind).ok_or_else(|| format!("未找到 {} 可执行文件", kind.label()))?;
    let mut cmd = Command::new(&exe);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hidden(&mut cmd);
    let out = cmd.output().map_err(|e| format!("无法运行 {}: {e}", kind.label()))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let msg = if err.is_empty() { format!("{} 退出码 {:?}", kind.label(), out.status.code()) } else { err.lines().last().unwrap_or(&err).to_string() };
        return Err(msg);
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn unquote(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2 && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\''))) {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn parse_inline_array(s: &str) -> Vec<String> {
    let inner = s.trim().trim_start_matches('[').trim_end_matches(']');
    inner
        .split(',')
        .map(|p| unquote(p.trim()))
        .filter(|p| !p.is_empty())
        .collect()
}

fn pretty_kimi_provider(id: &str) -> String {
    match id {
        "managed:kimi-code" => "Kimi 官方".into(),
        "moonshot-cn" => "Moonshot CN".into(),
        "deepseek" => "DeepSeek".into(),
        "basalt" => "Basalt".into(),
        "opencode-go" => "OpenCode Go".into(),
        "lumivia-openai" => "Lumivia OpenAI".into(),
        "lemi-zahuo" => "乐米".into(),
        other => other.strip_prefix("managed:").unwrap_or(other).to_string(),
    }
}

// ============================================================================
// Kimi Code
// ============================================================================

fn parse_kimi_models_json(v: &Value, default_model: Option<String>) -> Vec<CliModel> {
    let mut models: Vec<CliModel> = Vec::new();
    let Some(map) = v.get("models").and_then(|m| m.as_object()) else { return models; };
    for (alias, m) in map {
        let provider_raw = m.get("provider").and_then(|x| x.as_str()).unwrap_or("kimi").to_string();
        let model_name = m.get("model").and_then(|x| x.as_str()).map(|s| s.to_string());
        let display = m.get("displayName").and_then(|x| x.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let name = display
            .or_else(|| model_name.clone())
            .unwrap_or_else(|| alias.clone());
        let ctx = m.get("maxContextSize").or_else(|| m.get("max_context_size")).and_then(|x| x.as_u64());
        let caps: Vec<String> = m.get("capabilities").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        let efforts: Vec<String> = m.get("supportEfforts").or_else(|| m.get("support_efforts")).and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        let default_effort = m.get("defaultEffort").or_else(|| m.get("default_effort")).and_then(|x| x.as_str()).map(|s| s.to_string());
        models.push(CliModel {
            id: alias.clone(),
            name,
            provider: pretty_kimi_provider(&provider_raw),
            model: model_name,
            context_limit: ctx,
            supports_images: caps.iter().any(|c| c == "image_in" || c == "vision" || c == "image"),
            supports_thinking: caps.iter().any(|c| c == "thinking" || c == "always_thinking") || !efforts.is_empty(),
            efforts,
            default_effort,
            description: None,
            is_default: default_model.as_deref() == Some(alias.as_str()),
        });
    }
    models.sort_by(|a, b| a.provider.cmp(&b.provider).then_with(|| a.name.cmp(&b.name)));
    models
}

fn parse_kimi_config_toml(text: &str) -> (Option<String>, Vec<CliModel>) {
    let mut default_model: Option<String> = None;
    let mut models: Vec<CliModel> = Vec::new();
    let mut current: Option<CliModel> = None;
    let mut in_section = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        if line.starts_with('[') {
            if let Some(m) = current.take() { models.push(m); }
            in_section = true;
            if let Some(rest) = line.strip_prefix("[models.\"").and_then(|r| r.strip_suffix("\"]")) {
                let alias = rest.to_string();
                current = Some(CliModel {
                    id: alias.clone(), name: alias, provider: "Kimi".into(), model: None, context_limit: None,
                    supports_images: false, supports_thinking: false, efforts: Vec::new(), default_effort: None,
                    description: None, is_default: false,
                });
            }
            continue;
        }
        let Some((key, val)) = line.split_once('=') else { continue; };
        let key = key.trim();
        let val = val.trim();
        if let Some(m) = current.as_mut() {
            match key {
                "provider" => {
                    m.provider = pretty_kimi_provider(&unquote(val));
                }
                "model" => m.model = Some(unquote(val)),
                "display_name" | "displayName" => {
                    let d = unquote(val);
                    if !d.trim().is_empty() { m.name = d; }
                }
                "max_context_size" | "maxContextSize" => m.context_limit = val.parse::<u64>().ok(),
                "default_effort" | "defaultEffort" => m.default_effort = Some(unquote(val)),
                "support_efforts" | "supportEfforts" => m.efforts = parse_inline_array(val),
                "capabilities" => {
                    let caps = parse_inline_array(val);
                    m.supports_images = caps.iter().any(|c| c == "image_in" || c == "vision" || c == "image");
                    m.supports_thinking = caps.iter().any(|c| c == "thinking" || c == "always_thinking");
                }
                _ => {}
            }
        } else if !in_section && key == "default_model" {
            default_model = Some(unquote(val));
        }
    }
    if let Some(m) = current.take() { models.push(m); }
    for m in models.iter_mut() {
        if m.name == m.id {
            if let Some(mn) = &m.model { m.name = mn.clone(); }
        }
        m.is_default = default_model.as_deref() == Some(m.id.as_str());
    }
    models.sort_by(|a, b| a.provider.cmp(&b.provider).then_with(|| a.name.cmp(&b.name)));
    (default_model, models)
}

fn load_kimi_catalog() -> CliModelCatalog {
    let mut cat = CliModelCatalog { cli: CliKind::KimiCode.id().into(), source: "kimi provider list --json".into(), ..Default::default() };
    let cfg_text = std::fs::read_to_string(home().join(".kimi-code").join("config.toml")).unwrap_or_default();
    let (toml_default, toml_models) = parse_kimi_config_toml(&cfg_text);
    match run_capture(CliKind::KimiCode, &["provider", "list", "--json"]) {
        Ok(out) => match serde_json::from_str::<Value>(&out) {
            Ok(v) => {
                let models = parse_kimi_models_json(&v, toml_default.clone());
                if models.is_empty() {
                    if !toml_models.is_empty() {
                        cat.models = toml_models;
                        cat.source = "~/.kimi-code/config.toml".into();
                    } else {
                        cat.error = Some("Kimi Code 没有返回任何模型配置".into());
                    }
                } else {
                    cat.models = models;
                }
                cat.default_model = toml_default;
            }
            Err(e) => {
                cat.models = toml_models;
                cat.default_model = toml_default;
                cat.source = "~/.kimi-code/config.toml".into();
                cat.error = Some(format!("解析 provider list 输出失败: {e}"));
            }
        },
        Err(e) => {
            cat.models = toml_models;
            cat.default_model = toml_default;
            if cat.models.is_empty() {
                cat.error = Some(e);
            } else {
                cat.source = "~/.kimi-code/config.toml".into();
            }
        }
    }
    if cat.default_model.is_none() {
        cat.default_model = cat.models.iter().find(|m| m.is_default).map(|m| m.id.clone());
    }
    if cat.default_model.is_some() {
        for m in cat.models.iter_mut() {
            m.is_default = Some(m.id.as_str()) == cat.default_model.as_deref();
        }
    }
    cat.default_effort = cat.effective(None).and_then(|m| m.default_effort.clone());
    cat
}

// ============================================================================
// Codex CLI
// ============================================================================

#[derive(Clone, Debug, Default)]
struct CodexConfig {
    model: Option<String>,
    model_reasoning_effort: Option<String>,
    model_provider: Option<String>,
    model_context_window: Option<u64>,
    provider_names: std::collections::HashMap<String, String>,
}

fn parse_codex_config_toml(text: &str) -> CodexConfig {
    let mut cfg = CodexConfig::default();
    let mut section: Option<String> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        if line.starts_with('[') {
            section = Some(line.trim_matches(|c| c == '[' || c == ']').to_string());
            continue;
        }
        let Some((key, val)) = line.split_once('=') else { continue; };
        let key = key.trim();
        let val = unquote(val);
        if let Some(sec) = &section {
            if let Some(rest) = sec.strip_prefix("model_providers.") {
                if key == "name" && !val.is_empty() {
                    cfg.provider_names.insert(rest.to_string(), val);
                }
            }
        } else {
            match key {
                "model" => cfg.model = Some(val),
                "model_reasoning_effort" => cfg.model_reasoning_effort = Some(val),
                "model_provider" => cfg.model_provider = Some(val),
                "model_context_window" => cfg.model_context_window = val.parse::<u64>().ok(),
                _ => {}
            }
        }
    }
    cfg
}

fn codex_efforts_from_item(item: &Value) -> Vec<String> {
    item.get("supported_reasoning_levels")
        .and_then(|x| x.as_array())
        .map(|arr| {
            let mut out: Vec<String> = Vec::new();
            for lv in arr {
                let e = lv.get("effort").and_then(|x| x.as_str()).map(|s| s.to_string())
                    .or_else(|| lv.as_str().map(|s| s.to_string()));
                if let Some(e) = e {
                    if !e.is_empty() && !out.contains(&e) { out.push(e); }
                }
            }
            out
        })
        .unwrap_or_default()
}

fn parse_codex_catalog(v: &Value, cfg: &CodexConfig) -> Vec<CliModel> {
    let mut models: Vec<CliModel> = Vec::new();
    let arr: &[Value] = if let Some(a) = v.as_array() { a.as_slice() } else if let Some(a) = v.get("models").and_then(|m| m.as_array()) { a.as_slice() } else { &[] };
    for item in arr {
        let id = item.get("slug").and_then(|x| x.as_str())
            .or_else(|| item.get("id").and_then(|x| x.as_str()))
            .unwrap_or("")
            .to_string();
        if id.is_empty() { continue; }
        let name = item.get("display_name").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()).unwrap_or(&id).to_string();
        let ctx = item.get("context_window").and_then(|x| x.as_u64()).or_else(|| item.get("max_context_window").and_then(|x| x.as_u64()));
        let efforts = codex_efforts_from_item(item);
        let default_effort = item.get("default_reasoning_level").and_then(|x| x.as_str()).map(|s| s.to_string());
        let desc = item.get("description").and_then(|x| x.as_str()).map(|s| truncate_desc(s, 120));
        let modalities: Vec<String> = item.get("input_modalities").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        models.push(CliModel {
            id: id.clone(),
            name,
            provider: cfg.provider_names.get(cfg.model_provider.as_deref().unwrap_or("")).cloned().unwrap_or_else(|| "OpenAI".into()),
            model: Some(id),
            context_limit: ctx,
            supports_images: modalities.iter().any(|m| m == "image") || modalities.is_empty(),
            supports_thinking: !efforts.is_empty(),
            efforts,
            default_effort,
            description: desc,
            is_default: false,
        });
    }
    models.sort_by_key(|m| m.name.to_lowercase());
    if let Some(cfg_model) = cfg.model.as_deref().filter(|s| !s.trim().is_empty()) {
        let custom_provider = cfg.provider_names.get(cfg.model_provider.as_deref().unwrap_or("")).cloned();
        // A custom/third-party model is absent from codex's built-in catalog and has no context
        // window in config.toml; inherit the largest catalog window instead of falling back to 200K.
        let inherited_ctx = cfg.model_context_window.or_else(|| models.iter().filter_map(|m| m.context_limit).max());
        if let Some(m) = models.iter_mut().find(|m| m.id == cfg_model) {
            m.is_default = true;
            if let Some(p) = &custom_provider { m.provider = p.clone(); }
            if m.context_limit.is_none() { m.context_limit = inherited_ctx; }
        } else {
            let mut efforts: Vec<String> = Vec::new();
            for m in &models { for e in &m.efforts { if !efforts.contains(e) { efforts.push(e.clone()); } } }
            if efforts.is_empty() { efforts = vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()]; }
            models.insert(0, CliModel {
                id: cfg_model.to_string(),
                name: cfg_model.to_string(),
                provider: custom_provider.unwrap_or_else(|| "自定义配置".into()),
                model: Some(cfg_model.to_string()),
                context_limit: inherited_ctx,
                supports_images: true,
                supports_thinking: true,
                efforts,
                default_effort: cfg.model_reasoning_effort.clone(),
                description: Some("当前 config.toml 中配置的模型".into()),
                is_default: true,
            });
        }
    }
    models
}

fn truncate_desc(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max { t.to_string() } else { format!("{}…", t.chars().take(max).collect::<String>()) }
}

fn load_codex_catalog() -> CliModelCatalog {
    let mut cat = CliModelCatalog { cli: CliKind::Codex.id().into(), source: "codex debug models".into(), ..Default::default() };
    let cfg_text = std::fs::read_to_string(home().join(".codex").join("config.toml")).unwrap_or_default();
    let cfg = parse_codex_config_toml(&cfg_text);
    cat.default_model = cfg.model.clone();
    cat.default_effort = cfg.model_reasoning_effort.clone();
    cat.provider_name = cfg.provider_names.get(cfg.model_provider.as_deref().unwrap_or("")).cloned();
    match run_capture(CliKind::Codex, &["debug", "models"]) {
        Ok(out) => match serde_json::from_str::<Value>(&out) {
            Ok(v) => {
                cat.models = parse_codex_catalog(&v, &cfg);
                if cat.models.is_empty() {
                    cat.error = Some("Codex 没有返回模型目录".into());
                }
            }
            Err(e) => {
                cat.models = parse_codex_catalog(&Value::Null, &cfg);
                cat.error = Some(format!("解析模型目录失败: {e}"));
            }
        },
        Err(e) => {
            cat.models = parse_codex_catalog(&Value::Null, &cfg);
            cat.source = "~/.codex/config.toml".into();
            if cat.models.is_empty() { cat.error = Some(e); }
        }
    }
    cat
}

// ============================================================================
// Claude Code
// ============================================================================

fn claude_base_models() -> Vec<CliModel> {
    let efforts = vec!["low".to_string(), "medium".to_string(), "high".to_string(), "xhigh".to_string(), "max".to_string()];
    let mut out: Vec<CliModel> = Vec::new();
    let push = |id: &str, name: &str, desc: &str, out: &mut Vec<CliModel>| {
        out.push(CliModel {
            id: id.to_string(),
            name: name.to_string(),
            provider: "Anthropic".into(),
            model: None,
            context_limit: None,
            supports_images: true,
            supports_thinking: true,
            efforts: efforts.clone(),
            default_effort: None,
            description: Some(desc.to_string()),
            is_default: false,
        });
    };
    push("sonnet", "Claude Sonnet（最新）", "使用 sonnet 别名，始终指向最新 Sonnet 模型", &mut out);
    push("opus", "Claude Opus（最新）", "使用 opus 别名，始终指向最新 Opus 模型", &mut out);
    push("fable", "Claude Fable（最新）", "使用 fable 别名，始终指向最新 Fable 模型", &mut out);
    push("haiku", "Claude Haiku（最新）", "使用 haiku 别名，始终指向最新 Haiku 模型", &mut out);
    push("claude-fable-5-2", "Claude Fable 5.2", "固定版本 claude-fable-5-2", &mut out);
    push("claude-opus-5-5", "Claude Opus 5.5", "固定版本 claude-opus-5-5", &mut out);
    push("claude-sonnet-5-5", "Claude Sonnet 5.5", "固定版本 claude-sonnet-5-5", &mut out);
    push("claude-haiku-5-5", "Claude Haiku 5.5", "固定版本 claude-haiku-5-5", &mut out);
    push("claude-opus-4-8", "Claude Opus 4.8", "固定版本 claude-opus-4-8", &mut out);
    push("claude-sonnet-4-6", "Claude Sonnet 4.6", "固定版本 claude-sonnet-4-6", &mut out);
    out
}

fn load_claude_catalog() -> CliModelCatalog {
    let mut cat = CliModelCatalog {
        cli: CliKind::ClaudeCode.id().into(),
        source: "Claude Code --model 别名与常见完整模型名".into(),
        ..Default::default()
    };
    let mut models = claude_base_models();
    // settings.json may pin a model (top-level "model" or env.ANTHROPIC_MODEL).
    let cfg_path = home().join(".claude").join("settings.json");
    if let Ok(text) = std::fs::read_to_string(cfg_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            let configured = v.get("model").and_then(|x| x.as_str())
                .or_else(|| v.pointer("/env/ANTHROPIC_MODEL").and_then(|x| x.as_str()))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(m) = configured {
                if let Some(entry) = models.iter_mut().find(|e| e.id == m) {
                    entry.is_default = true;
                } else {
                    models.insert(0, CliModel {
                        id: m.clone(), name: m.clone(), provider: "Anthropic（配置）".into(), model: Some(m.clone()),
                        context_limit: None, supports_images: true, supports_thinking: true,
                        efforts: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into(), "max".into()],
                        default_effort: None, description: Some("settings.json 中配置的模型".into()), is_default: true,
                    });
                }
                cat.default_model = Some(m);
            }
        }
    }
    cat.models = models;
    cat
}

/// Load the model catalog for a headless CLI. OpenCode models come from the local server API
/// and are handled separately, so OpenCode returns an empty catalog here.
pub fn load_cli_models(kind: CliKind) -> CliModelCatalog {
    match kind {
        CliKind::OpenCode => CliModelCatalog { cli: "opencode".into(), ..Default::default() },
        CliKind::Direct => CliModelCatalog { cli: "direct".into(), ..Default::default() },
        CliKind::KimiCode => load_kimi_catalog(),
        CliKind::Codex => load_codex_catalog(),
        CliKind::ClaudeCode => load_claude_catalog(),
    }
}

/// Whether a reasoning-effort token is safe to pass on the command line.
pub fn is_valid_effort(e: &str) -> bool {
    let t = e.trim();
    !t.is_empty() && t.len() <= 24 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn kimi_json_catalog_parses_models_efforts_and_caps() {
        let v = json!({
            "providers": { "moonshot-cn": { "type": "kimi" } },
            "models": {
                "moonshot-cn/kimi-k3": {
                    "provider": "moonshot-cn", "model": "kimi-k3", "maxContextSize": 1048576,
                    "capabilities": ["thinking", "image_in", "tool_use"],
                    "supportEfforts": ["low", "high", "max"], "defaultEffort": "max"
                },
                "kimi-code/k2": {
                    "provider": "managed:kimi-code", "model": "kimi-for-coding",
                    "displayName": "K2.8 Preview", "maxContextSize": 262144
                }
            }
        });
        let models = parse_kimi_models_json(&v, Some("kimi-code/k2".into()));
        assert_eq!(models.len(), 2);
        let k3 = models.iter().find(|m| m.id == "moonshot-cn/kimi-k3").unwrap();
        assert_eq!(k3.provider, "Moonshot CN");
        assert_eq!(k3.context_limit, Some(1048576));
        assert!(k3.supports_images && k3.supports_thinking);
        assert_eq!(k3.efforts, vec!["low", "high", "max"]);
        assert_eq!(k3.default_effort.as_deref(), Some("max"));
        let k2 = models.iter().find(|m| m.id == "kimi-code/k2").unwrap();
        assert_eq!(k2.name, "K2.8 Preview");
        assert!(k2.is_default);
        let cat = CliModelCatalog { default_model: Some("kimi-code/k2".into()), models, ..Default::default() };
        assert_eq!(cat.context_limit(None), Some(262144));
        assert_eq!(cat.clamp_effort(Some("moonshot-cn/kimi-k3"), Some("high")).as_deref(), Some("high"));
        assert_eq!(cat.clamp_effort(Some("moonshot-cn/kimi-k3"), Some("ultra")), None);
    }

    #[test]
    fn kimi_toml_fallback_parses_models_and_default() {
        let sample = r#"
default_model = "deepseek/flash"
[models."deepseek/flash"]
provider = "deepseek"
model = "deepseek-flash"
max_context_size = 1048576
display_name = "DeepSeek Flash"
support_efforts = [ "low", "high" ]
default_effort = "high"
[models."kimi-code/k3"]
provider = "managed:kimi-code"
model = "k3"
max_context_size = 262144
capabilities = [ "thinking", "image_in" ]
"#;
        let (def, models) = parse_kimi_config_toml(sample);
        assert_eq!(def.as_deref(), Some("deepseek/flash"));
        assert_eq!(models.len(), 2);
        let d = models.iter().find(|m| m.id == "deepseek/flash").unwrap();
        assert_eq!(d.name, "DeepSeek Flash");
        assert_eq!(d.provider, "DeepSeek");
        assert_eq!(d.efforts, vec!["low", "high"]);
        assert!(d.is_default);
        assert_eq!(d.context_limit, Some(1048576));
        let k = models.iter().find(|m| m.id == "kimi-code/k3").unwrap();
        assert!(k.supports_thinking && k.supports_images);
        assert_eq!(k.provider, "Kimi 官方");
    }

    #[test]
    fn codex_catalog_merges_configured_custom_model() {
        let v = json!([
            {
                "slug": "gpt-5.6-sol", "display_name": "GPT-5.6-Sol", "context_window": 372000,
                "default_reasoning_level": "low",
                "supported_reasoning_levels": [{"effort": "low"}, {"effort": "medium"}, {"effort": "high"}, {"effort": "xhigh"}],
                "input_modalities": ["text", "image"], "description": "Model desc"
            }
        ]);
        let cfg = CodexConfig {
            model: Some("gpt-6.2-sol".into()),
            model_reasoning_effort: Some("low".into()),
            model_provider: Some("custom".into()),
            model_context_window: Some(1050000),
            provider_names: [("custom".to_string(), "乐米AI".to_string())].into_iter().collect(),
        };
        let models = parse_codex_catalog(&v, &cfg);
        assert_eq!(models.len(), 2);
        let custom = models.iter().find(|m| m.id == "gpt-6.2-sol").unwrap();
        assert_eq!(custom.provider, "乐米AI");
        assert!(custom.is_default);
        assert_eq!(custom.context_limit, Some(1050000));
        assert!(custom.efforts.contains(&"xhigh".to_string()));
        let builtin = models.iter().find(|m| m.id == "gpt-5.6-sol").unwrap();
        assert_eq!(builtin.context_limit, Some(372000));
        assert!(builtin.supports_images && builtin.supports_thinking);
        assert_eq!(builtin.efforts, vec!["low", "medium", "high", "xhigh"]);
    }

    #[test]
    fn codex_custom_model_inherits_catalog_context_when_unconfigured() {
        let v = json!([
            { "slug": "gpt-5.6-sol", "display_name": "GPT-5.6-Sol", "context_window": 372000,
              "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}] },
            { "slug": "gpt-5.4", "display_name": "GPT-5.4", "context_window": 272000 }
        ]);
        let cfg = CodexConfig {
            model: Some("gpt-6.2-sol".into()),
            model_provider: Some("custom".into()),
            provider_names: [("custom".to_string(), "乐米AI".to_string())].into_iter().collect(),
            ..Default::default()
        };
        let models = parse_codex_catalog(&v, &cfg);
        let custom = models.iter().find(|m| m.id == "gpt-6.2-sol").unwrap();
        assert_eq!(custom.context_limit, Some(372000));
        assert!(custom.is_default);
    }

    #[test]
    fn codex_config_toml_parses_top_level_and_provider_name() {
        let cfg = parse_codex_config_toml("model_provider = \"custom\"\nmodel = \"gpt-6.2-sol\"\nmodel_reasoning_effort = \"low\"\n[model_providers.custom]\nname = \"乐米AI\"\nbase_url = \"https://x\"\n");
        assert_eq!(cfg.model.as_deref(), Some("gpt-6.2-sol"));
        assert_eq!(cfg.model_reasoning_effort.as_deref(), Some("low"));
        assert_eq!(cfg.provider_names.get("custom").map(|s| s.as_str()), Some("乐米AI"));
    }

    #[test]
    fn claude_catalog_and_effort_validation() {
        let models = claude_base_models();
        assert!(models.iter().any(|m| m.id == "opus"));
        assert!(models.iter().any(|m| m.id == "claude-opus-5-5"));
        assert!(models.iter().all(|m| m.efforts.len() == 5));
        assert!(is_valid_effort("xhigh"));
        assert!(!is_valid_effort("high; rm -rf"));
        assert!(!is_valid_effort(""));
    }
}
