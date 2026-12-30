# Notos 架构与产品设计文档

> **定位**：基于 Tauri 2.0 + React 19 + TipTap/ProseMirror + CodeMirror 6 构建的现代 Markdown 编辑与阅读器，旨在成为 **Typora 的全面上位替代**——兼顾原生级轻量性能、极简沉静的块级所见即所得体验、沉浸式阅读模式、本地知识库（PKM）、AI 原生写作协作以及学术级排版导出。

---

## 1. 核心设计原则

1. **纯 `.md` 为唯一真相源（Local-First & Git-Friendly）**
   - 所有文档内容以标准 CommonMark / GFM `.md` 文件保存在用户本地磁盘，不绑定专有数据库或私有文件格式。
   - 知识库索引（全文搜索、双向链接、标签）存储在系统应用数据目录的 SQLite 数据库中，**不在用户仓库内生成污染 Git 的隐藏目录**，且索引可随时从 `.md` 文件完整重建。
2. **零门槛双模工作区（Zero-Friction File + Smart Workspace）**
   - **单文件秒开**：双击任意 `.md` 文件即可像 Typora 一样直接编辑/阅读，无需强制创建 Vault。
   - **智能文件夹工作区**：打开目录时自动启用文件树、全局快捷键打开、大纲导航与后台异步索引，无缝升级为本地知识库。
3. **克制的现代美学（Calm Canvas + Micro-Interactions）**
   - 默认画布保持 Typora 般的纯净沉浸感；仅在鼠标悬浮或文本选中时轻盈浮现块拖拽柄、`/` 斜杠菜单与划词气泡工具栏。
   - 明确区分**编辑态**与**纯阅读态**，让长文阅读拥有独立、精致的排版与导航体验。
4. **分阶段演进、底层一次到位**
   - v0.1 聚焦核心编辑/阅读闭环，但会话状态、Markdown 双向解析器、Rust IPC 边界与文件监听器均按多标签、PKM、AI 与 Typst 扩展预留好接口，避免后续推翻重做。

---

## 2. 技术栈选型

| 层次 | 选型 | 职责与选型理由 |
| :--- | :--- | :--- |
| **桌面壳与后端** | **Tauri 2.0 (Rust)** | 轻量安装包与快速启动；提供原生窗口控制、Mica/毛玻璃、文件系统监听、SQLite 索引、凭据存储与安全沙箱 |
| **前端框架** | **React 19 + TypeScript + Vite** | 组件生态成熟，适合复杂自定义节点视图（图表、公式、代码块、AI 行内 Diff）与现代 UI 微交互 |
| **状态管理** | **Zustand** | 轻量管理多标签页、分屏树、工作区文件树、主题与阅读模式配置，避免全局重渲染 |
| **富文本引擎** | **TipTap 2 / ProseMirror** | 严格 Schema 驱动的块级所见即所得引擎，支持自定义 NodeView、输入规则（InputRules）与扩展序列化 |
| **源码/代码编辑** | **CodeMirror 6** | 承载一键切换的“纯源码模式”，以及文档内部分复杂代码块的高亮与编辑 |
| **技术内容渲染** | **KaTeX + Mermaid + Shiki** | 行内/块级 LaTeX 数学公式、Mermaid 流程图/时序图/甘特图、VS Code 级代码语法高亮 |
| **样式与图标** | **Tailwind CSS v4 + CSS Variables + Lucide** | 主题变量解耦与现代高颜值 UI 构建 |
| **后端存储/搜索** | **SQLite (`rusqlite` + FTS5)**（v0.2 启用） | 毫秒级全文检索、双向链接图谱与标签聚合（存放在 `app_local_data_dir`） |
| **导出引擎** | **WebView Print CSS（v0.1）+ Typst / Pandoc（v0.4）** | v0.1 支持高保真 HTML 与所见即所得 PDF；v0.4 接入纯 Rust Typst 实现学术级排版导出 |

---

## 3. 仓库目录规划

