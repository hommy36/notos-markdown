import { describe, expect, it } from 'vitest';
import { basename, dirname, isMarkdownPath, joinPath, normalizePath, samePath, stripExt } from './path';

describe('path utils', () => {
  it('normalizes separators and duplicates', () => {
    expect(normalizePath('D:/a//b/')).toBe('D:\\a\\b');
    expect(normalizePath('C:\\')).toBe('C:\\');
  });

  it('compares case-insensitively on windows paths', () => {
    expect(samePath('D:/Docs/A.md', 'd:\\docs\\a.md')).toBe(true);
    expect(samePath(null, 'd:\\a.md')).toBe(false);
  });

  it('extracts basename and dirname', () => {
    expect(basename('D:\\docs\\note.md')).toBe('note.md');
    expect(dirname('D:\\docs\\note.md')).toBe('D:\\docs');
    expect(dirname('note.md')).toBe('.');
  });

  it('joins paths', () => {
    expect(joinPath('D:\\docs', 'assets/a.png')).toBe('D:\\docs\\assets/a.png');
    expect(joinPath('D:\\docs\\', 'a.md')).toBe('D:\\docs\\a.md');
  });

  it('detects markdown and strips extension', () => {
    expect(isMarkdownPath('a.md')).toBe(true);
    expect(isMarkdownPath('a.MARKDOWN')).toBe(true);
    expect(isMarkdownPath('a.png')).toBe(false);
    expect(stripExt('note.md')).toBe('note');
  });
});
