# 对照分支评审文档的交叉核对（第五十五批）

- 输入：`docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md`（**未跟踪文件、非本会话产出**；基线 `02bd77c9c` 的分支评审）
- 范围：只核对其 **§5「账本与证据可信度欠账」**（其余章节是 M10 任务书的来源，已由任务书覆盖）
- 结论：**9 项欠账中 8 项已整改、1 项本轮修正**（下表逐条）；残留 1 条运行前提（CI 需仓库变量，且未实跑）。
  > 第七十八批更正：本行原写「7 项欠账中 6 项已整改」，与下表的 **9 行**不一致（撰写时按早期 7 项版本写的），已按表更正。

## 1. 逐条核对

| # | 评审指出的欠账 | 本轮核对结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 文档仍写「改动未提交」（实际 M8/M9 已提交） | ✅ 已整改 | `PROGRESS.md` / `RELEASE_CHECKLIST.md` §14 已在 M10 各批重签 |
| 2 | `TEST_MATRIX` 索引与正文口径矛盾 | ✅ 已整改，且**加了自动校验** | 顶部注释改为「不再硬编码数字 + 指向最新节」；`scripts/m10-fourway-check.py` 校验 PROGRESS ↔ TEST_MATRIX 数字漂移 |
| 3 | `RISK_REGISTER` 有重复 R-94 | ✅ 已无重复（当前 1 条） | `grep -c '^\| R-94 \|'` = 1 |
| 4 | **`TEST_REPORT.md` 仍是旧数字** | ✅ **本轮修正**：其「当前口径」指针写着 607/288/1943/241，落后于 §37 的 636/316/2044/243 → 改为**不再硬编码数字**；并**新增第 11 类审计检查**（反向验证：注入 999 → 审计 exit 1） | `TEST_REPORT.md` 头部；`m10-fourway-check.py` |
| 5 | `verify-delegation-provider.ts` 恒 exit 0 | ✅ 已修 | `:242,291,295,303,310`（`exitCode = failures.length === 0 ? 0 : 1` + `process.exit(selfTest(inject))`） |
| 6 | CI 中 12 个 DSH 集成套件整体 skip | ✅ 已整改：`dsh-runtime` job **无 `if` 门控**，缺 DSH 闭包即 `::error:: … exit 1`；校验 pin 版本与 Node ≥ 24；**意外 skip 即失败** | `.github/workflows/test.yml:200-310` |
| 7 | `electron-runtime-smoke` 断言恒真 | ✅ 现有 9 处真实 `throw new Error(...)` 守卫（缺 DSH bin / manifest / 插件 / Node 不得为 Electron 自身等） | `packages/desktop/scripts/electron-runtime-smoke.cjs:84-96` |
| 8 | `publish.yml` 绕过 verify | ✅ 未绕过：`build-electron.needs = [build-cli, version, verify-packaged]`，注释「Nothing may bypass it」 | `.github/workflows/publish.yml:223-296` |
| 9 | `test/server` 11 个失败长期以「属基线」带过 | ✅ 已 triage：降到 **5 条（UI fallback ×5）**，并做逐条失败名比对（基线 10 条） | `TEST_MATRIX.md` §35；`m10/M10-J-4.md` |

## 2. 残留（**未验证 / 需运行前提**）

- **`dsh-runtime` job 从未实跑**：它依赖仓库变量 `OCTO_DSH_SOURCE`（或 `DSH_BIN`）提供 DSH 闭包；变量缺失时该 job 会**按设计失败**（fail 而非 skip）。
  因此在本仓库**未设置变量**的前提下，CI 无法变绿——这是「CI 缺 DSH 时 fail 而非 skip」的**预期后果**，但需要运维侧补变量后才能实跑验证。
  同一限制也适用于 `publish.yml` 的 `verify-packaged`（`if: github.repository == 'anomalyco/opencode' || (… && vars.PUBLISH_ENABLED == 'true')`）。
- 上述两个 workflow 的**语法**已用 `js-yaml` 校验通过，**实际运行未验证**。

## 3. 说明

- 评审文档本身**未改动、未提交**（非本会话产出）。
- 本轮只做核对与一处修正（#4），**未改产品代码**。
