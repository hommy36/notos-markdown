import { useEffect, useMemo } from 'react';
import type { LinkRef } from '../../types/ipc';
import { pathKey, useIndexStore } from '../../stores/indexStore';
import { usePanesStore } from '../../stores/panesStore';
import { useDocumentsStore } from '../../stores/documentsStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useUiStore } from '../../stores/uiStore';
import { loadLinks } from '../../services/indexService';
import { ensureText, openPath } from '../../services/documentService';
import { scrollToHeadingSlug } from '../../services/linkService';
import { jumpToLine } from '../../services/navigationService';

function findLeaf(root: unknown, paneId: string): { activeTabId: string | null } | null {
  const node = root as { kind?: string; id?: string; children?: unknown[] };
  if (!node) return null;
  if (node.kind === 'pane') {
    return node.id === paneId ? (root as { activeTabId: string | null }) : null;
  }
  for (const child of node.children ?? []) {
    const hit = findLeaf(child, paneId);
    if (hit) return hit;
  }
  return null;
}

function unquoteYamlValue(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function pushUniqueTag(out: string[], seen: Set<string>, raw: string): void {
  const clean = unquoteYamlValue(raw).replace(/^#+/, '').trim();
  if (!clean || seen.has(clean)) return;
  seen.add(clean);
  out.push(clean);
}

/** 提取文档标签（与后端 parse.rs 一致：合并 frontmatter tags，忽略围栏代码块与行内代码）。 */
export function extractTags(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = source.split(/\r?\n/);

  let bodyStart = 0;
  if (lines[0]?.trimEnd() === '---') {
    let closedAt = -1;
    for (let i = 1; i < lines.length; i += 1) {
      const trimmed = lines[i]!.trimEnd();
      if (trimmed === '---' || trimmed === '...') {
        closedAt = i;
        break;
      }
    }
    if (closedAt > 0) {
      let currentKey = '';
      for (let i = 1; i < closedAt; i += 1) {
        const line = lines[i]!.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('- ')) {
          if (currentKey === 'tags') pushUniqueTag(out, seen, line.slice(2));
          continue;
        }
        const colon = line.indexOf(':');
        if (colon < 0) continue;
        currentKey = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (currentKey === 'tags') {
          if (value.startsWith('[') && value.endsWith(']') && value.length >= 2) {
            for (const part of value.slice(1, -1).split(',')) {
              pushUniqueTag(out, seen, part);
            }
          } else if (value) {
            pushUniqueTag(out, seen, value);
          }
        }
      }
      bodyStart = closedAt + 1;
    }
  }

  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  const bodyLines: string[] = [];
  for (let i = bodyStart; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed);
      if (open) {
        fenceChar = open[1]![0] as '`' | '~';
        fenceLen = open[1]!.length;
        continue;
      }
      // 剥离行内代码，避免 `foo #bar` 误判为标签
      bodyLines.push(line.replace(/`+[^`]*`+/g, ' '));
    } else {
      const close = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (close.test(trimmed)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }

  const re = /(?:^|\s)#([\p{L}\p{N}_/-]+)/gu;
  for (const line of bodyLines) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(line)) !== null) {
      pushUniqueTag(out, seen, match[1] as string);
    }
  }
  return out;
}

function LinkRow({ item, onClick }: { item: LinkRef; onClick: () => void }) {
  const unresolved = !item.path;
  return (
    <button
      type="button"
      className={'notos-link-row ' + (unresolved ? 'is-unresolved' : '')}
      title={unresolved ? '未解析的链接：' + item.target_raw : item.rel_path}
      onClick={onClick}
    >
      <span className="notos-link-row-head">
        <span className="notos-link-row-title">{item.title || item.target_raw}</span>
        <span className="notos-link-row-kind">{item.link_type === 'md' ? 'md' : '[['}</span>
        {item.line > 0 ? <span className="notos-link-row-line">:{item.line}</span> : null}
      </span>
      {item.context ? <span className="notos-link-row-context">{item.context.trim()}</span> : null}
    </button>
  );
}

/** 链接页签：当前文档的出链（含未解析）、反链（带上下文）与本文标签。 */
export function LinksPanel() {
  const root = useWorkspaceStore((s) => s.root);
  const status = useIndexStore((s) => s.status);
  const statusError = useIndexStore((s) => s.statusError);
  const revision = useIndexStore((s) => s.revision);
  const activePaneId = usePanesStore((s) => s.activePaneId);
  const leaf = usePanesStore((s) => findLeaf(s.root, activePaneId));
  const docId = leaf?.activeTabId ?? null;
  const session = useDocumentsStore((s) => (docId ? s.documents[docId] : undefined));
  const docPath = session?.path ?? null;
  const links = useIndexStore((s) => (docPath ? s.links[pathKey(docPath)] : undefined));
  const textVersion = useDocumentsStore((s) => (docId ? s.documents[docId]?.version : 0));

  useEffect(() => {
    void loadLinks(docPath);
  }, [docPath, root, revision]);

  const tags = useMemo(() => {
    if (!docId) return [];
    return extractTags(ensureText(docId));
  }, [docId, textVersion]);

  if (!root) return <div className="notos-sidebar-empty">打开文件夹后可使用链接面板</div>;
  if (status?.error) return <div className="notos-sidebar-empty">索引不可用：{status.error}</div>;
  if (statusError) return <div className="notos-sidebar-empty">索引不可用：{statusError}</div>;
  if (!docId) return <div className="notos-sidebar-empty">没有打开的文档。</div>;

  const openOutlink = (item: LinkRef) => {
    if (!item.path) return;
    const hashAt = item.target_raw.indexOf('#');
    const rawHash = hashAt >= 0 ? item.target_raw.slice(hashAt + 1).trim() : '';
    void openPath(item.path).then((id) => {
      if (id && rawHash) return scrollToHeadingSlug(id, '#' + rawHash);
      return false;
    });
  };

  const openBacklink = (item: LinkRef) => {
    if (!item.path) return;
    void openPath(item.path).then((id) => {
      if (id) return jumpToLine(id, item.line, item.context);
      return false;
    });
  };

  const backlinks = links?.backlinks ?? [];
  const outlinks = links?.outlinks ?? [];
  const error = links?.error ?? null;

  return (
    <div className="notos-links-panel">
      {error ? <div className="notos-search-error">{error}</div> : null}
      {links?.loading && !error ? <div className="notos-search-hint">读取中…</div> : null}
      <section className="notos-link-section">
        <h3>出链 <span>{outlinks.length}</span></h3>
        {outlinks.length === 0 ? (
          <p className="notos-link-empty">这篇文档没有链接到其他文档。</p>
        ) : (
          outlinks.map((item, i) => (
            <LinkRow key={(item.path || item.target_raw) + ':' + i} item={item} onClick={() => openOutlink(item)} />
          ))
        )}
      </section>
      <section className="notos-link-section">
        <h3>反链 <span>{backlinks.length}</span></h3>
        {backlinks.length === 0 ? (
          <p className="notos-link-empty">还没有其他文档链接到这里。</p>
        ) : (
          backlinks.map((item, i) => (
            <LinkRow key={item.path + ':' + item.line + ':' + i} item={item} onClick={() => openBacklink(item)} />
          ))
        )}
      </section>
      <section className="notos-link-section">
        <h3>标签 <span>{tags.length}</span></h3>
        {tags.length === 0 ? (
          <p className="notos-link-empty">这篇文档没有标签。</p>
        ) : (
          <div className="notos-tag-list">
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="notos-tag-chip"
                onClick={() => useUiStore.getState().requestSearch('tag:' + tag)}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
