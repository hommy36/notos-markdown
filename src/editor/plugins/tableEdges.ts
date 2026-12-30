import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import { resolveEdgeDrag, type EdgeAction, type EdgeAxis, type EdgeRect } from '../utils/tableEdges';

/**
 * 表格边缘手柄：悬停表格时在每行右缘、每列下缘显示细手柄（widget decoration）。
 *
 * - 向下拖过当前行下边界 -> 在下方插入一行；向上拖入上一行区域 -> 删除当前行；
 * - 列同理（向右插入 / 向左删除）；
 * - 拖动中显示预览条，释放时按 resolveEdgeDrag 的结果执行；
 * - 阅读模式（view.editable === false）不显示手柄；
 * - 表格工具栏按钮保持原样作为兜底。
 */

const tableEdgesKey = new PluginKey<EdgeState>('notosTableEdges');

interface EdgeState {
  decorations: DecorationSet;
}

interface DragState {
  axis: EdgeAxis;
  index: number;
  tablePos: number;
  rows: EdgeRect[];
  columns: EdgeRect[];
}

function rectOf(element: Element): EdgeRect {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

/** 表格 DOM 中每一行 / 每一列（按首行单元格）的屏幕位置。 */
function measureRects(
  view: EditorView,
  tablePos: number,
): { rows: EdgeRect[]; columns: EdgeRect[] } | null {
  const nodeDom = view.nodeDOM(tablePos);
  if (!(nodeDom instanceof HTMLElement)) return null;
  const table = nodeDom.matches('table') ? nodeDom : nodeDom.querySelector('table');
  if (!(table instanceof HTMLElement)) return null;
  const trs = Array.from(table.querySelectorAll('tr'));
  if (trs.length === 0) return null;
  const rows = trs.map((tr) => rectOf(tr));
  const columns = Array.from(trs[0]!.children).map((cell) => rectOf(cell));
  return { rows, columns };
}

/** 指针下的表格节点位置（基于 DOM，手柄自身也在单元格内，不会闪）。 */
function tablePosAt(view: EditorView, event: Event): number | null {
  const target = event.target as HTMLElement | null;
  const tableEl = target?.closest?.('table') ?? null;
  if (!tableEl) return null;
  try {
    const pos = view.posAtDOM(tableEl, 0);
    const $pos = view.state.doc.resolve(pos);
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      if ($pos.node(depth).type.name === 'table') return $pos.before(depth);
    }
    if ($pos.nodeAfter && $pos.nodeAfter.type.name === 'table') return pos;
  } catch {
    return null;
  }
  return null;
}

/** 表格中第 rowIndex 行、第 cellIndex 列的单元格位置（节点起始位置）。 */
function findCellPos(
  table: PMNode,
  tablePos: number,
  rowIndex: number,
  cellIndex: number,
): number | null {
  if (rowIndex < 0 || rowIndex >= table.childCount) return null;
  const row = table.child(rowIndex);
  if (cellIndex < 0 || cellIndex >= row.childCount) return null;
  let pos = tablePos + 1;
  for (let i = 0; i < rowIndex; i += 1) pos += table.child(i).nodeSize;
  pos += 1;
  for (let i = 0; i < cellIndex; i += 1) pos += row.child(i).nodeSize;
  return pos;
}

function createHandle(axis: EdgeAxis, index: number): HTMLElement {
  const handle = document.createElement('span');
  handle.className = 'notos-table-edge is-' + axis;
  handle.dataset.notosEdge = axis;
  handle.dataset.index = String(index);
  handle.setAttribute('contenteditable', 'false');
  handle.setAttribute('title', axis === 'row' ? '拖动增删行' : '拖动增删列');
  return handle;
}

