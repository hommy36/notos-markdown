import { describe, expect, it } from 'vitest';
import { formatEffortLabel, resolveEffortInfo } from './aiStore';
import type { CliModelCatalog } from '../types/ai';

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
