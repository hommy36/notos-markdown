import type { JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import type { Nodes, Parent, PhrasingContent, Root, RootContent } from 'mdast';
import { HTML_COMMENT_RE, footnoteLabelOf, type CalloutKind } from './mdastTypes';

export interface MarkJson {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface MdastToPMOptions {
  schema: Schema;
  source: string;
  /** 为每个顶层块生成 blockKey 的回调。 */
  nextBlockKey: () => string;
}

function isParent(node: unknown): node is Parent {
  return !!node && typeof node === 'object' && Array.isArray((node as Parent).children);
}

function sourceSlice(node: Nodes, source: string): string {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== 'number' || typeof end !== 'number') return '';
  return source.slice(start, end);
}

/**
 * 把 mdast 转换为 ProseMirror JSONContent。
 * 未覆盖的语法降级为 rawBlock（块级）或原始文本（行内），保证内容不丢失。
 */
export function mdastToPMJson(root: Root, options: MdastToPMOptions): JSONContent {
  const { source, nextBlockKey } = options;
  const children: JSONContent[] = [];

  for (const node of root.children as RootContent[]) {
    const json = blockToJson(node, source, []);
    if (!json) continue;
    const attrs = { ...(json.attrs ?? {}) };
    attrs.blockKey = nextBlockKey();
    json.attrs = attrs;
    children.push(json);
  }

  return { type: 'doc', content: children };
}

function blockToJson(
  node: unknown,
  source: string,
  marks: MarkJson[],
  nested = false,
): JSONContent | null {
  const n = node as Record<string, any>;

  switch (n.type) {
    case 'paragraph': {
      // 独占一行的图片提升为块级 image 节点
      const kids = (n.children ?? []) as PhrasingContent[];
      if (kids.length === 1 && kids[0]?.type === 'image') {
        return imageToJson(kids[0] as any);
      }
      // 独占一段的 [TOC] 提升为自动目录块（大小写不敏感，与 Typora 一致；只认顶层段落）
      if (
        !nested &&
        kids.length === 1 &&
        kids[0]?.type === 'text' &&
        /^\[toc\]$/i.test(String((kids[0] as { value?: string }).value ?? '').trim())
      ) {
        return { type: 'toc' };
      }
      return { type: 'paragraph', content: inlineToJson(kids, source, marks) };
    }
    case 'heading':
      return {
        type: 'heading',
        attrs: { level: Math.min(6, Math.max(1, Number(n.depth) || 1)) },
        content: inlineToJson(n.children ?? [], source, marks),
      };
    case 'blockquote':
      return { type: 'blockquote', content: blocksToJson(n.children ?? [], source) };
    case 'list': {
      const items = (n.children ?? []) as any[];
      const isTask = items.length > 0 && items.every((item) => item && item.type === 'listItem');
      const task = isTask && items.some((item) => item.checked !== null && item.checked !== undefined);
      if (task) {
        return {
          type: 'taskList',
          content: items.map((item) => ({
            type: 'taskItem',
            attrs: { checked: item.checked === true },
            content: itemChildren(item, source),
          })),
        };
      }
      if (n.ordered) {
        return {
          type: 'orderedList',
          attrs: { start: typeof n.start === 'number' ? n.start : 1 },
          content: items.map((item) => ({
            type: 'listItem',
            attrs: { checked: null, spread: item.spread !== false },
            content: itemChildren(item, source),
          })),
        };
      }
      return {
        type: 'bulletList',
        content: items.map((item) => ({
          type: 'listItem',
          attrs: { checked: null, spread: item.spread !== false },
          content: itemChildren(item, source),
        })),
      };
    }
    case 'code': {
      const lang = (n.lang ?? '') as string;
      if (lang.toLowerCase() === 'mermaid') {
        return { type: 'mermaid', attrs: { code: String(n.value ?? '') } };
      }
      return {
        type: 'codeBlock',
        attrs: { lang: lang || null, meta: (n.meta ?? null) as string | null },
        content: n.value ? [{ type: 'text', text: String(n.value) }] : [],
      };
    }
    case 'thematicBreak':
      return { type: 'horizontalRule' };
    case 'image':
      return imageToJson(n);
    case 'html':
      return { type: 'htmlBlock', attrs: { html: String(n.value ?? '') } };
    case 'yaml':
      return { type: 'frontmatter', attrs: { yaml: String(n.value ?? '') } };
    case 'footnoteDefinition':
      return {
        type: 'footnoteDefinition',
        attrs: { label: footnoteLabelOf(n) },
        content: blocksToJson(n.children ?? [], source),
      };
    case 'math':
      return { type: 'mathBlock', attrs: { latex: String(n.value ?? '') } };
    case 'table': {
      const aligns: (string | null)[] = Array.isArray(n.align) ? n.align : [];
      const rows = (n.children ?? []) as any[];
      return {
        type: 'table',
        content: rows.map((row, rowIndex) => ({
          type: 'tableRow',
          content: ((row.children ?? []) as any[]).map((cell, cellIndex) => ({
            type: rowIndex === 0 ? 'tableHeader' : 'tableCell',
            attrs: { align: aligns[cellIndex] ?? cell.align ?? null },
            content: [
              {
                type: 'paragraph',
                content: inlineToJson(cell.children ?? [], source, []),
              },
            ],
          })),
        })),
      };
    }
    case 'tableRow':
      return { type: 'tableRow', content: blocksToJson(n.children ?? [], source) };
    case 'tableCell':
      return {
        type: 'tableCell',
        attrs: { align: n.align ?? null },
        content: blocksToJson(n.children ?? [], source),
      };
    case 'callout':
      return {
        type: 'callout',
        attrs: {
          calloutType: (n.calloutType ?? 'note') as CalloutKind,
          title: String(n.title ?? ''),
          collapsed: n.collapsed === true,
        },
        content: blocksToJson(n.children ?? [], source),
      };
    case 'mermaid':
      return { type: 'mermaid', attrs: { code: String(n.value ?? '') } };
    case 'rawBlock':
      return { type: 'rawBlock', attrs: { raw: String(n.value ?? '') } };
    default:
      // 未覆盖的块级语法 -> rawBlock 降级
      return { type: 'rawBlock', attrs: { raw: sourceSlice(node as Nodes, source) } };
  }
}

function itemChildren(item: any, source: string): JSONContent[] {
  const children = blocksToJson(item.children ?? [], source);
  return children.length > 0 ? children : [{ type: 'paragraph' }];
}

function imageToJson(node: any): JSONContent {
  return {
    type: 'image',
    attrs: {
      src: String(node.url ?? ''),
      alt: String(node.alt ?? ''),
      title: (node.title ?? null) as string | null,
    },
  };
}

function blocksToJson(nodes: unknown[], source: string): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    const json = blockToJson(node, source, [], true);
    if (!json) continue;
    if (json.type === 'tableRow') {
      out.push(json);
      continue;
    }
    out.push(json);
  }
  return out;
}

