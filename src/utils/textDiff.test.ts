import { describe, expect, it } from 'vitest';
import { diffText, textDiffStats } from './textDiff';

function reconstruct(segments: ReturnType<typeof diffText>): { oldText: string; newText: string } {
  let oldText = '';
  let newText = '';
  for (const seg of segments) {
    if (seg.type === 'equal') {
      oldText += seg.text;
      newText += seg.text;
    } else if (seg.type === 'remove') {
      oldText += seg.text;
    } else {
      newText += seg.text;
    }
  }
  return { oldText, newText };
}

describe('diffText', () => {
  it('相同文本只返回 equal', () => {
    expect(diffText('你好，世界。', '你好，世界。')).toEqual([{ type: 'equal', text: '你好，世界。' }]);
    expect(diffText('', '')).toEqual([]);
  });

  it('中文逐字粒度标出插入部分', () => {
    const segs = diffText('这是一个测试段落', '这是另一个测试段落');
    const { oldText, newText } = reconstruct(segs);
    expect(oldText).toBe('这是一个测试段落');
    expect(newText).toBe('这是另一个测试段落');
    expect(segs.some((s) => s.type === 'add' && s.text === '另')).toBe(true);
    expect(segs.some((s) => s.type === 'equal' && s.text.includes('测试'))).toBe(true);
  });

  it('中文替换同时标出删除与新增', () => {
    const segs = diffText('这是一个测试段落', '这是另一个示范段落');
    expect(reconstruct(segs)).toEqual({
      oldText: '这是一个测试段落',
      newText: '这是另一个示范段落',
    });
    expect(segs.some((s) => s.type === 'remove' && s.text === '测试')).toBe(true);
    expect(segs.some((s) => s.type === 'add' && s.text === '示范')).toBe(true);
  });

  it('英文按单词标出差异并合并相邻片段', () => {
    const segs = diffText('The quick brown fox jumps', 'The quick red fox jumps');
    expect(reconstruct(segs)).toEqual({
      oldText: 'The quick brown fox jumps',
      newText: 'The quick red fox jumps',
    });
    expect(segs.some((s) => s.type === 'remove' && s.text === 'brown')).toBe(true);
    expect(segs.some((s) => s.type === 'add' && s.text === 'red')).toBe(true);
  });

  it('纯新增与纯删除', () => {
    expect(diffText('', '新增内容')).toEqual([{ type: 'add', text: '新增内容' }]);
    expect(diffText('删除内容', '')).toEqual([{ type: 'remove', text: '删除内容' }]);
  });

  it('统计新增与删除字符数', () => {
    const stats = textDiffStats(diffText('The quick brown fox', 'The quick red fox'));
    expect(stats).toEqual({ added: 3, removed: 5 });
  });
});
