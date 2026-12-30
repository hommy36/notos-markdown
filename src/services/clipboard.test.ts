import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  saveImageFile: vi.fn(async (_docPath: string, _file: File) => 'assets/pasted.png'),
  notify: vi.fn(),
}));

vi.mock('./assetService', () => ({
  isSupportedImage: (file: File) => file.type.startsWith('image/'),
  saveImageFile: (docPath: string, file: File) => mocks.saveImageFile(docPath, file),
}));
vi.mock('../stores/toastStore', () => ({
  notify: (...args: unknown[]) => mocks.notify(...args),
}));

import { Editor } from '@tiptap/core';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { createSchema, buildExtensions } from '../editor/schema/extensions';
import type { EditorContext } from '../editor/types';
import {
  clipboardImageFiles,
  createClipboardProps,
  imageNodeAtSelection,
  insertImageAtSelection,
} from './clipboard';

const schema = createSchema();

function makeContext(): EditorContext {
  return {
    getDocPath: () => null,
    resolveAssetUrl: async (src: string) => `asset:${src}`,
    onOpenLink: () => {},
    isReader: () => false,
    colorScheme: () => 'light',
    subscribeTheme: () => () => {},
    notify: () => {},
  };
}

function stateFor(content: unknown[]): EditorState {
  const doc = schema.nodeFromJSON({ type: 'doc', content });
  return EditorState.create({ schema, doc });
}

function select(state: EditorState, from: number, to = from): EditorState {
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
}

function mount(content: unknown) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, extensions: buildExtensions(makeContext()), content: content as never });
  return {
    editor,
    destroy: () => {
      editor.destroy();
      element.remove();
    },
  };
}

describe('imageNodeAtSelection', () => {
  it('空段落插入块级图片', () => {
    const state = stateFor([{ type: 'paragraph' }]);
    expect(imageNodeAtSelection(state, 'a.png', '图')!.type.name).toBe('image');
  });

  it('非空段落光标处插入行内图片', () => {
    const state = select(
      stateFor([{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }]),
      6,
    );
    const node = imageNodeAtSelection(state, 'a.png', '图')!;
    expect(node.type.name).toBe('imageInline');
    expect(node.attrs.src).toBe('a.png');
    expect(node.attrs.alt).toBe('图');
  });

  it('标题内插入行内图片', () => {
    const state = select(
      stateFor([
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] },
      ]),
      3,
    );
    expect(imageNodeAtSelection(state, 'a.png', '图')!.type.name).toBe('imageInline');
  });

  it('代码块内不插行内图片', () => {
    const state = select(
      stateFor([
        { type: 'codeBlock', attrs: { lang: null }, content: [{ type: 'text', text: 'code' }] },
      ]),
      3,
    );
    expect(imageNodeAtSelection(state, 'a.png', '图')!.type.name).toBe('image');
  });

  it('跨段选区仍插块级图片', () => {
    const state = select(
      stateFor([
        { type: 'paragraph', content: [{ type: 'text', text: 'aaa' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'bbb' }] },
      ]),
      2,
      8,
    );
    expect(imageNodeAtSelection(state, 'a.png', '图')!.type.name).toBe('image');
  });
});

