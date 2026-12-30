import { usePanesStore, type PaneLeaf } from '../stores/panesStore';
import { useSettingsStore } from '../stores/settingsStore';
import { closeSidebarPeekImmediate, useUiStore } from '../stores/uiStore';
import {
  closeTab,
  createUntitled,
  openFileDialog,
  openFolderDialog,
  saveDocument,
} from '../services/documentService';
import { openSearchPanel } from '@codemirror/search';
import { getActiveEditor, getSourceView, paneDocKey } from '../services/editorRegistry';
import { openRewriteComposer, openSourceRewrite } from '../services/aiRewrite';
import { nextTabId } from '../utils/tabs';

function findLeaf(root: unknown, paneId: string): PaneLeaf | null {
  const node = root as { kind?: string; id?: string; children?: unknown[] };
  if (!node) return null;
  if (node.kind === 'pane') return node.id === paneId ? (root as PaneLeaf) : null;
  for (const child of node.children ?? []) {
    const hit = findLeaf(child, paneId);
    if (hit) return hit;
  }
  return null;
}

/**
 * 消费一个已处理的快捷键：阻止默认行为，并停止事件继续传播。
 *
 * 处理器挂在 window 捕获阶段，CodeMirror / ProseMirror 的 keymap 挂在各自的
 * contenteditable 上；不 stopPropagation 的话，同一个 Ctrl 组合会先被编辑器吃掉
 * （例如 Ctrl+/ = toggleComment、Ctrl+G = findNext）。
 */
function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