```text
Notos_markdown/
├── docs/
│   └── ARCHITECTURE.md          # 本文档
├── logo/                        # 品牌与图标资源（已存在）
│   ├── notos-logo.svg
│   ├── notos-logo-dark.svg
│   ├── notos-logo-preview-white.png
│   └── notos-logo-preview-dark.png
├── src/                         # 前端 React 应用
│   ├── app/                     # App 入口、全局快捷键、窗口初始化
│   ├── components/
│   │   ├── titlebar/            # 无边框一体化标题栏与窗口控制
│   │   ├── workspace/           # 多标签栏、分屏容器、EmptyState
│   │   ├── sidebar/             # 折叠侧边栏（文件树、大纲 TOC、v0.2 搜索/反链）
│   │   ├── editor/              # TipTap 编辑器、BubbleMenu、SlashMenu、块拖拽柄
│   │   ├── source/              # CodeMirror 6 源码模式视图
│   │   ├── reader/              # 沉浸式纯阅读模式、浮动目录、进度条、图片灯箱
│   │   └── common/              # 通用 UI 基础组件（Modal、Toast、ContextMenu、Popover）
│   ├── editor/                  # ProseMirror / TipTap 核心扩展层（无 UI 耦合）
│   │   ├── schema/              # 自定义节点（Callout、Math、Mermaid、Image、Wikilink）
│   │   ├── markdown/            # AST <-> Markdown 双向解析与增量序列化器
│   │   └── input-rules/         # 类 Typora 触发符（#、>、- [ ]、```、$$ 等）
│   ├── stores/                  # Zustand 状态切片（tabsStore、workspaceStore、themeStore、settingsStore）
│   ├── services/                # Tauri IPC 封装、文件保存调度、图片粘贴处理
│   └── styles/                  # 基础排版 CSS、内置主题变量、@media print 样式
└── src-tauri/                   # Rust 后端
    ├── capabilities/            # Tauri v2 最小权限声明
    ├── icons/                   # 由 logo/ 生成的各平台应用图标
    └── src/
        ├── main.rs / lib.rs     # Tauri Builder、插件注册、单实例与文件关联打开
        ├── commands/            # 对前端暴露的 IPC Commands（fs、workspace、asset、window、export）
        ├── fs_watcher/          # 基于 notify 的去抖文件监听与外部变更检测
        ├── assets/              # 本地图片落盘、路径安全校验与后续图床抽象
        ├── index/               # [v0.2 预留] SQLite FTS5 索引与双链解析
        ├── ai/                  # [v0.3 预留] BYOK/Ollama 流式代理与系统凭据读取
        └── export/              # [v0.4 预留] Typst 编译与 Pandoc 桥接
```

---

## 4. 文档数据模型与 Markdown 持久化规范

### 4.1 语法兼容与扩展规范
Notos 的解析与序列化目标为 **CommonMark + GFM** 为基础，原生支持以下高频扩展语法：
- **表格（GFM Tables）**：支持对齐、行列拖拽增删、Tab/Enter 单元格快速跳转。
- **任务列表（Task Lists）**：`- [ ]` / `- [x]`，阅读模式与编辑模式均可直接点击切换。
- **数学公式**：行内 `$...$` 与块级 `$$...$$`（KaTeX 渲染，点击公式即进入轻量编辑态）。
- **Mermaid 图表**：```` ```mermaid ```` 代码块实时渲染为交互式 SVG，支持“预览 / 源码 / 双视图”局部切换。
- **Callout 提示块**：兼容 GitHub & Obsidian 标准语法：
  ```markdown
  > [!NOTE] 标题
  > 内容正文
  ```
- **双向链接与标签（v0.2 激活索引，v0.1 保留语法识别）**：`[[页面名称]]`、`[[页面名称|别名]]`、`#标签`。
- **YAML Frontmatter**：文档顶部 `--- ... ---` 默认折叠为优雅的属性卡片，可展开编辑。

### 4.2 块级增量序列化与非侵入式元数据
为解决传统富文本编辑器“一保存就把别人写好的 Markdown 全部重排导致 Git Diff 爆炸”的痛点：
1. **源码级脏块追踪（Block-Level Dirty Tracking）**：
   - 加载文件时记录顶层块的原始 Markdown 片段与结构签名。
   - 若用户未修改某段落/代码块，保存时优先复用其原始 Markdown 文本（保留原有列表符号 `*`/`-`、空行风格或引用缩进）；仅对发生变更的块执行规范化序列化。
2. **扩展排版元数据降级策略**：
   - 对于超出标准 Markdown 表达能力的 Notion 风格排版（如多栏布局、块背景色、折叠默认状态），统一以标准 HTML 注释包裹或附加属性声明，例如：
     ```markdown
     <!-- notos:callout color="amber" collapsed="true" -->
     ```
   - 确保文件在 GitHub、VS Code、Typora 等任意第三方工具中依然 100% 可读。

