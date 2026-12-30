import { askDialog, promptDialog } from '../stores/dialogStore';
import { notify } from '../stores/toastStore';
import { useDocumentsStore } from '../stores/documentsStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { ipc } from './ipc';
import { basename, dirname, isMarkdownPath, joinPath, samePath } from '../utils/path';
import { ensureText, openPath, refreshTree, saveDocument } from './documentService';
import { resetIndex } from './indexService';
import { useGitStore } from '../stores/gitStore';
import { rewriteMarkdownLinksForRename, rewriteRelativeAssetsForMove } from './linkRewrite';

export async function createFile(parent: string): Promise<void> {
  const name = await promptDialog('新建文档', '请输入 Markdown 文件名', '未命名.md');
  if (!name?.trim()) return;
  const trimmed = name.trim();
  const finalName = isMarkdownPath(trimmed) ? trimmed : trimmed + '.md';
  try {
    const created = await ipc.createEntry(parent, finalName, 'file');
    await refreshTree();
    await openPath(created);
  } catch (error) {
    notify('新建失败：' + String(error), 'error');
  }
}

export async function createFolder(parent: string): Promise<void> {
  const name = await promptDialog('新建文件夹', '请输入文件夹名称', '新文件夹');
  if (!name?.trim()) return;
  try {
    await ipc.createEntry(parent, name.trim(), 'dir');
    await refreshTree();
  } catch (error) {
    notify('新建失败：' + String(error), 'error');
  }
}

export async function renameEntry(path: string): Promise<void> {
  const current = basename(path);
  const name = await promptDialog('重命名', '请输入新的名称', current);
  if (!name?.trim() || name.trim() === current) return;
  const target = joinPath(dirname(path), name.trim());
  const workspaceRoot = useWorkspaceStore.getState().root;
  const isMd = isMarkdownPath(path);
  const backlinks =
    workspaceRoot && isMd ? await ipc.getBacklinks(workspaceRoot, path).catch(() => []) : [];
  try {
    const renamed = await ipc.renameEntry(path, target);
    const session = useDocumentsStore.getState().byPath(path, samePath);
    if (session) {
      useDocumentsStore.getState().update(session.id, {
        path: renamed,
        title: basename(renamed),
      });
      await ipc.watchPath(renamed, false);
      await ipc.unwatchPath(path).catch(() => undefined);
      if (isMarkdownPath(renamed)) {
        const assetResult = rewriteRelativeAssetsForMove(ensureText(session.id), path, renamed);
        if (assetResult.count > 0) {
          const wasDirty = session.dirty;
          useDocumentsStore.getState().writeText(session.id, assetResult.text);
          if (!wasDirty) await saveDocument(session.id);
        }
      }
    }

    let updatedFiles = 0;
    let updatedRefs = 0;
    if (isMd && backlinks.length > 0) {
      const seen = new Set<string>();
      for (const ref of backlinks) {
        const srcPath = samePath(ref.path, path) ? renamed : ref.path;
        const key = srcPath.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        const openDoc = useDocumentsStore.getState().byPath(srcPath, samePath);
        if (openDoc) {
          const rewritten = rewriteMarkdownLinksForRename(
            ensureText(openDoc.id),
            srcPath,
            path,
            renamed,
            workspaceRoot,
          );
          if (rewritten.count > 0) {
            const wasDirty = openDoc.dirty;
            useDocumentsStore.getState().writeText(openDoc.id, rewritten.text);
            if (!wasDirty) await saveDocument(openDoc.id);
            updatedFiles += 1;
            updatedRefs += rewritten.count;
          }
          continue;
        }

        try {
          const file = await ipc.readMarkdown(srcPath);
          const rewritten = rewriteMarkdownLinksForRename(
            file.text,
            srcPath,
            path,
            renamed,
            workspaceRoot,
          );
          if (rewritten.count > 0) {
            const diskText =
              file.bom && rewritten.text.charCodeAt(0) !== 0xfeff
                ? '\uFEFF' + rewritten.text
                : rewritten.text;
            const res = await ipc.writeMarkdownAtomic(srcPath, diskText, file.mtime_ms);
            if (!res.conflict) {
              updatedFiles += 1;
              updatedRefs += rewritten.count;
            }
          }
        } catch {
          /* 单个引用文件读写失败或发生冲突时静默跳过，避免中断其余更新 */
        }
      }
    }

    if (updatedFiles > 0) {
      notify(`已重命名，并同步更新了 ${updatedFiles} 篇文档中的 ${updatedRefs} 处引用`, 'success');
    } else if (session || isMd) {
      notify('已重命名', 'success');
    }
    await refreshTree();
  } catch (error) {
    notify('重命名失败：' + String(error), 'error');
  }
}

export async function deleteEntry(path: string): Promise<void> {
  const answer = await askDialog('删除到回收站', '确定删除「' + basename(path) + '」吗？', [
    { id: 'delete', label: '删除', kind: 'danger' },
    { id: 'cancel', label: '取消' },
  ]);
  if (answer !== 'delete') return;
  try {
    await ipc.deleteToTrash(path);
    await refreshTree();
  } catch (error) {
    notify('删除失败：' + String(error), 'error');
  }
}

export async function revealEntry(path: string): Promise<void> {
  try {
    await ipc.revealInExplorer(path);
  } catch (error) {
    notify('无法在资源管理器中显示：' + String(error), 'error');
  }
}

export function closeWorkspace(): void {
  const { root, setRoot } = useWorkspaceStore.getState();
  if (root) void ipc.unwatchPath(root).catch(() => undefined);
  resetIndex();
  useGitStore.getState().clear();
  setRoot(null);
}