describe('insertImageAtSelection', () => {
  it('在非空段落插入行内图片，且不继承光标处的行内代码标记', () => {
    const mounted = mount({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'abc', marks: [{ type: 'code' }] }],
        },
      ],
    });
    const { editor } = mounted;
    editor.commands.setTextSelection(4);

    const ok = insertImageAtSelection(editor.view, 'assets/a.png', '图');
    expect(ok).toBe(true);
    const paragraph = editor.state.doc.child(0);
    expect(paragraph.type.name).toBe('paragraph');
    expect(paragraph.childCount).toBe(2);
    expect(paragraph.child(1).type.name).toBe('imageInline');
    expect(paragraph.child(1).attrs.src).toBe('assets/a.png');
    expect(paragraph.child(1).attrs.alt).toBe('图');
    expect(paragraph.child(1).marks.length).toBe(0);
    expect(editor.state.selection.from).toBe(5);

    mounted.destroy();
  });

  it('空段落插入块级图片', () => {
    const mounted = mount({ type: 'doc', content: [{ type: 'paragraph' }] });
    const { editor } = mounted;
    editor.commands.setTextSelection(1);

    expect(insertImageAtSelection(editor.view, 'assets/a.png', '图')).toBe(true);
    const names: string[] = [];
    editor.state.doc.forEach((child) => names.push(child.type.name));
    expect(names).toContain('image');
    expect(names).not.toContain('imageInline');
    expect(mocks.notify).not.toHaveBeenCalled();

    mounted.destroy();
  });

  it('选中代码块时把图片插到代码块之后，而不是替换代码块', () => {
    const mounted = mount({
      type: 'doc',
      content: [
        { type: 'codeBlock', attrs: { lang: 'python' }, content: [{ type: 'text', text: 'x = 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
      ],
    });
    const { editor } = mounted;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));

    const ok = insertImageAtSelection(editor.view, 'assets/a.png', '图');
    expect(ok).toBe(true);
    const names: string[] = [];
    editor.state.doc.forEach((child) => names.push(child.type.name));
    expect(names).toEqual(['codeBlock', 'image', 'paragraph']);
    expect(editor.state.doc.child(0).textContent).toBe('x = 1');
    expect(editor.state.doc.child(1).attrs.src).toBe('assets/a.png');
    expect(editor.state.doc.child(2).textContent).toBe('after');

    mounted.destroy();
  });

  it('选中块级图片时保留原图并把新图插在它后面', () => {
    const mounted = mount({
      type: 'doc',
      content: [
        { type: 'image', attrs: { src: 'old.png', alt: '旧图', title: null } },
        { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
      ],
    });
    const { editor } = mounted;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));

    expect(insertImageAtSelection(editor.view, 'assets/new.png', '新图')).toBe(true);
    const names: string[] = [];
    editor.state.doc.forEach((child) => names.push(child.type.name));
    expect(names).toEqual(['image', 'image', 'paragraph']);
    expect(editor.state.doc.child(0).attrs.src).toBe('old.png');
    expect(editor.state.doc.child(1).attrs.src).toBe('assets/new.png');

    mounted.destroy();
  });
});

