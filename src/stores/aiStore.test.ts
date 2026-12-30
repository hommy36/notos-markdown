import { describe, expect, it, vi } from 'vitest';
import { formatEffortLabel, resolveEffortInfo, useAiStore } from './aiStore';
import { ipc } from '../services/ipc';
import { useSettingsStore } from './settingsStore';
import type { ChatMessage, CliModelCatalog } from '../types/ai';

describe('resolveEffortInfo', () => {
  it('returns fallback efforts for Claude when default_model is null', () => {
    const catalog: CliModelCatalog = {
      cli: 'claude',
      models: [
        {
          id: 'sonnet',
          name: 'Claude Sonnet',
          provider: 'Anthropic',
          model: null,
          context_limit: null,
          supports_images: true,
          supports_thinking: true,
          efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          default_effort: null,
          description: null,
          is_default: false,
        },
      ],
      default_model: null,
      default_effort: null,
      provider_name: null,
      source: 'test',
      error: null,
    };
    const info = resolveEffortInfo('claude', catalog, '');
    expect(info.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(info.defaultEffort).toBeNull();
  });

  it('returns fallback efforts for headless CLIs before catalog loads', () => {
    expect(resolveEffortInfo('claude', null, '').efforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(resolveEffortInfo('codex', null, '').efforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(resolveEffortInfo('kimi', null, '').efforts).toEqual(['off', 'low', 'high', 'max']);
    expect(resolveEffortInfo('opencode', null, '').efforts).toEqual([]);
  });

  it('returns variants for OpenCode when declared and empty otherwise', () => {
    const catalog: CliModelCatalog = {
      cli: 'opencode',
      models: [
        {
          id: 'p/thinker',
          name: 'Thinker',
          provider: 'p',
          model: 'thinker',
          context_limit: null,
          supports_images: false,
          supports_thinking: true,
          efforts: ['low', 'high'],
          default_effort: 'high',
          description: null,
          is_default: true,
        },
        {
          id: 'p/plain',
          name: 'Plain',
          provider: 'p',
          model: 'plain',
          context_limit: null,
          supports_images: false,
          supports_thinking: false,
          efforts: [],
          default_effort: null,
          description: null,
          is_default: false,
        },
      ],
      default_model: 'p/thinker',
      default_effort: null,
      provider_name: null,
      source: 'test',
      error: null,
    };
    expect(resolveEffortInfo('opencode', catalog, 'p/thinker')).toEqual({
      efforts: ['low', 'high'],
      defaultEffort: 'high',
    });
    expect(resolveEffortInfo('opencode', catalog, 'p/plain')).toEqual({
      efforts: [],
      defaultEffort: null,
    });
  });

  it('formats standard effort labels in Chinese', () => {
    expect(formatEffortLabel('off')).toBe('关闭');
    expect(formatEffortLabel('low')).toBe('低');
    expect(formatEffortLabel('medium')).toBe('中');
    expect(formatEffortLabel('high')).toBe('高');
    expect(formatEffortLabel('xhigh')).toBe('极高');
    expect(formatEffortLabel('max')).toBe('最大');
    expect(formatEffortLabel('custom')).toBe('custom');
  });
});

function makeMsg(id: string, role: 'user' | 'assistant', text: string): ChatMessage {
  return {
    id,
    role,
    created_at: 1,
    completed_at: role === 'assistant' ? 2 : null,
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

describe('aiStore 回合消息顺序保护与直连收尾', () => {
  it('新回合启动后忽略旧 turn_id 迟到的 messages 与 delta', async () => {
    const startSpy = vi.spyOn(ipc, 'aiStartTurn').mockResolvedValue(undefined);
    useSettingsStore.setState({
      aiDirectEnabled: true,
      aiDirectBaseUrl: 'http://localhost:11434/v1',
      aiDirectModel: 'qwen2.5:7b',
      aiIncludeDoc: false,
      aiIncludeSelection: false,
    });
    useAiStore.setState({
      initialized: true,
      clis: [],
      threads: [
        {
          id: 'th-order',
          title: '排序测试',
          cli: 'direct',
          sessionId: null,
          cwd: '',
          createdAt: 1,
          updatedAt: 1,
          messages: [makeMsg('u1', 'user', '第一问'), makeMsg('a1', 'assistant', '第一答')],
        },
      ],
      activeThreadId: 'th-order',
      runtimes: {},
    });

    await useAiStore.getState().sendMessage('第一轮追问');
    const firstTurnId = useAiStore.getState().runtimes['th-order']?.turnId ?? '';
    expect(firstTurnId).toBeTruthy();

    // 结束第一轮（turnToThread 会保留 3 秒）
    useAiStore.getState().handleEvent({
      kind: 'delta',
      turn_id: firstTurnId,
      cli: 'direct',
      message_id: 'a2',
      reasoning: false,
      delta: '第二答',
    });
    useAiStore.getState().handleEvent({
      kind: 'turn_ended',
      turn_id: firstTurnId,
      cli: 'direct',
      outcome: 'succeeded',
      error: null,
    });

    // 验证 direct 流式结束后自动补全 completed_at
    const afterFirst = useAiStore.getState().threads[0].messages;
    expect(afterFirst.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(afterFirst[3].completed_at).not.toBeNull();

    // 紧接着发起第二轮
    await useAiStore.getState().sendMessage('最新提问');
    const secondTurnId = useAiStore.getState().runtimes['th-order']?.turnId ?? '';
    expect(secondTurnId).not.toBe(firstTurnId);

    // 模拟第一轮迟到的 messages 与 delta 事件：不得篡改第二轮消息顺序
    useAiStore.getState().handleEvent({
      kind: 'messages',
      turn_id: firstTurnId,
      cli: 'direct',
      messages: [makeMsg('stale', 'assistant', '迟到旧回复')],
    });
    useAiStore.getState().handleEvent({
      kind: 'delta',
      turn_id: firstTurnId,
      cli: 'direct',
      message_id: 'stale2',
      reasoning: false,
      delta: '迟到流',
    });

    const latest = useAiStore.getState().threads[0].messages;
    expect(latest).toHaveLength(5);
    expect(latest[4].role).toBe('user');
    expect(latest[4].parts[0]).toEqual({ kind: 'text', text: '最新提问' });

    startSpy.mockRestore();
  });
});
