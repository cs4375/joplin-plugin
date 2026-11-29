# Joplin Notes Explorer 插件设计文档

> 状态：**M0–M6 已实现**（v0.7.0）；本文档持续更新，§11 记录实现备注
> 目标运行环境：**仅 Joplin Desktop ≥ 3.7**（开发环境 3.7.x；`platforms: ["desktop"]`，移动端不在范围内）
> 定位：一个可扩展的「笔记导航 / 关系浏览 / 数据治理」面板。已交付：**笔记大纲**、**双向链接（含未链接提及）**、**笔记本目录树**、**图谱**、**回收站 / 历史**、**附件管理**。
> 需求确认：
> - 「查看目录」= **笔记大纲（Outline / TOC，A）** → M1；反链 → M2；笔记本目录树（B）→ M3
> - **只做桌面端**，不做移动端适配
> - 前端**不引入 UI 框架**（官方模板本身即原生 TS，见 §3.1）
> - 需要**未链接提及**（M4）与**图谱视图**（M5，对标 Obsidian：笔记/标签/附件节点）
>
> **数据安全（强约束）**：**浏览类功能只读**；**管理类功能只在用户显式操作（并在确认框中确认）后写入**。
> 插件不会自动修改笔记 / 笔记本 / 标签 / 附件，也不改动 Joplin 数据库结构。
> 不变量、允许的写入清单与核查方法见 **§8.1**，自动删除策略见 **§8.2**。

---

## 0. 先澄清一个歧义：「查看目录」

Joplin 语境下「目录」有两种常见含义，本设计**都覆盖，但拆成两个独立 Feature**，避免耦合：

| 编号 | 含义 | 说明 | 优先级 |
|---|---|---|---|
| **A** | **笔记大纲（Outline / TOC）** | 当前笔记的 `#` 标题树，点击跳转到对应位置 ← **本次需求确认项** | **M1（主功能）** |
| — | 双向链接（Backlinks） | 当前笔记的入链/出链 | M2 |
| B | 笔记本目录树（Notebook Tree） | 全部笔记本/子笔记本/笔记的层级浏览，点击切换笔记 | M3（扩展） |

两者共用同一套面板、事件与 RPC 机制，因此架构上不冲突。大纲与索引互不阻塞：**M1 只依赖「当前笔记 body」，不需要等全量链接索引建完**。

---

## 1. 调研结论（基于 3.7.x 实际 API）

这些结论直接决定架构，先固化：

| 能力 | 可用 API | 结论 |
|---|---|---|
| 侧边面板 | `joplin.views.panels.create(id)` + `setHtml / addScript / onMessage / postMessage / show / hide / visible` | 无 `setTitle` / `setIcon`，面板标签由插件名决定 → **单面板 + 内部 Tab** 比多面板更可控 |
| 打开笔记/文件夹 | `joplin.commands.execute('openItem', ':/<id>#<hash>')` | 支持笔记与资源；`#hash` 可用于定位 |
| 跳转标题 | `scrollToHash(slug)`（预览/渲染视图）；`editor.scrollToText({ text, element? })`（编辑器） | **双通道跳转**，按当前编辑模式选择并做回退 |
| 读取数据 | `joplin.data.get(['notes'], { fields, order_by, limit, page })`、`['folders']`、`['search']` | 官方 REST 风格，分页返回含 `has_more` |
| 选中笔记 | `joplin.workspace.selectedNote()` / `selectedNoteIds()` / `onNoteSelectionChange` | `selectedNote()` 直接返回含 `body` 的笔记 |
| 内容变更 | `joplin.workspace.onNoteChange`（带 itemId/eventType）、`onSyncComplete`、`onAllNotesSaved` | 支持增量重建索引 |
| 持久化 | `joplin.plugins.dataDir()`；桌面端插件主线程可 `require('fs')` | `joplin.fs` 仅有 `archiveExtract` → **缓存自己用 fs 写**（只支持桌面，无需平台判断） |
| 菜单/工具栏 | `views.menuItems.create(id, commandName, location, options)`、`views.menus.create(id, label, items, location)`、`views.toolbarButtons.create(id, commandName, location)` | 用子菜单承载「可扩展功能列表」 |
| 设置 | `settings.registerSection` / `registerSettings` / `values` / `onChange` | 支持热更新 |
| 弹窗 | `views.dialogs.create` + `setHtml` + `setButtons` + `open` | 图谱等大视图可作为独立窗口 |
| 面板 CSS | `addScript(handle, './webview.css')`（**无 `addCss`**） | CSS 也走 `addScript`；路径相对插件目录 |
| 官方脚手架 | `generator-joplin@3.7.2`：TypeScript + webpack，模板自带 `api/*.d.ts`，webview 脚本经 `plugin.config.json` 的 `extraScripts` 单独编译 | **不引入 UI 框架**；新增 webview 入口必须登记到 `extraScripts` |

**关键约束**

1. Webview 内**没有 Node / `require`**，前端依赖必须全部打包；也不能直接读文件。
2. 面板 HTML 每次 `setHtml` 都会重载 → **HTML 只注入一次，后续全部走 `postMessage`**，否则滚动位置、Tab 状态、展开状态都会丢。
3. `joplin.data` 没有「按反链查询」的接口，反链必须由插件**自建索引**。
4. 笔记链接与资源链接共用 `:/<32位hex>` 格式，需要靠「已知笔记 id 集合」区分。

---

## 2. 总体架构

