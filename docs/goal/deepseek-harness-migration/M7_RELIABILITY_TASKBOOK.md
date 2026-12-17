# M7 生产可靠性加固任务书（V1，2026-12-17）

> **依据**：`exp-harness-base-switch-最新提交评审报告.md`（评审 HEAD `5a03639b9`，基线 `cfc4031de`）
> + 对该报告的独立代码核验（核验 HEAD `1e57504f6`，即评审 HEAD + 8 个 M6 文档/测试提交）。
>
> **核验结论摘要**：报告的 4 个 P1 全部在代码中成立；报告另有 3 处措辞过强、2 处上下文滞后、1 处遗漏。
> 本任务书只收录**经代码核验成立**的问题，并补入核验中新发现的 4 项。
>
> **用法**：本文件可整段作为 Agent 任务指令（体例同 `EXECUTION_PROMPT.md`）。执行前必须先读
> `README.md`、`PROGRESS.md`、`DECISIONS.md`、`RISK_REGISTER.md`、`TEST_MATRIX.md` 与本文件。

---

## 0. 启动动作

1. 确认当前分支为 `exp/harness-base-switch`，HEAD 为 `1e57504f6` 或其后代；`git status --short --branch` 结果写入 `PROGRESS.md`「Git 状态」。
2. 确认工作区干净（评审报告在 `~/Downloads`，**不要提交进仓库**）。
3. 阅读附录 A 的证据索引，确认每个问题的代码位置与本任务书一致；若代码已变化，先更新本任务书再动手。
4. 按 §3 的顺序执行，**不要重做** §2.3 中已决策不做的事项。

## 1. 背景与问题定性

本轮（M0–M6）已完成 DSH 底座切换、多 Agent 委派、长程任务、Runtime 生命周期与任务中心 UI。
但长程任务的**执行者身份、调度崩溃恢复、副作用安全、一次性授权**四条链路仍存在可复现的正确性缺陷，
在多 Provider/多 Runtime 并发与崩溃场景下会导致**重复执行外部副作用**或**任务永久停滞**。

| 编号 | 问题 | 核验结论 | 触发条件 |
|---|---|---|---|
| M7-1 | 一次性授权过期后无法再次确认（死锁态） | 成立，且比报告更严重 | 确认后超过 15 分钟未领取 |
| M7-2 | 多 Runtime 下任务绑定错误执行进程 | 成立 | 同 workspace 两个 provider runtime，且其一崩溃 |
| M7-3 | Dispatch 崩溃窗口导致该代次不可重试 | 成立（"永久丢失"需限定为"该恢复代次"） | 宿主在 `submitted` 落库后、submit 完成前崩溃 |
| M7-4 | 副作用步骤失败后被自动重放 | 成立（触发面窄于报告） | 副作用步骤显式配置 `maxAttempts > 1` |
| M7-5 | 后台续跑路径无异常处理 + Dispatch 竞态 | **报告遗漏** | 多宿主进程共享同一 DB 并发扫描 |
| M7-6 | 取消/暂停不阻止在飞 submit 落地 | **报告遗漏** | 暂停/取消与 submit 并发 |
| M7-7 | Dispatch 无重试上限 | **报告遗漏** | submit 永久性失败 |
| M7-8 | 验收文档状态自相矛盾 | 成立 | — |

## 2. 范围

### 2.1 本轮必须完成（正确性）

M7-1、M7-2、M7-3、M7-4、M7-5、M7-6、M7-7。全部为正确性缺陷，与发布决策无关。

### 2.2 本轮必须完成（文档）

M7-8：统一 `PROGRESS.md` / `TEST_MATRIX.md` / `FINAL_ACCEPTANCE.md` / `RELEASE_CHECKLIST.md` 的测试数字与状态；
把本轮问题登记进 `RISK_REGISTER.md`，设计取舍写入 `DECISIONS.md`。

### 2.3 明确不做（已有决策，不得重开）

