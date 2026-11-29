# 主分支保护

目标是让 `main` **只能通过 Pull Request 合并**，禁止直接 push、force push 与删除分支。

## 方式一：GitHub 网页（无需 token）

1. 打开仓库 **Settings → Rules → Rulesets → New branch ruleset**
   `https://github.com/cs4375/joplin-plugin/settings/rules`
2. 名称随意（如 `Protect main`），**Enforcement status** 选 `Active`
3. **Target branches** → Add target → Include default branch
4. 勾选：
   - [x] Require a pull request before merging
     - Required approvals: **0**（单人维护也能自行合并；团队可改成 1+）
   - [x] Block force pushes
   - [x] Prevent deletion
5. （可选）**Require status checks to pass** → 勾选 CI 的 `build` 检查
6. **Bypass list** 保持为空 = 管理员也不能直接 push；如需应急通道，把仓库 Admin 角色加入 bypass
7. Create

## 方式二：一条命令（需要 token）

创建 fine-grained PAT：**Repository access → cs4375/joplin-plugin**，
权限 **Administration: Read and write**，然后：

```bash
export GITHUB_TOKEN=github_pat_xxx

# 先预览将写入的规则（推荐）
node scripts/protect-main.mjs --dry-run

# 应用规则
node scripts/protect-main.mjs

# 可选：同时要求 CI 的 build 检查通过
node scripts/protect-main.mjs --require-ci

# 可选：允许仓库管理员绕过（应急用）
node scripts/protect-main.mjs --allow-admin-bypass
```

脚本会创建或更新名为 `Protect main` 的 ruleset，规则包括：

| 规则 | 效果 |
|---|---|
| `pull_request` | 必须走 PR，禁止直接推送到默认分支 |
| `deletion` | 禁止删除 `main` |
| `non_fast_forward` | 禁止 force push |
| `required_status_checks`（可选） | PR 必须通过 CI 的 `build` 检查 |

## 启用后的开发流程

```bash
git switch -c feat/my-change
# ...修改、提交...
git push -u origin feat/my-change
# 在 GitHub 创建 PR，CI 通过后合并
```

`main` 上不允许直接 `git push`；本地直接推送会收到
`protected branch hook declined` / `GH006: Protected branch update failed`。

## 验证是否生效

```bash
git switch main
git commit --allow-empty -m "test: direct push"
git push origin main   # 预期被拒绝
git reset --hard HEAD~1
```

或查看：

```bash
GITHUB_TOKEN=... curl -s \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  https://api.github.com/repos/cs4375/joplin-plugin/rulesets
```

## 关闭 / 调整

网页 **Settings → Rules** 中编辑或停用该 ruleset；
或删除同名规则集，即可恢复直接推送。
