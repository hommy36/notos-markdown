# Notos v0.5+ 迭代设计与路线图

> 本文档沉淀自 `/grill-me` 产品与架构访谈结论，作为 [ARCHITECTURE.md](ARCHITECTURE.md) 之后、**v0.5+ 阶段 A / B / C** 的独立迭代设计依据。原有基线文档 `docs/ARCHITECTURE.md` 保持不变。

---

## 1. 现状基线与核心设计原则

### 1.1 当前已落地能力

- **v0.1 编辑与阅读核心闭环**：无边框多标签与分屏外壳（Win11 Mica / Acrylic 透出、窄屏磨砂抽屉）、TipTap 3 块级 WYSIWYG + CodeMirror 6 源码模式 + 沉浸阅读模式、块级脏追踪低 Diff 保存、本地 `./assets/` 图片落盘、4 套内置主题、独立 HTML 与系统打印 PDF 导出。
- **v0.2 本地知识库（PKM）**：SQLite FTS5 全文索引、`Ctrl+P` 快速跳转、`Ctrl+Shift+F` 全文检索、`[[wikilink]]` 自动补全、反向/出链与标签面板、轻量关系图谱（`Ctrl+G`）。
- **v0.3 本机 AI 助手**：接入 OpenCode / Claude Code / Codex CLI / Kimi Code 四家本机 CLI Agent（含协议适配器、权限/计划/表单卡片、思考强度透传、官方单色矢量图标），以及统一 mdast/Shiki/KaTeX 回复渲染、行内改写浮层（只读安全钳制）和与主外壳一致的纸感/磨砂 UI。

### 1.2 硬性设计原则

1. **保持纯 Markdown 语法纯净**：不为图片缩放等纯排版需求往正文里写入 `<img width="...">` 等私有 HTML 标签，确保低 Git Diff 与跨工具可移植性。
2. **主界面保持极简，高级动作收口进命令面板**：不在标题栏和侧栏堆砌新按钮，所有新增低频功能统一注册到 `Ctrl+P >` 命令面板。
3. **本机 CLI 默认零配置 + 直连 API 可选加速**：本机 4 家 CLI Agent 仍是默认主路径；BYOK / Ollama 直连为可选项，不配置完全零负担。
4. **凭据零明文落盘**：API Key、S3 / R2 Access Key & Secret 一律通过 Rust `keyring` 存入 Windows 凭据管理器，前端只持有脱敏状态与配置项，永不写入 `localStorage` 或明文 JSON。
5. **路径安全与可逆删除**：所有新增文件/目录操作统一经 Rust 侧 `resolve_existing` 允许根校验；孤立图片与冗余文件删除一律走 `trash` crate 移入系统回收站。

---

## 2. 阶段依赖总览

```mermaid
flowchart LR
    Base["当前基线 (v0.1 - v0.3)"] --> A["阶段 A: 写作高频提效与 AI 深度联动"]
    Base --> B["阶段 B: 图片资产与主题排版生态"]
    A --> C["阶段 C: 版本安全双保险"]
    B --> C
    C --> Future["后续暂缓: Typst 学术 PDF 与 Pandoc 桥接"]
```

- 阶段 A 与阶段 B 在模块边界上基本解耦，可按优先级先后或分模块并行推进。
- 阶段 A 的命令注册表（`CommandRegistry`）与 `Ctrl+P >` 会作为阶段 B（附件管理/主题导入）和阶段 C（历史快照/Git 操作）的统一入口底座。

---

## 3. 阶段 A · 写作高频提效与 AI 深度联动

目标：把日常「打开项目 → 新建/套模板 → 查/改/写 → 用 AI 协同编辑」的高频路径打磨到顺手丝滑。

### A1. 最近打开的工作区 / 文档与收藏置顶

- **数据结构**：在 `settingsStore` 或独立本地状态中持久化：
  - `recentWorkspaces`: `{ path: string; name: string; openedAt: number }[]`（上限 12 条）
  - `recentFiles`: `{ path: string; title: string; openedAt: number }[]`（上限 20 条）
  - `pinnedFiles`: `string[]`（收藏置顶的文档绝对路径）
