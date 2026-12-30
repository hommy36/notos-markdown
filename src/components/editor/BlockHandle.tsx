import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { Fragment, type Node as PMNode } from '@tiptap/pm/model';
import { GripVertical, Plus } from 'lucide-react';
import { ContextMenu, useContextMenu, type MenuItem } from '../common/ContextMenu';
import { copyText } from '../../utils/copy';
import { notify } from '../../stores/toastStore';
import { basename } from '../../utils/path';
import { filterSlashItems, useSlashStore } from './slashMenuStore';
import { anchorSlugFor, collectHeadingSlugs, docPathOf } from './blockContext';
import { buildMoveBlockAtOffset } from '../../editor/utils/moveBlock';
import { computeHandleTop, handleViewBounds } from './blockHandlePosition';

interface HandleState {
  top: number;
  left: number;
  offset: number;
  size: number;
}

interface Block {
  offset: number;
  nodeSize: number;
  top: number;
  bottom: number;
}

function topLevelBlocks(editor: Editor): Block[] {
  const blocks: Block[] = [];
  const view = editor.view;
  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    const rect = dom.getBoundingClientRect();
    blocks.push({ offset, nodeSize: node.nodeSize, top: rect.top, bottom: rect.bottom });
  });
  return blocks;
}

export function BlockHandle({ editor }: { editor: Editor | null }) {
  const [handle, setHandle] = useState<HandleState | null>(null);
  const [dropTop, setDropTop] = useState<number | null>(null);
  const { menu, openMenu, closeMenu } = useContextMenu();
  const dragRef = useRef<{ from: number; to: number; blocks: Block[] } | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const hoverRef = useRef(false);
  const handleRef = useRef<HandleState | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  handleRef.current = handle;

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHide = () => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      if (!hoverRef.current && !dragRef.current) setHandle(null);
    }, 120);
  };

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const container = dom.closest('.notos-editor') ?? dom;
    const scroller = dom.closest('.notos-canvas');

    const updateFromPoint = (clientX: number, clientY: number) => {
      if (!editor.isEditable || dragRef.current) return;
      const scrollerRect = scroller?.getBoundingClientRect();
      const viewTop = scrollerRect ? scrollerRect.top : 0;
      const viewBottom = scrollerRect ? scrollerRect.bottom : window.innerHeight;
      if (clientY < viewTop || clientY > viewBottom) {
        scheduleHide();
        return;
      }
      const domRect = dom.getBoundingClientRect();
      const probeX = domRect.left + Math.min(24, Math.max(4, domRect.width * 0.25));
      const coords = editor.view.posAtCoords({ left: probeX, top: clientY });
      if (!coords) {
        scheduleHide();
        return;
      }
      const $pos = editor.state.doc.resolve(coords.pos);
      const offset = $pos.depth >= 1 ? $pos.before(1) : coords.pos;
      const node = $pos.depth >= 1 ? $pos.node(1) : $pos.nodeAfter;
      if (!node) {
        scheduleHide();
        return;
      }
      const nodeDom = editor.view.nodeDOM(offset);
      if (!(nodeDom instanceof HTMLElement)) {
        scheduleHide();
        return;
      }
      const rect = nodeDom.getBoundingClientRect();
      if (clientY < rect.top - 6 || clientY > rect.bottom + 6) {
        scheduleHide();
        return;
      }
      clearHideTimer();
      // 手柄通过 CSS translateX(-48px) 画在 left 左侧：left 取块左缘时右缘落在块左侧 4px，
      // 不会压住块内控件。窄窗口下允许探出画布左缘，而不是被钳进正文区域盖住内容。
      const minLeft = 50;
      const lh = parseFloat(window.getComputedStyle(nodeDom).lineHeight);
      const topOffset =
        Number.isFinite(lh) && lh > 20
          ? Math.round(Math.min(Math.max(0, (rect.height - 20) / 2), (lh - 20) / 2))
          : 0;
      const current = handleRef.current;
      const inGutter = clientX < rect.left;
      let top: number;
      if (current && current.offset === offset && (hoverRef.current || inGutter)) {
        // 鼠标正移向左缘手柄或已悬停在手柄上：锁定纵向位置不晃动，仅在越界时夹回视口
        const { minViewTop, maxViewTop } = handleViewBounds(viewTop, viewBottom);
        top = Math.round(Math.min(maxViewTop, Math.max(minViewTop, current.top)));
      } else {
        top = computeHandleTop({
          blockTop: rect.top,
          blockBottom: rect.bottom,
          topOffset,
          viewTop,
          viewBottom,
          clientY,
        });
      }
      setHandle({
        top,
        left: Math.max(minLeft, rect.left),
        offset,
        size: node.nodeSize,
      });
    };

    const scheduleUpdate = (clientX: number, clientY: number) => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        updateFromPoint(clientX, clientY);
      });
    };

    const onMove = (event: Event) => {
      const mouseEvent = event as MouseEvent;
      if (!editor.isEditable || dragRef.current) return;
      clearHideTimer();
      lastPointerRef.current = { x: mouseEvent.clientX, y: mouseEvent.clientY };
      scheduleUpdate(mouseEvent.clientX, mouseEvent.clientY);
    };
    const onLeave = () => {
      lastPointerRef.current = null;
      if (!dragRef.current) scheduleHide();
    };
    const onScroll = () => {
      if (dragRef.current) return;
      const pt = lastPointerRef.current;
      if (!pt) {
        setHandle(null);
        return;
      }
      const bounds = (scroller ?? container).getBoundingClientRect();
      if (pt.x < bounds.left || pt.x > bounds.right || pt.y < bounds.top || pt.y > bounds.bottom) {
        setHandle(null);
        return;
      }
      scheduleUpdate(pt.x, pt.y);
    };

    container.addEventListener('mousemove', onMove);
    container.addEventListener('mouseleave', onLeave);
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearHideTimer();
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      container.removeEventListener('mousemove', onMove);
      container.removeEventListener('mouseleave', onLeave);
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [editor]);

  if (!editor || !handle) return null;

  const selectBlock = () => {
    const { state, dispatch } = editor.view;
    const selection = NodeSelection.create(state.doc, handle.offset);
    dispatch(state.tr.setSelection(selection));
    return selection;
  };

  const openSlash = () => {
    const { state, dispatch } = editor.view;
    const pos = handle.offset + handle.size;
    const paragraph = state.schema.nodes.paragraph;
    if (!paragraph) return;
    const tr = state.tr.insert(pos, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView();
    dispatch(tr);
    const coords = editor.view.coordsAtPos(pos + 1);
    useSlashStore.getState().openMenu({
      owner: editor,
      query: '',
      items: filterSlashItems(''),
      coords: { left: coords.left, top: coords.bottom + 6 },
      range: { from: pos + 1, to: pos + 1 },
    });
    editor.view.focus();
  };

  const startDrag = (event: React.PointerEvent) => {
    event.preventDefault();
    const blocks = topLevelBlocks(editor);
    const from = handle.offset;
    const to = handle.offset + handle.size;
    dragRef.current = { from, to, blocks };
    let targetIndex: number | null = null;
    const move = (moveEvent: PointerEvent) => {
      const state = dragRef.current;
      if (!state) return;
      let index = state.blocks.length;
      for (let i = 0; i < state.blocks.length; i++) {
        const b = state.blocks[i];
        if (moveEvent.clientY < (b.top + b.bottom) / 2) {
          index = i;
          break;
        }
      }
      targetIndex = index;
      const y = index < state.blocks.length ? state.blocks[index].top : state.blocks[state.blocks.length - 1]?.bottom ?? 0;
      setDropTop(y);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const state = dragRef.current;
      dragRef.current = null;
      setDropTop(null);
      if (!state || targetIndex === null) return;
      const nodes: { node: import('@tiptap/pm/model').Node; offset: number }[] = [];
      editor.state.doc.forEach((node, offset) => nodes.push({ node, offset }));
      const fromIndex = nodes.findIndex((n) => n.offset === state.from);
      if (fromIndex < 0 || targetIndex === fromIndex || targetIndex === fromIndex + 1) return;
      const moved = nodes.splice(fromIndex, 1)[0];
      const insertAt = targetIndex > fromIndex ? targetIndex - 1 : targetIndex;
      nodes.splice(insertAt, 0, moved);
      const tr = editor.state.tr.replaceWith(
        0,
        editor.state.doc.content.size,
        Fragment.fromArray(nodes.map((n) => n.node)),
      );
      editor.view.dispatch(tr);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /**
   * 复制当前块的可分享链接：
   * 未命名文档只给 `#slug`；有路径时写成相对当前文档目录的 `文件名.md#slug`。
   */
  const copyBlockLink = async (slug: string) => {
    const path = docPathOf(editor);
    const target = path ? `${basename(path)}#${slug}` : `#${slug}`;
    const ok = await copyText(target);
    notify(ok ? '已复制链接' : '复制链接失败', ok ? 'success' : 'error');
  };

  const blockMenu = (): MenuItem[] => {
    const change = (fn: () => void) => () => {
      selectBlock();
      fn();
    };
    const headings = collectHeadingSlugs(editor.state.doc);
    const anchorSlug = anchorSlugFor(handle.offset, headings);
    const moveBlock = (direction: -1 | 1) => {
      const tr = buildMoveBlockAtOffset(editor.state, handle.offset, direction);
      if (tr) editor.view.dispatch(tr.scrollIntoView());
    };
    const canMoveUp = buildMoveBlockAtOffset(editor.state, handle.offset, -1) !== null;
    const canMoveDown = buildMoveBlockAtOffset(editor.state, handle.offset, 1) !== null;
    return [
      { id: 'to-paragraph', label: '转为段落', onSelect: change(() => editor.chain().focus().setParagraph().run()) },
      { id: 'to-h1', label: '转为标题 1', onSelect: change(() => editor.chain().focus().toggleHeading({ level: 1 }).run()) },
      { id: 'to-h2', label: '转为标题 2', onSelect: change(() => editor.chain().focus().toggleHeading({ level: 2 }).run()) },
      { id: 'to-quote', label: '转为引用', onSelect: change(() => editor.chain().focus().toggleBlockquote().run()) },
      {
        id: 'move-up',
        label: '上移块',
        separatorBefore: true,
        disabled: !canMoveUp,
        onSelect: () => moveBlock(-1),
      },
      {
        id: 'move-down',
        label: '下移块',
        disabled: !canMoveDown,
        onSelect: () => moveBlock(1),
      },
      ...(anchorSlug
        ? [
            {
              id: 'copy-link',
              label: '复制链接',
              onSelect: () => {
                void copyBlockLink(anchorSlug);
              },
            } satisfies MenuItem,
          ]
        : []),
      {
        id: 'copy',
        label: '复制',
        separatorBefore: true,
        onSelect: () => {
          selectBlock();
          document.execCommand('copy');
        },
      },
      {
        id: 'cut',
        label: '剪切',
        onSelect: () => {
          selectBlock();
          document.execCommand('cut');
        },
      },
      {
        id: 'delete',
        label: '删除',
        danger: true,
        separatorBefore: true,
        onSelect: () => {
          const { state, dispatch } = editor.view;
          dispatch(state.tr.delete(handle.offset, handle.offset + handle.size));
        },
      },
    ];
  };

  return (
    <>
      <div
        className="notos-block-handle"
        style={{ top: handle.top, left: handle.left }}
        onMouseEnter={() => {
          hoverRef.current = true;
          clearHideTimer();
        }}
        onMouseLeave={() => {
          hoverRef.current = false;
          scheduleHide();
        }}
      >
        <button type="button" className="notos-handle-btn" aria-label="插入块" onMouseDown={(e) => e.preventDefault()} onClick={openSlash}>
          <Plus size={13} />
        </button>
        <button
          type="button"
          className="notos-handle-btn"
          aria-label="拖拽排序"
          onPointerDown={startDrag}
          onContextMenu={(event) => openMenu(event, blockMenu())}
        >
          <GripVertical size={13} />
        </button>
      </div>
      {dropTop !== null ? <div className="notos-drop-line" style={{ top: dropTop }} /> : null}
      <ContextMenu menu={menu} onClose={closeMenu} />
    </>
  );
}
