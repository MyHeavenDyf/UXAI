# 事件映射表

**版本：** 0.2　**最后更新：** 2026-12-12　**责任阶段：** 阶段 2（契约）、阶段 8（接入）

产品层契约必须保持不变，因此本表是底座切换中最关键的兼容契约。**任何映射变更都必须递增版本并补充契约测试。**

## 1. 三层事件

```text
产品层 SSE 事件（生成 SDK 的 Event union，74 个成员，渲染层 reducer 依赖）
        ↕
Runtime 事件（Adapter 统一事件模型）
        ↕
DSH Session 事件（SessionEventMap + 插件扩展；唯一真相源）
```

## 2. DSH 侧事件清单（实测 + 源码）

**S1/S3 实测（一次完整 turn 的 18 条，seq 0…17）**

`permission/preset` → `sandbox/mode` → `approval/policy` → `agent/inbox/spliced` → `turn/start` → `agent/inbox/spliced` → `step/start` → `system/message` → `user/message`×4（`user` / `runtime-context` / 技能目录 / `time-context`）→ `request/header` → `request/context` → `session/title` → `assistant/attempt`（或 `assistant/message`）→ `step/end` → `turn/end`；工具路径另有 `tool/call` → `tool/result`（bash 还带 `job/registered` / `job/settled`）；resume/seed 边界有 `session/end-seed`。

**源码确认的其他类型**（`docs/subsystems/session.md`、`compaction.md`、`packages/core/session/src/types.ts`）

`developer/message`、`compaction/{start,summary,end,prune,summary-error}`、`image/offload`、`hook/invoked`、`hook/result`、`llm/retry`。

**关键事实**

1. 事件带单调 `seq`；线协议通知信封为 `{ sessionId, event }`，事件为 `{ type, seq, time, data }`；**无 offset**（重放走持久化 `read(offset, length)`）。
2. **`assistant/attempt` 内嵌完整原始 stream**（`AssistantStreamRecord[]`，含 `text-chunks` / `reasoning-chunks` / `tool-call-chunks` 压缩记录与原始 `chunk`），**在 attempt 结算后一次性提交**。
3. **实时增量只有进程内事件**：`agent/assistant-stream`（`packages/core/agent/src/runtime-types.ts:391-400`，emit 模式、agent 作用域、payload `{ agent, frame: AssistantStreamFrame }`）——「Chunk frames are transient; the loop appends one final `assistant/message` or `assistant/attempt` with the same stream before a committed end frame」。
   → **SDK 线协议没有 token 级流式**；要保留产品层的实时 delta，`octo-runtime` 插件必须订阅 `agent/assistant-stream` 并通过控制面转发（D-025）。
4. 失败不一定表现为 RPC 错误：`sdk` 路径下失败写入 `assistant/attempt` 的 finish reason（如 `MISSING_CREDENTIAL`），`session/wait` 仍 resolve。

## 3. 映射表（第一版，阶段 2/8 逐条验证）

