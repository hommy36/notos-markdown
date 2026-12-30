import { describe, expect, it } from 'vitest';
import {
  LATEX_COMMANDS,
  filterLatexCommands,
  findLatexCommandQuery,
} from './latexCommands';

describe('findLatexCommandQuery', () => {
  it('识别光标前未转义的反斜杠命令并返回替换范围', () => {
    expect(findLatexCommandQuery('\\frac', 5)).toEqual({ start: 0, end: 5, query: 'frac' });
    expect(findLatexCommandQuery('a \\fr', 5)).toEqual({ start: 2, end: 5, query: 'fr' });
    // 光标停在反斜杠后面、还没输入字母时也立刻开启候选
    expect(findLatexCommandQuery('\\', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(findLatexCommandQuery('x=' + '\\', 3)).toEqual({ start: 2, end: 3, query: '' });
  });

  it('光标在命令名中间时只取光标前的字母', () => {
    expect(findLatexCommandQuery('\\frac{x}', 5)).toEqual({ start: 0, end: 5, query: 'frac' });
    expect(findLatexCommandQuery('\\al', 2)).toEqual({ start: 0, end: 2, query: 'a' });
  });

  it('普通文本、命令后的空格以及偶数个反斜杠都不触发补全', () => {
    expect(findLatexCommandQuery('frac', 4)).toBeNull();
    expect(findLatexCommandQuery('\\frac ', 6)).toBeNull();
    expect(findLatexCommandQuery('a\nb', 3)).toBeNull();
    // 两个反斜杠是换行符 \\，后面的 frac 是普通文本
    expect(findLatexCommandQuery('\\\\frac', 6)).toBeNull();
    expect(findLatexCommandQuery('', 0)).toBeNull();
    expect(findLatexCommandQuery('\\', 99)).toEqual({ start: 0, end: 1, query: '' });
  });

  it('奇数个反斜杠时只把最后一个当作命令起始', () => {
    expect(findLatexCommandQuery('\\\\\\frac', 7)).toEqual({
      start: 2,
      end: 7,
      query: 'frac',
    });
  });
});

describe('filterLatexCommands', () => {
  it('完全匹配优先，其次前缀匹配，再其次包含匹配', () => {
    const names = (query: string) => filterLatexCommands(query).map((cmd) => cmd.name);
    expect(names('frac')[0]).toBe('frac');
    expect(names('sq')[0]).toBe('sqrt');
    expect(names('sq')).toContain('sqrt');
    expect(names('gam')).toEqual(expect.arrayContaining(['gamma', 'Gamma']));
    // 两三个字母的短前缀只给前缀匹配，避免 \al 带出 mathcal / forall 之类的噪音
    const al = names('al');
    expect(al).toEqual(expect.arrayContaining(['aligned', 'align', 'alpha']));
    expect(al).not.toContain('mathcal');
    expect(al).not.toContain('forall');
    // 三个字母以上才补充包含匹配：bmod 包含 mod；sqrt 不含
    expect(names('mod')).toContain('bmod');
    expect(names('mod')).not.toContain('sqrt');
  });

  it('空查询返回表头常用命令，并遵守数量上限', () => {
    expect(filterLatexCommands('', 5).map((cmd) => cmd.name)).toEqual(
      LATEX_COMMANDS.slice(0, 5).map((cmd) => cmd.name),
    );
    expect(filterLatexCommands('a', 3)).toHaveLength(3);
    expect(filterLatexCommands('zzzz')).toEqual([]);
  });

  it('大小写不敏感且命令表没有重名', () => {
    expect(filterLatexCommands('FRAC')[0]?.name).toBe('frac');
    const names = LATEX_COMMANDS.map((cmd) => cmd.name);
    expect(new Set(names).size).toBe(names.length);
    for (const cmd of LATEX_COMMANDS) {
      expect(cmd.insert.length).toBeGreaterThan(0);
      expect(cmd.insert.startsWith('\\')).toBe(true);
      expect(cmd.detail.length).toBeGreaterThan(0);
    }
  });
});
