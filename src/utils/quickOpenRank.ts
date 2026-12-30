/**
 * 快速跳转（Ctrl+P）的候选排序。
 *
 * 排序规则：标题命中优先于路径命中；完全匹配 > 前缀 > 子串 > 模糊子序列。
 * 纯函数，方便单测。
 */

export interface QuickOpenCandidate {
  title: string;
  rel_path: string;
}

/** 标题权重高于路径，保证标题命中排在路径命中前面。 */
const TITLE_WEIGHT = 1000;
const PATH_WEIGHT = 300;

const SCORE_EXACT = 600;
const SCORE_PREFIX = 450;
const SCORE_SUBSTRING = 300;
const SCORE_FUZZY = 120;

/**
 * 子序列匹配得分：连续命中给高分，间隔越远扣分越多。不匹配返回 0。
 */
export function fuzzyScore(haystack: string, needle: string): number {
  if (!needle) return 0;
  const hay = haystack.toLowerCase();
  const pin = needle.toLowerCase();
  let hayIndex = 0;
  let score = 0;
  let streak = 0;
  let previous = -2;
  for (const ch of pin) {
    const found = hay.indexOf(ch, hayIndex);
    if (found < 0) return 0;
    streak = found === previous + 1 ? streak + 1 : 0;
    score += 6 + streak * 4;
    previous = found;
    hayIndex = found + 1;
  }
  return score;
}

const WORD_BOUNDARY = /[\s/_-]/;

function fieldScore(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  const hay = haystack.toLowerCase();
  const pin = needle.toLowerCase();
  if (hay === pin) return SCORE_EXACT;
  if (hay.startsWith(pin)) return SCORE_PREFIX;
  const at = hay.indexOf(pin);
  if (at >= 0) {
    // 词语开头命中（空白 / 斜杠 / 下划线之后）比任意位置更相关
    const before = hay[at - 1];
    return SCORE_SUBSTRING - (before && WORD_BOUNDARY.test(before) ? 0 : 40);
  }
  const fuzzy = fuzzyScore(hay, pin);
  return fuzzy > 0 ? SCORE_FUZZY + fuzzy : 0;
}

/** 单个候选的相关度；0 表示不匹配。 */
export function scoreQuickOpenCandidate(candidate: QuickOpenCandidate, query: string): number {
  const q = query.trim();
  if (!q) return 1;
  const title = fieldScore(candidate.title, q);
  const path = fieldScore(candidate.rel_path, q);
  // 路径命中权重更低，保证同等质量下标题命中靠前
  return Math.max(title * TITLE_WEIGHT, path * PATH_WEIGHT);
}

/**
 * 过滤并排序候选：返回匹配项（稳定排序，同分保持原有顺序）。
 * limit 只截断结果，不影响排序。
 */
export function rankQuickOpen<T extends QuickOpenCandidate>(
  candidates: readonly T[],
  query: string,
  limit = 50,
): T[] {
  const q = query.trim();
  if (!q) return candidates.slice(0, limit);
  const scored: { item: T; score: number; index: number }[] = [];
  candidates.forEach((item, index) => {
    const score = scoreQuickOpenCandidate(item, q);
    if (score > 0) scored.push({ item, score, index });
  });
  scored.sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score));
  return scored.slice(0, limit).map((entry) => entry.item);
}
