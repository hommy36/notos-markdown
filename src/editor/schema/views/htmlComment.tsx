import type { MouseEvent as ReactMouseEvent } from 'react';
import { useState } from 'react';
import { NodeSelection } from '@tiptap/pm/state';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { promptDialog } from '../../../stores/dialogStore';
import { sanitizeCommentText } from '../../markdown/mdastTypes';
import { getCtx, useReaderMode } from './common';

/**
 * 行内 HTML 注释视图。
 *
 * 编辑模式：低对比度小胶囊（内容截断），单击选中、Delete 删除（ProseMirror 默认行为）、
 * 双击用 promptDialog 编辑内容；阅读模式隐藏（`display: none`）。
 */
export function HtmlCommentView(props: ReactNodeViewProps) {
  const { node, editor, getPos, updateAttributes } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const text = String(node.attrs.text ?? '');
  const [busy, setBusy] = useState(false);

  const select = () => {
    if (typeof getPos !== 'function') return;
    const pos = getPos();
    if (typeof pos !== 'number') return;
    try {
      const selection = NodeSelection.create(editor.state.doc, pos);
      editor.view.dispatch(editor.state.tr.setSelection(selection));
      editor.view.focus();
    } catch {
      /* 位置失效时忽略（节点刚被删除等） */
    }
  };

  const edit = async () => {
    if (reader || busy) return;
    setBusy(true);
    try {
      const next = await promptDialog(
        '编辑注释',
        'HTML 注释内容（不会显示在正文中）',
        text,
        '写点注释…',
      );
      if (next === null) return;
      // 避免把注释提前闭合
      updateAttributes({ text: sanitizeCommentText(next) });
    } finally {
      setBusy(false);
    }
  };

  const preview = text.trim() === '' ? '注释' : text.trim();

  return (
    <NodeViewWrapper
      as="span"
      className="notos-html-comment"
      data-notos-node="html-comment"
      data-notos-html-comment=""
      data-text={text}
      data-empty={text.trim() === '' ? 'true' : 'false'}
      data-label={text}
      contentEditable={false}
      style={reader ? { display: 'none' } : undefined}
      onClick={select}
      onDoubleClick={(event: ReactMouseEvent) => {
        event.preventDefault();
        void edit();
      }}
      title={text}
    >
      <span className="notos-html-comment-mark" aria-hidden="true">
        {'<!--'}
      </span>
      <span className="notos-html-comment-text">{preview}</span>
      <span className="notos-html-comment-mark" aria-hidden="true">
        {'-->'}
      </span>
    </NodeViewWrapper>
  );
}
