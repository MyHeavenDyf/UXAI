# M13 能力与隔离报告（草稿）

- 环境：macOS 26.6.2 x86_64，DSH 0.3.0-rc.2，Node 24.23.0，bun 1.3.13。
- 基线：`62b8f57dd0eda82e7fcbba8e9c8628a5de4f1c1a`；候选改动在本工作区，未 commit/push。
- 证据类型：真实 DSH 子进程 + 控制面桥接；未使用真实模型凭据，模型由测试 stub 提供。

## 宿主入口矩阵

| 能力 | DSH 上游 | 当前 profile | Octo 已暴露 | 读入口 | 写入口 | 事件 / 冷启动 | 权限与错误 |
|---|---|---|---|---|---|---|---|
| Goal 领域 | `dsh-goal`（base） | 已启用 | 是 | `GET /session/goal`、`GET /experimental/runtime/goals` | `POST /session/goal`（服务直调）；`/goal` 经 `POST /session/command` | `goal/changed`、`goal/activation-changed`；冷会话 `live:false`，全局概览可读持久目标 | 需要 live Agent；`ref {id,revision}` CAS；`GOAL_ALREADY_EXISTS`/`GOAL_STALE_REVISION` 等 |
| Goal 命令 | `dsh-command-goal`（base） | 已启用 | 是（`/goal` 经 Octo command 路由） | 命令结果 | `ctx.commands.execute` | `command/run`、`command/done`；查询不产生模型消息 | 需要 live Agent；直接输出不进入模型请求 |
| Goal 自动续轮 | `dsh-goal-round-driver`（base） | 已启用 | 间接 | 目标 phase/activation | `goals.pause/resume/edit/clear` | 轮次达到上限写 `round-limit` blocker；重启/恢复不自动 arm | 仅 idle 且 armed；宿主暂停中止当前轮（宿主控制入口不被长请求阻塞） |
| Agent Teams | `dsh-agent-team`（base） | 已启用 | 是 | `GET /session/team-tasks` | `POST /session/team-tasks`、`/update`、`/enabled` | `team/mode`、`team/task`；冷会话 `live:false` | 根会话 `setEnabled`；CAS；`TEAM_DISABLED`、`TEAM_TASK_STALE_REVISION`、`TEAM_TASK_BLOCKED`、`TEAM_TASK_PERSISTENCE_UNCONFIRMED` |
| 原生团队工具 | `dsh-tool-agent-team`（base） | 已启用（M13 移除全局禁行） | 是（native 引擎且 Team 模式开启） | 模型工具列表 | `team_task_create/update` | DSH 按根模式动态加入/收回 | legacy 引擎由 Octo `tools.restrict` 掩码；DSH 自身模式与所有权校验 |
| Subagent | `dsh-subagent` + `dsh-tool-subagent-control`（base） | 已启用；`maxDepth:2` | 是 | `GET /session/agent-instances`、`/subagent-tree` | `POST /session/subagent/interrupt` | `subagent/catalog`、agent 生命周期；冷会话保留身份、`live:false` | 宿主校验目标为同一目录后代；DSH `interruptByUser` 保留队列与任务归属 |
| Jobs | `dsh-jobs-local`（base） | 已启用 | 是 | `GET /session/jobs`、`/jobs/read`、`/jobs/get`、`/jobs/wait` | `POST /session/jobs/kill`；host 内部 `/jobs/start`、`/jobs/complete` | DSH job 事件；冷会话 `live:false` | DSH job owner 会话校验；`JOB_FOREIGN_SESSION`；停止等待终态 |
| 命令注册表 | `dsh-commands`（base） | 已启用 | 是（仅 `/goal` 产品路由） | `ctx.commands` | `POST /session/command` | `command/run`/`command/done` | 控制面 bearer token；仅 host 调用 |
| 工具掩码 | Octo 插件（非上游） | 启用 | 是 | `GET /session/tools`（诊断/测试） | — | `agent/created`、`agent/pre-step` 时按引擎绑定 | 引擎查询失败默认 legacy；未知树 fail closed |
| 旧 TaskPlan | Octo 产品 | 保留 | 是（legacy） | `/agent-tasks` 等 | 旧适配器 + Board outbox | 旧恢复扫描/定时器 | legacy 会话拒绝 native 写；native 会话隐藏 `octo_plan_*` |

## 隔离实验

1. **同一工作区两个根会话**：真实 DSH 0.3 下创建 native 根和 legacy 根（同一目录、同一 runtime 进程）。`/session/tools` 探针：
   - native：含 `get_goal`，不含 `octo_plan_*`；
   - legacy：含 `octo_plan_create`，不含 `get_goal`、`team_task_create`。
2. **Team 模式动态收回**：native 根默认 Team 关闭，`team_task_create` 不可见；`setEnabled(true)` 后出现；`setEnabled(false)` 后再次消失。子会话继承根模式（DSH 语义）。
3. **旧计划路径回归**：`task-plan`、`m11-b3-plan-board`、`profile`、读写桥测试通过；旧计划不需要 native 工具，legacy 掩码不影响适配器直调服务。
4. **旧会话 native 写拒绝**：Hono 与 Effect HttpApi 两个后端栈对 legacy 会话的 `POST /team-tasks`、`/team-tasks/update`、`/team-tasks/enabled`、`/goal` 均返回 `409 engine/legacy`。
5. **历史板无 team/mode**：DSH 文档说明此类板视为启用。legacy 引擎的 `team_task_*` 掩码仍生效，旧适配器仍可合法完成签收；该场景的真实重启注入待补（A22）。

## 限制

- 原生 Team 工具只在 native 引擎且 Team 模式开启时对模型可见；legacy 引擎即使历史板为启用也看不到团队写工具。
- 工具掩码依赖宿主引擎查询；查询失败按 legacy 处理，可能短暂隐藏 native 工具，但不会让旧会话获得 native 写权限。
- 原生路径不提供逐步骤签收；旧计划不自动转换为 Goal。
- 分享：DSH 没有 share 服务，交付件面板按宿主能力禁用分享并给出说明；分享必须由用户主动触发。
- 写入范围只是 DSH 的 advisory `writeScopes`，不提供强制文件隔离。
