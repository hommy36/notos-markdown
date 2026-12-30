import { beforeEach, describe, expect, it } from 'vitest';
import {
  AI_CONTEXT_SEPARATOR,
  extractMarkdownHeadings,
  extractSectionByHeading,
  parseUserPromptContext,
  resolveAgentCwd,
  resolveToolPath,
} from './aiContext';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { useDocumentsStore } from '../stores/documentsStore';
import { usePanesStore } from '../stores/panesStore';

describe('aiContext', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ root: null });
    useDocumentsStore.setState({ documents: {} });
    usePanesStore.setState({
      root: { kind: 'pane', id: 'p1', tabIds: [], activeTabId: null, viewModes: {} },
      activePaneId: 'p1',
    });
  });

  it('resolveAgentCwd prefers workspace root over active document directory', () => {
    useWorkspaceStore.setState({ root: 'D:\\notes' });
    useDocumentsStore.setState({
      documents: {
        d1: {
          id: 'd1',
          title: 'a.md',
          path: 'D:\\notes\\sub\\a.md',
        } as never,
      },
    });
    usePanesStore.setState({
      root: { kind: 'pane', id: 'p1', tabIds: ['d1'], activeTabId: 'd1', viewModes: {} },
      activePaneId: 'p1',
    });
    expect(resolveAgentCwd()).toBe('D:\\notes');
  });

  it('resolveAgentCwd falls back to active document directory without workspace', () => {
    useDocumentsStore.setState({
      documents: {
        d1: {
          id: 'd1',
          title: 'a.md',
          path: 'D:\\single\\a.md',
        } as never,
      },
    });
    usePanesStore.setState({
      root: { kind: 'pane', id: 'p1', tabIds: ['d1'], activeTabId: 'd1', viewModes: {} },
      activePaneId: 'p1',
    });
    expect(resolveAgentCwd()).toBe('D:\\single');
  });

  it('resolveToolPath collapses relative dot segments', () => {
    expect(resolveToolPath('D:\\notes\\sub', '../other.md')).toBe('D:\\notes\\other.md');
    expect(resolveToolPath('D:\\notes\\sub', './a/../b.md')).toBe('D:\\notes\\sub\\b.md');
    expect(resolveToolPath('D:\\notes', '../../outside.md')).toBe('D:\\outside.md');
    expect(resolveToolPath('D:\\notes', 'C:\\abs\\file.md')).toBe('C:\\abs\\file.md');
  });

  it('parseUserPromptContext splits attached document and selection blocks cleanly', () => {
    const plain = parseUserPromptContext('你好');
    expect(plain).toEqual({
      docLabel: null,
      docPath: null,
      selectionText: null,
      mentions: [],
      body: '你好',
    });

    const withCtx =
      '帮我总结一下' +
      AI_CONTEXT_SEPARATOR +
      '【当前文档：滤波器.md（D:\\notes\\滤波器.md）】\n```markdown\n# 滤波器\n内容\n```\n\n' +
      '【当前选中内容】\n```text\n一阶低通\n```';
    const parsed = parseUserPromptContext(withCtx);
    expect(parsed.body).toBe('帮我总结一下');
    expect(parsed.docLabel).toBe('滤波器.md');
    expect(parsed.docPath).toBe('D:\\notes\\滤波器.md');
    expect(parsed.selectionText).toBe('一阶低通');
    expect(parsed.mentions).toEqual([]);
  });

  it('extractMarkdownHeadings 与 extractSectionByHeading 跳过代码块注释并准确切片', () => {
    const md = [
      '# 概览',
      '总述',
      '```bash',
      '# 这不是标题',
      'echo hi',
      '```',
      '## 架构',
      '模块说明',
      '### 数据层',
      'SQLite FTS5',
      '## 风险',
      '待验证项',
    ].join('\n');
    const headings = extractMarkdownHeadings(md);
    expect(headings.map((h) => ({ level: h.level, text: h.text }))).toEqual([
      { level: 1, text: '概览' },
      { level: 2, text: '架构' },
      { level: 3, text: '数据层' },
      { level: 2, text: '风险' },
    ]);
    expect(extractSectionByHeading(md, '架构')).toBe(
      ['## 架构', '模块说明', '### 数据层', 'SQLite FTS5'].join('\n'),
    );
  });

  it('parseUserPromptContext 识别 @ 引用文件 / 章节 / 检索块', () => {
    const prompt =
      '请对比两份资料' +
      AI_CONTEXT_SEPARATOR +
      '【引用文件：设计.md（D:\\notes\\设计.md）】\n```markdown\n内容\n```\n\n' +
      '【引用章节：设计.md#架构（D:\\notes\\设计.md）】\n```markdown\n## 架构\n说明\n```\n\n' +
      '【检索结果：同步策略】\n```text\n1. a.md\n```';
    const parsed = parseUserPromptContext(prompt);
    expect(parsed.body).toBe('请对比两份资料');
    expect(parsed.mentions).toEqual([
      { kind: 'file', label: '设计.md', detail: 'D:\\notes\\设计.md' },
      { kind: 'heading', label: '设计.md#架构', detail: 'D:\\notes\\设计.md' },
      { kind: 'search', label: '同步策略', detail: undefined },
    ]);
  });
});
