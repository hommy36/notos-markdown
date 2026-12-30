import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { CodeBlockView } from '../views/code-block';

/**
 * 代码块：Shiki 异步高亮 + 一键复制 + 语言选择。
 * 取代 StarterKit 内置的 codeBlock。
 */
export function createCodeBlock(ctx: EditorContext | null) {
  return Node.create({
    name: 'codeBlock',
    group: 'block',
    content: 'text*',
    code: true,
    marks: '',
    defining: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        lang: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-lang'),
          renderHTML: (attributes: Record<string, any>) =>
            attributes.lang ? { 'data-lang': attributes.lang } : {},
        },
        meta: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-meta'),
          renderHTML: (attributes: Record<string, any>) =>
            attributes.meta ? { 'data-meta': attributes.meta } : {},
        },
      };
    },
    parseHTML() {
      return [{ tag: 'pre', preserveWhitespace: 'full' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'pre',
        mergeAttributes(HTMLAttributes, { class: 'notos-code-block' }),
        ['code', { 'data-lang': node.attrs.lang ?? undefined }, 0],
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(CodeBlockView);
    },
  }).configure({ ctx });
}
