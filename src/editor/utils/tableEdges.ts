/**
 * 表格边缘手柄的纯几何判定（不依赖 DOM / ProseMirror，便于单测）。
 *
 * 手柄贴在每行右缘（row）与每列下缘（column）。
 * 拖动方向：
 * - 沿"延伸"方向拖过当前行/列的边界 -> 插入一行/列；
 * - 反向拖回上一行/列的区域 -> 删除当前行/列。
 */

export type EdgeAxis = 'row' | 'column';

/** 手柄所在的边：`after` 为尾边（行下缘 / 列右缘），`before` 为首边。 */
export type EdgeDirection = 'after' | 'before';

export interface EdgeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface EdgePoint {
  x: number;
  y: number;
}

export type EdgeAction = 'insert' | 'delete' | 'none';

export interface EdgeDragResult {
  action: EdgeAction;
  /**
   * insert：插入位置下标（0..n，表示插到第 index 个元素之前）；
   * delete：要删除的元素下标；none：保持原下标。
   */
  index: number;
}

/** 拖动阈值：小于该距离视为抖动，不触发结构变更。 */
export const EDGE_THRESHOLD = 4;

function axisStart(rect: EdgeRect, axis: EdgeAxis): number {
  return axis === 'row' ? rect.top : rect.left;
}

function axisEnd(rect: EdgeRect, axis: EdgeAxis): number {
  return axis === 'row' ? rect.bottom : rect.right;
}

function axisValue(point: EdgePoint, axis: EdgeAxis): number {
  return axis === 'row' ? point.y : point.x;
}

/**
 * 根据指针位置判定拖动结果。
 *
 * @param point 指针位置（屏幕坐标）
 * @param rects 每一行 / 每一列沿轴向的包围盒，顺序即文档顺序
 * @param axis 轴向
 * @param direction 手柄所在边（首边 / 尾边）
 * @param index 被拖动手柄对应的行 / 列下标
 * @param threshold 触发阈值
 */
export function resolveEdgeDrag(
  point: EdgePoint,
  rects: EdgeRect[],
  axis: EdgeAxis,
  direction: EdgeDirection,
  index: number,
  threshold = EDGE_THRESHOLD,
): EdgeDragResult {
  const rect = rects[index];
  if (!rect) return { action: 'none', index };

  const along = axisValue(point, axis);
  const start = axisStart(rect, axis);
  const end = axisEnd(rect, axis);

  // 尾边手柄：越过下边界是"新增"，缩回本行上方是"删除"；首边手柄相反。
  const growDelta = direction === 'after' ? along - end : start - along;
  const shrinkDelta = direction === 'after' ? start - along : along - end;

  if (growDelta > threshold) {
    return { action: 'insert', index: direction === 'after' ? index + 1 : index };
  }

  // 没有上一行 / 上一列时不存在"拖入上一区域"，避免误删表头或首列。
  if (index > 0 && shrinkDelta > threshold) {
    return { action: 'delete', index };
  }

  return { action: 'none', index };
}

/** 拖动预览条的位置（沿轴向的起止坐标）。 */
export function edgePreviewSpan(
  rects: EdgeRect[],
  axis: EdgeAxis,
  index: number,
): { start: number; end: number } | null {
  const rect = rects[index];
  if (!rect) return null;
  if (axis === 'row') return { start: rect.left, end: rect.right };
  return { start: rect.top, end: rect.bottom };
}

/** 指针是否落在某个矩形内。 */
export function isInsideRect(point: EdgePoint, rect: EdgeRect): boolean {
  return (
    point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
  );
}
