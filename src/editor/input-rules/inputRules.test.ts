import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildExtensions } from '../schema/extensions';
import type { EditorContext } from '../types';
import { mathInlineRule } from './mathRules';

function makeContext(): EditorContext {
  return {
    getDocPath: () => null,
    resolveAssetUrl: async (src) => src,
    onOpenLink: () => undefined,
    isReader: () => false,
    colorScheme: () => 'light',
    subscribeTheme: () => () => undefined,
    notify: () => undefined,
  };
}

function makeEditor(content: unknown): Editor {
  return new Editor({
    extensions: buildExtensions(makeContext()),
    content: content as never,
  });
}

describe('tableRules', () => {
  it('3 列 2 行表格按 Enter 逐格跳格并在末格新增一行', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3' }] }] },
              ],
            },
          ],
        },
      ],
    });

    // 把光标定位到第 1 行第 3 列（"C"）
    const cPos = editor.state.doc.textContent.indexOf('C');
    expect(cPos).toBeGreaterThan(-1);
    let targetPos = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'C') {
        targetPos = pos + 1;
        return false;
      }
      return true;
    });
    editor.commands.setTextSelection(targetPos);

    const pressEnter = () => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      editor.view.someProp('handleKeyDown', (fn) => fn(editor.view, event));
    };

    // 应跳转到第 2 行第 1 列（"1"），而不是按 rowDepth 越界崩溃
    expect(pressEnter).not.toThrow();
    expect(editor.state.selection.$from.parent.textContent).toBe('1');

    // 再按两次 Enter 到第 2 行第 3 列（"3"），再按一次新增第 3 行
    pressEnter();
    expect(editor.state.selection.$from.parent.textContent).toBe('2');
    pressEnter();
    expect(editor.state.selection.$from.parent.textContent).toBe('3');
    pressEnter();
    expect(editor.state.doc.child(0).childCount).toBe(3);

    editor.destroy();
  });

  it('输入 |a|| 回车建表不抛空文本异常', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '|a||' }] }],
    });
    editor.commands.setTextSelection(5);
    expect(() => editor.commands.keyboardShortcut('Enter')).not.toThrow();
    expect(editor.state.doc.child(0).type.name).toBe('table');
    editor.destroy();
  });
});

describe('blockRules - taskListRules', () => {
  it('在已有无序列表第 2 项输入 [x] 转成任务列表且仅第 2 项勾选', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '第一项' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '[x]' }] }] },
          ],
        },
      ],
    });

    // 找到 "[x]" 结尾位置并输入空格触发 InputRule
    let endPos = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '[x]') {
        endPos = pos + node.text.length;
        return false;
      }
      return true;
    });
    expect(endPos).toBeGreaterThan(0);

    editor.view.someProp('handleTextInput', (fn) => fn(editor.view, endPos, endPos, ' ', () => editor.state.tr));

    const list = editor.state.doc.child(0);
    expect(list.type.name).toBe('taskList');
    expect(list.child(0).attrs.checked).toBe(false);
    expect(list.child(1).attrs.checked).toBe(true);
    editor.destroy();
  });
});

describe('mathRules', () => {
  it('带前导空格的行内公式可正常触发且不误伤转义或 $$', () => {
    const editor = makeEditor('<p></p>');
    const rule = mathInlineRule(editor.schema)!;
    const find = rule.find as RegExp;
    const match = find.exec('公式 $E=mc^2$');
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe('E=mc^2');

    expect(find.exec('价格 \\$100 与 \\$200')).toBeNull();
    expect(find.exec('块级 $$x$$')).toBeNull();
    editor.destroy();
  });
});


describe('blockRules - tocRule', () => {
  const typeChar = (editor: Editor, pos: number, ch: string) =>
    editor.view.someProp('handleTextInput', (fn) =>
      fn(editor.view, pos, pos, ch, () => editor.state.tr),
    );

  it('顶层段落输入 [TOC] 的最后一个括号时转换为目录块', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '[TOC' }] }],
    });
    editor.commands.setTextSelection(5);
    typeChar(editor, 5, ']');
    const doc = editor.state.doc;
    expect(doc.childCount).toBe(2);
    expect(doc.child(0).type.name).toBe('toc');
    expect(doc.child(1).type.name).toBe('paragraph');
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    editor.destroy();
  });

  it('后面已有段落时不再补空段落，光标落到后一段开头', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '[TOC' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '后文' }] },
      ],
    });
    editor.commands.setTextSelection(5);
    typeChar(editor, 5, ']');
    const doc = editor.state.doc;
    expect(doc.childCount).toBe(2);
    expect(doc.child(0).type.name).toBe('toc');
    expect(doc.child(1).textContent).toBe('后文');
    expect(editor.state.selection.$from.parent.textContent).toBe('后文');
    expect(editor.state.selection.$from.parentOffset).toBe(0);
    editor.destroy();
  });

  it('代码块里输入 [TOC] 不转换', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [{ type: 'codeBlock', content: [{ type: 'text', text: '[TOC' }] }],
    });
    editor.commands.setTextSelection(5);
    const handled = editor.view.someProp('handleTextInput', (fn) =>
      fn(editor.view, 5, 5, ']', () => editor.state.tr),
    );
    expect(handled).toBeFalsy();
    expect(editor.state.doc.child(0).type.name).toBe('codeBlock');
    expect(editor.state.doc.textContent).toBe('[TOC');
    editor.destroy();
  });

  it('表格单元格里输入 [TOC] 不转换', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: '[TOC' }] }],
                },
              ],
            },
          ],
        },
      ],
    });
    let end = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '[TOC') end = pos + node.text.length;
      return true;
    });
    expect(end).toBeGreaterThan(0);
    editor.commands.setTextSelection(end);
    const handled = editor.view.someProp('handleTextInput', (fn) =>
      fn(editor.view, end, end, ']', () => editor.state.tr),
    );
    expect(handled).toBeFalsy();
    expect(editor.state.doc.child(0).type.name).toBe('table');
    expect(editor.state.doc.textContent).toBe('[TOC');
    editor.destroy();
  });
});
