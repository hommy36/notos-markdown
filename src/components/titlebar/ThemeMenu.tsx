import { useState } from 'react';
import { Check, Palette } from 'lucide-react';
import {
  THEMES,
  isDarkTheme,
  themeLabel,
  useThemeStore,
  type ThemeScheme,
} from '../../stores/themeStore';
import { IconButton } from '../common/Button';
import { Popover } from '../common/Popover';
import { Segmented, type SegmentedOption } from '../common/Segmented';

export const SCHEME_OPTIONS: SegmentedOption<ThemeScheme>[] = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'system', label: '跟随系统' },
];

/** 主题列表：弹框与设置页共用。只列出与当前深浅一致的内置与自定义主题。 */
export function ThemeList() {
  const theme = useThemeStore((s) => s.theme);
  const customThemes = useThemeStore((s) => s.customThemes);
  const setTheme = useThemeStore((s) => s.setTheme);
  const dark = isDarkTheme(theme, customThemes);
  const builtins = THEMES.filter((item) => item.dark === dark);
  const customs = customThemes.filter((item) => item.dark === dark);
  return (
    <div className="notos-theme-list">
      {builtins.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`notos-theme-item ${item.id === theme ? 'is-active' : ''}`.trim()}
          onClick={() => setTheme(item.id)}
        >
          <span className="notos-theme-swatch" data-notos-theme={item.id} aria-hidden="true" />
          <span className="notos-theme-name">{item.label}</span>
          <span className="notos-theme-kind">{item.dark ? '深色' : '浅色'}</span>
          {item.id === theme ? <Check size={14} className="notos-theme-check" /> : null}
        </button>
      ))}
      {customs.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`notos-theme-item ${item.id === theme ? 'is-active' : ''}`.trim()}
          onClick={() => setTheme(item.id as typeof theme)}
        >
          <span className="notos-theme-swatch" data-notos-theme={item.id} aria-hidden="true" />
          <span className="notos-theme-name">{item.name}</span>
          <span className="notos-theme-kind">自定义</span>
          {item.id === theme ? <Check size={14} className="notos-theme-check" /> : null}
        </button>
      ))}
    </div>
  );
}

export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  const theme = useThemeStore((s) => s.theme);
  const customThemes = useThemeStore((s) => s.customThemes);
  const scheme = useThemeStore((s) => s.scheme);
  const setScheme = useThemeStore((s) => s.setScheme);
  const label = themeLabel(theme, customThemes);

  return (
    <div className="notos-popover-anchor">
      <IconButton
        label={'外观（当前：' + label + '）'}
        className={open ? 'is-active' : ''}
        onClick={() => setOpen((v) => !v)}
      >
        <Palette size={16} />
      </IconButton>
      <Popover open={open} onClose={() => setOpen(false)}>
        <div className="notos-theme-menu">
          <div className="notos-theme-menu-label">外观</div>
          <Segmented
            className="is-fill"
            ariaLabel="外观"
            value={scheme}
            options={SCHEME_OPTIONS}
            onChange={setScheme}
          />
          <div className="notos-theme-menu-label">主题</div>
          <ThemeList />
        </div>
      </Popover>
    </div>
  );
}

