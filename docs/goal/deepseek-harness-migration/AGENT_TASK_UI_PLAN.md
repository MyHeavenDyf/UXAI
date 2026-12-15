# 长程任务产品化（Agent Task API / UI）计划

**依据：** `docs/review/DeepSeek_Harness_第八轮评审与长程任务UI架构建议.md`（2026-12-15）。
**结论：** DSH 作为 Agent 执行引擎；OctoAgent 负责长程任务的持久化、状态机、恢复、验收与 UI。**不要**把长程任务塞进现有文件传输 `TaskStore`。

## 1. 现有基础（已具备）

| 模块 | 文件 | 状态 |
|---|---|---|
| DSH 任务工具 | `packages/octo-task-bridge/index.js`（`octo_plan_*`） | 已有 |
| Host 协议适配 | `packages/opencode/src/runtime/task-bridge.ts` | 已有（loopback，仅供 DSH） |
| 持久化 Registry | `runtime/task-registry.ts` + `task-registry.sql.ts` | 已有 |
| 状态机 | `runtime/task-plan.ts`：依赖、Claim、Fence、Checkpoint、Milestone、Verification、Resume | 已有 |
| 启动恢复 | `runtime/service.ts`：恢复中断计划并自动继续 | 已有 |
| 产品 API | `httpapi/handlers/agent-tasks.ts` | **未建设**（约 15%） |
| 产品 UI | `app/octoapp/components/agent-task-center/*` | **未建设**（约 15%） |

## 2. 阶段 A：第八轮 P1（本轮已完成）

- [x] P1-A Receipt TTL：解析 `pending` 状态；任何 pending（含 messageId）不清理；`begin → markQueued → prune` 回归（D-098）。
- [x] P1-B 对账分页：5,000/页读取整段事件日志；300k 事件测试；不完整 → unknown；仅缺失 + 无 active agent 才 retry（D-098）。
- [x] P1-C 主路径 + R-64：runtime 注册全部已配置 provider（D-100），并按 `directory + provider + model` 路由（D-104）；并发双 Provider 首轮集成测试通过。
- [x] P2-A：live 临时消息使用 `mapping.octoSessionID`（Fork 场景）。
- [ ] P2-B（D-099）：可信 `evidenceId` 受信任执行器（设计已记录，未实现）。

## 3. 阶段 B：Product Task API（进行中，2026-12-15）

新增 `packages/opencode/src/server/routes/instance/httpapi/{groups,handlers}/agent-tasks.ts`：

| 方法 | 接口 | 说明 |
|---|---|---|
| GET | `/agent-tasks` | 列表；Workspace / Session / Status 过滤，分页 |
| GET | `/agent-tasks/:planId` | Plan + Steps + Checkpoints + Milestones |
| GET | `/agent-tasks/:planId/events` | 任务状态事件（SSE） |
| POST | `/agent-tasks/:planId/continue` | 幂等继续 |
| POST | `/agent-tasks/:planId/cancel` | 取消并中止对应 Session 执行 |
| POST | `/agent-tasks/:planId/steps/:stepId/force` | 确认恢复副作用步骤 |
| POST | `/agent-tasks/:planId/steps/:stepId/approve` | 人工签收验证 |

约束：归属校验（Workspace/Session）；UI 不得调用 `octo_plan_*` 或伪造 Fence；Claim/Complete/Fail 仍由 DSH 工具链执行；Continue/Cancel 幂等；列表分页；状态变化发 Bus Event（`agent-task.*`）。

**已落地（D-105）**：`groups/agent-tasks.ts` + `handlers/agent-tasks.ts` 注册到 Instance HttpApi（InstanceContext / WorkspaceRouting / Authorization 中间件）：

- `GET /agent-tasks`（sessionID/acceptance/limit/before；按实例目录过滤，`cursor` 回传 `before`）。
- `GET /agent-tasks/:planId`（PlanStatus：steps/milestones/counts/acceptance）。
- `GET /agent-tasks/:planId/events`（SSE；`agent-task.connected` + 心跳 + `AgentTaskEvents`）。
- `POST /agent-tasks/:planId/continue`（`TaskPlan.resume` + 幂等 continue prompt；key 默认取当前成功/失败/运行计数）。
- `POST /agent-tasks/:planId/cancel`（标记取消并 `abortRuntimeSession` 真正中止 DSH 当前轮）。
- `POST /agent-tasks/:planId/steps/:stepId/force`（解除 resumeBlocked，之后 DSH 可重新 claim）。
- `POST /agent-tasks/:planId/steps/:stepId/approve`（人工签收，强制 `approver`，写 manual verdict）。
- `TaskPlan.list/forceStep/approveStep` 单测 4 例；HTTP API 测试 1 pass / 9 expect；OpenAPI parity 通过。UI（阶段 C–D）未开始。

## 4. 阶段 C–D：UI（进行中，2026-12-15）

