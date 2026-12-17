# OctoAgent DSH M9 任务书：可靠性收口与多 Agent 工作台

- 日期：2026-12-17
- 仓库：`MyHeavenDyf/UXAI`
- 分支：`exp/harness-base-switch`
- 评审 HEAD：`699920cad4a8a6bffd1bc49b96de7644750d750c`（M8 提交）
- 对比基线：`883c27eed88772b5f35471e7cb021cb58779f47c`（上一轮评审 HEAD）；与 `origin/dev` 的 merge-base 为 `aab55d6d88`
- 输入材料：
  1. GPT 评审《OctoAgent DSH M8 最新评审及 M9 多 Agent 产品 UI 差距分析》（2026-12-17，用户提供）
  2. 本轮独立代码复核（同一 HEAD，静态复核 + 交叉复核）
- 结论：**M8 的可靠性项未闭环，本轮不建议合入 `dev`，也不建议在当前状态上直接叠加多 Agent 工作台。** M9 必须先做可靠性收口，再做产品建设。
- 证据边界：基于 HEAD 源码、提交差异、仓内测试记录与锁定 DSH（`.tmp/dsh` = `@deepseek-ai/dsh@0.2.2-rc.5`）的类型定义；**未重跑** `test/runtime` 444 例、Electron GUI、真实 provider、8h soak。下列每条在执行时都必须先写复现测试确认红，再修。
- 范围：`packages/opencode/src/runtime/**`、两个 HTTP 后端的 agent-tasks、`packages/octo-*`、`packages/app/octoapp/components/agent-task-center/**`、`packages/desktop/**`、文档账本。

---

## 0. 两份评审的关系与结论差异

GPT 评审的产品方向（Agent Instance 数据模型、真实父子拓扑、DAG、Inspector、交付闭环、全局任务中心）值得采纳；它对 M8 可靠性「主要完成」的判断与代码不符。下表是逐条核对结果，**执行时以本表为准**。

| # | 事项 | GPT 判断 | 独立复核结论 | 依据 |
|---|---|---|---|---|
| 1 | 暂停/取消与 submit 竞态 | 基本修复，仍需真实并发验证 | **未修复（P0）** | `service.ts:248` 只做一次性 phase 读；`session-view.ts:913-944` 的停止确认可先于在飞 submit 返回成功；DSH `cancel` 为 `keepInbox:true`（`.tmp/dsh/.../dsh-api-session-controller/lib/index.js:1067`）；外层三轮 re-abort 循环实际不可达 |
| 2 | 跨重启 Provider 路由 | 已改善 | **被读路径覆盖，D-M8-01 失效（P0）** | `service.ts:943` 的 `bindRuntimeSession` 无条件 `setRoute`；`service.ts:1001-1010` 的 `runtimeForSession` 无 owner 时走默认 runtime；`agent-tasks.ts` 的 continue 不校验 route |
| 3 | unknown 消耗提交次数 | 核心问题已修复 | 计数分离已做，但**对账被 in-flight marker 挡住、额度浪费、升级仍受 attempts 限制、legacy `submitted` 未按 unknown 处理** | `service.ts:231-243`；`task-plan.ts:1519-1544`；`dispatch.ts:193-221` |
| 4 | accepted 不退回 failed | 核心问题已修复 | 方向正确，但 **accepted 崩溃后不可恢复** | `dispatch.ts:173-180`（终态）、`:371-398`（`due()` 不含 accepted）、`service.ts:277-289` |
| 5 | 副作用 attempts 耗尽 | 后端具备，UI 未闭环 | 同意，且 **UI 仍给出后端必然拒绝的 force 入口** | `task-plan-card.tsx:522-550` → `task-plan.ts:1232-1238` 抛错 |
| 6 | 分支漂移 | 领先约 282、落后约 187 | 领先 282、**落后 132**；`packages/app/octoapp` 侧 120 个文件差异 | `git log HEAD..origin/dev \| wc -l` = 132；`git diff --name-only HEAD...origin/dev -- packages/app/octoapp` = 120 |
| 7 | 会话列表分页（B-06） | M8 记为已修复 | 锁定 DSH 的 `SessionListValue` 只有 `items`，**无 cursor**；`listAllSessions` 的 cursor 分支在生产是死代码 | `.tmp/dsh/.../dsh-api-session-controller/lib/types/types.d.ts:253-255`；`control.ts:66-78` |
| 8 | Agent 拓扑 | 初步分组 | 同意 GPT 的 P1-03；补充根因：**子会话映射未记录 DSH agent preset** | `session-resolve.ts:37-47`；`approval.ts:143-155`；`tool-bridge.ts:134-140` |
| 9 | 多 Plan 分页 | 8×200 静默截断 | 成立 | `plan-runtime.ts:21,113-127` |
| 10 | 子 Agent Plan 被前端二次过滤 | P1-01 | 成立（主会话已有 Plan 时不触发兜底扫描） | `session-task-plan.tsx:285-300` |
| 11 | Desktop 三项 | P1-05 / P2-01 / P2-02 | 成立；M8 提交**未触及**这三个文件（即 M8 任务书 B-11 仍未修） | `ipc.ts:1073-1101`；`predev.ts:42-47`；`design-plan-renderer.tsx:95-105`；`git show --stat 699920cad` 无这些文件 |

GPT 未覆盖、本轮复核新增的阻断项：模型切换在共享 runtime 下必然失败、DSH 模型目录恒空导致 `select-model` 不可用、图片被静默丢弃、回执对账误用 `agentAvailable`、已取消计划可被 resume、模型侧 cancel 绕过停止确认、删除会话不检查停止结果、control-plane server 畸形请求崩溃、工具桥取消信号未接通。

---

## 1. 优先级与阶段总表

优先级：**P0** = 合入阻断（越权 / 重复执行 / 错模型执行 / 静默终结 / 数据丢失）；**P1** = 本轮必修；**P2** = 本轮内应处理；**P3** = 记录并排期。

