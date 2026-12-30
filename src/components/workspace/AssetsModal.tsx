import { useCallback, useEffect, useMemo, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  AlertTriangle,
  CheckSquare,
  FileWarning,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { ipc } from '../../services/ipc';
import { openPath } from '../../services/documentService';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { askDialog } from '../../stores/dialogStore';
import { notify } from '../../stores/toastStore';
import { joinPath } from '../../utils/path';
import type { WorkspaceAsset, WorkspaceAssetsReport } from '../../types/ipc';
import { Button } from '../common/Button';

type AssetsTab = 'all' | 'orphans' | 'broken';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

export function AssetsModal() {
  const open = useUiStore((s) => s.assetsModalOpen);
  const close = useUiStore((s) => s.closeAssetsModal);
  const root = useWorkspaceStore((s) => s.root);

  const [report, setReport] = useState<WorkspaceAssetsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<AssetsTab>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const scan = useCallback(async () => {
    if (!root) return;
    setLoading(true);
    setError(null);
    setSelected(new Set());
    try {
      const next = await ipc.scanWorkspaceAssets(root);
      setReport(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setExpanded(null);
    if (root) void scan();
    else setReport(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, root, scan, close]);

  const filteredAssets = useMemo<WorkspaceAsset[]>(() => {
    if (!report) return [];
    const q = query.trim().toLowerCase();
    return report.assets.filter((item) => {
      if (tab === 'orphans' && item.ref_count > 0) return false;
      if (!q) return true;
      return item.rel_path.toLowerCase().includes(q) || item.name.toLowerCase().includes(q);
    });
  }, [report, tab, query]);

  const filteredBroken = useMemo(() => {
    if (!report) return [];
    const q = query.trim().toLowerCase();
    return report.broken_refs.filter((item) => {
      if (!q) return true;
      return (
        item.doc_rel_path.toLowerCase().includes(q) ||
        item.raw_src.toLowerCase().includes(q)
      );
    });
  }, [report, query]);

  const allOrphanPaths = useMemo(
    () => (report ? report.assets.filter((a) => a.ref_count === 0).map((a) => a.abs_path) : []),
    [report],
  );

  if (!open) return null;

  const toggleSelect = (absPath: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(absPath)) next.delete(absPath);
      else next.add(absPath);
      return next;
    });
  };

  const trashPaths = async (paths: string[], label: string) => {
    if (paths.length === 0 || cleaning) return;
    const answer = await askDialog(
      '移入回收站',
      `确定将 ${label}（共 ${paths.length} 张图片）移入系统回收站吗？`,
      [
        { id: 'confirm', label: '移入回收站', kind: 'danger' },
        { id: 'cancel', label: '取消' },
      ],
    );
    if (answer !== 'confirm') return;
    setCleaning(true);
    try {
      const res = await ipc.trashWorkspaceAssets(paths);
      if (res.trashed.length > 0) {
        notify(`已将 ${res.trashed.length} 张图片移入回收站`, 'success');
      }
      if (res.failed.length > 0) {
        notify(`${res.failed.length} 张图片清理失败`, 'error');
      }
      await scan();
    } catch (err) {
      notify('清理失败：' + String(err), 'error');
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="notos-modal-backdrop" onMouseDown={close}>
      <div
        className="notos-modal notos-assets-modal"
        role="dialog"
        aria-modal="true"
        aria-label="工作区图片管理"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="notos-shortcuts-head">
          <div className="notos-shortcuts-title">
            <ImageIcon size={16} aria-hidden />
            <h2>工作区图片管理</h2>
          </div>
          <button type="button" className="notos-icon-btn" aria-label="关闭" onClick={close}>
            <X size={15} />
          </button>
        </div>

        {!root ? (
          <div className="notos-assets-empty">打开文件夹后可使用工作区图片扫描与孤立图片清理。</div>
        ) : (
          <>
            <div className="notos-assets-summary">
              <div className="notos-assets-stat">
                <span>全部图片</span>
                <strong>{report ? `${report.assets.length} 张` : '—'}</strong>
                <small>{report ? formatBytes(report.total_size) : ''}</small>
              </div>
              <div className="notos-assets-stat is-warn">
                <span>孤立未引用</span>
                <strong>{report ? `${report.orphan_count} 张` : '—'}</strong>
                <small>{report ? formatBytes(report.orphan_size) : ''}</small>
              </div>
              <div className="notos-assets-stat is-danger">
                <span>失效引用</span>
                <strong>{report ? `${report.broken_refs.length} 处` : '—'}</strong>
                <small>{report?.broken_refs.length ? '磁盘文件缺失' : '全部正常'}</small>
              </div>
            </div>

            <div className="notos-assets-toolbar">
              <div className="notos-assets-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'all'}
                  className={tab === 'all' ? 'is-active' : ''}
                  onClick={() => setTab('all')}
                >
                  全部
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'orphans'}
                  className={tab === 'orphans' ? 'is-active' : ''}
                  onClick={() => setTab('orphans')}
                >
                  孤立未引用 ({report?.orphan_count ?? 0})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'broken'}
                  className={tab === 'broken' ? 'is-active' : ''}
                  onClick={() => setTab('broken')}
                >
                  失效引用 ({report?.broken_refs.length ?? 0})
                </button>
              </div>
              <div className="notos-assets-search">
                <Search size={13} aria-hidden />
                <input
                  value={query}
                  placeholder="过滤文件名或路径…"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <Button onClick={() => void scan()} disabled={loading}>
                <RefreshCw size={13} />
                {loading ? '扫描中…' : '刷新'}
              </Button>
            </div>

            {error ? (
              <div className="notos-assets-error">
                <AlertTriangle size={14} />
                <span>{error}</span>
              </div>
            ) : null}

            <div className="notos-assets-body">
              {tab === 'broken' ? (
                filteredBroken.length === 0 ? (
                  <div className="notos-assets-empty">
                    {loading ? '正在扫描…' : '没有检测到失效的图片引用。'}
                  </div>
                ) : (
                  <div className="notos-assets-broken-list">
                    {filteredBroken.map((item, idx) => (
                      <button
                        key={`${item.doc_path}:${item.line}:${idx}`}
                        type="button"
                        className="notos-assets-broken-row"
                        onClick={() => {
                          close();
                          void openPath(item.doc_path);
                        }}
                      >
                        <FileWarning size={14} className="notos-assets-broken-icon" />
                        <span className="notos-assets-broken-doc">
                          {item.doc_rel_path}:{item.line}
                        </span>
                        <code className="notos-assets-broken-src">{item.raw_src}</code>
                      </button>
                    ))}
                  </div>
                )
              ) : filteredAssets.length === 0 ? (
                <div className="notos-assets-empty">
                  {loading
                    ? '正在扫描…'
                    : tab === 'orphans'
                      ? '没有孤立未引用的图片。'
                      : '工作区中没有找到图片文件。'}
                </div>
              ) : (
                <div className="notos-assets-grid">
                  {filteredAssets.map((asset) => {
                    const isOrphan = asset.ref_count === 0;
                    const isChecked = selected.has(asset.abs_path);
                    const isOpen = expanded === asset.abs_path;
                    return (
                      <div
                        key={asset.abs_path}
                        className={`notos-assets-card ${isOrphan ? 'is-orphan' : ''} ${isChecked ? 'is-checked' : ''}`}
                      >
                        <div className="notos-assets-thumb-wrap">
                          <img
                            src={convertFileSrc(asset.abs_path)}
                            alt={asset.name}
                            className="notos-assets-thumb"
                            loading="lazy"
                          />
                          {isOrphan ? (
                            <button
                              type="button"
                              className="notos-assets-check"
                              aria-label={isChecked ? '取消选择' : '选择孤立图片'}
                              onClick={() => toggleSelect(asset.abs_path)}
                            >
                              {isChecked ? <CheckSquare size={14} /> : <Square size={14} />}
                            </button>
                          ) : null}
                        </div>
                        <div className="notos-assets-meta">
                          <div className="notos-assets-name" title={asset.rel_path}>
                            {asset.name}
                          </div>
                          <div className="notos-assets-sub">
                            <span>{formatBytes(asset.size)}</span>
                            <button
                              type="button"
                              className={`notos-assets-ref-badge ${isOrphan ? 'is-orphan' : ''}`}
                              disabled={isOrphan}
                              onClick={() => setExpanded(isOpen ? null : asset.abs_path)}
                            >
                              {isOrphan ? '未引用' : `引用 ${asset.ref_count}`}
                            </button>
                          </div>
                          {isOpen && asset.referenced_by.length > 0 ? (
                            <div className="notos-assets-refs">
                              {asset.referenced_by.map((rel) => (
                                <button
                                  key={rel}
                                  type="button"
                                  className="notos-assets-ref-link"
                                  onClick={() => {
                                    close();
                                    void openPath(joinPath(root, rel));
                                  }}
                                >
                                  {rel}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="notos-template-foot">
              <span className="notos-template-hint">
                所有清理操作均移入系统回收站，可随时还原
              </span>
              <div className="notos-modal-actions">
                {selected.size > 0 ? (
                  <Button
                    variant="danger"
                    disabled={cleaning}
                    onClick={() => void trashPaths(Array.from(selected), '已选图片')}
                  >
                    <Trash2 size={13} />
                    清理已选 ({selected.size})
                  </Button>
                ) : null}
                {allOrphanPaths.length > 0 ? (
                  <Button
                    variant="danger"
                    disabled={cleaning}
                    onClick={() => void trashPaths(allOrphanPaths, '全部孤立图片')}
                  >
                    <Trash2 size={13} />
                    一键清理全部孤立 ({allOrphanPaths.length})
                  </Button>
                ) : null}
                <Button onClick={close}>关闭</Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
