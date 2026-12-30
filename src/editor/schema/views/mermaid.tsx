import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { focusAfterNode, focusBeforeNode, getCtx, selectNodeView, useReaderMode } from './common';
import { CodeSurface } from './CodeSurface';
import { mermaidLanguage } from '../../utils/mermaidLanguage';

let counter = 0;
let renderQueue: Promise<void> = Promise.resolve();

/** 编辑草稿时的实时预览防抖（毫秒），与 LaTeX 公式块一致。 */
const DRAFT_PREVIEW_DELAY_MS = 150;

const MERMAID_LANGUAGE = mermaidLanguage();

function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = renderQueue.then(task, task);
  renderQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function formatMermaidError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const text = lines.slice(0, 2).join(' ') || 'Mermaid 语法错误';
  return text.length > 240 ? text.slice(0, 240) + '…' : text;
}

/** mermaid 只用到这两个方法，这里用最小接口避免依赖其完整类型。 */
interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, code: string) => Promise<{ svg?: string }>;
}

/**
 * Mermaid 视图：源码 / 预览 / 双视图局部切换，主题变化时重新渲染。
 *
 * 编辑态使用共用的 CodeSurface（CodeMirror）：源码实时高亮、括号配对、查找替换、
 * 中文右键菜单，Ctrl+Enter 完成、Esc 取消、失焦提交；编辑时预览跟随草稿实时更新，
 * 语法错误时显示错误信息（与 LaTeX 公式块一致）。
 */
export function MermaidView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const code = String(node.attrs.code ?? '');

  const [scheme, setScheme] = useState<'light' | 'dark'>(ctx?.colorScheme() ?? 'light');
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  const [mode, setMode] = useState<'source' | 'preview' | 'both'>('preview');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(code);
  // 同步镜像最新草稿，避免提交 / 失焦与 React state 更新落在同一帧时漏掉最后一次输入
  const draftRef = useRef(code);
  // 一旦提交 / 取消，卸载编辑器触发的 blur 不再重复提交
  const closingRef = useRef(false);

  useEffect(() => {
    if (!editing) {
      draftRef.current = code;
      setDraft(code);
    }
  }, [code, editing]);

  useEffect(() => {
    if (!ctx) return undefined;
    return ctx.subscribeTheme(() => {
      setScheme(ctx.colorScheme());
    });
  }, [ctx]);

  const liveCode = editing ? draft : code;

  useEffect(() => {
    let cancelled = false;
    const run = () => {
      enqueueMermaidRender(async () => {
        if (cancelled) return;
        if (liveCode.trim() === '') {
          setSvg('');
          setError('');
          setPending(false);
          return;
        }
        const mod = await import('mermaid');
        const mermaid = ((mod as unknown as { default?: MermaidApi }).default ??
          (mod as unknown as MermaidApi));
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: scheme === 'dark' ? 'dark' : 'default',
        });
        const renderId = `notos-mermaid-${++counter}`;
        const result = await mermaid.render(renderId, liveCode);
        if (cancelled) return;
        setSvg(String(result?.svg ?? ''));
        setError('');
        setPending(false);
      }).catch((err) => {
        if (cancelled) return;
        setSvg('');
        setError(formatMermaidError(err));
        setPending(false);
      });
    };
    let timer: number | undefined;
    if (editing) timer = window.setTimeout(run, DRAFT_PREVIEW_DELAY_MS);
    else run();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [liveCode, scheme, editing]);

  const showSource = mode === 'source' || mode === 'both';
  const showPreview = mode === 'preview' || mode === 'both';

  const startEditing = () => {
    if (reader || editing) return;
    closingRef.current = false;
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') selectNodeView(editor, pos, node.nodeSize);
    draftRef.current = code;
    setDraft(code);
    setEditing(true);
    if (mode === 'preview') setMode('both');
  };

  /** 提交草稿；returnFocus 用于 Ctrl+Enter / 切到预览，把光标交给块后的内容（失焦提交不抢焦点）。 */
  const commitEdit = (returnFocus = false) => {
    if (closingRef.current) return;
    closingRef.current = true;
    const next = draftRef.current;
    setEditing(false);
    if (next !== code) updateAttributes({ code: next });
    if (returnFocus) {
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos === 'number') focusAfterNode(editor, pos);
      else editor.commands.focus();
    }
  };

  const cancelEdit = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    draftRef.current = code;
    setDraft(code);
    setEditing(false);
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') focusBeforeNode(editor, pos);
    else editor.commands.focus();
  };

  // 编辑中切换模式：切到「预览」先提交草稿再退出编辑；切到源码 / 双视图保持编辑
  const changeMode = (next: 'source' | 'preview' | 'both') => {
    if (editing) {
      if (next === 'preview') {
        commitEdit(true);
      } else {
        setMode(next);
        return;
      }
    }
    setMode(next);
  };

  const emptyDraft = editing && draft.trim() === '';

  return (
    <NodeViewWrapper
      as="div"
      className="notos-mermaid"
      data-notos-node="mermaid"
      data-notos-pending={pending ? '1' : undefined}
      data-mode={mode}
      data-editing={editing ? '1' : undefined}
    >
      <div
        className="notos-mermaid-toolbar"
        contentEditable={false}
        onMouseDown={(event) => {
          // 编辑中点击工具栏按钮不抢走编辑器焦点（切到预览仍由 changeMode 提交）
          const target = event.target instanceof Element ? event.target : null;
          if (target && target.closest('.cm-editor')) return;
          event.preventDefault();
        }}
      >
        {editing ? <span className="notos-code-hint">Ctrl+Enter 完成 · Esc 取消</span> : null}
        <button type="button" onClick={() => changeMode('source')} disabled={reader}>
          源码
        </button>
        <button type="button" onClick={() => changeMode('preview')} disabled={reader}>
          预览
        </button>
        <button type="button" onClick={() => changeMode('both')} disabled={reader}>
          双视图
        </button>
        {!reader && !editing && (
          <button
            type="button"
            className="notos-mermaid-edit"
            onClick={startEditing}
            title="编辑源码（也可双击源码）"
          >
            编辑
          </button>
        )}
        {reader && svg && (
          <button type="button" onClick={() => ctx?.onMermaidActivate?.(svg)}>
            放大
          </button>
        )}
      </div>

      {showSource && (
        <div className="notos-mermaid-source">
          {editing ? (
            <CodeSurface
              code={draft}
              language={MERMAID_LANGUAGE}
              scheme={scheme}
              ctx={ctx}
              className="notos-mermaid-cm"
              placeholder="输入 Mermaid 代码，Ctrl+Enter 完成，Esc 取消"
              keepFocusSelector=".notos-mermaid"
              onDraftChange={(value) => {
                draftRef.current = value;
                setDraft(value);
              }}
              onCommit={() => commitEdit(true)}
              onCancel={cancelEdit}
              onBlur={() => commitEdit(false)}
            />
          ) : (
            <pre onDoubleClick={startEditing} title={reader ? undefined : '双击编辑'}>
              <code>{code}</code>
            </pre>
          )}
        </div>
      )}

      {showPreview && (
        <div
          className="notos-mermaid-preview"
          data-empty={emptyDraft ? 'true' : undefined}
          data-error={error ? 'true' : undefined}
        >
          {emptyDraft ? (
            <span className="notos-mermaid-preview-hint">实时预览</span>
          ) : svg ? (
            <div dangerouslySetInnerHTML={{ __html: svg }} />
          ) : null}
        </div>
      )}

      {error ? (
        <div className="notos-mermaid-error" role="status">
          {error}
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}
