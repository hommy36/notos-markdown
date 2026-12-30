import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Download, FolderOpen, RotateCcw, Trash2, Upload } from 'lucide-react';
import {
  buildExportThemeCss,
  isDarkTheme,
  refreshCustomThemes,
  useThemeStore,
} from '../../stores/themeStore';
import { useSettingsStore, type ThemeTweakKey } from '../../stores/settingsStore';
import { ipc } from '../../services/ipc';
import { promptDialog } from '../../stores/dialogStore';
import { notify } from '../../stores/toastStore';
import { Button } from '../common/Button';
import { SettingsCard, SettingsGroup, SettingsRow } from './SettingsLayout';

const TWEAK_FIELDS: { key: ThemeTweakKey; label: string; cssVar: string }[] = [
  { key: 'accent', label: '强调色', cssVar: '--notos-accent' },
  { key: 'canvas', label: '纸面正文底色', cssVar: '--notos-canvas' },
  { key: 'surface', label: '外框表面色', cssVar: '--notos-surface' },
  { key: 'text', label: '正文文字色', cssVar: '--notos-text' },
];

function readComputedHex(cssVar: string): string {
  if (typeof window === 'undefined') return '#4f6bed';
  const raw = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '#4f6bed';
}

/** 外观分区扩展：外部 CSS 主题导入、可视化配色微调器与本机字体选择器。 */
export function AppearanceExtras() {
  const theme = useThemeStore((s) => s.theme);
  const customThemes = useThemeStore((s) => s.customThemes);
  const setTheme = useThemeStore((s) => s.setTheme);
  const fontSans = useSettingsStore((s) => s.fontSans);
  const fontSerif = useSettingsStore((s) => s.fontSerif);
  const fontMono = useSettingsStore((s) => s.fontMono);
  const themeTweaks = useSettingsStore((s) => s.themeTweaks);
  const setSetting = useSettingsStore((s) => s.set);

  const [tweakerOpen, setTweakerOpen] = useState(false);
  const [fonts, setFonts] = useState<string[]>([]);

  useEffect(() => {
    void ipc
      .listSystemFonts()
      .then((list) => setFonts(Array.isArray(list) ? list : []))
      .catch(() => setFonts([]));
  }, []);

  const importCssTheme = async () => {
    try {
      const meta = await ipc.pickImportThemeCss();
      if (!meta) return;
      await refreshCustomThemes();
      setTheme(meta.id as typeof theme);
      notify('已导入自定义主题：' + meta.name, 'success');
    } catch (err) {
      notify('导入主题失败：' + String(err), 'error');
    }
  };

  const deleteCustom = async (id: string, name: string) => {
    try {
      await ipc.deleteCustomTheme(id);
      await refreshCustomThemes();
      notify('已移除自定义主题：' + name, 'info');
    } catch (err) {
      notify('删除主题失败：' + String(err), 'error');
    }
  };

  const exportTweakedTheme = async () => {
    const picked = await promptDialog(
      '导出为自定义主题',
      '将当前主题与微调配色保存为 .css 文件，并立即出现在主题列表中。',
      '输入主题名称',
      '我的纸感主题',
    );
    const name = picked?.trim();
    if (!name) return;
    const dark = isDarkTheme(theme, customThemes);
    const baseVars: Partial<Record<ThemeTweakKey, string>> = {};
    for (const f of TWEAK_FIELDS) baseVars[f.key] = readComputedHex(f.cssVar);
    const css = buildExportThemeCss(name, dark, themeTweaks, baseVars);
    try {
      const meta = await ipc.saveCustomTheme(name, css);
      await refreshCustomThemes();
      setSetting('themeTweaks', {});
      setTheme(meta.id as typeof theme);
      notify('已导出并启用主题：' + meta.name, 'success');
    } catch (err) {
      notify('导出主题失败：' + String(err), 'error');
    }
  };

  const updateTweak = (key: ThemeTweakKey, value: string) => {
    setSetting('themeTweaks', { ...themeTweaks, [key]: value });
  };

  return (
    <>
      <SettingsGroup
        title="自定义主题"
        desc="导入基于 --notos-* 变量的 .css 主题文件，修改目录内文件会自动热更新"
      >
        <SettingsCard>
          <SettingsRow title="主题文件管理" desc="主题存放在应用数据目录 themes/ 下">
            <div className="notos-modal-actions">
              <Button onClick={() => void importCssTheme()}>
                <Upload size={13} />
                导入 .css 主题
              </Button>
              <Button
                variant="ghost"
                onClick={() =>
                  void ipc.openThemesDir().catch((e) => notify('无法打开主题目录：' + String(e), 'error'))
                }
              >
                <FolderOpen size={13} />
                打开目录
              </Button>
            </div>
          </SettingsRow>
          {customThemes.length > 0 ? (
            <div className="notos-custom-theme-list">
              {customThemes.map((item) => {
                const active = item.id === theme;
                return (
                  <div
                    key={item.id}
                    className={`notos-custom-theme-row ${active ? 'is-active' : ''}`}
                    onClick={() => setTheme(item.id as typeof theme)}
                  >
                    <span className="notos-custom-theme-name">{item.name}</span>
                    <span className="notos-custom-theme-badge">
                      {item.dark ? '深色' : '浅色'} · 自定义
                    </span>
                    <button
                      type="button"
                      className="notos-icon-btn"
                      aria-label="删除自定义主题"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteCustom(item.id, item.name);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="微调当前主题" desc="实时覆盖强调色、纸面底色、外框表面色与正文文字色">
        <SettingsCard>
          <button
            type="button"
            className="notos-tweaker-toggle"
            onClick={() => setTweakerOpen((v) => !v)}
          >
            {tweakerOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>{tweakerOpen ? '收起配色微调器' : '展开配色微调器'}</span>
            {Object.keys(themeTweaks).length > 0 ? (
              <span className="notos-tweaker-dot">已微调</span>
            ) : null}
          </button>
          {tweakerOpen ? (
            <div className="notos-tweaker-body">
              <div className="notos-tweaker-grid">
                {TWEAK_FIELDS.map((field) => {
                  const val = themeTweaks[field.key] ?? readComputedHex(field.cssVar);
                  return (
                    <label key={field.key} className="notos-tweaker-item">
                      <span>{field.label}</span>
                      <div className="notos-tweaker-input">
                        <input
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(val) ? val : '#4f6bed'}
                          onChange={(e) => updateTweak(field.key, e.target.value)}
                        />
                        <input
                          className="notos-input"
                          value={themeTweaks[field.key] ?? ''}
                          placeholder={val}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            if (!raw) {
                              const next = { ...themeTweaks };
                              delete next[field.key];
                              setSetting('themeTweaks', next);
                            } else if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw)) {
                              updateTweak(field.key, raw);
                            }
                          }}
                        />
                      </div>
                    </label>
                  );
                })}
              </div>
              <div className="notos-tweaker-actions">
                <Button variant="ghost" onClick={() => setSetting('themeTweaks', {})}>
                  <RotateCcw size={13} />
                  重置微调
                </Button>
                <Button variant="primary" onClick={() => void exportTweakedTheme()}>
                  <Download size={13} />
                  导出为 .css 主题
                </Button>
              </div>
            </div>
          ) : null}
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="自定义字体" desc="从本机已安装字体中选择；留空使用 Notos 默认字体栈">
        <SettingsCard>
          <SettingsRow title="正文无衬线" desc="界面与编辑区默认正文">
            <select
              className="notos-select notos-settings-picker"
              value={fontSans}
              onChange={(e) => setSetting('fontSans', e.target.value)}
            >
              <option value="">跟随默认</option>
              {fonts.map((name) => (
                <option key={'sans:' + name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </SettingsRow>
          <SettingsRow title="阅读衬线" desc="阅读模式开启「衬线字体」时生效">
            <select
              className="notos-select notos-settings-picker"
              value={fontSerif}
              onChange={(e) => setSetting('fontSerif', e.target.value)}
            >
              <option value="">跟随默认</option>
              {fonts.map((name) => (
                <option key={'serif:' + name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </SettingsRow>
          <SettingsRow title="代码等宽" desc="代码块、源码模式与行内代码">
            <select
              className="notos-select notos-settings-picker"
              value={fontMono}
              onChange={(e) => setSetting('fontMono', e.target.value)}
            >
              <option value="">跟随默认</option>
              {fonts.map((name) => (
                <option key={'mono:' + name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
    </>
  );
}
