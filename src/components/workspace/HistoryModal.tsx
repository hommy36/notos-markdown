import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, History, RotateCcw, Trash2, X } from 'lucide-react';
import { ipc } from '../../services/ipc';
import {
  createDocumentWithContent,
  ensureText,
  restoreDocumentContent,
} from '../../services/documentService';
import { useDocumentsStore } from '../../stores/documentsStore';
import { useUiStore } from '../../stores/uiStore';
import { askDialog } from '../../stores/dialogStore';
import { notify } from '../../stores/toastStore';
import type { HistoryEntry, HistoryReason } from '../../types/ipc';
import { basename, samePath } from '../../utils/path';
import { Button } from '../common/Button';
import { LineDiffView } from '../common/LineDiffView';

const REASON_LABEL: Record<HistoryReason, string> = {
  save: '手动保存',
  auto: '自动保存',
  restore: '恢复前备份',
};

function formatTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function HistoryModal() {
  const path = useUiStore((s) => s.historyModalPath);
  const close = useUiStore((s) => s.closeHistoryModal);

  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapshotText, setSnapshotText] = useState<string>('');
  const [currentText, setCurrentText] = useState<string>('');
  const [viewMode, setViewMode] = useState<'diff' | 'raw'>('diff');
  const [loadingList, setLoadingList] = useState(false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadListAndCurrent = useCallback(async (targetPath: string) => {
    setLoadingList(true);
    setError(null);
    try {
      const openDoc = useDocumentsStore.getState().byPath(targetPath, samePath);
      const liveText = openDoc
        ? ensureText(openDoc.id)
        : (await ipc.readMarkdown(targetPath).catch(() => ({ text: '' }))).text;
      setCurrentText(liveText);
      const list = await ipc.historyListSnapshots(targetPath);
      setEntries(list);
      setSelectedId((prev) => (prev && list.some((e) => e.id === prev) ? prev : (list[0]?.id ?? null)));
    } catch (err) {
      setError(String(err));
      setEntries([]);
      setSelectedId(null);
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (!path) return;
    setViewMode('diff');
    setSnapshotText('');
    void loadListAndCurrent(path);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [path, close, loadListAndCurrent]);

  useEffect(() => {
    if (!path || !selectedId) {
      setSnapshotText('');
      return;
    }
    let cancelled = false;
    setLoadingSnapshot(true);
    void ipc
      .historyReadSnapshot(path, selectedId)
      .then((text) => {
        if (!cancelled) setSnapshotText(text);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingSnapshot(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, selectedId]);

  const selectedEntry = useMemo(
    () => entries.find((item) => item.id === selectedId) ?? null,
    [entries, selectedId],
  );

  if (!path) return null;

  const docName = basename(path);

  const handleRestore = async () => {
    if (!selectedEntry || busy) return;
    const answer = await askDialog(
      '恢复历史版本',
      `确定将「${docName}」恢复到 ${formatTime(selectedEntry.timestamp_ms)} 的版本吗？当前内容会自动另存为一条备份快照。`,
      [
        { id: 'restore', label: '恢复此版本', kind: 'primary' },
        { id: 'cancel', label: '取消' },
      ],
    );
    if (answer !== 'restore') return;
    setBusy(true);
    try {
      await restoreDocumentContent(path, snapshotText);
      notify('已恢复到所选历史版本', 'success');
      await loadListAndCurrent(path);
    } catch (err) {
      notify('恢复失败：' + String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCopy = () => {
    if (!selectedEntry) return;
    const stem = docName.replace(/\.(md|markdown|txt)$/i, '');
    createDocumentWithContent(snapshotText, `${stem} (历史副本)`);
    notify('已打开历史副本为新标签', 'success');
    close();
  };

  const handleClear = async () => {
    if (entries.length === 0 || busy) return;
    const answer = await askDialog(
      '清空本地历史',
      `确定清空「${docName}」的全部 ${entries.length} 条本地历史快照吗？此操作不可撤销。`,
      [
        { id: 'clear', label: '清空历史', kind: 'danger' },
        { id: 'cancel', label: '取消' },
      ],
    );
    if (answer !== 'clear') return;
    setBusy(true);
    try {
      await ipc.historyClear(path);
      setEntries([]);
      setSelectedId(null);
      setSnapshotText('');
      notify('已清空本地历史', 'success');
    } catch (err) {
      notify('清空失败：' + String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="notos-modal-backdrop" onMouseDown={close}>
      <div
        className="notos-modal notos-history-modal"
        role="dialog"
        aria-modal="true"
        aria-label="本地历史快照"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="notos-shortcuts-head">
          <div className="notos-shortcuts-title">
            <History size={16} aria-hidden />
            <h2>本地历史：{docName}</h2>
          </div>
          <div className="notos-history-head-actions">
            {entries.length > 0 ? (
              <Button variant="ghost" disabled={busy} onClick={() => void handleClear()}>
                <Trash2 size={13} />
                清空历史
              </Button>
            ) : null}
            <button type="button" className="notos-icon-btn" aria-label="关闭" onClick={close}>
              <X size={15} />
            </button>
          </div>
        </div>

        {error ? <div className="notos-assets-error">{error}</div> : null}

        <div className="notos-history-body">
          <div className="notos-history-list" role="listbox" aria-label="历史快照列表">
            {loadingList ? (
              <div className="notos-history-empty">加载中…</div>
            ) : entries.length === 0 ? (
              <div className="notos-history-empty">暂无历史快照。保存文档后会自动记录。</div>
            ) : (
              entries.map((item) => {
                const active = item.id === selectedId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`notos-history-item ${active ? 'is-active' : ''}`}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <span className="notos-history-time">{formatTime(item.timestamp_ms)}</span>
                    <span className="notos-history-meta">
                      <span className={`notos-history-badge is-${item.reason}`}>
                        {REASON_LABEL[item.reason] ?? '保存'}
                      </span>
                      <span className="notos-history-size">{formatBytes(item.size)}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="notos-history-preview">
            {!selectedEntry ? (
              <div className="notos-history-empty">选择左侧快照以预览差异</div>
            ) : (
              <>
                <div className="notos-history-preview-bar">
                  <div className="notos-assets-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === 'diff'}
                      className={viewMode === 'diff' ? 'is-active' : ''}
                      onClick={() => setViewMode('diff')}
                    >
                      对比当前版本
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === 'raw'}
                      className={viewMode === 'raw' ? 'is-active' : ''}
                      onClick={() => setViewMode('raw')}
                    >
                      纯文本内容
                    </button>
                  </div>
                </div>
                {loadingSnapshot ? (
                  <div className="notos-history-empty">正在读取快照…</div>
                ) : viewMode === 'diff' ? (
                  <LineDiffView
                    oldText={snapshotText}
                    newText={currentText}
                    oldLabel="历史快照"
                    newLabel="当前版本"
                    emptyText="该快照与当前版本完全一致。"
                  />
                ) : (
                  <pre className="notos-history-raw">{snapshotText}</pre>
                )}
              </>
            )}
          </div>
        </div>

        <div className="notos-template-foot">
          <span className="notos-template-hint">快照保存在本地应用数据目录，恢复前会自动备份当前版本</span>
          <div className="notos-modal-actions">
            <Button disabled={!selectedEntry || loadingSnapshot || busy} onClick={handleSaveCopy}>
              <Copy size={13} />
              另存为副本
            </Button>
            <Button
              variant="primary"
              disabled={!selectedEntry || loadingSnapshot || busy}
              onClick={() => void handleRestore()}
            >
              <RotateCcw size={13} />
              恢复此版本
            </Button>
            <Button onClick={close}>关闭</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
