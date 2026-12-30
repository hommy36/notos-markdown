import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, placeholder as cmPlaceholder } from '@codemirror/view';
import { loadCodeLanguage } from '../../utils/codeLanguages';
import { codeEditorCoreExtensions } from '../../utils/codeEditor';
import { codeEditorTheme } from '../../utils/codeHighlight';
import { buildCmTextMenuItems } from '../../utils/cmTextMenu';
import { ContextMenu, useContextMenu, type MenuItem } from '../../../components/common/ContextMenu';
import type { EditorContext } from '../../types';

// 内嵌 CodeMirror 的输入 / 焦点事件不再冒泡到 ProseMirror，避免外层把按键当成自己的编辑
const ISOLATED_EVENTS = [
  'keydown',
  'keypress',
  'keyup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'contextmenu',
  'beforeinput',
  'input',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'copy',
  'cut',
  'paste',
  'dragstart',
  'drop',
  'focusin',
  'focusout',
  'wheel',
] as const;

export interface CodeSurfaceProps {
  /** 进入编辑时的初始内容（只在挂载时读取一次）。 */
  code: string;
  /** 语言别名（经 loadCodeLanguage 加载）；与 language 二选一。 */
  lang?: string;
  /** 直接指定的语言扩展（例如 Mermaid 自定义高亮）。 */
  language?: Extension | null;
  scheme: 'light' | 'dark';
  ctx: EditorContext | null;
  className?: string;
  placeholder?: string;
  /** 失焦时焦点落在该选择器命中的祖先内，不触发 onBlur（例如点击同一块工具栏按钮）。 */
  keepFocusSelector?: string;
  onDraftChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  onBlur: () => void;
  onFocus?: () => void;
  /** 父组件可借此在点击工具栏（语言下拉等）后把焦点还给编辑器 */
  focusRef?: { current: (() => void) | null };
}

/**
 * 特殊块共用的 CodeMirror 编辑面板（代码块 / Mermaid / frontmatter）。
 *
 * 统一提供：实时语法高亮（语言按需异步加载，可随语言切换重新配置）、自动补全、
 * 括号配对、Tab 缩进、撤销重做、查找替换、中文右键菜单、占位提示，
 * 以及 Ctrl+Enter 完成 / Esc 取消 / 失焦提交的键盘语义（与 LaTeX 公式块一致）。
 */
