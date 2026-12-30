import { useDocumentsStore } from '../stores/documentsStore';
import { findPane, usePanesStore } from '../stores/panesStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { useSettingsStore } from '../stores/settingsStore';
import { getActiveDocId, getActiveEditor, getEditor, getSourceView, paneDocKey } from './editorRegistry';
import { ensureText, openPath, reloadFromDisk, saveDocument } from './documentService';
import { ipc } from './ipc';
import { notify } from '../stores/toastStore';
import { dirname, isMarkdownPath, joinPath, normalizePath } from '../utils/path';

/** 聊天提示词里用户正文与附带上下文之间的分隔行；渲染时据此只展示用户正文。 */
export const AI_CONTEXT_SEPARATOR = '\n\n---\n\n';
export const MAX_DOC_CONTEXT_CHARS = 14000;
export const MAX_SELECTION_CONTEXT_CHARS = 6000;
export const MAX_MENTION_FILE_CHARS = 6000;
export const MAX_MENTION_SECTION_CHARS = 4000;

/** AI 输入框 `@` 上下文提及条目。 */
export interface AiMention {
  id: string;
  kind: 'file' | 'heading' | 'search';
  /** 简短展示名（药丸标签）。 */
  label: string;
  /** 文件绝对路径（file / heading 必填）。 */
  path?: string;
  /** 目标章节标题文本（heading 必填）。 */
  heading?: string;
  /** 全库检索关键词（search 必填）。 */
  query?: string;
}

export interface MarkdownHeadingRange {
  level: number;
  text: string;
  startLine: number;
  endLine: number;
}

/** 提取 Markdown 中的 ATX 标题及其对应章节行范围（跳过 fenced code block）。 */
export function extractMarkdownHeadings(text: string): MarkdownHeadingRange[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const raw: { level: number; text: string; startLine: number }[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    const hMatch = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (hMatch) {
      raw.push({ level: hMatch[1]!.length, text: hMatch[2]!.trim(), startLine: i });
    }
  }
  return raw.map((item, idx) => {
    let endLine = lines.length;
    for (let j = idx + 1; j < raw.length; j += 1) {
      if (raw[j]!.level <= item.level) {
        endLine = raw[j]!.startLine;
        break;
      }
    }
    return { ...item, endLine };
  });
}

/** 按标题文本抽取某个 Markdown 章节的正文（含子章节）。 */
export function extractSectionByHeading(text: string, headingText: string): string {
  const target = headingText.trim().toLowerCase();
  if (!target) return '';
  const headings = extractMarkdownHeadings(text);
  const hit =
    headings.find((h) => h.text.toLowerCase() === target) ??
    headings.find((h) => h.text.toLowerCase().includes(target));
  if (!hit) return '';
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return lines.slice(hit.startLine, hit.endLine).join('\n').trim();
}

/** 将一条 `@` 提及解析成注入提示词的上下文块；读取失败返回 null。 */
export async function resolveMentionBlock(
  mention: AiMention,
  workspaceRoot: string | null,
): Promise<string | null> {
  if (mention.kind === 'file' && mention.path) {
    try {
      const res = await ipc.readMarkdown(mention.path);
      const { text, truncated } = truncateContext(res.text, MAX_MENTION_FILE_CHARS);
      return (
        '【引用文件：' +
        mention.label +
        '（' +
        mention.path +
        '）】' +
        (truncated ? '（内容过长，已截断）' : '') +
        '\n```markdown\n' +
        text +
        '\n```'
      );
    } catch {
      return null;
    }
  }
  if (mention.kind === 'heading' && mention.path && mention.heading) {
    try {
      const res = await ipc.readMarkdown(mention.path);
      const section = extractSectionByHeading(res.text, mention.heading);
      if (!section) return null;
      const { text, truncated } = truncateContext(section, MAX_MENTION_SECTION_CHARS);
      return (
        '【引用章节：' +
        mention.label +
        '（' +
        mention.path +
        '）】' +
        (truncated ? '（内容过长，已截断）' : '') +
        '\n```markdown\n' +
        text +
        '\n```'
      );
    } catch {
      return null;
    }
  }
  if (mention.kind === 'search' && mention.query && workspaceRoot) {
    try {
      const hits = await ipc.searchWorkspace(workspaceRoot, mention.query, 6);
      if (hits.length === 0) return null;
      const body = hits
        .map((hit, idx) => `${idx + 1}. ${hit.title} (${hit.rel_path}:${hit.line})\n   ${hit.snippet}`)
        .join('\n');
      return '【检索结果：' + mention.query + '】\n```text\n' + body + '\n```';
    } catch {
      return null;
    }
  }
  return null;
}

