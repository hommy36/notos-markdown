import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { useEffect, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { normalizeFootnoteIdentifier } from '../../markdown/mdastTypes';
import { getCtx, useReaderMode } from './common';

/** 按文档中引用出现的顺序给脚注编号（1 起）。 */
export function footnoteOrder(editor: Editor | null): Map<string, number> {
  const order = new Map<string, number>();
  if (!editor) return order;
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'footnoteReference') return true;
    const id = normalizeFootnoteIdentifier(String(node.attrs.label ?? ''));
    if (!id || order.has(id)) return true;
    order.set(id, order.size + 1);
    return true;
  });
  return order;
}

/** 找某个类型 + label 的节点位置（文档顺序第一个，按规范化 identifier 匹配）。 */
export function findNodePos(
  editor: Editor | null,
  typeName: string,
  label: string,
): number | null {
  if (!editor) return null;
  const target = normalizeFootnoteIdentifier(label);
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (
      node.type.name === typeName &&
      normalizeFootnoteIdentifier(String(node.attrs.label ?? '')) === target
    ) {
      found = pos;
      return false;
    }
    return true;
  });
  return found >= 0 ? found : null;
}

/** 把光标落到指定节点并滚动到可见位置。 */
export function scrollToPos(editor: Editor | null, pos: number): void {
  if (!editor) return;
  const size = editor.state.doc.content.size;
  const target = Math.max(1, Math.min(pos + 1, size));
  // 目标可能是块级节点（脚注定义）：取最近的合法文本位置，避免无效选区
  editor.commands.setTextSelection(TextSelection.near(editor.state.doc.resolve(target)));
  const dom = editor.view.nodeDOM(pos);
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } else {
    editor.commands.scrollIntoView();
  }
}

/** 脚注引用视图：上标序号，点击滚动到对应定义。 */
export function FootnoteReferenceView(props: ReactNodeViewProps) {
  const { node, editor } = props;
  const ctx = getCtx(props);
  useReaderMode(ctx, editor);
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

  const jump = () => {
    const pos = findNodePos(editor, 'footnoteDefinition', label);
    if (pos === null) {
      ctx?.notify('未找到脚注定义：' + (label || '（空）'));
      return;
    }
    scrollToPos(editor, pos);
  };

  return (
    <NodeViewWrapper
      as="sup"
      className="notos-footnote-ref"
      data-notos-node="footnoteReference"
      data-label={label}
      data-index={index > 0 ? String(index) : ''}
      contentEditable={false}
      onClick={jump}
      title={label ? '脚注 ' + label : '脚注'}
    >
      {index > 0 ? index : label || '?'}
    </NodeViewWrapper>
  );
}
