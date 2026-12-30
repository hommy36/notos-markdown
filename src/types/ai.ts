/** AI 助手：与 Rust 后端 `ai::protocol` 对齐的类型定义。 */

export type CliKind = 'opencode' | 'claude' | 'codex' | 'kimi' | 'direct';

/** 仅包含 4 个本机 CLI Agent（不含轻量直连 API）。 */
export const CLI_ORDER: readonly CliKind[] = ['opencode', 'claude', 'codex', 'kimi'];

export const CLI_LABEL: Record<CliKind, string> = {
  opencode: 'OpenCode',
  claude: 'Claude Code',
  codex: 'Codex CLI',
  kimi: 'Kimi Code',
  direct: '直连 API',
};

/** 与后端 `CliKind::hue` 对应的标识点颜色。 */
export const CLI_HUE: Record<CliKind, string> = {
  opencode: '#4f6bed',
  claude: '#d08a5b',
  codex: '#3e9c87',
  kimi: '#8e7be8',
  direct: '#6b7280',
};

export function isCliKind(value: unknown): value is CliKind {
  return (
    value === 'opencode' ||
    value === 'claude' ||
    value === 'codex' ||
    value === 'kimi' ||
    value === 'direct'
  );
}

export interface DirectConfig {
  baseUrl: string;
  model: string;
  preset?: string | null;
}

export interface DirectMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DirectTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  models: string[];
}

export interface CliInfo {
  kind: CliKind;
  installed: boolean;
  exe: string | null;
  version: string | null;
}

export interface TokenUsage {
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
}

export type ToolStatus = 'pending' | 'running' | 'completed' | 'error';

export interface ToolPart {
  id: string;
  name: string;
  status: ToolStatus;
  input: unknown;
  output: string;
  error: string | null;
  metadata: unknown;
  created_at: number | null;
  completed_at: number | null;
}

export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | ({ kind: 'tool' } & ToolPart);

export type ChatRole = 'user' | 'assistant';

export interface FileDiff {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
  status: string;
}

export interface Attachment {
  uri: string;
  name: string;
  is_image: boolean;
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  created_at: number;
  completed_at: number | null;
  parts: Part[];
  agent: string | null;
  model: string | null;
  provider: string | null;
  tokens: TokenUsage | null;
  cost: number;
  error: string | null;
  finish: string | null;
  attachments: Attachment[];
  changed_files: FileDiff[];
}

export interface PermissionRequest {
  id: string;
  session_id: string;
  action: string;
  resources: string[];
  message: string | null;
  kind: string | null;
  plan: string | null;
}

export interface FormFieldDef {
  name: string;
  label: string;
  kind: string;
  options: string[];
  multiple: boolean;
  required: boolean;
  description: string;
}

export interface FormRequest {
  id: string;
  session_id: string;
  title: string;
  fields: FormFieldDef[];
}

/** 权限模式选项：后端 `PermissionModeOption` 使用 camelCase；id 为 CLI 原生模式，label 为中文显示名。 */
export interface PermissionModeOption {
  id: string;
  label: string;
  desc: string;
  plan: boolean;
  fullAccess: boolean;
  default: boolean;
}

export type PermissionDecision = 'once' | 'always' | 'reject' | 'revise';

export interface CliModel {
  id: string;
  name: string;
  provider: string;
  model: string | null;
  context_limit: number | null;
  supports_images: boolean;
  supports_thinking: boolean;
  efforts: string[];
  default_effort: string | null;
  description: string | null;
  is_default: boolean;
}

export interface CliModelCatalog {
  cli: string;
  models: CliModel[];
  default_model: string | null;
  default_effort: string | null;
  provider_name: string | null;
  source: string;
  error: string | null;
}

export interface OpencodeState {
  ready: boolean;
  port: number;
  version: string | null;
  error: string | null;
  exe: string | null;
}

export interface AiTurnRequest {
  turnId: string;
  cli: CliKind;
  sessionId?: string | null;
  cwd: string;
  prompt: string;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  kind?: 'chat' | 'rewrite';
  directConfig?: DirectConfig | null;
  directMessages?: DirectMessage[] | null;
}

export type TurnOutcome = 'succeeded' | 'failed' | 'interrupted';

