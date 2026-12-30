import { ipc } from './ipc';
import { indexWorkspace } from './indexService';
import { parseText, serializeDocJSON } from './markdownBridge';
import type { TextAnchor } from '../editor/markdown/types';
import { useDocumentsStore, type DocumentSession } from '../stores/documentsStore';
import { findPane, usePanesStore } from '../stores/panesStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { useSettingsStore } from '../stores/settingsStore';
import { scheduleGitRefresh, useGitStore } from '../stores/gitStore';
import { getActiveEditor } from './editorRegistry';
import { notify } from '../stores/toastStore';
import { askDialog } from '../stores/dialogStore';
import { basename, normalizePath, samePath } from '../utils/path';
import type { FsChangeEvent, HistoryReason } from '../types/ipc';
import type { JSONContent } from '@tiptap/core';

/** 每个文档最近一次序列化产出的锚点（模式切换时用于光标映射）。 */
const anchorsByDoc = new Map<string, TextAnchor[]>();

/** 每个文档最近一次与磁盘一致的无 BOM 文本：序列化结果没变时跳过写盘（如撤销回原样、末尾只多了光标占位段落）。 */
const savedTextByDoc = new Map<string, string>();

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function getAnchors(id: string): TextAnchor[] {
  return anchorsByDoc.get(id) ?? [];
}

/** 记录某个文档当前的文本锚点（模式切换时用于光标近似映射）。 */
function rememberAnchors(
  id: string,
  docJSON: JSONContent,
  snapshots: DocumentSession['snapshots'],
  style: DocumentSession['style'],
): void {
  try {
    anchorsByDoc.set(id, serializeDocJSON(docJSON, snapshots, style).anchors);
  } catch {
    /* 锚点只是锦上添花，失败时按块首夹紧 */
  }
}

let seq = 0;
function newDocId(): string {
  return 'doc_' + Date.now().toString(36) + '_' + (seq++).toString(36);
}

function errMessage(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
}

/** 自身写入引发的事件抑制窗口（按路径）。 */
const suppress = new Map<string, number>();

function suppressKey(path: string): string {
  return normalizePath(path).toLowerCase();
}

function suppressPath(path: string): void {
  suppress.set(suppressKey(path), Date.now() + 500);
}

function isSuppressed(path: string): boolean {
  const key = suppressKey(path);
  const until = suppress.get(key);
  if (until === undefined) return false;
  if (Date.now() > until) {
    suppress.delete(key);
    return false;
  }
  return true;
}

function isUnder(path: string, root: string): boolean {
  const p = normalizePath(path).toLowerCase();
  const r = normalizePath(root).toLowerCase().replace(/\\+$/, '');
  return p === r || p.startsWith(r + '\\');
}

function focusDocument(id: string): void {
  const paneId = usePanesStore.getState().paneOf(id);
  if (paneId) usePanesStore.getState().activate(paneId, id);
}

export async function openPath(
  rawPath: string,
  options: { silent?: boolean } = {},
): Promise<string | null> {
  const path = normalizePath(rawPath);
  const existing = useDocumentsStore.getState().byPath(path, samePath);
  if (existing) {
    useSettingsStore.getState().recordRecentFile(path);
    if (usePanesStore.getState().paneOf(existing.id)) {
      focusDocument(existing.id);
    } else {
      // 会话仍在但已不在任何窗格（例如关闭窗格之后）：重新挂到当前窗格
      usePanesStore.getState().openTab(existing.id);
    }
    return existing.id;
  }
  try {
    const res = await ipc.readMarkdown(path);
    const parsed = parseText(res.text);
    const id = newDocId();
    const session: DocumentSession = {
      id,
      path,
      title: basename(path),
      diskMtime: res.mtime_ms,
      dirty: false,
      version: 0,
      text: res.text,
      docJSON: parsed.docJSON,
      pmStale: false,
      textStale: false,
      snapshots: parsed.snapshots,
      style: { ...parsed.style, bom: res.bom, eol: res.eol },
      conflict: null,
      deletedOnDisk: false,
    };
    useDocumentsStore.getState().add(session);
    savedTextByDoc.set(id, stripBom(res.text));
    rememberAnchors(id, parsed.docJSON, session.snapshots, session.style);
    await ipc.watchPath(path, false);
    usePanesStore.getState().openTab(id);
    useSettingsStore.getState().recordRecentFile(path);
    return id;
  } catch (error) {
    if (!options.silent) notify('无法打开 ' + basename(path) + '：' + errMessage(error), 'error');
    return null;
  }
}

