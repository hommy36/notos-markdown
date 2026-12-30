import { describe, expect, it } from 'vitest';
import { dedupeSlugs, FALLBACK_SLUG, headingSlugs, slugify } from './slug';

describe('slugify', () => {
  it('小写并把空白转成连字符', () => {
    expect(slugify('Hello World')).toBe('hello-world');
    expect(slugify('  Hello   World  ')).toBe('hello-world');
  });

  it('去掉标点', () => {
    expect(slugify('Hello, World!')).toBe('hello-world');
    expect(slugify('What? (really)')).toBe('what-really');
    expect(slugify('a/b\'c"d')).toBe('abcd');
  });

  it('保留 CJK 字符', () => {
    expect(slugify('中文 标题')).toBe('中文-标题');
    expect(slugify('既有的 Callout 提示')).toBe('既有的-callout-提示');
  });

  it('去掉中文标点', () => {
    expect(slugify('提示：注意事项')).toBe('提示注意事项');
    expect(slugify('《指南》')).toBe('指南');
  });

  it('保留连字符与下划线，并压缩重复连字符', () => {
    expect(slugify('a - b')).toBe('a-b');
    expect(slugify('snake_case')).toBe('snake_case');
    expect(slugify('a---b')).toBe('a-b');
  });

  it('只有标点时得到空串', () => {
    expect(slugify('!!!')).toBe('');
    expect(slugify('   ')).toBe('');
  });
});

describe('dedupeSlugs', () => {
  it('重复标题追加 -1 / -2', () => {
    expect(dedupeSlugs(['a', 'a', 'a'])).toEqual(['a', 'a-1', 'a-2']);
  });

  it('与已存在的后缀冲突时继续递增', () => {
    expect(dedupeSlugs(['a', 'a-1', 'a'])).toEqual(['a', 'a-1', 'a-2']);
  });

  it('空 slug 使用兜底名', () => {
    expect(dedupeSlugs(['', ''])).toEqual([FALLBACK_SLUG, `${FALLBACK_SLUG}-1`]);
  });

  it('标题列表直接映射', () => {
    expect(headingSlugs(['安装', '安装', 'Usage'])).toEqual(['安装', '安装-1', 'usage']);
  });
});
