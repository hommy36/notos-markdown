import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, LayoutTemplate, Trash2, X } from 'lucide-react';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import {
  createDocFromTemplate,
  getTemplateContent,
  loadAllTemplates,
  previewPathHint,
  renderTemplate,
  type TemplateItem,
} from '../../services/templateService';
import { ipc } from '../../services/ipc';
import { notify } from '../../stores/toastStore';
import { Button } from '../common/Button';

const SCOPE_LABEL: Record<TemplateItem['scope'], string> = {
  workspace: '工作区模板',
  global: '全局模板',
  builtin: '内置模板',
};

export function TemplatePickerModal() {
  const open = useUiStore((s) => s.templatePickerOpen);
  const targetDir = useUiStore((s) => s.templateTargetDir);
  const close = useUiStore((s) => s.closeTemplatePicker);
  const workspaceRoot = useWorkspaceStore((s) => s.root);

  const [items, setItems] = useState<TemplateItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rawContent, setRawContent] = useState('');
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);

  const reload = async () => {
    setLoading(true);
    const list = await loadAllTemplates(workspaceRoot);
    setItems(list);
    setSelectedId((prev) => (prev && list.some((t) => t.id === prev) ? prev : (list[0]?.id ?? null)));
    setLoading(false);
  };

  useEffect(() => {
    if (!open) return;
    setTitle('');
    void reload();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workspaceRoot]);

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  );

  useEffect(() => {
    if (!open || !selected) {
      setRawContent('');
      return;
    }
    let cancelled = false;
    void getTemplateContent(selected)
      .then((text) => {
        if (!cancelled) setRawContent(text);
      })
      .catch(() => {
        if (!cancelled) setRawContent('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, selected]);

  const previewText = useMemo(
    () => renderTemplate(rawContent, { title: title.trim() || selected?.name || '未命名文档' }),
    [rawContent, title, selected],
  );

  if (!open) return null;

  const grouped: { scope: TemplateItem['scope']; list: TemplateItem[] }[] = (
    ['workspace', 'global', 'builtin'] as const
  )
    .map((scope) => ({ scope, list: items.filter((item) => item.scope === scope) }))
    .filter((group) => group.list.length > 0);

  const handleCreate = async () => {
    if (!selected) return;
    const ok = await createDocFromTemplate(selected, {
      title: title.trim() || selected.name,
      targetDir,
    });
    if (ok) close();
  };

  const handleDelete = async (item: TemplateItem) => {
    if (item.scope !== 'global') return;
    try {
      await ipc.deleteGlobalTemplate(item.name);
      notify('已删除模板：' + item.name, 'info');
      await reload();
    } catch (error) {
      notify('删除模板失败：' + String(error), 'error');
    }
  };

  return (
    <div className="notos-modal-backdrop" onMouseDown={close}>
      <div
        className="notos-modal notos-template-modal"
        role="dialog"
        aria-modal="true"
        aria-label="从模板新建"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="notos-shortcuts-head">
          <div className="notos-shortcuts-title">
            <LayoutTemplate size={16} aria-hidden />
            <h2>从模板新建文档</h2>
          </div>
          <button type="button" className="notos-icon-btn" aria-label="关闭" onClick={close}>
            <X size={15} />
          </button>
        </div>

        <div className="notos-template-body">
          <aside className="notos-template-list">
            {loading && items.length === 0 ? (
              <div className="notos-template-empty">加载中…</div>
            ) : (
              grouped.map((group) => (
                <div key={group.scope} className="notos-template-group">
                  <div className="notos-template-group-label">{SCOPE_LABEL[group.scope]}</div>
                  {group.list.map((item) => {
                    const active = selected?.id === item.id;
                    return (
                      <div
                        key={item.id}
                        className={`notos-template-item ${active ? 'is-active' : ''}`}
                        onClick={() => setSelectedId(item.id)}
                      >
                        <span className="notos-template-item-name">{item.name}</span>
                        {item.scope === 'global' ? (
                          <button
                            type="button"
                            className="notos-template-item-del"
                            aria-label="删除全局模板"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDelete(item);
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </aside>

          <section className="notos-template-preview-pane">
            <label className="notos-template-field">
              <span>文档标题（用于替换 &#123;&#123;title&#125;&#125;）</span>
              <input
                className="notos-input"
                value={title}
                placeholder={selected?.name ?? '输入文档标题'}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleCreate();
                  }
                }}
              />
            </label>
            <div className="notos-template-hint">
              {previewPathHint(targetDir, title.trim() || selected?.name || '未命名文档')}
            </div>
            <pre className="notos-template-preview">{previewText}</pre>
          </section>
        </div>

        <div className="notos-template-foot">
          <button
            type="button"
            className="notos-link-btn notos-template-open-dir"
            onClick={() =>
              void ipc.openTemplatesDir().catch((e) => notify('无法打开模板目录：' + String(e), 'error'))
            }
          >
            <FolderOpen size={13} aria-hidden />
            打开全局模板目录
          </button>
          <div className="notos-modal-actions">
            <Button onClick={close}>取消</Button>
            <Button variant="primary" disabled={!selected} onClick={() => void handleCreate()}>
              使用模板创建
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
