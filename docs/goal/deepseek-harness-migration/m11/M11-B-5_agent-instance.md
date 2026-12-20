# M11-B-5 M10-E Agent Instance（E-1/E-2 首片）

- 日期：2026-12-20（第一百六十五批）
- 状态：WIP（实例读取模型与家族路由已落地；E-4 已有真实重启证据；E-3 / E-5 / AT-07 未完成）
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
- **状态口径（不伪造）**：只报告有证据的状态——`running`（列表 running 或 timing.active）、`queued`（live + DSH 当前队列/pendingInput 非空）、`idle`（live、非 running、无队列）；其余一律 `unknown`。**冷会话永不显示 idle**。`starting/waiting_tool/waiting_agent/waiting_approval/blocked/recovering/failed/lost/succeeded/cancelled` 需要事件级证据（turn/end reason、open tool、approval/ask、subagent 生命周期），本轮未猜。
- **接口**：`getRuntimeAgentInstances(sessionID)`；`GET /experimental/runtime/session/:sessionID/agent-instances` 在 Hono 与 Effect HttpApi 双栈返回同一 JSON。未映射 404、运行时关闭 503、未挂载 agent registry 501；映射但未物化的会话保留身份与产品会话 ID，状态为 `unknown`。
- **E-4 重启恢复证据（第一百六十六批）**：真实 DSH 下通过 `subagent` 工具委派子会话，验证父子实例与 parent edge、子实例 catalog 条目；`stopRuntime()` 后重新读取，实例 ID、父子边与 preset 保留，冷实例状态 `unknown` 且非 live。

## 测试

- 单元：`test/runtime/m11-b5-agent-instance.test.ts` → **6 pass / 0 fail**（header 优先、subagent/fork 父边、家族与同名兄弟分离、状态证据、catalog/timing/goal/task 富化、未知形状不编造）。
- 真实 DSH：`service.integration.test.ts -t "M11-B-5"`，0.3 与 0.2.2 各 **1 pass / 0 fail**（探针会话的稳定 ID、产品会话、provider/model、`status: idle`、live/running；冷映射会话 `status: unknown` 且非 live）。
- 双栈：`m10-experimental-runtime-gate.test.ts -t "M11-B-5"` 真实 DSH 0.3 **1 pass**；switch-off 本批新增 `agent-instances` 路由 **2 pass**。
- 真实父子/重启：`m11-b5-agent-instance.integration.test.ts`，0.3 与 0.2.2 各 **1 pass**（`subagent` 委派真实子会话；父子身份、catalog、stopRuntime 后身份/父边/preset 保留、冷实例 unknown）。
- `bun typecheck`（packages/opencode）→ exit 0。

## 未完成 / 缺口

- **E-1 状态枚举**：waiting_tool / waiting_agent / waiting_approval / blocked / recovering / failed / lost / succeeded / cancelled 尚未从事件推导；`finishedAt` 目前保持未知（无可靠生命周期终点）。
- **E-3 拓扑改造**：`agent-topology.tsx` 仍按 agent 名兜底、过滤无步骤 owner、无 waiting/blocked/lost、同名不分离；未动产品视图（G2 闸门内只做后端实例数据）。
- **E-4 重启恢复**：真实 `stopRuntime()` 后重读已验证身份/父边/preset 保留（第一百六十六批）；尚未产出 `lost` 状态，也未验证重启后 resume 子会话与主 Agent 拓扑展示。
- **E-5 原生底座**：`jobController` 挂载与 products 侧映射尚未开始。
- **AT-07**：两个同名子 Agent 并行且其一继续委派、重启保持层级的真实验收未执行。