### 4.3 文本生命周期与并发冲突保护
- **原子写入**：Rust 后端写文件时采用“写入同目录临时文件 -> `sync` -> 原子重命名替换”，防止崩溃导致 `.md` 内容截断。
- **外部修改感知**：`notify` 监听当前打开的文件；若文件在外部被 Git/其他编辑器修改：
  - 当前标签无未保存修改（clean）：静默平滑重载并尽量保持光标/滚动位置；
  - 当前标签有未保存修改（dirty）：顶部弹出温和提示条（“重新加载 / 保留本地更改 / 对比差异”），绝不静默覆盖用户内容。

---

## 5. 编辑器与阅读器双模架构

### 5.1 单文档三种视图模式（Per-Tab View Mode）
每个标签页独立维护统一文档状态，支持快捷键无缝切换三种模式：

1. **所见即所得模式（WYSIWYG — 默认）**
   - 基于 TipTap/ProseMirror，默认隐藏 `#`、`**`、`*`、`` ` `` 等语法符号。
   - 输入 `# `、`> `、`1. `、`- [ ] `、```` ``` ````、`$$`、`---` 即时触发结构转换；Backspace 可自然退回纯文本结构。
   - **轻交互控件**：
     - 左侧边沟悬浮时显示 `+`（唤起 `/` 斜杠菜单）与 `⋮⋮`（块级拖拽排序与右键菜单：复制链接、切换类型、删除）。
     - 选中文本时浮现轻量气泡工具栏（加粗、斜体、行内代码、链接、高亮、注释，v0.3 增加“AI 改写”）。
2. **源码模式（Source Mode — `Ctrl+/`）**
   - 切换为 **CodeMirror 6**，提供 Markdown 语法高亮、行号、匹配括号、快捷键与精准字符级编辑。
   - **双向同步**：WYSIWYG 与 Source 共享同一份最新文本快照与光标位置估算（基于行号/文本锚点映射），切换无感知卡顿。
3. **沉浸阅读模式（Reader Mode — `Ctrl+E`）**
   - 隐去所有编辑手柄、斜杠菜单与写作用辅助线，文档只读。
   - **阅读专属增强**：
     - 顶部细线阅读进度条 + 预估阅读时长/字数统计；
     - 可调节的阅读版心宽度（窄/适中/宽）、字号与行距偏好；
     - 右侧/左侧浮动交互式目录（TOC），随滚动自动高亮当前章节；
     - 点击图片进入平滑缩放灯箱（Lightbox），支持键盘左右翻看文内所有图片；
     - 代码块一键复制按钮与 Mermaid 图表放大查看。

---

## 6. 界面美学、多标签壳与主题系统

### 6.1 窗口与布局结构（Windows 11 优先打磨）
- **无边框一体化标题栏（Custom Titlebar）**：
  - 左侧：侧边栏折叠开关 + 工作区名称；
  - 中部：现代圆角标签栏（支持拖拽排序、中键关闭、未保存圆点指示、右键“向右分屏/复制路径/在资源管理器中显示”）；
  - 右侧：视图切换胶囊（`编辑 | 源码 | 阅读`）、主题快速切换、分屏按钮与原生风格窗口控制键（最小化/最大化/关闭）。
- **分屏布局树（Split Pane Tree）**：
  - 支持将任意标签向右侧或下方拆分为双栏/多栏独立视图（可同时对照两篇文档，或同文档一侧源码一侧阅读）。
- **材质与光影**：
  - Windows 11 下启用 Mica / 亚克力侧栏背景（可降级为纯色高质感背景），正文字区保持高对比度、低视觉疲劳的纯净纸感表面。

### 6.2 主题变量体系（CSS Custom Properties）
所有颜色、字体、圆角、阴影均通过 `--notos-*` 变量驱动，支持热切换与后续用户导入自定义 CSS：
- **内置首批现代主题**：
  - `Paper Light`（默认浅色：暖白纸张底色 + 炭黑文字 + 柔和靛蓝强调色）
  - `Warm Sepia`（护眼羊皮纸/阅读专享暖调）
  - `Midnight Zinc`（深邃中性灰暗色，低蓝光高可读性）
  - `Nord Frost`（冷色调北欧极简风格）
