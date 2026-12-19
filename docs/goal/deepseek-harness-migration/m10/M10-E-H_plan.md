# M10-E…M10-H 多 Agent 工作台落地路线（**G3 之后**；本文件为预案，未实施）

- 日期：2026-12-18　执行者：lead（只读盘点 + 预案，**未改任何代码**）
- 依据：任务书 §8–§11 与**附录 D**（DSH 0.3 原生多 Agent 能力规格）、已确认决策 **D2**（工作台建在 DSH 原生）、**D10**（能用原生扩展解决的不自建；确需自建只做薄适配层并声明单一事实源，**禁止双写**）、**D11**（多任务由任务板 `team/task` 承载，goal 只承载「当前长程目标」）
- **闸门**：**G3（DSH 0.3 升级完成）→ M10-E → G2 → M10-F/G/H**。G3 之前**不得**启动去重改造与 M10-E（本文件不构成启动）。
- 本轮已盘点的自建编排层规模（HEAD `3a373a88d`）：`task-plan.ts` **1857** 行、`dispatch.ts` 464、`read-model.ts` 421、`submit-receipt.ts` 346、`evidence.ts` 130、`overlay.ts` 114、`task-registry.ts` 160、`control.ts` 318；SQL 表 **8 个 `.sql.ts`**（`dispatch` / `evidence` / `overlay` / `read-model` / `session-map` / `session-meta` / `submit-receipt` / `task-registry`）；loopback 控制面插件 `packages/octo-runtime/index.js` **688** 行（**24 个** `GET/POST` RPC）。

## 1. 单一事实源声明（D10 落地准则）

| 能力 | **权威（单一事实源）** | OctoAgent 侧保留 | **禁止双写** |
| --- | --- | --- | --- |
| 任务 DAG / 状态 | `ctx.agentTeams`（`team/task` v2 + `agentTeam` projection，`revision` CAS） | 薄适配：plan/step 表降级为**只读索引**；产品语义（审批、签收、处置） | plan 表与 `team/task` 双写 |
| 成员与父子谱系 | `ctx.subagents`（`rootOf` / `listDescendants` / `subagentCatalog`）+ session header（`parentSessionId` / `origin` / `delegationDepth` / `agentPreset`） | 产品侧 overlay（显示名、折叠态） | dispatch 成员表与 `subagentCatalog` 并存 |
| 长程目标与轮次 | `ctx.goals` + round driver（每 session 单例） | **needs-operator 队列**（映射 `blocked.code` + 人工 `resume`） | 自建续跑与 goal 并存 |
| 后台执行 | `ctx.jobs` / `ctx.jobController`（进程内） | 重启后标记 unknown（**不得重建**） | 自建后台任务表 |
| 证据 | session log（`seq` 引用） | **Evidence 与人工签收**（无原生签收/版本记录） | evidence 表与 session log 双源 |
| 审批 / 提问 | `ctx.approval`（`ask\|never`）+ `ctx.userQuestions` | **产品 UI 与策略**（含 M10-A-6 的超时/上限/「始终允许」） | 两侧各判一次（已在 M10-C-5 收敛为单侧） |
| 副作用 | DSH 明示「durable intent ≠ exactly-once」 | **副作用处置**（对账 / 转人工；M10-A-9 已建立证据与 `unknown` 语义） | — |
| 提交收据 | 无原生 receipt | **提交收据幂等**（`submit-receipt.ts` + `--remigrate` 等） | — |
| 用量 | `sessionStats` / `tokenUsage` / `turnOutline` 投影 | **Cost / reasoning 聚合**（原生无）、per-tool 耗时（从 `tool/call`→`tool/result` fold） | 推算缺失值（**未知必须显示未知**） |
| 交付物 | `deliverables/presented`（仅路径 + 描述） | **版本化交付物与签收** | — |

## 2. 自建层「退化为薄适配层」的具体含义（逐文件）

