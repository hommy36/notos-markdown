import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { focusDimRanges } from '../utils/writingModes';

export const focusModeKey = new PluginKey('notosFocusMode');

/**
 * 专注模式：给“光标所在块之外”的块加 .notos-focus-dim 装饰类（列表 / 引用 / callout 内按同层子块细化，见 focusDimRanges）。
 * 是否真正淡化由编辑器根节点上的 .notos-focus-mode 开关类控制，
 * 这样切换设置时不需要重算装饰，也不会与 ProseMirror 的 DOM 托管冲突。
 */
export const FocusMode = Extension.create({
  name: 'notosFocusMode',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: focusModeKey,
        props: {
          decorations(state) {
            const ranges = focusDimRanges(state.doc, state.selection);
            if (ranges.length === 0) return null;
            return DecorationSet.create(
              state.doc,
              ranges.map((range) =>
                Decoration.node(range.from, range.to, { class: 'notos-focus-dim' }),
              ),
            );
          },
        },
      }),
    ];
  },
});
