import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { cmSearchPhrases } from './cmPhrases';

describe('cmSearchPhrases', () => {
  it('把 CodeMirror 搜索面板的英文短语映射为中文', () => {
    const state = EditorState.create({ doc: '', extensions: [cmSearchPhrases()] });
    expect(state.phrase('Find')).toBe('查找');
    expect(state.phrase('Replace')).toBe('替换');
    expect(state.phrase('replace all')).toBe('全部替换');
    expect(state.phrase('match case')).toBe('区分大小写');
    // 未覆盖的短语保持原样，不影响其他扩展
    expect(state.phrase('something else')).toBe('something else');
  });
});
