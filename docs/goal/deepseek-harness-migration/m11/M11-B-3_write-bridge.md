# M11-B-3 C-4 S2 原生任务板写桥（WIP）

- 日期：2026-12-19（第一百五十八批）；2026-12-20（第一百六十二、一百八十七、一百八十八、二百五十二批）
- 范围：`packages/octo-runtime/index.js`、`packages/opencode/src/runtime/{control,session-view}.ts`、测试

## 已完成

- 控制面写路由（调用 `ctx.agentTeams`）：
  - `POST /session/team-tasks` → `createTask(agent, {subject, description, blockedBy?, writeScopes?})`
  - `POST /session/team-tasks/update` → `updateTask(agent, {taskId, expectedRevision, action, …})`
  - `POST /session/team-tasks/enabled` → `setEnabled(agent, enabled)`
- 冷会话（无 live Agent）写请求返回 `SESSION_NOT_LIVE`（409），不伪造成功、不调用原生服务。
- `TeamError` 的 CAS/冲突码（`TEAM_TASK_STALE_REVISION` 等）映射 409，`TEAM_TASK_NOT_FOUND` 404，`TEAM_INVALID_ARGUMENT` 等 400；`NOT_MOUNTED` 仍 501。
- `control.ts`：`createTeamTask` / `updateTeamTask` / `setTeamTasksEnabled`；`session-view.ts` 暴露对应 host 函数。
- **goals 写桥（第一百五十九批）**：`POST /session/goal` 支持 create/edit/pause/resume/complete/block/clear；`ref {id, revision}` 强校验；`GOAL_*` 错误码映射 400/404/409；冷会话 409。`control.goalAction` / `session-view.runtimeGoalAction`。
- **写前启用 + CAS 冲突回读（第一百六十二批）**：原生任务板写路由（create/update）在首次写入前调用 `agentTeams.setEnabled(root, true)`（`setEnabled` 为 root-only，经 `subagents.rootOf` 解析）；`control.updateTeamTask` 捕获 `TEAM_TASK_STALE_REVISION` 后重读任务板，把 `current` 任务与期望 revision 一并交给调用方（不静默覆盖）。
- 测试：`m10-c4-s2-write-bridge.test.ts` **7 pass**（stub 边界，含写前启用）；真实 DSH 0.3 与 0.2.2 `service.integration.test.ts -t "M11-B-3"` 各 **2 pass**（setEnabled/create/claim/stale CAS + current/cold + goal create/pause/complete + 自动启用）。

## Phase 0：映射与开关（第一百八十七批）

- 新增 `OPENCODE_RUNTIME_TASK_BOARD`（`off` / `shadow` / `write`；DSH 默认 `write`，in-tree 强制 `off`；`OCTO_RUNTIME_TASK_BOARD=off` 可回退；第二百三十三批切换）。
- 新增 `packages/opencode/src/runtime/task-board.ts` 纯映射：
  - 5 档产品状态/overlay（blocked/resumeBlocked/awaiting_confirmation/awaiting_disposition）→ DSH 4 档；
  - create 请求（`spec.title` / `spec.prompt ?? spec.title`）；
  - 依赖映射（产品 stepId → DSH task id，缺链接抛错）；
  - CAS update 请求（`taskId` / `expectedRevision` / `action`）；
  - `dshTaskId` / `dshRevision` 链接读写 helper。
- `PlanStep` / `stepPayload` 增加 optional `dshTaskId` / `dshRevision`（仅存在时展开；legacy 行为不变）。
- 测试：`task-board-mapping.test.ts` **6 pass**；`task-plan.test.ts` + `task-registry.test.ts` + `m10-c4-s1-read-bridge.test.ts` + `m10-c4-s2-write-bridge.test.ts` **70 pass**；opencode typecheck exit 0。
- 口径：终态失败暂映射 `deleted`（避免原生 `team_task_*` 再 claim），真实 DSH delete/reopen 语义需在下一阶段实机确认后再冻结。

## Phase 1：board plan 写适配（第一百八十八批）