```
┌──────────────────────────── Joplin 主进程（插件主线程，Node 可用） ────────────────────────────┐
│                                                                                             │
│  index.ts  ── 注册命令 / 菜单 / 工具栏 / 设置 / 面板                                          │
│      │                                                                                      │
│      ├── PanelManager ──────── postMessage ───────────┐                                     │
│      │        ▲                                       │                                     │
│      ├── FeatureRegistry ──► TocFeature / BacklinksFeature / NotebookTreeFeature / ...        │
│      │        │                                       │                                     │
│      └── Core（纯 TS，无 Joplin 依赖，可单测）          │                                     │
│               ├── NoteRepository    （分页拉取 + 缓存）│                                     │
│               ├── LinkParser        （链接/标题解析）  │                                     │
│               ├── LinkIndex         （正向 + 反向索引）│                                     │
│               ├── OutlineBuilder    （标题树 + slug）  │                                     │
│               └── IndexStore        （dataDir 持久化） │                                     │
└───────────────────────────────────────────────────────┼─────────────────────────────────────┘
                                                        │ webviewApi
┌───────────────────────────────────────────────────────▼─────────────────────────────────────┐
│  Webview（无 Node，原生 TS + 极简渲染层）                                                  │
│  Shell(Tab 容器) → OutlineView / BacklinksView(含提及) / NotebookTreeView / GraphView      │
│  只做渲染与交互，所有数据由后端推送；交互通过 RPC 请求后端执行                                  │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

**分层原则**

- **Core 不 import `joplin`**：通过 `JoplinAdapter` 接口注入（`getNotesPage`、`getNote`、`openNote`、`scrollToHeading`…）。这样 Core 可以在 Node 里用假数据做单测，也便于将来抽成独立包。
- **Feature 是唯一的扩展点**：新增功能不需要改 Shell / PanelManager / 命令注册代码。
- **单向数据流**：后端持有真值（索引 + 当前笔记），前端只是投影；前端不自行拼装链接关系。

---

## 3. 目录结构（建议）

```
joplin-notes-explorer/
├── src/
│   ├── manifest.json                 # id / name / version / app_min_version / platforms / categories
│   ├── index.ts                      # 入口：注册面板、命令、菜单、设置，启动索引
│   ├── adapter/
│   │   ├── JoplinAdapter.ts          # 对 joplin.* 的唯一封装（便于 mock）
│   │   └── types.ts
│   ├── core/
│   │   ├── NoteRepository.ts
│   │   ├── LinkParser.ts
│   │   ├── LinkIndex.ts
│   │   ├── OutlineBuilder.ts
│   │   ├── NotebookTree.ts
│   │   ├── slug.ts                   # 与 Joplin 渲染一致的 slug 规则
│   │   └── __tests__/
│   ├── features/
│   │   ├── Feature.ts                # 接口 + Context 定义
│   │   ├── registry.ts               # 注册表（顺序、可见性、命令映射）
│   │   ├── TocFeature.ts
│   │   ├── BacklinksFeature.ts       # 含「未链接提及」分组（M4）
│   │   ├── NotebookTreeFeature.ts
│   │   └── GraphFeature.ts           # M5
│   ├── panel/
│   │   ├── PanelManager.ts           # 创建面板、RPC 路由、事件广播、错误兜底
│   │   └── protocol.ts               # 消息协议（v1）+ 类型守卫
│   ├── persistence/
│   │   └── IndexStore.ts
│   ├── settings.ts
│   └── webview/
│       ├── index.ts                  # 入口：收到 boot → 渲染 Shell（extraScripts 条目）
│       ├── api.ts                    # webviewApi 封装：request() / onEvent()
│       ├── shell.ts                  # Tab 容器 + 空状态 + 索引状态条
│       ├── render.ts                 # 极简 h()/render() 渲染层（~80 行）
│       ├── components/
│       │   ├── VirtualList.ts        # 虚拟滚动（自研，反链/图谱列表复用）
│       │   └── TreeList.ts           # 目录树/标签树复用
│       └── views/
│           ├── OutlineView.ts
│           ├── BacklinksView.ts
│           ├── NotebookTreeView.ts
│           └── GraphView.ts          # Canvas 自绘，不走 DOM 列表
├── api/                              # 官方模板自带：API .d.ts + index.ts（勿改）
├── plugin.config.json                # extraScripts: ["webview/index.ts"]
├── webpack.config.js                 # 官方模板原样（buildMain / buildExtraScripts / createArchive）
├── package.json
└── DESIGN.md
```

构建产物（`publish/`）：`index.js`、`manifest.json`、`webview/index.js`、`webview/styles.css`，再打成 `.jpl`。

### 3.1 技术选型（跟随官方脚手架）

官方 `generator-joplin@3.7.2` 的模板事实：

| 项 | 官方模板做法 | 本项目决定 |
|---|---|---|
| 语言 / 构建 | TypeScript + webpack，`npm run dist` 产出 `.jpl` | 沿用 |
| UI 框架 | **无**（模板只有 `src/index.ts` + 原生 DOM 示例；`tsconfig` 里的 `jsx: react` 只是占位，未安装 React） | **不引入 React/Preact**，原生 TS + 极简渲染层 |
| Webview 打包 | `plugin.config.json` 的 `extraScripts`（相对 `src/`），编译后同名 `.js` 进包 | `extraScripts: ["webview/index.ts"]` → 产物 `webview/index.js` |
| API 类型 | 模板内置 `api/*.d.ts`（项目根，含 `JoplinViewsPanels.d.ts`），`import joplin from 'api'` | 直接使用，不手写 d.ts |
| CSS | 无 `addCss`，用 `addScript(handle, './webview.css')` | 直接引用 CSS 文件 |
| 运行时依赖 | webview 无 Node / 无 `require`，依赖必须打包 | **零运行时依赖**：Tab、树、虚拟列表自研；图谱用 Canvas 2D |

**为什么不用框架**：本项目 UI 只有「Tab + 树 + 列表 + Canvas 图谱」。图谱本来就不走 DOM；树与虚拟列表自研各约 100 行，比引入 React 运行时 + Preact alias + JSX 配置更可控，bundle 可稳定在 ~40 KB。若后续出现复杂表单需求，再局部引入 Preact（`jsxFactory: 'h'`），RPC 接口层不变，迁移成本低。

---

## 4. 数据模型与索引

### 4.1 核心类型

```ts
type NoteId = string;                 // 32 位 hex
interface NoteMeta {
  id: NoteId;
  title: string;
  parentId: string;
  updatedTime: number;
  body?: string;                      // 仅索引阶段需要，入库后可丢弃
}

// 一条“指向”：被谁引用、在什么上下文
interface LinkRef {
  sourceNoteId: NoteId;
  sourceTitle: string;                // 冗余存储，避免反链渲染时二次查询
  line: number;                       // 0-based，便于精确跳转
  context: string;                    // 链接所在段落（截断到 ~160 字）
  linkText: string;                   // [linkText](:/id) 的 linkText
  hash?: string;                      // :/id#hash
  kind: 'markdown' | 'auto' | 'reference' | 'resource';
}

interface LinkIndexState {
  schemaVersion: 1;
  builtAt: number;
  notes: Map<NoteId, NoteMeta>;              // 只含元数据 + 出链
  outgoing: Map<NoteId, NoteId[]>;           // 去重后的出链目标（笔记）
  backlinks: Map<NoteId, LinkRef[]>;         // 反向索引（核心）
  unresolved: Map<NoteId, LinkRef[]>;        // 目标不存在的链接
  resourceTargets: Set<string>;              // 已知资源 id（非笔记）
  noteTitles: Map<NoteId, string>;
}
```

内存估算：1 万篇笔记、平均 3 条链接 → 约 3 万 `LinkRef`，JSON 量级 ~10 MB，可接受；索引体只保留 `context` 截断片段。

### 4.2 链接解析规则（`LinkParser`）

按行扫描，先做「剔除区」判定，再匹配：

**必须剔除**（避免误报）
- 围栏代码块 ``` / ~~~ 内部
- 行内代码 `` `...` ``
- YAML front matter（文件头 `---` 区块）
- HTML 注释 `<!-- -->`

**识别为链接**
1. `[text](:/<id>)`、`[text](:/<id>#hash)`、`[text](joplin://<id>)`
2. 裸链接 `:/<id>`、`joplin://<id>`（`kind: 'auto'`）
3. 引用式：`[text][ref]` + 后文 `[ref]: :/id`（`kind: 'reference'`）
4. 目标 id 不在笔记集合 → 归入 `resourceTargets` 或 `unresolved`

**可选（M4+）**
- `[[笔记标题]]` 维基链接：按标题解析，重名时标黄并列出候选。

产出：`{ targets: LinkRef[], headings: Heading[] }`，一次扫描同时服务大纲与反链，避免重复遍历。

### 4.3 大纲解析（`OutlineBuilder`）

```ts
interface Heading {
  level: 1|2|3|4|5|6;
  text: string;      // 去掉行内 markdown（**、`、[x](y)）
  rawText: string;
  line: number;
  slug: string;      // 与 Joplin 渲染一致（uslug + 同名去重 -1/-2）
  id: string;        // 面板内唯一 key
}
```

- 只认 ATX `^#{1,6}\s+`，可选支持 setext（`===` / `---` 下划线），默认关闭以避免与分隔线冲突。
- slug 规则与官方 TOC demo 一致（`@joplin/fork-uslug` + 递增），保证 `scrollToHash` 能命中。
- 栈式构建树，允许跳级（`#` 后直接 `###` 时补虚拟层级或直接挂到更低层，取「挂到最近的低层父节点」）。
- 过滤：最大层级设置、关键字过滤、仅显示 H1/H2 快捷切换。

### 4.4 索引构建与增量

**启动流程**

```
加载缓存（schemaVersion + builtAt 匹配）→ 立即可用（status: stale）
   └─ 后台全量扫描（不阻塞 UI）
        分页 100，fields=['id','title','body','parent_id','updated_time']
        并发 4，可取消，进度推送 index:progress
        完成后落盘 + status: ready
```

**增量策略**

| 触发 | 行为 |
|---|---|
| `onNoteChange`（当前笔记保存/修改） | 800 ms 防抖，只重算该笔记的出链，更新反向索引，推送受影响笔记的反链变化 |
| `onNoteSelectionChange` | 只更新「当前笔记」相关视图（大纲、反链、面包屑）；若该笔记未索引则按需拉取并索引 |
| `onSyncComplete` | 标记 stale，空闲 3 s 后后台全量重建（外部来源的变更无法通过事件感知） |
| 设置变更（排除规则/最大层级） | 重建受影响视图，必要时重扫 |
| 手动命令 `explorer.rebuildIndex` | 强制全量重建，清空缓存 |

**缓存**：`dataDir()/index.v1.json`（可 gzip）。写入 5 s 防抖；写入失败（磁盘满/权限）只告警，回退纯内存。

**失败与降级**

- 单篇笔记解析抛错 → 记为 `parseErrors[]`，不影响整体，设置里可查看数量。
- `body` 为空且 `encryption_applied` → 标记 `encrypted`，视图显示「该笔记已加密，无法分析」。
- 回收站笔记：请求带 `deleted_time` 字段并过滤（需实测 `notes` 端点是否默认排除回收站，若不排除则前端也不展示）。
- 索引未就绪时：大纲仍可即时解析当前笔记（不依赖全局索引），反链显示「索引构建中 x%」。

### 4.5 未链接提及索引（M4）

目标：找出「正文出现了某笔记标题（或别名）却没有加链接」的位置。

- **匹配算法**：标题/别名做统一规范化（NFKC、全半角、去空白、小写）后构建 **Aho-Corasick 自动机**（一次构建，O(总文本) 扫描）。
- **标题来源**：`noteTitles`（notes 元数据即可，无需 body）+ 别名（front matter `aliases:` 或设置项 JSON）。
- **过滤规则**（误报是主要风险）：
  - 长度 < `mentions.minTitleLength`（默认 2）的标题默认跳过，可加白名单；
  - 已被 `:/id` 链接覆盖的区间剔除（解析阶段记录 `linkRanges`）；
  - 剔除区（代码块 / 行内代码 / front matter）内不匹配；
  - 拉丁文要求词边界，CJK 直接子串匹配；
  - 命中若落在已有链接的 `[label]` 内则忽略。
- **输出**：`Map<targetId, MentionRef[]>`，`MentionRef` 与 `LinkRef` 同构（sourceNoteId / line / context），额外带 `matchedText`。
- **成本**：自动机规模 ≈ 全部标题字符数（1 万笔记约 20 万字符，内存几 MB）；标题变更时重建自动机（<1 s），随后重扫受影响笔记。

### 4.6 图谱数据（M5）

- 直接复用 `LinkIndex`：`nodes = notes`（可按笔记本/标签过滤），`edges = outgoing`。
- 后端只产出 `{ nodes:[{ id, title, folderId, degree }], edges:[{ source, target }] }`，布局与渲染全在前端 Canvas 完成，避免交互往返。
- 规模保护：节点数 > `graph.maxNodes`（默认 2000）时默认只取「当前笔记 ±1 跳」子图，提供「全库」开关并提示卡顿风险。

---

## 5. 功能设计

### 5.1 Feature 接口（扩展的核心）

```ts
export interface FeatureContext {
  adapter: JoplinAdapter;          // 数据/命令
  index: LinkIndex;                // 只读查询
  settings: SettingsReader;
  panel: { broadcast(event: PanelEvent): void };
  logger: Logger;
}

export interface Feature {
  id: string;                      // 'outline' | 'backlinks' | 'notebookTree' | 'graph'
  title: string;                   // Tab 文案
  icon?: string;
  order: number;                   // Tab 顺序
  enabledByDefault?: boolean;
  /** 后端 -> 前端 的初始快照（前端渲染的输入） */
  getState(ctx: FeatureContext, noteId: NoteId | null): Promise<unknown>;
  /** 前端 -> 后端 的请求（方法名 -> handler） */
  rpc?: Record<string, (params: any, ctx: FeatureContext) => Promise<unknown>>;
  /** 生命周期钩子，全部可选 */
  onNoteSelected?(noteId: NoteId | null, ctx: FeatureContext): Promise<void>;
  onNoteChanged?(noteId: NoteId, ctx: FeatureContext): Promise<void>;
  onIndexUpdated?(ctx: FeatureContext): Promise<void>;
  onSettingsChange?(keys: string[], ctx: FeatureContext): Promise<void>;
  onPanelShown?(): Promise<void>;
}
```

**新增一个功能的完整清单**（目标：≤ 3 个文件）

1. `features/XxxFeature.ts` — 实现 `Feature`，在 `registry.ts` 注册；
2. `webview/views/XxxView.ts` — 在 `webview/views/registry.ts` 按 `id` 注册组件；
3. （可选）`settings.ts` 增加配置项；`index.ts` 增加命令/菜单，由 registry 自动生成。

Shell、协议、面板管理均无需改动。

### 5.2 笔记大纲（Outline / TOC，M1，主功能）

**目标**：侧边面板实时显示当前笔记的标题树，支持点击定位、层级切换、关键字过滤与折叠；在「编辑器」与「预览」两种模式下都能正确跳转。

**解析（`OutlineBuilder`，纯函数可单测）**

- 逐行扫描，跳过「剔除区」：围栏代码块（``` / ~~~）、行内代码、YAML front matter、HTML 注释（与 `LinkParser` 共用同一实现）。
- 只认 ATX `^#{1,6}\s+`；setext（`===` / `---`）默认关闭，避免与分隔线冲突。
- `text` 去掉行内 markdown（`**`、反引号、`[label](url)` 取 label）；保留 `line`（0-based）。
- `slug` 与 Joplin 渲染一致（`@joplin/fork-uslug` + 同名递增 `-1`/`-2`），保证 `scrollToHash` 命中。
- 跳级（`#` 后直接 `###`）挂到最近的更低层级祖先；无祖先则为根节点。
- 仅当 `noteId` / `body` 变化时重建；与链接解析共享一次扫描结果（`{ headings, links }`）。

