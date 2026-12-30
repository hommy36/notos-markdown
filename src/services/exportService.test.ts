import { describe, expect, it, vi } from 'vitest';
import {
  escapeStyleTag,
  inlineFontUrls,
  isChromeOnlyRule,
  mimeForPath,
} from './exportService';

describe('exportService helpers', () => {
  it('mimeForPath 正确识别 svg / avif / bmp / ico 与常见位图', () => {
    expect(mimeForPath('assets/diagram.svg')).toBe('image/svg+xml');
    expect(mimeForPath('assets/photo.AVIF?v=1')).toBe('image/avif');
    expect(mimeForPath('assets/old.bmp')).toBe('image/bmp');
    expect(mimeForPath('assets/fav.ico')).toBe('image/x-icon');
    expect(mimeForPath('assets/a.jpg')).toBe('image/jpeg');
    expect(mimeForPath('assets/a.jpeg')).toBe('image/jpeg');
    expect(mimeForPath('assets/a.webp')).toBe('image/webp');
    expect(mimeForPath('assets/a.png')).toBe('image/png');
  });

  it('isChromeOnlyRule 过滤应用外壳样式并保留文档/主题/KaTeX 样式', () => {
    expect(isChromeOnlyRule('.notos-titlebar { height: 38px; }')).toBe(true);
    expect(isChromeOnlyRule('.notos-sidebar, .notos-tab { display: flex; }')).toBe(true);
    expect(isChromeOnlyRule('.cm-editor { font-size: 13px; }')).toBe(true);
    expect(isChromeOnlyRule('.notos-prose h1 { font-size: 2rem; }')).toBe(false);
    expect(isChromeOnlyRule('[data-notos-theme="paper-light"] { --notos-bg: #fff; }')).toBe(false);
    expect(isChromeOnlyRule('.katex { font-size: 1.1em; }')).toBe(false);
    expect(isChromeOnlyRule('@font-face { font-family: KaTeX_Main; src: url(a.woff2); }')).toBe(false);
    expect(isChromeOnlyRule('@media print { .notos-prose { color: #000; } }')).toBe(false);
  });

  it('escapeStyleTag 转义闭合 style 标签', () => {
    expect(escapeStyleTag('.a { content: "</STYLE>"; }')).toBe('.a { content: "<\\/style>"; }');
  });

  it('inlineFontUrls 将 woff2 内联为 base64 并去掉多余回退字体', async () => {
    const css = `@font-face { font-family: "KaTeX_Main"; src: url(/assets/KaTeX_Main.woff2) format("woff2"), url(/assets/KaTeX_Main.woff) format("woff"), url(/assets/KaTeX_Main.ttf) format("truetype"); font-display: block; }`;
    const fetchFont = vi.fn(async () => new Uint8Array([1, 2, 3]).buffer);
    const result = await inlineFontUrls(css, fetchFont);
    expect(fetchFont).toHaveBeenCalledTimes(1);
    expect(fetchFont).toHaveBeenCalledWith('/assets/KaTeX_Main.woff2');
    expect(result).toContain('data:font/woff2;base64,AQID');
    expect(result).not.toContain('.woff)');
    expect(result).not.toContain('.ttf)');
  });

  it('inlineFontUrls 在字体拉取失败时保持原规则不变', async () => {
    const css = `@font-face { font-family: "KaTeX_Main"; src: url(/missing.woff2) format("woff2"); }`;
    const result = await inlineFontUrls(css, async () => null);
    expect(result).toBe(css);
  });
});
