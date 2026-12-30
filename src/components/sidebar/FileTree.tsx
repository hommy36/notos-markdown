import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, FolderPlus, FilePlus2, GitBranch, Pin, RefreshCw } from 'lucide-react';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { usePanesStore, findPane } from '../../stores/panesStore';
import { useDocumentsStore } from '../../stores/documentsStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { gitPathKey, useGitStore } from '../../stores/gitStore';
import { useUiStore } from '../../stores/uiStore';
import { ContextMenu, useContextMenu, type MenuItem } from '../common/ContextMenu';
import { IconButton } from '../common/Button';
import { openPath, openFolderDialog, refreshTree, loadChildren } from '../../services/documentService';
import { discardGitFile } from '../../services/gitService';
import {
  closeWorkspace,
  createFile,
  createFolder,
  deleteEntry,
  renameEntry,
  revealEntry,
} from '../../services/workspaceService';
import type { TreeNode } from '../../types/ipc';
import { basename, normalizePath, samePath } from '../../utils/path';

function isUnderRoot(path: string, root: string): boolean {
  const p = normalizePath(path).toLowerCase();
  const r = normalizePath(root).toLowerCase().replace(/\\+$/, '');
  return p === r || p.startsWith(r + '\\');
}

/** 当前活动窗格的活动标签对应的磁盘路径；未命名文档或没有打开文件时为 null。 */
function useActiveDocPath(): string | null {
  const activeTabId = usePanesStore((s) => findPane(s.root, s.activePaneId)?.activeTabId ?? null);
  return useDocumentsStore((s) => (activeTabId ? (s.documents[activeTabId]?.path ?? null) : null));
}

