# Notes Explorer（Joplin 插件）

一个可扩展的「笔记导航 / 关系浏览 / 数据治理」侧边面板：**大纲 · 反链 · 目录树 · 图谱 · 回收站 · 附件 · 同步历史**（对标 Obsidian）。
设计文档见 [DESIGN.md](./DESIGN.md)。当前版本 **v0.7.11**。
> 仓库中的插件 id 使用占位符 `io.github.cs4375.notes-explorer`；
> 发布前运行 `node scripts/set-identity.mjs --user <your-github-user>` 替换（见 [docs/PUBLISHING.md](./docs/PUBLISHING.md)）。

> ## 🔒 数据安全：**默认只读；管理操作需显式确认**
>
> - **浏览类功能全部只读**：笔记、笔记本、标签、附件不会被自动创建/修改/删除
> - **不改动** Joplin 数据库结构（不建表/列/触发器，不直接读 `database.sqlite`），不写入笔记正文
> - 新增加的回收站/附件管理：**只有你点击「恢复 / 永久删除 / 清理」才会写入**，且破坏性操作都有二次确认
> - 唯一自动写入：插件自己的数据目录（索引缓存 + 诊断日志 + 同步历史/基线快照）与 3 个插件命名空间设置
>
> 写入清单与核查方法见「🔒 数据安全」章节；清理时间见下方「⏳ 自动删除策略」。

## ⏳ 自动删除策略（重点）

四个入口的清理规则来自 Joplin 自身，插件只读取并**在界面上标注**（不会替你改这些设置）：

| 数据 | 默认保留 | 什么时候自动删除 | 判定条件 |
|---|---|---|---|
| **回收站** | **90 天**（1–300，可设置关闭） | **Joplin 启动时**执行一次，之后**每 18 小时**再执行 | `deleted_time` 超过保留期 → 永久删除；回收站里的**空笔记本**才会被顺带删除 |
| **历史版本** | **90 天**（可设置关闭） | 启动后约 4 秒执行，之后**每 10 分钟**整理 | `item_updated_time` 超过保留期 → 旧版本会先**合并成基线**再删除，所以历史不会一次性全消失 |
| **未引用附件** | **90 天**（跟随历史保留天数） | 启动后约 30 秒执行，之后**每 4 小时**检查 | 没有任何笔记关联（`note_resources`）且 `last_seen_time` 超期 → 删除；**被引用的附件永不自动删除** |
| 索引缓存 / 日志 | 不限 | 不会自动删除 | 可在设置关闭 `index.persist` 或手动删除 |

> 因此：超过保留期的回收站条目，可能在你打开面板前就已被 Joplin 在启动时永久删除（这是 Joplin 的行为，不是插件删除的）。

## 已实现（M0 – M6）

面板为单面板 + 内部 Tab：**大纲** / **反链** / **目录** / **图谱** / **回收站** / **附件** / **同步历史**。

### 大纲（M1）

- 当前笔记的标题树：层级、折叠、过滤、层级切换、标题计数
- 点击标题跳转（三级回退）：
  1. `scrollToHash(slug)`（编辑器 / 预览都支持）
  2. `editor.scrollToText({ text })`（仅当标题文本在笔记中唯一时启用）
  3. `openItem(':/<id>#<slug>')` 由 Joplin 自行处理
- slug 与 Joplin 渲染完全一致（`@joplin/fork-uslug` + markdown-it-anchor 5.x 的 `-2`/`-3` 去重规则）
- 解析时跳过代码块、行内代码、YAML front matter、HTML 注释

### 反链（M2）

- 链接解析：`[x](:/id)`、`[x](joplin://id)`、裸链接、引用式链接（`[x][ref]` + `[ref]: :/id`），支持 `#anchor`
- 全量索引（后台、分页）+ 单篇增量更新（编辑后 ~0.6s）+ 同步后自动重建
- 反链面板：引用方（来源笔记 / 上下文片段 / 笔记本路径 / 行号）、出链、未解析链接
- 点击引用 → 打开来源笔记并定位到对应行；点击出链 → 打开目标笔记
- 索引状态（笔记数 / 链接数 / 未解析数 / 更新时间）与手动「重建索引」
- 索引缓存到磁盘（`plugin-data/<id>/index.v1.json`），启动即可用，随后后台刷新

### 目录树（M3）

