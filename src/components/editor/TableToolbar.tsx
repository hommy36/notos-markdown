import { useEffect } from 'react';
import type { Editor } from '@tiptap/core';
import { ContextMenu, useContextMenu, type MenuItem } from '../common/ContextMenu';
import {
  setTableColumnAlign,
  tableColumnAt,
  type TableAlignValue,
} from '../../editor/utils/tableAlign';
import { safeTextSelection } from '../../editor/utils/selection';

export function TableToolbar({ editor }: { editor: Editor | null }) {
  const { menu, openMenu, closeMenu } = useContextMenu();

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;

    const onContextMenu = (event: MouseEvent) => {
      if (!editor.isEditable) return;
      const cell = (event.target as HTMLElement | null)?.closest('td, th');
      if (!cell || !dom.contains(cell)) return;

      const coords = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (coords) {
        const { from, to } = editor.state.selection;
        if (from === to || coords.pos < from || coords.pos > to) {
          // 点在单元格留白处时 coords.pos 可能落在非行内位置，用 safeTextSelection 收敛到文本位置
          editor.view.dispatch(
            editor.state.tr.setSelection(safeTextSelection(editor.state.doc, coords.pos)),
          );
          editor.view.focus();
        }
      }

      const targetPos = coords?.pos ?? editor.state.selection.from;
      const column = tableColumnAt(editor.state.doc, targetPos);
      const applyAlign = (align: TableAlignValue) => {
        const tr = setTableColumnAlign(editor.state, targetPos, align);
        if (tr) editor.view.dispatch(tr);
        editor.view.focus();
      };
      const currentAlign = column?.align ?? null;
      const alignItems: MenuItem[] = [
        { id: 'align-left', label: '左对齐', checked: currentAlign === 'left', onSelect: () => applyAlign('left') },
        { id: 'align-center', label: '居中', checked: currentAlign === 'center', onSelect: () => applyAlign('center') },
        { id: 'align-right', label: '右对齐', checked: currentAlign === 'right', onSelect: () => applyAlign('right') },
        { id: 'align-default', label: '默认', checked: currentAlign === null, separatorBefore: true, onSelect: () => applyAlign(null) },
      ];

      const items: MenuItem[] = [
        {
          id: 'add-row-before',
          label: '在上方插入行',
          disabled: !editor.can().addRowBefore(),
          onSelect: () => editor.chain().focus().addRowBefore().run(),
        },
        {
          id: 'add-row-after',
          label: '在下方插入行',
          disabled: !editor.can().addRowAfter(),
          onSelect: () => editor.chain().focus().addRowAfter().run(),
        },
        {
          id: 'add-col-before',
          label: '在左侧插入列',
          separatorBefore: true,
          disabled: !editor.can().addColumnBefore(),
          onSelect: () => editor.chain().focus().addColumnBefore().run(),
        },
        {
          id: 'add-col-after',
          label: '在右侧插入列',
          disabled: !editor.can().addColumnAfter(),
          onSelect: () => editor.chain().focus().addColumnAfter().run(),
        },
        {
          id: 'align-column',
          label: '列对齐',
          disabled: !column,
          children: alignItems,
        },
        {
          id: 'delete-row',
          label: '删除当前行',
          separatorBefore: true,
          danger: true,
          disabled: !editor.can().deleteRow(),
          onSelect: () => editor.chain().focus().deleteRow().run(),
        },
        {
          id: 'delete-col',
          label: '删除当前列',
          danger: true,
          disabled: !editor.can().deleteColumn(),
          onSelect: () => editor.chain().focus().deleteColumn().run(),
        },
        {
          id: 'delete-table',
          label: '删除表格',
          separatorBefore: true,
          danger: true,
          disabled: !editor.can().deleteTable(),
          onSelect: () => editor.chain().focus().deleteTable().run(),
        },
      ];

      openMenu(event, items);
    };

    dom.addEventListener('contextmenu', onContextMenu);
    return () => {
      dom.removeEventListener('contextmenu', onContextMenu);
    };
  }, [editor, openMenu]);

  return <ContextMenu menu={menu} onClose={closeMenu} />;
}