| 文件 | 现状职责 | G3 之后的定位 |
| --- | --- | --- |
| `task-plan.ts`（1857） | 计划/步骤/状态机/事务/事件发布/授权 | **只读索引 + 产品语义**（处置、签收、证据引用）；DAG 权威迁到 `team/task`；保留 M10-A-4 的 `Database.effect` 提交后发布语义 |
| `dispatch.ts`（464）+ `dispatch.sql.ts` | 派发/租约/重排 | 成员权威改为 `subagentCatalog`；派发改 `ctx.subagents.sendMessage/interrupt`；本表降级为**产品侧排队/幂等记录** |
| `evidence.ts`（130）+ `evidence.sql.ts` | 证据条目 | 只存 **session `seq` 引用 + 人工签收**；不再复制内容 |
| `overlay.ts`（114）+ `overlay.sql.ts` | 消息显示层 overlay | **保留**（产品投影/overlay 属必须自建） |
| `read-model.ts`（421）+ `read-model.sql.ts` | 派生读模型 | 逐步改为**读 DSH 投影**（`sessionStats`/`tokenUsage`/`turnOutline`/`agentTeam`/`goal`/`subagentCatalog`）；本表只保留产品字段 |
| `task-registry.ts`（160）+ `.sql.ts` | 跨进程任务注册 | 与 `ctx.agentTeams` 对齐后降级为**只读索引** |
| `submit-receipt.ts`（346）+ `.sql.ts` | 提交收据与对账 | **保留**（无原生 receipt；M10-A-9 已修 `agent/inbox/spliced` 语义） |
| `control.ts`（318）+ `octo-runtime/index.js`（688） | loopback 控制面 | **扩展为只读桥接**（`ctx.sessionQuery` / `ctx.sessionProjections`），并承载任务板写适配（`agentTeams` 只有 `setEnabled` 是 `@Remote`，任务读写**必须进程内插件**） |

## 3. 落地路线（附录 D.10 八步 → 我们的动作与验收）

| 步 | 动作 | 前置 | 验收 / AT |
| --- | --- | --- | --- |
| 0 | **只读桥接**：loopback 注册只读 RPC（`ctx.sessionQuery.listEvents/traceSession/readEvent` + `ctx.sessionProjections.getProjections` 的 `agentTeam`/`goal`/`subagentCatalog`/`sessionStats`/`tokenUsage`/`turnOutline`） | G3 | 进程外可读 DSH 事实视图（**无产品 UI**） |
| 1 | **任务板写适配**：封装 `ctx.agentTeams.createTask/updateTask/listTasks`（需 exact live Agent caller）；plan/step 表降级只读索引，以 `revision` CAS 为权威 | 步 0 | DAG 单一来源 + **双写守卫测试** |
| 2 | **成员与编排**：`ctx.subagents.listDescendants/rootOf/namesOf` 替换 dispatch 成员表；`sendMessage/interrupt` 替换自建派发；失败重分配策略自建（轮询 `subagentTiming` + root `reassign`） | 步 1 | 稳定实例 ID / 父子关系 / 状态视图；**AT-07** |
| 3 | **长程续跑**：`ctx.goals` + round driver 承接「长程任务」；产品侧自建 needs-operator 队列（映射 `blocked.code` + 人工 `resume`）；处理「每 session 单 goal」限制（D11） | 步 2 | 重启可恢复；轮次归属可追溯 |
| 4 | **后台作业与定时**：`ctx.jobs`（进程内）+ `ctx.jobController` 远程读杀；重启后标记 unknown；`ctx.schedule` 承接定时投递 | 步 1 | 重启后不伪造 |
| 5 | **产品语义层**：审批 UI/策略（注册 `ctx.approval` answerer + `ctx.userQuestions` answerer）、Evidence（引用 session seq + 签收）、副作用处置与收据幂等（`exec.callId`，**M10-A-9 的 D-13 决策**） | 步 2–4 | 审批/签收/处置闭环 |
| 6 | **可观测与用量**：基于 `sessionQuery` + `sessionStats`/`tokenUsage`/`turnOutline` + `assistant/attempt`/`tool/*` fold 出 Inspector 与用量（补 Cost、reasoning、per-tool 耗时） | 步 1 | **AT-09 / AT-11**；未知值不伪造 |
| 7 | **可选增强**：按需启用 `dsh-timeline`（进度树 + 定时报告）或 `dsh-workflow`（脚本 fan-out）；**先验证与产品 step 表的三源冲突再开** | 步 5 | 三源冲突有结论 |

