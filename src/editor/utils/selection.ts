import { Selection, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';

/**
 * 构造一个合法的 TextSelection。
 *
 * 端点落在非行内容节点里时（典型是 footnoteDefinition 这类「块容器」），
 * ProseMirror 会在 checkTextSelection 里告警并留下一个无效选区，
 * 后续输入可能整块替换该节点。这里退回到离 from 最近的合法文本位置。
 */
export function safeTextSelection(doc: PMNode, from: number, to: number = from): Selection {
  const size = doc.content.size;
  const start = Math.max(1, Math.min(from, size));
  const end = Math.max(start, Math.min(to, size));
  const $from = doc.resolve(start);
  const $to = doc.resolve(end);
  if ($from.parent.inlineContent && $to.parent.inlineContent) {
    return TextSelection.create(doc, start, end);
  }
  return TextSelection.near($from);
}
