import { Extension, InputRule } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import type { Schema } from '@tiptap/pm/model';

/** `$$` -> 块级公式节点。 */
export function mathBlockRule(schema: Schema): InputRule | null {
  const type = schema.nodes.mathBlock;
  if (!type) return null;
  return new InputRule({
    find: /^\$\$$/,
    handler: ({ state, range }) => {
      const tr = state.tr;
      const $from = state.doc.resolve(range.from);
      const start = $from.before($from.depth);
      const end = $from.after($from.depth);
      tr.replaceWith(start, end, type.create({ latex: '' }));
      // 选中新公式块：视图据此自动进入编辑态
      tr.setSelection(NodeSelection.create(tr.doc, start));
    },
  });
}

/** `$...$` -> 行内公式节点。 */
export function mathInlineRule(schema: Schema): InputRule | null {
  const type = schema.nodes.mathInline;
  if (!type) return null;
  return new InputRule({
    find: /(?<![\$\\])\$([^\s$\n](?:[^$\n]*[^\s$\n])?)\$(?!\$)/,
    handler: ({ state, range, match }) => {
      const tr = state.tr;
      tr.replaceWith(range.from, range.to, type.create({ latex: match[1] ?? '' }));
    },
  });
}

/** 公式相关输入规则。 */
export function buildMathRules(schema: Schema): InputRule[] {
  const rules = [mathBlockRule(schema), mathInlineRule(schema)];
  return rules.filter((rule): rule is InputRule => rule !== null);
}

/** 公式输入规则扩展。 */
export const MathRules = Extension.create({
  name: 'notosMathRules',
  addInputRules() {
    return buildMathRules(this.editor.schema);
  },
});
