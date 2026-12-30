import { create } from 'zustand';
import { ipc } from '../services/ipc';
import {
  buildChatPrompt,
  flushActiveDocForAi,
  isUnderRoot,
  recheckDocsUnder,
  resolveAgentCwd,
  resolveMentionBlock,
  type AiMention,
} from '../services/aiContext';
import { useSettingsStore } from './settingsStore';
import { useWorkspaceStore } from './workspaceStore';
import { notify } from './toastStore';
import {
  CLI_LABEL,
  CLI_ORDER,
  FALLBACK_PERMISSION_OPTIONS,
  OPENCODE_SERVER_TURN_ID,
  isCliKind,
  type AiEvent,
  type AiThread,
  type ChatMessage,
  type CliInfo,
  type CliKind,
  type CliModelCatalog,
  type FormRequest,
  type OpencodeState,
  type Part,
  type PermissionDecision,
  type PermissionModeOption,
  type PermissionRequest,
  type TokenUsage,
} from '../types/ai';

export interface ThreadRuntime {
  turnId: string | null;
  status: 'idle' | 'running' | 'error';
  error: string | null;
  permissions: PermissionRequest[];
  forms: FormRequest[];
  /** CLI 每轮消息快照之前的会话前缀长度（合并历史用）。 */
  historyBase: number;
  /** 计划批准后待自动发送的续跑提示（Codex / Kimi）。 */
  pendingFollowup: string | null;
  usage: { tokens: TokenUsage; cost: number };
}

export function emptyTokens(): TokenUsage {
  return { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 };
}

export function emptyRuntime(): ThreadRuntime {
  return {
    turnId: null,
    status: 'idle',
    error: null,
    permissions: [],
    forms: [],
    historyBase: 0,
    pendingFollowup: null,
    usage: { tokens: emptyTokens(), cost: 0 },
  };
}

export const IDLE_RUNTIME: ThreadRuntime = emptyRuntime();

interface AiState {
  initialized: boolean;
  clis: CliInfo[];
  permissionOptions: Partial<Record<CliKind, PermissionModeOption[]>>;
  catalogs: Partial<Record<CliKind, CliModelCatalog>>;
  catalogLoading: Partial<Record<CliKind, boolean>>;
  opencodeState: OpencodeState | null;
  threads: AiThread[];
  activeThreadId: string | null;
  runtimes: Record<string, ThreadRuntime>;

  init(): Promise<void>;
  refreshClis(): Promise<void>;
  loadCatalog(cli: CliKind, force?: boolean): Promise<void>;
  setCli(cli: CliKind): void;
  newThread(cli?: CliKind): void;
  selectThread(id: string): void;
  deleteThread(id: string): void;
  sendMessage(text: string, mentions?: AiMention[]): Promise<boolean>;
  cancelActiveTurn(): void;
  replyPermission(requestId: string, decision: PermissionDecision): Promise<void>;
  replyForm(formId: string, answer: Record<string, unknown> | null): Promise<void>;
  clearError(): void;
  handleEvent(ev: AiEvent): void;
}

let seq = 0;
function newId(prefix: string): string {
  return prefix + '_' + Date.now().toString(36) + '_' + (seq++).toString(36);
}

const turnToThread = new Map<string, string>();
const turnCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();

function errText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function truncateText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

export function permissionOptionsFor(
  map: Partial<Record<CliKind, PermissionModeOption[]>>,
  cli: CliKind,
): PermissionModeOption[] {
  return map[cli] ?? FALLBACK_PERMISSION_OPTIONS[cli];
}

/** 把存储的模式 id（或缺失值）规范成该 CLI 的合法选项 id。 */
export function resolvePermissionModeId(
  cli: CliKind,
  map: Partial<Record<CliKind, PermissionModeOption[]>>,
  stored: string | null | undefined,
): string {
  const options = permissionOptionsFor(map, cli);
  const value = stored?.trim() ?? '';
  if (value) {
    const hit = options.find((o) => o.id === value);
    if (hit) return hit.id;
    if (cli === 'claude' && value === 'default') {
      const alias = options.find((o) => o.id === 'manual');
      if (alias) return alias.id;
    }
  }
  return options.find((o) => o.default)?.id ?? options[0]?.id ?? '';
}

/** 当前 CLI 的权限模式（存储值优先，缺省为各 CLI 的可写默认模式）。 */
export function currentPermissionMode(cli: CliKind, stored: string | null | undefined): string {
  return resolvePermissionModeId(cli, useAiStore.getState().permissionOptions, stored);
}

