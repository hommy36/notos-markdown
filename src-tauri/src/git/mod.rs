//! 轻量 Git 集成核心（C2）。
//!
//! 所有命令一律通过 `tokio::process::Command::new("git")` 参数数组执行，
//! 禁止 shell 拼接；Windows 下设置 `CREATE_NO_WINDOW` 避免闪出控制台窗口。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::process::Command;

use crate::commands::strip_verbatim_prefix;

/// 本地 Git 操作超时时间。
pub const LOCAL_TIMEOUT: Duration = Duration::from_secs(15);
/// 远端操作（pull / push）超时时间。
pub const REMOTE_TIMEOUT: Duration = Duration::from_secs(60);

/// Git 仓库概览信息。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct GitRepoInfo {
    pub is_repo: bool,
    pub git_available: bool,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

impl GitRepoInfo {
    pub fn not_repo(git_available: bool) -> Self {
        Self {
            is_repo: false,
            git_available,
            repo_root: None,
            branch: None,
            ahead: 0,
            behind: 0,
        }
    }
}

/// 单个文件的 Git 变更状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct GitFileStatus {
    /// 相对工作区根目录的路径（统一 `/` 分隔）。
    pub rel_path: String,
    /// 绝对路径（与当前平台格式一致）。
    pub abs_path: String,
    /// `"M" | "A" | "D" | "R" | "U"`
    pub code: String,
    pub staged: bool,
    pub unstaged: bool,
}

/// Git 命令执行结果。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct GitCommandOutput {
    pub ok: bool,
    pub summary: String,
    pub stdout: String,
    pub stderr: String,
}

/// 原始命令输出。
pub struct RawOutput {
    pub status: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// 调用 `git`，禁止交互式凭据弹窗与 shell 拼接。
pub async fn run_git(cwd: &Path, args: &[&str], timeout: Duration) -> Result<RawOutput, String> {
    run_git_inner(cwd, args, timeout, None).await
}

async fn run_git_inner(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    ceiling_dir: Option<&Path>,
) -> Result<RawOutput, String> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(ceiling) = ceiling_dir {
        cmd.env("GIT_CEILING_DIRECTORIES", ceiling);
    }
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW
        cmd.creation_flags(0x0800_0000);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 git：{e}"))?;

    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| format!("git 命令超时（{}s）", timeout.as_secs()))?
        .map_err(|e| format!("等待 git 执行失败：{e}"))?;

    Ok(RawOutput {
        status: output.status.code().unwrap_or(-1),
        stdout: output.stdout,
        stderr: output.stderr,
    })
}

/// 检查当前环境是否安装并可执行 `git`。
pub async fn is_git_available(cwd: &Path) -> bool {
    run_git(cwd, &["--version"], Duration::from_secs(5))
        .await
        .map(|o| o.status == 0)
        .unwrap_or(false)
}

/// 查询 `root` 所在 Git 仓库的概览信息；非 Git 目录或无 git 时平静返回 `is_repo: false`。
pub async fn repo_info(root: &Path) -> GitRepoInfo {
    repo_info_inner(root, None).await
}