| 阶段 | 内容 | 条目 | 退出标准 |
|---|---|---|---|
| M9-0 | P0 阻断：submit/stop 协调、停止确认、路由持久化、UI 危险入口 | M9-01…M9-04 | 四条全部先红后绿；同一 action 不重复提交；错模型不执行 |
| M9-A | 恢复与状态机 | M9-05…M9-10 | 崩溃/暂停/恢复后计划可继续或明确转人工 |
| M9-B | 模型路由与多模态 | M9-11…M9-12 | 共享 runtime 下可切换模型；图片要么送达要么显式降级 |
| M9-C | 安全、权限与删除 | M9-13…M9-17 | 越权/伪造/未确认停止全部拒绝；两后端契约一致 |
| M9-D | 任务 UI 安全操作闭环 | M9-18…M9-23 | 危险状态有正确入口；无死路；动作幂等 |
| M9-E | 归属、分页与 Desktop | M9-24…M9-29 | 家族 Plan 不丢、不静默截断；IPC 有边界 |
| M9-F | Agent Instance 数据模型（GPT M9-A） | M9-30 | 身份、父子、状态可恢复 |
| M9-G | 拓扑 / DAG / Inspector / Timeline（GPT M9-B/C） | M9-31…M9-33 | 真实数据驱动，三视图同源 |
| M9-H | 交付与验收中心（GPT M9-E） | M9-34 | 交付物、Evidence、人工处置闭环 |
| M9-I | 统计与全局任务中心（GPT M9-D/F） | M9-35…M9-36 | 未知值不伪造；多项目可管理 |
| M9-J | 工程性与账本 | M9-37…M9-42 | 无无界增长；文档与代码一致 |

**M9-0…M9-E 是合入 `dev` 的前置**；M9-F 起是产品建设，可在分支上继续，但不得以产品进度替代可靠性收口。

---

## 2. M9-0：P0 阻断项

### M9-01 / P0：submit 与 pause/cancel 缺少共享协调
- 位置：`service.ts:246-258`、`session-view.ts:913-944`、`adapter.ts:178-186`。
- 问题：自动续跑在 submit 前只读一次 phase；通过后若暂停/取消先完成 abort 与 idle 确认（此时 prompt RPC 尚未到达 DSH，状态为 idle），路由返回 `ok`，随后 submit 仍会开启新 turn。`Dispatch.accepted` 因记录已取消而被 fence 掉，但已入队的 turn 无人取消。`withSessionLock` 只串行化 submit，不覆盖 abort。
- 修改：引入 per-session 的 submit gate / stop generation：submit 在登记 gate 之后再入队；`abortAndConfirmSession` 必须等待在飞 submit 结算，并在确认 idle 后复查「确认期间是否有新 submit 被准入」，有则重新 abort 并判定未确认。
- 验收：分别注入「submit 前 / submit 在飞 / 已接收未回执 / 子 Agent 执行中」四种时序的 pause 与 cancel；确认停止后不得出现新 turn 或新工具调用；停止失败不得返回 `ok`。

### M9-02 / P0：DSH 取消保留 inbox，停止确认不可靠
- 位置：`packages/octo-runtime/index.js:319`、`session-view.ts:884-944`。
- 问题：锁定 DSH 的 `SessionController.cancel` 使用 `agent.cancel({kind:'user'},{keepInbox:true})`，排队中的 prompt 不会被清除；控制面没有清队列接口。后果：排队 turn 在「取消成功」后仍会执行；5 秒内跑完会被 `confirmSessionsIdle` 当作已停止；一直运行则永远无法确认。外层三轮 re-abort 循环不可达（`confirmSessionsIdle` 耗尽 deadline 后 `remaining <= 0` 直接返回 false）。
- 修改：优先暴露 DSH 的队列移除能力（`updateQueue` remove）或提供丢弃 inbox 的 cancel 变体；无论是否有队列接口，都必须在 abort 时记录 turn/seq 水位，并要求「abort 到确认 idle 之间没有新 turn 开始」；把 re-abort 改成短探测间隔的交错循环。
- 验收：取消时队列中有待执行 prompt → 取消后不得执行；abort 后 5 秒内完成的新 turn 不得被判为已停止；确认失败时计划保持未确认态且可重试。

### M9-03 / P0：持久化路由会被读路径覆盖
- 位置：`service.ts:936-946`（`bindRuntimeSession` 无条件 `setRoute`）、`service.ts:1001-1010`（`runtimeForSession` 无 owner 走 `getRuntime` 默认路由）、`session-view.ts:517/924/1069/1127/1165/1343`、`agent-tasks.ts` 的 continue。
- 问题：宿主重启后，用户只要打开历史消息、取消、重命名等任一读操作，就会用默认模型启动 runtime 并把 `provider/model` 写回映射；此后自动续跑与 `continue` 都在默认模型上执行带副作用的步骤，D-M8-01 的「无路由即阻塞」形同虚设。显式 `continue` 也不校验 route。
- 修改：`setRoute` 只允许在「用户真实选择模型并发起 prompt」的路径写入；读路径（历史、取消、重命名、fork、todo、receipt 状态）不得启动默认 runtime，也不得写路由——无 owner 且无持久化路由时返回可诊断错误或走只读投影；`continue` 与自动续跑在 route 缺失时 `markBlocked`。
- 验收：记录路由为 GLM 的会话，宿主重启后只读打开历史，路由仍为 GLM；随后自动续跑在 GLM 上执行；无路由历史会话的续跑被阻塞并给出提示；跨宿主、跨 provider 双会话并行不串路由。

### M9-04 / P0：任务 UI 在危险状态下给出错误或缺失的操作入口
- 位置：`task-plan-card.tsx:163-164,366-391,522-550`、`agent-task.ts:324-339`、`session-task-plan.tsx:446,659-667,702-706`、`task-plan.ts:1232-1238,1083-1107,1291`。
- 问题：
  1. `awaiting_disposition` 的步骤被判定为「等待确认」，主按钮变为「确认恢复」，点击后后端必然 400；dispose 三种操作在 UI 完全没有入口。
  2. `pausing/resuming/cancelling` 期间继续/取消按钮被禁用，其中 `cancelling` 没有任何可点击的重试入口，服务端也没有 sweep 会解除这些相位。
  3. 「继续」重试时重新生成 UUID，响应丢失后重试会产生第二个 prompt。
  4. 已取消计划仍保留 `paused: true`，`resume` 只拒绝 `cancelling`，UI 会显示「继续执行」并真的把计划改回 running。
- 修改：dispose 优先于 force；为未确认停止提供「重试确认」；幂等键在一次操作意图内固定；`resume` 拒绝 `cancelled`；取消时清除 `paused`。
- 验收：四种危险状态各有唯一正确入口且可达；错误入口不再出现；重试不产生重复 prompt；已取消计划无法被继续。

