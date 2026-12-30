//! v0.2 本地知识库：SQLite FTS5 索引与双向链接图谱。
//!
//! - 每个工作区一个库：`{app_local_data_dir}/indexes/{workspace_hash}.db`。
//! - 解析在锁外进行，只有写库 / 查询时短暂持锁。
//! - `notify` 去抖后的变更由 `notos-indexer` 线程增量处理；打开工作区时再做一次全量比对自愈。

pub mod parse;
pub mod query;
pub mod schema;
pub mod segment;
pub mod worker;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::fs_watcher::FsChangeKind;

/// 索引进度事件。
pub const EVENT_INDEX_PROGRESS: &str = "notos://index-progress";
/// 索引更新事件。
pub const EVENT_INDEX_UPDATED: &str = "notos://index-updated";

/// 文件列表默认上限。
pub const DEFAULT_FILE_LIMIT: usize = 20_000;
/// 检索结果默认上限。
pub const DEFAULT_SEARCH_LIMIT: usize = 200;
/// 图谱节点默认上限。
pub const DEFAULT_GRAPH_LIMIT: usize = 300;
/// 任何 `limit` 参数的上限。
pub const MAX_LIMIT: usize = 20_000;
/// 单个 Markdown 文件的大小上限（超过则跳过，避免索引撑爆内存）。
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;

/// 索引状态（`index_workspace` / `index_status` 返回）。
#[derive(Clone, Debug, Serialize)]
pub struct IndexStatus {
    pub root: String,
    pub ready: bool,
    pub files: i64,
    pub links: i64,
    pub tags: i64,
    pub last_updated: Option<i64>,
    pub location: String,
    pub error: Option<String>,
}

impl IndexStatus {
    /// 索引不可用时的状态（前端据此显示「索引不可用：<原因>」）。
    pub fn unavailable(root: &Path, location: &str, error: String) -> Self {
        Self {
            root: root.to_string_lossy().to_string(),
            ready: false,
            files: 0,
            links: 0,
            tags: 0,
            last_updated: None,
            location: location.to_string(),
            error: Some(error),
        }
    }
}

/// 工作区文件条目。
#[derive(Clone, Debug, Serialize)]
pub struct FileEntry {
    pub path: String,
    pub rel_path: String,
    pub title: String,
    pub word_count: usize,
}

/// 检索命中。
#[derive(Clone, Debug, Serialize)]
pub struct SearchHit {
    pub path: String,
    pub rel_path: String,
    pub title: String,
    pub line: usize,
    pub snippet: String,
    pub score: f64,
}

/// 链接引用（反链 / 出链）。
#[derive(Clone, Debug, Serialize)]
pub struct LinkRef {
    pub path: String,
    pub rel_path: String,
    pub title: String,
    pub line: usize,
    pub context: String,
    pub link_type: String,
    pub target_raw: String,
}

/// 标签计数。
#[derive(Clone, Debug, Serialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

/// 图谱节点。
#[derive(Clone, Debug, Serialize)]
pub struct GraphNode {
    pub id: i64,
    pub path: String,
    pub title: String,
    pub degree: usize,
}

/// 图谱边。
#[derive(Clone, Debug, Serialize)]
pub struct GraphEdge {
    pub source: i64,
    pub target: i64,
    #[serde(rename = "type")]
    pub edge_type: String,
}

/// 图谱数据。
#[derive(Clone, Debug, Serialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub truncated: bool,
    pub total_nodes: usize,
}

/// `notos://index-progress` 载荷。
#[derive(Clone, Debug, Serialize)]
pub struct IndexProgressPayload {
    pub root: String,
    pub done: usize,
    pub total: usize,
}

/// `notos://index-updated` 载荷。
#[derive(Clone, Debug, Serialize)]
pub struct IndexUpdatedPayload {
    pub root: String,
    pub files: i64,
    pub links: i64,
    pub tags: i64,
}

