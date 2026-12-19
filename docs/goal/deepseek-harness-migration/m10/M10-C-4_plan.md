# M10-C-4 去重（D2 路线 A）—— 实施计划

- 日期：2026-12-19（第一百二十六批）　依据：任务书 §6（行 207）、**D2/D10/D11 已定**
- 状态：G3 已达成 → 本条可启动；**本批完成基线实测与映射设计**，未改产品代码

## 1. 任务书要求（原文）

> 多 Agent 工作台建在 `ctx.goals` / `agentTeams` / `jobs` / `timeline` / deliverables 上；
> **自有 task-plan / dispatch / evidence 退化为薄适配层**（保留产品侧审批、证据、签收、副作用处置与提交收据幂等）；
> 迁移期明确单一事实源，禁止双写。
> **双份工具必须收敛为单一面**（`todo_write`/`todowrite`、`task`/`subagent`、`web_fetch`/`webfetch`、`ask_user_question`/`question`）——
> 收敛方向：模型只看到一套，OctoAgent 侧工具要么下线、要么改为 DSH 原生工具的薄包装。

## 2. 基线实测（本批，真实 DSH **0.3.0-rc.2** + 我们 profile）

用一次性探针脚本启动运行时并调用控制面 `GET /tools`（**未提交**，脚本在 `/tmp/tools-probe.ts`），
得到模型当前可见的 **52 个工具**：

```
ask_user_question  bash  create_goal  document_convert  document_recalculate  document_render
edit  exit_plan_mode  extract_document  get_goal  glob  grep  job_kill  job_list  job_output
list_agents  list_mcp_resource_templates  list_mcp_resources  load_components_docs
octo_plan_cancel  octo_plan_checkpoint  octo_plan_claim  octo_plan_complete  octo_plan_create
octo_plan_fail  octo_plan_milestone  octo_plan_ready  octo_plan_status
plugin_manager  present  read  read_image  read_mcp_resource
schedule_create  schedule_edit  schedule_list  schedule_view  send_message  skill
subagent  subagent_fork  team_task_create  team_task_get  team_task_list  team_task_update
todo_write  update_goal  wait_agent  web_fetch  web_search  workflow  write
```

### 2.1 关键发现：**今天没有「同名双份工具」**

任务书点名的四对（`todo_write`/`todowrite`、`task`/`subagent`、`web_fetch`/`webfetch`、`ask_user_question`/`question`）
在 **DSH 模式下模型只看到一套**：`todo_write`、`subagent`、`web_fetch`、`ask_user_question`
（`todowrite` / `task` / `webfetch` / `question` **均不在**工具面里）。

⇒ 这四对的「双份」是**跨后端命名差异**（in-tree 后端用 `webfetch`/`question`/`todowrite`/`task`，
DSH 用 `web_fetch`/`ask_user_question`/`todo_write`/`subagent`），已由 **M10-C-5 的单一事实源
`src/runtime/permission-alias.ts`** 统一（别名表含 `["web_fetch","webfetch"]`、`["ask_user_question","question"]`、
`["todo_write","todowrite"]`）。**结论：这四对不需要再改工具面，只需在计划里声明「别名表是唯一事实源」**。

### 2.2 真正的双份：**我方 `octo_plan_*` 与 DSH 原生编排面并存**

模型同时看到：

| 我方（OctoAgent） | DSH 原生 | 语义重叠 |
| --- | --- | --- |
| `octo_plan_create / status / ready / claim / complete / fail / checkpoint / milestone / cancel`（**9 个**） | `create_goal` / `get_goal` / `update_goal`（goal）<br>`team_task_create / get / list / update`（agent team）<br>`job_list / job_output / job_kill`（jobs）<br>`todo_write`（会话内待办）<br>`schedule_*`（定时） | **计划/任务编排**：我方持久计划（步骤、认领、检查点、里程碑）与 DSH 的 goal（长程目标）+ 任务板（team task）+ 后台作业（jobs）+ 会话待办（todo）**语义重叠** |
| `extract_document`（桥接） | `document_convert / render / recalculate` | 不重叠（我方是检索抽取，DSH 是渲染/转换） |