| 产品层事件 | Runtime 事件 | DSH 来源 | 备注 |
|---|---|---|---|
| `message.updated` | `message.committed` | `user/message` / `assistant/message` / `tool/result` | 提交后一次性发出 |
| `message.removed` | — | 无等价 | 由产品层自身（删除/回滚）产生 |
| `message.part.updated` | `part.committed` | `assistant/message.data.message.content[]` | 逐 block |
| `message.part.delta` | `part.delta` | **`agent/assistant-stream`（进程内）**；持久侧可由 `assistant/attempt.stream` 回放 | **必须由插件转发，否则退化为已提交块** |
| `message.part.removed` | — | 无等价 | 产品层自身 |
| `session.status` | `session.status` | 线协议 `session.status` 通知（`running` / `idle`） | 已验证 |
| `session.idle` | `session.idle` | `session.status = idle` | |
| `session.created` / `updated` / `deleted` | `session.lifecycle` | 会话创建/更新由控制面与持久化 `stat`/`list` 派生；**删除无 DSH 能力** | 删除需自建 |
| `session.error` | `turn.failed` | `assistant/attempt` finish `reason.kind=error` + `failure.code` | **必须解析事件** |
| `session.next.prompted` | `turn.start` | `turn/start` + `agent/inbox/spliced` | |
| `session.next.step.started` / `ended` / `failed` | `step.*` | `step/start` / `step/end` | |
| `session.next.text.started` / `delta` / `ended` | `text.*` | `agent/assistant-stream`（实时）+ `assistant/message`（提交） | |
| `session.next.reasoning.*` | `reasoning.*` | 同上（`reasoning-delta` / `reasoning` block） | |
| `session.next.tool.input.*` | `tool.input.*` | `agent/assistant-stream` 的 `tool-call-delta` | |
| `session.next.tool.called` | `tool.called` | `tool/call` | 已验证（S3） |
| `session.next.tool.success` / `failed` | `tool.result` | `tool/result`（`isError`） | 已验证 |
| `session.next.tool.progress` | `tool.progress` | `job/registered` / `job/settled`（bash 等） | 需逐工具确认 |
| `session.next.shell.started` / `ended` | `shell.*` | 工具事件 + job 事件 | 需确认 |
| `session.next.retried` | `llm.retry` | `llm/retry`（durable，等待前写入日志） | |
| `session.next.compaction.*` | `compaction.*` | `compaction/{start,summary,end,prune}` + `surfaceOp: replace` 的 `user/message` | 阶段 5 |
| `session.next.model.switched` / `agent.switched` | `model.switched` | 控制面 `selectModel` 结果 + `request/header.config` 变化 | |
| `session.next.synthetic` | `synthetic.message` | `user/message` 且 `source.kind != user`（`runtime-context` / `time-context` / 技能目录 / `agent.inject()`） | **重要**：DSH 把注入上下文作为 `user/message` 事件 |
| `permission.asked` / `replied` | `approval.*` | 线协议 `approval/request`（server→client）+ `approval/policy` 持久事件 | 审批通道未运行时验证（R-40） |
| `question.asked` / `replied` / `rejected` | `question.*` | `user-question/ask` / `user-question.cancelled` | |
| `todo.updated` | `todo.*` | `tool/todo` 相关工具结果（需确认） | |
| `session.diff` | `diff.*` | 工具/文件事件派生（需确认） | |
| `file.edited` / `file.watcher.updated` / `lsp.*` / `pty.*` / `mcp.*` / `project.*` / `vcs.*` / `workspace.*` / `worktree.*` / `installation.*` / `server.*` / `global.*` / `tui.*` / `skill.used` / `command.executed` | — | **与 runtime 无关的产品层事件** | 保持原实现，不经过 DSH |

## 4. 渲染层硬编码依赖（不得破坏）

- part 分类：`step-start`、`step-finish`、`patch`、`tool`、`reasoning`、`file`（`packages/app/octoapp/pages/studio/studio-shared.ts`、`turns.ts` 等）。
- 事件扇出由生成的 `Event` union 驱动（`context/global-sdk.tsx`、`global-sync/event-reducer.ts`、`sync.tsx`）。
- 渲染层有 110 处 `@opencode-ai/sdk/v2/client` + 32 处 `/v2` 导入。

## 5. 顺序、合并与重连规则（初版）

- **顺序**：以 DSH `seq` 为唯一顺序；Adapter 不得重排。
- **实时与提交的合并**：实时 `agent/assistant-stream` 帧只用于 UI 增量；`assistant/message` / `assistant/attempt` 提交时必须**以提交内容覆盖**增量累积（避免漂移）。
- **重连**：Adapter 记录 `lastSeq`；重连后 `replay(sessionId, lastSeq + 1)` 补齐，再接回实时流；补齐期间到达的实时帧按 `seq` 去重。
- **缺帧**：实时流中断（例如 runtime 重启）时，用持久化 `read(offset)` 回放 `assistant/attempt.stream` 重建 delta。
- **心跳**：产品层现有心跳保持不变。

## 6. 兼容策略

- 旧客户端读新事件：产品层事件名与 payload 不变，Adapter 只做合成，不新增必填字段。
- 新客户端读旧会话：历史会话由阶段 4 迁移为 DSH 事件日志；迁移前仍走 v1 `MessageV2` 读路径（`message.updated` / `message.part.updated` 由 v1 行派生）。
- 缺失事件（DSH 无等价）：保留产品层事件由 Adapter 合成，或明确标记不支持——**逐条在阶段 8 决策并记录**（不再留「需人工决策」）。

## 7. 待补充

- [ ] 逐条验证 §3 中标注「需确认」的映射（工具进度、shell、todo、diff）
- [ ] `agent/assistant-stream` → 产品层 delta 的精确字段映射（含 `messageId`、`partID` 生成规则）
- [ ] 契约测试（映射双向一致性 + 重连补齐）
- [ ] 事件 schema 版本化策略（`CONTRACTS/event-schema.md`）
