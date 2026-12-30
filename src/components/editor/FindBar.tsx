import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useUiStore } from '../../stores/uiStore';
import { notify } from '../../stores/toastStore';
import {
  expandReplacement,
  findMatches,
  isValidFindQuery,
  nextMatchIndexAfterReplace,
  setFindState,
  type FindMatch,
  type FindOptions,
} from '../../editor/plugins/findHighlight';

/**
 * 文档内查找浮条（Ctrl+F）：编辑模式带替换，阅读模式（readOnly）只读查找。
 *
 * - 输入即高亮所有命中，当前命中用更深的高亮表示；
 * - Enter / Shift+Enter 或上下按钮在命中之间循环并滚动到视野内；
 * - 可切换区分大小写（Aa）、全词匹配（词）、正则表达式（.*）；
 * - 编辑模式支持替换当前与全部替换，正则模式下替换文本可用 $1…$9 / $& / $$；
 * - 替换一处后自动跳到后面的下一处（替换结果仍含查询词时不会原地打转）；
 * - Ctrl+H 直接进入替换（编辑 / 源码模式聚焦替换框，阅读模式仍只读查找）；
 * - 阅读模式不显示替换行，也不会改写文档；
 * - Esc 关闭并清空高亮。
 */
export function FindBar({
  editor,
  readOnly = false,
}: {
  editor: Editor | null;
  readOnly?: boolean;
}) {
  const open = useUiStore((s) => s.findOpen);
  const token = useUiStore((s) => s.findToken);
  const focusTarget = useUiStore((s) => s.findFocus);
  const setFindOpen = useUiStore((s) => s.setFindOpen);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [current, setCurrent] = useState(0);
  const [tick, setTick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const options = useMemo<FindOptions>(
    () => ({ caseSensitive, wholeWord, regex }),
    [caseSensitive, wholeWord, regex],
  );
  const queryValid = isValidFindQuery(query, options);

  const matches = useMemo<FindMatch[]>(() => {
    if (!editor || !open || !query || !queryValid) return [];
    void tick;
    return findMatches(editor.state.doc, query, options);
  }, [editor, open, query, options, queryValid, tick]);

  useEffect(() => {
    setCurrent(0);
  }, [query, options]);

  // 每次 Ctrl+F / Ctrl+H 都重新聚焦并全选对应输入框（阅读模式没有替换框，始终聚焦查询框）
  useEffect(() => {
    if (!open) return;
    const input =
      focusTarget === 'replace' && !readOnly ? replaceInputRef.current : inputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [open, token, focusTarget, readOnly]);

  // 文档变化后刷新命中数量
  useEffect(() => {
    if (!editor || !open) return undefined;
    const refresh = () => setTick((t) => t + 1);
    editor.on('update', refresh);
    return () => {
      editor.off('update', refresh);
    };
  }, [editor, open]);

  // 同步高亮
  useEffect(() => {
    if (!editor) return;
    if (!open || !queryValid) {
      setFindState(editor.view, { query: '', current: 0 });
      return;
    }
    const safe = matches.length > 0 ? Math.min(current, matches.length - 1) : 0;
    setFindState(editor.view, { query, current: safe, options });
  }, [editor, open, query, queryValid, options, matches, current]);

  const close = useCallback(() => {
    setFindOpen(false);
    if (editor) {
      if (!editor.isDestroyed) setFindState(editor.view, { query: '', current: 0 });
      // 阅读视图不可编辑，关闭查找时不要把焦点交给只读正文
      if (!readOnly) editor.commands.focus();
    }
  }, [editor, readOnly, setFindOpen]);

  // 卸载（关闭查找 / 切换窗格 / 切换模式）时清掉挂在该编辑器上的高亮装饰
  useEffect(() => {
    if (!editor) return undefined;
    return () => {
      if (editor.isDestroyed) return;
      try {
        setFindState(editor.view, { query: '', current: 0 });
      } catch {
        /* 编辑器视图已销毁 */
      }
    };
  }, [editor]);

  // 焦点不在输入框（比如刚点过按钮）时，Esc 也要能关掉查找条
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const revealPos = useCallback(
    (from: number) => {
      if (!editor) return;
      try {
        const at = editor.view.domAtPos(from);
        const node =
          at.node.nodeType === Node.TEXT_NODE ? at.node.parentElement : (at.node as HTMLElement);
        node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch {
        /* 滚动失败不影响查找 */
      }
    },
    [editor],
  );

  const selectMatch = useCallback(
    (m: FindMatch) => {
      if (!editor) return;
      // 阅读模式只移动「当前命中」高亮并滚动，不写入编辑器选区
      if (!readOnly) {
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, m.from, m.to)),
        );
      }
      revealPos(m.from);
    },
    [editor, readOnly, revealPos],
  );

  const go = useCallback(
    (delta: number) => {
      if (!editor || matches.length === 0) return;
      const next = (current + delta + matches.length) % matches.length;
      setCurrent(next);
      const m = matches[next];
      if (m) selectMatch(m);
    },
    [editor, matches, current, selectMatch],
  );

  const replaceOne = () => {
    if (!editor || readOnly) return;
    const m = matches[Math.min(current, matches.length - 1)];
    if (!m) return;
    const value = expandReplacement(replacement, m, options);
    const tr = editor.state.tr;
    if (value) tr.replaceWith(m.from, m.to, editor.schema.text(value));
    else tr.delete(m.from, m.to);
    editor.view.dispatch(tr);
    // 重新扫描并按「跳过刚写入的替换文本」定位下一处，避免替换结果含查询词时原地打转
    const after = findMatches(editor.state.doc, query, options);
    const next = nextMatchIndexAfterReplace(after, m.from, value.length);
    setCurrent(next);
    setTick((t) => t + 1);
    const target = after[next];
    if (target) selectMatch(target);
  };

  const replaceAll = () => {
    if (!editor || readOnly || matches.length === 0) return;
    const count = matches.length;
    const tr = editor.state.tr;
    for (let i = count - 1; i >= 0; i -= 1) {
      const m = matches[i];
      if (!m) continue;
      const value = expandReplacement(replacement, m, options);
      if (value) tr.replaceWith(m.from, m.to, editor.schema.text(value));
      else tr.delete(m.from, m.to);
    }
    editor.view.dispatch(tr);
    setCurrent(0);
    setTick((t) => t + 1);
    notify(`已全部替换 ${count} 处`);
  };

  if (!open || !editor) return null;
  const safeIndex = matches.length > 0 ? Math.min(current, matches.length - 1) : 0;
  const countText = query
    ? !queryValid
      ? '无效'
      : matches.length
        ? safeIndex + 1 + '/' + matches.length
        : '0/0'
    : '';

  return (
    <div
      className="notos-find-bar"
      role="search"
      aria-label="文档内查找"
      data-readonly={readOnly ? 'true' : undefined}
    >
      <div className="notos-find-row">
        <input
          ref={inputRef}
          className="notos-input notos-find-input"
          placeholder={regex ? '查找（正则）' : '查找'}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              go(event.shiftKey ? -1 : 1);
            }
          }}
        />
        <button
          type="button"
          className={'notos-find-opt' + (caseSensitive ? ' is-active' : '')}
          aria-label="区分大小写"
          aria-pressed={caseSensitive}
          title="区分大小写"
          onClick={() => setCaseSensitive((v) => !v)}
        >
          Aa
        </button>
        <button
          type="button"
          className={'notos-find-opt' + (wholeWord ? ' is-active' : '')}
          aria-label="全词匹配"
          aria-pressed={wholeWord}
          title="全词匹配"
          onClick={() => setWholeWord((v) => !v)}
        >
          词
        </button>
        <button
          type="button"
          className={'notos-find-opt' + (regex ? ' is-active' : '')}
          aria-label="正则表达式"
          aria-pressed={regex}
          title="正则表达式"
          onClick={() => setRegex((v) => !v)}
        >
          .*
        </button>
        <span className={'notos-find-count' + (!queryValid ? ' is-error' : '')}>{countText}</span>
        <button
          type="button"
          className="notos-icon-btn"
          aria-label="上一个"
          title="上一个（Shift+Enter）"
          disabled={matches.length === 0}
          onClick={() => go(-1)}
        >
          <ChevronUp size={14} />
        </button>
        <button
          type="button"
          className="notos-icon-btn"
          aria-label="下一个"
          title="下一个（Enter）"
          disabled={matches.length === 0}
          onClick={() => go(1)}
        >
          <ChevronDown size={14} />
        </button>
        <button type="button" className="notos-icon-btn" aria-label="关闭查找" title="关闭（Esc）" onClick={close}>
          <X size={14} />
        </button>
      </div>
      {readOnly ? null : (
        <div className="notos-find-row">
          <input
            ref={replaceInputRef}
            className="notos-input notos-find-input"
            placeholder={regex ? '替换为（支持 $1、$&）' : '替换为'}
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                close();
              } else if (event.key === 'Enter') {
                event.preventDefault();
                replaceOne();
              }
            }}
          />
          <button
            type="button"
            className="notos-btn"
            disabled={matches.length === 0}
            onClick={replaceOne}
          >
            替换
          </button>
          <button
            type="button"
            className="notos-btn"
            disabled={matches.length === 0}
            onClick={replaceAll}
          >
            全部替换
          </button>
        </div>
      )}
    </div>
  );
}
