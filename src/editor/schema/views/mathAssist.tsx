import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  MATH_SYMBOL_GROUPS,
  applyLatexSymbol,
  type LatexSymbol,
} from '../../utils/mathSymbols';
import {
  filterLatexCommands,
  findLatexCommandQuery,
  type LatexCommand,
} from '../../utils/latexCommands';
import {
  applyLatexBackspace,
  applyLatexChar,
  applyLatexTab,
  tokenizeLatex,
  type LatexEditResult,
} from '../../utils/latexSyntax';

/**
 * 量出 textarea 里指定字符位置的光标坐标（相对 textarea 的 border box）。
 * 用一个复刻了字体 / 内边距 / 换行规则的隐藏镜像 div 量，供命令补全弹层定位。
 */
export function measureCaretInTextarea(
  textarea: HTMLTextAreaElement,
  index: number,
): { left: number; top: number; height: number } {
  const style = window.getComputedStyle(textarea);
  const mirror = document.createElement('div');
  mirror.setAttribute('aria-hidden', 'true');
  mirror.style.position = 'absolute';
  mirror.style.top = '0';
  mirror.style.left = '-99999px';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.wordBreak = 'break-word';
  mirror.style.boxSizing = 'border-box';
  mirror.style.width = textarea.clientWidth + 'px';
  const props = [
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'letter-spacing',
    'line-height',
    'text-transform',
    'text-indent',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'tab-size',
  ] as const;
  for (const prop of props) {
    const value = style.getPropertyValue(prop);
    if (value) mirror.style.setProperty(prop, value);
  }
  const safeIndex = Math.max(0, Math.min(index, textarea.value.length));
  mirror.textContent = textarea.value.slice(0, safeIndex);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const mirrorRect = mirror.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const height =
    markerRect.height || parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.6 || 20;
  document.body.removeChild(mirror);
  return {
    left: markerRect.left - mirrorRect.left + borderLeft,
    top: markerRect.top - mirrorRect.top + borderTop,
    height,
  };
}

/** 公式源码的语法高亮层：与透明 textarea 完全重叠、同步滚动。 */
export function LatexHighlight({
  value,
  scrollRef,
}: {
  value: string;
  scrollRef: RefObject<HTMLPreElement | null>;
}) {
  const tokens = useMemo(() => tokenizeLatex(value), [value]);
  return (
    <pre ref={scrollRef} className="notos-math-highlight" aria-hidden="true">
      {tokens.map((token, index) =>
        token.type === 'text' || token.type === 'whitespace' ? (
          token.value
        ) : (
          <span key={index} className={'notos-latex-' + token.type}>
            {token.value}
          </span>
        ),
      )}
      {value.length === 0 || value.endsWith('\n') ? '\u200b' : null}
    </pre>
  );
}

