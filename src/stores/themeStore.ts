import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { ipc } from '../services/ipc';
import type { CustomThemeMeta } from '../types/ipc';
import { useSettingsStore, type ThemeTweakKey, type ThemeTweaks } from './settingsStore';

export type BuiltinThemeId = 'paper-light' | 'warm-sepia' | 'midnight-zinc' | 'nord-frost';
export type ThemeId = BuiltinThemeId | `custom:${string}`;
export type ThemeScheme = 'light' | 'dark' | 'system';

export const THEMES: { id: BuiltinThemeId; label: string; zh: string; dark: boolean }[] = [
  { id: 'paper-light', label: 'Paper Light', zh: '纸感浅色', dark: false },
  { id: 'warm-sepia', label: 'Warm Sepia', zh: '暖纸棕', dark: false },
  { id: 'midnight-zinc', label: 'Midnight Zinc', zh: '午夜锌灰', dark: true },
  { id: 'nord-frost', label: 'Nord Frost', zh: '冷灰蓝', dark: true },
];

const DEFAULT_LIGHT: BuiltinThemeId = 'paper-light';
const DEFAULT_DARK: BuiltinThemeId = 'midnight-zinc';

const DEFAULT_FONT_SANS = '"Inter", "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", system-ui, sans-serif';
const DEFAULT_FONT_SERIF = '"Source Serif 4", "Source Serif", "Noto Serif SC", "Songti SC", Georgia, serif';
const DEFAULT_FONT_MONO = '"JetBrains Mono", "Cascadia Code", Consolas, "SFMono Mono", monospace';

const TWEAK_VAR_MAP: Record<ThemeTweakKey, string> = {
  accent: '--notos-accent',
  canvas: '--notos-canvas',
  surface: '--notos-surface',
  text: '--notos-text',
};

const CUSTOM_STYLE_ID = 'notos-custom-theme';

let activeCustomCss = '';

export function isCustomThemeId(theme: string): theme is `custom:${string}` {
  return theme.startsWith('custom:');
}

export function isDarkTheme(theme: ThemeId, customList?: CustomThemeMeta[]): boolean {
  const builtin = THEMES.find((t) => t.id === theme);
  if (builtin) return builtin.dark;
  const list = customList ?? useThemeStore.getState().customThemes;
  return list.find((t) => t.id === theme)?.dark ?? false;
}

export function themeLabel(theme: ThemeId, customList?: CustomThemeMeta[]): string {
  const builtin = THEMES.find((t) => t.id === theme);
  if (builtin) return builtin.label;
  const list = customList ?? useThemeStore.getState().customThemes;
  return list.find((t) => t.id === theme)?.name ?? theme.replace(/^custom:/, '');
}

function prefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