export function createShortcutHandler(): (event: KeyboardEvent) => void {
  return (event: KeyboardEvent) => {
    const ctrl = event.ctrlKey || event.metaKey;
    const ui = useUiStore.getState();

    // F1：打开/关闭快捷键速查表（无需 Ctrl）
    if (event.key === 'F1' && !ctrl && !event.altKey && !event.shiftKey) {
      consume(event);
      ui.toggleShortcuts();
      return;
    }

    if (!ctrl) return;
    const key = event.key.toLowerCase();

    // Ctrl+Shift+/（或 Ctrl+?）：开关快捷键速查表
    if ((key === '/' || key === '?') && event.shiftKey && !event.altKey) {
      consume(event);
      ui.toggleShortcuts();
      return;
    }

    if (key === ',') {
      consume(event);
      ui.setSettingsOpen(!ui.settingsOpen);
      return;
    }
    if (key === '\\') {
      consume(event);
      closeSidebarPeekImmediate();
      const settings = useSettingsStore.getState();
      settings.set('sidebarVisible', !settings.sidebarVisible);
      return;
    }
    // Ctrl+Shift+A：开关 AI 面板（宽窗为分屏窗格，窄窗为悬浮层）
    if (key === 'a' && event.shiftKey && !event.altKey) {
      consume(event);
      usePanesStore.getState().toggleAiPane();
      return;
    }

    if (ui.settingsOpen) return;

    const panes = usePanesStore.getState();
    const paneId = panes.activePaneId;
    const leaf = findLeaf(panes.root, paneId);
    const docId = leaf?.activeTabId ?? null;

    // Ctrl+Tab / Ctrl+Shift+Tab：在当前窗格的标签之间循环切换（到两端回绕）
    if (key === 'tab' && !event.altKey) {
      consume(event);
      const tabs = leaf?.tabIds ?? [];
      const next = docId ? nextTabId(tabs, docId, event.shiftKey ? -1 : 1) : null;
      if (next) panes.activate(paneId, next);
      return;
    }

    if (key === 's' && !event.shiftKey) {
      consume(event);
      if (docId) void saveDocument(docId);
      return;
    }
    if (key === 's' && event.shiftKey) {
      consume(event);
      if (docId) void saveDocument(docId, { saveAs: true });
      return;
    }
    if (key === 'o' && !event.shiftKey) {
      consume(event);
      void openFileDialog();
      return;
    }
    if (key === 'o' && event.shiftKey) {
      consume(event);
      void openFolderDialog();
      return;
    }
    if (key === 'n' && event.altKey && !event.shiftKey) {
      consume(event);
      ui.openTemplatePicker(null);
      return;
    }
    if (key === 'n') {
      consume(event);
      createUntitled();
      return;
    }
    // Ctrl+Shift+P：命令面板（以 > 前缀打开）
    if (key === 'p' && event.shiftKey) {
      consume(event);
      ui.toggleQuickOpen('>');
      return;
    }
    if (key === 'p') {
      consume(event);
      ui.toggleQuickOpen('');
      return;
    }
    // Ctrl+Shift+F：切到侧栏「搜索」页签并聚焦输入框
    if (key === 'f' && event.shiftKey) {
      consume(event);
      ui.requestSearch('');
      return;
    }
    // Ctrl+F：编辑 / 阅读模式打开文档内查找（阅读模式只读）；代码块编辑态交给内嵌 CodeMirror；
    // 源码模式即使焦点不在编辑器上（刚切换模式 / 点过工具条）也直接打开 CodeMirror 搜索面板
    if (key === 'f' && !event.shiftKey) {
      const target = event.target;
      if (target instanceof Element && target.closest('.notos-embed-cm')) return;
      const mode = docId ? (leaf?.viewModes[docId] ?? 'edit') : 'edit';
      if (docId && mode === 'source') {
        const view = getSourceView(paneDocKey(paneId, docId));
        if (view) {
          consume(event);
          view.focus();
          openSearchPanel(view);
        }
        return;
      }
      consume(event);
      ui.openFind(paneId);
      return;
    }
    // Ctrl+H：直接进入替换（编辑 / 源码模式聚焦替换框；阅读模式没有替换行，退化为只读查找）
    if (key === 'h' && !event.shiftKey) {
      const target = event.target;
      if (target instanceof Element && target.closest('.notos-embed-cm')) return;
      const mode = docId ? (leaf?.viewModes[docId] ?? 'edit') : 'edit';
      if (docId && mode === 'source') {
        const view = getSourceView(paneDocKey(paneId, docId));
        if (view) {
          consume(event);
          view.focus();
          openSearchPanel(view);
          const replaceField = view.dom.querySelector('.cm-search input[name="replace"]');
          if (replaceField instanceof HTMLInputElement) {
            replaceField.focus();
            replaceField.select();
          }
        }
        return;
      }
      consume(event);
      ui.openFind(paneId, 'replace');
      return;
    }
    // Ctrl+G：关系图谱浮层
    if (key === 'g' && !event.shiftKey) {
      consume(event);
      ui.toggleGraph();
      return;
    }
    // Ctrl+K：行内 AI 改写（同时支持编辑模式与源码模式）
    if (key === 'k' && !event.shiftKey && !event.altKey) {
      if (!docId) return;
      const mode = leaf?.viewModes[docId] ?? 'edit';
      if (mode === 'source') {
        const view = getSourceView(paneDocKey(paneId, docId));
        if (view) {
          consume(event);
          openSourceRewrite(view, docId, paneId);
        }
        return;
      }
      if (mode === 'edit') {
        const editor = getActiveEditor();
        if (editor) {
          consume(event);
          openRewriteComposer(editor, docId, paneId);
        }
      }
      return;
    }
    if (key === 'w') {
      consume(event);
      if (docId) void closeTab(paneId, docId);
      return;
    }
    if (!docId) return;
    const current = leaf?.viewModes[docId] ?? 'edit';
    if (key === '/') {
      consume(event);
      panes.setViewMode(paneId, docId, current === 'source' ? 'edit' : 'source');
      return;
    }
    if (key === 'e') {
      consume(event);
      panes.setViewMode(paneId, docId, current === 'read' ? 'edit' : 'read');
    }
  };
}
