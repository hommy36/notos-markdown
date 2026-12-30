import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => undefined) }));

import { extractTags } from './LinksPanel';

describe('extractTags', () => {
  it('提取正文与 frontmatter 中的标签', () => {
    const md = [
      '---',
      'title: 测试',
      'tags: [项目, "设计/草稿"]',
      '---',
      '',
      '正文 #想法 与 #tag-2。',
    ].join('\n');
    expect(extractTags(md)).toEqual(['项目', '设计/草稿', '想法', 'tag-2']);
  });

  it('支持 frontmatter 列表形式 tags', () => {
    const md = ['---', 'tags:', '  - alpha', '  - #beta', '---', '', '正文'].join('\n');
    expect(extractTags(md)).toEqual(['alpha', 'beta']);
  });

  it('忽略围栏代码块和行内代码里的 # 片段', () => {
    const md = [
      '行内代码 `#not-a-tag` 以及 C# 语言。',
      '',
      '```python',
      '# 注释不是标签',
      '#inside_code',
      '```',
      '',
      '~~~bash',
      '#also_ignored',
      '~~~',
      '',
      '真实标签 #real-tag。',
    ].join('\n');
    expect(extractTags(md)).toEqual(['real-tag']);
  });
});