**交互**

| 操作 | 行为 |
|---|---|
| 点击标题 | 三级回退：`scrollToHash(slug)` → `editor.scrollToText({ text })` → `openItem(':/<id>#<slug>')` |
| 过滤框 | 本地过滤，命中项自动保留祖先链并展开 |
| 层级切换 | 全部 / H1–H2 / H1–H3（上限由 `toc.maxLevel` 控制） |
| 折叠 | 单节点折叠 + 折叠全部；折叠状态存 `ui.toc.collapsed` |
| 键盘 | `↑/↓` 移动、`Enter` 跳转、`Ctrl/Cmd+F` 聚焦过滤框 |
| 高亮 | 点击后短暂高亮当前标题；滚动跟随（IntersectionObserver / 光标行）留 M4 |

**状态**：无标题空状态（可配置隐藏）、标题数 >500 时提示并启用虚拟滚动、加密笔记提示「已加密，无法解析」。

**性能**：单篇解析 <5 ms（5 万字符），面板更新走 `postMessage` 只发送 `headings` 数组，不做整页 `setHtml`。

### 5.3 双向链接（M2）

**反链面板结构**

```
当前笔记：<标题>
├─ 引用方 (12)             ← 按源笔记分组，组内按行号排序
│   源笔记标题 · 笔记本路径 · 更新时间
│   ├─ "…上文 … **[链接文字](:/id)** …下文…"  → 点击跳转到该行
│    └─ ...
├─ 出链 (5)                ← 当前笔记指向的笔记/资源，显示是否已解析
├─ 未解析链接 (2)          ← 目标不存在（可能已删除）
└─ 统计：入链 12 · 出链 5 · 孤立笔记 · 未被链接的提及（M4）
```

