import { create } from 'zustand';
import type { ViewMode } from './documentsStore';
import { NARROW_WINDOW_BREAKPOINT } from '../utils/viewport';

export interface PaneLeaf {
  kind: 'pane';
  id: string;
  tabIds: string[];
  activeTabId: string | null;
  viewModes: Record<string, ViewMode>;
}

/** AI 窗格：分屏树里的特殊叶子，不承载文档标签，全应用最多一个。 */
export interface PaneAi {
  kind: 'ai';
  id: string;
}

export interface PaneSplit {
  kind: 'split';
  id: string;
  direction: 'row' | 'column';
  children: PaneTree[];
  sizes: number[];
}

export type PaneTree = PaneLeaf | PaneAi | PaneSplit;

export type PaneDirection = 'row' | 'column';

/** AI 窗格的固定 id（每个布局最多一个 AI 窗格）。 */
export const AI_PANE_ID = 'ai_pane';

interface PanesState {
  root: PaneTree;
  activePaneId: string;
  init(): void;
  setActivePane(paneId: string): void;
  openTab(docId: string, paneId?: string): void;
  closeTab(paneId: string, docId: string): void;
  activate(paneId: string, docId: string): void;
  setViewMode(paneId: string, docId: string, mode: ViewMode): void;
  viewMode(paneId: string, docId: string): ViewMode;
  split(paneId: string, docId: string, direction: PaneDirection): void;
  closePane(paneId: string): void;
  /** 在活动文档窗格右侧放入 AI 窗格（已存在时不做任何事）。 */
  openAiPane(): void;
  /** 从布局中移除 AI 窗格。 */
  closeAiPane(): void;
  toggleAiPane(): void;
  moveTab(fromPaneId: string, toPaneId: string, docId: string, index?: number): void;
  reorderTab(paneId: string, docId: string, toIndex: number): void;
  setSizes(splitId: string, sizes: number[]): void;
  /** 用恢复出来的窗格树整体替换当前布局（启动恢复会话时使用）。 */
  hydrate(root: PaneTree, activePaneId?: string): void;
  paneIds(): string[];
  panesOf(docId: string): string[];
  paneOf(docId: string): string | null;
}

let seq = 0;
const nextId = (prefix: string) => prefix + '_' + (seq++).toString(36);

function emptyPane(): PaneLeaf {
  return { kind: 'pane', id: nextId('pane'), tabIds: [], activeTabId: null, viewModes: {} };
}

export function findPane(node: PaneTree, paneId: string): PaneLeaf | null {
  if (node.kind === 'pane') return node.id === paneId ? node : null;
  if (node.kind === 'split') {
    for (const child of node.children) {
      const hit = findPane(child, paneId);
      if (hit) return hit;
    }
  }
  return null;
}

/** 查找布局中的 AI 窗格。 */
export function findAiPane(node: PaneTree): PaneAi | null {
  if (node.kind === 'ai') return node;
  if (node.kind === 'split') {
    for (const child of node.children) {
      const hit = findAiPane(child);
      if (hit) return hit;
    }
  }
  return null;
}

export function hasAiPane(node: PaneTree): boolean {
  return findAiPane(node) !== null;
}

/** 收集全部文档窗格（不含 AI 窗格）。 */
export function collectPanes(node: PaneTree, out: PaneLeaf[] = []): PaneLeaf[] {
  if (node.kind === 'pane') out.push(node);
  else if (node.kind === 'split') node.children.forEach((c) => collectPanes(c, out));
  return out;
}

/**
 * 宽窗渲染用：若布局里有 AI 窗格，返回去掉它的文档布局（尺寸按比例重新分配），
 * 让窄窗只把 AI 作为悬浮层显示，不影响底层文档窗格占满宽度。
 */
export function withoutAiPane(node: PaneTree): PaneTree | null {
  const ai = findAiPane(node);
  if (!ai) return node;
  const stripped = removeLeaf(node, ai.id);
  return stripped && collectPanes(stripped).length > 0 ? stripped : null;
}

/** 分隔条拖动时的最小像素尺寸：AI 窗格与文档窗格分别限制宽度（row）/高度（column）。 */
export function paneMinSize(node: PaneTree, direction: PaneDirection): number {
  if (hasAiPane(node)) return direction === 'row' ? 300 : 220;
  return direction === 'row' ? 280 : 160;
}

function mapTree(node: PaneTree, fn: (n: PaneTree) => PaneTree): PaneTree {
  if (node.kind === 'split') {
    // 分屏节点同样交给 fn（setSizes 依赖它修改 sizes）；updateLeaf 只匹配叶子，不受影响
    const mapped: PaneTree = { ...node, children: node.children.map((c) => mapTree(c, fn)) };
    return fn(mapped);
  }
  return fn(node);
}

