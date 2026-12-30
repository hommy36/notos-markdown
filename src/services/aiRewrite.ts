import { create } from 'zustand';
import type { Editor } from '@tiptap/core';
import type { EditorView } from '@codemirror/view';
import { ipc } from './ipc';
import { getEditor, getSourceView, paneDocKey } from './editorRegistry';
import { parseText } from './markdownBridge';
import { resolveAgentCwd } from './aiContext';
import {
  resolveEffectiveCliPreference,
  useAiStore,
} from '../stores/aiStore';
import { useSettingsStore } from '../stores/settingsStore';
import { notify } from '../stores/toastStore';
import type { AiEvent, ChatMessage, CliKind } from '../types/ai';

export type RewritePhase = 'idle' | 'composer' | 'running' | 'ready' | 'error';
export type RewriteTargetMode = 'editor' | 'source';
export type SlashAiPreset = 'continue' | 'table' | 'mermaid' | 'math';

interface RewriteState {
  phase: RewritePhase;
  targetMode: RewriteTargetMode;
  docId: string | null;
  paneId: string | null;
  from: number;
  to: number;
  sourceFrom: number;
  sourceTo: number;
  /** true 表示在光标处插入 AI 生成内容（/ai），false 表示替换选中文本。 */
  isInsert: boolean;
  slashPreset: SlashAiPreset | null;
  original: string;
  instruction: string;
  suggested: string | null;
  /** 多轮追问微调前的历史草稿栈，支持回退上一版。 */
  draftHistory: string[];
  error: string | null;
  turnId: string | null;
}

const IDLE_STATE: RewriteState = {
  phase: 'idle',
  targetMode: 'editor',
  docId: null,
  paneId: null,
  from: 0,
  to: 0,
  sourceFrom: 0,
  sourceTo: 0,
  isInsert: false,
  slashPreset: null,
  original: '',
  instruction: '',
  suggested: null,
  draftHistory: [],
  error: null,
  turnId: null,
};

export const useAiRewriteStore = create<RewriteState>()(() => ({ ...IDLE_STATE }));

let rewriteSeq = 0;

interface PendingRewrite {
  turnId: string;
  messages: ChatMessage[];
  /** 是否允许在 direct 连接失败时自动回退到本机 CLI 重试一次。 */
  fallbackCli: CliKind | null;
  prompt: string;
  cwd: string;
}

let pending: PendingRewrite | null = null;

export const REWRITE_START = '<<<NOTOS_REWRITE>>>';
export const REWRITE_END = '<<<END_NOTOS_REWRITE>>>';
const REWRITE_BLOCK_RE = /<<<NOTOS_REWRITE>>>([\s\S]*?)<<<END_NOTOS_REWRITE>>>/;

function errText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 从给定编辑器提取选区纯文本（与接受改写时的校验口径一致）。 */
export function extractEditorSelectionText(editor: Editor): string {
  const selection = editor.state.selection;
  if (selection.empty) return '';
  return editor.state.doc.textBetween(selection.from, selection.to, '\n', (leaf) =>
    leaf.type.name === 'hardBreak' ? '\n' : '',
  );
}

export function buildRewritePrompt(original: string, instruction: string): string {
  const ask = instruction.trim() || '保持原意，让表达更自然、通顺';
  return (
    '你是文本改写助手。请按下面的要求改写 <原文> 中的文本。\n' +
    '要求：' +
    ask +
    '\n' +
    '只输出改写后的文本，放在 ' +
    REWRITE_START +
    ' 和 ' +
    REWRITE_END +
    ' 之间；不要输出解释、标题、代码块围栏或其它内容。\n' +
    '<原文>\n' +
    original +
    '\n</原文>'
  );
}

