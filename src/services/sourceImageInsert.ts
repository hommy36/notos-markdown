import { EditorView } from '@codemirror/view';
import { saveImageFile } from './assetService';
import { clipboardImageFiles, imageAlt, imageFiles } from './clipboard';
import { notify } from '../stores/toastStore';

/** 生成 Markdown 图片语法；alt 中的方括号与换行会破坏语法，统一替换为空格。 */
export function imageMarkdown(relPath: string, alt: string): string {
  const safeAlt = alt.replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim() || 'image';
  return '![' + safeAlt + '](' + relPath + ')';
}

/**
 * 计算把图片作为独立块插入所需的前后换行：
 * Notos 的编辑模式只支持块级图片节点，图片与段落文字同行时会退化成原始文本，
 * 所以除非前后已经是空行 / 文档边界，否则补换行让图片独占一段。
 */
export function blockPads(textBefore: string, textAfter: string): { left: string; right: string } {
  const left = textBefore === '' || /\n\n$/.test(textBefore) ? '' : textBefore.endsWith('\n') ? '\n' : '\n\n';
  const right = textAfter === '' || /^\n\n/.test(textAfter) ? '' : textAfter.startsWith('\n') ? '\n' : '\n\n';
  return { left, right };
}

/** 在源码编辑器的 [from, to) 处把一段图片 Markdown 作为独立块插入，返回插入后的光标位置。 */
export function insertImageMarkdownIntoSource(
  view: EditorView,
  md: string,
  range: { from: number; to: number },
): number {
  // 保存图片是异步的，期间文档可能变了：把范围夹回当前文档长度
  const max = view.state.doc.length;
  const at = Math.min(Math.max(0, range.from), max);
  const end = Math.max(at, Math.min(range.to, max));
  const before = view.state.doc.sliceString(0, at);
  const after = view.state.doc.sliceString(end);
  const { left, right } = blockPads(before, after);
  const caret = at + left.length + md.length;
  view.dispatch({
    changes: { from: at, to: end, insert: left + md + right },
    selection: { anchor: caret },
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
  return caret;
}

/**
 * 把图片文件保存到文档资源目录，并在源码编辑器的 [from, to) 处插入 Markdown 图片语法（独立成块）。
 * - 文档未保存时提示先保存；
 * - 单张图片保存失败只提示该图片，不影响其余图片；
 * - 保存是异步的，期间面板已销毁则放弃插入。
 */
export async function insertImagesIntoSource(
  view: EditorView,
  files: File[],
  range: { from: number; to: number },
  getDocPath: () => string | null,
): Promise<void> {
  const docPath = getDocPath();
  if (!docPath) {
    notify('请先保存文档，再插入图片', 'error');
    return;
  }
  let from = Math.max(0, Math.min(range.from, view.state.doc.length));
  let to = Math.max(from, Math.min(range.to, view.state.doc.length));
  for (const file of files) {
    try {
      const rel = await saveImageFile(docPath, file);
      if (!view.dom.isConnected) return;
      const md = imageMarkdown(rel, imageAlt(file));
      const caret = insertImageMarkdownIntoSource(view, md, { from, to });
      from = caret;
      to = caret;
    } catch (error) {
      notify('图片保存失败：' + String(error), 'error');
    }
  }
}

/** 源码模式下粘贴图片：插入到当前选区（替换选中文本）。返回 true 表示已拦截事件。 */
export function handleSourceImagePaste(
  event: ClipboardEvent,
  view: EditorView,
  getDocPath: () => string | null,
): boolean {
  const files = clipboardImageFiles(event.clipboardData, { allowSvgMarkupText: false });
  if (files.length === 0) return false;
  event.preventDefault();
  const sel = view.state.selection.main;
  void insertImagesIntoSource(view, files, { from: sel.from, to: sel.to }, getDocPath);
  return true;
}

/** 源码模式下拖入图片：插入到落点位置。返回 true 表示已拦截事件。 */
export function handleSourceImageDrop(
  event: DragEvent,
  view: EditorView,
  getDocPath: () => string | null,
): boolean {
  const files = imageFiles(event.dataTransfer?.files);
  if (files.length === 0) return false;
  event.preventDefault();
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.from;
  void insertImagesIntoSource(view, files, { from: pos, to: pos }, getDocPath);
  return true;
}

/** CodeMirror 6 的 paste / drop 处理器：只拦截包含受支持图片文件的粘贴与拖放。 */
export function sourceImageHandlers(getDocPath: () => string | null) {
  return EditorView.domEventHandlers({
    paste: (event, view) => handleSourceImagePaste(event, view, getDocPath),
    drop: (event, view) => handleSourceImageDrop(event, view, getDocPath),
  });
}
