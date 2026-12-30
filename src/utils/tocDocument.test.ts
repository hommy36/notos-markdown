import { describe, expect, it } from 'vitest';
import { createSchema } from '../editor/schema/extensions';
import { documentHasToc } from './tocDocument';

const schema = createSchema();

function doc(json: unknown) {
  return schema.nodeFromJSON(json as never);
}

describe('documentHasToc', () => {
  it('包含 toc 节点的文档返回 true', () => {
    const node = doc({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] },
        { type: 'toc' },
        { type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
      ],
    });
    expect(documentHasToc(node)).toBe(true);
  });

  it('没有 toc 节点的文档返回 false', () => {
    const node = doc({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '[TOC]' }] },
      ],
    });
    expect(documentHasToc(node)).toBe(false);
  });

  it('空文档返回 false', () => {
    expect(documentHasToc(doc({ type: 'doc', content: [{ type: 'paragraph' }] }))).toBe(false);
  });
});
