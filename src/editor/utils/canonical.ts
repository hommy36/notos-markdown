import type { Node as PMNode } from '@tiptap/pm/model';
import { BLOCK_KEY_ATTR } from '../constants';

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      // blockKey 是加载期生成的追踪 id，不参与内容比较
      if (key === BLOCK_KEY_ATTR) continue;
      out[key] = canonicalValue(source[key]);
    }
    return out;
  }
  return value;
}

/**
 * 节点的规范化 JSON：去掉 blockKey 等追踪字段、键名排序后的稳定字符串。
 * 用于判断一个块相对加载时是否被改动过。
 */
export function canonicalizeNode(node: PMNode): string {
  return JSON.stringify(canonicalValue(node.toJSON()));
}
