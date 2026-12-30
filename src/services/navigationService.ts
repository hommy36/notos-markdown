import { EditorView } from '@codemirror/view';
import type { Editor } from '@tiptap/core';
import { safeTextSelection, textOffsetToPmPos } from '../editor';
import { getEditor, paneDocKey } from './editorRegistry';
import { ensureText, getAnchors } from './documentService';
import { findPane, usePanesStore } from '../stores/panesStore';
import type { ViewMode } from '../stores/documentsStore';
import { notify } from '../stores/toastStore';

/**
 * 导航服务：检索结果 / 反链跳转时的「定位到某行某段」。
 *
 * 编辑器实例与源码视图都不属于本模块，这里只做只读定位 + 选区。
 */

interface TextRange {
  from: number;
  to: number;
}

/**
 * 把文本规范化（合并空白、转小写），并记录每个规范化字符对应的原始下标。
 * 这样「跨行、空白不一致」的检索片段也能在原文里定位。
 */
function normalizeForSearch(text: string): { normalized: string; map: number[] } {
  let normalized = '';
  const map: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (/\s/.test(ch)) {
      if (normalized.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      normalized += ' ';
      map.push(i);
      pendingSpace = false;
    }
    normalized += ch.toLowerCase();
    map.push(i);
  }
  return { normalized, map };
}

/**
 * 在文本里定位片段（忽略大小写与连续空白的差异）；找不到返回 null。
 * 当文档存在多处相同片段且提供 `hintLine` 时，优先返回距离该行最近的匹配。
 */
export function locateSnippet(text: string, snippet: string, hintLine?: number): TextRange | null {
  const needle = normalizeForSearch(snippet).normalized.trim();
  if (!needle) return null;
  const hay = normalizeForSearch(text);
  const matches: TextRange[] = [];
  let cursor = 0;
  while (cursor <= hay.normalized.length - needle.length) {
    const at = hay.normalized.indexOf(needle, cursor);
    if (at < 0) break;
    const from = hay.map[at] as number;
    const endIndex = at + needle.length - 1;
    const to = (hay.map[endIndex] ?? from) + 1;
    matches.push({ from, to });
    cursor = at + Math.max(1, needle.length);
  }
  if (matches.length === 0) return null;
  if (hintLine === undefined || matches.length === 1) return matches[0]!;
  const hintOffset = lineToOffset(text, hintLine);
  let best = matches[0]!;
  let bestDist = Math.abs(best.from - hintOffset);
  for (let i = 1; i < matches.length; i += 1) {
    const dist = Math.abs(matches[i]!.from - hintOffset);
    if (dist < bestDist) {
      best = matches[i]!;
      bestDist = dist;
    }
  }
  return best;
}

/** 把 1 起始的行号换算成字符偏移；越界时夹到末尾。 */
export function lineToOffset(text: string, line: number): number {
  if (line <= 1) return 0;
  let current = 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      current += 1;
      if (current === line) return i + 1;
    }
  }
  return text.length;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function viewModeOf(docId: string): { paneId: string | null; mode: ViewMode } {
  const state = usePanesStore.getState();
  const paneId = state.paneOf(docId);
  if (!paneId) return { paneId: null, mode: 'edit' };
  const leaf = findPane(state.root, paneId);
  return { paneId, mode: leaf?.viewModes[docId] ?? 'edit' };
}

/**
 * 等待编辑器挂载：检索结果点击后编辑器可能还没挂载完（openPath 之后立刻跳转）。
 * 源码模式下不存在 ProseMirror 编辑器，直接返回 null 交给源码回退。
 */
async function waitForEditor(docId: string, timeoutMs: number): Promise<Editor | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { paneId, mode } = viewModeOf(docId);
    if (paneId && mode === 'source') return null;
    if (paneId) {
      const editor = getEditor(paneDocKey(paneId, docId));
      if (editor) return editor;
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** 源码模式回退：CodeMirror 视图没有注册表，用 findFromDOM 从窗格 DOM 反查。 */
function findSourceView(docId: string): EditorView | null {
  const hosts = Array.from(document.querySelectorAll<HTMLElement>('.notos-source .cm-editor'));
  if (hosts.length === 0) return null;
  const docText = ensureText(docId);
  for (const host of hosts) {
    const view = EditorView.findFromDOM(host);
    if (view && view.state.doc.toString() === docText) return view;
  }
  if (hosts.length === 1) return EditorView.findFromDOM(hosts[0] as HTMLElement);
  return null;
}

/**
 * 跳到文档的某一行（可选定位到片段）。
 * 优先在 ProseMirror 文档里按片段定位，片段找不到时按行号定位；
 * 源码模式下改用 CodeMirror 视图按行 / 片段定位。
 * 返回是否成功定位（文档本身是否打开由调用方负责）。
 */
export async function jumpToLine(docId: string, line: number, snippet?: string): Promise<boolean> {
  const text = ensureText(docId);
  const target = snippet ? locateSnippet(text, snippet, line) : null;
  const offset = target ? target.from : lineToOffset(text, line);
  const length = target ? target.to - target.from : 0;

  const editor = await waitForEditor(docId, 900);
  if (editor) {
    const anchors = getAnchors(docId);
    const size = editor.state.doc.content.size;
    const from = clamp(textOffsetToPmPos(anchors, offset, size), 1, size);
    const to = length > 0 ? clamp(textOffsetToPmPos(anchors, offset + length, size), from, size) : from;
    editor
      .chain()
      .setTextSelection(safeTextSelection(editor.state.doc, from, to))
      .scrollIntoView()
      .run();
    if (editor.isEditable) editor.commands.focus();
    return true;
  }

  const view = findSourceView(docId);
  if (view) {
    const viewText = view.state.doc.toString();
    const hit = snippet ? locateSnippet(viewText, snippet, line) : null;
    const at = hit ? hit.from : lineToOffset(viewText, line);
    const selectionLength = hit ? hit.to - hit.from : 0;
    view.dispatch({
      selection: { anchor: at, head: at + selectionLength },
      scrollIntoView: true,
    });
    view.focus();
    return true;
  }

  notify('已打开文档，但无法定位到第 ' + line + ' 行', 'info');
  return false;
}
