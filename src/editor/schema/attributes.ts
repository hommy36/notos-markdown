import { Extension } from '@tiptap/core';
import { BLOCK_KEY_ATTR } from '../constants';

/** 可以作为 doc 子节点的块类型。 */
export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'codeBlock',
  'horizontalRule',
  'image',
  'table',
  'taskList',
  'callout',
  'mathBlock',
  'mermaid',
  'frontmatter',
  'htmlBlock',
  'rawBlock',
  'toc',
] as const;

/**
 * 给所有顶层块类型统一加上 blockKey 属性（加载期生成的稳定 id，序列化时不会输出）。
 */
export const BlockKey = Extension.create({
  name: 'notosBlockKey',
  addGlobalAttributes() {
    return [
      {
        types: [...BLOCK_TYPES],
        attributes: {
          [BLOCK_KEY_ATTR]: {
            default: null,
            parseHTML: (element: HTMLElement) => element.getAttribute('data-block-key'),
            renderHTML: (attributes: Record<string, any>) =>
              attributes[BLOCK_KEY_ATTR] ? { 'data-block-key': attributes[BLOCK_KEY_ATTR] } : {},
          },
        },
      },
    ];
  },
});

/**
 * 列表相关的补充属性：spread（紧凑/松散）与 listItem 的 checked。
 * mdast 的 list / listItem 都带这两个字段，序列化时需要还原。
 */
export const ListAttributes = Extension.create({
  name: 'notosListAttributes',
  addGlobalAttributes() {
    return [
      {
        types: ['bulletList', 'orderedList'],
        attributes: {
          spread: {
            default: true,
            parseHTML: () => true,
            renderHTML: () => ({}),
          },
        },
      },
      {
        types: ['listItem'],
        attributes: {
          checked: {
            default: null,
            parseHTML: () => null,
            renderHTML: () => ({}),
          },
          spread: {
            default: true,
            parseHTML: () => true,
            renderHTML: () => ({}),
          },
        },
      },
    ];
  },
});
