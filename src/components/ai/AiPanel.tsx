import { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  IDLE_RUNTIME,
  permissionOptionsFor,
  resolveEffectiveCliPreference,
  resolvePermissionModeId,
  useAiStore,
} from '../../stores/aiStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useDocumentsStore } from '../../stores/documentsStore';
import { findPane, usePanesStore } from '../../stores/panesStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useUiStore } from '../../stores/uiStore';
import { notify } from '../../stores/toastStore';
import { openAiFileReference } from '../../services/aiContext';
import { ipc } from '../../services/ipc';
import { basename } from '../../utils/path';
import { useNarrowWindow } from '../../utils/viewport';
import { CLI_LABEL, CLI_ORDER, isCliKind, type CliKind } from '../../types/ai';
import { IconButton } from '../common/Button';
import { Select } from '../common/Select';
import { MessageItem } from './MessageItem';
import { AgentIcon } from './AgentIcon';
import { PermissionCard } from './PermissionCard';
import { FormCard } from './FormCard';
import { AiComposer } from './AiComposer';
import { ThreadHistory } from './ThreadHistory';

const DOC_SUGGESTIONS = [
  '提炼当前文档的核心要点',
  '润色并优化这段文字的表达',
  '检查当前文档的结构与遗漏',
];

const WORKSPACE_SUGGESTIONS = [
  '梳理当前工作区的笔记结构',
  '帮我起草一份清晰的文档提纲',
  '基于工作区内容回答我的问题',
];

