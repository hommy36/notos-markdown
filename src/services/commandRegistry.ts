import { useDocumentsStore } from '../stores/documentsStore';
import { useGitStore } from '../stores/gitStore';
import { findPane, usePanesStore } from '../stores/panesStore';
import { useSettingsStore } from '../stores/settingsStore';
import { THEMES, refreshCustomThemes, useThemeStore } from '../stores/themeStore';
import { ipc } from './ipc';
import { closeSidebarPeekImmediate, useUiStore } from '../stores/uiStore';
import {
  closeTab,
  createUntitled,
  openFileDialog,
  openFolderDialog,
  saveDocument,
} from './documentService';
import { exportHtml, exportPdf } from './exportService';
import { getActiveEditor, getSourceView, paneDocKey } from './editorRegistry';
import { openRewriteComposer, openSlashAiGenerate, openSourceRewrite } from './aiRewrite';
import { saveActiveDocAsTemplate } from './templateService';
import { runGitRemoteAction } from './gitService';
import { notify } from '../stores/toastStore';

export interface AppCommand {
  id: string;
  title: string;
  category: string;
  keywords: string[];
  shortcut?: string;
  when?: () => boolean;
  run: () => void | Promise<void>;
}

export interface ShortcutEntry {
  keys: string;
  label: string;
  note?: string;
}

export interface ShortcutGroup {
  id: string;
  title: string;
  items: ShortcutEntry[];
}

/** 快捷键速查表数据源（与 src/app/shortcuts.ts 保持一致）。 */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: 'files',
    title: '文件与标签',
    items: [
      { keys: 'Ctrl+N', label: '新建文档' },
      { keys: 'Ctrl+Alt+N', label: '从模板新建文档' },
      { keys: 'Ctrl+O', label: '打开文件' },
      { keys: 'Ctrl+Shift+O', label: '打开文件夹' },
      { keys: 'Ctrl+S', label: '保存' },
      { keys: 'Ctrl+Shift+S', label: '另存为' },
      { keys: 'Ctrl+W', label: '关闭当前标签' },
      { keys: 'Ctrl+Tab', label: '下一个标签' },
      { keys: 'Ctrl+Shift+Tab', label: '上一个标签' },
    ],
  },
  {
    id: 'view',
    title: '视图与排版',
    items: [
      { keys: 'Ctrl+/', label: '切换编辑 / 源码模式' },
      { keys: 'Ctrl+E', label: '切换编辑 / 阅读模式' },
      { keys: 'Ctrl+\\', label: '显示 / 隐藏侧栏' },
      { keys: 'Ctrl+,', label: '打开设置' },
      { keys: 'F1', label: '快捷键速查表', note: '或 Ctrl+Shift+/' },
    ],
  },
  {
    id: 'nav',
    title: '导航与搜索',
    items: [
      { keys: 'Ctrl+P', label: '快速跳转文件 / 最近' },
      { keys: 'Ctrl+Shift+P', label: '命令面板（或输入 >）' },
      { keys: 'Ctrl+F', label: '文档内查找' },
      { keys: 'Ctrl+H', label: '文档内替换' },
      { keys: 'Ctrl+Shift+F', label: '全库检索' },
      { keys: 'Ctrl+G', label: '关系图谱' },
    ],
  },
  {
    id: 'editor',
    title: '编辑与输入',
    items: [
      { keys: '/', label: '斜杠菜单（含 /ai 生成）' },
      { keys: '[[', label: '双向链接补全' },
      { keys: 'Ctrl+Z / Ctrl+Y', label: '撤销 / 重做' },
      { keys: 'Ctrl+B / Ctrl+I', label: '加粗 / 斜体' },
    ],
  },
  {
    id: 'ai',
    title: 'AI 助手',
    items: [
      { keys: 'Ctrl+Shift+A', label: '显示 / 隐藏 AI 助手' },
      { keys: 'Ctrl+K', label: '行内改写（支持源码模式）' },
      { keys: '@', label: 'AI 输入框引用文件 / 章节 / 检索' },
      { keys: 'Enter / Ctrl+Enter', label: '发送消息 / 接受改写' },
    ],
  },
];