- 全部笔记本 / 子笔记本的层级树，按标题排序，显示已加载的笔记数量
- 懒加载：展开笔记本时才请求其笔记（每页 100 条，可分页「加载更多」）
- 点击笔记本展开并选中；点击笔记直接打开
- 当前笔记高亮；「⌖」一键展开祖先并滚动定位（打开面板时可自动定位，可关）
- 展开状态持久化（`ui.tree.expanded`），重启后自动恢复并补拉笔记
- 过滤框匹配笔记本名与已加载的笔记名；「↻」刷新目录

### 未链接提及（M4，反链面板内）

- Aho-Corasick 多模式匹配：一次构建，O(文本) 扫描
- 标题 + 别名（`mentions.aliases` JSON）都参与匹配；规范化（NFKC / 小写 / 空白）
- 拉丁标题要求词边界（`TOC` 不会匹配 `TOCTOU`，但 `TOC说明` 会），CJK 直接子串匹配
- 自动排除：链接语法、行内代码、代码块、front matter、HTML 注释、自引用
- 同名标题（歧义）直接跳过，避免错误归属；可通过「标题最小长度」进一步降噪

### 图谱（M5，对标 Obsidian）

- **节点不限于笔记**：笔记 / **标签** / **附件（资源）** 都会成为节点（可分别开关）
- **范围**：1 / 2 / 3 / 5 跳局部图，或「全库」；全库可**包含孤立笔记**
- **方向**：局部图支持「双向 / 出链 / 入链」三种遍历方式；可显示**箭头**
- **筛选**：标签、附件、孤立、箭头四个开关 + 关键字实时过滤（显示 `命中/总数` 与类型统计）
- **着色与图例**：笔记按笔记本自动配色，标签为青绿菱形、附件为橙色方块，当前/根/邻居高亮
- **布局**：Canvas 2D 自绘力导向布局（零依赖）；大图使用网格分桶斥力（O(n) 而非 O(n²)）
- **交互**：滚轮缩放、拖拽平移、拖拽节点、悬停高亮邻居与标签、单击笔记打开、`⤢` 适配视图
- **大图性能**：节点半径按度数开方增长；边用单条路径批量描边；>1200 节点只给高度数节点画标签
- **规模保护**：按 `graph.maxNodes`（默认 2000，上限 5000）按连接数优先截断并提示

### 回收站与历史（M6）

- 回收站列表：**笔记本与笔记都会显示**，包含标题、原笔记本（笔记本为上级路径）、删除时间、**自动删除倒计时与精确日期**（已过期标红）
- **排序**：回收站默认 **最快删除优先**（`到期时间 ↑`）；也可切「最晚删除、最近删除、最早删除、标题 A→Z」；
  历史按笔记分组，默认 **最快删除优先**（最早版本在前），可切换最晚删除优先
- **折叠**：回收站、历史以及**每篇笔记的历史分组**均可点击标题折叠/展开，状态持久化（`ui.trash.collapsed`），重启后恢复
- **直接查看**：
  - 点击标题 → 在面板内展开只读预览（Markdown 源码前 4000 字符，可再次点击收起）
  - 👁 → 直接在 Joplin 中打开该回收站笔记（走 `openItem`，大纲/反链会同步并显示「回收站」提示）
- 「恢复」一键还原（所属/上级笔记本也在回收站时会提示先恢复笔记本）；恢复笔记本会连同**子笔记本与其中笔记**一起还原；「永久删除」需二次确认
- 永久删除笔记本会连同其所有子笔记本与笔记一起删除（由 Joplin 级联处理）
- 顶部「清空回收站」：本插件先确认一次，随后 Joplin 命令还会再确认一次
- 历史版本：**无需选中笔记**，直接列出全部笔记的历史；默认按 **最快被整理/删除的时间** 排序，把最接近自动整理的版本放在最前，便于人工确认是否处理；恢复版本会覆盖该笔记当前内容（需确认），删除单版本/全部历史同样需确认
- 底部常驻策略说明：保留天数、清理触发时机

### 附件管理（M6 + v0.7.0）

- 列表：大小 / 类型 / 更新时间 / **引用分级** / 引用它的笔记（可跳转，含行号与上下文）
- **排序**：默认 **最快清理优先**，把最接近自动清理的附件放在最前，便于人工确认是否处理；
  也可切「最晚清理、清理风险、体积最大/最小、更新时间、重复最多、标题 A→Z」
