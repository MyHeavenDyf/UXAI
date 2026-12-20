# M11-B-6 / G2 工具面快照（WIP）

- 日期：2026-12-20（第一百八十、二百批）
- 状态：WIP（工具面快照 + S2 写适配/读合并/SSE/恢复证据 + 当前 HEAD runtime 0.3 全量；G2 仍缺 jobs、S3、server/app 当前 HEAD 全量与 G2 报告）
- 命令（`packages/opencode`，真实 DSH）：
  - 0.3：`OCTO_DSH_BIN=…/dsh03/... OCTO_NODE_BIN=…/.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime/service.integration.test.ts -t "exposes the essential DSH tool surface" --timeout 300000`
  - 0.2.2：同上，`OCTO_DSH_BIN=…/.tmp/dsh/...`
- 结果：0.3 **52 个工具**、0.2.2 **53 个工具**；两个版本各 **1 pass / 0 fail / 19 expect**。

## 0.3.0-rc.2（52）

`ask_user_question`, `bash`, `create_goal`, `document_convert`, `document_recalculate`, `document_render`, `edit`, `exit_plan_mode`, `extract_document`, `get_goal`, `glob`, `grep`, `job_kill`, `job_list`, `job_output`, `list_agents`, `list_mcp_resource_templates`, `list_mcp_resources`, `load_components_docs`, `octo_plan_cancel`, `octo_plan_checkpoint`, `octo_plan_claim`, `octo_plan_complete`, `octo_plan_create`, `octo_plan_fail`, `octo_plan_milestone`, `octo_plan_ready`, `octo_plan_status`, `plugin_manager`, `present`, `read`, `read_image`, `read_mcp_resource`, `schedule_create`, `schedule_edit`, `schedule_list`, `schedule_view`, `send_message`, `skill`, `subagent`, `subagent_fork`, `team_task_create`, `team_task_get`, `team_task_list`, `team_task_update`, `todo_write`, `update_goal`, `wait_agent`, `web_fetch`, `web_search`, `workflow`, `write`

## 0.2.2-rc.5（53）

`ask_user_question`, `bash`, `create_goal`, `edit`, `exit_plan_mode`, `extract_document`, `get_goal`, `glob`, `grep`, `job_kill`, `job_list`, `job_output`, `list_agents`, `list_mcp_resource_templates`, `list_mcp_resources`, `load_components_docs`, `octo_plan_cancel`, `octo_plan_checkpoint`, `octo_plan_claim`, `octo_plan_complete`, `octo_plan_create`, `octo_plan_fail`, `octo_plan_milestone`, `octo_plan_ready`, `octo_plan_status`, `office_convert`, `office_recalculate`, `office_render`, `plugin_manager`, `present`, `read`, `read_image`, `read_mcp_resource`, `schedule_create`, `schedule_edit`, `schedule_list`, `schedule_view`, `send_message`, `skill`, `subagent`, `subagent_fork`, `team_task_create`, `team_task_get`, `team_task_list`, `team_task_update`, `todo_write`, `update_goal`, `wait_agent`, `web_fetch`, `web_search`, `workflow`, `working_directory`, `write`

## 结论

- **原生 multi-agent 工具在 0.3 与 0.2.2 都模型可见**：`team_task_create/list/get/update`、`get_goal/create_goal/update_goal`、`subagent`/`subagent_fork`/`send_message`/`list_agents`/`wait_agent`、`todo_write`、`job_kill/job_list/job_output`。
- **产品计划工具仍有 9 个 `octo_plan_*` 暴露**：create/claim/complete/fail/status/ready 已按 board source 做薄包装，cancel 为 plan 级 `beginCancel`，checkpoint/milestone 保持 overlay；D-C4-2 的「逐步下线/S3 收敛」尚未实施；工具面尚未收敛到单一原生面。
- **版本差异**：0.3 有 `document_*` 三件套；0.2.2 有 `office_*` 三件套与 `working_directory`。两边都保留 `team_task_*`/`goal_*`/`job_*`/`octo_plan_*`。
- **G2 仍未达成**：jobs 写桥/`ctx.jobs` 接入 dispatch、S3 清理、当前 HEAD 的 server/app 全量回归、G2 报告未完成；`plan.step` 仍为 overlay/cache，尚未改为 no-step-row 方案。

## S2 证据（第一百八十七～一百九十九批）

- 任务板映射/开关（第一百八十七批）、`PlanBoard` create/claim/complete/fail（第一百八十八批）、真实 DSH 0.3/0.2.2 `M11-B-3` 5 pass（第一百八十九批）、read merge 与产品 API detail/list（第一百九十七/一百九十八批）、board SSE 轮询（第一百九十九批）已落地。
- 失败依赖回退（第一百九十批）、board cancel（第一百九十一批）、pause/resume（第一百九十二批）、dispose（第一百九十三批）、task-bridge 路由（第一百九十四批）、host recovery 跳过/board-aware host recovery（第一百九十五/一百九十六批）已落地。
- 双写守卫：board plan 的直接 product claim/complete/fail/interrupt/resume/cancel/dispose 被拒绝；原生 DSH 写后 plan 表不独立变更（真实 DSH 测试）；冷会话 `live:false`；CAS 冲突回读。
- 测试：stub `m11-b3-plan-board.test.ts` **20 pass**；真实 DSH `M11-B-3` 0.3/0.2.2 各 **5 pass**；`m8-b05-bridges.test.ts` **25 pass**；agent-tasks 服务端 **24 pass**；`m11-b3-plan-board` + `task-plan` **54 pass**；opencode typecheck exit 0。
- `plan.step` 仍保留作为 overlay/cache；`octo_plan_*` 9 个工具仍暴露；S3 清理与逐步下线未做。

## 当前 HEAD 全量（第二百批）

- HEAD：`653ad9346`。
- runtime 0.3 全量：`OCTO_DSH_BIN=.tmp/dsh03/... OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000` → **728 pass / 9 skip / 0 fail**（737 tests / 101 files，718.19s），exit 0。
- runtime 0.2.2 全量：同上命令，`OCTO_DSH_BIN=.tmp/dsh/...` → **728 pass / 9 skip / 0 fail**（737 tests / 101 files，545.90s），exit 0。
- server DSH / in-tree、packages/app 当前 HEAD 全量：尚未重跑；上一轮 M11-0-14 基线为 server DSH **311/1/11**、in-tree **317/1/5**、app **2095/278/3**（app 工作区含并发未提交改动）。
