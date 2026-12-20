# M11-B-6 / G2 工具面快照（WIP）

- 日期：2026-12-20（第一百八十、二百、二百零一批）；2026-12-21（第二百五十六批刷新）
- 状态：WIP（工具面快照 + S2 写适配/读合并/SSE/恢复证据 + 混合 dispatch job 默认开启 + 当前代码 `dd6fcc542` 完整全量；server DSH 1 条 JSON parity 隔离 flake（R-167）；G2 仍缺 S2 字面只读/no-step-row 收口（task-plan 写路径、`octo_plan_*` 收敛）、S3、AT-07 plan Dock 残余与 G2 报告签署）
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
- **G2 仍未达成**：jobs read/kill、start/complete（第二百二十二批）、get/wait（第二百二十三批）桥已做；第二百二十五～二百二十六批按 D-C4-5 建议实现并默认开启混合 dispatch job 路径（`OCTO_DISPATCH_JOBS=0` 可关闭）；第二百三十三批 DSH 任务板默认 `write`（in-tree off；`off` 可回退）；runtime 0.3/0.2.2 各 **740/9/0**，默认开启 m8 crash 7/0，server DSH 312/1/10；**剩余**：`task-plan`/`task-registry` 仍写自有表、`octo_plan_*` 薄包装已做但逐步下线未开始、S3 清理仅启动（已删 `pendingPlans`，其余未做）、G2 报告未签署；`plan.step` 仍为 overlay/cache，尚未改为 no-step-row 方案。server DSH 10 条失败均为已知类别（5 UI fallback + Studio board + 4 M10-C-3 preset drift），无新增；app fail/errors 与上一轮相同（工作区含并发未提交 app 改动）。

> **G2 报告**：`STAGE_REPORT_G2.md`（2026-12-20，第二百一十八批）给出当前证据与未达成原因；本报告不签署 G2，G2 仍为 NOT ACHIEVED。

## S2 证据（第一百八十七～二百零二批）

- 任务板映射/开关（第一百八十七批）、`PlanBoard` create/claim/complete/fail（第一百八十八批）、真实 DSH 0.3/0.2.2 `M11-B-3` 5 pass（第一百八十九批）、read merge 与产品 API detail/list（第一百九十七/一百九十八批）、board SSE 轮询（第一百九十九批）已落地。
- 失败依赖回退（第一百九十批）、board cancel（第一百九十一批）、pause/resume（第一百九十二批）、dispose（第一百九十三批）、task-bridge 路由（第一百九十四批）、host recovery 跳过/board-aware host recovery（第一百九十五/一百九十六批）已落地。
- jobs read/kill 桥（第二百零二批）：in-process `ctx.jobs` `GET /session/jobs/read`、`POST /session/jobs/kill`；冷会话读 `live:false`、kill `SESSION_NOT_LIVE`；`control.ts`/`session-view.ts` 宿主包装。仍非完整 dispatch→jobs 迁移。
- 双写守卫：board plan 的直接 product claim/complete/fail/interrupt/resume/cancel/dispose 被拒绝；原生 DSH 写后 plan 表不独立变更（真实 DSH 测试）；冷会话 `live:false`；CAS 冲突回读。
- 测试：stub `m11-b3-plan-board.test.ts` **20 pass**；真实 DSH `M11-B-3` 0.3/0.2.2 各 **5 pass**；`m8-b05-bridges.test.ts` **25 pass**；agent-tasks 服务端 **24 pass**；`m11-b3-plan-board` + `task-plan` **54 pass**；opencode typecheck exit 0。
- jobs 测试：`m10-c4-s2-write-bridge.test.ts` **11 pass**；S1+S2 **35 pass**；opencode typecheck exit 0。
- `plan.step` 仍保留作为 overlay/cache；`octo_plan_*` 9 个工具仍暴露；S3 清理与逐步下线未做。

## 全量复验（第二百五十八批，code HEAD `dd6fcc542`）

- 证据：`evidence/m11-b6/full-matrix-dd6fcc542.txt`。
- runtime 0.3/0.2.2 全量：各 **742 pass / 9 skip / 0 fail**（751 tests / 101 files；697.45s / 524.06s），exit 0。
- server DSH 0.3 全量：**311 pass / 1 todo / 11 fail**（323 tests / 54 files，83.27s/83.51s 两次）；已知 10 条 + 1 条 `HttpApi JSON parity` 隔离 flake（expected 2 sessions, received 4；R-167）；该测试单独复跑 **2 pass / 0 fail**；in-tree server 全量 **317 pass / 1 todo / 5 fail**（已知 5 UI fallback）。
- app 全量：**2102 pass / 278 fail / 3 errors**（2380 tests / 226 files，45.78s）；desktop 全量：**338 pass / 0 fail**（338 tests / 31 files，49.01s）。
- typecheck：opencode / app / ui / desktop 均 exit 0。
- 结论：runtime 全绿；server DSH 多 1 条测试隔离 flake（隔离复跑通过、in-tree 全量无此失败，无产品代码路径证据）；G2 仍未达成（S2/S3、AT-07 plan Dock 残余、最终签署）。

## 全量复验（第二百五十六批，code HEAD `41fb1bcc7`）

