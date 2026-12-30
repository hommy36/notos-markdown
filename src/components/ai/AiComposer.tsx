import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Brain, FileText, Hash, Search, SlidersHorizontal, Square, TextQuote, X } from 'lucide-react';
import {
  useAiStore,
  IDLE_RUNTIME,
  formatEffortLabel,
  permissionOptionsFor,
  resolveEffectiveCliPreference,
  resolveEffortInfo,
  resolvePermissionModeId,
} from '../../stores/aiStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useIndexStore } from '../../stores/indexStore';
import { ensureFiles } from '../../services/indexService';
import { ipc } from '../../services/ipc';
import {
  extractMarkdownHeadings,
  getActiveSelectionText,
  type AiMention,
} from '../../services/aiContext';
import type { CliKind } from '../../types/ai';
import { Popover } from '../common/Popover';
import { Select } from '../common/Select';

interface MentionTrigger {
  start: number;
  end: number;
  raw: string;
}

/** 检测光标前的 `@` 提及 token（避免在邮箱或非空白字符后误触发）。 */
function detectMentionTrigger(text: string, caret: number): MentionTrigger | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const raw = match[2] ?? '';
  const start = before.length - raw.length - 1;
  return { start, end: caret, raw };
}

interface MentionOption {
  id: string;
  kind: 'file' | 'heading' | 'search';
  label: string;
  subtitle?: string;
  mention: AiMention;
}

