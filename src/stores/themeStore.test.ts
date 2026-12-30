import { describe, expect, it } from 'vitest';
import {
  buildAppearanceOverrides,
  buildExportThemeCss,
  isCustomThemeId,
  isDarkTheme,
  themeLabel,
} from './themeStore';

describe('themeStore 自定义主题与微调', () => {
  it('识别自定义主题 id、深浅属性与名称', () => {
    const customs = [{ id: 'custom:night-tea', name: '夜茶', dark: true, path: 'C:\\themes\\night-tea.css' }];
    expect(isCustomThemeId('custom:night-tea')).toBe(true);
    expect(isCustomThemeId('paper-light')).toBe(false);
    expect(isDarkTheme('custom:night-tea', customs)).toBe(true);
    expect(isDarkTheme('paper-light', customs)).toBe(false);
    expect(themeLabel('custom:night-tea', customs)).toBe('夜茶');
  });

  it('buildExportThemeCss 输出标准头部注释与变量块', () => {
    const css = buildExportThemeCss('午后纸张', false, { accent: '#3366ff' }, { canvas: '#faf8f2' });
    expect(css).toContain('/* @name: 午后纸张 */');
    expect(css).toContain('/* @scheme: light */');
    expect(css).toContain('[data-notos-theme="custom:午后纸张"]');
    expect(css).toContain('--notos-accent: #3366ff;');
    expect(css).toContain('--notos-canvas: #faf8f2;');
  });

  it('buildAppearanceOverrides 拼接字体栈并跳过空字段', () => {
    const map = buildAppearanceOverrides({
      fontSans: 'HarmonyOS Sans SC',
      fontSerif: '',
      fontMono: 'FiraCode',
      themeTweaks: { accent: '#2255aa' },
    });
    expect(map['--notos-font-sans']?.startsWith('"HarmonyOS Sans SC",')).toBe(true);
    expect(map['--notos-font-serif']).toBeUndefined();
    expect(map['--notos-font-mono']?.startsWith('FiraCode,')).toBe(true);
    expect(map['--notos-accent']).toBe('#2255aa');
  });
});
