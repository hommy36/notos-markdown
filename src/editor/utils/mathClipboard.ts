import { copyText } from '../../utils/copy';

export type WordCopyMode = 'rich' | 'plain' | 'failed';

async function loadKatex() {
  const mod = await import('katex');
  return (mod as unknown as { default?: typeof mod }).default ?? mod;
}

/** 包一层 KaTeX 容器的 MathML 输出里只取出 <math> 本身。 */
export function extractMathml(katexHtml: string): string {
  const match = /<math[\s\S]*<\/math>/.exec(katexHtml);
  return match ? match[0] : katexHtml;
}

/** 把 LaTeX 渲染成 MathML（<math>…</math>），供「复制为 MathML / 复制到 Word」使用。 */
export async function renderMathML(latex: string, displayMode: boolean): Promise<string> {
  if (!latex.trim()) return '';
  const katex = await loadKatex();
  const html = katex.renderToString(latex, {
    throwOnError: false,
    displayMode,
    output: 'mathml',
  });
  return extractMathml(html);
}

/** 复制公式对应的 Markdown 片段：行内 $…$，块级 $$ 包成单独成行。 */
export function wrapMarkdownMath(latex: string, displayMode: boolean): string {
  if (!displayMode) return '$' + latex + '$';
  return '$$\n' + latex + '\n$$';
}

/** 复制为 MathML 文本。 */
export async function copyMathML(latex: string, displayMode: boolean): Promise<boolean> {
  try {
    const mathml = await renderMathML(latex, displayMode);
    if (!mathml) return false;
    return await copyText(mathml);
  } catch {
    return false;
  }
}

/** 组装供 Word 识别的 HTML 剪贴板内容（内嵌 MathML）。 */
export function wordHtmlForMathml(mathml: string): string {
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
    '<body><!--StartFragment-->' + mathml + '<!--EndFragment--></body></html>'
  );
}

/**
 * 复制到 Word：把 MathML 包进 text/html 剪贴板，Word 会直接还原成可编辑公式。
 * WebView2 不支持 ClipboardItem 时退回复制 MathML 文本。
 */
export async function copyMathToWord(latex: string, displayMode: boolean): Promise<WordCopyMode> {
  let mathml = '';
  try {
    mathml = await renderMathML(latex, displayMode);
  } catch {
    return 'failed';
  }
  if (!mathml) return 'failed';

  const html = wordHtmlForMathml(mathml);
  try {
    const ClipboardItemCtor = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    if (ClipboardItemCtor && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItemCtor({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([mathml], { type: 'text/plain' }),
        }),
      ]);
      return 'rich';
    }
  } catch {
    /* 继续退回纯文本复制 */
  }
  const ok = await copyText(mathml);
  return ok ? 'plain' : 'failed';
}
