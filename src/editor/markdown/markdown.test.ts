import { describe, expect, it } from 'vitest';
import { Fragment } from '@tiptap/pm/model';
import type { Node as PMNode } from '@tiptap/pm/model';
import { createSchema } from '../schema/extensions';
import { parseMarkdown } from './parse';
import { serializeDoc } from './serialize';
import { detectDocStyle } from './docStyle';
import { sanitizeHtml } from './sanitize';
import { pmPosToTextOffset, textOffsetToPmPos } from './textMap';

const fixtures = import.meta.glob('./__fixtures__/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const FIXTURES = [
  'table.md',
  'task-list.md',
  'blockquote.md',
  'callouts.md',
  'math.md',
  'mermaid.md',
  'code-block.md',
  'image.md',
  'wikilink.md',
  'tag.md',
  'highlight.md',
  'frontmatter.md',
  'html.md',
  'unknown.md',
  'crlf.md',
  'bom.md',
  'no-final-newline.md',
  'mixed.md',
];

function readFixture(name: string): string {
  const value = fixtures[`./__fixtures__/${name}`];
  if (value === undefined) throw new Error(`缺少 fixture: ${name}`);
  return value;
}

const schema = createSchema();

describe('createSchema', () => {
  it('能成功构建 schema', () => {
    expect(schema).toBeTruthy();
    expect(schema.nodes.doc).toBeTruthy();
    expect(schema.nodes.paragraph).toBeTruthy();
    expect(schema.nodes.callout).toBeTruthy();
    expect(schema.nodes.mathBlock).toBeTruthy();
    expect(schema.nodes.mermaid).toBeTruthy();
    expect(schema.nodes.frontmatter).toBeTruthy();
    expect(schema.nodes.htmlBlock).toBeTruthy();
    expect(schema.nodes.rawBlock).toBeTruthy();
    expect(schema.nodes.toc).toBeTruthy();
    expect(schema.nodes.wikilink).toBeTruthy();
    expect(schema.nodes.tag).toBeTruthy();
    expect(schema.nodes.image).toBeTruthy();
    expect(schema.nodes.codeBlock).toBeTruthy();
    expect(schema.nodes.htmlComment).toBeTruthy();
    expect(schema.nodes.footnoteReference).toBeTruthy();
    expect(schema.nodes.footnoteDefinition).toBeTruthy();
    expect(schema.marks.highlight).toBeTruthy();
  });

  it('parseMarkdown 不抛错', () => {
    for (const name of FIXTURES) {
      expect(() => parseMarkdown(readFixture(name), schema)).not.toThrow();
    }
  });
});

describe('往返一致性', () => {
  it.each(FIXTURES)('%s 未编辑时字节一致', (name) => {
    const text = readFixture(name);
    const parsed = parseMarkdown(text, schema);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(text);
  });

  it('CRLF 文件保持 CRLF', () => {
    const text = readFixture('crlf.md');
    expect(text.includes('\r\n')).toBe(true);
    const parsed = parseMarkdown(text, schema);
    expect(parsed.style.eol).toBe('crlf');
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(text);
    expect(result.text.includes('\r\n')).toBe(true);
  });

  it('BOM 文件保持 BOM', () => {
    const text = readFixture('bom.md');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const parsed = parseMarkdown(text, schema);
    expect(parsed.style.bom).toBe(true);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text.charCodeAt(0)).toBe(0xfeff);
    expect(result.text).toBe(text);
  });

  it('无末尾换行的文件保持无末尾换行', () => {
    const text = readFixture('no-final-newline.md');
    const parsed = parseMarkdown(text, schema);
    expect(parsed.style.finalNewline).toBe(false);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(text);
    expect(result.text.endsWith('\n')).toBe(false);
  });
});

