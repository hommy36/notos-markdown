import { useSyncExternalStore } from 'react';

/**
 * 窄窗断点（CSS 像素）：窗口宽度小于该值时，侧栏从「在流内挤压窗格」切换为覆盖层抽屉。
 * 与 Covibe Hub 的窄窗阈值保持一致（880px），便于两个应用在相同窗口宽度下表现一致。
 */
export const NARROW_WINDOW_BREAKPOINT = 880;

/** 与 NARROW_WINDOW_BREAKPOINT 对应的媒体查询（用 max-width: 879.98px 覆盖所有小数宽度）。 */
export const NARROW_WINDOW_QUERY = `(max-width: ${NARROW_WINDOW_BREAKPOINT - 0.02}px)`;

/** 纯函数：按窗口 CSS 宽度判断是否处于窄窗。 */
export function isNarrowWindowWidth(width: number): boolean {
  return width < NARROW_WINDOW_BREAKPOINT;
}

function getMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia(NARROW_WINDOW_QUERY);
}

function subscribe(onChange: () => void): () => void {
  const mq = getMediaQuery();
  if (!mq) return () => undefined;
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }
  // 老引擎回退（MediaQueryList.addListener）
  mq.addListener(onChange);
  return () => mq.removeListener(onChange);
}

function getSnapshot(): boolean {
  return getMediaQuery()?.matches ?? false;
}

function getServerSnapshot(): boolean {
  return false;
}

/** 订阅窗口窄度过期变化：窗口 < 880px 时为 true。jsdom / SSR 下没有 matchMedia，返回 false。 */
export function useNarrowWindow(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