- **字体排印系统**：
  - 正文默认优先匹配现代中英文混排无衬线字体（如 `Inter` + `PingFang SC` / `Microsoft YaHei UI` / `Noto Sans SC`），支持阅读模式切换衬线体（`Source Serif` / `Noto Serif SC`），代码统一采用等宽连字字体（`JetBrains Mono` / `Cascadia Code`）。

---

## 7. 后台索引与 PKM 架构（v0.2 就绪）

为避免 v0.2 引入知识库功能时推倒重构，v0.1 起即明确“工作区（Workspace）”抽象：
- **索引位置**：`{app_local_data_dir}/indexes/{workspace_hash}.db`（按工作区根目录绝对路径哈希隔离）。
- **核心表结构设计**：
  - `files(id, rel_path, title, mtime, content_hash, word_count)`
  - `headings(file_id, level, text, anchor, line)`
  - `links(source_file_id, target_raw, target_file_id, link_type)`（区分 `[md](...)` 与 `[[wikilink]]`）
  - `tags(file_id, tag_name)`
  - `files_fts`（SQLite **FTS5** 虚拟表，支持中文分词/前缀匹配实现 `Ctrl+Shift+F` 全工作区秒级检索）
- **后台增量更新**：Rust `notify` 收到文件保存/增删/重命名事件后，仅对该单个文件重新解析 AST 头部/链接/标签并更新 SQLite，不阻塞 UI 主线程。

---

## 8. 图片与附件管理管线

1. **粘贴与拖入流程**：
   - 用户在编辑器粘贴剪贴板图片（PNG/JPEG/WebP）或从系统拖入图片文件时，前端将二进制或本地源路径交由 Rust `asset_save_image` 命令处理。
   - **默认存储策略**：保存到当前 `.md` 同级的 `./assets/{doc_slug}-{timestamp}.{ext}`（可在设置中配置相对路径模板）。
   - 编辑器内写入标准相对路径 `![image](./assets/...)`，同时前端通过 Tauri `convertFileSrc` 结合规范化后的绝对路径即时渲染。
2. **文件移动与孤立资源治理（v0.2 增强）**：
   - 在侧边栏重命名或移动 `.md` 文件时，自动检测并提示同步修正相对图片引用。
   - 预留 `ImageUploader` 抽象接口，v0.4 可无缝挂载 PicGo CLI、S3 / Cloudflare R2 对象存储，实现“本地保存 + 可选一键/自动转图床链接”。

---

## 9. Tauri IPC 边界与安全设计

### 9.1 核心 IPC 命令分组

| 模块 | 代表命令 / 事件 | 职责说明 |
| :--- | :--- | :--- |
| **`fs`** | `read_markdown`, `write_markdown_atomic`, `watch_path`, `reveal_in_explorer` | 安全读写 `.md`、原子保存、启动目录/文件监听 |
| **`workspace`** | `open_folder_tree`, `create_entry`, `rename_entry`, `delete_to_trash` | 返回轻量目录树、支持进回收站删除（`trash` crate）避免误删 |
| **`asset`** | `save_pasted_image`, `resolve_asset_path` | 校验路径在允许范围内并落盘图片 |
| **`window`** | `open_new_window`, `set_window_effect`, `get_launch_args` | 处理命令行双击打开单个 `.md` 文件、单实例聚焦、Mica 效果开关 |
| **`index` (v0.2)** | `search_workspace`, `get_backlinks`, `get_graph_data` | 查询 SQLite FTS5 与双链图谱 |
| **`ai` (v0.3)** | `ai_stream_chat`, `ai_cancel`, `save_api_key` | Rust 侧读取系统凭据库并通过 Tauri `Channel` 流式回传 Token |
| **`export` (v0.4)** | `export_html`, `export_typst_pdf`, `export_pandoc` | 导出独立 HTML、Typst 高质量 PDF 或 Word |

### 9.2 安全边界（Tauri v2 Capabilities）
- 严格遵循最小权限原则，仅向主窗口授予所需的 `fs`、`dialog`、`shell`（仅用于打开外部 http/https 链接）等 Capability。
- Rust 侧对所有前端传入的相对路径做 `canonicalize` + 根目录前缀校验，防止路径穿越；Markdown 内嵌的原始 HTML 在阅读/编辑渲染前做安全清洗（禁止执行任意 `<script>` 或危险事件属性）。

