import { useEffect, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { getCtx } from './common';
import { normalizeFootnoteIdentifier } from '../../markdown/mdastTypes';
import { findNodePos, footnoteOrder, scrollToPos } from './footnoteReference';

/**
 * 脚注定义视图：带序号的边框小块 + 返回引用位置的按钮。
 * 阅读模式下同样渲染（可点击回跳）。
 */
export function FootnoteDefinitionView(props: ReactNodeViewProps) {
  const { node, editor } = props;
  const ctx = getCtx(props);
  const label = String(node.attrs.label ?? '');
  const id = normalizeFootnoteIdentifier(label);
  const [index, setIndex] = useState(() => footnoteOrder(editor).get(id) ?? 0);

  useEffect(() => {
    if (!editor) return undefined;
    const update = () => setIndex(footnoteOrder(editor).get(id) ?? 0);
    update();
    editor.on('update', update);
    return () => {
      editor.off('update', update);
    };
  }, [editor, id]);

  const back = () => {
    const pos = findNodePos(editor, 'footnoteReference', label);
    if (pos === null) {
      ctx?.notify('未找到脚注引用：' + (label || '（空）'));
      return;
    }
    scrollToPos(editor, pos);
  };

  return (
    <NodeViewWrapper
      as="div"
      className="notos-footnote-def"
      data-notos-node="footnoteDefinition"
      data-label={label}
    >
      <button
        type="button"
        className="notos-footnote-def-badge"
        contentEditable={false}
        onClick={back}
        title="回到引用位置"
      >
        {index > 0 ? index : label || '•'}
      </button>
      <NodeViewContent className="notos-footnote-def-body" />
    </NodeViewWrapper>
  );
}
