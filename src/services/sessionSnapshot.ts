import type { DocumentSession, ViewMode } from '../stores/documentsStore';
import { AI_PANE_ID } from '../stores/panesStore';
import type { PaneLeaf, PaneSplit, PaneTree } from '../stores/panesStore';
import { normalizePath } from '../utils/path';

/** localStorage 中保存会话快照的键。 */
export const SESSION_STORAGE_KEY = 'notos.session';
export const SESSION_VERSION = 1;

/** 单个未命名草稿大小上限（256 KB）。 */
export const MAX_DRAFT_BYTES = 256 * 1024;
/** 所有未命名草稿合计大小上限（1 MB），避免占满 localStorage。 */
export const MAX_TOTAL_DRAFT_BYTES = 1024 * 1024;

export interface SavedDraft {
  id: string;
  title: string;
  text: string;
}

export type SavedTab = { path: string; mode: ViewMode } | { draftId: string; mode: ViewMode };

export interface SavedPaneLeaf {
  kind: 'pane';
  tabs: SavedTab[];
  /** 活动标签在 tabs 中的下标；空窗格为 -1。 */
  active: number;
}

export interface SavedPaneSplit {
  kind: 'split';
  direction: 'row' | 'column';
  sizes: number[];
  children: SavedPaneNode[];
}

/** 布局里的 AI 窗格（不参与 activePane 下标计数）。 */
export interface SavedPaneAi {
  kind: 'ai';
}

export type SavedPaneNode = SavedPaneLeaf | SavedPaneSplit | SavedPaneAi;

export interface SessionSnapshot {
  version: typeof SESSION_VERSION;
  /** 工作区根目录；null 表示上次是单文件模式。 */
  workspaceRoot: string | null;
  /** 上次展开的文件夹绝对路径（不含根目录）。 */
  expanded: string[];
  panes: SavedPaneNode;
  /** 活动窗格在叶子先序遍历中的下标。 */
  activePane: number;
  /** 非空的未命名草稿（可选字段，保持与旧快照兼容）。 */
  drafts?: SavedDraft[];
}

export interface CaptureInput {
  workspaceRoot: string | null;
  expanded: Record<string, boolean>;
  paneRoot: PaneTree;
  activePaneId: string;
  docs: Record<string, Pick<DocumentSession, 'path'> & Partial<Pick<DocumentSession, 'title' | 'text'>>>;
  /** 可选：读取文档最新序列化文本（用于把 WYSIWYG 中的未命名草稿同步进快照）。 */
  resolveText?: (id: string) => string;
}

export function normalizeViewMode(value: unknown): ViewMode {
  return value === 'source' || value === 'read' ? value : 'edit';
}

function byteLength(text: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length * 2;
}

function isUnder(path: string, root: string): boolean {
  const p = normalizePath(path).toLowerCase();
  const r = normalizePath(root).toLowerCase().replace(/\\+$/, '');
  return p === r || p.startsWith(r + '\\');
}

/** 从当前界面状态抓取可持久化的会话快照；没有可恢复内容时返回 null。 */
export function captureSession(input: CaptureInput): SessionSnapshot | null {
  let leafCursor = 0;
  let activeLeaf = -1;
  const drafts: SavedDraft[] = [];
  const draftIdByDoc = new Map<string, string>();
  let totalDraftBytes = 0;

  const ensureDraft = (docId: string): string | null => {
    const existing = draftIdByDoc.get(docId);
    if (existing) return existing;
    const doc = input.docs[docId];
    if (!doc) return null;
    const text = input.resolveText ? input.resolveText(docId) : (doc.text ?? '');
    if (!text || text.trim().length === 0) return null;
    const size = byteLength(text);
    if (size > MAX_DRAFT_BYTES || totalDraftBytes + size > MAX_TOTAL_DRAFT_BYTES) return null;
    const draftId = 'draft_' + drafts.length;
    draftIdByDoc.set(docId, draftId);
    drafts.push({ id: draftId, title: doc.title || '未命名', text });
    totalDraftBytes += size;
    return draftId;
  };

  const mapNode = (node: PaneTree): SavedPaneNode => {
    if (node.kind === 'ai') return { kind: 'ai' };
    if (node.kind === 'pane') {
      const tabs: SavedPaneLeaf['tabs'] = [];
      let active = -1;
      for (const tabId of node.tabIds) {
        const doc = input.docs[tabId];
        const path = doc?.path ?? null;
        if (path) {
          if (tabId === node.activeTabId) active = tabs.length;
          tabs.push({ path: normalizePath(path), mode: normalizeViewMode(node.viewModes[tabId]) });
          continue;
        }
        const draftId = ensureDraft(tabId);
        if (!draftId) continue;
        if (tabId === node.activeTabId) active = tabs.length;
        tabs.push({ draftId, mode: normalizeViewMode(node.viewModes[tabId]) });
      }
      if (active < 0 && tabs.length > 0) active = 0;
      if (node.id === input.activePaneId) activeLeaf = leafCursor;
      leafCursor += 1;
      return { kind: 'pane', tabs, active };
    }
    return {
      kind: 'split',
      direction: node.direction,
      sizes: node.sizes.slice(),
      children: node.children.map(mapNode),
    };
  };
  const panes = mapNode(input.paneRoot);
  const root = input.workspaceRoot ? normalizePath(input.workspaceRoot) : null;
  const expanded = root
    ? Object.keys(input.expanded)
        .filter((path) => input.expanded[path])
        .map(normalizePath)
        .filter((path) => isUnder(path, root) && path.toLowerCase() !== root.toLowerCase())
    : [];

  let tabCount = 0;
  const count = (node: SavedPaneNode) => {
    if (node.kind === 'pane') tabCount += node.tabs.length;
    else if (node.kind === 'split') node.children.forEach(count);
  };
  count(panes);
  if (!root && tabCount === 0) return null;
  const snapshot: SessionSnapshot = {
    version: SESSION_VERSION,
    workspaceRoot: root,
    expanded,
    panes,
    activePane: activeLeaf >= 0 ? activeLeaf : 0,
  };
  if (drafts.length > 0) snapshot.drafts = drafts;
  return snapshot;
}