**我方编排层规模**（实测行数）：`task-plan.ts` **1857**、`dispatch.ts` **464**、`evidence.ts` **130**（合计 **2451** 行）；
表：`dispatch` / `evidence` / `overlay` / `read-model`(投影) / `session-map` / `session-meta` / `submit-receipt` / `task-registry`。

## 3. 收敛映射（D2 路线 A + D10 + D11）

**D11 已定**：多任务由**任务板（`team/task`）**承载，goal 只承载「当前长程目标」；需要并行多目标时按 session 拆分。

| 我方概念 | 收敛到 | 我方保留（产品语义，硬约束） |
| --- | --- | --- |
| **长程目标**（goal 单例） | `ctx.goals`（`create_goal` / `get_goal` / `update_goal`） | 目标的产品展示与「当前目标」绑定 |
| **计划步骤 / 任务** | `ctx.agentTeams` 任务板（`team_task_*`） | 审批流、阻塞步骤的人工处置 |
| **派发 / 后台执行** | `ctx.jobs`（`job_list` / `job_output` / `job_kill`）+ `subagent` / `subagent_fork` | 副作用处置（幂等、失败重试策略） |
| **会话内待办** | `todo_write`（DSH 原生） | —（不再自建） |
| **Evidence / 签收** | **保留自建**（产品语义：证据与人工签收） | 全部 |
| **提交收据幂等** | **保留自建**（`submit-receipt` 表） | 全部 |
| **投影 / overlay** | **保留自建**（产品投影/overlay，`overlay` / `read-model` 表） | 全部 |
| **权限规则映射** | **保留自建**（`permission-alias.ts` 单一事实源） | 全部 |

**单一事实源声明（迁移期，禁止双写）**：

| 实体 | 唯一事实源 | 我方表/代码的处置 |
| --- | --- | --- |
| 目标（goal） | **DSH `ctx.goals`** | 我方只读投影；不再写自己的 goal 记录 |
| 任务（task） | **DSH 任务板 `team_task_*`** | `task-registry` 表退化为**只读投影/缓存**，删除写入路径 |
| 派发（dispatch） | **DSH `ctx.jobs`** | `dispatch.ts` 退化为**薄适配**（把产品侧审批/副作用处置接到 jobs 上） |
| 会话待办 | **DSH `todo_write`** | 不自建 |
| Evidence / 签收 / 收据 / 投影 / 权限 | **我方**（产品语义） | 保持自建，**不得与 DSH 双写** |

## 4. 分阶段（每阶段可验证、可回退）

- **S0（本批已完成）**：工具面基线实测 + 映射设计 + 单一事实源声明。
- **S1 只读投影**：把我方 `task-registry` / 计划视图改为**读 DSH 任务板/goal**（先不改写入），
  验证产品面不回归；此阶段**双写仍存在**，必须在账本标注「迁移期」并给出**唯一事实源**（DSH 侧）。
- **S2 写入收敛**：删除我方对 task/goal 的写入路径，`octo_plan_*` 改为 **DSH 原生工具的薄包装**
  （或按任务书「要么下线」逐个下线）；`dispatch` 接 `jobs`。
- **S3 清理**：`task-plan.ts` / `dispatch.ts` 中已无调用方的代码删除（**不删测试、不降断言**），
  表迁移（保留 `evidence` / `submit-receipt` / `overlay` / `read-model` / `session-map` / `session-meta`）。
- **S4 验证**：`test/runtime` 全量（0.3 与 0.2.2）+ `packages/app` 全量 + 工具面快照对比（**工具数与名单必须显式记录**）。

## 5. 风险与未执行

- **未执行**：本批**未改任何产品代码**；工具面探针脚本**未提交**（`/tmp/tools-probe.ts`）。
- **风险 1**：`task-plan.ts` 1857 行含恢复/幂等/检查点/里程碑等**产品语义**（如「外部操作完成但回执未写入」的恢复，
  AT-06），收敛时**必须保留**这些语义，不能简单删除。
- **风险 2**：`dsh-timeline` 自带**任务树**，与产品 step 表/`todo_write` **三源冲突**——
  本计划**不挂 timeline**；若后续要挂，必须先解决三源冲突。
- **风险 3**：deliverables **无 DSH 服务**（只有指引包与 Web GUI 卡片）→ 交付物能力属 M10-G，不在本条。
- **待确认**：`ctx.goals` / `ctx.agentTeams` / `ctx.jobs` 的**具体 API 形状与权限模型**（S1 首步需实读 0.3 源码/目录）。


