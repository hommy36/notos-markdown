import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { GraphData, GraphEdge, GraphNode } from '../../types/ipc';
import { useUiStore } from '../../stores/uiStore';
import { fetchGraphData } from '../../services/indexService';
import { openPath } from '../../services/documentService';
import { IconButton } from '../common/Button';

/** 节点上限：超过时按度数截断，避免 SVG 里塞进上千个节点。 */
export const GRAPH_NODE_LIMIT = 300;

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 640;
const PADDING = 28;

export interface GraphLayoutPoint {
  x: number;
  y: number;
}

/**
 * 手写力导向布局（Fruchterman-Reingold 的简化版）：
 * 所有节点两两排斥、边把端点拉近、外加轻微向心力，温度逐步降温。
 * 纯函数，初始位置按序号固定，同一份数据布局稳定。
 */
export function computeGraphLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  iterations = 140,
  width = VIEW_WIDTH,
  height = VIEW_HEIGHT,
): Map<number, GraphLayoutPoint> {
  const count = nodes.length;
  const result = new Map<number, GraphLayoutPoint>();
  if (count === 0) return result;
  const cx = width / 2;
  const cy = height / 2;
  const positions = nodes.map((node, i) => {
    const angle = (i / count) * Math.PI * 2;
    const radius = Math.min(width, height) * 0.34 * (0.5 + (((i * 37) % 100) / 100) * 0.5);
    return { id: node.id, x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
  });
  const indexById = new Map<number, number>();
  positions.forEach((p, i) => indexById.set(p.id, i));
  const links = edges.filter((e) => indexById.has(e.source) && indexById.has(e.target));
  const area = width * height;
  const k = Math.max(26, Math.sqrt(area / Math.max(1, count)) * 0.85);
  let temperature = Math.min(width, height) * 0.1;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const disp = positions.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const a = positions[i]!;
        const b = positions[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 0.01) {
          dx = 0.01 * (i + 1);
          dy = 0.01 * (j + 1);
          dist = Math.sqrt(dx * dx + dy * dy);
        }
        // 距离远超理想边长时排斥力可以忽略，跳过以降低 O(n^2) 的开销
        if (dist > k * 4) continue;
        const force = (k * k) / dist;
        const fx = (dx / dist) * force * 0.5;
        const fy = (dy / dist) * force * 0.5;
        disp[i]!.x -= fx;
        disp[i]!.y -= fy;
        disp[j]!.x += fx;
        disp[j]!.y += fy;
      }
    }
    for (const link of links) {
      const ai = indexById.get(link.source) as number;
      const bi = indexById.get(link.target) as number;
      if (ai === bi) continue;
      const a = positions[ai]!;
      const b = positions[bi]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const force = (dist * dist) / k;
      const fx = (dx / dist) * force * 0.5;
      const fy = (dy / dist) * force * 0.5;
      disp[ai]!.x += fx;
      disp[ai]!.y += fy;
      disp[bi]!.x -= fx;
      disp[bi]!.y -= fy;
    }
    for (let i = 0; i < count; i += 1) {
      const p = positions[i]!;
      disp[i]!.x += (cx - p.x) * 0.05;
      disp[i]!.y += (cy - p.y) * 0.05;
      const len = Math.sqrt(disp[i]!.x * disp[i]!.x + disp[i]!.y * disp[i]!.y) || 1;
      const limited = Math.min(len, temperature);
      p.x = Math.min(width - PADDING, Math.max(PADDING, p.x + (disp[i]!.x / len) * limited));
      p.y = Math.min(height - PADDING, Math.max(PADDING, p.y + (disp[i]!.y / len) * limited));
    }
    temperature = Math.max(0.6, temperature * 0.94);
  }

  positions.forEach((p) => result.set(p.id, { x: p.x, y: p.y }));
  return result;
}

/**
 * 关系图谱浮层（Ctrl+G）：节点=文件、边=链接。
 * 超过上限时按度数截断并提示；悬停高亮邻居，点击节点打开文件。
 */
