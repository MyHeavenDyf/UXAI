# M11-B-5 M10-E Agent Instance（E-1/E-2 首片）

- 日期：2026-12-20（第一百六十五～一百六十九、一百七十五、一百七十六、一百七十八、一百七十九、二百三十九、二百四十八、二百五十四、二百五十五批）；2026-12-21（第二百五十七批）
- 状态：WIP（实例读取模型与家族路由已落地；E-4 已有真实重启证据；E-3 拓扑已接入真实实例数据；E-5 原生底座已核验；AT-07 后端场景已验；标题栏独立实例入口已加并完成真实 DSH GUI 走查（mock provider）；GUI 重启后层级已截图（第二百四十八批）；第二百五十四批 `lost`、第二百五十五批 `recovering` 由产品计划运行步骤状态映射（仅计划 worker；DSH live/terminal 证据优先）；第二百五十七批 `starting` 由 live、非 seeded、有 parent catalog 且无 turn 证据的 subagent 映射（真实 DSH 瞬态未单独观察））
- 范围：`packages/opencode/src/runtime/agent-instance.ts`、`session-view.ts`、Hono / HttpApi runtime 路由、测试

## 已完成（E-1 / E-2 首片）

- **稳定实例 ID 与家族**：`agentInstanceID(dshSessionID) = dsh:<节点>`；`agentInstanceFamily` 从请求会话沿父边找 root，再 BFS 返回 root 与全部后代。普通 fork 的 `parentSession` 不当作 Agent 父边（仅 `origin: subagent` 才是委派边；无 header 时回落列表 `parentSessionId` 与产品映射 `parentDSHSessionID`）。
- **数据来源**：
  - DSH session header：`parentSession` / `origin` / `delegationDepth` / `agentPreset` / `isSeeded` / `cwd` / `createdAt`；
  - DSH 列表摘要：`agentAvailable` / `running` / `updatedAt` / `cwd` / `parentSessionId`；
  - 产品映射：产品会话 ID、agent/title、记录路由 provider/model、映射父边与创建时间；
  - 宿主 `RuntimeInstances`（runtime 实例 ID）、`RuntimeTurns`（当前 turn/step）；
  - 实时投影：`subagentTiming`、`subagentCatalog`、`goal`、`agentTeam`（按 `ownerId` 取当前 in_progress 任务；子实例的 catalog 条目来自父会话）。
