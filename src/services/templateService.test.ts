import { describe, expect, it } from 'vitest';
import { BUILTIN_TEMPLATES, renderTemplate } from './templateService';

describe('renderTemplate', () => {
  it('替换 title / date / time / datetime 占位符', () => {
    const now = new Date(2026, 4, 3, 9, 5);
    const rendered = renderTemplate(
      '# {{title}}\n日期：{{date}}\n时间：{{time}}\n完整：{{ datetime }}',
      { title: '架构评审', now },
    );
    expect(rendered).toBe('# 架构评审\n日期：2026-05-03\n时间：09:05\n完整：2026-05-03 09:05');
  });

  it('空标题回退到未命名文档', () => {
    const now = new Date(2026, 0, 1, 0, 0);
    expect(renderTemplate('标题：{{ title }}', { title: '   ', now })).toBe('标题：未命名文档');
  });

  it('内置模板列表包含 4 份种子模板', () => {
    expect(BUILTIN_TEMPLATES.map((t) => t.name)).toEqual(['会议纪要', '工作周报', '读书笔记', '技术方案']);
  });
});