- **布局**：筛选、排序集中在顶部工具栏；每行优先显示清理倒计时徽章，再显示引用分级、体积/类型/更新时间和引用笔记，减少重复文字
- 引用分级（决定能否清理）：

| 分级 | 含义 | 能否删除 | 自动清理 |
|---|---|---|---|
| 已引用 | 至少 1 篇**正常笔记**引用 | 否（只能「合并引用并删除」） | 不会 |
| 仅被回收站引用 | 只有**回收站里的笔记**引用 | 会提示断链风险后才能删 | 不会立即清理：等关联笔记到期被永久删除后，附件才变为未引用，再按资源清理周期删除（见下） |
| 未引用 | 正常笔记与回收站笔记都不引用 | 是（安全） | 超过保留期后由 Joplin 清理 |

- **重复检测**：读取磁盘文件实际内容计算 SHA-256（同尺寸预筛也用实际文件大小）；缺失或 >128MB 跳过
- **重复分组详情**：每组列出所有副本，并显示
  - 建议保留的副本（优先保留被引用的；否则保留回收站引用的；再否则保留最新的）
  - 每个副本的引用位置（笔记标题 · 行号，悬浮显示上下文；回收站引用单独标注）
  - 安全可删数量与可释放空间
- **清理安全副本**：只删除「未引用」副本，每组保留一个；不触碰任何引用
- **合并引用（两种模式）**，针对仍被引用的副本：
  - **仅合并引用**：只把引用改到保留副本，**旧附件保留**（之后可自行删除）
  - **合并引用并删除**：改链成功后删除旧附件
  - 两者都会：
    1. 预检所有引用该副本的笔记：锁定/加密/找不到引用 → **整体中止，不修改任何笔记**
    2. 逐篇读取最新正文，把 `:/oldId`、`joplin://oldId` 改为保留副本的 id
    3. 任一笔记改链失败 → 保留旧附件（删除模式下不删）
    4. 修改笔记正文（Joplin 历史记录仍可找回旧版本）
- **合并引用报告**：完成后在面板顶部显示
  - 旧 → 新文件名、影响笔记数 / 引用处数、是否删除旧附件、失败数
  - 每篇笔记：行号 + `- 修改前` / `+ 修改后` 的逐行对比（可点击打开笔记）
- **回收站与附件清理的先后关系**（重要）
  1. 回收站笔记到期 → Joplin 在启动/每 18 小时清理时**永久删除笔记**
  2. 笔记删除后，其附件失去关联，进入「未引用」状态
  3. 附件随后由 Joplin 的资源维护（启动后约 30 秒 + **每 4 小时**）按 TTL 删除
  - 因此附件**不会**和笔记同一时刻消失；面板会显示：
    - 每个回收站引用笔记的**永久删除时间**
    - 附件的「最早清理时间」= 最早一篇引用它的回收站笔记的删除时间（之后的下一次资源清理）
- **边界情况**
  - 同一内容但不同扩展名/mime → 仍判定为重复（按字节比较）
  - 仅出现在代码块/行内代码里的 `:/id` 不会被当作引用（解析器会跳过代码），删除前请确认
  - 回收站笔记无法改链（不可编辑），只会提供「删除（有断链风险）」选项
- 过滤器：全部 / 未引用 / 已引用 / 回收站引用 / 重复
- **折叠**：「重复分组」整段与每个分组均可折叠，方便副本很多时查看

### 同步历史（v0.7.10）

- **记录范围**：只记录 Notes Explorer 运行期间的同步；Joplin 插件 API 不提供历史同步日志，安装/启动前的同步无法回溯
- **记录内容**：同步开始/结束时间、耗时、是否有错误，以及各类型变化计数与变化列表
- **耗时**：插件启动时可能错过 `onSyncStart`；此时耗时会显示「—」，不会把上次快照时间误当成同步开始时间
- **检测类型**：笔记、笔记本、标签、附件、历史版本（revisions）
- **变化检测**：拿「上一次同步完成后保存的轻量快照」与本次同步完成后的快照对比，因此同步前的本地新增/修改/删除也会计入本次同步历史：
  - 新增、更新、移入回收站、从回收站恢复、永久删除
  - 笔记：标题 / 所属笔记本 / 更新时间 / 回收站状态
  - 笔记本：标题 / 上级路径 / 更新时间 / 回收站状态
  - 标签、附件：标题 / 更新时间；附件额外记录类型与大小
  - 历史版本：版本时间与对应笔记
