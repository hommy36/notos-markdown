import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Selection } from '@tiptap/pm/state';
import type { EditorContext } from '../../types';
import { safeTextSelection } from '../../utils/selection';

/** 从扩展选项里取出 EditorContext（NodeView 不依赖任何 store / IPC）。 */
export function getCtx(props: { extension: { options?: unknown } }): EditorContext | null {
  const options = props.extension?.options as { ctx?: EditorContext | null } | undefined;
  return options?.ctx ?? null;
}

/** 当前是否处于阅读模式（同步读取）。 */
export function isReaderMode(ctx: EditorContext | null): boolean {
  return ctx?.isReader() ?? false;
}

/**
 * 阅读模式状态。
 *
 * 外壳切换模式时通常调用 editor.setEditable()，它会触发 editor 的 update 事件，
 * 这里订阅该事件，保证 NodeView 能及时隐藏编辑入口。
 */
export function useReaderMode(ctx: EditorContext | null, editor?: Editor | null): boolean {
  const [reader, setReader] = useState(() => ctx?.isReader() ?? false);

  useEffect(() => {
    if (!editor) return undefined;
    const update = () => {
      setReader(ctx?.isReader() ?? false);
    };
    editor.on('update', update);
    update();
    return () => {
      editor.off('update', update);
    };
  }, [ctx, editor]);

  return reader;
}

/**
 * 把光标移到指定块之后并聚焦编辑器；该块是文档最后一个时补一个空段落，
 * 避免提交后光标留在原子/代码块里导致下一次输入被吞进节点内部。
 */
export function focusAfterNode(editor: Editor, pos: number): void {
  const nodeNow = editor.state.doc.nodeAt(pos);
  const after = pos + (nodeNow ? nodeNow.nodeSize : 0);
  const tr = editor.state.tr;
  if (after >= editor.state.doc.content.size) {
    const paragraph = editor.state.schema.nodes.paragraph;
    if (paragraph) tr.insert(after, paragraph.create());
  }
  if (tr.steps.length > 0) editor.view.dispatch(tr);
  const doc = editor.state.doc;
  // 优先落到块后最近的可输入文本块，跳过代码块（非编辑态的隐藏源码不接受光标）
  const target = findTypingSelection(doc, after, 1);
  if (target) {
    editor.view.dispatch(editor.state.tr.setSelection(target));
  } else {
    editor.commands.setTextSelection(safeTextSelection(doc, Math.min(after + 1, doc.content.size)));
  }
  editor.commands.focus();
}

/**
 * 在 doc 中从 start 位置向 dir 方向找可正常输入文本的光标位置：
 * textOnly 跳过图片 / 公式 / 图表等原子块；另外还要跳过代码块——代码块非编辑态的
 * 文本只是隐藏的选区映射，光标落进去后键盘输入会直接改源码却看不到编辑框。
 */
function findTypingSelection(doc: PMNode, start: number, dir: -1 | 1): Selection | null {
  let pos = Math.max(0, Math.min(start, doc.content.size));
  for (let guard = 0; guard < 64; guard++) {
    const found = Selection.findFrom(doc.resolve(pos), dir, true);
    if (!found) return null;
    const $pos = found.$from;
    if ($pos.parent.type.name !== 'codeBlock') return found;
    const boundary = dir < 0 ? $pos.before($pos.depth) : $pos.after($pos.depth);
    if (boundary === pos) return null;
    pos = boundary;
  }
  return null;
}

/**
 * 取消编辑时把焦点还给编辑器，但不改动文档：
 * 光标放到该块之前最近的有效文本位置（通常是前一个块末尾）；块前没有可放的位置时放到块后。
 * 整篇只有这一个块、前后都无处可放时才退回 focusAfterNode 补一个空段落（该占位不会写回 Markdown）。
 */
export function focusBeforeNode(editor: Editor, pos: number): void {
  const doc = editor.state.doc;
  const node = doc.nodeAt(pos);
  const end = pos + (node ? node.nodeSize : 0);
  const target =
    findTypingSelection(doc, pos, -1) ??
    (end < doc.content.size ? findTypingSelection(doc, end, 1) : null);
  if (target) {
    editor.view.dispatch(editor.state.tr.setSelection(target));
    editor.commands.focus();
    return;
  }
  focusAfterNode(editor, pos);
}

/**
 * 把编辑器的选区定位到某个 NodeView 节点上（NodeSelection）。
 * 代码块 / 公式 / 前置元数据等 NodeView 内部有自己的输入控件，点击它们时
 * ProseMirror 选区不会自动更新；同步节点选区后，专注模式、块手柄等才能跟随当前正在编辑的块。
 */
export function selectNodeView(editor: Editor | null | undefined, pos: number | undefined, nodeSize: number): void {
  if (!editor || typeof pos !== 'number') return;
  const doc = editor.state.doc;
  if (pos < 0 || pos + nodeSize > doc.content.size) return;
  try {
    const selection = NodeSelection.create(doc, pos);
    if (editor.state.selection.eq(selection)) return;
    editor.view.dispatch(editor.state.tr.setSelection(selection));
  } catch {
    /* 位置暂不可选（例如节点正被替换）时忽略 */
  }
}

/** NodeView 根节点上的统一 data 属性。 */
export const NOTOS_NODE_ATTR = 'data-notos-node';
export const NOTOS_PENDING_ATTR = 'data-notos-pending';
