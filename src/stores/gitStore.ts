import { create } from 'zustand';
import { ipc } from '../services/ipc';
import type { GitFileStatus, GitRepoInfo } from '../types/ipc';
import { normalizePath } from '../utils/path';

export function gitPathKey(path: string): string {
  return normalizePath(path).toLowerCase();
}

export function buildGitStatusIndex(files: GitFileStatus[]): Record<string, GitFileStatus> {
  const index: Record<string, GitFileStatus> = {};
  for (const file of files) {
    index[gitPathKey(file.abs_path)] = file;
  }
  return index;
}

interface GitState {
  isRepo: boolean;
  gitAvailable: boolean;
  repoRoot: string | null;
  branch: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
  byPath: Record<string, GitFileStatus>;
  loading: boolean;
  error: string | null;
  refresh(root: string): Promise<void>;
  clear(): void;
  statusOf(path: string | null | undefined): GitFileStatus | null;
  applyInfoAndFiles(info: GitRepoInfo, files: GitFileStatus[]): void;
}

let refreshSeq = 0;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let currentTargetRoot: string | null = null;

export const useGitStore = create<GitState>()((set, get) => ({
  isRepo: false,
  gitAvailable: false,
  repoRoot: null,
  branch: null,
  ahead: 0,
  behind: 0,
  files: [],
  byPath: {},
  loading: false,
  error: null,
  applyInfoAndFiles(info, files) {
    if (!info.is_repo) {
      set({
        isRepo: false,
        gitAvailable: info.git_available,
        repoRoot: null,
        branch: null,
        ahead: 0,
        behind: 0,
        files: [],
        byPath: {},
        loading: false,
        error: null,
      });
      return;
    }
    set({
      isRepo: true,
      gitAvailable: info.git_available,
      repoRoot: info.repo_root,
      branch: info.branch,
      ahead: info.ahead,
      behind: info.behind,
      files,
      byPath: buildGitStatusIndex(files),
      loading: false,
      error: null,
    });
  },
  async refresh(root) {
    const normalized = normalizePath(root);
    currentTargetRoot = normalized;
    const seq = ++refreshSeq;
    set({ loading: true, error: null });
    try {
      const info = await ipc.gitRepoInfo(normalized);
      if (seq !== refreshSeq) return;
      if (!info.is_repo) {
        get().applyInfoAndFiles(info, []);
        return;
      }
      const files = await ipc.gitStatus(normalized);
      if (seq !== refreshSeq) return;
      get().applyInfoAndFiles(info, files);
    } catch (error) {
      if (seq !== refreshSeq) return;
      set({
        loading: false,
        error: typeof error === 'string' ? error : error instanceof Error ? error.message : String(error),
      });
    }
  },
  clear() {
    refreshSeq += 1;
    currentTargetRoot = null;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    set({
      isRepo: false,
      gitAvailable: false,
      repoRoot: null,
      branch: null,
      ahead: 0,
      behind: 0,
      files: [],
      byPath: {},
      loading: false,
      error: null,
    });
  },
  statusOf(path) {
    if (!path || !get().isRepo) return null;
    return get().byPath[gitPathKey(path)] ?? null;
  },
}));

/** 防抖刷新 Git 状态（仅在已确认是 Git 仓库时触发，避免对非 Git 目录产生无意义开销）。 */
export function scheduleGitRefresh(delayMs = 350): void {
  const state = useGitStore.getState();
  if (!state.isRepo || !currentTargetRoot) return;
  const root = currentTargetRoot;
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void useGitStore.getState().refresh(root);
  }, delayMs);
}
