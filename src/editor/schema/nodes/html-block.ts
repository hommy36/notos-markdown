import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { HtmlBlockView } from '../views/html-block';

/** 原始 HTML 块：DOMPurify 清洗后渲染。 */
export function createHtmlBlock(ctx: EditorContext | null) {
  return Node.create({
    name: 'htmlBlock',
    group: 'block',
    atom: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        html: {
          default: '',
          // renderHTML 只输出 data-html（不自带子节点），解析优先读属性，兼容旧的内落 HTML
          parseHTML: (element: HTMLElement) => element.getAttribute('data-html') ?? element.innerHTML,
          renderHTML: (attributes: Record<string, any>) => ({ 'data-html': attributes.html }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-html]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { class: 'notos-html-block', 'data-notos-html': '' })];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(HtmlBlockView);
    },
  }).configure({ ctx });
}
