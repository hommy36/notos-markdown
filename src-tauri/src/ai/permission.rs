//! Unified permission / sandbox modes across the four CLI backends (Notos edition).
//!
//! Native identifiers follow CovibeHub so the same CLI flags / ACP modes / OpenCode agents
//! are reused. Notos differs in these deliberate ways:
//! - defaults are light, directly-writable modes (Kimi defaults to `auto`);
//! - OpenCode mode is selectable (`build` / `plan`) with no virtual full-access mode;
//! - labels are short Chinese names for display while the underlying ids stay native
//!   (`build`, `acceptEdits`, `yolo`, ...), with Chinese descriptions underneath; `full_id`
//!   still maps each CLI's native skip-permission mode so `full_access` requests are
//!   auto-approved as a safety net.

use crate::ai::types::CliKind;
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModeDef {
    pub id: &'static str,
    pub label: &'static str,
    pub desc: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionModeOption {
    pub id: &'static str,
    pub label: &'static str,
    pub desc: &'static str,
    pub plan: bool,
    pub full_access: bool,
    pub default: bool,
}

const CLAUDE_MODES: &[ModeDef] = &[
    ModeDef { id: "manual", label: "手动审批", desc: "每次执行工具前都询问" },
    ModeDef { id: "acceptEdits", label: "自动编辑", desc: "自动接受文件编辑，其余操作询问" },
    ModeDef { id: "plan", label: "只读规划", desc: "只读探索并先给出计划，确认后执行" },
    ModeDef { id: "auto", label: "自动判断", desc: "由自动模式判断风险，危险操作仍询问" },
    ModeDef { id: "bypassPermissions", label: "全权修改", desc: "不询问直接修改文件与执行命令（跳过权限）" },
    ModeDef { id: "dontAsk", label: "不询问", desc: "仅执行已允许规则，其余自动拒绝" },
];

const CODEX_MODES: &[ModeDef] = &[
    ModeDef { id: "read-only", label: "只读沙箱", desc: "仅允许读取，禁止修改文件" },
    ModeDef { id: "workspace-write", label: "工作区可写", desc: "可在工作区内写入，越界操作需审批" },
    ModeDef { id: "plan", label: "只读规划", desc: "只读探索并先给出计划，确认后执行" },
    ModeDef { id: "danger-full-access", label: "全权修改", desc: "不受沙箱限制直接修改文件与执行命令（跳过权限）" },
];

const KIMI_MODES: &[ModeDef] = &[
    ModeDef { id: "default", label: "手动审批", desc: "工具调用前逐一审批" },
    ModeDef { id: "auto", label: "自动审批", desc: "自动批准工具调用，不逐条询问" },
    ModeDef { id: "plan", label: "只读规划", desc: "只读探索并先给出计划，确认后执行" },
    ModeDef { id: "yolo", label: "全权修改", desc: "全部操作直接执行，不再询问（跳过权限）" },
];

const OPENCODE_MODES: &[ModeDef] = &[
    ModeDef { id: "build", label: "构建", desc: "完整的读写与命令执行能力" },
    ModeDef { id: "plan", label: "只读规划", desc: "只读分析并给出实施计划" },
];

const DIRECT_MODES: &[ModeDef] = &[
    ModeDef { id: "plan", label: "纯对话", desc: "轻量直连仅进行文本生成，不读写本机文件" },
];

/// All selectable modes for a CLI, in display order.
pub fn options(cli: CliKind) -> &'static [ModeDef] {
    match cli {
        CliKind::ClaudeCode => CLAUDE_MODES,
        CliKind::Codex => CODEX_MODES,
        CliKind::KimiCode => KIMI_MODES,
        CliKind::OpenCode => OPENCODE_MODES,
        CliKind::Direct => DIRECT_MODES,
    }
}

/// Default direct-write mode for each CLI (Notos defaults, not read-only).
pub fn default_id(cli: CliKind) -> &'static str {
    match cli {
        CliKind::ClaudeCode => "acceptEdits",
        CliKind::Codex => "workspace-write",
        CliKind::KimiCode => "auto",
        CliKind::OpenCode => "build",
        CliKind::Direct => "plan",
    }
}