- 新增 `packages/opencode/src/runtime/plan-board.ts`：
  - `createBoardPlan`：`TaskPlan.create` 建产品 overlay/cache 后，按依赖顺序为每个 step 创建 DSH task，写回 `dshTaskId`/`dshRevision`，再用 `set_dependencies` 写入 DSH 依赖；plan 标记 `source:"board"`、`boardSyncState`。
  - `claimBoardStep`：先以 CAS 在 DSH 领取，再记录产品 claim/fence；产品 claim 被拒绝时回滚 DSH `release`，不留下无主 claim。
  - `completeBoardStep`：先做产品完成校验/overlay，再 CAS `complete` DSH 任务；DSH 失败时 plan 标记 `boardSyncState:"failed"`/`boardFailure`。
  - `failBoardStep`：产品 fail 后按 overlay 映射 `release`（可重试/等待确认）或 `delete`（终态），并写回 revision。
- `plan-tools.ts`：`octo_plan_create` 在 flag=`write` 时创建 board plan；`claim/complete/fail` 按 plan `source` 路由到 `PlanBoard`；legacy plan 行为不变。
- `TaskPlan`：board plan 的直接 `claim/complete/fail` 被 `withBoardWrite` 单写守卫拒绝；`PlanStatus` 增加 `source`/`boardSyncState`/`boardFailure`。
- 测试：`m11-b3-plan-board.test.ts` **9 pass**（create/依赖、claim/complete CAS、fail release/delete、claim 回滚、stale revision、直接写拒绝、冷会话、completion 后 board 失败、依赖任务 fail 回退 release）；legacy `task-plan` + `task-registry` + `m10-c4-s1/s2` + `task-board-mapping` **76 pass**；真实 DSH 0.3 / 0.2.2 `service.integration.test.ts -t "M11-B-3"` 各 **4 pass**（board plan create/claim/complete + 依赖 blockedBy + fail→release→终态 fail + DSH 任务板状态校验）；opencode typecheck exit 0。
- 已知限制：产品 `plan.step` 行暂保留作为 overlay/cache（不是 no-step-row 方案）；`status/ready` 读产品 cache，未实时合并 DSH；DSH 原生 `team_task_*` 直接写 board 不会更新产品 cache/SSE；`checkpoint/milestone` 仍走 legacy；host 恢复/`task-bridge` 已 board-aware（默认 write），但 legacy/task-plan overlay 写路径仍在；真实 DSH 已验证 create/claim/complete/依赖/fail 回退/cancel；DSH 默认 `write`（in-tree off；`off` 可回退）。

## 第二百五十二批：TaskRegistry 状态写守卫

