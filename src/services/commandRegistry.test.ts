import { describe, expect, it } from 'vitest';
import { filterCommands, type AppCommand } from './commandRegistry';

const noop = () => undefined;

const SAMPLE: AppCommand[] = [
  { id: 'theme.paper', title: '切换主题：纸感浅色', category: '主题', keywords: ['theme', 'paper', 'light'], run: noop },
  { id: 'file.template', title: '从模板新建文档…', category: '文件', keywords: ['template', 'new'], shortcut: 'Ctrl+Alt+N', run: noop },
  { id: 'view.number', title: '开关标题自动编号（仅视图）', category: '排版', keywords: ['heading', 'number', 'auto'], run: noop },
  { id: 'ai.continue', title: 'AI 续写当前段落', category: 'AI', keywords: ['ai', 'continue'], run: noop },
];

describe('filterCommands', () => {
  it('空查询返回全部命令', () => {
    expect(filterCommands(SAMPLE, '')).toEqual(SAMPLE);
    expect(filterCommands(SAMPLE, '   ')).toEqual(SAMPLE);
  });

  it('支持多词中英文关键词与快捷键匹配', () => {
    expect(filterCommands(SAMPLE, 'template 文件').map((c) => c.id)).toEqual(['file.template']);
    expect(filterCommands(SAMPLE, 'heading 编号').map((c) => c.id)).toEqual(['view.number']);
    expect(filterCommands(SAMPLE, 'ctrl+alt+n').map((c) => c.id)).toEqual(['file.template']);
  });

  it('标题前缀匹配排在分类/关键词匹配之前', () => {
    const list: AppCommand[] = [
      { id: 'cat', title: '打开设置', category: 'AI', keywords: ['settings'], run: noop },
      { id: 'sub', title: '使用 AI 改写', category: '编辑', keywords: ['ai'], run: noop },
      { id: 'prefix', title: 'AI 续写', category: 'AI', keywords: ['ai'], run: noop },
    ];
    expect(filterCommands(list, 'ai').map((c) => c.id)).toEqual(['prefix', 'sub', 'cat']);
  });
});