export interface ActiveDocMeta {
  docId: string;
  paneId: string;
  title: string;
  path: string | null;
}

/** 当前活动窗格的活动文档元信息；没有打开文档时返回 null。 */
export function getActiveDocMeta(): ActiveDocMeta | null {
  const panes = usePanesStore.getState();
  const leaf = panes.activePaneId ? findPane(panes.root, panes.activePaneId) : null;
  const docId = leaf?.activeTabId ?? getActiveDocId();
  if (!docId) return null;
  const session = useDocumentsStore.getState().documents[docId];
  if (!session) return null;
  return { docId, paneId: panes.activePaneId || '', title: session.title, path: session.path };
}

function textBetweenSelection(editor: NonNullable<ReturnType<typeof getActiveEditor>>): string {
  const selection = editor.state.selection;
  if (selection.empty) return '';
  return editor.state.doc.textBetween(selection.from, selection.to, '\n', (leaf) =>
    leaf.type.name === 'hardBreak' ? '\n' : '',
  );
}

/** 活动文档当前编辑器的纯文本选区（支持 WYSIWYG 与源码模式）；无选区时返回空串。 */
export function getActiveSelectionText(): string {
  const meta = getActiveDocMeta();
  if (!meta) return '';
  const key = meta.paneId ? paneDocKey(meta.paneId, meta.docId) : '';
  const editor =
    (key ? getEditor(key) : null) ??
    (getActiveDocId() === meta.docId ? getActiveEditor() : null);
  if (editor && !editor.isDestroyed) {
    try {
      return textBetweenSelection(editor);
    } catch {
      return '';
    }
  }
  const sourceView = key ? getSourceView(key) : null;
  if (sourceView) {
    try {
      const { from, to } = sourceView.state.selection.main;
      if (from === to) return '';
      return sourceView.state.sliceDoc(from, to);
    } catch {
      return '';
    }
  }
  return '';
}

/** AI 工作目录：优先已打开的工作区根目录，单文件模式下回退当前文档所在目录。 */
export function resolveAgentCwd(): string | null {
  const root = useWorkspaceStore.getState().root;
  if (root) return normalizePath(root);
  const meta = getActiveDocMeta();
  if (meta?.path) {
    const dir = dirname(meta.path);
    if (dir && dir !== '.') return dir;
  }
  return null;
}

/** 折叠路径中的 `.` 与 `..` 段，保留 Windows 盘符 / UNC / POSIX 根前缀。 */
function collapsePathSegments(input: string): string {
  const raw = input.trim();
  if (!raw) return '';
  const uncMatch = /^\\\\([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/.exec(raw);
  if (uncMatch) {
    const prefix = '\\\\' + uncMatch[1] + '\\' + uncMatch[2];
    const parts: string[] = [];
    for (const seg of (uncMatch[3] ?? '').split(/[/\\]/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length > 0) parts.pop();
        continue;
      }
      parts.push(seg);
    }
    return parts.length > 0 ? prefix + '\\' + parts.join('\\') : prefix;
  }
  const driveMatch = /^([A-Za-z]:)[\\/](.*)$/.exec(raw);
  if (driveMatch) {
    const prefix = driveMatch[1].toUpperCase() + '\\';
    const parts: string[] = [];
    for (const seg of driveMatch[2].split(/[/\\]/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length > 0) parts.pop();
        continue;
      }
      parts.push(seg);
    }
    return prefix + parts.join('\\');
  }
  if (raw.startsWith('/')) {
    const parts: string[] = [];
    for (const seg of raw.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length > 0) parts.pop();
        continue;
      }
      parts.push(seg);
    }
    return '/' + parts.join('/');
  }
  return normalizePath(raw);
}

