import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { createSchema } from '../schema/extensions';
import {
  buildMoveBlockAtOffset,
  buildMoveBlockTransaction,
  buildMoveSectionTransaction,
  findSectionRange,
} from './moveBlock';

const schema = createSchema();

function para(text: string, blockKey: string | null = null) {
  return {
    type: 'paragraph',
    attrs: { blockKey },
    content: text ? [{ type: 'text', text }] : [],
  };
}

function makeState(content: unknown[], from = 1, to = from) {
  const doc = schema.nodeFromJSON({ type: 'doc', content });
  return EditorState.create({ schema, doc, selection: TextSelection.create(doc, from, to) });
}

function order(doc: PMNode): string[] {
  const out: string[] = [];
  doc.forEach((node) => out.push(node.textContent || node.type.name));
  return out;
}

describe('moveBlock 顶层块移动', () => {
  it('把当前块上移并与相邻块交换，选区随块平移', () => {
    // 三个段落各占 3 个位置：A [0,3) B [3,6) C [6,9)
    const state = makeState([para('A'), para('B'), para('C')], 4);
    const tr = buildMoveBlockTransaction(state, -1);
    expect(tr).not.toBeNull();
    expect(order(tr!.doc)).toEqual(['B', 'A', 'C']);
    expect(tr!.selection.from).toBe(1);
    expect(tr!.selection.to).toBe(1);
  });

  it('把当前块下移并与下一块交换，行内选区两端同步平移', () => {
    const state = makeState([para('A'), para('B'), para('C')], 4, 5);
    const tr = buildMoveBlockTransaction(state, 1);
    expect(tr).not.toBeNull();
    expect(order(tr!.doc)).toEqual(['A', 'C', 'B']);
    expect(tr!.selection.from).toBe(7);
    expect(tr!.selection.to).toBe(8);
  });

  it('位于首块上移或尾块下移时返回 null', () => {
    const state = makeState([para('A'), para('B')], 1);
    expect(buildMoveBlockTransaction(state, -1)).toBeNull();
    const tail = makeState([para('A'), para('B')], 4);
    expect(buildMoveBlockTransaction(tail, 1)).toBeNull();
  });

  it('跨两个顶层块的选区不移动', () => {
    const state = makeState([para('A'), para('B')], 1, 4);
    expect(buildMoveBlockTransaction(state, 1)).toBeNull();
    expect(buildMoveBlockTransaction(state, -1)).toBeNull();
  });

  it('顶层原子节点的 NodeSelection 交换后仍保持节点选中', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [para('A'), { type: 'toc' }, para('B')],
    });
    const tocPos = doc.child(0).nodeSize; // 3
    const state = EditorState.create({
      schema,
      doc,
      selection: NodeSelection.create(doc, tocPos),
    });
    const down = buildMoveBlockTransaction(state, 1);
    expect(down).not.toBeNull();
    expect(order(down!.doc)).toEqual(['A', 'B', 'toc']);
    expect(down!.selection).toBeInstanceOf(NodeSelection);
    expect(down!.selection.from).toBe(6);

    const up = buildMoveBlockTransaction(state, -1);
    expect(up).not.toBeNull();
    expect(order(up!.doc)).toEqual(['toc', 'A', 'B']);
    expect(up!.selection).toBeInstanceOf(NodeSelection);
    expect(up!.selection.from).toBe(0);
  });

  it('按块偏移移动（块手柄菜单），并保留块属性', () => {
    const state = makeState([para('A', 'ka'), para('B', 'kb')], 1);
    const tr = buildMoveBlockAtOffset(state, 3, -1);
    expect(tr).not.toBeNull();
    expect(order(tr!.doc)).toEqual(['B', 'A']);
    expect(tr!.doc.child(0).attrs.blockKey).toBe('kb');
    expect(tr!.doc.child(1).attrs.blockKey).toBe('ka');
  });

  it('偏移不在顶层块起始位置或位于边界时返回 null', () => {
    const state = makeState([para('A'), para('B')], 1);
    expect(buildMoveBlockAtOffset(state, 1, 1)).toBeNull();
    expect(buildMoveBlockAtOffset(state, 0, -1)).toBeNull();
    expect(buildMoveBlockAtOffset(state, 3, 1)).toBeNull();
    expect(buildMoveBlockAtOffset(state, 999, 1)).toBeNull();
  });

  it('块内嵌套内容（引用 / 列表）整体作为顶层块移动', () => {
    const quote = {
      type: 'blockquote',
      content: [para('quote')],
    };
    const state = makeState([para('A'), quote], 1);
    const tr = buildMoveBlockTransaction(state, 1);
    expect(tr).not.toBeNull();
    expect(tr!.doc.child(0).type.name).toBe('blockquote');
    expect(tr!.doc.child(1).textContent).toBe('A');
    // 光标从 A（偏移 1）平移到 A 的新位置（引用块 nodeSize 之后）
    expect(tr!.selection.from).toBe(1 + quoteNodeSize());
  });
});

