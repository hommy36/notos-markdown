import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useDocumentsStore } from '../../stores/documentsStore';
import { usePanesStore, type PaneLeaf, type PaneTree } from '../../stores/panesStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useGitStore } from '../../stores/gitStore';
import { useUiStore } from '../../stores/uiStore';
import { ContextMenu, useContextMenu, type MenuItem } from '../common/ContextMenu';
import { closeTab } from '../../services/documentService';
import { exportHtml, exportPdf } from '../../services/exportService';
import { ipc } from '../../services/ipc';
import { revealEntry } from '../../services/workspaceService';
import { copyText } from '../../utils/copy';
import { notify } from '../../stores/toastStore';
import { tabCloseTargets, type TabCloseScope } from '../../utils/tabs';
import { samePath } from '../../utils/path';

function findLeaf(root: PaneTree, paneId: string): PaneLeaf | null {
  if (root.kind === 'pane') return root.id === paneId ? root : null;
  if (root.kind === 'split') {
    for (const child of root.children) {
      const hit = findLeaf(child, paneId);
      if (hit) return hit;
    }
  }
  return null;
}

function useLeaf(paneId: string): PaneLeaf | null {
  return usePanesStore((s) => findLeaf(s.root, paneId));
}

export function TabStrip({ paneId, compact = false }: { paneId: string; compact?: boolean }) {
  const leaf = useLeaf(paneId);
  const documents = useDocumentsStore((s) => s.documents);
  const reorderTab = usePanesStore((s) => s.reorderTab);
  const split = usePanesStore((s) => s.split);
  const { menu, openMenu, closeMenu } = useContextMenu();
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const dropRef = useRef<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const tabIds = leaf?.tabIds ?? [];
  const activeTabId = leaf?.activeTabId ?? null;

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;

    const syncOverflow = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };

    syncOverflow();

    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) return;
      event.preventDefault();
      el.scrollLeft += delta;
      syncOverflow();
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('scroll', syncOverflow, { passive: true });
    window.addEventListener('resize', syncOverflow);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncOverflow) : null;
    observer?.observe(el);

    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('scroll', syncOverflow);
      window.removeEventListener('resize', syncOverflow);
      observer?.disconnect();
    };
  }, [tabIds.length]);

  useEffect(() => {
    const el = stripRef.current;
    if (!el || !activeTabId) return;
    const activeEl = Array.from(el.querySelectorAll<HTMLElement>('[data-tab-id]')).find(
      (node) => node.dataset.tabId === activeTabId,
    );
    activeEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [activeTabId, tabIds.length]);

  const onPointerDown = (event: React.PointerEvent, docId: string) => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    let dragging = false;
    const move = (moveEvent: PointerEvent) => {
      if (!dragging && Math.abs(moveEvent.clientX - startX) > 5) {
        dragging = true;
        setDragId(docId);
      }
      if (!dragging || !stripRef.current) return;
      const rects = Array.from(stripRef.current.querySelectorAll<HTMLElement>('[data-tab-id]'));
      let index = rects.length;
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i].getBoundingClientRect();
        if (moveEvent.clientX < rect.left + rect.width / 2) {
          index = i;
          break;
        }
      }
      dropRef.current = index;
      setDropIndex(index);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (dragging && dropRef.current !== null) reorderTab(paneId, docId, dropRef.current);
      dropRef.current = null;
      setDragId(null);
      setDropIndex(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // 批量关闭：逐个走 closeTab（未保存的文档会逐个询问）；用户取消后立即停止，不继续关闭后续标签
  const closeMany = async (ids: string[]): Promise<void> => {
    for (const id of ids) {
      await closeTab(paneId, id);
      const now = findLeaf(usePanesStore.getState().root, paneId);
      if (!now || now.tabIds.includes(id)) break;
    }
  };
  const closeScope = (docId: string, scope: TabCloseScope): void => {
    const now = findLeaf(usePanesStore.getState().root, paneId);
    if (!now) return;
    void closeMany(tabCloseTargets(now.tabIds, docId, scope));
  };

  const buildMenu = (docId: string): MenuItem[] => {
    const session = documents[docId];
    const index = tabIds.indexOf(docId);
    const items: MenuItem[] = [
      { id: 'split-right', label: '向右分屏', onSelect: () => split(paneId, docId, 'row') },
      { id: 'split-down', label: '向下分屏', onSelect: () => split(paneId, docId, 'column') },
      {
        id: 'export-html',
        label: '导出 HTML…',
        separatorBefore: true,
        onSelect: () => void exportHtml(docId),
      },
      { id: 'export-pdf', label: '打印 / 导出 PDF…', onSelect: () => exportPdf() },
    ];
    if (session?.path) {
      const path = session.path;
      const pinned = useSettingsStore.getState().pinnedFiles.some((p) => samePath(p, path));
      const gitStatus = useGitStore.getState().statusOf(path);
      items.push({
        id: 'toggle-pin',
        label: pinned ? '取消置顶' : '置顶到收藏',
        separatorBefore: true,
        onSelect: () => useSettingsStore.getState().togglePinFile(path),
      });
      items.push({
        id: 'history',
        label: '查看本地历史…',
        onSelect: () => useUiStore.getState().openHistoryModal(path),
      });
      if (gitStatus) {
        items.push({
          id: 'git-diff',
          label: '查看 Git 差异…',
          onSelect: () => useUiStore.getState().openGitModal(path),
        });
      }
      items.push({
        id: 'new-window',
        label: '在新窗口中打开',
        onSelect: () => void ipc.openNewWindow(path),
      });
      items.push({
        id: 'copy-path',
        label: '复制路径',
        onSelect: () => {
          void copyText(path).then((ok) => notify(ok ? '路径已复制' : '复制失败', ok ? 'success' : 'error'));
        },
      });
      items.push({ id: 'reveal', label: '在资源管理器中显示', onSelect: () => void revealEntry(path) });
    }
    items.push(
      {
        id: 'close-others',
        label: '关闭其他标签',
        separatorBefore: true,
        disabled: tabIds.length <= 1,
        onSelect: () => closeScope(docId, 'others'),
      },
      {
        id: 'close-right',
        label: '关闭右侧标签',
        disabled: index < 0 || index >= tabIds.length - 1,
        onSelect: () => closeScope(docId, 'right'),
      },
      {
        id: 'close-left',
        label: '关闭左侧标签',
        disabled: index <= 0,
        onSelect: () => closeScope(docId, 'left'),
      },
    );
    items.push({
      id: 'close',
      label: '关闭标签',
      danger: true,
      separatorBefore: true,
      onSelect: () => void closeTab(paneId, docId),
    });
    return items;
  };

  return (
    <>
      <div
        ref={stripRef}
        className={[
          'notos-tabs',
          compact ? 'is-compact' : '',
          overflow.left ? 'has-overflow-left' : '',
          overflow.right ? 'has-overflow-right' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-tauri-drag-region
      >
        {tabIds.map((docId, index) => {
          const session = documents[docId];
          if (!session) return null;
          const isActive = docId === activeTabId;
          return (
            <div
              key={docId}
              data-tab-id={docId}
              className={[
                'notos-tab',
                isActive ? 'is-active' : '',
                dragId === docId ? 'is-dragging' : '',
                dropIndex === index ? 'is-drop-before' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onPointerDown={(event) => onPointerDown(event, docId)}
              onAuxClick={(event) => {
                if (event.button === 1) void closeTab(paneId, docId);
              }}
              onContextMenu={(event) => openMenu(event, buildMenu(docId))}
              onMouseDown={() => usePanesStore.getState().activate(paneId, docId)}
            >
              <span className="notos-tab-title" title={session.path ?? session.title}>
                {session.title}
              </span>
              {session.deletedOnDisk ? <span className="notos-tab-flag">已删除</span> : null}
              {session.dirty ? <span className="notos-tab-dot" aria-label="未保存" /> : null}
              <button
                type="button"
                className="notos-tab-close"
                aria-label="关闭"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(paneId, docId);
                }}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <ContextMenu menu={menu} onClose={closeMenu} />
    </>
  );
}
