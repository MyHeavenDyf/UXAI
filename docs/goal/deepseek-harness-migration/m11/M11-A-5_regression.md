# M11-A-5 编译 / 测试 / 回归（DONE）

- 日期：2026-12-20（第二百一十二批）
- 状态：**DONE** — typecheck 全通过；app/server/desktop 全量、dev 功能测试、A-5 回归与 runtime 0.3/0.2.2 全量已跑；已知/豁免失败逐条说明，无新增未豁免失败。A-4/A-6 另行 WIP。
- Trial 工作树：`/tmp/octo-m11-a3`；分支 `exp/m11-a3-trial`；merge `0f9721858`，后续 `e39a48aeb`/`844458da4`/`ae354b187`；未推送、未合入 `dev`。
- Dev 基线工作树：`/tmp/octo-dev-baseline`（detached `origin/dev` `876429e37`）。

## 1. Typecheck

| 包 | 命令 | 结果 |
| --- | --- | --- |
| opencode | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| app | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| sdk-js | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| core | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| desktop | `bunx --bun bun@1.3.13 typecheck` | **exit 0**（trial 分支 `ae354b187`：desktop tsconfig 将 `@opencode-ai/app` 与 `@/*` 映射到 app `.ts-dist` 声明，保留 project reference 保证构建顺序；clean worktree 不再把 app 源文件纳入 desktop program） |

## 2. App 全量对比

命令：`cd packages/app && bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000`

| 对象 | 结果 | 测试/文件 | 时间 | 退出码 |
| --- | --- | --- | --- | --- |
| Trial merge `e39a48aeb` | **2459 pass / 365 fail / 3 errors** | 2824 tests / 246 files | 78.54s | 1 |
| dev `876429e37` | **2187 pass / 360 fail / 3 errors** | 2547 tests / 207 files | 63.51s | 1 |
| main HEAD `653ad9346`（第二百零一批） | **2098 pass / 278 fail / 3 errors** | 2376 tests / 225 files | 45.80s | 1 |

差异结论：

- Trial 相对 dev：多 5 个失败，逐条对应 **main HEAD 既有的 5 个失败**——4 个 `DesignPlanRenderer 编辑器初始化` 用例 + 1 个 `M8-E session-task-plan > 没有路由上下文时不渲染假链接`；不是合并新增。
- Trial 相对 dev 还修掉了 7 个 dev 基线失败（Shift selection、copy/paste、history extraction、regenerate video-edit/video-replace、thirty undo、video card surfaces）。
- 绝对失败数偏高主要来自 dev 的 Studio board 测试（dev 基线 360 fail）；与 main 基线相比的增量是 dev 既有失败，不是本分支回归。

## 3. 定向测试

- app `schedule-create-dialog.test.tsx` + `schedule-sidebar-section.test.tsx`：**5 pass / 0 fail**。
- opencode `test/schedule/worker.test.ts` + `test/server/httpapi-bridge.test.ts`：**39 pass / 0 fail**。
- opencode `event-buffer.test.ts` + `global-event-resume.test.ts` + `event-replay.test.ts`：**30 pass / 0 fail**。
- app `perf-log.test.ts` + `perf-log.sdk.test.ts` + `perf-log.m10.test.ts`：**38 pass / 0 fail**（D-I4-1 注入 opt-in 开关）。

## 4. OpenCode dev 功能测试

命令：`cd packages/opencode && bunx --bun bun@1.3.13 test test/config/provider-model-status.test.ts test/config/model-status-config.test.ts test/server/model-status-routes.test.ts test/memory/memory.test.ts test/session/fork.test.ts test/schedule/schedule.test.ts test/util/perf.test.ts --timeout 300000`

- **187 pass / 0 fail**（7 files，26.63s，exit 0）。
- 覆盖 model-status 配置/路由、Memory、fork（含自定义 title）、schedule、perf。

## 5. Server 全量

命令：`cd packages/opencode && bunx --bun bun@1.3.13 test test/server --timeout 300000`

| 对象 | 结果 | 测试/文件 | 退出码 |
| --- | --- | --- | --- |
| Trial DSH（`OPENCODE_RUNTIME=dsh` + DSH bin/node/home） | **337 pass / 1 todo / 13 fail** | 351 tests / 56 files | 1 |
| Trial in-tree（`OPENCODE_RUNTIME=in-tree`） | **345 pass / 1 todo / 5 fail** | 351 tests / 56 files | 1 |
| main DSH `653ad9346`（第二百零一批） | 312 pass / 1 todo / 10 fail | 323 tests / 54 files | 1 |
| main in-tree | 317 pass / 1 todo / 5 fail | 323 tests / 54 files | 1 |
| dev DSH `876429e37` | **283 pass / 1 todo / 12 fail** | 296 tests / 46 files | 1 |

结论：

