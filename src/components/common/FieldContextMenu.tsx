import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { notify } from '../../stores/toastStore';
import { ContextMenu, useContextMenu, type MenuItem } from './ContextMenu';

/**
 * 判断右键目标是否为普通文本输入框（查找栏、重命名、设置项、快速打开、源码模式搜索面板等）。
 * 代码块内嵌的 CodeMirror 输入框由代码块视图自行处理，这里只跳过 .notos-code-cm 容器，避免重复弹菜单。
 */
export function isTextFieldTarget(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return null;
  const field = el.closest('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
  if (!field || field.disabled) return null;
  if (field.closest('.notos-code-cm')) return null;
  // 公式编辑框由公式 NodeView 的专用菜单处理（含符号子菜单与公式导出），这里跳过避免弹出两个菜单
  if (field.classList.contains('notos-math-editor')) return null;
  if (field.tagName === 'INPUT') {
    const type = (field as HTMLInputElement).type.toLowerCase();
    const textual =
      type === 'text' ||
      type === 'search' ||
      type === 'url' ||
      type === 'tel' ||
      type === 'email' ||
      type === 'password' ||
      type === 'number';
    if (!textual) return null;
  }
  return field;
}

/**
 * 全局输入框右键菜单：全局已屏蔽 WebView2 原生菜单，普通输入框需要补回
 * 剪切 / 复制 / 粘贴 / 全选，否则在查找栏等输入框里右键会「什么也没有」。
 * 捕获阶段监听：早于各处自定义菜单与全局屏蔽逻辑，命中输入框时自行接管。
 */
export function FieldContextMenu() {
  const { menu, openMenu, closeMenu } = useContextMenu();

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const field = isTextFieldTarget(event.target);
      if (!field) return;
      const readOnly = field.readOnly;
      const start = field.selectionStart ?? 0;
      const end = field.selectionEnd ?? 0;
      const hasSelection = end > start;
      const restore = () => {
        field.focus();
        try {
          field.setSelectionRange(start, end);
        } catch {
          // number 等类型不支持 setSelectionRange，忽略
        }
      };
      const items: MenuItem[] = [
        {
          id: 'field-cut',
          label: '剪切',
          disabled: !hasSelection || readOnly,
          onSelect: () => {
            restore();
            document.execCommand('cut');
          },
        },
        {
          id: 'field-copy',
          label: '复制',
          disabled: !hasSelection,
          onSelect: () => {
            restore();
            document.execCommand('copy');
          },
        },
        {
          id: 'field-paste',
          label: '粘贴',
          disabled: readOnly,
          onSelect: () => {
            restore();
            void (async () => {
              try {
                const text = await navigator.clipboard.readText();
                if (!text) return;
                restore();
                document.execCommand('insertText', false, text);
              } catch {
                notify('无法读取剪贴板，请用 Ctrl+V 粘贴', 'error');
              }
            })();
          },
        },
        {
          id: 'field-select-all',
          label: '全选',
          separatorBefore: true,
          onSelect: () => {
            field.focus();
            field.select();
          },
        },
      ];
      openMenu(event, items);
    };
    window.addEventListener('contextmenu', onContextMenu, true);
    return () => window.removeEventListener('contextmenu', onContextMenu, true);
  }, [openMenu]);

  return menu ? createPortal(<ContextMenu menu={menu} onClose={closeMenu} keepFocus />, document.body) : null;
}
