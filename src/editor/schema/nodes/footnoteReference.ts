import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { FootnoteReferenceView } from '../views/footnoteReference';

/** 行内脚注引用：`[^label]`，渲染为上标序号。 */
export function createFootnoteReference(ctx: EditorContext | null) {
  return Node.create({
    name: 'footnoteReference',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        label: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-label') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-label': attributes.label }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'sup[data-notos-footnote-reference]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'sup',
        mergeAttributes(HTMLAttributes, {
          class: 'notos-footnote-ref',
          'data-notos-node': 'footnoteReference',
          'data-notos-footnote-reference': '',
        }),
        String(node.attrs.label ?? ''),
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(FootnoteReferenceView);
    },
  }).configure({ ctx });
}
