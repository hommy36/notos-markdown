import { create } from 'zustand';
import type { TreeNode } from '../types/ipc';

interface WorkspaceState {
  /** null 表示单文件模式。 */
  root: string | null;
  tree: TreeNode | null;
  expanded: Record<string, boolean>;
  selected: string | null;
  loading: boolean;
  setRoot(root: string | null): void;
  setTree(tree: TreeNode | null): void;
  setLoading(loading: boolean): void;
  toggleDir(path: string): void;
  /** 整体替换展开状态（启动恢复会话时使用）。 */
  setExpanded(expanded: Record<string, boolean>): void;
  select(path: string | null): void;
  /** 把懒加载得到的子节点合并进树。 */
  mergeChildren(path: string, loaded: TreeNode): void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set) => ({
  root: null,
  tree: null,
  expanded: {},
  selected: null,
  loading: false,
  setRoot(root) {
    set({ root, tree: null, expanded: {}, selected: null });
  },
  setTree(tree) {
    set({ tree });
  },
  setLoading(loading) {
    set({ loading });
  },
  toggleDir(path) {
    set((s) => ({ expanded: { ...s.expanded, [path]: !s.expanded[path] } }));
  },
  setExpanded(expanded) {
    set({ expanded });
  },
  select(path) {
    set({ selected: path });
  },
  mergeChildren(path, loaded) {
    const merge = (node: TreeNode): TreeNode => {
      if (node.path === path) {
        return { ...node, children: loaded.children ?? [], is_dir: true };
      }
      if (!node.children) return node;
      return { ...node, children: node.children.map(merge) };
    };
    set((s) => ({ tree: s.tree ? merge(s.tree) : s.tree }));
  },
}));
