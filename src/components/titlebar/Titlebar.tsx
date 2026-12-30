import { useRef, useState } from 'react';
import { Columns2, Download, PanelLeft, Rows2, Settings, Sparkles } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { usePanesStore, hasAiPane, type PaneLeaf } from '../../stores/panesStore';
import { useDocumentsStore, type ViewMode } from '../../stores/documentsStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useSettingsStore } from '../../stores/settingsStore';
import {
  closeSidebarPeekImmediate,
  requestSidebarPeek,
  scheduleCloseSidebarPeek,
  useUiStore,
} from '../../stores/uiStore';
import { exportHtml, exportPdf } from '../../services/exportService';
import { IconButton } from '../common/Button';
import { Popover } from '../common/Popover';
import { TabStrip } from './TabStrip';
import { ViewModeSwitch } from './ViewModeSwitch';
import { WindowControls } from './WindowControls';
import { ThemeMenu } from './ThemeMenu';
import { basename } from '../../utils/path';
import { useNarrowWindow } from '../../utils/viewport';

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

export function Titlebar() {
  const activePaneId = usePanesStore((s) => s.activePaneId);
  const leaf = usePanesStore((s) => findLeaf(s.root, activePaneId));
  const documents = useDocumentsStore((s) => s.documents);
  const root = useWorkspaceStore((s) => s.root);
  const sidebarVisible = useSettingsStore((s) => s.sidebarVisible);
  const sidebarHoverPeek = useSettingsStore((s) => s.sidebarHoverPeek);
  const setSetting = useSettingsStore((s) => s.set);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const aiPanelOpen = usePanesStore((s) => hasAiPane(s.root));
  const sidebarPeek = useUiStore((s) => s.sidebarPeek);
  const [exportOpen, setExportOpen] = useState(false);
  const suppressHoverRef = useRef(false);
  const narrow = useNarrowWindow();

  const activeDocId = leaf?.activeTabId ?? null;
  const mode: ViewMode = activeDocId ? (leaf?.viewModes[activeDocId] ?? 'edit') : 'edit';
  const docDisabled = !activeDocId || settingsOpen;

  return (
    <header
      className="notos-titlebar"
      data-tauri-drag-region
      onDoubleClick={(event) => {
        const target = event.target as HTMLElement | null;
        if (!target || target.closest('button, .notos-tab, .notos-seg, input, select')) return;
        if (!target.closest('[data-tauri-drag-region]')) return;
        void getCurrentWindow().toggleMaximize();
      }}
    >
      <div className="notos-titlebar-left" data-tauri-drag-region>
        <IconButton
          data-sidebar-toggle="true"
          label={sidebarVisible ? '隐藏侧边栏' : sidebarPeek ? '固定侧边栏' : '显示侧边栏'}
          onClick={() => {
            if (sidebarVisible) {
              suppressHoverRef.current = true;
              closeSidebarPeekImmediate();
              setSetting('sidebarVisible', false);
            } else {
              suppressHoverRef.current = false;
              closeSidebarPeekImmediate();
              if (narrow) {
                usePanesStore.getState().closeAiPane();
              }
              setSetting('sidebarVisible', true);
            }
          }}
          onMouseEnter={() => {
            if (
              !narrow &&
              sidebarHoverPeek &&
              !sidebarVisible &&
              !settingsOpen &&
              !suppressHoverRef.current
            ) {
              requestSidebarPeek(80);
            }
          }}
          onMouseLeave={() => {
            suppressHoverRef.current = false;
            if (!narrow && sidebarHoverPeek && !sidebarVisible) scheduleCloseSidebarPeek(240);
          }}
        >
          <PanelLeft size={16} />
        </IconButton>
        <span className="notos-workspace-name" title={root ?? '单文件模式'}>
          {root ? basename(root) : 'Notos'}
        </span>
      </div>

      <div className="notos-titlebar-tabs" data-tauri-drag-region>
        {activePaneId ? <TabStrip paneId={activePaneId} /> : null}
      </div>

      <div className="notos-titlebar-right">
        <ViewModeSwitch
          value={mode}
          disabled={docDisabled}
          onChange={(next) => {
            if (!activeDocId) return;
            usePanesStore.getState().setViewMode(activePaneId, activeDocId, next);
          }}
        />
        {/* 窄窗下标题栏空间有限：隐藏主题切换与分屏按钮（主题可在设置里切换，分屏 / 导出仍在标签右键菜单中） */}
        {narrow ? null : <ThemeMenu />}
        <div className="notos-popover-anchor">
          <IconButton
            label="导出"
            disabled={docDisabled}
            className={exportOpen ? 'is-active' : ''}
            onClick={() => setExportOpen((v) => !v)}
          >
            <Download size={16} />
          </IconButton>
          <Popover open={exportOpen} onClose={() => setExportOpen(false)}>
            <div className="notos-export-menu">
              <button
                type="button"
                className="notos-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  if (activeDocId) void exportHtml(activeDocId);
                }}
              >
                导出 HTML…
              </button>
              <button
                type="button"
                className="notos-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  exportPdf();
                }}
              >
                打印 / 导出 PDF…
              </button>
            </div>
          </Popover>
        </div>
        {narrow ? null : (
          <IconButton
            label="向右分屏"
            disabled={docDisabled}
            onClick={() => {
              if (activeDocId) usePanesStore.getState().split(activePaneId, activeDocId, 'row');
            }}
          >
            <Columns2 size={16} />
          </IconButton>
        )}
        {narrow ? null : (
          <IconButton
            label="向下分屏"
            disabled={docDisabled}
            onClick={() => {
              if (activeDocId) usePanesStore.getState().split(activePaneId, activeDocId, 'column');
            }}
          >
            <Rows2 size={16} />
          </IconButton>
        )}
        <IconButton
          label={aiPanelOpen ? '关闭 AI 面板 (Ctrl+Shift+A)' : 'AI 面板 (Ctrl+Shift+A)'}
          className={aiPanelOpen && !settingsOpen ? 'is-active' : ''}
          onClick={() => {
            if (settingsOpen) {
              setSettingsOpen(false);
              usePanesStore.getState().openAiPane();
              return;
            }
            usePanesStore.getState().toggleAiPane();
          }}
        >
          <Sparkles size={16} />
        </IconButton>
        <IconButton
          label={settingsOpen ? '返回文档' : '设置'}
          className={settingsOpen ? 'is-active' : ''}
          onClick={() => setSettingsOpen(!settingsOpen)}
        >
          <Settings size={16} />
        </IconButton>
        <WindowControls />
      </div>
      <span className="notos-titlebar-doc" aria-hidden="true">
        {activeDocId ? (documents[activeDocId]?.title ?? '') : ''}
      </span>
    </header>
  );
}
