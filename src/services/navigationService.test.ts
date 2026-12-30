import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

import { lineToOffset, locateSnippet } from './navigationService';

const TEXT = ['# 标题', '', '这里是   一段正文，', '换行之后继续。', '', '第二段提到 Knowledge Base。'].join('\n');

describe('locateSnippet', () => {
  it('忽略多余空白与换行差异', () => {
    const hit = locateSnippet(TEXT, '这里是 一段正文， 换行之后继续。');
    expect(hit).not.toBeNull();
    expect(TEXT.slice(hit!.from, hit!.to)).toContain('一段正文');
  });

  it('大小写不敏感', () => {
    const hit = locateSnippet(TEXT, 'knowledge base');
    expect(hit).not.toBeNull();
    expect(TEXT.slice(hit!.from, hit!.to)).toBe('Knowledge Base');
  });

  it('找不到或空片段返回 null', () => {
    expect(locateSnippet(TEXT, '不存在的句子')).toBeNull();
    expect(locateSnippet(TEXT, '   ')).toBeNull();
  });

  it('返回的区间能精确覆盖原文', () => {
    const hit = locateSnippet('alpha beta gamma', 'beta gamma');
    expect(hit).toEqual({ from: 6, to: 16 });
  });

  it('存在多处重复片段时优先定位到最接近 hintLine 的那处', () => {
    const doc = [
      '第一行提到 重复句子',
      '第二行无关',
      '第三行无关',
      '第四行无关',
      '第五行也提到 重复句子',
    ].join('\n');
    const first = locateSnippet(doc, '重复句子', 1);
    const second = locateSnippet(doc, '重复句子', 5);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.from).toBeGreaterThan(first!.from);
    expect(doc.slice(second!.from, second!.to)).toBe('重复句子');
  });
});

describe('lineToOffset', () => {
  it('第一行偏移为 0', () => {
    expect(lineToOffset('a\nb', 1)).toBe(0);
    expect(lineToOffset('a\nb', 0)).toBe(0);
  });

  it('按 1 起始的行号换算出偏移', () => {
    expect(lineToOffset('a\nb\nc', 2)).toBe(2);
    expect(lineToOffset('a\nb\nc', 3)).toBe(4);
  });

  it('越界行号夹到文本末尾', () => {
    expect(lineToOffset('a\nb', 99)).toBe(3);
  });
});
