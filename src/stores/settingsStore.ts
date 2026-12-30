import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { WindowEffect } from '../types/ipc';
import { CLI_ORDER, isCliKind, type CliKind } from '../types/ai';
import { basename, normalizePath, samePath } from '../utils/path';

export type ReaderWidth = 'narrow' | 'medium' | 'wide';

/** 侧栏页签。v0.2 起增加「搜索」与「链接」。 */
export type SidebarTab = 'files' | 'outline' | 'search' | 'links';

/** 最近打开的工作区或文档条目。 */
export interface RecentEntry {
  path: string;
  name: string;
  openedAt: number;
}

/** 轻量直连预设。 */
export type AiDirectPreset = 'ollama' | 'deepseek' | 'openai' | 'custom';

/** 行内改写 / 斜杠 /ai 默认路由策略。 */
export type AiInlineBackend = 'cli' | 'direct-first';

/** 图片上传后端类型。 */
export type ImageUploaderKind = 'local' | 'picgo' | 's3';

/** 当前主题的可视化配色微调（仅允许 #RGB / #RRGGBB）。 */
export type ThemeTweakKey = 'accent' | 'canvas' | 'surface' | 'text';
export type ThemeTweaks = Partial<Record<ThemeTweakKey, string>>;

const SIDEBAR_TABS: readonly SidebarTab[] = ['files', 'outline', 'search', 'links'];
const AI_DIRECT_PRESETS: readonly AiDirectPreset[] = ['ollama', 'deepseek', 'openai', 'custom'];
const IMAGE_UPLOADERS: readonly ImageUploaderKind[] = ['local', 'picgo', 's3'];
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const THEME_TWEAK_KEYS: readonly ThemeTweakKey[] = ['accent', 'canvas', 'surface', 'text'];

export const MAX_RECENT_WORKSPACES = 10;
export const MAX_RECENT_FILES = 20;
export const MAX_PINNED_FILES = 30;

interface SettingsState {
  sidebarVisible: boolean;
  sidebarHoverPeek: boolean;
  sidebarTab: SidebarTab;
  windowEffect: WindowEffect;
  readerWidth: ReaderWidth;
  readerFontSize: number;
  readerLineHeight: number;
  readerSerif: boolean;
  imageTemplate: string;
  exportEmbedImages: boolean;
  /** 停止输入后自动写盘（仅对已有磁盘路径的文档生效）。 */
  autoSave: boolean;
  /** 启动时恢复上次的文件夹、标签页、分屏与视图模式。 */
  restoreSession: boolean;
  /** 专注模式：编辑时突出当前块，其余块淡化。 */
  focusMode: boolean;
  /** 打字机模式：输入 / 移动光标时保持光标行垂直居中。 */
  typewriterMode: boolean;
  /** 公式编辑面板的快捷输入（LaTeX 符号面板）是否折叠。 */
  mathSymbolsCollapsed: boolean;

  /* ---------- AI 助手偏好（v9） ---------- */
  /** 默认 Agent；null 表示自动（优先 OpenCode，否则首个已安装的 CLI）。 */
  aiCli: CliKind | null;
  /** 各 CLI 上次选择的权限模式 id；缺省按 CLI 默认可写模式。 */
  aiPermission: Partial<Record<CliKind, string>>;
  /** 各 CLI 上次选择的模型 id；缺省用 CLI 默认模型。 */
  aiModel: Partial<Record<CliKind, string>>;
  /** 各 CLI 上次选择的推理强度；缺省用模型默认值。 */
  aiEffort: Partial<Record<CliKind, string>>;
  /** 随消息附带当前文档内容。 */
  aiIncludeDoc: boolean;
  /** 随消息附带编辑器里的选中内容。 */
  aiIncludeSelection: boolean;
  /** 上次激活的对话线程 id（用于重启后恢复）。 */
  aiLastThreadId: string | null;

  /* ---------- Phase A 偏好（v11） ---------- */
  /** 最近打开的工作区目录列表（按时间倒序）。 */
  recentWorkspaces: RecentEntry[];
  /** 最近打开的文档列表（按时间倒序）。 */
  recentFiles: RecentEntry[];
  /** 置顶收藏的文档路径列表。 */
  pinnedFiles: string[];
  /** 视图层标题自动编号（纯 CSS Counters，不改动 Markdown 源码）。 */
  headingAutoNumber: boolean;
  /** 是否启用轻量直连（BYOK / Ollama）。 */
  aiDirectEnabled: boolean;
  /** 直连预设。 */
  aiDirectPreset: AiDirectPreset;
  /** OpenAI 兼容接口 Base URL。 */
  aiDirectBaseUrl: string;
  /** 直连模型名。 */
  aiDirectModel: string;
  /** 行内改写与 /ai 的默认后端策略。 */
  aiInlineBackend: AiInlineBackend;

