import { useEffect } from 'react';
import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { create } from 'zustand';
import { basename, stripExt } from '../../utils/path';
import { rankQuickOpen } from '../../utils/quickOpenRank';
import type { FileEntry } from '../../types/ipc';
import type { WikilinkCandidate } from '../../editor/types';

export const wikilinkPluginKey = new PluginKey('notosWikilinkSuggest');

function normalizeCandidate(item: string | WikilinkCandidate): WikilinkCandidate {
  if (typeof item === 'string') return { target: item, label: item };
  return item;
}

function sameCandidates(a: readonly WikilinkCandidate[], b: readonly WikilinkCandidate[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, i) =>
      item.target === b[i]?.target &&
      item.label === b[i]?.label &&
      item.relPath === b[i]?.relPath,
  );
}

interface SuggestState {
  owner: Editor | null;
  open: boolean;
  query: string;
  items: WikilinkCandidate[];
  index: number;
  coords: { left: number; top: number } | null;
  /** 需要被替换的 "[[query" 区间。 */
  range: { from: number; to: number } | null;
  openPopup(payload: {
    owner: Editor;
    query: string;
    items: WikilinkCandidate[];
    coords: { left: number; top: number };
    range: { from: number; to: number };
  }): void;
  setIndex(index: number): void;
  close(): void;
}

const useWikilinkStore = create<SuggestState>()((set) => ({
  owner: null,
  open: false,
  query: '',
  items: [],
  index: 0,
  coords: null,
  range: null,
  openPopup(payload) {
    set({ open: true, index: 0, ...payload });
  },
  setIndex(index) {
    set({ index });
  },
  close() {
    set({ owner: null, open: false, items: [], coords: null, range: null, query: '' });
  },
}));

/**
 * 根据文件列表与输入构建 wikilink 补全候选（纯函数，便于单测）。
 * 目标始终写入文件名（去扩展名）；若存在同名文件则使用工作区相对路径消歧。
 */
