# OctoAgent DSH 底座切换：多 Agent × Goal 生产交付长程任务书

> 版本：2026-12-16（第十一轮增量评审；同日补充 §0.1 交付分级与预算、§2 blocking/watch 分级与 B17、M0 试合并前置、§7 DoD 三级拆分）
> 仓库：MyHeavenDyf/UXAI
> 开发分支：exp/harness-base-switch
> 评审基线：`cfc4031debd8d84b7ed5336be3b7ed0b958f66d3`（北京时间 21:00:14）
> 上轮基线：`3a860f0c175658713fec4e7c4911bf9751bfccfa`
> 决策：暂不直接合入 dev；优先完成正确性、安全性、主线兼容与真实客户端验收。
> 证据范围：GitHub 增量差异、关键源文件静态复核；没有独立运行构建、真实 DSH、模型或桌面客户端测试。最新 HEAD 未查询到 Actions 运行记录，不代表 CI 已失败。完成度为工程估算（实现约 93%，生产就绪约 85%），非测试通过率。
> 估算说明：上述百分比是静态复核的主观工程估算，不作为任何门禁或验收的输入；一切以 §5 验收矩阵与 §7 交付分级的实际证据为准。

## 0. 给执行 Agent 的 Goal 指令

以本任务书的最终验收条件为唯一完成标准。基于 `exp/harness-base-switch` 当前最新 HEAD 持续推进，不要求用户逐阶段输入“继续”。首先重新读取当前 HEAD、dev、已有任务书及相关测试，核对本报告中的问题是否已被后续提交修复；已经满足的项目通过测试举证，不重复开发。采用小步提交、测试失败自修、更新任务状态和证据、继续下一个可执行阶段的闭环。未经授权不得推送远程、合入 dev、发布版本、上传敏感数据、执行真实外部副作用或破坏用户历史数据。真正缺失凭据、平台资源或用户授权时记录阻塞并推进其余任务，不虚构通过结果。

最终目标：使 DSH 成为 OctoAgent 默认生产执行底座，现有 UI/UX 业务不降级；支持多 Agent 分工、并行执行、任务级证据验收、长程任务自动恢复与安全的人机控制；在原有产品 UI 内呈现真实执行过程，达到可合入、可灰度、可回滚的工程质量。不是另做一个 DSH 聊天产品，也不是单独完成任务面板。

### 0.1 交付分级、预算与事实源（执行前必读）

本任务书的验收条件分为三级，执行 Agent 只能自主达成 L1，L2 受凭据与平台限制，L3 必须由用户显式授权。禁止把 L2/L3 的缺失记为自身失败，也禁止用 L1 的证据宣告 L2/L3 通过。

| 级别 | 含义 | 达成条件 | 缺失时处理 |
|---|---|---|---|
| L1 代码与回归证据 | 本次自主执行的目标 | B01–B18 修复或可复查反证、复现测试、类型检查与可运行的单测/集成通过、账本与证据齐全 | 不得标 DONE |
| L2 真实环境验证 | 真实 DSH、真实 provider、桌面包、长时 soak、性能包线 | 需要凭据、macOS/Windows 机器、≥8h 运行窗口 | 标 BLOCKED，写明缺失项、复现命令与恢复条件 |
| L3 合入、灰度与回滚 | 推送远程、合入 dev、发布、灰度放量 | 必须用户显式授权 | 停在授权节点等待，不得自行跨越 |

预算与检查点：

- 每阶段设轮次与时长上限；接近上限时先固化证据、更新账本并停止，不得为“跑完”而降低标准或跳过复现。
- **M1、M3、M6 结束为强制人工检查点**：输出阶段结论与证据后停下，等待用户确认再进入下一阶段；M4/M5 并行不改变该规则。
- 真实模型调用、长时 soak、25k/50k 性能回归须先声明预计 token 与时长成本，超出预算即暂停并记录，不得无限重试或忙轮询。
- 并行子 Agent 与 worktree 数量设上限（建议同时 ≤4），避免资源争抢导致证据失真。

单一事实源：

- `docs/goal/deepseek-harness-migration/` 下既有的 `PROGRESS.md`、`RISK_REGISTER.md`、`DECISIONS.md`、`TEST_REPORT.md`、`FINAL_ACCEPTANCE.md`、`RELEASE_CHECKLIST.md` 为准。
- 本任务书要求新增的 `BASELINE.md`、`DEV_SYNC_MATRIX.md`、`TEST_MATRIX.md`、`UI_PARITY.md` 仅作增量索引；与既有账本冲突时以既有账本为准，并在 `DECISIONS.md` 记录取舍，不得维护两套互相矛盾的状态。

基线固定：主线对比一律使用 `origin/dev` 的固定 SHA。本地 `dev` 可能落后于 `origin/dev`（本次核对时本地 `dev` 停在 12-14，少计 122 个提交），使用本地分支会得出错误的差异与性能基线。

## 1. 最新增量评审

