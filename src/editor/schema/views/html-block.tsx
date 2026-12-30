import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useMemo } from 'react';
import { sanitizeHtml } from '../../markdown/sanitize';

/** 原始 HTML 视图：DOMPurify 清洗后渲染。 */
export function HtmlBlockView(props: ReactNodeViewProps) {
  const { node } = props;
  const html = String(node.attrs.html ?? '');
  const clean = useMemo(() => sanitizeHtml(html), [html]);

  return (
    <NodeViewWrapper
      as="div"
      className="notos-html-block"
      data-notos-node="htmlBlock"
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}
