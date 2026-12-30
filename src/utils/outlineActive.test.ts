import { describe, expect, it } from 'vitest';
import { OUTLINE_ACTIVE_OFFSET, pickActiveOutlineId } from './outlineActive';

describe('pickActiveOutlineId', () => {
  it('空列表返回 null', () => {
    expect(pickActiveOutlineId([])).toBeNull();
  });

  it('所有标题都在阈值线以下时返回 null', () => {
    expect(pickActiveOutlineId([{ id: 'h1', top: 200 }, { id: 'h2', top: 300 }])).toBeNull();
  });

  it('返回已越过阈值线且离阈值线最近的标题', () => {
    const items = [
      { id: 'h1', top: 36 },
      { id: 'h2', top: 95 },
      { id: 'h3', top: 260 },
    ];
    expect(pickActiveOutlineId(items, 120)).toBe('h2');
    expect(pickActiveOutlineId(items, 100)).toBe('h2');
    expect(pickActiveOutlineId(items, 40)).toBe('h1');
    expect(pickActiveOutlineId(items, 400)).toBe('h3');
  });

  it('默认阈值与 OUTLINE_ACTIVE_OFFSET 一致', () => {
    const items = [
      { id: 'a', top: OUTLINE_ACTIVE_OFFSET - 1 },
      { id: 'b', top: OUTLINE_ACTIVE_OFFSET + 1 },
    ];
    expect(pickActiveOutlineId(items)).toBe('a');
  });

  it('列表中偏移无序时取最靠下的已越过项', () => {
    const items = [
      { id: 'b', top: 90 },
      { id: 'a', top: 10 },
      { id: 'c', top: 180 },
    ];
    expect(pickActiveOutlineId(items, 120)).toBe('b');
  });

  it('滚到文档末尾时返回最后一个标题', () => {
    const items = [
      { id: 'h1', top: -400 },
      { id: 'h2', top: -250 },
      { id: 'h3', top: 150 },
    ];
    expect(pickActiveOutlineId(items, 120, true)).toBe('h3');
    expect(pickActiveOutlineId(items, 120, false)).toBe('h2');
    expect(pickActiveOutlineId([], 120, true)).toBeNull();
  });
});
