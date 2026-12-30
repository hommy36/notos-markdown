import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

type LangLoader = () => Promise<{ default: unknown }>;

const LANG_LOADERS: Record<string, LangLoader> = {
  javascript: () => import('shiki/langs/javascript.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
};

const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  rs: 'rust',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  yml: 'yaml',
  md: 'markdown',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  shell: 'shellscript',
  ps1: 'powershell',
  pwsh: 'powershell',
};

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();
const pendingLangs = new Map<string, Promise<void>>();

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = Promise.all([
      import('shiki/themes/github-light.mjs'),
      import('shiki/themes/github-dark.mjs'),
    ]).then(([light, dark]) =>
      createHighlighterCore({
        themes: [light.default as never, dark.default as never],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      }),
    );
  }
  return highlighterPromise;
}

function normalizeLang(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower || lower === 'text' || lower === 'plaintext' || lower === 'txt') return 'text';
  const mapped = LANG_ALIASES[lower] ?? lower;
  return mapped in LANG_LOADERS ? mapped : 'text';
}

async function ensureLang(highlighter: HighlighterCore, lang: string): Promise<string> {
  if (lang === 'text' || loadedLangs.has(lang)) return lang;
  const loader = LANG_LOADERS[lang];
  if (!loader) return 'text';
  let inflight = pendingLangs.get(lang);
  if (!inflight) {
    inflight = loader()
      .then((mod) => highlighter.loadLanguage(mod.default as never))
      .then(() => {
        loadedLangs.add(lang);
      })
      .finally(() => {
        pendingLangs.delete(lang);
      });
    pendingLangs.set(lang, inflight);
  }
  await inflight;
  return lang;
}

/**
 * 使用精简版 Shiki 按需高亮代码，只打包预设语言与 github-light / github-dark 主题。
 */
export async function highlightCode(
  code: string,
  rawLang: string,
  scheme: 'light' | 'dark',
): Promise<string> {
  const highlighter = await getHighlighter();
  const targetLang = await ensureLang(highlighter, normalizeLang(rawLang));
  return highlighter.codeToHtml(code, {
    lang: targetLang,
    theme: scheme === 'dark' ? 'github-dark' : 'github-light',
  });
}