- 将 `withBoardWrite` 守卫移到共享 `task-board-write.ts`，`TaskPlan` 继续 re-export，既有调用方不变。
- `TaskRegistry.update` 对 board-backed plan/step 的 **status** 写入增加守卫：不在 `withBoardWrite` 内时拒绝（错误含 `board-backed`）；adapter 的 payload 元数据（dshTaskId/revision/boardSyncState）仍可写。
- 这补上了直接 `TaskRegistry.update` 绕过 `TaskPlan` 守卫的缺口；`TaskPlan` 直接写、TaskRegistry 状态写、真实 DSH board plan 生命周期均验证。
- 测试：`m11-b3-plan-board.test.ts` + `task-plan.test.ts` **55 pass**；in-tree runtime 全量 **574 pass / 240 skip / 0 fail**；真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "M11-B-3"` 各 **5 pass**；opencode typecheck exit 0。
- **仍未完成**：`task-plan`/`task-registry` 的字面只读索引/no-step-row 未做；adapter 仍写 overlay/cache 元数据；S3 未做。因此 S2 仍为 WIP。

## Phase 2：cancel / pause / resume 与单写守卫扩展（第一百九十一/一百九十二批）

- 新增 `PlanBoard.cancelBoardPlan`：产品 `TaskPlan.cancel`（plan/step overlay）后，按依赖逆序删除 queued/running 的 DSH 任务；若 DSH 因依赖仍拒绝删除，回退 `release`，不强制删除。
- Hono/HttpApi 产品 `cancel` 路由对 board plan 走 `cancelBoardPlan`；legacy plan 继续 `TaskPlan.cancel`。
- `TaskPlan.interrupt` / `resume` / `cancel` / `disposeStep` 增加 board plan 单写守卫；`cancelBoardPlan` 用 `withBoardWrite` 包裹产品 cancel。
- **第一百九十二批**：新增 `interruptBoardPlan` / `resumeBoardPlan`——产品 requeue 后对 running 的 DSH 任务执行 `release`；resume 用 `TaskPlan.resume` 返回的 `requeued`/`blocked` 步骤；Hono/HttpApi 产品 continue/pause 路由对 board plan 走 adapter，legacy plan 保持 `TaskPlan`。
- **第一百九十三批**：新增 `disposeBoardStep`——`completed` 用 operator attestation 完成 DSH 任务；DSH 只允许 in-progress 任务 complete，pending 任务先 `claim` 再 `complete`；`terminated`/`retry` 保持 board task pending；Hono/HttpApi 产品 dispose 路由对 board plan 走 adapter，legacy plan 保持 `TaskPlan.disposeStep`。
- **第一百九十四批**：`task-bridge` 的 create 在 flag=`write` 时走 `createBoardPlan`，claim/complete/fail 对 board plan 走 `PlanBoard`；legacy plan 保持 `TaskPlan`。真实 DSH 通过 task-bridge 创建并驱动 board plan。
- **第一百九十五批**：`recoverInterruptedPlans` 跳过 `source=board` 的计划；host recovery 不再形成第二写入、不把 board 任务留在 `in_progress`。board-aware host recovery 在第一百九十六批落地。
- **第一百九十六批**：`PlanBoardPort` 增加 `readTasks`（默认 `getRuntimeTeamTasks`）；新增 `recoverInterruptedBoardPlans`：只恢复 board live 的计划，`in_progress` 任务先 `release`、`pending` 直接 requeue、`completed`/`deleted` 不猜测；冷 board 记录 `deferred`，不 requeue 产品 step；`lostRunningSteps` 只读判定丢失的 attempts；service sweep/onExit/start 调用 board recovery。
- **第一百九十七批**：新增 `statusBoardPlan` / `readyBoardPlan` 只读合并：DSH board 状态映射到产品 view（`in_progress`/`completed`/`pending`/`deleted`），重算 `blocked`/`counts`，不写回产品 cache；`boardRead` 暴露 `live`/`cold`/`failed` 与 `boardReadFailure`，step 暴露 `boardStatus`；`octo_plan_status` / `octo_plan_ready` 与 task-bridge GET status/ready 对 board plan 走合并读取。
- **第一百九十八批**：产品 API（Hono / HttpApi）plan detail 与 list 对 board plan 走 `statusBoardPlan` 只读合并；detail 先沿用 ownership 校验；legacy plan 保持原读。
- **第一百九十九批**：board plan 的 SSE 每 2s 读取 `statusBoardPlan`，按 `boardPlanSignature` 检测变化并发布 `updated`；Hono 通过 `AgentTaskEvents.publish` 复用事件监听，HttpApi 直接合并 board poll stream；原生 `team_task_*` 写可经 SSE 触达客户端，legacy plan 保持原事件流。
- **第二百零二批**：in-process `ctx.jobs` 的 jobs read/kill 桥（`GET /session/jobs/read`、`POST /session/jobs/kill`）与宿主 `jobRead`/`killJob`/`readRuntimeJob`/`killRuntimeJob`；沿用 live Agent 闸门（冷会话读 `live:false`、kill `SESSION_NOT_LIVE`）；JOB_* 错误映射 404/409/501。**仍非完整 dispatch→jobs 迁移**：自动继续 dispatch 仍为产品侧队列/幂等记录，需后续裁决。
- **第二百二十二批**：jobs start/complete 桥（`POST /session/jobs/start`、`POST /session/jobs/complete`）与宿主 `startJob`/`completeJob`/`startRuntimeJob`/`completeRuntimeJob`；带 `prompt` 的 job 通过 `sessionController.prompt` 入队（`requestId` 幂等），host-owned job 由 `complete` 结算；冷会话 `SESSION_NOT_LIVE`、未知 job `JOB_NOT_FOUND`、未挂载 registry `NOT_MOUNTED`。**仍非完整 dispatch→jobs**：自动继续 dispatch 仍用产品侧队列/幂等/消息收据；job ID 尚未写入 dispatch 记录，收据恢复语义需重做。
- **第二百二十三批**：jobs get/wait 桥（`GET /session/jobs/get`、`GET /session/jobs/wait`，wait 上限 25s）与宿主 `job`/`waitJob`/`getRuntimeJob`/`waitRuntimeJob`；S1 的 `jobs.list/get/readAt` 读取面补齐；冷会话 `live:false`、未知/外部 job 走 JOB_* 映射；S1+S2 **40 pass**；opencode typecheck exit 0。**仍非完整 dispatch→jobs**：dispatch 仍用产品侧队列/幂等/消息收据。
- **第二百二十五批**：D-C4-5 混合路径落地（flag `OCTO_DISPATCH_JOBS=1`）：prompt job 通过 session log 找到 `requestId` 对应 message，detail 返回 `accepted:<messageId>[:reused]`；宿主 `submitAutoContinueViaJob` 先走 job，任何失败回退产品 `submit`；S1+S2 **42 pass**；opencode typecheck exit 0；真实 DSH 0.3 `m8-dispatch-crash` **7/0**、`m10-receipt-crash` **5/0**（flag=1）。**默认仍 off**：待 0.2.2/全量 runtime 验证后再切换默认。
- **第二百二十六批**：混合 dispatch job 路径**默认开启**（`OCTO_DISPATCH_JOBS=0` 可关闭）。验证：runtime 0.3 全量 **739/9/0**（748 tests/101 files）、0.2.2 全量 **739/9/0**（748 tests/101 files）；默认开启下 `m8-dispatch-crash` **7/0**；S1+S2 **42/0**；opencode typecheck exit 0。
- **第二百二十九批（验证，不切换）**：`OPENCODE_RUNTIME_TASK_BOARD=write` 下 runtime 0.3 全量 **735/9/4**（748 tests/101 files，751.11s）；失败为 mapping 默认 off 断言、M2 委派 6c 迟到结果、B06 task bridge 2 条。**默认仍 `off`**；登记 D-C4-6，待迁移 B06/legacy 与 M2 行为后再评估切换。
- **第二百三十批**：dispatch 记录新增 `runtime_dispatch.job_id`（迁移 `20261220180000_runtime_dispatch_job`）；`Dispatch.job` 按 owner fence 记录执行该 attempt 的 DSH job；混合 dispatch 在 `startJob` 返回后立即写入 job ID。m8-reliability **54/0**、S1+S2 **42/0**、m8 dispatch crash exit 0、opencode typecheck exit 0。**仍非完整单一事实源**：产品 task-plan 写路径仍在；accepted recovery 按 D-C4-5 继续以 durable message receipt 为准（job ID 为执行句柄）。
- **第二百三十一批（验证）**：默认 job 路径下 `m10-receipt-crash` **5/0**；accepted recovery 仍按 D-C4-5 以 durable message receipt 为准，job ID 为执行句柄；不重做收据恢复语义。
- **第二百三十三批**：DSH 任务板模式默认从 `off` 切换为 `write`（in-tree 强制 `off`；`OCTO_RUNTIME_TASK_BOARD=off` 保留 legacy 回退）；B06 legacy mapping 用例显式 pin `off`，M2 6c 改用 board-aware `interruptBoardPlan`；runtime 0.3 **740/9/0**（749 tests/101 files，729.22s）、0.2.2 **740/9/0**（579.47s）；server DSH **312/1/10**（同基线）；opencode typecheck exit 0。
- 测试（第一百九十一/一百九十二批）：`m11-b3-plan-board.test.ts` **11 pass**（cancel 依赖逆序删除、interrupt/resume release）；真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "M11-B-3"` 各 **4 pass**（含真实 cancel 与 interrupt/resume）；opencode typecheck exit 0。
- 测试（第一百九十三批）：`m11-b3-plan-board.test.ts` **13 pass**（新增 dispose completed 与 pending→claim→complete）；真实 DSH 0.3/0.2.2 `M11-B-3` 各 **4 pass**（含真实 dispose completed）；opencode typecheck exit 0。
- 测试（第一百九十四批）：真实 DSH 0.3/0.2.2 `M11-B-3` 各 **5 pass**（新增 task-bridge create/claim/complete/fail）；`m8-b05-bridges.test.ts` **25 pass**；opencode typecheck exit 0。
- 测试（第一百九十五批）：`m11-b3-plan-board.test.ts` **14 pass**（新增 host recovery 跳过 board plan）；`task-plan.test.ts` **35 pass**；opencode typecheck exit 0。
- 测试（第一百九十六批）：`m11-b3-plan-board.test.ts` **16 pass**（新增 board-aware recovery release/cold defer）；`task-plan.test.ts` + `repro-recovery.test.ts` **45 pass / 5 skip**；真实 DSH 0.3 `M11-B-3` **5 pass**；opencode typecheck exit 0。
- 测试（第一百九十七批）：`m11-b3-plan-board.test.ts` **19 pass**（新增 status 合并、native release/deletion、冷 board）；真实 DSH 0.3/0.2.2 `M11-B-3` 各 **5 pass**（含原生 board 写后的 read merge）；opencode typecheck exit 0。
- 测试（第一百九十八批）：agent-tasks 服务端 **24 pass**；plan-board **19 pass**；read-bridge **24 pass**；opencode typecheck exit 0。
- 测试（第一百九十九批）：plan-board **20 pass**（新增 `boardPlanSignature` 变化）；agent-tasks 服务端 **24 pass**；opencode typecheck exit 0。
- 测试（第二百零二批）：`m10-c4-s2-write-bridge.test.ts` **11 pass**（新增 jobs read/kill）；S1+S2 **35 pass**；opencode typecheck exit 0。
- 测试（第二百二十二批）：`m10-c4-s2-write-bridge.test.ts` **14 pass**（新增 jobs start/complete、prompt 入队、host-owned 结算、冷会话/未知/未挂载）；S1+S2 **38 pass**；opencode typecheck exit 0。
- 测试（第二百二十三批）：`m10-c4-s1-read-bridge.test.ts` 新增 jobs get/wait；S1+S2 **40 pass**；opencode typecheck exit 0。
- 测试（第二百二十五批）：S1+S2 **42 pass**；真实 DSH 0.3 `m8-dispatch-crash` **7/0** + `m10-receipt-crash` **5/0**（`OCTO_DISPATCH_JOBS=1`）；opencode typecheck exit 0。
- 测试（第二百二十六批）：runtime 0.3 **739/9/0**、0.2.2 **739/9/0**（各 748 tests/101 files）；默认开启 `m8-dispatch-crash` **7/0**；S1+S2 **42/0**；opencode typecheck exit 0。
- 测试（第二百二十九批）：`OPENCODE_RUNTIME_TASK_BOARD=write` runtime 0.3 **735/9/4**；**不切换默认**。
- 测试（第二百三十批）：m8-reliability **54/0**；S1+S2 **42/0**；默认开启 m8 dispatch crash exit 0；opencode typecheck exit 0。
- 测试（第二百三十一批）：默认 job 路径 m10-receipt-crash **5/0**。
- 测试（第二百三十三批）：runtime 0.3 **740/9/0**、0.2.2 **740/9/0**；server DSH **312/1/10**；opencode typecheck exit 0。
- 测试（第二百三十三批）：runtime 0.3/0.2.2 各 **740/9/0**；server DSH **312/1/10**；M2 6c board-aware；opencode typecheck exit 0。
- 测试（第二百五十二批）：plan-board + task-plan **55 pass**；in-tree runtime 全量 **574 pass / 240 skip / 0 fail**；真实 DSH 0.3/0.2.2 `M11-B-3` 各 **5 pass**；opencode typecheck exit 0。
- 仍限制：board SSE 为 2s 轮询，未做真实 DSH SSE e2e；jobs list/get/read/kill/start/complete/wait 桥已做，混合 dispatch job 路径默认开启（`OCTO_DISPATCH_JOBS=0` 可关闭）；board 默认 `write`（in-tree off；off 可回退）；S3 仅删除 `pendingPlans`（其余未做），`octo_plan_*` 薄包装已做、逐步下线未开始。