- **实例字段**：productSessionID、preset、parentInstanceID/parentDSHSessionID、agent/title/cwd/origin/delegationDepth/isSeeded、provider/model、runtimeInstanceID、currentStep、startedAt（header.createdAt）、heartbeatAt（timing.active.through）、updatedAt、live/running/queued、timing/catalog/goal/currentTask。
- **状态口径（不伪造）**：只报告有证据的状态——`waiting_approval`（待决 approval）、`waiting_agent`（开放 tool 为 `wait_agent`/`subagent`/`subagent_fork`）、`waiting_tool`（其他开放 tool）、`running`（列表 running 或 timing.active）、`queued`（live + DSH 当前队列/pendingInput 非空）、`blocked`（DSH turn/end `blocked` 或 goal phase blocked）、`failed`（turn/end `error`/`interrupted`）、`cancelled`（`aborted`）、`succeeded`（turn/end `completed` 且 `origin: subagent`）、`idle`（live、非 running、无队列且无终态）；其余一律 `unknown`。**冷会话永不显示 idle**；`lost`/`recovering` 由产品计划运行步骤状态映射（第二百五十四/二百五十五批；仅计划 worker，DSH live/terminal 证据优先，无计划会话仍 unknown）；`starting` 由 live、非 seeded、有 parent catalog 且无 turn 证据的 subagent 映射（第二百五十七批；真实 DSH 瞬态未单独观察），不猜。
- **接口**：`getRuntimeAgentInstances(sessionID)`；`GET /experimental/runtime/session/:sessionID/agent-instances` 在 Hono 与 Effect HttpApi 双栈返回同一 JSON。未映射 404、运行时关闭 503、未挂载 agent registry 501；映射但未物化的会话保留身份与产品会话 ID，状态为 `unknown`。
- **E-4 重启恢复证据（第一百六十六批）**：真实 DSH 下通过 `subagent` 工具委派子会话，验证父子实例与 parent edge、子实例 catalog 条目；`stopRuntime()` 后重新读取，实例 ID、父子边与 preset 保留，冷实例状态 `unknown` 且非 live。
- **状态证据（第一百六十七批）**：事件桥新增开放 tool call、待决 approval（`approval/asked`/`approval/decided`）与 DSH turn/end kind 的活动记录（新 turn 清除旧终态与 pending，session 删除/过期释放）；实例状态按上述证据映射，真实 DSH 中 root 为 `idle`、完成委派的子实例为 `succeeded`。
- **E-3 拓扑改造首片（第一百六十八批）**：`agent-topology.tsx` 不再按 agent 名兜底（无 workerSessionID 的步骤改为 `step:<stepId>` 独立节点）；owner 即使无直接步骤也保留；节点状态按步骤证据映射 `running/idle/waiting/blocked/lost`（queued、等待确认、失联不再显示为空闲）；新增 `task.topology.waiting/blocked/lost/unassigned` en/zh 与 fallback。尚未接入 `/agent-instances` 实例数据。
- **E-3 实例数据接线（第一百七十八批）**：`AgentTopology` 自动读取 `/experimental/runtime/session/:id/agent-instances`，按真实 `parentInstanceID` 展示实例层级；无步骤子实例也可见，同 preset 兄弟实例不合并；plan step 会话与真实实例按 `productSessionID` 合并；实例状态映射为 `running/waiting/blocked/lost/failed/cancelled/succeeded/unknown`，缺失父边不伪造。无 provider 的独立渲染/测试回落为纯 plan 拓扑。
- **E-5 原生底座（第一百六十九批核验，第一百七十六批补嵌套委派，第二百零二批补 jobs read/kill）**：`agentTeams`/`goals`/`subagents`/session header/projections 已由 C-4 S1 只读桥接与 Agent Instance 使用；`jobController` 未单独挂载，按任务书允许的替代方案使用进程内 `ctx.jobs` 路由（`GET /session/jobs`，第二百零二批补 `GET /session/jobs/read`、`POST /session/jobs/kill`）；`agentTeams` 默认关闭由任务板首次写入前的 `setEnabled(root, true)` 解锁（M11-B-3）；profile 补 `subagent.maxDepth=2`（DSH 默认 1），允许 AT-07 的「子 Agent 再委派一层」。产品侧 `task-plan`/`dispatch`/`task-registry` 的去重写路径：board adapter/read merge 已落地，完整 dispatch→jobs 与 S3 仍待 M11-B-3。
- **E-1 finishedAt（第一百七十五批）**：`turn/end` 的 durable time 经事件映射保留，事件桥 `lastTurnEnd.at` 记录；实例 `finishedAt` 优先取该值，否则在非 active 时取 `timing.lastTurnEndedAt`；运行中不伪造，冷会话重启后仍未知。真实 DSH root/子实例均验证有值，`stopRuntime()` 后冷实例 `finishedAt` 未知。
- **AT-07 后端场景（第一百七十六批）**：真实 DSH 同一父 Agent 在一个 assistant 消息里并行发起两个同 preset 子 Agent；子 A 再委派孙 Agent（`subagent.maxDepth=2`）；验证三个层级稳定实例 ID、父子边、同级实例不合并、父会话 catalog 条目；`stopRuntime()` 后三层身份/父边保留、冷实例 `unknown`。
- **TeamProjection.failure 透出（第一百七十九批）**：Agent Instance 富化读取 `agentTeam.failure`，`RuntimeAgentInstance.teamFailure` 原样透出，不伪造任务；拓扑显示 `task.topology.teamFailure` 原因（en/zh/fallback）。
- **AT-07 标题栏独立实例入口（第二百二十八批）**：`AgentTopology` 支持无产品 plan 的实例渲染（`plan?` + `sessionID`）；新增 `AgentInstancesEntry`，读取 `/experimental/runtime/session/:id/agent-instances`，仅在会话有实例时显示，标题栏挂载；实例树不再依赖 plan 的 `hasDelegation`。真实 AT-07 场景（无 plan）因此有产品入口。**Make Dock 的 `hasDelegation` 展示条件未改**（`session-task-plan.tsx` 属外部并发保护文件）；真实 DSH GUI 走查待 M11-0-14。
- **AT-07 标题栏入口视图与组件测试（第二百三十六批）**：`AgentInstancesEntry` 拆为 hook 外壳与可独立挂载的 `AgentInstancesEntryView`（接受 `instances` override）；新增 `agent-instances-entry.test.tsx`，验证有 4 个实例时标题栏触发器显示计数「4」与无 plan 实例树（root、2 子、1 孙），无实例时整条入口隐藏。组件测试用轻量 Popover 桩验证触发器与面板组合；真实 Kobalte 弹层与真实 DSH GUI 走查仍待 M11-0-14。
- **E-1 `starting`（第二百五十七批）**：live、非 seeded、有 parent catalog、且无 running/queued/currentTurn/currentStep/lastTurnEnd/timing 证据的 subagent 标为 `starting`；root、seeded、已有 turn 证据或冷会话不标 starting。真实 DSH 的启动瞬态未单独捕获。
- **E-1 `recovering`（第二百五十五批）**：产品计划步骤处于 `recovering` 或 `queued_after_interruption` 时，将其实际 worker session 标为 `planRecovering`；`agentInstanceStatus` 在 DSH 无 live/terminal 证据时返回 `recovering`，`lost` 优先，DSH live/terminal 证据优先；计划 owner 不误标。
- **E-1 `lost`（第二百五十四批）**：产品计划运行中步骤的 owner 进程已退出（`ownerAlive=false`）时，将该步骤实际 worker session 的 Agent Instance 标为 `lost`；计划 owner 不因委派 worker 丢失而误标；无计划会话仍按 DSH 证据显示 unknown。`starting/recovering` 仍无可靠原生信号，不猜。
- **AT-07 真实 DSH GUI 走查（第二百三十九批）**：clean G2 app + 真实 DSH 0.3 backend + mock provider；发送 `at07-parent-probe`，父 Agent 并行委派 child-a/child-b，child-a 再委派 grandchild；标题栏入口显示 `Agents 4`，面板显示 4 个节点（root octo_make Idle、两个 octo-passthrough 子实例、孙实例 Succeeded），无产品 plan。修复三个产品问题：标题栏在 SyncProvider 外导致 app 崩溃（`optionalSync` + 回归测试）；入口只取一次导致计数停在 1（2s 轮询）；app 用 `instanceID` 而 backend 返回 `id` 导致拓扑折叠（改用 `id`）。证据：`evidence/b5/at07-titlebar-entry.png`。
- **AT-07 GUI 重启层级（第二百四十八批）**：clean G2 app + DSH 0.3；在实时会话（标题栏 `Agents 4`、四节点无 plan 树）后停止并重启 backend，重载 app；标题栏仍为 `Agents 4`，拓扑仍为 4 节点（root `octo_make`、2 个 `octo-passthrough` 子实例、1 个孙实例），父子关系、preset、会话 ID 均保留。冷实例按既定口径显示 `Unknown · 0 steps`（不伪造 succeeded）。证据：`evidence/b5/at07-restart.png`。这关闭「GUI 重启后的层级未单独截图」；重启后 resume 子会话仍未验证。

