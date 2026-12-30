import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorView } from '@codemirror/view';

const mocks = vi.hoisted(() => ({
  saveImageFile: vi.fn(async (..._args: unknown[]): Promise<string> => 'assets/img.png'),
  notify: vi.fn(),
}));

vi.mock('./assetService', () => ({
  saveImageFile: (...args: unknown[]) => mocks.saveImageFile(...args),
  isSupportedImage: (file: File) => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name),
}));
vi.mock('../stores/toastStore', () => ({ notify: (...args: unknown[]) => mocks.notify(...args) }));

import {
  blockPads,
  handleSourceImageDrop,
  handleSourceImagePaste,
  imageMarkdown,
  insertImagesIntoSource,
} from './sourceImageInsert';
import { imageAlt, imageFiles } from './clipboard';

interface Change {
  changes: { from: number; to: number; insert: string };
  selection: { anchor: number };
}

function makeView(initial: string, from = initial.length, to = from) {
  const view = {
    state: {
      text: initial,
      doc: {
        length: initial.length,
        sliceString(a = 0, b = initial.length) {
          return view.state.text.slice(a, b);
        },
      },
      selection: { main: { from, to } },
    },
    dom: { isConnected: true },
    pos: 0 as number | null,
    dispatches: [] as Change[],
    dispatch(tr: Change) {
      view.dispatches.push(tr);
      const text = view.state.text;
      view.state.text = text.slice(0, tr.changes.from) + tr.changes.insert + text.slice(tr.changes.to);
      view.state.doc.length = view.state.text.length;
      view.state.selection.main = { from: tr.selection.anchor, to: tr.selection.anchor };
    },
    posAtCoords(): number | null {
      return view.pos;
    },
  };
  return view;
}

const asView = (view: ReturnType<typeof makeView>) => view as unknown as EditorView;

function fileList(files: File[]): FileList {
  return { length: files.length, item: (index: number) => files[index] ?? null } as unknown as FileList;
}

function imageFile(name: string, type = 'image/png'): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

function pasteEvent(files: File[]) {
  const preventDefault = vi.fn();
  return {
    event: { clipboardData: { files: fileList(files) }, preventDefault } as unknown as ClipboardEvent,
    preventDefault,
  };
}

function dropEvent(files: File[]) {
  const preventDefault = vi.fn();
  return {
    event: {
      dataTransfer: { files: fileList(files) },
      clientX: 10,
      clientY: 20,
      preventDefault,
    } as unknown as DragEvent,
    preventDefault,
  };
}

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveImageFile.mockResolvedValue('assets/img.png');
});

describe('imageMarkdown', () => {
  it('生成标准 Markdown 图片语法并清理 alt', () => {
    expect(imageMarkdown('assets/a-1.png', 'shot')).toBe('![shot](assets/a-1.png)');
    expect(imageMarkdown('assets/a.png', 'a [b]\r\nc')).toBe('![a b c](assets/a.png)');
    expect(imageMarkdown('assets/a.png', '   ')).toBe('![image](assets/a.png)');
  });
});

describe('blockPads', () => {
  it('根据前后文是否已是空行决定补几个换行', () => {
    expect(blockPads('', '')).toEqual({ left: '', right: '' });
    expect(blockPads('a', 'b')).toEqual({ left: '\n\n', right: '\n\n' });
    expect(blockPads('a\n', 'b')).toEqual({ left: '\n', right: '\n\n' });
    expect(blockPads('a\n\n', 'b')).toEqual({ left: '', right: '\n\n' });
    expect(blockPads('a', '\nb')).toEqual({ left: '\n\n', right: '\n' });
    expect(blockPads('a', '\n\nb')).toEqual({ left: '\n\n', right: '' });
    expect(blockPads('a\n\n', '\n\nb')).toEqual({ left: '', right: '' });
  });
});

describe('imageFiles / imageAlt', () => {
  it('只保留受支持的图片文件并从文件名推导 alt', () => {
    const png = imageFile('diagram.png');
    const txt = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    expect(imageFiles(fileList([png, txt]))).toEqual([png]);
    expect(imageFiles(null)).toEqual([]);
    expect(imageAlt(imageFile('diagram.final.PNG'))).toBe('diagram.final');
    expect(imageAlt(imageFile('.png'))).toBe('image');
  });
});

