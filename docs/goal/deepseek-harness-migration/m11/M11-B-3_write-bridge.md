# M11-B-3 C-4 S2 原生任务板写桥（WIP）

- 日期：2026-12-19（第一百五十八批）；2026-12-20（第一百六十二批）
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

## 尚未完成（S2 剩余）

- **产品写适配未切换**：`task-plan.ts` / `task-registry` / `dispatch.ts` 仍写自有表；尚未改为读/写 DSH `agentTeams` / `goals` / `jobs`。
- 产品任务板写前启用与 CAS 冲突回读已落地（第一百六十二批）；`TeamProjection.failure` 已于第一百七十九批透出到 Agent Instance 与拓扑；工具面快照已记录（第一百八十批：0.3 52 / 0.2.2 53，9 个 `octo_plan_*` 仍暴露）；`octo_plan_*` 薄包装/下线、双写守卫测试、CAS 冲突后的自动重试/人工处置 UI 仍未实现。
- jobs 写桥未做（仅 team tasks + goals）。
- 因此 S2 仍是 WIP；未宣称单一事实源完成，也未删除自有写路径（避免双写/断流）。
