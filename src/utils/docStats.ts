import { countWords } from './outline';

export interface DocStats {
  /** 字数：中文逐字计，拉丁按词计（与阅读模式一致）。 */
  words: number;
  /** 字符数：不含空白字符。 */
  chars: number;
  /** 行数：按换行切分，忽略末尾的空行；空文档记为 1 行。 */
  lines: number;
}

/** 从纯文本或 Markdown 源文本统计数据；空文档返回 0 字 0 字符 1 行。 */
export function statsFromText(text: string): DocStats {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return {
    words: countWords(normalized),
    chars: normalized.replace(/\s+/g, '').length,
    lines: normalized === '' ? 1 : normalized.split('\n').length,
  };
}
