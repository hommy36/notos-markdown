import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { parseText } from '../../services/markdownBridge';
import {
  expandReplacement,
  findMatches,
  isValidFindQuery,
  nextMatchIndexAfterReplace,
} from './findHighlight';

const created: Editor[] = [];

function docOf(markdown: string) {
  const editor = new Editor({
    extensions: [StarterKit],
    content: parseText(markdown).docJSON as never,
  });
  created.push(editor);
  return editor.state.doc;
}

afterEach(() => {
  while (created.length) created.pop()!.destroy();
});

describe('findMatches', () => {
  it('默认不区分大小写', () => {
    const doc = docOf('Hello world\n');
    const hits = findMatches(doc, 'hello');
    expect(hits).toHaveLength(1);
    expect(doc.textBetween(hits[0]!.from, hits[0]!.to)).toBe('Hello');
  });

  it('区分大小写时跳过大小写不同的命中', () => {
    const doc = docOf('Hello hello\n');
    expect(findMatches(doc, 'hello', { caseSensitive: true })).toHaveLength(1);
    expect(findMatches(doc, 'Hello', { caseSensitive: true })).toHaveLength(1);
    expect(findMatches(doc, 'hello')).toHaveLength(2);
  });

  it('可跨行内标记匹配（加粗等）', () => {
    const doc = docOf('say **hello** world\n');
    const hits = findMatches(doc, 'hello world');
    expect(hits).toHaveLength(1);
    expect(doc.textBetween(hits[0]!.from, hits[0]!.to)).toBe('hello world');
  });

  it('全词匹配排除词内命中', () => {
    const doc = docOf('cat category cat.\n');
    expect(findMatches(doc, 'cat')).toHaveLength(3);
    const whole = findMatches(doc, 'cat', { wholeWord: true });
    expect(whole).toHaveLength(2);
    expect(whole.map((m) => doc.textBetween(m.from, m.to))).toEqual(['cat', 'cat']);
  });

  it('正则表达式匹配并返回捕获组', () => {
    const doc = docOf('a1 b22 c333\n');
    const hits = findMatches(doc, '([a-z])(\\d+)', { regex: true });
    expect(hits.map((m) => m.text)).toEqual(['a1', 'b22', 'c333']);
    expect(hits[1]!.captures).toEqual(['b', '22']);
  });

  it('无效正则不匹配且可被校验识别', () => {
    const doc = docOf('abc\n');
    expect(findMatches(doc, '(abc', { regex: true })).toEqual([]);
    expect(isValidFindQuery('(abc', { regex: true })).toBe(false);
    expect(isValidFindQuery('(abc', {})).toBe(true);
  });

  it('零宽正则不会死循环，仍能找到非空命中', () => {
    const doc = docOf('aaxbb\n');
    const hits = findMatches(doc, 'x*', { regex: true });
    expect(hits.map((m) => m.text)).toEqual(['x']);
  });

  it('覆盖代码块，且不跨块匹配', () => {
    const doc = docOf('first\n\n```\nconst a = 1;\nconst b = 2;\n```\n');
    expect(findMatches(doc, 'const')).toHaveLength(2);
    expect(findMatches(docOf('alpha\n\nbeta\n'), 'alpha beta')).toEqual([]);
  });

  it('不跨越硬换行等行内原子节点', () => {
    const doc = docOf('line1  \nline2\n');
    expect(findMatches(doc, 'line2')).toHaveLength(1);
    expect(findMatches(doc, 'line1line2')).toEqual([]);
  });

  it('不跨越软换行节点', () => {
    const doc = docOf('line1\nline2\n');
    expect(findMatches(doc, 'line2')).toHaveLength(1);
    expect(findMatches(doc, 'line1line2')).toEqual([]);
  });
});

describe('expandReplacement', () => {
  it('普通模式原样返回（不展开 $）', () => {
    expect(expandReplacement('$1-x', { from: 0, to: 1, text: 'a' }, {})).toBe('$1-x');
  });

  it('正则模式展开 $1 / $& / $$ 与缺失组', () => {
    const match = { from: 0, to: 3, text: 'a@b', captures: ['a', 'b'] };
    expect(expandReplacement('$2:$1/$&/$$', match, { regex: true })).toBe('b:a/a@b/$');
    expect(expandReplacement('$9', match, { regex: true })).toBe('');
  });
});

describe('nextMatchIndexAfterReplace', () => {
  const m = (from: number, to: number) => ({ from, to, text: 'x' });

  it('跳到刚替换位置之后的下一处匹配', () => {
    const after = [m(10, 15), m(30, 35)];
    expect(nextMatchIndexAfterReplace(after, 10, 6)).toBe(1);
    expect(nextMatchIndexAfterReplace(after, 10, 5)).toBe(1);
  });

  it('替换结果仍含查询词时跳过替换文本内的命中，避免原地打转', () => {
    // 原文 omega → omegaX（位置 10..16 仍是 omega 命中），下一处应在 30
    const after = [m(10, 15), m(30, 35), m(40, 45)];
    expect(nextMatchIndexAfterReplace(after, 10, 6)).toBe(1);
  });

  it('后面没有命中时回绕到第一处', () => {
    const after = [m(10, 15), m(30, 35)];
    expect(nextMatchIndexAfterReplace(after, 30, 6)).toBe(0);
  });

  it('删除替换（插入长度为 0）时落到原位置上的下一处', () => {
    const after = [m(10, 15), m(30, 35)];
    expect(nextMatchIndexAfterReplace(after, 10, 0)).toBe(0);
    expect(nextMatchIndexAfterReplace(after, 11, 0)).toBe(1);
  });

  it('没有剩余命中时返回 0', () => {
    expect(nextMatchIndexAfterReplace([], 10, 3)).toBe(0);
  });
});