function activeContext() {
  const panes = usePanesStore.getState();
  const leaf = findPane(panes.root, panes.activePaneId);
  const docId = leaf?.activeTabId ?? null;
  const mode = docId ? (leaf?.viewModes[docId] ?? 'edit') : 'edit';
  const session = docId ? useDocumentsStore.getState().documents[docId] : undefined;
  return { panes, paneId: panes.activePaneId, leaf, docId, mode, session };
}

function triggerInlineRewrite(): void {
  const { paneId, docId, mode } = activeContext();
  if (!docId) {
    notify('请先打开一份文档', 'info');
    return;
  }
  if (mode === 'read') {
    notify('阅读模式不支持行内改写，请切换到编辑或源码模式', 'info');
    return;
  }
  if (mode === 'source') {
    const view = getSourceView(paneDocKey(paneId, docId));
    if (view) openSourceRewrite(view, docId, paneId);
    return;
  }
  const editor = getActiveEditor();
  if (!editor) {
    notify('请先聚焦编辑区', 'info');
    return;
  }
  openRewriteComposer(editor, docId, paneId);
}

function triggerSlashAi(preset: 'continue' | 'table' | 'mermaid' | 'math'): void {
  const { paneId, docId, mode } = activeContext();
  if (!docId || mode !== 'edit') {
    notify('请在编辑模式下使用 /ai 生成', 'info');
    return;
  }
  const editor = getActiveEditor();
  if (!editor) {
    notify('请先聚焦编辑区', 'info');
    return;
  }
  openSlashAiGenerate(editor, docId, paneId, preset);
}

