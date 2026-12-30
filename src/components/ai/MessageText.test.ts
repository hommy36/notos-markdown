import { describe, expect, it } from 'vitest';
import { parseMessageAst } from './MessageText';

describe('parseMessageAst', () => {
  it('parses bold, italic, strike and nested inline formatting without hanging', () => {
    const input = '普通 **粗体** *斜体* ~~删除线~~ 以及 **粗体里的 `code` 和 *斜体***';
    const ast = parseMessageAst(input);
    expect(ast.children.length).toBe(1);
    const para = ast.children[0] as { type: string; children: Array<{ type: string }> };
    expect(para.type).toBe('paragraph');
    const types = para.children.map((n) => n.type);
    expect(types).toContain('strong');
    expect(types).toContain('emphasis');
    expect(types).toContain('delete');
  });

  it('parses GFM tables, task lists, nested lists, code blocks, math and links', () => {
    const input = [
      '# 标题',
      '',
      '| A | B |',
      '| :--- | ---: |',
      '| 1 | 2 |',
      '',
      '- [x] 已完成',
      '- [ ] 未完成',
      '  - 子项',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '行内 $a+b$ 与 [文档](https://example.com)',
      '',
      '$$',
      'E = mc^2',
      '$$',
    ].join('\n');
    const ast = parseMessageAst(input);
    const types = ast.children.map((n) => (n as { type: string }).type);
    expect(types).toContain('heading');
    expect(types).toContain('table');
    expect(types).toContain('list');
    expect(types).toContain('code');
    expect(types).toContain('math');
  });

  it('handles empty and CRLF text', () => {
    expect(parseMessageAst('').children).toEqual([]);
    const ast = parseMessageAst('a\r\n\r\nb');
    expect(ast.children.length).toBe(2);
  });
});
