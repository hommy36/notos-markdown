import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { ImageView, InlineImageView } from '../views/image';

/**
 * 图片：attrs.src 始终保存 Markdown 里的原始 src（相对路径 / http(s) / data:），
 * 渲染时才通过 ctx.resolveAssetUrl 解析成可直接用于 <img> 的 URL。
 */
export function createImage(ctx: EditorContext | null) {
  return Node.create({
    name: 'image',
    group: 'block',
    draggable: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        src: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('src') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ src: attributes.src }),
        },
        alt: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('alt') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ alt: attributes.alt }),
        },
        title: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('title'),
          renderHTML: (attributes: Record<string, any>) =>
            attributes.title ? { title: attributes.title } : {},
        },
      };
    },
    parseHTML() {
      // 行内图片渲染时带 data-notos-inline-image 标记，这里排除掉，避免误判成块级图片
      return [{ tag: 'img[src]:not([data-notos-inline-image])' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return ['img', mergeAttributes(HTMLAttributes, { class: 'notos-image' })];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(ImageView);
    },
  }).configure({ ctx });
}

/**
 * 行内图片：段落 / 标题 / 表格单元格等行内语境里的 `![alt](src)`。
 * 独占一段的图片仍由 fromMdast 提升为块级 image 节点。
 */
export function createImageInline(ctx: EditorContext | null) {
  return Node.create({
    name: 'imageInline',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        src: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('src') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ src: attributes.src }),
        },
        alt: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('alt') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({ alt: attributes.alt }),
        },
        title: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('title'),
          renderHTML: (attributes: Record<string, any>) =>
            attributes.title ? { title: attributes.title } : {},
        },
      };
    },
    parseHTML() {
      return [{ tag: 'img[data-notos-inline-image]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return [
        'img',
        mergeAttributes(HTMLAttributes, {
          class: 'notos-image-inline',
          'data-notos-inline-image': '',
        }),
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(InlineImageView);
    },
  }).configure({ ctx });
}
