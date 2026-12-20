# M11-C-3 / M10-F-3 协作事件时间线（DONE）

- 日期：2026-12-21（第二百六十八、二百六十九批）
- 状态：**DONE（第三百六十五批）** — 真实 DSH 事件时间线、type/step/Agent 筛选、cursor 加载更多、时间戳产品计划事件、Agent 启动/完成事件、Goal/Subagent/Agent inbox 真实 trace 标签、SSE 触发刷新、Last-Event-ID 回放、跨 Agent 合并与 AT-09 均已实现并验证；完整四视图布局属于 M11-C-4（仍 BLOCKED）。
- 代码：`f95492077`（时间线首片）、`d82e7d6c8`（step 筛选 + cursor 加载更多）、`f48fb6162`（时间戳产品计划事件）、`d8302f245`（Timeline 可见时 cursor 轮询）、`2c2e3ed39`（显式 Agent 选择器）、`33ed3bf7b`（SSE 触发 Timeline 刷新）、`4dbc4796a`（Last-Event-ID 回放）、`542987eb2`（跨 Agent 合并时间线）、`7ab613336`（合并视图按 Agent 筛选）、`7d716e577`（计划创建/尝试/证据/验收事件）、`e4ab74ab5`（暂停/恢复/取消生命周期事件）、`b52a08471`（合并模式 SSE 触发）、`6e6e21f92`（trace Hono query 契约）、`fedf25efa`（Goal/Agent trace 标签）、`fd093aebd`（Agent 启动/完成事件）
- 范围：`packages/app/octoapp/components/agent-task-center/{agent-timeline,agent-instances-entry}.tsx`、`text.ts`、`i18n/{en,zh}.ts`、`utils/runtime-composition.ts`

## 已完成（首片）

- `AgentTimeline` 展示后端 trace 页中的真实 DSH 事件，按日志顺序显示：
  - 事件 type、seq、time；
  - 事件 data 的紧凑摘要；
  - 可按事件 type 与真实 `turn:step` 筛选（全部/具体值）；
  - `nextFromSeq` 游标加载更多，追加下一页真实事件；加载中禁用按钮，加载失败显示错误。
- 加载、错误、空态均不合成事件。
- titlebar 工作台在选中 Agent 实例后提供 **Inspector / Timeline** 两个 tab；切换 tab 保留同一选中实例（C-4 的选择保留首片）。
- 时间线读取的是后端 `trace.events`；不在前端重建日志。
- 产品计划事件首片：从真实计划读取带时间戳的 milestone、step checkpoint、step claim；在 Timeline 单独 Product events 区按时间顺序展示；无真实时间戳的事件（如 plan 创建/acceptance/evidence）不合成、不展示。
- Cursor 轮询首片：Timeline tab 可见且面板打开时每 2s 从 `nextFromSeq` 读取；成功后才推进 cursor，新增事件按 seq 去重；失败保持 cursor 下轮重试；load-more 仍受 loading 互斥。
- SSE 触发首片：RuntimeComposition 以认证头读取既有 DSH runtime SSE；收到事件后立即按 durable trace cursor 刷新 Timeline，2s 轮询保留为 fallback；SSE 连接在离开 Timeline/卸载时 abort（`33ed3bf7b`）。
- Last-Event-ID 回放：Hono 与 Effect HttpApi 的 events 都带 durable seq id；客户端重连带 Last-Event-ID，服务端先回放 cursor 后的事件再继续 live；重复 seq 被过滤；重连后仍以 durable trace cursor 刷新（`4dbc4796a`）。
- 显式 Agent 选择器首片：Timeline 头部列出真实实例，选择后切换当前 Agent 并重新读取 trace/plans；不合成 Agent 选项（`2c2e3ed39`）。

## 验证

- app typecheck：**exit 0**。
- `agent-timeline.test.tsx`：**8 pass / 0 fail / 37 expect**（Goal/Subagent 标签合入后）；原记录 **3 pass / 0 fail**（真实事件渲染、type/step 筛选、cursor 回调、加载/错误/空态）；产品事件合入后 **4 pass / 0 fail**；polling 测试合入后 timeline+entry 为 **9 pass / 0 fail / 64 expect**；Agent 选择器合入后 timeline 为 **5 pass / 0 fail / 22 expect**。
- `agent-instances-entry.test.tsx` + `agent-inspector.test.tsx`：**6 pass / 0 fail / 43 expect**；集成用例验证 tab 切换、选中实例保留与 cursor 加载更多。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1199 expect**。
- app 全量（Goal/Subagent trace 标签）：**2153 pass / 278 fail / 3 errors**（2431 tests / 234 files，10936 expect；已知 278 fail/3 errors 不变；主工作树含外部并发 app 改动）。

## GUI 走查

- 真实 DSH 完成计划 Timeline：53 条 DSH 事件、0 条时间戳产品事件（该 plan 无 milestone/checkpoint 时间戳）；见 `evidence/m11-c7-gui/walkthrough.txt` §8。

## 完成判定（第三百六十五批）

- **事件覆盖**：Plan 创建、milestone、pause/resume/cancel、step checkpoint/claim/attempt/evidence/verification 来自真实计划；Goal/Agent 协作事件来自真实 DSH trace 的 goal/change、subagent/descriptor、subagent/catalog、agent/inbox/spliced；Agent 启动/完成来自 RuntimeAgentInstance 的真实 startedAt/finishedAt；工具执行来自真实 tool/call、tool/result。
- **筛选**：按事件类型、步骤、显式 Agent 选择与合并视图源 Agent 筛选。
- **游标/重连**：durable trace cursor、从 nextFromSeq 加载更多、SSE 触发刷新、Last-Event-ID 回放、seq 去重与轮询 fallback；游标/重连测试已通过（`4dbc4796a`、`b52a08471`、`33ed3bf7b`）。
- **AT-09**：达成（见 AT_CHECKLIST）；C-3 无剩余任务书本体 DoD。
- 没有单独的「原始 SSE 调试 feed」页面；Timeline 使用真实 trace 事件，SSE 用于刷新/重连。完整四视图布局属于 M11-C-4（仍 BLOCKED）。