- **交互入口**：
  - 空状态页（`EmptyState`）：在现有 3 个主按钮下方增加克制的「最近打开」紧凑列表（工作区 + 置顶文档），一键直达。
  - `Ctrl+P` 快速跳转：无输入时优先展示「收藏置顶」与「最近打开」，有输入时按既有排序算法检索全库。
  - 文件树与标签右键菜单：支持「收藏 / 取消收藏」。
- **健壮性**：打开时若路径已不存在，温和提示并提供「从列表移除」选项。

### A2. 统一命令面板（`Ctrl+P >`）与快捷键速查表

- **命令注册表（`src/services/commandRegistry.ts`）**：
  - 每条命令包含 `{ id, title, group, keywords?, shortcut?, when?, run }`。
  - 覆盖既有与新增高频动作：切换主题、切换窗口材质、开关侧栏/AI/专注/打字机模式、标题自动编号开关、新建模板文档、打开关系图谱、导出 HTML / PDF、清理孤立图片、查看历史版本、Git 提交等。
- **`QuickOpen` 升级**：
  - 输入以 `>` 开头时自动切换为命令模式，展示命令分组、模糊匹配结果与对应快捷键提示；无输入 `>` 时按原有文件跳转逻辑工作。
- **快捷键速查表**：
  - 注册命令「查看快捷键速查表」并绑定 `Ctrl+Shift+/`（或 `F1`），复用 `Modal` 以按组（文件 / 编辑 / 视图 / 搜索与知识库 / AI）展示当前真实生效的快捷键表，与 `src/app/shortcuts.ts` 保持单一事实来源。

### A3. 文档模板库

- **模板发现位置**：
  - 工作区级：`{workspaceRoot}/.notos/templates/*.md`（优先，随知识库共享）
  - 全局级：`{app_local_data_dir}/templates/*.md`（跨工作区通用）
  - 内置只读种子模板（首次打开可一键复制到全局模板目录自定义）：日记、会议纪要、技术方案。
- **变量插值**：创建文档时替换以下内置占位符：
  - `{{title}}`：用户输入的文档标题（去除扩展名）
  - `{{date}}`：`YYYY-MM-DD`
  - `{{time}}`：`HH:mm`
  - `{{datetime}}`：`YYYY-MM-DD HH:mm`
- **入口**：命令面板「从模板新建文档」、文件树目录右键「从模板新建」、空态「新建文档」下拉/次级入口。

### A4. 大纲增强：拖拽重排与标题自动编号

- **大纲章节拖拽重排**：
  - 在 `Outline` 面板支持拖拽某个标题条目到目标标题之前/之后（仅在编辑模式下生效）。
  - 计算语义子树范围：从该标题节点起点开始，直到下一个级别 `<=` 该标题的标题起点（或文档末尾）。
  - 通过单一可撤销的 ProseMirror 事务搬移该子树，确保 `Ctrl+Z` 一步还原且不丢失图片/公式/Callout/注释等节点属性。
- **标题自动编号（纯视图层）**：
  - 在 `settingsStore` 增加开关 `headingAutoNumber: boolean`（默认关闭，可经设置页「编辑/阅读」及命令面板切换）。
  - 采用纯 CSS Counters（作用于 `.notos-prose` 与导出可选样式）在渲染层显示 `1.` / `1.1` / `1.1.1`，**绝不修改底层 Markdown 源码**；阅读模式和导出 HTML 可保持一致视觉效果。

### A5. AI ↔ 编辑器深度联动