/// 文件名（去 `.md` / `.markdown` 扩展名）。
pub fn stem_of(rel: &str) -> String {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".markdown") {
        name[..name.len() - 9].to_string()
    } else if lower.ends_with(".md") {
        name[..name.len() - 3].to_string()
    } else {
        name.to_string()
    }
}

/// 工作区根的规范化键（Windows 下不区分大小写、斜杠统一）。
pub fn root_key(root: &Path) -> String {
    let text = root.to_string_lossy().replace('\\', "/");
    let text = text.trim_end_matches('/').to_string();
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    }
}

/// 工作区哈希：规范化根路径的 SHA-256 前 16 字节十六进制。
pub fn workspace_hash(root: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(root_key(root).as_bytes());
    let digest = hasher.finalize();
    digest.iter().take(16).map(|b| format!("{:02x}", b)).collect()
}

fn ensure_writable(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let probe = dir.join(format!(".notos-probe-{}", uuid::Uuid::new_v4()));
    std::fs::write(&probe, b"probe").map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

/// 索引库目录：首选 `app_local_data_dir/indexes`，不可写时回退到 `{exe_dir}/notos-data/indexes`。
pub fn resolve_index_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().app_local_data_dir() {
        candidates.push(dir.join("indexes"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("notos-data").join("indexes"));
        }
    }

    let mut errors: Vec<String> = Vec::new();
    for dir in candidates {
        match ensure_writable(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) => errors.push(format!("{}：{}", dir.display(), e)),
        }
    }
    Err(format!("无法创建索引目录（{}）", errors.join("；")))
}

/// 单个工作区的索引库。
pub struct WorkspaceIndex {
    pub root: PathBuf,
    pub db_path: PathBuf,
    /// FTS5 是否可用；不可用时检索回退到 `LIKE`。
    pub fts: bool,
    conn: Mutex<Connection>,
}

impl WorkspaceIndex {
    pub fn open(root: &Path, db_path: &Path) -> Result<Self, String> {
        let opened = schema::open(db_path)?;
        Ok(Self {
            root: root.to_path_buf(),
            db_path: db_path.to_path_buf(),
            fts: opened.fts,
            conn: Mutex::new(opened.conn),
        })
    }

