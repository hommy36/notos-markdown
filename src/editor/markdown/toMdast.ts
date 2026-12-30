import type { Mark, Node as PMNode } from '@tiptap/pm/model';
import { normalizeFootnoteIdentifier } from './mdastTypes';
import type {
  BlockContent,
  ListItem,
  PhrasingContent,
  Root,
  RootContent,
  TableRow,
} from 'mdast';

function wrapMark(mark: Mark, children: PhrasingContent[]): PhrasingContent {
  switch (mark.type.name) {
    case 'bold':
      return { type: 'strong', children };
    case 'italic':
      return { type: 'emphasis', children };
    case 'strike':
      return { type: 'delete', children };
    case 'code':
      return { type: 'inlineCode', value: plain(children) };
    case 'link':
      return {
        type: 'link',
        url: String(mark.attrs.href ?? ''),
        title: (mark.attrs.title ?? undefined) as string | undefined,
        children,
      };
    case 'highlight':
      return { type: 'highlight', children } as unknown as PhrasingContent;
    default:
      return { type: 'strong', children };
  }
}

function plain(children: PhrasingContent[]): string {
  return children
    .map((child) => {
      if (child.type === 'text' || child.type === 'inlineCode') {
        return String((child as { value?: string }).value ?? '');
      }
      if ('children' in child) return plain((child as { children: PhrasingContent[] }).children ?? []);
      return '';
    })
    .join('');
}

function leafToMdast(node: PMNode): PhrasingContent {
  switch (node.type.name) {
    case 'text':
      return { type: 'text', value: node.text ?? '' };
    case 'hardBreak':
      // 软换行还原为段落内的自然换行；硬换行还原为 Markdown 的 break（行尾 \\ / 两个空格）
      return node.attrs.soft ? { type: 'text', value: '\n' } : { type: 'break' };
    case 'wikilink':
      return {
        type: 'wikilink',
        target: String(node.attrs.target ?? ''),
        alias: (node.attrs.alias ?? null) as string | null,
      } as unknown as PhrasingContent;
    case 'tag':
      return { type: 'tag', name: String(node.attrs.name ?? '') } as unknown as PhrasingContent;
    case 'mathInline':
      return { type: 'inlineMath', value: String(node.attrs.latex ?? '') };
    case 'imageInline':
      return {
        type: 'image',
        url: String(node.attrs.src ?? ''),
        alt: String(node.attrs.alt ?? ''),
        title: (node.attrs.title ?? undefined) as string | undefined,
      };
    case 'htmlComment':
      return { type: 'html', value: `<!--${String(node.attrs.text ?? '')}-->` };
    case 'footnoteReference': {
      const label = String(node.attrs.label ?? '');
      return {
        type: 'footnoteReference',
        identifier: normalizeFootnoteIdentifier(label),
        label,
      } as unknown as PhrasingContent;
    }
    default:
      return { type: 'text', value: node.textContent };
  }
}

function inlineRange(
  nodes: readonly PMNode[],
  from: number,
  to: number,
  active: readonly Mark[],
): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let i = from;
  while (i < to) {
    const node = nodes[i]!;
    // 行内代码只能包裹文本（inlineCode 的 value 是纯文本），
    // 图片 / 公式 / wikilink 等原子节点即使带着 code 标记也不能并进去，否则序列化时会整段丢失
    const targetMark = node.marks.find(
      (mark) =>
        !active.some((a) => a.eq(mark)) && !(mark.type.name === 'code' && !node.isText),
    );
    if (!targetMark) {
      out.push(leafToMdast(node));
      i += 1;
      continue;
    }
    const nextActive = [...active, targetMark];
    let j = i;
    while (
      j < to &&
      nodes[j]!.marks.some((mark) => mark.eq(targetMark)) &&
      (targetMark.type.name !== 'code' || nodes[j]!.isText)
    ) {
      j += 1;
    }
    out.push(wrapMark(targetMark, inlineRange(nodes, i, j, nextActive)));
    i = j;
  }
  return out;
}

/** 把 ProseMirror 的行内内容转成 mdast phrasing content。 */
export function inlineToMdast(nodes: readonly PMNode[]): PhrasingContent[] {
  return inlineRange(nodes, 0, nodes.length, []);
}

function blocksToMdast(node: PMNode): RootContent[] {
  const out: RootContent[] = [];
  node.forEach((child) => {
    out.push(blockToMdast(child));
  });
  return out;
}

function listItems(node: PMNode): ListItem[] {
  const out: ListItem[] = [];
  node.forEach((item) => {
    out.push(blockToMdast(item) as unknown as ListItem);
  });
  return out;
}

function headingDepth(level: unknown): 1 | 2 | 3 | 4 | 5 | 6 {
  const value = Number(level ?? 1);
  if (value >= 1 && value <= 6) return value as 1 | 2 | 3 | 4 | 5 | 6;
  return 1;
}

