import { describe, expect, it } from 'vitest';
import { getSchema, parseText, serializeDocJSON } from './markdownBridge';

const SOURCE = [
  '# 标题',
  '',
  '第一段 *强调* 与 `代码`。',
  '',
  '- 列表项 A',
  '- 列表项 B',
  '',
  '> [!NOTE] 提示',
  '> 提示正文',
  '',
  '```ts',
  'const a = 1;',
  '```',
  '',
].join('\n');

describe('markdownBridge', () => {
  it('builds a schema', () => {
    const schema = getSchema();
    expect(schema.nodes.doc).toBeDefined();
    expect(schema.nodes.paragraph).toBeDefined();
    expect(schema.nodes.callout).toBeDefined();
  });

  it('round-trips an untouched document byte-for-byte', () => {
    const parsed = parseText(SOURCE);
    const { text } = serializeDocJSON(parsed.docJSON, parsed.snapshots, parsed.style);
    expect(text).toBe(SOURCE);
  });

  it('keeps untouched blocks verbatim when one paragraph changes', () => {
    const parsed = parseText(SOURCE);
    const json = structuredClone(parsed.docJSON) as {
      type: string;
      content: { type: string; content?: { type: string; text?: string }[] }[];
    };
    const paragraph = json.content.find((node) => node.type === 'paragraph');
    expect(paragraph).toBeDefined();
    const textNode = paragraph?.content?.find((child) => child.type === 'text');
    expect(textNode).toBeDefined();
    if (textNode) textNode.text = '第一段已被修改。';

    const { text } = serializeDocJSON(json as never, parsed.snapshots, parsed.style);
    expect(text).toContain('第一段已被修改。');
    // 未改动的块必须原样保留
    expect(text).toContain('- 列表项 A\n- 列表项 B');
    expect(text).toContain('> [!NOTE] 提示\n> 提示正文');
    expect(text).toContain('```ts\nconst a = 1;\n```');
  });

  it('applies CRLF and BOM from the document style', () => {
    const parsed = parseText(SOURCE);
    const { text } = serializeDocJSON(parsed.docJSON, parsed.snapshots, {
      ...parsed.style,
      eol: 'crlf',
      bom: true,
    });
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text.includes('\r\n')).toBe(true);
  });
});