  /* ---------- Phase B 偏好（v12） ---------- */
  /** 图片上传方式：仅本地 / PicGo / S3 & Cloudflare R2（密钥由 Rust keyring 管理）。 */
  imageUploader: ImageUploaderKind;
  picgoEndpoint: string;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathPrefix: string;
  s3PublicBaseUrl: string;
  s3ForcePathStyle: boolean;
  /** 本机自定义字体家族（空串表示使用默认字体栈）。 */
  fontSans: string;
  fontSerif: string;
  fontMono: string;
  /** 当前主题的可视化配色微调覆盖。 */
  themeTweaks: ThemeTweaks;

  /* ---------- Phase C 偏好（v13） ---------- */
  /** 保存时是否记录本地历史快照（全目录通用）。 */
  historyEnabled: boolean;
  /** 单个文档最多保留的历史快照数量（5..200）。 */
  historyMaxSnapshots: number;
  /** 历史快照最长保留天数（1..365）。 */
  historyMaxDays: number;

  set<K extends keyof SettingsState>(key: K, value: SettingsState[K]): void;
  recordRecentWorkspace(path: string): void;
  removeRecentWorkspace(path: string): void;
  recordRecentFile(path: string): void;
  removeRecentFile(path: string): void;
  clearRecents(): void;
  togglePinFile(path: string): void;
}

function sanitizeRecentEntries(value: unknown, limit: number): RecentEntry[] {
  if (!Array.isArray(value)) return [];
  const out: RecentEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<RecentEntry>;
    if (typeof raw.path !== 'string' || raw.path.trim() === '') continue;
    const normalized = normalizePath(raw.path);
    if (out.some((entry) => samePath(entry.path, normalized))) continue;
    const name =
      typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : basename(normalized);
    const openedAt = typeof raw.openedAt === 'number' && Number.isFinite(raw.openedAt) ? raw.openedAt : 0;
    out.push({ path: normalized, name, openedAt });
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizePinnedFiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') continue;
    const normalized = normalizePath(item);
    if (out.some((p) => samePath(p, normalized))) continue;
    out.push(normalized);
    if (out.length >= MAX_PINNED_FILES) break;
  }
  return out;
}

function upsertRecent(list: RecentEntry[], rawPath: string, limit: number): RecentEntry[] {
  const path = normalizePath(rawPath);
  if (!path) return list;
  const entry: RecentEntry = { path, name: basename(path), openedAt: Date.now() };
  return [entry, ...list.filter((item) => !samePath(item.path, path))].slice(0, limit);
}

