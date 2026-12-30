import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { focusAfterNode, focusBeforeNode, getCtx, selectNodeView, useReaderMode } from './common';
import { DRAFT_PREVIEW_DELAY_MS, useKatex, useLatexEditor } from './mathKatex';
import { LatexHighlight, MathSymbolsBar, useLatexInput } from './mathAssist';
import type { EditorContext } from '../../types';

/** 经由 EditorContext 读写符号面板折叠状态，避免 editor 层直接耦合外部 store。 */
function useMathSymbolsCollapsed(ctx: EditorContext | null): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => ctx?.mathSymbolsCollapsed?.() ?? false);

  useEffect(() => {
    if (!ctx?.subscribeMathSymbols || !ctx?.mathSymbolsCollapsed) return undefined;
    setCollapsed(ctx.mathSymbolsCollapsed());
    return ctx.subscribeMathSymbols(() => {
      setCollapsed(ctx.mathSymbolsCollapsed?.() ?? false);
    });
  }, [ctx]);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    ctx?.setMathSymbolsCollapsed?.(next);
  };

  return [collapsed, toggle];
}

/**
 * 块级公式视图。
 *
 * 单击进入编辑：源码编辑框带 LaTeX 语法高亮、命令补全、括号自动配对、
 * Tab 缩进与高度自适应，下方实时预览跟随更新并在语法出错时给出提示；
 * Ctrl+Enter 提交并退到公式块之后，Esc 取消（补全打开时先关闭补全），失焦提交。
 * 空公式块被创建后自动进入编辑。
 */