function quoteFontFamily(font: string): string {
  const clean = font.trim().replace(/["']/g, '');
  if (!clean) return '';
  return /\s/.test(clean) ? `"${clean}"` : clean;
}

/** 计算由自定义字体与颜色微调生成的内联 CSS 变量映射（供运行时与 HTML 导出共用）。 */
export function buildAppearanceOverrides(settings: {
  fontSans: string;
  fontSerif: string;
  fontMono: string;
  themeTweaks: ThemeTweaks;
}): Record<string, string> {
  const out: Record<string, string> = {};
  const sans = quoteFontFamily(settings.fontSans);
  const serif = quoteFontFamily(settings.fontSerif);
  const mono = quoteFontFamily(settings.fontMono);
  if (sans) out['--notos-font-sans'] = `${sans}, ${DEFAULT_FONT_SANS}`;
  if (serif) out['--notos-font-serif'] = `${serif}, ${DEFAULT_FONT_SERIF}`;
  if (mono) out['--notos-font-mono'] = `${mono}, ${DEFAULT_FONT_MONO}`;
  for (const key of Object.keys(TWEAK_VAR_MAP) as ThemeTweakKey[]) {
    const val = settings.themeTweaks[key];
    if (typeof val === 'string' && val.trim()) {
      out[TWEAK_VAR_MAP[key]] = val.trim();
    }
  }
  return out;
}

/** 生成可导出为 `.css` 文件的自定义主题内容（含 @name / @scheme 头部注释）。 */
export function buildExportThemeCss(
  name: string,
  dark: boolean,
  tweaks: ThemeTweaks,
  baseVars: Partial<Record<ThemeTweakKey, string>> = {},
): string {
  const cleanName = name.trim() || '自定义主题';
  const stem = cleanName.replace(/[\\/:*?"<>|]/g, '-').trim() || 'custom';
  const accent = tweaks.accent || baseVars.accent || (dark ? '#7aa2f7' : '#4f6bed');
  const canvas = tweaks.canvas || baseVars.canvas || (dark ? '#181a1f' : '#fbfaf7');
  const surface = tweaks.surface || baseVars.surface || (dark ? '#1f2229' : '#f1efea');
  const text = tweaks.text || baseVars.text || (dark ? '#e4e7ee' : '#22252b');
  return [
    `/* @name: ${cleanName} */`,
    `/* @scheme: ${dark ? 'dark' : 'light'} */`,
    `[data-notos-theme="custom:${stem}"] {`,
    `  --notos-bg: ${surface};`,
    `  --notos-canvas: ${canvas};`,
    `  --notos-surface: ${surface};`,
    `  --notos-text: ${text};`,
    `  --notos-accent: ${accent};`,
    `}`,
    '',
  ].join('\n');
}

function ensureCustomStyleEl(): HTMLStyleElement | null {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById(CUSTOM_STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = CUSTOM_STYLE_ID;
    document.head.appendChild(el);
  }
  return el;
}

/** 将自定义主题 CSS、本机字体与可视化配色微调同步到文档根节点。 */
export function applyRuntimeAppearance(): void {
  if (typeof document === 'undefined') return;
  const styleEl = ensureCustomStyleEl();
  if (styleEl) styleEl.textContent = activeCustomCss;

  const rootStyle = document.documentElement.style;
  const managedProps = [
    '--notos-font-sans',
    '--notos-font-serif',
    '--notos-font-mono',
    '--notos-accent',
    '--notos-canvas',
    '--notos-surface',
    '--notos-text',
  ];
  const overrides = buildAppearanceOverrides(useSettingsStore.getState());
  for (const prop of managedProps) {
    const val = overrides[prop];
    if (val) rootStyle.setProperty(prop, val);
    else rootStyle.removeProperty(prop);
  }
}

interface ThemeState {
  theme: ThemeId;
  /** 用户选的深浅：浅色 / 深色 / 跟随系统。 */
  scheme: ThemeScheme;
  /** 浅色、深色各自上次用的主题。 */
  lastLight: ThemeId;
  lastDark: ThemeId;
  /** 非持久化运行态：已发现的外部自定义主题。 */
  customThemes: CustomThemeMeta[];
  /** 非持久化运行态：主题目录路径（供热重载监听匹配）。 */
  themesDir: string | null;
  setTheme(theme: ThemeId): void;
  setScheme(scheme: ThemeScheme): void;
  setCustomThemes(list: CustomThemeMeta[]): void;
  setThemesDir(dir: string | null): void;
  colorScheme(): 'light' | 'dark';
}

const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

function applyThemeAttr(theme: ThemeId, customList?: CustomThemeMeta[]) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.notosTheme = theme;
  document.documentElement.dataset.notosScheme = isDarkTheme(theme, customList) ? 'dark' : 'light';
}

async function activateThemeCss(theme: ThemeId): Promise<void> {
  if (!isCustomThemeId(theme)) {
    activeCustomCss = '';
    applyRuntimeAppearance();
    return;
  }
  try {
    activeCustomCss = await ipc.readCustomTheme(theme);
  } catch {
    activeCustomCss = '';
  }
  applyRuntimeAppearance();
}

/** 编辑器核心通过它订阅配色变化（Mermaid / Shiki 重渲染）。 */
export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: DEFAULT_LIGHT,
      scheme: 'light',
      lastLight: DEFAULT_LIGHT,
      lastDark: DEFAULT_DARK,
      customThemes: [],
      themesDir: null,
      setTheme(theme) {
        const dark = isDarkTheme(theme, get().customThemes);
        set({
          theme,
          scheme: dark ? 'dark' : 'light',
          ...(dark ? { lastDark: theme } : { lastLight: theme }),
        });
        applyThemeAttr(theme, get().customThemes);
        void activateThemeCss(theme).then(() => notifyListeners());
        notifyListeners();
      },
      setScheme(scheme) {
        const state = get();
        let theme = state.theme;
        if (scheme === 'light') theme = state.lastLight;
        else if (scheme === 'dark') theme = state.lastDark;
        else theme = prefersDark() ? state.lastDark : state.lastLight;
        set({ scheme, theme });
        applyThemeAttr(theme, state.customThemes);
        void activateThemeCss(theme).then(() => notifyListeners());
        notifyListeners();
      },
      setCustomThemes(list) {
        set({ customThemes: list });
      },
      setThemesDir(dir) {
        set({ themesDir: dir });
      },
      colorScheme() {
        return isDarkTheme(get().theme, get().customThemes) ? 'dark' : 'light';
      },
    }),
    {
      name: 'notos.theme',
      version: 2,
      partialize: (state) => ({
        theme: state.theme,
        scheme: state.scheme,
        lastLight: state.lastLight,
        lastDark: state.lastDark,
      }),
      migrate: (persisted: unknown) => {
        const old = (persisted ?? {}) as { theme?: ThemeId; followSystem?: boolean };
        const theme: ThemeId =
          old.theme && (THEMES.some((t) => t.id === old.theme) || isCustomThemeId(old.theme))
            ? old.theme
            : DEFAULT_LIGHT;
        const dark = THEMES.find((t) => t.id === theme)?.dark ?? false;
        return {
          theme,
          scheme: old.followSystem ? 'system' : dark ? 'dark' : 'light',
          lastLight: dark ? DEFAULT_LIGHT : theme,
          lastDark: dark ? theme : DEFAULT_DARK,
        } as ThemeState;
      },
      onRehydrateStorage: () => (state) => {
        if (state) applyThemeAttr(state.theme, state.customThemes);
      },
    },
  ),
);

