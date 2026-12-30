import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * 源码模式 CodeMirror 的主题适配：颜色全部取自 Notos CSS 变量，随内置主题切换。
 * 选择层 / 搜索匹配需要比 CodeMirror 默认 baseTheme 更高优先级（与代码块编辑态一致），
 * 否则默认的浅色选中背景会在深色主题下覆盖应用自己的 --notos-selection。
 */
export function sourceEditorTheme(): Extension {
  return EditorView.theme({
    '&': { backgroundColor: 'transparent', color: 'var(--notos-text)' },
    '.cm-content': { caretColor: 'var(--notos-text)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--notos-text)' },
    '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: 'color-mix(in srgb, var(--notos-accent) 30%, transparent)',
    },
    '.cm-matchingBracket': {
      backgroundColor: 'color-mix(in srgb, var(--notos-accent) 22%, transparent)',
      outline: 'none',
    },
    '.cm-nonmatchingBracket': {
      backgroundColor: 'color-mix(in srgb, var(--notos-danger) 22%, transparent)',
    },
    '.cm-searchMatch': {
      backgroundColor: 'color-mix(in srgb, var(--notos-accent) 28%, transparent)',
      outline: '1px solid color-mix(in srgb, var(--notos-accent) 45%, transparent)',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'color-mix(in srgb, var(--notos-accent) 55%, transparent)',
    },
  });
}