- 证据：`evidence/m11-b6/full-matrix-41fb1bcc7.txt`。
- runtime 0.3 全量：**741 pass / 9 skip / 0 fail**（750 tests / 101 files，702.43s），exit 0。
- runtime 0.2.2 全量：**741 pass / 9 skip / 0 fail**（750 tests / 101 files，520.46s），exit 0。
- server DSH 0.3 全量：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，91.79s），exit 1；失败为已知基线类别（5 UI fallback + Studio board + 4 M10-C-3 preset drift），无新增。
- server in-tree 全量：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，77.14s），exit 1；失败为已知 5 UI fallback。
- packages/app 全量：**2102 pass / 278 fail / 3 errors**（2380 tests / 226 files，46.17s），exit 1；与上一轮相同；工作区含外部并发 app 改动。
- packages/desktop 全量：**338 pass / 0 fail**（338 tests / 31 files，48.98s），exit 0。
- typecheck：opencode / app / ui / desktop 均 exit 0。
- 环境备注：runtime 全量应设置 `OCTO_DSH_BIN`、`OCTO_NODE_BIN`、`OPENCODE_RUNTIME=dsh`、`OPENCODE_RUNTIME_NODE_BIN`、`OPENCODE_RUNTIME_DSH_HOME`、`OCTO_TOOL_BRIDGE_TEST=1`，**不要**全局设置 `OPENCODE_RUNTIME_DSH_BIN`（集成测试自行设置；`routes.test.ts` 的未配置用例要求其未设置）。首次 0.3 全量带全局变量时出现 1 条该路由测试失败，干净重跑为 741/9/0。
- 结论：41fb1bcc7 全量无新增失败；runtime 全绿。第二百五十七批（`dd6fcc542`）在其后新增 E-1 starting 映射，定向验证 B-5 单元 14/0、in-tree runtime 576/240/0、真实 DSH B-5 各 2/0、service B-5 各 1/0、typecheck 0；完整全量需在最终代码重跑。G2 仍未达成（S2/S3、AT-07 plan Dock 受保护文件残余、最终签署）。

## 当前 HEAD 全量（第二百/二百零一批）

- 被测 code HEAD：`653ad9346`；第二百零一批的 server/app/desktop 在文档 HEAD `8e93357e9` 上重跑（代码未变）。第二百零二批 jobs read/kill bridge 在该全量之后，已由 S1+S2 35 pass 与 opencode typecheck 覆盖；全量待 S2 收口后重跑。
- runtime 0.3 全量：`OCTO_DSH_BIN=.tmp/dsh03/... OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000` → **728 pass / 9 skip / 0 fail**（737 tests / 101 files，718.19s），exit 0。
- runtime 0.2.2 全量：同上命令，`OCTO_DSH_BIN=.tmp/dsh/...` → **728 pass / 9 skip / 0 fail**（737 tests / 101 files，545.90s），exit 0。
- server DSH 0.3 全量：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，92.55s），exit 1；失败为 5 UI fallback + Studio board + 4 M10-C-3 preset drift（上一轮基线 311/1/11，无新增，少 1 条）。
- server in-tree 全量：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，91.85s），exit 1；失败为 5 UI fallback（与基线相同）。
- packages/app 全量：**2098 pass / 278 fail / 3 errors**（2376 tests / 225 files，45.80s），exit 1；fail/errors 与上一轮 2095/278/3 相同（+3 pass），工作区含并发未提交 app 改动。
- packages/desktop 全量：**338 pass / 0 fail**（338 tests / 31 files，48.76s），exit 0。

## 当前 HEAD 全量（第二百二十七批，code HEAD `e6577e176`）

- runtime 0.3 全量：混合 dispatch job 路径下 **739 pass / 9 skip / 0 fail**（748 tests / 101 files，729.67s），exit 0（`OCTO_DISPATCH_JOBS=1`，code `417d03c72`）。
- runtime 0.2.2 全量：**739 pass / 9 skip / 0 fail**（748 tests / 101 files，549.13s），exit 0。
- 默认开启下 `m8-dispatch-crash`：**7 pass / 0 fail**（`e6577e176`）。
- server DSH 0.3 全量：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，203.59s），失败类别与基线相同（5 UI fallback + Studio board + 4 M10-C-3 preset drift）。
- server in-tree 全量（主工作树，含本地 `.opencode` fixture）：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，92.22s），失败为 5 UI fallback；clean worktree 为 316/1/6，仅多一条 `prompt no-reply` 因缺本地 provider fixture（主工作树单测通过），非代码回归。
- packages/app 全量（clean HEAD）：**2094 pass / 278 fail / 3 errors**（2372 tests / 225 files，49.41s），fail/errors 与上一轮相同；先前 2098 含主工作树未提交 app 测试。
- packages/desktop 全量（clean HEAD）：**338 pass / 0 fail**（338 tests / 31 files，49.91s）。
- opencode typecheck exit 0。
- 结论：当前 HEAD 无新增未豁免失败；G2 仍未达成（S2 剩余 task-plan 写路径/`octo_plan_*` 收敛、S3、AT-07 产品验收、G2 签署）。
- 之后代码 HEAD `8c3e2d1d9` 新增 board 默认 `write`；runtime 0.3/0.2.2 各 **740/9/0**、server DSH **312/1/10** 已验证；app/desktop 未在该 HEAD 重跑（代码未变），最终全量待 S2 收口后重跑。
- typecheck：app / opencode / desktop 均 exit 0。
