# M11-C-2 / M10-F-2 Inspector（WIP，后端 trace 首片）

- 日期：2026-12-21（第二百六十二批起；第二百八十批更新）
- 状态：**WIP** — 后端 cursor-paged trace、结构化 Diligence、Inspector UI、计划步骤证据、DSH attempt、模型请求序列与 AT-09 核心路径已验证；产品计划逐次 attempt 历史与完整四视图仍未完成。
- 代码：`fd2bf5ff1`（trace 端点首片）、`c6d4d62fe`（结构化 turn/step/tool view）、`bdb9a0508`（Inspector UI 首片）、`bcb1da4f6`（Inspector 目标/任务/等待原因）、`b2e385cef`（计划步骤 attempts/checkpoints/evidence）、`f1efc500f`（DSH 每次 attempt）、`b88f99fc7`（DAG Inspect 联动）、`d1f1dddaa`（模型请求序列/切换标记）、`52e2a557d`（计划/步骤恢复与状态证据）、`0f12270d5`（计划尝试历史）、`9165e7472`（尝试证据）、`b26ffc6ad`（尝试 checkpoint 关联）；`packages/opencode/src/runtime/event-log.ts`、`src/runtime/session-view.ts`、`src/server/routes/instance/runtime.ts`、`src/server/routes/instance/httpapi/{groups,handlers}/runtime.ts`、`test/runtime/m10-experimental-runtime-gate.test.ts`
- 范围：M11-C-2 后端查询；不改受保护 app 文件，不启动前端工作台。

## 已完成（首片）

- 新增 `GET /experimental/runtime/session/:sessionID/trace?fromSeq=<n>&limit=<n>`，Hono 与 Effect HttpApi 两栈同构。
- 通过 `mappingFor` 同时接受产品 session ID 或 DSH session ID；未映射 404、runtime 关闭 503、composition 未挂载 501。
- 返回真实 DSH 事件页：`events`、`eventState`、`nextFromSeq`、`hasMore`；同一页附带后端构建的 `messages`（`buildMessageViews`，含 user/assistant/tool call 结果），Inspector 不需要自行拼接日志。
- `readSessionEvents` 的返回类型补充 `eventState`（既有调用方仍只读 `events`）；未 materialized 的会话保持空页语义。
- 游标分页：`nextFromSeq` 取页尾 `seq + 1`，`hasMore` 由页长度与 limit 判定；客户端不需要理解事件序号格式。
- DSH 每次 attempt：`TraceStep.attempts` 从每个真实 `assistant/message` 记录 `{ seq, usage }`；Inspector 在 step 下逐个展示 attempt seq 与 usage；未知事件不生成 attempt。
- Inspector 计划段：`RuntimeComposition.agentTasks` 读取 `/agent-tasks`；按 `workerSessionID`/`runtimeInstanceID` 匹配实例的计划步骤，展示计划/步骤、`attempts/maxAttempts`、lastError、verification、evidence/evidenceId 与 checkpoints 列表；无匹配步骤保持显式空态。
- Inspector UI 首片：titlebar Agent 拓扑的节点在真实 `traceFor` 可用时显示「查看」；`AgentInspector` 展示实例身份/状态、provider/model、当前目标、当前任务、当前步骤、等待原因、turn/step、tool call（参数/输出/错误）与后端 `messages`；加载/错误/空态不伪造 trace；`RuntimeComposition.trace` 直连真实 trace 端点；i18n 文案在 text/en/zh。
- 模型请求追溯（C-6 H-1 首片）：Inspector 读取真实 `request/header` 事件，按 seq 列出 provider/model；相邻请求 provider/model 变化标记为「切换」；缺失 provider/model 显示未知，不合成请求。
- 计划/步骤恢复证据：Inspector 显示计划的 phase/recoveryEpoch/autoContinue/waiting/blocked 与步骤真实 state/resumeBlocked/effectOutcome（`52e2a557d`）。
- DAG 步骤 Inspect 现在选中真实 Agent 并切到 Inspector tab（`b88f99fc7`）；真实 DSH GUI 走查见 `m11/M11-C-7_acceptance.md` 与 `m11/evidence/m11-c7-gui/`。
- 结构化 `trace`：`buildTraceView` 从真实 `turn/start`、`step/start`、`assistant/message`、`tool/call`、`tool/result` 事件构建 `trace.turns`（含 steps、assistantSeqs、toolCallIds）与 `trace.toolCalls`（call/result seq、name、arguments、output、isError）；结果早于调用（窗口截断）时保留空 name/无 callSeq，不伪造调用头；未知事件不标为 Attempt。

