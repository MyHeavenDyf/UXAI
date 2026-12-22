# M12.1 执行台账

- 任务书：`docs/goal/OctoAgent_DSH_M12.1_操作可信与恢复收口任务书_20261221.md`
- 分支：`exp/harness-base-switch`　起点 HEAD：`6c3bee91f`
- 状态取值：`DONE` / `WIP` / `BLOCKED` / `未执行`
- 规则：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本；未执行必须写明原因。
- 日期：2026-12-21（本轮改动在工作区，未 commit/push，延续用户"不推送、不合入"的裁决）

## 本批状态

| 条目 | 状态 | 执行记录 | 测试/证据 |
| --- | --- | --- | --- |
| **M12.1-0-1** 单一计划来源 | DONE | `agent-instances-entry.tsx` 签收改用 `planItems()`；`explicitPlan` 仅在家族列表不含该 planId 时按 ID 查询；签收成功后同时刷新列表与按 ID 详情 | `agent-instances-entry.test.tsx` "M12.1-0-1 sign-off uses the plan shown in the panel, including an id-only plan" |
| **M12.1-0-2** 服务端推导应签文件集 | DONE | `approve-version.ts` 新增 `resultFilesOf` / `approveShapeProblems` / `acceptApproveFiles`；`TaskPlan.approveStep` 校验应签文件完整、无多余项；两栈 approve 路由共用 `approveConflict`（含磁盘摘要），冲突 409 | `agent-tasks-stop.test.ts` 双栈新增"approve requires the full file set and the current attempt round"；M12 既有 409 测试通过 |
| **M12.1-0-3** 签收绑定执行轮次 | DONE | approve 请求新增 `attempts`（两栈 schema/validator）；服务端校验当前 `step.attempts`，`approveStep` 内再次原子复核；不一致 409 | 同上（省略 attempts、部分 files、轮次不符均 409；正确轮次 + 完整 files 200 且入库） |
| **M12.1-0-4** 切换语义 | DONE（核心） | 拓扑主动切换实例清除 planId/stepId；DAG onInspect 保留计划上下文；Inspector 优先匹配指定 planId/stepId；Usage 任务汇总按 planId 作用域 | `agent-instances-entry.test.tsx` 既有切换/DAG 用例通过；typecheck 0 |
| **M12.1-0-5** 异步写回代次 | DONE | 预览/UI 检查/版本查询/下载/打包/签收统一 `objectGeneration` + 请求序号，成功、失败、finally 均校验；工作区目录在操作开始时固定 | app 定向 202 pass / 0 fail；typecheck 0 |
| **M12.1-1-1** 空闲不是停滞 | DONE | 仅 `page.hasMore === true && nextFromSeq === cursor` 判停滞；空闲保持轮询/SSE 刷新 | `agent-instances-entry.test.tsx` "M12.1-1-1 an idle timeline cursor is not a stall and later events still arrive" |
| **M12.1-1-2** 合并追平后仍增量 | DONE | `mergeRefresh("first" \| "incremental")`；按来源游标增量读取；SSE 按来源置脏、在途通知合并后补读一次；隐藏时停止兜底轮询 | "M12.1-1-2 a caught-up merged source still reads new events incrementally" |
| **M12.1-1-3** 切换对象复位游标 | DONE | 选中实例变化时立即复位 `extraEvents/timelineNext/hasMore/stalled/error` | 代码路径；既有切换用例通过 |
| **M12.1-2-1** force 先校验后释放 | DONE | `task-plan.ts` 导出无副作用 `forceEligibility`；`forceBoardStep` 先校验再发 release；`TEAM_TASK_INVALID_TRANSITION` 时回读确认任务确为 pending；远端已释放但本地失败保留 `boardFailure` | `m11-b3-plan-board.test.ts` "M12.1-2-1 confirming an ineligible step sends no board write"；原 force 用例通过 |
| **M12.1-2-2** 预写 outbox | DONE（核心） | `complete/fail/cancel/interrupt/resume/dispose` 在 `Database.transaction` 内与 `boardPending` 同事务落库，远端调用在事务外 | 既有"completeBoardStep keeps a durable pending op and recovery replays it"通过；未做进程强杀注入测试 |
| **M12.1-2-3** 重放同步权威 revision | DONE | 已满足时先 `linkStep` 回写权威 revision 再清记录；`RuntimeTeamTaskConflict` 时同步 `current`，已满足即清；`in_progress` 与旧 complete/release 冲突时升级而非重放到新执行 | `m11-b3-plan-board.test.ts` "M12.1-2-3 a lost complete response syncs the authoritative revision on replay" |
| **M12.1-2-4** 恢复扫描分页与预算 | DONE（核心） | `recoverInterruptedBoardPlans` 按 `before` 分页扫描、单次预算（默认 50）、跨 sweep 轮转；`skip` 过滤；只统计活跃 pending | 读码；未做 >200 条计划注入测试 |
| **M12.1-2-5** deferred 上限 | DONE（核心） | pending op 记录 `attempts`，5 次失败后 `escalated`；恢复候选排除已升级 op；`boardFailure` 提示需要人工 | `m11-b3-plan-board.test.ts` "M12.1-2-5 a pending op that never replays escalates after the retry cap"；**UI 未新增展示** |
| **M12.1-3-1** sweep 跳过已停止工作区 | DONE | `stopRuntime` 记录停止目录（含"全部停止"）；sweep/onExit/start 恢复均传 `skip: planWorkspaceStopped`；`continueRecoveredPlan` 在 `Dispatch.begin` 前检查 | in-tree runtime 全量 589 pass / 242 skip / 0 fail；未做真实 DSH 10 分钟长时验证 |
| **M12.1-3-2** 显式与隐式 start | DONE | `startRuntime` 增加 `explicit`；隐式读不清停止标记且不为已停止工作区拉起子进程；prompt 路径显式启动；`stopRuntime(undefined)` 不再清空停止标记 | 同上；`m10-a1-route-intent` 的 stop→prompt 重启用例通过 |
| **M12.1-3-3** accepted 记录不重复开代 | DONE | `Dispatch.begin` 发现更早代未终态 `accepted` 时不开新代，返回旧记录供 reconcile | `m12.1-dispatch-epoch.test.ts` 1 条（另跑 m9-recovery/m9-stop 9 pass / 13 skip / 0 fail） |
| **M12.1-4-1** ZIP 清单不覆盖源文件 | DONE | `zipEntryPlan(files, reserved)` 预留 `manifest.json`；manifest 增加 `archive` 原路径→包内路径映射 | `deliverable-zip.test.ts` "M12.1-4-1 reserves the generated manifest name" |
| **M12.1-4-2** 标题生成真实 DSH 验证 | WIP | `read-model.ts` 过滤 DSH fallback 标题中的 `[Workspace]:` / `[Artifact Folder]:` 注入上下文（空余则丢弃，provider/user 标题不处理）；profile 已重新启用标题模型。真实 DSH 多场景（超时/无响应/重启、首条耗时与额外请求数）未跑 | `read-model.test.ts` 新增 "M12.1-4-2 a fallback title made only of injected context is not shown"（10 pass / 0 fail） |
| **M12.1-5-1** turbo 任务声明 | DONE | `turbo.json` 增加 `@opencode-ai/app#test:octoapp:ci` | `turbo run test:octoapp:ci --dry=json` exit 0（任务图包含该任务）；CI 实跑按用户范围不做 |
| **M12.1-5-2** 真实 DSH 矩阵 | WIP | 工具面测试改为断言 `team_task_*` 不可见；真实 DSH 0.3 与 0.2.2 工具面用例均通过；server 与 runtime 全量矩阵未重跑 | 真实 DSH 0.3.0-rc.2 1 pass / 0 fail、0.2.2 1 pass / 0 fail（各 19 expect） |
| **M12.1-5-3** app 失败归因 | DONE（达到个位数门槛） | 27 → 1：`settings-memory-list`（Solid store 直接赋值无效，改用 `initialEntries` 初始化）9 条；`submit.test` 的整模块 mock 污染导致后续 studio 测试失败，改为 spyOn 真实 hook；`persist.test` 部分 mock `@/context/platform` 导致 update dialog 失败，改为 spyOn；`studio-assets` / `studio-sidebar-v2` 增加语言 spy；`dialog-update-available` 固定 sleep 改 waitFor | app 全量 **2471 pass / 1 fail / 0 error**（2472 tests / 237 files）；剩余 1 条为 happy-dom 无 layout 的滚动跟随测试，见偏差 8 |
| **M12.1-5-4** 账本整改 | WIP | 本文件新建；m12 README 标注已提交；顶层 README DSH 版本改为 0.3.0-rc.2；m11 E-4 旧表补"历史快照"说明；m11 四向审计 exit 0；fourway 脚本的状态一致性/no_commit 门禁尚未加 | `m11-fourway-check.py --json` exit 0（items 48，各项缺失为空） |
| **M12.1-5-5** 死路径结论 | 未执行 | `TaskPlan.run`、历史迁移、MCP OAuth、setWorkingDirectory 未处置 | 无 |
| **M12.1-5-6** 桌面实机回归 | WIP | desktop 单测全量通过；TLS 恢复校验、open-path、mcp-config-write/html-to-pdf 未实机验证 | `packages/desktop` `bun test`：350 pass / 0 fail |
| **M12.1-6-1** 多语言 task key | DONE（按显式回退口径） | 15 个非中英 locale 未逐条翻译；`context/language.tsx` 的 `{ ...base, ...locale }` 英文基座显式回退并通过 parity 测试 | `parity.test.ts` 新增全 task key（392）在 16 个 locale 解析通过的断言 |
| **M12.1-6-2** 定时任务可见性 | DONE（按标注口径） | 定时任务列表不再按 surface agent 过滤（模板去重同步修正）；侧栏定时分区增加"仅最近 200 次执行"提示；服务端按 session 反查未做 | `schedule-sidebar-section.test.tsx`、`schedule-create-dialog.test.tsx` 通过 |
| **M12.1-6-3…6-6** DAG/时间线/任务中心/用量 | 未执行（转 M13） | 按 D8 建议转 M13 产品化项 | 无 |

