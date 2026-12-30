import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { searchKeymap } from '@codemirror/search';
import { codeEditorTheme, codeHighlighting } from './codeHighlight';
import { cmSearchPhrases } from './cmPhrases';

export interface CodeEditorHooks {
  onDocChange: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  /** 失焦回调（焦点仍在编辑器自己内部的面板时不触发） */
  onBlur: (event: FocusEvent, view: EditorView) => void;
  /** 右键菜单回调：返回 true 表示已处理（阻止默认菜单） */
  onContextMenu?: (event: MouseEvent, view: EditorView) => boolean | void;
}

/**
 * 代码块编辑态 CodeMirror 的核心扩展（不含语言包与主题，便于主题切换时原地重配置）。
 *
 * 注意：这里不要注册 indentUnit。indentUnit 是一个取首个值的 facet，基础扩展先于
 * 异步加载的语言包生效，会把语言包自带的缩进宽度覆盖掉（例如 Python 需要 4 空格）。
 * 语言包未提供时 CodeMirror 默认就是 2 空格。
 */
export function codeEditorCoreExtensions(hooks: CodeEditorHooks): Extension[] {
  return [
    history(),
    // 语言包自带的补全数据（JS/TS/Python/CSS/HTML/SQL 等代码片段与关键字）+ Ctrl+Space 手动触发
    autocompletion(),
    closeBrackets(),
    bracketMatching(),
    indentOnInput(),
    EditorView.lineWrapping,
    cmSearchPhrases(),
    codeHighlighting(),
    keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          hooks.onCommit();
          return true;
        },
      },
      {
        key: 'Escape',
        run: () => {
          hooks.onCancel();
          return true;
        },
      },
      ...closeBracketsKeymap,
      // 代码块编辑态内 Ctrl+F 用 CodeMirror 自带的搜索面板（带替换），不打开文档查找栏
      ...searchKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) hooks.onDocChange(update.state.doc.toString());
    }),
    EditorView.domEventHandlers({
      contextmenu: (event, view) => {
        if (!hooks.onContextMenu) return false;
        return hooks.onContextMenu(event as MouseEvent, view) === true;
      },
      blur: (event, view) => {
        // 焦点移到 CodeMirror 自己的面板（如 Ctrl+F 搜索框）时不算失焦
        const next = (event as FocusEvent).relatedTarget as Node | null;
        if (next && view.dom.contains(next)) return false;
        hooks.onBlur(event as FocusEvent, view);
        return false;
      },
    }),
  ];
}

/**
 * 代码块编辑态 CodeMirror 的基础扩展（核心扩展 + 指定明暗主题）。
 */
export function codeEditorBaseExtensions(
  scheme: 'light' | 'dark',
  hooks: CodeEditorHooks,
): Extension[] {
  return [...codeEditorCoreExtensions(hooks), codeEditorTheme(scheme)];
}
