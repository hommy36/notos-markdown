import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  GitBranch,
  RefreshCw,
  Square,
  Undo2,
  X,
} from 'lucide-react';
import { ipc } from '../../services/ipc';
import { ensureText, refreshTree } from '../../services/documentService';
import {
  discardGitFile,
  ensureSavedBeforeCommit,
  runGitRemoteAction,
} from '../../services/gitService';
import { useDocumentsStore } from '../../stores/documentsStore';
import { useGitStore } from '../../stores/gitStore';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { notify } from '../../stores/toastStore';
import { samePath } from '../../utils/path';
import { Button } from '../common/Button';
import { LineDiffView } from '../common/LineDiffView';

export function GitModal() {
  const open = useUiStore((s) => s.gitModalOpen);
  const initialDiffPath = useUiStore((s) => s.gitModalDiffPath);
  const close = useUiStore((s) => s.closeGitModal);
  const root = useWorkspaceStore((s) => s.root);
  const { isRepo, branch, ahead, behind, files, loading } = useGitStore();

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState('');
  const [headText, setHeadText] = useState('');
  const [workText, setWorkText] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'commit' | 'pull' | 'push' | null>(null);

  const loadDiff = useCallback(
    async (absPath: string, code?: string) => {
      if (!root) return;
      setDiffLoading(true);
      setDiffError(null);
      try {
        const oldPromise = code === 'U' ? Promise.resolve('') : ipc.gitFileHead(root, absPath);
        const openDoc = useDocumentsStore.getState().byPath(absPath, samePath);
        const newPromise =
          code === 'D'
            ? Promise.resolve('')
            : openDoc
              ? Promise.resolve(ensureText(openDoc.id))
              : ipc.readMarkdown(absPath).then((r) => r.text);
        const [oldContent, newContent] = await Promise.all([oldPromise, newPromise]);
        setHeadText(oldContent);
        setWorkText(newContent);
      } catch (err) {
        setHeadText('');
        setWorkText('');
        setDiffError(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
      } finally {
        setDiffLoading(false);
      }
    },
    [root],
  );

  useEffect(() => {
    if (!open || !root) return;
    void useGitStore.getState().refresh(root);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, root, close]);

  // 同步默认选中文件与勾选集合
  useEffect(() => {
    if (!open) return;
    setCheckedPaths((prev) => {
      const valid = new Set(files.map((f) => f.abs_path));
      const next = new Set<string>();
      for (const p of prev) {
        if (valid.has(p)) next.add(p);
      }
      if (next.size === 0 && files.length > 0 && prev.size === 0) {
        for (const f of files) next.add(f.abs_path);
      }
      return next;
    });
    setSelectedPath((prev) => {
      if (initialDiffPath) {
        const hit = files.find((f) => samePath(f.abs_path, initialDiffPath));
        if (hit) return hit.abs_path;
      }
      if (prev && files.some((f) => samePath(f.abs_path, prev))) return prev;
      return files[0]?.abs_path ?? null;
    });
  }, [open, files, initialDiffPath]);

  const selectedFile = useMemo(
    () => files.find((f) => selectedPath && samePath(f.abs_path, selectedPath)) ?? null,
    [files, selectedPath],
  );

  useEffect(() => {
    if (!open || !selectedFile) {
      setHeadText('');
      setWorkText('');
      setDiffError(null);
      return;
    }
    void loadDiff(selectedFile.abs_path, selectedFile.code);
  }, [open, selectedFile, loadDiff]);

  if (!open || !isRepo || !root) return null;

  const allChecked = files.length > 0 && checkedPaths.size === files.length;

  const toggleAll = () => {
    if (allChecked) setCheckedPaths(new Set());
    else setCheckedPaths(new Set(files.map((f) => f.abs_path)));
  };

  const toggleOne = (absPath: string) => {
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(absPath)) next.delete(absPath);
      else next.add(absPath);
      return next;
    });
  };

  const handleCommit = async () => {
    const trimmed = message.trim();
    const chosen = Array.from(checkedPaths);
    if (!trimmed) {
      notify('请输入提交说明', 'info');
      return;
    }
    if (chosen.length === 0) {
      notify('请至少勾选一个文件', 'info');
      return;
    }
    if (busy) return;
    setBusy('commit');
    try {
      const savedOk = await ensureSavedBeforeCommit(chosen);
      if (!savedOk) return;
      const res = await ipc.gitCommit(root, chosen, trimmed);
      if (res.ok) {
        setMessage('');
        setCheckedPaths(new Set());
        await useGitStore.getState().refresh(root);
        await refreshTree();
        notify(res.summary || '已提交选中文件', 'success');
      } else {
        notify('提交失败：' + (res.summary || res.stderr), 'error');
      }
    } catch (err) {
      notify('提交失败：' + String(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleRemote = async (kind: 'pull' | 'push') => {
    if (busy) return;
    setBusy(kind);
    try {
      await runGitRemoteAction(kind);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="notos-modal-backdrop" onMouseDown={close}>
      <div
        className="notos-modal notos-git-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Git 更改与同步"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="notos-shortcuts-head">
          <div className="notos-shortcuts-title">
            <GitBranch size={16} aria-hidden />
            <h2>Git：{branch ?? '未知分支'}</h2>
            {ahead > 0 ? <span className="notos-git-sync-pill">↑{ahead}</span> : null}
            {behind > 0 ? <span className="notos-git-sync-pill">↓{behind}</span> : null}
          </div>
          <div className="notos-history-head-actions">
            <Button
              variant="ghost"
              disabled={busy !== null || loading}
              onClick={() => void useGitStore.getState().refresh(root)}
            >
              <RefreshCw size={13} />
              刷新
            </Button>
            <Button
              variant="ghost"
              disabled={busy !== null}
              onClick={() => void handleRemote('pull')}
            >
              <ArrowDown size={13} />
              {busy === 'pull' ? '拉取中…' : 'Pull'}
            </Button>
            <Button
              variant="ghost"
              disabled={busy !== null}
              onClick={() => void handleRemote('push')}
            >
              <ArrowUp size={13} />
              {busy === 'push' ? '推送中…' : 'Push'}
            </Button>
            <button type="button" className="notos-icon-btn" aria-label="关闭" onClick={close}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="notos-git-body">
          <div className="notos-git-files">
            <div className="notos-git-files-head">
              <button
                type="button"
                className="notos-git-check-all"
                onClick={toggleAll}
                disabled={files.length === 0}
              >
                {allChecked ? <CheckSquare size={13} /> : <Square size={13} />}
                <span>更改文件 ({files.length})</span>
              </button>
            </div>
            <div className="notos-git-files-list">
              {files.length === 0 ? (
                <div className="notos-history-empty">工作区干净，没有未提交更改。</div>
              ) : (
                files.map((file) => {
                  const active = selectedFile && samePath(selectedFile.abs_path, file.abs_path);
                  const checked = checkedPaths.has(file.abs_path);
                  return (
                    <div
                      key={file.abs_path}
                      className={`notos-git-file-row ${active ? 'is-active' : ''}`}
                      onClick={() => setSelectedPath(file.abs_path)}
                    >
                      <button
                        type="button"
                        className="notos-git-file-check"
                        aria-label={checked ? '取消勾选' : '勾选提交'}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleOne(file.abs_path);
                        }}
                      >
                        {checked ? <CheckSquare size={13} /> : <Square size={13} />}
                      </button>
                      <span className="notos-git-file-path" title={file.rel_path}>
                        {file.rel_path}
                      </span>
                      <span className={`notos-tree-git is-${file.code.toLowerCase()}`}>
                        {file.code}
                      </span>
                      <button
                        type="button"
                        className="notos-git-discard-btn"
                        title="丢弃更改"
                        aria-label={`丢弃 ${file.rel_path} 的更改`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void discardGitFile(file.abs_path, file.code);
                        }}
                      >
                        <Undo2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="notos-git-diff">
            {!selectedFile ? (
              <div className="notos-history-empty">选择左侧文件查看 HEAD 差异</div>
            ) : diffLoading ? (
              <div className="notos-history-empty">正在读取差异…</div>
            ) : diffError ? (
              <div className="notos-history-empty">无法预览差异：{diffError}</div>
            ) : (
              <LineDiffView
                oldText={headText}
                newText={workText}
                oldLabel={selectedFile.code === 'U' ? '未跟踪（新文件）' : 'HEAD'}
                newLabel={selectedFile.code === 'D' ? '已删除' : '工作区'}
                emptyText="与 HEAD 内容一致。"
              />
            )}
          </div>
        </div>

        <div className="notos-git-commit-bar">
          <input
            className="notos-input notos-git-commit-input"
            placeholder="输入提交说明（Ctrl+Enter 提交）…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleCommit();
              }
            }}
          />
          <Button
            variant="primary"
            disabled={busy !== null || checkedPaths.size === 0 || !message.trim()}
            onClick={() => void handleCommit()}
          >
            {busy === 'commit' ? '提交中…' : `提交选中 (${checkedPaths.size})`}
          </Button>
          <Button onClick={close}>关闭</Button>
        </div>
      </div>
    </div>
  );
}
