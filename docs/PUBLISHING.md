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
npm test            # node:test，75 个用例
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

## 5. 分发方式（本项目不发布 npm）

本项目的分发方式是 **GitHub Release 附件**，不执行 `npm publish`：

- 推送 `v*` 标签 → `.github/workflows/release.yml` 自动创建 Release 并上传 `.jpl` / `.json`；
- 用户从 Release 页面下载 `.jpl`，在 Joplin 中「从文件安装」即可。

> 如果你想上架 Joplin 官方插件列表，官方流程要求 npm 分发（包名以 `joplin-plugin-` 开头）。
> `package.json` 目前保留了相应字段（`name`、`keywords`、`files`），将来可直接 `npm publish` 启用，
> 无需改动代码。当前工作流**不会**执行 npm 发布。

## 5.1 自动发布（GitHub Actions，仅 GitHub Release）

推送 `v*` 标签即可自动发布（`.github/workflows/release.yml`）：

```bash
git tag v0.6.0
git push origin v0.6.0
```

工作流会：

1. 校验 `tag` / `src/manifest.json` / `package.json` / `src/index.ts` 版本一致；
2. 运行 typecheck 与单测；
3. 构建 `publish/`；
4. 创建 GitHub Release，上传短文件名 `notes-explorer.jpl` 与 `notes-explorer.json`
   （内部 manifest 的插件 id 仍是 `io.github.cs4375.notes-explorer`，文件名不影响安装/升级；**不发布到 npm**）。

也可以手动重跑：**Actions → Release → Run workflow**，输入已有 tag（如 `v0.6.0`），
会更新对应 Release 的附件。

## 6. 关于 Joplin 官方插件列表（本项目不做）

Joplin 官方列表通过 npm 自动抓取；本项目不发布 npm，因此不上架官方列表。
如果将来需要上架：执行 `npm publish` 后向 [joplin/plugins](https://github.com/joplin/plugins) 提交 PR，
并按官方要求维护版本（`package.json` 已保留所需字段）。

## 7. 发布检查清单

- [ ] 身份已设置（`scripts/set-identity.mjs`），没有个人信息残留
- [ ] 三处版本号一致，`CHANGELOG.md` 已更新
- [ ] `npm run typecheck` 与 `npm test` 通过
- [ ] `npm run dist` 生成的 `.jpl` 在隔离 profile 中可加载（六个 Tab 正常）
- [ ] Release 附件包含 `.jpl` 与 `.json`，且未执行 npm 发布
- [ ] 数据安全文档与「自动删除策略」与代码一致（新增写入必须更新文档）
- [ ] `main` 已开启分支保护（见 [BRANCH_PROTECTION.md](./BRANCH_PROTECTION.md)），后续变更走 PR