function updateLeaf(root: PaneTree, paneId: string, fn: (leaf: PaneLeaf) => PaneLeaf): PaneTree {
  return mapTree(root, (n) => (n.kind === 'pane' && n.id === paneId ? fn(n) : n));
}

function replaceLeafWithSplit(
  node: PaneTree,
  paneId: string,
  direction: PaneDirection,
  create: (leaf: PaneLeaf) => PaneTree,
): PaneTree {
  if (node.kind === 'pane') {
    if (node.id !== paneId) return node;
    const right = create(node);
    return {
      kind: 'split',
      id: nextId('split'),
      direction,
      children: [node, right],
      sizes: [50, 50],
    };
  }
  if (node.kind === 'split') {
    return {
      ...node,
      children: node.children.map((c) => replaceLeafWithSplit(c, paneId, direction, create)),
    };
  }
  return node;
}

function removeLeaf(node: PaneTree, paneId: string): PaneTree | null {
  if (node.kind === 'pane' || node.kind === 'ai') return node.id === paneId ? null : node;
  const children: PaneTree[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, i) => {
    const next = removeLeaf(child, paneId);
    if (next) {
      children.push(next);
      sizes.push(node.sizes[i] ?? 50);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return { ...node, children, sizes: sizes.map((s) => (s / total) * 100) };
}

function firstPaneId(node: PaneTree): string {
  return collectPanes(node)[0]?.id ?? '';
}

export const usePanesStore = create<PanesState>()((set, get) => ({
  root: emptyPane(),
  activePaneId: '',
  init() {
    const root = get().root;
    set({ activePaneId: firstPaneId(root) });
  },
  setActivePane(paneId) {
    // AI 窗格不成为活动窗格：activePaneId 始终指向文档窗格，避免快捷键 / 大纲 / AI 上下文失去目标文档
    if (!findPane(get().root, paneId)) return;
    set({ activePaneId: paneId });
  },
  openTab(docId, paneId) {
    const state = get();
    const current = findPane(state.root, state.activePaneId) ? state.activePaneId : firstPaneId(state.root);
    const targetId = paneId ?? current;
    const leaf = findPane(state.root, targetId);
    if (!leaf) return;
    if (leaf.tabIds.includes(docId)) {
      set({ root: updateLeaf(state.root, targetId, (l) => ({ ...l, activeTabId: docId })), activePaneId: targetId });
      return;
    }
    set({
      root: updateLeaf(state.root, targetId, (l) => ({
        ...l,
        tabIds: [...l.tabIds, docId],
        activeTabId: docId,
        viewModes: { ...l.viewModes, [docId]: l.viewModes[docId] ?? 'edit' },
      })),
      activePaneId: targetId,
    });
  },
  closeTab(paneId, docId) {
    const state = get();
    const leaf = findPane(state.root, paneId);
    if (!leaf) return;
    const index = leaf.tabIds.indexOf(docId);
    if (index < 0) return;
    const tabIds = leaf.tabIds.filter((id) => id !== docId);
    const viewModes = { ...leaf.viewModes };
    delete viewModes[docId];
    let activeTabId = leaf.activeTabId;
    if (activeTabId === docId) {
      activeTabId = tabIds[Math.min(index, tabIds.length - 1)] ?? null;
    }
    set({ root: updateLeaf(state.root, paneId, () => ({ ...leaf, tabIds, activeTabId, viewModes })) });
  },
  activate(paneId, docId) {
    if (!findPane(get().root, paneId)) return;
    set({ root: updateLeaf(get().root, paneId, (l) => ({ ...l, activeTabId: docId })), activePaneId: paneId });
  },
  setViewMode(paneId, docId, mode) {
    set({
      root: updateLeaf(get().root, paneId, (l) => ({ ...l, viewModes: { ...l.viewModes, [docId]: mode } })),
    });
  },
  viewMode(paneId, docId) {
    return findPane(get().root, paneId)?.viewModes[docId] ?? 'edit';
  },
  split(paneId, docId, direction) {
    const state = get();
    const leaf = findPane(state.root, paneId);
    if (!leaf) return;
    const next = emptyPane();
    next.tabIds = [docId];
    next.activeTabId = docId;
    next.viewModes = { [docId]: 'edit' };
    const root = replaceLeafWithSplit(state.root, paneId, direction, () => next);
    set({ root, activePaneId: next.id });
  },
  closePane(paneId) {
    const state = get();
    if (!findPane(state.root, paneId)) {
      if (findAiPane(state.root)?.id === paneId) get().closeAiPane();
      return;
    }
    if (collectPanes(state.root).length <= 1) {
      // 最后一个窗格：清空其标签
      set({ root: updateLeaf(state.root, paneId, (l) => ({ ...l, tabIds: [], activeTabId: null, viewModes: {} })) });
      return;
    }
    const root = removeLeaf(state.root, paneId);
    if (!root) return;
    set({ root, activePaneId: firstPaneId(root) });
  },
  openAiPane() {
    const state = get();
    if (findAiPane(state.root)) return;
    if (collectPanes(state.root).length === 0) return;
    // AI 始终停靠在布局最右侧、占满整列高度（无论当前文档分屏多复杂），关闭后原布局原样还原
    // 目标宽度约 400px：宽窗按当前窗口宽度换算成百分比并限制在 22%–40%；窄窗只显示悬浮层，
    // 这里先记 28%，之后窗口拉宽时 AI 窗格宽度接近宽屏默认值
    const width = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1400;
    const narrow = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < NARROW_WINDOW_BREAKPOINT;
    const pct = narrow ? 28 : Math.max(22, Math.min(40, Math.round((400 / width) * 100)));
    const ai: PaneAi = { kind: 'ai', id: AI_PANE_ID };
    const root: PaneSplit = {
      kind: 'split',
      id: nextId('split'),
      direction: 'row',
      children: [state.root, ai],
      sizes: [100 - pct, pct],
    };
    set({ root });
  },
  closeAiPane() {
    const state = get();
    const ai = findAiPane(state.root);
    if (!ai) return;
    const root = removeLeaf(state.root, ai.id);
    if (!root) return;
    const ids = collectPanes(root).map((p) => p.id);
    const active = ids.includes(state.activePaneId) ? state.activePaneId : (ids[0] ?? '');
    set({ root, activePaneId: active });
  },
  toggleAiPane() {
    if (findAiPane(get().root)) get().closeAiPane();
    else get().openAiPane();
  },
  moveTab(fromPaneId, toPaneId, docId, index) {
    const state = get();
    if (fromPaneId === toPaneId) {
      if (typeof index === 'number') get().reorderTab(fromPaneId, docId, index);
      return;
    }
    const from = findPane(state.root, fromPaneId);
    const to = findPane(state.root, toPaneId);
    if (!from || !to || !from.tabIds.includes(docId)) return;
    const mode = from.viewModes[docId] ?? 'edit';
    let root = updateLeaf(state.root, fromPaneId, (l) => {
      const tabIds = l.tabIds.filter((id) => id !== docId);
      const viewModes = { ...l.viewModes };
      delete viewModes[docId];
      const activeTabId =
        l.activeTabId === docId ? (tabIds[tabIds.length - 1] ?? null) : l.activeTabId;
      return { ...l, tabIds, activeTabId, viewModes };
    });
    root = updateLeaf(root, toPaneId, (l) => {
      const tabIds = [...l.tabIds];
      const at = index === undefined ? tabIds.length : Math.max(0, Math.min(index, tabIds.length));
      if (!tabIds.includes(docId)) tabIds.splice(at, 0, docId);
      return { ...l, tabIds, activeTabId: docId, viewModes: { ...l.viewModes, [docId]: mode } };
    });
    set({ root, activePaneId: toPaneId });
  },
  reorderTab(paneId, docId, toIndex) {
    set({
      root: updateLeaf(get().root, paneId, (l) => {
        const from = l.tabIds.indexOf(docId);
        if (from < 0) return l;
        const tabIds = [...l.tabIds];
        tabIds.splice(from, 1);
        const at = Math.max(0, Math.min(toIndex, tabIds.length));
        tabIds.splice(at, 0, docId);
        return { ...l, tabIds };
      }),
    });
  },
  setSizes(splitId, sizes) {
    set((s) => ({
      root: mapTree(s.root, (n) => (n.kind === 'split' && n.id === splitId ? { ...n, sizes } : n)),
    }));
  },
  hydrate(root, activePaneId) {
    const ids = collectPanes(root).map((p) => p.id);
    const active = activePaneId && ids.includes(activePaneId) ? activePaneId : (ids[0] ?? '');
    set({ root, activePaneId: active });
  },
  paneIds() {
    return collectPanes(get().root).map((p) => p.id);
  },
  panesOf(docId) {
    return collectPanes(get().root)
      .filter((p) => p.tabIds.includes(docId))
      .map((p) => p.id);
  },
  paneOf(docId) {
    return collectPanes(get().root).find((p) => p.tabIds.includes(docId))?.id ?? null;
  },
}));