| 事项 | 依据 |
|---|---|
| 不合入 `dev`、不推送、不灰度、不签名公证 | 2026-12-17 用户决定：`MERGE_RECOMMENDATION.md:1`、`RELEASE_CHECKLIST.md:240`、`FINAL_ACCEPTANCE.md:258` |
| 不优化 R-92（恢复内存 582MB）/ R-93（本地请求开销） | 已登记为遗留事项：`RISK_REGISTER.md:156-157`、`RELEASE_CHECKLIST.md:241` |
| 不重跑 8 小时 soak | 无发布计划；若将来改变发布决策，必须用 `soak-acceptance.mjs --log` 重跑（`FINAL_ACCEPTANCE.md:154` 的 P1-36 注） |
| Windows / ARM64 | 范围外（用户决定） |
| 真实 provider 模型矩阵、AT15 | 已在 M6 完成或另行安排 |

> 评审报告中"未发现 push/PR workflow run，332 pass 不能认定 CI 通过"一条**不作为缺陷**：
> 分支按上述决定从未推送，无 CI 记录是预期结果。

## 3. 任务分解

执行顺序：**M7-1 → M7-4 → M7-2 → M7-3（含 M7-5/6/7）→ M7-8**。
理由：M7-1 改动最小且当前是死锁态；M7-4 复用 M7-1 的授权机制；M7-2 与 M7-3 文件面不同可并行；M7-5/6/7 随 M7-3 一并落地。

---

### M7-1 一次性授权过期后可重新确认（P1-04）

**缺陷证据**

- `task-plan.ts:1080-1096`：`forceStep()` 要求 `resumeBlocked === true`，签发时却把它置为 `false`。
- `task-plan.ts:646-652`：`claim()` 遇到过期 grant 返回 `confirmation-expired`，**不恢复任何状态**。
- `task-plan.ts:609-619`：`ready()` 只看 `resumeBlocked`，过期 grant 的步骤仍被列为"可领取"。
- `task-plan-card.tsx:160 / 306 / 312`：UI 确认入口只认 `resumeBlocked`。
- `m1-authz.test.ts:120-132`：现有用例只断言"过期授权不生效"即 `cancel` 收尾，未覆盖"能否重新确认"。

**当前行为（死锁）**：确认 → `resumeBlocked=false` → 超过 TTL → `claim` 拒绝（`confirmation-expired`）、
`forceStep` 抛错（"not waiting for side-effect confirmation"）、UI 无确认入口、`ready()` 仍把该步骤暴露给模型。
步骤既不可执行也不可再授权，模型会反复领取失败。

**修改要求**

1. `claim()` 判定 grant 过期时，必须在**同一 `atomic()` 事务内**把步骤恢复为 `resumeBlocked: true`（对外状态 `awaiting_confirmation`），并把过期 grant 标记为失效（保留记录供审计，不得静默删除）。
2. 抽出单一判定源（如 `claimable(step, now)`），`ready()` 与 `claim()` 共用；`ready()` 不得返回"存在未消费且已过期 grant"的步骤。
3. `forceStep()` 在 grant 过期后必须可再次调用并签发新 grant；不得依赖 `resumeBlocked` 之外的隐含状态。
4. grant 绑定 `planId + stepId + fence`（签发时记录当前 fence），claim 成功时校验 fence 未变；旧 grant 不得被后续 attempt 消费。
5. UI 必须显示过期原因并重新提供确认入口；`task-plan-card.tsx` 不得只读 `resumeBlocked`。
6. 保持现有不变量：未经确认不得领取（`resume-blocked`）；一次授权只消费一次（B01）。

**验收标准（机械可判定）**

- `forceStep(ttlMs: -1000)` → `claim` 返回 `confirmation-expired` **且** 步骤 `state === "awaiting_confirmation"`。
- 随后 `forceStep()` 成功 → `claim` 成功 → 再次 `claim` 必须失败（grant 一次性）。
- `ready()` 在过期态不返回该步骤。
- 并发 `claim`：仅一个成功。
- 现有 `m1-authz.test.ts` 两个用例**保持通过，不得修改断言**；新增用例覆盖"过期 → 重新授权 → 成功"。
- `packages/app` 的 `task-plan-card.test.tsx` 新增过期态用例。

