import { useEffect, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { usePanesStore, type PaneLeaf } from '../../stores/panesStore';
import { useDocumentsStore } from '../../stores/documentsStore';
import { getEditor, getSourceView, paneDocKey } from '../../services/editorRegistry';
import { buildMoveSectionTransaction } from '../../editor/utils/moveBlock';
import { outlineFromEditor, outlineFromJSON, outlineFromMarkdown, type OutlineItem } from '../../utils/outline';
import { OUTLINE_ACTIVE_OFFSET, pickActiveOutlineId } from '../../utils/outlineActive';

function findLeaf(root: unknown, paneId: string): PaneLeaf | null {
  const node = root as { kind?: string; id?: string; children?: unknown[] };
  if (!node) return null;
  if (node.kind === 'pane') return node.id === paneId ? (root as PaneLeaf) : null;
  for (const child of node.children ?? []) {
    const hit = findLeaf(child, paneId);
    if (hit) return hit;
  }
  return null;
}

/** 源码模式大纲条目 id 形如 md-<行下标>，返回从 1 开始的行号。 */
function sourceLineNo(item: OutlineItem, maxLine: number): number | null {
  if (!item.id.startsWith('md-')) return null;
  const index = Number(item.id.slice(3));
  if (!Number.isFinite(index)) return null;
  return Math.min(maxLine, Math.max(1, index + 1));
}

export function Outline() {
  const activePaneId = usePanesStore((s) => s.activePaneId);
  const leaf = usePanesStore((s) => findLeaf(s.root, activePaneId));
  const docId = leaf?.activeTabId ?? null;
  const mode = docId ? (leaf?.viewModes[docId] ?? 'edit') : 'edit';
  const session = useDocumentsStore((s) => (docId ? s.documents[docId] : undefined));
  const [items, setItems] = useState<OutlineItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    fromId: string;
    targetId: string | null;
    place: 'before' | 'after';
    invalid: boolean;
  } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // 刚完成拖拽后屏蔽一次 click，避免把拖拽松手误判为点击跳转
  const skipClickRef = useRef(false);
  // 点击大纲条目时固定高亮到该条，直到用户在编辑区 / 源码区手动滚动或按键
  const pinnedRef = useRef<string | null>(null);
  const canDrag = Boolean(docId) && mode === 'edit';

  useEffect(() => {
    if (!docId) {
      setItems([]);
      return undefined;
    }
    if (mode === 'source') {
      setItems(outlineFromMarkdown(session?.text ?? ''));
      return undefined;
    }
    const key = paneDocKey(activePaneId, docId);
    const editor = getEditor(key);
    if (editor) {
      setItems(outlineFromEditor(editor));
      return undefined;
    }
    // 新开文档时编辑器可能比侧栏晚一帧注册：先显示 JSON 大纲，再重试拿到编辑器换成带位置的大纲
    setItems(outlineFromJSON(session?.docJSON ?? null));
    let raf = 0;
    let tries = 0;
    let cancelled = false;
    const retry = () => {
      if (cancelled) return;
      const ed = getEditor(key);
      if (ed) {
        setItems(outlineFromEditor(ed));
        return;
      }
      if (tries < 60) {
        tries += 1;
        raf = window.requestAnimationFrame(retry);
      }
    };
    raf = window.requestAnimationFrame(retry);
    return () => {
      cancelled = true;
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [activePaneId, docId, mode, session?.version, session?.docJSON, session?.text]);

  // 当前章节高亮：跟随活动窗格的滚动容器（编辑 / 阅读用画布，源码用 CodeMirror 滚动域）
  useEffect(() => {
    pinnedRef.current = null;
    setActiveId(null);
    if (!docId || items.length === 0) return undefined;
    let raf = 0;
    let settleTimer = 0;
    let retry = 0;
    let scroller: HTMLElement | null = null;
    let cancelled = false;

    const compute = () => {
      if (pinnedRef.current) {
        setActiveId(pinnedRef.current);
        return;
      }
      const key = paneDocKey(activePaneId, docId);
      if (mode === 'source') {
        const view = getSourceView(key);
        if (!view) return;
        const tops: { id: string; top: number }[] = [];
        for (const item of items) {
          const lineNo = sourceLineNo(item, view.state.doc.lines);
          if (lineNo === null) continue;
          const block = view.lineBlockAt(view.state.doc.line(lineNo).from);
          tops.push({ id: item.id, top: block.top + view.documentTop });
        }
        const sc = view.scrollDOM;
        const max = sc.scrollHeight - sc.clientHeight;
        const atBottom = max > 1 && sc.scrollTop >= max - 2;
        setActiveId(pickActiveOutlineId(tops, OUTLINE_ACTIVE_OFFSET, atBottom));
        return;
      }
      const editor = getEditor(key);
      if (!editor) return;
      const canvas = editor.view.dom.closest('.notos-canvas');
      if (!(canvas instanceof HTMLElement)) return;
      const canvasTop = canvas.getBoundingClientRect().top;
      const tops: { id: string; top: number }[] = [];
      for (const item of items) {
        if (item.nodePos < 0) continue;
        const nodeDom = editor.view.nodeDOM(item.nodePos);
        const el = nodeDom instanceof HTMLElement ? nodeDom : nodeDom?.parentElement ?? null;
        if (!el) continue;
        tops.push({ id: item.id, top: el.getBoundingClientRect().top - canvasTop });
      }
      const max = canvas.scrollHeight - canvas.clientHeight;
      const atBottom = max > 1 && canvas.scrollTop >= max - 2;
      setActiveId(pickActiveOutlineId(tops, OUTLINE_ACTIVE_OFFSET, atBottom));
    };

    const schedule = () => {
    // 源码模式下 CodeMirror 会异步测量包裹后的行高，滚动停下后再补算一次，避免高亮停在估计位置
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = 0;
      if (!cancelled) compute();
    }, 140);
    if (raf) return;
    raf = window.requestAnimationFrame(() => {
      raf = 0;
      compute();
    });
    };

    const attach = () => {
      if (cancelled) return;
      compute();
      const key = paneDocKey(activePaneId, docId);
      let target: HTMLElement | null = null;
      if (mode === 'source') {
        const view = getSourceView(key);
        target = view ? view.scrollDOM : null;
      } else {
        const editor = getEditor(key);
        const canvas = editor?.view.dom.closest('.notos-canvas');
        target = canvas instanceof HTMLElement ? canvas : null;
      }
      if (target) {
        scroller = target;
        scroller.addEventListener('scroll', schedule, { passive: true });
        compute();
        return;
      }
      // 编辑器 / 源码视图可能比侧栏晚一帧挂载，稍后重试
      if (retry < 60) {
        retry += 1;
        raf = window.requestAnimationFrame(() => {
          raf = 0;
          attach();
        });
      }
    };
    attach();

    // 用户在编辑区 / 源码区内手动滚动或按键后，解除点击固定，让高亮回到滚动位置
    const onUserScrollIntent = (event: Event) => {
      if (pinnedRef.current === null || !scroller) return;
      const target = event.target;
      if (target instanceof Node && !scroller.contains(target)) return;
      pinnedRef.current = null;
      schedule();
    };
    window.addEventListener('wheel', onUserScrollIntent, { passive: true, capture: true });
    window.addEventListener('touchstart', onUserScrollIntent, { passive: true, capture: true });
    window.addEventListener('pointerdown', onUserScrollIntent, { capture: true });
    window.addEventListener('keydown', onUserScrollIntent, { capture: true });

    return () => {
      cancelled = true;
      if (raf) window.cancelAnimationFrame(raf);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (scroller) scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('wheel', onUserScrollIntent, { capture: true });
      window.removeEventListener('touchstart', onUserScrollIntent, { capture: true });
      window.removeEventListener('pointerdown', onUserScrollIntent, { capture: true });
      window.removeEventListener('keydown', onUserScrollIntent, { capture: true });
    };
  }, [activePaneId, docId, mode, items]);

  // 活动条目变化时在侧栏内滚到可见位置
  useEffect(() => {
    if (!activeId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>('[data-outline-id="' + activeId + '"]');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const startSectionDrag = (event: React.PointerEvent<HTMLButtonElement>, fromItem: OutlineItem) => {
    if (!canDrag || !docId || event.button !== 0 || fromItem.nodePos < 0) return;
    const startY = event.clientY;
    let dragging = false;
    let lastTarget: { id: string; nodePos: number; place: 'before' | 'after'; invalid: boolean } | null = null;

    const findTarget = (clientY: number) => {
      const container = listRef.current;
      if (!container) return null;
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-outline-id]'));
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const targetId = row.dataset.outlineId ?? '';
          const targetItem = items.find((item) => item.id === targetId);
          if (!targetItem || targetItem.nodePos < 0) return null;
          const place: 'before' | 'after' = clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          const editor = getEditor(paneDocKey(activePaneId, docId));
          const invalid =
            targetItem.id === fromItem.id ||
            (editor ? buildMoveSectionTransaction(editor.state, fromItem.nodePos, targetItem.nodePos, place) === null : true);
          return { id: targetItem.id, nodePos: targetItem.nodePos, place, invalid };
        }
      }
      return null;
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (!dragging && Math.abs(moveEvent.clientY - startY) < 4) return;
      dragging = true;
      const hit = findTarget(moveEvent.clientY);
      lastTarget = hit;
      setDragState({
        fromId: fromItem.id,
        targetId: hit?.id ?? null,
        place: hit?.place ?? 'after',
        invalid: hit?.invalid ?? true,
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (dragging) {
        skipClickRef.current = true;
        window.setTimeout(() => {
          skipClickRef.current = false;
        }, 0);
        if (lastTarget && !lastTarget.invalid) {
          const editor = getEditor(paneDocKey(activePaneId, docId));
          if (editor) {
            const tr = buildMoveSectionTransaction(
              editor.state,
              fromItem.nodePos,
              lastTarget.nodePos,
              lastTarget.place,
            );
            if (tr) {
              editor.view.dispatch(tr);
              setItems(outlineFromEditor(editor));
            }
          }
        }
      }
      setDragState(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  if (!docId) return <div className="notos-sidebar-empty">没有打开的文档。</div>;
  if (items.length === 0) return <div className="notos-sidebar-empty">当前文档没有标题。</div>;

  return (
    <div className={`notos-outline ${dragState ? 'is-dragging' : ''}`} ref={listRef}>
      {items.map((item) => {
        const active = item.id === activeId;
        const isDragFrom = dragState?.fromId === item.id;
        const isDropTarget = dragState?.targetId === item.id;
        const dropClass = isDropTarget
          ? dragState?.invalid
            ? 'is-drop-invalid'
            : dragState?.place === 'before'
              ? 'is-drop-before'
              : 'is-drop-after'
          : '';
        return (
          <button
            key={item.id}
            type="button"
            className={['notos-outline-item', active ? 'is-active' : '', isDragFrom ? 'is-drag-source' : '', dropClass]
              .filter(Boolean)
              .join(' ')}
            data-outline-id={item.id}
            aria-current={active ? 'location' : undefined}
            title={canDrag ? '点击跳转，拖拽可重排整节章节' : undefined}
            style={{ paddingLeft: 10 + (item.level - 1) * 12 }}
            onPointerDown={(event) => startSectionDrag(event, item)}
            onClick={() => {
              if (skipClickRef.current) return;
              pinnedRef.current = item.id;
              setActiveId(item.id);
              const key = paneDocKey(activePaneId, docId);
              if (mode === 'source') {
                const view = getSourceView(key);
                if (!view) return;
                const lineNo = sourceLineNo(item, view.state.doc.lines);
                if (lineNo === null) return;
                const pos = view.state.doc.line(lineNo).from;
                view.dispatch({
                  selection: { anchor: pos },
                  effects: EditorView.scrollIntoView(pos, { y: 'start' }),
                });
                view.focus();
                return;
              }
              const editor = getEditor(key);
              if (!editor) return;
              const dom = item.nodePos >= 0 ? editor.view.nodeDOM(item.nodePos) : null;
              const el = dom instanceof HTMLElement ? dom : dom?.parentElement ?? null;
              const canvas = editor.view.dom.closest('.notos-canvas');
              if (el && canvas instanceof HTMLElement) {
                if (editor.isEditable && item.pos >= 0) {
                  // 关闭 focus() 默认的 scrollIntoView：它会在下一帧把平滑滚动拉回最小可视位置
                  editor.chain().focus(null, { scrollIntoView: false }).setTextSelection(item.pos).run();
                }
                // 与 [TOC] 点击一致：把标题滚到画布顶部下方 16px，便于大纲高亮落在被点击的章节上
                const top = Math.max(
                  0,
                  el.getBoundingClientRect().top -
                    canvas.getBoundingClientRect().top +
                    canvas.scrollTop -
                    16,
                );
                if (typeof canvas.scrollTo === 'function') {
                  canvas.scrollTo({ top, behavior: 'smooth' });
                } else {
                  canvas.scrollTop = top;
                }
                return;
              }
              if (editor.isEditable && item.pos >= 0) {
                editor.chain().focus().setTextSelection(item.pos).scrollIntoView().run();
              }
            }}
          >
            {item.text}
          </button>
        );
      })}
    </div>
  );
}
