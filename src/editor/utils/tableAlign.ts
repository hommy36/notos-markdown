import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';

export type TableAlignValue = 'left' | 'center' | 'right' | null;

export interface TableColumnInfo {
  /** 表格节点在文档中的位置 */
  tablePos: number;
  /** 0 起始的列下标（跨列单元格按起始列计） */
  column: number;
  /** 当前对齐（取表头行对应单元格的 align，与 Markdown 分隔行保持一致） */
  align: TableAlignValue;
}

export function normalizeTableAlign(value: unknown): TableAlignValue {
  return value === 'left' || value === 'center' || value === 'right' ? value : null;
}

function cellSpan(cell: PMNode): number {
  const span = Number(cell.attrs.colspan ?? 1);
  return Number.isFinite(span) && span > 0 ? span : 1;
}

/** 找到离 pos 最近的 table 祖先，返回深度、位置与节点。 */
function findTableNode(
  doc: PMNode,
  pos: number,
): { table: PMNode; tablePos: number } | null {
  const safePos = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(safePos);
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name === 'table') {
      return { table: node, tablePos: $pos.before(depth) };
    }
  }
  return null;
}

/** 遍历表格，定位 pos 所在单元格对应的列下标（按 colspan 累加）。 */
function locateColumn(table: PMNode, tablePos: number, pos: number): number | null {
  const tableStart = tablePos + 1;
  let rowOffset = 0;
  for (let r = 0; r < table.childCount; r += 1) {
    const row = table.child(r);
    if (row.type.name === 'tableRow') {
      const rowPos = tableStart + rowOffset;
      let column = 0;
      let cellOffset = 0;
      for (let c = 0; c < row.childCount; c += 1) {
        const cell = row.child(c);
        const cellPos = rowPos + 1 + cellOffset;
        if (pos >= cellPos && pos < cellPos + cell.nodeSize) return column;
        column += cellSpan(cell);
        cellOffset += cell.nodeSize;
      }
    }
    rowOffset += row.nodeSize;
  }
  return null;
}

/** 读取表头行覆盖指定列的单元格 align，作为整列对齐的规范值。 */
function headerAlign(table: PMNode, column: number): TableAlignValue {
  const firstRow = table.childCount > 0 ? table.child(0) : null;
  if (!firstRow) return null;
  let col = 0;
  for (let c = 0; c < firstRow.childCount; c += 1) {
    const cell = firstRow.child(c);
    const span = cellSpan(cell);
    if (column >= col && column < col + span) {
      return normalizeTableAlign(cell.attrs.align);
    }
    col += span;
  }
  return null;
}

/** 查询 pos 所在表格列及其当前对齐；不在表格中返回 null。 */
export function tableColumnAt(doc: PMNode, pos: number): TableColumnInfo | null {
  const found = findTableNode(doc, pos);
  if (!found) return null;
  const column = locateColumn(found.table, found.tablePos, pos);
  if (column === null) return null;
  return {
    tablePos: found.tablePos,
    column,
    align: headerAlign(found.table, column),
  };
}

/**
 * 构造把 pos 所在列（表头 + 表体所有行）设置为指定对齐的事务。
 * 无变化或不在表格中时返回 null。
 *
 * Markdown 表格的对齐由分隔行统一描述，而 toMdast 只读取首行单元格的 align，
 * 因此必须同时修改表头与表体同列的所有单元格。
 */
export function setTableColumnAlign(
  state: EditorState,
  pos: number,
  align: TableAlignValue,
): Transaction | null {
  const found = findTableNode(state.doc, pos);
  if (!found) return null;
  const column = locateColumn(found.table, found.tablePos, pos);
  if (column === null) return null;

  const nextAlign = normalizeTableAlign(align);
  const tr = state.tr;
  let changed = false;
  const tableStart = found.tablePos + 1;
  let rowOffset = 0;
  for (let r = 0; r < found.table.childCount; r += 1) {
    const row = found.table.child(r);
    if (row.type.name === 'tableRow') {
      const rowPos = tableStart + rowOffset;
      let col = 0;
      let cellOffset = 0;
      for (let c = 0; c < row.childCount; c += 1) {
        const cell = row.child(c);
        const span = cellSpan(cell);
        if (col <= column && column < col + span) {
          if (normalizeTableAlign(cell.attrs.align) !== nextAlign) {
            const cellPos = rowPos + 1 + cellOffset;
            tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, align: nextAlign });
            changed = true;
          }
        }
        col += span;
        cellOffset += cell.nodeSize;
      }
    }
    rowOffset += row.nodeSize;
  }
  return changed ? tr : null;
}
