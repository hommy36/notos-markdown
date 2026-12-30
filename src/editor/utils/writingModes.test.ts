import { describe, expect, it } from 'vitest';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { createSchema } from '../schema/extensions';
import { activeTopBlock, focusDimRanges, typewriterScrollDelta } from './writingModes';

const schema = createSchema();

function docOf(content: unknown[]) {
  return schema.nodeFromJSON({ type: 'doc', content });
}

describe('activeTopBlock', () => {
  it('段落内的文本选区归到该段落', () => {
    const doc = docOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'abc' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'def' }] },
    ]);
    const second = doc.child(0).nodeSize;
    const selection = TextSelection.create(doc, second + 2);
    expect(activeTopBlock(doc, selection)).toEqual({ pos: second, index: 1 });
  });

  it('选中顶层块级图片时归到图片块本身', () => {
    const doc = docOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'abc' }] },
      { type: 'image', attrs: { src: 'a.png', alt: '', title: null } },
    ]);
    const imagePos = doc.child(0).nodeSize;
    const selection = NodeSelection.create(doc, imagePos);
    expect(activeTopBlock(doc, selection)).toEqual({ pos: imagePos, index: 1 });
  });

  it('选中段落内的行内图片时归到所在段落', () => {
    const doc = docOf([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a' },
          { type: 'imageInline', attrs: { src: 'a.png', alt: '', title: null } },
        ],
      },
    ]);
    const inlinePos = 2;
    const selection = NodeSelection.create(doc, inlinePos);
    expect(activeTopBlock(doc, selection)).toEqual({ pos: 0, index: 0 });
  });

  it('表格单元格里的选区归到顶层表格', () => {
    const doc = docOf([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                attrs: { align: null },
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                attrs: { align: null },
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }],
              },
            ],
          },
        ],
      },
    ]);
    // table > tableRow > tableCell > paragraph > text，光标落在单元格文本里
    const selection = TextSelection.create(doc, 4);
    expect(activeTopBlock(doc, selection)).toEqual({ pos: 0, index: 0 });
  });
});

describe('focusDimRanges', () => {
  it('淡化除光标所在块外的所有顶层块', () => {
    const doc = docOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'aaa' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'bbb' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'ccc' }] },
    ]);
    const size = doc.child(0).nodeSize;
    const selection = TextSelection.create(doc, size + 2);
    expect(focusDimRanges(doc, selection)).toEqual([
      { from: 0, to: size },
      { from: size * 2, to: size * 3 },
    ]);
  });

  it('只有一个块时不淡化', () => {
    const doc = docOf([{ type: 'paragraph', content: [{ type: 'text', text: 'only' }] }]);
    expect(focusDimRanges(doc, TextSelection.create(doc, 2))).toEqual([]);
  });

  it('光标在表格单元格内时只保留整个表格', () => {
    const doc = docOf([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                attrs: { align: null },
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }],
              },
            ],
          },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
    ]);
    const tableSize = doc.child(0).nodeSize;
    const ranges = focusDimRanges(doc, TextSelection.create(doc, 4));
    expect(ranges).toEqual([{ from: tableSize, to: tableSize + doc.child(1).nodeSize }]);
  });

  function textAt(doc: ReturnType<typeof docOf>, ranges: { from: number; to: number }[]): string[] {
    return ranges.map((r) => doc.textBetween(r.from, r.to, '|'));
  }

  function textPos(doc: ReturnType<typeof docOf>, text: string): number {
    let found = -1;
    doc.descendants((node, pos) => {
      if (found >= 0) return false;
      if (node.isText && node.text === text) {
        found = pos + 1;
        return false;
      }
      return true;
    });
    if (found < 0) throw new Error('未找到文本：' + text);
    return found;
  }

  function item(text: string) {
    return { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
  }

  it('列表内淡化其它列表项和列表外的顶层块', () => {
    const doc = docOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
      { type: 'bulletList', content: [item('一'), item('二'), item('三')] },
      { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
    ]);
    const ranges = focusDimRanges(doc, TextSelection.create(doc, textPos(doc, '二')));
    expect(textAt(doc, ranges)).toEqual(['before', '一', '三', 'after']);
  });

  it('文档只有一个列表时，其它列表项仍会淡化', () => {
    const doc = docOf([{ type: 'bulletList', content: [item('一'), item('二'), item('三')] }]);
    const ranges = focusDimRanges(doc, TextSelection.create(doc, textPos(doc, '二')));
    expect(textAt(doc, ranges)).toEqual(['一', '三']);
  });

  it('嵌套列表里外层与内层当前项清晰，其它项逐层淡化', () => {
    const doc = docOf([
      {
        type: 'bulletList',
        content: [
          item('一'),
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: '二' }] },
              { type: 'bulletList', content: [item('二a'), item('二b'), item('二c')] },
            ],
          },
          item('三'),
        ],
      },
    ]);
    const ranges = focusDimRanges(doc, TextSelection.create(doc, textPos(doc, '二b')));
    expect(textAt(doc, ranges)).toEqual(['一', '二a', '二c', '三']);
  });

  it('任务列表按列表项粒度淡化', () => {
    const doc = docOf([
      {
        type: 'taskList',
        content: [
          { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '待办一' }] }] },
          { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '待办二' }] }] },
        ],
      },
    ]);
    const ranges = focusDimRanges(doc, TextSelection.create(doc, textPos(doc, '待办二')));
    expect(textAt(doc, ranges)).toEqual(['待办一']);
  });

  it('引用内只淡化其它段落，引用外顶层块照常淡化', () => {
    const doc = docOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
      {
        type: 'blockquote',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'q1' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'q2' }] },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
    ]);
    const ranges = focusDimRanges(doc, TextSelection.create(doc, textPos(doc, 'q2')));
    expect(textAt(doc, ranges)).toEqual(['before', 'q1', 'after']);
  });

  it('callout 内只淡化其它段落', () => {
    const doc = docOf([
      {
        type: 'callout',
        attrs: { calloutType: 'note', title: '提示', collapsed: false },
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'c1' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'c2' }] },
        ],
      },
    ]);
    const ranges = focusDimRanges(doc, TextSelection.create(doc, textPos(doc, 'c2')));
    expect(textAt(doc, ranges)).toEqual(['c1']);
  });

  it('跨块选区不淡化任何块', () => {
    const doc = docOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'aaa' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'bbb' }] },
    ]);
    const size = doc.child(0).nodeSize;
    expect(focusDimRanges(doc, TextSelection.create(doc, 2, size + 2))).toEqual([]);
  });
});

describe('typewriterScrollDelta', () => {
  it('光标行在视口中心下方时返回正值（向下滚）', () => {
    expect(typewriterScrollDelta({ top: 500, bottom: 520 }, 0, 800)).toBe(110);
  });

  it('光标行已居中时返回 0', () => {
    expect(typewriterScrollDelta({ top: 390, bottom: 410 }, 0, 800)).toBe(0);
  });

  it('光标行在视口中心上方时返回负值（向上滚）', () => {
    expect(typewriterScrollDelta({ top: 100, bottom: 120 }, 0, 800)).toBe(-290);
  });

  it('支持非零视口顶部坐标', () => {
    // 视口 top=100、高 600 → 中心 400；光标行中心 510 → 需要向下滚 110
    expect(typewriterScrollDelta({ top: 500, bottom: 520 }, 100, 600)).toBe(110);
  });
});
