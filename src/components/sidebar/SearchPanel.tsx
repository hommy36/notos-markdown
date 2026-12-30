import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { SearchHit } from '../../types/ipc';
import { useIndexStore } from '../../stores/indexStore';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { searchWorkspace } from '../../services/indexService';
import { jumpToLine } from '../../services/navigationService';
import { openFolderDialog, openPath } from '../../services/documentService';

interface SearchGroup {
  path: string;
  title: string;
  items: SearchHit[];
}

function groupHits(hits: SearchHit[]): SearchGroup[] {
  const map = new Map<string, SearchGroup>();
  for (const hit of hits) {
    const existing = map.get(hit.path);
    if (existing) {
      existing.items.push(hit);
      continue;
    }
    map.set(hit.path, { path: hit.path, title: hit.title, items: [hit] });
  }
  return Array.from(map.values());
}

/** 全文检索页签：输入去抖 200ms，结果按文件分组显示片段与行号。 */
export function SearchPanel() {
  const root = useWorkspaceStore((s) => s.root);
  const status = useIndexStore((s) => s.status);
  const statusError = useIndexStore((s) => s.statusError);
  const revision = useIndexStore((s) => s.revision);
  const hits = useIndexStore((s) => s.searchHits);
  const loading = useIndexStore((s) => s.searchLoading);
  const error = useIndexStore((s) => s.searchError);
  const request = useUiStore((s) => s.searchRequest);
  const [text, setText] = useState(() => useIndexStore.getState().searchQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipInitialRef = useRef(useIndexStore.getState().searchQuery.trim() !== '' && !request);

  // 来自快捷键（Ctrl+Shift+F）或 wikilink 的 tag: 分支的外部检索请求
  useEffect(() => {
    if (!request) return;
    skipInitialRef.current = false;
    setText(request.query);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    useUiStore.getState().clearSearchRequest();
  }, [request]);

  useEffect(() => {
    if (skipInitialRef.current) {
      skipInitialRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void searchWorkspace(text);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [text, root, revision]);

  const groups = useMemo(() => groupHits(hits), [hits]);

  const unavailable = !root
    ? '打开文件夹后可使用全文检索'
    : status?.error
      ? '索引不可用：' + status.error
      : statusError
        ? '索引不可用：' + statusError
        : null;

  if (unavailable) {
    return (
      <div className="notos-sidebar-empty">
        <p>{unavailable}</p>
        {!root ? (
          <button type="button" className="notos-btn" onClick={() => void openFolderDialog()}>
            打开文件夹
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="notos-search-panel">
      <div className="notos-search-box">
        <Search size={13} className="notos-search-icon" />
        <input
          ref={inputRef}
          className="notos-input notos-search-input"
          value={text}
          placeholder="搜索全文，支持 tag:名称"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setText('');
            }
          }}
        />
      </div>
      <div className="notos-search-body">
        {error ? <div className="notos-search-error">{error}</div> : null}
        {loading && groups.length === 0 ? <div className="notos-search-hint">检索中…</div> : null}
        {!loading && !error && text.trim() && groups.length === 0 ? (
          <div className="notos-search-hint">没有匹配结果。</div>
        ) : null}
        {!text.trim() && !error ? (
          <div className="notos-search-hint">输入关键词检索工作区内的 Markdown 文件。</div>
        ) : null}
        {groups.map((group) => (
          <div key={group.path} className="notos-search-group">
            <div className="notos-search-file" title={group.path}>
              <span className="notos-search-file-title">{group.title}</span>
              <span className="notos-search-file-count">{group.items.length}</span>
            </div>
            {group.items.map((hit, i) => (
              <button
                key={group.path + ':' + hit.line + ':' + i}
                type="button"
                className="notos-search-hit"
                title={hit.rel_path + ':' + hit.line}
                onClick={() => {
                  void openPath(hit.path).then((id) => {
                    if (id) return jumpToLine(id, hit.line, hit.snippet);
                    return false;
                  });
                }}
              >
                <span className="notos-search-line">{hit.line}</span>
                <span className="notos-search-snippet">{hit.snippet.trim()}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
