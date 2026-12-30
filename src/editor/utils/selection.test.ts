import { describe, expect, it, vi } from 'vitest';
import { createSchema } from '../schema/extensions';
import { safeTextSelection } from './selection';

const schema = createSchema();

function docWithFootnote() {
  return schema.nodeFromJSON({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
      {
        type: 'footnoteDefinition',
        attrs: { label: '1' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '脚注内容' }] }],
      },
    ],
  });
}

describe('safeTextSelection', () => {
  it('端点落在行内容节点里时原样返回', () => {
    const doc = docWithFootnote();
    const selection = safeTextSelection(doc, 1, 3);
    expect(selection.from).toBe(1);
    expect(selection.to).toBe(3);
  });

  it('端点落在脚注定义里时退回最近的合法文本位置且不告警', () => {
    const doc = docWithFootnote();
    let defPos = -1;
    doc.forEach((node, offset) => {
      if (node.type.name === 'footnoteDefinition') defPos = offset;
    });
    expect(defPos).toBeGreaterThan(0);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const selection = safeTextSelection(doc, defPos + 1);
    expect(selection.$from.parent.inlineContent).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('越界位置被夹紧到文档范围内', () => {
    const doc = docWithFootnote();
    const selection = safeTextSelection(doc, 9999);
    expect(selection.from).toBeLessThanOrEqual(doc.content.size);
    expect(selection.$from.parent.inlineContent).toBe(true);
  });
});
