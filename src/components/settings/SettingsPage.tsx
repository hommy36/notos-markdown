import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  Database,
  Image as ImageIcon,
  Palette,
  RefreshCw,
  Sparkles,
  SquarePen,
} from 'lucide-react';
import { useSettingsStore, type ReaderWidth } from '../../stores/settingsStore';
import { THEMES, useThemeStore } from '../../stores/themeStore';
import { closeSidebarPeekImmediate, useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useIndexStore } from '../../stores/indexStore';
import { applyWindowBackdrop } from '../../services/windowEffect';
import { indexWorkspace, refreshIndexStatus } from '../../services/indexService';
import type { WindowEffect } from '../../types/ipc';
import { notify } from '../../stores/toastStore';
import { useNarrowWindow } from '../../utils/viewport';
import { Button, IconButton } from '../common/Button';
import { Segmented, type SegmentedOption } from '../common/Segmented';
import { RangeSlider } from '../common/RangeSlider';
import { SCHEME_OPTIONS } from '../titlebar/ThemeMenu';
import { AiSettingsSection } from './AiSettingsSection';
import { AppearanceExtras } from './AppearanceExtras';
import { ImageHostSettingsSection } from './ImageHostSettingsSection';
import { SettingsCard, SettingsGroup, SettingsRow, SettingsToggleRow } from './SettingsLayout';

type SettingsSectionId = 'appearance' | 'editor' | 'reading' | 'ai' | 'export' | 'index';

type IconType = typeof Palette;

interface SettingsSectionDef {
  id: SettingsSectionId;
  label: string;
  group: string;
  subtitle: string;
  icon: IconType;
}

const SECTIONS: SettingsSectionDef[] = [
  { id: 'appearance', label: '外观', group: '基础设置', subtitle: '主题、窗口材质与侧栏行为', icon: Palette },
  { id: 'editor', label: '编辑', group: '基础设置', subtitle: '自动保存、写作模式与启动恢复', icon: SquarePen },
  { id: 'reading', label: '阅读', group: '基础设置', subtitle: '版心宽度、字号、行距与衬线字体', icon: BookOpen },
  { id: 'ai', label: 'AI 助手', group: 'AI 能力', subtitle: '本机 CLI、权限模式、默认 Agent 与 OpenCode 服务', icon: Sparkles },
  { id: 'export', label: '导出与图片', group: '文档与数据', subtitle: '图片保存路径模板与 HTML 导出选项', icon: ImageIcon },
  { id: 'index', label: '索引', group: '文档与数据', subtitle: '工作区本地索引的状态与重建', icon: Database },
];

const SECTION_GROUPS = ['基础设置', 'AI 能力', '文档与数据'].map((title) => ({
  title,
  items: SECTIONS.filter((section) => section.group === title),
}));

/** 打开设置页时记住上次停留的分区（仅在本次应用运行期间）。 */
let lastSettingsSection: SettingsSectionId = 'appearance';

const WIDTH_OPTIONS: SegmentedOption<ReaderWidth>[] = [
  { id: 'narrow', label: '窄' },
  { id: 'medium', label: '适中' },
  { id: 'wide', label: '宽' },
];

const MATERIAL_CARDS: { id: WindowEffect; label: string; desc: string }[] = [
  { id: 'mica', label: 'Mica', desc: '融合桌面壁纸色调的柔和半透明底壳' },
  { id: 'acrylic', label: 'Acrylic', desc: '更明显的模糊亚克力与文字对比增强' },
  { id: 'none', label: '纯色实底', desc: '不使用系统材质，纯不透明主题色' },
];

