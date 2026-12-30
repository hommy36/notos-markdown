import type { UnlistenFn } from '@tauri-apps/api/event';
import { ipc, onIndexProgress, onIndexUpdated } from './ipc';
import { pathKey, useIndexStore } from '../stores/indexStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { notify } from '../stores/toastStore';
import type { GraphData, IndexStatus } from '../types/ipc';
import { samePath } from '../utils/path';

function errMessage(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
}

function currentRoot(): string | null {
  return useWorkspaceStore.getState().root;
}

function isCurrentRoot(root: string | null): boolean {
  const current = currentRoot();
  if (!current || !root) return false;
  return samePath(current, root);
}

/** 索引是否可用于检索 / 链接面板：已打开工作区且后端未报错。 */
export function indexAvailability(): { usable: boolean; reason: string | null } {
  const { status, statusError, filesError } = useIndexStore.getState();
  if (!currentRoot()) return { usable: false, reason: '打开文件夹后可使用' };
  if (status?.error) return { usable: false, reason: '索引不可用：' + status.error };
  if (statusError) return { usable: false, reason: '索引不可用：' + statusError };
  if (status && !status.ready && filesError) return { usable: false, reason: '索引不可用：' + filesError };
  return { usable: true, reason: null };
}

let indexSeq = 0;
let statusSeq = 0;
let filesSeq = 0;
let tagsSeq = 0;
let scanningRoot: string | null = null;
let filesInFlightRoot: string | null = null;

/**
 * 打开工作区后建立（或复用）索引：索引失败只提示，不影响文件夹本身的使用。
 */
export async function indexWorkspace(root: string, force = false): Promise<IndexStatus | null> {
  const cachedRoot = useIndexStore.getState().filesRoot;
  // 换工作区时先丢掉旧的检索结果与链接缓存，避免短暂显示上一份工作区的数据
  if (!cachedRoot || !samePath(cachedRoot, root)) resetIndex();
  const seq = ++indexSeq;
  scanningRoot = root;
  const store = useIndexStore.getState();
  store.setStatus(null);
  store.setProgress(null);
  store.setFiles({ files: [], loading: true, error: null, root });
  try {
    const status = await ipc.indexWorkspace(root, force);
    if (seq !== indexSeq || !isCurrentRoot(root)) return null;
    useIndexStore.getState().setStatus(status);
    useIndexStore.getState().setProgress(null);
    if (status.error) {
      useIndexStore.getState().setFiles({ files: [], loading: false, error: status.error, root });
      notify('索引不可用：' + status.error, 'error');
      return status;
    }
    await Promise.all([loadFiles(true), loadTags()]);
    if (seq !== indexSeq || !isCurrentRoot(root)) return null;
    useIndexStore.getState().bumpRevision();
    return status;
  } catch (error) {
    if (seq !== indexSeq || !isCurrentRoot(root)) return null;
    const message = errMessage(error);
    useIndexStore.getState().setStatus(null, message);
    useIndexStore.getState().setFiles({ files: [], loading: false, error: message, root });
    notify('建立索引失败：' + message, 'error');
    return null;
  } finally {
    if (seq === indexSeq) scanningRoot = null;
  }
}

/** 读取索引状态（设置页展示用），不触发重建。 */
export async function refreshIndexStatus(): Promise<IndexStatus | null> {
  const root = currentRoot();
  if (!root) {
    useIndexStore.getState().setStatus(null);
    return null;
  }
  const seq = ++statusSeq;
  try {
    const status = await ipc.indexStatus(root);
    if (seq !== statusSeq || !isCurrentRoot(root)) return null;
    useIndexStore.getState().setStatus(status);
    return status;
  } catch (error) {
    if (seq !== statusSeq || !isCurrentRoot(root)) return null;
    useIndexStore.getState().setStatus(null, errMessage(error));
    return null;
  }
}

/** 加载（或复用）工作区文件列表缓存。 */
export async function loadFiles(force = false): Promise<void> {
  const root = currentRoot();
  const store = useIndexStore.getState();
  if (!root) return;
  if (!force && filesInFlightRoot && samePath(filesInFlightRoot, root)) return;
  if (!force && store.filesRoot && samePath(store.filesRoot, root) && store.files.length > 0) return;
  const seq = ++filesSeq;
  filesInFlightRoot = root;
  useIndexStore.getState().setFiles({ loading: true, error: null });
  try {
    const files = await ipc.listWorkspaceFiles(root);
    if (seq !== filesSeq || !isCurrentRoot(root)) return;
    useIndexStore.getState().setFiles({ files, loading: false, error: null, root });
  } catch (error) {
    if (seq !== filesSeq || !isCurrentRoot(root)) return;
    useIndexStore.getState().setFiles({ loading: false, error: errMessage(error), root });
  } finally {
    if (seq === filesSeq) filesInFlightRoot = null;
  }
}

/** 确保文件缓存可用（快速跳转 / wikilink 补全在需要时调用）。 */
export async function ensureFiles(): Promise<void> {
  const root = currentRoot();
  if (!root) return;
  const store = useIndexStore.getState();
  if (store.files.length > 0 && store.filesRoot && samePath(store.filesRoot, root)) return;
  await loadFiles();
}