---

### M7-4 副作用步骤失败后不得自动重放（P1-03）

**缺陷证据**

- `task-plan.ts:853-885`：`fail()` 只按 `attempts < maxAttempts` 决定是否回到 `queued`，完全不读 `spec.sideEffect`；
  而 `claim()` 成功时已把 `resumeBlocked` 置回 `false`，因此重排后可直接再领。
- `repro-evidence.test.ts:361-394`：现有用例 `sideEffect: true, maxAttempts: 2`，`fail()` 之后 `claim()` 成功——
  **该用例当前把自动重放当作正确行为**。
- `task-plan.ts:313-328`：`validate()` 已强制副作用步骤不得关闭验证（可作为"结果不确定"的判定入口）。

**修改要求**

1. `fail()` 对 `spec.sideEffect === true` 的步骤：无论 attempts 是否用尽，默认进入 `queued + resumeBlocked: true`（`awaiting_confirmation`），不得自动可领取。无副作用步骤保持现有 `maxAttempts` 语义。
2. 只有宿主能证明操作未发生（attempt 未产生任何外部调用证据 / 工具未启动），或外部系统提供幂等键 + 状态对账时，才允许自动重试。该判定必须是**显式输入**（如 `outcome: "not-started" | "unknown" | "applied"`），不得采信模型自述。
3. 人工确认授权复用 M7-1 的 grant 机制（绑定 plan/step/fence/有效期，一次性消费）。
4. UI 必须说明"上次执行结果不确定"的原因与潜在影响。
5. 同步更新 `repro-evidence.test.ts` 的 B05-2 用例：保留其原验证目标（旧 attempt 的迟到结果不得记到新 attempt），仅把领取方式改为"授权后领取"。**不得删除断言或降低覆盖**。

**验收标准**

- `sideEffect: true, maxAttempts: 3`，注入"外部操作已发生但工具返回失败" → 步骤不自动回到可执行态；未重新授权无法重放。
- 覆盖并发 claim、授权过期（与 M7-1 联动）、旧 attempt 回执。
- `octo_plan_fail` 的工具描述与 `plan-tools.ts:204-213` 需同步更新（当前写"attempts 剩余则重排"）。

---

### M7-2 Session → Runtime 身份绑定（P1-01）

**缺陷证据**

- `runtime-registry.ts:42-45`：`forDirectory()` 返回**第一个**匹配实例。
- `task-plan.ts:664-671`：`runtimeInstanceID`/`executorPid` 都未显式传入时，按目录兜底解析执行者。
- `plan-tools.ts:155-178`、`task-bridge.ts:121-137`：两个 claim 入口都只传 `owner`/`workerSessionID`/`turn`/`step`，
  **没有任何调用方传 runtime 身份** → 永远走目录兜底。
- `service.ts:118-123`：注册键为 `directory + provider + model`，同 workspace 可并存多个 runtime；
  `sessionOwners`（dshSessionID → runtime key）**已存在但未用于 claim**。
- `service.ts:161-166`：`continueRecoveredPlan()` 按"目录 + alive"取第一个 owner，可能把续跑提示发给另一个 provider 的 runtime。
- `task-plan.ts:1357-1374`：`lostAttempts()` 用 `executorPid` 判活，绑错 PID 后 A 退出即把 B 上执行的步骤判死并重排。
- `service.ts:648-654`：任一 runtime 退出即触发**全局** `recoverInterruptedPlans()`。

**修改要求**

