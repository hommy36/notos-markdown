import { useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  CornerDownLeft,
  FilePlus2,
  FileText,
  Hash,
  Loader2,
  Replace,
  Search,
  TextQuote,
} from 'lucide-react';
import type { ChatMessage, Part, ToolPart } from '../../types/ai';
import { parseUserPromptContext, resolveToolPath } from '../../services/aiContext';
import {
  insertMarkdownIntoActiveDoc,
  replaceActiveSelectionWithMarkdown,
  saveMarkdownAsNewDoc,
} from '../../services/aiEditorActions';
import { isMarkdownPath } from '../../utils/path';
import { MessageText } from './MessageText';
import { ToolCard } from './ToolCard';

function formatTokens(count: number): string {
  if (count >= 1_000_000) return (count / 1_000_000).toFixed(1) + 'M';
  if (count >= 1000) return (count / 1000).toFixed(1) + 'k';
  return String(count);
}

function messageText(message: ChatMessage): string {
  return message.parts
    .filter((p): p is { kind: 'text'; text: string } => p.kind === 'text')
    .map((p) => p.text)
    .join('\n');
}

function totalTokens(message: ChatMessage): number {
  const t = message.tokens;
  if (!t) return 0;
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache_read ?? 0) + (t.cache_write ?? 0);
}

function isToolPart(part: Part): part is { kind: 'tool' } & ToolPart {
  return part.kind === 'tool';
}

export function MessageItem({
  message,
  cwd,
  onOpenPath,
}: {
  message: ChatMessage;
  cwd: string | null;
  onOpenPath: (path: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (message.role === 'user') {
    const raw = messageText(message);
    const parsed = parseUserPromptContext(raw);
    const hasCtx = Boolean(parsed.docLabel || parsed.selectionText !== null || parsed.mentions.length > 0);
    const selLen = parsed.selectionText ? parsed.selectionText.trim().length : 0;
    return (
      <div className="notos-ai-msg is-user">
        {hasCtx ? (
          <div className="notos-ai-user-ctx-row">
            {parsed.docLabel ? (
              <span
                className="notos-ai-user-ctx-pill"
                title={parsed.docPath || parsed.docLabel}
              >
                <FileText size={11} />
                <span>{parsed.docLabel}</span>
              </span>
            ) : null}
            {parsed.selectionText !== null ? (
              <span
                className="notos-ai-user-ctx-pill"
                title={parsed.selectionText.slice(0, 300)}
              >
                <TextQuote size={11} />
                <span>选区 {selLen} 字</span>
              </span>
            ) : null}
            {parsed.mentions.map((mention, idx) => (
              <span
                key={idx}
                className="notos-ai-user-ctx-pill is-mention"
                title={mention.detail || mention.label}
              >
                {mention.kind === 'heading' ? (
                  <Hash size={11} />
                ) : mention.kind === 'search' ? (
                  <Search size={11} />
                ) : (
                  <FileText size={11} />
                )}
                <span>{mention.label}</span>
              </span>
            ))}
          </div>
        ) : null}
        {parsed.body ? (
          <div className="notos-ai-user-bubble">
            <div className="notos-ai-user-text">{parsed.body}</div>
          </div>
        ) : null}
        {message.attachments.length > 0 ? (
          <div className="notos-ai-attachments">
            {message.attachments.map((att, index) => (
              <span key={index} className="notos-ai-attachment">
                {att.name || '附件'}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const errorText = message.error?.trim() ?? '';
  const isDuplicateErrorText = (text: string): boolean => {
    if (!errorText) return false;
    const t = text.trim();
    return t === errorText || (t.includes(errorText) && t.length <= errorText.length + 80);
  };
  const hasTextContent = message.parts.some((p) =>
    p.kind === 'tool' ? true : p.text.trim() !== '' && !isDuplicateErrorText(p.text),
  );
  const tokens = totalTokens(message);
  const metaParts: string[] = [];
  if (message.model && message.model.trim().toLowerCase() !== '<synthetic>') {
    metaParts.push(message.model);
  }
  if (message.agent) metaParts.push(message.agent);
  if (tokens > 0) metaParts.push(formatTokens(tokens) + ' tokens');
  if (message.cost > 0) metaParts.push('$' + message.cost.toFixed(4));

  return (
    <div className="notos-ai-msg is-assistant">
      {message.parts.map((part, index) => {
        if (part.kind === 'text') {
          if (!part.text.trim() || isDuplicateErrorText(part.text)) return null;
          return (
            <MessageText
              key={index}
              text={part.text}
              cwd={cwd}
              className="notos-ai-msg-text"
            />
          );
        }
        if (part.kind === 'reasoning') {
          if (!part.text.trim()) return null;
          return (
            <details key={index} className="notos-ai-reasoning">
              <summary>
                <ChevronRight size={12} className="notos-ai-reasoning-caret" />
                <span>思考过程</span>
              </summary>
              <div className="notos-ai-reasoning-body">{part.text}</div>
            </details>
          );
        }
        if (isToolPart(part)) {
          return <ToolCard key={part.id || index} part={part} cwd={cwd} onOpenPath={onOpenPath} />;
        }
        return null;
      })}
      {!hasTextContent && !message.error ? (
        <div className="notos-ai-thinking">
          <Loader2 size={13} className="notos-ai-spin" />
          <span>正在思考…</span>
        </div>
      ) : null}
      {message.error ? <div className="notos-ai-msg-error">{message.error}</div> : null}
      {message.changed_files.length > 0 ? (
        <div className="notos-ai-changed">
          {message.changed_files.map((file, index) => {
            const abs = resolveToolPath(cwd, file.file);
            const md = isMarkdownPath(abs || file.file);
            return (
              <button
                key={file.file + '-' + index}
                type="button"
                className="notos-ai-changed-chip"
                title={md ? `在编辑器中打开 ${abs}` : `在资源管理器中显示 ${abs}`}
                onClick={() => onOpenPath(abs)}
              >
                <FileText size={11} />
                <span className="notos-ai-changed-name">{file.file}</span>
                {file.additions > 0 ? <span className="notos-ai-diff-add">+{file.additions}</span> : null}
                {file.deletions > 0 ? <span className="notos-ai-diff-del">-{file.deletions}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {metaParts.length > 0 ? <div className="notos-ai-msg-meta">{metaParts.join(' · ')}</div> : null}
      {message.completed_at !== null && messageText(message).trim() ? (
        <div className="notos-ai-msg-actions">
          <button
            type="button"
            className="notos-ai-msg-action"
            title="复制整条回复"
            onClick={() => {
              void navigator.clipboard?.writeText(messageText(message)).catch(() => undefined);
              setCopied(true);
              if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
              copyTimerRef.current = setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
          <button
            type="button"
            className="notos-ai-msg-action"
            title="插入到当前文档光标处"
            onClick={() => void insertMarkdownIntoActiveDoc(messageText(message))}
          >
            <CornerDownLeft size={12} />
            <span>插入</span>
          </button>
          <button
            type="button"
            className="notos-ai-msg-action"
            title="替换当前文档选中的内容"
            onClick={() => void replaceActiveSelectionWithMarkdown(messageText(message))}
          >
            <Replace size={12} />
            <span>替换选区</span>
          </button>
          <button
            type="button"
            className="notos-ai-msg-action"
            title="另存为新的文档标签"
            onClick={() => void saveMarkdownAsNewDoc(messageText(message))}
          >
            <FilePlus2 size={12} />
            <span>新文档</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