---

## 3. M9-A：恢复与状态机（P1）

### M9-05 / P1：`accepted` 崩溃后不可恢复
- 位置：`dispatch.ts:173-180,296-303,371-398`、`service.ts:277-289`、`task-plan.ts:1519-1544`。
- 问题：`accepted` 在 `begin()` 中是终态、`due()` 不返回、owner token 已随进程消失，`commitAutoContinue`/`settle` 永远不会再执行；marker 停在 `pending`，计划有 queued 步骤却再也不会被提示继续。现有崩溃用例只断言状态收敛，不断言计划推进。
- 修改：为 `accepted` 增加恢复路径（按回执/事件日志对账后补 `commitAutoContinue` + `settle`，或确认已入队后开启新代次）；崩溃用例增加「计划是否继续推进」断言。
- 验收：六个 dispatch 窗口 SIGKILL 后，计划要么继续执行，要么显式转人工，不得静默停滞。

### M9-06 / P1：`unknown` 对账被 in-flight marker 挡住且额度被浪费
- 位置：`service.ts:231-243`、`task-plan.ts:1519-1544`、`dispatch.ts:193-221`。
- 问题：`beginAutoContinue` 在 5 分钟窗口内返回 `in-flight` 时，服务端不再调用幂等 submit 就把记录写回 `unknown`，但每次 sweep 已经消耗一次 reconciliation 额度；12 次额度可能只换来约 2 次真正对账。`needs-operator` 的升级条件仍受 `attempts` 限制（5 次提交失败后的 unknown 会零对账直接升级）。legacy `submitted` 行没有按文档当作 `unknown` 处理。
- 修改：对账 claim 与新派发区分（对账必须真正走幂等 submit）；未真正对账的 sweep 不计额度；升级只看 reconciliation 次数；`submitted` 与 `unknown` 同等处理。
- 验收：连续 unknown 后可正常对账；首次 unknown 后一分钟再次 sweep 不得假 settle；三种终局（最终 queued / 可安全重试 / 长期无法确认）分别可构造。

### M9-07 / P1：pause/interrupt/resume 不开启新恢复代次
- 位置：`task-plan.ts:1040-1107,1490-1506`（`bumpRecoveryEpoch` 只在 `:1690` 与 `markWaiting` 调用）。
- 问题：暂停会取消 dispatch 记录，重排步骤却不 bump `recoveryEpoch`、不清 `autoContinueState`；同一代次的 dispatch 已是终态，之后 stalled 计划再也不会自动续跑，与「每次重排工作都开新代次」的文档前提不符。
- 修改：在每个重排路径（pause/interrupt/resume、失败修复重排）同一事务内 bump 代次并重置 marker。
- 验收：自动续跑 → 暂停 → 继续 → turn 结束仍有 queued 步骤 → 再次自动续跑成功；并发 claim 不重复排队。

### M9-08 / P1：已取消计划可被恢复
- 位置：`task-plan.ts:1083-1107,1280-1312`。
- 修改：`resume` 拒绝 `phase === "cancelled"` 或 `plan.status === "cancelled"`；`cancel` 清除 `paused`；`status` 的 acceptance 对已取消计划给出 `cancelled`。
- 验收：取消后 continue/pause/force 全部拒绝；UI 不再显示继续按钮。

### M9-09 / P1：回执对账把「有活 Agent」当成「turn 在跑」
- 位置：`adapter.ts:330-338`、`session-view.ts:1012-1017`。
- 问题：DSH `SessionSummary.agentAvailable` 的语义是「会话当前拥有活 Agent」，`running` 才是 turn 标志（`.tmp/dsh/.../types.d.ts:137-146`）。任何跑过一轮、agent 仍驻留的会话都被判为 active，「日志完整、无本次 prompt、空闲」永远无法得出 `retry`，最终进入 `needs-operator`。
- 修改：改用 `control.state(sessionId).running`（及队列长度）或列表的 `running` 字段；两处调用点同时改。
- 验收：agent 驻留但空闲的会话，可证明未入队的提交能安全重试；真正在跑的会话仍为 unknown。

### M9-10 / P2：复用回执泄漏 busy marker
- 位置：`session-view.ts:971-980` 对比 `service.ts:258-265`。
- 问题：`submitRuntimePromptAsync` 在 submit 前 mark busy，收到 `reused: true` 时不释放；已结束的 turn 不会再有 idle notice，runtime 会被长期保留。
- 修改：reused 时释放 marker，或在确认真正入队后再标记。
- 验收：重放同一幂等键后 runtime 可被正常回收。

---

## 4. M9-B：模型路由与多模态（P1）

### M9-11 / P1：共享 runtime 下切换模型必然失败；DSH 模型目录恒空
- 位置：`service.ts:979-989`、`adapter.ts:199-207,351-369`、`packages/octo-model-bridge/index.js:168-173`。
- 问题：
  1. 切换模型会启动新 runtime；只要旧 runtime 仍服务同 workspace 的另一会话就不会被停止，旧 runtime 仍持有该会话的 write handle，新 runtime 的 `resume` 得到「already owned by an active write handle」并被判为 busy，反复失败。
  2. 生产总是设置 `OCTO_MODEL_BRIDGE_PROVIDERS`，显式分支用 `catalog = null` 注册适配器，`listModels()` 恒返回空；DSH 的 `session/select-model` 因此恒报 `model-unavailable`，DSH 侧模型目录为空。
- 修改：显式分支也要拉取 `/runtime/model/catalog`（或让 `listModels` 惰性拉取缓存）；模型切换优先走 owner runtime 的 `session/select-model`；若必须保留 per-route runtime，则需要先释放目标会话再在新 runtime resume，无法释放时给出可理解错误而不是静默失败。
- 验收：同 workspace 两个会话在模型 M，切 A 到 N 成功且 B 不受影响；DSH 侧模型目录非空；`select-model` 对已配置模型成功。

