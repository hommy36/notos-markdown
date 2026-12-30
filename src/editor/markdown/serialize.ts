import { toMarkdown } from 'mdast-util-to-markdown';
import type { Options as ToMarkdownOptions } from 'mdast-util-to-markdown';
import { gfmToMarkdown } from 'mdast-util-gfm';
import { mathToMarkdown } from 'mdast-util-math';
import { frontmatterToMarkdown } from 'mdast-util-frontmatter';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Root } from 'mdast';
import type { BlockSnapshot, DocStyle, SerializeResult, TextAnchor } from './types';
import { blockToMdast } from './toMdast';
import { canonicalizeNode } from '../utils/canonical';
import {
  createSnapshotConsumer,
  findSnapshotByKey,
  splitLeadingWhitespace,
  splitTrailingWhitespace,
} from './dirtyBlocks';

/**
 * 自研语法的 toMarkdown handler。
 * highlight 用 ==text==，wikilink 用 [[target|alias]]，tag 用 #name。
 */
const customHandlers = {
  wikilink: (node: any) => {
    const alias = node?.alias ? String(node.alias) : '';
    return alias ? `[[${node.target}|${alias}]]` : `[[${node.target}]]`;
  },
  tag: (node: any) => `#${node.name}`,
  highlight: (node: any, _parent: unknown, state: any, info: any) => {
    const exit = state.enter('phrasing');
    const value = state.containerPhrasing(node, info);
    exit();
    return `==${value}==`;
  },
  mermaid: (node: any) => {
    const value = String(node?.value ?? '');
    const longest = (value.match(/`+/g) ?? []).reduce((max, cur) => Math.max(max, cur.length), 0);
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `${fence}mermaid\n${value.replace(/\n+$/, '')}\n${fence}`;
  },
  rawBlock: (node: any) => String(node?.value ?? ''),
  // callout 序列化成引用块：> [!note]+ 标题
  callout: (node: any, _parent: unknown, state: any, info: any) => {
    const kind = String(node?.calloutType ?? 'note');
    const marker = node?.collapsed ? '-' : '+';
    const title = String(node?.title ?? '');
    const head = `[!${kind}]${marker} ${title}`;
    const body = state.containerFlow(node, { ...info, before: '', after: '' });
    const bodyLines = body
      ? String(body)
          .replace(/^\n+/, '')
          .replace(/\n+$/, '')
          .split('\n')
      : [];
    const lines = [head, ...bodyLines];
    return lines.map((line) => (line.length > 0 ? `> ${line}` : '>')).join('\n');
  },
} as unknown as ToMarkdownOptions['handlers'];

/** 按文档风格构造 toMarkdown 选项。 */
export function toMarkdownOptions(style: DocStyle): ToMarkdownOptions {
  return {
    bullet: style.bullet,
    bulletOrdered: style.orderedMarker,
    emphasis: style.emphasis,
    strong: style.strong === '__' ? '_' : '*',
    fence: style.fence,
    rule: style.thematicBreak.charAt(0) as '*' | '-' | '_',
    listItemIndent: style.listIndent >= 4 ? 'tab' : 'one',
    handlers: customHandlers,
    extensions: [
      gfmToMarkdown({
        tableCellPadding: style.tablePadding,
        tablePipeAlign: style.tablePadding,
      }) as unknown as ToMarkdownOptions,
      mathToMarkdown() as unknown as ToMarkdownOptions,
      frontmatterToMarkdown() as unknown as ToMarkdownOptions,
    ],
  };
}

/** 序列化单个顶层块（规范化文本，不含块间分隔符）。 */
export function serializeBlock(node: PMNode, style: DocStyle): string {
  const mdast = blockToMdast(node);
  const root: Root = { type: 'root', children: [mdast] };
  const result = toMarkdown(root as never, toMarkdownOptions(style));
  return result.replace(/\n+$/, '');
}

function countNewlines(text: string, offset: number): number {
  let count = 0;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

/**
 * 某个块之前的分隔空白：取该块在原文中的位置，前一个原始块 rawSlice 的尾部空白。
 * 原首块被拖到非首位或新块无快照时，必须至少保证包含换行，防止块粘连。
 */
function separatorBefore(
  block: PMNode,
  snapshots: BlockSnapshot[],
  indexByKey: Map<string, number>,
): string {
  const key = block.attrs.blockKey as string | undefined;
  if (!key) return '\n\n';
  const index = indexByKey.get(key);
  if (index === undefined || index === 0) return '\n\n';
  const separator = splitTrailingWhitespace(snapshots[index - 1]!.rawSlice).separator;
  return separator.includes('\n') ? separator : '\n\n';
}

/** 最后一个块之后的尾部空白：沿用原文档末尾的尾部空白。 */
function trailingAfter(snapshots: BlockSnapshot[]): string {
  if (snapshots.length === 0) return '';
  return splitTrailingWhitespace(snapshots[snapshots.length - 1]!.rawSlice).separator;
}

/**
 * 把 ProseMirror 文档序列化回 Markdown。
 *
 * - 未改动的顶层块直接复用加载时的原始片段（rawSlice），保证字节级一致；
 * - 改动的块输出规范化序列化文本，块之间的分隔空白沿用原文；
 * - 返回的 text 已按 style 应用 EOL / BOM / 末尾换行，可直接写盘；
 * - anchors 的 textOffset 相对最终 text。
 */
export function serializeDoc(
  doc: PMNode,
  snapshots: BlockSnapshot[],
  style: DocStyle,
): SerializeResult {
  const consumer = createSnapshotConsumer(snapshots);
  const indexByKey = new Map<string, number>();
  snapshots.forEach((snapshot, index) => indexByKey.set(snapshot.blockKey, index));

  const blocks: PMNode[] = [];
  doc.forEach((block) => blocks.push(block));
  // 末尾的空段落只是光标占位（如代码块 / 公式块提交后补的段落），不属于文档内容，不写回 Markdown
  while (blocks.length > 0) {
    const last = blocks[blocks.length - 1]!;
    if (last.type.name !== 'paragraph' || last.content.size > 0) break;
    blocks.pop();
  }

  const parts: string[] = [];
  const anchors: TextAnchor[] = [];
  let textOffset = 0;
  let pmOffset = 0;

  blocks.forEach((block, index) => {
    if (index > 0) {
      const separator = separatorBefore(block, snapshots, indexByKey);
      parts.push(separator);
      textOffset += separator.length;
    }

    const canonical = canonicalizeNode(block);
    const matched = consumer.take(canonical);
    let content: string;
    if (matched) {
      content = splitTrailingWhitespace(matched.rawSlice).content;
      if (index > 0 && snapshots.length > 0 && matched.blockKey === snapshots[0]!.blockKey) {
        content = splitLeadingWhitespace(content).content;
      }
    } else {
      const original = findSnapshotByKey(snapshots, block.attrs.blockKey as string | undefined);
      const fresh = serializeBlock(block, style);
      content =
        original && index === 0
          ? splitLeadingWhitespace(original.rawSlice).leading + fresh
          : fresh;
    }

    const pmPos = pmOffset + 1;
    anchors.push({ pmPos, textOffset });

    let plainLength = 0;
    block.descendants((child, relativePos) => {
      if (!child.isText) return true;
      // descendants 的 relativePos 已经相对块内容起点（pmPos），不能再加 1，
      // 否则块内偏移会整体右移一位
      anchors.push({ pmPos: pmPos + relativePos, textOffset: textOffset + plainLength });
      plainLength += child.text?.length ?? 0;
      return true;
    });

    // 块内容末尾锚点：没有它，最后一块之后的文本偏移会在 textMap 里退化
    // （最后两个锚点 textOffset 相同），区间选择塌缩成光标。
    // 原子块（content.size === 0）不加，否则 pmPos 与 textOffset 的单调性会被破坏。
    if (block.content.size > 0) {
      anchors.push({
        pmPos: pmOffset + block.nodeSize - 1,
        textOffset: textOffset + content.length,
      });
    }

    parts.push(content);
    textOffset += content.length;
    pmOffset += block.nodeSize;
  });

  if (blocks.length > 0) {
    const trailing = trailingAfter(snapshots);
    parts.push(trailing);
    textOffset += trailing.length;
  }

  let text = parts.join('');
  text = text.replace(/\r\n/g, '\n');

  if (text.length > 0) {
    if (style.finalNewline) {
      if (!text.endsWith('\n')) text += '\n';
    } else {
      text = text.replace(/\n+$/, '');
    }
  }

  let outAnchors = anchors;
  if (style.eol === 'crlf') {
    const lfText = text;
    text = text.replace(/\n/g, '\r\n');
    outAnchors = anchors.map((anchor) => ({
      pmPos: anchor.pmPos,
      textOffset: anchor.textOffset + countNewlines(lfText, anchor.textOffset),
    }));
  }

  if (style.bom) {
    text = `\uFEFF${text}`;
    outAnchors = outAnchors.map((anchor) => ({
      pmPos: anchor.pmPos,
      textOffset: anchor.textOffset + 1,
    }));
  }

  return { text, anchors: outAnchors };
}