1. 新增 `RuntimeInstances.forSession(dshSessionID)`，数据源为 service 维护的 session→runtime 映射；映射必须随每次 prompt/turn 刷新，并在 runtime 退出/回收时清理（`service.ts:232-234` 的 `forgetOwner`）。
2. `TaskPlan.claim()` 的执行者解析顺序改为：显式传入 → session 映射 → 目录兜底（仅兼容旧数据行）。记录解析来源（如 `executorSource`）以便观测与断言。
3. `plan-tools.ts` 与 `task-bridge.ts` 的 claim 调用必须传入 `runtimeInstanceID` + `executorPid`。
4. `continueRecoveredPlan()` 必须按 `planDshSessionID(planId)` 选 owner（复用 `ownerEntry`）；找不到 owner 时**不得**向其他 runtime 提交，应记 `failed` + backoff 或明确等待。
5. Runtime 退出时只恢复确实由该 instance 执行的 attempt：`recoverInterruptedPlans()` 增加按 `runtimeInstanceID` 过滤的参数，替换当前的全局调用。
6. 判活以 instance 存活 + lease 为主，PID 仅作辅助（记录 `generation`），避免 PID 复用单独导致误判（`task-plan.ts:1320-1327`）。
7. 不得破坏：单 runtime 场景行为不变；无 `runtimeInstanceID` 的旧数据行仍可按目录兜底恢复。

**验收标准**

- 双 runtime 集成测试：同一 workspace 启动两个 provider runtime，各执行一个 plan；kill 其中一个 DSH 子进程 →
  只有该 instance 的 attempt 被重排/恢复，另一个 plan 的 running 步骤保持 `running` 且不被 requeue；
  被恢复 plan 的续跑提示提交到**正确**的 runtime（断言 submit 目标）。
- 覆盖：并发 claim、runtime 重启（generation 变化）、session 映射刷新、映射缺失时 fail-closed（不提交到错误 runtime）。
- 现有 `task-recovery.test.ts`、`m3-recovery.integration.test.ts`、`multi-workspace.test.ts`、
  `two-workspaces.integration.test.ts`、`dual-workspace.integration.test.ts`、`provider-routing.integration.test.ts` 保持通过。

---

### M7-3 Dispatch 状态机与崩溃恢复（P1-02，含 M7-5/6/7）

**缺陷证据**

- `service.ts:183-195`：顺序为 `markRuntimeBusy` → `Dispatch.submitted()` → `await runtime.submit()`；
  submit 失败的 catch 只做 `clearAutoContinue` + `Dispatch.fail`，**没有释放 busy**。
- `dispatch.ts:48-85`：`begin()` 对 `submitted`/`settled`/`cancelled` 直接 `claimed: false`；
  实现是"先 `get` 后 insert/update"，非原子（`dispatch.sql.ts:18` `action_id` 为主键 → 并发冲突会抛错）。
- `dispatch.ts:94-102`：`submitted()` 无条件写状态，不校验 epoch/owner。
- `dispatch.ts:148-155`：`due()` 只扫 `failed`；`dispatch.ts:132-145`：`cancelPlan()` 只取消 `pending`/`failed`，**不取消在飞 submit**。
- `dispatch.ts:38-40`：backoff 封顶 10 分钟，**无最大重试次数**。
- `task-plan.ts:1262-1280`：计划层本有 5 分钟 stale 兜底，但被 Dispatch 的 `submitted` 挡在前面，永远走不到——
  **两层去重互相锁死**，这是本缺陷的根因。
- `service.ts:92-100`：busy 泄漏的唯一兜底是 6 小时 `pruneStaleTurns`。

**可复用的既有能力（不要另造机制）**

`submit-receipt.ts` 已实现幂等提交所需的全部原语：
`SubmitReceiptStore.begin()`（`immediate` 事务内独占插入，`submit-receipt.ts:205-229`）、
`markQueued()`（回执未落库时记录 messageId）、`reconcilePendingReceipt()`（对事件日志判定 `queued` / `retry` / `unknown`，
读不完或会话活跃一律 `unknown`，**fail-closed**，`submit-receipt.ts:81-108, 153-166`）。

**修改要求**

1. 明确并落库状态语义，拆开当前含义重叠的 `submitted`：
   `pending`（已决定、未尝试）→ `dispatching`（已领取租约，带 owner + epoch/generation）→
   `accepted`（DSH 已回执接收）→ `settled`；`failed`（可重试，带 `retryAt`）、`cancelled`、
   `unknown`（提交已发出但回执不明，需对账）。