### M9-12 / P1：图片被静默丢弃，但目录仍声明支持 image
- 位置：`model-bridge.ts:195-201,135-137`、`packages/octo-model-bridge/index.js:104-112`。
- 问题：DSH `ImageBlock.attachment` 是 `ImageAttachmentRef`（`attachmentId/mediaType/bytes/width/height/name`，无 `dataUrl/url`；见 `.tmp/dsh/.../dsh-attachment/lib/types/types.d.ts:7-23`），插件原样转发消息，`dataUrl` 分支是死代码；同时 `toModelInfo` 仍声明 `inputModalities: ["text","image"]`，DSH 也不会生成占位文本。结果是图片既没送达也没有提示。
- 修改：在插件侧解析 attachment 并内联，或在无法内联时把模态降级为 `["text"]` 让 DSH 生成占位；补一条带图片 prompt 的集成用例。
- 验收：图片 prompt 的 provider 请求包含图片，或明确出现占位文本；不得静默丢弃。

---

## 5. M9-C：安全、权限与删除（P1）

### M9-13 / P1：删除会话不检查停止结果，也不清理内存态
- 位置：`session-view.ts:1382-1435`。
- 问题：`await abortAndConfirmSession(...).catch(() => false)` 的返回值被丢弃，随后直接删除日志目录与产品侧数据；未确认停止时在飞 turn 仍可写已删除日志、执行工具。删除也没有清理 `RuntimeInstances` 绑定、`RuntimeTurns`、`activeClaims`、service `sessionOwners`。
- 修改：未确认停止时拒绝删除或标记 pending-delete 并重试；删除时清理全部内存引用。
- 验收：会话自身有在飞 turn 时删除 → 拒绝或延后；删除后 sweep 不再 warn，其它会话不受影响。

### M9-14 / P1：模型侧 cancel 绕过 cancelling 与停止确认
- 位置：`plan-tools.ts:242-250`、`task-bridge.ts:245-248`、`task-plan.ts:1280-1294`。
- 问题：两处直接调用 `TaskPlan.cancel`，跳过 `beginCancel`、abort 与停止确认，与 D-M8-04「模型侧 cancel 同样受 cancelling 中间态约束」矛盾；模型可在自身 turn 或委派步骤仍在执行工具时取消计划。
- 修改：统一走 `beginCancel → 停止确认 → 终态`，或让 `TaskPlan.cancel` 在非 cancelling 相位下拒绝。
- 验收：模型侧 cancel 在 turn 仍在执行时被拒或进入 cancelling；产品侧 cancel 语义不变。

### M9-15 / P1：子会话的 agent preset 未记录，权限回退到默认 agent
- 位置：`session-resolve.ts:37-47`、`session-view.ts:117-142`（`ensureMapping`）、`approval.ts:143-155`、`tool-bridge.ts:134-140`、`mcp-bridge.ts:511-540`。
- 问题：子会话映射只记录 `parentDSHSessionID` 与目录，不记录 DSH 的 `agentPreset`/`origin`/`delegationDepth`；审批与工具桥因此回退到默认 agent 的权限规则，委派给受限 preset 时可能按更宽松规则执行。MCP 列表仍无 session/agent 维度。
- 数据来源（已核对锁定 DSH 0.2.2-rc.5）：列表项 `SessionSummary` 只有 `parentSessionId` 与 `origin?: 'subagent'`，**没有** `agentPreset`（`.tmp/dsh/.../dsh-api-session-controller/lib/types/types.d.ts:138-151`）；preset 需要从 `GET /session/persistence` 返回的 `SessionHeader`（`dsh-session/lib/types/types.d.ts:86-99`，含 `origin`/`delegationDepth`/`agentPreset`；`control.ts` 已有 `persistence()`）或事件日志里的 `agent-preset/selected`（`memory.ts:453` 已在解析）获取。若两者在运行时都取不到，需要在 control-plane 增加一条按会话返回 header 的路由。
- 修改：映射持久化 `agentPreset`（及 origin/depth）；审批与工具桥按真实 preset 取规则，未知 preset 拒绝；MCP 列表按 agent 绑定与 session 授权过滤（凭据继续留在宿主）。
- 验收：委派给受限 preset 的子会话，其工具与审批按该 preset 规则；会话级 deny 在子会话生效；MCP 列表只含该 agent 可用的服务器。

### M9-16 / P1：control-plane server 畸形请求可崩掉 DSH 子进程
- 位置：`packages/octo-runtime/index.js:451-456`（鉴权前 `new URL`）、`:504`（`listen` 无 error 监听）。
- 问题：M8-B05 给五个宿主 bridge 加了 `requestUrl()` 保护，漏了这个第六个 server；畸形 `Host`/请求目标会在无 token 的情况下同步抛错，且没有 `uncaughtException` 处理，可能杀掉整个 runtime 及所有在飞 turn。
- 修改：同 bridge 模式，解析失败返回 400；`listen` 挂 `error`。
- 验收：畸形 `Host`/路径返回 400 且进程存活；端口占用不崩宿主。

### M9-17 / P1：两个后端的归属判断不一致且 fail-open
- 位置：`agent-tasks.ts:52-57`（字符串比较 directory）、`httpapi/handlers/agent-tasks.ts:38-43`（`path.resolve`）。
- 问题：macOS `/var` 与 `/private/var` 下两后端一个 200 一个 404；两边对「找不到 mapping 的 plan」都默认放行，与 fail-closed 要求不符。
- 修改：统一 realpath 归一；未知归属按拒绝处理（或显式标注为仅产品 API 可管理）。
- 验收：同一请求在两后端结果一致；跨 workspace 访问 404/403；未知归属不放行。

---

## 6. M9-D：任务 UI 安全操作闭环（P0/P1）

### M9-18 / P0：dispose 入口缺失且 force 误导
- 位置：`agent-task.ts`（无 dispose 方法）、`task-plan-card.tsx:163-164,366-391,522-550`。
- 修改：`stepNeedsConfirmation` 排除 `awaiting_disposition`；新增 `disposeAgentTaskStep`，暴露 `completed / terminated / retry`（`completed` 需 detail），带二次确认、风险提示（重试可能产生重复副作用）、操作者与时间；处置后刷新并记录事件；重复点击与网络失败不重复处置。
- 验收：三种处置调用正确 API；操作可审计；`needs-operator` 可在任务中心被发现。

### M9-19 / P1：未确认停止没有重试入口
- 位置：`task-plan-card.tsx:135,174-187,203-206`、`session-task-plan.tsx:446,659-667`。
- 修改：过渡相位保留可点击的重试（或新增「重试确认」），服务端重试 `abortAndConfirmSession` 后再结算；`cancelling` 必须有出口。
- 验收：未确认停止后用户可在 UI 内恢复流程；不会永久卡在过渡相位。