    /// 持锁访问连接；调用方不得在闭包里读文件或解析。
    pub fn with_conn<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.conn.lock().map_err(|_| "索引连接已损坏".to_string())?;
        f(&mut guard)
    }

    /// 当前状态（文件 / 链接 / 标签计数 + 最近更新时间）。
    pub fn status(&self) -> Result<IndexStatus, String> {
        self.with_conn(|conn| {
            let (files, links, tags) = query::counts(conn)?;
            let last_updated = query::last_updated(conn)?;
            Ok(IndexStatus {
                root: self.root.to_string_lossy().to_string(),
                ready: true,
                files,
                links,
                tags,
                last_updated,
                location: self.db_path.to_string_lossy().to_string(),
                error: None,
            })
        })
    }

    /// 写入（或覆盖）单个文件的索引行；旧行先删后插，指向它的链接改指新 id。
    pub fn upsert_document(
        &self,
        rel_path: &str,
        abs_path: &Path,
        mtime: i64,
        size: i64,
        doc: &parse::ParsedDoc,
    ) -> Result<(), String> {
        self.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| format!("无法开启事务：{}", e))?;
            let old_id: Option<i64> = tx
                .query_row(
                    "SELECT id FROM files WHERE lower(rel_path) = lower(?1)",
                    params![rel_path],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("索引写入失败：{}", e))?;
            if let Some(id) = old_id {
                delete_file_rows(&tx, id, self.fts)?;
                tx.execute("DELETE FROM files WHERE id = ?1", params![id])
                    .map_err(|e| format!("索引写入失败：{}", e))?;
            }

            let now = chrono::Utc::now().timestamp_millis();
            tx.execute(
                "INSERT INTO files (rel_path, stem, abs_path, title, mtime, size, word_count, indexed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    rel_path,
                    stem_of(rel_path),
                    abs_path.to_string_lossy().to_string(),
                    doc.title,
                    mtime,
                    size,
                    doc.word_count as i64,
                    now
                ],
            )
            .map_err(|e| format!("索引写入失败：{}", e))?;
            let file_id = tx.last_insert_rowid();

            for h in &doc.headings {
                tx.execute(
                    "INSERT INTO headings (file_id, level, text, anchor, line) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![file_id, h.level as i64, h.text, h.anchor, h.line as i64],
                )
                .map_err(|e| format!("索引写入失败：{}", e))?;
            }
            for l in &doc.links {
                tx.execute(
                    "INSERT INTO links (source_file_id, target_raw, target_file_id, link_type, line)
                     VALUES (?1, ?2, NULL, ?3, ?4)",
                    params![file_id, l.target_raw, l.kind.as_str(), l.line as i64],
                )
                .map_err(|e| format!("索引写入失败：{}", e))?;
            }
            for t in &doc.tags {
                tx.execute(
                    "INSERT INTO tags (file_id, tag_name) VALUES (?1, ?2)",
                    params![file_id, t],
                )
                .map_err(|e| format!("索引写入失败：{}", e))?;
            }

            tx.execute(
                "INSERT INTO files_body (file_id, title, body) VALUES (?1, ?2, ?3)",
                params![file_id, doc.title, doc.body],
            )
            .map_err(|e| format!("索引写入失败：{}", e))?;
            if self.fts {
                tx.execute(
                    "INSERT INTO files_fts (file_id, title, body) VALUES (?1, ?2, ?3)",
                    params![
                        file_id,
                        segment::segment_for_index(&doc.title),
                        segment::segment_for_index(&doc.body)
                    ],
                )
                .map_err(|e| format!("索引写入失败：{}", e))?;
            }

            if let Some(old) = old_id {
                tx.execute(
                    "UPDATE links SET target_file_id = ?1 WHERE target_file_id = ?2",
                    params![file_id, old],
                )
                .map_err(|e| format!("索引写入失败：{}", e))?;
            }

            tx.commit().map_err(|e| format!("无法提交事务：{}", e))?;
            Ok(())
        })
    }

    /// 删除一个文件的索引行；指向它的链接置为未解析。返回是否确有删除。
    pub fn remove_file(&self, rel_path: &str) -> Result<bool, String> {
        self.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| format!("无法开启事务：{}", e))?;
            let old_id: Option<i64> = tx
                .query_row(
                    "SELECT id FROM files WHERE lower(rel_path) = lower(?1)",
                    params![rel_path],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("索引写入失败：{}", e))?;
            let Some(id) = old_id else {
                return Ok(false);
            };
            delete_file_rows(&tx, id, self.fts)?;
            tx.execute(
                "UPDATE links SET target_file_id = NULL WHERE target_file_id = ?1",
                params![id],
            )
            .map_err(|e| format!("索引写入失败：{}", e))?;
            tx.execute("DELETE FROM files WHERE id = ?1", params![id])
                .map_err(|e| format!("索引写入失败：{}", e))?;
            tx.commit().map_err(|e| format!("无法提交事务：{}", e))?;
            Ok(true)
        })
    }

    /// 删除某个相对目录前缀下的全部文件索引（用于目录删除/重命名清理）。
    pub fn remove_dir_prefix(&self, rel_dir: &str) -> Result<usize, String> {
        let clean = rel_dir.replace('\\', "/").trim_matches('/').to_string();
        if clean.is_empty() {
            return Ok(0);
        }
        let escaped_prefix = format!("{}/", clean.to_lowercase())
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("{}%", escaped_prefix);
        self.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| format!("无法开启事务：{}", e))?;
            let ids: Vec<i64> = {
                let mut stmt = tx
                    .prepare(
                        "SELECT id FROM files
                         WHERE lower(rel_path) = lower(?1)
                            OR lower(rel_path) LIKE ?2 ESCAPE '\\'",
                    )
                    .map_err(|e| format!("索引写入失败：{}", e))?;
                let mapped = stmt
                    .query_map(params![clean, pattern], |r| r.get::<_, i64>(0))
                    .map_err(|e| format!("索引写入失败：{}", e))?;
                mapped
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| format!("索引写入失败：{}", e))?
            };
            if ids.is_empty() {
                return Ok(0);
            }
            for id in &ids {
                delete_file_rows(&tx, *id, self.fts)?;
                tx.execute(
                    "UPDATE links SET target_file_id = NULL WHERE target_file_id = ?1",
                    params![id],
                )
                .map_err(|e| format!("索引写入失败：{}", e))?;
                tx.execute("DELETE FROM files WHERE id = ?1", params![id])
                    .map_err(|e| format!("索引写入失败：{}", e))?;
            }
            tx.commit().map_err(|e| format!("无法提交事务：{}", e))?;
            Ok(ids.len())
        })
    }

    /// 给未解析的链接补目标。
    pub fn relink(&self) -> Result<usize, String> {
        self.with_conn(|conn| query::relink(conn))
    }
}

