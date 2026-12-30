import { EditorState } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { createSchema } from '../schema/extensions';
import { parseMarkdown } from '../markdown/parse';
import { serializeDoc } from '../markdown/serialize';
import { normalizeTableAlign, setTableColumnAlign, tableColumnAt } from './tableAlign';

const schema = createSchema();

const TABLE_MD = [
  '| 名称 | 数量 | 备注 |',
  '| :--- | :---: | ---: |',
  '| 甲 | 10 | 备注一 |',
  '| 乙 | 20 | 备注二 |',
  '',
].join('\n');

function parse(markdown: string) {
  return parseMarkdown(markdown, schema);
}

function posOfText(doc: PMNode, needle: string): number {
  let hit = -1;
  doc.descendants((node, pos) => {
    if (hit >= 0) return false;
    if (node.isText && node.text && node.text.includes(needle)) {
      hit = pos + node.text.indexOf(needle);
      return false;
    }
    return true;
  });
  if (hit < 0) throw new Error('找不到文本：' + needle);
  return hit;
}

function cellAligns(doc: PMNode): (string | null)[] {
  const aligns: (string | null)[] = [];
  doc.descendants((node) => {
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
      aligns.push((node.attrs.align ?? null) as string | null);
    }
    return true;
  });
  return aligns;
}

describe('tableAlign', () => {
  it('normalizeTableAlign 只接受 left / center / right，其余归一为 null', () => {
    expect(normalizeTableAlign('left')).toBe('left');
    expect(normalizeTableAlign('center')).toBe('center');
    expect(normalizeTableAlign('right')).toBe('right');
    expect(normalizeTableAlign(null)).toBeNull();
    expect(normalizeTableAlign(undefined)).toBeNull();
    expect(normalizeTableAlign('justify')).toBeNull();
  });

  it('tableColumnAt 定位列下标并读取表头对齐', () => {
    const parsed = parse(TABLE_MD);
    expect(tableColumnAt(parsed.doc, posOfText(parsed.doc, '甲'))).toMatchObject({ column: 0, align: 'left' });
    expect(tableColumnAt(parsed.doc, posOfText(parsed.doc, '20'))).toMatchObject({ column: 1, align: 'center' });
    expect(tableColumnAt(parsed.doc, posOfText(parsed.doc, '备注二'))).toMatchObject({ column: 2, align: 'right' });
  });

  it('不在表格中时返回 null', () => {
    const parsed = parse('段落文字\n\n' + TABLE_MD);
    const pos = posOfText(parsed.doc, '段落文字');
    expect(tableColumnAt(parsed.doc, pos)).toBeNull();
    const state = EditorState.create({ doc: parsed.doc });
    expect(setTableColumnAlign(state, pos, 'center')).toBeNull();
  });

  it('设置对齐会同时更新表头与表体同列所有单元格', () => {
    const parsed = parse(TABLE_MD);
    const state = EditorState.create({ doc: parsed.doc });
    const tr = setTableColumnAlign(state, posOfText(parsed.doc, '10'), 'right');
    expect(tr).not.toBeNull();
    const next = state.apply(tr!);
    // 第 0 列 left、第 1 列 right（原 center 被改）、第 2 列 right
    expect(cellAligns(next.doc)).toEqual([
      'left',
      'right',
      'right',
      'left',
      'right',
      'right',
      'left',
      'right',
      'right',
    ]);
    const out = serializeDoc(next.doc, parsed.snapshots, parsed.style).text;
    // 序列化器会按列宽对齐成规范表格：第 1 列分隔行由 :---: 变成 ---:（右对齐）
    expect(out).toBe(
      '| 名称 | 数量 |  备注 |\n| :- | -: | --: |\n| 甲  | 10 | 备注一 |\n| 乙  | 20 | 备注二 |\n',
    );
  });

  it('对齐设为默认（null）后清除该列所有单元格的 align', () => {
    const parsed = parse(TABLE_MD);
    const state = EditorState.create({ doc: parsed.doc });
    const tr = setTableColumnAlign(state, posOfText(parsed.doc, '备注一'), null);
    expect(tr).not.toBeNull();
    const next = state.apply(tr!);
    expect(cellAligns(next.doc)).toEqual(['left', 'center', null, 'left', 'center', null, 'left', 'center', null]);
    const out = serializeDoc(next.doc, parsed.snapshots, parsed.style).text;
    // 第 2 列清除对齐后分隔行从 --: 变成 ---
    expect(out).toBe(
      '| 名称 |  数量 | 备注  |\n| :- | :-: | --- |\n| 甲  |  10 | 备注一 |\n| 乙  |  20 | 备注二 |\n',
    );
  });

  it('目标列已经是对齐值时返回 null（无变化）', () => {
    const parsed = parse(TABLE_MD);
    const state = EditorState.create({ doc: parsed.doc });
    expect(setTableColumnAlign(state, posOfText(parsed.doc, '甲'), 'left')).toBeNull();
    expect(setTableColumnAlign(state, posOfText(parsed.doc, '10'), 'center')).toBeNull();
  });

  it('越界位置安全返回 null', () => {
    const parsed = parse(TABLE_MD);
    const state = EditorState.create({ doc: parsed.doc });
    expect(tableColumnAt(parsed.doc, -10)).toBeNull();
    expect(tableColumnAt(parsed.doc, parsed.doc.content.size + 100)).toBeNull();
    expect(setTableColumnAlign(state, -10, 'left')).toBeNull();
  });
});