describe('回归：文档中间的 Callout', () => {
  const CALLOUT_IN_MIDDLE = [
    '# 标题',
    '',
    '第一段。',
    '',
    '- 列表项 A',
    '',
    '> [!NOTE] 提示',
    '> 提示正文',
    '',
    '```ts',
    'const a = 1;',
    '```',
    '',
  ].join('\n');

  it('未编辑时字节一致', () => {
    const parsed = parseMarkdown(CALLOUT_IN_MIDDLE, schema);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(CALLOUT_IN_MIDDLE);
  });

  it('顶层块快照覆盖整篇原文且不重叠', () => {
    const parsed = parseMarkdown(CALLOUT_IN_MIDDLE, schema);
    const rawSlices = parsed.snapshots.map((snapshot) => snapshot.rawSlice);
    expect(rawSlices.join('')).toBe(CALLOUT_IN_MIDDLE);

    // callout 块的快照不能从文档开头开始
    const calloutIndex = parsed.snapshots.findIndex((snapshot) =>
      snapshot.rawSlice.includes('[!NOTE]'),
    );
    expect(calloutIndex).toBeGreaterThan(0);
    expect(parsed.snapshots[calloutIndex]!.rawSlice.startsWith('# 标题')).toBe(false);
  });

  it('只改 Callout 之外的段落时，Callout 原样保留', () => {
    const parsed = parseMarkdown(CALLOUT_IN_MIDDLE, schema);
    const doc = parsed.doc;
    const target = doc.child(1);
    const edited = doc.copy(
      doc.content.replaceChild(
        1,
        schema.nodes.paragraph.create(
          { blockKey: target.attrs.blockKey },
          schema.text('改过的段落'),
        ),
      ),
    );
    const result = serializeDoc(edited, parsed.snapshots, parsed.style);
    expect(result.text).toContain('> [!NOTE] 提示\n> 提示正文');
    expect(result.text).toContain('# 标题');
    expect(result.text).toContain('- 列表项 A');
    expect(result.text).toContain('改过的段落');
    expect(result.text).not.toContain('第一段。');
  });
});

