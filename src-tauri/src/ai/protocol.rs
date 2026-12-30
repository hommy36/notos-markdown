//! Frontend-facing AI protocol (Tauri commands payloads and `notos://ai-event` events).

use serde::{Deserialize, Serialize};

use crate::ai::direct::{DirectConfig, DirectMessage};
use crate::ai::opencode::TurnOutcome;
use crate::ai::types::{ChatMessage, CliKind, FormRequest, PermissionRequest, TokenUsage};

fn default_kind() -> String {
    "chat".into()
}

/// A turn started from the frontend. `kind` is `"chat"` or `"rewrite"`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTurnRequest {
    pub turn_id: String,
    pub cli: CliKind,
    #[serde(default)]
    pub session_id: Option<String>,
    pub cwd: String,
    pub prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default)]
    pub direct_config: Option<DirectConfig>,
    #[serde(default)]
    pub direct_messages: Option<Vec<DirectMessage>>,
}

/// Safe view of the OpenCode singleton state (never exposes the server password).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpencodeState {
    pub ready: bool,
    pub port: u16,
    pub version: Option<String>,
    pub error: Option<String>,
    pub exe: Option<String>,
}

/// Event pushed to the frontend on `notos://ai-event`.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FrontendEvent {
    TurnStarted {
        turn_id: String,
        cli: CliKind,
    },
    SessionBound {
        turn_id: String,
        cli: CliKind,
        session_id: String,
    },
    Messages {
        turn_id: String,
        cli: CliKind,
        messages: Vec<ChatMessage>,
    },
    StepStarted {
        turn_id: String,
        cli: CliKind,
        message_id: String,
        agent: Option<String>,
        model: Option<String>,
    },
    Delta {
        turn_id: String,
        cli: CliKind,
        message_id: String,
        reasoning: bool,
        delta: String,
    },
    StepUsage {
        turn_id: String,
        cli: CliKind,
        message_id: String,
        tokens: TokenUsage,
        cost: f64,
        model: Option<String>,
    },
    TurnEnded {
        turn_id: String,
        cli: CliKind,
        outcome: TurnOutcome,
        error: Option<String>,
    },
    Permissions {
        turn_id: String,
        cli: CliKind,
        requests: Vec<PermissionRequest>,
    },
    Forms {
        turn_id: String,
        cli: CliKind,
        forms: Vec<FormRequest>,
    },
    Server {
        turn_id: String,
        cli: CliKind,
        ready: bool,
        error: Option<String>,
        version: Option<String>,
    },
    Error {
        turn_id: Option<String>,
        cli: Option<CliKind>,
        message: String,
    },
}
