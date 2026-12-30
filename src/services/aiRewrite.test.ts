import { describe, expect, it } from 'vitest';
import {
  REWRITE_END,
  REWRITE_START,
  buildRefinePrompt,
  buildRewritePrompt,
  buildSlashGeneratePrompt,
  parseRewriteOutput,
  revertPrevDraft,
  useAiRewriteStore,
} from './aiRewrite';

describe('parseRewriteOutput', () => {
  it('提取标记之间的改写文本并清理首尾空白', () => {
    const text = '好的：\n' + REWRITE_START + '\n  更简洁的表达。  \n' + REWRITE_END + '\n完成';
    expect(parseRewriteOutput(text)).toBe('更简洁的表达。');
  });

  it('保留多行内容并统一 CRLF 换行', () => {
    const text = REWRITE_START + '\r\n第一段\r\n\r\n第二段\r\n' + REWRITE_END;
    expect(parseRewriteOutput(text)).toBe('第一段\n\n第二段');
  });

  it('缺少标记或内容为空时返回 null', () => {
    expect(parseRewriteOutput('直接输出没有标记的改写')).toBeNull();
    expect(parseRewriteOutput(REWRITE_START + '   \n  ' + REWRITE_END)).toBeNull();
    expect(parseRewriteOutput(REWRITE_START + '只有开头')).toBeNull();
  });

  it('只取第一个完整的标记块', () => {
    const text = REWRITE_START + '第一版' + REWRITE_END + ' 说明 ' + REWRITE_START + '第二版' + REWRITE_END;
    expect(parseRewriteOutput(text)).toBe('第一版');
  });
});

describe('buildRewritePrompt', () => {
  it('包含改写要求、标记说明与原文', () => {
    const prompt = buildRewritePrompt('原文内容', '更正式');
    expect(prompt).toContain('要求：更正式');
    expect(prompt).toContain(REWRITE_START);
    expect(prompt).toContain(REWRITE_END);
    expect(prompt).toContain('<原文>\n原文内容\n</原文>');
  });

  it('指令为空时使用默认润色要求', () => {
    const prompt = buildRewritePrompt('原文', '   ');
    expect(prompt).toContain('保持原意');
  });
});

describe('多轮微调与 /ai 提示词', () => {
  it('buildRefinePrompt 同时保留原文、当前草稿与微调要求', () => {
    const prompt = buildRefinePrompt('初始原文', '第一版改写', '更口语化');
    expect(prompt).toContain('<微调要求>\n更口语化\n</微调要求>');
    expect(prompt).toContain('<原文>\n初始原文\n</原文>');
    expect(prompt).toContain('<当前草稿>\n第一版改写\n</当前草稿>');
  });

  it('buildSlashGeneratePrompt 生成对应预设任务与上下文', () => {
    expect(buildSlashGeneratePrompt('continue', '前文内容', '')).toContain('自然续写');
    expect(buildSlashGeneratePrompt('table', '前文', '方案对比')).toContain('方案对比');
    expect(buildSlashGeneratePrompt('mermaid', '', '登录流程')).toContain('mermaid');
    expect(buildSlashGeneratePrompt('math', '', '梯度下降')).toContain('LaTeX');
  });

  it('revertPrevDraft 从草稿栈回退上一版并清空历史', () => {
    useAiRewriteStore.setState({
      phase: 'ready',
      suggested: '第二版',
      draftHistory: ['第一版'],
    });
    expect(revertPrevDraft()).toBe(true);
    expect(useAiRewriteStore.getState().suggested).toBe('第一版');
    expect(useAiRewriteStore.getState().draftHistory).toEqual([]);
    expect(revertPrevDraft()).toBe(false);
    useAiRewriteStore.setState({ phase: 'idle', suggested: null, draftHistory: [] });
  });
});
