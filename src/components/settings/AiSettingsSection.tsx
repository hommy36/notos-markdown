import { useEffect, useState } from 'react';
import { Check, KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import { permissionOptionsFor, resolvePermissionModeId, useAiStore } from '../../stores/aiStore';
import { useSettingsStore, type AiDirectPreset } from '../../stores/settingsStore';
import { notify } from '../../stores/toastStore';
import { ipc } from '../../services/ipc';
import { CLI_LABEL, CLI_ORDER, isCliKind } from '../../types/ai';
import { AgentIcon } from '../ai/AgentIcon';
import { Button } from '../common/Button';
import { Select } from '../common/Select';
import { SettingsCard, SettingsGroup, SettingsRow, SettingsToggleRow } from './SettingsLayout';

const DIRECT_PRESETS: { id: AiDirectPreset; label: string; baseUrl: string; model: string }[] = [
  { id: 'ollama', label: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'custom', label: '自定义', baseUrl: '', model: '' },
];

/** 设置页的 AI 助手分区：合并 CLI 状态与权限模式，减少冗余滚动。 */
export function AiSettingsSection() {
  const clis = useAiStore((s) => s.clis);
  const permissionOptionsMap = useAiStore((s) => s.permissionOptions);
  const opencodeState = useAiStore((s) => s.opencodeState);
  const aiCli = useSettingsStore((s) => s.aiCli);
  const aiPermission = useSettingsStore((s) => s.aiPermission);
  const aiIncludeDoc = useSettingsStore((s) => s.aiIncludeDoc);
  const aiIncludeSelection = useSettingsStore((s) => s.aiIncludeSelection);
  const aiDirectEnabled = useSettingsStore((s) => s.aiDirectEnabled);
  const aiDirectPreset = useSettingsStore((s) => s.aiDirectPreset);
  const aiDirectBaseUrl = useSettingsStore((s) => s.aiDirectBaseUrl);
  const aiDirectModel = useSettingsStore((s) => s.aiDirectModel);
  const aiInlineBackend = useSettingsStore((s) => s.aiInlineBackend);
  const setSetting = useSettingsStore((s) => s.set);
  const [detecting, setDetecting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; models: string[] } | null>(null);

  useEffect(() => {
    void ipc
      .aiDirectHasKey()
      .then((ok) => setHasKey(Boolean(ok)))
      .catch(() => setHasKey(false));
  }, []);

  const applyPreset = (preset: AiDirectPreset) => {
    setSetting('aiDirectPreset', preset);
    const meta = DIRECT_PRESETS.find((p) => p.id === preset);
    if (meta && meta.baseUrl) {
      setSetting('aiDirectBaseUrl', meta.baseUrl);
      if (!aiDirectModel.trim() || DIRECT_PRESETS.some((p) => p.model === aiDirectModel.trim())) {
        setSetting('aiDirectModel', meta.model);
      }
    }
    setTestResult(null);
  };

  const saveKey = async () => {
    const trimmed = keyInput.trim();
    if (!trimmed) return;
    try {
      await ipc.aiDirectSetKey(trimmed);
      setHasKey(true);
      setKeyInput('');
      notify('API Key 已安全写入系统凭据管理器', 'success');
    } catch (error) {
      notify('保存 API Key 失败：' + String(error), 'error');
    }
  };

  const clearKey = async () => {
    try {
      await ipc.aiDirectDeleteKey();
      setHasKey(false);
      setKeyInput('');
      notify('已清除保存的 API Key', 'info');
    } catch (error) {
      notify('清除 API Key 失败：' + String(error), 'error');
    }
  };

  const testDirect = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await ipc.aiDirectTest(aiDirectBaseUrl.trim(), aiDirectModel.trim() || null);
      setTestResult({ ok: res.ok, message: res.message, models: res.models });
    } catch (error) {
      setTestResult({ ok: false, message: String(error), models: [] });
    } finally {
      setTesting(false);
    }
  };

  const refreshClis = async () => {
    if (detecting) return;
    setDetecting(true);
    try {
      await useAiStore.getState().refreshClis();
    } finally {
      setDetecting(false);
    }
  };

  const restartOpencode = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      await ipc.aiRestartOpencode();
      await useAiStore.getState().loadCatalog('opencode', true);
      notify('已请求重启 OpenCode 服务', 'info');
    } catch (error) {
      notify('重启 OpenCode 失败：' + String(error), 'error');
    } finally {
      setRestarting(false);
    }
  };

  const opencodeStatus =
    opencodeState === null
      ? '尚未启动'
      : opencodeState.ready
        ? '已就绪' +
          (opencodeState.version ? ' · ' + opencodeState.version : '') +
          (opencodeState.port ? ' · 127.0.0.1:' + opencodeState.port : '')
        : opencodeState.error
          ? '启动失败：' + opencodeState.error
          : '未启动（首次使用时自动启动）';

  return (
    <>
      <SettingsGroup
        title="本机 Agent CLI"
        desc="接入本机的 OpenCode / Claude Code / Codex CLI / Kimi Code，并按 CLI 记住默认权限模式"
      >
        <SettingsCard>
          {CLI_ORDER.map((kind) => {
            const info = clis.find((c) => c.kind === kind);
            const installed = Boolean(info?.installed);
            const detectingNow = clis.length === 0;
            const statusText = detectingNow
              ? '检测中…'
              : installed
                ? (info?.version ? 'v' + info.version : '已安装')
                : '未安装';
            const options = permissionOptionsFor(permissionOptionsMap, kind);
            const value = resolvePermissionModeId(kind, permissionOptionsMap, aiPermission[kind]);
            const current = options.find((o) => o.id === value);
            return (
              <div
                key={kind}
                className={
                  'notos-settings-row notos-ai-cli-row' + (installed ? ' is-installed' : '')
                }
              >
                <div className="notos-ai-cli-lead">
                  <span
                    className={'notos-ai-cli-tile' + (installed ? ' is-installed' : '')}
                    aria-hidden="true"
                  >
                    <AgentIcon cli={kind} size={16} />
                  </span>
                  <div className="notos-ai-cli-info">
                    <div className="notos-ai-cli-head">
                      <span className="notos-ai-cli-name">{CLI_LABEL[kind]}</span>
                      <span className={'notos-ai-badge' + (installed ? ' is-ok' : '')}>
                        <span
                          className={'notos-ai-status-dot' + (installed ? ' is-ok' : '')}
                          aria-hidden="true"
                        />
                        {statusText}
                      </span>
                    </div>
                    {info?.exe ? (
                      <code className="notos-ai-cli-path" title={info.exe}>
                        {info.exe}
                      </code>
                    ) : (
                      <div className="notos-ai-cli-sub">{current?.desc ?? ''}</div>
                    )}
                  </div>
                </div>
                <div className="notos-settings-control notos-ai-cli-control">
                  <Select
                    className="notos-select notos-settings-picker notos-ai-perm-picker"
                    ariaLabel={CLI_LABEL[kind] + ' 权限模式'}
                    title={current ? current.label + '：' + current.desc : '权限模式'}
                    value={value}
                    align="end"
                    menuMinWidth={184}
                    menuMaxWidth={308}
                    options={options.map((opt) => ({
                      value: opt.id,
                      label: opt.label,
                      description: opt.desc,
                    }))}
                    onChange={(next) =>
                      setSetting('aiPermission', {
                        ...aiPermission,
                        [kind]: next,
                      })
                    }
                  />
                </div>
              </div>
            );
          })}
          <SettingsRow title="重新检测 CLI" desc="重新扫描 PATH 与常见安装位置">
            <Button onClick={() => void refreshClis()} disabled={detecting}>
              <RefreshCw size={13} />
              {detecting ? '检测中…' : '重新检测'}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="默认与上下文" desc="新建会话与发送消息时的默认偏好">
        <SettingsCard>
          <SettingsRow title="默认 Agent" desc="自动时优先 OpenCode，否则使用首个已安装的 CLI">
            <Select
              className="notos-select notos-settings-picker"
              ariaLabel="默认 Agent"
              value={aiCli ?? ''}
              align="end"
              menuMinWidth={206}
              menuMaxWidth={260}
              options={[
                { value: '', label: '自动（优先 OpenCode）' },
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
              ]}
              onChange={(value) => {
                setSetting('aiCli', isCliKind(value) ? value : null);
              }}
            />
          </SettingsRow>
          <SettingsToggleRow
            title="附带当前文档"
            desc="发消息时把当前打开的文档内容作为上下文一起发送"
            checked={aiIncludeDoc}
            onChange={(checked) => setSetting('aiIncludeDoc', checked)}
          />
          <SettingsToggleRow
            title="附带选中内容"
            desc="编辑器里有选中文字时（含源码模式），把选区内容一并发送"
            checked={aiIncludeSelection}
            onChange={(checked) => setSetting('aiIncludeSelection', checked)}
          />
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup
        title="轻量直连（BYOK / Ollama）"
        desc="可选的 OpenAI 兼容接口直连代理；API Key 仅保存在系统凭据管理器，不落盘明文"
      >
        <SettingsCard>
          <SettingsToggleRow
            title="启用轻量直连"
            desc="开启后可在 AI 面板选择「直连 API」，适合秒级润色、续写或离线 Ollama"
            checked={aiDirectEnabled}
            onChange={(checked) => setSetting('aiDirectEnabled', checked)}
          />
          {aiDirectEnabled ? (
            <>
              <SettingsRow title="服务预设" desc="快捷填充 Base URL 与示例模型名">
                <Select
                  className="notos-select notos-settings-picker"
                  ariaLabel="直连服务预设"
                  value={aiDirectPreset}
                  align="end"
                  options={DIRECT_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
                  onChange={(value) => applyPreset(value as AiDirectPreset)}
                />
              </SettingsRow>
              <SettingsRow stack title="Base URL" desc="OpenAI 兼容根地址，如 http://localhost:11434/v1">
                <input
                  className="notos-input"
                  value={aiDirectBaseUrl}
                  placeholder="https://api.deepseek.com/v1"
                  onChange={(event) => setSetting('aiDirectBaseUrl', event.target.value)}
                />
              </SettingsRow>
              <SettingsRow stack title="模型名称" desc="请求时传给接口的 model 参数">
                <input
                  className="notos-input"
                  value={aiDirectModel}
                  placeholder="如 qwen2.5:7b / deepseek-chat / gpt-4o-mini"
                  onChange={(event) => setSetting('aiDirectModel', event.target.value)}
                />
              </SettingsRow>
              <SettingsRow
                stack
                title="API Key"
                desc={
                  hasKey
                    ? '已安全保存在 Windows 凭据管理器（本地 Ollama 可留空）'
                    : '未保存 API Key（本地 Ollama 可留空）'
                }
              >
                <div className="notos-ai-key-row">
                  <input
                    type="password"
                    className="notos-input"
                    value={keyInput}
                    placeholder={hasKey ? '输入新 Key 以替换…' : 'sk-...'}
                    onChange={(event) => setKeyInput(event.target.value)}
                  />
                  <Button onClick={() => void saveKey()} disabled={!keyInput.trim()}>
                    <KeyRound size={13} />
                    保存
                  </Button>
                  {hasKey ? (
                    <Button onClick={() => void clearKey()} title="从凭据管理器删除">
                      <Trash2 size={13} />
                      清除
                    </Button>
                  ) : null}
                </div>
              </SettingsRow>
              <SettingsRow
                title="连通性测试"
                desc={testResult ? testResult.message : '请求 /models 检测接口连通性与可用模型'}
              >
                <Button onClick={() => void testDirect()} disabled={testing || !aiDirectBaseUrl.trim()}>
                  <RefreshCw size={13} />
                  {testing ? '测试中…' : '测试连接'}
                </Button>
              </SettingsRow>
              {testResult?.models && testResult.models.length > 0 ? (
                <div className="notos-ai-model-chips">
                  {testResult.models.slice(0, 12).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={'notos-ai-model-chip' + (aiDirectModel.trim() === m ? ' is-active' : '')}
                      onClick={() => setSetting('aiDirectModel', m)}
                    >
                      {aiDirectModel.trim() === m ? <Check size={11} /> : null}
                      <span>{m}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              <SettingsToggleRow
                title="行内改写与 /ai 优先使用直连"
                desc="开启后 Ctrl+K 与 /ai 优先走直连以获得更快响应；直连失败时自动回退本机 CLI"
                checked={aiInlineBackend === 'direct-first'}
                onChange={(checked) => setSetting('aiInlineBackend', checked ? 'direct-first' : 'cli')}
              />
            </>
          ) : null}
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="OpenCode 服务" desc="首次使用时自动启动的本地服务">
        <SettingsCard>
          <SettingsRow title="服务状态" desc={opencodeStatus}>
            <Button onClick={() => void restartOpencode()} disabled={restarting}>
              <RefreshCw size={13} />
              {restarting ? '重启中…' : '重启服务'}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>

      <p className="notos-settings-footnote">
        打开工作区时 AI 以工作区根目录为工作目录，单文件模式下以当前文档目录为工作目录。会话记录保存在本机（最多保留最近 30 条）；行内改写强制以只读模式在独立会话中执行，不会写入聊天记录。
      </p>
    </>
  );
}
