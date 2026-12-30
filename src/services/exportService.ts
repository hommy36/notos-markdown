import { Editor } from '@tiptap/core';
import { buildExtensions } from '../editor';
import type { JSONContent } from '@tiptap/core';
import { ipc } from './ipc';
import { resolveAssetUrl } from './assetService';
import { buildAppearanceOverrides, useThemeStore } from '../stores/themeStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useDocumentsStore } from '../stores/documentsStore';
import { notify } from '../stores/toastStore';
import { ensureDoc } from './documentService';
import { basename, isRemote, normalizePath, stripExt } from '../utils/path';
import { linkTocEntries } from './exportToc';

/** 常见图片扩展名对应的 MIME 类型。 */
const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

export function mimeForPath(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? path;
  const ext = (clean.split('.').pop() ?? '').toLowerCase();
  return MIME[ext] ?? 'image/png';
}

/** 转义 CSS 中的 `</style`，防止导出的 HTML 提前闭合 style 标签。 */
export function escapeStyleTag(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

const CHROME_SELECTOR_PATTERNS = [
  /^\.notos-titlebar\b/,
  /^\.notos-sidebar\b/,
  /^\.notos-pane\b/,
  /^\.notos-panes\b/,
  /^\.notos-split\b/,
  /^\.notos-resizer\b/,
  /^\.notos-settings\b/,
  /^\.notos-graph\b/,
  /^\.notos-quick-open\b/,
  /^\.notos-modal\b/,
  /^\.notos-toast\b/,
  /^\.notos-menu\b/,
  /^\.notos-popover\b/,
  /^\.notos-find\b/,
  /^\.notos-statusbar\b/,
  /^\.notos-conflict\b/,
  /^\.notos-diff\b/,
  /^\.notos-block-handle\b/,
  /^\.notos-bubble\b/,
  /^\.notos-slash\b/,
  /^\.notos-wikilink-suggest\b/,
  /^\.notos-latex-complete\b/,
  /^\.notos-math-symbols\b/,
  /^\.notos-math-edit\b/,
  /^\.notos-math-inline-edit\b/,
  /^\.notos-win/,
  /^\.notos-tab/,
  /^\.notos-seg\b/,
  /^\.notos-workspace-name\b/,
  /^\.notos-empty\b/,
  /^\.notos-source\b/,
  /^\.notos-reader-bar\b/,
  /^\.notos-toc\b/,
  /^\.notos-progress\b/,
  /^\.notos-lightbox\b/,
  /^\.notos-theme-/,
  /^\.notos-slider\b/,
  /^\.notos-app\b/,
  /^\.notos-body\b/,
  /^\.notos-frame\b/,
  /^\.cm-/,
];

function isChromeOnlySelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed) return true;
  if (
    trimmed.startsWith(':root') ||
    trimmed.startsWith('html') ||
    trimmed.startsWith('body') ||
    trimmed.startsWith('[data-notos-') ||
    trimmed.includes('.notos-prose') ||
    trimmed.includes('.notos-reader') ||
    trimmed.includes('.notos-export-body') ||
    trimmed.includes('.katex') ||
    trimmed.includes('.shiki')
  ) {
    return false;
  }
  return CHROME_SELECTOR_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * 判断一条 CSS 规则是否仅服务于应用外壳（标题栏、侧栏、弹窗、编辑器浮层等），
 * 导出独立 HTML 时跳过这些规则以减小体积。
 */
export function isChromeOnlyRule(cssText: string): boolean {
  const trimmed = cssText.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('@font-face') || trimmed.startsWith('@keyframes') || trimmed.startsWith('@supports')) {
    return false;
  }
  if (trimmed.startsWith('@media print')) return false;
  if (trimmed.startsWith('@')) return false;
  const brace = trimmed.indexOf('{');
  if (brace <= 0) return false;
  const selectorList = trimmed.slice(0, brace);
  const selectors = selectorList.split(',').map((s) => s.trim()).filter(Boolean);
  if (selectors.length === 0) return true;
  return selectors.every(isChromeOnlySelector);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function defaultFetchFont(url: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

/**
 * 把 `@font-face` 中引用的 `.woff2` 字体内联为 base64 Data URL，并移除同一条规则里多余的 `.woff` / `.ttf` 回退，
 * 确保导出的独立 HTML 在脱离应用后仍能正确显示 KaTeX 数学字体。
 */
export async function inlineFontUrls(
  css: string,
  fetchFont: (url: string) => Promise<ArrayBuffer | null> = defaultFetchFont,
): Promise<string> {
  const cache = new Map<string, Promise<string | null>>();
  const load = (url: string): Promise<string | null> => {
    let pending = cache.get(url);
    if (!pending) {
      pending = fetchFont(url)
        .then((buf) => (buf && buf.byteLength > 0 ? 'data:font/woff2;base64,' + arrayBufferToBase64(buf) : null))
        .catch(() => null);
      cache.set(url, pending);
    }
    return pending;
  };

  const fontFaceRe = /@font-face\s*\{[^}]*\}/gi;
  const matches = Array.from(css.matchAll(fontFaceRe));
  if (matches.length === 0) return css;

  let out = '';
  let cursor = 0;
  for (const match of matches) {
    const start = match.index ?? 0;
    const block = match[0];
    out += css.slice(cursor, start);
    cursor = start + block.length;

    const woff2Match = block.match(/url\(\s*(['"]?)([^'")\s]+\.woff2(?:[?#][^'")\s]*)?)\1\s*\)/i);
    if (!woff2Match) {
      out += block;
      continue;
    }
    const rawUrl = woff2Match[2]!;
    if (rawUrl.startsWith('data:')) {
      out += block;
      continue;
    }
    const dataUrl = await load(rawUrl);
    if (!dataUrl) {
      out += block;
      continue;
    }
    const replaced = block.replace(/src\s*:\s*[^;]+;/i, `src: url("${dataUrl}") format("woff2");`);
    out += replaced;
  }
  out += css.slice(cursor);
  return out;
}