**M10-E 完成 = G2**（真实实例数据与事件查询就绪）；**G2 之前不开发 M10-F/G/H 的任何视图**。

## 4. 双写风险与守卫（附录 D.8）

1. plan 表与 `team/task` 双写 → 以 `revision` CAS 为唯一权威，plan 表**只读索引**；
2. evidence 表与 session log 双源 → evidence 只存「session `seq` 引用 + 签收」；
3. goal **每 session 单例** 与产品「多任务」冲突 → 多任务由任务板承载（D11），并行多目标按 session 拆分；
4. timeline / `todo_write` / 产品 step 三源并存 → 启用 timeline 前先做冲突验证；
5. jobs 进程内，重启后需标记 unknown 而非重建；
6. 迁移期 dispatch 表与 `subagentCatalog` 并存 → 成员权威必须是 `subagentCatalog`。

**守卫要求**：每一步都要有「双写检测」测试（例如写入 `team/task` 后 plan 表不得独立变更；或反之），并在 `m10/README.md` 记录单一事实源。

## 5. 原生缺口与处置（附录 D.9）

| 能力 | 原生状态 | 结论 |
| --- | --- | --- |
| per-agent 心跳/租约 | 无（仅 `subagentTiming` 派生） | 自建（timing + `agent/status`） |
| needs-operator 聚合 | 无（仅 goal `blocked{code}`；team 无此态） | 自建 |
| attempt 级记录 | 有 `assistant/attempt` | 直接用 |
| 跨项目/全局查询 | `sessionQuery` 可按 cwd/parent 过滤；team/goal/jobs/timeline **无跨 session 聚合** | 自建索引 |
| 实例级中止/重试/重分配 | `interrupt` + root 手动 `reassign`；无重试、无自动释放 | 自建策略层 |
| 版本化交付物与签收 | 无 | 自建 |
| Cost / reasoning 用量聚合 | 无（tokenUsage 四桶） | 自建（从事件 fold） |
| per-tool 耗时分布 | 仅 `toolMs` 总和 | 自建（`tool/call`→`tool/result` fold） |
| 写冲突强约束 | `writeScopes` 仅建议性 | 自建（worktree / 锁 / review gate） |
| 进程外写任务板 | 仅 `setEnabled` 是 Remote | 需 DSH 侧薄插件或 loopback 控制面（**我们已有**） |

## 6. 未验证 / 风险

- **文档缺口**：安装版 `docs/subsystems/` 中 `agent-team.md` 与 `timeline.md` **不存在**（`dsh-agent-team/README.md:163` 链接悬空）→ Team/Timeline 结论以包 README + `src/` 为准，**实机未验证**。
- **0.3 实机未验证**：附录 D 的能力均来自源码/文档；`agentTeams` 任务读写、`goals` round driver、`jobs`、`workflow`、`deliverables` 的**实机行为未跑通**（G3 后按步验证）。
- **与 M10-B 的耦合**：`ctx.sessionData`、工具根注册表、`ctx.agents` / `agentTeams` / `goals` 的语义依赖 0.3 → 本路线**必须在升级完成后**执行。
- **D-13（`exec.callId` 转发）** 未实现：副作用幂等键缺失会影响「副作用处置」层的强度。
- **D-11 的产品映射**（一个会话多任务如何映射到「每 session 单 goal」）需在步 3 前确认。

## 7. 本轮状态

**未实施任何代码改动**；本文件与 `m10/M10-B-2_plan.md` 一起构成 G3 之后的执行预案。

---

## 10. 第六十二批：对照 0.3 API 目录核验本路线图的服务与方法（只读）

### 10.1 七个服务全部存在（api-catalog）