function Row({
  node,
  depth,
  openMenu,
}: {
  node: TreeNode;
  depth: number;
  openMenu: (event: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => void;
}) {
  const expanded = useWorkspaceStore((s) => s.expanded[node.path]);
  // selected 只记录点过的文件夹；文件行高亮跟随活动窗格的活动标签（点标签页、切窗格、快速打开、恢复会话都会同步）
  const selectedDir = useWorkspaceStore((s) => s.selected);
  const toggleDir = useWorkspaceStore((s) => s.toggleDir);
  const select = useWorkspaceStore((s) => s.select);
  const pinnedFiles = useSettingsStore((s) => s.pinnedFiles);
  const togglePinFile = useSettingsStore((s) => s.togglePinFile);
  const isGitRepo = useGitStore((s) => s.isRepo);
  const gitStatus = useGitStore((s) =>
    !node.is_dir && s.isRepo ? (s.byPath[gitPathKey(node.path)] ?? null) : null,
  );
  const activePath = useActiveDocPath();
  const isPinned = !node.is_dir && pinnedFiles.some((p) => samePath(p, node.path));
  const isSelected = node.is_dir
    ? selectedDir === node.path
    : !!activePath && samePath(activePath, node.path);

  const items: MenuItem[] = node.is_dir
    ? [
        { id: 'new-file', label: '新建 Markdown 文件', onSelect: () => void createFile(node.path) },
        {
          id: 'new-from-template',
          label: '从模板新建…',
          onSelect: () => useUiStore.getState().openTemplatePicker(node.path),
        },
        { id: 'new-folder', label: '新建文件夹', onSelect: () => void createFolder(node.path) },
        { id: 'rename', label: '重命名', separatorBefore: true, onSelect: () => void renameEntry(node.path) },
        { id: 'reveal', label: '在资源管理器中显示', onSelect: () => void revealEntry(node.path) },
        {
          id: 'delete',
          label: '删除到回收站',
          danger: true,
          separatorBefore: true,
          onSelect: () => void deleteEntry(node.path),
        },
      ]
    : [
        {
          id: 'toggle-pin',
          label: isPinned ? '取消置顶' : '置顶到收藏',
          onSelect: () => togglePinFile(node.path),
        },
        {
          id: 'history',
          label: '查看本地历史…',
          onSelect: () => useUiStore.getState().openHistoryModal(node.path),
        },
        ...(isGitRepo && gitStatus
          ? [
              {
                id: 'git-diff',
                label: '查看 Git 差异…',
                onSelect: () => useUiStore.getState().openGitModal(node.path),
              },
              {
                id: 'git-discard',
                label: '丢弃更改…',
                danger: true,
                onSelect: () => void discardGitFile(node.path, gitStatus.code),
              },
            ]
          : []),
        { id: 'reveal', label: '在资源管理器中显示', separatorBefore: true, onSelect: () => void revealEntry(node.path) },
        { id: 'rename', label: '重命名', onSelect: () => void renameEntry(node.path) },
        {
          id: 'delete',
          label: '删除到回收站',
          danger: true,
          separatorBefore: true,
          onSelect: () => void deleteEntry(node.path),
        },
      ];

  return (
    <>
      <div
        className={`notos-tree-row ${isSelected ? 'is-selected' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => {
          if (node.is_dir) {
            select(node.path);
            if (!expanded && !node.children) void loadChildren(node.path);
            toggleDir(node.path);
          } else {
            void openPath(node.path);
          }
        }}
        onContextMenu={(event) => openMenu(event, items)}
      >
        <span className="notos-tree-chevron">
          {node.is_dir ? expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}
        </span>
        <span className="notos-tree-icon">
          {node.is_dir ? <Folder size={14} /> : <FileText size={14} />}
        </span>
        <span className="notos-tree-name" title={node.path}>
          {node.name}
        </span>
        {gitStatus ? (
          <span
            className={`notos-tree-git is-${gitStatus.code.toLowerCase()}`}
            aria-label={`Git 状态 ${gitStatus.code}`}
            title={`Git: ${gitStatus.code}`}
          >
            {gitStatus.code}
          </span>
        ) : null}
        {isPinned ? (
          <span className="notos-tree-pin-mark" aria-label="已置顶" title="已置顶">
            <Pin size={11} />
          </span>
        ) : null}
      </div>
      {node.is_dir && expanded
        ? (node.children ?? []).map((child) => (
            <Row key={child.path} node={child} depth={depth + 1} openMenu={openMenu} />
          ))
        : null}
    </>
  );
}

export function FileTree() {
  const root = useWorkspaceStore((s) => s.root);
  const tree = useWorkspaceStore((s) => s.tree);
  const pinnedFiles = useSettingsStore((s) => s.pinnedFiles);
  const togglePinFile = useSettingsStore((s) => s.togglePinFile);
  const isGitRepo = useGitStore((s) => s.isRepo);
  const gitChangedCount = useGitStore((s) => s.files.length);
  const gitByPath = useGitStore((s) => s.byPath);
  const activePath = useActiveDocPath();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const { menu, openMenu, closeMenu } = useContextMenu();

  const workspacePinned = root ? pinnedFiles.filter((p) => isUnderRoot(p, root)) : [];

  // 活动文件变化时把高亮行滚进可视区域（只做最小滚动，不改变树展开状态）
  useEffect(() => {
    if (!activePath) return;
    const row = bodyRef.current?.querySelector('.notos-tree-row.is-selected');
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' });
    }
  }, [activePath]);

  if (!root) {
    return (
      <div className="notos-sidebar-empty">
        <p>当前为单文件模式。</p>
        <button type="button" className="notos-btn" onClick={() => void openFolderDialog()}>
          打开文件夹
        </button>
      </div>
    );
  }

  return (
    <div className="notos-tree">
      <div className="notos-tree-header">
        <span className="notos-tree-root" title={root}>
          {basename(root)}
        </span>
        <div className="notos-tree-actions">
          {isGitRepo ? (
            <button
              type="button"
              className="notos-tree-git-btn"
              title="Git 更改与同步"
              aria-label="Git 更改与同步"
              onClick={() => useUiStore.getState().openGitModal(null)}
            >
              <GitBranch size={13} />
              {gitChangedCount > 0 ? (
                <span className="notos-tree-git-count">{gitChangedCount}</span>
              ) : null}
            </button>
          ) : null}
          <IconButton label="新建文件" onClick={() => void createFile(root)}>
            <FilePlus2 size={14} />
          </IconButton>
          <IconButton label="新建文件夹" onClick={() => void createFolder(root)}>
            <FolderPlus size={14} />
          </IconButton>
          <IconButton label="刷新" onClick={() => void refreshTree()}>
            <RefreshCw size={14} />
          </IconButton>
        </div>
      </div>
      <div className="notos-tree-body" ref={bodyRef}>
        {workspacePinned.length > 0 ? (
          <div className="notos-tree-pinned">
            <button
              type="button"
              className="notos-tree-pinned-head"
              onClick={() => setPinnedOpen((v) => !v)}
            >
              {pinnedOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <Pin size={11} />
              <span>已置顶</span>
              <span className="notos-tree-pinned-count">{workspacePinned.length}</span>
            </button>
            {pinnedOpen
              ? workspacePinned.map((path) => {
                  const selected = !!activePath && samePath(activePath, path);
                  const pinnedGit = isGitRepo ? (gitByPath[gitPathKey(path)] ?? null) : null;
                  return (
                    <div
                      key={'pinned:' + path}
                      className={`notos-tree-row ${selected ? 'is-selected' : ''}`}
                      style={{ paddingLeft: 22 }}
                      onClick={() => void openPath(path)}
                      onContextMenu={(event) =>
                        openMenu(event, [
                          { id: 'unpin', label: '取消置顶', onSelect: () => togglePinFile(path) },
                          {
                            id: 'history',
                            label: '查看本地历史…',
                            onSelect: () => useUiStore.getState().openHistoryModal(path),
                          },
                          ...(pinnedGit
                            ? [
                                {
                                  id: 'git-diff',
                                  label: '查看 Git 差异…',
                                  onSelect: () => useUiStore.getState().openGitModal(path),
                                },
                              ]
                            : []),
                          {
                            id: 'reveal',
                            label: '在资源管理器中显示',
                            separatorBefore: true,
                            onSelect: () => void revealEntry(path),
                          },
                        ])
                      }
                    >
                      <span className="notos-tree-icon">
                        <FileText size={13} />
                      </span>
                      <span className="notos-tree-name" title={path}>
                        {basename(path)}
                      </span>
                      {pinnedGit ? (
                        <span className={`notos-tree-git is-${pinnedGit.code.toLowerCase()}`}>
                          {pinnedGit.code}
                        </span>
                      ) : null}
                    </div>
                  );
                })
              : null}
          </div>
        ) : null}
        {tree ? <Row node={tree} depth={0} openMenu={openMenu} /> : <div className="notos-sidebar-empty">加载中…</div>}
      </div>
      <div className="notos-tree-footer">
        <button type="button" className="notos-link-btn" onClick={closeWorkspace}>
          关闭文件夹
        </button>
      </div>
      <ContextMenu menu={menu} onClose={closeMenu} />
    </div>
  );
}
