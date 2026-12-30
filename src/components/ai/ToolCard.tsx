import { useState } from 'react';
import {
  Bot,
  Check,
  ChevronRight,
  FileText,
  Globe,
  HelpCircle,
  ListTodo,
  Loader2,
  Pencil,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { ToolPart, ToolStatus } from '../../types/ai';
import { resolveToolPath } from '../../services/aiContext';
import { isMarkdownPath } from '../../utils/path';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function inputStr(input: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return '';
}

type ToolKind =
  | 'bash'
  | 'read'
  | 'write'
  | 'edit'
  | 'grep'
  | 'glob'
  | 'webfetch'
  | 'websearch'
  | 'todowrite'
  | 'task'
  | 'question'
  | 'skill'
  | 'other';

export function toolKind(name: string): ToolKind {
  const n = (name || '').toLowerCase();
  switch (n) {
    case 'bash':
    case 'shell':
    case 'exec':
    case 'run':
      return 'bash';
    case 'read':
    case 'read_file':
    case 'view':
      return 'read';
    case 'write':
    case 'write_file':
    case 'create':
      return 'write';
    case 'edit':
    case 'edit_file':
    case 'str_replace':
    case 'replace':
    case 'patch':
    case 'apply_patch':
    case 'multiedit':
      return 'edit';
    case 'grep':
    case 'ripgrep':
    case 'search':
      return 'grep';
    case 'glob':
    case 'find':
    case 'list':
      return 'glob';
    case 'webfetch':
    case 'fetch':
    case 'web_fetch':
      return 'webfetch';
    case 'websearch':
    case 'web_search':
      return 'websearch';
    case 'todowrite':
    case 'todo':
    case 'todoread':
    case 'todo_write':
      return 'todowrite';
    case 'task':
    case 'agent':
    case 'subagent':
      return 'task';
    case 'question':
    case 'ask':
    case 'askuserquestion':
      return 'question';
    case 'skill':
      return 'skill';
    default:
      return 'other';
  }
}

const KIND_LABEL: Record<ToolKind, string> = {
  bash: '命令',
  read: '读取',
  write: '写入',
  edit: '编辑',
  grep: '搜索',
  glob: '查找',
  webfetch: '抓取',
  websearch: '联网搜索',
  todowrite: '任务清单',
  task: '子任务',
  question: '提问',
  skill: '技能',
  other: '工具',
};

function ToolIcon({ kind }: { kind: ToolKind }) {
  switch (kind) {
    case 'bash':
      return <Terminal size={12} />;
    case 'read':
    case 'write':
    case 'edit':
      return kind === 'read' ? <FileText size={12} /> : <Pencil size={12} />;
    case 'grep':
    case 'glob':
      return <Search size={12} />;
    case 'webfetch':
    case 'websearch':
      return <Globe size={12} />;
    case 'todowrite':
      return <ListTodo size={12} />;
    case 'task':
      return <Bot size={12} />;
    case 'question':
      return <HelpCircle size={12} />;
    case 'skill':
      return <Sparkles size={12} />;
    default:
      return <Wrench size={12} />;
  }
}

function StatusIcon({ status }: { status: ToolStatus }) {
  if (status === 'completed') return <Check size={13} className="notos-ai-tool-ok" />;
  if (status === 'error') return <X size={13} className="notos-ai-tool-err" />;
  return <Loader2 size={13} className="notos-ai-spin" />;
}

interface TodoEntry {
  content: string;
  status: string;
}

function todosFrom(part: ToolPart): TodoEntry[] {
  const input = asRecord(part.input);
  const metadata = asRecord(part.metadata);
  const raw = Array.isArray(input.todos)
    ? input.todos
    : Array.isArray(metadata.todos)
      ? metadata.todos
      : Array.isArray(part.input)
        ? part.input
        : [];
  const out: TodoEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const content =
      typeof rec.content === 'string'
        ? rec.content
        : typeof rec.text === 'string'
          ? rec.text
          : '';
    if (!content) continue;
    out.push({
      content,
      status: typeof rec.status === 'string' ? rec.status : 'pending',
    });
  }
  return out;
}