export async function openFileDialog(): Promise<void> {
  try {
    const picked = await ipc.pickOpenFile();
    if (typeof picked === 'string') await openPath(picked);
  } catch (error) {
    notify('打开文件失败：' + errMessage(error), 'error');
  }
}

export function createUntitled(): string {
  const parsed = parseText('');
  const id = newDocId();
  const session: DocumentSession = {
    id,
    path: null,
    title: '未命名',
    diskMtime: null,
    dirty: false,
    version: 0,
    text: '',
    docJSON: parsed.docJSON,
    pmStale: false,
    textStale: false,
    snapshots: parsed.snapshots,
    style: parsed.style,
    conflict: null,
    deletedOnDisk: false,
  };
  useDocumentsStore.getState().add(session);
  savedTextByDoc.set(id, '');
  rememberAnchors(id, parsed.docJSON, session.snapshots, session.style);
  usePanesStore.getState().openTab(id);
  return id;
}

/** 创建带初始正文的未命名文档（供模板与 AI 存为新文档复用）。 */
export function createDocumentWithContent(content: string, title = '未命名'): string {
  const parsed = parseText(content);
  const id = newDocId();
  const session: DocumentSession = {
    id,
    path: null,
    title: title.trim() || '未命名',
    diskMtime: null,
    dirty: content.length > 0,
    version: 0,
    text: content,
    docJSON: parsed.docJSON,
    pmStale: false,
    textStale: false,
    snapshots: parsed.snapshots,
    style: parsed.style,
    conflict: null,
    deletedOnDisk: false,
  };
  useDocumentsStore.getState().add(session);
  savedTextByDoc.set(id, '');
  rememberAnchors(id, parsed.docJSON, session.snapshots, session.style);
  usePanesStore.getState().openTab(id);
  return id;
}

/** 从会话快照恢复一个未命名草稿（不立即打开标签，交由 buildRestoredPanes 挂回原窗格）。 */
export function restoreDraft(draft: { title: string; text: string }): string {
  const parsed = parseText(draft.text);
  const id = newDocId();
  const session: DocumentSession = {
    id,
    path: null,
    title: draft.title || '未命名',
    diskMtime: null,
    dirty: true,
    version: 0,
    text: draft.text,
    docJSON: parsed.docJSON,
    pmStale: false,
    textStale: false,
    snapshots: parsed.snapshots,
    style: parsed.style,
    conflict: null,
    deletedOnDisk: false,
  };
  useDocumentsStore.getState().add(session);
  savedTextByDoc.set(id, '');
  rememberAnchors(id, parsed.docJSON, session.snapshots, session.style);
  return id;
}

/** 取最新的 ProseMirror 文档（必要时由文本重新解析）。 */
export function ensureDoc(id: string): JSONContent | null {
  const store = useDocumentsStore.getState();
  const session = store.get(id);
  if (!session) return null;
  if (!session.pmStale && session.docJSON) return session.docJSON;
  const parsed = parseText(session.text);
  const nextStyle = { ...parsed.style, bom: session.style.bom, eol: session.style.eol };
  store.update(id, {
    docJSON: parsed.docJSON,
    snapshots: parsed.snapshots,
    style: nextStyle,
    pmStale: false,
  });
  rememberAnchors(id, parsed.docJSON, parsed.snapshots, nextStyle);
  return parsed.docJSON;
}

