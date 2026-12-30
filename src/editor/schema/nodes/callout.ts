import { Node, mergeAttributes } from '@tiptap/core';
import { DOMParser as PMDOMParser, type Schema } from '@tiptap/pm/model';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { CalloutView } from '../views/callout';

export const CALLOUT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const;

export type CalloutType = (typeof CALLOUT_TYPES)[number];

/**
 * Callout：`> [!note] 标题` 形式的提示块。
 * 五种类型 + 折叠开关 + 可编辑标题。
 */
export function createCallout(ctx: EditorContext | null) {
  return Node.create({
    name: 'callout',
    group: 'block',
    content: 'block*',
    defining: true,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    addAttributes() {
      return {
        calloutType: {
          default: 'note',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-callout-type') ?? 'note',
          renderHTML: (attributes: Record<string, any>) => ({
            'data-callout-type': attributes.calloutType,
          }),
        },
        title: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-callout-title') ?? '',
          renderHTML: (attributes: Record<string, any>) => ({
            'data-callout-title': attributes.title,
          }),
        },
        collapsed: {
          default: false,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-collapsed') === 'true',
          renderHTML: (attributes: Record<string, any>) => ({
            'data-collapsed': String(attributes.collapsed === true),
          }),
        },
      };
    },
    parseHTML() {
      return [
        {
          tag: 'div[data-notos-callout]',
          // 渲染出来的 HTML 里标题是一个额外的 div，只把正文容器当内容解析，
          // 否则复制粘贴时标题会多出一个重复段落
          getContent: (node: unknown, schema: Schema) => {
            const element = node as HTMLElement;
            let body: HTMLElement | null = null;
            for (const child of Array.from(element.children)) {
              if (child.classList.contains('notos-callout-body')) body = child as HTMLElement;
            }
            return PMDOMParser.fromSchema(schema).parse(body ?? element).content;
          },
        },
      ];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          class: `notos-callout notos-callout-${node.attrs.calloutType}`,
          'data-notos-callout': '',
        }),
        ['div', { class: 'notos-callout-title' }, node.attrs.title || 'Note'],
        ['div', { class: 'notos-callout-body' }, 0],
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(CalloutView);
    },
  }).configure({ ctx });
}
