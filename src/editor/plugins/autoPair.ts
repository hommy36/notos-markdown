import { Extension } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';

/** 成对符号：输入左符号时自动补右符号，光标停在中间。 */
const PAIRS: Record<string, string> = {
  '(': ')',
  '{': '}',
  '"': '"',
  '（': '）',
  '【': '】',
  '「': '」',
  '《': '》',
  '“': '”',
  '‘': '’',
};

const CLOSERS = new Set(Object.values(PAIRS));

/**
 * 括号 / 引号自动配对（与 Typora 的手感对齐）。
 *
 * - 输入左符号：插入一对，光标停在中间；有选区时把选区包起来；
 * - 输入右符号且右侧正好是同一个字符：跳过它，不重复插入。
 */
export const AutoPair = Extension.create({
  name: 'notosAutoPair',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleTextInput(view, from, to, text) {
            if (text.length !== 1) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);

            if (from === to) {
              if (CLOSERS.has(text)) {
                if ($from.parentOffset >= $from.parent.content.size) return false;
                const next = $from.parent.textBetween($from.parentOffset, $from.parentOffset + 1, undefined, '\ufffc');
                if (next !== text) return false;
                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, to + 1)));
                return true;
              }
              const close = PAIRS[text];
              if (!close || !$from.parent.isTextblock) return false;
              // `](` 是 Markdown 链接语法，此时不要自动补右括号，否则闭合的 `)` 会被跳过逻辑吃掉，
              // 输入规则收不到完整文本。
              const prevChar =
                $from.parentOffset > 0
                  ? $from.parent.textBetween($from.parentOffset - 1, $from.parentOffset)
                  : '';
              if (text === '(' && prevChar === ']') return false;
              const tr = state.tr.insertText(text + close, from, to);
              tr.setSelection(TextSelection.create(tr.doc, from + 1));
              view.dispatch(tr);
              return true;
            }

            const close = PAIRS[text];
            if (!close) return false;
            const $to = state.doc.resolve(to);
            // 只处理落在同一个文本块里的选区
            if (!$from.parent.isTextblock || $from.parent !== $to.parent) return false;
            const selected = state.doc.textBetween(from, to);
            const tr = state.tr.replaceWith(from, to, state.schema.text(text + selected + close));
            tr.setSelection(TextSelection.create(tr.doc, from + selected.length + 2));
            view.dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },
});
