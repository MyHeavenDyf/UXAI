# M11-C-3 / M10-F-3 协作事件时间线（WIP，DSH 事件首片）

- 日期：2026-12-21（第二百六十八批）
- 状态：**WIP** — 真实 DSH 事件时间线首片与 Inspector/Timeline 双 tab 已落地；产品计划事件、Agent/步骤筛选、游标加载/重连、完整四视图布局与 AT-09 尚未完成。
- 代码：`f95492077`
- 范围：`packages/app/octoapp/components/agent-task-center/{agent-timeline,agent-instances-entry}.tsx`、`text.ts`、`i18n/{en,zh}.ts`、`utils/runtime-composition.ts`

## 已完成（首片）

- `AgentTimeline` 展示后端 trace 页中的真实 DSH 事件，按日志顺序显示：
  - 事件 type、seq、time；
  - 事件 data 的紧凑摘要；
  - 可按事件 type 筛选（全部/具体 type）。
- 加载、错误、空态均不合成事件。
- titlebar 工作台在选中 Agent 实例后提供 **Inspector / Timeline** 两个 tab；切换 tab 保留同一选中实例（C-4 的选择保留首片）。
- 时间线读取的是后端 `trace.events`；不在前端重建日志。

## 验证

- app typecheck：**exit 0**。
- `agent-timeline.test.tsx`：**2 pass / 0 fail**（真实事件渲染、type 筛选、加载/错误/空态）。
- `agent-instances-entry.test.tsx` + `agent-inspector.test.tsx`：**6 pass / 0 fail / 43 expect**；集成用例验证 tab 切换与选中实例保留。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 759 expect**。
- app 全量：**2107 pass / 278 fail / 3 errors**（2385 tests / 228 files，9907 expect；已知 278 fail/3 errors 不变，新增 2 条时间线测试通过；主工作树含外部并发 app 改动）。

## 尚未完成

- **产品协作事件**：Goal/Plan 创建、Agent 启动/委派/接收、Checkpoint、完成/回传、Evidence、验收、失败重试、暂停/恢复等产品事件尚未并入时间线；当前只有 DSH 事件。
- **筛选**：目前只按事件 type；按 Agent/步骤筛选未做。
- **游标/重连**：后端 trace 已有 `fromSeq`/`nextFromSeq`/`hasMore`，但 UI 未接“加载更多”与断线重连不丢不重。
- **四视图布局**：当前是 titlebar 内的 Inspector/Timeline 双 tab，不是任务书 M11-C-4 的 Agent/DAG/Timeline/Deliverables 完整四视图；C-4 仅启动选择保留首片。
- AT-09 未执行；M11-C-3/C-4 均不得宣称 DONE。

## 下一步

1. 接入产品计划事件与 Agent/步骤筛选；
2. 接入 cursor 加载更多与重连（与 Last-Event-ID/SSE 口径一致）；
3. 扩展为 Agent/DAG/Timeline/Deliverables 四视图并做 AT-09 GUI 走查。
