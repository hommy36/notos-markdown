import { describe, expect, it } from 'vitest';
import { DOMSerializer, DOMParser as PMDOMParser } from '@tiptap/pm/model';
import { createSchema } from './extensions';

const schema = createSchema();
const serializer = DOMSerializer.fromSchema(schema);
const parser = PMDOMParser.fromSchema(schema);

function roundTrip(node: unknown) {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [node] });
  const dom = document.createElement('div');
  dom.appendChild(serializer.serializeFragment(doc.content, { document }));
  return { before: doc.toJSON(), after: parser.parse(dom).toJSON() };
}

const cases: { name: string; node: unknown }[] = [
  { name: 'wikilink', node: { type: 'paragraph', content: [{ type: 'wikilink', attrs: { target: '贝塔', alias: null } }] } },
  { name: 'wikilink 带别名', node: { type: 'paragraph', content: [{ type: 'wikilink', attrs: { target: '贝塔', alias: '别名' } }] } },
  { name: 'tag', node: { type: 'paragraph', content: [{ type: 'tag', attrs: { name: '项目' } }] } },
  { name: 'mathInline', node: { type: 'paragraph', content: [{ type: 'mathInline', attrs: { latex: 'x^2' } }] } },
  {
    name: 'callout',
    node: {
      type: 'callout',
      attrs: { calloutType: 'tip', title: '标题', collapsed: true },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '正文' }] }],
    },
  },
  { name: 'frontmatter', node: { type: 'frontmatter', attrs: { yaml: 'title: x' } } },
  { name: 'mathBlock', node: { type: 'mathBlock', attrs: { latex: 'x^2' } } },
  { name: 'mermaid', node: { type: 'mermaid', attrs: { code: 'graph TD' } } },
  { name: 'rawBlock', node: { type: 'rawBlock', attrs: { raw: '<div>x</div>' } } },
  { name: 'htmlBlock', node: { type: 'htmlBlock', attrs: { html: '<div>x</div>' } } },
  { name: 'htmlComment', node: { type: 'paragraph', content: [{ type: 'htmlComment', attrs: { text: ' 备注 ' } }] } },
  { name: 'footnoteReference', node: { type: 'paragraph', content: [{ type: 'footnoteReference', attrs: { label: '1' } }] } },
  {
    name: 'footnoteDefinition',
    node: { type: 'footnoteDefinition', attrs: { label: '1' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '脚注' }] }] },
  },
  { name: 'image', node: { type: 'image', attrs: { src: 'a.png', alt: '图', title: null } } },
  {
    name: 'imageInline 段落内',
    node: {
      type: 'paragraph',
      content: [
        { type: 'text', text: '前' },
        { type: 'imageInline', attrs: { src: 'a.png', alt: '图', title: null } },
        { type: 'text', text: '后' },
      ],
    },
  },
  {
    name: 'imageInline 带标题',
    node: {
      type: 'paragraph',
      content: [{ type: 'imageInline', attrs: { src: 'a.png', alt: '图', title: '标题' } }],
    },
  },
  {
    name: 'imageInline 带加粗标记',
    node: {
      type: 'paragraph',
      content: [
        {
          type: 'imageInline',
          attrs: { src: 'a.png', alt: '图', title: null },
          marks: [{ type: 'bold' }],
        },
      ],
    },
  },
  { name: 'codeBlock', node: { type: 'codeBlock', attrs: { lang: 'ts', meta: null }, content: [{ type: 'text', text: 'const a = 1;' }] } },
  {
    name: 'hardBreak 硬换行',
    node: {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'a' },
        { type: 'hardBreak', attrs: { soft: false } },
        { type: 'text', text: 'b' },
      ],
    },
  },
  {
    name: 'hardBreak 软换行',
    node: {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'a' },
        { type: 'hardBreak', attrs: { soft: true } },
        { type: 'text', text: 'b' },
      ],
    },
  },
];

describe('剪贴板往返', () => {
  for (const c of cases) {
    it(c.name, () => {
      const { before, after } = roundTrip(c.node);
      expect(after).toEqual(before);
    });
  }
});
