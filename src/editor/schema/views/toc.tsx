import { useCallback, useEffect, useMemo, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { outlineFromEditor, type OutlineItem } from '../../../utils/outline';
import { getCtx, useReaderMode } from './common';

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * `[TOC]` 自动目录视图。
 *
 * - 根据文档当前标题实时生成，标题增删改后自动刷新（订阅 editor 的 update）；
 * - 点击条目把编辑区滚动到对应标题（只滚动，不移动光标，避免打断输入）；
 * - 编辑 / 阅读共用；导出 HTML 时隐藏编辑器临时实例里同样会挂载本视图，
 *   因此导出结果里也带一份静态目录列表。
 */
export function TocView(props: ReactNodeViewProps) {
  const { editor } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    editor.on('update', bump);
    return () => {
      editor.off('update', bump);
    };
  }, [editor]);

  const items = useMemo<OutlineItem[]>(() => outlineFromEditor(editor), [editor, version]);

  const jump = useCallback(
    (item: OutlineItem) => {
      if (item.nodePos < 0) return;
      const canvas = editor.view.dom.closest('.notos-canvas');
      const dom = editor.view.nodeDOM(item.nodePos);
      const el = dom instanceof HTMLElement ? dom : dom?.parentElement ?? null;
      if (!(canvas instanceof HTMLElement) || !el) return;
      const top = Math.max(
        0,
        el.getBoundingClientRect().top -
          canvas.getBoundingClientRect().top +
          canvas.scrollTop -
          16,
      );
      if (typeof canvas.scrollTo === 'function') {
        canvas.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      } else {
        canvas.scrollTop = top;
      }
    },
    [editor],
  );

  return (
    <NodeViewWrapper
      as="div"
      className="notos-toc-block"
      data-notos-node="toc"
      data-notos-toc=""
      data-reader={reader ? 'true' : undefined}
      contentEditable={false}
    >
      <div className="notos-toc-title" contentEditable={false}>
        目录
      </div>
      {items.length === 0 ? (
        <div className="notos-toc-empty">文档中还没有标题</div>
      ) : (
        <nav className="notos-toc-list" aria-label="目录">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="notos-toc-entry"
              data-level={item.level}
              style={{ paddingLeft: `${10 + (Math.min(Math.max(item.level, 1), 6) - 1) * 16}px` }}
              title={item.text}
              onClick={() => jump(item)}
            >
              {item.text}
            </button>
          ))}
        </nav>
      )}
    </NodeViewWrapper>
  );
}
