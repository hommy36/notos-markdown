import { useEffect } from 'react';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { DOMSerializer, type Node as PMNode } from '@tiptap/pm/model';
import { basename } from '../../utils/path';
import { copyText } from '../../utils/copy';
import { notify } from '../../stores/toastStore';
import { uploadLocalImageToHost } from '../../services/assetService';
import { safeTextSelection } from '../../editor/utils/selection';
import { ContextMenu, useContextMenu } from '../common/ContextMenu';
import { blockAnchorSlug, currentBlockRange, docPathOf } from './blockContext';
import { serializeBlock } from '../../editor/markdown/serialize';
import { DEFAULT_DOC_STYLE } from '../../editor/markdown/docStyle';
import {
  buildBodyMenuItems,
  buildFieldItems,
  buildMathFieldItems,
  plainTextToHtml,
  type MathTarget,
} from './bodyContextMenuItems';

/**
 * 正文（ProseMirror 编辑区）的右键菜单。
 *
 * - 剪切 / 复制 / 粘贴 / 全选 / 复制为
 * - 格式、段落、列表、上下插入段落、上/下移块、复制块链接、删除块
 * - 右键链接 / 图片 / 公式：在顶部追加对应上下文动作
 *
 * 表格单元格交给 TableToolbar 自己的菜单；菜单项组装逻辑拆分在 bodyContextMenuItems.ts。
 */
