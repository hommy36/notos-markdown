import type { DocStyle } from './types';

/**
 * 探测不到任何线索时使用的默认书写风格。
 */
export const DEFAULT_DOC_STYLE: DocStyle = {
  bullet: '-',
  orderedMarker: '.',
  emphasis: '*',
  strong: '**',
  fence: '`',
  fenceLength: 3,
  thematicBreak: '---',
  listIndent: 2,
  eol: 'lf',
  finalNewline: true,
  bom: false,
  tablePadding: true,
};

const BULLET_RE = /^\s*([-+*])\s+\S/m;
const ORDERED_RE = /^\s*\d+([.)])\s+\S/m;
const FENCE_RE = /^\s*(`{3,}|~{3,})\s*([^\s]*)/m;
const RULE_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/m;
const NESTED_LIST_RE = /^([ \t]+)([-+*]|\d+[.)])\s+\S/m;
const TABLE_ROW_RE = /^\s*\|(.+)\|\s*$/m;

function firstGroup(text: string, re: RegExp): string | null {
  const m = re.exec(text);
  return m ? (m[1] ?? null) : null;
}

/**
 * 探测文档的书写风格（项目符号、强调符、围栏、缩进、换行符……），
 * 序列化时原样沿用，避免产生无谓的 Git Diff。
 */
export function detectDocStyle(text: string): DocStyle {
  const style: DocStyle = { ...DEFAULT_DOC_STYLE };

  if (!text) return style;

  style.eol = text.includes('\r\n') ? 'crlf' : 'lf';
  style.bom = text.charCodeAt(0) === 0xfeff;
  style.finalNewline = /\n$/.test(text);

  const bullet = firstGroup(text, BULLET_RE);
  if (bullet === '-' || bullet === '+' || bullet === '*') style.bullet = bullet;

  const ordered = firstGroup(text, ORDERED_RE);
  if (ordered === '.' || ordered === ')') style.orderedMarker = ordered;

  const emphasisStar = /(^|[^\w*])\*([^*\s][^*]*)\*/.exec(text);
  const emphasisUnderscore = /(^|[^\w_])_([^_\s][^_]*)_/.exec(text);
  if (emphasisStar && emphasisUnderscore) {
    style.emphasis = emphasisStar.index <= emphasisUnderscore.index ? '*' : '_';
  } else if (emphasisUnderscore) {
    style.emphasis = '_';
  } else if (emphasisStar) {
    style.emphasis = '*';
  }

  const strongStar = /\*\*/.exec(text);
  const strongUnderscore = /__/.exec(text);
  if (strongStar && strongUnderscore) {
    style.strong = strongStar.index <= strongUnderscore.index ? '**' : '__';
  } else if (strongUnderscore) {
    style.strong = '__';
  } else if (strongStar) {
    style.strong = '**';
  }

  const fence = FENCE_RE.exec(text);
  if (fence) {
    const marker = fence[1] ?? '';
    style.fence = marker.charAt(0) === '~' ? '~' : '`';
    style.fenceLength = Math.max(3, marker.length);
  }

  const rule = firstGroup(text, RULE_RE);
  if (rule) {
    if (rule.startsWith('*')) style.thematicBreak = '***';
    else if (rule.startsWith('_')) style.thematicBreak = '___';
    else style.thematicBreak = '---';
  }

  const nested = NESTED_LIST_RE.exec(text);
  if (nested) {
    const indent = (nested[1] ?? '').replace(/\t/g, '  ').length;
    if (indent > 0) style.listIndent = indent === 1 ? 2 : indent;
  }

  const tableRow = TABLE_ROW_RE.exec(text);
  if (tableRow) {
    const inner = tableRow[1] ?? '';
    style.tablePadding = /^\s/.test(inner) || /\s$/.test(inner);
  }

  return style;
}