/** 默认 Agent：用户显式选择优先；否则优先 OpenCode，其次首个已安装的 CLI。 */
export function resolveEffectiveCliPreference(
  preferred: CliKind | null,
  clis: CliInfo[],
): CliKind {
  if (preferred && isCliKind(preferred)) return preferred;
  const installed = new Set(clis.filter((c) => c.installed).map((c) => c.kind));
  if (installed.size === 0) return 'opencode';
  if (installed.has('opencode')) return 'opencode';
  for (const cli of CLI_ORDER) {
    if (installed.has(cli)) return cli;
  }
  return 'opencode';
}

const FALLBACK_EFFORTS: Partial<Record<CliKind, string[]>> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh'],
  kimi: ['off', 'low', 'high', 'max'],
};

const EFFORT_LABELS: Record<string, string> = {
  none: '无',
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

export function formatEffortLabel(effort: string): string {
  const key = effort.trim().toLowerCase();
  return EFFORT_LABELS[key] ?? effort;
}

export interface EffortInfo {
  efforts: string[];
  defaultEffort: string | null;
}

/** 计算当前模型可用的思考强度档位（与后端 CliModelCatalog::efforts_for 对齐并带 CLI 兜底）。 */
export function resolveEffortInfo(
  cli: CliKind,
  catalog: CliModelCatalog | null | undefined,
  selectedModelId: string,
): EffortInfo {
  const models = catalog?.models ?? [];
  const trimmed = selectedModelId.trim();
  const explicit = trimmed ? models.find((m) => m.id === trimmed) ?? null : null;
  if (explicit) {
    const efforts =
      explicit.efforts.length > 0
        ? explicit.efforts
        : explicit.supports_thinking
          ? (FALLBACK_EFFORTS[cli] ?? [])
          : [];
    return {
      efforts,
      defaultEffort: explicit.default_effort ?? catalog?.default_effort ?? null,
    };
  }
  const effectiveDefault =
    (catalog?.default_model ? models.find((m) => m.id === catalog.default_model) : undefined) ??
    models.find((m) => m.is_default) ??
    null;
  if (effectiveDefault && effectiveDefault.efforts.length > 0) {
    return {
      efforts: effectiveDefault.efforts,
      defaultEffort: effectiveDefault.default_effort ?? catalog?.default_effort ?? null,
    };
  }
  const union: string[] = [];
  for (const m of models) {
    for (const e of m.efforts) {
      if (e && !union.includes(e)) union.push(e);
    }
  }
  if (union.length > 0) {
    return {
      efforts: union,
      defaultEffort: effectiveDefault?.default_effort ?? catalog?.default_effort ?? null,
    };
  }
  return {
    efforts: FALLBACK_EFFORTS[cli] ? [...FALLBACK_EFFORTS[cli]!] : [],
    defaultEffort: effectiveDefault?.default_effort ?? catalog?.default_effort ?? null,
  };
}

function threadTitleFrom(text: string): string {
  const line = text.trim().split(/\r?\n/)[0]?.trim() ?? '';
  const cleaned = line.replace(/^#+\s*/, '');
  return cleaned ? truncateText(cleaned, 24) : '新会话';
}

function makeAssistantMessage(id: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    created_at: Date.now(),
    completed_at: null,
    parts: [],
    agent: null,
    model: null,
    provider: null,
    tokens: null,
    cost: 0,
    error: null,
    finish: null,
    attachments: [],
    changed_files: [],
  };
}

function makeUserMessage(id: string, text: string): ChatMessage {
  return {
    id,
    role: 'user',
    created_at: Date.now(),
    completed_at: null,
    parts: [{ kind: 'text', text }],
    agent: null,
    model: null,
    provider: null,
    tokens: null,
    cost: 0,
    error: null,
    finish: null,
    attachments: [],
    changed_files: [],
  };
}

function makeThread(cli: CliKind, cwd: string): AiThread {
  const now = Date.now();
  return {
    id: newId('th'),
    title: '新会话',
    cli,
    sessionId: null,
    cwd,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function isPartLike(raw: unknown): raw is Part {
  if (!raw || typeof raw !== 'object') return false;
  const p = raw as { kind?: unknown; text?: unknown; id?: unknown; name?: unknown };
  if (p.kind === 'text' || p.kind === 'reasoning') return typeof p.text === 'string';
  if (p.kind === 'tool') return typeof p.id === 'string' && typeof p.name === 'string';
  return false;
}

function sanitizeMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<ChatMessage>;
  if (typeof r.id !== 'string' || (r.role !== 'user' && r.role !== 'assistant')) return null;
  return {
    id: r.id,
    role: r.role,
    created_at: typeof r.created_at === 'number' ? r.created_at : 0,
    completed_at: typeof r.completed_at === 'number' ? r.completed_at : null,
    parts: Array.isArray(r.parts) ? r.parts.filter(isPartLike) : [],
    agent: typeof r.agent === 'string' ? r.agent : null,
    model: typeof r.model === 'string' ? r.model : null,
    provider: typeof r.provider === 'string' ? r.provider : null,
    tokens: r.tokens && typeof r.tokens === 'object' ? r.tokens : null,
    cost: typeof r.cost === 'number' ? r.cost : 0,
    error: typeof r.error === 'string' ? r.error : null,
    finish: typeof r.finish === 'string' ? r.finish : null,
    attachments: Array.isArray(r.attachments) ? r.attachments : [],
    changed_files: Array.isArray(r.changed_files) ? r.changed_files : [],
  };
}

function sanitizeLoadedThread(raw: unknown): AiThread | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<AiThread>;
  if (typeof r.id !== 'string' || !r.id || !isCliKind(r.cli)) return null;
  const now = Date.now();
  const messages = Array.isArray(r.messages)
    ? r.messages.map(sanitizeMessage).filter((m): m is ChatMessage => m !== null)
    : [];
  return {
    id: r.id,
    title: typeof r.title === 'string' && r.title.trim() ? r.title : '新会话',
    cli: r.cli,
    sessionId: typeof r.sessionId === 'string' && r.sessionId.trim() ? r.sessionId : null,
    cwd: typeof r.cwd === 'string' ? r.cwd : '',
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now,
    messages,
  };
}

function addTokens(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + (b.input ?? 0),
    output: a.output + (b.output ?? 0),
    reasoning: a.reasoning + (b.reasoning ?? 0),
    cache_read: a.cache_read + (b.cache_read ?? 0),
    cache_write: a.cache_write + (b.cache_write ?? 0),
  };
}

