import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, args?: Record<string, unknown>) => invokeMock(command, args),
  convertFileSrc: (path: string) => 'asset://' + path,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(),
    maximize: vi.fn(),
    unmaximize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(async () => () => undefined),
  }),
}));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => undefined) }),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(async () => undefined),
}));

import { App } from './App';
import { useDocumentsStore } from '../stores/documentsStore';
import { usePanesStore } from '../stores/panesStore';
import { parseText } from '../services/markdownBridge';

const DOC_TEXT = '# 标题\n\n正文段落。\n\n- 列表项\n';

function seedDocument(id: string, text: string): void {
  const parsed = parseText(text);
  useDocumentsStore.getState().add({
    id,
    path: null,
    title: '测试文档',
    diskMtime: null,
    dirty: false,
    version: 0,
    text,
    docJSON: parsed.docJSON,
    pmStale: false,
    textStale: false,
    snapshots: parsed.snapshots,
    style: parsed.style,
    conflict: null,
    deletedOnDisk: false,
  });
}

describe('App shell smoke', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // jsdom 未实现 Range.getClientRects，CodeMirror 测量会抛错；补一个空实现
    if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
      Range.prototype.getClientRects = function getClientRects() {
        return { length: 0, item: () => null } as unknown as DOMRectList;
      };
    }
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case 'get_launch_args':
          return [];
        case 'read_markdown':
          return { text: DOC_TEXT, mtime_ms: 1, size: DOC_TEXT.length, bom: false, eol: 'lf' };
        case 'open_folder_tree':
          return { name: 'root', path: 'D:/ws', is_dir: true, children: [] };
        default:
          return undefined;
      }
    });
    useDocumentsStore.setState({ documents: {} });
    usePanesStore.setState({
      root: { kind: 'pane', id: 'pane_root', tabIds: [], activeTabId: null, viewModes: {} },
      activePaneId: 'pane_root',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders the titlebar and the empty state', async () => {
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(container.querySelector('.notos-titlebar')).toBeTruthy();
    expect(container.querySelector('.notos-empty')).toBeTruthy();
    expect(container.querySelector('.notos-sidebar')).toBeTruthy();
  });

  it('renders an opened document through the editor pane', async () => {
    seedDocument('doc-smoke', DOC_TEXT);
    usePanesStore.getState().openTab('doc-smoke');
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const prose = container.querySelector('.notos-prose');
    expect(prose).toBeTruthy();
    expect(prose?.querySelector('h1')?.textContent).toContain('标题');
    expect(prose?.querySelector('li')?.textContent).toContain('列表项');
    expect(container.querySelector('.notos-tab-title')?.textContent).toBe('测试文档');
  });

  it('switches the active tab to source mode', async () => {
    seedDocument('doc-src', DOC_TEXT);
    usePanesStore.getState().openTab('doc-src');
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      usePanesStore.getState().setViewMode('pane_root', 'doc-src', 'source');
    });
    // SourcePane 改为按需懒加载，轮询等待动态 import 完成并挂载 CodeMirror
    for (let i = 0; i < 40; i += 1) {
      if (container.querySelector('.cm-editor')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    expect(container.querySelector('.notos-source')).toBeTruthy();
    expect(container.querySelector('.cm-editor')).toBeTruthy();
  });
});
