# M11-C-2 / M10-F-2 Inspector（WIP，后端 trace 首片）

- 日期：2026-12-21（第二百六十二批）
- 状态：**WIP** — 后端 cursor-paged 真实 DSH 事件查询首片已落地；Inspector UI、Turn/Tool Call/Attempt 结构化视图与 AT-09 尚未完成。
- 代码：`fd2bf5ff1`（trace 端点首片）、`c6d4d62fe`（结构化 turn/step/tool view）；`packages/opencode/src/runtime/event-log.ts`、`src/runtime/session-view.ts`、`src/server/routes/instance/runtime.ts`、`src/server/routes/instance/httpapi/{groups,handlers}/runtime.ts`、`test/runtime/m10-experimental-runtime-gate.test.ts`
- 范围：M11-C-2 后端查询；不改受保护 app 文件，不启动前端工作台。

## 已完成（首片）

- 新增 `GET /experimental/runtime/session/:sessionID/trace?fromSeq=<n>&limit=<n>`，Hono 与 Effect HttpApi 两栈同构。
- 通过 `mappingFor` 同时接受产品 session ID 或 DSH session ID；未映射 404、runtime 关闭 503、composition 未挂载 501。
- 返回真实 DSH 事件页：`events`、`eventState`、`nextFromSeq`、`hasMore`；同一页附带后端构建的 `messages`（`buildMessageViews`，含 user/assistant/tool call 结果），Inspector 不需要自行拼接日志。
- `readSessionEvents` 的返回类型补充 `eventState`（既有调用方仍只读 `events`）；未 materialized 的会话保持空页语义。
- 游标分页：`nextFromSeq` 取页尾 `seq + 1`，`hasMore` 由页长度与 limit 判定；客户端不需要理解事件序号格式。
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
- 结构化视图追加后：`trace-view.test.ts` **3 pass / 0 fail**；真实 DSH trace 测试 **1 pass / 0 fail / 30 expect**（0.3 与 0.2.2 各一次）；完整 gate **14 pass / 0 fail**、S1 **26 pass / 0 fail**、opencode typecheck **exit 0**。结构化视图尚未重跑 runtime 全量。

## 尚未完成

- Inspector UI（身份/模型、当前目标、执行状态、等待原因、对话、工具调用、错误、Checkpoint、Evidence、每次 Attempt）尚未实现。
- 后端目前提供真实事件页 + message 视图 + Turn/Step/Tool Call 结构化视图；Attempt 分组、Checkpoint/Evidence 的稳定引用尚未实现（不把 assistant/message 伪造为 Attempt）。
- M11-C-3 时间线的筛选/断线重连、M11-C-4 四视图布局、M11-C-5 交付验收、M11-C-6 用量/全局任务中心、M11-C-7 AT-07/09/10/11 验收均未开始。
- AT-09 未执行；M11-C-2 不得宣称 DONE。

## 下一步

1. 基于 trace 页与 `messages` 实现 Inspector 的只读详情视图（优先真实 DSH 会话）；
2. 补齐 Attempt 分组与 Checkpoint/Evidence 查询（Turn/Step/Tool Call 已有）；
3. 按 M11-C-3 接入时间线游标/重连，随后进入四视图与验收。