describe('脏块复用', () => {
  it('只改一个段落时其余顶层块原样保留', () => {
    const text = '# 标题\n\n第一段\n\n第二段\n';
    const parsed = parseMarkdown(text, schema);
    const doc = parsed.doc;
    const target = doc.child(1);
    const edited = doc.copy(
      doc.content.replaceChild(
        1,
        schema.nodes.paragraph.create(
          { blockKey: target.attrs.blockKey },
          schema.text('改过的段落'),
        ),
      ),
    );
    const result = serializeDoc(edited, parsed.snapshots, parsed.style);
    expect(result.text).toBe('# 标题\n\n改过的段落\n\n第二段\n');
  });

  it('未改动的块复用原始 rawSlice', () => {
    const text = '# 标题\n\n第一段\n\n第二段\n';
    const parsed = parseMarkdown(text, schema);
    expect(parsed.snapshots.length).toBe(3);
    expect(parsed.snapshots[0]!.rawSlice).toBe('# 标题\n\n');
    expect(parsed.snapshots[1]!.rawSlice).toBe('第一段\n\n');
    expect(parsed.snapshots[2]!.rawSlice).toBe('第二段\n');
  });

  it('每个顶层块都有 blockKey', () => {
    const parsed = parseMarkdown(readFixture('mixed.md'), schema);
    const keys: string[] = [];
    parsed.doc.forEach((child) => {
      keys.push(String(child.attrs.blockKey));
    });
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('新增块使用默认分隔符', () => {
    const text = '第一段\n';
    const parsed = parseMarkdown(text, schema);
    const doc = parsed.doc;
    const added = schema.nodes.paragraph.create(null, schema.text('新增段'));
    const next = doc.copy(doc.content.append(Fragment.from(added)));
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toBe('第一段\n\n新增段\n');
  });

  it('末尾的空段落只是光标占位，不写回 Markdown', () => {
    const text = '# 标题\n\n```python\ndef f():\n    return 1\n```\n';
    const parsed = parseMarkdown(text, schema);
    const doc = parsed.doc;
    const placeholder = schema.nodes.paragraph.create();
    const next = doc.copy(doc.content.append(Fragment.from(placeholder)));
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toBe(text);
  });

  it('在末尾占位段落里输入内容后正常写回，不留多余空行', () => {
    const text = '# 标题\n\n正文\n';
    const parsed = parseMarkdown(text, schema);
    const doc = parsed.doc;
    const added = schema.nodes.paragraph.create(null, schema.text('新段'));
    const next = doc.copy(doc.content.append(Fragment.from(added)));
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toBe('# 标题\n\n正文\n\n新段\n');
  });

  it('只有空段落的文档序列化为空字符串', () => {
    const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create());
    const style = detectDocStyle('');
    const result = serializeDoc(doc, [], style);
    expect(result.text).toBe('');
  });
});

describe('语法覆盖', () => {
  it('表格带对齐信息', () => {
    const parsed = parseMarkdown(readFixture('table.md'), schema);
    const table = parsed.doc.child(0);
    expect(table.type.name).toBe('table');
    const header = table.child(0);
    expect(header.child(0).attrs.align).toBe('left');
    expect(header.child(1).attrs.align).toBe('center');
    expect(header.child(2).attrs.align).toBe('right');
  });

  it('任务列表带 checked', () => {
    const parsed = parseMarkdown(readFixture('task-list.md'), schema);
    const list = parsed.doc.child(0);
    expect(list.type.name).toBe('taskList');
    expect(list.child(0).attrs.checked).toBe(false);
    expect(list.child(1).attrs.checked).toBe(true);
  });

  it('Callout 解析类型 / 标题 / 折叠', () => {
    const parsed = parseMarkdown(readFixture('callouts.md'), schema);
    const kinds = parsed.doc.children.map((child) => child.attrs.calloutType);
    expect(kinds).toEqual(['note', 'tip', 'warning', 'note']);
    expect(parsed.doc.child(0).attrs.title).toBe('提示');
    expect(parsed.doc.child(2).attrs.collapsed).toBe(true);
    expect(parsed.doc.child(3).attrs.calloutType).toBe('note');
  });

  it('公式节点', () => {
    const parsed = parseMarkdown(readFixture('math.md'), schema);
    const names = parsed.doc.children.map((child) => child.type.name);
    expect(names).toContain('paragraph');
    expect(names).toContain('mathBlock');
    const paragraph = parsed.doc.child(0);
    const inline = paragraph.content.content[1] as PMNode;
    expect(inline.type.name).toBe('mathInline');
    expect(inline.attrs.latex).toBe('E = mc^2');
  });

  it('Mermaid 代码块转成 mermaid 节点', () => {
    const parsed = parseMarkdown(readFixture('mermaid.md'), schema);
    const node = parsed.doc.child(0);
    expect(node.type.name).toBe('mermaid');
    expect(String(node.attrs.code)).toContain('graph TD');
  });

  it('代码块保留语言与 meta', () => {
    const parsed = parseMarkdown(readFixture('code-block.md'), schema);
    const first = parsed.doc.child(0);
    expect(first.type.name).toBe('codeBlock');
    expect(first.attrs.lang).toBe('js');
    expect(first.attrs.meta).toBe('title=app.js');
  });

  it('图片保留相对路径与 alt', () => {
    const parsed = parseMarkdown(readFixture('image.md'), schema);
    const image = parsed.doc.child(0);
    expect(image.type.name).toBe('image');
    expect(image.attrs.src).toBe('assets/pic.png');
    expect(image.attrs.alt).toBe('示例图片');
  });

  it('wikilink / tag / highlight', () => {
    const parsed = parseMarkdown(readFixture('wikilink.md'), schema);
    const inline = parsed.doc.child(0).content.content[1] as PMNode;
    expect(inline.type.name).toBe('wikilink');
    expect(inline.attrs.target).toBe('目标页面');

    const tagged = parseMarkdown(readFixture('tag.md'), schema).doc.child(0);
    const tagNode = tagged.content.content[1] as PMNode;
    expect(tagNode.type.name).toBe('tag');
    expect(tagNode.attrs.name).toBe('标签');

    const highlighted = parseMarkdown(readFixture('highlight.md'), schema).doc.child(0);
    const marked = highlighted.content.content[1] as PMNode;
    expect(marked.type.name).toBe('text');
    expect(marked.marks.map((mark) => mark.type.name)).toContain('highlight');
  });

  it('frontmatter 单独成块', () => {
    const parsed = parseMarkdown(readFixture('frontmatter.md'), schema);
    expect(parsed.doc.child(0).type.name).toBe('frontmatter');
    expect(String(parsed.doc.child(0).attrs.yaml)).toContain('title: 测试文档');
  });

  it('原始 HTML 保留原文', () => {
    const parsed = parseMarkdown(readFixture('html.md'), schema);
    expect(parsed.doc.child(0).type.name).toBe('htmlBlock');
    expect(String(parsed.doc.child(0).attrs.html)).toContain('<div class="note">');
  });

  it('未覆盖语法降级为 rawBlock', () => {
    const parsed = parseMarkdown(readFixture('unknown.md'), schema);
    expect(parsed.doc.child(0).type.name).toBe('rawBlock');
    expect(String(parsed.doc.child(0).attrs.raw)).toContain('[ref]: https://example.com');
  });
});

describe('序列化形态', () => {
  it('highlight / wikilink / tag / callout / mermaid', () => {
    const style = detectDocStyle('');
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '高亮', marks: [{ type: 'highlight' }] },
            { type: 'text', text: ' ' },
            { type: 'wikilink', attrs: { target: '目标', alias: '别名' } },
            { type: 'text', text: ' ' },
            { type: 'tag', attrs: { name: '标签' } },
          ],
        },
        {
          type: 'callout',
          attrs: { calloutType: 'warning', title: '注意', collapsed: true },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
          ],
        },
        { type: 'mermaid', attrs: { code: 'graph TD\n  A --> B' } },
      ],
    });

    const result = serializeDoc(doc, [], style);
    expect(result.text).toContain('==高亮==');
    expect(result.text).toContain('[[目标|别名]]');
    expect(result.text).toContain('#标签');
    expect(result.text).toContain('> [!warning]- 注意');
    expect(result.text).toContain('> 正文');
    expect(result.text).toContain('```mermaid');
  });

  it('rawBlock 降级保留原始片段', () => {
    const style = detectDocStyle('');
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [{ type: 'rawBlock', attrs: { raw: '[ref]: https://example.com' } }],
    });
    const result = serializeDoc(doc, [], style);
    expect(result.text).toContain('[ref]: https://example.com');
  });

  it('修改含链接的段落时保留 href 与 title 且不合并相邻不同链接', () => {
    const style = detectDocStyle('');
    const text = '点击 [A](https://a.com "甲")[B](https://b.com "乙") 原文\n';
    const parsed = parseMarkdown(text, schema);
    const para = parsed.doc.child(0);
    const updatedContent = para.content.cut(0, para.content.size - 2).append(Fragment.from(schema.text('已改')));
    const nextDoc = parsed.doc.copy(Fragment.from(para.copy(updatedContent)));
    const result = serializeDoc(nextDoc, parsed.snapshots, style);
    expect(result.text).toContain('[A](https://a.com "甲")');
    expect(result.text).toContain('[B](https://b.com "乙")');
    expect(result.text).toContain('已改');
  });

  it('把首块拖拽到末尾后序列化保持块间换行不粘连', () => {
    const text = '# 第一段\n\n第二段\n';
    const parsed = parseMarkdown(text, schema);
    const first = parsed.doc.child(0);
    const second = parsed.doc.child(1);
    const reordered = parsed.doc.copy(Fragment.fromArray([second, first]));
    const result = serializeDoc(reordered, parsed.snapshots, parsed.style);
    expect(result.text).toBe('第二段\n\n# 第一段\n');
  });

  it('tableCell 含多段落时不丢失第二段', () => {
    const style = detectDocStyle('');
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: '列' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: '第一行' }] },
                    { type: 'paragraph', content: [{ type: 'text', text: '第二行' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    const result = serializeDoc(doc, [], style);
    expect(result.text).toContain('第一行');
    expect(result.text).toContain('第二行');
  });
});