- **无法区分来源**：Joplin 不提供变更来源，只显示「自上次同步以来的变化」，不标记为“来自其他设备”
- **基线**：插件启动时自动初始化/补全快照；从 0.7.9 升级时会保留笔记基线并补齐其他类型。若初始化失败，会话会标记「基线缺失」并写明缺失类型
- **排序 / 筛选**：默认最新同步优先，可切最早优先、变化最多优先、有错误优先；可筛选全部 / 有变化 / 有错误 / 无变化
- **存储**：最多保留 50 次同步，每次最多 200 条变化；只写插件数据目录，可手动清空同步历史
- 点击笔记变化条目可直接在 Joplin 中打开对应笔记
- **无法列出**：Joplin 内部同步项（设置、master key、sync info 等）未通过插件数据 API 暴露

### 回收站 / 历史笔记在各功能中的行为

| 功能 | 对回收站笔记的处理 |
|---|---|
| 大纲 | 若当前笔记在回收站，仍可解析，计数前显示「回收站 ·」 |
| 反链 / 未链接提及 | 回收站笔记**不参与索引**（正向/反向都不出现）；选中回收站笔记时显示提示 |
| 目录树 | 已删除的笔记本/笔记不显示（API 默认过滤 + 本地过滤） |
| 图谱 | 基于索引 → 不包含回收站笔记及其标签/附件边 |
| 回收站 / 历史 | 回收站显示笔记本与笔记及精确到期时间；历史按笔记分组列出**全部笔记**的历史；恢复后内容重新参与索引（增量或全量重建） |
| 附件管理 | 回收站引用单独计数，不算「未引用」，不提供安全删除 |
| 重复检测 | 回收站引用会阻止该副本被判定为「安全」；建议保留顺序：已引用 > 回收站引用 > 最新 |
| 独立窗口 | 与面板一致（共享同一份状态与索引） |

> 历史版本会按笔记分组展示**所有笔记**的历史；恢复版本由 Joplin 命令执行，恢复后笔记内容改变，索引会随之更新。

### 独立窗口（v0.7.0）

- 面板右上角 **⧉** 把 Explorer 弹出为**真正的独立窗口**（可拖到第二块屏幕）
- 弹窗运行同一套 UI：7 个 Tab、筛选、折叠、图谱缩放/拖拽、跳转、管理操作全部可用
- 与面板共享状态与事件：在 Joplin 中切换/编辑笔记，两个窗口同步更新
- 弹窗通过面板 webview 转发 RPC 与事件；**关闭面板会断开弹窗**，重新打开面板即可

### 进度显示与取消（v0.7.3）

面板底部新增全局状态条，耗时任务实时显示进度，不需要盲等：

| 任务 | 进度 | 取消 |
|---|---|---|
| 链接索引构建 | `正在建立链接索引… 已处理 N 篇`（不确定总量时用滑动条） | — |
| 查找重复附件 | `读取附件大小 x/y（P%）` → `计算内容哈希 x/y（P%）` | ✅ 状态条「取消」按钮 |
| 合并引用（改链） | `改写引用 x/y` | — |
| 清理附件 | `删除重复副本 / 删除未引用附件 x/y` | — |

取消扫描时状态条显示「扫描重复附件失败：已取消」，已有扫描结果不会被清空。

### 快速重置（无需重启 Joplin，v0.7.3）

入口：`工具 > Notes Explorer > 重置缓存并重建` / `恢复默认设置并重置`，或命令面板执行
`explorer.resetCaches` / `explorer.resetAll`。

| 模式 | 行为 |
|---|---|
| **重置缓存并重建** | 销毁并重建功能实例（清空链接索引、哈希缓存、重复扫描结果）→ 删除 `index.v1.json` → 后台重建索引；保留设置与界面状态 |
| **恢复默认设置并重置** | 在上面的基础上，恢复全部插件设置默认值，并清空 UI 状态（上次 Tab、各视图折叠/展开）与同步历史/基线快照 |

- 两种模式都会**就地重建面板**（不刷新页面、不重启 Joplin），独立窗口会自动关闭
- 确认框会说明影响范围；不会修改任何笔记
- 适合：索引异常、界面卡住、升级后想看默认行为

**影响范围（仅插件自身）**