/** `notos://ai-event` 推送的事件（`kind` 为 snake_case 标签，字段为 snake_case）。 */
export type AiEvent =
  | { kind: 'turn_started'; turn_id: string; cli: CliKind }
  | { kind: 'session_bound'; turn_id: string; cli: CliKind; session_id: string }
  | { kind: 'messages'; turn_id: string; cli: CliKind; messages: ChatMessage[] }
  | {
      kind: 'step_started';
      turn_id: string;
      cli: CliKind;
      message_id: string;
      agent: string | null;
      model: string | null;
    }
  | {
      kind: 'delta';
      turn_id: string;
      cli: CliKind;
      message_id: string;
      reasoning: boolean;
      delta: string;
    }
  | {
      kind: 'step_usage';
      turn_id: string;
      cli: CliKind;
      message_id: string;
      tokens: TokenUsage;
      cost: number;
      model: string | null;
    }
  | {
      kind: 'turn_ended';
      turn_id: string;
      cli: CliKind;
      outcome: TurnOutcome;
      error: string | null;
    }
  | { kind: 'permissions'; turn_id: string; cli: CliKind; requests: PermissionRequest[] }
  | { kind: 'forms'; turn_id: string; cli: CliKind; forms: FormRequest[] }
  | {
      kind: 'server';
      turn_id: string;
      cli: CliKind;
      ready: boolean;
      error: string | null;
      version: string | null;
    }
  | { kind: 'error'; turn_id: string | null; cli: CliKind | null; message: string };

/** 面板内持久化的会话线程。 */
export interface AiThread {
  id: string;
  title: string;
  cli: CliKind;
  /** 后端会话/恢复 ID；尚未绑定首个回复时为 null。 */
  sessionId: string | null;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export const OPENCODE_SERVER_TURN_ID = '__opencode_server__';

/** 各 CLI 的静态兜底权限表（后端 `ai_permission_options` 返回前的占位，和后端保持一致）。 */
export const FALLBACK_PERMISSION_OPTIONS: Record<CliKind, PermissionModeOption[]> = {
  opencode: [
    { id: 'build', label: '构建', desc: '完整的读写与命令执行能力', plan: false, fullAccess: false, default: true },
    { id: 'plan', label: '只读规划', desc: '只读分析并给出实施计划', plan: true, fullAccess: false, default: false },
  ],
  claude: [
    { id: 'manual', label: '手动审批', desc: '每次执行工具前都询问', plan: false, fullAccess: false, default: false },
    { id: 'acceptEdits', label: '自动编辑', desc: '自动接受文件编辑，其余操作询问', plan: false, fullAccess: false, default: true },
    { id: 'plan', label: '只读规划', desc: '只读探索并先给出计划，确认后执行', plan: true, fullAccess: false, default: false },
    { id: 'auto', label: '自动判断', desc: '由自动模式判断风险，危险操作仍询问', plan: false, fullAccess: false, default: false },
    { id: 'bypassPermissions', label: '全权修改', desc: '不询问直接修改文件与执行命令（跳过权限）', plan: false, fullAccess: true, default: false },
    { id: 'dontAsk', label: '不询问', desc: '仅执行已允许规则，其余自动拒绝', plan: false, fullAccess: false, default: false },
  ],
  codex: [
    { id: 'read-only', label: '只读沙箱', desc: '仅允许读取，禁止修改文件', plan: false, fullAccess: false, default: false },
    { id: 'workspace-write', label: '工作区可写', desc: '可在工作区内写入，越界操作需审批', plan: false, fullAccess: false, default: true },
    { id: 'plan', label: '只读规划', desc: '只读探索并先给出计划，确认后执行', plan: true, fullAccess: false, default: false },
    { id: 'danger-full-access', label: '全权修改', desc: '不受沙箱限制直接修改文件与执行命令（跳过权限）', plan: false, fullAccess: true, default: false },
  ],
  kimi: [
    { id: 'default', label: '手动审批', desc: '工具调用前逐一审批', plan: false, fullAccess: false, default: false },
    { id: 'auto', label: '自动审批', desc: '自动批准工具调用，不逐条询问', plan: false, fullAccess: false, default: true },
    { id: 'plan', label: '只读规划', desc: '只读探索并先给出计划，确认后执行', plan: true, fullAccess: false, default: false },
    { id: 'yolo', label: '全权修改', desc: '全部操作直接执行，不再询问（跳过权限）', plan: false, fullAccess: true, default: false },
  ],
  direct: [
    { id: 'plan', label: '纯对话', desc: '轻量直连仅进行文本生成，不读写本机文件', plan: true, fullAccess: false, default: true },
  ],
};
