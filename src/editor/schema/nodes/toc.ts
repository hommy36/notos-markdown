import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { EditorContext } from '../../types';
import { TocView } from '../views/toc';

/**
 * `[TOC]` 自动目录块。
 *
 * 原子块节点：编辑 / 阅读 / 导出时都由 NodeView 根据文档当前标题实时渲染目录列表，
 * 点击条目滚动到对应标题；序列化为 `[TOC]`，未改动的块仍走脏块快照复用。
 */
export function createToc(ctx: EditorContext | null) {
  return Node.create({
    name: 'toc',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    addOptions() {
      return { ctx: null as EditorContext | null };
    },
    parseHTML() {
      return [{ tag: 'div[data-notos-toc]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          class: 'notos-toc-block',
          'data-notos-node': 'toc',
          'data-notos-toc': '',
        }),
      ];
    },
    addNodeView() {
      if (!this.options.ctx) return null;
      return ReactNodeViewRenderer(TocView);
    },
  }).configure({ ctx });
}