/// Native skip-permission mode id for each CLI (OpenCode has none).
pub fn full_id(cli: CliKind) -> Option<&'static str> {
    match cli {
        CliKind::ClaudeCode => Some("bypassPermissions"),
        CliKind::Codex => Some("danger-full-access"),
        CliKind::KimiCode => Some("yolo"),
        CliKind::OpenCode => None,
        CliKind::Direct => None,
    }
}

/// Safe read-only mode enforced by the backend for inline rewrite turns.
pub fn rewrite_safe_id(cli: CliKind) -> &'static str {
    match cli {
        CliKind::ClaudeCode => "plan",
        CliKind::Codex => "read-only",
        CliKind::KimiCode => "plan",
        CliKind::OpenCode => "plan",
        CliKind::Direct => "plan",
    }
}

/// Normalise a stored value against the CLI's option table (unknown values fall back to default).
pub fn normalize(cli: CliKind, id: &str) -> &'static str {
    let id = id.trim();
    if let Some(o) = options(cli).iter().find(|o| o.id == id) {
        return o.id;
    }
    let alias = match (cli, id) {
        (CliKind::ClaudeCode, "default") => Some("manual"),
        (CliKind::OpenCode, "") => Some("build"),
        _ => None,
    };
    alias.unwrap_or_else(|| default_id(cli))
}

pub fn label(cli: CliKind, id: &str) -> &'static str {
    let n = normalize(cli, id);
    options(cli).iter().find(|o| o.id == n).map(|o| o.label).unwrap_or("默认")
}

pub fn desc(cli: CliKind, id: &str) -> &'static str {
    let n = normalize(cli, id);
    options(cli).iter().find(|o| o.id == n).map(|o| o.desc).unwrap_or("")
}

pub fn is_plan(cli: CliKind, id: &str) -> bool {
    normalize(cli, id) == "plan"
}

pub fn is_full_access(cli: CliKind, id: &str) -> bool {
    matches!(full_id(cli), Some(full) if normalize(cli, id) == full)
}

/// Mode the CLI should run in after a plan is approved (light writable default).
pub fn post_plan_mode(cli: CliKind) -> &'static str {
    default_id(cli)
}

/// Map the Claude CLI flag value (all options are native identifiers).
pub fn claude_flag(id: &str) -> &'static str {
    normalize(CliKind::ClaudeCode, id)
}