2. 写入顺序改为：`begin`（`pending` → `dispatching`，写租约）→ `runtime.submit()` →
   **拿到可验证回执后**才写 `accepted` → `settle`。**禁止在 submit 之前写"已提交"**。
3. `dispatching` 租约超时可由 sweep 回收为可重试（复用 lease 概念），崩溃后不永久占用。
4. "提交成功但回执丢失"用稳定幂等键 + 回执对账判定（接入 `SubmitReceiptStore` / `reconcilePendingReceipt`），**不得盲目重发**；`unknown` 不得自动重发。
5. fencing：所有状态写入带 epoch/owner 条件，旧 epoch 与迟到回执不得覆盖新状态。
6. `begin()` 改为单条原子 SQL 或 `immediate` 事务（照搬 `SubmitReceiptStore.begin` 的做法），消除"先查后插"竞态与主键冲突抛错。
7. busy 释放幂等：submit 失败、取消、宿主退出路径都必须释放 busy（`markRuntimeIdle` 或等价），不依赖 idle 事件；`pruneStaleTurns` 保留为兜底但不再是唯一释放路径。
8. 取消/暂停必须能阻止在飞 submit 落地（配合第 5 条的 fencing）；`cancelPlan()` 需覆盖 `dispatching` 状态。
9. 增加最大重试次数或"需人工介入"终态，避免永久重试。
10. 计划层与 dispatch 层的去重判定必须一致，不得再出现"计划层认为可重试、dispatch 层永久拒绝"的锁死。
11. 所有后台触发点（`service.ts:141 / 145 / 149 / 652 / 733` 的 `void continueRecoveredPlan(...)`）必须捕获异常并落日志/`Dispatch.fail`，不得产生未处理的 Promise 拒绝。

**验收标准（故障注入矩阵）**

对以下窗口逐一注入并重启，验证**不丢任务、无不可控重复提交、busy 不残留（断言，不靠 6 小时兜底）、旧 epoch 回执被拒**：

| 窗口 | 预期 |
|---|---|
| 记录创建后 | 重启后继续派发 |
| `dispatching` 写入后、submit 前 | 租约超时回收后重试 |
| submit 已发出、回执未落库 | 对账判定 `queued`/`retry`/`unknown`，`unknown` 不重发 |
| 回执落库、settle 前 | 幂等收敛为 settled，不重复提交 |
| submit 明确失败 | busy 释放 + backoff 重试，受最大次数约束 |
| 并发 supervisor 扫描 | 仅一个提交者；无主键冲突抛错 |
| 宿主在 submit 中途退出 | 重启后状态可判定，不永久停滞 |

---

### M7-8 文档与状态一致性

1. 修正 `RELEASE_CHECKLIST.md` 对 8 小时 soak 的自相矛盾（第 44 行"通过" vs 第 146/193 行"待重跑/未在本轮重跑"）。
2. 修正 `PROGRESS.md` 的测试数字不一致（第 16 行 332 pass vs 第 37 行 172 pass / 8 skip）。
3. `TEST_MATRIX.md` 门禁数字与实际一致（当前 332 pass / 54 files 与 `test/runtime` 实际 54 个 `.test.ts` 吻合，保持）。
4. 把 M7-1…M7-7 登记进 `RISK_REGISTER.md`（含触发条件、影响、证据行号），设计取舍写入 `DECISIONS.md`。
5. 在 `TEST_MATRIX.md` 或新章节记录本轮修复的回归证据（命令 + 输出摘录 + 文件路径）。
6. `MERGE_RECOMMENDATION.md` 的"不合入"决定保持不变，**不得**顺手改为"可合入"。

## 4. 硬性约束（沿用 `EXECUTION_PROMPT.md` §2，不可违反）

- **分支**：只在 `exp/harness-base-switch` 提交。禁止合并 `dev`/`main`、禁止 force push、禁止推送 tag、禁止发布。
- **不改标准**：禁止删除测试、降低断言、跳过失败用例、缩小功能范围来"通过"。
- **不得伪造**：所有结论必须附可复现证据（命令 + 日志摘录 + 文件路径 + commit）。
- **测试与类型检查**：在各包目录内执行（仓库根禁止跑测试）；
  `bunx --bun bun@1.3.13 test test/runtime --timeout 300000`；类型检查用 `bun typecheck`，不要直接跑 `tsc`。