### 下一步（尚未实现）

- `task-plan`/`task-registry`/`dispatch` 产品侧写路径尚未改为只读索引/缓存；`plan.step` 仍作 overlay/cache。
- `OPENCODE_RUNTIME_TASK_BOARD` DSH 默认 `write`（第二百三十三批；in-tree 强制 off；`off` 可回退）；legacy B06 mapping 用例显式 pin off。
- 9 个 `octo_plan_*` 已按 board/legacy 分支薄包装；逐步下线未开始。
- S3 仅删除 `pendingPlans`（其余未做）；CAS 冲突后的自动重试/人工处置 UI 仍未实现；真实 DSH 0.3/0.2.2 board plan 全生命周期/双写守卫补测。
- 混合 dispatch job 路径默认开启（`OCTO_DISPATCH_JOBS=0` 可关闭）；job ID 已写入 dispatch 记录（第二百三十批）；accepted recovery 按 D-C4-5 以 durable message receipt 为准，m8/m10 crash 已验证。

## 尚未完成（S2 剩余）

- **产品写路径未降级**：`task-plan.ts`/`task-registry.ts`/`dispatch.ts` 仍写自有表；`plan.step` 仍作 overlay/cache；第二百五十二批已加 TaskRegistry 状态写守卫，但字面只读索引/no-step-row 未做；尚未改为读/写 DSH `agentTeams`/`goals`/`jobs` 的单一事实源。
- **`OPENCODE_RUNTIME_TASK_BOARD` 默认 `write`（DSH；第二百三十三批）**：in-tree 仍强制 `off`；`OCTO_RUNTIME_TASK_BOARD=off` 保留 legacy 回退；B06 legacy mapping 用例显式 pin off；legacy plan 仍走 TaskPlan（task-plan/task-registry 写路径未降级）。
- **`octo_plan_*`**：9 个工具已按 board/legacy 分支薄包装（D-C4-2 第一阶段）；逐步下线未开始。
- **双写守卫/CAS**：写前启用、stale revision 回读、直接写拒绝、真实 DSH board plan 生命周期已覆盖；CAS 冲突后的自动重试/人工处置 UI 未实现。
- **S3**：未执行（仅第二百三十二批删除 `pendingPlans`）。
- **jobs/dispatch**：混合 dispatch job 路径已默认开启（第二百二十五～二百二十六批）；job ID 已写入 dispatch 记录（第二百三十批）；accepted recovery 按 D-C4-5 以 durable message receipt 为准（第二百三十一批 m10 crash 5/0 验证）。
- **D-C4-5**：已按建议实施混合路径；0.3/0.2.2 全量各 739/9/0，默认开启 crash tests 通过。
- **D-C4-6（已切换，第二百三十三批）**：DSH 任务板模式默认 `write`；in-tree 强制 `off`；`OCTO_RUNTIME_TASK_BOARD=off` 保留 legacy 回退；B06 legacy mapping 显式 pin off，M2 6c board-aware；runtime 0.3/0.2.2 740/9/0，server DSH 312/1/10；task-plan/task-registry 写路径与 S3 仍待收敛。
- 因此 S2 仍是 WIP；未宣称单一事实源完成，也未删除自有写路径（避免双写/断流）。第二百五十二批将 TaskRegistry 状态写也纳入单写守卫。