| 会被修改 | 不会被修改 |
|---|---|
| 插件设置（`plugin-<pluginId>.*` 命名空间） | 笔记 / 笔记本 / 标签 / 附件 |
| 插件数据目录 `plugin-data/<pluginId>/index.v1.json` | Joplin 数据库结构 |
| 面板 / 独立窗口 UI 状态 | Joplin 全局设置（`ui.layout` 等） |
| 内存中的索引、哈希、扫描缓存 | 其它插件的数据与设置 |
| 重建索引（**只读取**笔记） | `notes-explorer.log` 诊断日志（保留） |

### 通用

- 加密笔记、无标题笔记、标题过多等降级状态
- 命令 / 菜单 / 工具栏入口；设置项；UI 状态（上次视图、折叠状态）持久化

## 🔒 数据安全（只读保证与核查方法）

**浏览类功能只读；管理类功能只在你显式操作时写入**，且破坏性操作都有二次确认。

### 保证清单

| 项目 | 结论 | 代码级核查 |
|---|---|---|
| 浏览（大纲 / 反链 / 目录 / 图谱 / 列表） | **只读** | 只使用 `joplin.data.get` / `joplin.workspace` |
| 数据库结构 | 不新增表 / 列 / 触发器 | 无 `sqlite` / `database.sqlite` 访问 |
| 笔记正文 | 不会自动改写 | 无 `editor.setText` / `insertText` / `replaceSelection` |
| 编辑器操作 | 仅导航与滚动 | `openItem` / `scrollToHash` / `editor.scrollToText` |
| 重复附件检测 | 只读读取本地附件文件计算哈希，不上传 | `hashFile`（`crypto` + 流式读取） |
| 同步历史 | 只记录插件运行期间的同步事件与实体元数据快照，不修改笔记 | 只写 `sync-history.v2.json` / `sync-snapshot.v2.json` |
| 管理操作 | 仅显式点击时写入，且需确认 | 见下方「管理类写入」 |

### 管理类写入（仅显式操作）

| 操作 | 使用的 API | 确认方式 |
|---|---|---|
| 恢复回收站笔记 | `PUT /notes/:id`，`{ deleted_time: 0 }` | 点击「恢复」（可逆） |
| 恢复回收站笔记本 | `PUT /folders/:id`，`{ deleted_time: 0 }`（随后逐个恢复子笔记本与其中笔记） | 点击「恢复」（可逆） |
| 永久删除笔记 | `DELETE /notes/:id?permanent=1` | 二次确认 |
| 永久删除笔记本 | `DELETE /folders/:id?permanent=1`（Joplin 会级联子笔记本与笔记） | 二次确认 |
| 清空回收站 | Joplin 命令 `emptyTrash` | Joplin 自带确认框 |
| 恢复历史版本 | Joplin 命令 `restoreNoteRevision` | 二次确认（当前内容会先存为历史） |
| 删除单个 / 全部历史 | `DELETE /revisions/:id`、`DELETE /notes/:id/revisions` | 二次确认 |
| 删除附件 | `DELETE /resources/:id` | 二次确认 |
| 合并引用并删除 | `PUT /notes/:id { body }` + `DELETE /resources/:id` | 预检全部引用笔记后二次确认（会改正文） |

### 插件的自动写入（无需用户操作）

| 写入位置 | 内容 | 如何清除 |
|---|---|---|
| `plugin-data/io.github.cs4375.notes-explorer/index.v1.json` | 链接索引缓存：笔记 id/标题、链接与提及的上下文片段（≤300 字符）、标签/附件目录；**不含正文全文** | 设置里关闭 `index.persist`，或直接删除该文件 |
| `plugin-data/io.github.cs4375.notes-explorer/notes-explorer.log` | 诊断日志：笔记 id、数量、错误信息，不含正文 | 直接删除 |
| `plugin-data/io.github.cs4375.notes-explorer/sync-history.v2.json` | 同步会话：时间、耗时、是否出错、各类型（笔记/笔记本/标签/附件/历史版本）变化计数与标题（最多 50 次） | 面板「清空历史」或删除文件 |
| `plugin-data/io.github.cs4375.notes-explorer/sync-snapshot.v2.json` | 同步基线快照：笔记/笔记本/标签/附件/历史版本的 id、标题、更新时间、删除时间等，不含正文 | 删除文件（下次同步重建） |
| Joplin 设置 `plugin-io.github.cs4375.notes-explorer.*` | `ui.activeFeature` / `ui.toc.collapsed` / `ui.tree.expanded` | 卸载插件时由 Joplin 清理 |