export function MathBlockView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor: editorInstance, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editorInstance);
  const latex = String(node.attrs.latex ?? '');
  const editor = useLatexEditor(latex, (value) => updateAttributes({ latex: value }));
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const closedRef = useRef(false);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const [symbolsCollapsed, toggleSymbols] = useMathSymbolsCollapsed(ctx);

  const finish = () => {
    closedRef.current = true;
    editor.commit();
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') focusAfterNode(editorInstance, pos);
    else editorInstance.commands.focus();
  };

  const cancel = () => {
    closedRef.current = true;
    editor.cancel();
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') focusBeforeNode(editorInstance, pos);
    else editorInstance.commands.focus();
  };

  const assist = useLatexInput({
    value: editor.draft,
    onChange: editor.setDraft,
    mode: 'block',
    onFinish: finish,
    onCancel: cancel,
  });

  // 编辑时防抖渲染草稿预览（连续输入不逐键重排公式），提交 / 取消后立即按已提交内容渲染
  const { html, error, pending } = useKatex(
    editor.editing ? editor.draft : latex,
    true,
    editor.editing ? DRAFT_PREVIEW_DELAY_MS : 0,
  );

  // 进入编辑时把光标放到已有公式末尾，连续输入直接接在后面
  const startCaretRef = useRef(false);
  useLayoutEffect(() => {
    if (!editor.editing) {
      startCaretRef.current = false;
      return;
    }
    if (startCaretRef.current) return;
    startCaretRef.current = true;
    const ta = assist.taRef.current;
    if (!ta) return;
    const end = ta.value.length;
    ta.focus();
    ta.setSelectionRange(end, end);
    assist.syncCaret();
  }, [editor.editing]);

  // 多行输入时编辑框随内容长高（超过 360px 后内部滚动）
  useLayoutEffect(() => {
    if (!editor.editing) return;
    const ta = assist.taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(Math.max(ta.scrollHeight, 76), 360) + 'px';
  }, [editor.editing, editor.draft, assist.taRef]);

  useEffect(() => {
    if (reader || editor.editing) return undefined;
    const check = () => {
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos !== 'number') return;
      const sel = editorInstance.state.selection;
      const inside = sel.from >= pos && sel.to <= pos + node.nodeSize;
      if (!inside) {
        closedRef.current = false;
        return;
      }
      if (!editorInstance.view.hasFocus()) return;
      if (latex === '' && !closedRef.current) {
        closedRef.current = true;
        editorRef.current.start();
      }
    };
    check();
    editorInstance.on('selectionUpdate', check);
    return () => {
      editorInstance.off('selectionUpdate', check);
    };
  }, [reader, editor.editing, editorInstance, latex, node.nodeSize, getPos]);

  const emptyDraft = editor.draft.trim() === '';
  const showError = editor.editing && !emptyDraft && error;

  return (
    <NodeViewWrapper
      as="div"
      className="notos-math-block"
      data-notos-node="mathBlock"
      data-notos-pending={pending ? '1' : undefined}
      data-latex={latex}
      onClick={() => {
        if (reader || editor.editing) return;
        closedRef.current = false;
        selectNodeView(editorInstance, typeof getPos === 'function' ? getPos() : undefined, node.nodeSize);
        editor.start();
      }}
    >
      {editor.editing ? (
        <div className="notos-math-edit">
          <div className="notos-math-input-wrap">
            <LatexHighlight value={editor.draft} scrollRef={highlightRef} />
            <textarea
              ref={assist.taRef}
              className="notos-math-editor"
              autoFocus
              spellCheck={false}
              placeholder="输入 LaTeX（\ 触发命令补全），Ctrl+Enter 完成，Esc 取消"
              value={editor.draft}
              onChange={assist.handleChange}
              onSelect={assist.syncCaret}
              onKeyUp={assist.syncCaret}
              onClick={assist.syncCaret}
              onFocus={assist.syncCaret}
              onKeyDown={assist.handleKeyDown}
              onScroll={(event) => {
                const pre = highlightRef.current;
                if (pre) {
                  pre.scrollTop = event.currentTarget.scrollTop;
                  pre.scrollLeft = event.currentTarget.scrollLeft;
                }
              }}
              onBlur={() => {
                if (closedRef.current) return;
                closedRef.current = true;
                editor.commit();
              }}
            />
          </div>
          <div
            className="notos-math-preview"
            data-empty={emptyDraft ? 'true' : 'false'}
            data-error={showError ? 'true' : undefined}
            aria-label="公式预览"
          >
            {emptyDraft ? (
              <span className="notos-math-preview-hint">实时预览</span>
            ) : (
              <span className="notos-math-render" dangerouslySetInnerHTML={{ __html: html }} />
            )}
          </div>
          {showError ? (
            <div className="notos-math-error" role="status">
              {error}
            </div>
          ) : null}
          <MathSymbolsBar
            collapsed={symbolsCollapsed}
            onToggle={toggleSymbols}
            onInsert={assist.insertSymbol}
          />
          {assist.popup}
        </div>
      ) : (
        <span className="notos-math-render" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </NodeViewWrapper>
  );
}

/**
 * 行内公式视图。
 *
 * 点击进入单行源码编辑，编辑框随内容伸缩；与块级公式共用命令补全与括号配对，
 * Enter 提交、Esc 取消（补全打开时先关闭补全），失焦提交。
 */
export function MathInlineView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor: editorInstance, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editorInstance);
  const latex = String(node.attrs.latex ?? '');
  const { html, pending } = useKatex(latex, false);
  const editor = useLatexEditor(latex, (value) => updateAttributes({ latex: value }));
  const mirrorRef = useRef<HTMLSpanElement>(null);
  const [baseWidth, setBaseWidth] = useState(0);
  const [textWidth, setTextWidth] = useState(0);

  const assist = useLatexInput({
    value: editor.draft,
    onChange: editor.setDraft,
    mode: 'inline',
    onCommit: () => {
      editor.commit();
      editorInstance.commands.focus();
    },
    onCancel: () => {
      editor.cancel();
      editorInstance.commands.focus();
    },
  });

  // 进入编辑时把光标放到已有公式末尾
  const startCaretRef = useRef(false);
  useLayoutEffect(() => {
    if (!editor.editing) {
      startCaretRef.current = false;
      return;
    }
    if (startCaretRef.current) return;
    startCaretRef.current = true;
    const ta = assist.taRef.current;
    if (!ta) return;
    const end = ta.value.length;
    ta.focus();
    ta.setSelectionRange(end, end);
    assist.syncCaret();
  }, [editor.editing]);

  // 用隐藏镜像量出源码宽度，编辑框随内容伸缩；高度固定一行，不撑高行高
  useLayoutEffect(() => {
    if (!editor.editing) return;
    const el = mirrorRef.current;
    if (el) setTextWidth(Math.ceil(el.getBoundingClientRect().width) + 6);
  }, [editor.editing, editor.draft]);

  const editWidth = Math.max(40, textWidth, Math.min(baseWidth, textWidth + 32));

  return (
    <NodeViewWrapper
      as="span"
      className="notos-math-inline"
      data-notos-node="mathInline"
      data-notos-editing={editor.editing ? 'true' : undefined}
      data-notos-pending={pending ? '1' : undefined}
      data-latex={latex}
      onClick={(event: MouseEvent<HTMLElement>) => {
        if (reader || editor.editing) return;
        const width = event.currentTarget.getBoundingClientRect().width;
        setBaseWidth(Math.ceil(width));
        selectNodeView(editorInstance, typeof getPos === 'function' ? getPos() : undefined, node.nodeSize);
        editor.start();
      }}
    >
      {editor.editing ? (
        <span className="notos-math-inline-edit">
          <span ref={mirrorRef} className="notos-math-inline-mirror" aria-hidden="true">
            {editor.draft || ' '}
          </span>
          <textarea
            ref={assist.taRef}
            className="notos-math-editor notos-math-editor-inline"
            style={{ width: editWidth, maxWidth: '100%' }}
            rows={1}
            spellCheck={false}
            autoFocus
            value={editor.draft}
            onChange={assist.handleChange}
            onSelect={assist.syncCaret}
            onKeyUp={assist.syncCaret}
            onClick={assist.syncCaret}
            onFocus={assist.syncCaret}
            onKeyDown={assist.handleKeyDown}
            onBlur={editor.commit}
          />
          {assist.popup}
        </span>
      ) : (
        <span className="notos-math-render" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </NodeViewWrapper>
  );
}
