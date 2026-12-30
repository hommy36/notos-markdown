import type { Node as PMNode } from '@tiptap/pm/model';
import type { Selection } from '@tiptap/pm/state';

export interface ActiveBlock {
  /** 顶层块在文档中的起始位置。 */
  pos: number;
  /** 顶层块在文档中的序号（0 基）。 */
  index: number;
}

/**
 * 选区所在的顶层块（文档直接子节点）。
 * 段落 / 表格单元格里的光标会归到所在的最外层块；选中顶层原子块时就是该块本身。
 */
export function activeTopBlock(doc: PMNode, selection: Selection): ActiveBlock {
  const $from = selection.$from;
  const raw = $from.depth >= 1 ? $from.before(1) : selection.from;
  const pos = Math.min(Math.max(raw, 0), doc.content.size);
  const index = doc.childCount === 0 ? -1 : Math.min(doc.childCount - 1, doc.resolve(pos).index(0));
  return { pos, index };
}

export interface BlockRange {
  from: number;
  to: number;
}

/** 专注模式会继续向下按同层子块细分的容器类型：列表、引用、callout。 */
const FOCUS_CONTAINERS = new Set(['bulletList', 'orderedList', 'taskList', 'blockquote', 'callout']);

/** 列表项容器：当前列表项整体保持清晰，只继续进入其中的嵌套列表 / 引用。 */
const LIST_ITEMS = new Set(['listItem', 'taskItem']);

interface ChildEntry {
  node: PMNode;
  pos: number;
}

function childEntries(node: PMNode, nodePos: number): ChildEntry[] {
  const out: ChildEntry[] = [];
  // doc 没有包裹节点，内容从位置 0 开始；其它容器内容从节点位置 +1 开始
  let pos = node.type.name === 'doc' ? 0 : nodePos + 1;
  node.forEach((child) => {
    out.push({ node: child, pos });
    pos += child.nodeSize;
  });
  return out;
}

function contains(entry: ChildEntry, from: number, to: number): boolean {
  return from >= entry.pos && to <= entry.pos + entry.node.nodeSize;
}

/**
 * 专注模式需要淡化的范围：
 * - 顶层块粒度：除光标所在顶层块外的所有顶层块；
 * - 列表 / 引用 / callout 内继续按同层子块细化：当前列表项之外的其它项、引用内的其它段落淡化；
 * - 当前列表项整体保持清晰，嵌套列表 / 引用再按同层子块细化；
 * - 表格保持整表聚焦，不再向下细分。
 * 选区无法落到单个子块（跨块选区）或文档为空时返回空数组。返回值按 from 升序排列。
 */
export function focusDimRanges(doc: PMNode, selection: Selection): BlockRange[] {
  const out: BlockRange[] = [];
  walkContainer(doc, -1, selection.from, selection.to, out);
  out.sort((a, b) => a.from - b.from);
  return out;
}

function walkContainer(
  container: PMNode,
  containerPos: number,
  selFrom: number,
  selTo: number,
  out: BlockRange[],
): void {
  const children = childEntries(container, containerPos);
  if (children.length === 0) return;
  const activeIndex = children.findIndex((entry) => contains(entry, selFrom, selTo));
  if (activeIndex < 0) return;
  children.forEach((entry, index) => {
    if (index !== activeIndex) out.push({ from: entry.pos, to: entry.pos + entry.node.nodeSize });
  });
  descend(children[activeIndex]!, selFrom, selTo, out);
}

function descend(entry: ChildEntry, selFrom: number, selTo: number, out: BlockRange[]): void {
  const name = entry.node.type.name;
  if (FOCUS_CONTAINERS.has(name)) {
    walkContainer(entry.node, entry.pos, selFrom, selTo, out);
    return;
  }
  if (!LIST_ITEMS.has(name)) return;
  // 当前列表项自身保持清晰，只沿着选区所在子节点进入嵌套容器
  for (const child of childEntries(entry.node, entry.pos)) {
    if (!contains(child, selFrom, selTo)) continue;
    if (FOCUS_CONTAINERS.has(child.node.type.name)) {
      walkContainer(child.node, child.pos, selFrom, selTo, out);
    }
    break;
  }
}

/**
 * 打字机模式下把光标行滚到视口垂直居中所需的滚动增量。
 * caret / viewport 使用同一坐标系（如 getBoundingClientRect / coordsAtPos）；返回值 > 0 表示向下滚。
 */
export function typewriterScrollDelta(
  caret: { top: number; bottom: number },
  viewportTop: number,
  viewportHeight: number,
): number {
  const viewportCenter = viewportTop + viewportHeight / 2;
  const caretCenter = (caret.top + caret.bottom) / 2;
  return caretCenter - viewportCenter;
}
