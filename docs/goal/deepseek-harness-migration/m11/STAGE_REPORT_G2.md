# STAGE_REPORT_G2（M11-B / G2 验证报告）

- 日期：2026-12-20（第二百一十八批）
- 分支：`exp/harness-base-switch`；产品代码 HEAD `417d03c72`（hybrid dispatch job path 后）
- **结论：G2 未达成（NOT ACHIEVED）**。M11-C（M10-F/G/H）继续不开发。
- 说明：`exp/m11-a3-trial` 是独立的 A-3 试合并分支（39/39 冲突已解，未合入本分支/未合入 dev）；本报告只针对主分支的 M11-B / G2 证据，A-3 证据见 `M11-A-3_conflicts.md` / `M11-A-5_regression.md`。

## 1. G2 退出标准

任务书 §1.4：M11-B 完成（C-4 S1/S2 与 M10-E 完成，真实实例数据与事件查询就绪；AT-07）。§4 M11-B-6：`test/runtime`（0.3/0.2.2）全量、`packages/app` 全量、工具面快照、双写守卫/CAS/冷会话、`/capabilities` 与 `exposed`、G2 报告；验收为「G2 达成；证据入库」。

## 2. 已完成/已有证据

| 项 | 状态 | 证据 |
| --- | --- | --- |
| C-4 S1 只读桥（team-tasks/goal/jobs/subagent-tree） | 完成 | 24 单元 + 真实 DSH 2 pass |
| C-4 S2 任务板写适配 | 部分完成 | `plan-board.ts` create/claim/complete/fail/cancel/pause/resume/dispose；真实 DSH 0.3/0.2.2 各 5 pass；`plan-board` 20 pass |
| S2 单写守卫/CAS/冷会话 | 完成（产品侧 board plan） | board plan 直接写拒绝、`withBoardWrite`、CAS/Goal 错误码、冷会话 409 |
| S2 read merge | 完成 | `statusBoardPlan`/`readyBoardPlan`；产品 API detail/list 走 read merge |
| S2 board SSE | 部分完成（轮询） | 2s 轮询 `statusBoardPlan`，按 `boardPlanSignature` 发布 updated；未做真实 DSH SSE e2e |
| S2 jobs 控制 | 部分完成 | `GET /session/jobs` + read/kill/start/complete/get/wait 桥；第二百二十五批 D-C4-5 混合 dispatch job 路径（`OCTO_DISPATCH_JOBS=1`，默认 off）；S1+S2 42 pass；真实 DSH 0.3 crash tests 7/0 + 5/0（flag=1） |
| M10-E Agent Instance | 后端/实例证据完成 | 稳定 `dsh:<节点>` 实例、家族/父边、投影/实例富化、双栈 `agent-instances` 路由；真实 DSH 父子/三层/catalog/stopRuntime 重启；AT-07 后端 |
| M10-E E-5 原生底座 | 基本完成 | agentTeams/goals/subagents/session header/projections；`ctx.jobs` list/read/kill 替代 jobController；`subagent.maxDepth=2` |
| M11-B-6 工具面 | 已有快照 | 0.3 52 / 0.2.2 53 工具；`team_task_*`/`goal_*`/`job_*`/`todo_write`/`subagent*` 模型可见；9 个 `octo_plan_*` 仍暴露 |
| 全量测试（code HEAD `653ad9346`） | 已跑 | runtime 0.3/0.2.2 各 728/9/0；server DSH 312/1/10、in-tree 317/1/5；app 2098/278/3；desktop 338/0；typecheck exit 0（见 M11-B-6 / M11-0-14） |
| 双写守卫/CAS/冷会话 | 完成 | 见 M11-B-3 / M11-B-6 |

## 3. G2 未达成原因（剩余项）

1. **C-4 S2 完整 dispatch→`ctx.jobs` 接入未完成（混合路径已实现，默认 off）**：jobs start/complete/get/wait 桥已提供；第二百二十五批按 D-C4-5 建议实现混合路径（prompt job 通过 `sessionController.prompt` 入队并回报 `accepted:<messageId>[:reused]`，产品 dispatch 保留消息收据/幂等账本）；0.3 `m8-dispatch-crash` 7/0、`m10-receipt-crash` 5/0（flag=1）。**默认仍 off**：待 0.2.2/全量 runtime 验证后切换默认；job ID 尚未写入 dispatch 记录。任务书 S2 的 jobs 写桥要求仍未完全满足。
2. **C-4 S3 清理未执行**：`task-plan`/`dispatch`/`task-registry` 的写入路径仍保留；`plan.step` 仍为 overlay/cache，未采用 no-step-row 设计；未清理旧表/死路径。
3. **`octo_plan_*` 收敛未完成**：9 个 `octo_plan_*` 仍暴露（薄包装部分落地）；D-C4-2 的逐步下线未完成。
4. **M11-B-5 AT-07 产品 Dock/GUI 未做**：产品侧 Dock 展示条件未改，`starting/recovering/lost` 未产出；AT-07 目前只有后端/实例证据，不是产品验收。
5. **M11-B-6 G2 报告/签署**：本报告为现状报告，G2 未签署；工具面/能力面/全量证据需在最终代码 HEAD 重跑并归档。
6. **全量矩阵口径**：runtime/server/app/desktop 全量测于 code HEAD `653ad9346`；之后加入了 jobs read/kill（`cabe32575`）、start/complete（`5ecd2b3b3`）、get/wait（`f42c9f452`）桥与混合 dispatch job 路径（`417d03c72`），目标测试 S1+S2 42 pass/opencode typecheck/0.3 crash tests 已过，但全量尚未在该 HEAD 重跑。
7. **A-3 试合并未集成**：`exp/m11-a3-trial` 的 39/39 冲突解决与定向/全量测试是 A 的证据，不改变主分支 G2 状态；A-7 正式集成未授权。

## 4. 结论与下一步

- **G2 未达成；不得宣称 G2 / M11-B 完成；不得开始 M11-C（M10-F/G/H）**。
- 下一步（按任务书）：
  1. 明确并实现 dispatch→`ctx.jobs` 落点；
  2. 执行 S3 清理，收敛 `octo_plan_*` 与 `plan.step`；
  3. 完成 M11-B-5 AT-07 产品 Dock/GUI 与 `starting/recovering/lost`；
  4. 在最终代码 HEAD 重跑 runtime/server/app/desktop 全量并归档，更新本报告后申请 G2 签署。
