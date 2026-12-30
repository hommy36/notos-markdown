/** 标签循环切换：返回 step 方向上的下一个标签 id；只有一个或没有标签时返回 null。 */
export function nextTabId(
  tabIds: readonly string[],
  activeId: string | null,
  step: 1 | -1,
): string | null {
  if (tabIds.length < 2) return null;
  const current = activeId ? tabIds.indexOf(activeId) : -1;
  if (current < 0) return step > 0 ? (tabIds[0] ?? null) : (tabIds[tabIds.length - 1] ?? null);
  return tabIds[(current + step + tabIds.length) % tabIds.length] ?? null;
}

export type TabCloseScope = 'others' | 'right' | 'left';

/** 按右键点击的标签计算批量关闭目标（不包含锚点标签自身）。 */
export function tabCloseTargets(
  tabIds: readonly string[],
  anchorId: string,
  scope: TabCloseScope,
): string[] {
  const index = tabIds.indexOf(anchorId);
  if (index < 0) return [];
  if (scope === 'others') return tabIds.filter((id) => id !== anchorId);
  if (scope === 'right') return tabIds.slice(index + 1);
  return tabIds.slice(0, index);
}