## 测试

- 单元：`test/runtime/m11-b5-agent-instance.test.ts` → **9 pass / 0 fail**（header 优先、subagent/fork 父边、家族与同名兄弟分离、等待/终态状态映射、catalog/timing/goal/task 富化、未知形状不编造）；活动跟踪 `m11-b5-agent-instance-activity.test.ts` → **1 pass**；`event-bridge.test.ts` → **8 pass**。
- 真实 DSH：`service.integration.test.ts -t "M11-B-5"`，0.3 与 0.2.2 各 **1 pass / 0 fail**（探针会话的稳定 ID、产品会话、provider/model、`status: idle`、live/running；冷映射会话 `status: unknown` 且非 live）。
- 双栈：`m10-experimental-runtime-gate.test.ts -t "M11-B-5"` 真实 DSH 0.3 **1 pass**；switch-off 本批新增 `agent-instances` 路由 **2 pass**。
- 真实父子/重启：`m11-b5-agent-instance.integration.test.ts`，0.3 与 0.2.2 各 **1 pass**（`subagent` 委派真实子会话；父子身份、catalog、root `idle`/子 `succeeded`、stopRuntime 后身份/父边/preset 保留、冷实例 unknown）。
- 拓扑：`agent-topology.test.tsx` → **7 pass / 0 fail**（同 agent 名不合并、无步骤 owner、waiting/blocked/lost 非空闲、DOM 状态标签）；`task-center-a11y-i18n.m10.test.tsx` + `at23-i18n.test.ts` → **17 pass / 0 fail**；app typecheck exit 0。
- E-5 核验：`m10-c4-s1-read-bridge.test.ts` → **24 pass**；真实 DSH 0.3 `service.integration.test.ts` + `m10-experimental-runtime-gate.test.ts -t "M10-C-4 S1"` → **2 pass**；真实 DSH 0.3 `service.integration.test.ts -t "M11-B-3"` → **2 pass**（任务板写入 + 首次写入前启用 Agent Teams）。
- finishedAt：`m11-b5-agent-instance.test.ts` + activity + `events.test.ts` + `event-bridge.test.ts` → **26 pass**；真实 DSH 0.3/0.2.2 `m11-b5-agent-instance.integration.test.ts` → 各 **1 pass**；opencode typecheck exit 0。
- AT-07 后端：真实 DSH 0.3/0.2.2 `m11-b5-agent-instance.integration.test.ts` → 各 **2 pass**（含三层实例树）；`profile.test.ts` → **4 pass**（maxDepth 行）；`m10-a2-a5-dynamic-scope.integration.test.ts` → **5 pass**；`service.integration.test.ts -t "M10-C-1: the four composition plugins"` → **1 pass**；opencode typecheck exit 0。
- E-3 实例接线：`agent-topology.test.tsx` → **10 pass**（含真实实例层级/无步骤子实例/状态映射）；`task-center-a11y-i18n.m10.test.tsx` → **11 pass**；app typecheck exit 0。
- TeamProjection.failure：`m11-b5-agent-instance.test.ts` → **11 pass**；真实 DSH 0.3 `service.integration.test.ts -t "M11-B-5"` → **1 pass**；`agent-topology.test.tsx` → **11 pass**；`task-center-a11y-i18n.m10.test.tsx` → **11 pass**；app/opencode typecheck exit 0。
- AT-07 独立实例入口：`agent-topology.test.tsx` → **12 pass / 0 fail**（新增无 plan 三层实例；同名兄弟分离、无步骤 owner 保留）；app typecheck exit 0；app 全量 **2095/278/3**（同 278 fail/3 errors，较 clean HEAD +1 pass）。
- AT-07 标题栏入口组件测试：`agent-instances-entry.test.tsx` → **2 pass / 0 fail**；`agent-topology.test.tsx` → **12 pass / 0 fail**（定向合计 14/0）；app typecheck exit 0；app 全量 **2101/278/3**（主工作树含并发 app 改动；同 278 fail/3 errors，新增测试 +2 pass）。
- AT-07 真实 DSH GUI：clean G2 app + DSH 0.3 backend；entry 3/0、topology 12/0、定向 15/0；app typecheck 0；app 全量 **2102/278/3**（同 278 fail/3 errors）；证据 `evidence/b5/at07-titlebar-entry.png`。
- AT-07 GUI 重启层级：clean G2 app + DSH 0.3；backend stop/start 后重载 app，`Agents 4` 与四节点父子层级保留；冷状态 `Unknown`；证据 `evidence/b5/at07-restart.png`。
- E-1 starting/lost/recovering：`m11-b5-agent-instance.test.ts` + `m11-b5-agent-instance-activity.test.ts` 14 pass / 0 fail；in-tree runtime 全量 576 pass / 240 skip / 0 fail；真实 DSH 0.3/0.2.2 `m11-b5-agent-instance.integration.test.ts` 各 2 pass；`service.integration.test.ts -t "M11-B-5"` 各 1 pass；opencode typecheck 0。
- `bun typecheck`（packages/opencode）→ exit 0。

