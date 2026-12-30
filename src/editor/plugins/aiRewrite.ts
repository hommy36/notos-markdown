import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface AiRewriteTarget {
  from: number;
  to: number;
  ready: boolean;
}

export interface AiRewriteOptions {
  /** 返回当前文档需要标记为改写目标的范围；没有活动改写时返回 null。 */
  getTarget: () => AiRewriteTarget | null;
  /** 订阅改写状态变化，返回取消订阅函数。 */
  subscribe: (listener: () => void) => () => void;
}

/**
 * 行内 AI 改写的高亮插件。
 * 只负责把改写的选区范围用 decoration 标记出来；不直接依赖任何 store 或 IPC，
 * 状态读取与订阅由外壳注入（同类于 EditorContext 的解耦方式）。
 */
export const AiRewrite = Extension.create<AiRewriteOptions>({
  name: 'notosAiRewrite',

  addOptions() {
    return {
      getTarget: () => null,
      subscribe: () => () => undefined,
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    const key = new PluginKey<DecorationSet>('notosAiRewrite');

    const build = (doc: PMNode): DecorationSet => {
      const target = options.getTarget();
      if (!target) return DecorationSet.empty;
      const size = doc.content.size;
      const from = Math.max(0, Math.min(target.from, size));
      const to = Math.max(0, Math.min(target.to, size));
      if (to <= from) return DecorationSet.empty;
      return DecorationSet.create(doc, [
        Decoration.inline(from, to, {
          class: target.ready ? 'notos-ai-rewrite-target is-ready' : 'notos-ai-rewrite-target',
          'data-notos-ai-rewrite': '1',
        }),
      ]);
    };

    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => build(state.doc),
          apply(tr, old, _oldState, newState) {
            if (!tr.getMeta(key) && !tr.docChanged) return old;
            return build(newState.doc);
          },
        },
        props: {
          decorations(state) {
            return key.getState(state) ?? null;
          },
        },
        view(view) {
          const unsubscribe = options.subscribe(() => {
            if (view.isDestroyed) return;
            view.dispatch(view.state.tr.setMeta(key, true));
          });
          return {
            destroy() {
              unsubscribe();
            },
          };
        },
      }),
    ];
  },
});
