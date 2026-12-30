import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { parseText, serializeDocJSON } from '../../services/markdownBridge';

function roundTrip(md: string, edit?: (doc: JSONContent) => void): string {
  const parsed = parseText(md);
  edit?.(parsed.docJSON);
  return serializeDocJSON(parsed.docJSON, parsed.snapshots, parsed.style).text;
}

describe('软换行 / 硬换行往返', () => {
  it('段落内自然换行解析为 soft 换行节点', () => {
    const parsed = parseText('first line\nsecond line\n');
    const para = parsed.docJSON.content![0]!;
    expect(para.type).toBe('paragraph');
    expect(para.content!.map((c) => c.type)).toEqual(['text', 'hardBreak', 'text']);
    expect(para.content![1]!.attrs).toEqual({ soft: true });
  });

  it('未修改时字节级保留', () => {
    expect(roundTrip('first line\nsecond line\n')).toBe('first line\nsecond line\n');
  });

  it('编辑段落后续写软换行仍为自然换行，不会变成行尾反斜杠', () => {
    const out = roundTrip('first line\nsecond line\n', (doc) => {
      doc.content![0]!.content!.push({ type: 'text', text: ' appended' });
    });
    expect(out).toBe('first line\nsecond line appended\n');
    expect(out).not.toContain('\\');
  });

  it('硬换行（行尾反斜杠）保持为硬换行', () => {
    const parsed = parseText('first line\\\nsecond line\n');
    const para = parsed.docJSON.content![0]!;
    const br = para.content!.find((c) => c.type === 'hardBreak')!;
    expect(br.attrs).toEqual({ soft: false });
    const out = roundTrip('first line\\\nsecond line\n', (doc) => {
      doc.content![0]!.content!.push({ type: 'text', text: ' more' });
    });
    expect(out).toBe('first line\\\nsecond line more\n');
  });

  it('带标记的软换行编辑后仍保留自然换行（标记可在换行处闭合重开）', () => {
    const out = roundTrip('**bold\nmore** tail\n', (doc) => {
      doc.content![0]!.content!.push({ type: 'text', text: '!' });
    });
    expect(out).toBe('**bold**\n**more** tail!\n');
    expect(out).not.toContain('\\');
  });
});
