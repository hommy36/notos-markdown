import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { WikilinkView } from '../views/wikilink';

/** 内联 wikilink：`[[target|alias]]`。 */
export function createWikilink(ctx: EditorContext | null) {
  return Node.create({
    name: 'wikilink',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: false,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        target: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-target') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-target': attributes.target }),
        },
        alias: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-alias'),
          renderHTML: (attributes: Record<string, any>) =>
            attributes.alias ? { 'data-alias': attributes.alias } : {},
        },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-notos-wikilink]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, { class: 'notos-wikilink', 'data-notos-wikilink': '' }),
        node.attrs.alias || node.attrs.target || '',
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(WikilinkView);
    },
  }).configure({ ctx });
}
