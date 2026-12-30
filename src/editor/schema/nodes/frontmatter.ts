import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { FrontmatterView } from '../views/frontmatter';

/** YAML frontmatter：默认折叠为属性卡片，可展开编辑原文。 */
export function createFrontmatter(ctx: EditorContext | null) {
  return Node.create({
    name: 'frontmatter',
    group: 'block',
    atom: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        yaml: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-yaml') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ 'data-yaml': attributes.yaml }),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-frontmatter]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, { class: 'notos-frontmatter', 'data-notos-frontmatter': '' }),
        ['pre', {}, ['code', {}, node.attrs.yaml || '']],
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(FrontmatterView);
    },
  }).configure({ ctx });
}