/** 取最新的文本（必要时由文档序列化，脏块复用原始片段）。内存中不含 BOM。 */
export function ensureText(id: string): string {
  const store = useDocumentsStore.getState();
  const session = store.get(id);
  if (!session) return '';
  if (!session.textStale) return session.text;
  if (!session.docJSON) return session.text;
  const { text, anchors } = serializeDocJSON(session.docJSON, session.snapshots, session.style);
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  anchorsByDoc.set(id, anchors);
  store.update(id, { text: cleanText, textStale: false });
  return cleanText;
}

/** 为指定路径写入一条本地历史快照（失败静默，不阻断保存/恢复主流程）。 */
export async function createHistorySnapshot(
  path: string,
  content: string,
  reason: HistoryReason,
): Promise<void> {
  const settings = useSettingsStore.getState();
  try {
    await ipc.historyCreateSnapshot(
      normalizePath(path),
      content,
      reason,
      settings.historyMaxSnapshots,
      settings.historyMaxDays,
    );
  } catch {
    /* 历史快照属于增强保护，失败不阻断文档主流程 */
  }
}

/**
 * 恢复指定文档为历史内容：先以 `reason: 'restore'` 备份当前版本，再写入并保存。
 */
export async function restoreDocumentContent(path: string, restoredText: string): Promise<void> {
  const normalized = normalizePath(path);
  let session = useDocumentsStore.getState().byPath(normalized, samePath);
  if (session) {
    const currentText = ensureText(session.id);
    await createHistorySnapshot(normalized, currentText, 'restore');
  } else {
    try {
      const disk = await ipc.readMarkdown(normalized);
      await createHistorySnapshot(normalized, stripBom(disk.text), 'restore');
    } catch {
      /* 文件可能刚被外部删除，继续尝试恢复 */
    }
    const openedId = await openPath(normalized);
    if (!openedId) throw new Error('无法打开文档以恢复内容');
    session = useDocumentsStore.getState().get(openedId);
  }
  if (!session) throw new Error('文档会话不存在');
  useDocumentsStore.getState().writeText(session.id, restoredText);
  const res = await saveDocument(session.id, { force: true, reason: 'restore' });
  if (res === 'cancelled') throw new Error('恢复保存失败');
}

export async function saveDocument(
  id: string,
  options: { force?: boolean; saveAs?: boolean; reason?: HistoryReason } = {},
): Promise<'saved' | 'conflict' | 'cancelled'> {
  const store = useDocumentsStore.getState();
  const session = store.get(id);
  if (!session) return 'cancelled';
  let path = session.path;
  if (!path || options.saveAs) {
    const picked = await ipc.pickSaveMarkdown(session.path ?? session.title + '.md');
    if (!picked) return 'cancelled';
    path = normalizePath(picked);
  }
  const rawText = ensureText(id);
  // 序列化结果与上次写入磁盘的文本完全一致：跳过写盘，避免无意义的 mtime 变动与磁盘事件
  if (
    !options.force &&
    !options.saveAs &&
    path === session.path &&
    session.diskMtime !== null &&
    !session.conflict &&
    !session.deletedOnDisk &&
    savedTextByDoc.get(id) === rawText
  ) {
    store.markSaved(id, { path, title: basename(path), diskMtime: session.diskMtime });
    const refreshed = parseText(rawText);
    const nextStyle = { ...refreshed.style, bom: session.style.bom, eol: session.style.eol };
    store.update(id, { snapshots: refreshed.snapshots, style: nextStyle });
    rememberAnchors(id, refreshed.docJSON, refreshed.snapshots, nextStyle);
    return 'saved';
  }
  // 写盘是异步的：记录写入开始时的版本，返回后若已前进说明保存期间有新编辑，不能标记为已保存
  const versionAtWrite = useDocumentsStore.getState().get(id)?.version ?? session.version;
  const diskText =
    session.style.bom && rawText.charCodeAt(0) !== 0xfeff ? '\uFEFF' + rawText : rawText;
  const expected = options.force || path !== session.path ? null : session.diskMtime;
  try {
    const res = await ipc.writeMarkdownAtomic(path, diskText, expected);
    if (res.conflict) {
      store.update(id, { conflict: { diskMtime: res.conflict.disk_mtime_ms } });
      return 'conflict';
    }
    suppressPath(path);
    savedTextByDoc.set(id, rawText);
    const versionAfterWrite = useDocumentsStore.getState().get(id)?.version ?? versionAtWrite;
    store.markSaved(id, {
      path,
      title: basename(path),
      diskMtime: res.mtime_ms,
      keepDirty: versionAfterWrite !== versionAtWrite,
    });
    // 刷新脏块快照基线，使后续编辑基于刚刚保存的版本做最小 Diff
    const refreshed = parseText(rawText);
    const nextStyle = { ...refreshed.style, bom: session.style.bom, eol: session.style.eol };
    store.update(id, {
      snapshots: refreshed.snapshots,
      style: nextStyle,
    });
    rememberAnchors(id, refreshed.docJSON, refreshed.snapshots, nextStyle);
    if (path !== session.path) {
      await ipc.watchPath(path, false);
      if (session.path) await ipc.unwatchPath(session.path).catch(() => undefined);
    }
    useSettingsStore.getState().recordRecentFile(path);
    if (useSettingsStore.getState().historyEnabled) {
      void createHistorySnapshot(path, rawText, options.reason ?? 'save');
    }
    if (useGitStore.getState().isRepo) {
      scheduleGitRefresh();
    }
    return 'saved';
  } catch (error) {
    notify('保存失败：' + errMessage(error), 'error');
    return 'cancelled';
  }
}

