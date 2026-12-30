/**
 * 行内文本差异（词 / CJK 字符粒度）。
 * 用于行内 AI 改写的 Diff 浮层：把原文与改写结果拆成 equal / remove / add 片段。
 * 不引入第三方 diff 依赖。
 */

export type TextDiffType = 'equal' | 'remove' | 'add';

export interface TextDiffSegment {
  type: TextDiffType;
  text: string;
}

const TOKEN_RE =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]|[A-Za-z0-9_]+|\s+|[^\s]/g;

const MAX_LCS_CELLS = 200_000;

export function tokenizeForDiff(text: string): string[] {
  if (!text) return [];
  return text.match(TOKEN_RE) ?? [];
}

function pushSegment(out: TextDiffSegment[], type: TextDiffType, text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    out.push({ type, text });
  }
}

function coarseDiff(a: string[], b: string[]): TextDiffSegment[] {
  let prefix = 0;
  const maxPrefix = Math.min(a.length, b.length);
  while (prefix < maxPrefix && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < Math.min(a.length, b.length) - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const out: TextDiffSegment[] = [];
  pushSegment(out, 'equal', a.slice(0, prefix).join(''));
  pushSegment(out, 'remove', a.slice(prefix, a.length - suffix).join(''));
  pushSegment(out, 'add', b.slice(prefix, b.length - suffix).join(''));
  pushSegment(out, 'equal', a.slice(a.length - suffix).join(''));
  return out;
}

/** 计算两段文本的词级差异；合并相邻同类片段。 */
export function diffText(oldText: string, newText: string): TextDiffSegment[] {
  if (oldText === newText) return oldText ? [{ type: 'equal', text: oldText }] : [];
  const a = tokenizeForDiff(oldText);
  const b = tokenizeForDiff(newText);
  if (a.length === 0) return b.length ? [{ type: 'add', text: newText }] : [];
  if (b.length === 0) return a.length ? [{ type: 'remove', text: oldText }] : [];
  if (a.length * b.length > MAX_LCS_CELLS) return coarseDiff(a, b);

  let prefix = 0;
  const maxPrefix = Math.min(a.length, b.length);
  while (prefix < maxPrefix && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < Math.min(a.length, b.length) - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const out: TextDiffSegment[] = [];
  pushSegment(out, 'equal', a.slice(0, prefix).join(''));

  const n = aMid.length;
  const m = bMid.length;
  if (n === 0) {
    pushSegment(out, 'add', bMid.join(''));
  } else if (m === 0) {
    pushSegment(out, 'remove', aMid.join(''));
  } else {
    const width = m + 1;
    const dp = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] =
          aMid[i] === bMid[j]
            ? dp[(i + 1) * width + j + 1] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        pushSegment(out, 'equal', aMid[i]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        pushSegment(out, 'remove', aMid[i]);
        i += 1;
      } else {
        pushSegment(out, 'add', bMid[j]);
        j += 1;
      }
    }
    while (i < n) {
      pushSegment(out, 'remove', aMid[i]);
      i += 1;
    }
    while (j < m) {
      pushSegment(out, 'add', bMid[j]);
      j += 1;
    }
  }

  pushSegment(out, 'equal', a.slice(a.length - suffix).join(''));
  return out;
}

export function textDiffStats(segments: TextDiffSegment[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const seg of segments) {
    if (seg.type === 'add') added += seg.text.length;
    else if (seg.type === 'remove') removed += seg.text.length;
  }
  return { added, removed };
}