/** 构造多轮微调提示词：始终保留最初原文，并携带上一版草稿和用户新的追问要求。 */
export function buildRefinePrompt(original: string, currentDraft: string, followUp: string): string {
  return (
    '你是文本改写助手。请基于 <原文> 和 <当前草稿>，按 <微调要求> 输出新的版本。\n' +
    '只输出最终文本，放在 ' +
    REWRITE_START +
    ' 和 ' +
    REWRITE_END +
    ' 之间；不要输出解释或多余说明。\n' +
    '<微调要求>\n' +
    followUp.trim() +
    '\n</微调要求>\n' +
    '<原文>\n' +
    original +
    '\n</原文>\n' +
    '<当前草稿>\n' +
    currentDraft +
    '\n</当前草稿>'
  );
}

/** 构造 `/ai` 光标处生成的提示词。 */
export function buildSlashGeneratePrompt(
  preset: SlashAiPreset,
  contextBefore: string,
  instruction: string,
): string {
  const tail = contextBefore.trim()
    ? '\n<前文上下文>\n' + contextBefore.slice(-1500) + '\n</前文上下文>'
    : '';
  let task = '';
  if (preset === 'continue') {
    task =
      '请紧接 <前文上下文> 的末尾自然续写 1–2 段（保持原有语气、格式与语言）。' +
      (instruction.trim() ? '补充要求：' + instruction.trim() : '');
  } else if (preset === 'table') {
    task =
      '请根据以下主题生成一份结构清晰的 Markdown 表格（GFM 语法，含表头与对齐行）。主题：' +
      (instruction.trim() || '根据前文上下文整理要点对比表');
  } else if (preset === 'mermaid') {
    task =
      '请根据以下描述生成一段可直接渲染的 ```mermaid 代码块（仅输出一个 fenced mermaid 块）。描述：' +
      (instruction.trim() || '根据前文上下文绘制核心流程图');
  } else {
    task =
      '请根据以下描述生成一段 LaTeX 块级公式（使用 $$\\n...\\n$$ 包裹）。描述：' +
      (instruction.trim() || '根据前文上下文给出相关数学表达式');
  }
  return (
    '你是 Markdown 写作助手。\n' +
    task +
    '\n只输出要插入文档的 Markdown 内容，放在 ' +
    REWRITE_START +
    ' 和 ' +
    REWRITE_END +
    ' 之间；不要输出其它解释。' +
    tail
  );
}

/** 从助手输出中提取严格标记块并清理首尾空白；缺少标记或内容为空时返回 null。 */
export function parseRewriteOutput(text: string): string | null {
  const match = REWRITE_BLOCK_RE.exec(text);
  if (!match) return null;
  const body = match[1].replace(/\r\n?/g, '\n').trim();
  return body ? body : null;
}