| 服务 key | 关键方法（签名摘要） | 与本路线图的关系 |
| --- | --- | --- |
| `agentTeams` | `isEnabled(caller)`；**`@Remote setEnabled(agent, enabled, signal)`**；`createTask(caller, CreateTeamTaskRequest, signal) → TeamTaskView`；`getTask` / `listTasks(caller)` / `updateTask(caller, UpdateTeamTaskRequest, signal)`；`setPolicy(agent, ApprovalPolicy)` / `request(ApprovalRequest) → ApprovalOutcome` / `overrideOf(session)` | ✅ 证实「**任务读写必须进程内**（只有 `setEnabled` 是 `@Remote`）」；**新增**：`setPolicy`/`request`/`overrideOf` 是**审批策略**接口 → 与我们保留的产品审批语义直接相关（步 5） |
| `goals` | `@Remote('get') get(agent) → GoalView \| undefined`；`create(agent, CreateGoalRequest)`；`@Remote('edit'/'pause'/'resume'/'complete'/'clear')`；`block(agent, ref, GoalBlockReason)`；`disarm(agent)`；`@Remote('create') remoteExportCreate` | ✅ 证实「**按 Agent 作用域**（每 session 单 goal）」与 `blocked` 原因（needs-operator 映射，步 3） |
| `jobs` | `start(spec) → JobId`；`list/get/read/readAt(id, from, caller?)`；`kill(id, caller?, reason?)`；`wait`；`remove`；`attachController(name)` | ✅ **进程内 API**（步 4） |
| `jobController` | `@Remote({mode:'stream'}) list(request, signal)`；`@Remote({mode:'stream'}) follow(request, signal)`；`@Remote('kill') kill(request)` | ✅ 远程**读/跟随/杀**（步 4） |
| `subagents` | `rootOf(caller)`；`namesOf(agent)`；`resolveName`；`capacityOf(caller)`；**`listDescendants(rootSessionId, signal?)`**；`sendMessage(sender, targetId, content, options)`；`interrupt(targetSessionId, authority)`；`selectModel`；`drainDescendants`；`waitForTreeWork(root)` | ✅ 成员/谱系/派发/中断（步 2）；**纠正**：`subagentCatalog` **不是**服务方法，而是**投影键**（见 10.2） |
| `sessionQuery` | `listEvents(sessionId)`；`filterEvents`；**`readEvent(request: SessionEventReadRequest, signal?) → SessionEventWindow`**；`readSession`；`readSurface`；`traceSession(sessionId, signal?) → SessionLineageTrace`；`readTitle*`；`listSessions` / `filterSessions`；`searchSessions` / `searchEvents`（abstract） | ✅ 步 0/6 的只读桥接（`readEvent` 确实存在） |
| `sessionProjections` | `register(definition)`；`onChanged` / `onEventChanged`；**`getProjections(subject, keys?) → ProjectionSnapshot`**；`summaryKeys()`；`getProjectionsFromCache(header, keys?, options)` | ✅ 步 0/6 的投影读取 |

### 10.2 投影键是**插件注册的扩展点**（重要）

`SessionProjectionMap` 在目录里声明为**空接口**（`export interface SessionProjectionMap {}`）——键由各插件通过 `sessionProjections.register(...)` 注册：

| 投影键 | 注册者（0.3 源码） | 默认挂载位置 |
| --- | --- | --- |
| `agentTeam` | `dsh-agent-team/src/projection.ts:208` | **base** ✅ |
| `goal` | `dsh-goal/src/index.ts:160` | **base** ✅ |
| `subagentCatalog` | `dsh-subagent/src/catalog.ts:131` | **base** ✅ |
| `tokenUsage` | `dsh-token-meter/src/usage-projection.ts:112` | **base** ✅ |
| `sessionStats` | `dsh-session-stats/src/projection.ts:108` | **仅 web-app** ⚠️ |
| `turnOutline` | `dsh-session-turn-outline/src/projection.ts:86` | **仅 web-app** ⚠️ |

⇒ 我们的 profile 是 `dsh-base + dsh-sdk-app` → **`sessionStats` 与 `turnOutline` 默认不存在**，必须显式挂载
（与 M10-C-1 记录的「组合缺口：按需挂 session-stats / turn-outline」一致，现在有了**精确包名**）；
只读桥接必须**容忍缺键**（`getProjections(subject, keys?)` + `summaryKeys()` 判存在性）。

