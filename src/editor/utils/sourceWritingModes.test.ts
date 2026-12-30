import { describe, expect, it } from 'vitest';
import { activeSourceBlock, dimSourceLines } from './sourceWritingModes';

describe('activeSourceBlock', () => {
  it('连续非空行组成一个块，标题行单独成块', () => {
    const lines = ['# 标题', '', '第一段', '第二段', '', '第三段'];
    expect(activeSourceBlock(lines, 3)).toEqual({ fromLine: 2, toLine: 3 });
    expect(activeSourceBlock(lines, 0)).toEqual({ fromLine: 0, toLine: 0 });
  });

  it('光标在空行上时当前块就是该空行', () => {
    const lines = ['甲', '', '乙'];
    expect(activeSourceBlock(lines, 1)).toEqual({ fromLine: 1, toLine: 1 });
  });

  it('围栏代码块内部的空行不会拆开代码块', () => {
    const lines = ['前言', '', '```ts', 'const a = 1;', '', 'const b = 2;', '```', '', '后记'];
    expect(activeSourceBlock(lines, 4)).toEqual({ fromLine: 2, toLine: 6 });
    expect(activeSourceBlock(lines, 6)).toEqual({ fromLine: 2, toLine: 6 });
    expect(activeSourceBlock(lines, 8)).toEqual({ fromLine: 8, toLine: 8 });
  });

  it('未闭合围栏一直延伸到文末', () => {
    const lines = ['a', '', '```', 'x', '', 'y'];
    expect(activeSourceBlock(lines, 3)).toEqual({ fromLine: 2, toLine: 5 });
  });

  it('波浪线围栏与更长的闭合围栏', () => {
    const lines = ['~~~', 'one', '```', 'two', '~~~~', 'after'];
    expect(activeSourceBlock(lines, 2)).toEqual({ fromLine: 0, toLine: 4 });
    expect(activeSourceBlock(lines, 5)).toEqual({ fromLine: 5, toLine: 5 });
  });

  it('围栏起始行会打断上一段', () => {
    const lines = ['text', '```', 'code', '```'];
    expect(activeSourceBlock(lines, 0)).toEqual({ fromLine: 0, toLine: 0 });
    expect(activeSourceBlock(lines, 2)).toEqual({ fromLine: 1, toLine: 3 });
  });

  it('空文档返回 null，越界行号夹紧到有效范围', () => {
    expect(activeSourceBlock([], 0)).toBeNull();
    expect(activeSourceBlock(['x', 'y'], 99)).toEqual({ fromLine: 0, toLine: 1 });
    expect(activeSourceBlock(['x', 'y'], -5)).toEqual({ fromLine: 0, toLine: 1 });
  });
});

describe('dimSourceLines', () => {
  it('只淡化当前块之外的非空行，空白行不生成装饰', () => {
    const lines = ['# 标题', '', '第一段', '第二段', '', '第三段'];
    expect(dimSourceLines(lines, 2)).toEqual([0, 5]);
    expect(dimSourceLines(lines, 0)).toEqual([2, 3, 5]);
    expect(dimSourceLines(lines, 1)).toEqual([0, 2, 3, 5]);
  });

  it('代码块内光标把整块保持清晰，淡化块外内容', () => {
    const lines = ['前言', '', '```ts', 'const a = 1;', '', 'const b = 2;', '```', '', '后记'];
    expect(dimSourceLines(lines, 3)).toEqual([0, 8]);
    expect(dimSourceLines(lines, 0)).toEqual([2, 3, 5, 6, 8]);
  });

  it('只有一个块或空文档时不淡化', () => {
    expect(dimSourceLines(['唯一一段'], 0)).toEqual([]);
    expect(dimSourceLines([], 0)).toEqual([]);
    expect(dimSourceLines(['', '', ''], 1)).toEqual([]);
  });
});
