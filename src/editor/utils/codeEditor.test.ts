import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { insertNewlineAndIndent } from '@codemirror/commands';
import { getIndentUnit } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { codeEditorBaseExtensions, type CodeEditorHooks } from './codeEditor';
import { loadCodeLanguage } from './codeLanguages';

const noopHooks: CodeEditorHooks = {
  onDocChange: () => undefined,
  onCommit: () => undefined,
  onCancel: () => undefined,
  onBlur: () => undefined,
};

async function createState(doc: string, lang: string): Promise<EditorState> {
  const language = lang === 'text' ? null : await loadCodeLanguage(lang);
  return EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [
      ...codeEditorBaseExtensions('dark', noopHooks),
      // 与 code-block.tsx 一致：语言扩展通过 Compartment 注入
      ...(language ? [language] : []),
    ],
  });
}

/** insertNewlineAndIndent 只用到 state / dispatch，这里用最小对象驱动 */
function pressEnter(state: EditorState): EditorState {
  let next = state;
  const view = {
    get state() {
      return next;
    },
    dispatch: (tr: { state: EditorState }) => {
      next = tr.state;
    },
  } as unknown as EditorView;
  insertNewlineAndIndent(view);
  return next;
}

describe('codeEditorBaseExtensions', () => {
  it('不带语言时默认 2 空格缩进（基础扩展不注册 indentUnit）', async () => {
    const state = await createState('const a = 1;', 'text');
    expect(getIndentUnit(state)).toBe(2);
  });

  it('Python 换行自动缩进 4 空格（语言包的 indentUnit 不被基础扩展覆盖）', async () => {
    const state = await createState('def greet(name):', 'python');
    expect(getIndentUnit(state)).toBe(4);
    const next = pressEnter(state);
    expect(next.doc.toString()).toBe('def greet(name):\n    ');
  });

  it('Python 缩进块内回车保持 4 空格', async () => {
    const state = await createState('def greet(name):\n    return name', 'python');
    const next = pressEnter(state);
    expect(next.doc.toString()).toBe('def greet(name):\n    return name\n    ');
  });

  it('JavaScript 缩进仍为 2 空格', async () => {
    const state = await createState('function a() {', 'javascript');
    expect(getIndentUnit(state)).toBe(2);
    const next = pressEnter(state);
    expect(next.doc.toString()).toBe('function a() {\n  ');
  });

  it('右键触发 onContextMenu，返回 true 时阻止默认菜单', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let called = 0;
    const view = new EditorView({
      state: EditorState.create({
        doc: 'const a = 1;',
        extensions: codeEditorBaseExtensions('light', {
          ...noopHooks,
          onContextMenu: (event) => {
            called += 1;
            event.preventDefault();
            return true;
          },
        }),
      }),
      parent: host,
    });
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(event);
    expect(called).toBe(1);
    expect(event.defaultPrevented).toBe(true);
    view.destroy();
    host.remove();
  });

  it('未提供 onContextMenu 时不拦截默认菜单', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const view = new EditorView({
      state: EditorState.create({
        doc: 'const a = 1;',
        extensions: codeEditorBaseExtensions('light', noopHooks),
      }),
      parent: host,
    });
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    view.destroy();
    host.remove();
  });
});
