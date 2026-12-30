import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { copyText } from '../../utils/copy';
import { notify } from '../../stores/toastStore';
import { handleLink } from '../../services/linkService';
import { isRemote } from '../../utils/path';
import { useSettingsStore } from '../../stores/settingsStore';
import { MATH_SYMBOL_GROUPS, applyLatexSymbol, type LatexSymbol } from '../../editor/utils/mathSymbols';
import { copyMathML, copyMathToWord, wrapMarkdownMath } from '../../editor/utils/mathClipboard';
import { buildMoveBlockTransaction } from '../../editor/utils/moveBlock';
import type { MenuItem } from '../common/ContextMenu';
import { blockAnchorSlug, currentBlockRange } from './blockContext';
import { openLinkPrompt } from './EditorKeys';

/** 右键落点对应的上下文目标：图片优先于链接（图片位于链接内时提供图片操作），公式单独给“公式”菜单。 */
export interface MathTarget {
  latex: string;
  display: boolean;
  element: HTMLElement;
}

export interface ContextTarget {
  linkHref: string | null;
  linkPos: number;
  image: HTMLImageElement | null;
  math: MathTarget | null;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 把纯文本转成可交给 insertContent 的片段：单行直接内联，多行按段落拆开。 */
export function plainTextToHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (!normalized.includes('\n')) return escapeHtml(normalized);
  return normalized
    .split('\n')
    .map((line) => (line.length > 0 ? `<p>${escapeHtml(line)}</p>` : '<p></p>'))
    .join('');
}

function copyLatexSource(latex: string): void {
  void copyText(latex).then((ok) =>
    notify(ok ? '已复制 LaTeX 源码' : '复制失败', ok ? 'success' : 'error'),
  );
}

function copyFormulaMarkdown(latex: string, display: boolean): void {
  void copyText(wrapMarkdownMath(latex, display)).then((ok) =>
    notify(ok ? '已复制 Markdown 公式' : '复制失败', ok ? 'success' : 'error'),
  );
}

function copyAsMathML(latex: string, display: boolean): void {
  void copyMathML(latex, display).then((ok) =>
    notify(ok ? '已复制 MathML' : '复制失败', ok ? 'success' : 'error'),
  );
}

function copyAsWord(latex: string, display: boolean): void {
  void copyMathToWord(latex, display).then((mode) => {
    if (mode === 'rich') notify('已复制公式，可直接粘贴到 Word', 'success');
    else if (mode === 'plain') notify('已复制 MathML 文本', 'success');
    else notify('复制失败', 'error');
  });
}