function assistantText(messages: ChatMessage[]): string {
  return messages
    .filter((m) => m.role === 'assistant')
    .map((m) =>
      m.parts
        .filter((p): p is { kind: 'text'; text: string } => p.kind === 'text')
        .map((p) => p.text)
        .join(''),
    )
    .filter((t) => t.trim() !== '')
    .join('\n');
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

function appendAssistantDelta(messages: ChatMessage[], messageId: string, piece: string): ChatMessage[] {
  const next = [...messages];
  let index = next.findIndex((m) => m.id === messageId);
  if (index < 0) {
    next.push(makeAssistantMessage(messageId));
    index = next.length - 1;
  }
  const source = next[index];
  const parts = [...source.parts];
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
  next[index] = { ...source, parts };
  return next;
}

/** 打开编辑模式行内改写浮层。 */
export function openRewriteComposer(editor: Editor, docId: string, paneId: string): void {
  const state = useAiRewriteStore.getState();
  if (state.phase === 'running') {
    notify('正在改写中，请稍候', 'info');
    return;
  }
  const selection = editor.state.selection;
  if (selection.empty) {
    notify('请先选中要改写的文字', 'info');
    return;
  }
  const original = extractEditorSelectionText(editor);
  if (!original.trim()) {
    notify('选中的内容没有可改写的文字', 'info');
    return;
  }
  useAiRewriteStore.setState({
    ...IDLE_STATE,
    phase: 'composer',
    targetMode: 'editor',
    docId,
    paneId,
    from: selection.from,
    to: selection.to,
    original,
  });
}

/** 打开源码模式（CodeMirror）行内改写浮层。 */
export function openSourceRewrite(view: EditorView, docId: string, paneId: string): void {
  const state = useAiRewriteStore.getState();
  if (state.phase === 'running') {
    notify('正在改写中，请稍候', 'info');
    return;
  }
  const { from, to } = view.state.selection.main;
  if (from === to) {
    notify('请先在源码中选中要改写的文字', 'info');
    return;
  }
  const original = view.state.sliceDoc(from, to);
  if (!original.trim()) {
    notify('选中的内容没有可改写的文字', 'info');
    return;
  }
  useAiRewriteStore.setState({
    ...IDLE_STATE,
    phase: 'composer',
    targetMode: 'source',
    docId,
    paneId,
    sourceFrom: from,
    sourceTo: to,
    original,
  });
}

/** 编辑器 `/ai` 斜杠命令入口：续写立即流式执行；表格 / 图表 / 公式先弹出主题输入条。 */
export function openSlashAiGenerate(
  editor: Editor,
  docId: string,
  paneId: string,
  preset: SlashAiPreset,
): void {
  const state = useAiRewriteStore.getState();
  if (state.phase === 'running') {
    notify('AI 正在生成中，请稍候', 'info');
    return;
  }
  const pos = editor.state.selection.to;
  const start = Math.max(0, pos - 2400);
  const contextBefore = editor.state.doc.textBetween(start, pos, '\n', (leaf) =>
    leaf.type.name === 'hardBreak' ? '\n' : '',
  );
  useAiRewriteStore.setState({
    ...IDLE_STATE,
    phase: 'composer',
    targetMode: 'editor',
    docId,
    paneId,
    from: pos,
    to: pos,
    isInsert: true,
    slashPreset: preset,
    original: contextBefore,
  });
  if (preset === 'continue') {
    void submitRewrite('');
  }
}

export function setRewriteInstruction(instruction: string): void {
  useAiRewriteStore.setState({ instruction });
}

/** 取消正在进行的改写（通知后端中止）或关闭当前浮层，回到空闲状态。 */
export function cancelRewrite(): void {
  const state = useAiRewriteStore.getState();
  if (state.phase === 'idle' && !pending) return;
  const turnId = pending?.turnId ?? state.turnId;
  pending = null;
  if (state.phase === 'running' && turnId) {
    void ipc.aiCancelTurn(turnId).catch(() => undefined);
  }
  useAiRewriteStore.setState({ ...IDLE_STATE });
}

/** 回退到上一版草稿（多轮微调后可用）。 */
export function revertPrevDraft(): boolean {
  const state = useAiRewriteStore.getState();
  if (state.phase !== 'ready' || state.draftHistory.length === 0) return false;
  const history = [...state.draftHistory];
  const prev = history.pop()!;
  useAiRewriteStore.setState({
    suggested: prev,
    draftHistory: history,
    error: null,
  });
  return true;
}

function chooseInlineBackend(): { cli: CliKind; fallbackCli: CliKind | null } {
  const aiState = useAiStore.getState();
  const activeThread = aiState.threads.find((t) => t.id === aiState.activeThreadId);
  const settings = useSettingsStore.getState();
  const preferredCli: CliKind =
    activeThread?.cli && activeThread.cli !== 'direct'
      ? activeThread.cli
      : resolveEffectiveCliPreference(
          settings.aiCli && settings.aiCli !== 'direct' ? settings.aiCli : null,
          aiState.clis,
        );
  const hasInstalledCli = aiState.clis.some((c) => c.kind === preferredCli && c.installed);
  const directReady =
    settings.aiDirectEnabled &&
    settings.aiDirectBaseUrl.trim() !== '' &&
    settings.aiDirectModel.trim() !== '';

  if (directReady && (settings.aiInlineBackend === 'direct-first' || activeThread?.cli === 'direct')) {
    return { cli: 'direct', fallbackCli: hasInstalledCli ? preferredCli : null };
  }
  return { cli: preferredCli, fallbackCli: null };
}

async function startInlineTurn(
  prompt: string,
  cwd: string,
  cli: CliKind,
  fallbackCli: CliKind | null,
): Promise<boolean> {
  const settings = useSettingsStore.getState();
  const permissionMode = cli === 'codex' ? 'read-only' : 'plan';
  const model = cli === 'direct' ? settings.aiDirectModel.trim() : settings.aiModel[cli]?.trim() || undefined;
  const effort = cli === 'direct' ? undefined : settings.aiEffort[cli]?.trim() || undefined;
  const turnId = 'rw_' + Date.now().toString(36) + '_' + (rewriteSeq++).toString(36);
  pending = { turnId, messages: [], fallbackCli, prompt, cwd };
  useAiRewriteStore.setState({
    phase: 'running',
    turnId,
    error: null,
  });
  try {
    await ipc.aiStartTurn({
      turnId,
      cli,
      sessionId: null,
      cwd,
      prompt,
      model: model ?? null,
      effort: effort ?? null,
      permissionMode,
      kind: 'rewrite',
      directConfig:
        cli === 'direct'
          ? {
              baseUrl: settings.aiDirectBaseUrl.trim(),
              model: settings.aiDirectModel.trim(),
              preset: settings.aiDirectPreset,
            }
          : null,
    });
    return true;
  } catch (error) {
    if (pending?.turnId === turnId) {
      const fb = pending.fallbackCli;
      pending = null;
      if (fb) {
        notify('直连不可用，已自动回退本机 CLI', 'info');
        return startInlineTurn(prompt, cwd, fb, null);
      }
      useAiRewriteStore.setState({
        phase: 'error',
        error: errText(error),
        turnId: null,
      });
    }
    return false;
  }
}

/** 发起一次独立会话的改写或 `/ai` 生成请求（不进入聊天记录）。 */
export async function submitRewrite(instructionOverride?: string): Promise<boolean> {
  const state = useAiRewriteStore.getState();
  if (state.phase !== 'composer' && state.phase !== 'error') return false;
  if (!state.docId) return false;
  if (!state.isInsert && !state.original.trim()) return false;
  const instruction = (instructionOverride ?? state.instruction).trim();
  const { cli, fallbackCli } = chooseInlineBackend();
  const cwd = resolveAgentCwd() ?? (cli === 'direct' ? '.' : null);
  if (!cwd) {
    notify('请先打开文件夹或保存当前文档，以确定 AI 的工作目录', 'error');
    return false;
  }
  const prompt = state.isInsert && state.slashPreset
    ? buildSlashGeneratePrompt(state.slashPreset, state.original, instruction)
    : buildRewritePrompt(state.original, instruction);
  useAiRewriteStore.setState({ instruction, suggested: null });
  return startInlineTurn(prompt, cwd, cli, fallbackCli);
}

/** 基于当前建议结果进行多轮追问微调。 */
export async function refineRewrite(followUp: string): Promise<boolean> {
  const state = useAiRewriteStore.getState();
  const ask = followUp.trim();
  if (state.phase !== 'ready' || state.suggested === null || !ask) return false;
  const { cli, fallbackCli } = chooseInlineBackend();
  const cwd = resolveAgentCwd() ?? (cli === 'direct' ? '.' : null);
  if (!cwd) {
    notify('请先打开文件夹或保存当前文档，以确定 AI 的工作目录', 'error');
    return false;
  }
  const previous = state.suggested;
  const prompt = buildRefinePrompt(state.original, previous, ask);
  useAiRewriteStore.setState({
    draftHistory: [...state.draftHistory, previous],
    instruction: ask,
  });
  return startInlineTurn(prompt, cwd, cli, fallbackCli);
}

/** 分发后端事件给改写流程（由 aiBridge 统一调用）；聊天事件会被忽略。 */
export function handleRewriteEvent(ev: AiEvent): void {
  if (!pending) return;
  const currentPending = pending;
  const turnId = currentPending.turnId;
  if (ev.kind === 'error') {
    if (ev.turn_id !== turnId) return;
    pending = null;
    if (currentPending.fallbackCli) {
      notify('直连失败，已自动回退本机 CLI', 'info');
      void startInlineTurn(currentPending.prompt, currentPending.cwd, currentPending.fallbackCli, null);
      return;
    }
    useAiRewriteStore.setState({ phase: 'error', error: ev.message, turnId: null });
    return;
  }
  if (!('turn_id' in ev) || ev.turn_id !== turnId) return;
  switch (ev.kind) {
    case 'messages': {
      if (Array.isArray(ev.messages)) pending.messages = ev.messages;
      return;
    }
    case 'delta': {
      if (ev.reasoning || !ev.delta) return;
      pending.messages = appendAssistantDelta(pending.messages, ev.message_id, ev.delta);
      return;
    }
    case 'turn_ended': {
      const snapshot = currentPending.messages;
      const fb = currentPending.fallbackCli;
      pending = null;
      if (ev.outcome !== 'succeeded') {
        if (fb && ev.outcome === 'failed') {
          notify('直连失败，已自动回退本机 CLI', 'info');
          void startInlineTurn(currentPending.prompt, currentPending.cwd, fb, null);
          return;
        }
        const message =
          ev.outcome === 'failed' ? (ev.error ?? '改写失败') : '改写已中断';
        useAiRewriteStore.setState({ phase: 'error', error: message, turnId: null });
        return;
      }
      const parsed = parseRewriteOutput(assistantText(snapshot));
      if (!parsed) {
        useAiRewriteStore.setState({
          phase: 'error',
          error: 'AI 未按要求返回结果，请重试',
          turnId: null,
        });
        return;
      }
      useAiRewriteStore.setState({
        phase: 'ready',
        suggested: parsed,
        error: null,
        turnId: null,
      });
      return;
    }
    default:
      return;
  }
}

/**
 * 把改写或生成结果应用到 ProseMirror 编辑器。
 */
export function applyRewriteToEditor(
  editor: Editor,
  from: number,
  to: number,
  suggested: string,
  isInsert = false,
): boolean {
  const doc = editor.state.doc;
  let $from;
  let $to;
  try {
    $from = doc.resolve(from);
    $to = doc.resolve(to);
  } catch {
    return false;
  }
  const sameTextblock = !isInsert && $from.parent === $to.parent && $from.parent.isTextblock;

  let parsedNode: ReturnType<typeof editor.schema.nodeFromJSON> | null = null;
  try {
    parsedNode = editor.schema.nodeFromJSON(parseText(suggested).docJSON);
  } catch {
    parsedNode = null;
  }

  let tr;
  if (parsedNode) {
    if (isInsert) {
      editor.chain().focus().insertContentAt(from, parseText(suggested).docJSON.content ?? []).run();
      return true;
    }
    if (sameTextblock) {
      if (parsedNode.childCount === 1 && parsedNode.firstChild?.type.name === 'paragraph') {
        const content = parsedNode.firstChild.content;
        tr = content.size === 0
          ? editor.state.tr.delete(from, to)
          : editor.state.tr.replaceWith(from, to, content);
        editor.view.dispatch(tr);
        return true;
      }
      const flat = parsedNode
        .textBetween(0, parsedNode.content.size, ' ', (leaf) =>
          leaf.type.name === 'hardBreak' ? ' ' : '',
        )
        .trim();
      tr = flat ? editor.state.tr.insertText(flat, from, to) : editor.state.tr.delete(from, to);
      editor.view.dispatch(tr);
      return true;
    }
    tr = editor.state.tr.replaceWith(from, to, parsedNode.content);
    editor.view.dispatch(tr);
    return true;
  }

  const flat = suggested.replace(/\r\n?/g, '\n');
  if (sameTextblock) {
    const single = flat.replace(/\s*\n+\s*/g, ' ').trim();
    tr = single ? editor.state.tr.insertText(single, from, to) : editor.state.tr.delete(from, to);
  } else {
    tr = editor.state.tr.insertText(flat, from, to);
  }
  editor.view.dispatch(tr);
  return true;
}

/** 接受改写或生成结果（支持编辑模式与源码模式）。 */
export function acceptRewrite(editorOverride?: Editor | null, sourceViewOverride?: EditorView | null): boolean {
  const state = useAiRewriteStore.getState();
  if (state.phase !== 'ready' || state.suggested === null || !state.docId || !state.paneId) {
    return false;
  }
  if (state.targetMode === 'source') {
    const view = sourceViewOverride ?? getSourceView(paneDocKey(state.paneId, state.docId));
    if (!view) {
      notify('找不到源码编辑器，无法应用改写', 'error');
      return false;
    }
    const { sourceFrom, sourceTo, original, suggested } = state;
    if (sourceFrom < 0 || sourceTo > view.state.doc.length || sourceFrom >= sourceTo) {
      useAiRewriteStore.setState({ phase: 'error', error: '源码选区范围已失效', suggested: null, turnId: null });
      return false;
    }
    const current = view.state.sliceDoc(sourceFrom, sourceTo);
    if (current !== original) {
      useAiRewriteStore.setState({ phase: 'error', error: '源码原文已被修改，无法应用改写', suggested: null, turnId: null });
      notify('原文已被修改，未应用改写', 'error');
      return false;
    }
    view.dispatch({
      changes: { from: sourceFrom, to: sourceTo, insert: suggested },
      selection: { anchor: sourceFrom, head: sourceFrom + suggested.length },
      scrollIntoView: true,
    });
    view.focus();
    useAiRewriteStore.setState({ ...IDLE_STATE });
    return true;
  }

  const editor = editorOverride ?? getEditor(paneDocKey(state.paneId, state.docId));
  if (!editor || editor.isDestroyed) {
    notify('找不到对应的编辑器，无法应用改写', 'error');
    return false;
  }
  const { from, to, original, suggested, isInsert } = state;
  const docSize = editor.state.doc.content.size;
  if (from < 0 || to > docSize || (!isInsert && from >= to)) {
    useAiRewriteStore.setState({
      phase: 'error',
      error: '目标范围已失效，无法应用结果',
      suggested: null,
      turnId: null,
    });
    return false;
  }
  if (!isInsert) {
    const current = editor.state.doc.textBetween(from, to, '\n', (leaf) =>
      leaf.type.name === 'hardBreak' ? '\n' : '',
    );
    if (current !== original) {
      useAiRewriteStore.setState({
        phase: 'error',
        error: '原文已被修改，无法应用改写',
        suggested: null,
        turnId: null,
      });
      notify('原文已被修改，未应用改写', 'error');
      return false;
    }
  }
  try {
    if (!applyRewriteToEditor(editor, from, to, suggested, isInsert)) {
      useAiRewriteStore.setState({ phase: 'error', error: '无法应用生成内容', suggested: null, turnId: null });
      return false;
    }
  } catch (error) {
    useAiRewriteStore.setState({
      phase: 'error',
      error: '应用失败：' + errText(error),
      suggested: null,
      turnId: null,
    });
    return false;
  }
  useAiRewriteStore.setState({ ...IDLE_STATE });
  return true;
}