## 验证

- `bun typecheck`（opencode）：exit 0。
- 新增真实 DSH 集成测试（同一测试文件）：
  - DSH 0.3：`M11-C-2: both HTTP stacks expose a cursor-paged real DSH event trace` — **1 pass / 0 fail / 22 expect**。
  - DSH 0.2.2：同测试 — **1 pass / 0 fail / 22 expect**。
  - 两栈首片响应完全一致；第二页从 `nextFromSeq` 继续且首事件 `seq >= nextFromSeq`。
- 完整 `m10-experimental-runtime-gate.test.ts`（DSH 0.3）：**14 pass / 0 fail**；runtime 关闭时 `trace` 也返回 503。
- 完整 runtime 全量（DSH 0.3，代码 `fd2bf5ff1`）：**743 pass / 9 skip / 0 fail**（752 tests / 101 files，736.21s）。
- 完整 runtime 全量（DSH 0.2.2，代码 `fd2bf5ff1`）：首轮与 0.3 并行运行时 **742 pass / 9 skip / 1 fail**（`migrate-restart` 的 control 用例报 URL/port；单测复跑 **1 pass / 0 fail**，判断为并行资源竞争）；单独重跑 **743 pass / 9 skip / 0 fail**（752 tests / 101 files，521.28s）。
- `m10-c4-s1-read-bridge.test.ts`：**26 pass / 0 fail**。
- 结构化视图追加后：`trace-view.test.ts` **3 pass / 0 fail**；真实 DSH trace 测试 **1 pass / 0 fail / 31 expect**（0.3 与 0.2.2 各一次）；完整 gate **14 pass / 0 fail**、S1 **26 pass / 0 fail**、opencode typecheck **exit 0**。结构化视图尚未重跑 runtime 全量。
- Inspector UI 追加后：app typecheck **exit 0**；`agent-instances-entry.test.tsx` + `agent-inspector.test.tsx` **6 pass / 0 fail / 43 expect**；`agent-topology.test.tsx` **12 pass / 0 fail**；`task-center-a11y-i18n.m10.test.tsx` **11 pass / 0 fail / 727 expect**；app 全量 **2105 pass / 278 fail / 3 errors**（2383 tests / 227 files，9860 expect；已知 278 fail/3 errors 不变，新增 3 条测试通过；主工作树含外部并发 app 改动）。

## GUI 失败路径

- 真实 DSH 计划 `task_mxw9ndj6_85530a28`：DAG Inspect research 后 Inspector 显示 Research failed 1/1、State failed、Last error blocked fixture failure、计划 phase running、autoContinue submitted，并显示真实 model requests 与 turns/tools；见 `evidence/m11-c7-gui/walkthrough.txt` §10。

## 尚未完成

- Inspector 已实现 titlebar 入口、身份/状态/模型、目标/任务/步骤/等待原因、对话、turn/step、tool call、错误/加载/空态、计划步骤 attempts/checkpoints/evidence、DSH 每次 assistant attempt（seq+usage）、模型请求序列/切换标记与计划 attemptHistory（fence/outcome/error）；AT-09 核心路径已验证，完整四视图布局仍缺。
- 后端目前提供真实事件页 + message 视图 + Turn/Step/Tool Call 结构化视图；Attempt 分组、Checkpoint/Evidence 的稳定引用尚未实现（不把 assistant/message 伪造为 Attempt）。
- M11-C-3 时间线已有 DSH 事件筛选/cursor；C-4 仍是 titlebar 五 tab，不是完整四视图；C-5/C-6 已有首片；C-7 已有真实 DSH GUI 部分走查；AT-09 核心路径已验证，AT-10/AT-11 仍未完成。
- AT-09 核心路径已验证；第三百三十五批 GUI 确认计划尝试历史显示（`#1 · Succeeded`）；M11-C-2 仍 WIP（完整四视图）。

## 下一步

1. 补完整四视图布局与产品计划逐次 attempt 历史；
2. 补齐 Attempt 分组与 Checkpoint/Evidence 查询（Turn/Step/Tool Call 已有）；
3. 按 M11-C-3 接入时间线游标/重连，随后进入四视图与验收。
