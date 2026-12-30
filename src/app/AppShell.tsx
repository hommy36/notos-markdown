import { lazy, Suspense } from 'react';
import { Titlebar } from '../components/titlebar/Titlebar';
import { Sidebar } from '../components/sidebar/Sidebar';
import { PaneTree } from '../components/workspace/PaneTree';
import { ModalHost } from '../components/common/Modal';
import { ShortcutsModal } from '../components/common/ShortcutsModal';
import { ToastHost } from '../components/common/Toast';
import { QuickOpen } from '../components/workspace/QuickOpen';
import { TemplatePickerModal } from '../components/workspace/TemplatePickerModal';
import { AssetsModal } from '../components/workspace/AssetsModal';
import { HistoryModal } from '../components/workspace/HistoryModal';
import { GitModal } from '../components/workspace/GitModal';
import { useUiStore } from '../stores/uiStore';
import { usePanesStore, hasAiPane } from '../stores/panesStore';
import { useNarrowWindow } from '../utils/viewport';

const SettingsPage = lazy(() =>
  import('../components/settings/SettingsPage').then((mod) => ({ default: mod.SettingsPage })),
);
const GraphOverlay = lazy(() =>
  import('../components/graph/GraphOverlay').then((mod) => ({ default: mod.GraphOverlay })),
);
const AiPanel = lazy(() =>
  import('../components/ai/AiPanel').then((mod) => ({ default: mod.AiPanel })),
);

export function AppShell() {
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const graphOpen = useUiStore((s) => s.graphOpen);
  // 宽窗下 AI 是窗格树里的分屏窗格；窄窗下改为悬浮层，由这里渲染
  const aiOpen = usePanesStore((s) => hasAiPane(s.root));
  const narrow = useNarrowWindow();
  return (
    <div className={narrow ? 'notos-app is-narrow' : 'notos-app'}>
      <Titlebar />
      <div className={`notos-body ${settingsOpen ? 'is-hidden' : ''}`.trim()}>
        <Sidebar />
        <PaneTree />
        {narrow && aiOpen ? (
          <>
            <div
              className="notos-ai-scrim"
              aria-hidden="true"
              onClick={() => usePanesStore.getState().closeAiPane()}
            />
            <Suspense fallback={null}>
              <AiPanel />
            </Suspense>
          </>
        ) : null}
      </div>
      {settingsOpen ? (
        <div className="notos-frame">
          <Suspense fallback={null}>
            <SettingsPage />
          </Suspense>
        </div>
      ) : null}
      <QuickOpen />
      <TemplatePickerModal />
      <AssetsModal />
      <HistoryModal />
      <GitModal />
      <ShortcutsModal />
      {graphOpen ? (
        <Suspense fallback={null}>
          <GraphOverlay />
        </Suspense>
      ) : null}
      <ModalHost />
      <ToastHost />
    </div>
  );
}
