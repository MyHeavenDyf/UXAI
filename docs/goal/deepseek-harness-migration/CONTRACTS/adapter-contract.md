# Runtime Adapter 契约

**版本：** 0.2　**最后更新：** 2026-12-12　**责任阶段：** 阶段 2（契约）、阶段 3–8（实现）

> 本版依据阶段 1 的**实跑证据**（`SPIKES.md` S1/S2/S3/S6、`INTEGRATION_ADR.md` 能力矩阵）重写；每条能力都标注「已验证 / 源码确认 / 待实现」。

## 1. 边界规则（不变）

- 所有业务模块只能通过 Runtime Adapter 使用 Agent 能力；**禁止直接 import DSH 包**。
- 渲染层禁止依赖 DSH `SessionEvent` 或 Cordis 类型。
- Adapter 位于产品层契约（HTTP + SSE + 生成 SDK）之后，路由形状、事件名与 payload 保持不变（D-004）。
- 事件事实来源唯一：DSH Session Event Log；in-tree v1 `MessageV2` 为过渡期只读历史来源，in-tree v2 事件模型已废弃（D-006）。

## 2. 进程与传输（D-007 / D-011 / D-025）

| 项 | 决定 | 依据 |
|---|---|---|
| 进程 | **独立 Node 24 子进程**（不是 Electron `utilityProcess`） | Electron 42 不在 DSH 原生插件指纹白名单（S5、R-37） |
| profile | `octo` = `sdk` 模板 + `insert` `session-controller` / `workspace-controller` + 自建 `octo-runtime` 插件 | D-007；S1-B 实测可启动且 SDK 协议回归通过 |
| 数据面 | **自实现原始 JSON-RPC stdio 客户端**（`src/runtime/transport.ts`，8 方法 + 通知；不引入 DSH 依赖） | D-026 |
| 控制面 | `octo-runtime` 自建 **loopback HTTP + bearer token**（每次启动生成），进程内直连 `ctx.sessionController` / `ctx.sessions` / `ctx.sessionPersistence`；握手经 stderr 单行 JSON | D-025/D-026；S1-B 反射确认服务齐全 |
| 隔离 | 独立 `dshHome`；`env` **整体替换父环境**；`DSH_TELEMETRY_DISABLED=1`（非空即关闭外发） | S1 探针；R-12 |
| 版本 | client 与 `@deepseek-ai/dsh` **版本字符串必须相等**；`serverInfo.version` 恒为 `0.0.1`，**不可用于协商** | `launch.ts:57-68`；S1-A/S1-C；R-39 |
| stdout | DSH 进程 stdout 专用于协议帧；插件与日志一律 stderr | `sdk` profile 约束；R-31 |
| 依赖 | profile 的 `node_modules` 随包预装（构建期 `corepack pnpm@11.28.5`） | S5；R-22 |
| Node 预检 | 启动前 `assertNodeRuntime`：拒绝 Bun node shim 与 < 24.9.0 | D-026；实测 `bunx --bun` 的 node shim 会导致 `Unsupported/no-context` |

## 3. 接口（按已验证能力修订）

```typescript
interface AgentRuntime {
  // 生命周期
  initialize(): Promise<void>            // SDK initialize（等待 loader settle）
  dispose(): Promise<void>               // 协议 shutdown → stdin-EOF → SIGTERM → SIGKILL
  health(): Promise<RuntimeHealth>       // 含 DSH 版本（`dsh --version`）与控制面可达性

  // 会话
  createSession(options): Promise<Session>     // SDK：未知 sessionId 在 prompt/query 时惰性创建
  resumeSession(sessionId): Promise<Session>   // SDK session/resume（不重放旧更新）
  forkSession(options): Promise<Session>       // 控制面 sessionController.fork / sessions.fork
  listSessions(options?): Promise<Session[]>   // 控制面 sessionController.list / search
  getSession(sessionId): Promise<SessionSnapshot>
  deleteSession(sessionId): Promise<void>      // ⚠️ DSH 无删除能力，需自建（见 §5）

  // 输入与控制
  submit(sessionId, input): Promise<SubmitReceipt>   // SDK session/prompt → { messageId }
  wait(sessionId): Promise<void>                      // SDK session/wait
  cancel(sessionId): Promise<void>                    // 控制面 sessionController.cancel
  setModel(sessionId, selection): Promise<void>       // 控制面 selectModel / modelCatalog
  setWorkingDirectory(sessionId, path): Promise<string>  // SDK working-directory/set

  // 事件
  subscribe(sessionId, listener, options?: { fromSeq?: number }): Unsubscribe
  replay(sessionId, fromSeq: number, limit?: number): Promise<RuntimeEvent[]>

  // 审批与提问
  onApproval(handler): Unsubscribe     // SDK approval/request（allowed-once | rejected | cancelled）
  onQuestion(handler): Unsubscribe     // SDK user-question/ask

  // 工具与配置
  registerTools(tools): Promise<void>          // ⚠️ 需重启（HMR 关闭）
  reloadConfiguration(patch): Promise<void>    // ⚠️ 需重启
}
```

