import { create } from 'zustand';
import type { JSONContent } from '@tiptap/core';
import type { BlockSnapshot, DocStyle } from '../editor/markdown/types';

export type ViewMode = 'edit' | 'source' | 'read';

export interface DocumentSession {
  id: string;
  /** 磁盘路径；null 表示未命名文档。 */
  path: string | null;
  title: string;
  diskMtime: number | null;
  dirty: boolean;
  /** 每次内容变更 +1，窗格据此判断是否需要应用远端更新。 */
  version: number;
  /** 权威文本快照（源码模式 / 保存 / 导出共用）。 */
  text: string;
  /** 权威 ProseMirror 文档 JSON（编辑 / 阅读模式共用）。 */
  docJSON: JSONContent | null;
  /** docJSON 落后于 text（源码模式改过文本后为 true）。 */
  pmStale: boolean;
  /** text 落后于 docJSON（编辑模式改过文档后为 true）。 */
  textStale: boolean;
  snapshots: BlockSnapshot[];
  style: DocStyle;
  conflict: { diskMtime: number } | null;
  deletedOnDisk: boolean;
}

interface DocumentsState {
  documents: Record<string, DocumentSession>;
  add(session: DocumentSession): void;
  update(id: string, patch: Partial<DocumentSession>): void;
  remove(id: string): void;
  get(id: string): DocumentSession | undefined;
  byPath(path: string, compare: (a: string, b: string) => boolean): DocumentSession | undefined;
  /** 编辑器实例写入文档内容。 */
  writeDoc(id: string, docJSON: JSONContent): void;
  /** 源码模式写入文本。 */
  writeText(id: string, text: string): void;
  markSaved(id: string, patch: { path: string; title: string; diskMtime: number; keepDirty?: boolean }): void;
  dirtyIds(): string[];
}

export const useDocumentsStore = create<DocumentsState>()((set, get) => ({
  documents: {},
  add(session) {
    set((s) => ({ documents: { ...s.documents, [session.id]: session } }));
  },
  update(id, patch) {
    set((s) => {
      const current = s.documents[id];
      if (!current) return s;
      return { documents: { ...s.documents, [id]: { ...current, ...patch } } };
    });
  },
  remove(id) {
    set((s) => {
      const next = { ...s.documents };
      delete next[id];
      return { documents: next };
    });
  },
  get(id) {
    return get().documents[id];
  },
  byPath(path, compare) {
    return Object.values(get().documents).find((d) => d.path !== null && compare(d.path, path));
  },
  writeDoc(id, docJSON) {
    set((s) => {
      const current = s.documents[id];
      if (!current) return s;
      return {
        documents: {
          ...s.documents,
          [id]: {
            ...current,
            docJSON,
            pmStale: false,
            textStale: true,
            dirty: true,
            version: current.version + 1,
          },
        },
      };
    });
  },
  writeText(id, text) {
    set((s) => {
      const current = s.documents[id];
      if (!current) return s;
      return {
        documents: {
          ...s.documents,
          [id]: {
            ...current,
            text,
            textStale: false,
            pmStale: true,
            dirty: true,
            version: current.version + 1,
          },
        },
      };
    });
  },
  markSaved(id, patch) {
    set((s) => {
      const current = s.documents[id];
      if (!current) return s;
      const { keepDirty, ...rest } = patch;
      return {
        documents: {
          ...s.documents,
          [id]: {
            ...current,
            ...rest,
            // 保存期间又有新编辑（keepDirty）时不能清掉未保存标记，否则新内容会被当成已保存
            dirty: keepDirty ? current.dirty : false,
            conflict: null,
            deletedOnDisk: false,
          },
        },
      };
    });
  },
  dirtyIds() {
    return Object.values(get().documents)
      .filter((d) => d.dirty)
      .map((d) => d.id);
  },
}));
