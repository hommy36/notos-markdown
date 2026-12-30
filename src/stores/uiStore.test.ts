import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from './settingsStore';
import {
  cancelSidebarPeekTimers,
  requestSidebarPeek,
  scheduleCloseSidebarPeek,
  useUiStore,
} from './uiStore';

describe('uiStore', () => {
  beforeEach(() => {
    cancelSidebarPeekTimers();
    useSettingsStore.setState({ sidebarTab: 'files', sidebarVisible: false, sidebarHoverPeek: true });
    useUiStore.setState({
      searchRequest: null,
      quickOpenOpen: false,
      graphOpen: false,
      settingsOpen: false,
      sidebarPeek: false,
      findOpen: false,
      findPaneId: null,
      findToken: 0,
    });
  });

  afterEach(() => {
    cancelSidebarPeekTimers();
    vi.useRealTimers();
  });

  it('requestSearch 切到搜索页签、显示侧栏并带上查询', () => {
    useUiStore.getState().requestSearch('tag:想法');
    expect(useSettingsStore.getState().sidebarTab).toBe('search');
    expect(useSettingsStore.getState().sidebarVisible).toBe(true);
    expect(useUiStore.getState().searchRequest?.query).toBe('tag:想法');
  });

  it('requestSearch 每次调用递增 token，便于重新聚焦输入框', () => {
    useUiStore.getState().requestSearch('a');
    const first = useUiStore.getState().searchRequest?.token ?? 0;
    useUiStore.getState().requestSearch('b');
    const second = useUiStore.getState().searchRequest?.token ?? 0;
    expect(second).toBeGreaterThan(first);
    expect(useUiStore.getState().searchRequest?.query).toBe('b');
  });

  it('clearSearchRequest 清空请求', () => {
    useUiStore.getState().requestSearch('x');
    useUiStore.getState().clearSearchRequest();
    expect(useUiStore.getState().searchRequest).toBeNull();
  });

  it('快速跳转 / 图谱 / 设置 / 搜索请求之间互斥', () => {
    useUiStore.getState().toggleQuickOpen();
    expect(useUiStore.getState().quickOpenOpen).toBe(true);
    expect(useUiStore.getState().graphOpen).toBe(false);

    useUiStore.getState().toggleGraph();
    expect(useUiStore.getState().graphOpen).toBe(true);
    expect(useUiStore.getState().quickOpenOpen).toBe(false);

    useUiStore.getState().requestSearch('alpha');
    expect(useUiStore.getState().graphOpen).toBe(false);
    expect(useUiStore.getState().quickOpenOpen).toBe(false);

    useUiStore.getState().setQuickOpenOpen(true);
    useUiStore.getState().setSettingsOpen(true);
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().quickOpenOpen).toBe(false);
  });

  it('openFind 记录发起窗格，重新打开递增 token，关闭时清空归属', () => {
    useUiStore.getState().openFind('pane_a');
    expect(useUiStore.getState().findOpen).toBe(true);
    expect(useUiStore.getState().findPaneId).toBe('pane_a');
    expect(useUiStore.getState().findFocus).toBe('query');
    expect(useUiStore.getState().findToken).toBe(1);

    useUiStore.getState().openFind('pane_b');
    expect(useUiStore.getState().findPaneId).toBe('pane_b');
    expect(useUiStore.getState().findFocus).toBe('query');
    expect(useUiStore.getState().findToken).toBe(2);

    // Ctrl+H：同一窗格也递增 token，并把聚焦目标切到替换框
    useUiStore.getState().openFind('pane_b', 'replace');
    expect(useUiStore.getState().findPaneId).toBe('pane_b');
    expect(useUiStore.getState().findFocus).toBe('replace');
    expect(useUiStore.getState().findToken).toBe(3);

    useUiStore.getState().openFind('pane_a');
    expect(useUiStore.getState().findPaneId).toBe('pane_a');
    expect(useUiStore.getState().findFocus).toBe('query');
    expect(useUiStore.getState().findToken).toBe(4);

    useUiStore.getState().setFindOpen(false);
    expect(useUiStore.getState().findOpen).toBe(false);
    expect(useUiStore.getState().findPaneId).toBeNull();
    expect(useUiStore.getState().findFocus).toBe('query');
  });

  it('侧栏折叠且无浮层时允许悬浮临时展开，展开浮层时自动收起', () => {
    useSettingsStore.setState({ sidebarVisible: true });
    requestSidebarPeek(0);
    expect(useUiStore.getState().sidebarPeek).toBe(false);

    useSettingsStore.setState({ sidebarVisible: false, sidebarHoverPeek: false });
    requestSidebarPeek(0);
    expect(useUiStore.getState().sidebarPeek).toBe(false);

    useSettingsStore.setState({ sidebarVisible: false, sidebarHoverPeek: true });
    requestSidebarPeek(0);
    expect(useUiStore.getState().sidebarPeek).toBe(true);

    useUiStore.getState().setQuickOpenOpen(true);
    expect(useUiStore.getState().sidebarPeek).toBe(false);

    requestSidebarPeek(0);
    expect(useUiStore.getState().sidebarPeek).toBe(false);
  });

  it('延时收起悬浮侧栏时遵守 guard 保护条件', () => {
    vi.useFakeTimers();
    requestSidebarPeek(0);
    expect(useUiStore.getState().sidebarPeek).toBe(true);

    scheduleCloseSidebarPeek(200, () => true);
    vi.advanceTimersByTime(250);
    expect(useUiStore.getState().sidebarPeek).toBe(true);

    scheduleCloseSidebarPeek(200, () => false);
    vi.advanceTimersByTime(250);
    expect(useUiStore.getState().sidebarPeek).toBe(false);
  });
});
