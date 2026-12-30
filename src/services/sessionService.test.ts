import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentSession } from '../stores/documentsStore';
import { normalizePath } from '../utils/path';

const mocks = vi.hoisted(() => ({
  openFolder: vi.fn(async (..._args: unknown[]): Promise<boolean> => true),
  openPath: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
  loadChildren: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  ensureText: vi.fn((_id: string): string => ''),
  restoreDraft: vi.fn((_draft: { title: string; text: string }): string => 'draft_restored_0'),
  windowLabel: 'main',
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: mocks.windowLabel }),
}));

vi.mock('./documentService', () => ({
  openFolder: (...args: unknown[]) => mocks.openFolder(...args),
  openPath: (...args: unknown[]) => mocks.openPath(...args),
  loadChildren: (...args: unknown[]) => mocks.loadChildren(...args),
  ensureText: (id: string) => mocks.ensureText(id),
  restoreDraft: (draft: { title: string; text: string }) => mocks.restoreDraft(draft),
}));

const doc = (id: string, path: string): DocumentSession =>
  ({ id, path, title: id + '.md' } as unknown as DocumentSession);

const root = normalizePath('D:/ws');
const notes = normalizePath('D:/ws/notes');
const sub = normalizePath('D:/ws/notes/sub');
const pA = normalizePath('D:/ws/a.md');
const pB = normalizePath('D:/ws/b.md');
const pGone = normalizePath('D:/ws/gone.md');

async function load() {
  vi.resetModules();
  const snapshotMod = await import('./sessionSnapshot');
  const workspace = await import('../stores/workspaceStore');
  const panes = await import('../stores/panesStore');
  const docs = await import('../stores/documentsStore');
  const settings = await import('../stores/settingsStore');
  const svc = await import('./sessionService');
  return { svc, snapshotMod, workspace, panes, docs, settings };
}

