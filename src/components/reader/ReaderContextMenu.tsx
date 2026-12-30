import { useEffect } from 'react';
import type { Editor } from '@tiptap/core';
import { usePanesStore } from '../../stores/panesStore';
import { useUiStore } from '../../stores/uiStore';
import { copyText } from '../../utils/copy';
import { handleLink } from '../../services/linkService';
import { ContextMenu, useContextMenu, type MenuItem } from '../common/ContextMenu';

/**
 * 阅读模式（ProseMirror 只读视图）的右键菜单。
 *
 * 阅读模式不提供任何会改动文档的编辑项，只保留只读场景需要的操作：
 * 复制选区、复制链接地址、全选、在文档中查找、返回编辑模式。
 */
export function ReaderContextMenu({
  editor,
  paneId,
  docId,
  docPath,
}: {
  editor: Editor | null;
  paneId: string;
  docId: string;
  docPath: string | null;
}) {
  const { menu, openMenu, closeMenu } = useContextMenu();

  useEffect(() => {
    if (!editor) return undefined;
    const dom = editor.view.dom;
    // 监听整个阅读画布：正文之外的空白处右键也弹出 Notos 菜单
    const root = (dom.closest('.notos-canvas') as HTMLElement | null) ?? dom;

    const restoreRange = (range: Range | null) => {
      const sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      if (!range) return;
      try {
        sel.addRange(range);
      } catch {
        /* 区间已失效 */
      }
    };

    const onContextMenu = (event: MouseEvent) => {
      // 只在阅读（不可编辑）视图接管右键；编辑模式由 BodyContextMenu 负责
      if (editor.isEditable) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;

      const sel = window.getSelection();
      const range =
        sel && sel.rangeCount > 0 && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null;
      const selectedText = range?.toString() ?? '';
      const hasSelection = selectedText.length > 0;
      const link = target.closest('a[href]') as HTMLAnchorElement | null;

      const copySelection = () => {
        restoreRange(range);
        try {
          if (document.execCommand('copy')) return;
        } catch {
          /* 回退到剪贴板 API */
        }
        void copyText(selectedText);
      };

      const selectAll = () => {
        const current = window.getSelection();
        if (!current) return;
        const all = document.createRange();
        all.selectNodeContents(editor.view.dom);
        current.removeAllRanges();
        current.addRange(all);
      };

      const items: MenuItem[] = [
        { id: 'reader-copy', label: '复制', disabled: !hasSelection, onSelect: copySelection },
      ];
      if (link) {
        const href = link.getAttribute('href') ?? '';
        items.push(
          {
            id: 'reader-open-link',
            label: '打开链接',
            disabled: !href,
            onSelect: () => {
              void handleLink(href, docPath, { docId, paneId });
            },
          },
          {
            id: 'reader-copy-link',
            label: '复制链接地址',
            disabled: !href,
            onSelect: () => {
              void copyText(href);
            },
          },
        );
      }
      items.push(
        { id: 'reader-select-all', label: '全选', onSelect: selectAll },
        {
          id: 'reader-find',
          label: '查找…',
          separatorBefore: true,
          onSelect: () => useUiStore.getState().openFind(paneId),
        },
        {
          id: 'reader-edit',
          label: '返回编辑模式',
          onSelect: () => {
            usePanesStore.getState().setViewMode(paneId, docId, 'edit');
          },
        },
      );
      openMenu(event, items);
    };

    root.addEventListener('contextmenu', onContextMenu);
    return () => root.removeEventListener('contextmenu', onContextMenu);
  }, [editor, openMenu, paneId, docId, docPath]);

  return <ContextMenu menu={menu} onClose={closeMenu} />;
}
