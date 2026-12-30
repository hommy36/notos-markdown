//! Read-only transcript history loaders for Claude Code, Codex CLI, and Kimi Code.

use super::claude::claude_tokens;
use super::codex::{codex_item_text, codex_usage};
use super::kimi::kimi_usage;
use super::{join_text, parse_iso_ms};
use crate::ai::types::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

fn home_dir() -> PathBuf {
    directories::BaseDirs::new()
        .map(|b| b.home_dir().to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn find_claude_file(session_id: &str) -> Option<PathBuf> {
    let root = home_dir().join(".claude").join("projects");
    let rd = std::fs::read_dir(&root).ok()?;
    for e in rd.flatten() {
        let cand = e.path().join(format!("{session_id}.jsonl"));
        if cand.is_file() {
            return Some(cand);
        }
    }
    // walk one more level just in case
    for e in std::fs::read_dir(&root).ok()?.flatten() {
        if let Ok(inner) = std::fs::read_dir(e.path()) {
            for f in inner.flatten() {
                if f.path().is_dir() {
                    let cand = f.path().join(format!("{session_id}.jsonl"));
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
    }
    None
}

pub fn load_claude_messages(session_id: &str) -> Vec<ChatMessage> {
    let Some(file) = find_claude_file(session_id) else { return Vec::new() };
    let Ok(text) = std::fs::read_to_string(&file) else { return Vec::new() };
    parse_claude_jsonl(&text)
}

pub fn parse_claude_jsonl(text: &str) -> Vec<ChatMessage> {
    let mut msgs: Vec<ChatMessage> = Vec::new();
    let mut by_assistant: HashMap<String, usize> = HashMap::new();
    let mut tools: HashMap<String, (usize, usize)> = HashMap::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("isSidechain").and_then(|b| b.as_bool()) == Some(true) {
            continue;
        }
        if v.get("isMeta").and_then(|b| b.as_bool()) == Some(true) {
            continue;
        }
        let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let ts = v.get("timestamp").and_then(|t| t.as_str()).and_then(parse_iso_ms).unwrap_or(0);
        let msg = v.get("message").cloned().unwrap_or(Value::Null);
        match ty {
            "assistant" => {
                let mid = msg.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                if mid.is_empty() {
                    continue;
                }
                let idx = if let Some(i) = by_assistant.get(&mid) {
                    *i
                } else {
                    let model = msg.get("model").and_then(|x| x.as_str()).map(|s| s.to_string());
                    let tokens = msg.get("usage").map(claude_tokens);
                    msgs.push(ChatMessage {
                        id: mid.clone(),
                        role: Role::Assistant,
                        created_at: ts,
                        completed_at: None,
                        parts: Vec::new(),
                        agent: None,
                        model,
                        provider: Some("anthropic".into()),
                        tokens,
                        cost: 0.0,
                        error: None,
                        finish: None,
                        attachments: Vec::new(),
                        changed_files: Vec::new(),
                    });
                    by_assistant.insert(mid.clone(), msgs.len() - 1);
                    msgs.len() - 1
                };
                let content = msg.get("content").and_then(|c| c.as_array()).cloned().unwrap_or_default();
                for c in content {
                    match c.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                        "text" => {
                            let t = c.get("text").and_then(|x| x.as_str()).unwrap_or("");
                            if !t.trim().is_empty() {
                                msgs[idx].parts.push(Part::Text { text: t.to_string() });
                            }
                        }
                        "thinking" => {
                            let t = c.get("thinking").and_then(|x| x.as_str()).unwrap_or("");
                            if !t.trim().is_empty() {
                                msgs[idx].parts.push(Part::Reasoning { text: t.to_string() });
                            }
                        }
                        "tool_use" => {
                            let id = c.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            if id.is_empty() || msgs[idx].parts.iter().any(|p| matches!(p, Part::Tool(tp) if tp.id == id)) {
                                continue;
                            }
                            let name = c.get("name").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
                            let input = c.get("input").cloned().unwrap_or(json!({}));
                            let pi = msgs[idx].parts.len();
                            msgs[idx].parts.push(Part::Tool(ToolPart {
                                id: id.clone(),
                                name,
                                status: ToolStatus::Running,
                                input,
                                output: String::new(),
                                error: None,
                                metadata: Value::Null,
                                created_at: Some(ts),
                                completed_at: None,
                            }));
                            tools.insert(id, (idx, pi));
                        }
                        _ => {}
                    }
                }
                if let Some(sr) = msg.get("stop_reason").and_then(|x| x.as_str()) {
                    msgs[idx].finish = Some(sr.to_string());
                    if sr != "tool_use" {
                        msgs[idx].completed_at = Some(ts);
                    }
                }
            }
            "user" => {
                let content = msg.get("content").cloned().unwrap_or(Value::Null);
                let mut texts: Vec<String> = Vec::new();
                match &content {
                    Value::String(s) => texts.push(s.clone()),
                    Value::Array(items) => {
                        for it in items {
                            match it.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                                "text" => {
                                    if let Some(t) = it.get("text").and_then(|x| x.as_str()) {
                                        texts.push(t.to_string());
                                    }
                                }
                                "tool_result" => {
                                    let tid = it.get("tool_use_id").and_then(|x| x.as_str()).unwrap_or("");
                                    let is_err = it.get("is_error").and_then(|x| x.as_bool()).unwrap_or(false);
                                    let out = it.get("content").map(join_text).unwrap_or_default();
                                    if let Some((mi, pi)) = tools.get(tid).copied() {
                                        if let Some(Part::Tool(tp)) = msgs.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                                            tp.output = out.clone();
                                            tp.status = if is_err { ToolStatus::Error } else { ToolStatus::Completed };
                                            if is_err {
                                                tp.error = Some(out);
                                            }
                                            tp.completed_at = Some(ts);
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    _ => {}
                }
                let joined = texts.join("\n").trim().to_string();
                if !joined.is_empty()
                    && !joined.starts_with("<command-")
                    && !joined.starts_with("<local-command")
                    && !joined.starts_with("Caveat:")
                    && !joined.contains("<command-name>")
                {
                    let id = v
                        .get("uuid")
                        .and_then(|x| x.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| format!("claude-user-{}", msgs.len()));
                    msgs.push(ChatMessage {
                        id,
                        role: Role::User,
                        created_at: ts,
                        completed_at: None,
                        parts: vec![Part::Text { text: joined }],
                        agent: None,
                        model: None,
                        provider: None,
                        tokens: None,
                        cost: 0.0,
                        error: None,
                        finish: None,
                        attachments: Vec::new(),
                        changed_files: Vec::new(),
                    });
                }
            }
            _ => {}
        }
    }
    settle_history(&mut msgs);
    msgs
}

fn walk_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 7 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            walk_files(&p, depth + 1, out);
        } else if p.extension().and_then(|x| x.to_str()) == Some("jsonl") {
            out.push(p);
        }
    }
}

fn find_codex_file(session_id: &str) -> Option<PathBuf> {
    let root = home_dir().join(".codex").join("sessions");
    let mut files = Vec::new();
    walk_files(&root, 0, &mut files);
    files.sort_by(|a, b| {
        b.metadata()
            .and_then(|m| m.modified())
            .ok()
            .cmp(&a.metadata().and_then(|m| m.modified()).ok())
    });
    for f in &files {
        if let Some(name) = f.file_name().and_then(|n| n.to_str()) {
            if name.contains(session_id) {
                return Some(f.clone());
            }
        }
    }
    // fallback: inspect the first line (session_meta) of the newest files
    for f in files.iter().take(80) {
        if let Ok(file) = std::fs::File::open(f) {
            let mut reader = BufReader::new(file);
            let mut first = String::new();
            if reader.read_line(&mut first).is_ok() && first.contains(session_id) {
                return Some(f.clone());
            }
        }
    }
    None
}

pub fn load_codex_messages(session_id: &str) -> Vec<ChatMessage> {
    let Some(file) = find_codex_file(session_id) else { return Vec::new() };
    let Ok(text) = std::fs::read_to_string(&file) else { return Vec::new() };
    parse_codex_jsonl(&text)
}

fn parse_codex_exit_code(v: &Value, text: &str) -> Option<i64> {
    if let Some(code) = v.pointer("/metadata/exit_code").and_then(|x| x.as_i64()) {
        return Some(code);
    }
    if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            if let Some(code) = parsed.pointer("/metadata/exit_code").and_then(|x| x.as_i64()) {
                return Some(code);
            }
        }
    }
    if let Some(idx) = text.find("Process exited with code ") {
        let rest = &text[idx + "Process exited with code ".len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '-').collect();
        if let Ok(code) = digits.parse::<i64>() {
            return Some(code);
        }
    }
    None
}

pub fn parse_codex_jsonl(text: &str) -> Vec<ChatMessage> {
    let mut msgs: Vec<ChatMessage> = Vec::new();
    let mut container: Option<usize> = None;
    let mut tools: HashMap<String, (usize, usize)> = HashMap::new();
    let mut saw_response_items = false;
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let ts = v.get("timestamp").and_then(|t| t.as_str()).and_then(parse_iso_ms).unwrap_or(0);
        let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let p = v.get("payload").cloned().unwrap_or(Value::Null);
        match ty {
            "event_msg" => {
                let pt = p.get("type").and_then(|x| x.as_str()).unwrap_or("");
                match pt {
                    "user_message" => {
                        if let Some(m) = p.get("message").and_then(|x| x.as_str()) {
                            let t = m.trim();
                            if !t.is_empty() {
                                msgs.push(ChatMessage {
                                    id: format!("codex-user-{}", msgs.len()),
                                    role: Role::User,
                                    created_at: ts,
                                    completed_at: None,
                                    parts: vec![Part::Text { text: t.to_string() }],
                                    agent: None,
                                    model: None,
                                    provider: None,
                                    tokens: None,
                                    cost: 0.0,
                                    error: None,
                                    finish: None,
                                    attachments: Vec::new(),
                                    changed_files: Vec::new(),
                                });
                            }
                        }
                    }
                    "agent_message" if !saw_response_items => {
                        if let Some(t) = p.get("message").and_then(|x| x.as_str()) {
                            if !t.trim().is_empty() {
                                msgs.push(ChatMessage {
                                    id: format!("codex-agent-{}", msgs.len()),
                                    role: Role::Assistant,
                                    created_at: ts,
                                    completed_at: Some(ts),
                                    parts: vec![Part::Text { text: t.to_string() }],
                                    agent: None,
                                    model: None,
                                    provider: Some("openai".into()),
                                    tokens: None,
                                    cost: 0.0,
                                    error: None,
                                    finish: None,
                                    attachments: Vec::new(),
                                    changed_files: Vec::new(),
                                });
                                container = None;
                            }
                        }
                    }
                    "token_count" => {
                        let u = p.pointer("/info/last_token_usage").or_else(|| p.pointer("/info/total_token_usage"));
                        if let Some(uv) = u {
                            let parsed = codex_usage(uv);
                            if parsed.total() > 0 {
                                if let Some(last) = msgs.iter_mut().rev().find(|m| m.role == Role::Assistant && m.tokens.is_none()) {
                                    last.tokens = Some(parsed);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            "response_item" => {
                saw_response_items = true;
                let pt = p.get("type").and_then(|x| x.as_str()).unwrap_or("");
                match pt {
                    "message" if p.get("role").and_then(|x| x.as_str()) == Some("assistant") => {
                        let text = p.get("content").map(join_text).unwrap_or_default();
                        if text.trim().is_empty() {
                            continue;
                        }
                        let id = p
                            .get("id")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("codex-agent-{}", msgs.len()));
                        msgs.push(ChatMessage {
                            id,
                            role: Role::Assistant,
                            created_at: ts,
                            completed_at: Some(ts),
                            parts: vec![Part::Text { text }],
                            agent: None,
                            model: None,
                            provider: Some("openai".into()),
                            tokens: None,
                            cost: 0.0,
                            error: None,
                            finish: None,
                            attachments: Vec::new(),
                            changed_files: Vec::new(),
                        });
                        container = None;
                    }
                    "reasoning" => {
                        let text = codex_item_text(&p);
                        if text.trim().is_empty() {
                            continue;
                        }
                        let mi = ensure_hist_container(&mut msgs, &mut container, ts);
                        msgs[mi].parts.push(Part::Reasoning { text });
                    }
                    "function_call" | "custom_tool_call" => {
                        let mi = ensure_hist_container(&mut msgs, &mut container, ts);
                        let name = p.get("name").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
                        let cid = p.get("call_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        if cid.is_empty() {
                            continue;
                        }
                        let input = if pt == "function_call" {
                            p.get("arguments")
                                .and_then(|x| x.as_str())
                                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                                .unwrap_or_else(|| json!({}))
                        } else {
                            let raw = p.get("input").and_then(|x| x.as_str()).unwrap_or("");
                            serde_json::from_str::<Value>(raw)
                                .ok()
                                .filter(|x| x.is_object())
                                .unwrap_or_else(|| {
                                    if matches!(name.as_str(), "exec" | "shell" | "bash") {
                                        json!({ "command": raw })
                                    } else {
                                        json!({ "input": raw })
                                    }
                                })
                        };
                        let pi = msgs[mi].parts.len();
                        msgs[mi].parts.push(Part::Tool(ToolPart {
                            id: cid.clone(),
                            name,
                            status: ToolStatus::Running,
                            input,
                            output: String::new(),
                            error: None,
                            metadata: Value::Null,
                            created_at: Some(ts),
                            completed_at: None,
                        }));
                        tools.insert(cid, (mi, pi));
                    }
                    "function_call_output" | "custom_tool_call_output" => {
                        let cid = p.get("call_id").and_then(|x| x.as_str()).unwrap_or("");
                        let raw_out = p.get("output").unwrap_or(&Value::Null);
                        let out = join_text(raw_out);
                        let exit_code = parse_codex_exit_code(raw_out, &out);
                        let is_err = exit_code.map(|c| c != 0).unwrap_or(false);
                        if let Some((mi, pi)) = tools.get(cid).copied() {
                            if let Some(Part::Tool(tp)) = msgs.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                                tp.output = out;
                                if is_err {
                                    tp.status = ToolStatus::Error;
                                    tp.error = exit_code.map(|c| format!("exit code {c}"));
                                } else {
                                    tp.status = ToolStatus::Completed;
                                }
                                tp.completed_at = Some(ts);
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    settle_history(&mut msgs);
    msgs
}

fn ensure_hist_container(msgs: &mut Vec<ChatMessage>, container: &mut Option<usize>, ts: i64) -> usize {
    if let Some(i) = *container {
        if i < msgs.len() && msgs[i].role == Role::Assistant {
            return i;
        }
    }
    msgs.push(ChatMessage {
        id: format!("codex-step-{}", msgs.len()),
        role: Role::Assistant,
        created_at: ts,
        completed_at: Some(ts),
        parts: Vec::new(),
        agent: None,
        model: None,
        provider: Some("openai".into()),
        tokens: None,
        cost: 0.0,
        error: None,
        finish: None,
        attachments: Vec::new(),
        changed_files: Vec::new(),
    });
    let i = msgs.len() - 1;
    *container = Some(i);
    i
}

pub(super) fn find_kimi_wire(session_id: &str) -> Option<PathBuf> {
    let root = home_dir().join(".kimi-code").join("sessions");
    let rd = std::fs::read_dir(&root).ok()?;
    for e in rd.flatten() {
        let p = e.path().join(session_id).join("agents").join("main").join("wire.jsonl");
        if p.is_file() {
            return Some(p);
        }
        // also check nested session dirs
        if let Ok(inner) = std::fs::read_dir(e.path()) {
            for s in inner.flatten() {
                let p = s.path().join("agents").join("main").join("wire.jsonl");
                if s.path().file_name().and_then(|n| n.to_str()) == Some(session_id) && p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

pub fn load_kimi_messages(session_id: &str) -> Vec<ChatMessage> {
    let Some(wire) = find_kimi_wire(session_id) else { return Vec::new() };
    let Ok(text) = std::fs::read_to_string(&wire) else { return Vec::new() };
    parse_kimi_jsonl(&text)
}

pub fn parse_kimi_jsonl(text: &str) -> Vec<ChatMessage> {
    let mut msgs: Vec<ChatMessage> = Vec::new();
    let mut cur: Option<usize> = None;
    let mut tools: HashMap<String, (usize, usize)> = HashMap::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let ts = v.get("time").and_then(|t| t.as_i64()).unwrap_or(0);
        match ty {
            "context.append_message" => {
                let m = v.get("message").cloned().unwrap_or(Value::Null);
                let role = m.get("role").and_then(|x| x.as_str()).unwrap_or("");
                let origin = m.pointer("/origin/kind").and_then(|x| x.as_str()).unwrap_or("");
                if role == "user" && origin == "user" {
                    let text = m.get("content").map(join_text).unwrap_or_default();
                    let t = text.trim();
                    if t.is_empty() || t.starts_with("<system-reminder>") {
                        continue;
                    }
                    let id = m
                        .get("id")
                        .and_then(|x| x.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| format!("kimi-user-{}", msgs.len()));
                    msgs.push(ChatMessage {
                        id,
                        role: Role::User,
                        created_at: ts,
                        completed_at: None,
                        parts: vec![Part::Text { text: t.to_string() }],
                        agent: None,
                        model: None,
                        provider: None,
                        tokens: None,
                        cost: 0.0,
                        error: None,
                        finish: None,
                        attachments: Vec::new(),
                        changed_files: Vec::new(),
                    });
                    cur = None;
                }
            }
            "context.append_loop_event" => {
                let e = v.get("event").cloned().unwrap_or(Value::Null);
                let et = e.get("type").and_then(|x| x.as_str()).unwrap_or("");
                match et {
                    "step.begin" => {
                        cur = None;
                    }
                    "content.part" => {
                        let part = e.get("part").cloned().unwrap_or(Value::Null);
                        let pt = part.get("type").and_then(|x| x.as_str()).unwrap_or("");
                        let mi = ensure_kimi_cur(&mut msgs, &mut cur, &e, ts);
                        match pt {
                            "text" => {
                                let t = part.get("text").and_then(|x| x.as_str()).unwrap_or("");
                                if !t.trim().is_empty() {
                                    msgs[mi].parts.push(Part::Text { text: t.to_string() });
                                }
                            }
                            "think" => {
                                let t = part.get("think").and_then(|x| x.as_str()).unwrap_or("");
                                if !t.trim().is_empty() {
                                    msgs[mi].parts.push(Part::Reasoning { text: t.to_string() });
                                }
                            }
                            _ => {}
                        }
                    }
                    "tool.call" => {
                        let mi = ensure_kimi_cur(&mut msgs, &mut cur, &e, ts);
                        let id = e.get("toolCallId").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        let name = e.get("name").and_then(|x| x.as_str()).unwrap_or("tool").to_string();
                        let input = e.get("args").cloned().filter(|x| x.is_object()).unwrap_or_else(|| json!({}));
                        let pi = msgs[mi].parts.len();
                        msgs[mi].parts.push(Part::Tool(ToolPart {
                            id: id.clone(),
                            name,
                            status: ToolStatus::Running,
                            input,
                            output: String::new(),
                            error: None,
                            metadata: Value::Null,
                            created_at: Some(ts),
                            completed_at: None,
                        }));
                        if !id.is_empty() {
                            tools.insert(id, (mi, pi));
                        }
                    }
                    "tool.result" => {
                        let id = e.get("toolCallId").and_then(|x| x.as_str()).unwrap_or("");
                        let res = e.get("result").cloned().unwrap_or(Value::Null);
                        let out = res
                            .get("output")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| join_text(&res));
                        let is_err = res.get("isError").and_then(|x| x.as_bool()).unwrap_or(false)
                            || res.get("is_error").and_then(|x| x.as_bool()).unwrap_or(false);
                        if let Some((mi, pi)) = tools.get(id).copied() {
                            if let Some(Part::Tool(tp)) = msgs.get_mut(mi).and_then(|m| m.parts.get_mut(pi)) {
                                tp.output = out.clone();
                                tp.status = if is_err { ToolStatus::Error } else { ToolStatus::Completed };
                                if is_err {
                                    tp.error = Some(out);
                                }
                                tp.completed_at = Some(ts);
                            }
                        }
                    }
                    "step.end" => {
                        if let Some(mi) = cur {
                            if let Some(u) = e.get("usage") {
                                msgs[mi].tokens = Some(kimi_usage(u));
                            }
                            let fr = e.get("finishReason").and_then(|x| x.as_str()).unwrap_or("");
                            if fr == "end_turn" || fr == "stop" || fr == "length" {
                                msgs[mi].completed_at = Some(ts);
                            }
                            msgs[mi].finish = Some(fr.to_string());
                        }
                        cur = None;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    settle_history(&mut msgs);
    msgs
}

fn ensure_kimi_cur(msgs: &mut Vec<ChatMessage>, cur: &mut Option<usize>, e: &Value, ts: i64) -> usize {
    if let Some(i) = *cur {
        if i < msgs.len() {
            return i;
        }
    }
    let id = e
        .get("stepUuid")
        .and_then(|x| x.as_str())
        .map(|s| format!("kimi-{s}"))
        .unwrap_or_else(|| format!("kimi-step-{}", msgs.len()));
    if let Some(i) = msgs.iter().position(|m| m.id == id) {
        *cur = Some(i);
        return i;
    }
    msgs.push(ChatMessage {
        id,
        role: Role::Assistant,
        created_at: ts,
        completed_at: None,
        parts: Vec::new(),
        agent: None,
        model: None,
        provider: Some("moonshot".into()),
        tokens: None,
        cost: 0.0,
        error: None,
        finish: None,
        attachments: Vec::new(),
        changed_files: Vec::new(),
    });
    let i = msgs.len() - 1;
    *cur = Some(i);
    i
}

/// History is settled: tools without a recorded result are shown as completed, and the tail is capped.
fn settle_history(msgs: &mut Vec<ChatMessage>) {
    for m in msgs.iter_mut() {
        for p in m.parts.iter_mut() {
            if let Part::Tool(tp) = p {
                if tp.status == ToolStatus::Running || tp.status == ToolStatus::Pending {
                    tp.status = ToolStatus::Completed;
                }
            }
        }
        if m.role == Role::Assistant && m.completed_at.is_none() {
            m.completed_at = Some(m.created_at);
        }
    }
    if msgs.len() > 400 {
        let drop = msgs.len() - 400;
        msgs.drain(0..drop);
    }
}

/// Load history for any supported CLI session (opencode is loaded via its HTTP API).
pub fn load_cli_history(cli: CliKind, session_id: &str) -> Vec<ChatMessage> {
    match cli {
        CliKind::ClaudeCode => load_claude_messages(session_id),
        CliKind::Codex => load_codex_messages(session_id),
        CliKind::KimiCode => load_kimi_messages(session_id),
        CliKind::OpenCode | CliKind::Direct => Vec::new(),
    }
}