/** LaTeX 命令补全弹层：portal 到 body，避免被公式块 / 窄窗格裁剪。 */
export function LatexCompletionPopup({
  pos,
  commands,
  activeIndex,
  onHover,
  onPick,
}: {
  pos: { left: number; top: number };
  commands: LatexCommand[];
  activeIndex: number;
  onHover: (index: number) => void;
  onPick: (command: LatexCommand) => void;
}) {
  return createPortal(
    <div
      className="notos-latex-complete"
      style={{ left: pos.left, top: pos.top }}
      role="listbox"
      aria-label="LaTeX 命令补全"
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {commands.map((command, index) => (
        <button
          key={command.name}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={'notos-latex-complete-item' + (index === activeIndex ? ' is-active' : '')}
          onMouseEnter={() => onHover(index)}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onPick(command);
          }}
        >
          <span className="notos-latex-complete-name">{'\\' + command.name}</span>
          <span className="notos-latex-complete-detail">{command.detail}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** LaTeX 快捷符号面板。 */
export function MathSymbolsBar({
  collapsed,
  onToggle,
  onInsert,
}: {
  collapsed: boolean;
  onToggle: () => void;
  onInsert: (symbol: Pick<LatexSymbol, 'insert' | 'wrap'>) => void;
}) {
  return (
    <div
      className={`notos-math-symbols${collapsed ? ' is-collapsed' : ''}`}
      role="group"
      aria-label="LaTeX 符号面板"
    >
      <button
        type="button"
        className="notos-math-symbols-toggle"
        aria-expanded={!collapsed}
        aria-label={collapsed ? '展开快捷输入' : '折叠快捷输入'}
        title={collapsed ? '展开快捷输入' : '折叠快捷输入'}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggle}
      >
        <span className="notos-math-symbols-arrow" aria-hidden="true">
          {collapsed ? '▸' : '▾'}
        </span>
        <span>快捷输入</span>
      </button>
      {collapsed ? null : (
        <div className="notos-math-symbol-groups">
          {MATH_SYMBOL_GROUPS.map((group) => (
            <div className="notos-math-symbol-group" key={group.id}>
              <span className="notos-math-symbol-group-name">{group.name}</span>
              <div className="notos-math-symbol-list">
                {group.symbols.map((symbol) => (
                  <button
                    key={symbol.id}
                    type="button"
                    className="notos-math-symbol"
                    data-symbol={symbol.id}
                    aria-label={'插入' + symbol.name}
                    title={
                      symbol.name + '：' + (symbol.wrap ?? symbol.insert).replace(/[|@]/g, '')
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onInsert(symbol)}
                  >
                    {symbol.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface UseLatexInputOptions {
  value: string;
  onChange: (value: string) => void;
  mode: 'block' | 'inline';
  /** Ctrl/Cmd+Enter：块级公式提交（inline 不需要） */
  onFinish?: () => void;
  /** Enter：行内公式提交 */
  onCommit?: () => void;
  /** Esc（补全弹层未打开时）：取消编辑 */
  onCancel?: () => void;
}

/**
 * 公式源码输入框的共用能力：
 * - \ 命令补全（↑↓ 选择，Enter/Tab 采纳，Esc 关闭）；
 * - 括号自动配对 / 成对删除；
 * - 块级编辑器的 Tab / Shift+Tab 缩进。
 */
export function useLatexInput({
  value,
  onChange,
  mode,
  onFinish,
  onCommit,
  onCancel,
}: UseLatexInputOptions) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const [caret, setCaret] = useState({ start: value.length, end: value.length });
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [popupPos, setPopupPos] = useState<{ left: number; top: number } | null>(null);
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);

  const query = useMemo(() => {
    if (caret.start !== caret.end) return null;
    return findLatexCommandQuery(value, caret.start);
  }, [value, caret.start, caret.end]);
  const commands = useMemo(() => (query ? filterLatexCommands(query.query) : []), [query]);
  const popupOpen = Boolean(query && commands.length > 0 && dismissedAt !== query.start);
  const active = commands.length > 0 ? Math.min(activeIndex, commands.length - 1) : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [query?.start, query?.query]);
  useEffect(() => {
    if (!query) setDismissedAt(null);
  }, [query]);

  const syncCaret = () => {
    const ta = taRef.current;
    if (!ta) return;
    const next = { start: ta.selectionStart ?? 0, end: ta.selectionEnd ?? 0 };
    setCaret((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  };

  const applySelectionNow = (start: number, end: number) => {
    const ta = taRef.current;
    if (!ta) {
      setCaret({ start, end });
      return;
    }
    const s = Math.max(0, Math.min(start, ta.value.length));
    const e = Math.max(s, Math.min(end, ta.value.length));
    ta.focus();
    ta.setSelectionRange(s, e);
    setCaret({ start: s, end: e });
  };

  const applyEdit = (result: LatexEditResult) => {
    if (result.value === value) {
      applySelectionNow(result.selectionStart, result.selectionEnd);
      return;
    }
    pendingSelection.current = { start: result.selectionStart, end: result.selectionEnd };
    onChange(result.value);
  };

  useLayoutEffect(() => {
    const ta = taRef.current;
    const pending = pendingSelection.current;
    if (!ta || !pending) return;
    pendingSelection.current = null;
    const s = Math.max(0, Math.min(pending.start, ta.value.length));
    const e = Math.max(s, Math.min(pending.end, ta.value.length));
    ta.focus();
    ta.setSelectionRange(s, e);
    setCaret({ start: s, end: e });
  }, [value]);

  const suppressCompletion = (nextValue: string, caretAt: number) => {
    const nextQuery = findLatexCommandQuery(nextValue, caretAt);
    setDismissedAt(nextQuery ? nextQuery.start : null);
  };

  const accept = (command?: LatexCommand) => {
    if (!query || commands.length === 0) return;
    const cmd = command ?? commands[active];
    if (!cmd) return;
    const result = applyLatexSymbol(value, query.start, query.end, { insert: cmd.insert });
    applyEdit({ value: result.value, selectionStart: result.caret, selectionEnd: result.caret });
    suppressCompletion(result.value, result.caret);
    setActiveIndex(0);
  };

  const insertSymbol = (symbol: Pick<LatexSymbol, 'insert' | 'wrap'>) => {
    const ta = taRef.current;
    const focused = ta !== null && document.activeElement === ta;
    const start = focused && ta ? (ta.selectionStart ?? value.length) : value.length;
    const end = focused && ta ? (ta.selectionEnd ?? start) : start;
    const result = applyLatexSymbol(value, start, end, symbol);
    applyEdit({ value: result.value, selectionStart: result.caret, selectionEnd: result.caret });
    suppressCompletion(result.value, result.caret);
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = event.target.value;
    const s = event.target.selectionStart ?? nextValue.length;
    const e = event.target.selectionEnd ?? s;
    setCaret({ start: s, end: e });
    onChange(nextValue);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const ta = event.currentTarget;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;

    if (popupOpen && !mod) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((active + 1) % commands.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((active - 1 + commands.length) % commands.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        accept();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDismissedAt(query ? query.start : null);
        return;
      }
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel?.();
      return;
    }
    if (event.key === 'Enter' && mod) {
      event.preventDefault();
      event.stopPropagation();
      onFinish?.();
      return;
    }
    if (event.key === 'Enter' && mode === 'inline') {
      event.preventDefault();
      event.stopPropagation();
      onCommit?.();
      return;
    }

    if (!mod && !event.altKey && event.key.length === 1 && '{}()[]'.includes(event.key)) {
      const result = applyLatexChar(value, start, end, event.key);
      if (result) {
        event.preventDefault();
        event.stopPropagation();
        applyEdit(result);
        return;
      }
    }

    if (event.key === 'Backspace' && !mod && !event.altKey) {
      const result = applyLatexBackspace(value, start, end);
      if (result) {
        event.preventDefault();
        event.stopPropagation();
        applyEdit(result);
        return;
      }
    }

    if (event.key === 'Tab' && mode === 'block' && !mod && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      applyEdit(applyLatexTab(value, start, end, event.shiftKey));
    }
  };

  useLayoutEffect(() => {
    if (!popupOpen) {
      setPopupPos((prev) => (prev === null ? prev : null));
      return;
    }
    const ta = taRef.current;
    if (!ta) return;
    const coords = measureCaretInTextarea(ta, caret.start);
    const rect = ta.getBoundingClientRect();
    const popupHeight = Math.min(commands.length, 7) * 30 + 10;
    const popupWidth = 268;
    let left = rect.left + coords.left - ta.scrollLeft;
    let top = rect.top + coords.top + coords.height - ta.scrollTop + 4;
    left = Math.max(8, Math.min(left, window.innerWidth - popupWidth - 8));
    if (top + popupHeight > window.innerHeight - 8) {
      top = Math.max(8, rect.top + coords.top - ta.scrollTop - popupHeight - 4);
    }
    setPopupPos((prev) =>
      prev && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5
        ? prev
        : { left, top },
    );
  }, [popupOpen, caret.start, value, commands.length]);

  const popup =
    popupOpen && popupPos ? (
      <LatexCompletionPopup
        pos={popupPos}
        commands={commands}
        activeIndex={active}
        onHover={setActiveIndex}
        onPick={(command) => accept(command)}
      />
    ) : null;

  return {
    taRef,
    popup,
    popupOpen,
    syncCaret,
    handleKeyDown,
    handleChange,
    insertSymbol,
  };
}
