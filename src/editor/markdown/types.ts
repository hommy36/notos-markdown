import type { Node as PMNode, Schema } from '@tiptap/pm/model';

export type Eol = 'lf' | 'crlf';

/** 加载时探测到的文档书写风格，序列化时原样沿用，避免无谓的 Git Diff。 */
export interface DocStyle {
  bullet: '-' | '+' | '*';
  orderedMarker: '.' | ')';
  emphasis: '*' | '_';
  strong: '**' | '__';
  fence: '`' | '~';
  fenceLength: number;
  thematicBreak: '---' | '***' | '___';
  listIndent: number;
  eol: Eol;
  finalNewline: boolean;
  bom: boolean;
  tablePadding: boolean;
}

/** 顶层块快照：原始 Markdown 片段 + 结构签名，用于脏块复用。 */
export interface BlockSnapshot {
  blockKey: string;
  rawSlice: string;
  canonical: string;
}

export interface TextAnchor {
  pmPos: number;
  textOffset: number;
}

export interface ParsedDocument {
  doc: PMNode;
  snapshots: BlockSnapshot[];
  style: DocStyle;
}

export interface SerializeResult {
  /** 已按 style 应用 EOL / BOM / 末尾换行，可直接写盘。 */
  text: string;
  /** textOffset 是相对最终 text 的偏移。 */
  anchors: TextAnchor[];
}

export interface MarkdownCore {
  parseMarkdown(text: string, schema: Schema): ParsedDocument;
  serializeDoc(doc: PMNode, snapshots: BlockSnapshot[], style: DocStyle): SerializeResult;
  detectDocStyle(text: string): DocStyle;
  pmPosToTextOffset(anchors: TextAnchor[], pmPos: number, textLength: number): number;
  textOffsetToPmPos(anchors: TextAnchor[], textOffset: number, docSize: number): number;
  sanitizeHtml(html: string): string;
}
