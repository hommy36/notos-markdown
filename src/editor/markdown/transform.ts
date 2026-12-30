import type { Nodes, Parent, PhrasingContent, Root, RootContent } from 'mdast';
import type { Position } from 'unist';
import { CALLOUT_KINDS, CALLOUT_RE, type CalloutKind } from './mdastTypes';

type AnyNode = Nodes | Root;

function childrenOf(node: AnyNode): AnyNode[] {
  const kids = (node as { children?: AnyNode[] }).children;
  return Array.isArray(kids) ? kids : [];
}

/** 取节点内的纯文本（不含标记）。 */
function plainText(node: AnyNode): string {
  if (node.type === 'text') return String((node as any).value ?? '');
  if (node.type === 'inlineCode') return String((node as any).value ?? '');
  return childrenOf(node).map(plainText).join('');
}

/**
 * wikilink / highlight / tag 的行内匹配。
 * 只在 text 节点内匹配，跳过 code / inlineCode / link / html 内部。
 */
const INLINE_RE =
  /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|==(.+?)==|(?<=^|\s)#([\p{L}\p{N}_/-]+)/gu;

/**
 * 把 blockquote 首段的 callout 标记转成 callout 节点。
 * 形如 `> [!note] 标题`，+/- 表示展开/折叠，未知类型归为 note。
 */
export function transformCallouts(root: Root): void {
  transformChildren(root as unknown as { children: AnyNode[] });
}

function transformChildren(parent: { children: AnyNode[] }): void {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i]!;
    const callout = toCallout(child);
    if (callout) {
      parent.children[i] = callout;
      transformChildren(callout as unknown as { children: AnyNode[] });
      continue;
    }
    if (childrenOf(child).length > 0) {
      transformChildren(child as unknown as { children: AnyNode[] });
    }
  }
}

/**
 * 把段落的行内内容按「第一个换行」拆成两半：
 * `line` 是第一行，`rest` 是其余内容。
 */
/**
 * 取节点某个区间的 position（offset 准确，行列为近似值）。
 * 变换生成的新节点必须继承 position，否则上层按 offset 计算的区间会错位。
 */
function slicePosition(node: AnyNode, from: number, to: number): Position | undefined {
  const value = String((node as { value?: string }).value ?? '');
  const position = (node as { position?: Position }).position;
  if (!position?.start || !position?.end) return undefined;
  const baseOffset = position.start.offset ?? 0;
  return {
    start: {
      line: position.start.line,
      column: position.start.column + from,
      offset: baseOffset + from,
    },
    end: {
      line: position.end.line,
      column: position.end.column - (value.length - to),
      offset: baseOffset + to,
    },
  };
}

/** 切分文本节点时保留 position（offset 必须准确，行列只是近似值）。 */
function sliceTextNode(node: AnyNode, from: number, to: number): AnyNode {
  const value = String((node as { value?: string }).value ?? '');
  const sliced = value.slice(from, to);
  const position = slicePosition(node, from, to);
  if (!position) {
    return { type: 'text', value: sliced } as unknown as AnyNode;
  }
  return { type: 'text', value: sliced, position } as unknown as AnyNode;
}

function splitFirstLine(children: AnyNode[]): { line: AnyNode[]; rest: AnyNode[] } {
  const line: AnyNode[] = [];
  const rest: AnyNode[] = [];
  let done = false;

  for (const child of children) {
    if (done) {
      rest.push(child);
      continue;
    }
    if (child.type === 'text') {
      const value = String((child as { value?: string }).value ?? '');
      const index = value.indexOf('\n');
      if (index === -1) {
        line.push(child);
        continue;
      }
      if (index > 0) {
        line.push(sliceTextNode(child, 0, index));
      }
      if (value.length > index + 1) {
        rest.push(sliceTextNode(child, index + 1, value.length));
      }
      done = true;
      continue;
    }
    line.push(child);
  }

  return { line, rest };
}

function toCallout(node: AnyNode): RootContent | null {
  if (node.type !== 'blockquote') return null;
  const kids = childrenOf(node);
  const first = kids[0];
  if (!first || first.type !== 'paragraph') return null;

  const { line, rest } = splitFirstLine(childrenOf(first));
  const text = line.map(plainText).join('');
  const match = CALLOUT_RE.exec(text);
  if (!match) return null;

  const rawKind = (match[1] ?? '').toLowerCase();
  const kind: CalloutKind = (CALLOUT_KINDS as readonly string[]).includes(rawKind)
    ? (rawKind as CalloutKind)
    : 'note';
  const collapsed = match[2] === '-';
  const title = match[3] ?? '';

  const body: RootContent[] = [];
  if (rest.length > 0) {
    body.push({
      type: 'paragraph',
      children: rest as PhrasingContent[],
    } as unknown as RootContent);
  }
  body.push(...(kids.slice(1) as RootContent[]));

  return {
    type: 'callout',
    calloutType: kind,
    title,
    collapsed,
    children: body,
    // 必须继承原 blockquote 的 position，否则顶层块的 offset 会错位
    position: (node as { position?: Position }).position,
  } as unknown as RootContent;
}

/**
 * 把 text 节点里的 wikilink / 高亮 / 标签切成独立的行内节点。
 */
export function transformInlineSyntax(root: Root): void {
  transformInlineChildren(root as unknown as { children: AnyNode[] });
}

const SKIP_CHILDREN = new Set(['code', 'inlineCode', 'link', 'html']);

function transformInlineChildren(parent: { children: AnyNode[] }): void {
  const out: AnyNode[] = [];
  for (const child of parent.children) {
    if (child.type === 'text') {
      out.push(...splitText(child));
      continue;
    }
    out.push(child);
    if (!SKIP_CHILDREN.has(child.type) && childrenOf(child).length > 0) {
      transformInlineChildren(child as unknown as { children: AnyNode[] });
    }
  }
  parent.children = out;
}

function splitText(node: AnyNode): AnyNode[] {
  const value = String((node as any).value ?? '');
  if (!value) return [node];

  const re = new RegExp(INLINE_RE.source, 'gu');
  const out: AnyNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(value)) !== null) {
    if (match.index > last) {
      out.push(sliceTextNode(node, last, match.index));
    }
    const [, linkTarget, linkAlias, highlightBody, tagName] = match;
    const position = slicePosition(node, match.index, match.index + match[0].length);
    if (linkTarget !== undefined) {
      out.push({
        type: 'wikilink',
        target: linkTarget.trim(),
        alias: linkAlias ? linkAlias.trim() : null,
        position,
      } as unknown as AnyNode);
    } else if (highlightBody !== undefined) {
      out.push({
        type: 'highlight',
        children: [{ type: 'text', value: highlightBody } as PhrasingContent],
        position,
      } as unknown as AnyNode);
    } else if (tagName !== undefined) {
      out.push({
        type: 'tag',
        name: tagName,
        position,
      } as unknown as AnyNode);
    }
    last = match.index + match[0].length;
  }

  if (last < value.length) {
    out.push(sliceTextNode(node, last, value.length));
  }

  return out.length > 0 ? out : [node];
}

/**
 * 依次执行所有自研 mdast 变换。
 */
export function transformMarkdown(root: Root): Root {
  transformCallouts(root);
  transformInlineSyntax(root);
  return root;
}

export type { Parent };
