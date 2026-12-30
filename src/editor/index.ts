/**
 * Notos 编辑器核心的统一出口。
 *
 * 外壳只需要从这里 import：
 * - `buildExtensions` / `createSchema` 构建编辑器与 schema；
 * - `parseMarkdown` / `serializeDoc` 做 Markdown 往返；
 * - `EditorContext` 是编辑器核心与外壳之间的唯一耦合面。
 */

export type { EditorContext } from './types';
export { BLOCK_KEY_ATTR } from './constants';

export { buildExtensions, createSchema } from './schema/extensions';
export { BlockKey, ListAttributes, BLOCK_TYPES } from './schema/attributes';
export {
  MARK_MAPPINGS,
  MD_MARK_BY_PM,
  PM_MARK_BY_MD,
  HIGHLIGHT_MARK,
  type MarkMapping,
} from './schema/marks';
export {
  createCustomNodes,
  createCallout,
  createMathBlock,
  createMathInline,
  createCodeBlock,
  createMermaid,
  createImage,
  createWikilink,
  createTag,
  createFrontmatter,
  createHtmlBlock,
  createRawBlock,
  CALLOUT_TYPES,
  type CalloutType,
} from './schema/nodes';

export {
  BlockRules,
  MathRules,
  TableRules,
  buildBlockRules,
  buildMathRules,
} from './input-rules';

export { parseMarkdown } from './markdown/parse';
export { serializeDoc, serializeBlock, toMarkdownOptions } from './markdown/serialize';
export { detectDocStyle, DEFAULT_DOC_STYLE } from './markdown/docStyle';
export { sanitizeHtml } from './markdown/sanitize';
export { pmPosToTextOffset, textOffsetToPmPos } from './markdown/textMap';
export {
  buildSnapshots,
  createSnapshotConsumer,
  findSnapshotByKey,
  splitLeadingWhitespace,
  splitTrailingWhitespace,
  type SnapshotConsumer,
  type SnapshotEntry,
} from './markdown/dirtyBlocks';
export { transformMarkdown, transformCallouts, transformInlineSyntax } from './markdown/transform';
export { pmToMdast, blockToMdast, inlineToMdast } from './markdown/toMdast';
export { mdastToPMJson } from './markdown/fromMdast';
export { canonicalizeNode } from './utils/canonical';
export { safeTextSelection } from './utils/selection';

export type {
  BlockSnapshot,
  DocStyle,
  Eol,
  MarkdownCore,
  ParsedDocument,
  SerializeResult,
  TextAnchor,
} from './markdown/types';