/* ---------- 会话持久化（去抖写入 {app_local_data_dir}/ai/threads.json） ---------- */

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistNotified = false;

function serializeThreads(threads: AiThread[]): unknown[] {
  return threads.map((t) => ({
    id: t.id,
    title: t.title,
    cli: t.cli,
    sessionId: t.sessionId,
    cwd: t.cwd,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    messages: t.messages,
  }));
}

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistAiThreads();
  }, 600);
}

export async function persistAiThreads(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const threads = useAiStore.getState().threads;
  try {
    await ipc.aiSaveThreads(serializeThreads(threads));
    persistNotified = false;
  } catch (error) {
    if (!persistNotified) {
      persistNotified = true;
      notify('AI 会话记录保存失败：' + errText(error), 'error');
    }
  }
}

/* ---------- 状态辅助 ---------- */

function patchThread(threadId: string, updater: (thread: AiThread) => AiThread): void {
  useAiStore.setState((s) => ({
    threads: s.threads.map((t) => (t.id === threadId ? updater(t) : t)),
  }));
}

function patchRuntime(
  threadId: string,
  updater: (runtime: ThreadRuntime) => ThreadRuntime,
): void {
  useAiStore.setState((s) => {
    const current = s.runtimes[threadId] ?? emptyRuntime();
    return { runtimes: { ...s.runtimes, [threadId]: updater(current) } };
  });
}

function pruneThreads(threads: AiThread[], keepId: string | null): AiThread[] {
  const list = [...threads];
  while (list.length > 30) {
    let oldestIndex = -1;
    let oldest = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].id === keepId) continue;
      if (list[i].updatedAt < oldest) {
        oldest = list[i].updatedAt;
        oldestIndex = i;
      }
    }
    if (oldestIndex < 0) break;
    list.splice(oldestIndex, 1);
  }
  return list;
}