function quoteNodeSize(): number {
  const quote = schema.nodeFromJSON({
    type: 'blockquote',
    content: [para('quote')],
  });
  return quote.nodeSize;
}

function heading(level: number, text: string) {
  return {
    type: 'heading',
    attrs: { level },
    content: [{ type: 'text', text }],
  };
}

function childOffset(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  return pos;
}

describe('outline section drag reorder', () => {
  it('findSectionRange 正确界定章节与嵌套子标题，遇同级或更高级停止', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Root'),      // 0
        heading(2, 'Sec A'),     // 1
        para('a1'),              // 2
        heading(3, 'Sub A1'),    // 3
        para('a1-body'),         // 4
        heading(2, 'Sec B'),     // 5
        para('b1'),              // 6
      ],
    });
    expect(findSectionRange(doc, 0)).toEqual({ startIndex: 0, endIndex: 7 });
    expect(findSectionRange(doc, 1)).toEqual({ startIndex: 1, endIndex: 5 });
    expect(findSectionRange(doc, 3)).toEqual({ startIndex: 3, endIndex: 5 });
    expect(findSectionRange(doc, 5)).toEqual({ startIndex: 5, endIndex: 7 });
    expect(findSectionRange(doc, 2)).toBeNull();
  });

  it('buildMoveSectionTransaction 整节前移与后移且不拆散目标子树', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(2, 'Sec A'),   // 0
        para('a1'),            // 1
        heading(3, 'Sub A1'),  // 2
        para('a1-body'),       // 3
        heading(2, 'Sec B'),   // 4
        para('b1'),            // 5
        heading(2, 'Sec C'),   // 6
        para('c1'),            // 7
      ],
    });
    const state = EditorState.create({ schema, doc });
    const posA = childOffset(doc, 0);
    const posSubA1 = childOffset(doc, 2);
    const posB = childOffset(doc, 4);
    const posC = childOffset(doc, 6);

    // 把 Sec A 整棵子树移到 Sec B 之后（应落在 b1 之后、Sec C 之前）
    const afterB = buildMoveSectionTransaction(state, posA, posB, 'after');
    expect(afterB).not.toBeNull();
    expect(order(afterB!.doc)).toEqual(['Sec B', 'b1', 'Sec A', 'a1', 'Sub A1', 'a1-body', 'Sec C', 'c1']);

    // 把 Sec C 移到 Sec A 之前
    const beforeA = buildMoveSectionTransaction(state, posC, posA, 'before');
    expect(beforeA).not.toBeNull();
    expect(order(beforeA!.doc)).toEqual(['Sec C', 'c1', 'Sec A', 'a1', 'Sub A1', 'a1-body', 'Sec B', 'b1']);

    // 拖入自身或自身子章节返回 null；无实际位移也返回 null
    expect(buildMoveSectionTransaction(state, posA, posA, 'after')).toBeNull();
    expect(buildMoveSectionTransaction(state, posA, posSubA1, 'after')).toBeNull();
    expect(buildMoveSectionTransaction(state, posA, posB, 'before')).toBeNull();
  });
});
