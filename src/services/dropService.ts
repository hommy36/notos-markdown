import type { EditorView } from '@codemirror/view';
import { ipc } from './ipc';
import { openPath } from './documentService';
import { getActiveDocId, getActiveEditor, getSourceView, paneDocKey } from './editorRegistry';
import { findPane, usePanesStore } from '../stores/panesStore';
import { insertImageMarkdownIntoSource, imageMarkdown } from './sourceImageInsert';
import { imageAltFromName, insertImageAtSelection } from './clipboard';
import { useDocumentsStore } from '../stores/documentsStore';
import { useSettingsStore } from '../stores/settingsStore';
import { notify } from '../stores/toastStore';
import { basename, isMarkdownPath } from '../utils/path';

/** 处理从系统拖入的 Markdown 或图片文件（Tauri 拖放事件）。 */
export async function handleDroppedPaths(paths: string[]): Promise<void> {
  const mdPaths = paths.filter((p) => isMarkdownPath(p));
  for (const mdPath of mdPaths) {
    await openPath(mdPath);
  }

  const imagePaths = paths.filter((p) => /\.(png|jpe?g|webp|gif|svg)$/i.test(p));
  if (imagePaths.length === 0) return;

  // 源码模式：只有 CodeMirror 视图，没有 ProseMirror 编辑器，直接插入到活动源码窗格的光标处
  const paneState = usePanesStore.getState();
  const leaf = findPane(paneState.root, paneState.activePaneId);
  const paneDocId = leaf?.activeTabId ?? null;
  const mode = paneDocId ? (leaf?.viewModes[paneDocId] ?? 'edit') : 'edit';
  if (mode === 'source' && paneDocId) {
    const view = getSourceView(paneDocKey(paneState.activePaneId, paneDocId));
    if (view) {
      await insertDroppedImagesIntoSource(view, paneDocId, imagePaths);
      return;
    }
  }

  const editor = getActiveEditor();
  const docId = getActiveDocId();
  if (!editor || !docId) {
    notify('请先点击要插入图片的文档', 'info');
    return;
  }
  if (!editor.isEditable) {
    notify('阅读模式下无法插入图片', 'info');
    return;
  }
  const session = useDocumentsStore.getState().get(docId);
  if (!session?.path) {
    notify('请先保存文档，再插入图片', 'error');
    return;
  }
  for (const path of imagePaths) {
    try {
      const saved = await copyDroppedImage(session.path, path);
      insertImageAtSelection(editor.view, saved, '');
    } catch (error) {
      notify('拖入图片失败：' + String(error), 'error');
    }
  }
}

async function insertDroppedImagesIntoSource(
  view: EditorView,
  docId: string,
  imagePaths: string[],
): Promise<void> {
  const session = useDocumentsStore.getState().get(docId);
  if (!session?.path) {
    notify('请先保存文档，再插入图片', 'error');
    return;
  }
  for (const path of imagePaths) {
    try {
      const rel = await copyDroppedImage(session.path, path);
      if (!view.dom.isConnected) return;
      const md = imageMarkdown(rel, imageAltFromName(basename(path)));
      const sel = view.state.selection.main;
      insertImageMarkdownIntoSource(view, md, { from: sel.from, to: sel.to });
    } catch (error) {
      notify('拖入图片失败：' + String(error), 'error');
    }
  }
}

/** 读取系统拖入的图片并保存到文档资源目录，返回相对路径。 */
async function copyDroppedImage(docPath: string, imagePath: string): Promise<string> {
  const base64 = await ipc.readBinaryBase64(imagePath);
  const ext = (imagePath.split('.').pop() ?? 'png').toLowerCase();
  const saved = await ipc.savePastedImage(
    docPath,
    base64,
    ext,
    useSettingsStore.getState().imageTemplate,
  );
  return saved.rel_path;
}