describe('createClipboardProps.handlePaste', () => {
  it('在非空段落粘贴图片时插入行内图片', async () => {
    mocks.saveImageFile.mockClear();
    mocks.saveImageFile.mockResolvedValueOnce('assets/pasted.png');
    const mounted = mount({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ab' }] }],
    });
    const { editor } = mounted;
    editor.commands.setTextSelection(3);

    const props = createClipboardProps({ getDocPath: () => 'D:/ws/a.md' });
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' });
    const files = { length: 1, item: (index: number) => (index === 0 ? file : null) };
    const preventDefault = vi.fn();
    const handled = props.handlePaste!(
      editor.view,
      { clipboardData: { files }, preventDefault } as unknown as ClipboardEvent,
      null as never,
    );
    expect(handled).toBe(true);
    expect(preventDefault).toHaveBeenCalled();
    expect(mocks.saveImageFile).toHaveBeenCalledWith('D:/ws/a.md', file);

    await vi.waitFor(() => expect(editor.state.doc.child(0).childCount).toBe(2));
    const paragraph = editor.state.doc.child(0);
    expect(paragraph.child(1).type.name).toBe('imageInline');
    expect(paragraph.child(1).attrs.src).toBe('assets/pasted.png');
    expect(paragraph.child(1).attrs.alt).toBe('shot');
    expect(mocks.notify).not.toHaveBeenCalled();

    mounted.destroy();
  });

  it('粘贴 .svg 文件时按图片处理并插入', async () => {
    mocks.saveImageFile.mockClear();
    mocks.saveImageFile.mockResolvedValueOnce('assets/icon.svg');
    const mounted = mount({ type: 'doc', content: [{ type: 'paragraph' }] });
    const { editor } = mounted;
    editor.commands.setTextSelection(1);

    const props = createClipboardProps({ getDocPath: () => 'D:/ws/a.md' });
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], 'icon.svg', {
      type: 'image/svg+xml',
    });
    const files = { length: 1, item: (index: number) => (index === 0 ? file : null) };
    const preventDefault = vi.fn();
    const handled = props.handlePaste!(
      editor.view,
      { clipboardData: { files }, preventDefault } as unknown as ClipboardEvent,
      null as never,
    );
    expect(handled).toBe(true);
    expect(preventDefault).toHaveBeenCalled();
    expect(mocks.saveImageFile).toHaveBeenCalledWith('D:/ws/a.md', file);

    await vi.waitFor(() => expect(editor.state.doc.child(0).type.name).toBe('image'));
    expect(editor.state.doc.child(0).attrs.src).toBe('assets/icon.svg');
    expect(editor.state.doc.child(0).attrs.alt).toBe('icon');

    mounted.destroy();
  });

  it('正文区粘贴 image/svg+xml 与完整 <svg> 文本均转为 SVG 文件，代码块内不劫持纯文本', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    const emptyFiles = { length: 0, item: () => null };
    const svgTypeData = {
      files: emptyFiles,
      getData: (type: string) => (type === 'image/svg+xml' ? svg : ''),
    } as unknown as DataTransfer;
    const extractedFromMime = clipboardImageFiles(svgTypeData, { allowSvgMarkupText: false });
    expect(extractedFromMime).toHaveLength(1);
    expect(extractedFromMime[0].type).toBe('image/svg+xml');
    expect(extractedFromMime[0].name).toBe('image.svg');

    const textOnlyData = {
      files: emptyFiles,
      getData: (type: string) => (type === 'text/plain' ? svg : ''),
    } as unknown as DataTransfer;
    expect(clipboardImageFiles(textOnlyData, { allowSvgMarkupText: true })).toHaveLength(1);
    expect(clipboardImageFiles(textOnlyData, { allowSvgMarkupText: false })).toHaveLength(0);

    mocks.saveImageFile.mockClear();
    mocks.saveImageFile.mockResolvedValueOnce('assets/pasted.svg');
    const mountedBody = mount({ type: 'doc', content: [{ type: 'paragraph' }] });
    mountedBody.editor.commands.setTextSelection(1);
    const props = createClipboardProps({ getDocPath: () => 'D:/ws/a.md' });
    const preventBody = vi.fn();
    expect(
      props.handlePaste!(
        mountedBody.editor.view,
        { clipboardData: textOnlyData, preventDefault: preventBody } as unknown as ClipboardEvent,
        null as never,
      ),
    ).toBe(true);
    expect(preventBody).toHaveBeenCalled();
    await vi.waitFor(() => expect(mountedBody.editor.state.doc.child(0).type.name).toBe('image'));
    mountedBody.destroy();

    mocks.saveImageFile.mockClear();
    const mountedCode = mount({
      type: 'doc',
      content: [{ type: 'codeBlock', attrs: { lang: 'xml' }, content: [{ type: 'text', text: 'x' }] }],
    });
    mountedCode.editor.commands.setTextSelection(2);
    const preventCode = vi.fn();
    expect(
      props.handlePaste!(
        mountedCode.editor.view,
        { clipboardData: textOnlyData, preventDefault: preventCode } as unknown as ClipboardEvent,
        null as never,
      ),
    ).toBe(false);
    expect(preventCode).not.toHaveBeenCalled();
    expect(mocks.saveImageFile).not.toHaveBeenCalled();
    mountedCode.destroy();
  });
});