### 10.3 结论

- 本路线图步 0–6 所依赖的**服务、方法、投影键全部在 0.3 中存在**（含 `readEvent`、`traceSession`、`listDescendants`、`jobController` 的 stream list/follow）；
- **两处修正**：① `subagentCatalog` 是投影键而非服务方法；② 步 6 的 `sessionStats` / `turnOutline` 需先挂载对应插件；
- **新增可用能力**：`agentTeams.setPolicy/request/overrideOf`（审批策略）、`subagents.capacityOf/selectModel/waitForTreeWork`、
  `jobs.readAt`（增量读输出）、`sessionQuery.searchSessions/searchEvents`（抽象，需实现）；
- **仍未实机验证**：所有方法的行为与错误语义（附录 D 的结论来自源码/文档，本轮只核对了**签名与存在性**）。

### 10.4 交付物与 timeline 的**修正**（第六十三批）

- **交付物**：0.3 **没有** `deliverables` 服务（API 目录中 `key: 'deliverables'` 0 处）**也没有** `deliverables/presented` 事件；
  只有 `dsh-deliverable-file-references`（**指引/提示词**包：*“Give Web and SDK agents shared instructions for linking files and delivering results”*）
  与 `dsh-client-ui-deliverables`（**Web GUI 卡片**：changed-files card + delivery cards）。
  ⇒ §1 单一事实源表中「交付物 → 权威 `deliverables/presented`（仅路径 + 描述）」**不成立**，应改为
  **「交付物（含版本化与签收）完全自建；DSH 侧只有文件引用指引与 GUI 卡片」**（与 §5 的缺口表一致）。
- **timeline**：`dsh-timeline` 是 **bundle**（任务树 + 进度条 + 定时报告），**任何 profile 都不默认挂载**；
  其自带任务树与产品 step 表、`todo_write` 构成**三源**，启用前必须先做冲突验证（§3 步 7 的判断成立）。


---

## 5. M10-E 前置核验（第一百二十六批，G3 达成后；静态）

**native 多 Agent 服务在我们 composition（base + sdk-app）里的可用性**：

| 服务键 | 提供包 | 是否被 base/sdk-app 挂载 | 结论 |
| --- | --- | --- | --- |
| `agentTeams` | `dsh-agent-team` | ✅ base | 可用（步 1 任务板写适配的前置） |
| `goals` | `dsh-goal`（+ `dsh-goal-round-driver`） | ✅ base | 可用（步 3 长程续跑的前置） |
| `subagents` | `dsh-subagent` / `dsh-agent-team`（+ `subagent-spawn-in-process` / `subagent-fork-in-process`） | ✅ base | 可用（步 2 成员与编排的前置） |
| `sessionQuery` | `dsh-session-query-sqlite` | ✅ base | 可用（步 0 只读桥接的前置） |
| `jobs` / `jobController` | `dsh-jobs-local`（✅ base）/ `dsh-api-job-controller`（**需确认是否被挂载**） | 部分 | **步 4 前需实测** |
| `sessionProjections` | `dsh-session-projection` | ✅ base | 可用（步 0 / M10-C-1 共用） |

**与 M10-C-1 的衔接**：M10-C-1 的 S1 正在实现**投影读取路由**（`ctx.sessionProjections` 快照）；
M10-E 步 0 需要的 `agentTeam` / `goal` / `subagentCatalog` 投影应**复用同一条路由**，避免两处各写一份桥接。
**顺序**：M10-C-1 落地 → M10-C-4 S1/S2（去重）→ M10-E 步 0 起。

**仍需实机确认（探针，非日志）**：`agentTeams` / `goals` / `subagents` / `sessionQuery` / `jobController` 在**我们 ctx**里是否可见
（`dsh-api-settings-controller` 的教训：包被挂载 ≠ 服务可见；且 DSH 子进程 stderr 不转发，日志不能作证据）。
