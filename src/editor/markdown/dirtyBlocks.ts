import type { BlockSnapshot } from './types';

export interface SnapshotEntry {
  /** 顶层块的 blockKey。 */
  blockKey: string;
  /** 顶层块的规范化 JSON。 */
  canonical: string;
  /** 顶层块在原文中的起始 offset。 */
  start: number;
}

/**
 * 构建顶层块快照。
 *
 * rawSlice = 该块起始 offset 到「下一个顶层块起始 offset」，含其后的空行分隔；
 * 最后一个块一直取到文件末尾。首个块的起点取 0，以保留文件开头的空白。
 */
export function buildSnapshots(text: string, entries: SnapshotEntry[]): BlockSnapshot[] {
  return entries.map((entry, index) => {
    const next = entries[index + 1];
    const end = next ? next.start : text.length;
    const start = index === 0 ? 0 : entry.start;
    return {
      blockKey: entry.blockKey,
      rawSlice: text.slice(start, end),
      canonical: entry.canonical,
    };
  });
}

/** 拆出字符串末尾的空白（块与块之间的分隔符）。 */
export function splitTrailingWhitespace(text: string): { content: string; separator: string } {
  const match = /(\s*)$/.exec(text);
  const separator = match?.[1] ?? '';
  return { content: text.slice(0, text.length - separator.length), separator };
}

/** 拆出字符串开头的空白。 */
export function splitLeadingWhitespace(text: string): { leading: string; content: string } {
  const match = /^(\s*)/.exec(text);
  const leading = match?.[1] ?? '';
  return { leading, content: text.slice(leading.length) };
}

export interface SnapshotConsumer {
  /**
   * 取出一个 canonical 完全相同、且尚未被消费的快照。
   * 内容相同的多个块按出现顺序配对消费。
   */
  take(canonical: string): BlockSnapshot | null;
  /** 尚未被消费的快照。 */
  remaining(): BlockSnapshot[];
  /** 已消费的快照。 */
  consumed(): BlockSnapshot[];
}

/** 快照消费器：按顺序配对未消费的快照。 */
export function createSnapshotConsumer(snapshots: BlockSnapshot[]): SnapshotConsumer {
  const used = new Set<number>();
  return {
    take(canonical: string): BlockSnapshot | null {
      for (let i = 0; i < snapshots.length; i++) {
        if (used.has(i)) continue;
        if (snapshots[i]!.canonical !== canonical) continue;
        used.add(i);
        return snapshots[i]!;
      }
      return null;
    },
    remaining(): BlockSnapshot[] {
      return snapshots.filter((_, i) => !used.has(i));
    },
    consumed(): BlockSnapshot[] {
      return snapshots.filter((_, i) => used.has(i));
    },
  };
}

/** 按 blockKey 查找原始快照。 */
export function findSnapshotByKey(
  snapshots: BlockSnapshot[],
  blockKey: string | null | undefined,
): BlockSnapshot | undefined {
  if (!blockKey) return undefined;
  return snapshots.find((snapshot) => snapshot.blockKey === blockKey);
}
