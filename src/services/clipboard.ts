import type { EditorView } from '@tiptap/pm/view';
import type { EditorProps } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, type EditorState } from '@tiptap/pm/state';
import { isSupportedImage, saveImageFile } from './assetService';
import { notify } from '../stores/toastStore';

/**
 * 为当前选区挑一个要插入的图片节点：
 * 光标在非空的行内块（段落 / 标题）里且选区不跨块时插行内图片，贴近 Typora 的所见即所得；
 * 空段落、代码块、跨块选区等场景仍插块级图片。
 */
export function imageNodeAtSelection(state: EditorState, src: string, alt: string): PMNode | null {
  const { $from, $to } = state.selection;
  const inlineType = state.schema.nodes.imageInline;
  const blockType = state.schema.nodes.image;
  if (
    inlineType &&
    $from.sameParent($to) &&
    $from.parent.content.size > 0 &&
    $from.parent.canReplaceWith($from.index(), $from.index(), inlineType)
  ) {
    return inlineType.create({ src, alt });
  }
  return blockType ? blockType.create({ src, alt }) : null;
}

/**
 * 把一张已保存的图片插入编辑器当前选区，返回是否插入成功。
 *
 * 选中整块（NodeSelection，例如代码块 / 公式 / 表格 / 块级图片 / [TOC]）时，
 * 把图片插到该块之后而不是替换整块，避免粘贴 / 拖入图片误删块内容。
 */
export function insertImageAtSelection(view: EditorView, src: string, alt: string): boolean {
  const { state } = view;
  if (state.selection instanceof NodeSelection && state.selection.node.isBlock) {
    const blockType = state.schema.nodes.image;
    if (!blockType) return false;
    const image = blockType.create({ src, alt });
    view.dispatch(state.tr.insert(state.selection.to, image).scrollIntoView());
    return true;
  }
  const node = imageNodeAtSelection(state, src, alt);
  if (!node) return false;
  // inheritMarks=false：不让图片继承光标处的行内代码 / 链接等标记
  view.dispatch(state.tr.replaceSelectionWith(node, false).scrollIntoView());
  return true;
}

async function insertImages(
  view: EditorView,
  files: File[],
  getDocPath: () => string | null,
): Promise<void> {
  const docPath = getDocPath();
  if (!docPath) {
    notify('请先保存文档，再插入图片', 'error');
    return;
  }
  for (const file of files) {
    try {
      const rel = await saveImageFile(docPath, file);
      insertImageAtSelection(view, rel, imageAlt(file));
    } catch (error) {
      notify('图片保存失败：' + String(error), 'error');
    }
  }
}

/** 从剪贴板 / 拖放的 FileList 中挑出受支持的图片文件。 */
export function imageFiles(list: FileList | null | undefined): File[] {
  if (!list) return [];
  const files: File[] = [];
  for (let i = 0; i < list.length; i++) {
    const file = list.item(i);
    if (file && isSupportedImage(file)) files.push(file);
  }
  return files;
}

const SVG_MARKUP_RE =
  /^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!DOCTYPE\s+svg[\s\S]*?>\s*)?<svg\b[\s\S]*<\/svg>$/i;

/**
 * 从剪贴板中提取受支持的图片文件：
 * 1. 优先读取 `files`（截图或复制的图片文件）；
 * 2. 兼容设计工具 / 浏览器写入的 `image/svg+xml` 字符串项；
 * 3. 可选将纯文本中的完整 `<svg>...</svg>` 文档识别为 SVG 文件（仅正文区启用，避免劫持代码块/源码模式）。
 */
export function clipboardImageFiles(
  data: DataTransfer | null | undefined,
  options: { allowSvgMarkupText?: boolean } = {},
): File[] {
  const direct = imageFiles(data?.files);
  if (direct.length > 0) return direct;

  const svgItem = data?.getData?.('image/svg+xml')?.trim() ?? '';
  if (svgItem && /<svg\b/i.test(svgItem)) {
    return [new File([svgItem], 'image.svg', { type: 'image/svg+xml' })];
  }

  if (options.allowSvgMarkupText) {
    const text = data?.getData?.('text/plain')?.trim() ?? '';
    if (text && SVG_MARKUP_RE.test(text)) {
      return [new File([text], 'image.svg', { type: 'image/svg+xml' })];
    }
  }
  return [];
}

/** 从文件名推导图片的 alt 文本（去掉扩展名，空时回退 "image"）。 */
export function imageAltFromName(name: string): string {
  return name.replace(/\.[^.]+$/, '') || 'image';
}

export function imageAlt(file: File): string {
  return imageAltFromName(file.name);
}

export function createClipboardProps(options: {
  getDocPath: () => string | null;
}): Pick<EditorProps, 'handlePaste' | 'handleDrop'> {
  return {
    handlePaste(view, event) {
      const inCodeBlock = view.state.selection.$from.parent.type.name === 'codeBlock';
      const files = clipboardImageFiles(event.clipboardData, {
        allowSvgMarkupText: !inCodeBlock,
      });
      if (files.length === 0) return false;
      event.preventDefault();
      void insertImages(view, files, options.getDocPath);
      return true;
    },
    handleDrop(view, event) {
      const files = imageFiles(event.dataTransfer?.files);
      if (files.length === 0) return false;
      event.preventDefault();
      void insertImages(view, files, options.getDocPath);
      return true;
    },
  };
}
