import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { TagView } from '../views/tag';

/** 内联标签：`#name`。 */
export function createTag(ctx: EditorContext | null) {
  return Node.create({
    name: 'tag',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: false,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        name: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-name') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-name': attributes.name }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-notos-tag]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, { class: 'notos-tag', 'data-notos-tag': '' }),
        `#${node.attrs.name}`,
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(TagView);
    },
  }).configure({ ctx });
}
