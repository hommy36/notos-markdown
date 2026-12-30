import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { highlightCode } from '../../utils/shiki';
import { focusAfterNode, focusBeforeNode, getCtx, selectNodeView, useReaderMode } from './common';
import { CodeSurface } from './CodeSurface';
import { Select } from '../../../components/common/Select';

const LANGS = [
  'text', 'javascript', 'typescript', 'tsx', 'jsx', 'python', 'rust', 'go',
  'java', 'c', 'cpp', 'csharp', 'php', 'ruby', 'swift', 'kotlin', 'sql',
  'html', 'css', 'scss', 'json', 'yaml', 'toml', 'xml', 'markdown', 'sh',
  'bash', 'powershell', 'diff', 'vue', 'svelte',
];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 代码块视图：Shiki 异步高亮 + 复制按钮 + 语言选择 + 编辑态。
 *
 * 单击渲染区进入编辑：编辑态内嵌 CodeMirror（共用 CodeSurface），带实时语法高亮、
 * 自动补全、括号配对与匹配、自动缩进（Tab / Shift+Tab、回车沿用缩进）、撤销重做、
 * 查找替换。Ctrl+Enter 提交并退出到代码块之后，Esc 取消，失焦提交。
 * 刚由 ``` 或斜杠菜单创建的空代码块会自动进入编辑。
 * 编辑中切换语言或点击工具栏按钮不会退出编辑，语言高亮即时切换。
 */
export function CodeBlockView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const lang = String(node.attrs.lang ?? '');
  const code = node.textContent;
  // 语言别名（ts / js / py …）不在预设列表里时补一个选项，
  // 否则下拉找不到当前值，会把属性改写成 text。
  const langOptions = lang && !LANGS.includes(lang) ? [lang, ...LANGS] : LANGS;

  const [scheme, setScheme] = useState<'light' | 'dark'>(ctx?.colorScheme() ?? 'light');
  const [html, setHtml] = useState('');
  const [pending, setPending] = useState(true);
  const [editing, setEditing] = useState(false);
  const draftRef = useRef(code);
  const editorFocusRef = useRef<(() => void) | null>(null);
  // 空代码块自动进入编辑后，避免选区还在块内时反复触发
  const closedRef = useRef(false);
  // 提交 / 取消导致的失焦不算「点到别处」，不应再次提交
  const closingRef = useRef(false);

  useEffect(() => {
    if (!ctx) return undefined;
    return ctx.subscribeTheme(() => {
      setScheme(ctx.colorScheme());
    });
  }, [ctx]);

  useEffect(() => {
    let cancelled = false;
    setPending(true);
    highlightCode(code, lang, scheme)
      .then((value) => {
        if (!cancelled) {
          setHtml(value);
          setPending(false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setHtml(`<pre><code>${escapeHtml(code)}</code></pre>`);
        setPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code, lang, scheme]);

  const selectBlock = () => {
    selectNodeView(editor, typeof getPos === 'function' ? getPos() : undefined, node.nodeSize);
  };

  const startEditing = () => {
    closingRef.current = false;
    draftRef.current = code;
    selectBlock();
    setEditing(true);
  };

  // 空代码块（``` 规则 / 斜杠菜单创建）且光标在块内时自动进入编辑
  useEffect(() => {
    if (reader || editing) return undefined;
    const check = () => {
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos !== 'number') return;
      const sel = editor.state.selection;
      const inside = sel.from >= pos && sel.to <= pos + node.nodeSize;
      if (!inside) {
        closedRef.current = false;
        return;
      }
      if (!editor.view.hasFocus()) return;
      if (code === '' && !closedRef.current) {
        closedRef.current = true;
        startEditing();
      }
    };
    check();
    editor.on('selectionUpdate', check);
    return () => {
      editor.off('selectionUpdate', check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, editing, editor, code, node.nodeSize, getPos]);

  const commit = (focusEditor: boolean) => {
    closingRef.current = true;
    setEditing(false);
    const value = draftRef.current;
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') {
      if (value !== code) {
        const from = pos + 1;
        const to = pos + 1 + node.content.size;
        const tr = editor.state.tr;
        if (value.length > 0) tr.replaceWith(from, to, editor.state.schema.text(value));
        else tr.delete(from, to);
        editor.view.dispatch(tr);
      }
      if (focusEditor) focusAfterNode(editor, pos);
    } else if (focusEditor) {
      editor.commands.focus();
    }
  };

  const cancel = () => {
    closingRef.current = true;
    setEditing(false);
    draftRef.current = code;
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') focusBeforeNode(editor, pos);
    else editor.commands.focus();
  };

  const copy = () => {
    const value = editing ? draftRef.current : code;
    const write = navigator?.clipboard?.writeText?.(value);
    if (write && typeof write.then === 'function') {
      write.then(
        () => ctx?.notify('已复制'),
        () => ctx?.notify('复制失败'),
      );
    } else {
      ctx?.notify('已复制');
    }
  };

  return (
    <NodeViewWrapper
      as="div"
      className="notos-code-block"
      data-notos-node="codeBlock"
      data-notos-pending={pending ? '1' : undefined}
      data-lang={lang || undefined}
      data-editing={editing ? '1' : undefined}
    >
      <div className="notos-code-block-toolbar" contentEditable={false}>
        {editing ? (
          <span className="notos-code-hint">Ctrl+Enter 完成 · Esc 取消</span>
        ) : null}
        {!reader && (
          <Select
            className="notos-code-lang"
            ariaLabel="代码块语言"
            title="代码块语言"
            value={lang || 'text'}
            options={langOptions.map((item) => ({ value: item, label: item }))}
            menuMinWidth={140}
            menuMaxWidth={220}
            onChange={(next) => {
              if (next !== lang) updateAttributes({ lang: next });
              // 选完语言后把焦点还给编辑器，保持 Esc / 继续输入等快捷键可用
              window.setTimeout(() => editorFocusRef.current?.(), 0);
            }}
          />
        )}
        <button
          type="button"
          className="notos-code-copy"
          onMouseDown={(event) => event.preventDefault()}
          onClick={copy}
        >
          复制
        </button>
      </div>
      {editing ? (
        <CodeSurface
          code={code}
          lang={lang}
          scheme={scheme}
          ctx={ctx}
          className="notos-code-cm"
          placeholder="输入代码，Ctrl+Enter 完成，Esc 取消"
          keepFocusSelector=".notos-code-block"
          focusRef={editorFocusRef}
          onDraftChange={(value) => {
            draftRef.current = value;
          }}
          onCommit={() => commit(true)}
          onCancel={cancel}
          onBlur={() => {
            if (!closingRef.current) commit(false);
          }}
        />
      ) : (
        <div
          className="notos-code-render"
          onClick={() => {
            if (reader) return;
            closedRef.current = false;
            startEditing();
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
      <NodeViewContent<'code'> as="code" className="notos-code-source" />
    </NodeViewWrapper>
  );
}
