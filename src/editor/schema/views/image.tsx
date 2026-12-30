import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import type { EditorContext } from '../../types';
import { getCtx, selectNodeView, useReaderMode } from './common';

/** 把原始 src 解析成可直接给 <img> 使用的 URL。 */
function useResolvedImage(src: string, ctx: EditorContext | null) {
  const [url, setUrl] = useState(src);
  const [pending, setPending] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setPending(true);
    if (!ctx) {
      setUrl(src);
      setPending(false);
      return undefined;
    }
    Promise.resolve(ctx.resolveAssetUrl(src))
      .then((value) => {
        if (cancelled) return;
        setUrl(value || src);
        setPending(false);
      })
      .catch(() => {
        if (cancelled) return;
        setUrl(src);
        setPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [src, ctx]);

  return { url, pending };
}

/**
 * 图片视图：src 保存原始 markdown 值，渲染时通过 ctx.resolveAssetUrl 解析。
 * 渲染出的 <img> 元素上带 data-notos-src="<原始 src>"，供导出服务还原资源。
 */
export function ImageView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const src = String(node.attrs.src ?? '');
  const alt = String(node.attrs.alt ?? '');
  const { url, pending } = useResolvedImage(src, ctx);

  return (
    <NodeViewWrapper
      as="figure"
      className="notos-image"
      data-notos-node="image"
      data-notos-pending={pending ? '1' : undefined}
    >
      <img
        src={url}
        alt={alt}
        data-notos-src={src}
        title={node.attrs.title ? String(node.attrs.title) : undefined}
        onClick={() => {
          if (reader) ctx?.onImageActivate?.(src, alt);
        }}
      />
      {!reader && (
        <input
          className="notos-image-alt"
          value={alt}
          placeholder="图片描述"
          onFocus={() =>
            selectNodeView(editor, typeof getPos === 'function' ? getPos() : undefined, node.nodeSize)
          }
          onChange={(event) => updateAttributes({ alt: event.target.value })}
        />
      )}
    </NodeViewWrapper>
  );
}

/**
 * 行内图片视图：随正文流动，不换行；选中时在图片下方浮出描述输入框。
 * 阅读模式点击打开灯箱（与块级图片共用 data-notos-src 与 onImageActivate）。
 */
export function InlineImageView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor, selected, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const src = String(node.attrs.src ?? '');
  const alt = String(node.attrs.alt ?? '');
  const { url, pending } = useResolvedImage(src, ctx);
  const inputRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);

  // 选中图片时浮出描述输入框；进入阅读模式或节点被取消选中后关闭
  useEffect(() => {
    if (reader) {
      setEditing(false);
    } else if (selected) {
      setEditing(true);
    }
  }, [selected, reader]);

  // 修改描述会更新节点属性，ProseMirror 对叶子节点 setNodeMarkup 时会把它当成替换，
  // 原 NodeSelection 会被换成普通文本选区；只要输入框仍然聚焦就保持浮层不关闭
  useEffect(() => {
    if (selected || reader || !editing) return;
    if (document.activeElement !== inputRef.current) setEditing(false);
  }, [selected, reader, editing]);

  const closeEditor = () => {
    setEditing(false);
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') {
      // 把光标放到图片之后，退出节点选中态
      editor.commands.setTextSelection(pos + node.nodeSize);
    }
    editor.commands.focus();
  };

  return (
    <NodeViewWrapper
      as="span"
      className="notos-image-inline"
      data-notos-node="imageInline"
      data-notos-pending={pending ? '1' : undefined}
    >
      <img
        src={url}
        alt={alt}
        data-notos-src={src}
        title={node.attrs.title ? String(node.attrs.title) : undefined}
        onClick={() => {
          if (reader) ctx?.onImageActivate?.(src, alt);
        }}
      />
      {!reader && editing && (
        <span className="notos-image-inline-edit" contentEditable={false}>
          <input
            ref={inputRef}
            className="notos-image-inline-alt"
            value={alt}
            placeholder="图片描述"
            onChange={(event) => updateAttributes({ alt: event.target.value })}
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeEditor();
              }
            }}
          />
        </span>
      )}
    </NodeViewWrapper>
  );
}
