export const HANDLE_HEIGHT = 20;
export const HANDLE_VIEW_PADDING = 8;

export interface ComputeHandleTopInput {
  blockTop: number;
  blockBottom: number;
  topOffset: number;
  viewTop: number;
  viewBottom: number;
  clientY: number;
}

/** 计算块手柄在当前视口内的安全纵向范围。 */
export function handleViewBounds(viewTop: number, viewBottom: number): {
  minViewTop: number;
  maxViewTop: number;
} {
  const minViewTop = viewTop + HANDLE_VIEW_PADDING;
  const maxViewTop = Math.max(minViewTop, viewBottom - HANDLE_HEIGHT - HANDLE_VIEW_PADDING);
  return { minViewTop, maxViewTop };
}

/**
 * 计算左侧块手柄（`+` / `⋮⋮`）的最终 `top`（视口坐标）：
 * - 普通块顶部仍在视口安全区内时，返回自然位置 `blockTop + topOffset`（零抖动）；
 * - 超长块顶部已滚出视口上方或自然位置低于视口下缘时，贴近当前鼠标纵向位置 `clientY`，
 *   并先夹紧到块自身范围内，再夹紧到编辑器视口安全区内，确保手柄始终在屏幕内可点击。
 */
export function computeHandleTop(input: ComputeHandleTopInput): number {
  const { blockTop, blockBottom, topOffset, viewTop, viewBottom, clientY } = input;
  const naturalTop = blockTop + topOffset;
  const { minViewTop, maxViewTop } = handleViewBounds(viewTop, viewBottom);

  if (naturalTop >= minViewTop && naturalTop <= maxViewTop) {
    return Math.round(naturalTop);
  }

  const minBlockTop = naturalTop;
  const maxBlockTop = Math.max(minBlockTop, blockBottom - HANDLE_HEIGHT - 4);
  const desired = clientY - HANDLE_HEIGHT / 2;
  const clampedToBlock = Math.min(maxBlockTop, Math.max(minBlockTop, desired));
  const clampedToView = Math.min(maxViewTop, Math.max(minViewTop, clampedToBlock));
  return Math.round(clampedToView);
}