### M9-20 / P1：继续动作的幂等键在重试时改变
- 位置：`session-task-plan.tsx:160-190,702-706`。
- 修改：一次操作意图内固定幂等键（重试复用同一键）；pause/force/approve 也应具备可安全重试语义。
- 验收：响应丢失后重试不产生第二个 prompt；force 重试不因「不再等待确认」而 400。

### M9-21 / P1：签收表单跨计划残留且与后端契约不符
- 位置：`task-plan-card.tsx:142-156,461-496`、`task-plan.ts:1264-1271`。
- 修改：按 planId 重置表单并在提交时校验 step 属于当前计划；通过签收前要求 detail 或 evidence；说明 approver 由后端本机身份记录（不再要求用户输入一个被忽略的身份）；提交成功前不清空表单。
- 验收：切换计划后不会误签；缺少证据时前端即提示；审计记录为真实操作者。

### M9-22 / P1：异步状态与选择稳定性
- 位置：`agent-task.ts:220-247`、`session-task-plan.tsx:160-190,210-223,301-311`。
- 修改：SSE 退避在真正连上后才重置；操作请求加超时/AbortSignal，busy 不阻塞刷新与切换；`sessionIDs` 变化不重置选择与在飞动作；错误按 plan 作用域隔离并在更新快照后清除；默认选择在后台刷新时不被抢走；`planIsUnsettled` 与服务端 `outstanding` 口径一致。
- 验收：子会话出现/消失不丢选择与在飞动作；服务端不可达时重连频率有上限；挂起的 POST 不锁死界面。

### M9-23 / P2：后端状态在 UI 的可见性
- 位置：`task-plan.ts:186-197`（`waiting`/`blocked`/`autoContinue`）、`dispatch.ts`（`needs-operator`）、`submit-receipt-status.tsx:4-11`。
- 修改：展示 `waiting`（原因 + retryAt）、`autoContinue: pending`、`needs-operator` 聚合入口；receipt 条改用主题变量。
- 验收：限额/网络等待、路由未知、对账放弃三类状态在 UI 可辨识且有出口。

---

## 7. M9-E：归属、分页与 Desktop

### M9-24 / P1：子 Agent Plan 被前端二次过滤（GPT P1-01）
- 位置：`session-task-plan.tsx:285-300`、`plan-runtime.ts:68-82`。
- 问题：服务端已按 family 展开，前端又用本地 session store 的 `parentOf` 过滤；子会话未加载时其 Plan 被丢弃，且主会话已有 Plan 时不会触发兜底扫描。
- 修改：以服务端 `sessionIDs` 查询结果为权威；前端不做二次过滤，或由后端返回 `parentSessionID/rootSessionID`；补子会话未加载、延迟加载、重连用例。
- 验收：主 Agent 与多个子 Agent 各自创建 Plan，子会话未加载时也能看到全部家族 Plan。

### M9-25 / P1：多 Plan 分页静默截断（GPT P1-04）
- 位置：`plan-runtime.ts:21,113-127`。
- 修改：按真实 cursor 判断是否有下一页；达到保护上限时显式提示截断并提供继续加载或服务端搜索；筛选变化重置游标。
- 验收：超过 1600 个 Plan 不静默丢失；分页无重复、无漏项。

### M9-26 / P2：列表分页结论需更正
- 位置：`control.ts:66-78`。
- 问题：锁定 DSH 的 `SessionListValue` 只有 `items`，cursor 分支在生产是死代码；M8 账本把 B-06 记为「已修复」不准确。
- 修改：保留防御性实现但在账本中更正结论；若未来 DSH 提供 cursor，再补真实分页用例。

### M9-27 / P1：`list-directory` IPC 缺少边界（GPT P1-05）
- 位置：`packages/desktop/src/main/ipc.ts:1073-1101`。
- 修改：仅允许已授权 workspace / 应用数据 / 产物目录；`realpath` 校验；明确符号链接策略；最大深度、文件数、总大小上限；`node_modules` 跳过改为参数；补越权、符号链接逃逸与大目录用例。

### M9-28 / P2：predev 图标缓存跨渠道污染（GPT P2-01）
- 位置：`packages/desktop/scripts/predev.ts:42-47`。
- 修改：缓存 manifest 记录 channel，或按渠道隔离输出目录。
- 验收：dev → beta → prod → dev 连续执行，图标始终与渠道一致。

### M9-29 / P2：Vditor 并发初始化与预打包（GPT P2-02）
- 位置：`design-plan-renderer.tsx:95-105`、`electron.vite.config.ts:188-192`。
- 修改：引入 in-flight promise 去重；确认 `optimizeDeps.include` 对 renderer root 是否生效（无效则删除或改为正确 specifier）。
- 验收：快速双击「编辑」只创建一个实例；首次编辑不触发整页 reload。

---

## 8. M9-F：Agent Instance 数据模型（GPT M9-A，P0 产品项）

### M9-30 / P0（产品）：统一 Agent Instance 模型
- 现状：`agent-topology.tsx` 按 session/agent 分组，状态只有 running/空闲；后端 `toStep` 只给 `workerSessionID`/`workerAgent`；子会话映射没有 preset/origin/depth。
- 修改：区分 Preset 与 Instance；实例有稳定 ID、父子关系、真实 session、provider/model、runtimeInstanceId、startedAt/finishedAt/heartbeatAt、currentStepIds；状态枚举至少覆盖 `starting / running / waiting_tool / waiting_agent / waiting_approval / queued / blocked / recovering / failed / lost / succeeded / cancelled`；身份与父子关系在 runtime 重启后可恢复（依赖 M9-15 的映射扩展）。
- 数据来源：DSH session header 的 `parentSessionId / origin / delegationDepth / agentPreset`（`.tmp/dsh/.../dsh-session/lib/types/types.d.ts:86-99`，经 `GET /session/persistence` 或 `agent-preset/selected` 事件取得，列表项本身不含 preset），加上 plan/step 的 worker 字段与 `RuntimeInstances`。
- 验收：两个同名 Agent 并行仍是两个节点；父子层级真实；失联/等待/阻塞不显示为空闲；点击节点进入真实会话；重启后关系可恢复。

---

## 9. M9-G：拓扑、DAG、Inspector 与时间线（GPT M9-B/C，P1 产品项）

