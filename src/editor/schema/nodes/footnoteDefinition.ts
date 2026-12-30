import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { FootnoteDefinitionView } from '../views/footnoteDefinition';

/**
 * GFM 脚注定义块：`[^label]: 内容`。
 *
 * 作为顶层块参与脏块快照：因为不在 attributes.ts 的 BLOCK_TYPES 里，
 * 这里自行声明同名的 blockKey 属性（序列化时不输出）。
 */
export function createFootnoteDefinition(ctx: EditorContext | null) {
  return Node.create({
    name: 'footnoteDefinition',
    group: 'block',
    content: 'block+',
    defining: true,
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
        blockKey: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-block-key'),
          renderHTML: (attributes: Record<string, any>) =>
            attributes.blockKey ? { 'data-block-key': attributes.blockKey } : {},
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-footnote-definition]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          class: 'notos-footnote-def',
          'data-notos-node': 'footnoteDefinition',
          'data-notos-footnote-definition': '',
        }),
        0,
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(FootnoteDefinitionView);
    },
  }).configure({ ctx });
}
