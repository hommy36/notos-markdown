use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CliKind {
    #[serde(rename = "opencode")]
    OpenCode,
    #[serde(rename = "claude")]
    ClaudeCode,
    #[serde(rename = "codex")]
    Codex,
    #[serde(rename = "kimi")]
    KimiCode,
    #[serde(rename = "direct")]
    Direct,
}

impl CliKind {
    pub fn all() -> [CliKind; 4] {
        [CliKind::OpenCode, CliKind::ClaudeCode, CliKind::Codex, CliKind::KimiCode]
    }
    pub fn id(&self) -> &'static str {
        match self {
            CliKind::OpenCode => "opencode",
            CliKind::ClaudeCode => "claude",
            CliKind::Codex => "codex",
            CliKind::KimiCode => "kimi",
            CliKind::Direct => "direct",
        }
    }
    pub fn label(&self) -> &'static str {
        match self {
            CliKind::OpenCode => "OpenCode",
            CliKind::ClaudeCode => "Claude Code",
            CliKind::Codex => "Codex CLI",
            CliKind::KimiCode => "Kimi Code",
            CliKind::Direct => "直连 API",
        }
    }
    pub fn from_id(id: &str) -> CliKind {
        match id {
            "claude" => CliKind::ClaudeCode,
            "codex" => CliKind::Codex,
            "kimi" => CliKind::KimiCode,
            "direct" => CliKind::Direct,
            _ => CliKind::OpenCode,
        }
    }
    /// Accent used for the CLI's tiny badge dot.
    pub fn hue(&self) -> u32 {
        match self {
            CliKind::OpenCode => 0x4F6BED,
            CliKind::ClaudeCode => 0xD08A5B,
            CliKind::Codex => 0x3E9C87,
            CliKind::KimiCode => 0x8E7BE8,
            CliKind::Direct => 0x6B7280,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CliInfo {
    pub kind: CliKind,
    pub installed: bool,
    pub exe: Option<String>,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct TokenUsage {
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub output: u64,
    #[serde(default)]
    pub reasoning: u64,
    #[serde(default, rename = "cache_read")]
    pub cache_read: u64,
    #[serde(default, rename = "cache_write")]
    pub cache_write: u64,
}

impl TokenUsage {
    pub fn from_json(v: &Value) -> TokenUsage {
        let g = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
        TokenUsage {
            input: g("input"),
            output: g("output"),
            reasoning: g("reasoning"),
            cache_read: v.get("cache").and_then(|c| c.get("read")).and_then(|x| x.as_u64()).unwrap_or(0),
            cache_write: v.get("cache").and_then(|c| c.get("write")).and_then(|x| x.as_u64()).unwrap_or(0),
        }
    }
    pub fn total(&self) -> u64 {
        self.input + self.output + self.reasoning + self.cache_read + self.cache_write
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_usage_total_sums_all_buckets() {
        let u = TokenUsage { input: 100, output: 50, reasoning: 20, cache_read: 30, cache_write: 10 };
        assert_eq!(u.total(), 210);
    }

    #[test]
    fn settings_default_claude_mode_is_safe() {
        let s = Settings::default();
        assert_eq!(s.claude_permission_mode, "acceptEdits");
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SessionRef {
    pub id: String,
    pub cli: String,
    pub project_path: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub cost: f64,
    #[serde(default)]
    pub tokens: TokenUsage,
}

impl SessionRef {
    /// Globally unique key for a session across CLIs.
    pub fn key(&self) -> String {
        format!("{}:{}", self.cli, self.id)
    }
    /// Title with markdown-ish noise removed for compact list rows.
    pub fn display_title(&self) -> String {
        let t = self.title.trim();
        if t.is_empty() {
            "未命名会话".to_string()
        } else {
            t.lines().next().unwrap_or(t).chars().take(80).collect()
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProjectRef {
    pub path: String,
    pub name: String,
    pub cli: String,
    pub updated_at: i64,
    #[serde(default)]
    pub sessions: Vec<SessionRef>,
}

impl ProjectRef {
    pub fn key(&self) -> String {
        crate::ai::util::norm_path(&self.path)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ArchivedProject {
    pub path: String,
    pub name: String,
    pub archived_at: i64,
    pub sessions: Vec<SessionRef>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArchivedSession {
    pub session: SessionRef,
    pub archived_at: i64,
    #[serde(default)]
    pub project_name: String,
}

/// User curation layer persisted on top of CLI-extracted directory data.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Curation {
    #[serde(default)]
    pub pinned_projects: Vec<String>,
    #[serde(default)]
    pub pinned_sessions: Vec<String>,
    #[serde(default)]
    pub project_names: HashMap<String, String>,
    #[serde(default)]
    pub session_names: HashMap<String, String>,
    #[serde(default)]
    pub archived_projects: Vec<ArchivedProject>,
    #[serde(default)]
    pub archived_sessions: Vec<ArchivedSession>,
    #[serde(default)]
    pub tombstone_projects: Vec<String>,
    #[serde(default)]
    pub tombstone_sessions: Vec<String>,
    #[serde(default)]
    pub collapsed_projects: Vec<String>,
    #[serde(default)]
    pub expanded_projects: Vec<String>,
    /// Projects created from empty folders inside Covibe Hub (no CLI history required).
    #[serde(default)]
    pub local_projects: Vec<ProjectRef>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct CliPrefs {
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub variant: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    /// Reasoning effort override for headless CLIs (low/medium/high/xhigh/max/...).
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Settings {
    /// paper-light | midnight | warm | slate
    #[serde(default = "default_theme")]
    pub theme: String,
    /// mica | acrylic | none
    #[serde(default = "default_material")]
    pub material: String,
    #[serde(default = "default_true")]
    pub reasoning_markdown: bool,
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: f32,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default = "default_terminal_height")]
    pub terminal_height: f32,
    #[serde(default)]
    pub terminal_visible: bool,
    #[serde(default)]
    pub last_workspace: Option<String>,
    #[serde(default)]
    pub cli_prefs: HashMap<String, CliPrefs>,
    /// 0 means disabled (direct connection)
    #[serde(default)]
    pub proxy_port: u16,
    #[serde(default = "default_font_size")]
    pub font_size: f32,
    #[serde(default)]
    pub onboarding_done: bool,
    #[serde(default)]
    pub send_with_ctrl_enter: bool,
    #[serde(default = "default_true")]
    pub auto_scroll: bool,
    #[serde(default)]
    pub expand_reasoning_default: bool,
    #[serde(default)]
    pub code_line_numbers: bool,
    #[serde(default = "default_true")]
    pub show_session_time: bool,
    /// powershell | pwsh | cmd
    #[serde(default = "default_shell")]
    pub terminal_shell: String,
    /// vscode | cursor | system
    #[serde(default = "default_editor")]
    pub default_editor: String,
    /// acceptEdits | bypassPermissions | plan
    #[serde(default = "default_claude_permission_mode")]
    pub claude_permission_mode: String,
    /// read-only | workspace-write | danger-full-access (Codex CLI sandbox)
    #[serde(default = "default_codex_sandbox_mode")]
    pub codex_sandbox_mode: String,
    /// default | plan | auto | yolo (Kimi Code ACP approval mode)
    #[serde(default = "default_kimi_permission_mode")]
    pub kimi_permission_mode: String,
}

fn default_theme() -> String { "paper-light".into() }
fn default_material() -> String { "mica".into() }
fn default_true() -> bool { true }
fn default_sidebar_width() -> f32 { 264.0 }
fn default_terminal_height() -> f32 { 220.0 }
fn default_font_size() -> f32 { 14.5 }
fn default_shell() -> String { "powershell".into() }
fn default_editor() -> String { "vscode".into() }
fn default_claude_permission_mode() -> String { "acceptEdits".into() }
fn default_codex_sandbox_mode() -> String { "workspace-write".into() }
fn default_kimi_permission_mode() -> String { "default".into() }

impl Default for Settings {
    fn default() -> Self {
        Settings {
            theme: default_theme(),
            material: default_material(),
            reasoning_markdown: true,
            sidebar_width: default_sidebar_width(),
            sidebar_collapsed: false,
            terminal_height: default_terminal_height(),
            terminal_visible: false,
            last_workspace: None,
            cli_prefs: HashMap::new(),
            proxy_port: 0,
            font_size: default_font_size(),
            onboarding_done: false,
            send_with_ctrl_enter: false,
            auto_scroll: true,
            expand_reasoning_default: false,
            code_line_numbers: false,
            show_session_time: true,
            terminal_shell: default_shell(),
            default_editor: default_editor(),
            claude_permission_mode: default_claude_permission_mode(),
            codex_sandbox_mode: default_codex_sandbox_mode(),
            kimi_permission_mode: default_kimi_permission_mode(),
        }
    }
}

// ---------- Chat model ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    Running,
    Completed,
    Error,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ToolPart {
    pub id: String,
    /// Raw tool name as reported by the CLI (shell, bash, read, edit, ...).
    pub name: String,
    pub status: ToolStatus,
    pub input: Value,
    pub output: String,
    pub error: Option<String>,
    pub metadata: Value,
    pub created_at: Option<i64>,
    pub completed_at: Option<i64>,
}

impl ToolPart {
    /// Canonical tool kind used by the UI cards.
    pub fn kind(&self) -> &'static str {
        let n = self.name.to_ascii_lowercase();
        match n.as_str() {
            "bash" | "shell" | "exec" | "run" => "bash",
            "read" | "read_file" | "view" => "read",
            "write" | "write_file" | "create" => "write",
            "edit" | "edit_file" | "str_replace" | "replace" | "patch" | "apply_patch" | "multiedit" => "edit",
            "grep" | "ripgrep" | "search" => "grep",
            "glob" | "find" | "list" => "glob",
            "webfetch" | "fetch" | "web_fetch" => "webfetch",
            "websearch" | "web_search" => "websearch",
            "todowrite" | "todo" | "todoread" | "todo_write" => "todowrite",
            "task" | "agent" | "subagent" => "task",
            "question" | "ask" | "askuserquestion" => "question",
            "skill" => "skill",
            _ => "other",
        }
    }
    pub fn input_str(&self, keys: &[&str]) -> Option<String> {
        for k in keys {
            if let Some(v) = self.input.get(*k) {
                if let Some(s) = v.as_str() {
                    if !s.trim().is_empty() {
                        return Some(s.to_string());
                    }
                }
            }
        }
        None
    }
    pub fn file_path(&self) -> Option<String> {
        self.input_str(&["filePath", "file_path", "path", "target_file", "filename"])
    }
    pub fn command(&self) -> Option<String> {
        self.input_str(&["command", "cmd", "script"])
    }
    pub fn url(&self) -> Option<String> {
        self.input_str(&["url", "uri"])
    }
    pub fn summary(&self) -> String {
        let s = match self.kind() {
            "bash" => self.command().unwrap_or_else(|| "shell".into()),
            "read" => self.file_path().unwrap_or_else(|| "read".into()),
            "write" => self.file_path().unwrap_or_else(|| "write".into()),
            "edit" => self.file_path().unwrap_or_else(|| "edit".into()),
            "grep" | "glob" => self
                .input_str(&["pattern", "query"])
                .map(|p| match self.input_str(&["path", "include"]) {
                    Some(path) => format!("{p}  ·  {path}"),
                    None => p,
                })
                .unwrap_or_else(|| self.name.clone()),
            "webfetch" | "websearch" => self.url().or_else(|| self.input_str(&["query"])).unwrap_or_else(|| self.name.clone()),
            "todowrite" => {
                let todos = self.todos();
                let done = todos.iter().filter(|t| t.status == "completed").count();
                format!("任务清单 {done}/{}", todos.len())
            }
            "task" => self
                .input_str(&["description", "prompt", "subagent_type"])
                .unwrap_or_else(|| "subagent".into()),
            "question" => self.input_str(&["question", "header"]).unwrap_or_else(|| "提问".into()),
            "skill" => self.input_str(&["name", "id"]).unwrap_or_else(|| "skill".into()),
            _ => self.input_str(&["description", "title", "path"]).unwrap_or_else(|| self.name.clone()),
        };
        s.lines().next().unwrap_or("").chars().take(120).collect()
    }
    /// Read todos from the tool input or metadata (OpenCode & Claude style).
    pub fn todos(&self) -> Vec<TodoItem> {
        let mut raw = self.input.get("todos").cloned();
        if raw.is_none() {
            raw = self.metadata.get("todos").cloned();
        }
        if raw.is_none() {
            raw = Some(self.input.clone());
        }
        let arr = raw.and_then(|v| v.as_array().cloned()).unwrap_or_default();
        arr.into_iter()
            .filter_map(|t| {
                let content = t.get("content").and_then(|c| c.as_str()).or_else(|| t.get("text").and_then(|c| c.as_str()))?.to_string();
                let status = t.get("status").and_then(|s| s.as_str()).unwrap_or("pending").to_string();
                let priority = t.get("priority").and_then(|s| s.as_str()).unwrap_or("medium").to_string();
                Some(TodoItem { content, status, priority })
            })
            .collect()
    }
    /// The tool is "streaming" arguments when state.input is still a string.
    pub fn streaming_input(&self) -> bool {
        self.input.is_string()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct TodoItem {
    pub content: String,
    pub status: String,
    pub priority: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FileDiff {
    pub file: String,
    pub patch: String,
    pub additions: u32,
    pub deletions: u32,
    pub status: String,
}

#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Part {
    Text { text: String },
    Reasoning { text: String },
    Tool(ToolPart),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: String,
    pub role: Role,
    pub created_at: i64,
    #[serde(default)]
    pub completed_at: Option<i64>,
    pub parts: Vec<Part>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub tokens: Option<TokenUsage>,
    #[serde(default)]
    pub cost: f64,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub finish: Option<String>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    /// Files changed by this assistant message (from snapshot / diff metadata).
    #[serde(default)]
    pub changed_files: Vec<FileDiff>,
}

impl ChatMessage {
    pub fn text(&self) -> String {
        self.parts
            .iter()
            .filter_map(|p| match p {
                Part::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
    pub fn reasoning(&self) -> String {
        self.parts
            .iter()
            .filter_map(|p| match p {
                Part::Reasoning { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    }
    pub fn has_visible_content(&self) -> bool {
        self.parts.iter().any(|p| match p {
            Part::Text { text } => !text.trim().is_empty(),
            Part::Reasoning { text } => !text.trim().is_empty(),
            Part::Tool(_) => true,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Attachment {
    /// data: URL (clipboard image) or file: URL / absolute path
    pub uri: String,
    pub name: String,
    pub is_image: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub name: String,
    pub context_limit: u64,
    pub supports_images: bool,
    pub variants: Vec<String>,
    pub cost_input: f64,
    pub cost_output: f64,
}

impl ModelInfo {
    pub fn key(&self) -> String {
        format!("{}/{}", self.provider_id, self.id)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AgentInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub mode: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CommandInfo {
    pub name: String,
    pub description: String,
}

// ---------- Permissions & forms ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PermissionRequest {
    pub id: String,
    pub session_id: String,
    pub action: String,
    pub resources: Vec<String>,
    pub message: Option<String>,
    /// Optional kind: `None`/`"permission"` = ordinary tool approval, `"plan"` = plan preview approval.
    #[serde(default)]
    pub kind: Option<String>,
    /// Markdown plan body when `kind == Some("plan")`.
    #[serde(default)]
    pub plan: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FormFieldDef {
    pub name: String,
    pub label: String,
    pub kind: String,
    pub options: Vec<String>,
    pub multiple: bool,
    pub required: bool,
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FormRequest {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub fields: Vec<FormFieldDef>,
}

// ---------- Skills ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Skill {
    pub name: String,
    /// Directory name under the library root.
    pub dir: String,
    pub description: String,
    pub file_count: usize,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SkillGroup {
    pub id: String,
    pub name: String,
    pub skills: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SkillLibraryMeta {
    #[serde(default)]
    pub groups: Vec<SkillGroup>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PendingSkill {
    pub name: String,
    pub description: String,
    pub path: String,
    pub source: String,
}

// ---------- Usage ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UsageRecord {
    /// Dedupe key, e.g. "live:<sessionID>:<messageID>" or "backfill:<sessionID>".
    pub id: String,
    pub ts: i64,
    pub cli: String,
    pub session_id: String,
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub reasoning: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cost: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UsageSummary {
    pub total_tokens: u64,
    pub requests: u64,
    pub cost: f64,
    pub input: u64,
    pub output: u64,
    pub reasoning: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub hit_rate: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HeatmapMetric {
    Daily,
    Weekly,
    Cumulative,
}