/**
 * 把单个 ProseMirror 块节点转成 mdast 节点。
 * blockKey 等追踪属性不会出现在结果里。
 */
export function blockToMdast(node: PMNode): RootContent {
  switch (node.type.name) {
    case 'paragraph':
      return { type: 'paragraph', children: inlineToMdast(node.content.content) };
    case 'heading':
      return {
        type: 'heading',
        depth: headingDepth(node.attrs.level),
        children: inlineToMdast(node.content.content),
      };
    case 'blockquote':
      return { type: 'blockquote', children: blocksToMdast(node) as BlockContent[] };
    case 'bulletList':
      return {
        type: 'list',
        ordered: false,
        spread: node.attrs.spread !== false,
        children: listItems(node),
      };
    case 'orderedList':
      return {
        type: 'list',
        ordered: true,
        start: Number(node.attrs.start ?? 1),
        spread: node.attrs.spread !== false,
        children: listItems(node),
      };
    case 'listItem':
      return {
        type: 'listItem',
        spread: node.attrs.spread !== false,
        checked: null,
        children: blocksToMdast(node) as BlockContent[],
      };
    case 'taskList':
      return { type: 'list', ordered: false, spread: true, children: listItems(node) };
    case 'taskItem':
      return {
        type: 'listItem',
        spread: true,
        checked: node.attrs.checked === true,
        children: blocksToMdast(node) as BlockContent[],
      };
    case 'codeBlock':
      return {
        type: 'code',
        lang: (node.attrs.lang ?? undefined) as string | undefined,
        meta: (node.attrs.meta ?? undefined) as string | undefined,
        value: node.textContent,
      };
    case 'horizontalRule':
      return { type: 'thematicBreak' };
    case 'image':
      return {
        type: 'image',
        url: String(node.attrs.src ?? ''),
        alt: String(node.attrs.alt ?? ''),
        title: (node.attrs.title ?? undefined) as string | undefined,
      };
    case 'table': {
      const firstRow = node.childCount > 0 ? node.child(0) : null;
      const align: (string | null)[] = [];
      if (firstRow) {
        firstRow.forEach((cell) => {
          align.push((cell.attrs.align ?? null) as string | null);
        });
      }
      return {
        type: 'table',
        align: align as ('center' | 'left' | 'right' | null)[],
        children: blocksToMdast(node) as unknown as TableRow[],
      };
    }
    case 'tableRow':
      return {
        type: 'tableRow',
        children: blocksToMdast(node) as unknown as TableRow['children'],
      };
    case 'tableCell':
    case 'tableHeader': {
      const children: PhrasingContent[] = [];
      node.forEach((child, _offset, index) => {
        if (index > 0) children.push({ type: 'break' });
        if (child.isTextblock) {
          children.push(...inlineToMdast(child.content.content));
        } else if (child.textContent) {
          children.push({ type: 'text', value: child.textContent });
        }
      });
      return { type: 'tableCell', children };
    }
    case 'htmlBlock':
      return { type: 'html', value: String(node.attrs.html ?? '') };
    case 'footnoteDefinition': {
      const label = String(node.attrs.label ?? '');
      return {
        type: 'footnoteDefinition',
        identifier: normalizeFootnoteIdentifier(label),
        label,
        children: blocksToMdast(node) as BlockContent[],
      };
    }
    case 'frontmatter':
      return { type: 'yaml', value: String(node.attrs.yaml ?? '') };
    case 'mathBlock':
      return { type: 'math', value: String(node.attrs.latex ?? '') };
    case 'callout': {
      const kind = String(node.attrs.calloutType ?? 'note');
      const marker = node.attrs.collapsed === true ? '-' : '+';
      const title = String(node.attrs.title ?? '');
      return {
        type: 'callout',
        calloutType: kind,
        title,
        collapsed: node.attrs.collapsed === true,
        children: blocksToMdast(node),
      } as unknown as RootContent;
    }
    case 'mermaid':
      return { type: 'mermaid', value: String(node.attrs.code ?? '') };
    case 'toc':
      // 借 rawBlock 原样输出 [TOC]，避免 mdast 对 [ ] 做转义
      return { type: 'rawBlock', value: '[TOC]' };
    case 'rawBlock':
      return { type: 'rawBlock', value: String(node.attrs.raw ?? '') };
    default:
      return { type: 'paragraph', children: [{ type: 'text', value: node.textContent }] };
  }
}

/** 把整个 ProseMirror doc 转成 mdast root。 */
export function pmToMdast(doc: PMNode): Root {
  const children: RootContent[] = [];
  doc.forEach((child) => {
    children.push(blockToMdast(child));
  });
  return { type: 'root', children };
}
