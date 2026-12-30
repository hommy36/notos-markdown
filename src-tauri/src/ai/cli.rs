use crate::ai::types::{CliInfo, CliKind};
use crate::ai::util::which;
use std::path::PathBuf;
use std::process::Command;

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

/// 从 `--version` 输出中提取第一个版本号 token（如 `2.5.1`）。
/// 输出可能混入警告或错误文本（例如受限权限下的 PlatformError），找不到版本号时返回 None。
pub fn parse_version_output(text: &str) -> Option<String> {
    for line in text.lines() {
        for word in line.split_whitespace() {
            let token = word.trim_matches(|c: char| !(c.is_ascii_alphanumeric() || c == '.'));
            let bare = token
                .strip_prefix('v')
                .or_else(|| token.strip_prefix('V'))
                .unwrap_or(token);
            let mut count = 0usize;
            let mut valid = true;
            for part in bare.split('.') {
                count += 1;
                if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
                    valid = false;
                    break;
                }
            }
            if valid && count >= 2 {
                return Some(bare.to_string());
            }
        }
    }
    None
}

fn version_of(exe: &str) -> Option<String> {
    let is_shim = cfg!(windows) && (exe.to_ascii_lowercase().ends_with(".cmd") || exe.to_ascii_lowercase().ends_with(".bat"));
    let mut cmd = if is_shim {
        let mut c = Command::new("cmd");
        c.args(["/C", exe, "--version"]);
        c
    } else {
        let mut c = Command::new(exe);
        c.arg("--version");
        c
    };
    hidden(&mut cmd);
    let out = cmd.output().ok()?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    parse_version_output(&stdout).or_else(|| {
        let stderr = String::from_utf8_lossy(&out.stderr);
        parse_version_output(&stderr)
    })
}

/// Resolve the real OpenCode executable so no cmd.exe wrapper lingers as our child.
pub fn resolve_opencode_exe() -> Option<String> {
    if let Some(found) = which("opencode") {
        let s = found.to_string_lossy().to_string();
        if s.to_ascii_lowercase().ends_with(".exe") {
            return Some(s);
        }
        // npm shim (.cmd / .ps1 / shell script): read the shim to locate the native binary.
        if let Some(dir) = found.parent() {
            // Typical layout: <prefix>/opencode.cmd -> <prefix>/node_modules/@opencode/cli/bin/opencode.exe
            let cand = dir.join("node_modules").join("@opencode").join("cli").join("bin").join("opencode.exe");
            if cand.is_file() {
                return Some(cand.to_string_lossy().to_string());
            }
            if let Ok(text) = std::fs::read_to_string(&found) {
                for tok in text.split(|c: char| c == '"' || c == '\'' || c.is_whitespace() || c == '=' || c == ';') {
                    let t = tok.trim();
                    if t.to_ascii_lowercase().ends_with("opencode.exe") && std::path::Path::new(t).is_file() {
                        return Some(t.to_string());
                    }
                }
            }
        }
        return Some(s);
    }
    // Fallback: well-known npm global location.
    if let Ok(appdata) = std::env::var("APPDATA") {
        let cand = PathBuf::from(appdata)
            .join("npm")
            .join("node_modules")
            .join("@opencode")
            .join("cli")
            .join("bin")
            .join("opencode.exe");
        if cand.is_file() {
            return Some(cand.to_string_lossy().to_string());
        }
    }
    None
}

/// Resolve a CLI binary inside a given node_modules directory (global npm layout).
pub fn resolve_in_node_modules(npm: &std::path::Path, kind: CliKind) -> Option<String> {
    match kind {
        CliKind::ClaudeCode => {
            for rel in ["@anthropic-ai/claude-code/bin/claude.exe", "@anthropic-ai/claude-code/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe"] {
                let p = npm.join(rel);
                if p.is_file() { return Some(p.to_string_lossy().to_string()); }
            }
        }
        CliKind::Codex => {
            let base = npm.join("@openai");
            let cands = [
                npm.join("@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"),
                npm.join("@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"),
            ];
            for p in cands { if p.is_file() { return Some(p.to_string_lossy().to_string()); } }
            // bounded search for codex.exe under the @openai scope
            let mut stack = vec![(base, 0usize)];
            while let Some((dir, depth)) = stack.pop() {
                if depth > 8 { continue; }
                let Ok(rd) = std::fs::read_dir(&dir) else { continue };
                for e in rd.flatten() {
                    let p = e.path();
                    if p.is_dir() {
                        if depth < 8 { stack.push((p, depth + 1)); }
                    } else if p.file_name().and_then(|n| n.to_str()).map(|n| n.eq_ignore_ascii_case("codex.exe")).unwrap_or(false) {
                        return Some(p.to_string_lossy().to_string());
                    }
                }
            }
        }
        _ => {}
    }
    None
}