> 索引缓存**只在本机**，不上传、不联网（插件没有任何网络请求）。

### 本地数据清单（全部）

以 profile 目录（本机 Linux：`~/.config/joplin-desktop`）为根，插件相关文件如下：

| 路径 | 内容 | 写入方 | 清除方式 |
|---|---|---|---|
| `plugins/<pluginId>.jpl` | 安装包本体 | Joplin（安装时） | 卸载插件 |
| `cache/<pluginId>/` | 解包后的 `index.js`、`manifest.json`、`webview/` | Joplin | 卸载/更新时自动替换，也可手动删除 |
| `tmp/plugin_<pluginId>.js` | 主线程 bundle（运行时加载） | Joplin | 重启时重建 |
| `tmp/plugin_<pluginId>_theme_<n>.css` | 面板 webview 主题样式 | Joplin | 重启时重建 |
| `plugin-data/<pluginId>/index.v1.json` | 链接/提及索引缓存：笔记 id、标题、链接与提及上下文片段（≤300 字符）、标签/附件目录；**不含正文全文**；超过 32MB 不再写入 | 插件 | 关闭 `index.persist` 或删除文件 |
| `plugin-data/<pluginId>/notes-explorer.log` | 诊断日志：笔记 id、数量、错误信息；超过 512KB 启动时清空 | 插件 | 删除文件 |
| `plugin-data/<pluginId>/sync-history.v2.json` | 同步历史：会话时间/耗时/错误标记/各类型变化计数与标题（≤50 次） | 插件 | 面板「清空历史」或删除文件 |
| `plugin-data/<pluginId>/sync-snapshot.v2.json` | 同步基线：笔记/笔记本/标签/附件/历史版本的元数据，不含正文；超过 32MB 不再写入 | 插件 | 删除文件（下次同步重建） |
| `database.sqlite` → `settings` 表 | `plugin-<pluginId>.ui.activeFeature`、`.ui.toc.collapsed`、`.ui.tree.expanded` | Joplin（插件请求） | 卸载后可能残留，可忽略 |
| `settings.json` → `ui.layout` | 面板位置/宽度（Joplin 的界面状态） | Joplin | 调整布局 |
| `log.txt` / `log-main-process.txt` | Joplin 全局日志（插件生命周期/报错） | Joplin | Joplin 管理 |
| `internal/` | Electron/Chromium 的代码缓存（webview 脚本缓存） | Electron | 可随 profile 清理 |

> 独立窗口与重复扫描只在内存中工作，不产生额外文件；插件没有任何网络请求。
>
> 换过插件 id 时，旧 id 的 `cache/<oldId>/`、`plugin-data/<oldId>/`、`tmp/plugin_<oldId>*` 可能残留，
> 关闭 Joplin 后手动删除即可（不会影响笔记）。

### 危险操作与确认方式（全部）

| 操作 | 确认 |
|---|---|
| 恢复回收站笔记 / 笔记本 | 无需确认（可逆） |
| 永久删除回收站笔记 | ✅ 确认框（列出标题） |
| 永久删除回收站笔记本 | ✅ 确认框（列出标题，并提示会删除其中所有内容） |
| 清空回收站 | ✅ 本插件确认 + ✅ Joplin 自带确认（两次） |
| 恢复历史版本（覆盖当前笔记） | ✅ 确认框 |
| 删除单个/全部历史版本 | ✅ 确认框 |
| 删除未引用附件 / 清理未引用 | ✅ 确认框（数量 + 体积） |
| 删除重复的安全副本 | ✅ 确认框（数量 + 可释放体积） |
| 删除仍被引用的重复副本 | ✅ 确认框（列出引用笔记，提示断链） |
| 合并引用并删除（改正文） | ✅ 预检全部引用笔记 + 确认框 |

### 自检命令（可随时复核）

```bash
# 写 API 只应出现在 adapter（管理操作），且必须被确认框包裹
grep -rn "joplin\.data\.\(post\|put\|patch\|delete\)" src/
grep -rn "sqlite\|database\.sqlite" src/ || echo "无数据库访问"
grep -rn "setText\|insertText\|replaceSelection" src/ || echo "无正文写入"
grep -rn "commands.execute(" src/ | sed 's/^.*commands.execute(//'
```