function inlineToJson(nodes: unknown[], source: string, marks: MarkJson[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes as any[]) {
    switch (node.type) {
      case 'text': {
        // 段落内的自然换行（mdast 文本里的 \n）是软换行，拆成显式的 soft 换行节点，
        // 不再把 \n 留在文本节点里（contenteditable 会把它变成 <br> 并被当成硬换行）。
        const lines = String(node.value ?? '').split('\n');
        lines.forEach((line, index) => {
          if (index > 0) out.push({ type: 'hardBreak', attrs: { soft: true } });
          if (line) out.push({ type: 'text', text: line, ...(marks.length ? { marks } : {}) });
        });
        break;
      }
      case 'emphasis':
        out.push(...inlineToJson(node.children ?? [], source, [...marks, { type: 'italic' }]));
        break;
      case 'strong':
        out.push(...inlineToJson(node.children ?? [], source, [...marks, { type: 'bold' }]));
        break;
      case 'delete':
        out.push(...inlineToJson(node.children ?? [], source, [...marks, { type: 'strike' }]));
        break;
      case 'inlineCode':
        out.push({
          type: 'text',
          text: String(node.value ?? ''),
          ...(marks.length ? { marks } : {}),
          marks: [...marks, { type: 'code' }],
        });
        break;
      case 'link':
        out.push(
          ...inlineToJson(node.children ?? [], source, [
            ...marks,
            {
              type: 'link',
              attrs: { href: String(node.url ?? ''), title: (node.title ?? null) as string | null },
            },
          ]),
        );
        break;
      case 'break':
        out.push({ type: 'hardBreak' });
        break;
      case 'inlineMath':
        out.push({ type: 'mathInline', attrs: { latex: String(node.value ?? '') } });
        break;
      case 'wikilink':
        out.push({
          type: 'wikilink',
          attrs: { target: String(node.target ?? ''), alias: (node.alias ?? null) as string | null },
        });
        break;
      case 'tag':
        out.push({ type: 'tag', attrs: { name: String(node.name ?? '') } });
        break;
      case 'highlight':
        out.push(...inlineToJson(node.children ?? [], source, [...marks, { type: 'highlight' }]));
        break;
      case 'image':
        // 段落 / 标题 / 表格等行内语境里的图片用行内节点表达；
        // 独占一段的单张图片由 blockToJson 提升为块级 image
        out.push({
          type: 'imageInline',
          attrs: {
            src: String(node.url ?? ''),
            alt: String(node.alt ?? ''),
            title: (node.title ?? null) as string | null,
          },
          ...(marks.length ? { marks } : {}),
        });
        break;
      case 'html': {
        const value = String(node.value ?? '');
        const comment = HTML_COMMENT_RE.exec(value);
        if (comment) {
          // 行内 HTML 注释 -> 原子节点；其余行内 html 保持原来的文本降级
          out.push({ type: 'htmlComment', attrs: { text: comment[1] ?? '' } });
        } else {
          out.push({ type: 'text', text: value });
        }
        break;
      }
      case 'footnoteReference':
        out.push({ type: 'footnoteReference', attrs: { label: footnoteLabelOf(node) } });
        break;
      default:
        out.push({ type: 'text', text: sourceSlice(node as Nodes, source) });
        break;
    }
  }
  return out;
}

export { isParent };