async fn repo_info_inner(root: &Path, ceiling_dir: Option<&Path>) -> GitRepoInfo {
    let Ok(out) = run_git_inner(root, &["rev-parse", "--show-toplevel"], LOCAL_TIMEOUT, ceiling_dir).await else {
        return GitRepoInfo::not_repo(false);
    };
    if out.status != 0 {
        let available = is_git_available(root).await;
        return GitRepoInfo::not_repo(available);
    }
    let top_raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if top_raw.is_empty() {
        return GitRepoInfo::not_repo(true);
    }
    let repo_root = strip_verbatim_prefix(PathBuf::from(top_raw));

    // 获取分支名（含 detached HEAD / unborn HEAD 兜底）
    let branch = match run_git(&repo_root, &["symbolic-ref", "--short", "HEAD"], LOCAL_TIMEOUT).await {
        Ok(b) if b.status == 0 => {
            let name = String::from_utf8_lossy(&b.stdout).trim().to_string();
            if name.is_empty() { None } else { Some(name) }
        }
        _ => match run_git(&repo_root, &["rev-parse", "--short", "HEAD"], LOCAL_TIMEOUT).await {
            Ok(h) if h.status == 0 => {
                let hash = String::from_utf8_lossy(&h.stdout).trim().to_string();
                if hash.is_empty() { None } else { Some(format!("HEAD@{hash}")) }
            }
            _ => Some("未提交".to_string()),
        },
    };

    let (ahead, behind) = match run_git(
        &repo_root,
        &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
        LOCAL_TIMEOUT,
    )
    .await
    {
        Ok(ab) if ab.status == 0 => parse_ahead_behind(&String::from_utf8_lossy(&ab.stdout)),
        _ => (0, 0),
    };

    GitRepoInfo {
        is_repo: true,
        git_available: true,
        repo_root: Some(repo_root.to_string_lossy().to_string()),
        branch,
        ahead,
        behind,
    }
}

fn parse_ahead_behind(text: &str) -> (u32, u32) {
    let mut parts = text.split_whitespace();
    let behind = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    let ahead = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    (ahead, behind)
}

