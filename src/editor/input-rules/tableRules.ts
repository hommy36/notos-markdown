import { Extension } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model';

/** `|a|b|` 形式的表格快速插入。 */
const PIPE_ROW_RE = /^\|([^|]+)\|([^|]*)\|$/;

function findCellDepth($pos: ResolvedPos): number {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name;
    if (name === 'tableCell' || name === 'tableHeader') return depth;
  }
  return -1;
}

function cellPosition(table: PMNode, rowIndex: number, cellIndex: number): number | null {
  if (rowIndex < 0 || rowIndex >= table.childCount) return null;
  const row = table.child(rowIndex);
  if (cellIndex < 0 || cellIndex >= row.childCount) return null;
  let pos = 0;
  for (let i = 0; i < rowIndex; i++) pos += table.child(i).nodeSize;
  pos += 1;
  for (let i = 0; i < cellIndex; i++) pos += row.child(i).nodeSize;
  return pos;
}

/** 在表格里把光标移动到目标单元格。 */
function moveToCell(editor: Editor, rowIndex: number, cellIndex: number): boolean {
  const { state } = editor;
  const $from = state.selection.$from;
  const cellDepth = findCellDepth($from);
  if (cellDepth <= 0) return false;
  const tableDepth = cellDepth - 2;
  if (tableDepth < 0) return false;
  const table = $from.node(tableDepth);
  const tableStart = $from.start(tableDepth);
  const offset = cellPosition(table, rowIndex, cellIndex);
  if (offset === null) return false;
  const target = tableStart + offset + 1;
  if (target > state.doc.content.size) return false;
  const selection = TextSelection.near(state.doc.resolve(target));
  editor.commands.setTextSelection(selection);
  return true;
}

/** 当前表格中的行 / 单元格索引。 */
function currentCellIndex($pos: ResolvedPos): { rowIndex: number; cellIndex: number } | null {
  const cellDepth = findCellDepth($pos);
  if (cellDepth < 2) return null;
  const rowDepth = cellDepth - 1;
  const tableDepth = cellDepth - 2;
  return { rowIndex: $pos.index(tableDepth), cellIndex: $pos.index(rowDepth) };
}

/**
 * Tab / Shift+Tab：按行优先顺序移动到下 / 上一个单元格。
 * - 最后一个单元格按 Tab：新增一行并回到新行第一格；
 * - 第一个单元格按 Shift+Tab：无操作（吞掉按键，避免焦点跳出编辑器）。
 */
function moveByTab(editor: Editor, forward: boolean): boolean {
  const { state } = editor;
  const cell = currentCellIndex(state.selection.$from);
  if (!cell) return false;
  const cellDepth = findCellDepth(state.selection.$from);
  if (cellDepth < 2) return false;
  const table = state.selection.$from.node(cellDepth - 2);

  if (forward) {
    const row = table.child(cell.rowIndex);
    if (cell.cellIndex + 1 < row.childCount) {
      return moveToCell(editor, cell.rowIndex, cell.cellIndex + 1);
    }
    if (cell.rowIndex + 1 < table.childCount) {
      return moveToCell(editor, cell.rowIndex + 1, 0);
    }
    if (editor.commands.addRowAfter()) {
      return moveToCell(editor, cell.rowIndex + 1, 0);
    }
    return false;
  }

  if (cell.cellIndex > 0) {
    return moveToCell(editor, cell.rowIndex, cell.cellIndex - 1);
  }
  if (cell.rowIndex > 0) {
    const previousRow = table.child(cell.rowIndex - 1);
    return moveToCell(editor, cell.rowIndex - 1, previousRow.childCount - 1);
  }
  // 第一个单元格：无操作
  return true;
}

/** `|a|b|` + 回车 -> 生成 2 列表格。 */
function createTableFromPipeRow(editor: Editor): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  if (!$from.parent.isTextblock) return false;

  const text = $from.parent.textBetween(0, $from.parentOffset, '\n', '\n');
  const match = PIPE_ROW_RE.exec(text.trim());
  if (!match) return false;

  const schema = state.schema;
  const tableType = schema.nodes.table;
  const rowType = schema.nodes.tableRow;
  const headerType = schema.nodes.tableHeader;
  const cellType = schema.nodes.tableCell;
  const paragraphType = schema.nodes.paragraph;
  if (!tableType || !rowType || !headerType || !cellType || !paragraphType) return false;

  const values = [match[1] ?? '', match[2] ?? ''].map((value) => value.trim());
  const headerCells = values.map((value) =>
    headerType.create(
      null,
      value ? paragraphType.create(null, schema.text(value)) : paragraphType.create(),
    ),
  );
  const headerRow = rowType.create(null, headerCells);
  const bodyCells = values.map(() =>
    cellType.create(null, paragraphType.create()),
  );
  const bodyRow = rowType.create(null, bodyCells);
  const table = tableType.create(null, [headerRow, bodyRow]);

  const start = $from.before($from.depth);
  const end = $from.after($from.depth);
  const tr = state.tr.replaceWith(start, end, table);
  editor.view.dispatch(tr);
  return true;
}

/**
 * 表格输入规则：
 * - 回车：在单元格内跳到下一个单元格 / 下一行；最后一格时新增一行；
 * - 回车：段落内容形如 `|a|b|` 时生成 2 列表格；
 * - Tab / Shift+Tab：行优先移动到下 / 上一个单元格（最后一格 Tab 新增一行）。
 */
export const TableRules = Extension.create({
  name: 'notosTableRules',
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { editor } = this;
        const { state } = editor;
        const { $from } = state.selection;

        const cell = currentCellIndex($from);
        if (cell) {
          const cellDepth = findCellDepth($from);
          const table = $from.node(cellDepth - 2);
          const row = table.child(cell.rowIndex);
          if (cell.cellIndex + 1 < row.childCount) {
            return moveToCell(editor, cell.rowIndex, cell.cellIndex + 1);
          }
          if (cell.rowIndex + 1 < table.childCount) {
            return moveToCell(editor, cell.rowIndex + 1, 0);
          }
          if (editor.commands.addRowAfter()) {
            return moveToCell(editor, cell.rowIndex + 1, 0);
          }
          return false;
        }

        return createTableFromPipeRow(editor);
      },
      Tab: () => {
        const { editor } = this;
        if (!currentCellIndex(editor.state.selection.$from)) return false;
        return moveByTab(editor, true);
      },
      'Shift-Tab': () => {
        const { editor } = this;
        if (!currentCellIndex(editor.state.selection.$from)) return false;
        return moveByTab(editor, false);
      },
    };
  },
});
