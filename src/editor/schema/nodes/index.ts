import type { AnyExtension } from '@tiptap/core';
import type { EditorContext } from '../../types';
import { createCallout } from './callout';
import { createMathBlock, createMathInline } from './math';
import { createCodeBlock } from './code-block';
import { createMermaid } from './mermaid';
import { createImage, createImageInline } from './image';
import { createWikilink } from './wikilink';
import { createTag } from './tag';
import { createFrontmatter } from './frontmatter';
import { createHtmlBlock } from './html-block';
import { createRawBlock } from './raw-block';
import { createHtmlComment } from './htmlComment';
import { createFootnoteReference } from './footnoteReference';
import { createFootnoteDefinition } from './footnoteDefinition';
import { createToc } from './toc';
import { createHardBreak } from './hard-break';

/**
 * 所有自研节点。ctx 为 null 时不挂 React NodeView（供解析 / 序列化使用）。
 */
export function createCustomNodes(ctx: EditorContext | null): AnyExtension[] {
  return [
    createCallout(ctx),
    createMathBlock(ctx),
    createMathInline(ctx),
    createCodeBlock(ctx),
    createMermaid(ctx),
    createImage(ctx),
    createImageInline(ctx),
    createWikilink(ctx),
    createTag(ctx),
    createFrontmatter(ctx),
    createHtmlBlock(ctx),
    createRawBlock(ctx),
    createHtmlComment(ctx),
    createFootnoteReference(ctx),
    createFootnoteDefinition(ctx),
    createToc(ctx),
    createHardBreak(),
  ];
}

export { CALLOUT_TYPES, type CalloutType } from './callout';

export {
  createCallout,
  createMathBlock,
  createMathInline,
  createCodeBlock,
  createMermaid,
  createImage,
  createImageInline,
  createWikilink,
  createTag,
  createFrontmatter,
  createHtmlBlock,
  createRawBlock,
  createHtmlComment,
  createFootnoteReference,
  createFootnoteDefinition,
  createToc,
  createHardBreak,
};

export { SOFT_BREAK_ATTR } from './hard-break';
