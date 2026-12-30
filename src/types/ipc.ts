export type Eol = 'lf' | 'crlf';

export interface ReadMarkdownResult {
  text: string;
  mtime_ms: number;
  size: number;
  bom: boolean;
  eol: Eol;
}

export interface WriteConflict {
  disk_mtime_ms: number;
}

export interface WriteMarkdownResult {
  mtime_ms: number;
  conflict?: WriteConflict;
}

export interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  children?: TreeNode[];
}

export interface TemplateMeta {
  id: string;
  name: string;
  scope: 'workspace' | 'global' | 'builtin';
  path: string;
}

export interface SavedImage {
  rel_path: string;
  abs_path: string;
}

/* ---------- 工作区图片管理（B1） ---------- */

export interface WorkspaceAsset {
  abs_path: string;
  rel_path: string;
  name: string;
  size: number;
  mtime_ms: number;
  ref_count: number;
  referenced_by: string[];
}

export interface BrokenAssetRef {
  doc_path: string;
  doc_rel_path: string;
  raw_src: string;
  line: number;
}

export interface WorkspaceAssetsReport {
  root: string;
  assets: WorkspaceAsset[];
  broken_refs: BrokenAssetRef[];
  total_size: number;
  orphan_count: number;
  orphan_size: number;
}

export interface TrashAssetFailure {
  path: string;
  error: string;
}

export interface TrashAssetsResult {
  trashed: string[];
  failed: TrashAssetFailure[];
}

/* ---------- 图床上传（B2） ---------- */

export interface PicGoConfig {
  endpoint: string;
}

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  pathPrefix: string;
  publicBaseUrl: string;
  forcePathStyle: boolean;
}

export interface ImageUploadTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

/* ---------- 自定义主题与字体（B3） ---------- */

export interface CustomThemeMeta {
  id: string;
  name: string;
  dark: boolean;
  path: string;
}

/* ---------- 本地历史快照（C1） ---------- */

export type HistoryReason = 'save' | 'auto' | 'restore';

export interface HistoryEntry {
  id: string;
  timestamp_ms: number;
  size: number;
  sha256: string;
  reason: HistoryReason;
}

/* ---------- 轻量 Git 集成（C2） ---------- */

export interface GitRepoInfo {
  is_repo: boolean;
  git_available: boolean;
  repo_root: string | null;
  branch: string | null;
  ahead: number;
  behind: number;
}

export type GitStatusCode = 'M' | 'A' | 'D' | 'R' | 'U';

export interface GitFileStatus {
  rel_path: string;
  abs_path: string;
  code: GitStatusCode;
  staged: boolean;
  unstaged: boolean;
}

export interface GitCommandOutput {
  ok: boolean;
  summary: string;
  stdout: string;
  stderr: string;
}

export type FsChangeKind = 'create' | 'modify' | 'remove';

export interface FsChangeEvent {
  path: string;
  kind: FsChangeKind;
  mtime_ms: number;
}

export type WindowEffect = 'mica' | 'acrylic' | 'none';

/* ---------- 本地知识库索引（v0.2） ---------- */

export interface IndexStatus {
  root: string;
  ready: boolean;
  files: number;
  links: number;
  tags: number;
  last_updated: number | null;
  location: string;
  error?: string | null;
}

export interface FileEntry {
  path: string;
  rel_path: string;
  title: string;
  word_count: number;
}

export interface SearchHit {
  path: string;
  rel_path: string;
  title: string;
  line: number;
  snippet: string;
  score: number;
}

export interface LinkRef {
  path: string;
  rel_path: string;
  title: string;
  line: number;
  context: string;
  link_type: 'md' | 'wikilink';
  target_raw: string;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface GraphNode {
  id: number;
  path: string;
  title: string;
  degree: number;
}

export interface GraphEdge {
  source: number;
  target: number;
  type: 'md' | 'wikilink';
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated?: boolean;
  total_nodes?: number;
}

/** notos://index-progress 的事件载荷。 */
export interface IndexProgressPayload {
  root: string;
  done: number;
  total: number;
}

/** notos://index-updated 的事件载荷。 */
export interface IndexUpdatedPayload {
  root: string;
  files: number;
  links: number;
  tags: number;
}

export const EVENTS = {
  openFiles: 'notos://open-files',
  fsChanged: 'notos://fs-changed',
  closeRequested: 'notos://close-requested',
  indexProgress: 'notos://index-progress',
  indexUpdated: 'notos://index-updated',
  aiEvent: 'notos://ai-event',
} as const;
