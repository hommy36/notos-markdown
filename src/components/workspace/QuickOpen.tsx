import { useEffect, useMemo, useRef, useState } from 'react';
import { Command, FileText, Folder, Pin, Search } from 'lucide-react';
import { useIndexStore } from '../../stores/indexStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { ensureFiles } from '../../services/indexService';
import { openFolder, openPath } from '../../services/documentService';
import { filterCommands, getAppCommands, type AppCommand } from '../../services/commandRegistry';
import { rankQuickOpen } from '../../utils/quickOpenRank';
import { basename, dirname, samePath } from '../../utils/path';

type QuickItem =
  | { kind: 'command'; key: string; command: AppCommand }
  | { kind: 'file'; key: string; path: string; title: string; subtitle: string; pinned?: boolean; badge?: string }
  | { kind: 'workspace'; key: string; path: string; title: string; subtitle: string };

/**
 * 统一快速跳转 / 命令面板浮层（Ctrl+P 文件跳转 · Ctrl+Shift+P 或输入 `>` 命令模式）。
 */
export function QuickOpen() {
  const open = useUiStore((s) => s.quickOpenOpen);
  const initialQuery = useUiStore((s) => s.quickOpenQuery);
  const setOpen = useUiStore((s) => s.setQuickOpenOpen);
  const root = useWorkspaceStore((s) => s.root);
  const files = useIndexStore((s) => s.files);
  const filesLoading = useIndexStore((s) => s.filesLoading);
  const pinnedFiles = useSettingsStore((s) => s.pinnedFiles);
  const recentFiles = useSettingsStore((s) => s.recentFiles);
  const recentWorkspaces = useSettingsStore((s) => s.recentWorkspaces);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setIndex(0);
    if (root) void ensureFiles();
    const timer = window.setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, initialQuery, root]);

  const isCommandMode = query.trimStart().startsWith('>');

  const items = useMemo<QuickItem[]>(() => {
    if (!open) return [];
    if (isCommandMode) {
      const cmdQuery = query.trimStart().slice(1);
      return filterCommands(getAppCommands(), cmdQuery).map((command) => ({
        kind: 'command',
        key: 'cmd:' + command.id,
        command,
      }));
    }

    const q = query.trim();
    const qLower = q.toLowerCase();
    const out: QuickItem[] = [];
    const seenPaths = new Set<string>();
    const addFile = (path: string, title: string, subtitle: string, badge?: string, pinned?: boolean) => {
      const key = path.toLowerCase();
      if (seenPaths.has(key)) return;
      seenPaths.add(key);
      out.push({ kind: 'file', key: 'file:' + path, path, title, subtitle, badge, pinned });
    };

    if (!q) {
      for (const path of pinnedFiles) {
        addFile(path, basename(path), dirname(path), '已置顶', true);
      }
      for (const entry of recentFiles) {
        addFile(entry.path, entry.name, dirname(entry.path), '最近');
      }
      for (const ws of recentWorkspaces) {
        out.push({
          kind: 'workspace',
          key: 'ws:' + ws.path,
          path: ws.path,
          title: ws.name,
          subtitle: dirname(ws.path),
        });
      }
      if (root) {
        for (const hit of rankQuickOpen(files, '', 40)) {
          addFile(hit.path, hit.title, hit.rel_path);
        }
      }
      return out;
    }

    // 有查询词：工作区文件优先 + 置顶/最近文件 + 最近工作区
    if (root) {
      for (const hit of rankQuickOpen(files, q, 40)) {
        const pinned = pinnedFiles.some((p) => samePath(p, hit.path));
        addFile(hit.path, hit.title, hit.rel_path, pinned ? '已置顶' : undefined, pinned);
      }
    }
    for (const path of pinnedFiles) {
      const name = basename(path);
      if (name.toLowerCase().includes(qLower) || path.toLowerCase().includes(qLower)) {
        addFile(path, name, dirname(path), '已置顶', true);
      }
    }
    for (const entry of recentFiles) {
      if (entry.name.toLowerCase().includes(qLower) || entry.path.toLowerCase().includes(qLower)) {
        addFile(entry.path, entry.name, dirname(entry.path), '最近');
      }
    }
    for (const ws of recentWorkspaces) {
      if (ws.name.toLowerCase().includes(qLower) || ws.path.toLowerCase().includes(qLower)) {
        out.push({
          kind: 'workspace',
          key: 'ws:' + ws.path,
          path: ws.path,
          title: ws.name,
          subtitle: dirname(ws.path),
        });
      }
    }
    return out;
  }, [open, isCommandMode, query, pinnedFiles, recentFiles, recentWorkspaces, root, files]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [index, items]);

  if (!open) return null;

  const choose = (item: QuickItem) => {
    setOpen(false);
    if (item.kind === 'command') {
      void item.command.run();
    } else if (item.kind === 'workspace') {
      void openFolder(item.path);
    } else {
      void openPath(item.path);
    }
  };

  return (
    <div className="notos-quickopen-backdrop" onMouseDown={() => setOpen(false)}>
      <div
        className="notos-quickopen"
        role="dialog"
        aria-label={isCommandMode ? '命令面板' : '快速跳转'}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="notos-quickopen-search">
          {isCommandMode ? <Command size={14} /> : <Search size={14} />}
          <input
            ref={inputRef}
            className="notos-quickopen-input"
            value={query}
            placeholder={
              isCommandMode
                ? '输入命令名称或关键词…'
                : '搜索文件、最近记录，或输入 > 运行命令…'
            }
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (items.length > 0) setIndex((i) => (i + 1) % items.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (items.length > 0) setIndex((i) => (i - 1 + items.length) % items.length);
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                const hit = items[index];
                if (hit) choose(hit);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setOpen(false);
              }
            }}
          />
          <kbd className="notos-quickopen-kbd">Esc</kbd>
        </div>
        <div className="notos-quickopen-list" ref={listRef}>
          {!isCommandMode && root && filesLoading && files.length === 0 && items.length === 0 ? (
            <div className="notos-quickopen-empty">正在读取文件列表…</div>
          ) : items.length === 0 ? (
            <div className="notos-quickopen-empty">
              {isCommandMode ? '没有匹配的命令。' : '没有匹配的文件或记录，可输入 > 运行命令。'}
            </div>
          ) : (
            items.map((item, i) => {
              const active = i === index;
              if (item.kind === 'command') {
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-active={active ? 'true' : 'false'}
                    className={'notos-quickopen-item ' + (active ? 'is-active' : '')}
                    onMouseEnter={() => setIndex(i)}
                    onClick={() => choose(item)}
                  >
                    <Command size={13} className="notos-quickopen-icon" />
                    <span className="notos-quickopen-cat">{item.command.category}</span>
                    <span className="notos-quickopen-title">{item.command.title}</span>
                    {item.command.shortcut ? (
                      <kbd className="notos-quickopen-kbd">{item.command.shortcut}</kbd>
                    ) : null}
                  </button>
                );
              }
              if (item.kind === 'workspace') {
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-active={active ? 'true' : 'false'}
                    className={'notos-quickopen-item ' + (active ? 'is-active' : '')}
                    onMouseEnter={() => setIndex(i)}
                    onClick={() => choose(item)}
                  >
                    <Folder size={14} className="notos-quickopen-icon" />
                    <span className="notos-quickopen-title">{item.title}</span>
                    <span className="notos-quickopen-badge">工作区</span>
                    <span className="notos-quickopen-path">{item.subtitle}</span>
                  </button>
                );
              }
              return (
                <button
                  key={item.key}
                  type="button"
                  data-active={active ? 'true' : 'false'}
                  className={'notos-quickopen-item ' + (active ? 'is-active' : '')}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => choose(item)}
                >
                  {item.pinned ? (
                    <Pin size={13} className="notos-quickopen-icon is-pin" />
                  ) : (
                    <FileText size={14} className="notos-quickopen-icon" />
                  )}
                  <span className="notos-quickopen-title">{item.title}</span>
                  {item.badge ? <span className="notos-quickopen-badge">{item.badge}</span> : null}
                  <span className="notos-quickopen-path">{item.subtitle}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="notos-quickopen-foot">
          <span>输入 &gt; 运行命令</span>
          <span>↑↓ 切换</span>
          <span>Enter 确认</span>
          <span>Esc 关闭</span>
          {!isCommandMode && root ? <span className="notos-quickopen-count">{files.length} 个文件</span> : null}
        </div>
      </div>
    </div>
  );
}
