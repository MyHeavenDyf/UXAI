# M11-A-5 编译 / 测试 / 回归（WIP）

- 日期：2026-12-20（第二百一十二批）
- 状态：WIP — typecheck 与 app 全量已跑；opencode/server/desktop/runtime 全量未跑。
- Trial 工作树：`/tmp/octo-m11-a3`；分支 `exp/m11-a3-trial`；merge `0f9721858`，后续 `e39a48aeb`；未推送、未合入 `dev`。
- Dev 基线工作树：`/tmp/octo-dev-baseline`（detached `origin/dev` `876429e37`）。

## 1. Typecheck

| 包 | 命令 | 结果 |
| --- | --- | --- |
| opencode | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| app | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| sdk-js | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| core | `bunx --bun bun@1.3.13 typecheck` | exit 0 |
| desktop | `bunx --bun bun@1.3.13 typecheck` | exit 2（clean worktree 项目引用把 app 源文件按 desktop tsconfig 解析，`@/*` 别名无法解析；试补 paths 后仅剩 `Window.api`/ElectronAPI 与 `fetch.preconnect` 环境差异，已回退；判断为项目引用/声明消费问题，非本次合并源码错误） |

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

## 4. 尚未完成

- opencode 全量、server（DSH 与 in-tree）、desktop 全量、runtime 0.3/0.2.2 全量尚未在 trial merge 结果上重跑。
- desktop typecheck 项目引用/声明消费问题。
- A-4 的 model-status/Memory/fork/Studio 新能力等 dev 功能与 DSH 路径覆盖核验。
- A-6 UI_PARITY 实机走查。

**结论：A-5 未达成；当前 app 全量无合并新增失败，但全量矩阵与 A-4/A-6 仍需继续。**