## 测试证据

| 套件 | 命令 | 结果 |
| --- | --- | --- |
| opencode typecheck | `packages/opencode` `bun typecheck` | exit 0 |
| app typecheck | `packages/app` `bun typecheck` | exit 0 |
| opencode M12/M12.1 定向 | `bun test test/runtime/{m12-approve-version,task-plan,m11-b3-plan-board}.test.ts test/server/agent-tasks-stop.test.ts` | 80 pass / 0 fail（后加 board 3 条后 board 单文件 26 pass / 0 fail） |
| runtime in-tree 全量（最终代码） | `bun test test/runtime --timeout 600000` | **593 pass / 242 skip / 0 fail**（835 tests / 104 files，含新增 m12.1-dispatch-epoch 与 board 3 条） |
| app task-center + receipt | `bun test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts ./octoapp/components/agent-task-center ./octoapp/context/submit-receipt-dispose.m10.test.ts` | 202 pass / 0 fail |
| app 新增用例 | `agent-instances-entry.test.tsx` + `deliverable-zip.test.ts` | 19 pass / 0 fail |
| app 全量（含新增用例） | `./octoapp`（固定 1.3.13） | **2471 pass / 1 fail / 0 error**（2472 tests / 237 files）；剩余失败为 happy-dom 无 layout 的滚动跟随用例 |
| desktop 全量 | `packages/desktop` `bun test --timeout 300000` | 350 pass / 0 fail |
| i18n parity | `parity.test.ts` | 2 pass / 0 fail（含 392 个 task key × 16 locale 解析） |
| schedule | `schedule-sidebar-section.test.tsx`、`schedule-create-dialog.test.tsx` | 4 pass / 0 fail |
| fourway | `m11-fourway-check.py --json` | exit 0 |
| 真实 DSH 0.3 工具面 | `OCTO_DSH_BIN=.tmp/dsh03/.../lib/bin.js OCTO_NODE_BIN=.tmp/node24 OPENCODE_RUNTIME=dsh bun test test/runtime/service.integration.test.ts -t "exposes the essential DSH tool surface"` | 1 pass / 0 fail |
| turbo 任务图 | `turbo run test:octoapp:ci --dry=json` | exit 0 |
| 引擎 | 仓库固定 bun 1.3.13（缓存二进制直跑） | — |

