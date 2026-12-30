import {
  Extension,
  InputRule,
  textblockTypeInputRule,
  wrappingInputRule,
} from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { Schema } from '@tiptap/pm/model';

/** `# ` ~ `###### ` -> 标题。 */
export function headingRule(schema: Schema): InputRule | null {
  const type = schema.nodes.heading;
  if (!type) return null;
  return textblockTypeInputRule({
    find: /^(#{1,6})\s$/,
    type,
    getAttributes: (match) => ({ level: (match[1] ?? '#').length }),
  });
}

/** `> ` -> 引用。 */
export function blockquoteRule(schema: Schema): InputRule | null {
  const type = schema.nodes.blockquote;
  if (!type) return null;
  return wrappingInputRule({ find: /^\s*>\s$/, type });
}

/** `- ` / `* ` / `+ ` -> 无序列表。 */
export function bulletListRule(schema: Schema): InputRule | null {
  const type = schema.nodes.bulletList;
  if (!type) return null;
  return wrappingInputRule({ find: /^\s*([-+*])\s$/, type });
}

/** `1. ` -> 有序列表。 */
export function orderedListRule(schema: Schema): InputRule | null {
  const type = schema.nodes.orderedList;
  if (!type) return null;
  return wrappingInputRule({
    find: /^\s*(\d+)\.[\s\u00a0]$/,
    type,
    getAttributes: (match) => ({ start: Number(match[1] ?? 1) }),
  });
}

/** `---` -> 分隔线。 */
export function thematicBreakRule(schema: Schema): InputRule | null {
  const type = schema.nodes.horizontalRule;
  if (!type) return null;
  return new InputRule({
    find: /^(?:---|\*\*\*|___)$/,
    handler: ({ state, range }) => {
      const tr = state.tr;
      const $from = state.doc.resolve(range.from);
      const start = $from.before($from.depth);
      const end = $from.after($from.depth);
      tr.replaceWith(start, end, type.create());
    },
  });
}

/**
 * `- [ ] ` / `- [x] ` -> 任务列表。
 *
 * 两种触发方式：
 * 1. 顶层段落里直接输入 `- [ ] `；
 * 2. 已经在无序列表里时输入 `[ ] `，把当前列表整体转成任务列表。
 */
export function taskListRules(schema: Schema): InputRule[] {
  const taskList = schema.nodes.taskList;
  const taskItem = schema.nodes.taskItem;
  if (!taskList || !taskItem) return [];

  const buildFromParagraph = new InputRule({
    find: /^\s*([-+*])\s+\[([ xX])\]\s$/,
    handler: ({ state, range, match }) => {
      const tr = state.tr;
      const checked = (match[2] ?? '').toLowerCase() === 'x';
      const $from = state.doc.resolve(range.from);
      const start = $from.before($from.depth);
      const end = $from.after($from.depth);
      const paragraph = schema.nodes.paragraph?.create() ?? null;
      const item = taskItem.create({ checked }, paragraph);
      tr.replaceWith(start, end, taskList.create(null, item));
    },
  });

  const convertExistingList = new InputRule({
    find: /^\s*\[([ xX])\]\s$/,
    handler: ({ state, range, match }) => {
      const tr = state.tr;
      const checked = (match[1] ?? '').toLowerCase() === 'x';
      const $from = state.doc.resolve(range.from);

      let itemDepth = -1;
      for (let depth = $from.depth; depth > 0; depth--) {
        const name = $from.node(depth).type.name;
        if (name === 'listItem' || name === 'taskItem') {
          itemDepth = depth;
          break;
        }
      }
      if (itemDepth <= 0) return null;

      const listDepth = itemDepth - 1;
      const listNode = $from.node(listDepth);
      if (listNode.type.name !== 'bulletList' && listNode.type.name !== 'orderedList') {
        return null;
      }

      const listStart = $from.before(listDepth);
      const itemIndex = $from.index(listDepth);

      tr.delete(range.from, range.to);
      const listNodeAfter = tr.doc.nodeAt(listStart);
      if (!listNodeAfter) return null;

      const items: ReturnType<typeof taskItem.create>[] = [];
      listNodeAfter.forEach((item, _offset, index) => {
        items.push(
          taskItem.create({ checked: index === itemIndex ? checked : false }, item.content),
        );
      });

      tr.replaceWith(listStart, listStart + listNodeAfter.nodeSize, taskList.create(null, items));
      let targetPos = listStart + 1;
      for (let i = 0; i < itemIndex && i < items.length; i++) {
        targetPos += items[i]!.nodeSize;
      }
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetPos + 2, tr.doc.content.size))));
    },
  });

  return [buildFromParagraph, convertExistingList];
}

/**
 * `[TOC]` -> 自动目录块。
 *
 * 只在顶层段落里转换（代码块、引用、列表项、表格单元格里的文本保持原样）；
 * 转换后若后面没有可落脚的文本块则补一个空段落，把光标放到目录块之后。
 */
export function tocRule(schema: Schema): InputRule | null {
  const type = schema.nodes.toc;
  const paragraph = schema.nodes.paragraph;
  if (!type || !paragraph) return null;
  return new InputRule({
    find: /^\[toc\]$/i,
    handler: ({ state, range }) => {
      const $from = state.doc.resolve(range.from);
      if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph') return null;
      const start = $from.before(1);
      const end = $from.after(1);
      const tr = state.tr;
      const tocNode = type.create();
      tr.replaceWith(start, end, tocNode);
      const posAfter = start + tocNode.nodeSize;
      const next = posAfter < tr.doc.content.size ? tr.doc.nodeAt(posAfter) : null;
      if (!next || !next.isTextblock) {
        tr.insert(posAfter, paragraph.create());
      }
      tr.setSelection(TextSelection.near(tr.doc.resolve(posAfter + 1)));
    },
  });
}

/** 全部块级输入规则。 */
export function buildBlockRules(schema: Schema): InputRule[] {
  const rules = [
    headingRule(schema),
    blockquoteRule(schema),
    bulletListRule(schema),
    orderedListRule(schema),
    thematicBreakRule(schema),
    ...taskListRules(schema),
    tocRule(schema),
  ];
  return rules.filter((rule): rule is InputRule => rule !== null);
}

/**
 * 块级输入规则扩展。放在扩展列表靠前位置，与 StarterKit 自带规则共存不冲突
 * （输入规则插件按顺序取第一个命中的规则）。
 */
export const BlockRules = Extension.create({
  name: 'notosBlockRules',
  addInputRules() {
    return buildBlockRules(this.editor.schema);
  },
});