/** 为某个表格构造边缘手柄的 widget decoration。 */
function buildDecorations(view: EditorView, tablePos: number): DecorationSet {
  const table = view.state.doc.nodeAt(tablePos);
  if (!table || table.type.name !== 'table') return DecorationSet.empty;

  const decorations: Decoration[] = [];
  const rowCells: number[][] = [];
  let rowOffset = tablePos + 1;
  table.forEach((row) => {
    const cells: number[] = [];
    let cellOffset = rowOffset + 1;
    row.forEach((cell) => {
      cells.push(cellOffset);
      cellOffset += cell.nodeSize;
    });
    rowCells.push(cells);
    rowOffset += row.nodeSize;
  });

  rowCells.forEach((cells, rowIndex) => {
    const lastCell = cells[cells.length - 1];
    if (lastCell === undefined) return;
    decorations.push(
      Decoration.widget(lastCell + 1, () => createHandle('row', rowIndex), {
        side: 1,
        key: 'notos-row-' + rowIndex,
      }),
    );
  });

  const lastRowCells = rowCells[rowCells.length - 1] ?? [];
  lastRowCells.forEach((cellPos, columnIndex) => {
    decorations.push(
      Decoration.widget(cellPos + 1, () => createHandle('column', columnIndex), {
        side: 1,
        key: 'notos-col-' + columnIndex,
      }),
    );
  });

  return DecorationSet.create(view.state.doc, decorations);
}

