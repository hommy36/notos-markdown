import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { HtmlCommentView } from '../views/htmlComment';

/**
 * 行内 HTML 注释：`<!-- 注释 -->`。
 *
 * 原子节点：编辑模式显示为低对比度胶囊，阅读模式隐藏；
 * 序列化时原样输出，未改动的块仍走脏块快照复用。
 */
export function createHtmlComment(ctx: EditorContext | null) {
  return Node.create({
    name: 'htmlComment',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        text: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-text') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-text': attributes.text }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-notos-html-comment]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, {
          class: 'notos-html-comment',
          'data-notos-node': 'html-comment',
          'data-notos-html-comment': '',
        }),
        `<!--${String(node.attrs.text ?? '')}-->`,
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(HtmlCommentView);
    },
  }).configure({ ctx });
}
