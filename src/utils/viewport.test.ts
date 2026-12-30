import { describe, expect, it } from 'vitest';
import { NARROW_WINDOW_BREAKPOINT, NARROW_WINDOW_QUERY, isNarrowWindowWidth } from './viewport';

describe('viewport 窄窗断点', () => {
  it('断点为 880px，窗口宽度严格小于它才算窄窗', () => {
    expect(NARROW_WINDOW_BREAKPOINT).toBe(880);
    expect(isNarrowWindowWidth(879)).toBe(true);
    expect(isNarrowWindowWidth(879.98)).toBe(true);
    expect(isNarrowWindowWidth(880)).toBe(false);
    expect(isNarrowWindowWidth(904)).toBe(false);
    expect(isNarrowWindowWidth(1440)).toBe(false);
  });

  it('媒体查询覆盖 880px 以下的所有宽度', () => {
    expect(NARROW_WINDOW_QUERY).toBe('(max-width: 879.98px)');
  });
});