- **测试规范**：尽量不 mock，测真实实现；故障注入通过改写时间戳 / kill 进程 / 构造 DB 状态，不长时间 sleep。
- **代码规范**：遵守 `packages/opencode/AGENTS.md`——不用 `any`、Effect 规则、drizzle 字段用 snake_case、
  模块自再导出（`export * as X from "./x"`）、避免 `try/catch`（本轮 M7-3 第 11 条的异常兜底是明确例外，需注释说明）。
- **数据库**：新增列/表必须 `bun run db generate --name <slug>`，且旧行必须有兼容路径（不得要求手工迁移）。
- **契约**：不改产品层 HTTP + SSE + SDK 契约；不引入第三套消息模型；SDK 重新生成只能走 `packages/sdk/js/script/build.ts`。
- **数据安全**：禁止读写真实用户数据库/会话/附件；实验使用独立 `dshHome`、独立测试工作区、独立数据库文件。
- **密钥**：禁止提交密钥、token、证书或含凭据的日志/快照。

## 5. 完成定义（DoD）

同时满足以下全部条件才算完成：

1. M7-1…M7-7 的每条验收标准都有**可复现的测试证据**（命令 + 输出摘录 + 文件路径），且新增用例落在现有 runner 内。
2. `packages/opencode` 下 `test/runtime` 全绿（不得低于当前 332 pass / 0 fail），`bun typecheck` 通过；`packages/app` 受影响用例通过。
3. M7-8 的文档一致性修正完成，`RISK_REGISTER.md` / `DECISIONS.md` / `PROGRESS.md` 已更新。
4. 每个任务在 `PROGRESS.md` 追加不超过 30 行的小结（完成内容、验证结果、关键决策、遗留风险）。
5. 未合入、未推送、未发布。

## 6. 停止条件

只有以下三种情况允许停止，且停止前必须把状态、阻塞点、已尝试方案、建议动作写入 `PROGRESS.md` 与 `RISK_REGISTER.md`，
并保证仓库可构建、文档一致：

1. 缺少无法自行获取的凭据或外部授权；
2. 继续执行将不可逆地破坏真实用户数据，且无可行备份与回滚路径；
3. 修复方案与既有决策（§2.3）冲突且无法在不改决策的前提下推进。

**不得**因编译失败、测试失败、依赖冲突而停止；不得以"需要你确认"结束回合。

---

## 附录 A：证据索引（核验 HEAD `1e57504f6`）