/** 自动保存：最后一次输入之后等待的毫秒数。 */
export const AUTO_SAVE_DELAY = 1200;

/**
 * 启动自动保存：对已有磁盘路径、非冲突、非磁盘已删除的脏文档，
 * 在最后一次编辑后 AUTO_SAVE_DELAY 毫秒写入磁盘（类似 Typora 的即时保存）。
 *
 * - 每次编辑都会重置静默计时；输入法组合期间不落盘，稍后重试；
 * - 写入过程中又有新编辑时，保存结束后再等一个静默窗口；
 * - 未命名文档、冲突文档、磁盘已删除的文档不自动保存；
 * - 保存失败不自动重试，避免持续弹出错误提示。
 *
 * 返回停止函数（取消所有计时并退订）。
 */
export function startAutoSave(): () => void {
  const timers = new Map<string, number>();
  const versions = new Map<string, number>();
  const saving = new Set<string>();
  let disposed = false;

  const clearTimer = (id: string) => {
    const timer = timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.delete(id);
    }
  };

  const schedule = (id: string, delay: number) => {
    clearTimer(id);
    timers.set(
      id,
      window.setTimeout(() => {
        timers.delete(id);
        void run(id);
      }, delay),
    );
  };

  const run = async (id: string) => {
    if (disposed || saving.has(id)) return;
    if (!useSettingsStore.getState().autoSave) return;
    const session = useDocumentsStore.getState().get(id);
    if (!session || !session.dirty || !session.path || session.conflict || session.deletedOnDisk) {
      return;
    }
    // 中文输入法组合期间不落盘，稍后再试
    if (getActiveEditor()?.view.composing) {
      schedule(id, 600);
      return;
    }
    saving.add(id);
    const before = session.version;
    try {
      await saveDocument(id, { reason: 'auto' });
    } finally {
      saving.delete(id);
      const after = useDocumentsStore.getState().get(id);
      // 只有保存期间又发生了新编辑才重排；失败 / 冲突时不自动重试
      if (
        !disposed &&
        after?.dirty &&
        after.path &&
        !after.conflict &&
        !after.deletedOnDisk &&
        after.version !== before
      ) {
        schedule(id, AUTO_SAVE_DELAY);
      }
    }
  };

  const sync = () => {
    if (disposed) return;
    const enabled = useSettingsStore.getState().autoSave;
    const docs = useDocumentsStore.getState().documents;
    for (const session of Object.values(docs)) {
      const eligible =
        enabled && session.dirty && !!session.path && !session.conflict && !session.deletedOnDisk;
      if (!eligible) {
        clearTimer(session.id);
        versions.delete(session.id);
        continue;
      }
      if (saving.has(session.id)) continue;
      if (versions.get(session.id) === session.version) continue;
      versions.set(session.id, session.version);
      schedule(session.id, AUTO_SAVE_DELAY);
    }
    for (const id of Array.from(versions.keys())) {
      if (!docs[id]) {
        clearTimer(id);
        versions.delete(id);
      }
    }
  };

  const offDocs = useDocumentsStore.subscribe(sync);
  const offSettings = useSettingsStore.subscribe(sync);
  sync();
  return () => {
    disposed = true;
    offDocs();
    offSettings();
    for (const timer of timers.values()) window.clearTimeout(timer);
    timers.clear();
    versions.clear();
  };
}