- **M9-31 / P1：Agent Tree 与 DAG 同源**：节点=步骤、连线=`dependsOn`、泳道=Agent；并行、关键路径、失败影响范围、阻塞原因；节点可跳转 Inspector；大规模节点虚拟化与增量更新。不改变现有对话布局，入口仍在输入框上方 Dock。
- **M9-32 / P1：Agent Inspector**：身份与模型、当前目标、执行状态与等待原因、对话过程、工具调用（时间线、参数摘要、结果）、错误、Checkpoint、Evidence、每次 Attempt 记录。后端必须按 Agent Session / Turn / Tool Call / Attempt 提供真实事件查询，前端不得自行拼日志。
- **M9-33 / P1：协作事件时间线**：Goal/Plan 创建、Agent 启动、委派、接收、工具执行、Checkpoint、完成、回传、Evidence、验收、失败重试、暂停恢复；按 Agent/步骤/类型筛选；断线重连不丢不重（事件游标）。
- 验收：GPT 评审 §9 的用例 1–8、13–15。

---

## 10. M9-H：交付与验收中心（GPT M9-E，P0 产品项）

### M9-34 / P0（产品）：交付闭环
- 修改：交付物列表（文件、原型预览、图片、源码、ZIP）、文件版本、关联 Agent/步骤、Evidence、自动验收结果、人工签收与处置记录、未满足条件与最终报告；副作用处置中心与 M9-18 合并入口。
- 验收：不能只显示「已完成」，必须展示完成依据、未满足条件与实际交付文件；处置与签收可审计。

---

## 11. M9-I：统计与全局任务中心（GPT M9-D/F，P2 产品项）

- **M9-35 / P2：Token / Cost / 耗时**：Input/Output/Cached/Reasoning、实际 Cost、启动/运行/等待时间、TTFT、工具耗时、任务成功/重试数、验收通过率；按 Agent 与 Goal 双层汇总；缺失 usage 的模型显示「未知」，不得推算；重试、恢复、模型切换可追溯。
- **M9-36 / P2：全局任务中心**：三层结构（当前会话 Dock / 当前项目 Task Center / 全局 Goal 总览），搜索、筛选、排序、失败与待确认聚合、历史归档、批量操作；复用现有会话与任务中心，不另建聊天界面。

---

## 12. M9-J：工程性与账本（P2）

- **M9-37 / P2：工具桥取消信号**：`tool-bridge.ts:238-239` 用 `req.on("close")`，请求体已读完时不会在客户端断开时触发；改为 `res.on("close")`（参考 `model-bridge.ts:286-289`）。先写复现测试。
- **M9-38 / P2：实时流与 commit 竞争**：`event-bridge.ts:751-758` 在无 stream 时用空 attempt 记录 `committed`，后续同 attempt chunk 仍会创建 provisional 行；改为记录「该会话流已过期直到下一个 attempt/turn 开始」。
- **M9-39 / P2：长会话附件截断**：`packages/octo-runtime/index.js:368-397` 的 `/session/attachments` 仍单次读 100k 事件；改分页。
- **M9-40 / P2：无界增长与凭据驻留**：`process.ts:109-130` 无限累积 DSH stderr（含 control-plane token）；`adapter.ts:178-189` 的 `sessionLocks`、event-bridge 的 per-session Map 从不清理；改为有界缓冲、握手行不入缓冲、token 脱敏。
- **M9-41 / P2：死代码与重复实现**：`packages/octo-task-bridge` 仍被 staging 但从不挂载、拿不到 env（`octo-task-bridge/index.js:158-163` 恒打印 disabled）；`context.ts` 的 `mergeSystemPrompts` 无调用者。删除或标记废弃，避免两套 plan 工具 schema 漂移。
- **M9-42 / P2：账本一致性**：`PROGRESS.md` 仍写 M8-F「收尾中」；`TEST_REPORT.md` 仍是 172 pass 的旧数字；`RISK_REGISTER.md` 有重复 R-94；`test/server` 11 个失败需 triage 而非只声明「属基线」；B-06 的「已修复」结论按 M9-26 更正；新增 R-106…（本任务书新增风险）。

---

## 13. 决策点（需用户确认；未确认前按「建议」执行并记录）

| 编号 | 决策 | 建议 | 理由 |
|---|---|---|---|
| D-M9-01 | 是否先做可靠性收口再启动多 Agent 工作台 | **先收口**：M9-0…M9-E 为合入前置，M9-F 起为产品建设 | 在有重复提交/错模型执行/停止确认不可靠的状态机上叠加工作台会放大风险 |
| D-M9-02 | 多 Agent 工作台形态 | 轻量入口（Dock）+ 完整任务详情工作区（Agent / DAG / Timeline / Delivery 四视图 + Inspector） | GPT 评审 §7；不塞进 Dock，不另建聊天产品 |
| D-M9-03 | 模型切换方案 | 优先修复 DSH 侧模型目录并走 owner runtime 的 `select-model`；保留 per-route runtime 作为多 provider 并行手段 | 共享 runtime 下当前方案必然失败 |
| D-M9-04 | 图片处理 | 先在插件侧内联；短期无法内联则降级为 text-only 并显式提示 | 静默丢弃不可接受 |
| D-M9-05 | 删除会话时停止未确认 | 拒绝删除并提示（pending-delete 可选） | 避免在飞 turn 写已删除日志 |
| D-M9-06 | 与 `origin/dev` 的集成范围 | 合入前完成 132 个提交、120 个 UI 文件的差异梳理与集成验证，补 `UI_PARITY.md` | 生产任务书要求 UI 不降级 |
| D-M9-07 | R-94 长历史方向 | 立项研究（归档/冷热分层/快照增量/按需物化），本轮只登记 | 8h soak 峰值 1.63 GB、10 万 turn resume 1.92s |

---

## 14. 测试与证据要求

- 每条修复先写复现测试确认红，再修，再跑相邻套件；**不删测试、不降低断言**。
- 真实 DSH 环境命令（`packages/opencode`）：
  `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000`
  记录 pass/fail/skip、命令、退出码与 SHA；缺 DSH 时标 BLOCKED，不得把 skip 当通过。
