import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { headingSlugs } from '../../utils/slug';
import type { EditorContext } from '../../editor/types';

/** 从编辑器扩展里取回外壳注入的 EditorContext（拿当前文档路径用）。 */
export function docPathOf(editor: Editor): string | null {
  const extension = editor.extensionManager.extensions.find(
    (item) => item.name === 'notosLinkClick',
  );
  const ctx = (extension?.options as { ctx?: EditorContext | null } | undefined)?.ctx ?? null;
  return ctx?.getDocPath() ?? null;
}

/** 文档中所有标题的 slug（按文档顺序，重复标题自动追加 -1 / -2）。 */
export function collectHeadingSlugs(doc: PMNode): { pos: number; slug: string }[] {
  const headings: { pos: number; text: string }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') headings.push({ pos, text: node.textContent });
    return true;
  });
  const slugs = headingSlugs(headings.map((heading) => heading.text));
  return headings.map((heading, index) => ({ pos: heading.pos, slug: slugs[index] ?? '' }));
}

/**
 * 目标块的锚点：
 * - 标题块用自身 slug；
 * - 其它块向上取最近的标题；该块之前没有标题时返回 null。
 */
export function anchorSlugFor(
  blockOffset: number,
  headings: { pos: number; slug: string }[],
): string | null {
  const own = headings.find((heading) => heading.pos === blockOffset);
  if (own) return own.slug;
  let found: string | null = null;
  for (const heading of headings) {
    if (heading.pos < blockOffset) found = heading.slug;
    else break;
  }
  return found;
}

/** 当前选区所在的顶层块范围（全选时 AllSelection 的 $from 在文档级，这里兜底取第一个块）。 */
export function currentBlockRange(editor: Editor): { offset: number; size: number } | null {
  const { $from } = editor.state.selection;
  const pos = $from.depth < 1 ? Math.min($from.pos + 1, editor.state.doc.content.size) : $from.pos;
  const $pos = editor.state.doc.resolve(pos);
  if ($pos.depth < 1) return null;
  const offset = $pos.before(1);
  const size = $pos.after(1) - offset;
  return { offset, size };
}

/** 当前选区所在顶层块对应的标题锚点。 */
export function blockAnchorSlug(editor: Editor): string | null {
  const range = currentBlockRange(editor);
  if (!range) return null;
  return anchorSlugFor(range.offset, collectHeadingSlugs(editor.state.doc));
}
