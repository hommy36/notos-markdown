import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_RECENT_FILES,
  MAX_RECENT_WORKSPACES,
  migrateSettings,
  useSettingsStore,
} from './settingsStore';

describe('settingsStore 迁移', () => {
  it('保留 v3 合法的侧栏页签', () => {
    expect(migrateSettings({ sidebarTab: 'search' }).sidebarTab).toBe('search');
    expect(migrateSettings({ sidebarTab: 'links' }).sidebarTab).toBe('links');
    expect(migrateSettings({ sidebarTab: 'outline' }).sidebarTab).toBe('outline');
  });

  it('非法页签回退 files', () => {
    expect(migrateSettings({ sidebarTab: 'nope' as never }).sidebarTab).toBe('files');
    expect(migrateSettings({}).sidebarTab).toBe('files');
  });

  it('保留 v1 -> v2 的 windowEffect 迁移', () => {
    expect(migrateSettings({ mica: false }).windowEffect).toBe('none');
    expect(migrateSettings({ mica: true }).windowEffect).toBe('acrylic');
    expect(migrateSettings({ windowEffect: 'mica', mica: false }).windowEffect).toBe('mica');
    expect(migrateSettings({ windowEffect: 'bogus' as never }).windowEffect).toBe('acrylic');
  });

  it('迁移不丢弃其它已保存的设置', () => {
    const migrated = migrateSettings({ readerFontSize: 21, sidebarVisible: false });
    expect(migrated.readerFontSize).toBe(21);
    expect(migrated.sidebarVisible).toBe(false);
    expect(migrated.sidebarHoverPeek).toBe(true);
  });

  it('保留 v4 的 sidebarHoverPeek 显式关闭状态', () => {
    expect(migrateSettings({ sidebarHoverPeek: false }).sidebarHoverPeek).toBe(false);
    expect(migrateSettings({ sidebarHoverPeek: 'nope' as never }).sidebarHoverPeek).toBe(true);
  });

  it('v5 增加 autoSave：默认开启，保留显式关闭', () => {
    expect(migrateSettings({}).autoSave).toBe(true);
    expect(migrateSettings({ autoSave: false }).autoSave).toBe(false);
    expect(migrateSettings({ autoSave: 'nope' as never }).autoSave).toBe(true);
  });

  it('v6 增加 restoreSession：默认开启，保留显式关闭', () => {
    expect(migrateSettings({}).restoreSession).toBe(true);
    expect(migrateSettings({ restoreSession: false }).restoreSession).toBe(false);
    expect(migrateSettings({ restoreSession: 'nope' as never }).restoreSession).toBe(true);
  });

  it('v7 增加 focusMode / typewriterMode：默认关闭，保留显式开启', () => {
    const defaults = migrateSettings({});
    expect(defaults.focusMode).toBe(false);
    expect(defaults.typewriterMode).toBe(false);
    const enabled = migrateSettings({ focusMode: true, typewriterMode: true });
    expect(enabled.focusMode).toBe(true);
    expect(enabled.typewriterMode).toBe(true);
    expect(migrateSettings({ focusMode: 'yes' as never }).focusMode).toBe(false);
    expect(migrateSettings({ typewriterMode: 1 as never }).typewriterMode).toBe(false);
  });

  it('v8 增加 mathSymbolsCollapsed：默认展开，保留显式折叠', () => {
    expect(migrateSettings({}).mathSymbolsCollapsed).toBe(false);
    expect(migrateSettings({ mathSymbolsCollapsed: true }).mathSymbolsCollapsed).toBe(true);
    expect(
      migrateSettings({ mathSymbolsCollapsed: 'yes' as never }).mathSymbolsCollapsed,
    ).toBe(false);
  });

  it('v9 增加 AI 偏好：自动选择 Agent、附带文档与选区', () => {
    const defaults = migrateSettings({});
    expect(defaults.aiCli).toBeNull();
    expect(defaults.aiPermission).toEqual({});
    expect(defaults.aiModel).toEqual({});
    expect(defaults.aiEffort).toEqual({});
    expect(defaults.aiIncludeDoc).toBe(true);
    expect(defaults.aiIncludeSelection).toBe(true);
    expect(defaults.aiLastThreadId).toBeNull();
  });

  it('v9 清洗损坏的 AI 偏好数据并保留合法值', () => {
    const migrated = migrateSettings({
      aiCli: 'bogus' as never,
      aiPermission: { claude: 'full', bogus: 'x', codex: 42, kimi: '' } as never,
      aiModel: { opencode: 'gpt-5', claude: '  ' } as never,
      aiEffort: ['high'] as never,
      aiIncludeDoc: false,
      aiIncludeSelection: 'no' as never,
      aiLastThreadId: '  ',
    });
    expect(migrated.aiCli).toBeNull();
    expect(migrated.aiPermission).toEqual({ claude: 'full' });
    expect(migrated.aiModel).toEqual({ opencode: 'gpt-5' });
    expect(migrated.aiEffort).toEqual({});
    expect(migrated.aiIncludeDoc).toBe(false);
    expect(migrated.aiIncludeSelection).toBe(true);
    expect(migrated.aiLastThreadId).toBeNull();
  });

  it('v9 保留合法的 Agent 与上次线程 id', () => {
    const migrated = migrateSettings({ aiCli: 'kimi', aiLastThreadId: 't-1' });
    expect(migrated.aiCli).toBe('kimi');
    expect(migrated.aiLastThreadId).toBe('t-1');
  });

  it('v10 AI 面板改为窗格布局：迁移时丢弃旧的 aiPanelOpen 字段', () => {
    const migrated = migrateSettings({ aiCli: 'kimi', aiPanelOpen: true, aiLastThreadId: 't-1' }) as unknown as Record<string, unknown>;
    expect(migrated.aiCli).toBe('kimi');
    expect(migrated.aiLastThreadId).toBe('t-1');
    expect('aiPanelOpen' in migrated).toBe(false);
    expect(migrateSettings({}).aiCli).toBeNull();
  });

  it('v11 增加最近工作区/文档、置顶、标题编号与直连默认值及数据清洗', () => {
    const defaults = migrateSettings({});
    expect(defaults.recentWorkspaces).toEqual([]);
    expect(defaults.recentFiles).toEqual([]);
    expect(defaults.pinnedFiles).toEqual([]);
    expect(defaults.headingAutoNumber).toBe(false);
    expect(defaults.aiDirectEnabled).toBe(false);
    expect(defaults.aiDirectPreset).toBe('ollama');
    expect(defaults.aiDirectBaseUrl).toBe('http://localhost:11434/v1');
    expect(defaults.aiDirectModel).toBe('');
    expect(defaults.aiInlineBackend).toBe('cli');

    const cleaned = migrateSettings({
      recentWorkspaces: [
        { path: 'D:/Notes/', name: '', openedAt: 10 },
        { path: 'd:\\notes', name: 'dup', openedAt: 20 },
        { path: '', name: 'bad' },
      ] as never,
      recentFiles: [{ path: 'D:/a.md', name: 'a.md', openedAt: Number.NaN }] as never,
      pinnedFiles: ['D:/p.md', 'd:\\p.md', '  ', 123] as never,
      headingAutoNumber: 'yes' as never,
      aiDirectEnabled: true,
      aiDirectPreset: 'invalid' as never,
      aiDirectBaseUrl: '  ',
      aiDirectModel: ' deepseek-chat ',
      aiInlineBackend: 'direct-first',
    });
    expect(cleaned.recentWorkspaces).toEqual([{ path: 'D:\\Notes', name: 'Notes', openedAt: 10 }]);
    expect(cleaned.recentFiles).toEqual([{ path: 'D:\\a.md', name: 'a.md', openedAt: 0 }]);
    expect(cleaned.pinnedFiles).toEqual(['D:\\p.md']);
    expect(cleaned.headingAutoNumber).toBe(false);
    expect(cleaned.aiDirectEnabled).toBe(true);
    expect(cleaned.aiDirectPreset).toBe('ollama');
    expect(cleaned.aiDirectBaseUrl).toBe('http://localhost:11434/v1');
    expect(cleaned.aiDirectModel).toBe('deepseek-chat');
    expect(cleaned.aiInlineBackend).toBe('direct-first');
  });
});