## 未完成 / 缺口

- **E-1 状态枚举**：waiting_tool / waiting_agent / waiting_approval / blocked / failed / cancelled / succeeded 已按证据映射；`lost`/`recovering` 由产品计划运行步骤状态映射（第二百五十四/二百五十五批；仅计划 worker，DSH live/terminal 证据优先）；`starting` 由 live 非 seeded 有 catalog 且无 turn 证据的 subagent 映射（第二百五十七批；真实 DSH 瞬态未单独观察）；`finishedAt` 已按 turn/end 与 timing 证据填充（第一百七十五批），冷会话仍未知。
- **E-3 拓扑改造（剩余）**：agent 名兜底、无步骤 owner 过滤、waiting/blocked/lost 非空闲已改（第一百六十八批）；已接入 `/agent-instances` 并展示无步骤子实例（第一百七十八批）；标题栏独立实例入口已加（第二百二十八批）；真实 DSH GUI 已走查（第二百三十九批）。**plan Dock 仍受 `hasDelegation` 展示条件约束**：没有 plan 或 plan 无委派步骤时，Dock 内不显示实例树（外部并发保护文件未改）。
- **E-4 重启恢复**：真实 `stopRuntime()` 后重读已验证身份/父边/preset 保留（第一百六十六批）；第一百七十六批验证三层父子层级在重启后保留；第二百四十八批补 GUI 重启层级截图（`Agents 4` 与四节点，冷状态 Unknown）；第二百五十四批补 `lost`（产品计划 owner 存活状态）；仍未验证重启后 resume 子会话。
- **E-5 原生底座（剩余）**：`jobController` 以进程内 `ctx.jobs` 路由替代（任务书允许；list/read/kill）；原生服务读取/写入与 `agentTeams.setEnabled` 已验；完整 dispatch→jobs 与 S3 仍待 M11-B-3。
- **AT-07**：真实 DSH 后端已验「两个同 preset 子 Agent 并行、其一继续委派、重启保持三层层级」；拓扑单测已验无步骤 owner、无步骤子实例与 waiting/blocked/lost 非空闲；产品拓扑已接入真实实例数据；标题栏独立实例入口已加并补组件测试；真实 DSH GUI 走查已通过（mock provider，标题栏 `Agents 4` / 四节点无 plan 实例树）；第二百四十八批补 GUI 重启层级截图（四节点层级保持，冷状态 Unknown）。**剩余**：`starting` 映射已实现但真实 DSH 启动瞬态未单独观察（`lost`/`recovering` 已由计划状态映射，第二百五十四/二百五十五批）；plan Dock 的 `hasDelegation` 条件仍受保护文件约束；重启后 resume 子会话未验证。
