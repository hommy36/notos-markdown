import { create } from 'zustand';
import { useSettingsStore } from './settingsStore';

/** 搜索页签的一次检索请求；token 递增，用于「再次按快捷键也要重新聚焦」。 */
export interface SearchRequest {
  query: string;
  token: number;
}

interface UiState {
  settingsOpen: boolean;
  setSettingsOpen(open: boolean): void;
  /** 侧栏折叠时的悬浮临时展开状态（不持久化）。 */
  sidebarPeek: boolean;
  setSidebarPeek(open: boolean): void;
  /** 快速跳转 / 命令面板浮层（Ctrl+P / Ctrl+Shift+P）。 */
  quickOpenOpen: boolean;
  quickOpenQuery: string;
  setQuickOpenOpen(open: boolean): void;
  openQuickOpen(initialQuery?: string): void;
  toggleQuickOpen(initialQuery?: string): void;
  /** 快捷键速查表（F1 / Ctrl+Shift+/）。 */
  shortcutsOpen: boolean;
  openShortcuts(): void;
  closeShortcuts(): void;
  toggleShortcuts(): void;
  /** 文档模板选择器。 */
  templatePickerOpen: boolean;
  templateTargetDir: string | null;
  openTemplatePicker(targetDir?: string | null): void;
  closeTemplatePicker(): void;
  /** 工作区图片资产管理弹窗（B1）。 */
  assetsModalOpen: boolean;
  openAssetsModal(): void;
  closeAssetsModal(): void;
  /** 本地历史快照弹窗（C1）。 */
  historyModalPath: string | null;
  openHistoryModal(path: string): void;
  closeHistoryModal(): void;
  /** 轻量 Git 集成弹窗（C2）。 */
  gitModalOpen: boolean;
  gitModalDiffPath: string | null;
  openGitModal(diffPath?: string | null): void;
  closeGitModal(): void;
  /** 关系图谱浮层（Ctrl+G）。 */
  graphOpen: boolean;
  setGraphOpen(open: boolean): void;
  toggleGraph(): void;
  /** 文档内查找条（Ctrl+F）：编辑 / 阅读模式共用，阅读模式下为只读查找。 */
  findOpen: boolean;
  /** 查找条归属的窗格：只在发起查找的窗格里显示，避免多窗格同时冒出浮条。 */
  findPaneId: string | null;
  findToken: number;
  /** 最近一次打开查找条时要聚焦的输入框（Ctrl+F → query，Ctrl+H → replace；阅读模式忽略 replace）。 */
  findFocus: 'query' | 'replace';
  setFindOpen(open: boolean): void;
  openFind(paneId: string, focus?: 'query' | 'replace'): void;
  searchRequest: SearchRequest | null;
  /** 切到侧栏「搜索」页签并以该查询触发检索（wikilink 的 tag: 分支也走这里）。 */
  requestSearch(query: string): void;
  clearSearchRequest(): void;
}

let searchToken = 0;
let peekOpenTimer: ReturnType<typeof setTimeout> | null = null;
let peekCloseTimer: ReturnType<typeof setTimeout> | null = null;

/** 取消所有侧栏悬浮展开/收起定时器。 */
export function cancelSidebarPeekTimers(): void {
  if (peekOpenTimer !== null) {
    clearTimeout(peekOpenTimer);
    peekOpenTimer = null;
  }
  if (peekCloseTimer !== null) {
    clearTimeout(peekCloseTimer);
    peekCloseTimer = null;
  }
}

/** 立即关闭侧栏悬浮展开并清理定时器。 */
export function closeSidebarPeekImmediate(): void {
  cancelSidebarPeekTimers();
  if (useUiStore.getState().sidebarPeek) {
    useUiStore.getState().setSidebarPeek(false);
  }
}

/**
 * 仅在「侧栏折叠且无全局浮层打开」时触发悬浮临时展开。
 */