**行为**

- 点击反链条目：`openItem(':/<sourceId>')` 打开源笔记，并尝试滚动到对应行/上下文（`editor.scrollToText({ text: contextSnippet })`，或先选中再滚动）。
- Hover：显示完整上下文（tooltip）。
- 过滤：只看当前笔记本 / 全部笔记本；排序：按源笔记更新时间或引用数量。
- 自引用可配置（默认隐藏，单列「自引用」）。
- 上下文片段：取链接所在段落（空行分隔），去掉链接语法后截断；若段落过长取链接前后各 ~80 字。
- 资源链接：显示为附件图标 + 文件名（需要 `resources` 端点或索引时抓取标题，M2 先显示 id 简称，M3 补名字）。

### 5.4 笔记本目录树（Notebook Tree，M3，扩展）

> 作为「全库导航」补充，不依赖链接索引，可独立开发与上线。

**数据源**

| 用途 | API |
|---|---|
| 笔记本层级 | `joplin.data.get(['folders'], { fields:['id','title','parent_id','icon','deleted_time'], limit:100, page })`（笔记本通常 <500，一次拉全，分页兜底） |
| 某笔记本下的笔记 | `joplin.data.get(['folders', folderId, 'notes'], { fields:['id','title','is_todo','todo_completed','updated_time','parent_id','order','deleted_time'], limit:100, page })` |
| 全库搜索（过滤框增强） | `joplin.data.get(['search'], { query, type:'note', fields:['id','title','parent_id','updated_time'], limit:50 })` |

**节点模型**

```ts
type TreeNode =
  | { kind:'folder'; id; title; parentId; depth:number; hasChildren:boolean; noteCount?:number; expanded:boolean }
  | { kind:'note'; id; title; parentId; depth:number; isTodo:boolean; todoCompleted:boolean; updatedTime:number };
```

- 展开状态存 `ui.tree.expanded: string[]`（最多 200 个 folderId），重启后恢复。
- 扁平化渲染（`flatten(folders, expanded, loadedNotes)`），节点 >200 时启用虚拟滚动。
- 子笔记懒加载：仅展开时请求 `folders/:id/notes`，结果按 `folderId` 缓存，由事件失效。

**交互**

| 操作 | 行为 |
|---|---|
| 点击 chevron / `→` | 展开/折叠（首次展开触发懒加载，显示骨架条） |
| 点击文件夹名 | 优先 `openItem(':/<folderId>')` 选中笔记本（需实测；不可用则退化为仅展开） |
| 点击笔记名 / `Enter` | `openItem(':/<noteId>')` 打开笔记 |
| 键盘 | `↑/↓` 移动焦点、`→` 展开、`←` 折叠、`Enter` 打开、`Ctrl/Cmd+F` 聚焦过滤框 |
| 定位当前笔记 | 沿 `parent_id` 链自动展开 + `scrollIntoView` + 高亮；首次打开面板时自动定位一次，之后仅按钮触发 |
| 过滤框 | 本地过滤已加载节点；≥2 字符时可切换「全库搜索」分组，结果点击跳转 |
| 排序 | 默认保持 Joplin 顺序；设置项可切「字母序 / 更新时间」 |
| 右键菜单（M4+） | 复制链接、在反链中查看、在新窗口打开 |

**刷新与一致性**

- `onNoteChange` → 更新对应节点标题 / 待办勾选状态（不整体重载）。
- `onSyncComplete` → 失效缓存并刷新树结构。
- 笔记本增删改**没有事件** → 在 `onPanelShown` / `onNoteSelectionChange` 时做 5 s 节流结构校验（比较 id 集合，变化才重载）。
- 所有请求走串行队列 + 请求代次（generation）校验，丢弃过期响应。

**状态**：加载骨架、空笔记本提示、请求失败（含重试）、单笔记本笔记过多时提示「显示前 500 条，请用过滤缩小范围」。

### 5.5 目录树与其它视图的关系

- 目录树是「全库导航」，与当前笔记弱绑定；大纲/反链是「当前笔记视角」。三者共用 Shell 的 Tab 与统一的 `note:selected` 事件，但数据互不依赖。
- 目录树（M3）不依赖链接索引，可在索引尚未建完时独立使用。
- 后续「标签浏览器」可直接复用目录树的扁平化 / 虚拟滚动 / 懒加载组件（提取为 `TreeList` 通用组件）。

### 5.6 未链接提及（M4）

> 索引算法见 §4.5，此处只描述交互；**不新增 Tab**，作为反链面板内的一个分组。

- 分组头：`未链接提及 (n)`，默认折叠（避免干扰主视图）。
- 每条：源笔记标题 · 行号 · 高亮命中词的上下文片段；标注「可能误报」用于短标题/常见词。
- 操作：点击跳转（`openItem` + `editor.scrollToText`）；「转为链接」按钮将命中文本替换为 `[标题](:/id)`（仅编辑器模式；检测文本未变，冲突时提示手动处理）。
- 设置：`mentions.enabled` / `mentions.minTitleLength` / `mentions.aliases`。

### 5.7 图谱视图（M5）

- 入口：命令 `explorer.showGraph`；因空间需求，默认在 **dialog**（`views.dialogs` + `setHtml`/`addScript`/`open`）中打开，面板内提供「在当前 Tab 打开」的简化版（可选）。
- 数据：`graph.get` 返回子图（§4.6），一次性下发，之后交互全在前端。
- 布局：自研力导向（带网格加速的斥力 + 弹簧边），Web Worker 中迭代；Worker 不可用则分帧计算（每帧 ≤8 ms）。
- 渲染：Canvas 2D；节点大小 = degree，颜色 = 笔记本/标签；边半透明；标签仅在缩放超过阈值时绘制。
- 交互：滚轮缩放、拖拽平移、节点拖拽固定、hover 高亮邻居（其余淡化）、单击打开笔记、双击聚焦该节点子图、按笔记本过滤、切换「1 跳 / 2 跳 / 全库」。
- 性能：目标 2000 节点 ≥30 fps；布局迭代上限 300 次或收敛阈值；超限降级为「只画边不迭代」。
- M5 不做：图编辑、导出、时间轴。

### 5.8 回收站与历史（M6）

- 回收站列表：标题、原笔记本、删除时间、**到期时间与剩余天数**（过期标红）、恢复 / 永久删除
- **排序**（纯前端）：默认「最快删除优先」（到期时间 ↑）；可选最晚删除、最近/最早删除、标题；
  历史默认最新版本优先，可切换 ↑/↓
- **折叠**：回收站 / 历史分组可折叠并持久化到 `ui.trash.collapsed`
- **直接查看**：
  - 标题点击 → 面板内只读预览（`trash.preview`：`GET /notes/:id?include_deleted=1`，截断 4000 字符）
  - 👁 → `openItem(':/<id>')` 在 Joplin 中打开（可配合大纲查看，反链显示「回收站」提示）
- 「清空回收站」：先由插件确认，再调用 Joplin 命令（其自身还有一次确认）
- 历史：当前笔记的版本列表 + 保留期，支持恢复某版本、删除单版本、删除全部历史（均有确认）
- 底部常驻策略说明，避免用户误以为插件在自行清理

### 5.9 附件管理（M6 + v0.7.0）

