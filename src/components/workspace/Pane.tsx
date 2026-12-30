import { lazy, Suspense } from 'react';
import { X } from 'lucide-react';
import { usePanesStore, collectPanes, type PaneLeaf } from '../../stores/panesStore';
import { closePane } from '../../services/documentService';
import { useDocumentsStore } from '../../stores/documentsStore';
import { IconButton } from '../common/Button';
import { TabStrip } from '../titlebar/TabStrip';
import { EmptyState } from './EmptyState';
import { EditorPane } from '../editor/EditorPane';

const SourcePane = lazy(() =>
  import('../source/SourcePane').then((mod) => ({ default: mod.SourcePane })),
);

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

export function Pane({ paneId }: { paneId: string }) {
  const leaf = usePanesStore((s) => findLeaf(s.root, paneId));
  const paneCount = usePanesStore((s) => collectPanes(s.root).length);
  const isActive = usePanesStore((s) => s.activePaneId === paneId);
  const documents = useDocumentsStore((s) => s.documents);

  const activeDocId = leaf?.activeTabId ?? null;
  const session = activeDocId ? documents[activeDocId] : null;
  const mode = activeDocId ? (leaf?.viewModes[activeDocId] ?? 'edit') : 'edit';

  return (
    <div
      className={`notos-pane ${isActive ? 'is-active' : ''}`}
      onMouseDown={() => usePanesStore.getState().setActivePane(paneId)}
    >
      {paneCount > 1 ? (
        <div className="notos-pane-header">
          <TabStrip paneId={paneId} compact />
          <IconButton label="关闭窗格" onClick={() => closePane(paneId)}>
            <X size={14} />
          </IconButton>
        </div>
      ) : null}
      <div className="notos-pane-body">
        {session && activeDocId ? (
          mode === 'source' ? (
            <Suspense fallback={null}>
              <SourcePane key={'src:' + paneId + ':' + activeDocId} paneId={paneId} docId={activeDocId} />
            </Suspense>
          ) : (
            <EditorPane
              key={'ed:' + paneId + ':' + activeDocId}
              paneId={paneId}
              docId={activeDocId}
              reader={mode === 'read'}
            />
          )
        ) : (
          <EmptyState />
        )}
      </div>
    </div>
  );
}