export async function reloadFromDisk(id: string): Promise<void> {
  const store = useDocumentsStore.getState();
  const session = store.get(id);
  if (!session || !session.path) return;
  try {
    const res = await ipc.readMarkdown(session.path);
    const parsed = parseText(res.text);
    const nextStyle = { ...parsed.style, bom: res.bom, eol: res.eol };
    savedTextByDoc.set(id, stripBom(res.text));
    rememberAnchors(id, parsed.docJSON, parsed.snapshots, nextStyle);
    store.update(id, {
      text: res.text,
      docJSON: parsed.docJSON,
      snapshots: parsed.snapshots,
      style: nextStyle,
      pmStale: false,
      textStale: false,
      dirty: false,
      conflict: null,
      deletedOnDisk: false,
      diskMtime: res.mtime_ms,
      version: session.version + 1,
    });
  } catch (error) {
    notify('重新加载失败：' + errMessage(error), 'error');
  }
}

export type ConflictAction = 'reload' | 'keep' | 'overwrite' | 'saveAs';

export async function resolveConflict(id: string, action: ConflictAction): Promise<void> {
  const store = useDocumentsStore.getState();
  if (action === 'reload') {
    await reloadFromDisk(id);
    return;
  }
  if (action === 'keep') {
    store.update(id, { conflict: null });
    return;
  }
  if (action === 'overwrite') {
    await saveDocument(id, { force: true });
    return;
  }
  await saveDocument(id, { saveAs: true });
}

export async function handleFsChange(event: FsChangeEvent): Promise<void> {
  const path = normalizePath(event.path);
  if (isSuppressed(path)) return;
  const workspace = useWorkspaceStore.getState();
  if (workspace.root && isUnder(path, workspace.root)) {
    void refreshTree();
    if (useGitStore.getState().isRepo) {
      scheduleGitRefresh();
    }
  }
  const session = useDocumentsStore.getState().byPath(path, samePath);
  if (!session) return;
  if (event.kind === 'remove') {
    useDocumentsStore.getState().update(session.id, { deletedOnDisk: true });
    return;
  }
  if (session.diskMtime !== null && Math.abs(event.mtime_ms - session.diskMtime) <= 1) {
    return;
  }
  if (session.dirty) {
    useDocumentsStore
      .getState()
      .update(session.id, { conflict: { diskMtime: event.mtime_ms } });
    return;
  }
  await reloadFromDisk(session.id);
}

/** 懒加载某个目录的子节点（后端按层返回目录树）。 */
export async function loadChildren(path: string): Promise<void> {
  try {
    const node = await ipc.openFolderTree(path);
    useWorkspaceStore.getState().mergeChildren(path, node);
  } catch {
    /* 目录暂时不可读时保持原样 */
  }
}

export async function refreshTree(): Promise<void> {
  const { root, expanded, setTree, setLoading } = useWorkspaceStore.getState();
  if (!root) return;
  setLoading(true);
  try {
    setTree(await ipc.openFolderTree(root));
    const opened = Object.entries(expanded)
      .filter(([, isOpen]) => isOpen)
      .map(([path]) => path);
    for (const path of opened) {
      if (path !== root) await loadChildren(path);
    }
  } catch {
    /* 目录暂时不可读时保持旧树 */
  } finally {
    setLoading(false);
  }
}