/// Resolve the real executable behind npm-installed CLIs so stdout pipes and kill() work reliably.
pub fn resolve_npm_cli(kind: CliKind) -> Option<String> {
    let appdata = std::env::var("APPDATA").ok()?;
    resolve_in_node_modules(&PathBuf::from(&appdata).join("npm").join("node_modules"), kind)
}

/// Resolve the executable for a CLI.
/// Order: a real .exe on PATH (native installer / volta / nvm) wins; a .cmd/.bat shim is
/// followed to the native binary next to it or in the global npm tree; then well-known install
/// locations; finally the raw PATH entry.
pub fn resolve_cli_exe(kind: CliKind) -> Option<String> {
    if kind == CliKind::OpenCode {
        return resolve_opencode_exe();
    }
    let from_path = which(kind.id()).map(|p| p.to_string_lossy().to_string());
    if let Some(p) = &from_path {
        if p.to_ascii_lowercase().ends_with(".exe") && std::path::Path::new(p).is_file() {
            return Some(p.clone());
        }
    }
    if let Some(p) = &from_path {
        let lower = p.to_ascii_lowercase();
        if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            if let Some(dir) = std::path::Path::new(p).parent() {
                if let Some(found) = resolve_in_node_modules(&dir.join("node_modules"), kind) {
                    return Some(found);
                }
            }
            // Fallback: scan the shim text for a referenced real .exe.
            if let Ok(text) = std::fs::read_to_string(p) {
                let want = format!("{}.exe", kind.id());
                for tok in text.split(|c: char| c == '"' || c == '\'' || c.is_whitespace() || c == '=' || c == ';' || c == '%' || c == '(' || c == ')') {
                    let t = tok.trim();
                    if t.to_ascii_lowercase().ends_with(&want) && std::path::Path::new(t).is_file() {
                        return Some(t.to_string());
                    }
                }
            }
        }
    }
    if let Some(p) = resolve_npm_cli(kind) {
        return Some(p);
    }
    if kind == CliKind::KimiCode {
        if let Some(p) = directories::BaseDirs::new()
            .map(|b| b.home_dir().join(".kimi-code").join("bin").join("kimi.exe"))
            .filter(|p| p.is_file())
        {
            return Some(p.to_string_lossy().to_string());
        }
    }
    from_path
}

pub fn detect_cli(kind: CliKind) -> CliInfo {
    let exe = resolve_cli_exe(kind);
    let version = exe.as_deref().and_then(version_of);
    CliInfo { kind, installed: exe.is_some(), exe, version }
}

pub fn detect_clis() -> Vec<CliInfo> {
    CliKind::all().into_iter().map(detect_cli).collect()
}

pub fn home_dir() -> PathBuf {
    directories::BaseDirs::new()
        .map(|b| b.home_dir().to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::parse_version_output;

    #[test]
    fn parses_common_version_outputs() {
        assert_eq!(parse_version_output("opencode v2.5.1\n").as_deref(), Some("2.5.1"));
        assert_eq!(parse_version_output("2.1.352 (Claude Code)").as_deref(), Some("2.1.352"));
        assert_eq!(parse_version_output("codex-cli 0.144.1").as_deref(), Some("0.144.1"));
        assert_eq!(parse_version_output("2.10.1").as_deref(), Some("2.10.1"));
    }

    #[test]
    fn skips_error_lines_and_finds_version() {
        let text = "PlatformError: PermissionDenied: FileSystem.open (C:\\Users\\x\\.local\\share\\opencode\\log\\opencode.log)\nopencode v2.5.1\n";
        assert_eq!(parse_version_output(text).as_deref(), Some("2.5.1"));
    }

    #[test]
    fn rejects_non_version_output() {
        let text = "PlatformError: PermissionDenied: FileSystem.open (C:\\Users\\x\\.local\\share\\opencode\\log\\opencode.log)";
        assert_eq!(parse_version_output(text), None);
        assert_eq!(parse_version_output(""), None);
        assert_eq!(parse_version_output("codex-cli dev"), None);
    }
}