export async function loadTags(): Promise<void> {
  const root = currentRoot();
  if (!root) return;
  const seq = ++tagsSeq;
  try {
    const tags = await ipc.getTags(root);
    if (seq !== tagsSeq || !isCurrentRoot(root)) return;
    useIndexStore.getState().setTags({ tags, error: null });
  } catch (error) {
    if (seq !== tagsSeq || !isCurrentRoot(root)) return;
    useIndexStore.getState().setTags({ error: errMessage(error) });
  }
}

let searchSeq = 0;

/** 全文检索。请求序号保证旧结果不会覆盖新查询。 */
export async function searchWorkspace(query: string): Promise<void> {
  const root = currentRoot();
  const trimmed = query.trim();
  const seq = ++searchSeq;
  if (!root) {
    useIndexStore.getState().setSearch({
      query: trimmed,
      hits: [],
      loading: false,
      error: '打开文件夹后可使用检索',
    });
    return;
  }
  if (!trimmed) {
    useIndexStore.getState().setSearch({ query: '', hits: [], loading: false, error: null });
    return;
  }
  useIndexStore.getState().setSearch({ query: trimmed, loading: true, error: null });
  try {
    const hits = await ipc.searchWorkspace(root, trimmed);
    if (seq !== searchSeq) return;
    useIndexStore.getState().setSearch({ query: trimmed, hits, loading: false, error: null });
  } catch (error) {
    if (seq !== searchSeq) return;
    useIndexStore.getState().setSearch({
      query: trimmed,
      hits: [],
      loading: false,
      error: '检索失败：' + errMessage(error),
    });
  }
}

const linksSeq = new Map<string, number>();

/** 读取某个文档的反链 / 出链；切换文档时旧请求结果会被丢弃。 */
export async function loadLinks(rawPath: string | null): Promise<void> {
  const root = currentRoot();
  const key = rawPath ? pathKey(rawPath) : '';
  const seq = (linksSeq.get(key) ?? 0) + 1;
  linksSeq.set(key, seq);
  if (!root || !rawPath) {
    useIndexStore.getState().setLinks(key, {
      backlinks: [],
      outlinks: [],
      loading: false,
      error: root ? null : '打开文件夹后可使用链接面板',
    });
    return;
  }
  useIndexStore.getState().setLinks(key, { loading: true, error: null });
  try {
    const [backlinks, outlinks] = await Promise.all([
      ipc.getBacklinks(root, rawPath),
      ipc.getOutlinks(root, rawPath),
    ]);
    if (linksSeq.get(key) !== seq) return;
    useIndexStore.getState().setLinks(key, { backlinks, outlinks, loading: false, error: null });
  } catch (error) {
    if (linksSeq.get(key) !== seq) return;
    useIndexStore.getState().setLinks(key, {
      backlinks: [],
      outlinks: [],
      loading: false,
      error: '读取链接失败：' + errMessage(error),
    });
  }
}

/** 索引内容变化后刷新缓存（文件列表 / 标签 / 计数）。 */
async function refreshAfterUpdate(): Promise<void> {
  await Promise.all([refreshIndexStatus(), loadFiles(true), loadTags()]);
}

/**
 * 订阅索引进度 / 更新事件；返回取消订阅函数。
 * 只处理当前工作区的事件，切换工作区后旧事件自动忽略。
 */
export function subscribeIndexEvents(): () => void {
  let disposed = false;
  const unlisteners: UnlistenFn[] = [];
  void Promise.all([
    onIndexProgress((payload) => {
      if (!isCurrentRoot(payload.root)) return;
      useIndexStore.getState().setProgress({ done: payload.done, total: payload.total });
      if (payload.total > 0 && payload.done >= payload.total) {
        // 进度结束：状态与缓存稍后由 index-updated 覆盖，这里先清掉进度条
        window.setTimeout(() => useIndexStore.getState().setProgress(null), 400);
      }
    }),
    onIndexUpdated((payload) => {
      if (!isCurrentRoot(payload.root)) return;
      const status = useIndexStore.getState().status;
      if (status) {
        useIndexStore.getState().setStatus({
          ...status,
          files: payload.files,
          links: payload.links,
          tags: payload.tags,
          last_updated: Date.now(),
        });
      }
      // 主动全量扫描结束前已触发 index-updated，此处避免与 indexWorkspace 收尾逻辑重复刷两遍文件列表。
      if (scanningRoot && samePath(scanningRoot, payload.root)) return;
      useIndexStore.getState().bumpRevision();
      void refreshAfterUpdate();
    }),
  ])
    .then((fns) => {
      if (disposed) {
        fns.forEach((fn) => fn());
        return;
      }
      unlisteners.push(...fns);
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    unlisteners.forEach((fn) => fn());
    unlisteners.length = 0;
  };
}

/** 关系图谱数据；失败时返回错误文案而不是空图。 */
export async function fetchGraphData(limit = 300): Promise<{ data: GraphData | null; error: string | null }> {
  const root = currentRoot();
  const availability = indexAvailability();
  if (!root) return { data: null, error: '打开文件夹后可使用关系图谱' };
  if (!availability.usable) return { data: null, error: availability.reason };
  try {
    return { data: await ipc.getGraphData(root, limit), error: null };
  } catch (error) {
    return { data: null, error: '读取图谱失败：' + errMessage(error) };
  }
}

/** 关闭 / 切换工作区时清空索引缓存。 */
export function resetIndex(): void {
  indexSeq++;
  statusSeq++;
  filesSeq++;
  tagsSeq++;
  searchSeq++;
  scanningRoot = null;
  filesInFlightRoot = null;
  linksSeq.clear();
  useIndexStore.getState().reset();
}