export async function openFolder(
  rawRoot: string,
  options: { silent?: boolean } = {},
): Promise<boolean> {
  const root = normalizePath(rawRoot);
  const oldRoot = useWorkspaceStore.getState().root;
  try {
    const tree = await ipc.openFolderTree(root);
    if (oldRoot && !samePath(oldRoot, root)) {
      void ipc.unwatchPath(oldRoot).catch(() => undefined);
    }
    useWorkspaceStore.getState().setRoot(root);
    useWorkspaceStore.getState().setTree(tree);
    useWorkspaceStore.getState().toggleDir(root);
    await ipc.watchPath(root, true);
    useSettingsStore.getState().recordRecentWorkspace(root);
  } catch (error) {
    if (!options.silent) notify('无法打开文件夹：' + errMessage(error), 'error');
    return false;
  }
  // 本地知识库索引与 Git 仓库检测是增强能力：失败不会影响已打开的文件夹
  void indexWorkspace(root);
  void useGitStore.getState().refresh(root);
  return true;
}

export async function openFolderDialog(): Promise<void> {
  try {
    const picked = await ipc.pickOpenFolder();
    if (typeof picked === 'string') await openFolder(picked);
  } catch (error) {
    notify('打开文件夹失败：' + errMessage(error), 'error');
  }
}

async function disposeDocument(id: string): Promise<void> {
  const session = useDocumentsStore.getState().get(id);
  if (session?.path) {
    try {
      await ipc.unwatchPath(session.path);
    } catch {
      /* ignore */
    }
  }
  anchorsByDoc.delete(id);
  savedTextByDoc.delete(id);
  useDocumentsStore.getState().remove(id);
}

/**
 * 关闭窗格：同时释放不再被任何窗格引用的干净文档。
 * 未保存的文档保留在会话里（避免丢数据），之后从文件树重新打开即可继续编辑。
 */
export function closePane(paneId: string): void {
  const leaf = findPane(usePanesStore.getState().root, paneId);
  const tabIds = leaf?.tabIds ?? [];
  usePanesStore.getState().closePane(paneId);
  for (const id of tabIds) {
    const session = useDocumentsStore.getState().get(id);
    if (!session || session.dirty) continue;
    if (usePanesStore.getState().panesOf(id).length === 0) void disposeDocument(id);
  }
}

export async function closeTab(paneId: string, docId: string): Promise<void> {
  const session = useDocumentsStore.getState().get(docId);
  const lastPaneForDoc = usePanesStore.getState().panesOf(docId).length <= 1;
  if (session?.dirty && lastPaneForDoc) {
    const answer = await askDialog('未保存的更改', '「' + session.title + '」有未保存的更改。', [
      { id: 'save', label: '保存', kind: 'primary' },
      { id: 'discard', label: '不保存', kind: 'danger' },
      { id: 'cancel', label: '取消' },
    ]);
    if (answer === 'cancel') return;
    if (answer === 'save') {
      const result = await saveDocument(docId);
      if (result === 'cancelled') return;
      if (result === 'conflict') {
        notify('保存冲突：请先在提示条中选择处理方式', 'error');
        return;
      }
    }
  }
  usePanesStore.getState().closeTab(paneId, docId);
  if (usePanesStore.getState().panesOf(docId).length === 0) {
    await disposeDocument(docId);
  }
}

/** 窗口关闭前调用：处理所有未保存文档；全部处理完返回 true。 */
export async function confirmCloseAll(): Promise<boolean> {
  const dirty = useDocumentsStore.getState().dirtyIds();
  for (const id of dirty) {
    const session = useDocumentsStore.getState().get(id);
    if (!session) continue;
    const answer = await askDialog(
      '未保存的更改',
      '「' + session.title + '」有未保存的更改。',
      [
        { id: 'save', label: '保存', kind: 'primary' },
        { id: 'discard', label: '不保存', kind: 'danger' },
        { id: 'cancel', label: '取消' },
      ],
    );
    if (answer === 'cancel') return false;
    if (answer === 'save') {
      const result = await saveDocument(id);
      if (result !== 'saved') return false;
    }
  }
  return true;
}
