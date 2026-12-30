import { describe, expect, it } from 'vitest';
import katex from 'katex';
import { MATH_SYMBOL_GROUPS, applyLatexSymbol, type LatexSymbol } from './mathSymbols';

const symbol = (id: string): LatexSymbol => {
  for (const group of MATH_SYMBOL_GROUPS) {
    const hit = group.symbols.find((item) => item.id === id);
    if (hit) return hit;
  }
  throw new Error('missing symbol ' + id);
};

describe('applyLatexSymbol', () => {
  it('无选区时插入模板并把光标放进第一个空位', () => {
    expect(applyLatexSymbol('', 0, 0, symbol('frac'))).toEqual({ value: '\\frac{}{}', caret: 6 });
    expect(applyLatexSymbol('', 0, 0, symbol('sqrt'))).toEqual({ value: '\\sqrt{}', caret: 6 });
    expect(applyLatexSymbol('', 0, 0, symbol('sup'))).toEqual({ value: '^{}', caret: 2 });
    expect(applyLatexSymbol('', 0, 0, symbol('sub'))).toEqual({ value: '_{}', caret: 2 });
    expect(applyLatexSymbol('', 0, 0, symbol('paren'))).toEqual({
      value: '\\left(\\right)',
      caret: 6,
    });
    expect(applyLatexSymbol('', 0, 0, symbol('sum'))).toEqual({ value: '\\sum_{}^{}', caret: 6 });
    expect(applyLatexSymbol('', 0, 0, symbol('int'))).toEqual({ value: '\\int_{}^{}', caret: 6 });
  });

  it('有选区时用 wrap 模板包裹，并把光标移到下一个空位', () => {
    expect(applyLatexSymbol('a+b', 0, 3, symbol('frac'))).toEqual({
      value: '\\frac{a+b}{}',
      caret: 11,
    });
    expect(applyLatexSymbol('x', 0, 1, symbol('sqrt'))).toEqual({ value: '\\sqrt{x}', caret: 8 });
    // 选中文本整体作为底数 / 下标基，多字符选区也不会漏掉花括号
    expect(applyLatexSymbol('a', 0, 1, symbol('sup'))).toEqual({ value: '{a}^{}', caret: 5 });
    expect(applyLatexSymbol('a', 0, 1, symbol('sub'))).toEqual({ value: '{a}_{}', caret: 5 });
    expect(applyLatexSymbol('x+1', 0, 3, symbol('sup'))).toEqual({ value: '{x+1}^{}', caret: 7 });
  });

  it('只替换选区中间的一段，前后文本保留', () => {
    const result = applyLatexSymbol('前 x + 1 后', 2, 7, symbol('frac'));
    expect(result.value).toBe('前 \\frac{x + 1}{} 后');
    // 'x + 1' 共 5 个字符，光标落在分母花括号内
    expect(result.caret).toBe(2 + 13);
  });

  it('没有 wrap 的符号在有选区时替换选区，光标停在命令后的空格之后', () => {
    const alpha = symbol('alpha');
    const noSel = applyLatexSymbol('x', 1, 1, alpha);
    // 光标在尾部空格之后，紧接着输入字母不会粘成 \alphax
    expect(noSel).toEqual({ value: 'x\\alpha ', caret: 8 });
    const replaced = applyLatexSymbol('x + y', 0, 1, alpha);
    expect(replaced).toEqual({ value: '\\alpha  + y', caret: 7 });
  });

  it('选中文本里含有 @ 或 | 时不会被当作占位符', () => {
    const result = applyLatexSymbol('a|b', 0, 3, symbol('frac'));
    expect(result.value).toBe('\\frac{a|b}{}');
    // 光标在分母大括号内，而不是选中文本里的竖线处
    expect(result.caret).toBe(11);
    const at = applyLatexSymbol('a@b', 0, 3, symbol('frac'));
    expect(at.value).toBe('\\frac{a@b}{}');
    expect(at.caret).toBe(11);
  });

  it('模板没有光标标记时光标停在插入文本末尾', () => {
    const custom = { insert: '\\pi' };
    expect(applyLatexSymbol('ab', 1, 1, custom)).toEqual({ value: 'a\\pib', caret: 4 });
  });

  it('越界或非数字的选区位置会被收敛', () => {
    const frac = symbol('frac');
    expect(applyLatexSymbol('', 99, 99, frac)).toEqual({ value: '\\frac{}{}', caret: 6 });
    expect(applyLatexSymbol('', -5, -1, frac)).toEqual({ value: '\\frac{}{}', caret: 6 });
    expect(applyLatexSymbol('a', 5, 1, frac)).toEqual({ value: 'a\\frac{}{}', caret: 7 });
    expect(applyLatexSymbol('', Number.NaN, Number.NaN, frac)).toEqual({
      value: '\\frac{}{}',
      caret: 6,
    });
  });

  it('符号表 id 唯一且分组非空', () => {
    const ids = new Set<string>();
    expect(MATH_SYMBOL_GROUPS.map((group) => group.name)).toEqual([
      '结构',
      '矩阵',
      '希腊字母',
      '运算符',
      '关系',
      '箭头',
      '函数',
      '常用',
    ]);
    let total = 0;
    for (const group of MATH_SYMBOL_GROUPS) {
      expect(group.symbols.length).toBeGreaterThan(0);
      total += group.symbols.length;
      for (const item of group.symbols) {
        expect(ids.has(item.id)).toBe(false);
        ids.add(item.id);
      }
    }
    expect(total).toBeGreaterThanOrEqual(120);
  });

  it('每个符号模板（无选区和包裹选区）都能被 KaTeX 正常渲染', () => {
    for (const group of MATH_SYMBOL_GROUPS) {
      for (const item of group.symbols) {
        const plain = applyLatexSymbol('', 0, 0, item);
        const label = group.id + '/' + item.id + ' -> ' + JSON.stringify(plain.value);
        expect(
          () =>
            katex.renderToString(plain.value, {
              throwOnError: true,
              strict: 'ignore',
              displayMode: true,
            }),
          label,
        ).not.toThrow();
        if (item.wrap) {
          const wrapped = applyLatexSymbol('x+1', 0, 3, item);
          const wrapLabel = group.id + '/' + item.id + ' wrap -> ' + JSON.stringify(wrapped.value);
          expect(
            () =>
              katex.renderToString(wrapped.value, {
                throwOnError: true,
                strict: 'ignore',
                displayMode: true,
              }),
            wrapLabel,
          ).not.toThrow();
        }
      }
    }
  });
});
