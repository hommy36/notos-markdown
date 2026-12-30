import { useEffect, useRef } from 'react';
import { useSettingsStore, type SidebarTab } from '../../stores/settingsStore';
import {
  cancelSidebarPeekTimers,
  closeSidebarPeekImmediate,
  requestSidebarPeek,
  scheduleCloseSidebarPeek,
  useUiStore,
} from '../../stores/uiStore';
import { Segmented, type SegmentedOption } from '../common/Segmented';
import { FileTree } from './FileTree';
import { Outline } from './Outline';
import { SearchPanel } from './SearchPanel';
import { LinksPanel } from './LinksPanel';
import { useNarrowWindow } from '../../utils/viewport';

const TABS: SegmentedOption<SidebarTab>[] = [
  { id: 'files', label: '文件' },
  { id: 'outline', label: '大纲' },
  { id: 'search', label: '搜索' },
  { id: 'links', label: '链接' },
];

function SidebarBody({ tab }: { tab: SidebarTab }) {
  if (tab === 'outline') return <Outline />;
  if (tab === 'search') return <SearchPanel />;
  if (tab === 'links') return <LinksPanel />;
  return <FileTree />;
}

export function Sidebar() {
  const visible = useSettingsStore((s) => s.sidebarVisible);
  const hoverPeekEnabled = useSettingsStore((s) => s.sidebarHoverPeek);
  const tab = useSettingsStore((s) => s.sidebarTab);
  const set = useSettingsStore((s) => s.set);
  const peek = useUiStore((s) => s.sidebarPeek);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const asideRef = useRef<HTMLElement>(null);
  const hoveringRef = useRef(false);
  const narrow = useNarrowWindow();

  // 窄窗下侧栏本身已是覆盖层抽屉（打开即盖在窗格上），不再启用左缘悬停预览，
  // 避免鼠标扫过窗口左缘时误弹出 252px 浮层；收起时改用标题栏按钮 / Ctrl+\ 展开。
  const canPeekHover = !narrow && !visible && hoverPeekEnabled;
  const isPeeking = canPeekHover && peek;
  const shown = visible || isPeeking;

  const shouldKeepPeekOpen = () => {
    if (hoveringRef.current) return true;
    const active = document.activeElement;
    if (active && asideRef.current?.contains(active)) return true;
    if (document.querySelector('.notos-menu')) return true;
    return false;
  };

  useEffect(() => {
    if (narrow || visible || !hoverPeekEnabled || settingsOpen) {
      hoveringRef.current = false;
      closeSidebarPeekImmediate();
    }
  }, [narrow, visible, hoverPeekEnabled, settingsOpen]);

  useEffect(() => {
    if (!canPeekHover || !peek) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (asideRef.current?.contains(target)) return;
      if (target.closest('.notos-menu') || target.closest('[data-sidebar-toggle="true"]')) return;
      hoveringRef.current = false;
      closeSidebarPeekImmediate();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        hoveringRef.current = false;
        closeSidebarPeekImmediate();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [canPeekHover, peek]);

  const asideClass = [
    'notos-sidebar',
    visible ? 'is-pinned' : '',
    isPeeking ? 'is-peeking' : '',
    !shown ? 'is-collapsed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div className={`notos-sidebar-spacer ${visible ? 'is-open' : ''}`.trim()} aria-hidden="true" />
      {canPeekHover && !settingsOpen ? (
        <div
          className="notos-sidebar-hotspot"
          aria-hidden="true"
          onMouseEnter={() => {
            hoveringRef.current = true;
            cancelSidebarPeekTimers();
            if (!useUiStore.getState().sidebarPeek) requestSidebarPeek(80);
          }}
          onMouseLeave={() => {
            hoveringRef.current = false;
            scheduleCloseSidebarPeek(240, shouldKeepPeekOpen);
          }}
        />
      ) : null}
      <aside
        ref={asideRef}
        className={asideClass}
        aria-hidden={!shown}
        inert={!shown}
        onMouseEnter={
          canPeekHover
            ? () => {
                hoveringRef.current = true;
                cancelSidebarPeekTimers();
                if (!useUiStore.getState().sidebarPeek) requestSidebarPeek(0);
              }
            : undefined
        }
        onMouseLeave={
          canPeekHover
            ? () => {
                hoveringRef.current = false;
                scheduleCloseSidebarPeek(240, shouldKeepPeekOpen);
              }
            : undefined
        }
        onBlurCapture={
          canPeekHover
            ? (event) => {
                const next = event.relatedTarget as Node | null;
                if (!next || !asideRef.current?.contains(next)) {
                  scheduleCloseSidebarPeek(240, shouldKeepPeekOpen);
                }
              }
            : undefined
        }
      >
        <div className="notos-sidebar-inner">
          <Segmented
            className="notos-sidebar-tabs"
            itemClassName="notos-sidebar-tab"
            ariaLabel="侧边栏"
            value={tab}
            options={TABS}
            onChange={(next) => set('sidebarTab', next)}
          />
          <div className="notos-sidebar-body">
            <SidebarBody tab={tab} />
          </div>
        </div>
      </aside>
    </>
  );
}
