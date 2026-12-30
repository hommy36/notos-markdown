import { useEffect } from 'react';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import { filterSlashItems, useSlashStore } from './slashMenuStore';

export const slashPluginKey = new PluginKey('notosSlashMenu');

/** 监听光标前的 `/` 触发符，打开/关闭斜杠菜单。 */
export function SlashExtension() {
  return Extension.create({
    name: 'notosSlash',
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: slashPluginKey,
          view() {
            return {
              update(view) {
                const state = useSlashStore.getState();
                if (!view.editable) {
                  if (state.open && state.owner === editor) state.close();
                  return;
                }
                const { selection } = view.state;
                if (!selection.empty) {
                  if (state.open && state.owner === editor) state.close();
                  return;
                }
                const $from = selection.$from;
                const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
                const match = /(?:^|\s)\/([^\s/]*)$/.exec(textBefore);
                if (!match) {
                  if (state.open && state.owner === editor) state.close();
                  return;
                }
                const query = match[1];
                const items = filterSlashItems(query);
                if (items.length === 0) {
                  if (state.open && state.owner === editor) state.close();
                  return;
                }
                const from = $from.pos - match[0].length + (match[0].startsWith('/') ? 0 : 1);
                const coords = view.coordsAtPos(from);
                state.openMenu({
                  owner: editor,
                  query,
                  items,
                  coords: { left: coords.left, top: coords.bottom + 6 },
                  range: { from, to: $from.pos },
                });
              },
            };
          },
          props: {
            handleKeyDown(_view, event) {
              const state = useSlashStore.getState();
              if (!state.open || state.owner !== editor) return false;
              if (event.key === 'ArrowDown') {
                state.setIndex((state.index + 1) % state.items.length);
                return true;
              }
              if (event.key === 'ArrowUp') {
                state.setIndex((state.index - 1 + state.items.length) % state.items.length);
                return true;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                const item = state.items[state.index];
                if (item) {
                  applySlashItem(editor, item.id);
                }
                return true;
              }
              if (event.key === 'Escape') {
                state.close();
                return true;
              }
              return false;
            },
          },
        }),
      ];
    },
  });
}

export function applySlashItem(editor: Editor, itemId: string): void {
  const state = useSlashStore.getState();
  const item = state.items.find((i) => i.id === itemId);
  const range = state.range;
  state.close();
  if (!item) return;
  if (range) {
    editor.chain().focus().deleteRange(range).run();
  }
  item.run(editor);
}

export function SlashMenu({ editor }: { editor: Editor | null }) {
  const owner = useSlashStore((s) => s.owner);
  const open = useSlashStore((s) => s.open);
  const items = useSlashStore((s) => s.items);
  const index = useSlashStore((s) => s.index);
  const coords = useSlashStore((s) => s.coords);

  useEffect(() => {
    if (!open || !editor || owner !== editor) return;
    const onScroll = () => useSlashStore.getState().close();
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open, editor, owner]);

  useEffect(() => {
    return () => {
      const state = useSlashStore.getState();
      if (editor && state.owner === editor) state.close();
    };
  }, [editor]);

  if (!open || !editor || owner !== editor || !coords || items.length === 0) return null;
  const left = Math.max(8, Math.min(coords.left, window.innerWidth - 260));
  const top = Math.max(8, Math.min(coords.top, window.innerHeight - 280));
  return (
    <div className="notos-slash" style={{ left, top }} role="listbox">
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === index}
          className={`notos-slash-item ${i === index ? 'is-active' : ''}`}
          onMouseEnter={() => useSlashStore.getState().setIndex(i)}
          onMouseDown={(event) => {
            event.preventDefault();
            applySlashItem(editor, item.id);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
