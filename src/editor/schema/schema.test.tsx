import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import { EditorContent } from '@tiptap/react';
import { buildExtensions } from './extensions';
import type { EditorContext } from '../types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createContext(overrides: Partial<EditorContext> = {}): EditorContext {
  return {
    getDocPath: () => null,
    resolveAssetUrl: async (src: string) => `asset:${src}`,
    onOpenLink: () => {},
    isReader: () => false,
    colorScheme: () => 'light',
    subscribeTheme: () => () => {},
    notify: () => {},
    ...overrides,
  };
}

async function waitFor(check: () => boolean, timeout = 2000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  return check();
}

interface Mounted {
  editor: Editor;
  container: HTMLElement;
  root: Root;
  destroy: () => Promise<void>;
}

async function mountEditor(ctx: EditorContext, content: unknown): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = new Editor({
    extensions: buildExtensions(ctx),
    content: content as never,
  });
  const root = createRoot(container);
  await act(async () => {
    root.render(<EditorContent editor={editor} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return {
    editor,
    container,
    root,
    destroy: async () => {
      await act(async () => {
        editor.destroy();
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('buildExtensions', () => {
  it('可以挂载编辑器', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    });
    expect(mounted.editor.getText()).toContain('hello');
    await mounted.destroy();
  });

  it('Image NodeView 在 img 上输出 data-notos-src', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: { src: 'assets/pic.png', alt: '示例图片', title: null },
        },
      ],
    });

    const found = await waitFor(() => !!mounted.container.querySelector('img'));
    expect(found).toBe(true);

    const img = mounted.container.querySelector('img')!;
    expect(img.getAttribute('data-notos-src')).toBe('assets/pic.png');
    expect(img.getAttribute('alt')).toBe('示例图片');

    await mounted.destroy();
  });

  it('InlineImageView 渲染行内图片并输出 data-notos-src', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '前' },
            { type: 'imageInline', attrs: { src: 'assets/inline.png', alt: '行内图', title: null } },
            { type: 'text', text: '后' },
          ],
        },
      ],
    });

    const found = await waitFor(
      () => !!mounted.container.querySelector('[data-notos-node="imageInline"] img'),
    );
    expect(found).toBe(true);
    const wrapper = mounted.container.querySelector('[data-notos-node="imageInline"]')!;
    expect(wrapper.closest('p')).toBeTruthy();
    const img = wrapper.querySelector('img')!;
    expect(img.getAttribute('data-notos-src')).toBe('assets/inline.png');
    expect(img.getAttribute('alt')).toBe('行内图');
    // 编辑模式未选中时不显示描述浮层
    expect(mounted.container.querySelector('.notos-image-inline-edit')).toBeNull();

    await mounted.destroy();
  });

  it('行内图片选中后显示描述浮层，输入时保持聚焦并更新 alt', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '前' },
            { type: 'imageInline', attrs: { src: 'assets/inline.png', alt: '旧描述', title: null } },
            { type: 'text', text: '后' },
          ],
        },
      ],
    });
    const found = await waitFor(
      () => !!mounted.container.querySelector('[data-notos-node="imageInline"] img'),
    );
    expect(found).toBe(true);
    // 选中行内图片节点（等价于鼠标点击图片）
    await act(async () => {
      mounted.editor.commands.setNodeSelection(2);
    });
    expect(
      await waitFor(() => !!mounted.container.querySelector('.notos-image-inline-edit')),
    ).toBe(true);
    const input = mounted.container.querySelector<HTMLInputElement>('.notos-image-inline-alt')!;
    expect(input.value).toBe('旧描述');

    await act(async () => {
      input.focus();
    });
    expect(document.activeElement).toBe(input);

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, '新描述');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // 节点属性已更新，输入框仍然留在 DOM 中且保持聚焦
    expect(mounted.editor.state.doc.child(0).child(1).attrs.alt).toBe('新描述');
    expect(mounted.container.querySelector('.notos-image-inline-edit')).toBeTruthy();
    expect(document.activeElement).toBe(
      mounted.container.querySelector('.notos-image-inline-alt'),
    );
    expect(
      mounted.container.querySelector<HTMLInputElement>('.notos-image-inline-alt')!.value,
    ).toBe('新描述');

    await mounted.destroy();
  });

  it('阅读模式点击行内图片打开灯箱回调', async () => {
    const activated: { src: string; alt: string }[] = [];
    const ctx = createContext({
      isReader: () => true,
      onImageActivate: (src: string, alt: string) => {
        activated.push({ src, alt });
      },
    });
    const mounted = await mountEditor(ctx, {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '前' },
            { type: 'imageInline', attrs: { src: 'assets/inline.png', alt: '行内图', title: null } },
          ],
        },
      ],
    });

    const found = await waitFor(
      () => !!mounted.container.querySelector('[data-notos-node="imageInline"] img'),
    );
    expect(found).toBe(true);
    await act(async () => {
      mounted.container
        .querySelector<HTMLElement>('[data-notos-node="imageInline"] img')!
        .click();
    });
    expect(activated).toEqual([{ src: 'assets/inline.png', alt: '行内图' }]);
    // 阅读模式不显示描述浮层，也不渲染 alt 输入框
    expect(mounted.container.querySelector('.notos-image-inline-edit')).toBeNull();

    await mounted.destroy();
  });

  it('wikilink 点击回调 ctx.onOpenLink', async () => {
    let opened = '';
    const ctx = createContext({
      onOpenLink: (href: string) => {
        opened = href;
      },
    });
    const mounted = await mountEditor(ctx, {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'wikilink', attrs: { target: '目标页面', alias: null } }],
        },
      ],
    });

    const found = await waitFor(
      () => !!mounted.container.querySelector('[data-notos-node="wikilink"]'),
    );
    expect(found).toBe(true);

    await act(async () => {
      mounted.container.querySelector<HTMLElement>('[data-notos-node="wikilink"]')!.click();
    });
    expect(opened).toBe('wikilink:目标页面');

    await mounted.destroy();
  });

  it('阅读模式下任务列表复选框仍可切换', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: '任务' }] },
              ],
            },
          ],
        },
      ],
    });

    await act(async () => {
      mounted.editor.setEditable(false);
    });

    const checkbox = mounted.container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(checkbox).toBeTruthy();

    await act(async () => {
      checkbox!.click();
    });

    const json = mounted.editor.getJSON() as {
      content: { content: { attrs: { checked: boolean } }[] }[];
    };
    expect(json.content[0]!.content[0]!.attrs.checked).toBe(true);

    await mounted.destroy();
  });

  it('HTML 注释渲染为胶囊，阅读模式隐藏', async () => {
    let reader = false;
    const ctx = createContext({ isReader: () => reader });
    const mounted = await mountEditor(ctx, {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '前' },
            { type: 'htmlComment', attrs: { text: '内部备注' } },
          ],
        },
      ],
    });

    const found = await waitFor(
      () => !!mounted.container.querySelector('[data-notos-node="html-comment"]'),
    );
    expect(found).toBe(true);

    const element = mounted.container.querySelector<HTMLElement>(
      '[data-notos-node="html-comment"]',
    )!;
    expect(element.textContent).toContain('内部备注');
    expect(element.getAttribute('title')).toBe('内部备注');

    reader = true;
    await act(async () => {
      mounted.editor.setEditable(false, true);
    });
    const hidden = await waitFor(
      () =>
        mounted.container.querySelector<HTMLElement>('[data-notos-node="html-comment"]')!
          .style.display === 'none',
    );
    expect(hidden).toBe(true);

    await mounted.destroy();
  });

  it('脚注引用按出现顺序编号，定义渲染为小块', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'A' },
            { type: 'footnoteReference', attrs: { label: 'note' } },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'B' },
            { type: 'footnoteReference', attrs: { label: '1' } },
          ],
        },
        {
          type: 'footnoteDefinition',
          attrs: { label: 'note' },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '定义一' }] },
          ],
        },
        {
          type: 'footnoteDefinition',
          attrs: { label: '1' },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '定义二' }] },
          ],
        },
      ],
    });

    const ready = await waitFor(
      () =>
        mounted.container.querySelectorAll('[data-notos-node="footnoteReference"]').length === 2 &&
        mounted.container.querySelectorAll('[data-notos-node="footnoteDefinition"]').length === 2,
    );
    expect(ready).toBe(true);

    const refs = Array.from(
      mounted.container.querySelectorAll('[data-notos-node="footnoteReference"]'),
    );
    expect(refs.map((ref) => ref.textContent)).toEqual(['1', '2']);

    const definitions = Array.from(
      mounted.container.querySelectorAll('[data-notos-node="footnoteDefinition"]'),
    );
    expect(definitions[0]!.textContent).toContain('定义一');
    expect(definitions[1]!.textContent).toContain('定义二');

    await mounted.destroy();
  });

  it('Tab / Shift+Tab 在单元格之间移动，最后一格 Tab 新增一行', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }],
                },
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C' }] }],
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'D' }] }],
                },
              ],
            },
          ],
        },
      ],
    });

    const cellText = (): string | null => {
      const $from = mounted.editor.state.selection.$from;
      for (let depth = $from.depth; depth > 0; depth -= 1) {
        const name = $from.node(depth).type.name;
        if (name === 'tableCell' || name === 'tableHeader') return $from.node(depth).textContent;
      }
      return null;
    };
    const focusFirstCell = () => mounted.editor.commands.setTextSelection(5);
    const pressKey = (key: string, shiftKey = false) => {
      const event = new KeyboardEvent('keydown', {
        key,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      mounted.editor.view.dom.dispatchEvent(event);
    };

    focusFirstCell();
    expect(cellText()).toBe('A');

    pressKey('Tab');
    expect(cellText()).toBe('B');
    pressKey('Tab');
    expect(cellText()).toBe('C');
    pressKey('Tab');
    expect(cellText()).toBe('D');

    const rowsBefore = mounted.editor.state.doc.child(0).childCount;
    pressKey('Tab');
    expect(mounted.editor.state.doc.child(0).childCount).toBe(rowsBefore + 1);
    // 光标落在新行第一格
    expect(cellText()).toBe('');

    // 第一个单元格 Shift+Tab 无操作
    focusFirstCell();
    pressKey('Tab', true);
    expect(cellText()).toBe('A');
    expect(mounted.editor.state.doc.child(0).childCount).toBe(rowsBefore + 1);

    await mounted.destroy();
  });

  it('自研 NodeView 根节点带 data-notos-node', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        { type: 'callout', attrs: { calloutType: 'tip', title: '提示', collapsed: false } },
      ],
    });

    const found = await waitFor(
      () => !!mounted.container.querySelector('[data-notos-node="callout"]'),
    );
    expect(found).toBe(true);
    expect(
      mounted.container
        .querySelector('[data-notos-node="callout"]')!
        .getAttribute('data-callout-type'),
    ).toBe('tip');

    await mounted.destroy();
  });
});


