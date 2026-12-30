import type { EditorContext } from '../editor/types';
import { resolveAssetUrl } from './assetService';
import { useSettingsStore } from '../stores/settingsStore';
import { subscribeTheme, useThemeStore } from '../stores/themeStore';
import { notify } from '../stores/toastStore';

export interface ContextOptions {
  getDocPath: () => string | null;
  onOpenLink: (href: string) => void;
  onImageActivate?: (src: string, alt: string) => void;
  onMermaidActivate?: (svg: string) => void;
  isReader?: () => boolean;
}

function subscribeMathSymbols(listener: () => void): () => void {
  let prev = useSettingsStore.getState().mathSymbolsCollapsed;
  return useSettingsStore.subscribe((state) => {
    if (state.mathSymbolsCollapsed !== prev) {
      prev = state.mathSymbolsCollapsed;
      listener();
    }
  });
}

export function createEditorContext(options: ContextOptions): EditorContext {
  return {
    getDocPath: options.getDocPath,
    resolveAssetUrl: (src) => resolveAssetUrl(options.getDocPath(), src),
    onOpenLink: options.onOpenLink,
    isReader: options.isReader ?? (() => false),
    colorScheme: () => useThemeStore.getState().colorScheme(),
    subscribeTheme,
    notify: (message) => notify(message, 'info'),
    onImageActivate: options.onImageActivate,
    onMermaidActivate: options.onMermaidActivate,
    mathSymbolsCollapsed: () => useSettingsStore.getState().mathSymbolsCollapsed,
    setMathSymbolsCollapsed: (collapsed) => useSettingsStore.getState().set('mathSymbolsCollapsed', collapsed),
    subscribeMathSymbols,
  };
}
