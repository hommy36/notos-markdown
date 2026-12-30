//! 索引库的只读查询与链接解析。
//!
//! 片段（snippet / context）不依赖 FTS 的 `snippet()`：中文切分后 FTS 片段不可用，
//! 因此命中文件后重新读盘，在 Rust 侧按行扫描出带行号的片段。

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection, OptionalExtension};

use super::segment;
use super::{FileEntry, GraphData, GraphEdge, GraphNode, LinkRef, SearchHit, TagCount};

/// 单个文件最多返回的片段数。
pub const MAX_HITS_PER_FILE: usize = 3;
/// 片段最大字符数（前端按片段在原文里定位，必须是原文的连续子串）。
pub const SNIPPET_MAX_CHARS: usize = 160;

fn db_err(e: rusqlite::Error) -> String {
    format!("索引查询失败：{}", e)
}

/// 读盘（非法 UTF-8 按 lossy 处理；读不到返回空串）。
pub fn read_text(path: &Path) -> String {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).to_string(),
        Err(_) => String::new(),
    }
}

/// 把一行裁剪成不超过 `SNIPPET_MAX_CHARS` 个字符的片段。
fn clip_line(line: &str, byte_pos: usize) -> String {
    let trimmed = line.trim();
    if trimmed.chars().count() <= SNIPPET_MAX_CHARS {
        return trimmed.to_string();
    }
    let mut start = byte_pos.saturating_sub(SNIPPET_MAX_CHARS / 3);
    if start > trimmed.len() {
        start = 0;
    }
    while start > 0 && !trimmed.is_char_boundary(start) {
        start -= 1;
    }
    trimmed[start..].chars().take(SNIPPET_MAX_CHARS).collect()
}

/// 在文本里找出包含词元的行，按「命中词元数」降序、行号升序取前 `max` 条。
pub fn find_snippets(text: &str, needles: &[String], max: usize) -> Vec<(usize, String)> {
    let mut found: Vec<(usize, usize, String)> = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();
        let mut hits = 0usize;
        let mut first_pos: Option<usize> = None;
        for needle in needles {
            if needle.is_empty() {
                continue;
            }
            if let Some(pos) = lower.find(needle.as_str()) {
                hits += 1;
                if first_pos.is_none() {
                    first_pos = Some(pos);
                }
            }
        }
        if hits == 0 {
            continue;
        }
        found.push((hits, idx + 1, clip_line(trimmed, first_pos.unwrap_or(0))));
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    found.truncate(max);
    found.sort_by_key(|f| f.1);
    found.into_iter().map(|(_, line, snippet)| (line, snippet)).collect()
}

/// 取第一行非空文本作为兜底片段。
fn first_non_empty_line(text: &str) -> Vec<(usize, String)> {
    for (idx, line) in text.lines().enumerate() {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            return vec![(idx + 1, clip_line(trimmed, 0))];
        }
    }
    vec![(1, String::new())]
}

/// 取指定行（1 起始）的文本作为链接上下文。
pub fn line_context(text: &str, line: usize) -> String {
    text.lines()
        .nth(line.saturating_sub(1))
        .map(|l| clip_line(l, 0))
        .unwrap_or_default()
}