- 新增 `app/octoapp/context/agent-task.ts`（独立于文件传输 `task.ts`）。
- 新增 `components/agent-task-center/`：Titlebar 统一入口 + 两个 Tab（Agent 任务 / 文件传输），独立 Store/API。
- 公共 Session 对话区域增加 **Task Plan Card**：总体进度、步骤状态、最近 Milestone/失败、详情面板（DAG、Checkpoint、验证证据、副作用确认、事件流）。
- 状态展示：`queued/running/succeeded/failed/cancelled` + `resumeBlocked` + 验收 `pending/accepted/rejected/partial/cancelled`；**未实现 Pause 不显示暂停按钮**。
- 取消必须真正中止 DSH 当前执行（处理 Cancel 与 Step Complete 竞争）。
- Pending Receipt 状态（提交中/已入队/对账中/未知/可重试）进入 UI。

**已落地（D-106）**：

- `context/agent-task.ts`：Product Task API 客户端（fetch + Basic auth + `x-opencode-directory`）、类型、SSE 订阅、`planProgress/planIsActive/needsSignOff` 派生状态。
- `components/agent-task-center/`：Titlebar 统一入口（替换原文件传输单入口）+ 两个 Tab（Agent 任务 / 文件传输）；Agent Tab 列表 + PlanStatus 详情 + 刷新/继续/取消/确认恢复/签收；文件传输复用 `FileTaskPanel`。
- Session 内 **Task Plan Card**：`SessionTaskPlan` 按 `sessionID` 拉取并订阅 SSE，展示进度/步骤/重试/副作用/验证/里程碑，支持继续/取消/确认/签收。
- 测试：`agent-task.test.ts` 10 pass（client/SSE/派生状态），`task-plan-card.test.tsx` 2 pass（DOM），app 相关套件 **293 pass / 0 fail**；打包 UI E2E（拦截 Task API 的 UI 探针）**17/17 PASS**（标题栏入口、Tab、列表、详情、会话内卡片）。

**已落地（D-108）**：Pending Receipt 状态 UI——`GET /session/:id/receipt`（queued/unknown/retry/missing）+ `SubmitReceipts` 会话内状态条（submitting/queued/reconciling/unknown/retry/failed，可安全重试）；DSH 会话发送改 `prompt_async`，messageID 兼作幂等 key。

**阶段 E 进程级（D-109）**：SIGKILL DSH 后重启恢复（safe requeue / side-effect resumeBlocked）、取消中止（turn.ended aborted + 最终标记未到达 + 会话仍可用）已自动化。

**已完成（D-111）**：

- 双 Workspace 并行：两个 workspace 各自 runtime（PID 不同），并发首轮 prompt，两个上游请求各自只含本 workspace 的提示词，历史不串（`dual-workspace.integration.test.ts` 1 pass / 18 expect）。
- App 整体重启：慢速回合进行中 SIGKILL App（含 DSH），同一 userData/workspace 重启 → 会话/用户消息无重复、提交 receipt `queued` 保留、第二轮 prompt 正常回答（打包 E2E `e2e-restart.mjs` 12/12 PASS）。
- 文件传输中心：统一 Task Center 的“文件传输”Tab 切换验证（E2E 19/19），文件面板复用原 `FileTaskPanel`，无行为改动。

**已完成（D-112）**：按用户要求把进度从标题栏移到输入框上方——`SessionTaskPlanDock`（紧凑进度 + 展开完整卡片）；标题栏恢复文件传输入口。

**已完成（D-114）**：`/goal` 内置命令触发长程计划；Pause/Resume（暂停即中止当前 DSH 轮，恢复 requeue）。

**已完成（真实演练）**：真实 provider + `/goal`，模型实际调用 `octo_plan_create/claim/complete`，2 步计划执行到 `accepted`，side-effect 步骤带可信证据（`evd_a44b8f66-…`），drill 10/10 PASS。

## 5. 阶段 E：验收（进行中，2026-12-15）

10+ Step 任务、DAG 顺序、多 Agent/Subagent、Host kill 恢复、客户端重启、副作用人工确认、验证失败修复、取消中止、双 Workspace 并行、文件传输任务中心无回归。

**已完成（D-107）**：`task-plan` 阶段 E 自动化：12 步 DAG（依赖顺序 + 并发上限 3）跑到 `accepted`；运行中 side-effect 步骤中断 → `resume` 只 requeue 非副作用、副作用进 `resumeBlocked`，`forceStep` 后才能重新 claim；取消后迟到的 `complete` 被拒（`not running`），已取消步骤不可再 claim。新增 2 例（task-plan 24 pass）。

**已完成（D-109/D-111）**：真实 DSH 进程 SIGKILL 恢复（safe requeue / side-effect blocked）、App 整体重启恢复（消息不重复、receipt 保留、下一轮可用）、双 Workspace 并行、文件传输 Tab 回归、产品取消中止真实 DSH 轮（`turn.ended aborted`）。

**仅余**：真实业务任务（模型实际调用 `octo_plan_*`）的长时间演练，列为发布后真实负载验收。

## 6. 风险

- ~~R-64：同 Workspace 新会话首轮并发切 provider~~（已关闭，D-104）。
- **R-63**：高风险验证证据仍可自报（D-099 未实现）。
- ~~R-65：长程任务 Product API/UI~~（已关闭，D-105/106/108/109/111）。