/// 将目标路径转换为相对 `repo_root` 的 `/` 分隔路径。
pub fn relative_posix(repo_root: &Path, target: &Path) -> Result<String, String> {
    let rel = target
        .strip_prefix(repo_root)
        .map_err(|_| "文件不在当前 Git 仓库内".to_string())?;
    let s = rel.to_string_lossy().replace('\\', "/");
    if s.is_empty() {
        return Err("无效的相对路径".to_string());
    }
    Ok(s)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawPorcelainEntry {
    pub repo_rel_path: String,
    pub code: String,
    pub staged: bool,
    pub unstaged: bool,
}

fn map_status_code(x: char, y: char) -> (&'static str, bool, bool) {
    if x == '?' && y == '?' {
        return ("U", false, true);
    }
    let staged = x != ' ' && x != '?';
    let unstaged = y != ' ' && y != '?';
    let primary = if unstaged { y } else { x };
    let code = match primary {
        'A' => "A",
        'D' => "D",
        'R' | 'C' => "R",
        'U' => "U",
        _ => "M",
    };
    (code, staged, unstaged)
}

/// 解析 `git -c core.quotepath=false status --porcelain=v1 -uall -z` 的 NUL 分隔输出。
pub fn parse_porcelain_z(bytes: &[u8]) -> Vec<RawPorcelainEntry> {
    let mut out = Vec::new();
    let parts: Vec<&[u8]> = bytes.split(|b| *b == 0).collect();
    let mut i = 0;
    while i < parts.len() {
        let chunk = parts[i];
        i += 1;
        if chunk.len() < 4 {
            continue;
        }
        let line = String::from_utf8_lossy(chunk);
        let mut chars = line.chars();
        let (Some(x), Some(y), Some(' ')) = (chars.next(), chars.next(), chars.next()) else {
            continue;
        };
        if x == '!' && y == '!' {
            continue;
        }
        let rest: String = chars.collect();
        // `-z` 模式下 R/C 记录紧跟一个旧路径项，需要跳过
        if (x == 'R' || x == 'C' || y == 'R' || y == 'C') && i < parts.len() {
            i += 1;
        }
        let (code, staged, unstaged) = map_status_code(x, y);
        out.push(RawPorcelainEntry {
            repo_rel_path: rest.replace('\\', "/"),
            code: code.to_string(),
            staged,
            unstaged,
        });
    }
    out
}

/// 查询当前工作区内的 Git 变更文件列表。
pub async fn status(root: &Path) -> Result<Vec<GitFileStatus>, String> {
    let info = repo_info(root).await;
    if !info.is_repo {
        return Ok(Vec::new());
    }
    let repo_root = PathBuf::from(info.repo_root.unwrap_or_default());
    let out = run_git(
        &repo_root,
        &["-c", "core.quotepath=false", "status", "--porcelain=v1", "-uall", "-z"],
        LOCAL_TIMEOUT,
    )
    .await?;
    if out.status != 0 {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let entries = parse_porcelain_z(&out.stdout);
    let mut result = Vec::new();
    for entry in entries {
        let mut abs = repo_root.clone();
        for seg in entry.repo_rel_path.split('/') {
            if !seg.is_empty() {
                abs.push(seg);
            }
        }
        let Ok(rel_to_ws) = abs.strip_prefix(root) else {
            continue;
        };
        result.push(GitFileStatus {
            rel_path: rel_to_ws.to_string_lossy().replace('\\', "/"),
            abs_path: strip_verbatim_prefix(abs).to_string_lossy().to_string(),
            code: entry.code,
            staged: entry.staged,
            unstaged: entry.unstaged,
        });
    }
    Ok(result)
}

/// 读取文件在 `HEAD` 提交中的内容；未跟踪或新仓库无 HEAD 时返回空字符串。
pub async fn file_head(repo_root: &Path, target: &Path) -> Result<String, String> {
    let rel = relative_posix(repo_root, target)?;
    let spec = format!("HEAD:{rel}");
    let out = run_git(repo_root, &["show", &spec], LOCAL_TIMEOUT).await?;
    if out.status != 0 {
        return Ok(String::new());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// 丢弃单个文件的更改：
/// - 若存在于 `HEAD`，执行 `git reset HEAD -- <rel>` + `git checkout -- <rel>`；
/// - 若不存在于 `HEAD`（未跟踪或新暂存文件），取消暂存并经回收站移除。
pub async fn discard_file(repo_root: &Path, target: &Path) -> Result<(), String> {
    let rel = relative_posix(repo_root, target)?;
    let spec = format!("HEAD:{rel}");
    let in_head = run_git(repo_root, &["cat-file", "-e", &spec], LOCAL_TIMEOUT)
        .await
        .map(|o| o.status == 0)
        .unwrap_or(false);

    // 先取消可能存在的暂存状态（空仓库或未暂存时会返回非 0，忽略）
    let _ = run_git(repo_root, &["reset", "HEAD", "--", &rel], LOCAL_TIMEOUT).await;

    if in_head {
        let out = run_git(repo_root, &["checkout", "--", &rel], LOCAL_TIMEOUT).await?;
        if out.status != 0 {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "恢复文件失败".to_string()
            } else {
                err
            });
        }
        Ok(())
    } else if target.exists() {
        trash::delete(target).map_err(|e| format!("移入回收站失败：{e}"))
    } else {
        Ok(())
    }
}

/// 暂存并提交指定文件列表。
pub async fn commit_files(
    repo_root: &Path,
    targets: &[PathBuf],
    message: &str,
) -> Result<GitCommandOutput, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("提交说明不能为空".to_string());
    }
    if targets.is_empty() {
        return Err("请至少勾选一个要提交的文件".to_string());
    }
    let mut rels = Vec::with_capacity(targets.len());
    for target in targets {
        rels.push(relative_posix(repo_root, target)?);
    }

    let mut add_args: Vec<&str> = vec!["add", "--"];
    for rel in &rels {
        add_args.push(rel.as_str());
    }
    let add_out = run_git(repo_root, &add_args, LOCAL_TIMEOUT).await?;
    if add_out.status != 0 {
        let stderr = String::from_utf8_lossy(&add_out.stderr).trim().to_string();
        return Ok(GitCommandOutput {
            ok: false,
            summary: if stderr.is_empty() { "git add 失败".to_string() } else { stderr.clone() },
            stdout: String::from_utf8_lossy(&add_out.stdout).to_string(),
            stderr,
        });
    }

    let mut commit_args: Vec<&str> = vec!["commit", "-m", trimmed, "--"];
    for rel in &rels {
        commit_args.push(rel.as_str());
    }
    let out = run_git(repo_root, &commit_args, LOCAL_TIMEOUT).await?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let ok = out.status == 0;
    let summary = if ok {
        stdout.lines().next().unwrap_or("已提交").to_string()
    } else if !stderr.is_empty() {
        stderr.clone()
    } else {
        stdout.clone()
    };
    Ok(GitCommandOutput {
        ok,
        summary,
        stdout,
        stderr,
    })
}