function parseDrafts(raw: unknown): SavedDraft[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedDraft[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    if (typeof d.id !== 'string' || !d.id || seen.has(d.id)) continue;
    if (typeof d.text !== 'string' || d.text.trim().length === 0) continue;
    const size = byteLength(d.text);
    if (size > MAX_DRAFT_BYTES || totalBytes + size > MAX_TOTAL_DRAFT_BYTES) continue;
    const title = typeof d.title === 'string' && d.title.trim() ? d.title : '未命名';
    seen.add(d.id);
    out.push({ id: d.id, title, text: d.text });
    totalBytes += size;
  }
  return out;
}

function parseNode(
  value: unknown,
  depth: number,
  validDraftIds: Set<string>,
  ctx: { aiSeen: boolean },
): SavedPaneNode | null {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  const node = value as Record<string, unknown>;
  if (node.kind === 'ai') {
    // 整个布局最多保留一个 AI 窗格
    if (ctx.aiSeen) return null;
    ctx.aiSeen = true;
    return { kind: 'ai' };
  }
  if (node.kind === 'pane') {
    const rawTabs = Array.isArray(node.tabs) ? node.tabs.slice(0, 200) : [];
    const tabs: SavedPaneLeaf['tabs'] = [];
    for (const item of rawTabs) {
      if (!item || typeof item !== 'object') continue;
      const tab = item as Record<string, unknown>;
      if (typeof tab.path === 'string' && tab.path) {
        tabs.push({ path: normalizePath(tab.path), mode: normalizeViewMode(tab.mode) });
      } else if (typeof tab.draftId === 'string' && validDraftIds.has(tab.draftId)) {
        tabs.push({ draftId: tab.draftId, mode: normalizeViewMode(tab.mode) });
      }
    }
    const activeRaw = typeof node.active === 'number' && Number.isFinite(node.active) ? Math.trunc(node.active) : 0;
    const active = tabs.length === 0 ? -1 : Math.max(0, Math.min(activeRaw, tabs.length - 1));
    return { kind: 'pane', tabs, active };
  }
  if (node.kind === 'split') {
    const direction = node.direction === 'column' ? 'column' : 'row';
    const rawChildren = Array.isArray(node.children) ? node.children.slice(0, 8) : [];
    const rawSizes = Array.isArray(node.sizes) ? node.sizes : [];
    const children: SavedPaneNode[] = [];
    const sizes: number[] = [];
    rawChildren.forEach((child, index) => {
      const parsed = parseNode(child, depth + 1, validDraftIds, ctx);
      if (!parsed) return;
      children.push(parsed);
      const rawSize = rawSizes[index];
      const fallback = rawChildren.length > 0 ? 100 / rawChildren.length : 100;
      sizes.push(typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0 ? rawSize : fallback);
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return { kind: 'split', direction, sizes, children };
  }
  return null;
}

/** 解析并校验持久化的快照（接受 JSON 字符串或已解析对象）；无效时返回 null。 */
export function parseSession(raw: unknown): SessionSnapshot | null {
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw) return null;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  if (obj.version !== SESSION_VERSION) return null;
  const drafts = parseDrafts(obj.drafts);
  const validDraftIds = new Set(drafts.map((d) => d.id));
  const panes = parseNode(obj.panes, 0, validDraftIds, { aiSeen: false });
  if (!panes || countLeaves(panes) === 0) return null;
  const workspaceRoot =
    typeof obj.workspaceRoot === 'string' && obj.workspaceRoot ? normalizePath(obj.workspaceRoot) : null;
  const expandedRaw = Array.isArray(obj.expanded) ? obj.expanded : [];
  // 只保留工作区内、且不是根目录本身的展开项（防止被篡改的快照触发对任意目录的懒加载）
  const expanded = workspaceRoot
    ? expandedRaw
        .filter((path): path is string => typeof path === 'string' && path.length > 0)
        .map(normalizePath)
        .filter((path) => isUnder(path, workspaceRoot) && path.toLowerCase() !== workspaceRoot.toLowerCase())
    : [];
  const activeRaw =
    typeof obj.activePane === 'number' && Number.isFinite(obj.activePane) ? Math.trunc(obj.activePane) : 0;
  const activePane = Math.max(0, Math.min(activeRaw, countLeaves(panes) - 1));
  const snapshot: SessionSnapshot = { version: SESSION_VERSION, workspaceRoot, expanded, panes, activePane };
  if (drafts.length > 0) snapshot.drafts = drafts;
  return snapshot;
}

export function countLeaves(node: SavedPaneNode): number {
  if (node.kind === 'pane') return 1;
  if (node.kind === 'split') return node.children.reduce((sum, child) => sum + countLeaves(child), 0);
  return 0;
}

/** 按出现顺序收集快照中所有不重复的文件路径（大小写不敏感去重，跳过未命名草稿）。 */
export function sessionPaths(snapshot: SessionSnapshot): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const walk = (node: SavedPaneNode) => {
    if (node.kind === 'pane') {
      for (const tab of node.tabs) {
        if (!('path' in tab)) continue;
        const key = normalizePath(tab.path).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(tab.path);
      }
    } else if (node.kind === 'split') {
      node.children.forEach(walk);
    }
  };
  walk(snapshot.panes);
  return out;
}