- Trial in-tree 只有 5 个已知 UI fallback 失败，**无新增失败**。
- Trial DSH 的 13 个失败：5 UI fallback + Studio board（main 既有）+ 3 个 dev Studio conversation template/reference-free 用例 + 4 M10-C-3（main 既有）。
- 3 个 dev Studio 用例在 in-tree 通过、在 DSH 失败；根因是 `runtimeEnabled()` 下 `POST /session` 走 DSH、未创建 Studio 需要的 SQLite session 行，`seedImportGeneration` 外键失败。属于 **DSH runtime 与 Studio board 产品会话的交叉缺口**，不是单纯测试噪声；需在 A-4/A-5 修复或登记。
- **D-R165-1 豁免**：Studio board 与上述 3 个 dev Studio 用例均属于 `D-R165-1`（`studio_board*` FK 指向 in-tree `SessionTable`，DSH 会话没有该行）。用户 2026-12-20 明确 **不需要做**（不要求 shadow Session / FK 改造 / DSH board 支持），不计入剩余工作；4 个 M10-C-3 为 main 既有失败，5 个 UI fallback 为已知基线。
- 相对 dev DSH，trial 修掉 7 个 dev 基线失败，新增 8 个失败（Studio board + 3 Studio + 4 M10-C-3，其中 Studio board/M10-C-3 为 main 既有失败）。

## 6. Desktop 全量

命令：`cd packages/desktop && bunx --bun bun@1.3.13 test --timeout 300000`

| 对象 | 结果 | 测试/文件 | 退出码 |
| --- | --- | --- | --- |
| Trial `e39a48aeb` | **350 pass / 1 fail** | 351 tests / 32 files | 1 |
| dev `876429e37` | **217 pass / 1 fail** | 218 tests / 21 files | 1 |
| main `653ad9346`（第二百零一批） | 338 pass / 0 fail | 338 tests / 31 files | 0 |

- Trial 与 dev 的同一失败：`refreshSidecarSkills > 非 2xx 响应不 throw(降级只 log)`；为 dev 基线既有失败，不是合并新增。

## 7. Runtime 0.3

命令：`cd packages/opencode && OCTO_DSH_BIN=.tmp/dsh03/.../bin.js OCTO_NODE_BIN=.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000`

- Trial 全量（修 B-10 前）：**731 pass / 9 skip / 1 fail**（741 tests / 101 files，676.25s，exit 1）。
- 唯一失败：`M8 B-10 real publish path > a commit batch is fully on the bus before the next publish of the session`，期望最后事件为 `todo.updated`，实际收到 dev model-status 新增的 `model.status.snapshot`。
- 修复：`m8-b10-event-order.test.ts` 过滤无关的 `model.status.snapshot`，只比较 `message.part.updated`/`todo.updated` 的会话发布顺序；定向 B-10 **1 pass / 0 fail**（commit `844458da4`）。
- **Runtime 0.3 修复后全量**：**732 pass / 9 skip / 0 fail**（741 tests / 101 files，662.41s，exit 0）；baseline main 0.3 为 728/9/0（737 tests/101 files）。
- **Runtime 0.2.2 全量**：**732 pass / 9 skip / 0 fail**（741 tests / 101 files，556.60s，exit 0）；baseline main 0.2.2 为 728/9/0（737 tests/101 files）。

## 8. 尚未完成

- A-4 的 model-status/Memory/fork/Studio 新能力等 dev 功能与 DSH 路径覆盖核验。
- A-6 UI_PARITY 实机走查。

## 9. 第二百二十批：desktop typecheck 修复

- 根因：clean worktree 下 desktop 的项目引用把 app 源文件纳入 desktop program，与 Electron 全局类型冲突（`Window.api`/ElectronAPI、`fetch.preconnect`），且 `@/*` 无路径映射。
- 修复（trial 分支 `ae354b187`）：`packages/desktop/tsconfig.json` 增加 `paths`：
  - `@opencode-ai/app` → `../app/node_modules/.ts-dist/src/index.d.ts`
  - `@/*` → `../app/node_modules/.ts-dist/octoapp/*`、`../app/node_modules/.ts-dist/src/*`
  - 保留 `references: [{ path: "../app" }]` 保证 app 声明构建顺序。
- 验证：opencode / app / sdk-js / core / desktop typecheck **全部 exit 0**。
- 该修复只在 trial 分支；A-7 未授权，尚未合入主分支。

## 10. 第二百二十一批：A-5 回归补测与 DoD 结论

命令：`cd packages/app && bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils/child-session-restore.m10.test.ts ./octoapp/utils/child-session-restore.test.ts ./octoapp/pages/make/utils/message-order.test.ts ./octoapp/pages/make/components/result-viewer/preview-sandbox.test.ts --timeout 300000`

- **37 pass / 0 fail**（4 files，152ms）；覆盖 child-session-restore、message-order、preview-sandbox。
- A-5 DoD 逐项：
  1. `bun install` + `bun typecheck`（opencode / app / desktop / core / sdk-js）：**全部 exit 0**（desktop 由 `ae354b187` 修复）。
  2. `test/runtime` 0.3 **732/9/0**、0.2.2 **732/9/0**；`test/server` DSH **337/1/13**、in-tree **345/1/5**；`packages/app` 全量 **2459/365/3**；`packages/desktop` 全量 **350/1**。
  3. dev 新测试：model-status **190/0**；memory/fork/schedule/perf **187/0**；perf-log **38/0**；SSE/Last-Event-ID **30/0**；app schedule **5/0**；回归 **37/0**。
  4. 基线对比：app 相对 dev 多 5 个失败均对应 main 既有失败；server in-tree 无新增；server DSH 的 3 个 Studio 用例属 D-R165-1 用户豁免，4 个 M10-C-3/5 个 UI fallback 为 main 既有；desktop 与 dev 同一 `refreshSidecarSkills` 失败；runtime 无新增。**无新增未豁免失败。**
- **结论：A-5 DONE**（已知/豁免失败已逐条说明）；A-4/A-6 仍 WIP；A-7 未授权，trial 未合入主分支/dev。