describe('settingsStore 最近记录与置顶操作', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      recentWorkspaces: [],
      recentFiles: [],
      pinnedFiles: [],
    });
  });

  it('recordRecentWorkspace / recordRecentFile 支持大小写去重、置前与上限截断', () => {
    const store = useSettingsStore.getState();
    for (let i = 0; i < MAX_RECENT_WORKSPACES + 3; i += 1) {
      store.recordRecentWorkspace(`D:\\ws\\dir-${i}`);
    }
    expect(useSettingsStore.getState().recentWorkspaces).toHaveLength(MAX_RECENT_WORKSPACES);
    store.recordRecentWorkspace('d:/ws/DIR-3/');
    const ws = useSettingsStore.getState().recentWorkspaces;
    expect(ws[0].path).toBe('d:\\ws\\DIR-3');
    expect(ws.filter((item) => item.path.toLowerCase() === 'd:\\ws\\dir-3')).toHaveLength(1);

    for (let i = 0; i < MAX_RECENT_FILES + 4; i += 1) {
      store.recordRecentFile(`D:\\docs\\f-${i}.md`);
    }
    expect(useSettingsStore.getState().recentFiles).toHaveLength(MAX_RECENT_FILES);
    store.removeRecentWorkspace('D:\\WS\\dir-3');
    expect(useSettingsStore.getState().recentWorkspaces.some((w) => w.path.toLowerCase().endsWith('dir-3'))).toBe(false);
    store.removeRecentFile(`d:\\docs\\f-${MAX_RECENT_FILES + 3}.md`);
    expect(useSettingsStore.getState().recentFiles).toHaveLength(MAX_RECENT_FILES - 1);
    store.clearRecents();
    expect(useSettingsStore.getState().recentWorkspaces).toEqual([]);
    expect(useSettingsStore.getState().recentFiles).toEqual([]);
  });

  it('togglePinFile 支持大小写不敏感的置顶与取消置顶', () => {
    const store = useSettingsStore.getState();
    store.togglePinFile('D:/Notes/a.md');
    expect(useSettingsStore.getState().pinnedFiles).toEqual(['D:\\Notes\\a.md']);
    store.togglePinFile('d:\\notes\\A.md');
    expect(useSettingsStore.getState().pinnedFiles).toEqual([]);
  });

  it('v12 增加图床默认配置、字体与主题微调并清洗非法颜色', () => {
    const defaults = migrateSettings({});
    expect(defaults.imageUploader).toBe('local');
    expect(defaults.picgoEndpoint).toBe('http://127.0.0.1:36677/upload');
    expect(defaults.s3Region).toBe('auto');
    expect(defaults.s3ForcePathStyle).toBe(true);
    expect(defaults.fontSans).toBe('');
    expect(defaults.themeTweaks).toEqual({});

    const cleaned = migrateSettings({
      imageUploader: 'invalid' as never,
      s3ForcePathStyle: false,
      fontMono: ' Fira Code ',
      themeTweaks: {
        accent: '#4F6BED',
        canvas: 'javascript:bad',
        surface: '#fff',
        text: '#12345',
      } as never,
    });
    expect(cleaned.imageUploader).toBe('local');
    expect(cleaned.s3ForcePathStyle).toBe(false);
    expect(cleaned.fontMono).toBe('Fira Code');
    expect(cleaned.themeTweaks).toEqual({
      accent: '#4f6bed',
      surface: '#fff',
    });
  });

  it('v13 增加本地历史快照保留策略并夹紧越界数值', () => {
    const defaults = migrateSettings({});
    expect(defaults.historyEnabled).toBe(true);
    expect(defaults.historyMaxSnapshots).toBe(50);
    expect(defaults.historyMaxDays).toBe(30);

    const clamped = migrateSettings({
      historyEnabled: false,
      historyMaxSnapshots: 999,
      historyMaxDays: 0,
    });
    expect(clamped.historyEnabled).toBe(false);
    expect(clamped.historyMaxSnapshots).toBe(200);
    expect(clamped.historyMaxDays).toBe(1);

    const lowAndInvalid = migrateSettings({
      historyEnabled: 'nope' as never,
      historyMaxSnapshots: 2,
      historyMaxDays: Number.NaN,
    });
    expect(lowAndInvalid.historyEnabled).toBe(true);
    expect(lowAndInvalid.historyMaxSnapshots).toBe(5);
    expect(lowAndInvalid.historyMaxDays).toBe(30);
  });
});
