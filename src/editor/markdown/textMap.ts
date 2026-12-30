import type { TextAnchor } from './types';

type Axis = 'pmPos' | 'textOffset';

function sortAnchors(anchors: TextAnchor[]): TextAnchor[] {
  return [...anchors].sort((a, b) => a.pmPos - b.pmPos || a.textOffset - b.textOffset);
}

function locate(sorted: TextAnchor[], value: number, axis: Axis) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return { lo: sorted[0], hi: null };

  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid][axis] < value) lo = mid + 1;
    else hi = mid;
  }

  if (lo === 0) return { lo: sorted[0], hi: sorted[1] };
  if (lo >= sorted.length) {
    return { lo: sorted[sorted.length - 2], hi: sorted[sorted.length - 1] };
  }
  return { lo: sorted[lo - 1], hi: sorted[lo] };
}

function interpolate(anchors: TextAnchor[], value: number, axis: Axis): number | null {
  const sorted = sortAnchors(anchors);
  const found = locate(sorted, value, axis);
  if (!found) return null;
  const other: Axis = axis === 'pmPos' ? 'textOffset' : 'pmPos';
  const { lo, hi } = found;
  if (!hi) return lo[other];
  const span = hi[other] - lo[other];
  if (span === 0) return lo[other];
  const denom = hi[axis] - lo[axis];
  if (denom === 0) return lo[other];
  const ratio = (value - lo[axis]) / denom;
  return lo[other] + ratio * span;
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * ProseMirror 位置 -> 最终文本偏移。取最近的 anchor 做块内线性插值，结果夹紧到 [0, textLength]。
 */
export function pmPosToTextOffset(
  anchors: TextAnchor[],
  pmPos: number,
  textLength: number,
): number {
  if (anchors.length === 0) return clamp(pmPos, 0, Math.max(0, textLength));
  const offset = interpolate(anchors, pmPos, 'pmPos');
  if (offset === null) return clamp(pmPos, 0, Math.max(0, textLength));
  return clamp(Math.round(offset), 0, Math.max(0, textLength));
}

/**
 * 最终文本偏移 -> ProseMirror 位置。取最近的 anchor 做块内线性插值，结果夹紧到 [0, docSize]。
 */
export function textOffsetToPmPos(
  anchors: TextAnchor[],
  textOffset: number,
  docSize: number,
): number {
  if (anchors.length === 0) return clamp(textOffset, 0, Math.max(0, docSize));
  const pos = interpolate(anchors, textOffset, 'textOffset');
  if (pos === null) return clamp(textOffset, 0, Math.max(0, docSize));
  return clamp(Math.round(pos), 0, Math.max(0, docSize));
}
