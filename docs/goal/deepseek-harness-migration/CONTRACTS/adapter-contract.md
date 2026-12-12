# Runtime Adapter 契约

**版本：** 0.1（骨架）　**最后更新：** 2026-12-12　**责任阶段：** 阶段 2

## 1. 边界规则

- 所有业务模块只能通过 Runtime Adapter 使用 Agent 能力；**禁止直接 import DSH 包**。
- 渲染层禁止依赖 DSH `SessionEvent` 或 Cordis 类型。
- Adapter 位于产品层契约（HTTP + SSE + 生成 SDK）之后，路由形状、事件名与 payload 尽量保持不变。

## 2. 接口（最终签名以阶段 2 实际调用链为准）

```typescript
interface AgentRuntime {
  // 生命周期
  initialize(): Promise<void>
  dispose(): Promise<void>
  health(): Promise<RuntimeHealth>

  // 会话
  createSession(options: CreateSessionOptions): Promise<Session>
  resumeSession(sessionId: string): Promise<Session>
  forkSession(options: ForkSessionOptions): Promise<Session>
  listSessions(options?: ListSessionsOptions): Promise<Session[]>
  getSession(sessionId: string): Promise<SessionSnapshot>
  deleteSession(sessionId: string): Promise<void>

  // 输入与控制
  submit(sessionId: string, input: AgentInput): Promise<SubmitReceipt>
  interrupt(sessionId: string, options?: InterruptOptions): Promise<void>
  cancel(sessionId: string): Promise<void>
  setModel(sessionId: string, selection: ModelSelection): Promise<void>
  setWorkingDirectory(sessionId: string, path: string): Promise<void>

  // 事件：必须支持游标与重放
  subscribe(sessionId: string, listener: (event: RuntimeEvent) => void, options?: { fromCursor?: EventCursor }): Unsubscribe
  replay(sessionId: string, fromCursor: EventCursor): Promise<RuntimeEvent[]>

  // 审批与提问
  onApproval(handler: (request: ApprovalRequest) => Promise<ApprovalDecision>): Unsubscribe
  onQuestion(handler: (request: QuestionRequest) => Promise<QuestionAnswer>): Unsubscribe

  // 工具与配置
  registerTools(tools: ToolDefinition[]): Promise<void>
  reloadConfiguration(patch: ConfigPatch): Promise<ReloadResult>
}
```

## 3. 统一要求

- 统一事件模型、统一异常与错误码、统一取消 / 终止 / 恢复语义、统一生命周期、统一配置、统一 Trace。
- `subscribe` 必须定义断线重连与补齐语义（DSH `session.event` 无 offset，需由 Adapter 基于持久化日志实现游标）。
- 事件增量与结算双通道：DSH 的 `agent/assistant-stream` 为进程内事件，进程硬丢失前未结算则无 durable attempt。

## 4. 降级登记（依赖 S1 / S6 结论）

| 能力 | 结论（可用 / 降级 / 不可用） | 降级方案 | 用户可见行为 |
|---|---|---|---|
| 会话级取消 / 中断 | | | |
| list / fork / delete | | | |
| 会话内切模型 | | | |
| 审批持久 + 跨重启恢复 | | | |
| 事件重放 | | | |
| 动态工具 / 配置免重启 | | | |
| MCP OAuth | | | |
| 标题生成 | | | |

## 5. 待补充

- [ ] 错误码表
- [ ] 生命周期状态机
- [ ] 取消传播路径（工具 / 模型请求 / 压缩）
- [ ] Trace 关联 ID 规则
- [ ] 契约测试用例