fn delete_file_rows(
    tx: &rusqlite::Transaction<'_>,
    file_id: i64,
    fts: bool,
) -> Result<(), String> {
    for sql in [
        "DELETE FROM headings WHERE file_id = ?1",
        "DELETE FROM links WHERE source_file_id = ?1",
        "DELETE FROM tags WHERE file_id = ?1",
        "DELETE FROM files_body WHERE file_id = ?1",
    ] {
        tx.execute(sql, params![file_id])
            .map_err(|e| format!("索引写入失败：{}", e))?;
    }
    if fts {
        tx.execute("DELETE FROM files_fts WHERE file_id = ?1", params![file_id])
            .map_err(|e| format!("索引写入失败：{}", e))?;
    }
    Ok(())
}

/// 索引线程任务。
pub enum IndexJob {
    /// `notify` 去抖后的单个文件变更。
    FsChange { path: PathBuf, kind: FsChangeKind },
}

/// 进程内索引注册表：每个工作区一个连接 + 一个后台索引线程。
pub struct IndexRegistry {
    app: AppHandle,
    map: Mutex<HashMap<String, Arc<WorkspaceIndex>>>,
    jobs: Mutex<mpsc::Sender<IndexJob>>,
}

impl IndexRegistry {
    /// 创建注册表并启动 `notos-indexer` 线程。
    pub fn new(app: AppHandle) -> Arc<Self> {
        let (tx, rx) = mpsc::channel::<IndexJob>();
        let registry = Arc::new(Self {
            app,
            map: Mutex::new(HashMap::new()),
            jobs: Mutex::new(tx),
        });
        let weak = Arc::downgrade(&registry);
        let spawned = std::thread::Builder::new()
            .name("notos-indexer".to_string())
            .spawn(move || worker::run(weak, rx));
        if let Err(e) = spawned {
            eprintln!("[notos] 无法启动索引线程：{}", e);
        }
        registry
    }

    pub fn app(&self) -> &AppHandle {
        &self.app
    }

    /// 索引库路径（不打开库）。
    pub fn db_path_for(&self, root: &Path) -> Result<PathBuf, String> {
        Ok(resolve_index_dir(&self.app)?.join(format!("{}.db", workspace_hash(root))))
    }

    /// 取得（或首次打开）某个工作区的索引。
    pub fn get_or_open(&self, root: &Path) -> Result<Arc<WorkspaceIndex>, String> {
        let key = root_key(root);
        if let Ok(map) = self.map.lock() {
            if let Some(index) = map.get(&key) {
                return Ok(index.clone());
            }
        }
        let db_path = self.db_path_for(root)?;
        let index = Arc::new(WorkspaceIndex::open(root, &db_path)?);
        let mut map = self
            .map
            .lock()
            .map_err(|_| "索引注册表已损坏".to_string())?;
        Ok(map.entry(key).or_insert(index).clone())
    }

    /// 已打开的索引快照。
    pub fn indexed(&self) -> Vec<Arc<WorkspaceIndex>> {
        self.map
            .lock()
            .map(|map| map.values().cloned().collect())
            .unwrap_or_default()
    }

