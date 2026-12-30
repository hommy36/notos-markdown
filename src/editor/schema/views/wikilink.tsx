import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { getCtx } from './common';

/** wikilink 视图：点击交给外壳处理（wikilink:<target>）。 */
export function WikilinkView(props: ReactNodeViewProps) {
  const { node } = props;
  const ctx = getCtx(props);
  const target = String(node.attrs.target ?? '');
  const alias = node.attrs.alias ? String(node.attrs.alias) : '';

  return (
    <NodeViewWrapper
      as="span"
      className="notos-wikilink"
      data-notos-node="wikilink"
      data-target={target}
      onClick={() => ctx?.onOpenLink(`wikilink:${target}`)}
    >
      {alias || target}
    </NodeViewWrapper>
  );
}
