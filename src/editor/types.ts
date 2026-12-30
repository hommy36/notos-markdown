/** wikilink 自动补全候选项。 */
export interface WikilinkCandidate {
  /** 写入文档的目标（文件名去扩展名，重名时带相对路径）。 */
  target: string;
  /** 展示标题（通常为文档标题或文件名）。 */
  label: string;
  /** 相对路径（次要提示）。 */
  relPath?: string;
}

/**
 * 编辑器核心与外壳之间的唯一耦合面。
 * 外壳（services / stores / components）实现这些回调，编辑器核心不直接依赖任何 store 或 IPC。
 */
export interface EditorContext {
  /** 当前文档磁盘路径；未命名文档返回 null。 */
  getDocPath: () => string | null;
  /** 把 Markdown 里的图片 src（相对路径 / 绝对路径 / http(s) / data:）解析为可直接用于 <img> 的 URL。 */
  resolveAssetUrl: (src: string) => Promise<string>;
  /** 用户点击链接 / wikilink / 标签时调用。wikilink 传 wikilink:<target>，标签传 tag:<name>。 */
  onOpenLink: (href: string) => void;
  /** 当前是否处于阅读模式。 */
  isReader: () => boolean;
  /** 当前配色方案，用于 Mermaid / Shiki 主题。 */
  colorScheme: () => 'light' | 'dark';
  /** 订阅配色方案变化（外壳在主题切换时调用回调）；返回取消订阅函数。 */
  subscribeTheme: (listener: () => void) => () => void;
  /** 轻量提示（如「已复制」）。 */
  notify: (message: string) => void;
  /** 阅读模式下用户点击图片时调用（外壳打开灯箱）；编辑模式可不实现。 */
  onImageActivate?: (src: string, alt: string) => void;
  /** 阅读模式下用户点击 Mermaid 图表的「放大」时调用，传入已渲染的 SVG 字符串。 */
  onMermaidActivate?: (svg: string) => void;
  /**
   * wikilink 自动补全：输入 [[ 之后按查询串返回候选目标（按相关度降序）。
   * 未提供（例如单文件模式）时不触发补全；编辑器核心不依赖任何 store。
   */
  suggestWikilinks?: (query: string) => (string | WikilinkCandidate)[];
  /** 读取公式快捷符号面板是否折叠。 */
  mathSymbolsCollapsed?: () => boolean;
  /** 设置公式快捷符号面板是否折叠。 */
  setMathSymbolsCollapsed?: (collapsed: boolean) => void;
  /** 订阅公式快捷符号面板折叠状态变化。 */
  subscribeMathSymbols?: (listener: () => void) => () => void;
}

/**
 * 约定：
 * 1. 所有自研 NodeView 的根 DOM 必须带 data-notos-node="<type>"；
 * 2. 异步渲染（KaTeX / Mermaid / Shiki / 图片解析）未完成时必须带 data-notos-pending="1"，完成后移除；
 *    导出服务据此等待渲染完成；
 * 3. NodeView 不得在模块顶层同步 import mermaid / shiki / katex 的重运行时（用动态 import 按需加载）。
 */

/** 顶层块上承载脏块追踪 id 的属性名（序列化时不得输出）。 */
export { BLOCK_KEY_ATTR } from './constants';

/** 实现见 src/editor/schema/extensions.ts。 */
export { buildExtensions, createSchema } from './schema/extensions';
