# M10 硬约束合规自查（2026-12-18，第二十批）

> 目的：为「不合入 dev、不推送、不灰度、不签名发布」「不扩展自建编排层」「不删自有产品面」「升级护栏」等硬约束
> 提供**可复查证据**，而不是口头声明。全部命令在仓库根执行，结果为本次实跑。

## 1. 不合入 dev、不推送、不发布

```bash
git rev-parse --short origin/exp/harness-base-switch     # → 02bd77c9c（仍是 M10 之前的基线）
git log --oneline origin/exp/harness-base-switch..HEAD | wc -l   # → 138（第一百零二批刷新；此前写 24）
git log --format='%h %s' origin/exp/harness-base-switch..HEAD   # 138 条全部是 M10 各批（fix(M10) ×23 + docs/ci(M10) ×115，其中产品代码最后一次改动为 29a3da8cc，其后仅 docs）
```

- **远端分支仍指向基线 `02bd77c9c`**，本轮 24 个提交**全部只在本地** → **未推送**。
- 未对 `dev` 做任何合并（`git branch` 中 `dev` 仍为 `3eea4b1cb`，与本分支无合并提交）。
- 未签名、未公证、未发布；`packages/desktop/dist` 下的产物仅用于本地验证（含 M10-A-10 的 `--dir` 产物与 12-16 的旧 DMG）。

## 2. 不扩展自建编排层的新功能

```bash
git diff --stat 02bd77c9c..HEAD -- \
  packages/opencode/src/runtime/task-plan.ts packages/opencode/src/runtime/dispatch.ts \
  packages/opencode/src/runtime/evidence.ts packages/opencode/src/runtime/*.sql.ts
# → task-plan.ts | 43 ++++++-----------------（16 insertions(+), 27 deletions(-)）；其余文件无改动
```

- `task-plan.ts` **净减 11 行**（M10-A-4 用 `Database.effect` 替换自建 `queuedEvents`/`transactionDepth`；M10-A-8 统一 realpath）——
  属**缺陷修复与向原生收敛**，未新增功能。
- `dispatch.ts` / `evidence.ts` / 8 张 `*.sql.ts` **零改动**。

## 3. 不删除 OctoAgent 自有产品面；Studio 保持 in-tree

```bash
git diff --name-status 02bd77c9c..HEAD | grep -E '^D'
# → 仅 packages/octo-task-bridge/{index.js,package.json}（M10-A-10：任务书明确要求移除的废弃插件，R-109 已关闭）
git diff --name-only 02bd77c9c..HEAD -- packages/opencode/src/studio
# → 空（Studio 未被改动，仍为 in-tree）
```

## 4. 升级护栏

```bash
grep -rn "dsh-sdk-preset\|session-persistence-sqlite" \
  packages/opencode/src/runtime/profile.ts packages/desktop/scripts/stage-runtime-resources.ts
# → 空
```

- **未采用 `dsh-sdk-preset` bundle**；**未启用 `dsh-session-persistence-sqlite`**。
- `tool-fs.applyPatch` / sdk-app 新增 `action-cards`·推荐·`tool-cordis` / `startupWaitMs` 的决定**已在 `m10/M10-B_decisions.md`（D-14/D-15/D-16）登记为待裁决**，升级未启动故未生效。

## 5. 未越权改动的其他约束

- 未触碰 `packages/opencode/src/studio`、未改 DSH 原生 UI 去对齐自有产品面；
- 升级相关改造**尚未开始**（等 D-12），因此「升级期间不引入与 0.3 无关的重构」自然成立；
- 本轮所有 `docs(M10)` / `ci(M10)` 提交只改 `docs/goal/deepseek-harness-migration/**`、`.github/workflows/test.yml` 与核对脚本，**产品代码零改动**。

## 结论

硬约束**全部满足**，且有可复查证据。后续若执行 M10-B（升级）或 M10-C-4（去重），需重新跑一遍本自查。