- 必须新增或翻转的用例：submit/stop 四时序（M9-01）、取消时队列非空（M9-02）、读路径不改路由（M9-03）、dispose/未确认停止/幂等重试/已取消计划（M9-04、M9-18…M9-21）、accepted 崩溃后计划推进（M9-05）、连续 unknown 对账（M9-06）、暂停后再次自动续跑（M9-07）、agentAvailable 误判（M9-09）、共享 runtime 切模型（M9-11）、图片 prompt（M9-12）、删除时有在飞 turn（M9-13）、模型侧 cancel（M9-14）、子会话 preset 权限（M9-15）、畸形请求（M9-16）、家族 Plan 未加载（M9-24）、>1600 Plan（M9-25）。
- 现有盲区（需补）：`m8-dispatch-crash` 只断言状态收敛不断言计划推进；UI 套件 stub 传输层，无法发现后端契约不匹配；`agent-task.test.ts` 的 fake `sse.get` 同步抛错，掩盖真实客户端的退避路径。
- `test/server` 的 11 个失败必须 triage 并给出结论（修复或明确登记），不得长期以「属 HEAD 基线」带过。
- 打包与平台：最新 HEAD 的 `.app` 启动冒烟、DMG、8h soak、签名公证按既有范围执行；未执行项明确标注。

---

## 15. 明确不做 / 延期

- 不合入 `dev`、不推送、不灰度、不签名发布（需用户显式授权）。
- R-92 / R-93 性能预算按既有决策不优化；R-94 只登记与研究。
- DSH 实验性能力（插件市场、浏览器 sidebar、worktree、LiveShare、统计页等）不在本轮范围；是否补齐由产品另行决策。
- 不删除 OctoAgent 自有产品面（Make / Insight / Studio / Pattern、模板、资产、Skills、分享导入、Schedule、Ask User 等）去对齐 DSH 原生 UI。

---

## 16. 完成定义（DoD）

- [ ] M9-0 四条 P0 全部先红后绿并单独签收：同一 action 不重复提交；停止未确认不返回成功；读路径不改路由；危险状态有唯一正确入口。
- [ ] M9-A…M9-E 全部条目有代码修复或可复查反证，并附回归测试。
- [ ] 真实 DSH 环境跑完整 runtime 套件与故障注入，记录 pass/fail/skip、命令、退出码与 SHA；CI 缺 DSH 时 fail 而非 skip。
- [ ] `packages/app` 任务中心、desktop、opencode 的 typecheck 与测试结果可复现；`test/server` 失败有 triage 结论。
- [ ] M9-F…M9-I 的产品项按实际执行态呈现，数据来自真实运行时；未知值不伪造。
- [ ] `PROGRESS.md` / `TEST_MATRIX.md` / `TEST_REPORT.md` / `RISK_REGISTER.md` / `RELEASE_CHECKLIST.md` / `FINAL_ACCEPTANCE.md` 与代码一致；`UI_PARITY.md` 补齐或明确标为 BLOCKED。
- [ ] §13 的决策点已获答复；实现中若出现新决策点，先提出再继续，不静默改口径。
- [ ] 未满足以上任一项时不得宣称 DONE。

---

## 17. 给开发 Agent 的执行提示词

> 以 `exp/harness-base-switch` 当前 HEAD 为基线，按本任务书推进 M9。**先做 M9-0…M9-E（可靠性与安全收口），再进入 M9-F 之后的产品建设**；不得以产品进度替代可靠性收口。每条先以当前 HEAD 复核行号与结论，写复现测试确认红，再修，再跑相邻套件；不删测试、不降低断言、不把 skip 当通过。§0 的差异表是复核结论，与 GPT 评审不一致处以本表为准。§13 的决策点若未获答复，按「建议」执行并记录；实现中发现结论不可行时提出新决策点并停下相关项。严格遵守不合入、不推送、不灰度、不签名的既有决策。最终输出逐项完成情况、实际测试命令与结果、最新 SHA、遗留风险与下一步建议；未满足 DoD 不得宣称 DONE。

---

## 18. 索引

- M8 任务书：`docs/goal/OctoAgent_DSH_M8代码评审与优化任务书_20261217.md`
- 生产交付任务书：`docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md`
- 账本：`docs/goal/deepseek-harness-migration/{PROGRESS,TEST_MATRIX,TEST_REPORT,RISK_REGISTER,RELEASE_CHECKLIST,FINAL_ACCEPTANCE,DEV_SYNC_MATRIX,TRIAL_MERGE_CONFLICTS}.md`
- 关键源码：`packages/opencode/src/runtime/{service,session-view,dispatch,task-plan,adapter,model-bridge,tool-bridge,mcp-bridge,approval,session-resolve,session-map,capability,control,process,event-bridge,event-log}.ts`、`packages/opencode/src/server/routes/instance/{agent-tasks,runtime-session-policy}.ts` 及 `httpapi/{groups,handlers}/agent-tasks.ts`、`packages/octo-runtime/index.js`、`packages/octo-model-bridge/index.js`、`packages/octo-task-bridge/index.js`、`packages/app/octoapp/components/agent-task-center/*`、`packages/app/octoapp/context/agent-task.ts`、`packages/desktop/src/main/ipc.ts`、`packages/desktop/scripts/predev.ts`
- 锁定 DSH：`.tmp/dsh/node_modules/@deepseek-ai`（`@deepseek-ai/dsh@0.2.2-rc.5`）；本机安装的 DSH 为 `0.3.0-rc.2`，仅用于 UI 能力对照，不作为契约依据。

---

## 19. 执行记录（2026-12-17）

基线：`699920cad`（M8）。本轮改动在工作区，**未推送、未合入**。执行顺序按 §1 的阶段表；每条先写复现测试确认红，再修复。

### M9-0（P0）— 已完成

| 条目 | 结果 | 修复要点 |
|---|---|---|
| M9-01 submit/stop 协调 | 已修复 | 新增 `src/runtime/submit-gate.ts`（per-session gate：`enter` / `leave` / `beginStop` / `endStop` / `drain`）；`continueRecoveredPlan` 在最后一次 phase 复查**之前**进入 gate，停止中的会话在 claim 之前就被拒绝；`submitRuntimePromptAsync` / `promptRuntimeSession` 进入 gate，被拒时抛 `session/stopping`；`abortAndConfirmSession` 在整个确认窗口关闭 gate，并等待已准入的 submit 结算后再 abort |
| M9-02 停止确认 | 已修复 | `ControlPlane.updateQueue` + control-plane `POST /session/update-queue`；停止前清空排队 inbox；abort 前记录 `state.cursor` 水位，确认 idle 后用 `turnStartedSince` 检查「abort 之后是否又起了 turn」；re-abort 改为按轮分配 deadline（原来单次探测耗尽预算，循环不可达） |
| M9-03 路由持久化 | 已修复 | `bindRuntimeSession` 不再写路由；只有 `runtimeForPrompt` 记录**实际运行**的路由；`runtimeForSession` 不再绑定、不再写路由，优先按持久化路由重建 runtime；自动续跑与产品 `continue` 在路由缺失时 `markBlocked`（continue 返回 `ok:false, reason:"route-unknown"`）；记录路由与内存 owner 不一致时不得用该 owner 续跑 |
| M9-04 UI 危险入口 | 已修复 | `awaiting_disposition` 不再走 force，新增三种处置入口；过渡相位可重试同一操作；幂等键按操作意图固定；已取消计划不再显示继续/取消 |

