import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  writeMarkdownAtomic: vi.fn(
    async (
      ..._args: unknown[]
    ): Promise<{ mtime_ms: number; conflict?: { disk_mtime_ms: number } }> => ({ mtime_ms: 200 }),
  ),
}));

vi.mock('./ipc', () => ({
  ipc: {
    pickOpenFile: vi.fn(async () => null),
    pickOpenFolder: vi.fn(async () => null),
    pickSaveMarkdown: vi.fn(async () => null),
    writeMarkdownAtomic: (...args: unknown[]) => mocks.writeMarkdownAtomic(...args),
    watchPath: vi.fn(async () => undefined),
    unwatchPath: vi.fn(async () => undefined),
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

const composing = vi.hoisted(() => ({ value: false }));
vi.mock('./editorRegistry', () => ({
  getActiveEditor: () => (composing.value ? { view: { composing: true } } : null),
}));

import { parseText } from './markdownBridge';
import { AUTO_SAVE_DELAY, saveDocument, startAutoSave } from './documentService';
import { useDocumentsStore, type DocumentSession } from '../stores/documentsStore';
import { useSettingsStore } from '../stores/settingsStore';

let stop: (() => void) | null = null;

function addDoc(id: string, overrides: Partial<DocumentSession> = {}): DocumentSession {
  const text = '# 标题\n\n正文\n';
  const parsed = parseText(text);
  const session: DocumentSession = {
    id,
    path: 'D:/ws/' + id + '.md',
    title: id + '.md',
    diskMtime: 100,
    dirty: false,
    version: 0,
    text,
    docJSON: parsed.docJSON,
    pmStale: false,
    textStale: false,
    snapshots: parsed.snapshots,
    style: { ...parsed.style, bom: false, eol: 'lf' },
    conflict: null,
    deletedOnDisk: false,
    ...overrides,
  };
  useDocumentsStore.getState().add(session);
  return session;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.writeMarkdownAtomic.mockClear();
  mocks.writeMarkdownAtomic.mockResolvedValue({ mtime_ms: 200 });
  composing.value = false;
  const store = useDocumentsStore.getState();
  for (const id of Object.keys(store.documents)) store.remove(id);
  useSettingsStore.getState().set('autoSave', true);
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
});

describe('自动保存', () => {
  it('停止输入后自动写入磁盘并清除未保存标记', async () => {
    addDoc('a');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('a', '# 标题\n\n改过了\n');

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY - 100);
    expect(mocks.writeMarkdownAtomic).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
    const [path, text, expected] = mocks.writeMarkdownAtomic.mock.calls[0]!;
    expect(path).toBe('D:/ws/a.md');
    expect(String(text)).toContain('改过了');
    expect(expected).toBe(100);

    const doc = useDocumentsStore.getState().get('a')!;
    expect(doc.dirty).toBe(false);
    expect(doc.diskMtime).toBe(200);
  });

  it('连续输入会重置静默计时，只在最后一次编辑后保存一次', async () => {
    addDoc('b');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('b', 'first');
    await vi.advanceTimersByTimeAsync(800);
    useDocumentsStore.getState().writeText('b', 'second');
    await vi.advanceTimersByTimeAsync(800);
    expect(mocks.writeMarkdownAtomic).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
    expect(String(mocks.writeMarkdownAtomic.mock.calls[0]![1])).toBe('second');
  });

  it('关闭自动保存后不写入，重新开启会补存未保存文档', async () => {
    useSettingsStore.getState().set('autoSave', false);
    addDoc('c');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('c', 'x');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY * 2);
    expect(mocks.writeMarkdownAtomic).not.toHaveBeenCalled();

    useSettingsStore.getState().set('autoSave', true);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
  });

  it('未命名、冲突与磁盘已删除的文档不自动保存', async () => {
    addDoc('untitled', { path: null });
    addDoc('conflict', { conflict: { diskMtime: 999 } });
    addDoc('deleted', { deletedOnDisk: true });
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('untitled', 'x');
    useDocumentsStore.getState().writeText('conflict', 'x');
    useDocumentsStore.getState().writeText('deleted', 'x');

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY * 2);
    expect(mocks.writeMarkdownAtomic).not.toHaveBeenCalled();
  });

  it('保存遇到磁盘冲突时标记冲突且不再自动重试', async () => {
    mocks.writeMarkdownAtomic.mockResolvedValueOnce({
      mtime_ms: 200,
      conflict: { disk_mtime_ms: 9999 },
    });
    addDoc('d');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('d', 'x');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);

    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
    const doc = useDocumentsStore.getState().get('d')!;
    expect(doc.dirty).toBe(true);
    expect(doc.conflict).toEqual({ diskMtime: 9999 });

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY * 3);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
  });

  it('保存失败后不自动重试，直到用户再次编辑', async () => {
    mocks.writeMarkdownAtomic.mockRejectedValueOnce(new Error('disk full'));
    addDoc('e');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('e', 'x');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
    expect(useDocumentsStore.getState().get('e')!.dirty).toBe(true);

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY * 3);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);

    useDocumentsStore.getState().writeText('e', 'retry');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(2);
  });

  it('输入法组合期间暂缓保存，组合结束后再写入', async () => {
    addDoc('f');
    stop = startAutoSave();
    composing.value = true;
    useDocumentsStore.getState().writeText('f', 'ni');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).not.toHaveBeenCalled();

    composing.value = false;
    await vi.advanceTimersByTimeAsync(700);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
  });

  it('保存进行中又有新编辑时，本次保存不标记已保存并在之后补存最新内容', async () => {
    let release: ((value: { mtime_ms: number }) => void) | null = null;
    mocks.writeMarkdownAtomic.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    addDoc('g');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('g', 'first');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);
    expect(String(mocks.writeMarkdownAtomic.mock.calls[0]![1])).toBe('first');

    useDocumentsStore.getState().writeText('g', 'second');
    await vi.advanceTimersByTimeAsync(200);
    release!({ mtime_ms: 200 });
    await vi.advanceTimersByTimeAsync(20);
    // 第一次保存返回的是旧内容，文档必须仍为未保存
    expect(useDocumentsStore.getState().get('g')!.dirty).toBe(true);

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 100);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(2);
    expect(String(mocks.writeMarkdownAtomic.mock.calls[1]![1])).toBe('second');
    expect(useDocumentsStore.getState().get('g')!.dirty).toBe(false);
  });

  it('序列化结果与上次写入磁盘一致时不重复写盘，只清除未保存标记', async () => {
    addDoc('h');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('h', '第一版');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);

    useDocumentsStore.getState().writeText('h', '第二版');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(2);

    // 再触发一次保存，但内容仍是「第二版」（例如取消编辑只留下末尾占位段落）
    useDocumentsStore.getState().writeText('h', '第二版');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(2);
    const doc = useDocumentsStore.getState().get('h')!;
    expect(doc.dirty).toBe(false);
    expect(doc.diskMtime).toBe(200);
  });

  it('冲突或磁盘已删除的文档即使文本与上次保存一致也不跳过写盘', async () => {
    addDoc('i');
    stop = startAutoSave();
    useDocumentsStore.getState().writeText('i', '第一版');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY + 50);
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(1);

    // 文本未变但已被标记冲突：手动保存必须真正走写盘流程
    useDocumentsStore.getState().writeText('i', '第一版');
    useDocumentsStore.getState().update('i', { conflict: { diskMtime: 900 } });
    await saveDocument('i');
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(2);

    // 文本未变但磁盘文件已被删除：同样不能跳过
    useDocumentsStore.getState().writeText('i', '第一版');
    useDocumentsStore.getState().update('i', { deletedOnDisk: true });
    await saveDocument('i');
    expect(mocks.writeMarkdownAtomic).toHaveBeenCalledTimes(3);
  });
});