describe('detectDocStyle', () => {
  it('探测项目符号 / 强调符 / 围栏', () => {
    const style = detectDocStyle('* item\n\n_emph_ and __strong__\n\n~~~js\ncode\n~~~\n');
    expect(style.bullet).toBe('*');
    expect(style.emphasis).toBe('_');
    expect(style.strong).toBe('__');
    expect(style.fence).toBe('~');
    expect(style.fenceLength).toBe(3);
  });

  it('探测 eol / bom / 末尾换行', () => {
    expect(detectDocStyle('a\r\nb\r\n').eol).toBe('crlf');
    expect(detectDocStyle('a\nb\n').eol).toBe('lf');
    expect(detectDocStyle('\uFEFFa').bom).toBe(true);
    expect(detectDocStyle('a').bom).toBe(false);
    expect(detectDocStyle('a\n').finalNewline).toBe(true);
    expect(detectDocStyle('a').finalNewline).toBe(false);
  });

  it('探测有序列表标记与分隔线', () => {
    expect(detectDocStyle('1. one\n').orderedMarker).toBe('.');
    expect(detectDocStyle('1) one\n').orderedMarker).toBe(')');
    expect(detectDocStyle('***\n').thematicBreak).toBe('***');
    expect(detectDocStyle('___\n').thematicBreak).toBe('___');
  });

  it('探测不到时使用默认值', () => {
    const style = detectDocStyle('');
    expect(style.bullet).toBe('-');
    expect(style.orderedMarker).toBe('.');
    expect(style.emphasis).toBe('*');
    expect(style.strong).toBe('**');
    expect(style.fence).toBe('`');
    expect(style.fenceLength).toBe(3);
    expect(style.thematicBreak).toBe('---');
    expect(style.listIndent).toBe(2);
    expect(style.eol).toBe('lf');
    expect(style.bom).toBe(false);
    expect(style.tablePadding).toBe(true);
  });
});

