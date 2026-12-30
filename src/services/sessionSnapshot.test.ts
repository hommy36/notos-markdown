import { describe, expect, it } from 'vitest';
import { AI_PANE_ID, type PaneTree } from '../stores/panesStore';
import { normalizePath } from '../utils/path';
import {
  buildRestoredPanes,
  captureSession,
  parseSession,
  sessionPaths,
  SESSION_VERSION,
  type SessionSnapshot,
} from './sessionSnapshot';

const docs = {
  d1: { path: 'D:/ws/a.md' },
  d2: { path: 'D:/ws/notes/b.md' },
  d3: { path: null },
};

describe('captureSession', () => {
  it('保存文件标签、视图模式、分屏结构与活动窗格，丢弃未命名文档', () => {
    const root: PaneTree = {
      kind: 'split',
      id: 'split_0',
      direction: 'row',
      sizes: [60, 40],
      children: [
        {
          kind: 'pane',
          id: 'pane_0',
          tabIds: ['d1', 'd3', 'd2'],
          activeTabId: 'd2',
          viewModes: { d1: 'source', d2: 'read', d3: 'edit' },
        },
        { kind: 'pane', id: 'pane_1', tabIds: ['d1'], activeTabId: 'd1', viewModes: { d1: 'edit' } },
      ],
    };
    const snapshot = captureSession({
      workspaceRoot: 'D:/ws',
      expanded: { 'D:/ws/notes': true, 'D:/ws/closed': false, 'D:/other/x': true },
      paneRoot: root,
      activePaneId: 'pane_1',
      docs,
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.version).toBe(SESSION_VERSION);
    expect(snapshot!.workspaceRoot).toBe('D:\\ws');
    expect(snapshot!.expanded).toEqual(['D:\\ws\\notes']);
    expect(snapshot!.activePane).toBe(1);
    expect(snapshot!.panes).toEqual({
      kind: 'split',
      direction: 'row',
      sizes: [60, 40],
      children: [
        {
          kind: 'pane',
          tabs: [
            { path: 'D:\\ws\\a.md', mode: 'source' },
            { path: 'D:\\ws\\notes\\b.md', mode: 'read' },
          ],
          active: 1,
        },
        { kind: 'pane', tabs: [{ path: 'D:\\ws\\a.md', mode: 'edit' }], active: 0 },
      ],
    });
  });

  it('捕获非空未命名草稿，丢弃空草稿，并按上限跳过超大草稿', () => {
    const root: PaneTree = {
      kind: 'pane',
      id: 'pane_0',
      tabIds: ['empty', 'draft1', 'huge'],
      activeTabId: 'draft1',
      viewModes: { empty: 'edit', draft1: 'source', huge: 'edit' },
    };
    const snapshot = captureSession({
      workspaceRoot: null,
      expanded: {},
      paneRoot: root,
      activePaneId: 'pane_0',
      docs: {
        empty: { path: null, title: '空', text: '   ' },
        draft1: { path: null, title: '临时笔记', text: '# 草稿\n正文' },
        huge: { path: null, title: '超大', text: 'a'.repeat(300 * 1024) },
      },
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.drafts).toEqual([{ id: 'draft_0', title: '临时笔记', text: '# 草稿\n正文' }]);
    expect(snapshot!.panes).toEqual({
      kind: 'pane',
      tabs: [{ draftId: 'draft_0', mode: 'source' }],
      active: 0,
    });
    expect(sessionPaths(snapshot!)).toEqual([]);
    const parsed = parseSession(JSON.stringify(snapshot));
    expect(parsed?.drafts).toEqual(snapshot!.drafts);
    const restored = buildRestoredPanes(
      parsed!,
      () => null,
      (draftId) => (draftId === 'draft_0' ? 'docDraft0' : null),
    );
    expect(restored?.root).toMatchObject({
      kind: 'pane',
      tabIds: ['docDraft0'],
      activeTabId: 'docDraft0',
      viewModes: { docDraft0: 'source' },
    });
  });

  it('没有任何可恢复内容时返回 null', () => {
    const root: PaneTree = {
      kind: 'pane',
      id: 'pane_0',
      tabIds: ['d3'],
      activeTabId: 'd3',
      viewModes: { d3: 'edit' },
    };
    expect(
      captureSession({ workspaceRoot: null, expanded: {}, paneRoot: root, activePaneId: 'pane_0', docs }),
    ).toBeNull();
  });

  it('保存与恢复布局中的 AI 窗格，activePane 下标只统计文档窗格', () => {
    const root: PaneTree = {
      kind: 'split',
      id: 'split_0',
      direction: 'row',
      sizes: [70, 30],
      children: [
        { kind: 'pane', id: 'pane_0', tabIds: ['d1'], activeTabId: 'd1', viewModes: { d1: 'edit' } },
        { kind: 'ai', id: AI_PANE_ID },
      ],
    };
    const snapshot = captureSession({
      workspaceRoot: 'D:/ws',
      expanded: {},
      paneRoot: root,
      activePaneId: 'pane_0',
      docs,
    });
    expect(snapshot!.activePane).toBe(0);
    expect(snapshot!.panes).toEqual({
      kind: 'split',
      direction: 'row',
      sizes: [70, 30],
      children: [
        { kind: 'pane', tabs: [{ path: 'D:\\ws\\a.md', mode: 'edit' }], active: 0 },
        { kind: 'ai' },
      ],
    });
    expect(sessionPaths(snapshot!)).toEqual(['D:\\ws\\a.md']);

    const parsed = parseSession(JSON.stringify(snapshot));
    expect(parsed).toEqual(snapshot);
    const restored = buildRestoredPanes(parsed!, () => 'docA');
    expect(restored).not.toBeNull();
    expect(restored!.tabCount).toBe(1);
    expect(restored!.activePaneId).toBe('pane_restore_0');
    expect(restored!.root).toMatchObject({
      kind: 'split',
      direction: 'row',
      sizes: [70, 30],
      children: [
        { kind: 'pane', tabIds: ['docA'] },
        { kind: 'ai', id: AI_PANE_ID },
      ],
    });
  });

  it('旧快照（没有 AI 节点）保持兼容', () => {
    const snapshot = {
      version: 1,
      workspaceRoot: null,
      expanded: [],
      panes: { kind: 'pane', tabs: [{ path: 'D:\\ws\\a.md', mode: 'edit' }], active: 0 },
      activePane: 0,
    };
    expect(parseSession(snapshot)).toEqual(snapshot);
  });

  it('解析时只保留一个 AI 窗格，丢弃重复项', () => {
    const parsed = parseSession({
      version: 1,
      workspaceRoot: null,
      expanded: [],
      panes: {
        kind: 'split',
        direction: 'row',
        sizes: [40, 30, 30],
        children: [
          { kind: 'pane', tabs: [{ path: 'D:\\ws\\a.md', mode: 'edit' }], active: 0 },
          { kind: 'ai' },
          { kind: 'ai' },
        ],
      },
      activePane: 0,
    });
    expect(parsed).not.toBeNull();
    const panes = parsed!.panes;
    expect(panes.kind).toBe('split');
    if (panes.kind !== 'split') return;
    expect(panes.children).toHaveLength(2);
    expect(panes.children[1]).toEqual({ kind: 'ai' });
  });

  it('只有工作区没有标签也能保存', () => {
    const root: PaneTree = { kind: 'pane', id: 'pane_0', tabIds: [], activeTabId: null, viewModes: {} };
    const snapshot = captureSession({
      workspaceRoot: 'D:/ws',
      expanded: {},
      paneRoot: root,
      activePaneId: 'pane_0',
      docs,
    });
    expect(snapshot?.workspaceRoot).toBe('D:\\ws');
  });
});

describe('parseSession', () => {
  const valid: SessionSnapshot = {
    version: 1,
    workspaceRoot: 'D:\\ws',
    expanded: [],
    panes: { kind: 'pane', tabs: [{ path: 'D:\\ws\\a.md', mode: 'source' }], active: 0 },
    activePane: 0,
  };

  it('往返 JSON 保持结构', () => {
    expect(parseSession(JSON.stringify(valid))).toEqual(valid);
  });

  it('非法输入返回 null', () => {
    expect(parseSession('')).toBeNull();
    expect(parseSession('not json')).toBeNull();
    expect(parseSession(null)).toBeNull();
    expect(parseSession({ ...valid, version: 99 })).toBeNull();
    expect(parseSession({ ...valid, panes: { kind: 'bogus' } })).toBeNull();
  });

  it('只保留工作区内的展开目录', () => {
    const parsed = parseSession({
      ...valid,
      workspaceRoot: 'D:/ws',
      expanded: ['D:/ws/notes', 'D:/ws', 'D:/other/x', 'D:/ws2', 42],
    });
    expect(parsed!.workspaceRoot).toBe(normalizePath('D:/ws'));
    expect(parsed!.expanded).toEqual([normalizePath('D:/ws/notes')]);
  });

  it('没有工作区时丢弃全部展开项', () => {
    const parsed = parseSession({ ...valid, workspaceRoot: null, expanded: ['D:/ws/notes'] });
    expect(parsed!.expanded).toEqual([]);
  });

  it('容错非法标签、视图模式与越界下标', () => {
    const parsed = parseSession({
      version: 1,
      workspaceRoot: '',
      expanded: 'oops',
      panes: {
        kind: 'pane',
        tabs: [
          { path: 'D:/ws/a.md', mode: 'bogus' },
          { path: '' },
          null,
          { path: 'D:/ws/b.md', mode: 'read' },
        ],
        active: 99,
      },
      activePane: 5,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.workspaceRoot).toBeNull();
    expect(parsed!.expanded).toEqual([]);
    expect(parsed!.panes).toEqual({
      kind: 'pane',
      tabs: [
        { path: 'D:\\ws\\a.md', mode: 'edit' },
        { path: 'D:\\ws\\b.md', mode: 'read' },
      ],
      active: 1,
    });
    expect(parsed!.activePane).toBe(0);
  });

  it('单子节点的分屏折叠成子节点', () => {
    const parsed = parseSession({
      version: 1,
      workspaceRoot: null,
      expanded: [],
      panes: {
        kind: 'split',
        direction: 'row',
        sizes: [100],
        children: [{ kind: 'pane', tabs: [{ path: 'D:\\a.md', mode: 'edit' }], active: 0 }],
      },
      activePane: 0,
    });
    expect(parsed!.panes.kind).toBe('pane');
  });
});

describe('sessionPaths', () => {
  it('按出现顺序去重（大小写不敏感）', () => {
    const snapshot: SessionSnapshot = {
      version: 1,
      workspaceRoot: null,
      expanded: [],
      panes: {
        kind: 'split',
        direction: 'row',
        sizes: [50, 50],
        children: [
          {
            kind: 'pane',
            tabs: [
              { path: 'D:\\ws\\a.md', mode: 'edit' },
              { path: 'D:\\ws\\b.md', mode: 'edit' },
            ],
            active: 0,
          },
          {
            kind: 'pane',
            tabs: [
              { path: 'd:/WS/A.md', mode: 'edit' },
              { path: 'D:\\ws\\c.md', mode: 'edit' },
            ],
            active: 2,
          },
        ],
      },
      activePane: 0,
    };
    expect(sessionPaths(snapshot)).toEqual(['D:\\ws\\a.md', 'D:\\ws\\b.md', 'D:\\ws\\c.md']);
  });
});

describe('buildRestoredPanes', () => {
  const snapshot: SessionSnapshot = {
    version: 1,
    workspaceRoot: 'D:\\ws',
    expanded: [],
    panes: {
      kind: 'split',
      direction: 'column',
      sizes: [70, 30],
      children: [
        {
          kind: 'pane',
          tabs: [
            { path: 'D:\\ws\\a.md', mode: 'source' },
            { path: 'D:\\ws\\missing.md', mode: 'edit' },
            { path: 'D:\\ws\\b.md', mode: 'read' },
          ],
          active: 2,
        },
        { kind: 'pane', tabs: [{ path: 'D:\\ws\\missing2.md', mode: 'edit' }], active: 0 },
      ],
    },
    activePane: 1,
  };

  it('按路径映射文档 id，丢弃缺失文件，活动窗格为空时回退到有标签的窗格', () => {
    const ids: Record<string, string> = { 'd:\\ws\\a.md': 'docA', 'd:\\ws\\b.md': 'docB' };
    const restored = buildRestoredPanes(snapshot, (path) => ids[path.toLowerCase()] ?? null);
    expect(restored).not.toBeNull();
    expect(restored!.tabCount).toBe(2);
    const root = restored!.root;
    expect(root.kind).toBe('split');
    if (root.kind !== 'split') return;
    expect(root.direction).toBe('column');
    expect(root.sizes).toEqual([70, 30]);
    expect(root.children[0]).toMatchObject({
      kind: 'pane',
      tabIds: ['docA', 'docB'],
      activeTabId: 'docB',
      viewModes: { docA: 'source', docB: 'read' },
    });
    expect(root.children[1]).toMatchObject({
      kind: 'pane',
      tabIds: [],
      activeTabId: null,
      viewModes: {},
    });
    expect(restored!.activePaneId).toBe((root.children[0] as { id: string }).id);
  });

  it('所有标签都找不到文档时返回 null', () => {
    expect(buildRestoredPanes(snapshot, () => null)).toBeNull();
  });

  it('恢复出的窗格 id 不与运行时生成的 id 冲突', () => {
    const restored = buildRestoredPanes(snapshot, () => 'docX');
    expect(restored).not.toBeNull();
    const collectIds = (node: unknown): string[] => {
      const n = node as { id: string; kind: string; children?: unknown[] };
      return n.kind === 'pane' ? [n.id] : (n.children ?? []).flatMap(collectIds);
    };
    for (const id of collectIds(restored!.root)) {
      expect(/^pane_[0-9a-z]+$/.test(id)).toBe(false);
      expect(/^split_[0-9a-z]+$/.test(id)).toBe(false);
    }
  });
});
