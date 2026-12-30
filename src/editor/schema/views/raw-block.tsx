import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { getCtx, useReaderMode } from './common';

/** rawBlock 视图：只读预览 + 「仅源码模式可编辑」提示。 */
export function RawBlockView(props: ReactNodeViewProps) {
  const { node, editor } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const raw = String(node.attrs.raw ?? '');

  return (
    <NodeViewWrapper
      as="div"
      className="notos-raw-block"
      data-notos-node="rawBlock"
    >
      <div className="notos-raw-hint">该语法暂不支持，仅源码模式可编辑</div>
      <pre>
        <code>{raw}</code>
      </pre>
      {!reader && <div className="notos-raw-readonly">只读预览</div>}
    </NodeViewWrapper>
  );
}