describe('textMap', () => {
  it('双向映射落在合理范围', () => {
    const text = readFixture('mixed.md');
    const parsed = parseMarkdown(text, schema);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.anchors.length).toBeGreaterThan(0);

    for (const anchor of result.anchors) {
      expect(anchor.pmPos).toBeGreaterThanOrEqual(0);
      expect(anchor.pmPos).toBeLessThanOrEqual(parsed.doc.content.size);
      expect(anchor.textOffset).toBeGreaterThanOrEqual(0);
      expect(anchor.textOffset).toBeLessThanOrEqual(result.text.length);
    }

    const first = result.anchors[0]!;
    const offset = pmPosToTextOffset(result.anchors, first.pmPos, result.text.length);
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThanOrEqual(result.text.length);

    const pos = textOffsetToPmPos(result.anchors, first.textOffset, parsed.doc.content.size);
    expect(pos).toBeGreaterThanOrEqual(0);
    expect(pos).toBeLessThanOrEqual(parsed.doc.content.size);
  });

  it('空 anchors 时夹紧到范围', () => {
    expect(pmPosToTextOffset([], 100, 10)).toBe(10);
    expect(textOffsetToPmPos([], 100, 10)).toBe(10);
  });

  it('相同 textOffset 锚点不发生除零 NaN', () => {
    const anchors = [
      { pmPos: 5, textOffset: 10 },
      { pmPos: 9, textOffset: 10 },
    ];
    expect(textOffsetToPmPos(anchors, 10, 50)).toBe(5);
  });
});

describe('sanitizeHtml', () => {
  it('剥离 script 标签', () => {
    const result = sanitizeHtml('<p>ok</p><script>alert(1)</script>');
    expect(result).toContain('<p>ok</p>');
    expect(result.toLowerCase()).not.toContain('<script');
    expect(result).not.toContain('alert(1)');
  });

  it('剥离 on* 事件属性', () => {
    const result = sanitizeHtml('<div onclick="steal()">x</div>');
    expect(result.toLowerCase()).not.toContain('onclick');
    expect(result).toContain('x');
  });

  it('剥离 javascript: URL', () => {
    const result = sanitizeHtml('<a href="javascript:alert(1)">link</a>');
    expect(result.toLowerCase()).not.toContain('javascript:');
  });

  it('保留常见安全标签', () => {
    const result = sanitizeHtml('<mark>hi</mark><kbd>k</kbd><sub>s</sub><sup>p</sup><details><summary>d</summary></details>');
    expect(result).toContain('<mark>hi</mark>');
    expect(result).toContain('<kbd>k</kbd>');
    expect(result).toContain('<sub>s</sub>');
    expect(result).toContain('<sup>p</sup>');
    expect(result).toContain('<details>');
    expect(result).toContain('<summary>d</summary>');
  });

  it('保留表格与 style 中的安全属性', () => {
    const result = sanitizeHtml('<table><tr><td align="center">c</td></tr></table>');
    expect(result).toContain('<table>');
    expect(result).toContain('align="center"');
  });

  it('不误删正文文本里的 onclick 字样且拒绝未列标签', () => {
    const result = sanitizeHtml('<p>示例 onclick="x" 文本</p><iframe src="https://evil.test"></iframe>');
    expect(result).toContain('onclick="x"');
    expect(result.toLowerCase()).not.toContain('<iframe');
  });
});


