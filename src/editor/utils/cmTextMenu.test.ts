import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCmTextMenuItems } from './cmTextMenu';

function makeView(doc: string, from = 0, to = 0) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor: from, head: to } }),
    parent: host,
  });
  // jsdom 没有布局信息，posAtCoords 固定返回 0 会误把光标移到开头；这里模拟「右键在选区外无命中」
  view.posAtCoords = (() => null) as unknown as EditorView['posAtCoords'];
  return { view, host };
}

function menuEvent() {
  return new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 });
}

function mockClipboard(initial: string) {
  let current = initial;
  const writeText = vi.fn(async (text: string) => {
    current = text;
  });
  const readText = vi.fn(async () => current);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText, readText },
    configurable: true,
  });
  return { writeText, readText, peek: () => current };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('buildCmTextMenuItems', () => {
  it('无选区时禁用剪切/复制，全选可选中全文', () => {
    const { view, host } = makeView('hello world');
    const items = buildCmTextMenuItems(view, menuEvent());
    expect(items.map((item) => item.label)).toEqual(['剪切', '复制', '粘贴', '全选']);
    expect(items[0]?.disabled).toBe(true);
    expect(items[1]?.disabled).toBe(true);
    expect(items[2]?.disabled).toBeFalsy();
    expect(items[3]?.disabled).toBeFalsy();
    items[3]?.onSelect?.();
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(11);
    view.destroy();
    host.remove();
  });

  it('有选区时复制写入剪贴板并提示已复制', async () => {
    const clip = mockClipboard('');
    const notify = vi.fn();
    const { view, host } = makeView('hello world', 0, 5);
    const items = buildCmTextMenuItems(view, menuEvent(), notify);
    expect(items[0]?.disabled).toBe(false);
    expect(items[1]?.disabled).toBe(false);
    items[1]?.onSelect?.();
    await Promise.resolve();
    expect(clip.writeText).toHaveBeenCalledWith('hello');
    expect(notify).toHaveBeenCalledWith('已复制');
    view.destroy();
    host.remove();
  });

  it('剪切移除选区并写回剪贴板内容', async () => {
    const clip = mockClipboard('');
    const { view, host } = makeView('hello world', 0, 5);
    const items = buildCmTextMenuItems(view, menuEvent());
    items[0]?.onSelect?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(clip.peek()).toBe('hello');
    expect(view.state.doc.toString()).toBe(' world');
    view.destroy();
    host.remove();
  });

  it('粘贴在选区处插入剪贴板文本', async () => {
    mockClipboard('XYZ');
    const { view, host } = makeView('hello world', 6, 11);
    const items = buildCmTextMenuItems(view, menuEvent());
    items[2]?.onSelect?.();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe('hello XYZ');
    view.destroy();
    host.remove();
  });
});