    /// 投递任务给索引线程（不阻塞）。
    pub fn submit(&self, job: IndexJob) {
        if let Ok(tx) = self.jobs.lock() {
            let _ = tx.send(job);
        }
    }
}

/// 把一条文件变更投递给索引线程（由 `FsWatcher` 线程调用）。
pub fn submit_fs_change(app: &AppHandle, path: &Path, kind: FsChangeKind) {
    if let Some(state) = app.try_state::<crate::commands::AppState>() {
        state.index().submit(IndexJob::FsChange {
            path: path.to_path_buf(),
            kind,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stem_strips_markdown_extensions() {
        assert_eq!(stem_of("a/b.md"), "b");
        assert_eq!(stem_of("a/b.markdown"), "b");
        assert_eq!(stem_of("a/b.txt"), "b.txt");
        assert_eq!(stem_of("b.MD"), "b");
    }

    #[test]
    fn root_key_normalizes_separators_and_case() {
        let a = root_key(Path::new(r"C:\Users\x\Notes"));
        let b = root_key(Path::new("c:/users/x/notes/"));
        assert_eq!(a, b);
    }

    #[test]
    fn workspace_hash_is_stable_and_32_hex() {
        let h1 = workspace_hash(Path::new(r"C:\ws"));
        let h2 = workspace_hash(Path::new("c:/WS"));
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 32);
        assert!(h1.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(h1, workspace_hash(Path::new(r"C:\other")));
    }

    #[test]
    fn search_backlinks_outlinks_and_graph() {
        let dir = crate::commands::test_temp_dir("index-query");
        std::fs::write(
            dir.join("a.md"),
            "---\ntitle: 甲文档\ntags: [项目]\n---\n\n# 甲文档\n\n参见 [[b]] 与 [乙](b.md)。\n\n#项目 #共享\n",
        )
        .unwrap();
        std::fs::write(dir.join("b.md"), "# 乙文档\n\n正文内容\n").unwrap();
        std::fs::write(dir.join("c.md"), "# 丙\n\n链接到 [[不存在]]。\n").unwrap();

        let index = WorkspaceIndex::open(&dir, &dir.join("index.db")).unwrap();
        for name in ["a.md", "b.md", "c.md"] {
            let abs = dir.join(name);
            let text = std::fs::read_to_string(&abs).unwrap();
            let meta = std::fs::metadata(&abs).unwrap();
            let doc = parse::parse_document(&text, &stem_of(name));
            index
                .upsert_document(
                    name,
                    &abs,
                    crate::commands::mtime_ms(&meta),
                    meta.len() as i64,
                    &doc,
                )
                .unwrap();
        }
        index.relink().unwrap();

        let (files, links, tags) = index.with_conn(|c| query::counts(c)).unwrap();
        assert_eq!(files, 3);
        assert_eq!(links, 2, "a→b 的两条链接已解析，c→不存在 保持未解析");
        assert_eq!(tags, 2);

        // 中文检索（短语查询）
        let hits = index
            .with_conn(|c| query::search(c, index.fts, "乙文档", 10))
            .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].rel_path, "b.md");
        assert!(hits[0].line >= 1);
        assert!(!hits[0].snippet.is_empty());

        // 标签过滤：只命中带该标签的文档（同一文档可能返回多行片段）
        let hits = index
            .with_conn(|c| query::search(c, index.fts, "tag:项目", 10))
            .unwrap();
        assert!(!hits.is_empty());
        assert!(hits.iter().all(|h| h.rel_path == "a.md"));

        // 反链 / 出链
        let back = index.with_conn(|c| query::backlinks(c, "b.md")).unwrap();
        assert_eq!(back.len(), 2);
        assert!(back.iter().all(|l| l.rel_path == "a.md"));

        let out = index.with_conn(|c| query::outlinks(c, "a.md")).unwrap();
        assert_eq!(out.len(), 2);
        assert!(out.iter().all(|l| l.rel_path == "b.md" && !l.path.is_empty()));

        let unresolved = index.with_conn(|c| query::outlinks(c, "c.md")).unwrap();
        assert_eq!(unresolved.len(), 1);
        assert!(unresolved[0].path.is_empty());
        assert_eq!(unresolved[0].target_raw, "不存在");

        // 标签聚合
        let tag_list = index.with_conn(|c| query::tags(c)).unwrap();
        let names: Vec<&str> = tag_list.iter().map(|t| t.tag.as_str()).collect();
        assert!(names.contains(&"项目"));
        assert!(names.contains(&"共享"));

        // 图谱
        let graph = index.with_conn(|c| query::graph(c, 100)).unwrap();
        assert_eq!(graph.nodes.len(), 3);
        assert_eq!(graph.edges.len(), 2);
        assert!(!graph.truncated);
        assert_eq!(graph.total_nodes, 3);

        let limited_graph = index.with_conn(|c| query::graph(c, 2)).unwrap();
        assert_eq!(limited_graph.nodes.len(), 2);
        assert!(limited_graph.truncated);
        assert_eq!(limited_graph.total_nodes, 3);

        // 大写 FTS5 保留字查询不能报错
        std::fs::write(dir.join("d.md"), "# D\n\nThis is NOT found AND OR NEAR here.\n").unwrap();
        let d_doc = parse::parse_document("# D\n\nThis is NOT found AND OR NEAR here.\n", "d");
        index
            .upsert_document("d.md", &dir.join("d.md"), 1, 40, &d_doc)
            .unwrap();
        let fts_reserved = index
            .with_conn(|c| query::search(c, index.fts, "NOT found AND OR NEAR", 10))
            .unwrap();
        assert!(!fts_reserved.is_empty());
        assert_eq!(fts_reserved[0].rel_path, "d.md");

        // 后置 tag: 与多 tag 组合过滤
        let tagged = index
            .with_conn(|c| query::search(c, index.fts, "参见 tag:项目 tag:共享", 10))
            .unwrap();
        assert!(!tagged.is_empty());
        assert!(tagged.iter().all(|h| h.rel_path == "a.md"));

        // [[b#section]] 锚点 wikilink 应当正确解析到 b.md
        std::fs::write(dir.join("e.md"), "# E\n\n参见 [[b#子标题]]。\n").unwrap();
        let e_doc = parse::parse_document("# E\n\n参见 [[b#子标题]]。\n", "e");
        index
            .upsert_document("e.md", &dir.join("e.md"), 1, 20, &e_doc)
            .unwrap();
        index.relink().unwrap();
        let e_out = index.with_conn(|c| query::outlinks(c, "e.md")).unwrap();
        assert_eq!(e_out.len(), 1);
        assert_eq!(e_out[0].rel_path, "b.md");

        // 仅改路径大小写再写入，不应产生重复文件行
        index
            .upsert_document(
                "B.MD",
                &dir.join("B.MD"),
                1,
                10,
                &parse::parse_document("# 乙文档\n\n正文内容\n", "B"),
            )
            .unwrap();
        let (files_after_case, _, _) = index.with_conn(|c| query::counts(c)).unwrap();
        assert_eq!(files_after_case, 5);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_dir_prefix_cleans_only_target_subtree() {
        let dir = crate::commands::test_temp_dir("remove-dir");
        let index = WorkspaceIndex::open(&dir, &dir.join("index.db")).unwrap();
        for rel in ["sub/a.md", "sub/nested/b.md", "sub2/c.md"] {
            let doc = parse::parse_document("# X\n", &stem_of(rel));
            index
                .upsert_document(rel, &dir.join(rel), 1, 4, &doc)
                .unwrap();
        }
        let removed = index.remove_dir_prefix("sub").unwrap();
        assert_eq!(removed, 2);
        let remaining = index.with_conn(|c| query::list_files(c, 10)).unwrap();
        let rels: Vec<&str> = remaining.iter().map(|f| f.rel_path.as_str()).collect();
        assert_eq!(rels, vec!["sub2/c.md"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