## 4. 统一要求（已验证语义）

### 4.1 事件游标与重放（已验证）

- 线协议通知**无 offset**；信封 `{ sessionId, event }`，事件 `{ type, seq, time, data }`，**`seq` 单调**（实测 0…17 严格递增）。
- 重放走持久化：`sessionPersistence` 的 handle 支持 `read(offset, length)`（逻辑 seq），撕裂尾永不返回。
- Adapter 必须维护 `lastSeq`，断线后用 `replay(sessionId, lastSeq + 1)` 补齐，再接回实时流。

### 4.2 失败语义（已验证，重要）

- 模型/工具失败**不一定表现为 RPC 错误**：`sdk` 路径下失败只写入 `assistant/attempt` 事件的 finish reason（如 `code: "MISSING_CREDENTIAL"`），`session/wait` 仍 resolve、`session.status` 走 `running → idle`。
- **Adapter 必须解析事件流判定成败**，不能只依赖 RPC 错误。
- JSON-RPC 错误：未知方法 `-32603 unknown DeepSeek Harness SDK runtime method: …`；未知 session `-32603 unknown SDK session: …` / `session "…" not found`；单写者冲突 `-32603 already owned by an active write handle`。

### 4.3 「已确认消息零丢失」的定义

- JSONL provider 的 `append` **写入后立即 fsync**（失败回滚 truncate+fsync）；`flush` 负责 materialize/发布。
- 语义 checkpoint：**模型请求前**、**工具副作用前**、**下一请求边界**（`session-checkpoint-policy`），checkpoint 失败 **fail-closed**（下游不执行）。
- Adapter 的「已确认」= 事件已进入日志（append）；UI 的「已确认」= 已收到对应事件。

### 4.4 取消语义（已验证）

- `sessionController.cancel({ sessionId })` → `{ accepted: true }`；在途模型流被中断，**已提交的部分输出保留**，`turn/end = { kind: "aborted", reason: { kind: "user" } }`，会话回到 `idle`，**保留 inbox**（`keepInbox: true`）→ 可继续对话。
- **冷 session（未 attach）** → `session/not-found (not attached)`；**subagent 子 session** → 被拒，需走 `subagents/interruptByUser`。
- 取消**不是回滚**：工具副作用与已提交输出保留；未完成工具由 repair 标记 `TOOL_OUTCOME_UNKNOWN`，模型侧文案要求「不要盲目重试」。

### 4.5 崩溃与恢复（已验证）

- 崩溃后 `session/resume` 成功且**不重放旧更新**；日志自动补 `step/end` + `turn/end{reason:{kind:"interrupted"}}` + `session/end-seed`。
- 撕裂尾可检测（`tornStart`）并在 resume 时 `truncate` + `fsync` 修复；**随机字节判为 corrupt（不静默吞）**。

### 4.6 单写者

- 同一 session 第二个写者直接被拒；Adapter 必须把 `already owned` 映射为明确的产品错误，并定义 attach/detach 语义（R-41）。

## 5. 降级登记（S1–S6 结论）