export function BodyContextMenu({
  editor,
  paneId,
  docId,
  docPath,
  onOpenImage,
}: {
  editor: Editor | null;
  paneId: string;
  docId: string;
  docPath: string | null;
  onOpenImage: (src: string, alt: string) => void;
}) {
  const { menu, openMenu, closeMenu } = useContextMenu();

  useEffect(() => {
    if (!editor) return undefined;
    const dom = editor.view.dom;
    // 监听整个编辑画布：正文之外的空白处右键也弹出 Notos 菜单，而不是原生菜单
    const root = (dom.closest('.notos-canvas') as HTMLElement | null) ?? dom;

    const focusImageAlt = (img: HTMLImageElement) => {
      const figure = img.closest('.notos-image') as HTMLElement | null;
      const blockInput = figure?.querySelector('input.notos-image-alt') as HTMLInputElement | null;
      if (blockInput) {
        blockInput.focus();
        blockInput.select();
        return;
      }
      const inlineWrap = img.closest('.notos-image-inline') as HTMLElement | null;
      if (!inlineWrap) return;
      let targetPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'imageInline') {
          const nodeDom = editor.view.nodeDOM(pos);
          if (nodeDom === inlineWrap || (nodeDom instanceof Element && nodeDom.contains(inlineWrap))) {
            targetPos = pos;
            return false;
          }
        }
        return true;
      });
      if (targetPos < 0) return;
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, targetPos)),
      );
      editor.view.focus();
      let tries = 0;
      const tryFocus = () => {
        const input = inlineWrap.querySelector(
          'input.notos-image-inline-alt',
        ) as HTMLInputElement | null;
        if (input) {
          input.focus();
          input.select();
          return;
        }
        if (tries < 12) {
          tries += 1;
          requestAnimationFrame(tryFocus);
        }
      };
      requestAnimationFrame(tryFocus);
    };

    const linkCaret = (pos: number): number => {
      const size = editor.state.doc.content.size;
      const safe = Math.max(0, Math.min(pos, size));
      const hasLinkMark = (at: number) =>
        editor.state.doc.resolve(at).marks().some((m) => m.type.name === 'link');
      if (hasLinkMark(safe)) return safe;
      if (safe > 0 && hasLinkMark(safe - 1)) return safe - 1;
      return safe;
    };

    const copySelection = () => {
      editor.view.focus();
      if (!document.execCommand('copy')) {
        void copyText(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to));
      }
    };

    const cutSelection = () => {
      editor.view.focus();
      document.execCommand('cut');
    };

    const pasteFromClipboard = async () => {
      editor.view.focus();
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        editor.chain().focus().insertContent(plainTextToHtml(text)).run();
      } catch {
        notify('无法读取剪贴板，请用 Ctrl+V 粘贴', 'info');
      }
    };

    const insertBlockAfter = (typeName: string, attrs: Record<string, unknown> = {}) => {
      const range = currentBlockRange(editor);
      if (!range) return;
      const type = (editor.state.schema.nodes as Record<string, typeof editor.state.schema.nodes.mathBlock>)[
        typeName
      ];
      if (!type) return;
      const after = range.offset + range.size;
      const node = type.create(attrs);
      const tr = editor.state.tr.insert(after, node);
      tr.setSelection(NodeSelection.create(tr.doc, after));
      editor.view.dispatch(tr);
      editor.commands.focus();
    };

    const insertMathBlock = () => {
      const range = currentBlockRange(editor);
      if (!range) return;
      const after = range.offset + range.size;
      const node = editor.state.schema.nodes.mathBlock?.create({ latex: '' });
      if (!node) return;
      const tr = editor.state.tr.insert(after, node);
      tr.setSelection(NodeSelection.create(tr.doc, after));
      editor.view.dispatch(tr);
      editor.commands.focus();
    };

    const deleteBlock = () => {
      const range = currentBlockRange(editor);
      if (!range) return;
      const tr = editor.state.tr;
      if (editor.state.doc.childCount <= 1) {
        const paragraph = editor.state.schema.nodes.paragraph;
        if (!paragraph) return;
        tr.replaceWith(range.offset, range.offset + range.size, paragraph.create());
      } else {
        tr.delete(range.offset, range.offset + range.size);
      }
      editor.view.dispatch(tr);
      editor.commands.focus();
    };

    const copyBlockLink = async () => {
      const slug = blockAnchorSlug(editor);
      if (!slug) return;
      const path = docPathOf(editor);
      const target = path ? `${basename(path)}#${slug}` : `#${slug}`;
      const ok = await copyText(target);
      notify(ok ? '已复制链接' : '复制链接失败', ok ? 'success' : 'error');
    };

    const findNodePosByDom = (typeName: string, el: HTMLElement): number => {
      let found = -1;
      editor.state.doc.descendants((node, pos) => {
        if (found >= 0) return false;
        if (node.type.name !== typeName) return true;
        const nodeDom = editor.view.nodeDOM(pos);
        if (nodeDom instanceof Element && (nodeDom === el || nodeDom.contains(el))) {
          found = pos;
          return false;
        }
        return true;
      });
      return found;
    };

    const deleteMathNode = (math: MathTarget) => {
      const typeName = math.display ? 'mathBlock' : 'mathInline';
      const pos = findNodePosByDom(typeName, math.element);
      if (pos < 0) {
        editor.chain().focus().deleteSelection().run();
        return;
      }
      const node = editor.state.doc.nodeAt(pos);
      if (!node) return;
      const tr = editor.state.tr;
      if (typeName === 'mathBlock' && editor.state.doc.childCount <= 1) {
        const paragraph = editor.state.schema.nodes.paragraph;
        if (!paragraph) return;
        tr.replaceWith(pos, pos + node.nodeSize, paragraph.create());
      } else {
        tr.delete(pos, pos + node.nodeSize);
      }
      editor.view.dispatch(tr);
      editor.commands.focus();
    };

    const markdownForSelection = (): string => {
      const { from, to, empty } = editor.state.selection;
      const doc = editor.state.doc;
      if (empty) {
        const range = currentBlockRange(editor);
        const node = range ? doc.nodeAt(range.offset) : null;
        return node ? serializeBlock(node, DEFAULT_DOC_STYLE) : '';
      }
      const slice = doc.slice(from, to);
      const blocks: PMNode[] = [];
      let inline: PMNode[] = [];
      const flushInline = () => {
        if (inline.length === 0) return;
        const paragraph = editor.state.schema.nodes.paragraph;
        if (paragraph) blocks.push(paragraph.create(null, inline));
        inline = [];
      };
      slice.content.forEach((child) => {
        if (child.isInline) {
          inline.push(child);
          return;
        }
        flushInline();
        blocks.push(child);
      });
      flushInline();
      return blocks
        .map((block) => serializeBlock(block, DEFAULT_DOC_STYLE))
        .filter((part) => part.length > 0)
        .join('\n\n');
    };

    const plainTextForSelection = (): string => {
      const { from, to, empty } = editor.state.selection;
      if (!empty) return editor.state.doc.textBetween(from, to, '\n\n');
      const range = currentBlockRange(editor);
      const node = range ? editor.state.doc.nodeAt(range.offset) : null;
      return node ? node.textContent : '';
    };

    const htmlForSelection = (): string => {
      const { from, to, empty } = editor.state.selection;
      const doc = editor.state.doc;
      let slice = doc.slice(from, to);
      if (empty) {
        const range = currentBlockRange(editor);
        if (range) slice = doc.slice(range.offset, range.offset + range.size);
      }
      const container = document.createElement('div');
      const fragment = DOMSerializer.fromSchema(editor.schema).serializeFragment(slice.content, {
        document,
      });
      container.appendChild(fragment);
      container.querySelectorAll('*').forEach((el) => {
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name;
          if (name === 'data-block-key' || name === 'data-latex' || name.startsWith('data-notos-')) {
            el.removeAttribute(name);
          }
        }
      });
      return container.innerHTML;
    };

    const uploadImageToHost = (img: HTMLImageElement, src: string) => {
      if (!docPath) {
        notify('请先保存文档', 'error');
        return;
      }
      notify('正在上传图片到图床…', 'info');
      void uploadLocalImageToHost(docPath, src)
        .then((remoteUrl) => {
          if (editor.isDestroyed) return;
          let targetPos = -1;
          let targetNode: PMNode | null = null;
          editor.state.doc.descendants((node, pos) => {
            if (targetPos >= 0) return false;
            if (node.type.name !== 'image' && node.type.name !== 'imageInline') return true;
            const nodeDom = editor.view.nodeDOM(pos);
            if (
              node.attrs.src === src ||
              (nodeDom instanceof Element && (nodeDom === img || nodeDom.contains(img)))
            ) {
              targetPos = pos;
              targetNode = node;
              return false;
            }
            return true;
          });
          if (targetPos < 0 || !targetNode) {
            notify('上传成功，但未定位到图片节点：' + remoteUrl, 'info');
            return;
          }
          const node = targetNode as PMNode;
          editor.view.dispatch(
            editor.state.tr.setNodeMarkup(targetPos, undefined, {
              ...node.attrs,
              src: remoteUrl,
            }),
          );
          notify('图片已上传并替换为图床链接', 'success');
        })
        .catch((err) => {
          notify('上传图床失败：' + (err instanceof Error ? err.message : String(err)), 'error');
        });
    };

    const deps = {
      editor,
      paneId,
      docId,
      docPath,
      onOpenImage,
      focusImageAlt,
      uploadImageToHost,
      linkCaret,
      cutSelection,
      copySelection,
      pasteFromClipboard,
      markdownForSelection,
      plainTextForSelection,
      htmlForSelection,
      insertBlockAfter,
      insertMathBlock,
      deleteBlock,
      deleteMathNode,
      copyBlockLink,
    };

    const onContextMenu = (event: MouseEvent) => {
      if (!editor.isEditable) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('td, th')) return;
      if (target.closest('select')) return;
      const field = target.closest('textarea, input') as HTMLTextAreaElement | HTMLInputElement | null;
      if (field) {
        const isMathField =
          field instanceof HTMLTextAreaElement &&
          field.classList.contains('notos-math-editor');
        openMenu(event, isMathField ? buildMathFieldItems(field) : buildFieldItems(field));
        return;
      }

      const mathEl = target.closest('.notos-math-block, .notos-math-inline') as HTMLElement | null;
      const math: MathTarget | null =
        mathEl && dom.contains(mathEl)
          ? {
              latex: mathEl.getAttribute('data-latex') ?? '',
              display: mathEl.classList.contains('notos-math-block'),
              element: mathEl,
            }
          : null;
      const imgEl = math ? null : (target.closest('img[data-notos-src]') as HTMLImageElement | null);
      const image = imgEl && dom.contains(imgEl) ? imgEl : null;
      const anchorEl = image || math ? null : (target.closest('a[href]') as HTMLAnchorElement | null);
      const linkHref =
        anchorEl && dom.contains(anchorEl) ? anchorEl.getAttribute('href') || null : null;

      boundedSelection: {
        if (math) {
          const pos = findNodePosByDom(math.display ? 'mathBlock' : 'mathInline', math.element);
          if (pos >= 0) {
            try {
              editor.view.dispatch(
                editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
              );
              editor.view.focus();
              break boundedSelection;
            } catch {
              /* 节点位置暂不可选时退回普通光标定位 */
            }
          }
        }
        const coords = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (coords) {
          const { from, to } = editor.state.selection;
          if (from === to || coords.pos < from || coords.pos > to) {
            editor.view.dispatch(
              editor.state.tr.setSelection(safeTextSelection(editor.state.doc, coords.pos)),
            );
            editor.view.focus();
          }
        }
      }

      const coords = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      const linkPos = coords
        ? safeTextSelection(editor.state.doc, coords.pos).from
        : editor.state.selection.from;
      openMenu(event, buildBodyMenuItems({ linkHref, linkPos, image, math }, deps));
    };

    root.addEventListener('contextmenu', onContextMenu);
    return () => root.removeEventListener('contextmenu', onContextMenu);
  }, [editor, openMenu, paneId, docId, docPath, onOpenImage]);

  return <ContextMenu menu={menu} onClose={closeMenu} keepFocus />;
}