- 列表：大小 / 类型 / 更新时间 / **引用分级** / 引用它的笔记（标题 + 行号 + 上下文）
- **引用分级**（决定可清理性）：
  - `used`：至少 1 篇正常笔记引用 → 不可删，只能「合并引用并删除」
  - `trash`：仅回收站笔记引用 → 不可安全删除；提供带断链警告的删除
  - `unused`：正常与回收站都不引用 → 安全删除；显示最早自动清理时间
- 回收站引用通过解析 `include_deleted=1` 的笔记正文得到（TTL 15s 缓存），不进入全局链接索引
- **重复检测**：`resourcePath()` 读磁盘文件，**按实际文件大小预筛**，流式 SHA-256 分组；
  缺失或 >128MB 计入 skipped；分组给出保留建议（used > trash > 最新）、每个副本的引用详情、
  安全可删数量与可释放空间
- **合并引用**（两种模式，均两阶段）：
  - `relinkOnly`：只改引用，旧附件保留；
  - `relinkAndDelete`：改链成功后删除旧附件（任一笔记失败则不删）；
  - 预检所有引用笔记（锁定/加密/找不到引用则整体中止），逐篇读最新正文替换
    `:/oldId`、`joplin://oldId`；`PUT /notes/:id { body }` 属于显式管理写入；
  - 结果写入 `ResourcesState.lastRelink` 并在面板顶部展示报告：
    旧→新、笔记数/引用处数、每篇笔记的行号与 `- 修改前 / + 修改后` 逐行对比、失败数
- **清理时间**：
  - used → 不会自动清理
  - trash → **不会立即清理**：先等关联笔记到期被永久删除（`trash.ttlDays`），附件随后由资源维护
    （启动 + 每 4 小时）按 TTL 删除；显示每篇回收站笔记的删除时间与附件最早清理时间
  - unused → 显示 `updated_time + TTL` 的**最早**清理时间
  （`note_resources.last_seen_time` 未通过 API 暴露，UI 标注为「最早」）
- 过滤器：全部 / 未引用 / 已引用 / 回收站引用 / 重复；删除后触发链接索引重建
- **折叠**：「重复分组」整段 + 每个分组可折叠（会话内）

### 5.9.1 回收站 / 历史笔记在各功能中的行为

| 功能 | 行为 |
|---|---|
| 大纲 | 可解析回收站笔记，计数显示「回收站 ·」 |
| 反链 / 未链接提及 | 回收站笔记不参与索引；选中时显示提示 |
| 目录树 | 过滤已删除笔记本/笔记 |
| 图谱 | 不包含回收站节点及边 |
| 回收站 / 历史 | 到期倒计时；恢复后重新索引 |
| 附件 / 重复 | 回收站引用单独计数，阻止「安全删除」与错误保留选择 |
| 独立窗口 | 与面板共享状态 |

> 索引构建只拉取未删除笔记；`noteById` 对已删除笔记返回 null → 增量索引会移除；
> 恢复笔记后通过 note 事件或同步触发重建。

### 5.10 独立窗口（v0.7.0）

- 面板 Tab 栏右侧 **⧉**：`window.open` 创建真正的独立窗口（可放到第二块屏幕）
- 弹窗复用**同一份 webview bundle**：先注入 `webviewApi` shim，再加载
  `joplin-content://plugin-webview/.../webview/index.js`（**不能**复制 Joplin 的
  `UserWebviewIndex.js`，否则会覆盖 shim 并导致消息发到 `parent`）
- shim 把请求/事件经 `window.opener.postMessage` 转发给面板；面板侧 `installPopoutBridge()`
  用真实 `webviewApi` 转发并回传响应，因此弹窗拥有完整 RPC/事件能力（跳转、管理、图谱均可用）
- 关闭面板 webview 会断开桥接；重新打开面板后弹窗可继续重连（弹窗保留，需手动刷新/重开）

### 5.11 快速重置（v0.7.3）

- 命令：`explorer.resetCaches` / `explorer.resetAll`（Tools 子菜单）
- 实现：
  1. 确认框
  2. `registry.dispose()`（清定时器/特性实例）
  3. `IndexStore.clear()` 删除索引缓存
  4. `all` 模式额外 `resetPluginSettings()` + `resetUiState()`
  5. 重新构造 FeatureRegistry 并 `start()`（后台重建索引）
  6. 广播 `ui:reload` → Shell **就地重启**（销毁视图、重新 boot）
- 注意：不能用 `window.location.reload()`：Joplin 动态注入的脚本不会重新注入，面板会变空白；
  必须在同一 JS 上下文里重建 Shell（`onEvent` 返回取消订阅函数，重启前解绑）
- **影响范围仅限插件自身**：
  - 写入：`plugin-<pluginId>.*` 设置（Joplin 会自动加命名空间）、`plugin-data/<pluginId>/index.v1.json`、
    面板/弹窗 UI 状态、内存缓存
  - 不触碰：笔记/笔记本/标签/附件、数据库结构、Joplin 全局设置（`ui.layout` 等）、其它插件
  - 重建索引只调用 `GET /notes`，诊断日志 `notes-explorer.log` 不删除

### 5.12 进度与取消（v0.7.3）

- 后端通过 `task:progress` 事件广播：
  `{ taskId, label, current, total, done, error?, cancelMethod? }`
- 覆盖：索引构建（复用 `index:status`）、重复扫描（两阶段：读大小 / 算哈希）、改链、清理
- 前端 Shell 底部统一状态条：百分比进度、错误态、2 秒后自动隐藏；
  带 `cancelMethod` 的任务显示「取消」按钮
- 重复扫描支持取消（`resources.cancelScan`），循环内定期检查标志；取消保留旧结果
- 广播节流：每 150ms 或每 N 项一次，避免事件风暴

### 5.13 后续可扩展功能（不在上述里程碑范围）

- 标签浏览器与标签反链（复用 `TreeList`）
- 孤立笔记 / 断链报告
- 「相关笔记」（共享出链数排序）
- 导出大纲为 Markdown / 复制反链为引用块
- 链接自动补全（编辑器 content script）
- 图谱导出 SVG / PNG、时间轴回放

---

## 6. 面板与消息协议（v1）

### 6.1 面板生命周期

```
onStart:
  panel = await panels.create('notes-explorer')
  await panels.addScript(panel, './webview.js')
  await panels.addScript(panel, './webview.css')   // 无 addCss，CSS 也走 addScript
  await panels.setHtml(panel, shellHtml)           // 只注入一次
  panels.onMessage(panel, handleRequest)           // RPC 入口
  panels.postMessage(panel, { type:'boot', features, settings, status })
```

面板初次注入前的事件先入队（`pendingEvents`，上限 200 条），`boot` 后批量 flush，避免竞态丢事件。

### 6.2 协议

统一信封，双向都带 `v`，未知 `v` / 未知 `method` 返回错误但不崩溃（前后端可独立演进）。

```ts
// 前端 → 后端
{ v:1, id:'r-42', feature:'backlinks', method:'getBacklinks', params:{ noteId, filter } }
// 后端 → 前端（应答）
{ v:1, id:'r-42', ok:true, result:{ groups, outgoing, unresolved } }
{ v:1, id:'r-42', ok:false, error:{ code:'NOT_INDEXED', message } }
// 后端 → 前端（事件推送）
{ v:1, type:'event', topic:'note:selected', payload:{ noteId, title } }
{ v:1, type:'event', topic:'outline:updated', payload:{ noteId, headings } }
{ v:1, type:'event', topic:'index:status', payload:{ state:'building', progress:0.42 } }
```