| 位置 | 事实 |
|---|---|
| `packages/opencode/src/runtime/runtime-registry.ts:42-45` | `forDirectory()` 返回第一个匹配实例 |
| `packages/opencode/src/runtime/task-plan.ts:609-619` | `ready()` 只看 `resumeBlocked` 与依赖 |
| `packages/opencode/src/runtime/task-plan.ts:646-652` | grant 过期返回 `confirmation-expired`，不恢复状态 |
| `packages/opencode/src/runtime/task-plan.ts:664-671` | 执行者按目录兜底解析 |
| `packages/opencode/src/runtime/task-plan.ts:853-885` | `fail()` 无 `sideEffect` 判断 |
| `packages/opencode/src/runtime/task-plan.ts:1080-1096` | `forceStep()` 要求 `resumeBlocked === true` 并置为 `false` |
| `packages/opencode/src/runtime/task-plan.ts:1251-1280` | `bumpRecoveryEpoch` / `beginAutoContinue`（5 分钟 stale 兜底） |
| `packages/opencode/src/runtime/task-plan.ts:1320-1327` | `processAlive()` 仅按 PID 判活 |
| `packages/opencode/src/runtime/task-plan.ts:1357-1402` | `lostAttempts` / `recoverInterruptedPlans`（全局） |
| `packages/opencode/src/runtime/dispatch.ts:38-40` | backoff 封顶 10 分钟，无重试上限 |
| `packages/opencode/src/runtime/dispatch.ts:48-85` | `begin()` 非原子；`submitted` 直接拒绝再领取 |
| `packages/opencode/src/runtime/dispatch.ts:94-102` | `submitted()` 无条件写，无 fencing |
| `packages/opencode/src/runtime/dispatch.ts:132-145` | `cancelPlan()` 不取消在飞 submit |
| `packages/opencode/src/runtime/dispatch.ts:148-155` | `due()` 只扫 `failed` |
| `packages/opencode/src/runtime/dispatch.sql.ts:18` | `action_id` 为主键 |
| `packages/opencode/src/runtime/service.ts:92-100` | `pruneStaleTurns`（6 小时兜底） |
| `packages/opencode/src/runtime/service.ts:118-123` | runtime 键 = directory + provider + model；`sessionOwners` 已存在 |
| `packages/opencode/src/runtime/service.ts:133-152` | lease sweep 周期触发恢复与续跑 |
| `packages/opencode/src/runtime/service.ts:155-196` | `continueRecoveredPlan()`：顺序、busy 泄漏、按目录选 owner |
| `packages/opencode/src/runtime/service.ts:648-654` | runtime 退出触发全局恢复 |
| `packages/opencode/src/runtime/service.ts:881-916` | `markRuntimeBusy` / `markRuntimeIdle` |
| `packages/opencode/src/runtime/plan-tools.ts:155-178` | claim 工具不传 runtime 身份 |
| `packages/opencode/src/runtime/task-bridge.ts:121-137` | claim 路由不传 runtime 身份 |
| `packages/opencode/src/runtime/submit-receipt.ts:81-166, 205-229` | 可复用的幂等提交与回执对账原语 |
| `packages/app/octoapp/components/agent-task-center/task-plan-card.tsx:160, 306, 312` | UI 确认入口只认 `resumeBlocked` |
| `packages/opencode/test/runtime/m1-authz.test.ts:96-132` | 授权用例未覆盖"过期后重新确认" |
| `packages/opencode/test/runtime/repro-evidence.test.ts:361-394` | 现有用例依赖副作用步骤自动重放 |

## 附录 B：与评审报告的差异说明

| 报告表述 | 核验结论 | 本任务书处理 |
|---|---|---|
| P1-02 "可能永久丢失自动续跑" | 限于"该恢复代次"；`recoverInterruptedPlans` / `markWaiting` 会 bump epoch 生成新 actionId | M7-3 按"该代次不可重试 + 停滞计划永久卡死"定性 |
| P1-02 "busy 永久残留" | 有 6 小时 `pruneStaleTurns` 兜底；实际影响是 6 小时内无法 LRU 回收、上限可能被突破 | M7-3 第 7 条要求显式释放，兜底不再是唯一路径 |
| P1-03 "可能造成重复部署/扣费" | 触发面限于显式配置 `maxAttempts > 1` 的副作用步骤 | M7-4 保留为必须修复，但按实际触发面描述 |
| P1-04 "无法再次确认" | 成立，且 `ready()` 仍暴露该步骤，模型会反复领取失败 | M7-1 第 2 条新增单一判定源要求 |
| "未发现 push/PR workflow run" | 分支按用户决定从未推送，无 CI 记录是预期结果 | §2.3 明确不作为缺陷 |
| "R-92/R-93 需标记 blocker 或签字豁免" | 2026-12-17 已有用户决定"本轮不优化，登记为遗留" | §2.3 明确不重开 |
| "8h soak 只有 2h15m 中途观察" | 另有旧树完整结果（77,790 turn / 0 失败 / 518 重启），文档自身已标注须带 log 重跑 | §2.3 记录完整上下文 |
| （报告未提） | 后台续跑无异常处理 + `begin()` 竞态 | M7-5 |
| （报告未提） | 取消/暂停不阻止在飞 submit | M7-6 |
| （报告未提） | Dispatch 无重试上限 | M7-7 |
