import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkFrontmatter from 'remark-frontmatter';
import type { Schema } from '@tiptap/pm/model';
import type { Root } from 'mdast';
import type { ParsedDocument } from './types';
import { detectDocStyle } from './docStyle';
import { transformMarkdown } from './transform';
import { mdastToPMJson } from './fromMdast';
import { buildSnapshots, type SnapshotEntry } from './dirtyBlocks';
import { canonicalizeNode } from '../utils/canonical';

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkFrontmatter, ['yaml']);

/**
 * 把 Markdown 解析成 ProseMirror 文档。
 *
 * - 保留所有节点的 position.offset，用于计算顶层块的原始片段（脏块复用）；
 * - 每个顶层块写入 attrs.blockKey（加载期生成的稳定 id，序列化时不会输出）；
 * - 未覆盖的语法降级为 rawBlock，保证任意 Markdown 往返不丢内容。
 */
export function parseMarkdown(text: string, schema: Schema): ParsedDocument {
  const style = detectDocStyle(text);
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const root: Root = processor.parse(body);
  // 先记录顶层块的起始 offset：变换会替换节点（例如 blockquote -> callout），
  // 变换后的节点可能不再带 position，偏移量必须来自原始树。
  const starts: number[] = root.children.map((child) => child.position?.start?.offset ?? 0);
  transformMarkdown(root);

  let index = 0;
  const json = mdastToPMJson(root, {
    schema,
    source: body,
    nextBlockKey: () => `b${index++}`,
  });
  const doc =
    json.content && json.content.length > 0
      ? schema.nodeFromJSON(json)
      : schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph' }] });

  const entries: SnapshotEntry[] = [];
  let cursor = 0;
  doc.forEach((child) => {
    entries.push({
      blockKey: String(child.attrs.blockKey ?? `b${cursor}`),
      canonical: canonicalizeNode(child),
      start: starts[cursor] ?? 0,
    });
    cursor += 1;
  });

  const snapshots = buildSnapshots(body, entries);

  return { doc, snapshots, style };
}