/** 构造所有注册命令；`when` 过滤掉当前不可用的上下文命令。 */
export function getAppCommands(): AppCommand[] {
  const hasDoc = () => Boolean(activeContext().docId);
  const hasSavedDoc = () => Boolean(activeContext().session?.path);

  const commands: AppCommand[] = [
    // 文件与模板
    {
      id: 'file.new',
      title: '新建空白文档',
      category: '文件',
      keywords: ['new', 'untitled', 'create', '新建', '文档'],
      shortcut: 'Ctrl+N',
      run: () => {
        createUntitled();
      },
    },
    {
      id: 'file.new-from-template',
      title: '从模板新建文档…',
      category: '文件',
      keywords: ['template', 'new', '模板', '新建'],
      shortcut: 'Ctrl+Alt+N',
      run: () => useUiStore.getState().openTemplatePicker(null),
    },
    {
      id: 'file.save-as-template',
      title: '将当前文档存为全局模板…',
      category: '文件',
      keywords: ['template', 'save', '模板', '保存'],
      when: hasDoc,
      run: () => void saveActiveDocAsTemplate(),
    },
    {
      id: 'file.open',
      title: '打开文件…',
      category: '文件',
      keywords: ['open', 'file', '打开', '文件'],
      shortcut: 'Ctrl+O',
      run: () => void openFileDialog(),
    },
    {
      id: 'file.open-folder',
      title: '打开文件夹…',
      category: '文件',
      keywords: ['open', 'folder', 'workspace', '文件夹', '工作区'],
      shortcut: 'Ctrl+Shift+O',
      run: () => void openFolderDialog(),
    },
    {
      id: 'file.save',
      title: '保存当前文档',
      category: '文件',
      keywords: ['save', '保存'],
      shortcut: 'Ctrl+S',
      when: hasDoc,
      run: () => {
        const { docId } = activeContext();
        if (docId) void saveDocument(docId);
      },
    },
    {
      id: 'file.save-as',
      title: '另存为…',
      category: '文件',
      keywords: ['save as', '另存为'],
      shortcut: 'Ctrl+Shift+S',
      when: hasDoc,
      run: () => {
        const { docId } = activeContext();
        if (docId) void saveDocument(docId, { saveAs: true });
      },
    },
    {
      id: 'file.pin',
      title: '置顶 / 取消置顶当前文档',
      category: '文件',
      keywords: ['pin', 'favorite', 'star', '置顶', '收藏'],
      when: hasSavedDoc,
      run: () => {
        const path = activeContext().session?.path;
        if (!path) return;
        useSettingsStore.getState().togglePinFile(path);
        const nowPinned = useSettingsStore.getState().pinnedFiles.includes(path);
        notify(nowPinned ? '已置顶到收藏' : '已取消置顶', 'info');
      },
    },
    {
      id: 'file.close',
      title: '关闭当前标签',
      category: '文件',
      keywords: ['close', 'tab', '关闭', '标签'],
      shortcut: 'Ctrl+W',
      when: hasDoc,
      run: () => {
        const { paneId, docId } = activeContext();
        if (docId) void closeTab(paneId, docId);
      },
    },
    {
      id: 'file.export-html',
      title: '导出独立 HTML…',
      category: '导出',
      keywords: ['export', 'html', '导出'],
      when: hasDoc,
      run: () => {
        const { docId } = activeContext();
        if (docId) void exportHtml(docId);
      },
    },
    {
      id: 'file.export-pdf',
      title: '打印 / 导出 PDF…',
      category: '导出',
      keywords: ['print', 'pdf', 'export', '打印', '导出'],
      run: () => exportPdf(),
    },

    // 视图与排版
    {
      id: 'view.mode-edit',
      title: '切换到编辑模式',
      category: '视图',
      keywords: ['edit', 'wysiwyg', '编辑', '模式'],
      when: hasDoc,
      run: () => {
        const { panes, paneId, docId } = activeContext();
        if (docId) panes.setViewMode(paneId, docId, 'edit');
      },
    },
    {
      id: 'view.mode-source',
      title: '切换编辑 / 源码模式',
      category: '视图',
      keywords: ['source', 'markdown', 'code', '源码', '模式'],
      shortcut: 'Ctrl+/',
      when: hasDoc,
      run: () => {
        const { panes, paneId, docId, mode } = activeContext();
        if (docId) panes.setViewMode(paneId, docId, mode === 'source' ? 'edit' : 'source');
      },
    },
    {
      id: 'view.mode-read',
      title: '切换编辑 / 阅读模式',
      category: '视图',
      keywords: ['read', 'reader', 'preview', '阅读', '模式'],
      shortcut: 'Ctrl+E',
      when: hasDoc,
      run: () => {
        const { panes, paneId, docId, mode } = activeContext();
        if (docId) panes.setViewMode(paneId, docId, mode === 'read' ? 'edit' : 'read');
      },
    },
    {
      id: 'view.toggle-sidebar',
      title: '显示 / 隐藏侧栏',
      category: '视图',
      keywords: ['sidebar', 'toggle', '侧栏'],
      shortcut: 'Ctrl+\\',
      run: () => {
        closeSidebarPeekImmediate();
        const s = useSettingsStore.getState();
        s.set('sidebarVisible', !s.sidebarVisible);
      },
    },
    {
      id: 'view.sidebar-outline',
      title: '打开章节大纲',
      category: '视图',
      keywords: ['outline', 'toc', '大纲', '目录'],
      run: () => {
        const s = useSettingsStore.getState();
        s.set('sidebarVisible', true);
        s.set('sidebarTab', 'outline');
      },
    },
    {
      id: 'view.split-right',
      title: '向右分屏',
      category: '视图',
      keywords: ['split', 'right', 'pane', '分屏', '左右'],
      when: hasDoc,
      run: () => {
        const { panes, paneId, docId } = activeContext();
        if (docId) panes.split(paneId, docId, 'row');
      },
    },
    {
      id: 'view.split-down',
      title: '向下分屏',
      category: '视图',
      keywords: ['split', 'down', 'pane', '分屏', '上下'],
      when: hasDoc,
      run: () => {
        const { panes, paneId, docId } = activeContext();
        if (docId) panes.split(paneId, docId, 'column');
      },
    },
    {
      id: 'view.focus-mode',
      title: '开关专注模式',
      category: '排版',
      keywords: ['focus', 'mode', '专注'],
      run: () => {
        const s = useSettingsStore.getState();
        const next = !s.focusMode;
        s.set('focusMode', next);
        notify(next ? '已开启专注模式' : '已关闭专注模式', 'info');
      },
    },
    {
      id: 'view.typewriter-mode',
      title: '开关打字机模式',
      category: '排版',
      keywords: ['typewriter', 'center', '打字机'],
      run: () => {
        const s = useSettingsStore.getState();
        const next = !s.typewriterMode;
        s.set('typewriterMode', next);
        notify(next ? '已开启打字机模式' : '已关闭打字机模式', 'info');
      },
    },
    {
      id: 'view.heading-autonumber',
      title: '开关标题自动编号（仅视图）',
      category: '排版',
      keywords: ['heading', 'number', 'auto', '标题', '编号', '自动编号'],
      run: () => {
        const s = useSettingsStore.getState();
        const next = !s.headingAutoNumber;
        s.set('headingAutoNumber', next);
        notify(next ? '已开启标题自动编号' : '已关闭标题自动编号', 'info');
      },
    },

    // 搜索与导航
    {
      id: 'nav.find',
      title: '文档内查找',
      category: '搜索',
      keywords: ['find', 'search', '查找'],
      shortcut: 'Ctrl+F',
      when: hasDoc,
      run: () => useUiStore.getState().openFind(activeContext().paneId),
    },
    {
      id: 'nav.workspace-search',
      title: '全库检索',
      category: '搜索',
      keywords: ['search', 'grep', 'global', '全库', '搜索'],
      shortcut: 'Ctrl+Shift+F',
      run: () => useUiStore.getState().requestSearch(''),
    },
    {
      id: 'nav.graph',
      title: '打开关系图谱',
      category: '导航',
      keywords: ['graph', 'links', '图谱', '关系'],
      shortcut: 'Ctrl+G',
      run: () => useUiStore.getState().toggleGraph(),
    },

    // AI
    {
      id: 'ai.toggle',
      title: '显示 / 隐藏 AI 助手',
      category: 'AI',
      keywords: ['ai', 'chat', 'assistant', '助手'],
      shortcut: 'Ctrl+Shift+A',
      run: () => usePanesStore.getState().toggleAiPane(),
    },
    {
      id: 'ai.rewrite',
      title: 'AI 行内改写',
      category: 'AI',
      keywords: ['ai', 'rewrite', 'polish', '改写', '润色'],
      shortcut: 'Ctrl+K',
      when: hasDoc,
      run: triggerInlineRewrite,
    },
    {
      id: 'ai.continue',
      title: 'AI 续写当前段落',
      category: 'AI',
      keywords: ['ai', 'continue', 'write', '续写'],
      when: hasDoc,
      run: () => triggerSlashAi('continue'),
    },
    {
      id: 'ai.table',
      title: 'AI 生成表格',
      category: 'AI',
      keywords: ['ai', 'table', '表格'],
      when: hasDoc,
      run: () => triggerSlashAi('table'),
    },
    {
      id: 'ai.mermaid',
      title: 'AI 生成 Mermaid 图表',
      category: 'AI',
      keywords: ['ai', 'mermaid', 'diagram', '图表', '流程图'],
      when: hasDoc,
      run: () => triggerSlashAi('mermaid'),
    },
    {
      id: 'ai.math',
      title: 'AI 生成 LaTeX 公式',
      category: 'AI',
      keywords: ['ai', 'math', 'latex', '公式'],
      when: hasDoc,
      run: () => triggerSlashAi('math'),
    },

    // 主题
    ...THEMES.map((theme) => ({
      id: 'theme.' + theme.id,
      title: '切换主题：' + theme.zh,
      category: '主题',
      keywords: ['theme', theme.id, theme.label.toLowerCase(), theme.zh, '主题'],
      run: () => {
        useThemeStore.getState().setTheme(theme.id);
      },
    })),
    ...useThemeStore.getState().customThemes.map((theme) => ({
      id: 'theme.' + theme.id,
      title: '切换主题：' + theme.name,
      category: '主题',
      keywords: ['theme', 'custom', theme.name.toLowerCase(), '主题', '自定义'],
      run: () => {
        useThemeStore.getState().setTheme(theme.id as typeof THEMES[number]['id']);
      },
    })),
    {
      id: 'theme.import-css',
      title: '导入自定义 CSS 主题…',
      category: '主题',
      keywords: ['theme', 'css', 'import', '主题', '导入'],
      run: async () => {
        const meta = await ipc.pickImportThemeCss();
        if (!meta) return;
        await refreshCustomThemes();
        useThemeStore.getState().setTheme(meta.id as typeof THEMES[number]['id']);
        notify('已导入自定义主题：' + meta.name, 'success');
      },
    },
    {
      id: 'theme.open-dir',
      title: '打开自定义主题目录',
      category: '主题',
      keywords: ['theme', 'dir', 'folder', '主题', '目录'],
      run: () => void ipc.openThemesDir().catch((e) => notify('无法打开主题目录：' + String(e), 'error')),
    },
    {
      id: 'assets.manage',
      title: '管理工作区图片 / 清理孤立图片',
      category: '资产',
      keywords: ['assets', 'image', 'orphan', 'clean', '图片', '孤立', '清理', '附件'],
      run: () => useUiStore.getState().openAssetsModal(),
    },
    {
      id: 'file.history',
      title: '查看当前文档本地历史…',
      category: '历史与版本',
      keywords: ['history', 'snapshot', 'restore', '历史', '快照', '恢复', '版本'],
      when: hasSavedDoc,
      run: () => {
        const path = activeContext().session?.path;
        if (path) useUiStore.getState().openHistoryModal(path);
      },
    },
    {
      id: 'git.open',
      title: '打开 Git 更改与同步…',
      category: 'Git',
      keywords: ['git', 'commit', 'status', '提交', '差异', '版本'],
      when: () => useGitStore.getState().isRepo,
      run: () => useUiStore.getState().openGitModal(null),
    },
    {
      id: 'git.diff-current',
      title: '查看当前文档 Git 差异…',
      category: 'Git',
      keywords: ['git', 'diff', 'head', '差异', '对比'],
      when: () => useGitStore.getState().isRepo && hasSavedDoc(),
      run: () => {
        const path = activeContext().session?.path;
        if (path) useUiStore.getState().openGitModal(path);
      },
    },
    {
      id: 'git.pull',
      title: 'Git 拉取（Pull）',
      category: 'Git',
      keywords: ['git', 'pull', 'sync', '拉取', '同步'],
      when: () => useGitStore.getState().isRepo,
      run: () => void runGitRemoteAction('pull'),
    },
    {
      id: 'git.push',
      title: 'Git 推送（Push）',
      category: 'Git',
      keywords: ['git', 'push', 'sync', '推送', '同步'],
      when: () => useGitStore.getState().isRepo,
      run: () => void runGitRemoteAction('push'),
    },

    // 设置与帮助
    {
      id: 'app.settings',
      title: '打开设置',
      category: '应用',
      keywords: ['settings', 'preferences', '设置'],
      shortcut: 'Ctrl+,',
      run: () => useUiStore.getState().setSettingsOpen(true),
    },
    {
      id: 'app.shortcuts',
      title: '快捷键速查表',
      category: '帮助',
      keywords: ['shortcuts', 'keymap', 'help', '快捷键', '帮助'],
      shortcut: 'F1',
      run: () => useUiStore.getState().openShortcuts(),
    },
  ];

  return commands.filter((cmd) => (cmd.when ? cmd.when() : true));
}

/**
 * 纯函数过滤命令列表：支持空格分隔多词匹配标题、分类、关键词与快捷键。
 */
export function filterCommands(commands: AppCommand[], rawQuery: string): AppCommand[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return commands;
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: { cmd: AppCommand; score: number }[] = [];
  for (const cmd of commands) {
    const title = cmd.title.toLowerCase();
    const category = cmd.category.toLowerCase();
    const haystack = [title, category, cmd.shortcut?.toLowerCase() ?? '', ...cmd.keywords].join(' ');
    if (!tokens.every((tok) => haystack.includes(tok))) continue;
    let score = 0;
    if (title.startsWith(q)) score += 100;
    else if (title.includes(q)) score += 60;
    else if (category.includes(q)) score += 30;
    else score += 10;
    scored.push({ cmd, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((item) => item.cmd);
}