describe('handleSourceImagePaste', () => {
  it('非图片粘贴不拦截', async () => {
    const view = makeView('hello');
    const { event, preventDefault } = pasteEvent([new File(['x'], 'a.txt', { type: 'text/plain' })]);
    expect(handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md')).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    await flush();
    expect(view.dispatches).toHaveLength(0);
    expect(mocks.saveImageFile).not.toHaveBeenCalled();
  });

  it('在段落中间粘贴时把图片拆成独立块并保存到资源目录', async () => {
    const view = makeView('abc', 1, 1);
    const { event, preventDefault } = pasteEvent([imageFile('截图 one.png')]);
    mocks.saveImageFile.mockResolvedValue('assets/doc-1.png');
    expect(handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md')).toBe(true);
    expect(preventDefault).toHaveBeenCalled();
    await flush();
    expect(mocks.saveImageFile).toHaveBeenCalledWith('D:/ws/doc.md', expect.any(File));
    expect(view.state.text).toBe('a\n\n![截图 one](assets/doc-1.png)\n\nbc');
    const expectedCaret = 'a\n\n![截图 one](assets/doc-1.png)'.length;
    expect(view.state.selection.main).toEqual({ from: expectedCaret, to: expectedCaret });
  });

  it('替换选中的文本并保证图片前后有空行', async () => {
    const view = makeView('abcDEF', 3, 6);
    const { event } = pasteEvent([imageFile('a.png')]);
    mocks.saveImageFile.mockResolvedValue('assets/a.png');
    handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md');
    await flush();
    expect(view.state.text).toBe('abc\n\n![a](assets/a.png)');
  });

  it('空文档粘贴时直接插入，不产生多余空行', async () => {
    const view = makeView('', 0, 0);
    const { event } = pasteEvent([imageFile('a.png')]);
    mocks.saveImageFile.mockResolvedValue('assets/a.png');
    handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md');
    await flush();
    expect(view.state.text).toBe('![a](assets/a.png)');
  });

  it('多张图片依次插入，各自独占一个块', async () => {
    const view = makeView('', 0, 0);
    const { event } = pasteEvent([imageFile('one.png'), imageFile('two.jpg', 'image/jpeg')]);
    mocks.saveImageFile.mockResolvedValueOnce('assets/one.png').mockResolvedValueOnce('assets/two.jpg');
    handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md');
    await flush();
    expect(view.state.text).toBe('![one](assets/one.png)\n\n![two](assets/two.jpg)');
    expect(view.state.selection.main.from).toBe(view.state.text.length);
  });

  it('文档未保存时提示先保存，不落盘也不修改文本', async () => {
    const view = makeView('abc');
    const { event } = pasteEvent([imageFile('a.png')]);
    handleSourceImagePaste(event, asView(view), () => null);
    await flush();
    expect(mocks.notify).toHaveBeenCalledWith('请先保存文档，再插入图片', 'error');
    expect(mocks.saveImageFile).not.toHaveBeenCalled();
    expect(view.state.text).toBe('abc');
  });

  it('单张图片保存失败只提示错误，其余图片继续插入', async () => {
    const view = makeView('', 0, 0);
    const { event } = pasteEvent([imageFile('bad.png'), imageFile('good.png')]);
    mocks.saveImageFile.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce('assets/good.png');
    handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md');
    await flush();
    expect(mocks.notify).toHaveBeenCalledWith('图片保存失败：Error: disk full', 'error');
    expect(view.state.text).toBe('![good](assets/good.png)');
  });

  it('保存期间面板已销毁时放弃插入', async () => {
    let resolveSave: (value: string) => void = () => undefined;
    mocks.saveImageFile.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const view = makeView('abc', 3, 3);
    const { event } = pasteEvent([imageFile('a.png')]);
    handleSourceImagePaste(event, asView(view), () => 'D:/ws/doc.md');
    view.dom.isConnected = false;
    resolveSave('assets/a.png');
    await flush();
    expect(view.dispatches).toHaveLength(0);
  });
});

describe('handleSourceImageDrop', () => {
  it('在落点所在段落插入独立图片块', async () => {
    const view = makeView('abcdef', 0, 0);
    view.pos = 2;
    const { event, preventDefault } = dropEvent([imageFile('drop.png')]);
    mocks.saveImageFile.mockResolvedValue('assets/drop.png');
    expect(handleSourceImageDrop(event, asView(view), () => 'D:/ws/doc.md')).toBe(true);
    expect(preventDefault).toHaveBeenCalled();
    await flush();
    expect(view.state.text).toBe('ab\n\n![drop](assets/drop.png)\n\ncdef');
  });

  it('落点无法解析时退回到当前光标', async () => {
    const view = makeView('abcdef', 4, 4);
    view.pos = null;
    const { event } = dropEvent([imageFile('drop.png')]);
    mocks.saveImageFile.mockResolvedValue('assets/drop.png');
    handleSourceImageDrop(event, asView(view), () => 'D:/ws/doc.md');
    await flush();
    expect(view.state.text).toBe('abcd\n\n![drop](assets/drop.png)\n\nef');
  });

  it('非图片拖放不拦截', () => {
    const view = makeView('abc');
    const { event, preventDefault } = dropEvent([new File(['x'], 'a.txt', { type: 'text/plain' })]);
    expect(handleSourceImageDrop(event, asView(view), () => 'D:/ws/doc.md')).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe('insertImagesIntoSource', () => {
  it('插入位置超出当前文档长度时夹回末尾', async () => {
    const view = makeView('ab', 2, 2);
    mocks.saveImageFile.mockResolvedValue('assets/x.png');
    await insertImagesIntoSource(asView(view), [imageFile('x.png')], { from: 99, to: 120 }, () => 'D:/ws/doc.md');
    expect(view.state.text).toBe('ab\n\n![x](assets/x.png)');
  });
});
