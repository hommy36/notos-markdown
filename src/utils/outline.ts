import type { Editor } from '@tiptap/core';
import type { JSONContent } from '@tiptap/core';

export interface OutlineItem {
  id: string;
  level: number;
  text: string;
  /** 标题文本起点位置（可用于 setTextSelection）；无法确定时为 -1。 */
  pos: number;
  /** 标题节点自身的位置（可用于 view.nodeDOM）；无法确定时为 -1。 */
  nodePos: number;
}

function textOf(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map(textOf).join('');
}

export function outlineFromJSON(json: JSONContent | null): OutlineItem[] {
  const items: OutlineItem[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'heading') {
      items.push({
        id: 'h' + items.length,
        level: Number(node.attrs?.level ?? 1),
        text: textOf(node).trim() || '（空标题）',
        pos: -1,
        nodePos: -1,
      });
    }
    (node.content ?? []).forEach(walk);
  };
  if (json) walk(json);
  return items;
}

export function outlineFromEditor(editor: Editor): OutlineItem[] {
  const items: OutlineItem[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      items.push({
        id: 'h' + pos,
        level: Number(node.attrs.level ?? 1),
        text: node.textContent.trim() || '（空标题）',
        pos: pos + 1,
        nodePos: pos,
      });
      return false;
    }
    return true;
  });
  return items;
}

export function outlineFromMarkdown(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const lines = text.split(/\r?\n/);
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const marker = fence[1]!;
      if (!fenceChar) {
        fenceChar = marker.charAt(0);
        fenceLen = marker.length;
      } else if (marker.charAt(0) === fenceChar && marker.length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;

    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      items.push({
        id: 'md-' + i,
        level: heading[1]!.length,
        text: heading[2]!.trim() || '（空标题）',
        pos: -1,
        nodePos: -1,
      });
    }
  }
  return items;
}

export function countWords(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const latin = (text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ').match(/[A-Za-z0-9_'-]+/g) ?? []).length;
  return cjk + latin;
}
