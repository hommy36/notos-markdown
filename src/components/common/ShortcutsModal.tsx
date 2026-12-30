import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Search, X } from 'lucide-react';
import { SHORTCUT_GROUPS } from '../../services/commandRegistry';
import { useUiStore } from '../../stores/uiStore';

/** 快捷键速查表弹窗（F1 / Ctrl+Shift+/）。 */
export function ShortcutsModal() {
  const open = useUiStore((s) => s.shortcutsOpen);
  const close = useUiStore((s) => s.closeShortcuts);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SHORTCUT_GROUPS;
    return SHORTCUT_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.keys.toLowerCase().includes(q) ||
          group.title.toLowerCase().includes(q) ||
          (item.note?.toLowerCase().includes(q) ?? false),
      ),
    })).filter((group) => group.items.length > 0);
  }, [query]);

  if (!open) return null;

  return (
    <div className="notos-modal-backdrop" onMouseDown={close}>
      <div
        className="notos-modal notos-shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键速查表"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="notos-shortcuts-head">
          <div className="notos-shortcuts-title">
            <Keyboard size={16} aria-hidden />
            <h2>快捷键速查表</h2>
          </div>
          <button type="button" className="notos-icon-btn" aria-label="关闭" onClick={close}>
            <X size={15} />
          </button>
        </div>
        <div className="notos-shortcuts-search">
          <Search size={14} aria-hidden />
          <input
            ref={inputRef}
            className="notos-quickopen-input"
            value={query}
            placeholder="过滤快捷键或功能名称…"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="notos-shortcuts-grid">
          {groups.length === 0 ? (
            <div className="notos-shortcuts-empty">没有匹配的快捷键</div>
          ) : (
            groups.map((group) => (
              <section key={group.id} className="notos-shortcuts-group">
                <h3>{group.title}</h3>
                <ul>
                  {group.items.map((item) => (
                    <li key={group.id + ':' + item.label}>
                      <span className="notos-shortcuts-label">
                        {item.label}
                        {item.note ? <small>{item.note}</small> : null}
                      </span>
                      <kbd className="notos-shortcuts-kbd">{item.keys}</kbd>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
