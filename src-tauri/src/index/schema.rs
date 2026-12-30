//! 索引库结构与打开逻辑。
//!
//! 库文件位置：`{app_local_data_dir}/indexes/{workspace_hash}.db`。
//! `meta.schema_version` 不匹配时整库重建（结构升级不需要迁移脚本）。

use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};

/// 当前库结构版本。
pub const SCHEMA_VERSION: i64 = 1;

const DROP_ALL: &str = r#"
DROP TABLE IF EXISTS files_fts;
DROP TABLE IF EXISTS files_body;
DROP TABLE IF EXISTS links;
DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS headings;
DROP TABLE IF EXISTS files;
DROP TABLE IF EXISTS meta;
"#;

const CREATE: &str = r#"
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE files (
    id INTEGER PRIMARY KEY,
    rel_path TEXT UNIQUE NOT NULL,
    stem TEXT NOT NULL,
    abs_path TEXT NOT NULL,
    title TEXT NOT NULL,
    mtime INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    indexed_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE headings (
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    level INTEGER NOT NULL,
    text TEXT NOT NULL,
    anchor TEXT NOT NULL,
    line INTEGER NOT NULL
);
CREATE TABLE links (
    id INTEGER PRIMARY KEY,
    source_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    target_raw TEXT NOT NULL,
    target_file_id INTEGER NULL,
    link_type TEXT NOT NULL CHECK (link_type IN ('md', 'wikilink')),
    line INTEGER NOT NULL
);
CREATE TABLE tags (
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    tag_name TEXT NOT NULL
);
CREATE TABLE files_body (
    file_id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL
);
CREATE INDEX idx_links_target ON links(target_file_id);
CREATE INDEX idx_links_source ON links(source_file_id);
CREATE INDEX idx_tags_name ON tags(tag_name);
CREATE INDEX idx_tags_file ON tags(file_id);
CREATE INDEX idx_headings_file ON headings(file_id);
CREATE INDEX idx_files_stem ON files(stem);
"#;

/// 打开后的连接与能力标记。
pub struct OpenedDb {
    pub conn: Connection,
    /// FTS5 是否可用；不可用时检索回退到 `files_body` + `LIKE`。
    pub fts: bool,
}

/// 打开（必要时创建）索引库。
pub fn open(db_path: &Path) -> Result<OpenedDb, String> {
    let conn = Connection::open(db_path)
        .map_err(|e| format!("无法打开索引库 {}：{}", db_path.display(), e))?;
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|e| format!("无法设置索引库超时：{}", e))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;")
        .map_err(|e| format!("无法初始化索引库：{}", e))?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| format!("无法初始化索引库：{}", e))?;

    let stored: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("无法读取索引库版本：{}", e))?;
    let version = stored.and_then(|v| v.parse::<i64>().ok());

    if version != Some(SCHEMA_VERSION) {
        conn.execute_batch(DROP_ALL)
            .map_err(|e| format!("无法重建索引库：{}", e))?;
        conn.execute_batch(CREATE)
            .map_err(|e| format!("无法创建索引库结构：{}", e))?;
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)",
            params![SCHEMA_VERSION.to_string()],
        )
        .map_err(|e| format!("无法写入索引库版本：{}", e))?;
    }

    // FTS5 冒烟：创建成功即视为可用。
    let fts = conn
        .execute_batch(
            "CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(file_id UNINDEXED, title, body, tokenize='unicode61');",
        )
        .is_ok();
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('fts', ?1)",
        params![if fts { "1" } else { "0" }],
    )
    .map_err(|e| format!("无法写入索引库标记：{}", e))?;
    if !fts {
        eprintln!("[notos] SQLite 未启用 FTS5，全文检索回退到 LIKE 匹配");
    }

    Ok(OpenedDb { conn, fts })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_temp_dir;

    #[test]
    fn creates_schema_and_reopens() {
        let dir = test_temp_dir("schema");
        let db = dir.join("a.db");
        {
            let opened = open(&db).expect("首次打开应当成功");
            assert!(opened.fts, "bundled SQLite 应当启用 FTS5");
            let version: String = opened
                .conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'schema_version'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(version, SCHEMA_VERSION.to_string());
        }
        {
            let reopened = open(&db).expect("再次打开应当成功");
            let count: i64 = reopened
                .conn
                .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn version_mismatch_rebuilds() {
        let dir = test_temp_dir("schema-version");
        let db = dir.join("b.db");
        {
            let opened = open(&db).unwrap();
            opened
                .conn
                .execute(
                    "INSERT INTO files (rel_path, stem, abs_path, title) VALUES ('a.md','a','/x/a.md','A')",
                    [],
                )
                .unwrap();
            opened
                .conn
                .execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', '999')",
                    [],
                )
                .unwrap();
        }
        let reopened = open(&db).unwrap();
        let count: i64 = reopened
            .conn
            .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "版本不匹配应当清空重建");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