红→绿核验：临时关闭 inbox 清空 → 「已确认的停止移除排队工作」失败（停止无法确认）；临时恢复「读路径写路由」→ 「读路径不记录路由」失败。

### M9-A 恢复与状态机 — 已完成

| 条目 | 结果 | 修复要点 |
|---|---|---|
| M9-05 accepted 恢复 | 已修复 | `Dispatch.recoverAccepted`（无 owner 的恢复路径）+ `recoverAcceptedGeneration`：按回执在事件日志（`agent/inbox/spliced` / `user/message`）与队列中核实，确认后补 `commitAutoContinue` 并 settle；日志读完整且查无此 prompt 时开启新代次；读不完整则保留记录等下次 sweep |
| M9-06 unknown 对账 | 已修复 | `Dispatch.begin` 返回 `reconciled`；对账不再被 in-flight marker 挡住（跳过 `beginAutoContinue` 直接走幂等 submit）；未真正对账的 sweep 用 `refundReconciliation` 归还额度；升级只看 reconciliation 次数；legacy `submitted` 与 `unknown` 同等处理 |
| M9-07 代次 | 已修复 | `requeuedPayload`：interrupt / resume / 失败修复重排在同一事务内 bump `recoveryEpoch` 并清 marker；`interrupt` 改为在 `clearWaiting` 之后重读 plan（原来会把刚清掉的等待写回去） |
| M9-08 已取消 | 已修复 | `resume` 拒绝 `cancelled`；`cancel` 清除 `paused`；`status` 对已取消计划返回 `acceptance: "cancelled"` |
| M9-09 agentAvailable | 已修复 | 回执对账改用 `state().running` / 队列长度（`agentAvailable` 只表示会话拥有活 Agent） |
| M9-10 busy 泄漏 | 已修复 | `submitRuntimePromptAsync` 收到 `reused` 回执时释放 busy marker |

### M9-B 模型与多模态 — 已完成

- M9-11：显式 provider 分支也拉取宿主 catalog（DSH 模型目录不再为空）；`runtimeForPrompt` 在有 owner 时改用 owner runtime 的 `session/select-model`，不再为切换模型启动第二个 runtime（共享 runtime 下 resume 会撞 write handle）。
- M9-12：插件侧解析 DSH `ImageAttachmentRef` 并内联为 data URL；无法解析或已 offload 的图片变成显式文本占位；无 attachment store 时把模态降级为 text-only。

### M9-C 安全、权限与删除 — 已完成

- M9-13：`abortAndConfirmSessionDetailed` 三态（`stopped` / `unconfirmed` / `no-runtime`）；删除在 `unconfirmed` 时拒绝（两个后端 409，Effect 端点补 `Conflict` 错误，SDK 已重新生成）；删除时清理 `RuntimeInstances` 绑定、`RuntimeTurns`、`activeClaims` 与 service 的 session owner。
- M9-14：模型侧 cancel（`octo_plan_cancel` 与 task bridge 路由）改为 `beginCancel`，不再直接终结。
- M9-15：`runtime_session_map` 新增 `agent_preset`（迁移 `20261217170000_runtime_session_map_agent_preset`）；`ensureSessionMapping` 记录 preset；审批与工具桥按真实 preset 取规则、未知 preset 拒绝；`src/agent/agent.ts` 补上配置 agent 的 `mcp` 字段；`GET /runtime/mcp/list?sessionId=` 按会话 agent 过滤（生产未生效，见 R-106）。
- M9-16：control-plane server 解析失败返回 400（鉴权之前），`listen` 挂 `error`。
- M9-17：两个后端统一用 `planIsManagedFrom`（realpath 比较 + 未知归属 fail-closed；无会话的 plan 仍由产品 API 管理）。

### M9-D / M9-E — 已完成

- M9-18…M9-25（`packages/app`）：dispose 入口与二次确认、过渡相位重试、幂等键固定、签收表单按 plan 重置且要求 detail、已取消计划不再可继续、SSE 退避与动作超时、错误按 plan 隔离、选择 pin、`waiting` / `autoContinue: pending` 展示、receipt 主题变量、家族查询不再二次过滤、分页截断显式提示与继续加载。
- M9-26：账本更正（锁定 DSH 的 `SessionListValue` 无 cursor，`listAllSessions` 的 cursor 分支在生产是死代码）。
- M9-27…M9-29（`packages/desktop`）：`list-directory` 白名单 + realpath + 深度/条数/大小上限 + 结构化截断信号；predev 图标缓存按渠道 manifest 判旧；Vditor in-flight promise 去重 + `optimizeDeps` specifier 修正。

### M9-J — 已完成

工具桥取消信号改 `res.on("close")`；`/session/attachments` 分页；DSH stderr 有界缓冲且不保留握手行、token 脱敏；`sessionLocks` 用完即删；`octo-task-bridge` 标注废弃（staging 清单待移除，R-109）；`session/queue-item-not-found` 映射 404；账本同步（`PROGRESS.md` / `TEST_MATRIX.md` §29 / `RISK_REGISTER.md` R-106…R-110）。

### 未完成

- **M9-F…M9-I**（Agent Instance 数据模型、Agent/DAG/Timeline/Delivery 四视图、Inspector、交付与验收中心、Token/Cost 统计、全局任务中心）**未开始**：属产品建设，需先确认 D-M9-02（工作台形态）。
- 打包与平台：DMG、GUI 启动冒烟、8h soak、签名公证、Windows/x64、真实用户 DB 迁移演练均未执行。
- 与 `origin/dev` 的集成（落后 132 个提交、120 个 UI 文件）与 `UI_PARITY.md` 仍未完成。