[固定版本代码](https://github.com/MyHeavenDyf/UXAI/tree/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3) / [增量比较](https://github.com/MyHeavenDyf/UXAI/compare/3a860f0c175658713fec4e7c4911bf9751bfccfa...cfc4031debd8d84b7ed5336be3b7ed0b958f66d3)。本轮 8 commits、24 files（+2234 / −259）；与 `origin/dev` 比较 ahead 179 / behind 132，merge-base `aab55d6d88e9ed2ba8537ca394c9fbf941b05c84`。统计会随分支更新而变化，执行时必须重新取值。

| 提交 | 改进 | 后续验证 |
|---|---|---|
| cfc4031d | 未物化会话历史降级空页 | 区分未物化、已物化历史丢失、越权、控制面故障 |
| 6bd7d097 | 暂停 interrupt、ownerAlive、revision、进度与签收 UI | 真实停止确认、跨计划乱序、独立执行者状态 |
| 2dc0806c | 流式投影 created 接续 | 重连、多个 assistant 回合、流式与历史一致性 |
| 9dff5489 | DSH SessionPersistenceNotFoundError 映射 404 | 错误类型与稳定错误码测试 |
| c424928f | reasoning effort 补 name | 真实模型矩阵验证 |
| bcc9b5a3 | 工具/附件/usage/agent/错误/压缩/status/todo 投影 | 与 dev 对话信息契约逐项比较 |
| 75018aa6 | 未声明 context 的模型采用 128000 默认值 | 验证能力来源、显式上下文限制、超限恢复 |
| 6988a671 | Dock 移至输入框上方、交互精简、force stepId 修复 | 多 Plan、子 Agent、错误与确认态 E2E |

### 1.1 上轮问题追踪

- Evidence：未解决；`event-bridge.ts:384` 仍按产生事件的 Octo Session 查唯一 activeClaim；`task-plan.ts:545` 多 claim 时返回 undefined。
- 恢复：仅部分改善；`task-plan.ts:444` 记录宿主 `process.pid`，并非实际 DSH Runtime；ownerAlive 因而不能代表子进程活跃。
- 租约：未解决；claimedAt 仅领取时写入，checkpoint 不续租，六小时后存在错误回收风险。
- 共享 Runtime：未解决；`session-view.ts:1262-1270` 删除会话仍停止整个路由 Runtime。
- ID 归属：未解决；`task-bridge.ts:67-69` 存原始 DSH ID，而 owner/目录查询依赖 Octo ID。
- UI：明显改善；仍缺少 Agent 实际执行归属、多 Plan 切换、子 Agent 证据与完整 DAG 详情。
- 对话投影与模型适配：有实质修复代码，需端到端复核；不可把提交说明直接当验收结果。
- CI/桌面发布：本轮无独立验收证据。

## 2. 缺陷登记与优先级（全部在合入前闭环，除明确列为后续增强）

P0 表示安全/数据完整性/重复执行风险，P1 表示关键功能及交付阻塞。以下为静态推导，要求先写复现测试再修；若实际 DSH 契约使场景不可达，提供可复查的反证并更新风险登记。

分级补充：**blocking** 表示合入前必须闭环；**watch** 表示尚未证实的风险，必须有复现结论（证实后升级为 blocking，证伪后以反证关闭），不因“未证实”而免于处理。复现测试的断言必须对应真实代码语义，不得凭本表措辞臆测（例如 `force` 的实际作用对象以 `task-plan.ts` 的 `resumeBlocked` 判定为准）。

| ID | 优先级 | 代码依据（相对 packages/opencode/src，另有说明） | 风险及修复方向 |
|---|---|---|---|
| B01 | P0 | runtime/task-plan.ts:411-422,656-663；packages/octo-task-bridge/index.js:79-87 | 模型可传 force:true 绕过 `resumeBlocked`（副作用步骤被中断后的确认闸门，由产品端 `forceStep` 把关），等于模型自我授权重放外部副作用；移除模型侧 force 能力，产品端签发一次性授权并原子消费 |
| B02 | P0 | server/routes/instance/agent-tasks.ts:166-195；Effect 对应 handler | abort 异常被吞掉仍 resume/interrupt；停止未确认时禁止重新领取，保留真实 pausing/recovering |
| B03 | P0 | runtime/task-bridge.ts:10-20,60-139 | list/status/claim/complete/fail/checkpoint 等缺少任务与执行会话授权（源码注释明写这些入口对任意 session 开放）；按可信 runtime、工作区、父子委派与 attempt 校验 |
| B04 | P0 | runtime/task-plan.ts:441-444,861-899；runtime/service.ts:120-125,596-645 | 宿主 PID 不代表 DSH 存活；固定 claim 时间无续租；按实际 executor 租约逐 step 恢复，不能整 Plan 重排活跃步骤 |
| B05 | P1 | runtime/event-bridge.ts:338-417；runtime/task-plan.ts:545-547 | 父子会话与并行步骤 Evidence 归属不完整；在 tool call 开始时绑定 attempt，结果不得按当前 activeClaim 猜测 |
| B06 | P1 | runtime/task-bridge.ts:17-20,67-69；runtime/task-plan.ts planBelongsToDirectory/planDshSessionID | DSH 与 Octo ID 混存；迁移为产品 ID 主键加 DSH 映射，修复旧记录。迁移须先备份、在副本上干跑、验证可回滚，再对真实数据执行；无法映射的记录标记待修复，不猜目录 |
| B07 | P1 | runtime/session-view.ts:1262-1270；runtime/service.ts:700-709,735-753 | 删除会话或迁移模型可能停止共享进程；按 session 隔离，验证同路由其他活跃会话不受影响 |
| B08 | P1 | runtime/task-plan.ts:797-833；runtime/service.ts:638-645 | autoContinueState=submitted 永久抑制后续恢复，固定 key 无 recovery epoch；按恢复代次幂等，定时扫描也实际调度 |
| B09 | P1 | runtime/task-plan.ts:586-594,630-693 | checkpoint 缺 fence；interrupt/resume/cancel 清整个 session 的 claims；暂停/取消需限定 plan+attempt 并清理真实子执行者 |
| B10 | P1 | runtime/service.ts:775-799 | idle 无匹配 turn 时仍递减 entry.active；提交失败忙标记清理、长任务活动续租与 LRU 均需复核 |
| B11 | P1 | packages/app/octoapp/components/agent-task-center/session-task-plan.tsx:40-165 | revision 仅比当前 plan，旧 Plan 刷新仍可能覆盖新 Plan；仅查 50 条且 parent 深度 4，可能漏任务；跨计划请求代次、服务端家族查询、去重分页 |
| B12 | P1 | runtime/session-view.ts:414-425 | 所有 404 降级空历史，可能掩盖已物化会话数据丢失；只对确认未物化状态返回空页，其他错误显性化 |
| B13 | P1（**blocking**，本轮复现证实） | runtime/event-bridge.ts:23-35,249,463；runtime/memory.ts:336-361 | **已复现为产品可见故障**：`committed` 按 session 维度导致每个 turn 只有第一个模型 step 有实时流式（工具调用后的最终回答只能等提交）；历史与实时 `created` 不一致（同一条消息实时 12 / 历史 40）。修复点应落在 event-bridge 的 `boundary`/`after` 传参与 `lastRowCreated` 推进，而非 `memory.ts` 的 `nextCreated`。独立 `publish()` 顺序风险已反证关闭 |
| B14 | P1 | runtime/tool-bridge.ts:145-170；runtime/approval.ts | 上轮权限基础修复后仍需验证 session ruleset、路径边界、未知 agent fail-closed、MCP 权限和 alias deny；内建 extract_document 不自行 ctx.ask，须明确路径/附件授权 |
| B15 | P1 | server/routes/instance/agent-tasks.ts approve；runtime/task-plan.ts approveStep/complete | approver 来自客户端字段，签收身份不可仅信任自由文本；普通步骤可用自述作为通过证据，缺真实验收来源 |
| B16 | P1 | dev compare / .github/workflows / desktop | 132 个主线提交差异，真实多平台、模型、回退、迁移、性能和发布证据未完成；**试合并前置到 M0**，避免 M1–M5 的验收全部建立在即将失效的基线上 |
| B17 | P0 | runtime/service.ts:511-551 | model / tool / mcp / agent / task 五个 bridge 共用同一 bearer token，且通过 `OCTO_TASK_BRIDGE_TOKEN` 等环境变量下发到 DSH 子进程；持有该 token 的模型侧进程对“对任意 session 开放”的 task bridge 拥有完全权限，这是 B03 的根因。方向：per-bridge 独立 token、task bridge 凭据不下发模型侧或改为宿主侧代理、token 轮换与子进程退出即失效 |
| B18 | P0 | runtime/mcp-bridge.ts:111-133 | **本轮新增**：`/runtime/mcp/list` 无 session / agent 维度、不经 `Permission.ask`，把 `cfg.mcp` 里**全部**服务器（含 `command` / `env` / `url` 与 OAuth `accessToken`）交给 DSH；持有 bridge token（经 env 下发）即可取得全部 MCP 凭据。方向：按 agent.mcp 绑定与 session 授权过滤、凭据不随列表下发、经 `Permission.ask` 或显式授权 seam；与 B14 的 agent+session 统一规则一并设计 |

## 3. 目标架构与能力边界

```mermaid
flowchart TD
    UI[OctoAgent 现有对话与任务 Dock] --> API[产品 API 与权限服务]
    API --> ORCH[持久化 Goal / Plan 编排器]
    ORCH --> STORE[(任务、Attempt、Lease、授权、Evidence)]
    ORCH --> ADAPTER[DSH Runtime Adapter]
    ADAPTER --> MAIN[DSH 主 Agent]
    MAIN --> SUB1[DSH 子 Agent A]
    MAIN --> SUB2[DSH 子 Agent B]
    SUB1 --> BRIDGE[工具与事件桥]
    SUB2 --> BRIDGE
    MAIN --> BRIDGE
    BRIDGE --> STORE
    STORE --> VERIFY[独立验收与修复闭环]
    VERIFY --> ORCH
    BRIDGE --> UI
    ORCH --> UI
```

- DSH 负责 Agent 推理、原生 subagent 委派、工具执行、原生会话/事件、上下文管理；通过当前可用的 DSH SDK/插件契约实现，不假设不存在的 API。
- OctoAgent 负责产品级 Goal、DAG、持久化状态、任务调度、恢复代次、权限、证据、UI 和产品身份。不复制第二套 LLM 推理循环。当前 model-driven Plan 是基础，但需要宿主监督器保证停滞检测与恢复；如 DSH 只能在活跃主 turn 内委派，则通过受控父 turn 驱动，不强造 out-of-turn 调用。
- 保留 `OPENCODE_RUNTIME=in-tree` 回退能力；迁移/共享会话/历史数据兼容性必须显性验证。默认 DSH 发布须经门禁，不因实现完成直接放量。
- 多 Agent 并行仅用于独立步骤。同一文件、工作树、资产、外部操作存在冲突时串行或隔离 worktree，显式集成验收。

### 3.1 数据契约（建议字段，允许按现有 schema 等价实现）

| 实体 | 关键字段 |
|---|---|
| Goal/Plan | planId, rootOctoSessionID, ownerOctoSessionID, workspaceID, objective, deliverables, acceptanceCriteria, status, revision, recoveryEpoch |
| Step | stepId, dependencies, assignedAgent, executionPolicy, sideEffect, maxAttempts, verificationPolicy |
| Attempt | attemptId, planId, stepId, fence, runtimeInstanceID, workerOctoSessionID, workerDshSessionID, claimAt, leaseExpiresAt, heartbeatAt, status |
| Runtime | runtimeInstanceID, hostInstanceID, childPid, workspaceID, provider, model, heartbeat, generation |
| DelegationGrant | planId, stepId, fence, parentSession, childSession, allowedActions, expiry, revokedAt |
| Evidence | evidenceId, attemptId, fence, toolCallId, actorSession, command/operation, exitCode nullable, resultDigest, artifactRefs, provenance, timestamp |
| Approval | approvalId, operatorIdentity, planId, stepId, priorAttempt, action, expiresAt, consumedAt, reason |
| Dispatch | recoveryEpoch, actionId, idempotencyKey, receipt, deliveryStatus, retryAt |

所有 ID 转换集中封装；工作区以规范路径/稳定项目标识校验，Windows 大小写、符号链接和跨目录边界测试。不能仅以客户端传入的 ID 或 fence 作为授权。数据库迁移可重复、向前兼容、有备份与回滚验证。

## 4. 执行阶段（按依赖自动推进）

### M0 基线与主线收敛策略（必须先完成）

- 记录最新 branch HEAD、`origin/dev` HEAD、merge-base、工作树状态、工具链/DSH 版本、现有测试命令。读取 `docs/goal/deepseek-harness-migration/` 的已有决策和风险；保持事实和设计建议分离。基线一律取 `origin/dev` 固定 SHA，不使用本地 `dev`。
- 建立临时集成分支或 worktree，**在 M0 即完成一次真实试合并（trial merge）**，产出冲突清单与风险分级；此后每个阶段结束都重新同步一次，避免把冲突成本堆到 M6。
- 分析 `origin/dev` 缺失提交，按会话性能、附件、权限、业务 UI、日程、模型和 SDK 分类；禁止简单整文件覆盖 DSH 改动。优先移植必须的安全/数据正确性修复，最终与固定 dev 基线集成并再次检查漂移。
- 若试合并冲突规模超出可控范围（例如涉及无法按能力拆解的核心文件或需要产品决策的取舍），停下记录冲突清单与建议方案并等待用户决策，不得强行合并或用整文件覆盖绕过。
- 跑当前类型检查和相关测试，记录失败基线。先为 B01–B18 增加缺失复现用例（B13 为 watch 级，先写复现再定级）。真实环境不具备时明确标记 BLOCKED，仍执行 mock/unit，不得互相替代。
- 输出 `BASELINE.md`、`DEV_SYNC_MATRIX.md`、`PROGRESS.md`、`TEST_MATRIX.md`。
- 验收：每项主线差异有处理决定和证据；试合并结论与冲突清单已记录；不覆盖未提交用户代码；明确初始可复现失败。

### M1 身份、权限与任务执行契约（B01、B03、B06、B14、B15、B17；P0 优先）

- 统一 TaskBridge 创建、查询、恢复、取消、证据关联的产品 Session ID，原始 DSH ID 仅用于 runtime 调用；未知映射 fail-closed。迁移历史计划，无法映射则标记待修复，不猜目录。
- 迁移在数据副本上干跑并验证回滚，再对真实数据执行；迁移前后各做一次计数与抽样校验，异常即回滚并记录。
- 为桥接入口绑定可信 runtime/workspace 身份；GET list/status/ready 和所有 mutation 只允许计划 owner 或明确委派的子会话；对子会话仅开放获授权步骤，不允许任意跨 Plan 读取或修改。真实调用身份由宿主/执行上下文认证，不能靠模型提供 sessionId。
- 拆分 bridge 凭据：各 bridge 使用独立 token；task bridge 凭据不下发到模型侧进程（或改为宿主侧代理调用）；子进程退出即失效并支持轮换。与 B03 的授权校验一并设计，不允许先做授权再保留共享 token。
- `force` 仅产品人工确认可授权；删除模型侧绕过，授权与 attempt、目标副作用、有效期绑定，原子单次消费；不得将恢复提示中的文字当作批准。定时任务无人值守策略同样 fail-closed。
- 人工签收由可信产品身份或明确本机操作者上下文生成审计记录；不得把输入框中的名字当已认证身份。普通步骤的自动验收也要有可信事实，模型自述只作说明。
- 将 agent + session 权限规则统一应用于 native/bridge/MCP 工具；保留工具可见性和执行双闸门，路径 realpath 检查、附件授权、取消、alias 优先级与未知 agent 测试；禁止退回 blanket allow。
- 修改范围：runtime/task-bridge.ts、task-plan.ts、session-map.ts、tool-bridge.ts、approval.ts、MCP bridge、packages/octo-task-bridge/index.js、双后端 agent-tasks API、数据库迁移与测试。
- 验收：跨工作区、未知 session、非委派 child、旧 fence、伪造审批全部被拒绝；合法子 Agent 可领取且只可处理自己的步骤；不同 DSH/Octo ID 的 fork/native/历史计划仍可运行；一条授权只能消费一次；模型侧进程即使拿到任一 bridge token 也无法越权访问 task bridge；迁移可回滚。

### M2 多 Agent 实际执行与 Evidence 闭环（B05、B09、B15）

- Claim 原子创建 Attempt，绑定指定/实际执行 Agent、runtime instance、worker session；父 Agent 委派子 Agent 时传可信 attempt 关联，支持事件早于映射的缓冲与补齐。
- 工具调用开始即绑定 attempt + fence + session + callId；结果按同一关联写 Evidence。禁止用结果到达时的 activeClaim 猜测；同名 callId 在不同 session 不串；旧 attempt 的迟到结果不能充作新 attempt 证据。
- 区分 shell/test 退出码、一般工具成功、未知结果、文件产物检查、UI 验证等；没有真实退出码不得合成 exitCode=0 作为命令验证。保存 artifact/digest、来源和验收标准关联，脱敏和大小限制。
- checkpoint、complete、fail、lease renewal、cancel、interrupt 均验证 attempt/fence；清理仅作用于目标 Plan/Step，保留同 session 其他计划。事务内更新状态与单调版本，事件在提交后发布或通过 outbox 保证一致。
- 依赖 DAG 正确拓扑、失败传播、独立分支并行、重试预算、验证失败自动修复、循环检测、资源预算；验收与执行成功分离。模型可以提出验收标准，不能未经授权悄悄降低标准。
- 验收：真实 DSH 主 Agent 委派至少两个实际子 Agent 并行产生独立 Evidence；其中一个失败修复，另一个不受影响；错误归属、迟到结果、伪造证据、重复完成全部有反例测试；两步骤各自独立签收，最终 Plan 验收通过才标 accepted。

### M3 长程任务调度、暂停、恢复与幂等（B02、B04、B08、B09、B10）

- 建立宿主监督器：启动扫描、周期扫描、runtime exit、会话 idle、网络/额度恢复均能触发可执行计划；每次调度有持久化 dispatch 记录、退避、可取消状态。额度不足时保留目标与 checkpoint，等待服务可用或提示真实阻塞；不规避限额、不忙轮询。
- 以实际 runtimeInstanceID + executor heartbeat + lease 控制逐 attempt 恢复；宿主 PID 仅诊断。建议 heartbeat 15–30s、lease 90–180s，按真实 DSH 长工具行为校准；不要单靠模型是否输出 token 判断活跃，长工具期间由宿主续租。
- 回收前确认 worker 已停止或被隔离，外部副作用未知时不得自动重复；claim fence 单调增加，恢复只处理失联 attempt，不重排同 Plan 其他活跃步骤。采用原子 CAS 及唯一 claim/dispatch 约束。
- 自动续跑 key 改为 `auto-continue:<planId>:<recoveryEpoch>`，同代次去重，不同代次允许再次恢复；marker pending/submitted/settled 与回执对账、超时/失败协调，周期 sweep 不只是记录日志。修复提交失败后的 busy marker、重复 idle、未知 idle 与 LRU 活跃保护。
- 状态建议：Plan running → pausing → paused → resuming → running；取消 cancelling → cancelled；步骤 running → interrupted/recovering → queued 或 awaiting_confirmation；abort ACK 不等于真实退出，必须等实际 turn/child 停止确认，超时保持异常状态并提示操作。暂停不接受新 claim；取消后不再自动续跑。
- `/goal` 按现有命令入口接入明确目标及交付验收；用户单次提交即可计划、执行、验证、修复、继续，直到接受、不可恢复失败或明确需要人工授权。不可把不断提示模型“继续”作为唯一编排机制。
- 验收：宿主不退出仅 kill DSH 子进程后自动恢复；宿主重启恢复；同任务连续三次崩溃均恢复；模拟时间超过六小时但持续心跳不误回收；活跃和失联步骤共存时仅回收失联者；abort 失败不重新领取；副作用待确认时零自动重放；重复 API、并发扫描仅一次 dispatch。建议在可控环境以 heartbeat/lease 参数验证恢复上界（例如 180s 内开始恢复），真实 provider 等待时间单独记录。

### M4 会话生命周期、历史及对话 UI 契约（B07、B10、B12、B13、B14）

- 按 session 取消、释放、删除，避免停止共享 Runtime。若 DSH 不具备安全单 session 删除接口，采用 tombstone + 待空闲安全清理；删除前必须证明不会误删其他 session 和数据，不能通过 kill 整个共享进程实现常规删除。模型迁移先释放目标 session，再绑定目标 route；其他会话不受影响。
- 未物化 session 明确记录 materialized 状态；新建未 prompt 返回空页，已物化缺失返回可诊断错误/恢复选项，不把历史丢失伪装为空。重新打开、重启、分享导入、fork、旧版本迁移都覆盖。
- 统一 live/history 投影的 ID、parent、事件序列、排序、工具状态、agent、附件、图片、reasoning、tokens、usage、compaction、todo、error/retry/abort、产物元数据；按 attempt/seq 去重，有序发布，重连补齐，分页边界稳定。单调 created 仅作 UI 兼容，底层优先真实事件顺序，不能篡改耗时。
- 复核模型 catalog reasoning id/name、128k fallback、显式 limit、provider 认证与失败提示。默认容量为兼容兜底，不是模型真实能力保证；对无已知容量的模型保守处理、可配置并验证上下文超限恢复。
- 验收：同 workspace/provider/model 同时 A/B 运行，删除 C、切换 A 模型、取消单 session，B 不丢失、不被停止；长历史 25k/50k 轮分页与恢复无遗漏；流式断开重连、子会话 ID 不同、多个工具调用、多个 assistant message、空会话首发、GLM reasoning 真实回归；历史与实时语义一致。

### M5 OctoAgent 产品 UI：多 Agent 与 Goal 融合（B11）

延续现有 `SessionTaskPlanDock` 位于 Make 输入框上方的布局，保持简洁，不新增独立聊天产品；Make 为首要验收页面，其他现有支持 Goal 的入口按实际能力复用组件。不要因新增任务 UI 删除 dev 现有交互。

```text
现有对话流：用户目标 → 主 Agent 思考/计划 → 子 Agent 执行卡片 → 产物/验证结果
──────────────────────────────────────────────────────────────
长程任务 Dock：目标名称   3/8 已验收   当前阶段/真实运行状态   [详情]
展开：步骤 | 实际执行 Agent | 依赖 | 执行状态 | 验收状态 | 证据/产物
      Agent A ─ 原型设计 [运行中] [查看子会话]
      Agent B ─ 规范检视 [已验收] [证据]
      Step C  ─ 等待依赖 / 待授权 / 恢复中 / 异常
      [主操作] [更多：暂停/取消/切换计划]（权限与状态决定可用性）
──────────────────────────────────────────────────────────────
现有输入框（保持附件、设计系统、模型选择、权限/问题 Dock）
```

- 后端暴露实际 worker Agent/Session、runtime health、attempt、elapsed、heartbeat、计划状态与恢复原因；预期 Agent 和实际 Agent 区分，执行完成与验证通过区分。禁止把模型预测进度当真实状态。
- 单个 Plan 主卡 + 多 Plan 选择器、活跃数量、历史查看；服务端按 session family 精确查询和分页，不扫描全局前 50 条猜归属。保留已选计划；旧请求返回不得抢焦点。
- 详情显示 DAG 或依赖列表、并行步骤、子 Agent 会话跳转（复用现有会话结构）、Evidence/产物入口、重试次数、失败/阻塞原因、恢复代次。默认折叠复杂信息，保留当前精简 Dock 样式。
- 前端以 server/workspace/session/plan/request generation + monotonic revision 校验异步更新；revision 不依赖同毫秒时间戳；SSE 断线恢复、焦点刷新、轮询 in-flight 去重、卸载取消；旧 plan 的 refresh 无权覆盖当前选中 plan。
- 控件根据后台真实状态显示：暂停中禁止继续；取消中显示进度；确认副作用有具体对象/原因，人工签收可驳回并记录真实身份；失败不静默，恢复可见；亮/暗色、窗口尺寸、滚动与键盘操作适配产品设计规范。
- 验收：真实客户端创建 Goal 后无需切换会话即显示 Dock；至少两个子 Agent 并发状态可辨、可追踪；两个以上 Plan 切换无串数据；模拟旧快照乱序、断线重连、同毫秒更新、深层子会话、分页超过 50、窗口尺寸与主题。记录截图和端到端操作结果。

### M6 主线最终集成、真实端到端验收及发布（B16）

- 与最新可控 `origin/dev` 基线完成三方集成（M0 试合并与阶段同步是前置，此处为最终收敛）；冲突按能力而非文件归属解决，重新生成 SDK、确认 Hono/Effect 契约一致。保留 dev 会话性能、附件资产、Studio、Insight、Make、Pattern、日程、记忆、分享导入等功能；对不支持的能力列明影响与回退策略，不能静默降级。
- 执行仓库实际定义的 typecheck、lint、单测、集成、真实 provider/DSH tests、客户端 E2E。检查 CI job 条件、资源注入、失败退出码、skip 原因；测试门禁不允许因缺环境自动报全绿。对最终固定 SHA 记录 CI 链接及 artifact hash。
- macOS arm64（若产品支持 Intel 则同时覆盖）、Windows x64 实际打包并启动，运行资源、Node 版本与 DSH 兼容、SDK handshake、MCP、权限、关闭无残留子进程。Linux CI 不能代替桌面验收。验证安装升级、卸载、回滚、数据库迁移备份。
- 真实模型矩阵覆盖产品实际启用的 DeepSeek/GLM/其他 provider，含 reasoning 开关、自定义 model、流式、长上下文、工具、子 Agent 委派、额度/网络错误。凭据由用户/CI 安全注入；日志不得泄露 token。
- 性能重点回归：已关联多个目录且旧目录有数十会话，新目录首条 hi；session/message/event 请求、首 token、日志 I/O、内存和进程数量。区分 SSE 常连接时间与真正首事件延迟。避免为历史空页启动不必要 runtime；分别记录冷/热启动、本地开销与模型等待。
- 按相同硬件/数据集和 provider 对 dev 与 DSH 进行 A/B，dev 侧必须使用 `origin/dev` 固定 SHA 的构建；建议 p95 本地请求开销不高于 dev 基线 20%，且无明显秒级退化；25k/50k 恢复参考已有包线（50k resume ≤1.5s、RSS ≤480MB），若环境不同先校准，不能随意降低门槛。预算未通过则修复或登记明确 release blocker。
- 验收：所有 P0/P1 合入阻塞关闭、有独立证据；真实测试、打包、升级回滚均完成；无关键能力倒退；最终报告准确引用最终 SHA。没有平台/凭据时不可宣告完全交付。

## 5. 核心自动化验收矩阵

| 用例 ID | 场景 | 通过条件 |
|---|---|---|
| AT01 | 单次 /goal 输入，10–20 步 UI/UX 任务 | 无人工“继续”，完成设计、实现、测试、修复、证据、验收；仅必要授权允许人工介入 |
| AT02 | 两个实际子 Agent 并发，独立步骤 | worker 映射与 Evidence 精确，互不覆盖，主 Agent 汇总真实产物 |
| AT03 | 子 Agent 执行失败再修复 | 重试次数可追踪、fence 递增、过期结果拒绝、独立分支继续 |
| AT04 | DSH 子进程 kill，宿主存活 | 失联识别、自动恢复、无需重启客户端；同计划连续三次恢复 |
| AT05 | 宿主重启、恢复时再次崩溃 | 每个 recoveryEpoch 恰好一次逻辑续跑，无任务丢失 |
| AT06 | 六小时以上模拟租约 + 实际持续任务 | 心跳活跃不回收，失联按 lease 恢复；记录至少一次真实长时 soak，建议 ≥8h，未完成标 BLOCKED |
| AT07 | 暂停时 abort 超时/失败、子 Agent 未结束 | 不错误展示已停止，不重新领取，不重复副作用 |
| AT08 | 人工确认前模型 force=true | 拒绝；产品授权后单次允许，旧授权不可重放 |
| AT09 | 非授权会话跨工作区访问/改计划 | 全部拒绝，含 GET 和 checkpoint、complete，合法委派通过 |
| AT10 | 删除空闲 C，A/B 运行于同共享 Runtime | A/B 不被中断，C 重启后不复活 |
| AT11 | fork/native session ID 不同 | Plan 创建、归属、证据、恢复、UI 一致 |
| AT12 | 空会话与已物化日志缺失 | 前者正常空页；后者有明确故障和恢复提示；无错误吞没 |
| AT13 | 流式断连/重连、工具状态、分页 | 实时与历史一致；无孤立助手、重复 delta、幽灵行、消息丢失 |
| AT14 | 多 Plan/多会话切换、过期请求、深层子会话 | 不串状态；活动任务不漏；正确显示选中计划 |
| AT15 | UI/UX 原型生成端到端 | 设计规范/交互/组件/多页面/产物预览可用；与 dev 同样例评分比较 |
| AT16 | 多目录、多会话、大日志冷/热首发 | 记录 p50/p95、首事件/首 token、本地/模型耗时、RSS，达到 M6 包线 |
| AT17 | macOS / Windows 打包运行和退出 | 安装/升级/回滚成功，无残留 DSH/MCP 进程，真实模型工具可用 |
| AT18 | 两 HTTP 后端与 in-tree 回退 | 接口权限、状态、错误码、核心 UI 一致；旧会话安全可读 |
| AT19 | API 限额、网络断开、恢复可用 | 进入明确等待/阻塞态，退避恢复，不丢 Goal，不规避限额 |
| AT20 | 主线兼容性及敏感日志检查 | dev 关键业务无回归，日志/测试报告无凭据和隐私泄漏 |

验收矩阵的分级归属：AT01–AT05、AT07–AT14、AT18、AT20 属于 L1（可在本机自主完成，AT04/AT05 的真实 DSH 部分视环境可得性标 BLOCKED）；AT06 的真实长时 soak、AT15–AT17、AT19 的真实 provider 部分属于 L2；AT17 的打包发布与任何合入动作属于 L3。AT15 的“评分比较”须先在 `TEST_MATRIX.md` 写明评分维度、权重与样例输入，评分细则缺失时该用例记 BLOCKED，不得凭主观印象判定通过。

### 5.1 测试证据规则

每个用例记录实际执行命令、SHA、环境、DSH/Node 版本、fixture、期望/实际、PASS/FAIL/BLOCKED/SKIP、日志或截图位置、失败根因和修复提交。至少区分 mock、真实 DSH、真实 provider、桌面包测试四种证据层级。不可用 mock pass 替代真实集成，不能通过删除断言或调整超时掩盖故障。长时间测试需实际完成后才签收；不伪造计时。所有涉及真实外部系统的测试默认用本地可撤销模拟目标，真实外部操作须单独授权。

## 6. 自主执行协议与阶段门禁

依赖顺序：M0 → M1 → M2 → M3 → M4/M5 → M6。M4 与 M5 可在接口稳定后并行；安全和数据正确性优先于外观优化。允许不冲突的测试与文档同时推进。每完成一个可独立验证的变更立即执行相关测试并记录 checkpoint，不必等待整阶段结束。

阶段门禁补充：M1、M3、M6 结束为强制人工检查点，须停下汇报并等待确认；每阶段受 §0.1 的轮次、时长与成本预算约束，接近上限先固化证据再停止。

1. 读取任务账本，选择依赖已满足的最高优先级任务；如已被新提交修复则写反证或验证记录。
2. 复现问题，写回归测试，最小改动修复，再跑相邻模块测试；禁止只改 UI 掩盖运行态错误。
3. 更新验收证据与风险，进行自审/交叉审查；未通过自动定位和修复。对同一不可恢复问题设置有限重试，避免无穷循环。
4. 小步本地提交；提交信息包含 B/M/AT 编号与测试证据，不自动 push/merge。保存可恢复状态，不依赖聊天上下文。
5. 遇资源阻塞记录具体缺失项、已验证范围、复现命令和恢复条件；继续其他任务。仅安全授权/不可逆决策/确需用户信息时停在对应节点。
6. 最终重新检查所有验收项和 dev 漂移。只有全部强制门禁通过才标 DONE，否则标 PARTIAL/BLOCKED 并列出实际差距。

推荐在现有 `docs/goal/deepseek-harness-migration/` 下持续维护：

- `BASELINE.md`：版本及环境；`DEV_SYNC_MATRIX.md`：主线差异处理。
- `PROGRESS.md`：任务状态、依赖、当前 attempt、下一步、阻塞与 checkpoint。
- `DECISIONS.md`：技术决策与替代方案；`RISK_REGISTER.md`：风险、责任、关闭证据。
- `TEST_MATRIX.md` 与 `TEST_REPORT.md`：真实执行结果、测试命令、证据链接。
- `UI_PARITY.md`：dev/DSH 对话信息差异与 UI 验收截图；`SECURITY_REVIEW.md`：权限与副作用闭环。
- `RELEASE_CHECKLIST.md` / `FINAL_ACCEPTANCE.md`：最终 SHA、构建包、灰度及回滚条件、未完成项。

## 7. 最终交付与 DoD

### 7.1 L1 代码与回归证据（本次自主执行目标）

- [ ] B01–B18 均完成修复并有回归证据，或经可复查反证确认不成立；blocking 级 P0/P1 清零，watch 项有复现结论。
- [ ] 不会静默重复副作用、跨会话越权、误停止其他会话或丢失历史数据。
- [ ] 复现测试、类型检查、可运行的单元/集成测试通过，失败基线与已知问题有记录。
- [ ] 主线差异逐项有处理决定与证据；试合并与阶段同步结论已记录。
- [ ] 账本（PROGRESS / RISK_REGISTER / TEST_MATRIX / TEST_REPORT）状态与实际一致，无两套矛盾状态。

### 7.2 L2 真实环境验证（受凭据与平台限制）

- [ ] Goal 与多 Agent 的真实执行、并行、验收、失败修复、三次异常恢复端到端通过。
- [ ] 所有关键对话信息与 dev 保持一致，多 Agent 和多 Plan UI 可用且数据来自真实执行态。
- [ ] 主线最新可控基线完成集成，两个 HTTP 后端、旧数据迁移、in-tree 回退已验证。
- [ ] AT01–AT20 中属 L2 的项目通过；真实长时 soak、真实模型矩阵、macOS/Windows 包验证有证据。缺环境一律标 BLOCKED 并给复现命令，不得标通过。

### 7.3 L3 合入、灰度与回滚（需用户显式授权）

- [ ] 推送远程、合入 dev、CI 最终 SHA 链接与 artifact hash、桌面打包、灰度与回滚手册，均在用户授权后执行。
- [ ] 交付源代码提交清单、变更说明、数据库迁移、测试报告、UI 截图、包验证记录和最终合入建议。

### 7.4 完成判定

- 全部 L1 达成且 L2 中环境可得部分完成 → 标 DONE（注明 L2 BLOCKED 清单）。
- L1 未全部达成 → 标 PARTIAL，列出实际差距与下一步。
- 关键资源或授权持续缺失且无法推进 → 标 BLOCKED，写明缺失项、已验证范围与恢复条件。
- 任何情况下不得用 L1 证据宣告 L2/L3 通过，也不得在缺少用户授权时执行 L3 动作。

不纳入本轮强制范围：全新独立多 Agent 聊天产品、额外云调度服务、未被需求指定的大规模 UI 重构。可记录为后续增强，不应挤占核心修复。

## 8. 固定版本代码参考

- [任务状态与恢复](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/opencode/src/runtime/task-plan.ts)
- [任务桥](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/opencode/src/runtime/task-bridge.ts)
- [DSH 任务工具](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/octo-task-bridge/index.js)
- [事件与 Evidence](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/opencode/src/runtime/event-bridge.ts)
- [Runtime 生命周期](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/opencode/src/runtime/service.ts)
- [会话投影](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/opencode/src/runtime/session-view.ts)
- [任务 API](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/opencode/src/server/routes/instance/agent-tasks.ts)
- [任务 Dock](https://github.com/MyHeavenDyf/UXAI/blob/cfc4031debd8d84b7ed5336be3b7ed0b958f66d3/packages/app/octoapp/components/agent-task-center/session-task-plan.tsx)

最终决策：先保证可安全、可持续执行，再完成产品表达与发布。不要将任务面板完成度视为长程任务能力已经生产可用。
