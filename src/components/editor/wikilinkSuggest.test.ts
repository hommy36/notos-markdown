import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../../types/ipc';
import { buildWikilinkSuggestions } from './WikilinkSuggest';

describe('buildWikilinkSuggestions', () => {
  it('目标写入文件名而非文档 H1 标题', () => {
    const files: FileEntry[] = [
      {
        path: 'C:\\vault\\kalman.md',
        rel_path: 'kalman.md',
        title: '卡尔曼滤波器',
        word_count: 100,
      },
    ];
    const hits = buildWikilinkSuggestions(files, '卡尔曼');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.target).toBe('kalman');
    expect(hits[0]!.label).toBe('卡尔曼滤波器');
  });

  it('不同目录下存在同名文件时使用相对路径消歧', () => {
    const files: FileEntry[] = [
      { path: 'C:\\vault\\a\\index.md', rel_path: 'a/index.md', title: '甲首页', word_count: 10 },
      { path: 'C:\\vault\\b\\index.md', rel_path: 'b/index.md', title: '乙首页', word_count: 10 },
      { path: 'C:\\vault\\unique.md', rel_path: 'unique.md', title: '唯一页', word_count: 10 },
    ];
    const hits = buildWikilinkSuggestions(files, '');
    expect(hits.map((h) => h.target)).toEqual(['a/index', 'b/index', 'unique']);
  });
});
