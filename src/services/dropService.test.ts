import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorView } from '@codemirror/view';
import type { DocumentSession } from '../stores/documentsStore';
import { normalizePath } from '../utils/path';

const mocks = vi.hoisted(() => ({
  openPath: vi.fn(async (..._args: unknown[]): Promise<string | null> => 'doc'),
  readBinaryBase64: vi.fn(async (..._args: unknown[]): Promise<string> => 'QUJD'),
  savePastedImage: vi.fn(
    async (..._args: unknown[]): Promise<{ rel_path: string }> => ({ rel_path: './assets/doc-1.png' }),
  ),
  notify: vi.fn(),
}));

vi.mock('./ipc', () => ({
  ipc: {
    readBinaryBase64: (...args: unknown[]) => mocks.readBinaryBase64(...args),
    savePastedImage: (...args: unknown[]) => mocks.savePastedImage(...args),
  },
}));
vi.mock('./documentService', () => ({
  openPath: (...args: unknown[]) => mocks.openPath(...args),
}));
vi.mock('../stores/toastStore', () => ({ notify: (...args: unknown[]) => mocks.notify(...args) }));
vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => path }));

import { handleDroppedPaths } from './dropService';
import {
  paneDocKey,
  registerSourceView,
  setActiveEditor,
  unregisterSourceView,
} from './editorRegistry';
import { usePanesStore } from '../stores/panesStore';
import { useDocumentsStore } from '../stores/documentsStore';
import { useSettingsStore } from '../stores/settingsStore';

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
    dispatch(tr: Change) {
      const text = view.state.text;
      view.state.text = text.slice(0, tr.changes.from) + tr.changes.insert + text.slice(tr.changes.to);
      view.state.doc.length = view.state.text.length;
      view.state.selection.main = { from: tr.selection.anchor, to: tr.selection.anchor };
    },
  };
  return view;
}

const KEY = paneDocKey('pane_src', 'doc1');

function setPane(mode: 'edit' | 'source' | 'read', view: ReturnType<typeof makeView> | null, docPath: string | null) {
  unregisterSourceView(KEY);
  usePanesStore.setState({
    root: {
      kind: 'pane',
      id: 'pane_src',
      tabIds: ['doc1'],
      activeTabId: 'doc1',
      viewModes: { doc1: mode },
    },
    activePaneId: 'pane_src',
  });
  useDocumentsStore.setState({
    documents: { doc1: { id: 'doc1', path: docPath } as unknown as DocumentSession },
  });
  if (view) registerSourceView(KEY, view as unknown as EditorView);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setActiveEditor(null);
  unregisterSourceView(KEY);
  mocks.savePastedImage.mockResolvedValue({ rel_path: './assets/doc-1.png' });
});

describe('handleDroppedPaths（源码模式）', () => {
  it('把系统拖入的图片保存到资源目录，并在源码光标处插入独立图片块', async () => {
    const view = makeView('alpha beta\n\ngamma\n', 10, 10);
    setPane('source', view, 'D:/ws/doc.md');
    const imgPath = normalizePath('D:/pics/shot.png');

    await handleDroppedPaths([imgPath]);

    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.readBinaryBase64).toHaveBeenCalledWith(imgPath);
    expect(mocks.savePastedImage).toHaveBeenCalledWith(
      'D:/ws/doc.md',
      'QUJD',
      'png',
      useSettingsStore.getState().imageTemplate,
    );
    expect(view.state.text).toBe('alpha beta\n\n![shot](./assets/doc-1.png)\n\ngamma\n');
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('文档未保存时提示先保存，不落盘也不改文本', async () => {
    const view = makeView('abc', 3, 3);
    setPane('source', view, null);

    await handleDroppedPaths([normalizePath('D:/pics/shot.png')]);

    expect(mocks.notify).toHaveBeenCalledWith('请先保存文档，再插入图片', 'error');
    expect(mocks.savePastedImage).not.toHaveBeenCalled();
    expect(view.state.text).toBe('abc');
  });

  it('多张图片依次插入，各自独占一个块', async () => {
    const view = makeView('', 0, 0);
    setPane('source', view, 'D:/ws/doc.md');
    mocks.savePastedImage
      .mockResolvedValueOnce({ rel_path: './assets/a.png' })
      .mockResolvedValueOnce({ rel_path: './assets/b.png' });

    await handleDroppedPaths([normalizePath('D:/pics/a.png'), normalizePath('D:/pics/b.png')]);

    expect(view.state.text).toBe('![a](./assets/a.png)\n\n![b](./assets/b.png)');
    expect(mocks.readBinaryBase64).toHaveBeenCalledTimes(2);
  });

  it('保存失败时提示拖入图片失败', async () => {
    const view = makeView('abc', 0, 0);
    setPane('source', view, 'D:/ws/doc.md');
    mocks.readBinaryBase64.mockRejectedValueOnce(new Error('denied'));

    await handleDroppedPaths([normalizePath('D:/pics/shot.png')]);

    expect(mocks.notify).toHaveBeenCalledWith('拖入图片失败：Error: denied', 'error');
    expect(view.state.text).toBe('abc');
  });
});

describe('handleDroppedPaths（编辑模式与 Markdown 文件）', () => {
  it('非源码模式且没有活动编辑器时沿用原提示', async () => {
    setPane('edit', null, 'D:/ws/doc.md');
    setActiveEditor(null);

    await handleDroppedPaths([normalizePath('D:/pics/shot.png')]);

    expect(mocks.notify).toHaveBeenCalledWith('请先点击要插入图片的文档', 'info');
    expect(mocks.savePastedImage).not.toHaveBeenCalled();
  });

  it('拖入 Markdown 文件仍按原逻辑打开', async () => {
    setPane('source', null, 'D:/ws/doc.md');
    const mdPath = normalizePath('D:/ws/note.md');

    await handleDroppedPaths([mdPath]);

    expect(mocks.openPath).toHaveBeenCalledWith(mdPath);
    expect(mocks.savePastedImage).not.toHaveBeenCalled();
  });

  it('支持拖入 .svg 图片文件', async () => {
    const view = makeView('', 0, 0);
    setPane('source', view, 'D:/ws/doc.md');
    mocks.savePastedImage.mockResolvedValueOnce({ rel_path: './assets/vector.svg' });
    const svgPath = normalizePath('D:/pics/vector.svg');

    await handleDroppedPaths([svgPath]);

    expect(mocks.readBinaryBase64).toHaveBeenCalledWith(svgPath);
    expect(mocks.savePastedImage).toHaveBeenCalledWith(
      'D:/ws/doc.md',
      'QUJD',
      'svg',
      useSettingsStore.getState().imageTemplate,
    );
    expect(view.state.text).toBe('![vector](./assets/vector.svg)');
  });
});