export const TableEdges = Extension.create({
  name: 'notosTableEdges',

  addProseMirrorPlugins() {
    const editor = this.editor;

    return [
      new Plugin<EdgeState>({
        key: tableEdgesKey,
        state: {
          init: () => ({ decorations: DecorationSet.empty }),
          apply(tr, value) {
            if (tr.docChanged) return { decorations: DecorationSet.empty };
            const meta = tr.getMeta(tableEdgesKey) as DecorationSet | undefined;
            return meta ? { decorations: meta } : value;
          },
        },
        props: {
          decorations(state) {
            return tableEdgesKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
        view(view) {
          let hoverTablePos: number | null = null;
          let drag: DragState | null = null;
          let preview: HTMLElement | null = null;
          let raf = 0;
          let lastMove: MouseEvent | null = null;

          const setDecorations = (next: DecorationSet) => {
            view.dispatch(view.state.tr.setMeta(tableEdgesKey, next));
          };

          const clearHover = () => {
            if (hoverTablePos === null) return;
            hoverTablePos = null;
            setDecorations(DecorationSet.empty);
          };

          // ---------- 悬停：显示手柄 ----------
          const handleHover = (event: MouseEvent) => {
            if (!view.editable || drag) return;
            const nextPos = tablePosAt(view, event);
            if (nextPos === hoverTablePos) return;
            hoverTablePos = nextPos;
            setDecorations(
              nextPos === null ? DecorationSet.empty : buildDecorations(view, nextPos),
            );
          };

          const onEditorMouseMove = (event: Event) => {
            lastMove = event as MouseEvent;
            if (raf !== 0) return;
            raf = window.requestAnimationFrame(() => {
              raf = 0;
              if (lastMove) handleHover(lastMove);
            });
          };

          const onEditorMouseLeave = () => {
            if (drag) return;
            clearHover();
          };

          // ---------- 拖动：预览 + 释放执行 ----------
          const positionPreview = (event: MouseEvent) => {
            const state = drag;
            const element = preview;
            if (!state || !element) return;
            const rects = state.axis === 'row' ? state.rows : state.columns;
            const result = resolveEdgeDrag(
              { x: event.clientX, y: event.clientY },
              rects,
              state.axis,
              'after',
              state.index,
            );
            const rect = rects[state.index];
            if (!rect) return;
            element.dataset.action = result.action;
            element.style.display = 'block';
            if (state.axis === 'row') {
              const boundaryY =
                result.action === 'delete'
                  ? rect.top
                  : result.action === 'insert'
                    ? rect.bottom
                    : rect.bottom;
              element.style.left = rect.left + 'px';
              element.style.top = boundaryY - 1 + 'px';
              element.style.width = rect.right - rect.left + 'px';
              element.style.height = '2px';
            } else {
              const boundaryX =
                result.action === 'delete'
                  ? rect.left
                  : result.action === 'insert'
                    ? rect.right
                    : rect.right;
              element.style.left = boundaryX - 1 + 'px';
              element.style.top = rect.top + 'px';
              element.style.width = '2px';
              element.style.height = rect.bottom - rect.top + 'px';
            }
          };

          const cleanupDrag = () => {
            window.removeEventListener('mousemove', onDragMove);
            window.removeEventListener('mouseup', onDragEnd);
            document.body.classList.remove('notos-table-edge-dragging');
            if (preview) {
              preview.remove();
              preview = null;
            }
            drag = null;
          };

          const applyEdgeAction = (state: DragState, action: EdgeAction) => {
            if (action === 'none') return;
            const current = view.state.doc.nodeAt(state.tablePos);
            if (!current || current.type.name !== 'table') return;

            if (state.axis === 'row') {
              if (action === 'delete' && current.childCount <= 2) return;
              const cellPos = findCellPos(current, state.tablePos, state.index, 0);
              if (cellPos === null) return;
              const selection = TextSelection.near(view.state.doc.resolve(cellPos + 1));
              editor.commands.setTextSelection(selection);
              if (action === 'insert') editor.chain().addRowAfter().run();
              else editor.chain().deleteRow().run();
              return;
            }

            const firstRow = current.child(0);
            if (action === 'delete' && firstRow.childCount <= 1) return;
            const cellPos = findCellPos(current, state.tablePos, 0, state.index);
            if (cellPos === null) return;
            const selection = TextSelection.near(view.state.doc.resolve(cellPos + 1));
            editor.commands.setTextSelection(selection);
            if (action === 'insert') editor.chain().addColumnAfter().run();
            else editor.chain().deleteColumn().run();
          };

          const onDragMove = (event: MouseEvent) => {
            if (!drag) return;
            event.preventDefault();
            positionPreview(event);
          };

          const onDragEnd = (event: MouseEvent) => {
            const state = drag;
            if (!state) {
              cleanupDrag();
              return;
            }
            const rects = state.axis === 'row' ? state.rows : state.columns;
            const result = resolveEdgeDrag(
              { x: event.clientX, y: event.clientY },
              rects,
              state.axis,
              'after',
              state.index,
            );
            cleanupDrag();
            applyEdgeAction(state, result.action);
          };

          const onEditorMouseDown = (event: Event) => {
            const mouse = event as MouseEvent;
            if (!view.editable || drag) return;
            const target = mouse.target as HTMLElement | null;
            const handle = target?.closest?.('[data-notos-edge]') as HTMLElement | null;
            if (!handle) return;
            if (hoverTablePos === null) return;
            const axis = handle.dataset.notosEdge === 'column' ? 'column' : 'row';
            const index = Number(handle.dataset.index ?? '0');
            const measured = measureRects(view, hoverTablePos);
            if (!measured) return;
            mouse.preventDefault();
            drag = {
              axis,
              index,
              tablePos: hoverTablePos,
              rows: measured.rows,
              columns: measured.columns,
            };
            preview = document.createElement('div');
            preview.className = 'notos-table-edge-preview';
            document.body.appendChild(preview);
            document.body.classList.add('notos-table-edge-dragging');
            window.addEventListener('mousemove', onDragMove);
            window.addEventListener('mouseup', onDragEnd);
          };

          view.dom.addEventListener('mousemove', onEditorMouseMove);
          view.dom.addEventListener('mouseleave', onEditorMouseLeave);
          view.dom.addEventListener('mousedown', onEditorMouseDown);

          return {
            update(updatedView, prevState) {
              if (updatedView.state.doc !== prevState.doc) {
                hoverTablePos = null;
              }
              // 切到阅读模式后清掉手柄：延迟派发，避免在 update 里同步 dispatch
              if (!updatedView.editable && hoverTablePos !== null) {
                hoverTablePos = null;
                window.setTimeout(() => {
                  try {
                    setDecorations(DecorationSet.empty);
                  } catch {
                    /* 视图已销毁 */
                  }
                }, 0);
              }
            },
            destroy() {
              if (raf !== 0) window.cancelAnimationFrame(raf);
              cleanupDrag();
              view.dom.removeEventListener('mousemove', onEditorMouseMove);
              view.dom.removeEventListener('mouseleave', onEditorMouseLeave);
              view.dom.removeEventListener('mousedown', onEditorMouseDown);
            },
          };
        },
      }),
    ];
  },
});