/// 在仓库根目录执行 `git pull` 或 `git push`。
pub async fn run_remote(repo_root: &Path, subcommand: &str) -> Result<GitCommandOutput, String> {
    let args = match subcommand {
        "pull" => ["pull"],
        "push" => ["push"],
        _ => return Err("不支持的 Git 操作".to_string()),
    };
    let out = run_git(repo_root, &args, REMOTE_TIMEOUT).await?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let ok = out.status == 0;
    let summary = if ok {
        stdout
            .lines()
            .next()
            .or_else(|| stderr.lines().next())
            .unwrap_or(if subcommand == "pull" { "已拉取" } else { "已推送" })
            .to_string()
    } else if !stderr.is_empty() {
        stderr.clone()
    } else if !stdout.is_empty() {
        stdout.clone()
    } else {
        format!("git {subcommand} 失败")
    };
    Ok(GitCommandOutput {
        ok,
        summary,
        stdout,
        stderr,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn parses_porcelain_z_entries() {
        let raw = b" M docs/a.md\0A  new.md\0MM both.md\0D  gone.md\0?? \xe4\xb8\xad\xe6\x96\x87 \xe7\xac\x94\xe8\xae\xb0.md\0R  new_name.md\0old_name.md\0!! ignored.tmp\0";
        let entries = parse_porcelain_z(raw);
        assert_eq!(entries.len(), 6);
        assert_eq!(
            entries[0],
            RawPorcelainEntry {
                repo_rel_path: "docs/a.md".into(),
                code: "M".into(),
                staged: false,
                unstaged: true,
            }
        );
        assert_eq!(entries[1].code, "A");
        assert!(entries[1].staged && !entries[1].unstaged);
        assert_eq!(entries[2].code, "M");
        assert!(entries[2].staged && entries[2].unstaged);
        assert_eq!(entries[3].code, "D");
        assert_eq!(entries[4].repo_rel_path, "中文 笔记.md");
        assert_eq!(entries[4].code, "U");
        assert_eq!(entries[5].repo_rel_path, "new_name.md");
        assert_eq!(entries[5].code, "R");
    }

    #[tokio::test]
    async fn non_git_dir_returns_is_repo_false() {
        let dir = test_temp_dir("git-non-repo");
        // 测试临时目录在受限环境下可能回退到仓库内部的 target/ 下，用 GIT_CEILING_DIRECTORIES 隔离父仓库
        let info = repo_info_inner(&dir, dir.parent()).await;
        assert!(!info.is_repo);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn git_lifecycle_status_head_and_discard() {
        let dir = test_temp_dir("git-lifecycle");
        if !is_git_available(&dir).await {
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        assert_eq!(run_git(&dir, &["init"], LOCAL_TIMEOUT).await.unwrap().status, 0);
        let _ = run_git(&dir, &["config", "core.autocrlf", "false"], LOCAL_TIMEOUT).await;
        let _ = run_git(&dir, &["config", "user.email", "test@example.com"], LOCAL_TIMEOUT).await;
        let _ = run_git(&dir, &["config", "user.name", "Notos Test"], LOCAL_TIMEOUT).await;

        let file = dir.join("note.md");
        std::fs::write(&file, "# original\n").unwrap();

        let commit = commit_files(&dir, &[file.clone()], "init").await.unwrap();
        assert!(commit.ok, "commit failed: {}", commit.stderr);

        // 修改后应检测出 M，且 HEAD 返回原内容
        std::fs::write(&file, "# modified\n").unwrap();
        let st = status(&dir).await.unwrap();
        assert_eq!(st.len(), 1);
        assert_eq!(st[0].code, "M");
        assert_eq!(st[0].rel_path, "note.md");
        assert_eq!(file_head(&dir, &file).await.unwrap(), "# original\n");

        // 丢弃更改后恢复为原内容
        discard_file(&dir, &file).await.unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "# original\n");
        assert!(status(&dir).await.unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