export function AiPanel() {
  const activeThreadId = useAiStore((s) => s.activeThreadId);
  const thread = useAiStore((s) => s.threads.find((t) => t.id === s.activeThreadId) ?? null);
  const runtime = useAiStore((s) =>
    s.activeThreadId ? (s.runtimes[s.activeThreadId] ?? IDLE_RUNTIME) : IDLE_RUNTIME,
  );
  const clis = useAiStore((s) => s.clis);
  const opencodeState = useAiStore((s) => s.opencodeState);
  const permissionOptionsMap = useAiStore((s) => s.permissionOptions);
  const initialized = useAiStore((s) => s.initialized);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const aiCli = useSettingsStore((s) => s.aiCli);
  const aiPermission = useSettingsStore((s) => s.aiPermission);
  const aiDirectEnabled = useSettingsStore((s) => s.aiDirectEnabled);
  const aiDirectModel = useSettingsStore((s) => s.aiDirectModel);
  const aiDirectBaseUrl = useSettingsStore((s) => s.aiDirectBaseUrl);
  const workspaceRoot = useWorkspaceStore((s) => s.root);
  const activeDocTitle = useDocumentsStore((s) => {
    const panes = usePanesStore.getState();
    const leaf = panes.activePaneId ? findPane(panes.root, panes.activePaneId) : null;
    const docId = leaf?.activeTabId ?? null;
    return docId ? (s.documents[docId]?.title ?? null) : null;
  });
  const narrow = useNarrowWindow();

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastThreadRef = useRef<string | null>(activeThreadId);

  const cli: CliKind = thread?.cli ?? resolveEffectiveCliPreference(aiCli, clis);
  const isDirect = cli === 'direct';
  const cliInfo = clis.find((c) => c.kind === cli);
  const cliInstalled = isDirect
    ? Boolean(aiDirectEnabled && aiDirectBaseUrl.trim() && aiDirectModel.trim())
    : clis.length === 0 || !cliInfo || cliInfo.installed;
  const options = permissionOptionsFor(permissionOptionsMap, cli);
  const modeId = resolvePermissionModeId(cli, permissionOptionsMap, aiPermission[cli]);
  const currentOption = options.find((o) => o.id === modeId);

  useEffect(() => {
    if (!initialized) {
      void useAiStore.getState().init().catch(() => undefined);
    }
  }, [initialized]);

  useEffect(() => {
    if (!narrow) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.notos-menu, .notos-popover')) return;
      usePanesStore.getState().closeAiPane();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [narrow]);

  const messages = thread?.messages ?? [];
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (lastThreadRef.current !== activeThreadId) {
      lastThreadRef.current = activeThreadId;
      stickRef.current = true;
    }
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [activeThreadId, messages, runtime.permissions, runtime.forms, runtime.error]);

  const restartOpencode = () => {
    void ipc
      .aiRestartOpencode()
      .then(() => useAiStore.getState().loadCatalog('opencode', true))
      .catch((error) => notify('重启 OpenCode 失败：' + String(error), 'error'));
  };

  const openToolFile = (path: string) => {
    if (!path) return;
    void openAiFileReference(thread?.cwd || null, path);
  };

  const sendSuggestion = (prompt: string) => {
    if (!cliInstalled || runtime.turnId) return;
    void useAiStore.getState().sendMessage(prompt);
  };

  const lastRole = messages.length > 0 ? messages[messages.length - 1].role : null;
  const busy = Boolean(runtime.turnId);
  const showOpencodeBanner =
    cli === 'opencode' && opencodeState !== null && !opencodeState.ready && Boolean(opencodeState.error);
  const showOpencodeStarting =
    cli === 'opencode' && opencodeState !== null && !opencodeState.ready && !opencodeState.error;
  const suggestions = activeDocTitle ? DOC_SUGGESTIONS : WORKSPACE_SUGGESTIONS;
  const emptyMeta = [
    workspaceRoot ? basename(workspaceRoot) : thread?.cwd ? basename(thread.cwd) : null,
    isDirect
      ? aiDirectModel.trim() || '未配置模型'
      : cliInfo?.version
        ? `${CLI_LABEL[cli]} v${cliInfo.version}`
        : CLI_LABEL[cli],
    currentOption?.label ?? modeId,
  ]
    .filter(Boolean)
    .join(' · ');

  const agentOptions = [
    ...CLI_ORDER.map((kind) => {
      const info = clis.find((c) => c.kind === kind);
      const missing = clis.length > 0 && info && !info.installed;
      return {
        value: kind,
        label: CLI_LABEL[kind],
        icon: <AgentIcon cli={kind} size={14} />,
        hint: missing ? '未安装' : undefined,
      };
    }),
    ...(aiDirectEnabled || cli === 'direct'
      ? [
          {
            value: 'direct' as const,
            label: CLI_LABEL.direct,
            icon: <AgentIcon cli="direct" size={14} />,
            hint: aiDirectModel.trim() || '未配置',
          },
        ]
      : []),
  ];

  return (
    <aside className="notos-ai-panel" aria-label="AI 助手">
      <header className="notos-ai-header">
        <Select
          className="notos-ai-cli-select"
          ariaLabel="选择 Agent"
          title="切换 Agent（消息非空时会新建会话）"
          value={cli}
          menuMinWidth={172}
          menuMaxWidth={232}
          options={agentOptions}
          onChange={(value) => {
            if (isCliKind(value)) useAiStore.getState().setCli(value);
          }}
        />
        <div className="notos-ai-header-actions">
          <IconButton
            label={busy ? '新会话（当前请求仍在运行）' : '新会话'}
            onClick={() => useAiStore.getState().newThread()}
          >
            <Plus size={15} />
          </IconButton>
          <ThreadHistory />
          <IconButton label="关闭 AI 面板" onClick={() => usePanesStore.getState().closeAiPane()}>
            <X size={15} />
          </IconButton>
        </div>
      </header>

      {!cliInstalled ? (
        <div className="notos-ai-banner is-error">
          <AlertTriangle size={13} />
          <span>未检测到 {CLI_LABEL[cli]}，请先在本机安装</span>
          <button type="button" onClick={() => setSettingsOpen(true)}>
            去设置
          </button>
        </div>
      ) : null}
      {showOpencodeBanner && opencodeState?.error ? (
        <div className="notos-ai-banner is-warning">
          <AlertTriangle size={13} />
          <span title={opencodeState.error}>OpenCode 服务不可用：{opencodeState.error}</span>
          <button type="button" onClick={restartOpencode}>
            <RefreshCw size={11} />
            重启
          </button>
        </div>
      ) : null}

      <div
        className="notos-ai-messages"
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {!thread || messages.length === 0 ? (
          <div className="notos-ai-empty">
            <div className="notos-ai-empty-hero">
              <Sparkles size={15} className="notos-ai-empty-mark" />
              <div className="notos-ai-empty-title">
                {activeDocTitle ? `围绕《${activeDocTitle}》对话` : '随时整理你的想法'}
              </div>
            </div>
            <div className="notos-ai-suggestions">
              {suggestions.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="notos-ai-suggestion"
                  disabled={!cliInstalled || busy}
                  onClick={() => sendSuggestion(prompt)}
                >
                  <span>{prompt}</span>
                  <ArrowUpRight size={13} className="notos-ai-suggestion-arrow" />
                </button>
              ))}
            </div>
            <div className="notos-ai-empty-meta">
              {showOpencodeStarting ? 'OpenCode 将在首次发送时启动 · ' : ''}
              {emptyMeta}
            </div>
          </div>
        ) : (
          messages.map((message) => (
            <MessageItem
              key={message.id}
              message={message}
              cwd={thread.cwd || null}
              onOpenPath={openToolFile}
            />
          ))
        )}

        {busy && lastRole === 'user' && runtime.permissions.length === 0 ? (
          <div className="notos-ai-thinking">
            <Loader2 size={13} className="notos-ai-spin" />
            <span>正在思考…</span>
          </div>
        ) : null}

        {runtime.permissions.map((request) => (
          <PermissionCard
            key={request.id}
            request={request}
            onDecision={(req, decision) => {
              void useAiStore.getState().replyPermission(req.id, decision);
            }}
          />
        ))}

        {runtime.forms.map((form) => (
          <FormCard
            key={form.id}
            form={form}
            onSubmit={(answer) => void useAiStore.getState().replyForm(form.id, answer)}
            onSkip={() => void useAiStore.getState().replyForm(form.id, null)}
          />
        ))}

        {runtime.error ? (
          <div className="notos-ai-banner is-error is-inline">
            <AlertTriangle size={13} />
            <span>{runtime.error}</span>
            <button type="button" onClick={() => useAiStore.getState().clearError()}>
              关闭
            </button>
          </div>
        ) : null}
      </div>

      <AiComposer />
    </aside>
  );
}