预期输出：
- 第一条只应命中 `src/adapter/JoplinAdapter.ts`（恢复/永久删除/删附件/删历史）；
- 第二条、第三条均无输出；
- 最后一条列出 `openItem`、`scrollToHash`、`editor.scrollToText`、`restoreNoteRevision`、`emptyTrash`。

### 运行时核查（实测）

```
plugin-data/<pluginId>/    仅 index.v1.json + notes-explorer.log
settings 表                仅 3 个 plugin-<pluginId>.* 键
sqlite_master              无插件相关表 / 触发器
notes / folders 表结构      保持 Joplin 原始列（32 / 15），未被扩展
```

## 开发

```bash
npm ci
npm run typecheck  # TypeScript 类型检查
npm test           # 核心逻辑单测（node:test，75 个用例）
npm run dist       # 产出 publish/<pluginId>.jpl
```

构建由官方脚手架 webpack 配置驱动，**只有一处改动**：`extraScripts`（webview 脚本）输出为
IIFE 而不是官方模板默认的 `commonjs`，因为 Joplin 以经典 `<script src>` 方式加载 webview 脚本
（`libraryTarget: 'commonjs'` 会在 webview 中引用不存在的 `module`）。

```
src/
├── index.ts                    # 注册命令/菜单/工具栏/设置，串联事件
├── adapter/JoplinAdapter.ts    # 唯一的 joplin.* 封装
├── core/                       # 纯逻辑，可单测
│   ├── markdownScan.ts         # 共享扫描：代码块 / front matter / 注释
│   ├── OutlineBuilder.ts       # 标题解析
│   ├── LinkParser.ts           # 链接解析（含上下文片段）
│   ├── LinkIndex.ts            # 正向 + 反向索引
│   ├── LinkIndexer.ts          # 分页全量构建 / 单篇增量
│   ├── NotebookTree.ts         # 笔记本树构建 / 祖先链 / 路径
│   ├── MentionMatcher.ts       # Aho-Corasick 多模式匹配
│   ├── MentionScanner.ts       # 提及扫描（排除链接/代码/注释）
│   ├── GraphBuilder.ts         # 子图构建（跳数 / 截断）
│   ├── retention.ts            # 保留期 / 到期时间 / 大小格式化
│   ├── resourceSummary.ts      # 附件统计与排序
│   ├── snippet.ts              # 段落上下文片段
│   └── slug.ts                 # 与 Joplin 一致的 slug / 去重
├── features/                   # 功能插件化：Feature 接口 + 注册表
│   ├── Feature.ts
│   ├── registry.ts
│   ├── TocFeature.ts
│   ├── BacklinksFeature.ts     # 反链 + 未链接提及
│   ├── NotebookTreeFeature.ts
│   ├── GraphFeature.ts
│   ├── TrashFeature.ts         # 回收站 + 历史（含自动删除倒计时）
│   ├── ResourcesFeature.ts     # 附件管理与未引用清理
│   └── SyncFeature.ts          # 同步会话与变化记录
├── persistence/
│   ├── IndexStore.ts           # 索引磁盘缓存
│   └── SyncHistoryStore.ts     # 同步历史/基线快照
├── panel/                      # 面板与 RPC
│   ├── PanelManager.ts
│   └── protocol.ts
├── shared/types.ts             # 前后端共享类型
├── webview/                    # 无 Node 环境，原生 TS + 极简渲染层
│   ├── index.ts, shell.ts, api.ts, render.ts
│   ├── views/OutlineView.ts
│   ├── views/BacklinksView.ts
│   ├── views/NotebookTreeView.ts
│   ├── views/GraphView.ts      # Canvas 力导向图谱
│   └── styles.css
└── api/                        # 官方模板自带的 Joplin API 类型声明（勿改）
```

## 安装（手动）

生成 `.jpl` 后，在 Joplin 中 **工具 → 选项 → 插件 → 从文件安装**，选择
`publish/io.github.cs4375.notes-explorer.jpl`，然后重启 Joplin。
入口：**工具 → Notes Explorer**，或工具栏上的指南针按钮。

## 隔离环境验证（重要）

自动化/手工验证请**始终使用独立 profile**，不要使用默认 profile：

