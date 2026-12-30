import { Extension, InputRule } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { Schema } from '@tiptap/pm/model';

/** ``` + 可选语言 + 回车 -> 代码块（与 Typora 一致，先敲语言再回车）。 */
export function codeFenceRule(schema: Schema): InputRule | null {
  const type = schema.nodes.codeBlock;
  if (!type) return null;
  return new InputRule({
    find: /^```([a-zA-Z0-9_+#.-]*)\n$/,
    handler: ({ state, range, match }) => {
      const tr = state.tr;
      const $from = state.doc.resolve(range.from);
      const start = $from.before($from.depth);
      const end = $from.after($from.depth);
      const lang = (match[1] ?? '').trim() || null;
      tr.replaceWith(start, end, type.create({ lang }));
      tr.setSelection(TextSelection.create(tr.doc, start + 1));
    },
  });
}

/** [文本](url) -> 带链接标记的文本。 */
export function linkRule(schema: Schema): InputRule | null {
  const link = schema.marks.link;
  if (!link) return null;
  return new InputRule({
    find: /\[([^\]\n]+)\]\(([^)\s]+)\)$/,
    handler: ({ state, range, match }) => {
      const label = match[1] ?? '';
      const href = match[2] ?? '';
      if (!label || !href) return;
      state.tr.replaceWith(range.from, range.to, schema.text(label, [link.create({ href })]));
    },
  });
}

/** [[目标]] 或 [[目标|别名]] -> wikilink 节点。 */
export function wikilinkRule(schema: Schema): InputRule | null {
  const type = schema.nodes.wikilink;
  if (!type) return null;
  return new InputRule({
    find: /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]$/,
    handler: ({ state, range, match }) => {
      const target = (match[1] ?? '').trim();
      if (!target) return;
      const alias = match[2] ? match[2].trim() : null;
      state.tr.replaceWith(range.from, range.to, type.create({ target, alias }));
    },
  });
}

/**
 * #标签（以空白结束）-> tag 节点。
 * 只在行首或空白之后触发，避免把 URL 片段、十六进制色值里的 # 当成标签。
 */
export function tagRule(schema: Schema): InputRule | null {
  const type = schema.nodes.tag;
  if (!type) return null;
  return new InputRule({
    find: /(?<=^|\s)#([\p{L}\p{N}_/-]+)\s$/u,
    handler: ({ state, range, match }) => {
      const name = match[1] ?? '';
      if (!name) return;
      state.tr.replaceWith(range.from, range.to, [type.create({ name }), schema.text(' ')]);
    },
  });
}

/** 行内语法输入规则。 */
export function buildInlineRules(schema: Schema): InputRule[] {
  const rules = [codeFenceRule(schema), linkRule(schema), wikilinkRule(schema), tagRule(schema)];
  return rules.filter((rule): rule is InputRule => rule !== null);
}

/** 行内语法输入规则扩展。 */
export const InlineRules = Extension.create({
  name: 'notosInlineRules',
  addInputRules() {
    return buildInlineRules(this.editor.schema);
  },
});