export function GraphOverlay() {
  const open = useUiStore((s) => s.graphOpen);
  const setOpen = useUiStore((s) => s.setGraphOpen);
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    void fetchGraphData(GRAPH_NODE_LIMIT).then((result) => {
      if (cancelled) return;
      setData(result.data);
      setError(result.error);
      setLoading(false);
      setHovered(null);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const { nodes, edges, truncated, totalNodes } = useMemo(() => {
    if (!data) {
      return {
        nodes: [] as GraphNode[],
        edges: [] as GraphEdge[],
        truncated: false,
        totalNodes: 0,
      };
    }
    const serverTruncated = Boolean(data.truncated);
    const total = data.total_nodes ?? data.nodes.length;
    if (data.nodes.length <= GRAPH_NODE_LIMIT) {
      return { nodes: data.nodes, edges: data.edges, truncated: serverTruncated, totalNodes: total };
    }
    const kept = [...data.nodes]
      .sort((a, b) => b.degree - a.degree)
      .slice(0, GRAPH_NODE_LIMIT);
    const keptIds = new Set(kept.map((node) => node.id));
    return {
      nodes: kept,
      edges: data.edges.filter((edge) => keptIds.has(edge.source) && keptIds.has(edge.target)),
      truncated: true,
      totalNodes: total,
    };
  }, [data]);

  const layout = useMemo(() => computeGraphLayout(nodes, edges), [nodes, edges]);

  const neighbors = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const edge of edges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set());
      if (!map.has(edge.target)) map.set(edge.target, new Set());
      map.get(edge.source)?.add(edge.target);
      map.get(edge.target)?.add(edge.source);
    }
    return map;
  }, [edges]);

  const topNodes = useMemo(() => {
    const ids = new Set<number>();
    [...nodes].sort((a, b) => b.degree - a.degree).slice(0, 28).forEach((node) => ids.add(node.id));
    return ids;
  }, [nodes]);

  if (!open) return null;

  const isDimmed = (id: number): boolean => {
    if (hovered === null) return false;
    if (id === hovered) return false;
    return !(neighbors.get(hovered)?.has(id) ?? false);
  };

  return (
    <div className="notos-graph-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="notos-graph" role="dialog" aria-label="关系图谱" onMouseDown={(e) => e.stopPropagation()}>
        <header className="notos-graph-head">
          <h2>关系图谱</h2>
          <span className="notos-graph-meta">
            {nodes.length} 个文件 · {edges.length} 条链接
          </span>
          <IconButton label="关闭图谱" onClick={() => setOpen(false)}>
            <X size={15} />
          </IconButton>
        </header>
        {error ? (
          <div className="notos-graph-empty">{error}</div>
        ) : loading && nodes.length === 0 ? (
          <div className="notos-graph-empty">正在读取图谱…</div>
        ) : nodes.length === 0 ? (
          <div className="notos-graph-empty">工作区里还没有可显示的链接。</div>
        ) : (
          <div className="notos-graph-canvas">
            <svg viewBox={'0 0 ' + VIEW_WIDTH + ' ' + VIEW_HEIGHT} preserveAspectRatio="xMidYMid meet">
              <g className="notos-graph-edges">
                {edges.map((edge, i) => {
                  const a = layout.get(edge.source);
                  const b = layout.get(edge.target);
                  if (!a || !b) return null;
                  const active = hovered === null ? true : hovered === edge.source || hovered === edge.target;
                  return (
                    <line
                      key={edge.source + '-' + edge.target + '-' + edge.type + '-' + i}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      className={'notos-graph-edge ' + (edge.type === 'md' ? 'is-md' : 'is-wikilink') + (active ? '' : ' is-dim')}
                    />
                  );
                })}
              </g>
              <g className="notos-graph-nodes">
                {nodes.map((node) => {
                  const point = layout.get(node.id);
                  if (!point) return null;
                  const radius = 4 + Math.min(node.degree, 18) * 0.85;
                  const dim = isDimmed(node.id);
                  const showLabel = hovered === node.id || topNodes.has(node.id);
                  return (
                    <g
                      key={node.id}
                      className={'notos-graph-node' + (dim ? ' is-dim' : '')}
                      onMouseEnter={() => setHovered(node.id)}
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        setOpen(false);
                        void openPath(node.path);
                      }}
                    >
                      <title>{node.title + '（' + node.degree + ' 条链接）'}</title>
                      <circle cx={point.x} cy={point.y} r={radius} />
                      {showLabel ? (
                        <text x={point.x} y={point.y + radius + 10} textAnchor="middle">
                          {node.title}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            </svg>
            {truncated ? (
              <div className="notos-graph-hint">
                {totalNodes > nodes.length
                  ? `文件过多（共 ${totalNodes} 个），仅显示度数最高的 ${nodes.length} 个`
                  : `文件过多，仅显示度数最高的 ${GRAPH_NODE_LIMIT} 个`}
              </div>
            ) : null}
            <div className="notos-graph-hint is-legend">
              <span className="notos-graph-legend is-md" /> md 链接
              <span className="notos-graph-legend is-wikilink" /> wikilink
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