```bash
# 1) 建一个空 profile 目录，放入插件
mkdir -p /tmp/ne-test/plugins/io.github.cs4375.notes-explorer
tar xf publish/io.github.cs4375.notes-explorer.jpl -C /tmp/ne-test/plugins/io.github.cs4375.notes-explorer

# 2) 写入 settings.json（把面板放进布局；只用该临时 profile 自己的数据库）
cat > /tmp/ne-test/settings.json <<'JSON'
{
  "locale": "zh_CN",
  "sync.target": 0,
  "ui.layout": {
    "key": "root", "visible": true,
    "children": [
      {"key": "sideBar", "width": 220, "visible": true},
      {"key": "noteList", "width": 280, "visible": true},
      {"key": "editor", "flexible": true, "visible": true},
      {"key": "plugin-view-io.github.cs4375.notes-explorer-notes-explorer", "width": 360, "visible": true}
    ]
  }
}
JSON

# 3) 用独立 profile + 独立实例启动（会创建自己的空数据库，不会读取默认 profile 的数据）
APPIMAGELAUNCHER_DISABLE=TRUE ~/.joplin/Joplin.AppImage \
  --profile /tmp/ne-test --alt-instance-id ne-test --no-welcome

# 4) 测试完成后彻底删除
rm -rf /tmp/ne-test
```

面板中的 `app.clientReport` 会把「渲染了多少行、当前占位文案」写进该 profile 的
`log.txt`（搜索 `webview report`），用于无语界面环境下确认面板真的渲染成功。

## 已知限制

- 仅桌面端（`platforms: ["desktop"]`）
- 同步而来的外部变更只在 `onSyncComplete` 后重建索引（Joplin 没有提供批量变更事件）
- 同步历史只记录插件运行期间的同步，无法回溯插件启动前/安装前的同步；变化包括本地修改与远端同步下来的修改，无法区分来源
- 同步历史覆盖笔记、笔记本、标签、附件和历史版本；Joplin 内部同步项（设置、master key、sync info）不通过插件数据 API 暴露
- 同步错误只能知道 `withErrors`，无法获取 Joplin 的具体错误详情
- 标题新增/重命名后会在 2s 内触发一次全量重建（提及匹配依赖全部标题）
- 图谱显示在面板 Tab 中（设计稿曾计划用 dialog；面板内可用性更好，`views.dialogs` 仍可用于未来独立窗口）
- 图谱的标签节点来自 Joplin 标签（`note_tags`），暂不支持按标签自定义颜色分组
- 回收站中「已过期」条目通常会在 Joplin 启动时就被删除，因此可能来不及显示
- 附件的「未引用」判断基于本插件的链接索引（与 Joplin 的 `note_resources` 可能存在短暂偏差）
- 独立窗口依赖 `window.open` 与同源消息转发；若被 Electron/安全策略拦截会静默失败（控制台有 warning）
- 大纲高亮当前滚动位置、标题拖拽排序等留待后续
- 面板标题由插件名决定（Joplin 面板 API 无 `setTitle`），因此坚持单面板 + 内部 Tab

## 路线图

| 里程碑 | 内容 |
|---|---|
| M6 | 回收站 / 历史版本管理、附件管理（自动删除策略可视化） |

## 发布 / GitHub

- 仓库已按可公开发布准备（无个人路径、令牌或私有数据；构建产物与依赖已忽略）
- 设置插件身份：`node scripts/set-identity.mjs --user <your-github-user>`
- 完整步骤与检查清单：[docs/PUBLISHING.md](./docs/PUBLISHING.md)
- CI：`.github/workflows/ci.yml`（版本一致性 + 类型检查 + 单测 + 构建 + 数据安全不变量检查）
- 自动 Release（**合并到 main 即发布，无需手动打 tag**）：
  - `.github/workflows/auto-release.yml` 在 push 到 `main` 时运行
  - 读取 `src/manifest.json` 的版本：`v<version>` 不存在 → 测试/构建/创建 Release 并**自动打 tag**
  - 该 tag 已存在 → 直接跳过（幂等；想发新版只需在 PR 里改版本号）
  - 仍保留手动入口：推 `v*` tag 触发 `.github/workflows/release.yml`，或 Actions → Release → Run workflow
  - 附件为 `notes-explorer.jpl` / `notes-explorer.json`；**不发布到 npm**
  ```bash
  # 发布新版：改版本号 → 合并 PR（自动发布），无需手动 tag
  ```
- 主分支保护（必须 PR）：见 [docs/BRANCH_PROTECTION.md](./docs/BRANCH_PROTECTION.md)

## 许可

MIT，见 [LICENSE](./LICENSE)。
