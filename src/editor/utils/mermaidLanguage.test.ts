import { StringStream } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { mermaidStreamParser } from './mermaidLanguage';

function tokenize(line: string): Array<[string, string | null]> {
  const stream = new StringStream(line, 4, 2);
  const state = mermaidStreamParser.startState!(2);
  const tokens: Array<[string, string | null]> = [];
  while (!stream.eol()) {
    stream.start = stream.pos;
    const token = mermaidStreamParser.token(stream, state);
    if (token !== null) tokens.push([stream.current(), token]);
  }
  return tokens;
}

describe('mermaidStreamParser', () => {
  it('识别图表类型与方向关键字', () => {
    expect(tokenize('graph TD')).toEqual([
      ['graph', 'keyword'],
      ['TD', 'keyword'],
    ]);
    expect(tokenize('sequenceDiagram')[0]).toEqual(['sequenceDiagram', 'keyword']);
  });

  it('识别节点、形状括号与箭头', () => {
    expect(tokenize('A[开始] --> B{结束}')).toEqual([
      ['A', 'variableName'],
      ['[', 'bracket'],
      ['开始', 'variableName'],
      [']', 'bracket'],
      ['-->', 'operator'],
      ['B', 'variableName'],
      ['{', 'bracket'],
      ['结束', 'variableName'],
      ['}', 'bracket'],
    ]);
  });

  it('识别常见的序列图 / 虚线箭头（长箭头优先匹配）', () => {
    expect(tokenize('A->>B')).toEqual([
      ['A', 'variableName'],
      ['->>', 'operator'],
      ['B', 'variableName'],
    ]);
    expect(tokenize('A-.->B')).toEqual([
      ['A', 'variableName'],
      ['-.->', 'operator'],
      ['B', 'variableName'],
    ]);
  });

  it('识别字符串、数字、标点与 %% 注释', () => {
    expect(tokenize('pie title "Dogs" : 42')).toEqual([
      ['pie', 'keyword'],
      ['title', 'keyword'],
      ['"Dogs"', 'string'],
      [':', 'punctuation'],
      ['42', 'number'],
    ]);
    expect(tokenize('%% 这是注释 --> A')).toEqual([['%% 这是注释 --> A', 'comment']]);
    expect(tokenize("note right of A: 'hi'")).toEqual([
      ['note', 'keyword'],
      ['right', 'variableName'],
      ['of', 'variableName'],
      ['A', 'variableName'],
      [':', 'punctuation'],
      ["'hi'", 'string'],
    ]);
  });
});
