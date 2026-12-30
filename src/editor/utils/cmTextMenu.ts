import type { EditorView } from '@codemirror/view';
import type { MenuItem } from '../../components/common/ContextMenu';

export type CmMenuNotify = (message: string) => void;

/**
 * CodeMirror 文本区的通用右键菜单项：剪切 / 复制 / 粘贴 / 全选。
 * 右键位置在选区外时先把光标移到点击处，在选区内时保留原选区。
 * 供源码模式与代码块编辑态共用。
 */
export function buildCmTextMenuItems(
  view: EditorView,
  event: MouseEvent,
  notify?: CmMenuNotify,
): MenuItem[] {
  const coords = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (coords !== null) {
    const current = view.state.selection.main;
    if (current.empty || coords < current.from || coords > current.to) {
      view.dispatch({ selection: { anchor: coords } });
    }
  }
  view.focus();
  const sel = view.state.selection.main;
  const hasSelection = sel.from !== sel.to;
  const selected = hasSelection ? view.state.sliceDoc(sel.from, sel.to) : '';

  const copySelected = () => {
    if (!hasSelection) return;
    const write = navigator?.clipboard?.writeText?.(selected);
    if (write && typeof write.then === 'function') {
      write.then(
        () => notify?.('已复制'),
        () => notify?.('复制失败'),
      );
    } else {
      notify?.('复制失败');
    }
  };
  const cutSelected = () => {
    if (!hasSelection) return;
    const write = navigator?.clipboard?.writeText?.(selected);
    if (write && typeof write.then === 'function') {
      write.then(
        () => {
          const live = view.state.selection.main;
          if (live.from !== live.to) view.dispatch(view.state.replaceSelection(''));
          view.focus();
        },
        () => notify?.('无法访问剪贴板，请用 Ctrl+X 剪切'),
      );
    } else {
      notify?.('无法访问剪贴板，请用 Ctrl+X 剪切');
    }
  };
  const paste = () => {
    void (async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        view.dispatch(view.state.replaceSelection(text));
        view.focus();
      } catch {
        notify?.('无法读取剪贴板，请用 Ctrl+V 粘贴');
      }
    })();
  };
  const selectAll = () => {
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    view.focus();
  };

  return [
    { id: 'cm-cut', label: '剪切', disabled: !hasSelection, onSelect: cutSelected },
    { id: 'cm-copy', label: '复制', disabled: !hasSelection, onSelect: copySelected },
    { id: 'cm-paste', label: '粘贴', onSelect: paste },
    { id: 'cm-select-all', label: '全选', separatorBefore: true, onSelect: selectAll },
  ];
}
