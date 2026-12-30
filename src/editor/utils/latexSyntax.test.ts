import { describe, expect, it } from 'vitest';
import {
  applyLatexBackspace,
  applyLatexChar,
  applyLatexTab,
  tokenizeLatex,
} from './latexSyntax';

describe('tokenizeLatex', () => {
  it('识别命令、括号、数字、注释与运算符，且完整覆盖原文本', () => {
    const source = '\\frac{a_{1}}{2} % note\nx^2';
    const tokens = tokenizeLatex(source);
    expect(tokens.map((t) => t.type + ':' + t.value)).toEqual([
      'command:\\frac',
      'brace:{',
      'text:a',
      'operator:_',
      'brace:{',
      'number:1',
      'brace:}',
      'brace:}',
      'brace:{',
      'number:2',
      'brace:}',
      'whitespace: ',
      'comment:% note',
      'whitespace:\n',
      'text:x',
      'operator:^',
      'number:2',
    ]);
    expect(tokens.map((t) => t.value).join('')).toBe(source);
  });

  it('转义字符不当作注释开头，非字母命令单独成 token', () => {
    expect(tokenizeLatex('50\\%')).toEqual([
      { type: 'number', value: '50' },
      { type: 'command', value: '\\%' },
    ]);
    expect(tokenizeLatex('a\\\\b')).toEqual([
      { type: 'text', value: 'a' },
      { type: 'command', value: '\\\\' },
      { type: 'text', value: 'b' },
    ]);
    expect(tokenizeLatex('')).toEqual([]);
  });
});

describe('applyLatexChar', () => {
  it('输入左括号自动补全右括号并把光标放到中间', () => {
    expect(applyLatexChar('', 0, 0, '{')).toEqual({
      value: '{}',
      selectionStart: 1,
      selectionEnd: 1,
    });
    expect(applyLatexChar('\\frac', 5, 5, '{')).toEqual({
      value: '\\frac{}',
      selectionStart: 6,
      selectionEnd: 6,
    });
    expect(applyLatexChar('x=1', 3, 3, '(')).toEqual({
      value: 'x=1()',
      selectionStart: 4,
      selectionEnd: 4,
    });
  });

  it('有选区时用一对括号包住选区', () => {
    expect(applyLatexChar('x+y', 0, 3, '{')).toEqual({
      value: '{x+y}',
      selectionStart: 5,
      selectionEnd: 5,
    });
    expect(applyLatexChar('ab', 0, 2, '[')).toEqual({
      value: '[ab]',
      selectionStart: 4,
      selectionEnd: 4,
    });
  });

  it('输入右括号且右侧已是同一个字符时直接跳过', () => {
    expect(applyLatexChar('{}', 1, 1, '}')).toEqual({
      value: '{}',
      selectionStart: 2,
      selectionEnd: 2,
    });
    expect(applyLatexChar('()', 1, 1, ')')).toEqual({
      value: '()',
      selectionStart: 2,
      selectionEnd: 2,
    });
    expect(applyLatexChar('{}', 1, 1, ')')).toBeNull();
    expect(applyLatexChar('{}', 0, 2, '}')).toBeNull();
    expect(applyLatexChar('abc', 1, 1, 'x')).toBeNull();
  });
});

describe('applyLatexBackspace', () => {
  it('光标在空括号中间时一次删掉一对', () => {
    expect(applyLatexBackspace('{}', 1, 1)).toEqual({
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
    });
    expect(applyLatexBackspace('\\frac{}', 6, 6)).toEqual({
      value: '\\frac',
      selectionStart: 5,
      selectionEnd: 5,
    });
  });

  it('不在成对括号中间或存在选区时交给默认退格', () => {
    expect(applyLatexBackspace('ab', 1, 1)).toBeNull();
    expect(applyLatexBackspace('{}', 0, 0)).toBeNull();
    expect(applyLatexBackspace('{}', 0, 2)).toBeNull();
    expect(applyLatexBackspace('(]', 1, 1)).toBeNull();
  });
});

describe('applyLatexTab', () => {
  it('单行 Tab 插入两个空格，有选区时缩进整行并保留选区', () => {
    expect(applyLatexTab('', 0, 0, false)).toEqual({
      value: '  ',
      selectionStart: 2,
      selectionEnd: 2,
    });
    expect(applyLatexTab('ab', 0, 2, false)).toEqual({
      value: '  ab',
      selectionStart: 2,
      selectionEnd: 4,
    });
    expect(applyLatexTab('a', 1, 1, false)).toEqual({
      value: 'a  ',
      selectionStart: 3,
      selectionEnd: 3,
    });
  });

  it('跨行选区逐行缩进并保持选区覆盖', () => {
    expect(applyLatexTab('a\nb\nc', 0, 3, false)).toEqual({
      value: '  a\n  b\nc',
      selectionStart: 2,
      selectionEnd: 7,
    });
    expect(applyLatexTab('x\ny', 2, 3, false)).toEqual({
      value: 'x\n  y',
      selectionStart: 4,
      selectionEnd: 5,
    });
  });

  it('Shift+Tab 去掉当前行/选中行最多两个前导空格', () => {
    expect(applyLatexTab('  x', 3, 3, true)).toEqual({
      value: 'x',
      selectionStart: 1,
      selectionEnd: 1,
    });
    expect(applyLatexTab('    x', 5, 5, true)).toEqual({
      value: '  x',
      selectionStart: 3,
      selectionEnd: 3,
    });
    expect(applyLatexTab('  a\n  b', 0, 7, true)).toEqual({
      value: 'a\nb',
      selectionStart: 0,
      selectionEnd: 3,
    });
    expect(applyLatexTab('x', 1, 1, true)).toEqual({
      value: 'x',
      selectionStart: 1,
      selectionEnd: 1,
    });
  });
});
