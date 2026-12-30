/** 大纲高亮判定的阈值：标题顶部越过容器顶部这么多像素后视为当前章节。 */
export const OUTLINE_ACTIVE_OFFSET = 120;

export interface OutlineTop {
  id: string;
  /** 标题顶部相对滚动容器顶部的偏移（px）。 */
  top: number;
}

/**
 * 从各标题相对容器顶部的偏移里挑出「当前章节」：
 * - 取顶部已经越过阈值线、且离阈值线最近的最后一个标题；还没有标题越过阈值线时返回 null；
 * - atBottom 为 true（已滚到文档末尾）时返回最后一个标题，避免末尾章节因无法滚到顶部而永远不高亮。
 */
export function pickActiveOutlineId(
  items: readonly OutlineTop[],
  offset: number = OUTLINE_ACTIVE_OFFSET,
  atBottom = false,
): string | null {
  if (items.length === 0) return null;
  if (atBottom) return items[items.length - 1]!.id;
  let active: string | null = null;
  let best = -Infinity;
  for (const item of items) {
    if (item.top <= offset && item.top >= best) {
      best = item.top;
      active = item.id;
    }
  }
  return active;
}
