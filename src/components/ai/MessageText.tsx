import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type {
  Blockquote,
  Code,
  Heading,
  Html,
  Link,
  List,
  ListItem,
  Paragraph,
  Root,
  Table,
  TableCell,
  TableRow,
} from 'mdast';
import { Check, Copy, CornerDownLeft } from 'lucide-react';
import { sanitizeHtml } from '../../editor/markdown/sanitize';
import { useKatex } from '../../editor/schema/views/mathKatex';
import { highlightCode } from '../../editor/utils/shiki';
import { isDarkTheme, useThemeStore } from '../../stores/themeStore';
import { getActiveDocMeta, openAiFileReference } from '../../services/aiContext';
import { insertCodeBlockIntoActiveDoc } from '../../services/aiEditorActions';
import { handleLink } from '../../services/linkService';
import { isRemote } from '../../utils/path';

const messageProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath);

/** 使用 unified/remark 解析 AI 消息为 mdast，彻底避免正则递归回溯与死循环。 */
export function parseMessageAst(text: string): Root {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  return messageProcessor.parse(normalized) as Root;
}

function AiCodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dark = useThemeStore((s) => isDarkTheme(s.theme));
  const scheme = dark ? 'dark' : 'light';

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!lang.trim()) {
      setHtml(null);
      return undefined;
    }
    highlightCode(code, lang, scheme)
      .then((rendered) => {
        if (!cancelled) setHtml(rendered);
      })
      .catch(() => {
        if (!cancelled) setHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, lang, scheme]);

  const copy = () => {
    void navigator.clipboard?.writeText(code).catch(() => undefined);
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1200);
  };

  return (
    <div className="notos-ai-code-block">
      <div className="notos-ai-code-head">
        <span>{lang || 'text'}</span>
        <span className="notos-ai-code-head-actions">
          <button
            type="button"
            onClick={() => void insertCodeBlockIntoActiveDoc(lang, code)}
            title="插入代码块到当前文档"
          >
            <CornerDownLeft size={12} />
            <span>插入</span>
          </button>
          <button type="button" onClick={copy} title={copied ? '已复制' : '复制代码'}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </span>
      </div>
      {html ? (
        <div
          className="notos-ai-code-shiki"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre>
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

function AiMathBlock({ latex }: { latex: string }) {
  const { html } = useKatex(latex, true);
  if (!html) {
    return (
      <pre className="notos-ai-math-fallback">
        <code>{latex}</code>
      </pre>
    );
  }
  return (
    <div
      className="notos-ai-math-block"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function AiMathInline({ latex }: { latex: string }) {
  const { html } = useKatex(latex, false);
  if (!html) {
    return <code className="notos-ai-md-code">${latex}$</code>;
  }
  return (
    <span
      className="notos-ai-math-inline"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

interface RenderCtx {
  cwd: string | null;
}

function openMessageLink(href: string, cwd: string | null): void {
  const url = href.trim();
  if (!url) return;
  if (/^https?:\/\//i.test(url)) {
    const active = getActiveDocMeta();
    void handleLink(url, active?.path ?? null, active ? { docId: active.docId, paneId: active.paneId } : undefined);
    return;
  }
  if (/^mailto:/i.test(url)) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  if (url.startsWith('#')) {
    const active = getActiveDocMeta();
    void handleLink(url, active?.path ?? null, active ? { docId: active.docId, paneId: active.paneId } : undefined);
    return;
  }
  if (isRemote(url)) {
    return;
  }
  void openAiFileReference(cwd, url);
}

function renderInlineNodes(nodes: readonly unknown[] | undefined, ctx: RenderCtx, keyBase: string): ReactNode[] {
  if (!nodes || nodes.length === 0) return [];
  return nodes.map((raw, index) => renderInlineNode(raw, ctx, `${keyBase}-${index}`));
}

function renderInlineNode(raw: unknown, ctx: RenderCtx, key: string): ReactNode {
  if (!raw || typeof raw !== 'object') return null;
  const node = raw as Record<string, unknown>;
  const type = String(node.type ?? '');
  switch (type) {
    case 'text':
      return <span key={key}>{String(node.value ?? '')}</span>;
    case 'strong':
      return <strong key={key}>{renderInlineNodes(node.children as unknown[], ctx, key)}</strong>;
    case 'emphasis':
      return <em key={key}>{renderInlineNodes(node.children as unknown[], ctx, key)}</em>;
    case 'delete':
      return <del key={key}>{renderInlineNodes(node.children as unknown[], ctx, key)}</del>;
    case 'inlineCode':
      return (
        <code key={key} className="notos-ai-md-code">
          {String(node.value ?? '')}
        </code>
      );
    case 'break':
      return <br key={key} />;
    case 'inlineMath':
      return <AiMathInline key={key} latex={String(node.value ?? '')} />;
    case 'link': {
      const link = node as unknown as Link;
      const href = link.url ?? '';
      return (
        <a
          key={key}
          href={href}
          className="notos-ai-md-link"
          title={link.title || href}
          onClick={(event) => {
            event.preventDefault();
            openMessageLink(href, ctx.cwd);
          }}
        >
          {renderInlineNodes(link.children, ctx, key)}
        </a>
      );
    }
    case 'image': {
      const alt = String(node.alt ?? '');
      const url = String(node.url ?? '');
      if (alt) return <span key={key} className="notos-ai-md-img-alt">[{alt}]</span>;
      return url ? <code key={key} className="notos-ai-md-code">{url}</code> : null;
    }
    case 'html': {
      const safe = sanitizeHtml(String(node.value ?? ''));
      return safe ? (
        <span key={key} dangerouslySetInnerHTML={{ __html: safe }} />
      ) : null;
    }
    default: {
      if (Array.isArray(node.children)) {
        return <span key={key}>{renderInlineNodes(node.children, ctx, key)}</span>;
      }
      return typeof node.value === 'string' ? <span key={key}>{node.value}</span> : null;
    }
  }
}

function renderHeading(node: Heading, ctx: RenderCtx, key: string): ReactNode {
  const level = Math.max(1, Math.min(6, node.depth));
  const children = renderInlineNodes(node.children, ctx, key);
  const className = `notos-ai-md-h notos-ai-md-h${level}`;
  if (level === 1) return <h1 key={key} className={className}>{children}</h1>;
  if (level === 2) return <h2 key={key} className={className}>{children}</h2>;
  if (level === 3) return <h3 key={key} className={className}>{children}</h3>;
  if (level === 4) return <h4 key={key} className={className}>{children}</h4>;
  if (level === 5) return <h5 key={key} className={className}>{children}</h5>;
  return <h6 key={key} className={className}>{children}</h6>;
}

function renderTable(node: Table, ctx: RenderCtx, key: string): ReactNode {
  const align = node.align ?? [];
  const rows = node.children ?? [];
  const headerRow = rows[0] as TableRow | undefined;
  const bodyRows = rows.slice(1) as TableRow[];

  const cellStyle = (colIndex: number): React.CSSProperties | undefined => {
    const a = align[colIndex];
    if (a === 'left' || a === 'center' || a === 'right') return { textAlign: a };
    return undefined;
  };

  return (
    <div key={key} className="notos-ai-md-table-wrap">
      <table className="notos-ai-md-table">
        {headerRow ? (
          <thead>
            <tr>
              {(headerRow.children ?? []).map((cell: TableCell, cIdx) => (
                <th key={`${key}-th-${cIdx}`} style={cellStyle(cIdx)}>
                  {renderInlineNodes(cell.children, ctx, `${key}-th-${cIdx}`)}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        {bodyRows.length > 0 ? (
          <tbody>
            {bodyRows.map((row, rIdx) => (
              <tr key={`${key}-tr-${rIdx}`}>
                {(row.children ?? []).map((cell: TableCell, cIdx) => (
                  <td key={`${key}-td-${rIdx}-${cIdx}`} style={cellStyle(cIdx)}>
                    {renderInlineNodes(cell.children, ctx, `${key}-td-${rIdx}-${cIdx}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}

function renderList(node: List, ctx: RenderCtx, key: string): ReactNode {
  const items = (node.children ?? []).map((item: ListItem, idx) => {
    const isTask = typeof item.checked === 'boolean';
    const itemKey = `${key}-li-${idx}`;
    const children = (item.children ?? []).map((child, cIdx) => {
      if (child.type === 'paragraph') {
        return (
          <div key={`${itemKey}-p-${cIdx}`} className="notos-ai-md-li-p">
            {renderInlineNodes((child as Paragraph).children, ctx, `${itemKey}-p-${cIdx}`)}
          </div>
        );
      }
      return renderBlockNode(child, ctx, `${itemKey}-b-${cIdx}`);
    });
    return (
      <li key={itemKey} className={isTask ? 'is-task' : undefined}>
        {isTask ? (
          <input
            type="checkbox"
            checked={Boolean(item.checked)}
            readOnly
            tabIndex={-1}
            className="notos-ai-md-checkbox"
            aria-label={item.checked ? '已完成' : '未完成'}
          />
        ) : null}
        <div className="notos-ai-md-li-body">{children}</div>
      </li>
    );
  });

  if (node.ordered) {
    return (
      <ol
        key={key}
        start={typeof node.start === 'number' && node.start !== 1 ? node.start : undefined}
        className="notos-ai-md-list is-ordered"
      >
        {items}
      </ol>
    );
  }
  return (
    <ul key={key} className="notos-ai-md-list is-unordered">
      {items}
    </ul>
  );
}

function renderBlockNode(raw: unknown, ctx: RenderCtx, key: string): ReactNode {
  if (!raw || typeof raw !== 'object') return null;
  const node = raw as Record<string, unknown>;
  const type = String(node.type ?? '');
  switch (type) {
    case 'heading':
      return renderHeading(node as unknown as Heading, ctx, key);
    case 'paragraph':
      return (
        <p key={key} className="notos-ai-md-p">
          {renderInlineNodes((node as unknown as Paragraph).children, ctx, key)}
        </p>
      );
    case 'blockquote':
      return (
        <blockquote key={key} className="notos-ai-md-quote">
          {((node as unknown as Blockquote).children ?? []).map((child, idx) =>
            renderBlockNode(child, ctx, `${key}-q-${idx}`),
          )}
        </blockquote>
      );
    case 'list':
      return renderList(node as unknown as List, ctx, key);
    case 'code': {
      const code = node as unknown as Code;
      return <AiCodeBlock key={key} lang={code.lang ?? ''} code={code.value ?? ''} />;
    }
    case 'math':
      return <AiMathBlock key={key} latex={String(node.value ?? '')} />;
    case 'table':
      return renderTable(node as unknown as Table, ctx, key);
    case 'thematicBreak':
      return <hr key={key} className="notos-ai-md-hr" />;
    case 'html': {
      const safe = sanitizeHtml((node as unknown as Html).value ?? '');
      return safe ? (
        <div
          key={key}
          className="notos-ai-md-html"
          dangerouslySetInnerHTML={{ __html: safe }}
        />
      ) : null;
    }
    default: {
      if (Array.isArray(node.children)) {
        return (
          <div key={key}>
            {node.children.map((child, idx) => renderBlockNode(child, ctx, `${key}-c-${idx}`))}
          </div>
        );
      }
      if (typeof node.value === 'string' && node.value.trim()) {
        return (
          <p key={key} className="notos-ai-md-p">
            {node.value}
          </p>
        );
      }
      return null;
    }
  }
}

export function MessageText({
  text,
  className = '',
  cwd = null,
}: {
  text: string;
  className?: string;
  cwd?: string | null;
}) {
  const ast = useMemo(() => parseMessageAst(text), [text]);
  const ctx: RenderCtx = { cwd };

  return (
    <div className={('notos-ai-md ' + className).trim()}>
      {(ast.children ?? []).map((node, index) => renderBlockNode(node, ctx, `b-${index}`))}
    </div>
  );
}