function formatTimestamp(ms: number | null): string {
  if (!ms) return '—';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

export function SettingsPage() {
  const settings = useSettingsStore();
  const close = useUiStore((s) => s.setSettingsOpen);
  const scheme = useThemeStore((s) => s.scheme);
  const setScheme = useThemeStore((s) => s.setScheme);
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const root = useWorkspaceStore((s) => s.root);
  const status = useIndexStore((s) => s.status);
  const statusError = useIndexStore((s) => s.statusError);
  const progress = useIndexStore((s) => s.progress);
  const narrow = useNarrowWindow();
  const [section, setSectionState] = useState<SettingsSectionId>(lastSettingsSection);
  const [rebuilding, setRebuilding] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const current = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0];

  const selectSection = (next: SettingsSectionId) => {
    lastSettingsSection = next;
    setSectionState(next);
  };

  // 打开设置页时刷新索引状态（索引可能在后台更新过）
  useEffect(() => {
    if (!root) return;
    void refreshIndexStatus();
  }, [root]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [section]);

  const rebuildIndex = async () => {
    if (!root || rebuilding) return;
    setRebuilding(true);
    try {
      const next = await indexWorkspace(root, true);
      if (next && !next.error) notify('索引已重建', 'success');
    } finally {
      setRebuilding(false);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const changeEffect = async (next: WindowEffect) => {
    settings.set('windowEffect', next);
    try {
      await applyWindowBackdrop(next);
    } catch {
      notify('当前系统不支持窗口材质效果，已使用纯色背景', 'info');
    }
  };

  const heading = (
    <div className="notos-settings-heading">
      <h1 className="notos-settings-title">{current.label}</h1>
      <p className="notos-settings-subtitle">{current.subtitle}</p>
    </div>
  );

  const renderSection = () => {
    switch (section) {
      case 'appearance':
        return (
          <>
            <SettingsGroup title="界面主题" desc="选择低饱和纸感主题；深浅模式各自记住上次使用的主题">
              <div className="notos-settings-stack">
                <SettingsCard>
                  <SettingsRow title="深浅模式" desc="跟随系统时按系统外观自动切换">
                    <Segmented ariaLabel="深浅模式" value={scheme} options={SCHEME_OPTIONS} onChange={setScheme} />
                  </SettingsRow>
                </SettingsCard>
                <div className="notos-settings-theme-grid" role="group" aria-label="主题">
                  {THEMES.map((item) => {
                    const active = item.id === theme;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={'notos-settings-theme-card' + (active ? ' is-active' : '')}
                        aria-pressed={active}
                        onClick={() => setTheme(item.id)}
                      >
                        <span className="notos-settings-theme-preview" data-notos-theme={item.id} aria-hidden="true">
                          <span className="notos-settings-theme-side">
                            <i />
                            <i />
                            <i />
                            <i />
                          </span>
                          <span className="notos-settings-theme-pane">
                            <i className="is-title" />
                            <i className="is-line" />
                            <i className="is-short" />
                            <i className="is-dot" />
                          </span>
                        </span>
                        <span className="notos-settings-theme-meta">
                          <span className="notos-settings-theme-name">{item.zh}</span>
                          <span className="notos-settings-theme-scheme">{item.dark ? '深色' : '浅色'}</span>
                          {active ? <Check size={13} className="notos-settings-theme-check" aria-hidden="true" /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </SettingsGroup>

            <SettingsGroup title="窗口材质" desc="Windows 11 原生窗口背景效果，切换即时生效">
              <div className="notos-settings-material-grid" role="radiogroup" aria-label="窗口材质">
                {MATERIAL_CARDS.map((card) => {
                  const active = settings.windowEffect === card.id;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={'notos-settings-material-card' + (active ? ' is-active' : '')}
                      onClick={() => void changeEffect(card.id)}
                    >
                      <span className="notos-settings-material-head">
                        <span className="notos-settings-material-name">{card.label}</span>
                        <span className="notos-settings-radio" aria-hidden="true" />
                      </span>
                      <span className="notos-settings-material-desc">{card.desc}</span>
                    </button>
                  );
                })}
              </div>
            </SettingsGroup>

            <SettingsGroup title="侧栏" desc="折叠侧栏时的临时展开行为">
              <SettingsCard>
                <SettingsToggleRow
                  title="侧栏悬浮临时展开"
                  desc="折叠侧栏时，鼠标移至窗口左缘或侧栏按钮临时滑出"
                  checked={settings.sidebarHoverPeek}
                  onChange={(checked) => {
                    settings.set('sidebarHoverPeek', checked);
                    if (!checked) closeSidebarPeekImmediate();
                  }}
                />
              </SettingsCard>
            </SettingsGroup>

            <AppearanceExtras />
          </>
        );

      case 'editor':
        return (
          <>
            <SettingsGroup title="保存与写作" desc="写作辅助与自动落盘行为">
              <SettingsCard>
                <SettingsToggleRow
                  title="自动保存"
                  desc="停止输入约 1 秒后自动写入磁盘；未命名文档与存在冲突的文档仍需手动保存"
                  checked={settings.autoSave}
                  onChange={(checked) => settings.set('autoSave', checked)}
                />
                <SettingsToggleRow
                  title="专注模式"
                  desc="编辑时只突出光标所在的段落 / 块，其余内容淡化显示"
                  checked={settings.focusMode}
                  onChange={(checked) => settings.set('focusMode', checked)}
                />
                <SettingsToggleRow
                  title="打字机模式"
                  desc="输入或移动光标时，让光标所在行保持在编辑区垂直居中"
                  checked={settings.typewriterMode}
                  onChange={(checked) => settings.set('typewriterMode', checked)}
                />
              </SettingsCard>
            </SettingsGroup>

            <SettingsGroup title="启动" desc="打开应用时的会话恢复行为">
              <SettingsCard>
                <SettingsToggleRow
                  title="恢复上次会话"
                  desc="启动时重新打开上次的文件夹、标签页、分屏与各标签的视图模式；通过文件关联或命令行打开文件时不恢复"
                  checked={settings.restoreSession}
                  onChange={(checked) => settings.set('restoreSession', checked)}
                />
              </SettingsCard>
            </SettingsGroup>

            <SettingsGroup title="本地历史快照" desc="全目录通用，保存时自动记录去重快照并按策略裁剪">
              <SettingsCard>
                <SettingsToggleRow
                  title="启用本地历史快照"
                  desc="每次保存产生内容变化时备份一份快照，可在标签或文件树右键恢复"
                  checked={settings.historyEnabled}
                  onChange={(checked) => settings.set('historyEnabled', checked)}
                />
                <SettingsRow title="单个文档最大保留份数" desc={`${settings.historyMaxSnapshots} 份`}>
                  <RangeSlider
                    ariaLabel="单个文档最大保留份数"
                    min={5}
                    max={200}
                    step={5}
                    value={settings.historyMaxSnapshots}
                    onChange={(next) => settings.set('historyMaxSnapshots', next)}
                  />
                </SettingsRow>
                <SettingsRow title="最长保留天数" desc={`${settings.historyMaxDays} 天`}>
                  <RangeSlider
                    ariaLabel="最长保留天数"
                    min={1}
                    max={365}
                    step={1}
                    value={settings.historyMaxDays}
                    onChange={(next) => settings.set('historyMaxDays', next)}
                  />
                </SettingsRow>
              </SettingsCard>
            </SettingsGroup>
          </>
        );

      case 'reading':
        return (
          <SettingsGroup title="版心与排版" desc="阅读视图下的排版参数，调整即时生效">
            <SettingsCard>
              <SettingsRow title="版心宽度" desc="正文区域的最大宽度">
                <Segmented
                  ariaLabel="版心宽度"
                  value={settings.readerWidth}
                  options={WIDTH_OPTIONS}
                  onChange={(next) => settings.set('readerWidth', next)}
                />
              </SettingsRow>
              <SettingsRow title="字号" desc={settings.readerFontSize + ' px'}>
                <RangeSlider
                  ariaLabel="字号"
                  min={14}
                  max={24}
                  step={1}
                  value={settings.readerFontSize}
                  onChange={(next) => settings.set('readerFontSize', next)}
                />
              </SettingsRow>
              <SettingsRow title="行距" desc={settings.readerLineHeight.toFixed(2)}>
                <RangeSlider
                  ariaLabel="行距"
                  min={1.4}
                  max={2.2}
                  step={0.05}
                  value={settings.readerLineHeight}
                  onChange={(next) => settings.set('readerLineHeight', next)}
                />
              </SettingsRow>
              <SettingsToggleRow
                title="衬线字体"
                desc="阅读时使用衬线字体排版正文"
                checked={settings.readerSerif}
                onChange={(checked) => settings.set('readerSerif', checked)}
              />
              <SettingsToggleRow
                title="标题自动编号"
                desc="仅在视图与导出 HTML 中显示章节层级编号（如 1.1、1.2），不改动 Markdown 源码"
                checked={settings.headingAutoNumber}
                onChange={(checked) => settings.set('headingAutoNumber', checked)}
              />
            </SettingsCard>
          </SettingsGroup>
        );

      case 'ai':
        return <AiSettingsSection />;

      case 'export':
        return (
          <>
            <SettingsGroup title="图片" desc="插入图片时的保存位置与命名">
              <SettingsCard>
                <SettingsRow
                  stack
                  title="图片保存路径模板"
                  desc="可用占位符：{doc_slug}、{timestamp}、{ext}"
                >
                  <input
                    className="notos-input"
                    aria-label="图片保存路径模板"
                    value={settings.imageTemplate}
                    onChange={(event) => settings.set('imageTemplate', event.target.value)}
                  />
                </SettingsRow>
              </SettingsCard>
            </SettingsGroup>

            <SettingsGroup title="HTML 导出" desc="导出为 HTML 时的资源处理方式">
              <SettingsCard>
                <SettingsToggleRow
                  title="导出 HTML 内嵌图片"
                  desc="关闭时导出为相对路径"
                  checked={settings.exportEmbedImages}
                  onChange={(checked) => settings.set('exportEmbedImages', checked)}
                />
              </SettingsCard>
            </SettingsGroup>

            <ImageHostSettingsSection />
          </>
        );

      case 'index':
        return (
          <SettingsGroup title="本地索引" desc="打开文件夹后可在后台维护全文检索、链接与反链、关系图谱与快速跳转">
            {!root ? (
              <SettingsCard>
                <div className="notos-settings-empty">
                  打开文件夹后可使用本地索引：全文检索、链接与反链、关系图谱、快速跳转与 [[ 自动补全。
                </div>
              </SettingsCard>
            ) : (
              <SettingsCard>
                <SettingsRow title="索引位置" desc="由后端维护，可在文件大幅变动后重建">
                  <code className="notos-settings-value">{status?.location || '—'}</code>
                </SettingsRow>
                <SettingsRow title="索引内容">
                  <span className="notos-settings-value">
                    {status?.files ?? 0} 个文件 · {status?.links ?? 0} 条链接 · {status?.tags ?? 0} 个标签
                  </span>
                </SettingsRow>
                <SettingsRow title="最后更新">
                  <span className="notos-settings-value">{formatTimestamp(status?.last_updated ?? null)}</span>
                </SettingsRow>
                {progress ? (
                  <SettingsRow title="正在进行" desc={`${progress.done} / ${progress.total || '?'}`}>
                    <div className="notos-index-bar" aria-hidden="true">
                      <span
                        style={{
                          width:
                            (progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0) + '%',
                        }}
                      />
                    </div>
                  </SettingsRow>
                ) : null}
                {status?.error || statusError ? (
                  <div className="notos-settings-row">
                    <p className="notos-settings-error">索引不可用：{status?.error || statusError}</p>
                  </div>
                ) : null}
                <SettingsRow title="重建索引" desc="重新扫描整个工作区">
                  <Button onClick={() => void rebuildIndex()} disabled={rebuilding}>
                    <RefreshCw size={13} />
                    {rebuilding ? '重建中…' : '重建索引'}
                  </Button>
                </SettingsRow>
              </SettingsCard>
            )}
          </SettingsGroup>
        );
    }
  };

  return (
    <div className="notos-settings-page">
      {narrow ? null : (
        <aside className="notos-settings-nav" aria-label="设置导航">
          <div className="notos-settings-back-row">
            <button
              type="button"
              className="notos-settings-back-link"
              onClick={() => close(false)}
            >
              <ArrowLeft size={14} />
              <span>返回文档</span>
            </button>
          </div>
          <nav className="notos-settings-nav-list">
            {SECTION_GROUPS.map((group) => (
              <div key={group.title} className="notos-settings-nav-group-wrap">
                <div className="notos-settings-nav-group">{group.title}</div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === section;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={'notos-settings-nav-item' + (active ? ' is-active' : '')}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => selectSection(item.id)}
                    >
                      <Icon size={15} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="notos-settings-nav-foot">
            <span>Notos 0.1.0</span>
          </div>
        </aside>
      )}

      <div className="notos-settings-main">
        {narrow ? (
          <div className="notos-settings-navbar">
            <IconButton label="返回文档" onClick={() => close(false)}>
              <ArrowLeft size={15} />
            </IconButton>
            <div className="notos-settings-tabs" role="tablist" aria-label="设置分区">
              {SECTIONS.map((item) => {
                const active = item.id === section;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={'notos-settings-tab' + (active ? ' is-active' : '')}
                    onClick={() => selectSection(item.id)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <header className="notos-settings-topbar">{heading}</header>
        )}

        <div className="notos-settings-scroll" ref={scrollRef}>
          <div className="notos-settings-content">
            {narrow ? <p className="notos-settings-subtitle is-inline">{current.subtitle}</p> : null}
            {renderSection()}
          </div>
        </div>
      </div>
    </div>
  );
}
