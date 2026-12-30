import { useMemo } from 'react';
import {
  usePanesStore,
  withoutAiPane,
  type PaneTree as PaneTreeNode,
} from '../../stores/panesStore';
import { useNarrowWindow } from '../../utils/viewport';
import { AiPane } from './AiPane';
import { Pane } from './Pane';
import { SplitResizer } from './SplitResizer';

function renderNode(node: PaneTreeNode): React.ReactNode {
  if (node.kind === 'pane') return <Pane key={node.id} paneId={node.id} />;
  if (node.kind === 'ai') return <AiPane key={node.id} />;
  return (
    <div
      key={node.id}
      className={`notos-split is-${node.direction}`}
      style={{ flexDirection: node.direction === 'row' ? 'row' : 'column' }}
    >
      {node.children.map((child, index) => (
        <div
          key={child.id}
          className="notos-split-child"
          style={{ flexGrow: node.sizes[index] ?? 50, flexBasis: 0, minWidth: 0, minHeight: 0 }}
        >
          {renderNode(child)}
          {index < node.children.length - 1 ? (
            <SplitResizer splitId={node.id} index={index} direction={node.direction} />
          ) : null}
        </div>
      ))}
    </div>
  );
}

export function PaneTree() {
  const root = usePanesStore((s) => s.root);
  const narrow = useNarrowWindow();
  // 窄窗下 AI 以悬浮层显示（由 AppShell 渲染），窗格树里去掉 AI 窗格让文档占满宽度
  const tree = useMemo(() => (narrow ? (withoutAiPane(root) ?? root) : root), [root, narrow]);
  return (
    <div className="notos-panes-viewport">
      <div className="notos-panes-clip">
        <div className="notos-panes">{renderNode(tree)}</div>
      </div>
    </div>
  );
}
