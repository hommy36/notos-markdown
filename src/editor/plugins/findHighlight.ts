import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';

export interface FindOptions {
  /** 区分大小写（默认不区分）。 */
  caseSensitive?: boolean;
  /** 全词匹配：命中两侧不能紧邻 ASCII 字母 / 数字 / 下划线。 */
  wholeWord?: boolean;
  /** 正则表达式模式。 */
  regex?: boolean;
}

export interface FindState {
  query: string;
  current: number;
  options?: FindOptions;
}

export interface FindMatch {
  from: number;
  to: number;
  /** 命中的原文（正则替换时用于展开 $&）。 */
  text?: string;
  /** 正则捕获组（captures[0] 对应 $1）。 */
  captures?: (string | undefined)[];
}

export const findPluginKey = new PluginKey<FindState>('notosFind');

const WORD_CHAR = /[A-Za-z0-9_]/;

/** 校验查询是否可用于查找；正则模式下语法错误返回 false。 */
export function isValidFindQuery(query: string, options: FindOptions = {}): boolean {
  if (!options.regex || !query) return true;
  try {
    new RegExp(query);
    return true;
  } catch {
    return false;
  }
}

interface RawHit {
  start: number;
  end: number;
  text: string;
  captures?: (string | undefined)[];
}

function isWholeWordHit(text: string, start: number, end: number): boolean {
  const first = text[start] ?? '';
  const last = text[end - 1] ?? '';
  const before = start > 0 ? text[start - 1]! : '';
  const after = end < text.length ? text[end]! : '';
  if (first && WORD_CHAR.test(first) && before && WORD_CHAR.test(before)) return false;
  if (last && WORD_CHAR.test(last) && after && WORD_CHAR.test(after)) return false;
  return true;
}

/** 在一段连续文本里查找命中（run 内可能跨越多个带不同标记的文本节点）。 */
function scanText(text: string, query: string, options: FindOptions): RawHit[] {
  const hits: RawHit[] = [];
  if (!query || !text) return hits;
  if (options.regex) {
    let re: RegExp;
    try {
      re = new RegExp(query, options.caseSensitive ? 'g' : 'gi');
    } catch {
      return hits;
    }
    let match: RegExpExecArray | null;
    let guard = 0;
    while ((match = re.exec(text)) !== null) {
      if (match[0].length === 0) {
        // 零宽匹配不产生命中，但必须推进，避免死循环
        re.lastIndex += 1;
        if (re.lastIndex > text.length) break;
        continue;
      }
      if (++guard > 100000) break;
      const end = match.index + match[0].length;
      if (options.wholeWord && !isWholeWordHit(text, match.index, end)) continue;
      hits.push({ start: match.index, end, text: match[0], captures: match.slice(1) });
    }
    return hits;
  }
  const haystack = options.caseSensitive ? text : text.toLowerCase();
  const needle = options.caseSensitive ? query : query.toLowerCase();
  if (!needle) return hits;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    const end = index + needle.length;
    if (!options.wholeWord || isWholeWordHit(text, index, end)) {
      hits.push({ start: index, end, text: text.slice(index, end) });
    }
    index = haystack.indexOf(needle, end);
  }
  return hits;
}

interface Segment {
  /** 段内起始偏移。 */
  runStart: number;
  /** 该文本节点在文档中的起始位置。 */
  docStart: number;
  length: number;
}

function offsetToDoc(segments: Segment[], offset: number, isEnd: boolean): number | null {
  for (const seg of segments) {
    const segEnd = seg.runStart + seg.length;
    if (isEnd) {
      if (offset > seg.runStart && offset <= segEnd) return seg.docStart + (offset - seg.runStart);
    } else if (offset >= seg.runStart && offset < segEnd) {
      return seg.docStart + (offset - seg.runStart);
    }
  }
  return null;
}

/**
 * 在文档中查找 query，返回 ProseMirror 位置区间。
 *
 * - 同一块内可跨行内标记（加粗 / 斜体 / 行内代码等）匹配，但不跨块、不跨图片 / 硬换行等原子节点；
 * - 覆盖代码块内的文本；
 * - 支持区分大小写、全词匹配与正则表达式。
 */
export function findMatches(doc: PMNode, query: string, options: FindOptions = {}): FindMatch[] {
  const out: FindMatch[] = [];
  if (!query) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock && !node.type.spec.code) return true;
    let runText = '';
    const segments: Segment[] = [];
    const flush = () => {
      if (!runText) return;
      for (const hit of scanText(runText, query, options)) {
        const from = offsetToDoc(segments, hit.start, false);
        const to = offsetToDoc(segments, hit.end, true);
        if (from !== null && to !== null && to > from) {
          out.push({ from, to, text: hit.text, captures: hit.captures });
        }
      }
      runText = '';
      segments.length = 0;
    };
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        segments.push({ runStart: runText.length, docStart: pos + 1 + offset, length: child.text.length });
        runText += child.text;
      } else {
        // 行内原子节点（图片、硬换行、wikilink 等）打断连续文本，命中不跨越它们
        flush();
      }
    });
    flush();
    return false;
  });
  return out;
}

/**
 * 展开替换文本：普通模式原样返回；正则模式支持 `$1`…`$9`、`$&`（整个命中）与 `$$`（字面量 $）。
 */
export function expandReplacement(
  replacement: string,
  match: FindMatch,
  options: FindOptions = {},
): string {
  if (!options.regex) return replacement;
  const whole = match.text ?? '';
  const captures = match.captures ?? [];
  return replacement.replace(/\$(\$|&|\d{1,2})/g, (_token, key: string) => {
    if (key === '$') return '$';
    if (key === '&') return whole;
    const index = Number(key) - 1;
    return captures[index] ?? '';
  });
}

/**
 * 替换一处后，下一次「替换」应落在哪一处匹配上。
 *
 * 跳过刚写入的替换文本（replacedAt 起 insertedLength 个字符），避免替换结果里仍包含
 * 查询词时反复替换同一处；后面没有命中时回绕到第一处；没有命中返回 0。
 */
export function nextMatchIndexAfterReplace(
  matches: FindMatch[],
  replacedAt: number,
  insertedLength: number,
): number {
  if (matches.length === 0) return 0;
  const threshold = replacedAt + insertedLength;
  const index = matches.findIndex((m) => m.from >= threshold);
  return index >= 0 ? index : 0;
}

/** 更新查找高亮状态（query 为空表示清空）。 */
export function setFindState(view: EditorView, state: FindState): void {
  view.dispatch(view.state.tr.setMeta(findPluginKey, state));
}

export const FindHighlight = Extension.create({
  name: 'notosFindHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findPluginKey,
        state: {
          init: () => ({ query: '', current: 0 }),
          apply(tr, value) {
            const meta = tr.getMeta(findPluginKey) as FindState | undefined;
            return meta ? meta : value;
          },
        },
        props: {
          decorations(state) {
            const value = findPluginKey.getState(state);
            if (!value || !value.query) return null;
            const matches = findMatches(state.doc, value.query, value.options ?? {});
            if (matches.length === 0) return null;
            return DecorationSet.create(
              state.doc,
              matches.map((m, i) =>
                Decoration.inline(m.from, m.to, {
                  class: i === value.current ? 'notos-find-hit is-current' : 'notos-find-hit',
                }),
              ),
            );
          },
        },
      }),
    ];
  },
});
