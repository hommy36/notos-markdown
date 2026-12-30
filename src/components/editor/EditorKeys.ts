import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { promptDialog } from '../../stores/dialogStore';

export async function openLinkPrompt(editor: Editor): Promise<void> {
  const { empty } = editor.state.selection;
  const previous = editor.getAttributes('link').href as string | undefined;
  const url = await promptDialog('插入链接', '留空则取消已有链接', previous ?? 'https://', 'https://example.com');
  if (url === null) return;
  const trimmed = url.trim();
  if (!trimmed) {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    return;
  }
  if (empty) {
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'text',
        text: trimmed,
        marks: [{ type: 'link', attrs: { href: trimmed } }],
      })
      .run();
    return;
  }
  editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
}

/**
 * 编辑模式的格式化快捷键（对齐 Typora 的常用键位）。
 *
 * Ctrl+E（行内代码）与 Ctrl+Shift+S（删除线）被应用级「阅读模式」「另存为」占用，
 * 因此行内代码改用 Ctrl+Shift+`、删除线改用 Ctrl+Shift+X。
 */
export const EditorKeys = Extension.create({
  name: 'notosEditorKeys',
  addKeyboardShortcuts() {
    const shortcuts: Record<string, () => boolean> = {};
    for (let level = 1; level <= 6; level += 1) {
      shortcuts['Mod-' + level] = () =>
        this.editor
          .chain()
          .focus()
          .setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 })
          .run();
    }
    shortcuts['Mod-0'] = () => this.editor.chain().focus().setParagraph().run();
    shortcuts['Mod-k'] = () => {
      void openLinkPrompt(this.editor);
      return true;
    };
    shortcuts['Mod-Shift-`'] = () => this.editor.chain().focus().toggleCode().run();
    shortcuts['Mod-Shift-x'] = () => this.editor.chain().focus().toggleStrike().run();
    shortcuts['Mod-Shift-q'] = () => this.editor.chain().focus().toggleBlockquote().run();
    return shortcuts;
  },
});
