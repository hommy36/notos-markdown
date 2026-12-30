import { useDocumentsStore } from '../stores/documentsStore';
import { findPane, usePanesStore } from '../stores/panesStore';
import { createDocumentWithContent } from './documentService';
import { getEditor, getSourceView, paneDocKey } from './editorRegistry';
import { parseText } from './markdownBridge';
import { notify } from '../stores/toastStore';

/** 从 Markdown 内容推断标题（优先首行一级标题，否则回退默认标题）。 */
export function inferMarkdownTitle(markdown: string, fallback = 'AI 生成文档'): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^#{1,3}\s+(.+?)\s*#*$/.exec(trimmed);
    if (match) return match[1].trim().slice(0, 60) || fallback;
    break;
  }
  return fallback;
}

function activeEditorTarget() {
  const panes = usePanesStore.getState();
  const leaf = panes.activePaneId ? findPane(panes.root, panes.activePaneId) : null;
  const docId = leaf?.activeTabId ?? null;
  const mode = docId ? (leaf?.viewModes[docId] ?? 'edit') : 'edit';
  const key = docId && panes.activePaneId ? paneDocKey(panes.activePaneId, docId) : '';
  return { paneId: panes.activePaneId, docId, mode, key };
}

function insertIntoPm(
  editor: NonNullable<ReturnType<typeof getEditor>>,
  markdown: string,
  replaceSelection: boolean,
): boolean {
  const cleaned = markdown.replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return false;
  try {
    const docJSON = parseText(cleaned).docJSON;
    const nodes = Array.isArray(docJSON.content) ? docJSON.content : [];
    const { from, to } = editor.state.selection;
    if (nodes.length === 1 && nodes[0]?.type === 'paragraph' && Array.isArray(nodes[0].content)) {
      const inline = nodes[0].content;
      const chain = editor.chain().focus();
      if (replaceSelection && from !== to) {
        chain.deleteRange({ from, to }).insertContentAt(from, inline).run();
      } else {
        chain.insertContent(inline).run();
      }
      return true;
    }
    if (nodes.length > 0) {
      const chain = editor.chain().focus();
      if (replaceSelection && from !== to) {
        chain.deleteRange({ from, to }).insertContentAt(from, nodes).run();
      } else {
        chain.insertContent(nodes).run();
      }
      return true;
    }
  } catch {
    /* 若结构化解析失败，降级为纯文本插入 */
  }
  const chain = editor.chain().focus();
  if (replaceSelection) {
    chain.insertContent(cleaned).run();
  } else {
    const to = editor.state.selection.to;
    chain.insertContentAt(to, cleaned).run();
  }
  return true;
}

/**
 * 将 AI 生成的 Markdown 插入当前活动文档光标处。
 * 阅读模式或无打开文档时自动降级为新建文档。
 */
export function insertMarkdownIntoActiveDoc(markdown: string): 'inserted' | 'created' | 'noop' {
  const content = markdown.replace(/\r\n?/g, '\n');
  if (!content.trim()) return 'noop';
  const { docId, mode, key } = activeEditorTarget();
  if (!docId || mode === 'read') {
    createDocumentWithContent(content, inferMarkdownTitle(content));
    notify('当前无编辑区，已保存为新文档', 'info');
    return 'created';
  }
  if (mode === 'source') {
    const view = key ? getSourceView(key) : null;
    if (!view) {
      createDocumentWithContent(content, inferMarkdownTitle(content));
      notify('已保存为新文档', 'info');
      return 'created';
    }
    const pos = view.state.selection.main.head;
    view.dispatch({
      changes: { from: pos, to: pos, insert: content },
      selection: { anchor: pos + content.length },
      scrollIntoView: true,
    });
    view.focus();
    notify('已插入到源码光标处', 'success');
    return 'inserted';
  }
  const editor = key ? getEditor(key) : null;
  if (!editor || editor.isDestroyed || !editor.isEditable) {
    createDocumentWithContent(content, inferMarkdownTitle(content));
    notify('已保存为新文档', 'info');
    return 'created';
  }
  if (insertIntoPm(editor, content, false)) {
    notify('已插入到光标处', 'success');
    return 'inserted';
  }
  return 'noop';
}

/** 使用 AI 生成的 Markdown 替换当前选区（无选区时退化为光标处插入）。 */
export function replaceActiveSelectionWithMarkdown(markdown: string): 'replaced' | 'created' | 'noop' {
  const content = markdown.replace(/\r\n?/g, '\n');
  if (!content.trim()) return 'noop';
  const { docId, mode, key } = activeEditorTarget();
  if (!docId || mode === 'read') {
    createDocumentWithContent(content, inferMarkdownTitle(content));
    notify('当前无编辑区，已保存为新文档', 'info');
    return 'created';
  }
  if (mode === 'source') {
    const view = key ? getSourceView(key) : null;
    if (!view) return 'noop';
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: content },
      selection: { anchor: from + content.length },
      scrollIntoView: true,
    });
    view.focus();
    notify(from === to ? '已插入到光标处' : '已替换选中内容', 'success');
    return 'replaced';
  }
  const editor = key ? getEditor(key) : null;
  if (!editor || editor.isDestroyed || !editor.isEditable) return 'noop';
  const hasSel = !editor.state.selection.empty;
  if (insertIntoPm(editor, content, true)) {
    notify(hasSel ? '已替换选中内容' : '已插入到光标处', 'success');
    return 'replaced';
  }
  return 'noop';
}

/** 将 AI 输出保存为一个新的未命名文档标签。 */
export function saveMarkdownAsNewDoc(markdown: string, suggestedTitle?: string): string | null {
  const content = markdown.replace(/\r\n?/g, '\n');
  if (!content.trim()) return null;
  const title = suggestedTitle?.trim() || inferMarkdownTitle(content);
  const id = createDocumentWithContent(content, title);
  const session = useDocumentsStore.getState().get(id);
  notify('已创建新文档：' + (session?.title ?? title), 'success');
  return id;
}

/** 把代码块包成 fenced code block 插入活动文档。 */
export function insertCodeBlockIntoActiveDoc(lang: string, code: string): 'inserted' | 'created' | 'noop' {
  const cleanLang = lang.trim();
  const fence = code.includes('```') ? '````' : '```';
  const body = code.endsWith('\n') ? code.slice(0, -1) : code;
  const md = `${fence}${cleanLang}\n${body}\n${fence}\n`;
  return insertMarkdownIntoActiveDoc(md);
}
