import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { MermaidView } from '../views/mermaid';

/** Mermaid 图表：源码 / 预览 / 双视图局部切换。 */
export function createMermaid(ctx: EditorContext | null) {
  return Node.create({
    name: 'mermaid',
    group: 'block',
    atom: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        code: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-code') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-code': attributes.code }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-mermaid]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, { class: 'notos-mermaid', 'data-notos-mermaid': '' }),
        ['pre', {}, ['code', {}, node.attrs.code || '']],
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(MermaidView);
    },
  }).configure({ ctx });
}
