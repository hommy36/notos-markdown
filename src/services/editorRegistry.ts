import type { Editor } from '@tiptap/core';
import type { EditorView } from '@codemirror/view';

let active: Editor | null = null;
let activeDocId: string | null = null;
const byKey = new Map<string, Editor>();
// 源码模式（CodeMirror）视图：不进入 active/byKey，只按窗格 + 文档登记，供系统拖入图片等全局操作使用
const sourceViews = new Map<string, EditorView>();

export function paneDocKey(paneId: string, docId: string): string {
  return paneId + ':' + docId;
}

/** 记录最近获得焦点的编辑器实例及其文档，供全局操作（拖入图片、快捷键）使用。 */
export function setActiveEditor(editor: Editor | null, docId: string | null = null): void {
  active = editor;
  activeDocId = editor ? docId : null;
}

export function getActiveEditor(): Editor | null {
  return active;
}

export function getActiveDocId(): string | null {
  return activeDocId;
}

export function registerEditor(key: string, editor: Editor): void {
  byKey.set(key, editor);
}

export function unregisterEditor(key: string): void {
  byKey.delete(key);
}

export function getEditor(key: string): Editor | null {
  return byKey.get(key) ?? null;
}

export function registerSourceView(key: string, view: EditorView): void {
  sourceViews.set(key, view);
}

export function unregisterSourceView(key: string): void {
  sourceViews.delete(key);
}

export function getSourceView(key: string): EditorView | null {
  return sourceViews.get(key) ?? null;
}
