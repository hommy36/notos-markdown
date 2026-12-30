import { describe, expect, it } from 'vitest';
import { createSchema } from '../schema/extensions';
import { serializeDoc } from './serialize';
import { DEFAULT_DOC_STYLE } from './docStyle';
import { pmPosToTextOffset, textOffsetToPmPos } from './textMap';

const schema = createSchema();

function para(text: string) {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

function buildDoc() {
  return schema.nodeFromJSON({
    type: 'doc',
    content: [para('第一段'), para('第二段')],
  });
}

describe('serializeDoc 文本锚点', () => {
  it('块首偏移映射到块内容的起始位置', () => {
    const doc = buildDoc();
    const { text, anchors } = serializeDoc(doc, [], DEFAULT_DOC_STYLE);
    const at = text.indexOf('第二段');
    expect(at).toBeGreaterThan(0);
    // 第二个段落的节点起点 = 第一个段落 nodeSize；块内容从 +1 开始
    const expected = doc.child(0).nodeSize + 1;
    expect(textOffsetToPmPos(anchors, at, doc.content.size)).toBe(expected);
  });

  it('块内偏移逐字符对齐', () => {
    const doc = buildDoc();
    const { text, anchors } = serializeDoc(doc, [], DEFAULT_DOC_STYLE);
    const at = text.indexOf('第二段');
    const base = doc.child(0).nodeSize + 1;
    expect(textOffsetToPmPos(anchors, at + 1, doc.content.size)).toBe(base + 1);
    expect(textOffsetToPmPos(anchors, at + 2, doc.content.size)).toBe(base + 2);
  });

  it('最后一块的区间不会塌缩成光标', () => {
    const doc = buildDoc();
    const { text, anchors } = serializeDoc(doc, [], DEFAULT_DOC_STYLE);
    const at = text.indexOf('第二段');
    const from = textOffsetToPmPos(anchors, at, doc.content.size);
    const to = textOffsetToPmPos(anchors, at + 3, doc.content.size);
    expect(to).toBeGreaterThan(from);
    // 终点必须仍落在块内（行内容节点），否则选区会退化成光标
    expect(doc.resolve(to).parent.inlineContent).toBe(true);
  });

  it('含行内图片的段落锚点仍单调且可映射', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '前' },
            { type: 'imageInline', attrs: { src: 'a.png', alt: '图', title: null } },
            { type: 'text', text: '后' },
          ],
        },
      ],
    });
    const { text, anchors } = serializeDoc(doc, [], DEFAULT_DOC_STYLE);
    expect(text).toContain('![图](a.png)');
    expect(anchors.length).toBeGreaterThan(0);
    for (let i = 1; i < anchors.length; i++) {
      expect(anchors[i]!.pmPos).toBeGreaterThanOrEqual(anchors[i - 1]!.pmPos);
      expect(anchors[i]!.textOffset).toBeGreaterThanOrEqual(anchors[i - 1]!.textOffset);
    }
    // 图片之后的文字仍能映射回块内合理位置，不越界、不产生 NaN
    const at = text.indexOf('后');
    const pos = textOffsetToPmPos(anchors, at, doc.content.size);
    expect(pos).toBeGreaterThan(1);
    expect(pos).toBeLessThanOrEqual(doc.content.size);
    const back = pmPosToTextOffset(anchors, pos, text.length);
    expect(back).toBeGreaterThanOrEqual(0);
    expect(back).toBeLessThanOrEqual(text.length);
  });
});