describe('行内图片', () => {
  it('段落里的图片解析为 imageInline，独占一段仍提升为块级 image', () => {
    const parsed = parseMarkdown('前文 ![小图](assets/pic.png "标题") 后文\n', schema);
    const paragraph = parsed.doc.child(0);
    expect(paragraph.type.name).toBe('paragraph');
    const inline = paragraph.content.content[1] as PMNode;
    expect(inline.type.name).toBe('imageInline');
    expect(inline.attrs.src).toBe('assets/pic.png');
    expect(inline.attrs.alt).toBe('小图');
    expect(inline.attrs.title).toBe('标题');
    expect(paragraph.content.content[0]!.text).toBe('前文 ');

    const block = parseMarkdown('![示例图片](assets/pic.png)\n', schema).doc.child(0);
    expect(block.type.name).toBe('image');
  });

  it('行内图片序列化往返一致', () => {
    const text = '前文 ![小图](assets/pic.png "标题") 后文\n';
    const parsed = parseMarkdown(text, schema);
    const result = serializeDoc(parsed.doc, [], parsed.style);
    expect(result.text).toBe(text);
  });

  it('未编辑时走脏块快照字节一致', () => {
    const text = '# 标题 ![图](a.png)\n\n文字 ![图](a.png) 文字\n';
    const parsed = parseMarkdown(text, schema);
    expect(parsed.doc.child(0).type.name).toBe('heading');
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(text);
  });

  it('标题 / 链接 / 加粗里的行内图片都能往返', () => {
    for (const text of [
      '# 标题 ![图](a.png)\n',
      '[![图](a.png)](https://example.com)\n',
      '**粗 ![图](a.png) 体**\n',
    ]) {
      const parsed = parseMarkdown(text, schema);
      const result = serializeDoc(parsed.doc, [], parsed.style);
      expect(result.text).toBe(text);
    }
  });

  it('表格单元格里的行内图片能往返', () => {
    const text = '| 列 |\n| --- |\n| 值 ![图](a.png) |\n';
    const parsed = parseMarkdown(text, schema);
    const result = serializeDoc(parsed.doc, [], parsed.style);
    expect(result.text).toContain('值 ![图](a.png)');
    // 再解析一次结构不变（单元格里仍是行内图片）
    const again = parseMarkdown(result.text, schema);
    const cell = again.doc.child(0).child(1).child(0);
    const names: string[] = [];
    cell.descendants((node) => {
      names.push(node.type.name);
      return true;
    });
    expect(names).toContain('imageInline');
  });

  it('带行内代码标记的图片不会被序列化丢弃', () => {
    const image = schema.nodes.imageInline!.create({ src: 'a.png', alt: '图' }, null, [
      schema.marks.code!.create(),
    ]);
    const doc = schema.nodes.doc!.create(
      null,
      schema.nodes.paragraph!.create(null, [schema.text('前'), image, schema.text('后')]),
    );
    const result = serializeDoc(doc, [], detectDocStyle(''));
    expect(result.text).toBe('前![图](a.png)后\n');
  });
});

