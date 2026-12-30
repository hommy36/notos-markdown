import { beforeEach, describe, expect, it } from 'vitest';
import {
  AI_PANE_ID,
  collectPanes,
  findAiPane,
  hasAiPane,
  paneMinSize,
  usePanesStore,
  withoutAiPane,
  type PaneLeaf,
  type PaneTree,
} from './panesStore';

function reset() {
  usePanesStore.setState({
    root: { kind: 'pane', id: 'pane_root', tabIds: [], activeTabId: null, viewModes: {} },
    activePaneId: 'pane_root',
  });
}

describe('panesStore', () => {
  beforeEach(reset);

  it('opens tabs and activates them', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openTab('doc2');
    const pane = collectPanes(usePanesStore.getState().root)[0];
    expect(pane.tabIds).toEqual(['doc1', 'doc2']);
    expect(pane.activeTabId).toBe('doc2');
    expect(pane.viewModes.doc2).toBe('edit');
  });

  it('does not duplicate an already open tab', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openTab('doc1');
    expect(collectPanes(usePanesStore.getState().root)[0].tabIds).toEqual(['doc1']);
  });

  it('activates the neighbour when closing the active tab', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openTab('doc2');
    store.closeTab('pane_root', 'doc2');
    const pane = collectPanes(usePanesStore.getState().root)[0];
    expect(pane.tabIds).toEqual(['doc1']);
    expect(pane.activeTabId).toBe('doc1');
  });

  it('reorders tabs', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openTab('doc2');
    store.openTab('doc3');
    store.reorderTab('pane_root', 'doc3', 0);
    expect(collectPanes(usePanesStore.getState().root)[0].tabIds).toEqual(['doc3', 'doc1', 'doc2']);
  });

  it('splits a pane and keeps the document in both panes', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.split('pane_root', 'doc1', 'row');
    const root = usePanesStore.getState().root;
    expect(root.kind).toBe('split');
    const panes = collectPanes(root);
    expect(panes).toHaveLength(2);
    expect(usePanesStore.getState().panesOf('doc1')).toHaveLength(2);
  });

  it('collapses the split when one pane is closed', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.split('pane_root', 'doc1', 'column');
    const panes = collectPanes(usePanesStore.getState().root);
    store.closePane(panes[1].id);
    expect(usePanesStore.getState().root.kind).toBe('pane');
  });

  it('moves a tab between panes and carries the view mode', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.setViewMode('pane_root', 'doc1', 'read');
    store.split('pane_root', 'doc1', 'row');
    const [left, right] = collectPanes(usePanesStore.getState().root);
    store.moveTab(left.id, right.id, 'doc1');
    const after = collectPanes(usePanesStore.getState().root);
    const target = after.find((p) => p.id === right.id);
    expect(target?.tabIds).toContain('doc1');
    expect(target?.viewModes.doc1).toBe('read');
    expect(after.find((p) => p.id === left.id)?.tabIds).not.toContain('doc1');
  });

  it('clears tabs instead of removing the last pane', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.closePane('pane_root');
    expect(collectPanes(usePanesStore.getState().root)[0].tabIds).toEqual([]);
  });

  it('resizes root and nested splits without touching other splits', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.split('pane_root', 'doc1', 'row');
    const rootAfterFirst = usePanesStore.getState().root;
    if (rootAfterFirst.kind !== 'split') throw new Error('expected split');
    store.split(collectPanes(rootAfterFirst)[1].id, 'doc1', 'column');
    const rootAfterSecond = usePanesStore.getState().root;
    if (rootAfterSecond.kind !== 'split') throw new Error('expected split');
    const nested = rootAfterSecond.children[1];
    if (nested.kind !== 'split') throw new Error('expected nested split');

    store.setSizes(rootAfterFirst.id, [68, 32]);
    store.setSizes(nested.id, [30, 70]);

    const after = usePanesStore.getState().root;
    if (after.kind !== 'split') throw new Error('expected split');
    expect(after.sizes).toEqual([68, 32]);
    expect(after.direction).toBe('row');
    const afterNested = after.children[1];
    if (afterNested.kind !== 'split') throw new Error('expected nested split');
    expect(afterNested.direction).toBe('column');
    expect(afterNested.sizes).toEqual([30, 70]);
    expect(collectPanes(after).map((p) => p.id)).toEqual(collectPanes(rootAfterSecond).map((p) => p.id));
  });

  it('openAiPane 把 AI 窗格放在文档窗格右侧，activePaneId 仍指向文档窗格', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openAiPane();
    const state = usePanesStore.getState();
    expect(state.root.kind).toBe('split');
    if (state.root.kind !== 'split') return;
    expect(state.root.direction).toBe('row');
    expect(state.root.sizes[0] + state.root.sizes[1]).toBe(100);
    expect(state.root.children[0]).toMatchObject({ kind: 'pane', id: 'pane_root' });
    expect(state.root.children[1]).toEqual({ kind: 'ai', id: AI_PANE_ID });
    expect(collectPanes(state.root)).toHaveLength(1);
    expect(state.activePaneId).toBe('pane_root');
    expect(findAiPane(state.root)?.id).toBe(AI_PANE_ID);
    expect(hasAiPane(state.root)).toBe(true);

    // AI 不能成为活动窗格
    store.setActivePane(AI_PANE_ID);
    expect(usePanesStore.getState().activePaneId).toBe('pane_root');

    // 打开新标签仍然落在文档窗格里
    store.openTab('doc2');
    expect(collectPanes(usePanesStore.getState().root)[0].tabIds).toEqual(['doc1', 'doc2']);
    expect(usePanesStore.getState().panesOf('doc2')).toEqual(['pane_root']);
  });

  it('openAiPane 幂等，closeAiPane 退出分屏并保留文档标签', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openAiPane();
    const firstRoot = usePanesStore.getState().root;
    store.openAiPane();
    expect(usePanesStore.getState().root).toBe(firstRoot);

    store.closeAiPane();
    const state = usePanesStore.getState();
    expect(state.root).toMatchObject({ kind: 'pane', id: 'pane_root', tabIds: ['doc1'], activeTabId: 'doc1' });
    expect(hasAiPane(state.root)).toBe(false);
    expect(state.activePaneId).toBe('pane_root');
  });

  it('toggleAiPane 在打开与关闭之间切换', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.toggleAiPane();
    expect(hasAiPane(usePanesStore.getState().root)).toBe(true);
    store.toggleAiPane();
    expect(hasAiPane(usePanesStore.getState().root)).toBe(false);
    expect(collectPanes(usePanesStore.getState().root)[0].tabIds).toEqual(['doc1']);
  });

  it('AI 窗格与文档分屏共存时关闭其中一个窗格不影响另一个', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openAiPane();
    store.split('pane_root', 'doc1', 'column');
    expect(collectPanes(usePanesStore.getState().root)).toHaveLength(2);
    expect(hasAiPane(usePanesStore.getState().root)).toBe(true);

    const docPane = collectPanes(usePanesStore.getState().root)[1];
    store.closePane(docPane.id);
    expect(collectPanes(usePanesStore.getState().root)).toHaveLength(1);
    expect(hasAiPane(usePanesStore.getState().root)).toBe(true);
    expect(usePanesStore.getState().activePaneId).toBe('pane_root');

    store.closePane(AI_PANE_ID);
    expect(hasAiPane(usePanesStore.getState().root)).toBe(false);
    expect(usePanesStore.getState().root.kind).toBe('pane');
  });

  it('withoutAiPane 去掉 AI 窗格并按比例重算尺寸（窄窗浮层渲染用）', () => {
    const store = usePanesStore.getState();
    store.openTab('doc1');
    store.openAiPane();
    const root = usePanesStore.getState().root;
    if (root.kind !== 'split') throw new Error('expected split');
    // 构造 row [docA, split column [docB, ai]] 的嵌套布局，验证只去掉 AI 并保留文档分屏
    store.split('pane_root', 'doc1', 'row');
    const current = usePanesStore.getState().root;
    const stripped = withoutAiPane(current);
    expect(stripped).not.toBeNull();
    expect(hasAiPane(stripped!)).toBe(false);
    expect(collectPanes(stripped!)).toHaveLength(2);
    // 无 AI 时原样返回
    const plain: PaneTree = { kind: 'pane', id: 'p', tabIds: [], activeTabId: null, viewModes: {} };
    expect(withoutAiPane(plain)).toBe(plain);
  });

  it('AI 窗格最小尺寸大于文档窗格', () => {
    const doc: PaneTree = { kind: 'pane', id: 'p', tabIds: [], activeTabId: null, viewModes: {} };
    const ai: PaneTree = { kind: 'ai', id: AI_PANE_ID };
    expect(paneMinSize(ai, 'row')).toBe(300);
    expect(paneMinSize(ai, 'column')).toBe(220);
    expect(paneMinSize(doc, 'row')).toBe(280);
    expect(paneMinSize(doc, 'column')).toBe(160);
  });

  it('hydrate 收到 AI 窗格 id 时回退到首个文档窗格', () => {
    const leaf: PaneLeaf = { kind: 'pane', id: 'pane_restore_0', tabIds: [], activeTabId: null, viewModes: {} };
    const tree: PaneTree = {
      kind: 'split',
      id: 'split_restore_0',
      direction: 'row',
      sizes: [70, 30],
      children: [leaf, { kind: 'ai', id: AI_PANE_ID }],
    };
    usePanesStore.getState().hydrate(tree, AI_PANE_ID);
    expect(usePanesStore.getState().activePaneId).toBe('pane_restore_0');
  });

  it('hydrates a restored tree and falls back to the first pane when active id is invalid', () => {
    const leaf = (id: string): PaneLeaf => ({
      kind: 'pane',
      id,
      tabIds: [],
      activeTabId: null,
      viewModes: {},
    });
    const tree: PaneTree = {
      kind: 'split',
      id: 'split_restore_0',
      direction: 'row',
      sizes: [60, 40],
      children: [leaf('pane_restore_0'), leaf('pane_restore_1')],
    };
    usePanesStore.getState().hydrate(tree, 'pane_restore_1');
    expect(usePanesStore.getState().root).toBe(tree);
    expect(usePanesStore.getState().activePaneId).toBe('pane_restore_1');

    usePanesStore.getState().hydrate(tree, 'missing');
    expect(usePanesStore.getState().activePaneId).toBe('pane_restore_0');
  });
});