export function requestSidebarPeek(delayMs = 80): void {
  if (peekCloseTimer !== null) {
    clearTimeout(peekCloseTimer);
    peekCloseTimer = null;
  }
  const canPeek = () => {
    const settings = useSettingsStore.getState();
    if (settings.sidebarVisible || !settings.sidebarHoverPeek) return false;
    const ui = useUiStore.getState();
    return (
      !ui.settingsOpen &&
      !ui.quickOpenOpen &&
      !ui.graphOpen &&
      !ui.shortcutsOpen &&
      !ui.templatePickerOpen &&
      !ui.assetsModalOpen &&
      !ui.historyModalPath &&
      !ui.gitModalOpen
    );
  };
  if (!canPeek()) return;
  if (useUiStore.getState().sidebarPeek) {
    if (peekOpenTimer !== null) {
      clearTimeout(peekOpenTimer);
      peekOpenTimer = null;
    }
    return;
  }
  if (delayMs <= 0) {
    if (peekOpenTimer !== null) {
      clearTimeout(peekOpenTimer);
      peekOpenTimer = null;
    }
    useUiStore.getState().setSidebarPeek(true);
    return;
  }
  if (peekOpenTimer !== null) clearTimeout(peekOpenTimer);
  peekOpenTimer = setTimeout(() => {
    peekOpenTimer = null;
    if (canPeek()) useUiStore.getState().setSidebarPeek(true);
  }, delayMs);
}

/**
 * 延时收起悬浮侧栏；到达延时时若 `guard()` 返回 true（例如焦点在搜索框或右键菜单打开），则保持展开。
 */
export function scheduleCloseSidebarPeek(delayMs = 240, guard?: () => boolean): void {
  if (peekOpenTimer !== null) {
    clearTimeout(peekOpenTimer);
    peekOpenTimer = null;
  }
  if (peekCloseTimer !== null) clearTimeout(peekCloseTimer);
  peekCloseTimer = setTimeout(() => {
    peekCloseTimer = null;
    if (guard?.()) return;
    useUiStore.getState().setSidebarPeek(false);
  }, delayMs);
}

