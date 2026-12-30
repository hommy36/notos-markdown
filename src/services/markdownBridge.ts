import { Node as PMNode, type Schema } from '@tiptap/pm/model';
import type { JSONContent } from '@tiptap/core';
import { createSchema, parseMarkdown, serializeDoc } from '../editor';
import type { BlockSnapshot, DocStyle, TextAnchor } from '../editor/markdown/types';

let schema: Schema | null = null;

export function getSchema(): Schema {
  if (!schema) schema = createSchema();
  return schema;
}

export interface ParsedText {
  docJSON: JSONContent;
  snapshots: BlockSnapshot[];
  style: DocStyle;
}

export function parseText(text: string): ParsedText {
  const parsed = parseMarkdown(text, getSchema());
  return {
    docJSON: parsed.doc.toJSON() as JSONContent,
    snapshots: parsed.snapshots,
    style: parsed.style,
  };
}

export function serializeDocJSON(
  docJSON: JSONContent,
  snapshots: BlockSnapshot[],
  style: DocStyle,
): { text: string; anchors: TextAnchor[] } {
  const doc = PMNode.fromJSON(getSchema(), docJSON);
  return serializeDoc(doc, snapshots, style);
}