| method | 方向 | 说明 |
|---|---|---|
| `boot` / `features.list` | 后端推送 / 前端拉取 | Tab 元数据由后端 registry 生成 |
| `outline.get` | 前端→后端 | 返回标题树（也由事件推送增量） |
| `backlinks.get` | 前端→后端 | 入链/出链/未解析 |
| `tree.getChildren` | 前端→后端 | 目录树懒加载（folder 的子笔记本 + 子笔记） |
| `tree.getFolders` / `tree.refresh` | 前端→后端 | 全量笔记本结构 / 强制刷新 |
| `tree.reveal` | 前端→后端 | 返回当前笔记的祖先链 + 目标节点，用于定位 |
| `tree.search` | 前端→后端 | 全库搜索（过滤框增强） |
| `graph.get` | 前端→后端 | 子图数据 `{ nodes, edges }`（M5） |
| `mentions.get` | 前端→后端 | 未链接提及分组（M4） |
| `nav.openNote` | 前端→后端 | `openItem` 封装 |
| `nav.scrollToHeading` | 前端→后端 | 三级回退跳转 |
| `index.status` / `index.rebuild` | 前端→后端 | 状态与手动重建 |
| `settings.get` / `settings.set` | 前端→后端 | 面板内快捷设置 |
| `ui.state.save` | 前端→后端 | 记住 Tab、折叠状态（存 settings） |

**约定**：面板宽度小，所有事件 payload 控制在 KB 级；超过 500 条反链时启用自研 `VirtualList`（行高固定 + 可视区渲染）。

---

## 7. 命令 / 菜单 / 工具栏 / 设置

### 7.1 命令

| 命令 | 说明 |
|---|---|
| `explorer.togglePanel` | 显示/隐藏面板 |
| `explorer.showFeature` | 参数 `{ featureId }`，切换 Tab 并显示面板 |
| `explorer.revealCurrentNote` | （M3）在目录树中展开并定位当前笔记 |
| `explorer.refreshTree` | （M3）强制刷新目录树 |
| `explorer.copyBacklinks` | 复制当前笔记反链为 Markdown 列表 |
| `explorer.rebuildIndex` | 重建链接索引 |
| `explorer.showMentions` | （M4）切到反链面板的「未链接提及」分组 |
| `explorer.showGraph` | （M5）打开图谱（`views.dialogs`） |
| `explorer.openInDialog` | 当前 Feature 以独立对话框打开 |

### 7.2 菜单（自动从 registry 生成，便于扩展）

- `Tools > Notes Explorer >` 子菜单：面板开关、各 Feature、重建索引
- `View > Notes Explorer`：切换面板
- 编辑器右键菜单（`editorContextMenu`）：`在反链中查看`、`复制为链接`
- 工具栏（`NoteToolbar`）：开关按钮 + 图标

### 7.3 设置项（`registerSection('notesExplorer', ...)`）

| key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `tree.showNoteCount` | Bool | true | 目录树显示笔记数量（端点不支持则自动隐藏） |
| `tree.autoRevealOnOpen` | Bool | true | 首次打开面板时自动定位当前笔记 |
| `tree.sortBy` | String | `default` | `default` / `title` / `updated` |
| `toc.maxLevel` | Int | 6 | 大纲最大层级 |
| `toc.hideEmpty` | Bool | false | 笔记无标题时隐藏空状态 |
| `ui.toc.collapsed` | Array | `[]` | 大纲折叠状态（按笔记 id 或全局） |
| `backlinks.includeSelf` | Bool | false | 是否显示自引用 |
| `backlinks.contextLength` | Int | 160 | 上下文片段长度 |
| `backlinks.sortBy` | String | `updated` | `updated` / `count` |
| `mentions.enabled` | Bool | true | 是否计算未链接提及（M4） |
| `mentions.minTitleLength` | Int | 2 | 参与匹配的标题最小长度 |
| `mentions.aliases` | String | `{}` | 别名映射 JSON（`{"<noteId>":["alias"]}`） |
| `graph.maxNodes` | Int | 2000 | 超过则默认走子图模式（M5） |
| `graph.defaultDepth` | Int | 1 | 默认跳数（1 / 2） |
| `index.persist` | Bool | true | 是否落盘缓存（桌面） |
| `index.excludeFolderIds` | Array | `[]` | 不索引的笔记本（如模板库） |
| `index.autoRebuildOnSync` | Bool | true | 同步后自动重建 |
| `ui.activeFeature` | String | `outline` | 上次打开的 Tab |
| `ui.tree.expanded` | Array | `[]` | 目录树展开状态（上限 200） |

---

## 8. 性能、可靠性与安全

| 关注点 | 方案 |
|---|---|
| 全量扫描耗时 | 分页 100、并发 4、`fields` 最小化、按 `updated_time` 顺序、可取消；5k 笔记目标 < 5 s |
| 与同步争抢 | 索引任务低优先级串行队列；同步中暂停；`onSyncComplete` 后延迟 3 s 启动 |
| UI 卡顿 | 面板不重复 `setHtml`；大列表虚拟滚动；事件合并（`requestAnimationFrame` 批量 apply） |
| 内存 | `body` 解析后立即释放；`context` 截断存储；索引条数上限保护（如单笔记 > 2000 链接时截断并提示） |
| 数据一致性 | 索引读操作与增量更新串行化（单线程 + 队列）；每次广播带 `indexVersion`，前端丢弃过期响应 |
| 隐私 | 索引只存本地 `dataDir`，不上传；设置里提供「清除索引」 |
| 失败隔离 | Feature 抛错只影响该 Tab，Shell 显示错误条 + 重试；RPC 统一 try/catch 包装 |
| 版本兼容 | 协议带 `v`；索引带 `schemaVersion`；manifest 设 `app_min_version: "3.7.0"` |

### 8.1 数据只读保证（强约束）

任何新增功能都必须满足以下不变量，违反即视为缺陷：

1. **浏览不写用户数据**：浏览类功能不调用 `joplin.data.post/put/patch/delete`。
   管理类功能只在用户显式操作后写入，且每次破坏性操作都必须经过确认框（见下表）。
2. **不改数据库结构**：不直接访问 SQLite，不建表、不加列、不建触发器。
3. **不改笔记正文**：不调用 `editor.setText` / `insertText` / `replaceSelection`；编辑器只做导航
   （`openItem`）与滚动（`scrollToHash` / `editor.scrollToText`）。
4. **读取只用官方 API**：`joplin.data.get`、`joplin.workspace`、`joplin.settings.values`。

允许的写入（完整清单）：

| 位置 | 内容 | 清除方式 |
|---|---|---|
| `plugin-data/io.github.cs4375.notes-explorer/index.v1.json` | 链接索引缓存：笔记 id/标题、链接与提及的上下文片段（≤300 字符）、标签/附件目录；不含正文全文 | 关闭 `index.persist` 或删除文件 |
| `plugin-data/io.github.cs4375.notes-explorer/notes-explorer.log` | 诊断日志：笔记 id、数量、错误信息 | 删除文件 |
| `plugin-io.github.cs4375.notes-explorer.ui.activeFeature` | 上次打开的 Tab | 卸载插件（Joplin 清理） |
| `plugin-io.github.cs4375.notes-explorer.ui.toc.collapsed` | 大纲折叠状态 | 同上 |
| `plugin-io.github.cs4375.notes-explorer.ui.tree.expanded` | 目录树展开状态 | 同上 |
| `plugin-io.github.cs4375.notes-explorer.ui.trash.collapsed` | 回收站/历史折叠状态 | 同上 |

管理类写入（仅显式操作，全部经确认）：

