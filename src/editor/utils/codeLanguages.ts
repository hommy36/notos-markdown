import type { Extension } from '@codemirror/state';
import { StreamLanguage, indentUnit, type StreamParser } from '@codemirror/language';

type Loader = () => Promise<Extension>;

function legacy(load: () => Promise<StreamParser<unknown>>): Loader {
  return async () => StreamLanguage.define(await load());
}

/**
 * 代码块编辑态（CodeMirror）支持的语言加载器。
 * 语言扩展按需动态导入，只加载用到的语言；未知语言 / text 返回空扩展。
 */
const LOADERS: Record<string, Loader> = {
  javascript: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }),
  typescript: async () =>
    (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true }),
  // Python 社区惯例是 4 空格缩进
  python: async () => [(await import('@codemirror/lang-python')).python(), indentUnit.of('    ')],
  rust: async () => (await import('@codemirror/lang-rust')).rust(),
  java: async () => (await import('@codemirror/lang-java')).java(),
  c: async () => (await import('@codemirror/lang-cpp')).cpp(),
  cpp: async () => (await import('@codemirror/lang-cpp')).cpp(),
  php: async () => (await import('@codemirror/lang-php')).php(),
  sql: async () => (await import('@codemirror/lang-sql')).sql(),
  html: async () => (await import('@codemirror/lang-html')).html(),
  css: async () => (await import('@codemirror/lang-css')).css(),
  json: async () => (await import('@codemirror/lang-json')).json(),
  yaml: async () => (await import('@codemirror/lang-yaml')).yaml(),
  xml: async () => (await import('@codemirror/lang-xml')).xml(),
  markdown: async () => (await import('@codemirror/lang-markdown')).markdown(),
  go: legacy(async () => (await import('@codemirror/legacy-modes/mode/go')).go as StreamParser<unknown>),
  csharp: legacy(
    async () => (await import('@codemirror/legacy-modes/mode/clike')).csharp as StreamParser<unknown>,
  ),
  kotlin: legacy(
    async () => (await import('@codemirror/legacy-modes/mode/clike')).kotlin as StreamParser<unknown>,
  ),
  ruby: legacy(async () => (await import('@codemirror/legacy-modes/mode/ruby')).ruby as StreamParser<unknown>),
  swift: legacy(
    async () => (await import('@codemirror/legacy-modes/mode/swift')).swift as StreamParser<unknown>,
  ),
  shell: legacy(
    async () => (await import('@codemirror/legacy-modes/mode/shell')).shell as StreamParser<unknown>,
  ),
  powershell: legacy(
    async () =>
      (await import('@codemirror/legacy-modes/mode/powershell')).powerShell as StreamParser<unknown>,
  ),
  toml: legacy(async () => (await import('@codemirror/legacy-modes/mode/toml')).toml as StreamParser<unknown>),
  diff: legacy(async () => (await import('@codemirror/legacy-modes/mode/diff')).diff as StreamParser<unknown>),
  scss: legacy(async () => (await import('@codemirror/legacy-modes/mode/sass')).sass as StreamParser<unknown>),
};

/** 语言别名 -> 加载器键（与 Shiki 的别名表保持一致，外加少数常见写法）。 */
const ALIASES: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rs: 'rust',
  golang: 'go',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  yml: 'yaml',
  jsonc: 'json',
  md: 'markdown',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shellscript: 'shell',
  ps1: 'powershell',
  pwsh: 'powershell',
  vue: 'html',
  svelte: 'html',
  sass: 'scss',
};

/** 规范化语言名：返回加载器键；text / 空 / 未知语言返回 null。 */
export function normalizeCodeLang(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (!lower || lower === 'text' || lower === 'plaintext' || lower === 'txt') return null;
  const mapped = ALIASES[lower] ?? lower;
  return mapped in LOADERS ? mapped : null;
}

const cache = new Map<string, Promise<Extension | null>>();

/**
 * 按语言名加载 CodeMirror 语言扩展（实时语法高亮）。
 * 未知语言或 text 返回 null；同一语言只导入一次并缓存结果。
 */
export function loadCodeLanguage(rawLang: string): Promise<Extension | null> {
  const key = normalizeCodeLang(rawLang);
  if (!key) return Promise.resolve(null);
  let pending = cache.get(key);
  if (!pending) {
    pending = LOADERS[key]!().catch(() => null);
    cache.set(key, pending);
  }
  return pending;
}

/** 支持实时语法高亮的语言键列表。 */
export function supportedCodeLanguages(): string[] {
  return Object.keys(LOADERS);
}
