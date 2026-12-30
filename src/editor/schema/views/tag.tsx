import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { getCtx } from './common';

/** 标签视图：点击交给外壳处理（tag:<name>）。 */
export function TagView(props: ReactNodeViewProps) {
  const { node } = props;
  const ctx = getCtx(props);
  const name = String(node.attrs.name ?? '');

  return (
    <NodeViewWrapper
      as="span"
      className="notos-tag"
      data-notos-node="tag"
      data-name={name}
      onClick={() => ctx?.onOpenLink(`tag:${name}`)}
    >
      #{name}
    </NodeViewWrapper>
  );
}