| 操作 | API / 命令 | 确认 |
|---|---|---|
| 恢复回收站笔记 | `PUT /notes/:id { deleted_time: 0 }` | 点击即执行（可逆） |
| 永久删除笔记 | `DELETE /notes/:id?permanent=1` | 二次确认 |
| 清空回收站 | 命令 `emptyTrash` | Joplin 自带确认 |
| 恢复历史版本 | 命令 `restoreNoteRevision` | 二次确认（当前内容先存为历史） |
| 删除历史 | `DELETE /revisions/:id` / `DELETE /notes/:id/revisions` | 二次确认 |
| 删除附件 | `DELETE /resources/:id` | 二次确认 |
| 仅合并引用 | `PUT /notes/:id { body }` | 预检全部引用笔记 + 二次确认 |
| 合并引用并删除 | `PUT /notes/:id { body }` + `DELETE /resources/:id` | 预检全部引用笔记 + 二次确认 |

**所有破坏性操作都必须经过 `adapter.confirm()`**；`emptyTrash` 额外复用 Joplin 自身的确认框（共两次）。
只读操作（预览、在 Joplin 中打开回收站笔记、扫描重复）不弹确认。

核查方法（每次发版前执行）：

```bash
grep -rn "joplin\.data\.\(post\|put\|patch\|delete\)" src/   # 期望：只命中 src/adapter/JoplinAdapter.ts（管理操作）
grep -rn "sqlite\|database\.sqlite" src/                        # 期望：无输出
grep -rn "setText\|insertText\|replaceSelection" src/           # 期望：无输出
```

运行时核查：

- `plugin-data/<pluginId>/` 只应包含 `index.v1.json`、`notes-explorer.log`；
- `settings` 表只应有上述 3 个插件命名空间键；
- `sqlite_master` 中不应出现插件相关表 / 触发器；
- `notes` / `folders` 表结构保持 Joplin 原始列（32 / 15 列）。

### 8.2 自动删除策略（只读取并展示，不修改）

| 数据 | 默认保留 | 触发时机 | 判定与行为 |
|---|---|---|---|
| 回收站 | `trash.ttlDays`（默认 90，1–300） | 启动时一次 + 每 18 小时 | `deleted_time` 超期 → 永久删除；回收站中的**空笔记本**顺带删除；受 `trash.autoDeletionEnabled` 控制 |
| 历史版本 | `revisionService.ttlDays`（默认 90） | 启动后约 4 秒 + 每 10 分钟 | `item_updated_time` 超期 → 旧版本先合并为基线再删除；受 `revisionService.enabled` 控制 |
| 未引用附件 | 同 `revisionService.ttlDays`（默认 90） | 启动后约 30 秒 + 每 4 小时 | `note_resources` 无关联且 `last_seen_time` 超期 → 删除；被引用的附件永不自动删除；API 不暴露 `last_seen_time`，面板显示最早可能时间 |
| 回收站中的附件 | 先随笔记回收站期限（默认 90 天） | 笔记被永久删除后，下一次资源维护 | 笔记删除 → 附件失去关联 → 按附件 TTL 清理；因此**不会与笔记同时删除**，面板显示两段时间 |

面板在每一条数据上展示到期时间/剩余天数，并在底部展示上述策略；插件**不修改**这些设置，
也不代替 Joplin 执行清理（「清空回收站」「清理未引用」都是用户显式操作）。

---

## 9. 里程碑与验收

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| **M0 骨架** | 官方 webpack 配置 + `extraScripts`、manifest、面板创建、RPC 往返、Feature 注册表、设置注册 | 面板显示 "Hello"，按钮点击经 RPC 返回；`npm run dist` 产出可安装 `.jpl` |
| **M1 大纲** | `OutlineBuilder` + `OutlineView` + 三级跳转回退 + 过滤/层级/折叠 + 空状态 + 加密降级 | 任意笔记标题树正确；点击在「编辑器/预览」两种模式下都能定位；代码块/行内代码/front matter 内的 `#` 不误判；重复标题 slug 递增正确 |
| **M2 反链** | `LinkParser` + `LinkIndex` + 全量/增量索引 + `BacklinksView` + 点击跳转 + 索引状态 | 手写 A→B 链接后，B 的反链 1 s 内出现；删除/修改链接后消失；重启后缓存命中不重扫 |
| **M3 目录树** | `NotebookTree` 数据层（folders + `folders/:id/notes`）+ `TreeList` 树组件 + 懒加载 + 展开状态持久化 + 定位当前笔记 + 过滤/全库搜索 + 请求代次校验 | 深层级笔记本正确展开；点击笔记切换；重启后展开状态恢复；「定位当前笔记」一次点中；10k 笔记库首屏 <300 ms；抛错不白屏 |
| **M4 未链接提及** | Aho-Corasick 匹配器 + 区间剔除 + 反链面板分组 + 一键转链接 | 未加链接的标题出现能被列出；代码块/已链接/短标题不误报；1 万笔记匹配 <1 s |
| **M5 图谱** | `GraphFeature` + `views.dialogs` 承载 + Canvas 力导向 + 缩放/拖拽/hover/点击 + 规模保护 | 1 跳子图 <300 ms 出图；2000 节点不卡死；点击节点打开对应笔记 |
| **M6 回收站 / 历史 + 附件** | `TrashFeature`（含到期倒计时、恢复、永久删除、历史版本）+ `ResourcesFeature`（未引用检测、批量清理）+ 管理类写入确认 | 回收站显示精确到期时间；超过保留期的条目在启动时由 Joplin 删除（实测验证）；恢复后笔记回到原笔记本；附件统计与引用数正确 |
| **M7 扩展验证（可选）** | 新增一个示例 Feature（如「标签树」复用 `TreeList`）走完 3 个文件流程 | 不改动 Shell/协议即可上线新 Tab，验证扩展性 |

**测试策略**

- 单测（Node `node:test` + tsc，共 69 例）：`OutlineBuilder`、`LinkParser`、`LinkIndex`、`NotebookTree`、
  `MentionMatcher`/`MentionScanner`、`GraphBuilder`、`retention`（到期时间 / 剩余天数 / 大小格式化）、`resourceSummary`。
- 集成：`JoplinAdapter` 假实现 + 内存 fs，跑「全量索引 → 增量 → 落盘 → 重载」。
- 手工清单：10 种笔记样本（含表格、代码块、加密笔记、回收站、1 万字符长笔记、多链接 hub 笔记）。

---

## 10. 风险与已确认决策

**风险**

1. `notes` 端点是否默认包含回收站、`has_more` 语义需在 3.7.x 实测；`folders/:id/notes` 是否支持 `fields`/`order_by` 也需实测。
2. 目录树刷新依赖「节流校验」，笔记本频繁增删时最多延迟 ~5 s 才反映（无 folder 事件 API，属可接受折中）。
3. 反链/提及跳转「精确到行」依赖 `editor.scrollToText` 的文本唯一性；重复文本可能滚到第一处 → 退化为「只打开笔记」。
4. 加密（E2EE）笔记无法解析正文，功能上必须明确降级。
5. 面板无标题/图标 API，用户可能分不清多个面板 → 坚持单面板 + Tab。
6. **未链接提及误报**是最大质量风险（短标题、通用词如「笔记」「TODO」）→ 最小长度 + 白名单 + 「可能误报」标注；宁可少报也不多报。
7. 图谱性能：全库 >2000 节点走子图模式；布局放 Worker，失败则分帧；极端情况降级为静态布局。
8. 仅桌面：`platforms: ["desktop"]`；webview 内禁止 `require`；缓存写入依赖桌面端 `fs`（`joplin.fs` 只有 `archiveExtract`）。
9. **回收站超期条目会在 Joplin 启动时被永久删除**，面板可能来不及显示「已过期」状态 —— 属 Joplin 预期行为，UI 已说明。
10. 附件「未引用」基于本插件链接索引，可能与 Joplin 的 `note_resources` 短暂不一致 → 删除前必须确认，且删除失败会被忽略并记录。

