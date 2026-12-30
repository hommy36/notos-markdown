import { describe, expect, it } from 'vitest';
import { rewriteMarkdownLinksForRename, rewriteRelativeAssetsForMove } from './linkRewrite';

describe('rewriteMarkdownLinksForRename', () => {
  it('同步更新 wikilink（含别名、锚点、相对路径），跳过代码块与行内代码', () => {
    const src = [
      '参见 [[old-note]]、[[old-note|别名]] 和 [[old-note#章节]]。',
      '也支持路径写法 [[docs/old-note#top|文档]]。',
      '行内代码 `[[old-note]]` 不改。',
      '```markdown',
      '[[old-note]]',
      '[x](./old-note.md)',
      '```',
    ].join('\n');

    const res = rewriteMarkdownLinksForRename(
      src,
      'D:/ws/index.md',
      'D:/ws/docs/old-note.md',
      'D:/ws/docs/new-note.md',
      'D:/ws',
    );
    expect(res.count).toBe(4);
    expect(res.text).toContain('[[new-note]]');
    expect(res.text).toContain('[[new-note|别名]]');
    expect(res.text).toContain('[[new-note#章节]]');
    expect(res.text).toContain('[[docs/new-note#top|文档]]');
    expect(res.text).toContain('`[[old-note]]`');
    expect(res.text).toContain('```markdown\n[[old-note]]\n[x](./old-note.md)\n```');
  });

  it('同步更新标准 Markdown 链接（保留 ./ 前缀、%20、锚点与标题），跳过图片', () => {
    const src = [
      '看 [文档](./old%20note.md#sec "标题") 与 [兄弟](../docs/old%20note.md)。',
      '![图片](./old%20note.md)',
      '[外链](https://example.com/old%20note.md)',
    ].join('\n');

    const res = rewriteMarkdownLinksForRename(
      src,
      'D:/ws/docs/a.md',
      'D:/ws/docs/old note.md',
      'D:/ws/docs/new note.md',
      'D:/ws',
    );
    expect(res.count).toBe(2);
    expect(res.text).toContain('[文档](./new%20note.md#sec "标题")');
    expect(res.text).toContain('[兄弟](new%20note.md)');
    expect(res.text).toContain('![图片](./old%20note.md)');
    expect(res.text).toContain('[外链](https://example.com/old%20note.md)');
  });
});

describe('rewriteRelativeAssetsForMove', () => {
  it('同目录重命名不做修改', () => {
    const src = '![图](./assets/a.png)';
    const res = rewriteRelativeAssetsForMove(src, 'D:/ws/a.md', 'D:/ws/b.md');
    expect(res.count).toBe(0);
    expect(res.text).toBe(src);
  });

  it('跨目录移动时重写 Markdown 图片与 HTML img 相对路径', () => {
    const src = [
      '![图](./assets/a.png "t")',
      '<img src="assets/b.svg" alt="b">',
      '![远程](https://example.com/x.png)',
      '`![代码](./assets/c.png)`',
    ].join('\n');

    const res = rewriteRelativeAssetsForMove(src, 'D:/ws/a.md', 'D:/ws/notes/sub/a.md');
    expect(res.count).toBe(2);
    expect(res.text).toContain('![图](../../assets/a.png "t")');
    expect(res.text).toContain('<img src="../../assets/b.svg" alt="b">');
    expect(res.text).toContain('![远程](https://example.com/x.png)');
    expect(res.text).toContain('`![代码](./assets/c.png)`');
  });
});