const richSnapshot = {
  version: 1,
  workspaceRoot: 'D:/ws',
  expanded: ['D:/ws/notes/sub', 'D:/ws/notes', 'D:/ws'],
  panes: {
    kind: 'split',
    direction: 'row',
    sizes: [55, 45],
    children: [
      {
        kind: 'pane',
        tabs: [
          { path: 'D:/ws/a.md', mode: 'source' },
          { path: 'D:/ws/gone.md', mode: 'edit' },
        ],
        active: 1,
      },
      { kind: 'pane', tabs: [{ path: 'D:/ws/b.md', mode: 'read' }], active: 0 },
    ],
  },
  activePane: 1,
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.openFolder.mockResolvedValue(true);
  mocks.openPath.mockResolvedValue(null);
  mocks.loadChildren.mockResolvedValue(undefined);
  mocks.ensureText.mockReturnValue('');
  mocks.restoreDraft.mockReturnValue('draft_restored_0');
  mocks.windowLabel = 'main';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sessionService', () => {
  it('恢复结算前不写快照，避免初始空状态覆盖上次会话', async () => {
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    const raw = JSON.stringify({
      version: 1,
      workspaceRoot: null,
      expanded: [],
      panes: { kind: 'pane', tabs: [{ path: 'D:/ws/a.md', mode: 'edit' }], active: 0 },
      activePane: 0,
    });
    localStorage.setItem(key, raw);
    s.svc.persistSessionNow();
    expect(localStorage.getItem(key)).toBe(raw);
    // 跳过恢复后才把当前会话写入存储
    s.svc.skipSessionRestore();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('持续持久化在恢复结算前不会覆盖存储', async () => {
    vi.useFakeTimers();
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    const raw = JSON.stringify(richSnapshot);
    localStorage.setItem(key, raw);
    const stop = s.svc.startSessionPersistence();
    s.workspace.useWorkspaceStore.getState().select(pA);
    vi.advanceTimersByTime(500);
    expect(localStorage.getItem(key)).toBe(raw);
    stop();
  });

  it('正常启动按顺序恢复文件夹、展开目录、标签、分屏、视图模式与活动窗格', async () => {
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    localStorage.setItem(key, JSON.stringify(richSnapshot));
    mocks.openFolder.mockImplementation(async () => {
      s.workspace.useWorkspaceStore.getState().setRoot(root);
      return true;
    });
    mocks.openPath.mockImplementation(async (path: unknown) =>
      path === pA ? 'docA' : path === pB ? 'docB' : null,
    );
    s.docs.useDocumentsStore.setState({
      documents: { docA: doc('docA', pA), docB: doc('docB', pB) },
    });

    await s.svc.restoreSession();

    expect(mocks.openFolder).toHaveBeenCalledWith(root, { silent: true });
    expect(mocks.openFolder).toHaveBeenCalledTimes(1);
    // 浅层目录先于深层目录加载
    expect(mocks.loadChildren.mock.calls.map((call) => call[0])).toEqual([notes, sub]);
    expect(mocks.openPath.mock.calls.map((call) => call[0])).toEqual([pA, pGone, pB]);
    expect(mocks.openPath.mock.calls.every((call) => (call[1] as { silent?: boolean })?.silent === true)).toBe(true);
    expect(s.workspace.useWorkspaceStore.getState().expanded).toEqual({ [root]: true, [notes]: true, [sub]: true });

    const paneRoot = s.panes.usePanesStore.getState().root;
    expect(paneRoot.kind).toBe('split');
    if (paneRoot.kind === 'split') {
      expect(paneRoot.direction).toBe('row');
      expect(paneRoot.sizes).toEqual([55, 45]);
      expect(paneRoot.children[0]).toMatchObject({
        kind: 'pane',
        tabIds: ['docA'],
        activeTabId: 'docA',
        viewModes: { docA: 'source' },
      });
      expect(paneRoot.children[1]).toMatchObject({
        kind: 'pane',
        tabIds: ['docB'],
        activeTabId: 'docB',
        viewModes: { docB: 'read' },
      });
      expect(s.panes.usePanesStore.getState().activePaneId).toBe(paneRoot.children[1].id);
    }
    // 恢复结束后写回的快照不再包含缺失文件
    const rewritten = s.snapshotMod.parseSession(localStorage.getItem(key));
    expect(rewritten).toMatchObject({ workspaceRoot: root, expanded: [notes, sub], activePane: 1 });
  });

  it('工作区文件夹缺失时静默跳过并照常恢复文件标签', async () => {
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        workspaceRoot: 'D:/ghost',
        expanded: [],
        panes: { kind: 'pane', tabs: [{ path: 'D:/ws/a.md', mode: 'edit' }], active: 0 },
        activePane: 0,
      }),
    );
    mocks.openFolder.mockResolvedValue(false);
    mocks.openPath.mockImplementation(async (path: unknown) => (path === pA ? 'docA' : null));
    s.docs.useDocumentsStore.setState({ documents: { docA: doc('docA', pA) } });

    await s.svc.restoreSession();

    expect(mocks.loadChildren).not.toHaveBeenCalled();
    expect(s.workspace.useWorkspaceStore.getState().root).toBeNull();
    expect(s.panes.usePanesStore.getState().root).toMatchObject({
      kind: 'pane',
      tabIds: ['docA'],
      activeTabId: 'docA',
    });
    expect(s.snapshotMod.parseSession(localStorage.getItem(key))).toMatchObject({
      workspaceRoot: null,
      panes: { kind: 'pane', tabs: [{ path: pA, mode: 'edit' }], active: 0 },
    });
  });

  it('关闭「恢复上次会话」时不打开任何东西并清掉旧快照', async () => {
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    s.settings.useSettingsStore.getState().set('restoreSession', false);
    localStorage.setItem(key, JSON.stringify(richSnapshot));

    await s.svc.restoreSession();

    expect(mocks.openFolder).not.toHaveBeenCalled();
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('恢复中途出错也会结束等待状态', async () => {
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    localStorage.setItem(key, JSON.stringify(richSnapshot));
    mocks.openFolder.mockRejectedValue(new Error('boom'));

    await expect(s.svc.restoreSession()).rejects.toThrow('boom');

    expect(localStorage.getItem(key)).toBeNull();
    s.svc.persistSessionNow();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('附属窗口不读取也不覆盖主窗口会话快照', async () => {
    mocks.windowLabel = 'notos-abc12345';
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    const raw = JSON.stringify(richSnapshot);
    localStorage.setItem(key, raw);

    await s.svc.restoreSession();
    expect(mocks.openFolder).not.toHaveBeenCalled();
    expect(mocks.openPath).not.toHaveBeenCalled();
    s.svc.skipSessionRestore();
    s.svc.persistSessionNow();
    const stop = s.svc.startSessionPersistence();
    stop();
    expect(localStorage.getItem(key)).toBe(raw);
  });

  it('启动时能恢复未命名草稿并挂回原窗格', async () => {
    const s = await load();
    const key = s.snapshotMod.SESSION_STORAGE_KEY;
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        workspaceRoot: null,
        expanded: [],
        drafts: [{ id: 'draft_0', title: '临时想法', text: '一些未保存内容' }],
        panes: { kind: 'pane', tabs: [{ draftId: 'draft_0', mode: 'edit' }], active: 0 },
        activePane: 0,
      }),
    );

    await s.svc.restoreSession();

    expect(mocks.restoreDraft).toHaveBeenCalledWith({
      id: 'draft_0',
      title: '临时想法',
      text: '一些未保存内容',
    });
    expect(s.panes.usePanesStore.getState().root).toMatchObject({
      kind: 'pane',
      tabIds: ['draft_restored_0'],
      activeTabId: 'draft_restored_0',
    });
  });
});