**已确认的决策**

1. 「查看目录」= **A 笔记大纲** → M1；反链 → M2；笔记本目录树 B → M3。
2. **仅桌面端**，不做移动端。
3. 前端**不引入 UI 框架**，跟随官方模板的原生 TypeScript（§3.1）。
4. **需要未链接提及** → M4（算法见 §4.5）。
5. **需要图谱视图** → M5（Canvas + dialogs，见 §5.7）。

---

## 11. 实现备注（M0 / M1 落地后）

实际实现与设计基本一致，以下几点是落地时才确认的细节：

1. **webview 脚本必须输出 IIFE**：Joplin 用经典 `<script src="...">` 加载 webview 脚本，
   官方 webpack 模板给 `extraScripts` 的 `libraryTarget: 'commonjs'` 会在 webview 里引用不存在的
   `module`。本项目只改这一处（`target: 'web'` + 去掉 library 配置）。
2. **标题锚点名以 `markdown-it-anchor@5.3.0` 为准**，而不是 Joplin 的 `headerAnchor` 规则：
   `id = uslug(text)`，重复时依次为 `<slug>-2`、`<slug>-3`（起点 2）。
3. **面板在布局中的 key 为 `plugin-view-<pluginId>-<viewId>`**，可用于测试时预先注入
   `ui.layout`，让面板在启动时自动显示。
4. **`scrollToHash` 不返回失败**：因此只在标题文本于笔记中唯一时才追加
   `editor.scrollToText` 回退，避免重复标题被滚到错误位置。
5. **端到端验证**：用 `--profile /tmp/xxx --alt-instance-id xxx` 启动独立实例，
   配合 `--remote-debugging-port` 通过 CDP 读取面板 iframe 的 DOM（面板 iframe 与主窗口同为
   `file://`，可直接 `contentDocument` 访问），无需污染用户数据。webview 会发送
   `app.clientReport` 诊断消息，写入 profile 的 `log.txt`。
6. **插件 → webview 的消息是包装过的**：Joplin 在把消息交给 `webviewApi.onMessage` 之前会包一层
   `{ message: <content> }`（见 app-desktop `useWebviewToPluginMessages`）。若不拆包，所有推送事件都会
   被当成非法消息静默丢弃，表现为「面板只在启动时取一次状态，之后永远停在『未选择笔记』」。
   v0.1.1 已修复，并补充了自愈机制：选中笔记时主动拉取状态、启动后补拉一次、无笔记时最多轮询 20 次、
   工具栏「刷新」按钮。
7. **链接索引的反向表保留「指向已删除笔记」的引用**，使它们出现在「未解析」分组；
   全量重建时会自然清理。单篇失效（笔记被删）通过 `noteById` 返回 `null` 触发 `removeNote`。
8. 链接上下文片段在段落边界处截断（空行或标题行），避免把上一节的标题混进引用上下文。
9. **Joplin data API 的 `limit` 上限为 100**（超过会抛 `Limit out of bond`）。
   目录树的笔记分页与索引分页都按 100 请求，并在前端提供「加载更多」。
10. 目录树从设置恢复展开状态时，必须**补拉已展开笔记本的笔记**（`hydrateExpanded`），
   否则重启后只显示空文件夹。
11. **未链接提及需要「全部标题」先于正文扫描**，因此全量构建改为两遍：
    先只取元数据（无 body）建 Aho-Corasick 自动机，再分页取正文做匹配。
    同名标题直接跳过（归属不明的误报比漏报更糟）。
12. **图谱边按无向去重**（A→B 与 B→A 只画一条），子图由 `buildGraph` 纯函数生成，
    前端只负责布局/绘制，因此平移缩放不产生 RPC。实际实现放在面板 Tab 内而非 dialog。
13. 图谱按 Obsidian 的用法增强：跳数 1/2/3/5 + 全库、全库可含孤立笔记、前端本地过滤、
    按笔记本着色、自动适配视图；大图用网格分桶斥力（O(n)）与批量描边，最大节点数默认 2000（上限 5000）。
14. 图谱对标 Obsidian：节点类型扩展为**笔记 / 标签 / 附件**。
    标签通过 `GET /tags` + `GET /tags/:id/notes` 建立关联（按标签遍历，避免按笔记 N+1）；
    附件通过 `GET /resources` 建立目录，正文里的 `:/<resourceId>` 即视为附件边。
    边保留真实方向（用于箭头），布局按无向处理；局部图可按 双向/出链/入链 过滤。
15. **数据只读性在 M0–M6 中始终保持**：所有读取走 `joplin.data.get` / `joplin.workspace`；
    写入仅限插件数据目录与插件命名空间设置。新增功能必须先通过 §8.1 的核查命令。
16. 回收站/历史与附件管理器（M6）：
    - 回收站用 `GET /notes?include_deleted=1` 列出，按 `trash.ttlDays` 计算**精确到期时间**；
      恢复用 `PUT deleted_time=0`（先检查父笔记本是否也被删除），永久删除用 `DELETE ?permanent=1`。
    - 历史版本用 `GET /revisions` 分页后在本地按 `item_id` 过滤（API 无按笔记过滤），
      恢复用 `restoreNoteRevision`，删除用 `DELETE /revisions/:id` 或 `DELETE /notes/:id/revisions`。
    - 附件用 `GET /resources`（含大小）+ 链接索引的引用计数；「未引用」判定基于索引，
      可能与 Joplin 的 `note_resources` 有短暂偏差，所以删除前有确认框与提示。
    - **超期的回收站条目通常在 Joplin 启动时就被删除**，因此「已过期」状态很少能被看到；
      这是 Joplin 的行为，UI 已明确说明。
17. **插件子菜单不能包含 separator**：Joplin 3.7 的 `createPluginMenuTree` 对非 submenu 项
    一律调用 `commandToMenuItem(commandName)`，separator 的 `commandName` 为 undefined 会抛
    `Command not found: undefined`，导致整个子菜单不显示。因此菜单保持平铺（无分隔线），
    并且必须**先注册所有命令，再创建菜单**。
18. **附件引用的三级分类**必须在删除前计算：正常引用、仅回收站引用、未引用。
    回收站笔记不进入全局索引，因此扫描 `include_deleted=1` 的正文单独维护引用集合；
    否则「仅被回收站引用」的附件会被误判为未引用并删除，恢复笔记后断链。
18. **合并引用并删除**采用两阶段提交：先读取所有引用笔记并检查锁定/加密，
    全部可改才写正文（`PUT /notes/:id { body }`），最后删除资源；任一步失败都保留文件。
20. **独立窗口**没有官方 API 支持：`views.dialogs` 是应用内模态层（且不支持 RPC），因此改用
    `window.open` + 同源 `postMessage` 桥接面板的 `webviewApi`。实现要点见 §5.10。
21. 已实现文件：`src/index.ts`、`src/adapter/`、
   `src/core/{slug,OutlineBuilder,markdownScan,LinkParser,LinkIndex,LinkIndexer,NotebookTree,MentionMatcher,MentionScanner,GraphBuilder,snippet,retention,resourceSummary}.ts`、
   `src/features/{Feature,registry,TocFeature,BacklinksFeature,NotebookTreeFeature,GraphFeature,TrashFeature,ResourcesFeature}.ts`、
   `src/persistence/IndexStore.ts`、`src/panel/{PanelManager,protocol}.ts`、
   `src/webview/**`（含 `popout.ts`）、`test/{outline,linkParser,linkIndex,notebookTree,mentions,graph,retention,resources}.test.ts`（75 个用例）。