---

## 10. AI 原生协作架构（v0.3 设计预留）

- **模型接入（BYOK + Local）**：
  - 支持用户配置多套 Provider（OpenAI 兼容接口、DeepSeek、Anthropic、Google Gemini、本地 Ollama）。
  - API Key 通过 Rust `keyring` 存入 Windows 凭据管理器（Credential Manager），前端永不持久明文落盘密钥。
- **两种核心交互形态**：
  1. **行内 AI（Inline Diff）**：通过 `/` 菜单或划词气泡触发“续写 / 润色 / 翻译 / 精简 / 转表格”，流式生成结果以直观的红绿 Diff 预览呈现在编辑器内，用户一键 `Accept / Reject / Retry`。
  2. **右侧问答与知识库对话（AI Sidebar）**：支持 `@当前文档`、`@选中内容` 与（v0.2 索引就绪后的）`@全库检索` 上下文注入，流式回答支持一键“插入到光标处”或“新建笔记”。

---

## 11. 导出与学术排版管线

1. **Tier 1（v0.1）：高保真 HTML & 所见即所得 PDF**
   - **独立 HTML 导出**：内联当前主题 CSS、KaTeX 样式与 Mermaid SVG，本地图片可选 Base64 内嵌或相对目录打包。
   - **基础 PDF 导出**：精心编写 `@media print` 排版样式（避免代码块/图片/标题孤行断页），直接调用系统 WebView 打印管线输出所见即所得 PDF。
2. **Tier 2（v0.4）：Typst 原生学术排版 & Pandoc 桥接**
   - 在 Rust 后端嵌入纯 Rust **Typst** 编译引擎：将 Notos Markdown AST 转为定制 Typst 模板，毫秒级生成带自动编号、封面、目录、页眉页脚、双栏与参考文献的出版级 PDF，**无需用户本机安装 TeXLive/LaTeX**。
   - 若用户本机已安装 Pandoc，自动发现并提供 `.docx` / `.epub` / `.tex` 格式导出。

---

## 12. 分阶段里程碑与 v0.1 验收标准

| 阶段 | 目标定位 | 核心交付物 |
| :--- | :--- | :--- |
| **v0.1** | **现代编辑与阅读核心闭环** | Tauri 2.0 无边框多标签/分屏外壳、Typora 块级 WYSIWYG + CodeMirror 源码切换、本地文件树与大纲、KaTeX/Mermaid/Shiki 渲染、沉浸阅读模式、本地图片粘贴、内置明暗主题与基础 HTML/PDF 导出 |
| **v0.2** | **本地知识库（PKM）** | 系统目录 SQLite FTS5 索引、`Ctrl+P` 快速跳转、`Ctrl+Shift+F` 全文检索、`[[wikilinks]]` 自动补全与双向链接/反向链接面板、标签与轻量关系图谱 |
| **v0.3** | **AI 原生写作协作者** | BYOK / Ollama 配置与系统凭据管理、行内 `/ai` 与划词红绿 Diff 改写、右侧文档问答面板 |
| **v0.4** | **学术排版与图床生态** | Rust 内嵌 Typst 学术 PDF 导出、PicGo / S3 / R2 图床适配器、用户自定义 CSS 主题导入（兼容主流 Typora 主题变量映射） |

### v0.1 工程验收标准（Definition of Done）
- [ ] 双击系统中的 `.md` 文件可直接启动 Notos 打开该文件（且单实例模式下新文件作为新标签页打开）。
- [ ] 编辑器支持标题、列表、任务列表、引用、Callout、表格、分割线、代码块（Shiki）、行内/块级公式（KaTeX）、Mermaid 图表的所见即所得输入与无损/低 Diff 保存。
- [ ] 一键切换 `编辑 <-> 源码 <-> 纯阅读` 三种视图，切换响应流畅、状态无丢失。
- [ ] 支持多标签页拖拽、分屏对照查看、左侧目录树与实时章节大纲跳转。
- [ ] 截图粘贴可自动保存到 `./assets/` 并正确显示；关闭未保存标签时有清晰防丢提醒；外部文件变更可安全感知。
- [ ] 内置至少 1 套浅色（Paper Light）与 1 套深色（Midnight Zinc）现代高颜值主题，Windows 下无边框拖拽、缩放与高 DPI 渲染正常。
