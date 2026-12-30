import { describe, expect, it } from 'vitest';
import { computeHandleTop, HANDLE_HEIGHT, HANDLE_VIEW_PADDING } from './blockHandlePosition';

describe('computeHandleTop', () => {
  it('普通块在视口内时保持自然位置', () => {
    const top = computeHandleTop({
      blockTop: 180,
      blockBottom: 220,
      topOffset: 4,
      viewTop: 40,
      viewBottom: 800,
      clientY: 205,
    });
    expect(top).toBe(184);
  });

  it('超长表格顶部滚出视口上方时贴近鼠标且落在视口内', () => {
    const top = computeHandleTop({
      blockTop: -600,
      blockBottom: 900,
      topOffset: 0,
      viewTop: 40,
      viewBottom: 840,
      clientY: 780,
    });
    expect(top).toBe(770);
  });

  it('超长块仅剩底部露出视口顶缘时不会超出视口上方', () => {
    const top = computeHandleTop({
      blockTop: -800,
      blockBottom: 80,
      topOffset: 0,
      viewTop: 40,
      viewBottom: 840,
      clientY: 60,
    });
    expect(top).toBeGreaterThanOrEqual(40 + HANDLE_VIEW_PADDING);
    expect(top).toBeLessThanOrEqual(80 - HANDLE_HEIGHT);
  });

  it('鼠标贴近视口底缘时不会越过底缘安全区', () => {
    const viewBottom = 840;
    const top = computeHandleTop({
      blockTop: -500,
      blockBottom: 1200,
      topOffset: 0,
      viewTop: 40,
      viewBottom,
      clientY: 838,
    });
    expect(top).toBe(viewBottom - HANDLE_HEIGHT - HANDLE_VIEW_PADDING);
  });
});
