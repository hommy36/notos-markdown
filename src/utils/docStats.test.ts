import { describe, expect, it } from 'vitest';
import { statsFromText } from './docStats';

describe('statsFromText', () => {
  it('空文档为 0 字 0 字符 1 行', () => {
    expect(statsFromText('')).toEqual({ words: 0, chars: 0, lines: 1 });
    expect(statsFromText('\n\n')).toEqual({ words: 0, chars: 0, lines: 1 });
  });

  it('中文逐字计数、拉丁按词计数，字符数不含空白', () => {
    expect(statsFromText('你好 world hello')).toEqual({ words: 4, chars: 12, lines: 1 });
  });

  it('按行统计并忽略末尾空行与 CRLF', () => {
    expect(statsFromText('第一行\r\n\r\n第二行\r\n')).toEqual({ words: 6, chars: 6, lines: 3 });
  });
});