/// 计数：文件数、已解析链接数、去重标签数。
pub fn counts(conn: &Connection) -> Result<(i64, i64, i64), String> {
    let files = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get::<_, i64>(0))
        .map_err(db_err)?;
    let links = conn
        .query_row(
            "SELECT COUNT(*) FROM links WHERE target_file_id IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map_err(db_err)?;
    let tags = conn
        .query_row(
            "SELECT COUNT(DISTINCT lower(tag_name)) FROM tags",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map_err(db_err)?;
    Ok((files, links, tags))
}

/// 最近一次写入索引的时间（毫秒）。
pub fn last_updated(conn: &Connection) -> Result<Option<i64>, String> {
    conn.query_row("SELECT MAX(indexed_at) FROM files", [], |r| {
        r.get::<_, Option<i64>>(0)
    })
    .map_err(db_err)
}

/// 全量比对用：每个文件的 `(rel_path, mtime, size)`。
pub fn file_signatures(conn: &Connection) -> Result<Vec<(String, i64, i64)>, String> {
    let mut stmt = conn
        .prepare("SELECT rel_path, mtime, size FROM files")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 工作区文件列表（快速跳转 / wikilink 补全用）。
pub fn list_files(conn: &Connection, limit: usize) -> Result<Vec<FileEntry>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT abs_path, rel_path, title, word_count FROM files ORDER BY rel_path LIMIT ?1",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![limit as i64], |r| {
            Ok(FileEntry {
                path: r.get::<_, String>(0)?,
                rel_path: r.get::<_, String>(1)?,
                title: r.get::<_, String>(2)?,
                word_count: r.get::<_, i64>(3)? as usize,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

fn file_meta(conn: &Connection, file_id: i64) -> Result<Option<(String, String, String)>, String> {
    conn.query_row(
        "SELECT abs_path, rel_path, title FROM files WHERE id = ?1",
        params![file_id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        },
    )
    .optional()
    .map_err(db_err)
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// 拆出查询中任意位置的 `tag:名称`（支持多个标签），返回 `(标签列表, 剩余全文查询)`。
pub fn parse_search_tags(query: &str) -> (Vec<String>, String) {
    let mut tags: Vec<String> = Vec::new();
    let mut rest: Vec<&str> = Vec::new();
    for token in query.split_whitespace() {
        if let Some(prefix) = token.get(..4) {
            if prefix.eq_ignore_ascii_case("tag:") {
                let tag = token[4..].trim_start_matches('#').trim();
                if !tag.is_empty() && !tags.iter().any(|t| t.eq_ignore_ascii_case(tag)) {
                    tags.push(tag.to_string());
                }
                continue;
            }
        }
        rest.push(token);
    }
    (tags, rest.join(" "))
}

/// 数据库阶段的检索候选（不含磁盘读取）。
#[derive(Clone, Debug)]
pub struct SearchCandidate {
    pub abs_path: String,
    pub rel_path: String,
    pub title: String,
    pub score: f64,
}

/// 检索计划：从 DB 释放锁后，由 `hydrate_search_hits` 读盘抽取带行号片段。
#[derive(Clone, Debug)]
pub struct SearchPlan {
    pub candidates: Vec<SearchCandidate>,
    pub needles: Vec<String>,
}

/// 仅执行 SQLite 查询，不在持锁期间读盘。
pub fn search_candidates(
    conn: &Connection,
    fts: bool,
    query: &str,
    limit: usize,
) -> Result<SearchPlan, String> {
    let (tags, rest) = parse_search_tags(query);
    let parsed = segment::parse_query(&rest);
    if tags.is_empty() && parsed.match_expr.is_empty() {
        return Ok(SearchPlan {
            candidates: Vec::new(),
            needles: Vec::new(),
        });
    }

    let mut ranked: Vec<(i64, f64)> = Vec::new();
    if !parsed.match_expr.is_empty() {
        if fts {
            let mut sql = String::from(
                "SELECT files_fts.file_id, bm25(files_fts) FROM files_fts WHERE files_fts MATCH ?1",
            );
            let mut args: Vec<SqlValue> = vec![SqlValue::from(parsed.match_expr.clone())];
            for tag in &tags {
                sql.push_str(
                    " AND EXISTS (SELECT 1 FROM tags t WHERE t.file_id = files_fts.file_id AND lower(t.tag_name) = lower(?))",
                );
                args.push(SqlValue::from(tag.clone()));
            }
            sql.push_str(" ORDER BY bm25(files_fts) LIMIT ?");
            args.push(SqlValue::from((limit as i64).saturating_mul(2).max(1)));

            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(args.iter()), |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?))
                })
                .map_err(db_err)?;
            for row in rows {
                let (id, rank) = row.map_err(db_err)?;
                // bm25 越小越相关，取负值让「分数越高越相关」
                ranked.push((id, -rank));
            }
        } else {
            let mut sql = String::from("SELECT fb.file_id FROM files_body fb WHERE 1=1");
            let mut args: Vec<SqlValue> = Vec::new();
            for n in &parsed.needles {
                sql.push_str(
                    " AND (lower(fb.title) LIKE ? ESCAPE '\\' OR lower(fb.body) LIKE ? ESCAPE '\\')",
                );
                let pattern = format!("%{}%", escape_like(n));
                args.push(SqlValue::from(pattern.clone()));
                args.push(SqlValue::from(pattern));
            }
            for tag in &tags {
                sql.push_str(
                    " AND EXISTS (SELECT 1 FROM tags t WHERE t.file_id = fb.file_id AND lower(t.tag_name) = lower(?))",
                );
                args.push(SqlValue::from(tag.clone()));
            }
            sql.push_str(" LIMIT ?");
            args.push(SqlValue::from((limit as i64).saturating_mul(2).max(1)));

            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(args.iter()), |r| r.get::<_, i64>(0))
                .map_err(db_err)?;
            for row in rows {
                ranked.push((row.map_err(db_err)?, 1.0));
            }
        }
    } else {
        let mut sql = String::from("SELECT f.id FROM files f WHERE 1=1");
        let mut args: Vec<SqlValue> = Vec::new();
        for tag in &tags {
            sql.push_str(
                " AND EXISTS (SELECT 1 FROM tags t WHERE t.file_id = f.id AND lower(t.tag_name) = lower(?))",
            );
            args.push(SqlValue::from(tag.clone()));
        }
        sql.push_str(" ORDER BY f.rel_path LIMIT ?");
        args.push(SqlValue::from(limit as i64));

        let mut stmt = conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(args.iter()), |r| r.get::<_, i64>(0))
            .map_err(db_err)?;
        for row in rows {
            ranked.push((row.map_err(db_err)?, 1.0));
        }
    }

    let mut candidates = Vec::with_capacity(ranked.len());
    for (file_id, score) in ranked {
        let Some((abs_path, rel_path, title)) = file_meta(conn, file_id)? else {
            continue;
        };
        candidates.push(SearchCandidate {
            abs_path,
            rel_path,
            title,
            score,
        });
    }

    let needles: Vec<String> = if parsed.needles.is_empty() {
        tags.into_iter().map(|t| t.to_lowercase()).collect()
    } else {
        parsed.needles
    };

    Ok(SearchPlan { candidates, needles })
}