| 能力 | 结论 | 降级方案 | 用户可见行为 |
|---|---|---|---|
| 会话级取消 / 中断 | **可用**（控制面） | 冷 session：先 attach 或返回「当前无进行中的任务」；子 session 走 `subagents/interruptByUser` | 取消后保留已输出内容，会话可继续对话 |
| list / fork / search | **可用**（控制面） | — | — |
| session 删除 | **不可用** | 自建（软删除标记或目录移入回收区，必须遵守写锁且可回滚）；优先向上游提 PR | 删除语义由产品定义 |
| 会话内切模型 | **可用**（控制面 `selectModel` / `modelCatalog`） | — | 切换在下一个 model step 生效 |
| 审批持久 + 跨重启恢复 | **策略层可用**（`approval/policy` 持久事件）；**审批通道未运行时验证**（R-40） | 阶段 6 自建「always」持久规则；必须构造必然触发审批的操作验证通道 | 审批结果仅 `allowed-once / rejected / cancelled` |
| 事件重放 | **可用**（seq + 持久化 `read(offset)`） | — | 断线后自动补齐 |
| 动态工具 / 配置免重启 | **不可用**（HMR 关闭） | 需重启；与现状一致 | 提示重启 |
| MCP OAuth | **不可用** | 阶段 6 自建 | 授权流程由产品实现 |
| 标题生成 | `sdk` profile 下为 fallback（首 prompt 截断） | 自建 profile 可启用 `session-title-llm` 或自建标题服务 | 标题来源变化 |
| 图片输入 | `sdk` 路径**可用**（persist-before-event，事件只含 `sha256:` 引用）；能力取决于模型 `inputModalities` | 模型未声明图片时拒绝 | — |
| 用户提问（elicitation） | `sdk` 路径可用（`user-question/ask`）；`acp` 路径不可用 | — | — |

## 6. 错误码表（初版）

| 来源 | 观察到的错误 | Adapter 映射建议 |
|---|---|---|
| 未知方法 | `-32603 unknown DeepSeek Harness SDK runtime method: <m>` | `RuntimeProtocolError`（实现缺陷） |
| 未知 session | `-32603 unknown SDK session: …` / `session "…" not found` | `SessionNotFound`（404） |
| 单写者 | `-32603 already owned by an active write handle` | `SessionBusy`（409）+ 明确提示 |
| 模型失败 | 事件 `assistant/attempt` finish `reason.kind=error` + `failure.code`（如 `MISSING_CREDENTIAL`） | `TurnFailed`，按 `failure.code` 分类 |
| 取消 | `turn/end` `reason.kind=aborted`（`reason.reason.kind=user`） | `TurnCancelled` |
| 冷 session 取消 | `session/not-found (not attached)` | `NoActiveTurn`（409） |
| 传输 | `TransportClosedError`（含退出码与 stderr 尾部） | `RuntimeUnavailable` + 自动重启策略 |

## 7. 控制面路由（已实现）

`GET /health`｜`GET /session/list`｜`GET /session/search`｜`POST /session/cancel`｜`POST /session/fork`｜`POST /session/rename`｜`POST /session/select-model`｜`GET /session/model-catalog`｜`GET /session/state`｜`GET /session/events?sessionId&fromSeq&limit`（持久化重放）｜`GET /session/persistence`｜`GET /stream`（SSE：实时 `agent/assistant-stream` 帧）

错误映射：`session/not-found` → 404、`session/busy` / `agent-preset/conflict` → 409、非法请求 → 400、其余 500；Adapter 归一为 `RuntimeError{ kind: protocol | not-found | busy | unavailable | control | unknown }`。

## 8. 契约测试（已落地）

- `packages/opencode/test/runtime/events.test.ts`（事件映射，含未知类型保留为 `raw`）
- `packages/opencode/test/runtime/transport.test.ts`（分片、JSON-RPC 错误、server→client 请求、退出时拒绝挂起请求）
- `packages/opencode/test/runtime/integration.test.ts`（**真实 DSH**，需 `OCTO_DSH_BIN`；未设置自动跳过）：health、实时 delta + 提交 + 按 seq 重放、list、冷 session 取消 404、在途取消 → `turn.ended{aborted}`
- 测试用假 LLM 插件：`test/runtime/fixtures/fake-llm-plugin`（脚本化文本/工具响应，满足 `TEST_PLAN.md` §1 的 fake/replay 要求）

## 9. 待补充

- [ ] 生命周期状态机（spawn → handshake → ready → draining → disposed；崩溃重启与退避）
- [ ] 控制面 HTTP 的具体方法与 schema（`octo-runtime`）
- [ ] Trace 关联 ID 规则（DSH 事件 → 产品层 trace）
- [ ] 契约测试用例（Adapter 接口级 + 事件映射双向一致性）
- [ ] 与 `CONTRACTS/event-mapping.md` 的映射表对齐
