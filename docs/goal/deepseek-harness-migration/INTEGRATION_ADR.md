# ADR：集成形态

**状态：** 待决策（阶段 1 / S1）
**决策编号：** D-007

## 背景

DSH 规定受支持的 Node 应用只能通过命名 profile 启动，进程内直接挂载插件不属于受支持的应用启动器（`docs/architecture.md:43,45`；门禁 `scripts/verify-application-entrypoints.ts`）。官方模板 profile 仅 `acp` / `web` / `headless` / `sdk` / `sdk-minimal`——**不存在 `sdk-preset`**（D-021 偏差 A）；自定义 profile 名可用，`desktop` 由 Electron 独占。

当前唯一明确的嵌入路径是 `dsh --profile sdk` + `@deepseek-ai/dsh-sdk-client`（stdio JSON-RPC）。阶段 0 源码核验（D-020 / D-021）确认的协议事实：

- **client→server 请求恰好 8 个**（任务书初稿写 7 个）：`initialize`、`session/prompt`、`session/query`、`session/resume`、`session/wait`、`session/working-directory/get`、`session/working-directory/set`、`shutdown`（`packages/sdk/server/src/server.ts:501-541`；`protocol-0.2.2-rc.5-types.d.ts:195-224`）。`default` 分支抛 `unknown DeepSeek Harness SDK runtime method`。
- **没有 `session/create`**：未知 `sessionId` 在 `session/prompt` / `session/query` 时**惰性创建** agent+session 对（`SessionPromptParams.sessionId` 注释）；`session/wait` 与 `session/resume` **不创建**（缺失或已被占用的 session 被拒绝 → `SessionAlreadyOwnedError`）。
- **协议层面不存在的能力**：cancel、session-close、list、fork、delete、协议版本协商、事件 offset/重放、客户端注册工具；模型路由在 `initialize` 固定（`server.ts:215-255,572-596`）；`sdk` profile 关闭 HMR。
- **启动选项是齐的**（`client-0.2.2-rc.5-types.ts:22-56`）：`HarnessClientOptions` = `onUserQuestion?` / `dshBin?` / `profile?`（默认 `sdk`）/ `patches?`（有序，相对路径在 spawn 前解析）/ `dshHome?` / `processCwd?` / `env?`（**给对象即整体替换父环境**，凭据策略由调用方负责；`scrubbedParentEnv` 来自 `@deepseek-ai/dsh-subprocess`）/ `initializeTimeoutMs?`（默认 10 000）/ `requestTimeoutMs?`（默认无限）/ `shutdownTimeoutMs?`（默认 1000）/ `disposeEofGraceMs?`（默认 6000）/ `disposeGraceMs?`（默认 3000）；`DeepSeekHarnessOptions` 另加 `cwd?` / `provider?`（默认 `deepseek-official`）/ `model?`（默认 `deepseek-v4-flash`）/ `reasoningEffort?` / `maxTokens?` / `approvalRequests?`。**无 `timeZone`、无 `startupWaitMs`、无 `sdk-preset`**。
- **版本强绑定**：`resolveDshBinFromManifests`（`packages/sdk/client/src/launch.ts:57-68`）要求 `@deepseek-ai/dsh` 与 client **版本字符串完全相等**，否则抛错；未给 `dshBin` 时解析同版本依赖的 `bin.dsh`。→ 分发时 client 与 runtime 必须同版本（D-018/D-019 的额外理由）。
- `close()` 走协议 `shutdown`（`shutdownTimeoutMs`）→ stdin-EOF → SIGTERM → SIGKILL 阶梯，幂等，关闭后拒绝复用。
- **`session/prompt` 只返回入队回执**（`{ messageId }`），不代表本轮结束；`session/query` 返回 `kind: 'prompt' | 'command'`；命令类活动以 `session.query.completed` 通知收尾。
- **`session/resume` 只有 `sessionId`**（无 `permissionMode`）。
- **server→client**：`HarnessSdkHostRequestMap` 有 `user-question/ask`（`protocol:57-62`）+ `approval/request`（`:248`）；通知 6 种：`user-question.cancelled`、`session.event`、`session.status`、`session.query.completed`、`subagent.started`、`subagent.finished`（`:180-193`）。
- `InitializeParams` = `cwd` / `approvalRequests?` / `provider` / `model` / `reasoningEffort?` / `maxTokens?` / `capabilities.userQuestions?`（`:16-33`）——**无 `timeZone`、无协议版本字段**；`InitializeResult` 仅 `serverInfo { name: 'deepseek-harness-sdk-runtime', version }`。
- prompt 支持**内联 base64 图片块** `SdkEncodedImageBlock`（`image/png|jpeg|webp|gif`），准入 runtime durable attachment store。
- 审批：SDK 侧结果仅 `allowed-once | rejected | cancelled`，待审批请求**不持久**（杀进程即丢）；但 DSH 内部 `approval/policy` 是**持久 session 事件**（`packages/interaction/user-approval/src/index.ts:31-46,59-72`），且无审批通道时工具管线 fail-closed（`packages/core/tools/src/pipeline.ts:445-448,476-477`）。
- 事件：线协议通知**不带 offset**，但事件自身带单调 `seq` 与 `inheritedEventCount` / `seed`（`packages/core/session/src/types.ts:510-512,150-155`）→ 游标与重放可基于持久化自建，不必 patch 协议。
- `run()` 的 `finalResponse` 是「该活动区间内最后一条 root-session assistant 文本」，**不保证与本次 prompt 因果对应**（steering / 注入上下文 / 其他排队工作可能贡献）；`finishReason` 可能为 `null`；命令拒绝用 `finishReason === "error"`。
- **取消在 controller 层可用**：`ctx.sessionController.cancel`（`packages/api/session-controller/src/commands.ts:519,526-540`），但 `dsh-api-session-controller` / `-workspace-controller` 只在 `web-app` bundle 声明（`packages/bundle/web-app/cordis.patch.yml:117-118,158-159`）且有 13 个硬依赖（`packages/api/session-controller/src/index.ts:136-150`）。
- `TypertGatewayService.invoke/stream` 只需 `typert` + `remoteAccess`（`packages/api/gateway/src/index.ts:215,424,453`）→ **进程内调用不需要 HTTP**。
- 遥测默认 `FEEDBACK_ONLY` 外发 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`；非空 `DSH_TELEMETRY_DISABLED` 即整体退出 → OctoAgent runtime 必须默认设置。

## 候选方案

| 方案 | 描述 |
|---|---|
| A | `sdk` stdio：`dsh --profile sdk` + `@deepseek-ai/dsh-sdk-client` |
| B | 自建 profile：`dsh-base` + `api-gateway` / `session-controller` + OctoAgent 插件 + 自定义 RPC（patch 文件组合） |
| C | `acp` profile：自动化专用 JSON-RPC |
| D | 在 A/B 基础上受控 patch / fork 补协议 |

## 能力矩阵（S1 填写）

| 能力 | A | B | C | D | 备注 |
|---|---|---|---|---|---|
| C1 会话级取消 / 中断 | | | | | |
| C2 会话 list / fork / 删除 | | | | | |
| C3 会话内切模型 / 子 Agent 选模型 | | | | | |
| C4 审批持久规则 + 跨重启恢复 | | | | | |
| C5 事件游标与重放 | | | | | |
| C6 动态工具注册 / 配置免重启 | | | | | |
| C7 MCP OAuth | | | | | |
| C8 标题生成 | | | | | |

填写要求：每格填 `可用` / `降级（说明）` / `不可用`，并附证据（命令、日志、包版本）。

## 评估维度

| 维度 | A | B | C | D |
|---|---|---|---|---|
| 实现成本 | | | | |
| 升级到下一 DSH 版本的成本 | | | | |
| 打包与签名可行性 | | | | |
| 与 DSH 官方约束的偏离程度 | | | | |
| 性能（首 token、事件吞吐） | | | | |
| 风险 | | | | |

## 结论（待填）

- 选定方案：
- 理由：
- 降级项与用户可见行为：
- patch 边界（若涉及）：
- 上游 PR 计划：
- 复审条件（何时重新评估）：

## No-Go 评估（附录 C）

| 判据 | 结论 | 证据 |
|---|---|---|
| 1. 无法在 macOS ARM64 / Windows x64 Electron 稳定运行与分发 | | |
| 2. 会话级取消不可用且补齐成本不可接受 | | |
| 3. 持久化无法满足零丢失 / 可回滚 / 历史可继续 | | |
| 4. 模型生态无法在可接受成本内适配 | | |
| 5. 许可、供应链或安全要求无法满足 | | |

**阶段 1 出口结论：** 通过 / 降级继续 / 终止（**自主评审**签署：记录日期、依据、遗留风险）