/** 重新扫描外部主题目录并热更新当前激活的自定义主题 CSS。 */
export async function refreshCustomThemes(): Promise<CustomThemeMeta[]> {
  try {
    const list = await ipc.listCustomThemes();
    useThemeStore.getState().setCustomThemes(list);
    const current = useThemeStore.getState().theme;
    if (isCustomThemeId(current)) {
      if (!list.some((item) => item.id === current)) {
        useThemeStore.getState().setTheme(DEFAULT_LIGHT);
      } else {
        applyThemeAttr(current, list);
        await activateThemeCss(current);
        notifyListeners();
      }
    }
    return list;
  } catch {
    return [];
  }
}

let settingsUnsub: (() => void) | null = null;

/** 启动时初始化外部主题列表、热更新监听与字体/微调同步。 */
export async function initCustomThemes(): Promise<void> {
  applyRuntimeAppearance();
  if (!settingsUnsub) {
    settingsUnsub = useSettingsStore.subscribe((state, prev) => {
      if (
        state.fontSans !== prev.fontSans ||
        state.fontSerif !== prev.fontSerif ||
        state.fontMono !== prev.fontMono ||
        state.themeTweaks !== prev.themeTweaks
      ) {
        applyRuntimeAppearance();
      }
    });
  }
  await refreshCustomThemes();
  try {
    const dir = await ipc.watchThemesDir();
    useThemeStore.getState().setThemesDir(dir);
  } catch {
    /* 监听失败不阻塞启动 */
  }
}

export function initTheme(): void {
  const state = useThemeStore.getState();
  if (state.scheme === 'system') {
    const theme = prefersDark() ? state.lastDark : state.lastLight;
    if (theme !== state.theme) useThemeStore.setState({ theme });
  }
  applyThemeAttr(useThemeStore.getState().theme, useThemeStore.getState().customThemes);
  applyRuntimeAppearance();

  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', () => {
    const current = useThemeStore.getState();
    if (current.scheme !== 'system') return;
    const next = prefersDark() ? current.lastDark : current.lastLight;
    if (next === current.theme) return;
    useThemeStore.setState({ theme: next });
    applyThemeAttr(next, current.customThemes);
    void activateThemeCss(next);
    notifyListeners();
  });
}
