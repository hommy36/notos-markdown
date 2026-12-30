import { useEffect, useState } from 'react';
import { useDocumentsStore } from '../../stores/documentsStore';
import { ensureText, resolveConflict } from '../../services/documentService';
import { ipc } from '../../services/ipc';
import { diffLines, diffStats, type DiffLine } from '../../utils/lineDiff';
import { Button } from '../common/Button';

/** 差异面板一次最多渲染这么多行，避免超大文件把界面拖死。 */
const MAX_RENDER_LINES = 2000;

type DiffState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; lines: DiffLine[] };

function errorMessage(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
}

export function ConflictBar({ docId }: { docId: string }) {
  const conflict = useDocumentsStore((s) => s.documents[docId]?.conflict ?? null);
  const deleted = useDocumentsStore((s) => s.documents[docId]?.deletedOnDisk ?? false);
  const path = useDocumentsStore((s) => s.documents[docId]?.path ?? null);
  const [open, setOpen] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [diff, setDiff] = useState<DiffState | null>(null);

  // 冲突状态变化（重新加载 / 保留 / 再次冲突）时收起面板
  useEffect(() => {
    setOpen(false);
    setDiff(null);
  }, [conflict?.diskMtime, deleted]);

  useEffect(() => {
    if (!open || !path) return undefined;
    let cancelled = false;
    setDiff({ status: 'loading' });
    void (async () => {
      try {
        const res = await ipc.readMarkdown(path);
        if (cancelled) return;
        const session = useDocumentsStore.getState().documents[docId];
        // 本地文本：编辑模式改过的话 text 是旧的，用 ensureText 取最新串行化结果
        const local = session
          ? session.textStale
            ? ensureText(docId)
            : session.text
          : '';
        setDiff({ status: 'ready', lines: diffLines(res.text, local) });
      } catch (error) {
        if (cancelled) return;
        setDiff({ status: 'error', message: errorMessage(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, path, docId, reloadToken]);

  if (!conflict && !deleted) return null;

  const stats = diff && diff.status === 'ready' ? diffStats(diff.lines) : null;
  const rendered = diff && diff.status === 'ready' ? diff.lines.slice(0, MAX_RENDER_LINES) : [];
  const truncated = diff && diff.status === 'ready' ? diff.lines.length > MAX_RENDER_LINES : false;

  return (
    <>
      <div className="notos-conflict-bar" role="alert">
        <span className="notos-conflict-text">
          {deleted ? '该文件已在磁盘上被删除。保存将重新创建它。' : '该文件已在外部被修改，而你有未保存的更改。'}
        </span>
        <div className="notos-conflict-actions">
          {!deleted ? (
            <>
              <Button onClick={() => void resolveConflict(docId, 'reload')}>重新加载</Button>
              <Button onClick={() => void resolveConflict(docId, 'keep')}>保留本地更改</Button>
              <Button onClick={() => void resolveConflict(docId, 'overwrite')}>覆盖保存</Button>
              <Button
                variant="ghost"
                aria-expanded={open}
                onClick={() => {
                  setOpen((value) => !value);
                  if (!open) setReloadToken((value) => value + 1);
                }}
              >
                {open ? '收起差异' : '对比差异'}
              </Button>
            </>
          ) : null}
          <Button variant="ghost" onClick={() => void resolveConflict(docId, 'saveAs')}>
            另存为…
          </Button>
        </div>
      </div>
      {open && !deleted ? (
        <div className="notos-conflict-diff" role="region" aria-label="差异对比">
          <div className="notos-conflict-diff-header">
            <span className="notos-conflict-diff-title">磁盘版本 → 本地更改</span>
            {stats ? (
              <span className="notos-conflict-diff-stats">
                <span className="notos-conflict-diff-added">+{stats.added}</span>
                <span className="notos-conflict-diff-removed">−{stats.removed}</span>
              </span>
            ) : null}
            <div className="notos-conflict-diff-actions">
              <Button onClick={() => void resolveConflict(docId, 'reload')}>重新加载</Button>
              <Button onClick={() => void resolveConflict(docId, 'keep')}>保留本地更改</Button>
            </div>
          </div>
          <div className="notos-conflict-diff-body">
            {diff?.status === 'loading' ? (
              <p className="notos-conflict-diff-hint">正在读取磁盘版本…</p>
            ) : null}
            {diff?.status === 'error' ? (
              <p className="notos-conflict-diff-hint is-error">读取失败：{diff.message}</p>
            ) : null}
            {diff?.status === 'ready' && diff.lines.length === 0 ? (
              <p className="notos-conflict-diff-hint">两侧内容一致。</p>
            ) : null}
            {rendered.map((line, index) => (
              <div key={index} className={`notos-conflict-diff-line is-${line.type}`}>
                <span className="notos-conflict-diff-gutter">{line.oldLine ?? ''}</span>
                <span className="notos-conflict-diff-gutter">{line.newLine ?? ''}</span>
                <span className="notos-conflict-diff-sign" aria-hidden="true">
                  {line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}
                </span>
                <span className="notos-conflict-diff-text">{line.text === '' ? ' ' : line.text}</span>
              </div>
            ))}
            {truncated ? (
              <p className="notos-conflict-diff-hint">
                差异过多，仅显示前 {MAX_RENDER_LINES} 行。
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
