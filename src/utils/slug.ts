/**
 * GitHub 风格标题 slug。
 *
 * 规则：小写、去标点、空白转 `-`、保留 CJK；
 * 同一文档内重复标题依次追加 `-1` / `-2`（与 GitHub 的锚点一致）。
 */

/** ASCII 标点（保留 `-` 与 `_`）。 */
const ASCII_PUNCT = /[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g;

/** 常见中日韩标点。 */
const CJK_PUNCT = /[、。，．・：；！？「」『』（）〔〕【】《》〈〉“”‘’…—～·]/g;

/** 把标题文本转成基础 slug（不处理重名）。 */
export function slugify(text: string): string {
  if (!text) return '';
  const normalized = text
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(ASCII_PUNCT, '')
    .replace(CJK_PUNCT, '')
    .replace(/\s+/g, '-');
  return normalized.replace(/-{2,}/g, '-').replace(/^-+/, '').replace(/-+$/, '');
}

/** 空 slug 的兜底名（例如标题只有标点时）。 */
export const FALLBACK_SLUG = 'section';

/**
 * 给一组标题计算唯一 slug（按文档顺序）。
 * 重复标题依次得到 `slug`、`slug-1`、`slug-2`…
 */
export function dedupeSlugs(baseSlugs: string[]): string[] {
  const used = new Set<string>();
  const nextIndex = new Map<string, number>();
  const out: string[] = [];

  for (const raw of baseSlugs) {
    const base = raw === '' ? FALLBACK_SLUG : raw;
    if (!used.has(base)) {
      used.add(base);
      nextIndex.set(base, 1);
      out.push(base);
      continue;
    }
    let index = nextIndex.get(base) ?? 1;
    let candidate = `${base}-${index}`;
    while (used.has(candidate)) {
      index += 1;
      candidate = `${base}-${index}`;
    }
    used.add(candidate);
    nextIndex.set(base, index + 1);
    out.push(candidate);
  }

  return out;
}

/** 直接给标题文本列表算出唯一 slug 列表。 */
export function headingSlugs(texts: string[]): string[] {
  return dedupeSlugs(texts.map(slugify));
}
