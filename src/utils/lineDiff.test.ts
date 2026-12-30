import { describe, expect, it } from 'vitest';
import { diffLines, diffStats, MAX_LCS_LINES, splitLines } from './lineDiff';

function applyDiff(oldText: string, newText: string): string {
  // 用 diff 结果重建新文本（equal 取 text、add 取 text、remove 跳过）
  const lines = diffLines(oldText, newText)
    .filter((line) => line.type !== 'remove')
    .map((line) => line.text);
  return lines.length > 0 ? lines.join('\n') + '\n' : '';
}

describe('splitLines', () => {
  it('按行切分并忽略末尾换行产生的空行', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\nb')).toEqual(['a', 'b']);
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\n\n')).toEqual(['a', '']);
  });

  it('把 CRLF 归一为 LF', () => {
    expect(splitLines('a\r\nb\r\n')).toEqual(['a', 'b']);
  });
});

describe('diffLines', () => {
  it('完全相同时全部为 equal', () => {
    const lines = diffLines('a\nb\n', 'a\nb\n');
    expect(lines.map((line) => line.type)).toEqual(['equal', 'equal']);
  });

  it('纯新增行', () => {
    const lines = diffLines('a\nb\n', 'a\nx\nb\n');
    expect(lines.map((line) => line.type)).toEqual(['equal', 'add', 'equal']);
    expect(lines[1]!.text).toBe('x');
    expect(lines[1]!.newLine).toBe(2);
    expect(lines[1]!.oldLine).toBeUndefined();
  });

  it('纯删除行', () => {
    const lines = diffLines('a\nx\nb\n', 'a\nb\n');
    expect(lines.map((line) => line.type)).toEqual(['equal', 'remove', 'equal']);
    expect(lines[1]!.oldLine).toBe(2);
    expect(lines[1]!.newLine).toBeUndefined();
  });

  it('替换行先删除后新增', () => {
    const lines = diffLines('a\nold\nz\n', 'a\nnew\nz\n');
    expect(lines.map((line) => line.type)).toEqual(['equal', 'remove', 'add', 'equal']);
    expect(lines[1]!.text).toBe('old');
    expect(lines[2]!.text).toBe('new');
  });

  it('空文本与有内容互相对比', () => {
    expect(diffLines('', 'a\nb\n').map((line) => line.type)).toEqual(['add', 'add']);
    expect(diffLines('a\nb\n', '').map((line) => line.type)).toEqual(['remove', 'remove']);
  });

  it('行号连续且与各自文本对应', () => {
    const lines = diffLines('1\n2\n3\n4\n', '1\n3\n4\n5\n');
    const removed = lines.filter((line) => line.type === 'remove');
    const added = lines.filter((line) => line.type === 'add');
    expect(removed.map((line) => line.oldLine)).toEqual([2]);
    expect(added.map((line) => line.newLine)).toEqual([4]);
    for (const line of lines) {
      if (line.type === 'equal') {
        expect(line.oldLine).toBeTypeOf('number');
        expect(line.newLine).toBeTypeOf('number');
      }
    }
  });

  it('diff 结果可以重建新文本', () => {
    const oldText = 'a\nb\nc\nd\n';
    const newText = 'a\nc\nx\nd\ny\n';
    expect(applyDiff(oldText, newText)).toBe(newText);
  });

  it('CRLF 与 LF 视为相同内容', () => {
    const lines = diffLines('a\r\nb\r\n', 'a\nb\n');
    expect(lines.every((line) => line.type === 'equal')).toBe(true);
  });

  it('超过 MAX_LCS_LINES 退化为整段替换', () => {
    const shared = Array.from({ length: MAX_LCS_LINES + 1 }, (_, i) => `line ${i}`);
    const changed = [...shared];
    changed[shared.length - 1] = 'changed';
    const lines = diffLines(shared.join('\n') + '\n', changed.join('\n') + '\n');
    expect(lines.every((line) => line.type !== 'equal')).toBe(true);
    expect(lines.filter((line) => line.type === 'remove').length).toBe(MAX_LCS_LINES + 1);
    expect(lines.filter((line) => line.type === 'add').length).toBe(MAX_LCS_LINES + 1);
  });
});

describe('diffStats', () => {
  it('统计新增与删除行数', () => {
    expect(diffStats(diffLines('a\nb\n', 'a\nb\nc\n'))).toEqual({ added: 1, removed: 0 });
    expect(diffStats(diffLines('a\nb\nc\n', 'a\nc\n'))).toEqual({ added: 0, removed: 1 });
  });
});
