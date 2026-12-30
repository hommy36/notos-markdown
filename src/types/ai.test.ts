import { describe, expect, it } from 'vitest';
import { CLI_ORDER, FALLBACK_PERMISSION_OPTIONS, type CliKind } from './ai';

const EXPECTED_IDS: Record<CliKind, string[]> = {
  opencode: ['build', 'plan'],
  claude: ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'],
  codex: ['read-only', 'workspace-write', 'plan', 'danger-full-access'],
  kimi: ['default', 'auto', 'plan', 'yolo'],
  direct: ['plan'],
};

const EXPECTED_LABELS: Record<CliKind, string[]> = {
  opencode: ['构建', '只读规划'],
  claude: ['手动审批', '自动编辑', '只读规划', '自动判断', '全权修改', '不询问'],
  codex: ['只读沙箱', '工作区可写', '只读规划', '全权修改'],
  kimi: ['手动审批', '自动审批', '只读规划', '全权修改'],
  direct: ['纯对话'],
};

const EXPECTED_FULL: Partial<Record<CliKind, string>> = {
  claude: 'bypassPermissions',
  codex: 'danger-full-access',
  kimi: 'yolo',
};

const EXPECTED_DEFAULT: Record<CliKind, string> = {
  opencode: 'build',
  claude: 'acceptEdits',
  codex: 'workspace-write',
  kimi: 'auto',
  direct: 'plan',
};

describe('FALLBACK_PERMISSION_OPTIONS', () => {
  it('keeps native mode ids but shows Chinese labels and descriptions', () => {
    for (const cli of CLI_ORDER) {
      const list = FALLBACK_PERMISSION_OPTIONS[cli];
      expect(list.map((o) => o.id)).toEqual(EXPECTED_IDS[cli]);
      expect(list.map((o) => o.label)).toEqual(EXPECTED_LABELS[cli]);
      for (const opt of list) {
        expect(opt.label).not.toBe(opt.id);
        expect(/[\u4e00-\u9fff]/.test(opt.label)).toBe(true);
        expect(opt.desc.trim().length).toBeGreaterThan(0);
        expect(/[\u4e00-\u9fff]/.test(opt.desc)).toBe(true);
      }
    }
  });

  it('drops the virtual OpenCode full mode', () => {
    expect(FALLBACK_PERMISSION_OPTIONS.opencode.some((o) => o.id === 'full')).toBe(false);
    expect(FALLBACK_PERMISSION_OPTIONS.opencode.some((o) => o.fullAccess)).toBe(false);
  });

  it('marks exactly one default, one plan and the native skip-permission mode', () => {
    for (const cli of CLI_ORDER) {
      const list = FALLBACK_PERMISSION_OPTIONS[cli];
      expect(list.filter((o) => o.default).map((o) => o.id)).toEqual([EXPECTED_DEFAULT[cli]]);
      expect(list.filter((o) => o.plan).map((o) => o.id)).toEqual(['plan']);
      const full = EXPECTED_FULL[cli];
      expect(list.filter((o) => o.fullAccess).map((o) => o.id)).toEqual(full ? [full] : []);
    }
  });

  it('direct backend exposes a single read-only default mode', () => {
    const list = FALLBACK_PERMISSION_OPTIONS.direct;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('plan');
    expect(list[0].label).toBe('纯对话');
    expect(list[0].default).toBe(true);
    expect(list[0].plan).toBe(true);
    expect(list[0].fullAccess).toBe(false);
  });
});
