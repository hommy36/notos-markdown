import { describe, expect, it } from 'vitest';
import {
  EDGE_THRESHOLD,
  edgePreviewSpan,
  isInsideRect,
  resolveEdgeDrag,
  type EdgeRect,
} from './tableEdges';

const ROWS: EdgeRect[] = [
  { left: 0, top: 0, right: 200, bottom: 30 },
  { left: 0, top: 30, right: 200, bottom: 60 },
  { left: 0, top: 60, right: 200, bottom: 90 },
];

const COLUMNS: EdgeRect[] = [
  { left: 0, top: 0, right: 50, bottom: 90 },
  { left: 50, top: 0, right: 120, bottom: 90 },
  { left: 120, top: 0, right: 200, bottom: 90 },
];

describe('resolveEdgeDrag - 行', () => {
  it('向下拖过当前行下边界 -> 在下方插入', () => {
    const result = resolveEdgeDrag({ x: 200, y: 80 }, ROWS, 'row', 'after', 1);
    expect(result).toEqual({ action: 'insert', index: 2 });
  });

  it('刚好贴住边界不触发', () => {
    const result = resolveEdgeDrag({ x: 200, y: 60 + EDGE_THRESHOLD }, ROWS, 'row', 'after', 1);
    expect(result.action).toBe('none');
  });

  it('向上拖入上一行区域 -> 删除当前行', () => {
    const result = resolveEdgeDrag({ x: 200, y: 20 }, ROWS, 'row', 'after', 1);
    expect(result).toEqual({ action: 'delete', index: 1 });
  });

  it('第一行不允许通过上拖删除（保护表头）', () => {
    const result = resolveEdgeDrag({ x: 200, y: -20 }, ROWS, 'row', 'after', 0);
    expect(result.action).toBe('none');
  });

  it('停在行内不触发', () => {
    const result = resolveEdgeDrag({ x: 200, y: 45 }, ROWS, 'row', 'after', 1);
    expect(result.action).toBe('none');
  });

  it('首边手柄方向相反', () => {
    expect(resolveEdgeDrag({ x: 0, y: -10 }, ROWS, 'row', 'before', 1)).toEqual({
      action: 'insert',
      index: 1,
    });
    expect(resolveEdgeDrag({ x: 0, y: 80 }, ROWS, 'row', 'before', 1)).toEqual({
      action: 'delete',
      index: 1,
    });
  });

  it('下标越界时安全返回 none', () => {
    expect(resolveEdgeDrag({ x: 0, y: 0 }, ROWS, 'row', 'after', 9)).toEqual({
      action: 'none',
      index: 9,
    });
  });
});

describe('resolveEdgeDrag - 列', () => {
  it('向右拖过当前列右边界 -> 在右侧插入', () => {
    expect(resolveEdgeDrag({ x: 160, y: 45 }, COLUMNS, 'column', 'after', 1)).toEqual({
      action: 'insert',
      index: 2,
    });
  });

  it('向左拖入上一列区域 -> 删除当前列', () => {
    expect(resolveEdgeDrag({ x: 40, y: 45 }, COLUMNS, 'column', 'after', 1)).toEqual({
      action: 'delete',
      index: 1,
    });
  });

  it('第一列不允许通过左拖删除', () => {
    expect(resolveEdgeDrag({ x: -10, y: 45 }, COLUMNS, 'column', 'after', 0).action).toBe('none');
  });
});

describe('辅助函数', () => {
  it('预览条沿轴向取矩形跨度', () => {
    expect(edgePreviewSpan(ROWS, 'row', 1)).toEqual({ start: 0, end: 200 });
    expect(edgePreviewSpan(COLUMNS, 'column', 1)).toEqual({ start: 0, end: 90 });
    expect(edgePreviewSpan(ROWS, 'row', 5)).toBeNull();
  });

  it('判断指针是否在矩形内', () => {
    expect(isInsideRect({ x: 10, y: 10 }, ROWS[0]!)).toBe(true);
    expect(isInsideRect({ x: 10, y: 200 }, ROWS[0]!)).toBe(false);
  });
});