export function AiComposer() {
  const activeThreadId = useAiStore((s) => s.activeThreadId);
  const thread = useAiStore((s) => s.threads.find((t) => t.id === s.activeThreadId) ?? null);
  const runtime = useAiStore((s) =>
    s.activeThreadId ? (s.runtimes[s.activeThreadId] ?? IDLE_RUNTIME) : IDLE_RUNTIME,
  );
  const clis = useAiStore((s) => s.clis);
  const permissionOptionsMap = useAiStore((s) => s.permissionOptions);
  const catalogs = useAiStore((s) => s.catalogs);
  const catalogLoading = useAiStore((s) => s.catalogLoading);

  const aiCli = useSettingsStore((s) => s.aiCli);
  const aiPermission = useSettingsStore((s) => s.aiPermission);
  const aiModel = useSettingsStore((s) => s.aiModel);
  const aiEffort = useSettingsStore((s) => s.aiEffort);
  const aiIncludeDoc = useSettingsStore((s) => s.aiIncludeDoc);
  const aiIncludeSelection = useSettingsStore((s) => s.aiIncludeSelection);
  const aiDirectEnabled = useSettingsStore((s) => s.aiDirectEnabled);
  const aiDirectBaseUrl = useSettingsStore((s) => s.aiDirectBaseUrl);
  const aiDirectModel = useSettingsStore((s) => s.aiDirectModel);
  const setSetting = useSettingsStore((s) => s.set);
  const workspaceRoot = useWorkspaceStore((s) => s.root);
  const workspaceFiles = useIndexStore((s) => s.files);

  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<AiMention[]>([]);
  const [mentionTrigger, setMentionTrigger] = useState<MentionTrigger | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [headingOptions, setHeadingOptions] = useState<MentionOption[]>([]);
  const [searchOptions, setSearchOptions] = useState<MentionOption[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [hasSelection, setHasSelection] = useState(() => Boolean(getActiveSelectionText().trim()));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const prevThreadRef = useRef<string | null>(activeThreadId);

  useEffect(() => {
    if (prevThreadRef.current !== activeThreadId) {
      prevThreadRef.current = activeThreadId;
      setText('');
      setMentions([]);
      setMentionTrigger(null);
    }
  }, [activeThreadId]);

  const mentionRaw = mentionTrigger?.raw ?? '';
  const isSearchMention = mentionRaw.startsWith('?') || mentionRaw.startsWith('search:');
  const hashIdx = !isSearchMention ? mentionRaw.indexOf('#') : -1;
  const headingFilePart = hashIdx >= 0 ? mentionRaw.slice(0, hashIdx).trim() : '';
  const headingQuery = hashIdx >= 0 ? mentionRaw.slice(hashIdx + 1).trim().toLowerCase() : '';

  useEffect(() => {
    if (mentionTrigger && workspaceRoot && workspaceFiles.length === 0) {
      void ensureFiles();
    }
  }, [mentionTrigger, workspaceRoot, workspaceFiles.length]);

  useEffect(() => {
    if (!mentionTrigger || hashIdx < 0 || !headingFilePart) {
      setHeadingOptions([]);
      return undefined;
    }
    const lower = headingFilePart.toLowerCase();
    const targetFile =
      workspaceFiles.find((f) => f.title.toLowerCase() === lower || f.rel_path.toLowerCase() === lower) ??
      workspaceFiles.find((f) => f.title.toLowerCase().includes(lower) || f.rel_path.toLowerCase().includes(lower));
    if (!targetFile) {
      setHeadingOptions([]);
      return undefined;
    }
    let cancelled = false;
    void ipc
      .readMarkdown(targetFile.path)
      .then((res) => {
        if (cancelled) return;
        const list = extractMarkdownHeadings(res.text)
          .filter((h) => !headingQuery || h.text.toLowerCase().includes(headingQuery))
          .slice(0, 12)
          .map<MentionOption>((h, idx) => ({
            id: `h:${targetFile.path}:${idx}:${h.text}`,
            kind: 'heading',
            label: `${targetFile.title}#${h.text}`,
            subtitle: `H${h.level} · ${targetFile.rel_path}`,
            mention: {
              id: `heading:${targetFile.path}#${h.text}`,
              kind: 'heading',
              label: `${targetFile.title}#${h.text}`,
              path: targetFile.path,
              heading: h.text,
            },
          }));
        setHeadingOptions(list);
      })
      .catch(() => {
        if (!cancelled) setHeadingOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mentionTrigger, hashIdx, headingFilePart, headingQuery, workspaceFiles]);

  useEffect(() => {
    if (!mentionTrigger || !isSearchMention || !workspaceRoot) {
      setSearchOptions([]);
      return undefined;
    }
    const q = mentionRaw.startsWith('search:')
      ? mentionRaw.slice(7).trim()
      : mentionRaw.slice(1).trim();
    if (!q) {
      setSearchOptions([]);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const options: MentionOption[] = [
        {
          id: `search:${q}`,
          kind: 'search',
          label: `检索「${q}」`,
          subtitle: '附带全库检索前 6 条匹配摘要',
          mention: {
            id: `search:${q}`,
            kind: 'search',
            label: `检索:${q}`,
            query: q,
          },
        },
      ];
      void ipc
        .searchWorkspace(workspaceRoot, q, 5)
        .then((hits) => {
          if (cancelled) return;
          for (const hit of hits) {
            options.push({
              id: `search-file:${hit.path}`,
              kind: 'file',
              label: hit.title,
              subtitle: hit.rel_path,
              mention: {
                id: `file:${hit.path}`,
                kind: 'file',
                label: hit.title,
                path: hit.path,
              },
            });
          }
          setSearchOptions(options);
        })
        .catch(() => {
          if (!cancelled) setSearchOptions(options);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionTrigger, isSearchMention, mentionRaw, workspaceRoot]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!mentionTrigger) return [];
    if (isSearchMention) return searchOptions;
    if (hashIdx >= 0) return headingOptions;
    const q = mentionRaw.trim().toLowerCase();
    return workspaceFiles
      .filter(
        (f) =>
          !q ||
          f.title.toLowerCase().includes(q) ||
          f.rel_path.toLowerCase().includes(q),
      )
      .slice(0, 10)
      .map<MentionOption>((f) => ({
        id: `f:${f.path}`,
        kind: 'file',
        label: f.title,
        subtitle: f.rel_path,
        mention: {
          id: `file:${f.path}`,
          kind: 'file',
          label: f.title,
          path: f.path,
        },
      }));
  }, [mentionTrigger, isSearchMention, searchOptions, hashIdx, headingOptions, mentionRaw, workspaceFiles]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionRaw]);

  const applyMentionOption = (opt: MentionOption) => {
    if (mentionTrigger) {
      const nextText = (text.slice(0, mentionTrigger.start) + text.slice(mentionTrigger.end)).replace(/^\s+/, '');
      setText(nextText);
    }
    setMentions((prev) => (prev.some((m) => m.id === opt.mention.id) ? prev : [...prev, opt.mention]));
    setMentionTrigger(null);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  useEffect(() => {
    const syncSelection = () => {
      const next = Boolean(getActiveSelectionText().trim());
      setHasSelection((prev) => (prev === next ? prev : next));
    };
    window.addEventListener('mouseup', syncSelection, true);
    window.addEventListener('keyup', syncSelection, true);
    return () => {
      window.removeEventListener('mouseup', syncSelection, true);
      window.removeEventListener('keyup', syncSelection, true);
    };
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 136) + 'px';
  }, [text]);

  const cli: CliKind = thread?.cli ?? resolveEffectiveCliPreference(aiCli, clis);
  const isDirect = cli === 'direct';
  const cliInfo = clis.find((c) => c.kind === cli);
  const cliInstalled = isDirect
    ? Boolean(aiDirectEnabled && aiDirectBaseUrl.trim() && aiDirectModel.trim())
    : clis.length === 0 || !cliInfo || cliInfo.installed;
  const options = permissionOptionsFor(permissionOptionsMap, cli);
  const modeId = resolvePermissionModeId(cli, permissionOptionsMap, aiPermission[cli]);
  const currentOption = options.find((o) => o.id === modeId) ?? options[0];

  const catalog = catalogs[cli];
  const models = catalog?.models ?? [];
  const selectedModel = aiModel[cli] ?? '';
  const modelValue = models.some((m) => m.id === selectedModel) ? selectedModel : '';
  const { efforts, defaultEffort } = resolveEffortInfo(cli, catalog, modelValue);
  const selectedEffort = aiEffort[cli] ?? '';
  const effortValue = efforts.includes(selectedEffort) ? selectedEffort : '';
  const defaultModelName = catalog?.default_model
    ? (models.find((m) => m.id === catalog.default_model)?.name ?? catalog.default_model)
    : '';
  const isRunning = Boolean(runtime.turnId);
  const canSend = text.trim().length > 0 && !submitting && !isRunning && cliInstalled && Boolean(thread);

  const modeBadge = currentOption?.plan
    ? '只读'
    : currentOption?.fullAccess
      ? '全权'
      : null;

  const modeOptions = options.map((opt) => ({
    value: opt.id,
    label: opt.label,
    description: opt.desc,
  }));
  const modelLabel = catalogLoading[cli]
    ? '加载中…'
    : defaultModelName || (catalog?.error ? '默认模型' : '默认模型');
  const modelOptions = [
    { value: '', label: modelLabel },
    ...models.map((m) => ({
      value: m.id,
      label: m.name,
      hint: m.provider && !m.name.includes(m.provider) ? m.provider : undefined,
    })),
  ];
  const effortOptions = [
    {
      value: '',
      label: defaultEffort ? '默认 · ' + formatEffortLabel(defaultEffort) : '默认',
      hint: defaultEffort || undefined,
    },
    ...efforts.map((effort) => ({
      value: effort,
      label: formatEffortLabel(effort),
      hint: formatEffortLabel(effort) !== effort ? effort : undefined,
    })),
  ];

  const updateMode = (value: string) => {
    setSetting('aiPermission', { ...aiPermission, [cli]: value });
  };
  const changeModel = (value: string) => {
    setSetting('aiModel', { ...aiModel, [cli]: value });
    setSetting('aiEffort', { ...aiEffort, [cli]: '' });
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || submitting || isRunning) return;
    setSubmitting(true);
    setMentionTrigger(null);
    try {
      const ok = await useAiStore.getState().sendMessage(value, mentions);
      if (ok) {
        setText('');
        setMentions([]);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionTrigger && mentionOptions.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionOptions.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        if (!event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          const chosen = mentionOptions[mentionIndex];
          if (chosen) applyMentionOption(chosen);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionTrigger(null);
        return;
      }
    }
    if (event.key !== 'Enter') return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  return (
    <div className="notos-ai-composer">
      {mentionTrigger && mentionOptions.length > 0 ? (
        <div className="notos-ai-mention-menu" role="listbox" aria-label="引用上下文">
          {mentionOptions.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              role="option"
              aria-selected={idx === mentionIndex}
              className={'notos-ai-mention-item' + (idx === mentionIndex ? ' is-active' : '')}
              onMouseEnter={() => setMentionIndex(idx)}
              onMouseDown={(event) => {
                event.preventDefault();
                applyMentionOption(opt);
              }}
            >
              {opt.kind === 'heading' ? (
                <Hash size={12} />
              ) : opt.kind === 'search' ? (
                <Search size={12} />
              ) : (
                <FileText size={12} />
              )}
              <span className="notos-ai-mention-label">{opt.label}</span>
              {opt.subtitle ? <span className="notos-ai-mention-sub">{opt.subtitle}</span> : null}
            </button>
          ))}
          <div className="notos-ai-mention-foot">
            @文件名 · @文件#标题 · @?关键词检索
          </div>
        </div>
      ) : null}
      <div className="notos-ai-composer-card">
        <div className="notos-ai-composer-row is-options">
          <button
            type="button"
            className={'notos-ai-ctx-chip' + (aiIncludeDoc ? ' is-active' : '')}
            title="把当前文档内容作为上下文发给 AI"
            onClick={() => setSetting('aiIncludeDoc', !aiIncludeDoc)}
          >
            <FileText size={11} />
            <span>附带文档</span>
          </button>
          <button
            type="button"
            className={
              'notos-ai-ctx-chip' +
              (aiIncludeSelection ? ' is-active' : '') +
              (aiIncludeSelection && !hasSelection ? ' is-empty' : '')
            }
            title={
              hasSelection
                ? '发送时会附带当前编辑器（含源码模式）中选中的内容'
                : '把编辑器里选中的内容作为上下文发给 AI（当前无选区）'
            }
            onClick={() => setSetting('aiIncludeSelection', !aiIncludeSelection)}
          >
            <TextQuote size={11} />
            <span>附带选区</span>
          </button>
          {mentions.map((mention) => (
            <span key={mention.id} className="notos-ai-ctx-chip is-active is-mention" title={mention.path || mention.query || mention.label}>
              {mention.kind === 'heading' ? (
                <Hash size={11} />
              ) : mention.kind === 'search' ? (
                <Search size={11} />
              ) : (
                <FileText size={11} />
              )}
              <span>{mention.label}</span>
              <button
                type="button"
                className="notos-ai-ctx-chip-x"
                aria-label="移除引用"
                onClick={() => setMentions((prev) => prev.filter((item) => item.id !== mention.id))}
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>

        <textarea
          ref={textareaRef}
          className="notos-ai-textarea"
          rows={2}
          value={text}
          placeholder={
            cliInstalled
              ? '输入问题，@ 引用文件/章节/检索（Enter 发送）'
              : '未检测到该 CLI，请先在设置页检查安装'
          }
          onChange={(event) => {
            const val = event.target.value;
            const caret = event.target.selectionStart ?? val.length;
            setText(val);
            setMentionTrigger(workspaceRoot ? detectMentionTrigger(val, caret) : null);
          }}
          onKeyDown={onKeyDown}
        />

        <div className="notos-ai-composer-row is-controls">
          {isDirect ? (
            <span className="notos-ai-direct-pill" title={aiDirectBaseUrl}>
              {aiDirectModel.trim() || '未配置模型'}
            </span>
          ) : (
            <Select
              className="notos-ai-ghost-select notos-ai-model-select"
              ariaLabel="模型"
              title={catalog?.error ?? (catalog ? '模型列表来自 ' + (catalog.source || 'CLI') : '模型列表')}
              value={modelValue}
              disabled={Boolean(catalogLoading[cli])}
              options={modelOptions}
              onChange={changeModel}
              onOpen={() => {
                if (!catalogs[cli] || catalogs[cli]?.error) void useAiStore.getState().loadCatalog(cli, true);
              }}
              menuMinWidth={200}
              menuMaxWidth={300}
            />
          )}
          {!isDirect && efforts.length > 0 ? (
            <Select
              className="notos-ai-ghost-select notos-ai-effort-select"
              ariaLabel="思考强度"
              title={
                effortValue
                  ? `思考强度：${formatEffortLabel(effortValue)} (${effortValue})`
                  : defaultEffort
                    ? `思考强度：默认（${formatEffortLabel(defaultEffort)}）`
                    : '思考强度'
              }
              value={effortValue}
              options={effortOptions.map((opt) => ({
                ...opt,
                icon: <Brain size={12} />,
              }))}
              onChange={(value) => setSetting('aiEffort', { ...aiEffort, [cli]: value })}
              menuMinWidth={136}
              menuMaxWidth={200}
            />
          ) : null}
          <span className="notos-ai-composer-spacer" />
          {!isDirect ? (
            <div className="notos-popover-anchor">
              <button
                type="button"
                className={'notos-ai-config-btn' + (configOpen ? ' is-open' : '')}
                title={
                  currentOption
                    ? `权限：${currentOption.label}` +
                      (effortValue ? ` · 思考强度：${formatEffortLabel(effortValue)}` : '')
                    : '权限模式设置'
                }
                aria-label="权限模式设置"
                aria-expanded={configOpen}
                onClick={() => setConfigOpen((v) => !v)}
              >
                <SlidersHorizontal size={12} />
                {modeBadge ? (
                  <span
                    className={
                      'notos-ai-mode-badge' +
                      (currentOption?.fullAccess ? ' is-danger' : ' is-plan')
                    }
                  >
                    {modeBadge}
                  </span>
                ) : null}
              </button>
              <Popover
                open={configOpen}
                onClose={() => setConfigOpen(false)}
                align="right"
                direction="up"
                className="notos-ai-config-popover"
              >
                <div className="notos-ai-config-body">
                  <div className="notos-ai-config-item">
                    <span className="notos-ai-config-label">权限模式</span>
                    <Select
                      className="notos-select notos-ai-select"
                      ariaLabel="权限模式"
                      value={modeId}
                      options={modeOptions}
                      onChange={updateMode}
                      align="end"
                      menuMinWidth={210}
                      menuMaxWidth={290}
                      menuClassName="notos-ai-mode-menu"
                    />
                  </div>
                </div>
              </Popover>
            </div>
          ) : null}
          {isRunning ? (
            <button
              type="button"
              className="notos-ai-send-btn is-stop"
              title="停止当前请求"
              aria-label="停止当前请求"
              onClick={() => useAiStore.getState().cancelActiveTurn()}
            >
              <Square size={10} fill="currentColor" />
              <span className="notos-ai-sr-only">停止</span>
            </button>
          ) : (
            <button
              type="button"
              className="notos-ai-send-btn"
              title={cliInstalled ? '发送 (Enter)' : '当前 CLI 未安装'}
              aria-label="发送"
              disabled={!canSend}
              onClick={() => void submit()}
            >
              <ArrowUp size={14} />
              <span className="notos-ai-sr-only">发送</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
