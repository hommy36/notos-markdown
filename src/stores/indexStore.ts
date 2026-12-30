import { create } from 'zustand';
import type { FileEntry, IndexStatus, LinkRef, SearchHit, TagCount } from '../types/ipc';
import { normalizePath } from '../utils/path';

/** 索引进度（来自 notos://index-progress）。 */
export interface IndexProgress {
  done: number;
  total: number;
}

/** 单个文档的链接缓存。 */
export interface LinksEntry {
  backlinks: LinkRef[];
  outlinks: LinkRef[];
  loading: boolean;
  error: string | null;
}

/** 链接缓存的键：路径统一小写，避免大小写差异导致重复请求。 */
export function pathKey(path: string): string {
  return normalizePath(path).toLowerCase();
}

interface IndexState {
  /** 当前工作区的索引状态；null 表示尚未建立索引。 */
  status: IndexStatus | null;
  /** 读取状态失败（与后端报告的业务错误 status.error 区分开）。 */
  statusError: string | null;
  progress: IndexProgress | null;
  /** 索引内容变化计数（用于触发链接面板、检索等订阅刷新）。 */
  revision: number;
  /** 工作区文件列表缓存（快速跳转 / wikilink 补全共用）。 */
  files: FileEntry[];
  /** 文件列表所属的工作区根，用于判断缓存是否过期。 */
  filesRoot: string | null;
  filesLoading: boolean;
  filesError: string | null;
  tags: TagCount[];
  tagsError: string | null;
  searchQuery: string;
  searchHits: SearchHit[];
  searchLoading: boolean;
  searchError: string | null;
  /** 按文档路径缓存的反链 / 出链。 */
  links: Record<string, LinksEntry>;

  setStatus(status: IndexStatus | null, statusError?: string | null): void;
  setProgress(progress: IndexProgress | null): void;
  bumpRevision(): void;
  setFiles(patch: { files?: FileEntry[]; loading?: boolean; error?: string | null; root?: string | null }): void;
  setTags(patch: { tags?: TagCount[]; error?: string | null }): void;
  setSearch(patch: {
    query?: string;
    hits?: SearchHit[];
    loading?: boolean;
    error?: string | null;
  }): void;
  setLinks(key: string, patch: Partial<LinksEntry>): void;
  reset(): void;
}

const emptyLinks: LinksEntry = { backlinks: [], outlinks: [], loading: false, error: null };

const initialState = {
  status: null as IndexStatus | null,
  statusError: null as string | null,
  progress: null as IndexProgress | null,
  revision: 0,
  files: [] as FileEntry[],
  filesRoot: null as string | null,
  filesLoading: false,
  filesError: null as string | null,
  tags: [] as TagCount[],
  tagsError: null as string | null,
  searchQuery: '',
  searchHits: [] as SearchHit[],
  searchLoading: false,
  searchError: null as string | null,
  links: {} as Record<string, LinksEntry>,
};

/** 工作区索引的只读缓存：由 indexService 写入，界面只订阅。 */
export const useIndexStore = create<IndexState>()((set) => ({
  ...initialState,
  setStatus(status, statusError = null) {
    set({ status, statusError });
  },
  setProgress(progress) {
    set({ progress });
  },
  bumpRevision() {
    set((s) => ({ revision: s.revision + 1 }));
  },
  setFiles(patch) {
    set((s) => ({
      files: patch.files ?? s.files,
      filesLoading: patch.loading ?? s.filesLoading,
      filesError: patch.error === undefined ? s.filesError : patch.error,
      filesRoot: patch.root === undefined ? s.filesRoot : patch.root,
    }));
  },
  setTags(patch) {
    set((s) => ({
      tags: patch.tags ?? s.tags,
      tagsError: patch.error === undefined ? s.tagsError : patch.error,
    }));
  },
  setSearch(patch) {
    set((s) => ({
      searchQuery: patch.query === undefined ? s.searchQuery : patch.query,
      searchHits: patch.hits === undefined ? s.searchHits : patch.hits,
      searchLoading: patch.loading === undefined ? s.searchLoading : patch.loading,
      searchError: patch.error === undefined ? s.searchError : patch.error,
    }));
  },
  setLinks(key, patch) {
    set((s) => ({ links: { ...s.links, [key]: { ...(s.links[key] ?? emptyLinks), ...patch } } }));
  },
  reset() {
    set({ ...initialState, links: {} });
  },
}));
