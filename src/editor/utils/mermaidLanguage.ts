import { StreamLanguage, type StreamParser } from '@codemirror/language';
import type { Extension } from '@codemirror/state';

/**
 * Mermaid 轻量语法高亮（CodeMirror StreamLanguage）。
 *
 * Mermaid 语法以行为主：关键字（graph / sequenceDiagram / subgraph …）、箭头连线、
 * 节点形状括号、字符串、数字与 %% 注释。这里只做够用的按词着色，
 * 让 Mermaid 源码编辑与代码块 / LaTeX 公式块保持同样的实时高亮体验。
 */
const KEYWORDS = new Set([
  'graph', 'flowchart', 'sequenceDiagram', 'classDiagram', 'classDiagram-v2',
  'stateDiagram', 'stateDiagram-v2', 'erDiagram', 'gantt', 'pie', 'journey',
  'gitGraph', 'mindmap', 'timeline', 'quadrantChart', 'requirementDiagram',
  'C4Context', 'C4Container', 'C4Component', 'C4Dynamic', 'C4Deployment',
  'sankey-beta', 'xychart-beta', 'block-beta', 'packet-beta', 'architecture-beta',
  'subgraph', 'end', 'participant', 'actor', 'note', 'loop', 'alt', 'else',
  'opt', 'par', 'and', 'rect', 'critical', 'break', 'option', 'class', 'classDef',
  'style', 'linkStyle', 'click', 'call', 'callback', 'href', 'direction',
  'title', 'section', 'dateFormat', 'axisFormat', 'tickInterval', 'excludes',
  'weekday', 'autonumber', 'activate', 'deactivate', 'state', 'choice', 'fork',
  'join', 'branch', 'commit', 'checkout', 'mergeType', 'accTitle', 'accDescr',
  'TB', 'TD', 'BT', 'RL', 'LR', 'showData', 'pie', 'Type', 'month', 'year',
]);

/** 常见连线与箭头（长的放前面，避免短前缀抢先匹配）。 */
const OPERATORS = [
  '<-->', '<==>', '<-.->', '-->>', '==>>', '-.->', '--x', '--o', '---', '==>',
  '-->', '-.-', '->>', '<--', '->', '<-', '--', '==', '-x', '-o', '-.', ':::', '::',
  '&&', '||', '|>', '<|',
];

export const mermaidStreamParser: StreamParser<Record<string, never>> = {
  startState: () => ({}),
  token(stream, _state) {
    if (stream.eatSpace()) return null;

    // %% 注释（含 %%{init:...}%% 指令）
    if (stream.match('%%')) {
      stream.skipToEnd();
      return 'comment';
    }

    // 字符串
    const quote = stream.peek();
    if (quote === '"' || quote === "'") {
      stream.next();
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '\\') {
          stream.next();
          continue;
        }
        if (ch === quote) break;
      }
      return 'string';
    }

    // 箭头 / 连线
    for (const op of OPERATORS) {
      if (stream.match(op)) return 'operator';
    }

    // 节点形状 / 括号
    const ch = stream.peek() ?? '';
    if ('[](){}'.includes(ch)) {
      stream.next();
      return 'bracket';
    }

    // 数字
    if (/[0-9]/.test(ch)) {
      stream.match(/^[0-9]+(\.[0-9]+)?/);
      return 'number';
    }

    // 标识符 / 关键字（含中文等 Unicode 字母，节点标签常用）
    if (/[\p{L}_]/u.test(ch)) {
      let word = '';
      while (/[\p{L}\p{N}_]/u.test(stream.peek() ?? '')) {
        word += stream.next();
      }
      return KEYWORDS.has(word) ? 'keyword' : 'variableName';
    }

    // 其余标点
    stream.next();
    if (':;,|#&'.includes(ch)) return 'punctuation';
    return null;
  },
  languageData: {
    commentTokens: { line: '%%' },
  },
};

export function mermaidLanguage(): Extension {
  return StreamLanguage.define(mermaidStreamParser);
}