## 偏差与说明

1. 本轮未 commit/push；继续遵守"不推送、不合入 dev、不打 tag"的既有裁决。
2. `bunx --bun bun@1.3.13` 在本机无法解析，测试改用缓存的 1.3.13 二进制直跑。
3. 停止语义的"真实 DSH 停止后 10 分钟不复活"未做长时验证；in-tree 全量与 stop→prompt 用例已通过。
4. `m11-b3-plan-board.test.ts` 的 outbox 崩溃注入（提交后进程退出）未加专门用例；本轮只加了回包丢失与重试上限用例。
5. 已升级的 board pending op 目前只在 plan 数据里体现 `boardFailure`，app 侧尚未渲染该字段。
6. 真实 DSH 0.3 只跑了工具面用例，runtime/server 全量矩阵未重跑。
7. 任务 Dock 的签收入口（task-plan-card）已透传 `attempts`，但它不预览交付文件；对含 `result.files` 的步骤，服务端要求完整文件版本，Dock 签收会得到 409，需在 Workbench 交付页预览后签收。无文件步骤的 Dock 签收保持可用。
8. 唯一剩余 app 失败：`studio-prompt-expansion-preview.test.tsx` 的 "streaming follows the bottom..."。根因是 `createAutoScroll` 依赖 `ResizeObserver` 布局回调，而 happy-dom 无布局；测试在挂载后用自定义 `scrollHeight` 触发不了回调。真实浏览器行为未在本轮实机验证，暂按环境限制豁免。
9. Bun 1.3.13 的 `mock.restore()` 不会撤销 `mock.module()`；本轮把 `submit.test.ts` 与 `persist.test.ts` 的整模块/部分模块 mock 改为 `spyOn` 真实 hook，后续新增测试不要再按模块替换共享上下文模块。

## 建议下一批

1. 真实 DSH 0.3/0.2.2 runtime/server 全量矩阵 + 标题生成多场景验证（M12.1-4-2、5-2）。
2. 处理唯一剩余 happy-dom 滚动用例（真实浏览器复核后决定改测试或改 hook）。
3. 死路径结论与桌面实机回归（M12.1-5-5/5-6）。
4. M12.1-2-2/2-4 的故障注入与 >200 条计划测试。
5. M12-3 遗留（15 locale、定时任务可见性）与 M13 产品化项。
