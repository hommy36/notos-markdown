import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

/** 移动方向：-1 上移，1 下移。 */
export type BlockMoveDirection = -1 | 1;

interface TopLevelBlock {
  index: number;
  start: number;
  end: number;
  node: PMNode;
}

/** 找到包含给定文档位置的顶层块（doc 的直接子节点）。 */
function topLevelBlockAt(doc: PMNode, pos: number): TopLevelBlock | null {
  if (doc.childCount === 0 || pos < 0 || pos > doc.content.size) return null;
  let offset = 0;
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index);
    const end = offset + node.nodeSize;
    if (pos >= offset && pos < end) return { index, start: offset, end, node };
    offset = end;
  }
  // pos === doc.content.size：落在最后一个块的末尾边界上
  if (pos === doc.content.size) {
    const index = doc.childCount - 1;
    const node = doc.child(index);
    return { index, start: doc.content.size - node.nodeSize, end: doc.content.size, node };
  }
  return null;
}

type SelectionInfo = { kind: 'node' } | { kind: 'text'; from: number; to: number };

function swapTopLevel(
  state: EditorState,
  block: TopLevelBlock,
  direction: BlockMoveDirection,
  selection: SelectionInfo | null,
): Transaction | null {
  const doc = state.doc;
  const neighborIndex = block.index + direction;
  if (neighborIndex < 0 || neighborIndex >= doc.childCount) return null;
  const neighbor = doc.child(neighborIndex);
  const rangeStart = direction < 0 ? block.start - neighbor.nodeSize : block.start;
  const rangeEnd = direction < 0 ? block.end : block.end + neighbor.nodeSize;
  const nodes = direction < 0 ? [block.node, neighbor] : [neighbor, block.node];
  // 单事务完成交换：选区随块一起平移，Ctrl+Z 一步还原
  const tr = state.tr.replaceWith(rangeStart, rangeEnd, nodes);
  const delta = direction < 0 ? -neighbor.nodeSize : neighbor.nodeSize;
  const newStart = block.start + delta;
  if (selection?.kind === 'node') {
    tr.setSelection(NodeSelection.create(tr.doc, newStart));
  } else if (selection?.kind === 'text') {
    const from = selection.from + delta;
    const to = selection.to + delta;
    try {
      tr.setSelection(TextSelection.create(tr.doc, from, to));
    } catch {
      tr.setSelection(
        TextSelection.near(tr.doc.resolve(Math.min(Math.max(from, 1), tr.doc.content.size))),
      );
    }
  }
  return tr;
}

/**
 * 根据当前选区生成「上移 / 下移顶层块」事务。
 *
 * - 顶层块内部的光标 / 选文：整块与相邻块交换，选区随块平移；
 * - 顶层原子节点的 NodeSelection：交换后仍保持节点选中；
 * - 跨多个顶层块的选区、位于首/尾无法移动时返回 null。
 */
export function buildMoveBlockTransaction(
  state: EditorState,
  direction: BlockMoveDirection,
): Transaction | null {
  const selection = state.selection;
  if (selection instanceof NodeSelection) {
    if (selection.$from.depth !== 0) return null;
    const block = topLevelBlockAt(state.doc, selection.from);
    if (!block || block.start !== selection.from || block.end !== selection.to) return null;
    return swapTopLevel(state, block, direction, { kind: 'node' });
  }
  if (!(selection instanceof TextSelection)) return null;
  const block = topLevelBlockAt(state.doc, selection.from);
  if (!block) return null;
  // 跨顶层块的选区不移动，避免语义含糊
  if (selection.to >= block.end) return null;
  return swapTopLevel(state, block, direction, { kind: 'text', from: selection.from, to: selection.to });
}

/** 根据顶层块起始偏移生成移动事务（块手柄菜单用）；无法移动时返回 null。 */
export function buildMoveBlockAtOffset(
  state: EditorState,
  offset: number,
  direction: BlockMoveDirection,
): Transaction | null {
  const block = topLevelBlockAt(state.doc, offset);
  if (!block || block.start !== offset) return null;
  return swapTopLevel(state, block, direction, null);
}

/** 顶层子节点起止偏移映射（供章节区间计算使用）。 */
function topLevelChildOffsets(doc: PMNode): number[] {
  const offsets: number[] = [];
  let cursor = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    offsets.push(cursor);
    cursor += doc.child(i).nodeSize;
  }
  offsets.push(cursor);
  return offsets;
}

/**
 * 计算以指定顶层标题开始的章节子树半开区间 `[startIndex, endIndex)`。
 * 章节包含该标题本身，以及其后直到下一个同级或更高级标题（或文档末尾）之前的全部顶层节点。
 */
export function findSectionRange(
  doc: PMNode,
  headingChildIndex: number,
): { startIndex: number; endIndex: number } | null {
  if (headingChildIndex < 0 || headingChildIndex >= doc.childCount) return null;
  const node = doc.child(headingChildIndex);
  if (node.type.name !== 'heading') return null;
  const level = Number(node.attrs.level ?? 1);
  let endIndex = headingChildIndex + 1;
  while (endIndex < doc.childCount) {
    const next = doc.child(endIndex);
    if (next.type.name === 'heading' && Number(next.attrs.level ?? 1) <= level) {
      break;
    }
    endIndex += 1;
  }
  return { startIndex: headingChildIndex, endIndex };
}

/**
 * 生成「将源章节整棵子树拖拽到目标章节之前/之后」的单步可撤销事务。
 * - 「之后」会落到目标章节整棵子树之后，不会拆散目标章节的正文；
 * - 若目标位于源章节自身或其子章节内部，或移动后顺序无变化，返回 null。
 */
export function buildMoveSectionTransaction(
  state: EditorState,
  fromHeadingPos: number,
  targetHeadingPos: number,
  place: 'before' | 'after',
): Transaction | null {
  const fromBlock = topLevelBlockAt(state.doc, fromHeadingPos);
  const targetBlock = topLevelBlockAt(state.doc, targetHeadingPos);
  if (!fromBlock || !targetBlock) return null;
  const fromRange = findSectionRange(state.doc, fromBlock.index);
  const targetRange = findSectionRange(state.doc, targetBlock.index);
  if (!fromRange || !targetRange) return null;
  // 不能拖到自身或自身子章节内
  if (targetRange.startIndex >= fromRange.startIndex && targetRange.startIndex < fromRange.endIndex) {
    return null;
  }
  const insertIndex = place === 'before' ? targetRange.startIndex : targetRange.endIndex;
  if (insertIndex === fromRange.startIndex || insertIndex === fromRange.endIndex) {
    return null;
  }
  const offsets = topLevelChildOffsets(state.doc);
  const fromStart = offsets[fromRange.startIndex]!;
  const fromEnd = offsets[fromRange.endIndex]!;
  const insertPos = offsets[insertIndex]!;
  const slice = state.doc.slice(fromStart, fromEnd);
  const tr = state.tr.delete(fromStart, fromEnd);
  const mappedInsert = tr.mapping.map(insertPos);
  tr.insert(mappedInsert, slice.content);
  const cursorPos = Math.min(mappedInsert + 1, tr.doc.content.size);
  try {
    tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
  } catch {
    /* 光标定位失败不影响移动本身 */
  }
  return tr;
}