---

## 6. **S1 前置：0.3 原生 API 实读核验**（第一百三十八批）

> 上一版计划把「`ctx.goals` / `ctx.agentTeams` / `ctx.jobs` 的具体 API 形状与权限模型」列为待确认；本批已实读 0.3 源码确认。

| 服务键 | 类（包） | 关键方法 | 约束 |
| --- | --- | --- | --- |
| `agents` | `AgentRegistry`（`dsh-agent`） | **`get(id: SessionId): Agent \| undefined`**（`src/index.ts:648`，`this.store.get(id)?.agent`） | **冷会话返回 `undefined`** |
| `agentTeams` | `TeamService`（`dsh-agent-team`） | `isEnabled(caller)`、`listTasks(caller): TeamTaskView[]`、`getTask(caller, id)`、`createTask(caller, req, signal?)`、`updateTask(caller, req, signal?)`、`setEnabled(agent, enabled)` | **全部 Agent-scoped**（第一个参数是 `Agent`）；`TeamTaskView.revision` **每次变更 +1**（CAS 权威） |
| `goals` | `GoalService`（`dsh-goal`） | `get(agent)`、`create`/`edit`/`pause`/`resume`/`complete`/`block`/`clear`（均 `(agent, …)`） | Agent-scoped；`GoalView` = `GoalSnapshot` + `roundsStarted`/`createdAt`/`updatedAt`/`activation` |
| `jobs` | `LocalJobRegistry`（`dsh-jobs-local`） | `list(caller?: SessionId)`、`get`/`read`/`readAt`/`kill`/`wait`/`remove(id, caller?)`、`start(spec)`、`attachController(name)` | **`caller` 可选** ⇒ 可用 sessionId 直接列 |
| `subagents` | `SubagentRuntime`（`dsh-subagent`） | `rootOf(caller: Agent)`、`capacityOf(caller: Agent)`、`startActivation(spec)`、`resolveMaxDepth` | Agent-scoped |

**注入依赖**（决定这些服务在我们 composition 是否可用）：
`agentTeams.inject = ['agents','sessions','sessionPersistence','sessionProjections','subagents']`；
`goals.inject = ['agents','sessionProjections']`；`subagents.inject = ['workingDirectory','sessionProjections']`；
`agents.inject = ['sessionProjections']`。**均已在 base 挂载**（`dsh-agent` / `dsh-agent-team` / `dsh-goal` / `dsh-subagent` / `dsh-jobs-local` / `dsh-session-projection`）。

### 6.1 对 S1/S2 的直接影响

1. **读取需要 live Agent**：`team-tasks` / `goal` / `subagent-tree` 必须先 `ctx.agents.get(sessionId)`；
   **冷会话 `undefined` ⇒ 统一回 `live: false`，不得伪造空数组/0**（与 M10-C-1 的 `projection` 口径一致）。
   `jobs` 例外（`caller` 可选）。
2. **任务板当前很可能是空的**：我们今天的编排仍走 `octo_plan_*`（自有），DSH 的 `team_task_*` 工具虽在工具面里
   （实测 52 个工具含 `team_task_create/get/list/update`），但**产品 Agent 并不使用它们**。
   ⇒ **S1（只读）本身不会带来可见数据**；真正迁移数据的是 **S2（写适配）**。
3. **S1 严格只读**：不改我们自己的写入路径（`task-plan.ts` / `dispatch.ts` / `task-registry` 的写逻辑不动），
   **不做 UI**（**G2 闸门：M10-E 完成前不开发 M10-F/G/H 任何视图**），**不改 `capability.ts` 状态**（无产品入口前不得虚报）。
   迁移期**双写仍存在**，单一事实源声明为 **DSH 侧**，在账本与代码注释里写明。
4. **S2 的权威是 `revision` CAS**：`updateTask` 必须带 `revision`；我们侧表降级为**只读索引**；
   需补「**双写检测**」测试（写 `team/task` 后我方 plan 表不得独立变更，反之亦然）。
5. **D11 的落地**：`goals` 是**每 session 单例**（`get(agent)` 无 id）⇒ 多任务必须由**任务板**承载，
   并行多目标按 session 拆分——与 D11 裁决一致。