describe('行内 HTML 注释', () => {
  const COMMENT_TEXT = [
    '# 标题',
    '',
    '正文 <!-- 内部备注 --> 结尾',
    '',
    '```ts',
    'const a = 1;',
    '```',
    '',
  ].join('\n');

  it('解析为 htmlComment 原子节点', () => {
    const parsed = parseMarkdown(COMMENT_TEXT, schema);
    const paragraph = parsed.doc.child(1);
    expect(paragraph.type.name).toBe('paragraph');
    const nodes = paragraph.content.content as PMNode[];
    const comment = nodes.find((node) => node.type.name === 'htmlComment');
    expect(comment).toBeTruthy();
    expect(comment!.attrs.text).toBe(' 内部备注 ');
    // 其余文本保持原样
    expect(paragraph.textContent).toContain('正文');
    expect(paragraph.textContent).toContain('结尾');
  });

  it('未编辑时字节一致（走脏块快照复用）', () => {
    const parsed = parseMarkdown(COMMENT_TEXT, schema);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(COMMENT_TEXT);
  });

  it('修改注释内容后仍输出 <!-- -->', () => {
    const parsed = parseMarkdown(COMMENT_TEXT, schema);
    const paragraph = parsed.doc.child(1);
    const rebuilt = (paragraph.content.content as PMNode[]).map((node) =>
      node.type.name === 'htmlComment'
        ? schema.nodes.htmlComment!.create({ text: ' 改过的备注 ' })
        : node,
    );
    const nextParagraph = paragraph.type.create(paragraph.attrs, Fragment.fromArray(rebuilt));
    const next = parsed.doc.copy(parsed.doc.content.replaceChild(1, nextParagraph));
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toContain('<!-- 改过的备注 -->');
    // 未改动的代码块仍逐字节保留
    expect(result.text).toContain('```ts\nconst a = 1;\n```');
    expect(result.text).not.toContain('内部备注');
  });

  it('只改其它段落时注释所在块逐字节保留', () => {
    const parsed = parseMarkdown(COMMENT_TEXT, schema);
    const heading = parsed.doc.child(0);
    const nextHeading = heading.type.create(
      { ...heading.attrs },
      Fragment.fromArray([schema.text('改过的标题')]),
    );
    const next = parsed.doc.copy(parsed.doc.content.replaceChild(0, nextHeading));
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toContain('正文 <!-- 内部备注 --> 结尾');
    expect(result.text).toContain('# 改过的标题');
  });

  it('普通行内 HTML 仍按文本降级，不会被当成注释', () => {
    const text = '带 <kbd>Ctrl</kbd> 的段落\n';
    const parsed = parseMarkdown(text, schema);
    const paragraph = parsed.doc.child(0);
    const names = (paragraph.content.content as PMNode[]).map((node) => node.type.name);
    expect(names).not.toContain('htmlComment');
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(text);
  });
});

describe('GFM 脚注', () => {
  const FOOTNOTE_TEXT = [
    '正文[^1] 与[^note]。',
    '',
    '[^1]: 第一条',
    '',
    '[^note]: 第二条',
    '',
  ].join('\n');

  it('解析引用与定义', () => {
    const parsed = parseMarkdown(FOOTNOTE_TEXT, schema);
    const paragraph = parsed.doc.child(0);
    const refs = (paragraph.content.content as PMNode[]).filter(
      (node) => node.type.name === 'footnoteReference',
    );
    expect(refs.map((node) => node.attrs.label)).toEqual(['1', 'note']);

    const firstDef = parsed.doc.child(1);
    expect(firstDef.type.name).toBe('footnoteDefinition');
    expect(firstDef.attrs.label).toBe('1');
    expect(firstDef.textContent).toContain('第一条');

    const secondDef = parsed.doc.child(2);
    expect(secondDef.type.name).toBe('footnoteDefinition');
    expect(secondDef.attrs.label).toBe('note');
  });

  it('未编辑时字节一致（走脏块快照复用）', () => {
    const parsed = parseMarkdown(FOOTNOTE_TEXT, schema);
    const result = serializeDoc(parsed.doc, parsed.snapshots, parsed.style);
    expect(result.text).toBe(FOOTNOTE_TEXT);
  });

  it('脚注定义块带 blockKey 并参与快照', () => {
    const parsed = parseMarkdown(FOOTNOTE_TEXT, schema);
    const snapshotCount = parsed.snapshots.length;
    expect(snapshotCount).toBe(3);
    expect(parsed.doc.child(1).attrs.blockKey).toBeTruthy();
    expect(parsed.snapshots.map((snapshot) => snapshot.rawSlice).join('')).toBe(FOOTNOTE_TEXT);
  });

  it('修改引用所在段落时仍输出 [^label]', () => {
    const parsed = parseMarkdown(FOOTNOTE_TEXT, schema);
    const paragraph = parsed.doc.child(0);
    const next = parsed.doc.copy(
      parsed.doc.content.replaceChild(
        0,
        paragraph.type.create(paragraph.attrs, Fragment.fromArray([
          schema.text('改过的正文'),
          schema.nodes.footnoteReference!.create({ label: '1' }),
        ])),
      ),
    );
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toContain('改过的正文[^1]');
  });

  it('修改脚注定义内容后仍输出 [^label]: 定义', () => {
    const parsed = parseMarkdown(FOOTNOTE_TEXT, schema);
    const def = parsed.doc.child(1);
    const next = parsed.doc.copy(
      parsed.doc.content.replaceChild(
        1,
        def.type.create(
          def.attrs,
          Fragment.fromArray([
            schema.nodes.paragraph!.create(null, schema.text('改过的定义')),
          ]),
        ),
      ),
    );
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toContain('[^1]: 改过的定义');
  });
});


