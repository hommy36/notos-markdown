import { Node, mergeAttributes } from '@tiptap/core';

export const SOFT_BREAK_ATTR = 'data-notos-soft';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    notosHardBreak: {
      /** 插入换行（Shift+Enter / Mod+Enter）。 */
      setNotosHardBreak: () => ReturnType;
    };
  }
}

/**
 * 换行节点：区分软换行（Markdown 段落内的自然换行）与硬换行
 * （行尾 `\` / 两个空格 / Shift+Enter）。
 *
 * 软换行不能以 '\n' 字符直接留在文本节点里：contenteditable 在编辑时会把它
 * 变成 <br>，ProseMirror 再读回时就当成硬换行，保存后把自然换行写成 `\` + 换行，
 * 改变原文语义。这里统一用 <br> 表示，软换行带 data-notos-soft 标记，
 * 序列化时软换行还原为换行符、硬换行还原为 break。
 */
export const createHardBreak = () =>
  Node.create({
    name: 'hardBreak',
    addOptions() {
      return { keepMarks: true, HTMLAttributes: {} };
    },
    inline: true,
    group: 'inline',
    selectable: false,
    linebreakReplacement: true,
    addAttributes() {
      return {
        soft: {
          default: false,
          parseHTML: (element) => element.getAttribute(SOFT_BREAK_ATTR) === '1',
          renderHTML: (attributes) => (attributes.soft ? { [SOFT_BREAK_ATTR]: '1' } : {}),
        },
      };
    },
    parseHTML() {
      return [{ tag: 'br' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['br', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
    },
    renderText() {
      return '\n';
    },
    addCommands() {
      return {
        setNotosHardBreak:
          () =>
          ({ commands, chain, state, editor }) => {
            return commands.first([
              () => commands.exitCode(),
              () =>
                commands.command(() => {
                  const { selection, storedMarks } = state;
                  if (selection.$from.parent.type.spec.isolating) return false;
                  const { keepMarks } = this.options;
                  const { splittableMarks } = editor.extensionManager;
                  const marks = storedMarks || (selection.$to.parentOffset && selection.$from.marks());
                  return chain()
                    .insertContent({ type: this.name })
                    .command(({ tr, dispatch }) => {
                      if (dispatch && marks && keepMarks) {
                        const filteredMarks = marks.filter((mark) =>
                          splittableMarks.includes(mark.type.name),
                        );
                        tr.ensureMarks(filteredMarks);
                      }
                      return true;
                    })
                    .scrollIntoView()
                    .run();
                }),
            ]);
          },
      };
    },
    addKeyboardShortcuts() {
      return {
        'Mod-Enter': () => this.editor.commands.setNotosHardBreak(),
        'Shift-Enter': () => this.editor.commands.setNotosHardBreak(),
      };
    },
  });
