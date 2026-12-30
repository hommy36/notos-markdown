import { describe, expect, it } from 'vitest';
import { linkTocEntries } from './exportToc';

function article(html: string): HTMLElement {
  const el = document.createElement('article');
  el.innerHTML = html;
  return el;
}

describe('linkTocEntries 导出目录锚点', () => {
  it('给标题补 id 并把目录按钮替换成对应锚点', () => {
    const el = article(`
      <h1>目录功能测试</h1>
      <div class="notos-toc-block">
        <div class="notos-toc-title">目录</div>
        <nav class="notos-toc-list">
          <button class="notos-toc-entry" data-level="1" style="padding-left: 10px;" title="目录功能测试">目录功能测试</button>
          <button class="notos-toc-entry" data-level="2" style="padding-left: 26px;" title="第一节：背景">第一节：背景</button>
        </nav>
      </div>
      <h2>第一节：背景</h2>
      <p>正文</p>
    `);
    linkTocEntries(el);

    const headings = Array.from(el.querySelectorAll('h1, h2'));
    expect(headings.map((h) => h.id)).toEqual(['目录功能测试', '第一节背景']);
    expect(el.querySelectorAll('button.notos-toc-entry').length).toBe(0);
    const anchors = Array.from(el.querySelectorAll<HTMLAnchorElement>('a.notos-toc-entry'));
    expect(anchors.map((a) => a.getAttribute('href'))).toEqual(['#目录功能测试', '#第一节背景']);
    expect(anchors.map((a) => a.textContent)).toEqual(['目录功能测试', '第一节：背景']);
    expect(anchors[1]!.getAttribute('data-level')).toBe('2');
    expect(anchors[1]!.getAttribute('style')).toBe('padding-left: 26px;');
    expect(anchors[1]!.getAttribute('title')).toBe('第一节：背景');
  });

  it('重复标题沿用 slug 去重规则（-1 / -2），并覆盖引用里的标题', () => {
    const el = article(`
      <h1>总览</h1>
      <div class="notos-toc-block"><nav class="notos-toc-list">
        <button class="notos-toc-entry" data-level="1">总览</button>
        <button class="notos-toc-entry" data-level="2">引用里的标题</button>
        <button class="notos-toc-entry" data-level="2">重复标题</button>
        <button class="notos-toc-entry" data-level="2">重复标题</button>
      </nav></div>
      <blockquote><h2>引用里的标题</h2></blockquote>
      <h2>重复标题</h2>
      <h2>重复标题</h2>
    `);
    linkTocEntries(el);
    const ids = Array.from(el.querySelectorAll('h1, h2')).map((h) => h.id);
    expect(ids).toEqual(['总览', '引用里的标题', '重复标题', '重复标题-1']);
    const hrefs = Array.from(el.querySelectorAll<HTMLAnchorElement>('a.notos-toc-entry')).map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toEqual(['#总览', '#引用里的标题', '#重复标题', '#重复标题-1']);
  });

  it('已有 id 的标题保持原 id，锚点指向该 id', () => {
    const el = article(`
      <h2 id="custom-anchor">自定义标题</h2>
      <div class="notos-toc-block"><nav class="notos-toc-list">
        <button class="notos-toc-entry" data-level="2">自定义标题</button>
      </nav></div>
    `);
    linkTocEntries(el);
    expect(el.querySelector('h2')!.id).toBe('custom-anchor');
    const a = el.querySelector<HTMLAnchorElement>('a.notos-toc-entry')!;
    expect(a.getAttribute('href')).toBe('#custom-anchor');
  });

  it('没有目录块的文档只补标题 id；重复调用幂等', () => {
    const el = article('<h1>只有标题</h1><p>正文</p>');
    linkTocEntries(el);
    expect(el.querySelector('h1')!.id).toBe('只有标题');
    expect(el.querySelectorAll('a.notos-toc-entry').length).toBe(0);

    const withToc = article(
      '<h1>标题</h1><div class="notos-toc-block"><nav class="notos-toc-list"><button class="notos-toc-entry" data-level="1">标题</button></nav></div>',
    );
    linkTocEntries(withToc);
    linkTocEntries(withToc);
    expect(withToc.querySelectorAll('a.notos-toc-entry').length).toBe(1);
    expect(withToc.querySelector('a.notos-toc-entry')!.getAttribute('href')).toBe('#标题');
  });

  it('目录块位于文档中间或出现两次时，每个目录块都按标题顺序映射', () => {
    const block = `
      <div class="notos-toc-block"><nav class="notos-toc-list">
        <button class="notos-toc-entry" data-level="1">开头</button>
        <button class="notos-toc-entry" data-level="2">中间</button>
        <button class="notos-toc-entry" data-level="2">结尾</button>
      </nav></div>`;
    const el = article(`
      <h1>开头</h1>
      ${block}
      <h2>中间</h2>
      <p>正文</p>
      ${block}
      <h2>结尾</h2>
    `);
    linkTocEntries(el);
    expect(Array.from(el.querySelectorAll('h1, h2')).map((h) => h.id)).toEqual(['开头', '中间', '结尾']);
    const blocks = Array.from(el.querySelectorAll('.notos-toc-block'));
    expect(blocks.length).toBe(2);
    for (const b of blocks) {
      const hrefs = Array.from(b.querySelectorAll<HTMLAnchorElement>('a.notos-toc-entry')).map((a) =>
        a.getAttribute('href'),
      );
      expect(hrefs).toEqual(['#开头', '#中间', '#结尾']);
      expect(b.querySelectorAll('button.notos-toc-entry').length).toBe(0);
    }
  });

  it('没有标题时不抛错也不改动目录', () => {
    const el = article('<div class="notos-toc-block"><div class="notos-toc-empty">文档中还没有标题</div></div>');
    expect(() => linkTocEntries(el)).not.toThrow();
    expect(el.querySelector('.notos-toc-empty')).not.toBeNull();
  });
});