describe('TOC 自动目录', () => {
  const TOC_TEXT = ['# 总标题', '', '[TOC]', '', '## 第一节', '', '正文。', ''].join('\n');

  it('顶层独占一段的 [TOC] 解析为 toc 块并带 blockKey', () => {
    const parsed = parseMarkdown(TOC_TEXT, schema);
    expect(parsed.doc.childCount).toBe(4);
    expect(parsed.doc.child(0).type.name).toBe('heading');
    const toc = parsed.doc.child(1);
    expect(toc.type.name).toBe('toc');
    expect(toc.attrs.blockKey).toBeTruthy();
    expect(toc.nodeSize).toBe(1);
    expect(parsed.doc.child(2).type.name).toBe('heading');
    expect(parsed.doc.child(3).textContent).toBe('正文。');
  });

  it('未编辑时字节一致，小写 [toc] 保留原样', () => {
    const lower = ['# 标题', '', '[toc]', '', '正文', ''].join('\n');
    const parsed = parseMarkdown(lower, schema);
    expect(parsed.doc.child(1).type.name).toBe('toc');
    expect(serializeDoc(parsed.doc, parsed.snapshots, parsed.style).text).toBe(lower);
  });

  it('与其它文字同段、在引用或列表里的 [TOC] 不转换', () => {
    const text = ['[TOC] 说明', '', '> [TOC]', '', '- [TOC]', '', '[TOC]', ''].join('\n');
    const parsed = parseMarkdown(text, schema);
    expect(parsed.doc.child(0).type.name).toBe('paragraph');
    expect(parsed.doc.child(0).textContent).toBe('[TOC] 说明');
    expect(parsed.doc.child(1).type.name).toBe('blockquote');
    expect(parsed.doc.child(1).textContent).toContain('[TOC]');
    expect(parsed.doc.child(2).type.name).toBe('bulletList');
    expect(parsed.doc.child(2).textContent).toContain('[TOC]');
    expect(parsed.doc.child(3).type.name).toBe('toc');
  });

  it('编辑其它块后目录块仍输出 [TOC]', () => {
    const parsed = parseMarkdown(TOC_TEXT, schema);
    const heading = parsed.doc.child(0);
    const next = parsed.doc.copy(
      parsed.doc.content.replaceChild(
        0,
        heading.type.create(heading.attrs, Fragment.fromArray([schema.text('改过的标题')])),
      ),
    );
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toBe(
      ['# 改过的标题', '', '[TOC]', '', '## 第一节', '', '正文。', ''].join('\n'),
    );
  });

  it('新增的目录块序列化为 [TOC] 而不转义方括号', () => {
    const parsed = parseMarkdown('第一段\n', schema);
    const toc = schema.nodes.toc!.create();
    const next = parsed.doc.copy(parsed.doc.content.append(Fragment.from(toc)));
    const result = serializeDoc(next, parsed.snapshots, parsed.style);
    expect(result.text).toBe('第一段\n\n[TOC]\n');
  });
});
