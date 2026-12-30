import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { RawBlockView } from '../views/raw-block';

/** 未覆盖语法的降级节点：只读预览 + 「仅源码模式可编辑」提示。 */
export function createRawBlock(ctx: EditorContext | null) {
  return Node.create({
    name: 'rawBlock',
    group: 'block',
    atom: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        raw: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-raw') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-raw': attributes.raw }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-raw]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, { class: 'notos-raw-block', 'data-notos-raw': '' }),
        ['pre', {}, ['code', {}, node.attrs.raw || '']],
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(RawBlockView);
    },
  }).configure({ ctx });
}
