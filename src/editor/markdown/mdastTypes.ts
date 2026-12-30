import type { BlockContent, Literal, Node, Parent, PhrasingContent } from 'mdast';

/** Notos 支持的 callout 类型。 */
export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export const CALLOUT_KINDS: readonly CalloutKind[] = [
  'note',
  'tip',
  'important',
  'warning',
  'caution',
];

/** 折叠/展开：+ 展开，- 折叠。 */
export const CALLOUT_RE = /^\[!(\w+)\]([+-])?\s*(.*)$/;

export interface CalloutNode extends Parent {
  type: 'callout';
  calloutType: CalloutKind;
  title: string;
  collapsed: boolean;
  children: BlockContent[];
}

export interface WikilinkNode extends Node {
  type: 'wikilink';
  target: string;
  alias: string | null;
}

export interface TagNode extends Node {
  type: 'tag';
  name: string;
}

export interface HighlightNode extends Node {
  type: 'highlight';
  children: PhrasingContent[];
}

export interface MermaidNode extends Literal {
  type: 'mermaid';
}

export interface RawBlockNode extends Literal {
  type: 'rawBlock';
}

export interface YamlNode extends Literal {
  type: 'yaml';
}

declare module 'mdast' {
  interface RootContentMap {
    callout: CalloutNode;
    mermaid: MermaidNode;
    rawBlock: RawBlockNode;
    yaml: YamlNode;
  }

  interface BlockContentMap {
    callout: CalloutNode;
    mermaid: MermaidNode;
    rawBlock: RawBlockNode;
  }

  interface PhrasingContentMap {
    wikilink: WikilinkNode;
    tag: TagNode;
    highlight: HighlightNode;
  }
}

/** 行内 HTML 注释：`<!-- ... -->`。 */
export const HTML_COMMENT_RE = /^<!--([\s\S]*)-->$/;

/**
 * GFM 脚注 identifier 归一化（与 mdast-util-gfm-footnote 的规则一致）：
 * 小写并把空白折叠成 `-`。
 */
export function normalizeFootnoteIdentifier(label: string): string {
  return label.trim().toLowerCase().replace(/[\t\n\r ]+/g, '-');
}

/** 从 mdast 脚注节点取出展示用的 label（优先 label，其次 identifier）。 */
export function footnoteLabelOf(node: {
  label?: string | null;
  identifier?: string | null;
}): string {
  const label = String(node.label ?? '').trim();
  if (label) return label;
  return String(node.identifier ?? '').trim();
}

/** 清洗 HTML 注释内容，避免提前闭合注释块。 */
export function sanitizeCommentText(text: string): string {
  return text.replace(/-->/g, '--');
}
