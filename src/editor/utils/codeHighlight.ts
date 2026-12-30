import type { Extension } from '@codemirror/state';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/**
 * 代码块内嵌 CodeMirror 的语法高亮样式。
 * 配色接近渲染态的 Shiki（github-light / github-dark），具体色值来自主题 CSS 变量，
 * 深色 / 浅色主题切换时无需重建样式。
 */
export const notosCodeHighlight = HighlightStyle.define([
  {
    tag: [
      t.keyword,
      t.controlKeyword,
      t.definitionKeyword,
      t.moduleKeyword,
      t.operatorKeyword,
      t.modifier,
      t.self,
    ],
    color: 'var(--notos-syn-keyword)',
  },
  { tag: [t.string, t.special(t.string), t.regexp, t.character, t.docString], color: 'var(--notos-syn-string)' },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], color: 'var(--notos-syn-number)' },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: 'var(--notos-syn-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)],
    color: 'var(--notos-syn-type)',
  },
  {
    tag: [
      t.function(t.variableName),
      t.function(t.propertyName),
      t.definition(t.function(t.variableName)),
      t.labelName,
    ],
    color: 'var(--notos-syn-function)',
  },
  { tag: [t.propertyName, t.attributeName], color: 'var(--notos-syn-property)' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--notos-syn-tag)' },
  { tag: [t.heading, t.strong], fontWeight: '600', color: 'var(--notos-syn-keyword)' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--notos-syn-string)', textDecoration: 'underline' },
  { tag: [t.meta, t.processingInstruction], color: 'var(--notos-syn-comment)' },
  { tag: [t.invalid], color: 'var(--notos-danger)' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: 'var(--notos-text-muted)' },
  { tag: [t.variableName, t.definition(t.variableName)], color: 'var(--notos-code-text)' },
]);

/** 语法高亮扩展。 */
export function codeHighlighting(): Extension {
  return syntaxHighlighting(notosCodeHighlight);
}

/** 代码块内嵌 CodeMirror 的外观：颜色、字体与内边距与渲染态保持一致。 */
export function codeEditorTheme(scheme: 'light' | 'dark'): Extension {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: 'transparent',
        color: 'var(--notos-code-text)',
        fontSize: '13.5px',
      },
      '.cm-scroller': {
        fontFamily: 'var(--notos-font-mono)',
        lineHeight: '1.6',
        overflow: 'visible',
      },
      '.cm-content': {
        padding: '12px 14px',
        caretColor: 'var(--notos-text)',
      },
      '.cm-line': { padding: '0' },
      '&.cm-focused': { outline: 'none' },
      '.cm-placeholder': {
        color: 'var(--notos-text-muted)',
        opacity: '0.65',
        fontStyle: 'normal',
      },
      // 自动补全弹层：与 LaTeX 命令补全一样跟随 Notos 主题
      '.cm-tooltip': {
        backgroundColor: 'var(--notos-surface)',
        color: 'var(--notos-text)',
        border: '1px solid var(--notos-border)',
        borderRadius: 'var(--notos-radius-sm)',
        boxShadow: 'var(--notos-shadow)',
      },
      '.cm-tooltip-autocomplete': {
        fontFamily: 'var(--notos-font-sans)',
        fontSize: '12.5px',
      },
      '.cm-tooltip-autocomplete > ul': {
        fontFamily: 'var(--notos-font-sans)',
        maxHeight: '220px',
      },
      '.cm-tooltip-autocomplete > ul > li': {
        padding: '3px 8px',
        lineHeight: '1.5',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: 'var(--notos-surface-hover)',
        color: 'var(--notos-text)',
      },
      '.cm-completionLabel': { color: 'var(--notos-text)' },
      '.cm-completionMatchedText': {
        color: 'var(--notos-accent)',
        textDecoration: 'none',
        fontWeight: '600',
      },
      '.cm-completionDetail': {
        color: 'var(--notos-text-muted)',
        fontStyle: 'normal',
        marginLeft: '8px',
      },
      '.cm-completionIcon': {
        color: 'var(--notos-text-muted)',
        paddingRight: '4px',
        opacity: '0.9',
      },
      '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
        { backgroundColor: 'color-mix(in srgb, var(--notos-accent) 30%, transparent)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--notos-text)' },
      '.cm-matchingBracket': {
        backgroundColor: 'color-mix(in srgb, var(--notos-accent) 22%, transparent)',
        outline: 'none',
      },
      '.cm-nonmatchingBracket': {
        backgroundColor: 'color-mix(in srgb, var(--notos-danger) 22%, transparent)',
      },
    },
    { dark: scheme === 'dark' },
  );
}