#### 1) 助手回复一键落地文档
- 在 [MessageItem.tsx](file:///d:/AI/AI_program/Notos_markdown/src/components/ai/MessageItem.tsx) 的助手消息操作栏与代码块工具栏新增轻操作：
  - **插入到光标处**：将回复 Markdown（或代码块）解析后插入当前活动文档光标位置（支持编辑模式 ProseMirror 与源码模式 CodeMirror，单步可撤销）。
  - **替换当前选区**：当活动文档存在选区时亮起，确认后替换当前选区。
  - **保存为新文档**：以未命名新标签打开该回复内容（若可提取首行标题则用作默认标题）。

#### 2) 输入框 `@` 上下文提及
- 在 [AiComposer.tsx](file:///d:/AI/AI_program/Notos_markdown/src/components/ai/AiComposer.tsx) 输入 `@` 时弹出磨砂补全菜单（复用已有索引服务）：
  - `@文档名`：引用工作区任意 `.md` 文件（支持模糊过滤），注入该文档内容；
  - `@文件#标题`：仅注入目标文档对应标题章节片段，节省上下文 Token；
  - `@search:关键词` / `@全库`：触发 v0.2 SQLite FTS5 全库检索，把 Top-K 命中片段打包为只读参考上下文。
- 选中的 `@` 提及项以精巧胶囊展示在输入岛上方，发送时由 `parseUserPromptContext` 同步折叠展示在用户气泡顶部。

#### 3) 编辑器 `/ai` 斜杠命令
- 在斜杠菜单中新增「AI 生成」分组：
  - `续写`：读取光标前文上下文，在光标处生成衔接段落（可预览接受/取消）；
  - `生成表格`：根据自然语言描述生成标准 GFM 表格；
  - `生成 Mermaid 图`：生成流程图/时序图/架构图代码块并实时预览；
  - `生成 LaTeX 公式`：生成块级公式并即时 KaTeX 渲染预览。

#### 4) 行内改写升级（多轮追问 + 源码模式）
- **Diff 预览多轮微调**：在 [AiRewriteLayer.tsx](file:///d:/AI/AI_program/Notos_markdown/src/components/ai/AiRewriteLayer.tsx) 的 `ready` 阶段增加轻量追问输入框（如「再精简一点」「改成书面语」「保留英文术语」），保留原始选区与当前草稿进行迭代改写，支持回退上一版与最终一键接受。
- **支持源码模式（CodeMirror）**：为 `SourcePane` 挂接改写浮层定位与选区替换逻辑（复用 `getSourceView` 与 CodeMirror transaction），让编辑与源码双模式体验一致。

#### 5) 可选轻量直连（BYOK OpenAI 兼容 / 本地 Ollama）
- **定位**：严格可选；用于让行内改写、`/ai` 续写/生成表格等短任务实现秒级流式响应，无需每次启动重型 CLI 进程。
- **后端设计**（`src-tauri/src/ai/direct.rs`）：
  - 支持多套兼容 OpenAI Chat Completions API 的配置（`base_url`、`model`、`temperature`、`is_local` 标识）；内置快捷预设：Ollama（`http://127.0.0.1:11434/v1`）、DeepSeek、OpenAI 兼容自定义接口。
  - API Key 通过 Rust `keyring` 存入 Windows 凭据管理器（本地 Ollama 可免 Key）。
  - 流式响应沿用现有 `notos://ai-event` 事件通道，与 `aiRewrite.ts` 和 AI 面板无缝复用。
- **路由策略设置**：
  - 设置页「AI 助手」提供「行内改写与 `/ai` 默认后端」选项：`跟随当前 CLI（默认）` / `优先直连 API（失败回退 CLI）`；聊天面板仍默认使用本机 4 家 CLI Agent，也可按需切换直连模型。

---

## 4. 阶段 B · 图片资产与主题排版生态

目标：把本地资产管得干净、可选直传图床，并让用户能把 Notos 调成自己最舒服的纸张与字体。

### B1. 本地图片管理与孤立图片清理

- **资产扫描命令**（`src-tauri/src/commands/asset.rs` 扩展）：
  - `scan_workspace_assets(root)`：复用索引与目录遍历，扫描工作区内的 Markdown 图片引用（`![alt](...)` 与 `<img src="...">` 仅做只读识别）及 `./assets/`（及自定义图片模板目录）下的实际图片文件，产出：
    - 全部附件清单（路径、大小、修改时间、被引用次数与引用文档列表）；
    - **孤立图片列表**（未被任何 `.md` 引用）；
    - **失效引用列表**（文档引用了但磁盘缺失的相对图片）。
- **交互入口**：命令面板「管理工作区附件 / 清理孤立图片」与设置页「导出与图片」入口，弹出干净的附件总览 Modal：
  - 支持缩略图预览、按「全部 / 孤立 / 失效」筛选、勾选或一键将孤立图片移入系统回收站（`trash` crate）。

### B2. 图床接入（PicGo + S3 / Cloudflare R2）

- **架构复用**：直接基于 [src-tauri/src/assets/mod.rs](file:///d:/AI/AI_program/Notos_markdown/src-tauri/src/assets/mod.rs) 已预留的 `ImageUploader` trait 扩展实现：
  - `LocalImageUploader`（现有默认实现）；
  - `PicGoUploader`：向本地 PicGo Server（默认 `http://127.0.0.1:36677/upload`）发送上传请求，兼容绝大多数国内图床生态；
  - `S3Uploader`：使用 SigV4 签名兼容 AWS S3、Cloudflare R2、MinIO 等对象存储，支持自定义 Endpoint、Bucket、Region、Path Prefix 与公开访问域名（CDN Domain）。
- **安全存储**：S3 / R2 的 `access_key_id` 与 `secret_access_key` 通过 Rust `keyring` 存入 Windows 凭据管理器。
- **交互体验**：
  - 设置页「导出与图片」配置默认上传器：`仅本地（默认）` / `PicGo` / `S3 / R2`；提供「测试连接」按钮；
  - 粘贴/拖入图片时按设置自动上传，失败时自动降级回本地 `./assets/` 并弹 Toast 提示（绝不丢图）；
  - 图片右键菜单增加「上传到图床并替换链接」（仅在配置了图床时显示）；
  - 保持纯 Markdown `![alt](https://...)` 语法。

### B3. 自定义字体、外部 CSS 主题导入与可视化微调

- **本机字体选择**：
  - Rust 命令 `list_system_fonts()` 枚举本机已安装字体家族（缓存结果，避免每次打开设置卡顿）。
  - 设置页「外观」/「阅读」支持分别为 **正文无衬线**、**阅读衬线**、**代码等宽** 选择本机字体（含「恢复默认」）。
- **外部 `.css` 主题导入与热更新**：
  - 约定主题目录：`{app_local_data_dir}/themes/*.css`，仅基于 Notos 公开的 `--notos-*` CSS 变量体系（如 `--notos-bg`、`--notos-surface`、`--notos-canvas`、`--notos-text`、`--notos-text-muted`、`--notos-accent`、`--notos-border` 等）。
  - Rust 侧提供 `list_custom_themes`、`read_custom_theme`、`open_themes_dir` 命令，并复用现有 `fs_watcher` 监听主题目录变化实现即时热重载；设置页支持「导入 `.css` 文件」并自动校验只含安全主题样式（避免破坏外壳布局）。
- **轻量可视化配色微调器**：
  - 在设置页「外观」中提供折叠式「微调当前主题」面板，支持直接拖动/取色调整：
    - 强调色（`--notos-accent`）
    - 纸面正文底色（`--notos-canvas`）
    - 外框表面色（`--notos-surface`）
    - 正文文字色（`--notos-text`）
  - 实时写回 `<html style="...">` 预览效果，提供「重置」与 **「导出为 `.css` 主题」** 按钮（直接落盘到 `themes/` 目录并出现在主题列表中）。

---

## 5. 阶段 C · 版本安全双保险（本地历史快照 + 轻量 Git）

目标：无论文件夹是否用 Git 管理，都有安心可回滚的编辑历史。

### C1. 本地历史快照（全目录通用）

- **存储与去重策略**：
  - 目录：`{app_local_data_dir}/history/{path_hash}/`，附带轻量 `index.json` 元数据（`timestamp`、`size`、`sha256`、`reason: "save" | "auto" | "restore"`）。
  - 触发时机：手动/自动保存成功时（与上一份快照内容哈希相同则跳过）及恢复前自动备份当前版本。
  - 裁剪策略：默认单文档最多保留 50 份快照或 30 天（在设置页可调），避免磁盘无限膨胀。
- **交互界面**：
  - 命令面板 / 标签右键菜单「查看本地历史」，打开侧滑或独立 Modal 面板：左侧时间轴列表，右侧复用现有行级 Diff 算法（`src/utils/lineDiff.ts`）对比所选快照与当前文档；支持 **「恢复此版本」**（写入前自动再拍一份当前快照）和 **「另存为副本」**。

### C2. 轻量 Git 集成（自动检测 `.git`）

- **启用条件**：打开工作区后后端探测是否存在 `.git`；非 Git 目录完全隐藏所有 Git 入口，保持零打扰。
- **实现原则**（`src-tauri/src/git/mod.rs`）：
  - 安全调用本机 `git` 可执行文件（无 shell 拼接、参数数组直传、Windows 下 `CREATE_NO_WINDOW` 避免黑框闪烁），只读操作不主动修改索引锁。
- **核心能力（克制范围，不做完整 Git 客户端）**：
  - **状态徽标**：侧栏文件树在有变更的文件旁显示克制的 `M`（修改）/ `U`（未跟踪）/ `A`（新增）状态标识；
  - **单文件 Diff**：文件树/标签右键或命令面板「查看 Git 差异」，复用行级 Diff 视图对比当前文件与 `HEAD`；
  - **丢弃更改**：二次确认后还原当前文件到 `HEAD`（还原前提示或自动拍一份本地历史快照）；
  - **轻量提交与同步**：命令面板打开紧凑的 Git 浮层（查看变更文件勾选、输入 Commit 信息一键提交、Pull / Push 按钮与错误提示）。

---

## 6. 明确非目标 / 暂缓项

- **Typst 学术 PDF 与 Pandoc 桥接**（[src-tauri/src/export/mod.rs](file:///d:/AI/AI_program/Notos_markdown/src-tauri/src/export/mod.rs)）：保留占位，待阶段 A–C 稳定后再立项。
- **写回 `<img width="...">` 的图片拖拽缩放**：违背纯 Markdown 语法纯净原则，明确不做。
- **Typora 社区主题（`#write` 等私有选择器）兼容层**：维护成本高且易破坏外壳布局，统一使用 `--notos-*` 变量体系 + 可视化微调导出替代。
- **完整 Git 客户端（分支管理、交互式 Rebase、冲突三方编辑器）**：只做笔记工作流需要的轻量状态 / Diff / Commit / Pull / Push。
- **云端账户、多人实时协作与移动端**：不在桌面本地优先定位范围内。

---

## 7. 分阶段验收清单（DoD）

### 阶段 A 验收
- [ ] 空态与 `Ctrl+P` 可快速打开最近工作区/文档与置顶收藏文档。
- [ ] `Ctrl+P >` 可模糊搜索并执行全部已注册命令；快捷键速查表与真实快捷键一致。
- [ ] 支持从工作区/全局模板新建文档并正确替换日期/时间/标题变量。
- [ ] 大纲拖拽可整体搬移对应章节子树且可 `Ctrl+Z` 撤销；标题自动编号开关不修改 Markdown 原文。
- [ ] 聊天回复支持一键插入光标/替换选区/新建文档；输入框 `@` 可引用文件/标题/全库检索片段。
- [ ] `/ai` 斜杠命令可续写/生成表格/Mermaid/公式；行内改写支持多轮追问并覆盖源码模式。
- [ ] 可选直连 API / Ollama 的密钥存于系统凭据库，未配置时完全回退本机 CLI。

### 阶段 B 验收
- [ ] 可扫描出工作区孤立图片与失效引用，缩略图预览正常，清理一律进系统回收站。
- [ ] PicGo 与 S3 / R2 图床均可在设置页测试连接、粘贴自动上传（失败回退本地）并支持右键单图上传。
- [ ] 正文/衬线/代码字体可选本机已安装字体；外部 `--notos-*` 主题放入目录自动发现并热更新。
- [ ] 可视化微调器可实时调整强调色/纸面底色/外框表面色，并导出为 `.css` 主题。

### 阶段 C 验收
- [ ] 非 Git 目录保存后生成去重本地快照，可 Diff 对比并无损恢复/另存副本。
- [ ] Git 仓库打开后文件树自动显示 M / U / A 状态，支持单文件 `HEAD` Diff、丢弃更改与轻量 Commit / Pull / Push；非 Git 目录无任何多余 UI。