/** 工具输入里的文件路径（可能是相对 cwd 的路径）解析并归一化为绝对路径。 */
export function resolveToolPath(cwd: string | null, rawPath: string): string {
  const raw = rawPath.trim();
  if (!raw) return '';
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(raw)) return collapsePathSegments(raw);
  if (!cwd) return normalizePath(raw);
  return collapsePathSegments(joinPath(cwd, raw));
}

/** 打开 AI 引用的文件路径：Markdown 在编辑器内打开，其它文件在资源管理器中定位。 */
export async function openAiFileReference(cwd: string | null, rawPath: string): Promise<void> {
  const target = resolveToolPath(cwd, rawPath);
  if (!target) return;
  if (isMarkdownPath(target)) {
    await openPath(target);
    return;
  }
  try {
    await ipc.revealInExplorer(target);
  } catch (error) {
    notify('无法在资源管理器中定位文件：' + String(error), 'error');
  }
}

function truncateContext(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max), truncated: true };
}

export interface ChatPromptResult {
  prompt: string;
  usedDoc: boolean;
  usedSelection: boolean;
}

/**
 * 构造发送给 CLI 的聊天提示词：用户正文 + 可选的当前文档 / 当前选区上下文。
 * 未附带任何上下文时原样返回用户输入。
 */
export function buildChatPrompt(
  userText: string,
  options: { includeDoc: boolean; includeSelection: boolean; mentionBlocks?: string[] },
): ChatPromptResult {
  const blocks: string[] = [];
  let usedDoc = false;
  let usedSelection = false;
  const meta = getActiveDocMeta();
  if (meta && options.includeDoc) {
    const session = useDocumentsStore.getState().documents[meta.docId];
    if (session) {
      const raw = ensureText(meta.docId);
      if (raw.trim()) {
        const { text, truncated } = truncateContext(raw, MAX_DOC_CONTEXT_CHARS);
        usedDoc = true;
        blocks.push(
          '【当前文档：' +
            meta.title +
            (meta.path ? '（' + meta.path + '）' : '') +
            '】' +
            (truncated ? '（内容过长，已截断）' : '') +
            '\n```markdown\n' +
            text +
            '\n```',
        );
      }
    }
  }
  if (meta && options.includeSelection) {
    const raw = getActiveSelectionText();
    if (raw.trim()) {
      const { text, truncated } = truncateContext(raw, MAX_SELECTION_CONTEXT_CHARS);
      usedSelection = true;
      blocks.push(
        '【当前选中内容】' + (truncated ? '（内容过长，已截断）' : '') + '\n```text\n' + text + '\n```',
      );
    }
  }
  for (const block of options.mentionBlocks ?? []) {
    if (block.trim()) blocks.push(block);
  }
  if (blocks.length === 0) {
    return { prompt: userText, usedDoc, usedSelection };
  }
  return {
    prompt: userText + AI_CONTEXT_SEPARATOR + blocks.join('\n\n'),
    usedDoc,
    usedSelection,
  };
}

/** 把聊天提示词拆回「用户正文」与「附带上下文」（用于气泡显示）。 */
export function splitPromptContext(text: string): { userText: string; context: string } {
  const index = text.indexOf(AI_CONTEXT_SEPARATOR);
  if (index < 0) return { userText: text, context: '' };
  return {
    userText: text.slice(0, index),
    context: text.slice(index + AI_CONTEXT_SEPARATOR.length),
  };
}

export interface ParsedMentionPill {
  kind: 'file' | 'heading' | 'search';
  label: string;
  detail?: string;
}

export interface ParsedPromptContext {
  docLabel: string | null;
  docPath: string | null;
  selectionText: string | null;
  mentions: ParsedMentionPill[];
  body: string;
}

const DOC_HEADER_RE = /【当前文档：([^】]+)】(?:（内容过长，已截断）)?\r?\n```markdown\r?\n[\s\S]*?\r?\n```/;
const SELECTION_BLOCK_RE =
  /【当前选中内容】(?:（内容过长，已截断）)?\r?\n```text\r?\n([\s\S]*?)\r?\n```/;
const MENTION_BLOCK_RE =
  /【(引用文件|引用章节|检索结果)：([^】]+)】(?:（内容过长，已截断）)?\r?\n```(?:markdown|text)\r?\n[\s\S]*?\r?\n```/g;