async function collectExportCss(): Promise<string> {
  const parts: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        const text = rule.cssText;
        if (isChromeOnlyRule(text)) continue;
        parts.push(text);
      }
    } catch {
      /* 跨域样式表无法读取，忽略 */
    }
  }
  const combined = parts.join('\n');
  return inlineFontUrls(combined);
}

async function waitForRender(root: HTMLElement, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!root.querySelector('[data-notos-pending]')) return;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const EXPORT_CHROME_SELECTOR = [
  '.notos-code-block-toolbar',
  '.notos-code-hint',
  '.notos-edit-hint',
  '.notos-mermaid-toolbar',
  '.notos-image-alt',
  '.notos-image-inline-edit',
  '.notos-code-source',
  '.notos-frontmatter-header button',
  '.notos-raw-readonly',
].join(', ');

async function embedImages(article: HTMLElement, docPath: string): Promise<void> {
  const images = Array.from(article.querySelectorAll('img'));
  for (const img of images) {
    const raw = img.getAttribute('data-notos-src');
    if (!raw || isRemote(raw)) continue;
    try {
      const abs = await ipc.resolveAssetPath(docPath, raw);
      const base64 = await ipc.readBinaryBase64(abs);
      img.setAttribute('src', 'data:' + mimeForPath(abs) + ';base64,' + base64);
      img.removeAttribute('data-notos-src');
    } catch {
      /* 读不到就保留原引用 */
    }
  }
}

export async function buildExportHtml(
  docJSON: JSONContent,
  docPath: string | null,
  title: string,
  embed: boolean,
): Promise<string> {
  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;left:-100000px;top:0;width:920px;visibility:hidden;pointer-events:none;';
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    editable: false,
    extensions: buildExtensions({
      getDocPath: () => docPath,
      resolveAssetUrl: (src) => resolveAssetUrl(docPath, src),
      onOpenLink: () => undefined,
      isReader: () => true,
      colorScheme: () => useThemeStore.getState().colorScheme(),
      subscribeTheme: () => () => undefined,
      notify: () => undefined,
    }),
    content: docJSON,
  });
  try {
    await waitForRender(host);
    const source = host.querySelector('.ProseMirror') ?? host;
    const article = document.createElement('article');
    article.className = useSettingsStore.getState().headingAutoNumber
      ? 'notos-prose notos-reader is-heading-numbered'
      : 'notos-prose notos-reader';
    article.innerHTML = source.innerHTML;
    article.querySelectorAll(EXPORT_CHROME_SELECTOR).forEach((el) => el.remove());
    // 给标题补锚点 id，并把 [TOC] 目录条目换成可点击的锚点链接
    linkTocEntries(article);
    if (embed && docPath) await embedImages(article, docPath);
    const theme = useThemeStore.getState().theme;
    const scheme = useThemeStore.getState().colorScheme();
    const overrides = buildAppearanceOverrides(useSettingsStore.getState());
    const overrideCss =
      Object.keys(overrides).length > 0
        ? '\n:root { ' +
          Object.entries(overrides)
            .map(([k, v]) => `${k}: ${v};`)
            .join(' ') +
          ' }'
        : '';
    const css = escapeStyleTag((await collectExportCss()) + overrideCss);
    return [
      '<!doctype html>',
      '<html lang="zh-CN" data-notos-theme="' + theme + '" data-notos-scheme="' + scheme + '">',
      '<head>',
      '<meta charset="utf-8" />',
      '<meta name="viewport" content="width=device-width, initial-scale=1" />',
      '<title>' + escapeHtmlText(title) + '</title>',
      '<style>' + css + '</style>',
      '</head>',
      '<body class="notos-export-body">',
      article.outerHTML,
      '</body>',
      '</html>',
    ].join('\n');
  } finally {
    editor.destroy();
    host.remove();
  }
}

export async function exportHtml(docId: string): Promise<void> {
  const session = useDocumentsStore.getState().get(docId);
  if (!session) return;
  const docJSON = ensureDoc(docId);
  if (!docJSON) return;
  const defaultPath = (session.path ? stripExt(basename(session.path)) : session.title) + '.html';
  try {
    const picked = await ipc.pickExportHtml(defaultPath);
    if (!picked) return;
    const path = normalizePath(picked);
    const html = await buildExportHtml(
      docJSON,
      session.path,
      session.title,
      useSettingsStore.getState().exportEmbedImages,
    );
    await ipc.exportHtml(path, html);
    notify('已导出 HTML：' + basename(path), 'success');
  } catch (error) {
    notify('导出失败：' + String(error), 'error');
  }
}

export function exportPdf(): void {
  document.body.classList.add('notos-printing');
  const media = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
  let timer = 0;
  const cleanup = () => {
    window.clearTimeout(timer);
    document.body.classList.remove('notos-printing');
    window.removeEventListener('afterprint', cleanup);
    media?.removeEventListener('change', onMediaChange);
  };
  const onMediaChange = (event: MediaQueryListEvent) => {
    if (!event.matches) cleanup();
  };
  window.addEventListener('afterprint', cleanup);
  media?.addEventListener('change', onMediaChange);
  window.setTimeout(() => {
    window.print();
    timer = window.setTimeout(cleanup, 60_000);
  }, 60);
}
