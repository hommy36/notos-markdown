import { getCurrentWindow } from '@tauri-apps/api/window';
import { useDocumentsStore } from '../stores/documentsStore';
import { usePanesStore } from '../stores/panesStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { ensureText, loadChildren, openFolder, openPath, restoreDraft } from './documentService';
import {
  buildRestoredPanes,
  captureSession,
  parseSession,
  SESSION_STORAGE_KEY,
  sessionPaths,
} from './sessionSnapshot';
import { normalizePath, samePath } from '../utils/path';

let restoring = false;
// 启动恢复流程结束（完成 / 跳过 / 设置关闭）前不写快照：
// App 挂载时持久化订阅会先于恢复完成触发，若不拦住，空状态会把上次会话的存储覆盖掉。
let restoreSettled = false;

/** 仅主窗口读写会话快照；附属窗口（notos-*）不覆盖主窗口保存的工作区、分屏与草稿。 */
export function isMainWindow(): boolean {
  try {
    return getCurrentWindow().label === 'main';
  } catch {
    return true;
  }
}

function readRawSession(): string | null {
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSessionSnapshot(): void {
  if (!isMainWindow() || restoring || !restoreSettled) return;
  const snapshot = captureSession({
    workspaceRoot: useWorkspaceStore.getState().root,
    expanded: useWorkspaceStore.getState().expanded,
    paneRoot: usePanesStore.getState().root,
    activePaneId: usePanesStore.getState().activePaneId,
    docs: useDocumentsStore.getState().documents,
    resolveText: (id) => {
      try {
        return ensureText(id);
      } catch {
        return useDocumentsStore.getState().documents[id]?.text ?? '';
      }
    },
  });
  try {
    if (snapshot) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(snapshot));
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* localStorage 不可用时忽略 */
  }
}

/**
 * 立即把当前会话写入本地存储（窗口关闭前调用，确保最后一次变更不丢失）。
 * 恢复流程尚未结束或非主窗口时什么也不做。
 */
export function persistSessionNow(): void {
  if (!isMainWindow()) return;
  writeSessionSnapshot();
}

/**
 * 启动时因命令行参数 / 文件关联跳过恢复：结束等待状态并立刻把当前会话写入存储。
 */
export function skipSessionRestore(): void {
  if (!isMainWindow() || restoreSettled) return;
  restoring = false;
  restoreSettled = true;
  writeSessionSnapshot();
}

/**
 * 启动时恢复上次会话：工作区文件夹与展开的目录、每个窗格的标签、未命名草稿、活动标签、视图模式与分屏结构。
 * - 恢复过程中所有失败都静默跳过（文件 / 文件夹已被删除时不弹错误提示）；
 * - 仅在主窗口、未通过文件关联 / 命令行参数打开文件、且设置里开启了「恢复上次会话」时调用。
 */
export async function restoreSession(): Promise<void> {
  if (!isMainWindow()) {
    restoreSettled = true;
    return;
  }
  restoring = true;
  try {
    if (!useSettingsStore.getState().restoreSession) return;
    const snapshot = parseSession(readRawSession());
    if (!snapshot) return;
    if (snapshot.workspaceRoot) {
      const opened = await openFolder(snapshot.workspaceRoot, { silent: true });
      if (opened) {
        const expanded = snapshot.expanded
          .filter((path) => path && !samePath(path, snapshot.workspaceRoot))
          .sort((a, b) => a.length - b.length);
        for (const path of expanded) await loadChildren(path);
        const flags: Record<string, boolean> = { [snapshot.workspaceRoot]: true };
        for (const path of expanded) flags[path] = true;
        useWorkspaceStore.getState().setExpanded(flags);
      }
    }
    const idByKey = new Map<string, string>();
    for (const path of sessionPaths(snapshot)) {
      const id = await openPath(path, { silent: true });
      if (id) idByKey.set(normalizePath(path).toLowerCase(), id);
    }
    const idByDraftId = new Map<string, string>();
    for (const draft of snapshot.drafts ?? []) {
      const id = restoreDraft(draft);
      if (id) idByDraftId.set(draft.id, id);
    }
    const restored = buildRestoredPanes(
      snapshot,
      (path) => idByKey.get(normalizePath(path).toLowerCase()) ?? null,
      (draftId) => idByDraftId.get(draftId) ?? null,
    );
    if (restored) usePanesStore.getState().hydrate(restored.root, restored.activePaneId);
  } finally {
    restoring = false;
    restoreSettled = true;
    // 恢复结束后把「实际恢复出来的状态」写回存储（缺失的文件 / 文件夹从这里开始被清掉）
    writeSessionSnapshot();
  }
}

/**
 * 持续把会话快照写入本地存储（250ms 去抖）。返回停止函数。
 * 仅主窗口生效；保存文件路径、非空未命名草稿与视图结构。
 */
export function startSessionPersistence(): () => void {
  if (!isMainWindow()) return () => undefined;
  let timer: number | null = null;
  const schedule = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      writeSessionSnapshot();
    }, 250);
  };
  const flush = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    writeSessionSnapshot();
  };
  const offPanes = usePanesStore.subscribe(schedule);
  const offDocs = useDocumentsStore.subscribe(schedule);
  const offWorkspace = useWorkspaceStore.subscribe(schedule);
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
  schedule();
  return () => {
    offPanes();
    offDocs();
    offWorkspace();
    window.removeEventListener('pagehide', flush);
    window.removeEventListener('beforeunload', flush);
    if (timer !== null) window.clearTimeout(timer);
  };
}
