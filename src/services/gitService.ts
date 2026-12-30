import { ipc } from './ipc';
import {
  createHistorySnapshot,
  ensureText,
  refreshTree,
  reloadFromDisk,
  saveDocument,
} from './documentService';
import { useDocumentsStore } from '../stores/documentsStore';
import { useGitStore } from '../stores/gitStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { askDialog } from '../stores/dialogStore';
import { notify } from '../stores/toastStore';
import { basename, isMarkdownPath, normalizePath, samePath } from '../utils/path';

function errMessage(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
}

/**
 * 安全丢弃单个文件的 Git 更改：
 * 1. 二次确认（明确区分未跟踪文件会移入回收站）；
 * 2. 若是 Markdown 文件且当前可读，先在 C1 本地历史保存一份 `reason: 'restore'` 快照；
 * 3. 调用后端 `git_discard_file`；
 * 4. 刷新已打开文档、工作区树与 Git 状态。
 */
export async function discardGitFile(absPath: string, code?: string): Promise<boolean> {
  const root = useWorkspaceStore.getState().root;
  if (!root || !useGitStore.getState().isRepo) return false;
  const normalized = normalizePath(absPath);
  const name = basename(normalized);
  const isUntracked = code === 'U';
  const detail = isUntracked
    ? `「${name}」是未跟踪文件，丢弃后将移入系统回收站。`
    : `确定丢弃「${name}」的本地更改并恢复到 HEAD 版本吗？丢弃前会自动备份一份本地历史快照。`;

  const answer = await askDialog('丢弃 Git 更改', detail, [
    { id: 'discard', label: isUntracked ? '移入回收站' : '丢弃更改', kind: 'danger' },
    { id: 'cancel', label: '取消' },
  ]);
  if (answer !== 'discard') return false;

  // 备份当前内容到 C1 本地历史，避免误操作丢稿
  if (isMarkdownPath(normalized)) {
    const openDoc = useDocumentsStore.getState().byPath(normalized, samePath);
    if (openDoc) {
      await createHistorySnapshot(normalized, ensureText(openDoc.id), 'restore');
    } else {
      try {
        const disk = await ipc.readMarkdown(normalized);
        await createHistorySnapshot(normalized, disk.text, 'restore');
      } catch {
        /* 磁盘上可能已删除，忽略备份失败继续执行恢复 */
      }
    }
  }

  try {
    await ipc.gitDiscardFile(root, normalized);
    const openDoc = useDocumentsStore.getState().byPath(normalized, samePath);
    if (openDoc) {
      if (isUntracked) {
        useDocumentsStore.getState().update(openDoc.id, { deletedOnDisk: true });
      } else {
        await reloadFromDisk(openDoc.id);
      }
    }
    await refreshTree();
    await useGitStore.getState().refresh(root);
    notify(isUntracked ? `已将「${name}」移入回收站` : `已丢弃「${name}」的更改`, 'success');
    return true;
  } catch (error) {
    notify('丢弃更改失败：' + errMessage(error), 'error');
    return false;
  }
}

/** 提交前确保勾选的已打开文档均已保存；冲突或取消时中止提交。 */
export async function ensureSavedBeforeCommit(paths: string[]): Promise<boolean> {
  const docs = useDocumentsStore.getState();
  for (const raw of paths) {
    const session = docs.byPath(raw, samePath);
    if (!session || !session.dirty) continue;
    const res = await saveDocument(session.id);
    if (res !== 'saved') {
      notify(`「${session.title}」尚未保存完成，已取消提交`, 'error');
      return false;
    }
  }
  return true;
}

/** 执行 git pull / git push 并刷新仓库状态。 */
export async function runGitRemoteAction(kind: 'pull' | 'push'): Promise<boolean> {
  const root = useWorkspaceStore.getState().root;
  if (!root || !useGitStore.getState().isRepo) return false;
  try {
    const res = kind === 'pull' ? await ipc.gitPull(root) : await ipc.gitPush(root);
    await useGitStore.getState().refresh(root);
    if (kind === 'pull') {
      await refreshTree();
    }
    if (res.ok) {
      notify(res.summary || (kind === 'pull' ? '已拉取' : '已推送'), 'success');
      return true;
    }
    notify((kind === 'pull' ? '拉取失败：' : '推送失败：') + (res.summary || res.stderr), 'error');
    return false;
  } catch (error) {
    notify((kind === 'pull' ? '拉取失败：' : '推送失败：') + errMessage(error), 'error');
    return false;
  }
}