async function dispatchPromptToThread(
  threadId: string,
  rawText: string,
  mentions: AiMention[] = [],
): Promise<boolean> {
  const raw = rawText.trim();
  if (!raw) return false;
  const state = useAiStore.getState();
  const thread = state.threads.find((t) => t.id === threadId);
  if (!thread) return false;
  const runtime = state.runtimes[threadId] ?? emptyRuntime();
  if (runtime.turnId) {
    notify('AI 正在执行中，请先停止当前请求', 'info');
    return false;
  }
  const cli = thread.cli;
  const isDirect = cli === 'direct';
  const settings = useSettingsStore.getState();
  if (isDirect) {
    if (!settings.aiDirectEnabled || !settings.aiDirectBaseUrl.trim() || !settings.aiDirectModel.trim()) {
      notify('请先在设置 → AI 助手中启用并配置直连 Base URL 与模型名', 'error');
      return false;
    }
  } else {
    const info = state.clis.find((c) => c.kind === cli);
    if (state.clis.length > 0 && info && !info.installed) {
      notify('未检测到 ' + CLI_LABEL[cli] + '，请在设置页检查本机 CLI 安装', 'error');
      return false;
    }
  }
  const workspaceRoot = useWorkspaceStore.getState().root;
  let cwd = thread.cwd.trim();
  let sessionId = thread.sessionId;
  if (workspaceRoot) {
    if (!cwd || !isUnderRoot(cwd, workspaceRoot)) {
      // 切换工作区后旧会话目录已不在当前允许根内，更新到新工作区并开启新 CLI 会话。
      if (cwd) sessionId = null;
      cwd = workspaceRoot;
    }
  } else if (!cwd) {
    cwd = resolveAgentCwd() ?? '';
  }
  if (!cwd && !isDirect) {
    notify('请先打开文件夹或保存当前文档，以确定 AI 的工作目录', 'error');
    return false;
  }

  if (!isDirect) await flushActiveDocForAi();

  const mentionBlocks: string[] = [];
  if (mentions.length > 0) {
    const resolved = await Promise.all(
      mentions.map((mention) => resolveMentionBlock(mention, workspaceRoot)),
    );
    for (const block of resolved) {
      if (block) mentionBlocks.push(block);
    }
  }
  const { prompt } = buildChatPrompt(raw, {
    includeDoc: settings.aiIncludeDoc,
    includeSelection: settings.aiIncludeSelection,
    mentionBlocks,
  });
  const permissionMode = resolvePermissionModeId(cli, state.permissionOptions, settings.aiPermission[cli]);
  const model = isDirect ? settings.aiDirectModel.trim() : settings.aiModel[cli]?.trim() || undefined;
  const effort = isDirect ? undefined : settings.aiEffort[cli]?.trim() || undefined;

  const directMessages = isDirect
    ? [
        ...thread.messages
          .slice(-16)
          .map((m) => ({
            role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            content: m.parts
              .filter((p): p is { kind: 'text'; text: string } => p.kind === 'text')
              .map((p) => p.text)
              .join('\n')
              .trim(),
          }))
          .filter((m) => m.content.length > 0),
        { role: 'user' as const, content: prompt },
      ]
    : null;

  const turnId = newId('turn');
  const localId = 'local_' + turnId;
  const localMessage = makeUserMessage(localId, prompt);
  const base = thread.messages.length;
  const now = Date.now();

  // 清理同一线程残留的旧 turn 映射与定时器，防止上一轮迟到事件污染本轮消息顺序
  for (const [oldTurnId, mappedThreadId] of Array.from(turnToThread.entries())) {
    if (mappedThreadId === threadId) {
      turnToThread.delete(oldTurnId);
      const timer = turnCleanupTimers.get(oldTurnId);
      if (timer) {
        clearTimeout(timer);
        turnCleanupTimers.delete(oldTurnId);
      }
    }
  }

  useAiStore.setState((s) => ({
    threads: s.threads.map((t) =>
      t.id === threadId
        ? {
            ...t,
            cwd,
            sessionId,
            title: t.title === '新会话' || !t.title ? threadTitleFrom(raw) : t.title,
            updatedAt: now,
            messages: [...t.messages, localMessage],
          }
        : t,
    ),
    runtimes: {
      ...s.runtimes,
      [threadId]: {
        ...emptyRuntime(),
        turnId,
        status: 'running',
        historyBase: base,
      },
    },
  }));

  const previousTimer = turnCleanupTimers.get(turnId);
  if (previousTimer) clearTimeout(previousTimer);
  turnToThread.set(turnId, threadId);
  schedulePersist();

  try {
    await ipc.aiStartTurn({
      turnId,
      cli,
      sessionId,
      cwd,
      prompt,
      model: model ?? null,
      effort: effort ?? null,
      permissionMode,
      kind: 'chat',
      directConfig: isDirect
        ? {
            baseUrl: settings.aiDirectBaseUrl.trim(),
            model: settings.aiDirectModel.trim(),
            preset: settings.aiDirectPreset,
          }
        : null,
      directMessages,
    });
    return true;
  } catch (error) {
    const message = errText(error);
    turnToThread.delete(turnId);
    useAiStore.setState((s) => ({
      threads: s.threads.map((t) =>
        t.id === threadId
          ? { ...t, messages: t.messages.filter((m) => m.id !== localId) }
          : t,
      ),
      runtimes: {
        ...s.runtimes,
        [threadId]: {
          ...(s.runtimes[threadId] ?? emptyRuntime()),
          turnId: null,
          status: 'error',
          error: message,
        },
      },
    }));
    notify('AI 发送失败：' + message, 'error');
    return false;
  }
}

let initPromise: Promise<void> | null = null;