/** 解析用户消息中附带的文档、选区与 `@` 提及上下文，供气泡折叠为精巧标签。 */
export function parseUserPromptContext(text: string): ParsedPromptContext {
  const { userText, context } = splitPromptContext(text);
  if (!context) {
    return { docLabel: null, docPath: null, selectionText: null, mentions: [], body: text };
  }
  let docLabel: string | null = null;
  let docPath: string | null = null;
  const docMatch = DOC_HEADER_RE.exec(context);
  if (docMatch) {
    const rawTitle = docMatch[1].trim();
    const pathMatch = /^(.+?)（(.+)）$/.exec(rawTitle);
    if (pathMatch) {
      docLabel = pathMatch[1].trim();
      docPath = pathMatch[2].trim();
    } else {
      docLabel = rawTitle;
    }
  }
  let selectionText: string | null = null;
  const selMatch = SELECTION_BLOCK_RE.exec(context);
  if (selMatch) {
    selectionText = selMatch[1];
  }
  const mentions: ParsedMentionPill[] = [];
  for (const match of context.matchAll(MENTION_BLOCK_RE)) {
    const tag = match[1];
    const raw = match[2].trim();
    const pathMatch = /^(.+?)（(.+)）$/.exec(raw);
    const label = pathMatch ? pathMatch[1].trim() : raw;
    const detail = pathMatch ? pathMatch[2].trim() : undefined;
    mentions.push({
      kind: tag === '引用章节' ? 'heading' : tag === '检索结果' ? 'search' : 'file',
      label,
      detail,
    });
  }
  if (!docLabel && selectionText === null && mentions.length === 0) {
    return { docLabel: null, docPath: null, selectionText: null, mentions: [], body: text };
  }
  return { docLabel, docPath, selectionText, mentions, body: userText };
}

/** 当前文档的纯文本全文（用于行内改写把上下文发给 CLI）。 */
export function getActiveDocText(): string {
  const meta = getActiveDocMeta();
  if (!meta) return '';
  return ensureText(meta.docId);
}

/**
 * 可写 / 跳过权限的原生模式下 Agent 会直接改盘：发送前若当前文档有未保存编辑且开启了自动保存，
 * 立即落盘，避免 Agent 读到旧内容或写入后触发保存冲突。
 */
export async function flushActiveDocForAi(): Promise<void> {
  const meta = getActiveDocMeta();
  if (!meta) return;
  if (!useSettingsStore.getState().autoSave) return;
  const session = useDocumentsStore.getState().documents[meta.docId];
  if (!session || !session.dirty || !session.path || session.conflict || session.deletedOnDisk) {
    return;
  }
  await saveDocument(meta.docId).catch(() => undefined);
}

export function isUnderRoot(path: string, root: string): boolean {
  const p = normalizePath(path).toLowerCase();
  const r = normalizePath(root).toLowerCase().replace(/\\+$/, '');
  return p === r || p.startsWith(r + '\\');
}

/**
 * 回合结束后复核当前工作目录下已打开文档的磁盘 mtime。
 * 自身保存后的 500ms 事件抑制窗口或 watcher 偶发丢事件时，Agent 的直接改盘仍会被发现。
 */
export function recheckDocsUnder(root: string | null, delayMs = 800): void {
  if (!root) return;
  setTimeout(() => {
    void (async () => {
      const docs = Object.values(useDocumentsStore.getState().documents).filter(
        (doc) => doc.path && isUnderRoot(doc.path, root),
      );
      for (const doc of docs) {
        const current = useDocumentsStore.getState().documents[doc.id];
        if (!current?.path || current.conflict || current.deletedOnDisk) continue;
        try {
          const res = await ipc.readMarkdown(current.path);
          if (current.diskMtime !== null && Math.abs(res.mtime_ms - current.diskMtime) <= 1) {
            continue;
          }
          const latest = useDocumentsStore.getState().documents[doc.id];
          if (!latest) continue;
          if (latest.dirty) {
            useDocumentsStore.getState().update(doc.id, { conflict: { diskMtime: res.mtime_ms } });
          } else {
            await reloadFromDisk(doc.id);
          }
        } catch {
          /* 文件被删除或暂时不可读：交给文件监听处理 */
        }
      }
    })();
  }, delayMs);
}