export function CodeSurface(props: CodeSurfaceProps) {
  const { code, lang, language, scheme, ctx, className, placeholder, keepFocusSelector, focusRef } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageSlotRef = useRef<Compartment | null>(null);
  const themeSlotRef = useRef<Compartment | null>(null);
  const { menu, openMenu, closeMenu } = useContextMenu();

  // 提交 / 取消 / 失焦提交一旦触发，后续 blur 与卸载清理都不再回调父组件；
  // 否则取消编辑卸载编辑器时触发的 blur 会用旧草稿把内容写回去。
  const closingRef = useRef(false);
  const disposedRef = useRef(false);

  const hooksRef = useRef(props);
  hooksRef.current = props;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const showMenuRef = useRef<(view: EditorView, event: MouseEvent) => boolean>(() => false);
  showMenuRef.current = (view, event) => {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event, buildCmTextMenuItems(view, event, (message) => ctxRef.current?.notify(message)));
    return true;
  };

  // 搜索面板等输入框不在 contentDOM 内，单独拦截右键并给出 Notos 字段菜单
  const showFieldMenuRef = useRef<
    (field: HTMLInputElement | HTMLTextAreaElement, event: MouseEvent) => void
  >(() => undefined);
  showFieldMenuRef.current = (field, event) => {
    event.preventDefault();
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? 0;
    const hasSelection = end > start;
    const restore = () => {
      field.focus();
      field.setSelectionRange(start, end);
    };
    const items: MenuItem[] = [
      {
        id: 'cm-field-cut',
        label: '剪切',
        disabled: !hasSelection,
        onSelect: () => {
          restore();
          document.execCommand('cut');
        },
      },
      {
        id: 'cm-field-copy',
        label: '复制',
        disabled: !hasSelection,
        onSelect: () => {
          restore();
          document.execCommand('copy');
        },
      },
      {
        id: 'cm-field-paste',
        label: '粘贴',
        onSelect: () => {
          restore();
          void (async () => {
            try {
              const text = await navigator.clipboard.readText();
              if (!text) return;
              restore();
              document.execCommand('insertText', false, text);
            } catch {
              ctxRef.current?.notify('无法读取剪贴板，请用 Ctrl+V 粘贴');
            }
          })();
        },
      },
      {
        id: 'cm-field-select-all',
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

  // 挂载 / 卸载用 layout effect：卸载清理在 React 移除 DOM（可能触发 blur）之前执行
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    closingRef.current = false;
    disposedRef.current = false;
    const slot = new Compartment();
    const themeSlot = new Compartment();
    languageSlotRef.current = slot;
    themeSlotRef.current = themeSlot;
    const state = EditorState.create({
      doc: code,
      selection: { anchor: code.length },
      extensions: [
        codeEditorCoreExtensions({
          onDocChange: (value) => {
            if (closingRef.current || disposedRef.current) return;
            hooksRef.current.onDraftChange(value);
          },
          onCommit: () => {
            if (closingRef.current || disposedRef.current) return;
            closingRef.current = true;
            hooksRef.current.onCommit();
          },
          onCancel: () => {
            if (closingRef.current || disposedRef.current) return;
            closingRef.current = true;
            hooksRef.current.onCancel();
          },
          onBlur: (event) => {
            if (closingRef.current || disposedRef.current) return;
            const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
            const selector = hooksRef.current.keepFocusSelector;
            if (next && selector && next.closest(selector)) return;
            closingRef.current = true;
            hooksRef.current.onBlur();
          },
          onContextMenu: (event, view) => showMenuRef.current(view, event),
        }),
        themeSlot.of(codeEditorTheme(scheme)),
        slot.of([]),
        ...(placeholder ? [cmPlaceholder(placeholder)] : []),
        EditorView.domEventHandlers({
          focus: () => {
            hooksRef.current.onFocus?.();
            return false;
          },
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    if (focusRef) focusRef.current = () => view.focus();
    const stop = (event: Event) => event.stopPropagation();
    for (const name of ISOLATED_EVENTS) view.dom.addEventListener(name, stop);
    const onEditorContextMenu = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || view.contentDOM.contains(target)) return;
      event.preventDefault();
      const field = target.closest('input, textarea') as
        | HTMLInputElement
        | HTMLTextAreaElement
        | null;
      if (field) showFieldMenuRef.current(field, event);
    };
    view.dom.addEventListener('contextmenu', onEditorContextMenu, true);
    view.focus();
    return () => {
      disposedRef.current = true;
      closingRef.current = true;
      for (const name of ISOLATED_EVENTS) view.dom.removeEventListener(name, stop);
      view.dom.removeEventListener('contextmenu', onEditorContextMenu, true);
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
      if (languageSlotRef.current === slot) languageSlotRef.current = null;
      if (themeSlotRef.current === themeSlot) themeSlotRef.current = null;
      if (focusRef) focusRef.current = null;
    };
    // 只在挂载 / 卸载时重建编辑器；语言与主题通过下方 effect 动态重新配置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 明暗主题切换时原地重配置 CodeMirror 主题，不重建编辑器（保住光标与撤销历史）
  useEffect(() => {
    const view = viewRef.current;
    const themeSlot = themeSlotRef.current;
    if (!view || !themeSlot) return;
    view.dispatch({ effects: themeSlot.reconfigure(codeEditorTheme(scheme)) });
  }, [scheme]);

  // 语言扩展按需加载，并支持编辑中切换语言（代码块语言下拉）后实时重新高亮
  useEffect(() => {
    const view = viewRef.current;
    const slot = languageSlotRef.current;
    if (!view || !slot) return undefined;
    let cancelled = false;
    const apply = (extension: Extension | null | undefined) => {
      if (cancelled || viewRef.current !== view) return;
      view.dispatch({ effects: slot.reconfigure(extension ?? []) });
    };
    if (language !== undefined) {
      apply(language);
      return () => {
        cancelled = true;
      };
    }
    if (!lang) {
      apply([]);
      return () => {
        cancelled = true;
      };
    }
    void loadCodeLanguage(lang)
      .then(apply)
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [lang, language]);

  return (
    <>
      <div
        ref={hostRef}
        className={'notos-embed-cm' + (className ? ' ' + className : '')}
        contentEditable={false}
      />
      {menu ? createPortal(<ContextMenu menu={menu} onClose={closeMenu} keepFocus />, document.body) : null}
    </>
  );
}