/// 锁外读盘，抽取带行号和上下文的检索命中列表。
pub fn hydrate_search_hits(plan: SearchPlan, limit: usize) -> Vec<SearchHit> {
    let mut hits: Vec<SearchHit> = Vec::new();
    for candidate in plan.candidates {
        if hits.len() >= limit {
            break;
        }
        let text = read_text(Path::new(&candidate.abs_path));
        let mut snippets = if plan.needles.is_empty() {
            first_non_empty_line(&text)
        } else {
            find_snippets(&text, &plan.needles, MAX_HITS_PER_FILE)
        };
        if snippets.is_empty() {
            snippets = first_non_empty_line(&text);
        }
        for (line, snippet) in snippets {
            if hits.len() >= limit {
                break;
            }
            hits.push(SearchHit {
                path: candidate.abs_path.clone(),
                rel_path: candidate.rel_path.clone(),
                title: candidate.title.clone(),
                line,
                snippet,
                score: candidate.score,
            });
        }
    }
    hits
}

/// 全文检索（支持任意位置的 `tag:名称` 前缀过滤，可与关键词组合）。
pub fn search(
    conn: &Connection,
    fts: bool,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchHit>, String> {
    let plan = search_candidates(conn, fts, query, limit)?;
    Ok(hydrate_search_hits(plan, limit))
}

/// 反链数据库行（锁外补充上下文）。
#[derive(Clone, Debug)]
pub struct BacklinkRow {
    pub abs_path: String,
    pub rel_path: String,
    pub title: String,
    pub line: usize,
    pub link_type: String,
    pub target_raw: String,
}

/// 仅执行 SQLite 查询反链行，不读盘。
pub fn backlink_rows(conn: &Connection, rel_path: &str) -> Result<Vec<BacklinkRow>, String> {
    let file_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM files WHERE lower(rel_path) = lower(?1)",
            params![rel_path],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_err)?;
    let Some(file_id) = file_id else {
        return Ok(Vec::new());
    };

    let mut stmt = conn
        .prepare(
            "SELECT f.abs_path, f.rel_path, f.title, l.line, l.link_type, l.target_raw
             FROM links l JOIN files f ON f.id = l.source_file_id
             WHERE l.target_file_id = ?1
             ORDER BY f.rel_path, l.line",
        )
        .map_err(db_err)?;
    let mapped = stmt
        .query_map(params![file_id], |r| {
            Ok(BacklinkRow {
                abs_path: r.get::<_, String>(0)?,
                rel_path: r.get::<_, String>(1)?,
                title: r.get::<_, String>(2)?,
                line: r.get::<_, i64>(3)? as usize,
                link_type: r.get::<_, String>(4)?,
                target_raw: r.get::<_, String>(5)?,
            })
        })
        .map_err(db_err)?;
    mapped.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 锁外读盘为反链补充上下文。
pub fn hydrate_backlinks(rows: Vec<BacklinkRow>) -> Vec<LinkRef> {
    let mut cache: HashMap<String, String> = HashMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let text = cache
            .entry(row.abs_path.clone())
            .or_insert_with(|| read_text(Path::new(&row.abs_path)));
        out.push(LinkRef {
            context: line_context(text, row.line),
            path: row.abs_path,
            rel_path: row.rel_path,
            title: row.title,
            line: row.line,
            link_type: row.link_type,
            target_raw: row.target_raw,
        });
    }
    out
}