export function buildWikilinkSuggestions(
  files: readonly FileEntry[],
  query: string,
  limit = 8,
): WikilinkCandidate[] {
  const stemCounts = new Map<string, number>();
  for (const file of files) {
    const stemKey = stripExt(basename(file.rel_path)).toLowerCase();
    stemCounts.set(stemKey, (stemCounts.get(stemKey) ?? 0) + 1);
  }
  const seen = new Set<string>();
  const out: WikilinkCandidate[] = [];
  for (const file of rankQuickOpen(files, query, limit * 3)) {
    const stem = stripExt(basename(file.rel_path));
    if (!stem) continue;
    const duplicate = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
    const relNoExt = stripExt(file.rel_path).replace(/\\/g, '/');
    const target = duplicate ? relNoExt : stem;
    const key = target.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      target,
      label: file.title || stem,
      relPath: file.rel_path,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 把当前候选写入文档：优先插入 wikilink 节点，在单次事务中替换并保留一步撤销。 */
export function applyWikilink(editor: Editor, target: string): void {
  const state = useWikilinkStore.getState();
  const range = state.range;
  state.close();
  const type = editor.state.schema.nodes.wikilink;
  const content = type ? { type: 'wikilink', attrs: { target } } : '[[' + target + ']]';
  const chain = editor.chain().focus();
  if (range) {
    chain.insertContentAt(range, content).run();
    return;
  }
  chain.insertContent(content).run();
}

/**
 * wikilink 自动补全扩展：光标前出现未闭合的 `[[` 时打开候选面板。
 * 候选由外壳通过 suggest 回调提供，编辑器核心不依赖任何 store。
 */
export function WikilinkSuggestExtension(options: {
  suggest: (query: string) => (string | WikilinkCandidate)[];
}) {
  return Extension.create({
    name: 'notosWikilinkSuggest',
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: wikilinkPluginKey,
          view() {
            return {
              update(view) {
                const state = useWikilinkStore.getState();
                const mine = state.owner === editor;
                if (!view.editable) {
                  if (state.open && mine) state.close();
                  return;
                }
                const { selection } = view.state;
                if (!selection.empty) {
                  if (state.open && mine) state.close();
                  return;
                }
                const $from = selection.$from;
                if ($from.parent.type.name === 'codeBlock' || !$from.parent.isTextblock) {
                  if (state.open && mine) state.close();
                  return;
                }
                const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
                const match = /\[\[([^[\]\n]*)$/.exec(textBefore);
                if (!match) {
                  if (state.open && mine) state.close();
                  return;
                }
                const query = match[1] ?? '';
                const items = options.suggest(query).slice(0, 8).map(normalizeCandidate);
                if (items.length === 0) {
                  if (state.open && mine) state.close();
                  return;
                }
                const from = $from.pos - query.length - 2;
                const coords = view.coordsAtPos(from);
                if (
                  state.open &&
                  mine &&
                  state.query === query &&
                  sameCandidates(state.items, items)
                ) {
                  return;
                }
                state.openPopup({
                  owner: editor,
                  query,
                  items,
                  coords: { left: coords.left, top: coords.bottom + 6 },
                  range: { from, to: $from.pos },
                });
              },
              destroy() {
                const state = useWikilinkStore.getState();
                if (state.owner === editor) state.close();
              },
            };
          },
          props: {
            handleDOMEvents: {
              blur() {
                const state = useWikilinkStore.getState();
                if (state.owner === editor) state.close();
                return false;
              },
            },
            handleKeyDown(_view, event) {
              const state = useWikilinkStore.getState();
              if (!state.open || state.owner !== editor) return false;
              if (event.key === 'ArrowDown') {
                state.setIndex((state.index + 1) % state.items.length);
                return true;
              }
              if (event.key === 'ArrowUp') {
                state.setIndex((state.index - 1 + state.items.length) % state.items.length);
                return true;
              }
              if (event.key === 'Enter') {
                const candidate = state.items[state.index];
                if (candidate) applyWikilink(editor, candidate.target);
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

/** wikilink 补全面板（挂在 EditorPane 里，按编辑器实例区分归属）。 */
export function WikilinkSuggest({ editor }: { editor: Editor | null }) {
  const owner = useWikilinkStore((s) => s.owner);
  const open = useWikilinkStore((s) => s.open);
  const items = useWikilinkStore((s) => s.items);
  const index = useWikilinkStore((s) => s.index);
  const coords = useWikilinkStore((s) => s.coords);

  useEffect(() => {
    if (!open) return;
    const onScroll = () => useWikilinkStore.getState().close();
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open]);

  useEffect(() => {
    return () => {
      const state = useWikilinkStore.getState();
      if (editor && state.owner === editor) state.close();
    };
  }, [editor]);

  if (!open || !editor || owner !== editor || !coords || items.length === 0) return null;
  const left = Math.min(coords.left, Math.max(8, window.innerWidth - 280));
  const top = Math.min(coords.top, Math.max(8, window.innerHeight - 240));
  return (
    <div className="notos-wikilink-suggest" style={{ left, top }} role="listbox" aria-label="链接目标">
      {items.map((item, i) => (
        <button
          key={item.target + ':' + (item.relPath ?? '')}
          type="button"
          role="option"
          aria-selected={i === index}
          className={'notos-wikilink-item ' + (i === index ? 'is-active' : '')}
          title={item.relPath ?? item.target}
          onMouseEnter={() => useWikilinkStore.getState().setIndex(i)}
          onMouseDown={(event) => {
            event.preventDefault();
            applyWikilink(editor, item.target);
          }}
        >
          <span className="notos-wikilink-title">{item.label || item.target}</span>
          {item.relPath && item.relPath !== item.target + '.md' ? (
            <span className="notos-wikilink-sub">{item.relPath}</span>
          ) : item.label && item.label !== item.target ? (
            <span className="notos-wikilink-sub">{item.target}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
