import { describe, expect, it } from 'vitest';
import {
  extractMathml,
  renderMathML,
  wordHtmlForMathml,
  wrapMarkdownMath,
} from './mathClipboard';

describe('mathClipboard', () => {
  it('从 KaTeX 输出中取出 <math> 本体', () => {
    const html =
      '<span class="katex"><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>a</mi></math></span>';
    expect(extractMathml(html)).toBe(
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>a</mi></math>',
    );
    expect(extractMathml('<math><mi>x</mi></math>')).toBe('<math><mi>x</mi></math>');
  });

  it('按行内 / 块级包装 Markdown 公式', () => {
    expect(wrapMarkdownMath('a+b', false)).toBe('$a+b$');
    expect(wrapMarkdownMath('a+b', true)).toBe('$$\na+b\n$$');
  });

  it('组装 Word 可识别的 HTML 剪贴板片段', () => {
    const html = wordHtmlForMathml('<math><mi>x</mi></math>');
    expect(html).toContain('<!--StartFragment-->');
    expect(html).toContain('<math><mi>x</mi></math>');
  });

  it('异步渲染 MathML：块级带 display="block"，空公式返回空串', async () => {
    const block = await renderMathML('\\frac{a}{b}', true);
    expect(block.startsWith('<math')).toBe(true);
    expect(block.endsWith('</math>')).toBe(true);
    expect(block).toContain('display="block"');
    expect(block).toContain('mfrac');
    const inline = await renderMathML('x^2', false);
    expect(inline.startsWith('<math')).toBe(true);
    expect(inline).not.toContain('display="block"');
    expect(await renderMathML('   ', true)).toBe('');
  });
});
