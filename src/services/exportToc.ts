import { headingSlugs } from '../utils/slug';

/**
 * 导出 HTML 后处理：
 * - 给文档里的标题补上稳定的 `id`（与「复制块链接」同一套 GitHub 风格 slug，重名追加 -1 / -2）；
 * - 把 [TOC] 目录里的惰性按钮换成指向对应标题的锚点链接，导出文件里可直接点击跳转。
 *
 * 目录条目与文档标题按文档顺序一一对应；没有 [TOC] 的文档只会补标题 id。
 */
export function linkTocEntries(article: HTMLElement): void {
  const headings = Array.from(article.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
  if (headings.length === 0) return;
  const slugs = headingSlugs(headings.map((h) => (h.textContent ?? '').trim()));
  const ids = headings.map((h, i) => h.id || slugs[i] || 'section');
  headings.forEach((h, i) => {
    if (!h.id) h.id = ids[i]!;
  });

  const blocks = Array.from(article.querySelectorAll<HTMLElement>('.notos-toc-block'));
  for (const block of blocks) {
    const entries = Array.from(block.querySelectorAll<HTMLElement>('button.notos-toc-entry'));
    entries.forEach((entry, i) => {
      const id = ids[i];
      if (!id) return;
      const anchor = article.ownerDocument.createElement('a');
      anchor.className = entry.className;
      anchor.setAttribute('href', '#' + id);
      for (const name of ['data-level', 'style', 'title']) {
        const value = entry.getAttribute(name);
        if (value !== null) anchor.setAttribute(name, value);
      }
      anchor.textContent = entry.textContent;
      entry.replaceWith(anchor);
    });
  }
}
