import { describe, expect, it } from 'vitest';
import { isTextFieldTarget } from './FieldContextMenu';

function make(tag: string, attrs: Record<string, string> = {}, parent?: HTMLElement) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  (parent ?? document.body).appendChild(el);
  return el;
}

describe('isTextFieldTarget', () => {
  it('识别普通文本输入框与文本域', () => {
    const input = make('input');
    expect(isTextFieldTarget(input)).toBe(input);
    const area = make('textarea');
    expect(isTextFieldTarget(area)).toBe(area);
  });

  it('点击输入框内部图标/子元素时回溯到输入框', () => {
    const wrap = make('div');
    const input = make('input', {}, wrap);
    make('span', {}, wrap);
    expect(isTextFieldTarget(wrap.firstElementChild)).toBe(input);
  });

  it('忽略复选框、按钮等非文本输入', () => {
    expect(isTextFieldTarget(make('input', { type: 'checkbox' }))).toBeNull();
    expect(isTextFieldTarget(make('button'))).toBeNull();
  });

  it('忽略禁用的输入框与代码块内嵌 CodeMirror 输入框', () => {
    expect(isTextFieldTarget(make('input', { disabled: '' }))).toBeNull();
    const codeCm = make('div', { class: 'notos-code-cm' });
    const cm = make('div', { class: 'cm-editor' }, codeCm);
    const cmInput = make('input', {}, cm);
    expect(isTextFieldTarget(cmInput)).toBeNull();
  });

  it('公式编辑框交给公式专用菜单处理，这里不重复接管', () => {
    const math = make('textarea', { class: 'notos-math-editor' });
    expect(isTextFieldTarget(math)).toBeNull();
    const inlineMath = make('textarea', { class: 'notos-math-editor notos-math-editor-inline' });
    expect(isTextFieldTarget(inlineMath)).toBeNull();
    // 其它文本框不受影响
    const normal = make('textarea');
    expect(isTextFieldTarget(normal)).toBe(normal);
  });

  it('源码模式的 CodeMirror 搜索面板输入框不由代码块处理，这里仍需识别', () => {
    const cm = make('div', { class: 'cm-editor' });
    const cmInput = make('input', {}, cm);
    expect(isTextFieldTarget(cmInput)).toBe(cmInput);
  });

  it('只读输入框仍返回（菜单项按只读禁用剪切/粘贴）', () => {
    const input = make('input', { readonly: '' });
    expect(isTextFieldTarget(input)).toBe(input);
  });
});
