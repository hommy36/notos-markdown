export type LatexTokenType =
  | 'command'
  | 'brace'
  | 'number'
  | 'comment'
  | 'operator'
  | 'text'
  | 'whitespace';

export interface LatexToken {
  type: LatexTokenType;
  value: string;
}

export interface LatexEditResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

const BRACE_CHARS = new Set(['{', '}', '[', ']', '(', ')']);
const OPERATOR_CHARS = new Set(['^', '_', '&', '~', '=', '+', '-', '*', '/', '<', '>', '!', '|']);
const NUMBER_RE = /^\d+(?:\.\d+)?/;
const OPEN_TO_CLOSE: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
const CLOSE_TO_OPEN: Record<string, string> = { '}': '{', ')': '(', ']': '[' };

function clampRange(value: string, start: number, end: number): { start: number; end: number } {
  const length = value.length;
  const a = Math.max(0, Math.min(Number.isFinite(start) ? Math.floor(start) : length, length));
  const b = Math.max(a, Math.min(Number.isFinite(end) ? Math.floor(end) : a, length));
  return { start: a, end: b };
}

/**
 * 把 LaTeX 源码切成用于语法高亮的 token。
 * 覆盖全部字符（不会丢字），相邻的普通文本会合并成一个 token。
 */
export function tokenizeLatex(source: string): LatexToken[] {
  const tokens: LatexToken[] = [];
  const push = (type: LatexTokenType, value: string) => {
    const last = tokens[tokens.length - 1];
    if (last && last.type === type && (type === 'text' || type === 'whitespace')) {
      last.value += value;
    } else {
      tokens.push({ type, value });
    }
  };

  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;

    if (ch === '%') {
      let end = source.indexOf('\n', i);
      if (end === -1) end = source.length;
      push('comment', source.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '\\') {
      const next = source[i + 1];
      if (next && /[A-Za-z]/.test(next)) {
        let end = i + 1;
        while (end < source.length && /[A-Za-z]/.test(source[end]!)) end += 1;
        // 命令后的空白前缀（例如 \,）不并入命令
        push('command', source.slice(i, end));
        i = end;
        continue;
      }
      if (next !== undefined) {
        push('command', source.slice(i, i + 2));
        i += 2;
        continue;
      }
      push('text', ch);
      i += 1;
      continue;
    }

    if (BRACE_CHARS.has(ch)) {
      push('brace', ch);
      i += 1;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      const match = NUMBER_RE.exec(source.slice(i));
      const text = match ? match[0] : ch;
      push('number', text);
      i += text.length;
      continue;
    }

    if (OPERATOR_CHARS.has(ch)) {
      push('operator', ch);
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      let end = i + 1;
      while (end < source.length && /\s/.test(source[end]!)) end += 1;
      push('whitespace', source.slice(i, end));
      i = end;
      continue;
    }

    push('text', ch);
    i += 1;
  }

  return tokens;
}

/**
 * 在公式源码里输入单个字符时的自动配对：
 * - 输入 { ( [：自动补全对应的右括号，光标停在中间；有选区时用一对括号包住选区；
 * - 输入 } ) ] 且右侧正好是同一个字符：直接跳过，不重复插入；
 * - 其它情况返回 null，交给输入框默认行为处理。
 */
export function applyLatexChar(
  value: string,
  start: number,
  end: number,
  ch: string,
): LatexEditResult | null {
  const range = clampRange(value, start, end);
  const close = OPEN_TO_CLOSE[ch];
  if (close) {
    const selected = value.slice(range.start, range.end);
    const inserted = ch + selected + close;
    // 无选区时停在括号中间；包住选区时停在右括号之后
    const caret = range.start + (selected.length === 0 ? 1 : selected.length + 2);
    return {
      value: value.slice(0, range.start) + inserted + value.slice(range.end),
      selectionStart: caret,
      selectionEnd: caret,
    };
  }
  if (CLOSE_TO_OPEN[ch]) {
    if (range.start !== range.end) return null;
    if (value[range.start] !== ch) return null;
    const caret = range.start + 1;
    return { value, selectionStart: caret, selectionEnd: caret };
  }
  return null;
}

/** 光标夹在一对空括号中间时按退格：一次删掉左右两个括号。 */
export function applyLatexBackspace(value: string, start: number, end: number): LatexEditResult | null {
  const range = clampRange(value, start, end);
  if (range.start !== range.end || range.start === 0) return null;
  const prev = value[range.start - 1]!;
  const next = value[range.start];
  if (!next || OPEN_TO_CLOSE[prev] !== next) return null;
  const caret = range.start - 1;
  return {
    value: value.slice(0, range.start - 1) + value.slice(range.start + 1),
    selectionStart: caret,
    selectionEnd: caret,
  };
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

/**
 * 公式块编辑器的 Tab / Shift+Tab：
 * - 单行（或无选区）时 Tab 插入两个空格 / 替换选区，Shift+Tab 去掉当前行最多两个前导空格；
 * - 跨行选区时逐行缩进或反缩进，选区随之调整。
 */
export function applyLatexTab(
  value: string,
  start: number,
  end: number,
  outdent = false,
): LatexEditResult {
  const range = clampRange(value, start, end);
  const hasSelection = range.start !== range.end;

  if (!hasSelection) {
    if (!outdent) {
      const inserted = '  ';
      const collapsed = range.start === range.end;
      return {
        value: value.slice(0, range.start) + inserted + value.slice(range.end),
        selectionStart: collapsed ? range.start + inserted.length : range.start,
        selectionEnd: range.start + inserted.length,
      };
    }
    const lineStart = value.lastIndexOf('\n', range.start - 1) + 1;
    let removed = 0;
    while (removed < 2 && value[lineStart + removed] === ' ') removed += 1;
    if (removed === 0) return { value, selectionStart: range.start, selectionEnd: range.end };
    const nextValue = value.slice(0, lineStart) + value.slice(lineStart + removed);
    const shift = (pos: number) => Math.max(lineStart, pos - removed);
    return {
      value: nextValue,
      selectionStart: shift(range.start),
      selectionEnd: shift(range.end),
    };
  }

  const lines = value.split('\n');
  const firstLine = countNewlines(value.slice(0, range.start));
  const lastLine = countNewlines(value.slice(0, Math.max(range.start, range.end - 1)));
  let totalDelta = 0;
  let deltaBeforeStart = 0;
  const offsets: number[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i += 1) {
    offsets.push(offset);
    offset += lines[i]!.length + 1;
  }

  const nextLines = lines.map((line, index) => {
    if (index < firstLine || index > lastLine) return line;
    if (!outdent) {
      totalDelta += 2;
      if (offsets[index]! <= range.start) deltaBeforeStart += 2;
      return '  ' + line;
    }
    const match = /^ {1,2}/.exec(line);
    const removed = match ? match[0].length : 0;
    totalDelta -= removed;
    if (offsets[index]! < range.start) deltaBeforeStart -= removed;
    return line.slice(removed);
  });

  return {
    value: nextLines.join('\n'),
    selectionStart: range.start + deltaBeforeStart,
    selectionEnd: range.end + totalDelta,
  };
}
