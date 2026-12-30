import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useState } from 'react';
import { getCtx, useReaderMode } from './common';

const DEFAULT_TITLES: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

/**
 * Callout 视图：类型徽标 + 可编辑标题 + 折叠开关 + 正文。
 * 阅读模式下标题只读、折叠开关只影响本地状态（不改文档）。
 */
export function CalloutView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const type = String(node.attrs.calloutType ?? 'note');
  const [readerOpen, setReaderOpen] = useState(true);

  const collapsed = reader ? !readerOpen : node.attrs.collapsed === true;

  const toggle = () => {
    if (reader) {
      setReaderOpen((value) => !value);
      return;
    }
    updateAttributes({ collapsed: !node.attrs.collapsed });
  };

  return (
    <NodeViewWrapper
      as="div"
      className={`notos-callout notos-callout-${type}`}
      data-notos-node="callout"
      data-callout-type={type}
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="notos-callout-header">
        <button
          type="button"
          className="notos-callout-toggle"
          onClick={toggle}
          aria-label={collapsed ? '展开' : '折叠'}
          contentEditable={false}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        {reader ? (
          <span className="notos-callout-title">{node.attrs.title || DEFAULT_TITLES[type] || 'Note'}</span>
        ) : (
          <input
            className="notos-callout-title"
            value={String(node.attrs.title ?? '')}
            placeholder={DEFAULT_TITLES[type] || 'Note'}
            onChange={(event) => updateAttributes({ title: event.target.value })}
          />
        )}
      </div>
      <div className="notos-callout-body-wrap" style={collapsed ? { display: 'none' } : undefined}>
        <NodeViewContent as="div" className="notos-callout-body" />
      </div>
    </NodeViewWrapper>
  );
}