export const useAiStore = create<AiState>()((set, get) => ({
  initialized: false,
  clis: [],
  permissionOptions: {},
  catalogs: {},
  catalogLoading: {},
  opencodeState: null,
  threads: [],
  activeThreadId: null,
  runtimes: {},

  init() {
    if (get().initialized) return Promise.resolve();
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const [clisRes, optsRes, threadsRes, ocRes] = await Promise.allSettled([
        ipc.aiDetectClis(),
        ipc.aiPermissionOptions(),
        ipc.aiLoadThreads(),
        ipc.aiOpencodeState(),
      ]);
      const clis =
        clisRes.status === 'fulfilled' && Array.isArray(clisRes.value) ? clisRes.value : [];
      const permissionOptions: Partial<Record<CliKind, PermissionModeOption[]>> = {};
      if (optsRes.status === 'fulfilled' && optsRes.value && typeof optsRes.value === 'object') {
        const rawMap = optsRes.value as Record<string, unknown>;
        for (const cli of CLI_ORDER) {
          const list = rawMap[cli];
          if (Array.isArray(list) && list.length > 0) {
            permissionOptions[cli] = list as PermissionModeOption[];
          }
        }
      }
      const rawThreads =
        threadsRes.status === 'fulfilled' && Array.isArray(threadsRes.value) ? threadsRes.value : [];
      const threads = rawThreads
        .map(sanitizeLoadedThread)
        .filter((t): t is AiThread => t !== null);
      const opencodeState =
        ocRes.status === 'fulfilled' && ocRes.value && typeof ocRes.value === 'object'
          ? (ocRes.value as OpencodeState)
          : null;
      const settings = useSettingsStore.getState();
      let activeId: string | null = null;
      if (settings.aiLastThreadId && threads.some((t) => t.id === settings.aiLastThreadId)) {
        activeId = settings.aiLastThreadId;
      } else if (threads.length > 0) {
        activeId = [...threads].sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
      }
      const runtimes: Record<string, ThreadRuntime> = {};
      for (const t of threads) runtimes[t.id] = emptyRuntime();
      let created = false;
      if (!activeId) {
        const cli = resolveEffectiveCliPreference(settings.aiCli, clis);
        const thread = makeThread(cli, resolveAgentCwd() ?? '');
        threads.push(thread);
        runtimes[thread.id] = emptyRuntime();
        activeId = thread.id;
        created = true;
        useSettingsStore.getState().set('aiLastThreadId', thread.id);
      }
      set({
        initialized: true,
        clis,
        permissionOptions,
        opencodeState,
        threads,
        activeThreadId: activeId,
        runtimes,
      });
      const active = threads.find((t) => t.id === activeId);
      if (active) void get().loadCatalog(active.cli);
      if (created) schedulePersist();
    })().catch((error) => {
      initPromise = null;
      notify('AI 初始化失败：' + errText(error), 'error');
    });
    return initPromise;
  },

  async refreshClis() {
    try {
      const clis = await ipc.aiDetectClis();
      if (Array.isArray(clis)) set({ clis });
    } catch (error) {
      notify('检测本机 CLI 失败：' + errText(error), 'error');
    }
  },

  async loadCatalog(cli, force = false) {
    const state = get();
    if (state.catalogLoading[cli]) return;
    const cached = state.catalogs[cli];
    if (!force && cached && !cached.error) return;
    set((s) => ({ catalogLoading: { ...s.catalogLoading, [cli]: true } }));
    const active = get().threads.find((t) => t.id === get().activeThreadId);
    const dir = (active?.cli === cli ? active.cwd : '') || resolveAgentCwd() || null;
    try {
      const catalog = await ipc.aiListModels(cli, dir);
      if (catalog && typeof catalog === 'object') {
        set((s) => ({
          catalogs: {
            ...s.catalogs,
            [cli]: { ...catalog, models: Array.isArray(catalog.models) ? catalog.models : [] },
          },
        }));
      }
    } catch (error) {
      set((s) => ({
        catalogs: {
          ...s.catalogs,
          [cli]: {
            cli,
            models: [],
            default_model: null,
            default_effort: null,
            provider_name: null,
            source: '',
            error: errText(error),
          },
        },
      }));
    } finally {
      set((s) => ({ catalogLoading: { ...s.catalogLoading, [cli]: false } }));
    }
  },

  setCli(cli) {
    if (!isCliKind(cli)) return;
    useSettingsStore.getState().set('aiCli', cli);
    const state = get();
    const active = state.threads.find((t) => t.id === state.activeThreadId);
    if (active && active.cli !== cli) {
      const runtime = state.runtimes[active.id];
      const idle = (!runtime || runtime.turnId === null) && active.messages.length === 0 && !active.sessionId;
      if (idle) {
        patchThread(active.id, (t) => ({ ...t, cli, updatedAt: Date.now() }));
        schedulePersist();
      } else {
        get().newThread(cli);
      }
    }
    void get().loadCatalog(cli);
  },

  newThread(cli) {
    const state = get();
    const current = state.threads.find((t) => t.id === state.activeThreadId);
    const chosen =
      cli ??
      current?.cli ??
      resolveEffectiveCliPreference(useSettingsStore.getState().aiCli, state.clis);
    const cwd = resolveAgentCwd() ?? current?.cwd ?? '';
    const thread = makeThread(chosen, cwd);
    let threads = [thread, ...state.threads];
    threads = pruneThreads(threads, thread.id);
    const kept = new Set(threads.map((t) => t.id));
    const runtimes: Record<string, ThreadRuntime> = {};
    for (const [id, rt] of Object.entries(state.runtimes)) {
      if (kept.has(id)) runtimes[id] = rt;
    }
    runtimes[thread.id] = emptyRuntime();
    set({ threads, activeThreadId: thread.id, runtimes });
    useSettingsStore.getState().set('aiLastThreadId', thread.id);
    schedulePersist();
    void get().loadCatalog(chosen);
  },

  selectThread(id) {
    const state = get();
    const thread = state.threads.find((t) => t.id === id);
    if (!thread) return;
    set((s) => ({
      activeThreadId: id,
      runtimes: s.runtimes[id] ? s.runtimes : { ...s.runtimes, [id]: emptyRuntime() },
    }));
    useSettingsStore.getState().set('aiLastThreadId', id);
    void get().loadCatalog(thread.cli);
  },

  deleteThread(id) {
    const state = get();
    const runtime = state.runtimes[id];
    if (runtime?.turnId) void ipc.aiCancelTurn(runtime.turnId).catch(() => undefined);
    let threads = state.threads.filter((t) => t.id !== id);
    const runtimes = { ...state.runtimes };
    delete runtimes[id];
    let activeThreadId = state.activeThreadId;
    if (activeThreadId === id || !threads.some((t) => t.id === activeThreadId)) {
      const next = [...threads].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (next) {
        activeThreadId = next.id;
        runtimes[next.id] = runtimes[next.id] ?? emptyRuntime();
      } else {
        const cli = resolveEffectiveCliPreference(useSettingsStore.getState().aiCli, state.clis);
        const fresh = makeThread(cli, resolveAgentCwd() ?? '');
        threads = [fresh];
        runtimes[fresh.id] = emptyRuntime();
        activeThreadId = fresh.id;
        void get().loadCatalog(cli);
      }
    }
    set({ threads, runtimes, activeThreadId });
    useSettingsStore.getState().set('aiLastThreadId', activeThreadId);
    schedulePersist();
  },

  sendMessage(text, mentions) {
    const raw = text.trim();
    if (!raw) return Promise.resolve(false);
    let state = get();
    let thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (!thread) {
      get().newThread();
      state = get();
      thread = state.threads.find((t) => t.id === state.activeThreadId);
    }
    if (!thread) return Promise.resolve(false);
    return dispatchPromptToThread(thread.id, raw, mentions);
  },

  cancelActiveTurn() {
    const state = get();
    const threadId = state.activeThreadId;
    if (!threadId) return;
    const runtime = state.runtimes[threadId];
    const turnId = runtime?.turnId;
    if (!turnId) return;
    void ipc
      .aiCancelTurn(turnId)
      .then((ok) => {
        if (!ok) {
          patchRuntime(threadId, (r) =>
            r.turnId === turnId ? { ...r, turnId: null, status: 'idle' } : r,
          );
        }
      })
      .catch((error) => notify('中止请求失败：' + errText(error), 'error'));
  },

  async replyPermission(requestId, decision) {
    const state = get();
    const thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (!thread) return;
    const runtime = state.runtimes[thread.id] ?? emptyRuntime();
    const turnId = runtime.turnId;
    if (!turnId) {
      notify('当前没有等待应答的回合', 'info');
      return;
    }
    const req = runtime.permissions.find((p) => p.id === requestId);
    patchRuntime(thread.id, (r) => ({
      ...r,
      permissions: r.permissions.filter((p) => p.id !== requestId),
    }));

    if (req?.kind === 'plan' && decision === 'once') {
      const cli = thread.cli;
      const options = permissionOptionsFor(state.permissionOptions, cli);
      const normal = options.find((o) => o.default)?.id ?? resolvePermissionModeId(cli, state.permissionOptions, null);
      const settings = useSettingsStore.getState();
      const current = resolvePermissionModeId(cli, state.permissionOptions, settings.aiPermission[cli]);
      const currentOption = options.find((o) => o.id === current);
      const isPlan = currentOption?.plan ?? current === 'plan';
      if (isPlan && normal && normal !== current) {
        settings.set('aiPermission', { ...settings.aiPermission, [cli]: normal });
      }
      if (cli === 'codex' || cli === 'kimi') {
        patchRuntime(thread.id, (r) => ({
          ...r,
          pendingFollowup: '计划已批准，请按上述计划开始执行。',
        }));
      }
    }

    try {
      await ipc.aiReplyPermission(turnId, requestId, decision);
    } catch (error) {
      notify('权限应答失败：' + errText(error), 'error');
      if (req) {
        patchRuntime(thread.id, (r) => ({
          ...r,
          permissions: r.permissions.some((p) => p.id === req.id)
            ? r.permissions
            : [req, ...r.permissions],
        }));
      }
    }
  },

  async replyForm(formId, answer) {
    const state = get();
    const thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (!thread) return;
    const runtime = state.runtimes[thread.id] ?? emptyRuntime();
    const turnId = runtime.turnId;
    if (!turnId) {
      notify('当前没有等待应答的回合', 'info');
      return;
    }
    const form = runtime.forms.find((f) => f.id === formId);
    patchRuntime(thread.id, (r) => ({
      ...r,
      forms: r.forms.filter((f) => f.id !== formId),
    }));
    try {
      await ipc.aiReplyForm(turnId, formId, answer);
    } catch (error) {
      notify('提交回答失败：' + errText(error), 'error');
      if (form) {
        patchRuntime(thread.id, (r) => ({
          ...r,
          forms: r.forms.some((f) => f.id === form.id) ? r.forms : [...r.forms, form],
        }));
      }
    }
  },

  clearError() {
    const state = get();
    const threadId = state.activeThreadId;
    if (!threadId) return;
    const runtime = state.runtimes[threadId];
    if (!runtime) return;
    patchRuntime(threadId, (r) => ({
      ...r,
      error: null,
      status: r.status === 'error' ? 'idle' : r.status,
    }));
  },

  handleEvent(ev) {
    if (ev.kind === 'server') {
      set((s) => {
        const prev: OpencodeState = s.opencodeState ?? {
          ready: false,
          port: 0,
          version: null,
          error: null,
          exe: null,
        };
        return {
          opencodeState: {
            ...prev,
            ready: ev.ready,
            error: ev.error,
            version: ev.version ?? prev.version,
          },
        };
      });
      if (ev.ready) {
        void ipc
          .aiOpencodeState()
          .then((st) => {
            if (st && typeof st === 'object') {
              set((s) => ({ opencodeState: { ...(s.opencodeState ?? st), ...st } }));
            }
          })
          .catch(() => undefined);
        const active = get().threads.find((t) => t.id === get().activeThreadId);
        if (active?.cli === 'opencode') void get().loadCatalog('opencode', true);
      } else if (ev.error) {
        notify('OpenCode 服务不可用：' + ev.error, 'error');
      }
      return;
    }

    if (ev.kind === 'error') {
      if (ev.turn_id && ev.turn_id !== OPENCODE_SERVER_TURN_ID) {
        const threadId = turnToThread.get(ev.turn_id);
        if (threadId) {
          patchRuntime(threadId, (r) => ({ ...r, error: ev.message }));
        }
        return;
      }
      notify('AI 出错：' + ev.message, 'error');
      if (ev.cli === 'opencode') {
        set((s) =>
          s.opencodeState ? { opencodeState: { ...s.opencodeState, error: ev.message } } : s,
        );
      }
      return;
    }

    if (ev.kind === 'step_usage') {
      const threadId = turnToThread.get(ev.turn_id);
      if (!threadId) return;
      patchRuntime(threadId, (r) => ({
        ...r,
        usage: {
          tokens: addTokens(r.usage.tokens, ev.tokens),
          cost: r.usage.cost + (typeof ev.cost === 'number' ? ev.cost : 0),
        },
      }));
      return;
    }

    if (!('turn_id' in ev) || !ev.turn_id) return;
    const threadId = turnToThread.get(ev.turn_id);
    if (!threadId) return;
    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const runtime = state.runtimes[threadId] ?? emptyRuntime();
    // 忽略已经被新回合取代的旧回合迟到事件，防止错用新一轮的 historyBase 覆盖消息顺序
    if (runtime.turnId && ev.turn_id !== runtime.turnId) return;

    switch (ev.kind) {
      case 'turn_started': {
        patchRuntime(threadId, (r) =>
          r.turnId === ev.turn_id ? { ...r, status: 'running' } : r,
        );
        return;
      }
      case 'session_bound': {
        patchThread(threadId, (t) =>
          t.sessionId === ev.session_id
            ? t
            : { ...t, sessionId: ev.session_id, updatedAt: Date.now() },
        );
        schedulePersist();
        return;
      }
      case 'messages': {
        const incoming = Array.isArray(ev.messages) ? ev.messages : [];
        if (thread.cli === 'opencode') {
          if (incoming.length === 0) return;
          patchThread(threadId, (t) => ({ ...t, messages: incoming, updatedAt: Date.now() }));
        } else {
          const base = Math.max(0, Math.min(runtime.historyBase, thread.messages.length));
          const prefix = thread.messages.slice(0, base);
          patchThread(threadId, (t) => ({
            ...t,
            messages: [...prefix, ...incoming],
            updatedAt: Date.now(),
          }));
        }
        schedulePersist();
        return;
      }
      case 'step_started': {
        return;
      }
      case 'delta': {
        if (!ev.delta) return;
        const messageId = ev.message_id;
        const reasoning = ev.reasoning;
        const piece = ev.delta;
        patchThread(threadId, (t) => {
          const messages = [...t.messages];
          let index = messages.findIndex((m) => m.id === messageId);
          if (index < 0) {
            messages.push(makeAssistantMessage(messageId));
            index = messages.length - 1;
          }
          const source = messages[index];
          const parts = [...source.parts];
          if (reasoning) {
            const pIndex = parts.findIndex((p) => p.kind === 'reasoning');
            if (pIndex >= 0) {
              const prev = parts[pIndex] as { kind: 'reasoning'; text: string };
              parts[pIndex] = { kind: 'reasoning', text: prev.text + piece };
            } else {
              parts.push({ kind: 'reasoning', text: piece });
            }
          } else {
            let pIndex = -1;
            for (let i = parts.length - 1; i >= 0; i -= 1) {
              if (parts[i].kind === 'text') {
                pIndex = i;
                break;
              }
            }
            if (pIndex >= 0) {
              const prev = parts[pIndex] as { kind: 'text'; text: string };
              parts[pIndex] = { kind: 'text', text: prev.text + piece };
            } else {
              parts.push({ kind: 'text', text: piece });
            }
          }
          messages[index] = { ...source, parts, completed_at: null };
          return { ...t, messages, updatedAt: Date.now() };
        });
        schedulePersist();
        return;
      }
      case 'turn_ended': {
        const failed = ev.outcome === 'failed';
        const follow = runtime.pendingFollowup;
        patchThread(threadId, (t) => {
          const last = t.messages[t.messages.length - 1];
          if (!last || last.role !== 'assistant' || last.completed_at !== null) return t;
          const messages = [...t.messages];
          messages[messages.length - 1] = { ...last, completed_at: Date.now() };
          return { ...t, messages, updatedAt: Date.now() };
        });
        patchRuntime(threadId, (r) => ({
          ...r,
          turnId: r.turnId === ev.turn_id ? null : r.turnId,
          permissions: [],
          forms: [],
          pendingFollowup: null,
          status: failed ? 'error' : 'idle',
          error: failed ? (ev.error ?? r.error ?? '执行失败') : null,
        }));
        if (failed) {
          notify('AI 执行失败：' + truncateText(ev.error ?? '未知错误', 120), 'error');
        }
        schedulePersist();
        const previousTimer = turnCleanupTimers.get(ev.turn_id);
        if (previousTimer) clearTimeout(previousTimer);
        const cleanup = setTimeout(() => {
          if (turnToThread.get(ev.turn_id) === threadId) turnToThread.delete(ev.turn_id);
          turnCleanupTimers.delete(ev.turn_id);
        }, 3000);
        turnCleanupTimers.set(ev.turn_id, cleanup);
        if (ev.outcome === 'succeeded') {
          recheckDocsUnder(thread.cwd);
          if (follow) {
            setTimeout(() => {
              void dispatchPromptToThread(threadId, follow);
            }, 80);
          }
        }
        return;
      }
      case 'permissions': {
        const requests = Array.isArray(ev.requests) ? ev.requests : [];
        const settings = useSettingsStore.getState();
        const options = permissionOptionsFor(state.permissionOptions, thread.cli);
        const modeId = resolvePermissionModeId(thread.cli, state.permissionOptions, settings.aiPermission[thread.cli]);
        const full = Boolean(options.find((o) => o.id === modeId)?.fullAccess);
        if (full) {
          // 回合进行中切到原生跳过权限模式：已到达的普通权限请求自动放行，计划确认仍由用户决定。
          const auto = requests.filter((req) => req.kind !== 'plan');
          const keep = requests.filter((req) => req.kind === 'plan');
          patchRuntime(threadId, (r) => ({ ...r, permissions: keep }));
          for (const req of auto) {
            void ipc.aiReplyPermission(ev.turn_id, req.id, 'once').catch(() => {
              patchRuntime(threadId, (r) => ({
                ...r,
                permissions: r.permissions.some((p) => p.id === req.id) ? r.permissions : [...r.permissions, req],
              }));
            });
          }
          return;
        }
        patchRuntime(threadId, (r) => ({ ...r, permissions: requests }));
        return;
      }
      case 'forms': {
        patchRuntime(threadId, (r) => ({
          ...r,
          forms: Array.isArray(ev.forms) ? ev.forms : [],
        }));
        return;
      }
      default:
        return;
    }
  },
}));
