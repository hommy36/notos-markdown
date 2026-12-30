import type { Editor } from '@tiptap/core';
import { EditorState, Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { createSchema } from '../extensions';
import { focusAfterNode, focusBeforeNode } from './common';

function makeEditor(doc: ReturnType<ReturnType<typeof createSchema>['node']>) {
  let state = EditorState.create({
    schema: doc.type.schema,
    doc,
    selection: Selection.near(doc.resolve(0)),
  });
  let focused = 0;
  const editor = {
    get state() {
      return state;
    },
    view: {
      dispatch: (tr: Transaction) => {
        state = state.apply(tr);
      },
    },
    commands: {
      focus: () => {
        focused += 1;
      },
      setTextSelection: (selection: Selection | number) => {
        const next =
          typeof selection === 'number' ? TextSelection.create(state.doc, selection) : selection;
        state = state.apply(state.tr.setSelection(next));
      },
    },
  } as unknown as Editor;
  return {
    editor,
    get state() {
      return state;
    },
    get focused() {
      return focused;
    },
  };
}

const schema = createSchema();

describe('focusBeforeNode', () => {
  it('光标落到块前最近的可输入文本位置，跳过原子块（不产生 NodeSelection）', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('hello')]),
      schema.node('horizontalRule'),
      schema.node('codeBlock', { lang: 'js' }, [schema.text('const a = 1;')]),
    ]);
    const codePos = doc.child(0).nodeSize + doc.child(1).nodeSize;
    const h = makeEditor(doc);
    focusBeforeNode(h.editor, codePos);
    expect(h.state.selection).toBeInstanceOf(TextSelection);
    // 段落 "hello" 的文本位置为 1..6，末尾是 6
    expect(h.state.selection.from).toBe(6);
    expect(h.focused).toBe(1);
  });

  it('块后还有文本块时，块前没有位置则落到块后开头', () => {
    const doc = schema.node('doc', null, [
      schema.node('codeBlock', { lang: 'js' }, [schema.text('x')]),
      schema.node('paragraph', null, [schema.text('after')]),
    ]);
    const afterPos = doc.child(0).nodeSize;
    const h = makeEditor(doc);
    focusBeforeNode(h.editor, 0);
    expect(h.state.selection).toBeInstanceOf(TextSelection);
    expect(h.state.selection.from).toBe(afterPos + 1);
  });

  it('跳过相邻代码块，光标不落进非编辑态的隐藏代码源码', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('hello')]),
      schema.node('codeBlock', { lang: 'js' }, [schema.text('const a = 1;')]),
      schema.node('horizontalRule'),
    ]);
    const targetPos = doc.child(0).nodeSize + doc.child(1).nodeSize;
    const h = makeEditor(doc);
    focusBeforeNode(h.editor, targetPos);
    expect(h.state.selection).toBeInstanceOf(TextSelection);
    expect(h.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(h.state.selection.from).toBe(6);
  });

  it('块后紧邻代码块时向前跳过它，落到后面的段落', () => {
    const doc = schema.node('doc', null, [
      schema.node('horizontalRule'),
      schema.node('codeBlock', { lang: 'js' }, [schema.text('hidden')]),
      schema.node('paragraph', null, [schema.text('after')]),
    ]);
    const h = makeEditor(doc);
    focusBeforeNode(h.editor, 0);
    expect(h.state.selection).toBeInstanceOf(TextSelection);
    expect(h.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(h.state.selection.from).toBe(doc.child(0).nodeSize + doc.child(1).nodeSize + 1);
  });

  it('提交后的光标跳过紧邻的代码块，落到后面的段落', () => {
    const doc = schema.node('doc', null, [
      schema.node('codeBlock', { lang: 'js' }, [schema.text('first')]),
      schema.node('codeBlock', { lang: 'js' }, [schema.text('hidden')]),
      schema.node('paragraph', null, [schema.text('after')]),
    ]);
    const h = makeEditor(doc);
    focusAfterNode(h.editor, 0);
    expect(h.state.selection).toBeInstanceOf(TextSelection);
    expect(h.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(h.state.selection.from).toBe(doc.child(0).nodeSize + doc.child(1).nodeSize + 1);
    expect(h.focused).toBe(1);
  });

  it('整篇只有这一个块时退回在块后补一个空段落', () => {
    const doc = schema.node('doc', null, [
      schema.node('codeBlock', { lang: 'js' }, [schema.text('x')]),
    ]);
    const h = makeEditor(doc);
    focusBeforeNode(h.editor, 0);
    expect(h.state.doc.childCount).toBe(2);
    expect(h.state.doc.child(1).type.name).toBe('paragraph');
    expect(h.state.doc.child(1).content.size).toBe(0);
    expect(h.state.selection).toBeInstanceOf(TextSelection);
    expect(h.focused).toBe(1);
  });
});
