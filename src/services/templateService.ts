import { ipc } from './ipc';
import { createDocumentWithContent, ensureText, openPath, refreshTree } from './documentService';
import { useDocumentsStore } from '../stores/documentsStore';
import { findPane, usePanesStore } from '../stores/panesStore';
import { notify } from '../stores/toastStore';
import { promptDialog } from '../stores/dialogStore';
import { joinPath } from '../utils/path';
import type { TemplateMeta } from '../types/ipc';

export interface TemplateItem extends TemplateMeta {
  /** 内置模板直接携带原文；工作区 / 全局模板按需通过 readTemplate 读取。 */
  content?: string;
}

export const BUILTIN_TEMPLATES: TemplateItem[] = [
  {
    id: 'builtin:meeting',
    name: '会议纪要',
    scope: 'builtin',
    path: '',
    content: [
      '---',
      'title: "{{title}}"',
      'date: {{date}}',
      'type: meeting',
      '---',
      '',
      '# {{title}}',
      '',
      '- **时间**：{{datetime}}',
      '- **参会人**：',
      '- **主持 / 记录**：',
      '',
      '## 议题与讨论',
      '',
      '1. ',
      '',
      '## 关键决策',
      '',
      '- ',
      '',
      '## 行动项',
      '',
      '- [ ] 负责人：事项描述（截止日期）',
      '',
    ].join('\n'),
  },
  {
    id: 'builtin:weekly',
    name: '工作周报',
    scope: 'builtin',
    path: '',
    content: [
      '---',
      'title: "{{title}}"',
      'date: {{date}}',
      'type: weekly',
      '---',
      '',
      '# {{title}}',
      '',
      '> 记录周期：{{date}}',
      '',
      '## 本周完成',
      '',
      '- ',
      '',
      '## 下周计划',
      '',
      '- [ ] ',
      '',
      '## 风险与待协调',
      '',
      '- 无',
      '',
    ].join('\n'),
  },
  {
    id: 'builtin:reading',
    name: '读书笔记',
    scope: 'builtin',
    path: '',
    content: [
      '---',
      'title: "{{title}}"',
      'date: {{date}}',
      'author: ""',
      'status: reading',
      '---',
      '',
      '# {{title}}',
      '',
      '## 一句话总结',
      '',
      '',
      '## 核心观点',
      '',
      '1. ',
      '',
      '## 精彩摘录',
      '',
      '> ',
      '',
      '## 启发与行动',
      '',
      '- [ ] ',
      '',
    ].join('\n'),
  },
  {
    id: 'builtin:rfc',
    name: '技术方案',
    scope: 'builtin',
    path: '',
    content: [
      '---',
      'title: "{{title}}"',
      'date: {{date}}',
      'status: draft',
      '---',
      '',
      '# {{title}}',
      '',
      '## 背景与目标',
      '',
      '- **背景**：',
      '- **目标**：',
      '- **非目标**：',
      '',
      '## 架构设计',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[输入] --> B[处理]',
      '  B --> C[输出]',
      '```',
      '',
      '## 接口与数据结构',
      '',
      '| 接口 / 字段 | 说明 | 备注 |',
      '| :--- | :--- | :--- |',
      '|  |  |  |',
      '',
      '## 风险与验证',
      '',
      '- [ ] 单元测试覆盖关键路径',
      '- [ ] 回归验证边界条件',
      '',
    ].join('\n'),
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 渲染模板变量：`{{title}}`、`{{date}}`、`{{time}}`、`{{datetime}}`。 */
export function renderTemplate(raw: string, vars: { title: string; now?: Date }): string {
  const now = vars.now ?? new Date();
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const datetime = `${date} ${time}`;
  const title = vars.title.trim() || '未命名文档';
  return raw
    .replace(/\{\{\s*title\s*\}\}/g, title)
    .replace(/\{\{\s*datetime\s*\}\}/g, datetime)
    .replace(/\{\{\s*date\s*\}\}/g, date)
    .replace(/\{\{\s*time\s*\}\}/g, time);
}

/** 合并工作区模板 → 全局模板 → 内置模板。 */
export async function loadAllTemplates(workspaceRoot: string | null): Promise<TemplateItem[]> {
  try {
    const disk = await ipc.listTemplates(workspaceRoot);
    return [...disk, ...BUILTIN_TEMPLATES];
  } catch {
    return [...BUILTIN_TEMPLATES];
  }
}

/** 获取某个模板的原始 Markdown 内容。 */
export async function getTemplateContent(item: TemplateItem): Promise<string> {
  if (item.scope === 'builtin' || item.content !== undefined) {
    return item.content ?? '';
  }
  return ipc.readTemplate(item.path);
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|]/g, '-').replace(/\.md$/i, '').trim();
  return cleaned || '未命名文档';
}

/** 使用指定模板创建文档（指定 targetDir 时直接落盘为 .md 文件，否则创建未命名草稿）。 */
export async function createDocFromTemplate(
  item: TemplateItem,
  options: { title?: string; targetDir?: string | null } = {},
): Promise<boolean> {
  try {
    const raw = await getTemplateContent(item);
    const title = options.title?.trim() || item.name;
    const rendered = renderTemplate(raw, { title });
    if (options.targetDir) {
      const fileName = sanitizeFilename(title) + '.md';
      const created = await ipc.createEntry(options.targetDir, fileName, 'file');
      await ipc.writeMarkdownAtomic(created, rendered, null);
      await refreshTree();
      await openPath(created);
      notify('已从模板创建：' + fileName, 'success');
      return true;
    }
    createDocumentWithContent(rendered, title);
    notify('已从模板创建文档', 'success');
    return true;
  } catch (error) {
    notify('创建模板文档失败：' + (error instanceof Error ? error.message : String(error)), 'error');
    return false;
  }
}

/** 将当前活动文档另存为全局模板。 */
export async function saveActiveDocAsTemplate(): Promise<boolean> {
  const panes = usePanesStore.getState();
  const leaf = findPane(panes.root, panes.activePaneId);
  const docId = leaf?.activeTabId ?? null;
  if (!docId) {
    notify('请先打开一份文档', 'info');
    return false;
  }
  const session = useDocumentsStore.getState().get(docId);
  const defaultName = session ? session.title.replace(/\.(md|markdown|txt)$/i, '') : '我的模板';
  const picked = await promptDialog('保存为全局模板', '模板可在所有工作区复用，支持 {{title}} / {{date}} / {{time}} 变量。', '输入模板名称', defaultName);
  const name = picked?.trim();
  if (!name) return false;
  try {
    const content = ensureText(docId);
    await ipc.saveGlobalTemplate(name, content);
    notify('已保存模板：' + name, 'success');
    return true;
  } catch (error) {
    notify('保存模板失败：' + (error instanceof Error ? error.message : String(error)), 'error');
    return false;
  }
}

export function previewPathHint(targetDir: string | null, title: string): string {
  if (!targetDir) return '将创建为未命名草稿标签';
  return joinPath(targetDir, sanitizeFilename(title) + '.md');
}