function sanitizeThemeTweaks(value: unknown): ThemeTweaks {
  const out: ThemeTweaks = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const raw = value as Record<string, unknown>;
  for (const key of THEME_TWEAK_KEYS) {
    const v = raw[key];
    if (typeof v === 'string' && HEX_COLOR_RE.test(v.trim())) {
      out[key] = v.trim().toLowerCase();
    }
  }
  return out;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * 持久化数据迁移。
 * - v1 -> v2：把布尔型的 mica 迁移成 windowEffect；
 * - v2 -> v3：sidebarTab 增加 search / links，非法值回退 files；
 * - v3 -> v4：增加 sidebarHoverPeek（默认 true）；
 * - v4 -> v5：增加 autoSave（默认 true）；
 * - v5 -> v6：增加 restoreSession（默认 true）；
 * - v6 -> v7：增加 focusMode / typewriterMode（默认 false）；
 * - v7 -> v8：增加 mathSymbolsCollapsed（默认 false，即公式快捷输入默认展开）；
 * - v8 -> v9：增加 AI 助手偏好（面板默认关闭、默认 Agent 自动、权限/模型/推理强度按 CLI 记忆、默认附带文档与选区）；
 * - v9 -> v10：AI 面板改为窗格树里的分屏窗格（随会话布局保存），移除旧的 aiPanelOpen 偏好；
 * - v10 -> v11：增加最近工作区/文档、收藏置顶、标题自动编号与可选 AI 直连配置（API Key 由 Rust keyring 保存）；
 * - v11 -> v12：增加图床配置（密钥由 Rust keyring 保存）、自定义字体与主题配色微调；
 * - v12 -> v13：增加本地历史快照开关与保留策略（historyEnabled / historyMaxSnapshots / historyMaxDays）。
 */
export function migrateSettings(persisted: unknown): SettingsState {
  const old = (persisted ?? {}) as Partial<SettingsState> & { mica?: boolean; aiPanelOpen?: unknown };
  const windowEffect: WindowEffect =
    old.windowEffect === 'mica' || old.windowEffect === 'acrylic' || old.windowEffect === 'none'
      ? old.windowEffect
      : old.mica === false
        ? 'none'
        : 'acrylic';
  const sidebarTab: SidebarTab = SIDEBAR_TABS.includes(old.sidebarTab as SidebarTab)
    ? (old.sidebarTab as SidebarTab)
    : 'files';
  const sidebarHoverPeek = typeof old.sidebarHoverPeek === 'boolean' ? old.sidebarHoverPeek : true;
  const autoSave = typeof old.autoSave === 'boolean' ? old.autoSave : true;
  const restoreSession = typeof old.restoreSession === 'boolean' ? old.restoreSession : true;
  const focusMode = typeof old.focusMode === 'boolean' ? old.focusMode : false;
  const typewriterMode = typeof old.typewriterMode === 'boolean' ? old.typewriterMode : false;
  const mathSymbolsCollapsed =
    typeof old.mathSymbolsCollapsed === 'boolean' ? old.mathSymbolsCollapsed : false;
  const aiCli = isCliKind(old.aiCli) ? old.aiCli : null;
  const aiPermission = sanitizeCliStringMap(old.aiPermission);
  const aiModel = sanitizeCliStringMap(old.aiModel);
  const aiEffort = sanitizeCliStringMap(old.aiEffort);
  const aiIncludeDoc = typeof old.aiIncludeDoc === 'boolean' ? old.aiIncludeDoc : true;
  const aiIncludeSelection =
    typeof old.aiIncludeSelection === 'boolean' ? old.aiIncludeSelection : true;
  const aiLastThreadId =
    typeof old.aiLastThreadId === 'string' && old.aiLastThreadId.trim() !== ''
      ? old.aiLastThreadId
      : null;
  const recentWorkspaces = sanitizeRecentEntries(old.recentWorkspaces, MAX_RECENT_WORKSPACES);
  const recentFiles = sanitizeRecentEntries(old.recentFiles, MAX_RECENT_FILES);
  const pinnedFiles = sanitizePinnedFiles(old.pinnedFiles);
  const headingAutoNumber =
    typeof old.headingAutoNumber === 'boolean' ? old.headingAutoNumber : false;
  const aiDirectEnabled = typeof old.aiDirectEnabled === 'boolean' ? old.aiDirectEnabled : false;
  const aiDirectPreset: AiDirectPreset = AI_DIRECT_PRESETS.includes(old.aiDirectPreset as AiDirectPreset)
    ? (old.aiDirectPreset as AiDirectPreset)
    : 'ollama';
  const aiDirectBaseUrl =
    typeof old.aiDirectBaseUrl === 'string' && old.aiDirectBaseUrl.trim() !== ''
      ? old.aiDirectBaseUrl.trim()
      : 'http://localhost:11434/v1';
  const aiDirectModel = typeof old.aiDirectModel === 'string' ? old.aiDirectModel.trim() : '';
  const aiInlineBackend: AiInlineBackend =
    old.aiInlineBackend === 'direct-first' ? 'direct-first' : 'cli';
  const imageUploader: ImageUploaderKind = IMAGE_UPLOADERS.includes(old.imageUploader as ImageUploaderKind)
    ? (old.imageUploader as ImageUploaderKind)
    : 'local';
  const picgoEndpoint =
    typeof old.picgoEndpoint === 'string' && old.picgoEndpoint.trim() !== ''
      ? old.picgoEndpoint.trim()
      : 'http://127.0.0.1:36677/upload';
  const s3Endpoint = typeof old.s3Endpoint === 'string' ? old.s3Endpoint.trim() : '';
  const s3Region =
    typeof old.s3Region === 'string' && old.s3Region.trim() !== '' ? old.s3Region.trim() : 'auto';
  const s3Bucket = typeof old.s3Bucket === 'string' ? old.s3Bucket.trim() : '';
  const s3PathPrefix =
    typeof old.s3PathPrefix === 'string' ? old.s3PathPrefix.trim() : 'notos/';
  const s3PublicBaseUrl =
    typeof old.s3PublicBaseUrl === 'string' ? old.s3PublicBaseUrl.trim() : '';
  const s3ForcePathStyle =
    typeof old.s3ForcePathStyle === 'boolean' ? old.s3ForcePathStyle : true;
  const fontSans = typeof old.fontSans === 'string' ? old.fontSans.trim() : '';
  const fontSerif = typeof old.fontSerif === 'string' ? old.fontSerif.trim() : '';
  const fontMono = typeof old.fontMono === 'string' ? old.fontMono.trim() : '';
  const themeTweaks = sanitizeThemeTweaks(old.themeTweaks);
  const historyEnabled = typeof old.historyEnabled === 'boolean' ? old.historyEnabled : true;
  const historyMaxSnapshots = clampInt(old.historyMaxSnapshots, 50, 5, 200);
  const historyMaxDays = clampInt(old.historyMaxDays, 30, 1, 365);
  // AI 面板开关改由窗格树承载，丢弃旧版本残留的 aiPanelOpen 字段
  delete old.aiPanelOpen;
  return {
    ...old,
    windowEffect,
    sidebarTab,
    sidebarHoverPeek,
    autoSave,
    restoreSession,
    focusMode,
    typewriterMode,
    mathSymbolsCollapsed,
    aiCli,
    aiPermission,
    aiModel,
    aiEffort,
    aiIncludeDoc,
    aiIncludeSelection,
    aiLastThreadId,
    recentWorkspaces,
    recentFiles,
    pinnedFiles,
    headingAutoNumber,
    aiDirectEnabled,
    aiDirectPreset,
    aiDirectBaseUrl,
    aiDirectModel,
    aiInlineBackend,
    imageUploader,
    picgoEndpoint,
    s3Endpoint,
    s3Region,
    s3Bucket,
    s3PathPrefix,
    s3PublicBaseUrl,
    s3ForcePathStyle,
    fontSans,
    fontSerif,
    fontMono,
    themeTweaks,
    historyEnabled,
    historyMaxSnapshots,
    historyMaxDays,
  } as SettingsState;
}

/** 清洗按 CLI 存储的字符串映射：丢弃非法键与空值，避免损坏的持久化数据影响渲染。 */
function sanitizeCliStringMap(value: unknown): Partial<Record<CliKind, string>> {
  const out: Partial<Record<CliKind, string>> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const raw = value as Record<string, unknown>;
  for (const cli of CLI_ORDER) {
    const v = raw[cli];
    if (typeof v === 'string' && v.trim() !== '') out[cli] = v.trim();
  }
  return out;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      sidebarVisible: true,
      sidebarHoverPeek: true,
      sidebarTab: 'files',
      windowEffect: 'acrylic',
      readerWidth: 'medium',
      readerFontSize: 17,
      readerLineHeight: 1.75,
      readerSerif: false,
      imageTemplate: './assets/{doc_slug}-{timestamp}.{ext}',
      exportEmbedImages: true,
      autoSave: true,
      restoreSession: true,
      focusMode: false,
      typewriterMode: false,
      mathSymbolsCollapsed: false,
      aiCli: null,
      aiPermission: {},
      aiModel: {},
      aiEffort: {},
      aiIncludeDoc: true,
      aiIncludeSelection: true,
      aiLastThreadId: null,
      recentWorkspaces: [],
      recentFiles: [],
      pinnedFiles: [],
      headingAutoNumber: false,
      aiDirectEnabled: false,
      aiDirectPreset: 'ollama',
      aiDirectBaseUrl: 'http://localhost:11434/v1',
      aiDirectModel: '',
      aiInlineBackend: 'cli',
      imageUploader: 'local',
      picgoEndpoint: 'http://127.0.0.1:36677/upload',
      s3Endpoint: '',
      s3Region: 'auto',
      s3Bucket: '',
      s3PathPrefix: 'notos/',
      s3PublicBaseUrl: '',
      s3ForcePathStyle: true,
      fontSans: '',
      fontSerif: '',
      fontMono: '',
      themeTweaks: {},
      historyEnabled: true,
      historyMaxSnapshots: 50,
      historyMaxDays: 30,
      set(key, value) {
        set({ [key]: value } as Partial<SettingsState>);
      },
      recordRecentWorkspace(path) {
        set((s) => ({
          recentWorkspaces: upsertRecent(s.recentWorkspaces, path, MAX_RECENT_WORKSPACES),
        }));
      },
      removeRecentWorkspace(path) {
        set((s) => ({
          recentWorkspaces: s.recentWorkspaces.filter((item) => !samePath(item.path, path)),
        }));
      },
      recordRecentFile(path) {
        set((s) => ({
          recentFiles: upsertRecent(s.recentFiles, path, MAX_RECENT_FILES),
        }));
      },
      removeRecentFile(path) {
        set((s) => ({
          recentFiles: s.recentFiles.filter((item) => !samePath(item.path, path)),
        }));
      },
      clearRecents() {
        set({ recentWorkspaces: [], recentFiles: [] });
      },
      togglePinFile(path) {
        const normalized = normalizePath(path);
        if (!normalized) return;
        set((s) => {
          const exists = s.pinnedFiles.some((p) => samePath(p, normalized));
          if (exists) {
            return { pinnedFiles: s.pinnedFiles.filter((p) => !samePath(p, normalized)) };
          }
          return { pinnedFiles: [normalized, ...s.pinnedFiles].slice(0, MAX_PINNED_FILES) };
        });
      },
    }),
    {
      name: 'notos.settings',
      version: 13,
      migrate: (persisted: unknown) => migrateSettings(persisted),
    },
  ),
);