function toolSummary(kind: ToolKind, part: ToolPart, input: Record<string, unknown>): string {
  let summary = '';
  if (kind === 'bash') {
    summary = inputStr(input, ['command', 'cmd', 'script']) || 'shell';
  } else if (kind === 'read' || kind === 'write' || kind === 'edit') {
    summary = inputStr(input, ['filePath', 'file_path', 'path', 'target_file', 'filename']) || part.name;
  } else if (kind === 'grep' || kind === 'glob') {
    const pattern = inputStr(input, ['pattern', 'query']);
    const path = inputStr(input, ['path', 'include']);
    summary = pattern ? (path ? pattern + '  ·  ' + path : pattern) : part.name;
  } else if (kind === 'webfetch' || kind === 'websearch') {
    summary = inputStr(input, ['url', 'uri', 'query']) || part.name;
  } else if (kind === 'todowrite') {
    const todos = todosFrom(part);
    const done = todos.filter((t) => t.status === 'completed').length;
    summary = '任务清单 ' + done + '/' + todos.length;
  } else if (kind === 'task') {
    summary = inputStr(input, ['description', 'prompt', 'subagent_type']) || 'subagent';
  } else if (kind === 'question') {
    summary = inputStr(input, ['question', 'header']) || '提问';
  } else if (kind === 'skill') {
    summary = inputStr(input, ['name', 'id']) || 'skill';
  } else {
    summary = inputStr(input, ['description', 'title', 'path']) || part.name;
  }
  const firstLine = summary.split(/\r?\n/)[0] ?? '';
  return firstLine.length > 120 ? firstLine.slice(0, 120) + '…' : firstLine;
}

export function ToolCard({
  part,
  cwd,
  onOpenPath,
}: {
  part: ToolPart;
  cwd: string | null;
  onOpenPath: (path: string) => void;
}) {
  const kind = toolKind(part.name);
  const status: ToolStatus = part.status ?? 'pending';
  const input = asRecord(part.input);
  const summary = toolSummary(kind, part, input);
  const filePath = inputStr(input, ['filePath', 'file_path', 'path', 'target_file', 'filename']);
  const command = inputStr(input, ['command', 'cmd', 'script']);
  const todos = kind === 'todowrite' ? todosFrom(part) : [];
  const output = typeof part.output === 'string' ? part.output : '';
  const error = typeof part.error === 'string' ? part.error : '';
  const [expanded, setExpanded] = useState(kind === 'todowrite');
  const hasBody = Boolean(output || error || command || todos.length > 0 || part.input);
  const isTextBlock = kind === 'read' || kind === 'write' || kind === 'edit' || Boolean(filePath);

  return (
    <div className={'notos-ai-tool is-' + status}>
      <div className="notos-ai-tool-head">
        <button
          type="button"
          className="notos-ai-tool-toggle"
          onClick={() => setExpanded((v) => !v)}
          title={hasBody ? (expanded ? '收起' : '展开详情') : '没有更多详情'}
        >
          <ChevronRight size={12} className={expanded ? 'notos-ai-chevron is-open' : 'notos-ai-chevron'} />
          <StatusIcon status={status} />
          <span className="notos-ai-tool-kind">
            <ToolIcon kind={kind} />
            <span>{KIND_LABEL[kind]}</span>
          </span>
          {isTextBlock && filePath ? (
            <span
              className="notos-ai-tool-path"
              role="button"
              tabIndex={0}
              title={
                isMarkdownPath(resolveToolPath(cwd, filePath))
                  ? '在编辑器中打开 ' + resolveToolPath(cwd, filePath)
                  : '在资源管理器中显示 ' + resolveToolPath(cwd, filePath)
              }
              onClick={(event) => {
                event.stopPropagation();
                onOpenPath(resolveToolPath(cwd, filePath));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenPath(resolveToolPath(cwd, filePath));
                }
              }}
            >
              {summary}
            </span>
          ) : (
            <span className="notos-ai-tool-summary" title={summary}>
              {summary}
            </span>
          )}
        </button>
      </div>
      {expanded ? (
        <div className="notos-ai-tool-body">
          {command ? (
            <pre className="notos-ai-tool-command">
              <span className="notos-ai-tool-prompt">$</span> {command}
            </pre>
          ) : null}
          {todos.length > 0 ? (
            <ul className="notos-ai-tool-todos">
              {todos.map((todo, index) => (
                <li key={index} className={'is-' + todo.status}>
                  <span className="notos-ai-todo-mark" aria-hidden="true">
                    {todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '◐' : '○'}
                  </span>
                  <span>{todo.content}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {output ? (
            <pre className="notos-ai-tool-output">{output}</pre>
          ) : null}
          {error ? <pre className="notos-ai-tool-error">{error}</pre> : null}
          {!output && !error && !command && todos.length === 0 ? (
            status === 'completed' ? (
              <div className="notos-ai-tool-empty">（无输出）</div>
            ) : (
              <div className="notos-ai-tool-empty">正在执行…</div>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
