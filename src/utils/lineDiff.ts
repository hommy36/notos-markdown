/**
 * 行级 diff（LCS）。
 *
 * 用于冲突提示条里的「对比差异」面板：把磁盘上的文本与本地文本逐行比较，
 * 输出 equal / add / remove 序列。不引入任何第三方 diff 依赖。
 */

export type DiffLineType = 'equal' | 'add' | 'remove';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  /** 旧文本中的行号（1 起）；新增行为 undefined。 */
  oldLine?: number;
  /** 新文本中的行号（1 起）；删除行为 undefined。 */
  newLine?: number;
}

/**
 * 单侧超过该行数时退化为「整段替换」：
 * LCS 表是 O(n·m)，4000 行时已经接近 16M 个格子，再大就会明显卡顿。
 */
export const MAX_LCS_LINES = 4000;

/** 按行切分（兼容 CRLF），末尾换行不产生额外的空行。 */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 整段替换：旧文本全部删除，新文本全部新增。 */
function wholeReplace(oldLines: string[], newLines: string[]): DiffLine[] {
  const out: DiffLine[] = [];
  oldLines.forEach((text, index) => out.push({ type: 'remove', text, oldLine: index + 1 }));
  newLines.forEach((text, index) => out.push({ type: 'add', text, newLine: index + 1 }));
  return out;
}

/**
 * LCS 长度表：dp[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度。
 * LCS 长度不会超过 min(a.length, b.length)（已限制在 4000 以内），用 Uint16Array 省内存。
 */
function lcsTable(a: string[], b: string[]): Uint16Array {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  return dp;
}

/**
 * 计算两段文本的行级差异。
 *
 * 先裁掉公共前后缀（绝大多数实际 diff 都因此变得很小），再对中间部分跑 LCS。
 * 替换行按「先删除、后新增」输出，便于面板里按 hunk 阅读。
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  if (a.length > MAX_LCS_LINES || b.length > MAX_LCS_LINES) {
    return wholeReplace(a, b);
  }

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

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    out.push({ type: 'equal', text: a[i]!, oldLine: i + 1, newLine: i + 1 });
  }

  if (aMid.length === 0) {
    bMid.forEach((text, k) => out.push({ type: 'add', text, newLine: prefix + k + 1 }));
  } else if (bMid.length === 0) {
    aMid.forEach((text, k) => out.push({ type: 'remove', text, oldLine: prefix + k + 1 }));
  } else {
    const n = aMid.length;
    const m = bMid.length;
    const width = m + 1;
    const dp = lcsTable(aMid, bMid);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        out.push({ type: 'equal', text: aMid[i]!, oldLine: prefix + i + 1, newLine: prefix + j + 1 });
        i += 1;
        j += 1;
        continue;
      }
      if (dp[(i + 1) * width + j]! >= dp[i * width + j + 1]!) {
        out.push({ type: 'remove', text: aMid[i]!, oldLine: prefix + i + 1 });
        i += 1;
      } else {
        out.push({ type: 'add', text: bMid[j]!, newLine: prefix + j + 1 });
        j += 1;
      }
    }
    while (i < n) {
      out.push({ type: 'remove', text: aMid[i]!, oldLine: prefix + i + 1 });
      i += 1;
    }
    while (j < m) {
      out.push({ type: 'add', text: bMid[j]!, newLine: prefix + j + 1 });
      j += 1;
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIndex = a.length - suffix + k;
    const newIndex = b.length - suffix + k;
    out.push({
      type: 'equal',
      text: a[oldIndex]!,
      oldLine: oldIndex + 1,
      newLine: newIndex + 1,
    });
  }

  return out;
}

/** 差异统计：面板头部用「+n −m」提示。 */
export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'remove') removed += 1;
  }
  return { added, removed };
}