/** 把符号模板写进公式编辑 textarea：走原生输入命令让 React 受控状态同步更新。 */
function insertIntoField(field: HTMLTextAreaElement, symbol: LatexSymbol): void {
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  const beforeLength = field.value.length;
  const result = applyLatexSymbol(field.value, start, end, symbol);
  const inserted = result.value.slice(start, result.value.length - (beforeLength - end));
  field.focus();
  field.setSelectionRange(start, end);
  let ok = false;
  try {
    ok = document.execCommand('insertText', false, inserted);
  } catch {
    ok = false;
  }
  if (!ok) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(field, result.value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const applyCaret = () => field.setSelectionRange(result.caret, result.caret);
  applyCaret();
  window.requestAnimationFrame(() => {
    if (document.activeElement === field) applyCaret();
  });
}

function symbolMenuLabel(symbol: LatexSymbol): string {
  return symbol.label === symbol.name ? symbol.name : symbol.label + '  ' + symbol.name;
}

/** 输入控件（代码块 / 公式 / 前置元数据编辑器）自己的菜单：作用于该输入框的选区。 */
export function buildFieldItems(field: HTMLTextAreaElement | HTMLInputElement): MenuItem[] {
  const start = field.selectionStart ?? 0;
  const end = field.selectionEnd ?? 0;
  const hasSelection = end > start;
  const select = () => {
    field.focus();
    field.setSelectionRange(start, end);
  };
  return [
    {
      id: 'field-cut',
      label: '剪切',
      disabled: !hasSelection,
      onSelect: () => {
        select();
        document.execCommand('cut');
      },
    },
    {
      id: 'field-copy',
      label: '复制',
      disabled: !hasSelection,
      onSelect: () => {
        select();
        document.execCommand('copy');
      },
    },
    {
      id: 'field-paste',
      label: '粘贴',
      onSelect: () => {
        select();
        void (async () => {
          try {
            const text = await navigator.clipboard.readText();
            if (!text) return;
            document.execCommand('insertText', false, text);
          } catch {
            notify('无法读取剪贴板，请用 Ctrl+V 粘贴', 'info');
          }
        })();
      },
    },
    {
      id: 'field-select-all',
      label: '全选',
      onSelect: () => {
        field.focus();
        field.select();
      },
    },
  ];
}

/** 公式编辑框的专用右键菜单：基础编辑 + 完成编辑 + 符号子菜单 + 公式复制/导出。 */
export function buildMathFieldItems(field: HTMLTextAreaElement): MenuItem[] {
  const start = field.selectionStart ?? 0;
  const end = field.selectionEnd ?? 0;
  const selected = end > start ? field.value.slice(start, end) : field.value;
  const mathEl = field.closest('.notos-math-block, .notos-math-inline') as HTMLElement | null;
  const display = Boolean(mathEl?.classList.contains('notos-math-block'));
  const symbolMenus: MenuItem[] = MATH_SYMBOL_GROUPS.map((group, index) => ({
    id: 'math-symbols-' + group.id,
    label: group.name,
    separatorBefore: index === 0,
    children: group.symbols.map((symbol) => ({
      id: 'math-symbol-' + group.id + '-' + symbol.id,
      label: symbolMenuLabel(symbol),
      onSelect: () => insertIntoField(field, symbol),
    })),
  }));
  return [
    ...buildFieldItems(field),
    {
      id: 'math-field-finish',
      label: '完成编辑',
      separatorBefore: true,
      onSelect: () => {
        field.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
    },
    ...symbolMenus,
    {
      id: 'math-field-copy-latex',
      label: '复制为 LaTeX',
      separatorBefore: true,
      onSelect: () => copyLatexSource(selected),
    },
    {
      id: 'math-field-copy-markdown',
      label: '复制为 Markdown',
      onSelect: () => copyFormulaMarkdown(selected, display),
    },
    {
      id: 'math-field-copy-mathml',
      label: '复制为 MathML',
      onSelect: () => copyAsMathML(selected, display),
    },
    {
      id: 'math-field-copy-word',
      label: '复制到 Word',
      onSelect: () => copyAsWord(selected, display),
    },
  ];
}

export interface BodyMenuDeps {
  editor: Editor;
  paneId: string;
  docId: string;
  docPath: string | null;
  onOpenImage: (src: string, alt: string) => void;
  focusImageAlt: (img: HTMLImageElement) => void;
  uploadImageToHost?: (img: HTMLImageElement, src: string) => void;
  linkCaret: (pos: number) => number;
  cutSelection: () => void;
  copySelection: () => void;
  pasteFromClipboard: () => Promise<void>;
  markdownForSelection: () => string;
  plainTextForSelection: () => string;
  htmlForSelection: () => string;
  insertBlockAfter: (typeName: string, attrs?: Record<string, unknown>) => void;
  insertMathBlock: () => void;
  deleteBlock: () => void;
  deleteMathNode: (math: MathTarget) => void;
  copyBlockLink: () => Promise<void>;
}

/** 构造正文右键菜单项。 */
export function buildBodyMenuItems(target: ContextTarget, deps: BodyMenuDeps): MenuItem[] {
  const { editor, paneId, docId, docPath } = deps;
  const { linkHref, linkPos, image, math } = target;
  const { empty } = editor.state.selection;
  const chain = () => editor.chain().focus();
  const slug = blockAnchorSlug(editor);

  const mathContextItems = (item: MathTarget): MenuItem[] => {
    const items: MenuItem[] = [
      {
        id: 'math-edit',
        label: '编辑公式',
        onSelect: () => {
          const render = item.element.querySelector('.notos-math-render') as HTMLElement | null;
          (render ?? item.element).click();
        },
      },
      { id: 'math-copy-latex', label: '复制为 LaTeX', onSelect: () => copyLatexSource(item.latex) },
      {
        id: 'math-copy-markdown',
        label: '复制为 Markdown',
        onSelect: () => copyFormulaMarkdown(item.latex, item.display),
      },
      {
        id: 'math-copy-mathml',
        label: '复制为 MathML',
        onSelect: () => copyAsMathML(item.latex, item.display),
      },
      {
        id: 'math-copy-word',
        label: '复制到 Word',
        onSelect: () => copyAsWord(item.latex, item.display),
      },
    ];
    if (!item.display) {
      items.push({
        id: 'math-delete',
        label: '删除公式',
        danger: true,
        onSelect: () => deps.deleteMathNode(item),
      });
    }
    return items;
  };

  const contextual: MenuItem[] = [];
  if (image) {
    const src = image.getAttribute('data-notos-src') ?? image.getAttribute('src') ?? '';
    const alt = image.alt ?? '';
    contextual.push(
      { id: 'image-view', label: '查看大图', onSelect: () => deps.onOpenImage(src, alt) },
      { id: 'image-edit-alt', label: '编辑图片描述', onSelect: () => deps.focusImageAlt(image) },
      {
        id: 'image-copy-src',
        label: '复制图片地址',
        onSelect: () => {
          void copyText(src).then((ok) =>
            notify(ok ? '图片地址已复制' : '复制失败', ok ? 'success' : 'error'),
          );
        },
      },
    );
    if (
      deps.uploadImageToHost &&
      docPath &&
      src &&
      !isRemote(src) &&
      useSettingsStore.getState().imageUploader !== 'local'
    ) {
      contextual.push({
        id: 'image-upload-host',
        label: '上传到图床并替换链接',
        onSelect: () => deps.uploadImageToHost?.(image, src),
      });
    }
  } else if (math) {
    contextual.push(...mathContextItems(math));
  } else if (linkHref) {
    contextual.push(
      {
        id: 'link-open',
        label: '打开链接',
        onSelect: () => {
          void handleLink(linkHref, docPath, { docId, paneId });
        },
      },
      {
        id: 'link-copy',
        label: '复制链接地址',
        onSelect: () => {
          void copyText(linkHref).then((ok) =>
            notify(ok ? '链接地址已复制' : '复制失败', ok ? 'success' : 'error'),
          );
        },
      },
      {
        id: 'link-edit',
        label: '编辑链接…',
        onSelect: () => {
          editor
            .chain()
            .focus()
            .setTextSelection(deps.linkCaret(linkPos))
            .extendMarkRange('link')
            .run();
          void openLinkPrompt(editor);
        },
      },
      {
        id: 'link-remove',
        label: '移除链接',
        onSelect: () => {
          editor
            .chain()
            .focus()
            .setTextSelection(deps.linkCaret(linkPos))
            .extendMarkRange('link')
            .unsetLink()
            .run();
        },
      },
    );
  }

  const formatItems: MenuItem[] = [
    { id: 'bold', label: '加粗', onSelect: () => chain().toggleBold().run() },
    { id: 'italic', label: '斜体', onSelect: () => chain().toggleItalic().run() },
    { id: 'strike', label: '删除线', onSelect: () => chain().toggleStrike().run() },
    { id: 'inline-code', label: '行内代码', onSelect: () => chain().toggleCode().run() },
    { id: 'highlight', label: '高亮', onSelect: () => chain().toggleHighlight().run() },
    { id: 'link', label: '链接…', onSelect: () => void openLinkPrompt(editor) },
    {
      id: 'clear-format',
      label: '清除格式',
      separatorBefore: true,
      onSelect: () => chain().unsetAllMarks().clearNodes().run(),
    },
  ];

  const paragraphItems: MenuItem[] = [
    { id: 'paragraph', label: '正文', onSelect: () => chain().setParagraph().run() },
    ...[1, 2, 3, 4, 5, 6].map((level) => ({
      id: 'heading-' + level,
      label: '标题 ' + level,
      onSelect: () =>
        chain()
          .setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 })
          .run(),
    })),
    { id: 'blockquote', label: '引用', separatorBefore: true, onSelect: () => chain().toggleBlockquote().run() },
    { id: 'code-block', label: '代码块', onSelect: () => chain().setNode('codeBlock').run() },
    { id: 'math-block', label: '公式块', onSelect: () => deps.insertMathBlock() },
    { id: 'hr', label: '分割线', separatorBefore: true, onSelect: () => chain().focus().setHorizontalRule().run() },
    {
      id: 'table',
      label: '表格',
      onSelect: () =>
        chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    { id: 'toc', label: '目录', onSelect: () => deps.insertBlockAfter('toc') },
  ];

  const copyAsItems: MenuItem[] = [
    {
      id: 'copy-as-markdown',
      label: '复制为 Markdown',
      onSelect: () => {
        const md = deps.markdownForSelection();
        void copyText(md).then((ok) =>
          notify(ok ? '已复制 Markdown' : '复制失败', ok ? 'success' : 'error'),
        );
      },
    },
    {
      id: 'copy-as-plain',
      label: '复制为纯文本',
      onSelect: () => {
        const text = deps.plainTextForSelection();
        void copyText(text).then((ok) =>
          notify(ok ? '已复制纯文本' : '复制失败', ok ? 'success' : 'error'),
        );
      },
    },
    {
      id: 'copy-as-html',
      label: '复制为 HTML',
      onSelect: () => {
        const html = deps.htmlForSelection();
        void copyText(html).then((ok) =>
          notify(ok ? '已复制 HTML' : '复制失败', ok ? 'success' : 'error'),
        );
      },
    },
  ];

  const insertParagraph = (where: 'before' | 'after') => {
    const range = currentBlockRange(editor);
    if (!range) return;
    const paragraph = editor.state.schema.nodes.paragraph;
    if (!paragraph) return;
    const at = where === 'before' ? range.offset : range.offset + range.size;
    const tr = editor.state.tr.insert(at, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, Math.min(at + 1, tr.doc.content.size)));
    editor.view.dispatch(tr);
    editor.commands.focus();
  };

  const listItems: MenuItem[] = [
    { id: 'bullet-list', label: '无序列表', onSelect: () => chain().toggleBulletList().run() },
    { id: 'ordered-list', label: '有序列表', onSelect: () => chain().toggleOrderedList().run() },
    { id: 'task-list', label: '任务列表', onSelect: () => chain().toggleTaskList().run() },
  ];

  const moveBlock = (direction: -1 | 1) => {
    const tr = buildMoveBlockTransaction(editor.state, direction);
    if (!tr) return;
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
  };
  const canMoveUp = buildMoveBlockTransaction(editor.state, -1) !== null;
  const canMoveDown = buildMoveBlockTransaction(editor.state, 1) !== null;

  return [
    ...contextual,
    {
      id: 'cut',
      label: '剪切',
      disabled: empty,
      separatorBefore: contextual.length > 0,
      onSelect: deps.cutSelection,
    },
    { id: 'copy', label: '复制', disabled: empty, onSelect: deps.copySelection },
    { id: 'paste', label: '粘贴', onSelect: () => void deps.pasteFromClipboard() },
    { id: 'copy-as', label: '复制为', children: copyAsItems },
    { id: 'select-all', label: '全选', onSelect: () => chain().selectAll().run() },
    { id: 'format', label: '格式', separatorBefore: true, children: formatItems },
    { id: 'paragraph-menu', label: '段落', children: paragraphItems },
    { id: 'list-menu', label: '列表', children: listItems },
    {
      id: 'insert-para-before',
      label: '在上方插入段落',
      separatorBefore: true,
      onSelect: () => insertParagraph('before'),
    },
    { id: 'insert-para-after', label: '在下方插入段落', onSelect: () => insertParagraph('after') },
    {
      id: 'move-up',
      label: '上移块',
      separatorBefore: true,
      disabled: !canMoveUp,
      onSelect: () => moveBlock(-1),
    },
    {
      id: 'move-down',
      label: '下移块',
      disabled: !canMoveDown,
      onSelect: () => moveBlock(1),
    },
    ...(slug
      ? [
          {
            id: 'copy-link',
            label: '复制块链接',
            separatorBefore: true,
            onSelect: () => void deps.copyBlockLink(),
          } satisfies MenuItem,
        ]
      : []),
    {
      id: 'delete-block',
      label: '删除块',
      danger: true,
      separatorBefore: !slug,
      onSelect: deps.deleteBlock,
    },
  ];
}