/** 纯界面状态（不持久化）：设置页、浮层与跨组件的焦点请求。 */
export const useUiStore = create<UiState>()((set, get) => ({
  settingsOpen: false,
  setSettingsOpen: (open) => {
    if (open) {
      cancelSidebarPeekTimers();
      set({
        settingsOpen: true,
        sidebarPeek: false,
        quickOpenOpen: false,
        graphOpen: false,
        shortcutsOpen: false,
        templatePickerOpen: false,
        assetsModalOpen: false,
        historyModalPath: null,
        gitModalOpen: false,
        gitModalDiffPath: null,
      });
      return;
    }
    set({ settingsOpen: false });
  },
  sidebarPeek: false,
  setSidebarPeek: (open) => set({ sidebarPeek: open }),
  quickOpenOpen: false,
  quickOpenQuery: '',
  setQuickOpenOpen: (open) => {
    if (open) {
      cancelSidebarPeekTimers();
      set({
        quickOpenOpen: true,
        graphOpen: false,
        sidebarPeek: false,
        shortcutsOpen: false,
        templatePickerOpen: false,
        assetsModalOpen: false,
        historyModalPath: null,
        gitModalOpen: false,
        gitModalDiffPath: null,
      });
      return;
    }
    set({ quickOpenOpen: false });
  },
  openQuickOpen: (initialQuery = '') => {
    cancelSidebarPeekTimers();
    set({
      quickOpenOpen: true,
      quickOpenQuery: initialQuery,
      graphOpen: false,
      sidebarPeek: false,
      shortcutsOpen: false,
      templatePickerOpen: false,
    });
  },
  toggleQuickOpen: (initialQuery = '') => {
    const { quickOpenOpen, quickOpenQuery } = get();
    // 已打开但前缀不同（例如在文件模式下按 Ctrl+Shift+P）时直接切换前缀而不关闭
    if (quickOpenOpen && quickOpenQuery === initialQuery) {
      set({ quickOpenOpen: false });
      return;
    }
    cancelSidebarPeekTimers();
    set({
      quickOpenOpen: true,
      quickOpenQuery: initialQuery,
      graphOpen: false,
      sidebarPeek: false,
      shortcutsOpen: false,
      templatePickerOpen: false,
    });
  },
  shortcutsOpen: false,
  openShortcuts: () => {
    cancelSidebarPeekTimers();
    set({
      shortcutsOpen: true,
      quickOpenOpen: false,
      graphOpen: false,
      sidebarPeek: false,
      templatePickerOpen: false,
    });
  },
  closeShortcuts: () => set({ shortcutsOpen: false }),
  toggleShortcuts: () => {
    if (get().shortcutsOpen) {
      set({ shortcutsOpen: false });
      return;
    }
    cancelSidebarPeekTimers();
    set({
      shortcutsOpen: true,
      quickOpenOpen: false,
      graphOpen: false,
      sidebarPeek: false,
      templatePickerOpen: false,
    });
  },
  templatePickerOpen: false,
  templateTargetDir: null,
  openTemplatePicker: (targetDir = null) => {
    cancelSidebarPeekTimers();
    set({
      templatePickerOpen: true,
      templateTargetDir: targetDir ?? null,
      quickOpenOpen: false,
      graphOpen: false,
      shortcutsOpen: false,
      assetsModalOpen: false,
      sidebarPeek: false,
    });
  },
  closeTemplatePicker: () => set({ templatePickerOpen: false, templateTargetDir: null }),
  assetsModalOpen: false,
  openAssetsModal: () => {
    cancelSidebarPeekTimers();
    set({
      assetsModalOpen: true,
      quickOpenOpen: false,
      graphOpen: false,
      shortcutsOpen: false,
      templatePickerOpen: false,
      historyModalPath: null,
      gitModalOpen: false,
      gitModalDiffPath: null,
      sidebarPeek: false,
    });
  },
  closeAssetsModal: () => set({ assetsModalOpen: false }),
  historyModalPath: null,
  openHistoryModal: (path) => {
    cancelSidebarPeekTimers();
    set({
      historyModalPath: path,
      gitModalOpen: false,
      gitModalDiffPath: null,
      quickOpenOpen: false,
      graphOpen: false,
      shortcutsOpen: false,
      templatePickerOpen: false,
      assetsModalOpen: false,
      sidebarPeek: false,
    });
  },
  closeHistoryModal: () => set({ historyModalPath: null }),
  gitModalOpen: false,
  gitModalDiffPath: null,
  openGitModal: (diffPath = null) => {
    cancelSidebarPeekTimers();
    set({
      gitModalOpen: true,
      gitModalDiffPath: diffPath ?? null,
      historyModalPath: null,
      quickOpenOpen: false,
      graphOpen: false,
      shortcutsOpen: false,
      templatePickerOpen: false,
      assetsModalOpen: false,
      sidebarPeek: false,
    });
  },
  closeGitModal: () => set({ gitModalOpen: false, gitModalDiffPath: null }),
  graphOpen: false,
  setGraphOpen: (open) => {
    if (open) {
      cancelSidebarPeekTimers();
      set({
        graphOpen: true,
        quickOpenOpen: false,
        sidebarPeek: false,
        shortcutsOpen: false,
        templatePickerOpen: false,
        assetsModalOpen: false,
        historyModalPath: null,
        gitModalOpen: false,
        gitModalDiffPath: null,
      });
      return;
    }
    set({ graphOpen: false });
  },
  toggleGraph: () => {
    const next = !get().graphOpen;
    if (next) {
      cancelSidebarPeekTimers();
      set({
        graphOpen: true,
        quickOpenOpen: false,
        sidebarPeek: false,
        shortcutsOpen: false,
        templatePickerOpen: false,
        assetsModalOpen: false,
        historyModalPath: null,
        gitModalOpen: false,
        gitModalDiffPath: null,
      });
      return;
    }
    set({ graphOpen: false });
  },
  findOpen: false,
  findPaneId: null,
  findToken: 0,
  findFocus: 'query',
  setFindOpen: (open) =>
    set(open ? { findOpen: true } : { findOpen: false, findPaneId: null, findFocus: 'query' }),
  openFind: (paneId, focus = 'query') =>
    set((s) => ({ findOpen: true, findPaneId: paneId, findFocus: focus, findToken: s.findToken + 1 })),
  searchRequest: null,
  requestSearch(query) {
    cancelSidebarPeekTimers();
    useSettingsStore.getState().set('sidebarVisible', true);
    useSettingsStore.getState().set('sidebarTab', 'search');
    set({
      sidebarPeek: false,
      quickOpenOpen: false,
      graphOpen: false,
      searchRequest: { query, token: ++searchToken },
    });
  },
  clearSearchRequest: () => set({ searchRequest: null }),
}));
