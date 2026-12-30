import { describe, expect, it } from 'vitest';
import { fuzzyScore, rankQuickOpen, scoreQuickOpenCandidate } from './quickOpenRank';

const FILES = [
  { title: '知识库设计.md', rel_path: 'notes/知识库设计.md' },
  { title: '读书笔记.md', rel_path: 'reading/knowledge-notes.md' },
  { title: 'weekly.md', rel_path: 'journal/2026/weekly.md' },
  { title: '索引说明.md', rel_path: 'docs/index-design.md' },
];

describe('quickOpenRank', () => {
  it('空查询按原顺序返回并尊重 limit', () => {
    expect(rankQuickOpen(FILES, '')).toEqual(FILES);
    expect(rankQuickOpen(FILES, '  ', 2)).toHaveLength(2);
    expect(rankQuickOpen(FILES, '')[0]).toBe(FILES[0]);
  });

  it('标题命中优先于路径命中', () => {
    const ranked = rankQuickOpen(FILES, '知识库');
    expect(ranked[0]?.title).toBe('知识库设计.md');
  });

  it('路径命中也能被找到', () => {
    const ranked = rankQuickOpen(FILES, 'journal');
    expect(ranked.map((f) => f.title)).toEqual(['weekly.md']);
  });

  it('不匹配的候选被过滤掉', () => {
    expect(rankQuickOpen(FILES, 'zzzz')).toHaveLength(0);
  });

  it('完全匹配比前缀匹配得分高，前缀比子串高', () => {
    const exact = scoreQuickOpenCandidate({ title: 'index', rel_path: 'a/index.md' }, 'index');
    const prefix = scoreQuickOpenCandidate({ title: 'index-design', rel_path: 'a/b.md' }, 'index');
    const substring = scoreQuickOpenCandidate({ title: 'my-index', rel_path: 'a/c.md' }, 'index');
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(substring);
  });

  it('支持模糊子序列匹配', () => {
    expect(fuzzyScore('knowledge-design', 'knds')).toBeGreaterThan(0);
    expect(fuzzyScore('knowledge', 'zz')).toBe(0);
    const ranked = rankQuickOpen(FILES, 'knwl');
    expect(ranked.length).toBeGreaterThan(0);
  });

  it('大小写不敏感', () => {
    const upper = scoreQuickOpenCandidate({ title: 'Weekly', rel_path: 'x/Weekly.md' }, 'WEEKLY');
    expect(upper).toBeGreaterThan(0);
  });
});
