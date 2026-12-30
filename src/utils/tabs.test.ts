import { describe, expect, it } from 'vitest';
import { nextTabId, tabCloseTargets } from './tabs';

describe('nextTabId', () => {
  const tabs = ['a', 'b', 'c'];

  it('向前 / 向后循环切换并在两端回绕', () => {
    expect(nextTabId(tabs, 'a', 1)).toBe('b');
    expect(nextTabId(tabs, 'c', 1)).toBe('a');
    expect(nextTabId(tabs, 'a', -1)).toBe('c');
    expect(nextTabId(tabs, 'b', -1)).toBe('a');
  });

  it('没有活动标签时按方向取首 / 尾', () => {
    expect(nextTabId(tabs, null, 1)).toBe('a');
    expect(nextTabId(tabs, null, -1)).toBe('c');
    expect(nextTabId(tabs, 'missing', 1)).toBe('a');
  });

  it('只有一个或没有标签时不切换', () => {
    expect(nextTabId(['a'], 'a', 1)).toBeNull();
    expect(nextTabId([], null, 1)).toBeNull();
  });
});

describe('tabCloseTargets', () => {
  const tabs = ['a', 'b', 'c', 'd'];

  it('关闭其他标签排除锚点', () => {
    expect(tabCloseTargets(tabs, 'b', 'others')).toEqual(['a', 'c', 'd']);
  });

  it('关闭右侧标签只取锚点之后的标签', () => {
    expect(tabCloseTargets(tabs, 'b', 'right')).toEqual(['c', 'd']);
    expect(tabCloseTargets(tabs, 'd', 'right')).toEqual([]);
  });

  it('关闭左侧标签只取锚点之前的标签', () => {
    expect(tabCloseTargets(tabs, 'c', 'left')).toEqual(['a', 'b']);
    expect(tabCloseTargets(tabs, 'a', 'left')).toEqual([]);
  });

  it('锚点不在列表中时返回空数组', () => {
    expect(tabCloseTargets(tabs, 'x', 'others')).toEqual([]);
  });
});
