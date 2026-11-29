# 发布指南（GitHub / npm / Joplin 插件仓库）

本仓库已按「可公开发布」准备：无个人路径、令牌或私有数据，构建产物与依赖不提交。
插件 id 默认是占位符 `io.github.cs4375.notes-explorer`，发布前请改成你自己的。

## 0. 脱敏检查

提交前建议跑一遍：

```bash
# 不应出现本机绝对路径、用户名、令牌
grep -rniE "/home/|/Users/|api[_-]?token|secret|password" --include=*.md --include=*.ts --include=*.json .
# 写 API 只应出现在 adapter（且都有确认框）
grep -rn "joplin\.data\.\(post\|put\|patch\|delete\)" src/
# 不应修改正文
grep -rn "setText\|insertText\|replaceSelection" src/ || echo "clean"
```

同时确认：

- `src/manifest.json` 里没有个人邮箱/真实姓名（作者名会被公开）
- 示例笔记 id、诊断日志、`publish/`、`dist/` 不会被提交（见 `.gitignore`）
- `README.md` / `DESIGN.md` 中的示例路径使用 `<pluginId>` 之类占位符

## 1. 设置插件身份

```bash
node scripts/set-identity.mjs --user <your-github-user> \
  --author "Your Name" \
  --repo joplin-notes-explorer
```

脚本会同时改写：`src/manifest.json`、`package.json`、`README.md`、`DESIGN.md`。可重复执行。

## 2. 版本号

三处需要同步（`npm run updateVersion` 只会改前两处）：

1. `src/manifest.json` → `version`
2. `package.json` → `version`
3. `src/index.ts` → `PLUGIN_VERSION`（用于日志）

并在 `CHANGELOG.md` 增加对应条目。

## 3. 构建与测试

```bash
npm ci
npm run typecheck
npm test            # node:test，69 个用例
npm run dist        # 产出 publish/<pluginId>.jpl 与 .json
```

## 4. 本地隔离验证（不会碰真实数据）

```bash
mkdir -p /tmp/ne-test/plugins/<pluginId>
tar xf publish/<pluginId>.jpl -C /tmp/ne-test/plugins/<pluginId>
cat > /tmp/ne-test/settings.json <<'JSON'
{
  "locale": "zh_CN",
  "sync.target": 0,
  "ui.layout": {
    "key": "root", "visible": true,
    "children": [
      {"key": "sideBar", "width": 200, "visible": true},
      {"key": "noteList", "width": 220, "visible": true},
      {"key": "editor", "flexible": true, "visible": true},
      {"key": "plugin-view-<pluginId>-notes-explorer", "width": 460, "visible": true}
    ]
  }
}
JSON
APPIMAGELAUNCHER_DISABLE=TRUE <Joplin.AppImage> \
  --profile /tmp/ne-test --alt-instance-id ne-test --no-welcome
rm -rf /tmp/ne-test
```

注意：`--profile` 必须指向临时目录；不要在默认 profile 上做自动化测试。

## 5. 发布到 npm

Joplin 插件通过 npm 分发（包名必须以 `joplin-plugin-` 开头）：

```bash
npm publish
```

`package.json` 已配置：

- `name: joplin-plugin-notes-explorer`（可改，但必须保留 `joplin-plugin-` 前缀）
- `keywords` 包含 `joplin-plugin`
- `files: ["publish"]`（只发布 `.jpl` 与 `.json`）

## 5.1 自动发布（GitHub Actions）

推送 `v*` 标签即可自动发布（`.github/workflows/release.yml`）：

```bash
git tag v0.6.0
git push origin v0.6.0
```

工作流会：

1. 校验 `tag` / `src/manifest.json` / `package.json` / `src/index.ts` 版本一致；
2. 运行 typecheck 与单测；
3. 构建 `publish/`；
4. 创建 GitHub Release，并上传 `<pluginId>.jpl` 与 `<pluginId>.json`；
5. 若配置了 `NPM_TOKEN` secret，则同时 `npm publish --access public --provenance`。

**可选 secret**：仓库 Settings → Secrets and variables → Actions → New repository secret

| 名称 | 用途 | 权限 |
|---|---|---|
| `NPM_TOKEN` | 自动发布到 npm | npm Automation token（或 Granular token: Read and write packages） |

未配置时只创建 GitHub Release，不影响流程。

## 6. 提交到 Joplin 官方插件仓库

1. 在 `laurent22/joplin` 的 `packages/default-plugins` 之外，向 [joplin/plugins](https://github.com/joplin/plugins) 提交 PR；
2. 等待自动脚本抓取 npm 上的新版本（要求同上：包名、关键词、`publish/` 内有 `.jpl` 与 `.json`）；
3. 首次收录后，后续发布只需 `npm publish` 新版本。

## 7. 发布检查清单

- [ ] 身份已设置（`scripts/set-identity.mjs`），没有个人信息残留
- [ ] 三处版本号一致，`CHANGELOG.md` 已更新
- [ ] `npm run typecheck` 与 `npm test` 通过
- [ ] `npm run dist` 生成的 `.jpl` 在隔离 profile 中可加载（六个 Tab 正常）
- [ ] 数据安全文档与「自动删除策略」与代码一致（新增写入必须更新文档）
- [ ] `main` 已开启分支保护（见 [BRANCH_PROTECTION.md](./BRANCH_PROTECTION.md)），后续变更走 PR