describe('TOC 自动目录视图', () => {
  it('按文档标题渲染目录条目，标题变化后刷新，点击条目滚动编辑区', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [
        { type: 'toc' },
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '一级标题' }] },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '二级标题' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
      ],
    });
    mounted.container.classList.add('notos-canvas');
    const entries = () =>
      Array.from(mounted.container.querySelectorAll<HTMLButtonElement>('.notos-toc-entry'));
    expect(await waitFor(() => entries().length === 2)).toBe(true);
    expect(entries().map((el) => el.textContent)).toEqual(['一级标题', '二级标题']);
    expect(entries().map((el) => el.getAttribute('data-level'))).toEqual(['1', '2']);
    expect(
      mounted.container.querySelector('[data-notos-node="toc"]')?.getAttribute('data-notos-toc'),
    ).toBe('');

    const calls: Array<{ top?: number; behavior?: string }> = [];
    (mounted.container as unknown as { scrollTo: (options: { top?: number }) => void }).scrollTo = (
      options,
    ) => {
      calls.push(options);
    };
    await act(async () => {
      entries()[1]!.click();
    });
    expect(calls.length).toBe(1);
    expect(typeof calls[0]!.top).toBe('number');

    // 新增标题后目录自动刷新
    await act(async () => {
      mounted.editor.commands.insertContentAt(mounted.editor.state.doc.content.size, {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: '新标题' }],
      });
    });
    expect(await waitFor(() => entries().length === 3)).toBe(true);
    expect(entries().map((el) => el.textContent)).toContain('新标题');
    await mounted.destroy();
  });

  it('文档没有标题时显示占位提示', async () => {
    const mounted = await mountEditor(createContext(), {
      type: 'doc',
      content: [{ type: 'toc' }, { type: 'paragraph', content: [{ type: 'text', text: '正文' }] }],
    });
    expect(await waitFor(() => !!mounted.container.querySelector('.notos-toc-empty'))).toBe(true);
    expect(mounted.container.querySelector('.notos-toc-empty')?.textContent).toContain('还没有标题');
    await mounted.destroy();
  });
});
