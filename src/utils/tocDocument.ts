import type { Node as PMNode } from '@tiptap/pm/model';

/** 文档里是否存在 `[TOC]` 自动目录节点。 */
export function documentHasToc(doc: PMNode): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === 'toc') {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}
