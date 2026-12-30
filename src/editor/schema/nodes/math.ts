import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { MathBlockView, MathInlineView } from '../views/math';

/** 块级公式：`$$ ... $$`。 */
export function createMathBlock(ctx: EditorContext | null) {
  return Node.create({
    name: 'mathBlock',
    group: 'block',
    atom: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        latex: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-latex') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-latex': attributes.latex }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-math-block]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, { class: 'notos-math-block', 'data-notos-math-block': '' }),
        ['code', {}, node.attrs.latex || ''],
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(MathBlockView);
    },
  }).configure({ ctx });
}

/** 行内公式：`$...$`。 */
export function createMathInline(ctx: EditorContext | null) {
  return Node.create({
    name: 'mathInline',
    group: 'inline',
    inline: true,
    atom: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        latex: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-latex') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-latex': attributes.latex }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-notos-math-inline]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, { class: 'notos-math-inline', 'data-notos-math-inline': '' }),
        node.attrs.latex || '',
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(MathInlineView);
    },
  }).configure({ ctx });
}