/// Serializable option list for the frontend (default/plan/full flags computed).
pub fn options_for_frontend(cli: CliKind) -> Vec<PermissionModeOption> {
    let def = default_id(cli);
    let full = full_id(cli);
    options(cli)
        .iter()
        .map(|o| PermissionModeOption {
            id: o.id,
            label: o.label,
            desc: o.desc,
            plan: o.id == "plan",
            full_access: Some(o.id) == full,
            default: o.id == def,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [CliKind; 4] = [
        CliKind::ClaudeCode,
        CliKind::Codex,
        CliKind::KimiCode,
        CliKind::OpenCode,
    ];

    #[test]
    fn every_cli_has_unique_modes_default_and_plan_with_native_labels() {
        for cli in ALL {
            let opts = options(cli);
            assert!(!opts.is_empty());
            let def = default_id(cli);
            assert!(opts.iter().any(|o| o.id == def), "{cli:?} default {def} missing");
            if let Some(full) = full_id(cli) {
                assert!(opts.iter().any(|o| o.id == full), "{cli:?} full {full} missing");
            }
            let mut ids: Vec<&str> = opts.iter().map(|o| o.id).collect();
            ids.sort_unstable();
            ids.dedup();
            assert_eq!(ids.len(), opts.len(), "{cli:?} has duplicate ids");
            assert!(opts.iter().any(|o| o.id == "plan"), "{cli:?} lacks plan mode");
            for o in opts {
                assert_ne!(o.label, o.id, "{cli:?} {} label should be a Chinese name", o.id);
                assert!(
                    o.label.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                    "{cli:?} {} label should contain Chinese",
                    o.id
                );
                assert!(!o.desc.is_empty(), "{cli:?} {} missing description", o.id);
            }
        }
    }

    #[test]
    fn notos_defaults_are_writable_and_full_mapping_is_exact() {
        assert_eq!(default_id(CliKind::ClaudeCode), "acceptEdits");
        assert_eq!(default_id(CliKind::Codex), "workspace-write");
        assert_eq!(default_id(CliKind::KimiCode), "auto");
        assert_eq!(default_id(CliKind::OpenCode), "build");
        assert_eq!(full_id(CliKind::ClaudeCode), Some("bypassPermissions"));
        assert_eq!(full_id(CliKind::Codex), Some("danger-full-access"));
        assert_eq!(full_id(CliKind::KimiCode), Some("yolo"));
        assert_eq!(full_id(CliKind::OpenCode), None);
        for cli in ALL {
            match full_id(cli) {
                Some(full) => {
                    assert!(is_full_access(cli, full));
                    assert!(!is_full_access(cli, "plan"));
                }
                None => {
                    assert!(!is_full_access(cli, "build"));
                    assert!(!is_full_access(cli, "full"));
                }
            }
            assert!(!is_full_access(cli, "no-such-mode"));
            assert_eq!(post_plan_mode(cli), default_id(cli));
        }
    }

    #[test]
    fn normalize_handles_aliases_and_unknown() {
        assert_eq!(normalize(CliKind::ClaudeCode, "default"), "manual");
        assert_eq!(normalize(CliKind::OpenCode, ""), "build");
        assert_eq!(normalize(CliKind::ClaudeCode, "no-such-mode"), "acceptEdits");
        assert_eq!(normalize(CliKind::KimiCode, "no-such-mode"), "auto");
        assert_eq!(normalize(CliKind::OpenCode, "full"), "build");
        assert_eq!(normalize(CliKind::OpenCode, "plan"), "plan");
        assert_eq!(claude_flag("bypassPermissions"), "bypassPermissions");
    }

    #[test]
    fn opencode_has_no_virtual_full_mode() {
        let ids: Vec<&str> = options(CliKind::OpenCode).iter().map(|o| o.id).collect();
        assert_eq!(ids, vec!["build", "plan"]);
        assert!(options_for_frontend(CliKind::OpenCode).iter().all(|o| !o.full_access));
    }

    #[test]
    fn labels_are_chinese_names_for_native_ids() {
        assert_eq!(label(CliKind::ClaudeCode, "acceptEdits"), "自动编辑");
        assert_eq!(label(CliKind::ClaudeCode, "bypassPermissions"), "全权修改");
        assert_eq!(label(CliKind::Codex, "workspace-write"), "工作区可写");
        assert_eq!(label(CliKind::Codex, "danger-full-access"), "全权修改");
        assert_eq!(label(CliKind::KimiCode, "yolo"), "全权修改");
        assert_eq!(label(CliKind::OpenCode, "build"), "构建");
        assert_eq!(label(CliKind::OpenCode, "full"), "构建");
    }

    #[test]
    fn frontend_options_expose_chinese_labels_and_mark_default_plan_full() {
        for cli in ALL {
            let list = options_for_frontend(cli);
            assert_eq!(list.iter().filter(|o| o.default).count(), 1);
            assert_eq!(list.iter().filter(|o| o.plan).count(), 1);
            let full_count = list.iter().filter(|o| o.full_access).count();
            assert_eq!(full_count, if full_id(cli).is_some() { 1 } else { 0 });
            for o in &list {
                assert_ne!(o.label, o.id);
                assert!(o.label.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
            }
        }
    }

    #[test]
    fn rewrite_safe_modes_are_valid_and_not_full_access() {
        for cli in ALL {
            let safe = rewrite_safe_id(cli);
            assert!(
                options(cli).iter().any(|o| o.id == safe),
                "{cli:?} rewrite safe mode {safe} missing from options"
            );
            assert_eq!(normalize(cli, safe), safe);
            assert!(!is_full_access(cli, safe));
        }
    }
}
