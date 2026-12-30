import { beforeEach, describe, expect, it } from 'vitest';
import { buildGitStatusIndex, gitPathKey, useGitStore } from './gitStore';
import type { GitFileStatus } from '../types/ipc';

const SAMPLE_FILES: GitFileStatus[] = [
  {
    rel_path: 'docs/guide.md',
    abs_path: 'D:/Repo/docs/guide.md',
    code: 'M',
    staged: false,
    unstaged: true,
  },
  {
    rel_path: 'notes/新笔记.md',
    abs_path: 'D:\\Repo\\notes\\新笔记.md',
    code: 'U',
    staged: false,
    unstaged: true,
  },
];

describe('gitStore', () => {
  beforeEach(() => {
    useGitStore.getState().clear();
  });

  it('构建大小写与分隔符不敏感的状态索引', () => {
    const idx = buildGitStatusIndex(SAMPLE_FILES);
    expect(idx[gitPathKey('d:\\repo\\DOCS\\guide.md')]?.code).toBe('M');
    expect(idx[gitPathKey('D:/Repo/notes/新笔记.md')]?.code).toBe('U');
  });

  it('非 Git 目录清空状态并使 statusOf 返回 null', () => {
    useGitStore.getState().applyInfoAndFiles(
      { is_repo: true, git_available: true, repo_root: 'D:\\Repo', branch: 'main', ahead: 1, behind: 0 },
      SAMPLE_FILES,
    );
    expect(useGitStore.getState().isRepo).toBe(true);
    expect(useGitStore.getState().statusOf('d:\\repo\\docs\\guide.md')?.code).toBe('M');

    useGitStore.getState().applyInfoAndFiles(
      { is_repo: false, git_available: true, repo_root: null, branch: null, ahead: 0, behind: 0 },
      [],
    );
    expect(useGitStore.getState().isRepo).toBe(false);
    expect(useGitStore.getState().files).toEqual([]);
    expect(useGitStore.getState().statusOf('D:\\Repo\\docs\\guide.md')).toBeNull();
  });
});
