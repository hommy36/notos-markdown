/**
 * 自研标记与 mdast 的序列化适配。
 *
 * highlight 对应 `==text==`（与 TipTap 内置 Highlight 扩展的 mark 同名），
 * 其余标记沿用 StarterKit 提供的 bold / italic / strike / code / link。
 */

export interface MarkMapping {
  /** ProseMirror 标记名。 */
  pm: string;
  /** mdast 节点类型。 */
  md: string;
}

export const MARK_MAPPINGS: readonly MarkMapping[] = [
  { pm: 'bold', md: 'strong' },
  { pm: 'italic', md: 'emphasis' },
  { pm: 'strike', md: 'delete' },
  { pm: 'code', md: 'inlineCode' },
  { pm: 'link', md: 'link' },
  { pm: 'highlight', md: 'highlight' },
];

/** mdast 节点类型 -> ProseMirror 标记名。 */
export const PM_MARK_BY_MD: Record<string, string> = Object.fromEntries(
  MARK_MAPPINGS.map((item) => [item.md, item.pm]),
);

/** ProseMirror 标记名 -> mdast 节点类型。 */
export const MD_MARK_BY_PM: Record<string, string> = Object.fromEntries(
  MARK_MAPPINGS.map((item) => [item.pm, item.md]),
);

/** 高亮标记在 mdast 中的节点类型。 */
export const HIGHLIGHT_MARK = 'highlight';
