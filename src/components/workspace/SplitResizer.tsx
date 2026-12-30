import { useRef } from 'react';
import { paneMinSize, usePanesStore, type PaneTree } from '../../stores/panesStore';

interface SplitResizerProps {
  splitId: string;
  index: number;
  direction: 'row' | 'column';
}

interface SplitInfo {
  sizes: number[];
  children: PaneTree[];
}

export function SplitResizer({ splitId, index, direction }: SplitResizerProps) {
  const startRef = useRef<{ start: number; sizes: number[]; total: number } | null>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    // 分隔条挂在第一个 .notos-split-child 里，尺寸基准要用外层 .notos-split 容器的宽/高，
    // 否则拖动距离会被第一个子窗格占比放大（例如两等分时拖动一像素移动两像素）
    const childEl = event.currentTarget.parentElement;
    const container = childEl?.parentElement;
    if (!childEl || !container) return;
    const rect = container.getBoundingClientRect();
    const splitNode = findSplit(usePanesStore.getState().root, splitId);
    if (!splitNode) return;
    // 子项 flexGrow 按扣除窗格间距后的内容尺寸分配，百分比换算要扣掉 gap，最小尺寸才准确
    const gap = parseFloat(getComputedStyle(container).rowGap || getComputedStyle(container).gap || '0') || 0;
    const rawTotal = direction === 'row' ? rect.width : rect.height;
    const gaps = gap * Math.max(splitNode.children.length - 1, 0);
    const total = rawTotal - gaps;
    const nodeA = splitNode.children[index];
    const nodeB = splitNode.children[index + 1];
    const a = splitNode.sizes[index];
    const b = splitNode.sizes[index + 1];
    if (!nodeA || !nodeB || a === undefined || b === undefined || total <= 0) return;
    startRef.current = {
      start: direction === 'row' ? event.clientX : event.clientY,
      sizes: [...splitNode.sizes],
      total,
    };
    const move = (moveEvent: PointerEvent) => {
      const state = startRef.current;
      if (!state) return;
      const delta = direction === 'row' ? moveEvent.clientX : moveEvent.clientY;
      const deltaPercent = ((delta - state.start) / state.total) * 100;
      const next = [...state.sizes];
      const curA = next[index];
      const curB = next[index + 1];
      if (curA === undefined || curB === undefined) return;
      const pair = curA + curB;
      // 最小尺寸按窗格类型换算成百分比（AI 窗格与文档窗格下限不同）
      let minA = (paneMinSize(nodeA, direction) / state.total) * 100;
      let minB = (paneMinSize(nodeB, direction) / state.total) * 100;
      if (minA + minB > pair) {
        // 容器过小，按两窗格当前总占比等比收紧，避免互相挤到 0
        const scale = pair / (minA + minB);
        minA *= scale;
        minB *= scale;
      }
      const nextA = Math.max(minA, Math.min(pair - minB, curA + deltaPercent));
      next[index] = nextA;
      next[index + 1] = pair - nextA;
      usePanesStore.getState().setSizes(splitId, next);
    };
    const up = () => {
      startRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      className={`notos-resizer is-${direction}`}
      onPointerDown={onPointerDown}
      role="separator"
      aria-orientation={direction === 'row' ? 'vertical' : 'horizontal'}
    />
  );
}

function findSplit(node: PaneTree, splitId: string): SplitInfo | null {
  if (node.kind !== 'split') return null;
  if (node.id === splitId) return { sizes: node.sizes ?? [], children: node.children };
  for (const child of node.children) {
    const hit = findSplit(child, splitId);
    if (hit) return hit;
  }
  return null;
}
