# Security & Data Safety

## 数据安全承诺

- **浏览类功能只读**：不修改笔记、笔记本、标签、附件，也不改动 Joplin 数据库结构。
- **管理类操作**（恢复/永久删除/清理历史/删除附件）只在用户点击后执行，且破坏性操作有二次确认。
- 插件不会发起任何网络请求；索引缓存只写入插件自己的数据目录。

## 插件会写入什么

| 位置 | 内容 |
|---|---|
| `plugin-data/<pluginId>/index.v1.json` | 链接索引缓存（笔记 id/标题、上下文字符串片段、标签/附件目录） |
| `plugin-data/<pluginId>/notes-explorer.log` | 诊断日志（id、数量、错误信息） |
| `plugin-<pluginId>.*` | 4 个 UI 状态设置（上次 Tab、大纲折叠、目录树展开、回收站/历史折叠） |

关闭 `index.persist` 或删除 `plugin-data/<pluginId>/` 即可清除缓存，不影响笔记。

## 本地数据（完整清单）

以 profile 目录（Linux：`~/.config/joplin-desktop`）为根：

- `plugins/<pluginId>.jpl`：安装包（Joplin 写入）
- `cache/<pluginId>/`：解包后的运行时文件（Joplin 写入）
- `tmp/plugin_<pluginId>.js`、`tmp/plugin_<pluginId>_theme_<n>.css`：运行时加载的 bundle / 主题 CSS（Joplin 写入）
- `plugin-data/<pluginId>/index.v1.json`：索引缓存（标题、≤300 字符片段、标签/附件目录，不含正文全文）
- `plugin-data/<pluginId>/notes-explorer.log`：诊断日志（id、数量、错误）
- `database.sqlite` → `settings` 表 `plugin-<pluginId>.*`：4 个 UI 状态键
  （`ui.activeFeature`、`ui.toc.collapsed`、`ui.tree.expanded`、`ui.trash.collapsed`）
- `settings.json` → `ui.layout`：面板位置（Joplin 的界面状态）
- `log*.txt`、`internal/`：Joplin/Electron 自身的日志与缓存

插件不发起网络请求；弹窗与重复扫描只在内存中工作。

## 报告安全问题

请通过 GitHub 仓库的 **Security → Report a vulnerability**（GitHub Security Advisories）私下报告，
不要直接开公开 issue。我们会在确认后尽快回复并修复。
