# M11-B-6 / G2 工具面快照（WIP）

- 日期：2026-12-20（第一百八十批）
- 状态：WIP（仅完成工具面快照与原生 multi-agent 工具可见性断言；G2 其余验证未做）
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
- **产品计划工具仍有 9 个 `octo_plan_*` 暴露**：D-C4-2 的「薄包装/逐步下线」尚未实施；工具面尚未收敛到单一原生面。
- **版本差异**：0.3 有 `document_*` 三件套；0.2.2 有 `office_*` 三件套与 `working_directory`。两边都保留 `team_task_*`/`goal_*`/`job_*`/`octo_plan_*`。
- **G2 仍未达成**：产品 `task-plan`/`task-registry` 写路径、双写守卫、CAS 重试/人工处置 UI、jobs 写桥、S3 清理、全量回归与 G2 报告均未完成。
