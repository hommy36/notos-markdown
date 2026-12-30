import { create } from 'zustand';
import type { Editor } from '@tiptap/core';
import { promptDialog } from '../../stores/dialogStore';
import { findPane, usePanesStore } from '../../stores/panesStore';
import { openSlashAiGenerate, type SlashAiPreset } from '../../services/aiRewrite';

function runSlashAi(editor: Editor, preset: SlashAiPreset): void {
  const panes = usePanesStore.getState();
  const paneId = panes.activePaneId;
  const leaf = paneId ? findPane(panes.root, paneId) : null;
  const docId = leaf?.activeTabId ?? null;
  if (!docId || !paneId) return;
  openSlashAiGenerate(editor, docId, paneId, preset);
}

export interface SlashItem {
  id: string;
  label: string;
  keywords: string[];
  run: (editor: Editor) => void;
}

function insertNode(editor: Editor, typeName: string, attrs: Record<string, unknown>): boolean {
  const type = editor.state.schema.nodes[typeName];
  if (!type) return false;
  editor.chain().focus().insertContent(type.create(attrs)).run();
  return true;
}

export const SLASH_ITEMS: SlashItem[] = [
  { id: 'paragraph', label: '段落', keywords: ['paragraph', 'text', 'p'], run: (e) => e.chain().focus().setParagraph().run() },
  ...[1, 2, 3, 4, 5, 6].map((level) => ({
    id: 'h' + level,
    label: '标题 ' + level,
    keywords: ['heading', 'h' + level, 'title'],
    run: (e: Editor) => e.chain().focus().toggleHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run(),
  })),
  { id: 'bullet', label: '无序列表', keywords: ['bullet', 'list', 'ul'], run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: 'ordered', label: '有序列表', keywords: ['ordered', 'number', 'ol'], run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: 'task', label: '任务列表', keywords: ['task', 'todo', 'check'], run: (e) => e.chain().focus().toggleTaskList().run() },
  { id: 'quote', label: '引用', keywords: ['quote', 'blockquote'], run: (e) => e.chain().focus().toggleBlockquote().run() },
  {
    id: 'callout',
    label: 'Callout 提示块',
    keywords: ['callout', 'note', 'tip', 'warning'],
    run: (e) => {
      if (!insertNode(e, 'callout', { calloutType: 'note', title: 'Note' })) e.chain().focus().toggleBlockquote().run();
    },
  },
  {
    id: 'code',
    label: '代码块',
    keywords: ['code', 'pre'],
    run: (e) => {
      if (!insertNode(e, 'codeBlock', { lang: 'text' })) e.chain().focus().toggleCodeBlock().run();
    },
  },
  { id: 'mermaid', label: 'Mermaid 图表', keywords: ['mermaid', 'diagram', 'flow'], run: (e) => void insertNode(e, 'mermaid', { code: 'graph TD;\n  A-->B;' }) },
  { id: 'math', label: '数学公式', keywords: ['math', 'latex', 'formula', 'katex'], run: (e) => void insertNode(e, 'mathBlock', { latex: '' }) },
  {
    id: 'table',
    label: '表格',
    keywords: ['table', 'grid'],
    run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  { id: 'hr', label: '分割线', keywords: ['divider', 'hr', 'rule'], run: (e) => e.chain().focus().setHorizontalRule().run() },
  {
    id: 'image',
    label: '图片',
    keywords: ['image', 'picture', 'img'],
    run: (e) => {
      void promptDialog('插入图片', '输入相对路径或 http(s) 图片链接', './assets/', './assets/example.png').then(
        (url) => {
          const trimmed = url?.trim();
          if (trimmed) void insertNode(e, 'image', { src: trimmed, alt: '' });
        },
      );
    },
  },
  {
    id: 'ai-continue',
    label: 'AI 续写',
    keywords: ['ai', 'continue', 'write', '续写'],
    run: (e) => runSlashAi(e, 'continue'),
  },
  {
    id: 'ai-table',
    label: 'AI 生成表格',
    keywords: ['ai', 'table', '表格'],
    run: (e) => runSlashAi(e, 'table'),
  },
  {
    id: 'ai-mermaid',
    label: 'AI 生成 Mermaid 图表',
    keywords: ['ai', 'mermaid', 'diagram', '图表'],
    run: (e) => runSlashAi(e, 'mermaid'),
  },
  {
    id: 'ai-math',
    label: 'AI 生成 LaTeX 公式',
    keywords: ['ai', 'math', 'latex', '公式'],
    run: (e) => runSlashAi(e, 'math'),
  },
];

export function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  return SLASH_ITEMS.filter(
    (item) => item.label.toLowerCase().includes(q) || item.keywords.some((k) => k.includes(q)),
  );
}

interface SlashState {
  owner: Editor | null;
  open: boolean;
  query: string;
  items: SlashItem[];
  index: number;
  coords: { left: number; top: number } | null;
  range: { from: number; to: number } | null;
  openMenu(payload: {
    owner: Editor;
    query: string;
    items: SlashItem[];
    coords: { left: number; top: number };
    range: { from: number; to: number };
  }): void;
  setIndex(index: number): void;
  close(): void;
}

export const useSlashStore = create<SlashState>()((set) => ({
  owner: null,
  open: false,
  query: '',
  items: [],
  index: 0,
  coords: null,
  range: null,
  openMenu(payload) {
    set({ open: true, index: 0, ...payload });
  },
  setIndex(index) {
    set({ index });
  },
  close() {
    set({ owner: null, open: false, items: [], range: null, coords: null, query: '' });
  },
}));