/// 反链：哪些文件链接到了 `rel_path`。
pub fn backlinks(conn: &Connection, rel_path: &str) -> Result<Vec<LinkRef>, String> {
    let rows = backlink_rows(conn, rel_path)?;
    Ok(hydrate_backlinks(rows))
}

/// 出链数据库行（锁外补充上下文）。
#[derive(Clone, Debug)]
pub struct OutlinkRow {
    pub line: usize,
    pub link_type: String,
    pub target_raw: String,
    pub target_abs: String,
    pub target_rel: String,
    pub target_title: String,
}

#[derive(Clone, Debug, Default)]
pub struct OutlinksPlan {
    pub source_abs: String,
    pub rows: Vec<OutlinkRow>,
}

/// 仅执行 SQLite 查询出链行，不读盘。
pub fn outlink_rows(conn: &Connection, rel_path: &str) -> Result<OutlinksPlan, String> {
    let source: Option<(i64, String)> = conn
        .query_row(
            "SELECT id, abs_path FROM files WHERE lower(rel_path) = lower(?1)",
            params![rel_path],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(db_err)?;
    let Some((file_id, source_abs)) = source else {
        return Ok(OutlinksPlan::default());
    };

    let mut stmt = conn
        .prepare(
            "SELECT l.line, l.link_type, l.target_raw, t.abs_path, t.rel_path, t.title
             FROM links l LEFT JOIN files t ON t.id = l.target_file_id
             WHERE l.source_file_id = ?1
             ORDER BY l.line",
        )
        .map_err(db_err)?;
    let mapped = stmt
        .query_map(params![file_id], |r| {
            Ok(OutlinkRow {
                line: r.get::<_, i64>(0)? as usize,
                link_type: r.get::<_, String>(1)?,
                target_raw: r.get::<_, String>(2)?,
                target_abs: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                target_rel: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                target_title: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
            })
        })
        .map_err(db_err)?;
    let rows = mapped.collect::<Result<Vec<_>, _>>().map_err(db_err)?;
    Ok(OutlinksPlan { source_abs, rows })
}

/// 锁外读盘为出链补充上下文。
pub fn hydrate_outlinks(plan: OutlinksPlan) -> Vec<LinkRef> {
    if plan.rows.is_empty() {
        return Vec::new();
    }
    let text = read_text(Path::new(&plan.source_abs));
    plan.rows
        .into_iter()
        .map(|row| LinkRef {
            context: line_context(&text, row.line),
            path: row.target_abs,
            rel_path: row.target_rel,
            title: row.target_title,
            line: row.line,
            link_type: row.link_type,
            target_raw: row.target_raw,
        })
        .collect()
}

/// 出链：`rel_path` 链接到了哪些文件（含未解析目标，`path` 为空串）。
pub fn outlinks(conn: &Connection, rel_path: &str) -> Result<Vec<LinkRef>, String> {
    let plan = outlink_rows(conn, rel_path)?;
    Ok(hydrate_outlinks(plan))
}

/// 标签聚合（按文件数降序）。
pub fn tags(conn: &Connection) -> Result<Vec<TagCount>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT MIN(tag_name) AS tag, COUNT(DISTINCT file_id) AS count
             FROM tags GROUP BY lower(tag_name)
             ORDER BY count DESC, tag ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(TagCount {
                tag: r.get::<_, String>(0)?,
                count: r.get::<_, i64>(1)? as usize,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 关系图谱：按度数取前 `limit` 个节点，边只保留两端都在节点集内的已解析链接。
pub fn graph(conn: &Connection, limit: usize) -> Result<GraphData, String> {
    let total_nodes = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get::<_, i64>(0))
        .map_err(db_err)? as usize;

    let nodes: Vec<GraphNode> = {
        let mut stmt = conn
            .prepare(
                "SELECT f.id, f.abs_path, f.title,
                    (SELECT COUNT(*) FROM links l WHERE l.source_file_id = f.id AND l.target_file_id IS NOT NULL)
                  + (SELECT COUNT(*) FROM links l WHERE l.target_file_id = f.id) AS degree
                 FROM files f
                 ORDER BY degree DESC, f.rel_path ASC
                 LIMIT ?1",
            )
            .map_err(db_err)?;
        let mapped = stmt
            .query_map(params![limit as i64], |r| {
                Ok(GraphNode {
                    id: r.get::<_, i64>(0)?,
                    path: r.get::<_, String>(1)?,
                    title: r.get::<_, String>(2)?,
                    degree: r.get::<_, i64>(3)? as usize,
                })
            })
            .map_err(db_err)?;
        mapped.collect::<Result<Vec<_>, _>>().map_err(db_err)?
    };

    let ids: HashSet<i64> = nodes.iter().map(|n| n.id).collect();
    let mut edges: Vec<GraphEdge> = Vec::new();
    let mut seen: HashSet<(i64, i64, String)> = HashSet::new();
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT source_file_id, target_file_id, link_type FROM links WHERE target_file_id IS NOT NULL",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(db_err)?;
    for row in rows {
        let (source, target, edge_type) = row.map_err(db_err)?;
        if !ids.contains(&source) || !ids.contains(&target) {
            continue;
        }
        if seen.insert((source, target, edge_type.clone())) {
            edges.push(GraphEdge {
                source,
                target,
                edge_type,
            });
        }
    }

    let truncated = total_nodes > nodes.len();
    Ok(GraphData {
        nodes,
        edges,
        truncated,
        total_nodes,
    })
}

/// 把相对路径规范化成 `a/b/c.md`；逃出根目录（`..` 越界）时返回 `None`。
pub fn normalize_rel(input: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for seg in input.split(['/', '\\']) {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn parent_rel(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("")
}

fn percent_decode(input: &str) -> String {
    if !input.contains('%') {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn lookup_rel(conn: &Connection, rel: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT id FROM files WHERE lower(rel_path) = lower(?1) LIMIT 1",
        params![rel],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map_err(db_err)
}

fn lookup_stem(conn: &Connection, stem: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT id FROM files WHERE lower(stem) = lower(?1) ORDER BY length(rel_path) ASC, rel_path ASC LIMIT 1",
        params![stem],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map_err(db_err)
}

fn candidate_paths(base: &str, target: &str) -> Vec<String> {
    let joined = if base.is_empty() {
        target.to_string()
    } else {
        format!("{}/{}", base, target)
    };
    let Some(norm) = normalize_rel(&joined) else {
        return Vec::new();
    };
    let lower = norm.to_ascii_lowercase();
    let mut out = vec![norm.clone()];
    if !(lower.ends_with(".md") || lower.ends_with(".markdown")) {
        out.push(format!("{}.md", norm));
        out.push(format!("{}.markdown", norm));
    }
    out
}

/// 解析一条链接的目标文件 id。
///
/// - md 链接：按相对源文件目录解析（绝对路径按根目录解析），仅工作区内的 Markdown 命中。
/// - wikilink：先按源目录 / 根目录的相对路径匹配，再退化为「文件名（去扩展名）」匹配。
pub fn resolve_target(
    conn: &Connection,
    source_rel: &str,
    target_raw: &str,
    link_type: &str,
) -> Result<Option<i64>, String> {
    let source_dir = parent_rel(source_rel);

    if link_type == "wikilink" {
        let target = target_raw.split('#').next().unwrap_or("").trim();
        if target.is_empty() {
            return Ok(None);
        }
        for base in [source_dir, ""] {
            for candidate in candidate_paths(base, target) {
                if let Some(id) = lookup_rel(conn, &candidate)? {
                    return Ok(Some(id));
                }
            }
        }
        let stem = target.rsplit(['/', '\\']).next().unwrap_or(target).trim();
        if stem.is_empty() {
            return Ok(None);
        }
        return lookup_stem(conn, stem);
    }

    let path_part = percent_decode(target_raw.split('#').next().unwrap_or("").trim());
    if path_part.is_empty() {
        return Ok(None);
    }
    let looks_absolute =
        path_part.starts_with('/') || path_part.contains(":\\") || path_part.contains(":/");
    let base = if looks_absolute { "" } else { source_dir };
    let cleaned = path_part.trim_start_matches('/');
    for candidate in candidate_paths(base, cleaned) {
        if let Some(id) = lookup_rel(conn, &candidate)? {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

/// 给所有尚未解析的链接补上目标；返回更新条数。
pub fn relink(conn: &Connection) -> Result<usize, String> {
    let rows: Vec<(i64, String, String, String)> = {
        let mut stmt = conn
            .prepare(
                "SELECT l.id, l.target_raw, l.link_type, f.rel_path
                 FROM links l JOIN files f ON f.id = l.source_file_id
                 WHERE l.target_file_id IS NULL",
            )
            .map_err(db_err)?;
        let mapped = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(db_err)?;
        mapped.collect::<Result<Vec<_>, _>>().map_err(db_err)?
    };

    let mut updated = 0usize;
    for (id, target_raw, link_type, source_rel) in rows {
        if let Some(target) = resolve_target(conn, &source_rel, &target_raw, &link_type)? {
            conn.execute(
                "UPDATE links SET target_file_id = ?1 WHERE id = ?2",
                params![target, id],
            )
            .map_err(db_err)?;
            updated += 1;
        }
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_tag_prefix() {
        assert_eq!(
            parse_search_tags("tag:项目"),
            (vec!["项目".to_string()], String::new())
        );
        assert_eq!(
            parse_search_tags("TAG:#x 关键词"),
            (vec!["x".to_string()], "关键词".to_string())
        );
        assert_eq!(
            parse_search_tags("关键词 tag:项目 tag:#共享"),
            (vec!["项目".to_string(), "共享".to_string()], "关键词".to_string())
        );
        assert_eq!(
            parse_search_tags("普通查询"),
            (Vec::<String>::new(), "普通查询".to_string())
        );
        assert_eq!(parse_search_tags("tag:"), (Vec::<String>::new(), String::new()));
    }

    #[test]
    fn normalize_rel_handles_dots() {
        assert_eq!(normalize_rel("a/./b.md").as_deref(), Some("a/b.md"));
        assert_eq!(normalize_rel("a/../b.md").as_deref(), Some("b.md"));
        assert_eq!(normalize_rel("../escape.md"), None);
        assert_eq!(normalize_rel("a\\b.md").as_deref(), Some("a/b.md"));
    }

    #[test]
    fn percent_decodes_utf8() {
        assert_eq!(percent_decode("%E4%B8%AD.md"), "中.md");
        assert_eq!(percent_decode("plain.md"), "plain.md");
    }

    #[test]
    fn snippet_clipping_keeps_match() {
        let long = "x".repeat(400) + "关键词" + &"y".repeat(400);
        let hits = find_snippets(&long, &["关键词".to_string()], 3);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].1.contains("关键词"));
        assert!(hits[0].1.chars().count() <= SNIPPET_MAX_CHARS);
    }

    #[test]
    fn snippets_prefer_lines_with_more_needles() {
        let text = "第一行 只有甲\n第二行 甲乙都有\n";
        let needles = vec!["甲".to_string(), "乙".to_string()];
        // 截断时优先保留命中词元更多的行
        let best = find_snippets(text, &needles, 1);
        assert_eq!(best.len(), 1);
        assert_eq!(best[0].0, 2);
        // 不截断时按行号升序输出
        let all = find_snippets(text, &needles, 2);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].0, 1);
        assert_eq!(all[1].0, 2);
    }

    #[test]
    fn line_context_is_one_based() {
        assert_eq!(line_context("a
b
c", 2), "b");
        assert_eq!(line_context("a", 9), "");
    }
}
