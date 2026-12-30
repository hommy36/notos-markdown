import { ipc } from './ipc';
import { useSettingsStore } from '../stores/settingsStore';
import { useThemeStore } from '../stores/themeStore';
import type { WindowEffect } from '../types/ipc';

/** 同步窗口背景材质（Acrylic / Mica / None）及 DOM 透明标记。 */
export async function applyWindowBackdrop(effect?: WindowEffect): Promise<void> {
  const target = effect ?? useSettingsStore.getState().windowEffect;
  const dark = useThemeStore.getState().colorScheme() === 'dark';
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.notosMica = target === 'none' ? '0' : '1';
    document.documentElement.dataset.notosEffect = target;
  }
  try {
    await ipc.setWindowEffect(target, dark);
  } catch {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.notosMica = '0';
      document.documentElement.dataset.notosEffect = 'none';
    }
    throw new Error('UNSUPPORTED_EFFECT');
  }
}
