import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildExtensions } from '../schema/extensions';
import type { EditorContext } from '../types';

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

function para(text: string) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

function typeAt(editor: Editor, pos: number, text: string, to: number = pos): void {
  editor.view.someProp('handleTextInput', (fn) => fn(editor.view, pos, to, text, () => editor.state.tr));
}

function endOfFirstParagraph(editor: Editor): number {
  // 段落节点起点 0，内容起点 1
  return 1 + editor.state.doc.child(0).textContent.length;
}

describe('inlineRules', () => {
  it('三个反引号 + 语言 + 回车 -> 带语言的代码块', () => {
    const editor = makeEditor(para('```py'));
    editor.commands.setTextSelection(endOfFirstParagraph(editor));
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.view.someProp('handleKeyDown', (fn) => fn(editor.view, event));
    expect(editor.state.doc.child(0).type.name).toBe('codeBlock');
    expect(editor.state.doc.child(0).attrs.lang).toBe('py');
    editor.destroy();
  });

  it('三个反引号 + 回车 -> 无语言代码块', () => {
    const editor = makeEditor(para('```'));
    editor.commands.setTextSelection(endOfFirstParagraph(editor));
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.view.someProp('handleKeyDown', (fn) => fn(editor.view, event));
    expect(editor.state.doc.child(0).type.name).toBe('codeBlock');
    expect(editor.state.doc.child(0).attrs.lang).toBeNull();
    editor.destroy();
  });

  it('[文本](url) -> 带链接标记的文本', () => {
    const editor = makeEditor(para('[链接](https://example.com'));
    typeAt(editor, endOfFirstParagraph(editor), ')');
    const node = editor.state.doc.child(0);
    expect(node.textContent).toBe('链接');
    expect(node.firstChild?.marks[0]?.type.name).toBe('link');
    expect(node.firstChild?.marks[0]?.attrs.href).toBe('https://example.com');
    editor.destroy();
  });

  it('[[目标]] -> wikilink 节点', () => {
    const editor = makeEditor(para('[[贝塔]'));
    typeAt(editor, endOfFirstParagraph(editor), ']');
    expect(editor.state.doc.child(0).child(0).type.name).toBe('wikilink');
    expect(editor.state.doc.child(0).child(0).attrs.target).toBe('贝塔');
    editor.destroy();
  });

  it('[[目标|别名]] -> 带别名的 wikilink 节点', () => {
    const editor = makeEditor(para('[[贝塔|别名]'));
    typeAt(editor, endOfFirstParagraph(editor), ']');
    const node = editor.state.doc.child(0).child(0);
    expect(node.type.name).toBe('wikilink');
    expect(node.attrs.alias).toBe('别名');
    editor.destroy();
  });

  it('#标签 + 空格 -> tag 节点并保留空格', () => {
    const editor = makeEditor(para('前缀 #标签'));
    typeAt(editor, endOfFirstParagraph(editor), ' ');
    const node = editor.state.doc.child(0);
    const names: string[] = [];
    node.forEach((child) => names.push(child.type.name));
    expect(names).toContain('tag');
    let tagName = '';
    node.forEach((child) => {
      if (child.type.name === 'tag') tagName = String(child.attrs.name);
    });
    expect(tagName).toBe('标签');
    expect(node.textContent).toContain('前缀 ');
    editor.destroy();
  });

  it('行内 # 不误触发（URL 片段）', () => {
    const editor = makeEditor(para('链接 https://a.com#section'));
    typeAt(editor, endOfFirstParagraph(editor), ' ');
    expect(editor.state.doc.child(0).firstChild?.type.name).toBe('text');
    editor.destroy();
  });
});

describe('autoPair', () => {
  it('输入左括号自动补右括号且光标居中', () => {
    const editor = makeEditor('<p></p>');
    editor.commands.setTextSelection(1);
    typeAt(editor, 1, '(');
    expect(editor.state.doc.textContent).toBe('()');
    expect(editor.state.selection.from).toBe(2);
    editor.destroy();
  });

  it('右侧已有同字符时跳过而不是重复插入', () => {
    const editor = makeEditor('<p>()</p>');
    editor.commands.setTextSelection(2);
    typeAt(editor, 2, ')');
    expect(editor.state.doc.textContent).toBe('()');
    expect(editor.state.selection.from).toBe(3);
    editor.destroy();
  });

  it('有选区时把选区包起来', () => {
    const editor = makeEditor('<p>ab</p>');
    editor.commands.setTextSelection({ from: 1, to: 3 });
    typeAt(editor, 1, '(', 3);
    expect(editor.state.doc.textContent).toBe('(ab)');
    editor.destroy();
  });
});