export interface RestoredPanes {
  root: PaneTree;
  activePaneId: string;
  tabCount: number;
}

/**
 * 把快照中的路径与草稿 id 映射为已打开文档的 id，重建窗格树。
 * 找不到对应文档的标签直接丢弃；所有标签都被丢弃时返回 null（不改变默认窗格）。
 */
export function buildRestoredPanes(
  snapshot: SessionSnapshot,
  resolveDocId: (path: string) => string | null,
  resolveDraftId?: (draftId: string) => string | null,
): RestoredPanes | null {
  let paneSeq = 0;
  let splitSeq = 0;
  const leafIds: string[] = [];
  const leafHasTabs: boolean[] = [];
  let tabCount = 0;
  let aiSeen = false;
  const convert = (node: SavedPaneNode): PaneTree | null => {
    if (node.kind === 'ai') {
      if (aiSeen) return null;
      aiSeen = true;
      return { kind: 'ai', id: AI_PANE_ID };
    }
    if (node.kind === 'pane') {
      const id = 'pane_restore_' + paneSeq++;
      const tabIds: string[] = [];
      const viewModes: Record<string, ViewMode> = {};
      const seen = new Set<string>();
      const mapped: { origIndex: number; docId: string }[] = [];
      node.tabs.forEach((tab, origIndex) => {
        const docId =
          'path' in tab
            ? resolveDocId(tab.path)
            : (resolveDraftId?.(tab.draftId) ?? null);
        if (!docId || seen.has(docId)) return;
        seen.add(docId);
        mapped.push({ origIndex, docId });
        tabIds.push(docId);
        viewModes[docId] = normalizeViewMode(tab.mode);
      });
      tabCount += tabIds.length;
      leafIds.push(id);
      leafHasTabs.push(tabIds.length > 0);
      const activeHit = mapped.find((item) => item.origIndex === node.active) ?? mapped[0];
      const leaf: PaneLeaf = {
        kind: 'pane',
        id,
        tabIds,
        activeTabId: activeHit ? activeHit.docId : null,
        viewModes,
      };
      return leaf;
    }
    const children: PaneTree[] = [];
    const rawSizes: number[] = [];
    node.children.forEach((child, index) => {
      const converted = convert(child);
      if (!converted) return;
      children.push(converted);
      rawSizes.push(node.sizes[index] ?? 50);
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    const total = rawSizes.reduce((a, b) => a + b, 0) || 1;
    const sizes =
      children.length === node.sizes.length
        ? node.sizes.slice()
        : rawSizes.map((size) => (size / total) * 100);
    const split: PaneSplit = {
      kind: 'split',
      id: 'split_restore_' + splitSeq++,
      direction: node.direction,
      children,
      sizes,
    };
    return split;
  };
  const root = convert(snapshot.panes);
  if (!root || tabCount === 0) return null;
  let activeIndex = Math.max(0, Math.min(snapshot.activePane, leafIds.length - 1));
  if (!leafHasTabs[activeIndex]) {
    const fallback = leafHasTabs.findIndex(Boolean);
    if (fallback >= 0) activeIndex = fallback;
  }
  return { root, activePaneId: leafIds[activeIndex] ?? '', tabCount };
}
