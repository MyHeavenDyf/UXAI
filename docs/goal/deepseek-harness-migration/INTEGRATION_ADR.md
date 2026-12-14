# ADR：集成形态

**状态：** 已定（D-007，阶段 1 自主确认 2026-12-12）；实现与验收见 `ARCHITECTURE.md`、`FINAL_ACCEPTANCE.md`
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

## 能力矩阵（S1 实测 + 源码，2026-12-12）

填写口径：`可用` / `降级（说明）` / `不可用`；证据列给出脚本或源码位置。

| 能力 | A `sdk` stdio | B 自建 profile + controller + 自建插件 | C `acp` stdio | D 受控 patch | 证据 |
|---|---|---|---|---|---|
| C1 会话级取消 / 中断 | **不可用**：协议无 cancel，11 个探测方法全部 `-32603 unknown … method`；只能 `close()` 杀进程（96 ms） | **可用（S6 实测）**：`ctx.sessionController.cancel({sessionId})` 返回 `{"accepted":true}`；慢速模型流被中断、**已提交部分输出保留**、`turn/end{reason:{kind:"aborted",reason:{kind:"user"}}}`、会话回 `idle` 且保留 inbox；冷 session 抛 `session/not-found (not attached)`；subagent 子 session 被拒（走 `subagents/interruptByUser`） | **可用**：`session/cancel` / `$/cancel_request`（prompt 在途时取消该 prompt，无在途时取消自主工作，未知 session 为 no-op） | 同 B | A：`s1-a-probe.mjs`；B：`boot-probe.err` 反射 + `commands.ts:519,526-540`；C：`s1-c-probe.mjs` + `acp/README.md` |
| C2 会话 list / fork / 删除 | **不可用**：无 list / fork / delete | **部分可用**：`sessionController.list` `search` `fork` + `sessions.fork` ✅；**session 删除未见**（`workspaceController.delete` 是 workspace 级）→ 需自建或直接操作持久化 | **部分可用**：`session/list`（分页 + `cwd` 过滤）✅、`session/resume` ✅；fork **操作**不支持（但 fork 出现在 list/resume，含 `parentSession`）、删除不支持 | 同 B | B：`boot-probe.err`；C：`acp/README.md`「Unsupported surfaces」 |
| C3 会话内切模型 / 子 Agent 选模型 | **不可用**：路由在 `initialize` 固定 | **可用**：`sessionController.selectModel` / `modelCatalog` / `initializeDefaultModel` | **可用**：`session/set_config_option`（`model` + `reasoning_effort`；**必须传编码值** `["provider","model"]`，实测传裸模型名报 `Invalid params: unknown model option`） | 同 B | A：`server.ts:215-255,572-596`；B/C：实测 |
| C4 审批持久规则 + 跨重启恢复 | **降级**：SDK 侧仅 `allowed-once / rejected / cancelled` 且不持久；但 `approval/policy` 是**持久 session 事件**（实测 seq=2 `{"policy":"ask"}`） | **可用（策略层）**：`ctx.approval` + `approval/policy` 持久事件（最后一条为会话覆盖），可自建「always」持久规则。**注意**：S3/C4 实测中 `bash`（工作区内 `echo` 与写 `/tmp`）在 `workspace-write` 预设下**均未触发审批请求**（0 次 `approval/request`）→ 审批通道本身仍**未运行时验证**，阶段 6 必须构造必然触发审批的操作 | **降级**：`session/request_permission` 为一次性 allow/reject，无持久「always」 | 同 B | A：`s1-a-probe.mjs` 事件；B：`user-approval/src/index.ts:31-46,59-72`；C：`acp/README.md` |
| C5 事件游标与重放 | **降级**：线协议通知无 offset；但事件带单调 `seq`（实测 0…17）且持久化 handle 支持 `read(offset, length)` → 可自建游标 | **可用**：`sessionController.events` / `follow`（opening snapshot + gap-free 帧）/ `observeEvent` / `projections` + `sessionPersistence.readStoredLog` | **降级**：无 seq / 无 offset / 无 transcript replay（实测 `hasSeq=false`） | 同 B | A/B：`docs/subsystems/persistence.md` + 实测；C：实测 |
| C6 动态工具注册 / 配置免重启 | **降级**：`sdk` profile 关闭 HMR（`sdk-app/cordis.patch.yml`），patch 需重启 | **降级**：同 A（`plugin-manager` 在树内，但 HMR 关闭） | **未验证** | 同 B | `sdk-app/cordis.patch.yml` |
| C7 MCP OAuth | **不可用** | **不可用**（DSH MCP 无 OAuth / 无 needs-auth，需自建） | **不可用**（同） | 同 B | `mcp-manager/README.md:178,192` |
| C8 标题生成 | **降级**：`session-title-llm` disabled；实测 `session/title` 的 `source.kind = "fallback"` | **可用**：自建 profile 可启用 `session-title-llm` 或自建标题服务 | **未验证**（ACP 不暴露标题） | 同 B | A：实测 seq=14 |

## 评估维度

| 维度 | A | B | C | D |
|---|---|---|---|---|
| 实现成本 | 最低（官方 client 现成） | **中**：需自建 `octo-runtime` 插件（模板 `sdk-jsonrpc-server` + `server.ts` 605 行）+ 2 行 patch + profile 依赖安装 | 低（官方 `@deepseek-ai/dsh-subagent-acp` / `@agentclientprotocol/sdk`） | 高（需维护 fork/patch，违反「默认不 fork」） |
| 升级到下一 DSH 版本的成本 | 低（协议稳定面小） | **中**：patch 行数 × 上行 id 漂移；`--dump-config` 可做漂移检查；插件依赖 DSH 内部服务形状（`sessionController` / `typertGateway` / `sessionPersistence`） | 低 | 高 |
| 打包与签名可行性 | 需随包 Node 24 + dsh + pnpm（R-03/R-22） | 同 A，另需随包 profile `node_modules`（含自建插件） | 同 A | 同 A + patch 维护 |
| 与 DSH 官方约束的偏离程度 | 无（官方嵌入路径） | **低**：仍在「命名 profile + 有序 patch 文件」支持面内；自建插件是官方扩展点（`docs/cookbook/extension-cookbook.md` 以 acp 为例） | 无 | 高（patch 协议本身） |
| 性能（首 token、事件吞吐） | 事件全量（`session.event`） | 事件全量 + 进程内控制面（省一层协议） | 已提交块（无 token 级增量） | 同 B |
| 风险 | **取消/列表/切模型不可用 → 触发 No-Go 判据 2** | 插件依赖 DSH 内部 API（developer preview 破坏性变更）；profile 依赖安装链路 | **流式体验退化 + 无 seq/重放 + 图片能力依赖模型声明 + 无 elicitation** | 维护成本与上游冲突 |

## 结论

- **选定方案：B（自建 profile = `sdk` 模板 + `insert` `session-controller` / `workspace-controller` + 自建 `octo-runtime` 插件）**，决策编号 **D-007**。
- 理由：
  1. 唯一同时满足「控制面完整（取消 / list / fork / search / 会话内切模型 / 审批）+ 事件高保真（`session.event` 全量、单调 `seq`、持久化可按 offset 重放）+ 不加载浏览器应用」的形态。
  2. 自建插件可行性已实测：纯 ESM 具名导出插件经 `file:` 依赖装入 profile 后成功挂载，`ctx` 上 `agents / sessions / sessionController / workspaceController / typert / typertGateway / remoteAccess / attachments / llm / sessionPersistence / sessionQuery / sessionProjections / fileUploads / workspaceRegistry / approval / tools / compaction` **全部 present**。
  3. 插入 controller **不会**改变 SDK 协议面（实测 `session/cancel` 仍为 unknown method）→ 控制面必须由自建插件暴露；这正是 B 的核心工作量，也是 A 的致命缺口。
  4. 方案 C 虽然控制面最省事，但事件只有「已提交块」（无 token 级流式、无 retry/raw delta、无 seq/重放），且图片能力取决于模型声明、无 elicitation → 会造成**用户可见的流式体验退化**并迫使渲染层 reducer 重写。
  5. 方案 A 触发 No-Go 判据 2（取消不可用）；方案 D 违反「默认不 fork」且维护成本最高。
- 降级项与用户可见行为：
  - **session 删除**在 controller 面不可得 → 阶段 4 决定（自建软删除标记或直接操作持久化，需与迁移/回滚方案一起设计）。
  - **冷 session 不可取消**（`sessionController.cancel` 只作用于已 attach 的 Agent）→ 产品侧需定义「未 attach 会话的取消」语义（先 attach 再取消，或直接拒绝并提示）。
  - **子 session 取消**走 `subagents/interruptByUser`（`packages/subagent/subagent/src/index.ts:503`）。
  - **MCP OAuth 不可用**（C7）→ 阶段 6 自建。
  - **动态工具注册需重启**（C6）→ 与现状一致，可接受。
- patch 边界：仅 2 行 `insert`（`session-controller`、`workspace-controller`）+ 1 行自建插件；不修改 DSH 源码、不 fork；升级时用 `dsh --profile <name> --dump-config` 做行 id 漂移检查。
- 上游 PR 计划：若自建插件需要的能力在 controller 层缺失（如 session 删除），优先向上游提 PR（`sessionController` 增加 delete），其次考虑受控 patch（需 ADR）。
- 控制面通道形态（阶段 2 定稿）：(i) 保留 SDK stdio 数据面 + 自建控制面通道；或 (ii) `disabled: true` 关闭 `sdk-jsonrpc-server` 整体替换为自建 server 插件。
- 复审条件：
  - DSH 升级后 `--dump-config` 出现行 id 漂移或 controller 硬依赖变化；
  - 自建插件依赖的服务形状（`sessionController` / `typertGateway` / `sessionPersistence`）发生破坏性变更；
  - S5 证明 profile `node_modules` 无法随桌面端稳定分发（则需回退评估 C 或 A+降级）。

## No-Go 评估（附录 C）

| 判据 | 结论 | 证据 |
|---|---|---|
| 1. 无法在 macOS ARM64 / Windows x64 Electron 稳定运行与分发 | **未判定（存在两个硬约束，需阶段 8/9 解决或产品接受）** | S5 实测：① Electron 42.0.0 不在 DSH `node-addon-require-builtin` 支持指纹内（仅 43.0.0/44.0.0/44.7.0/44.11.5/45.0.0-alpha.6），`utilityProcess` 内无法 boot；② DSH 运行时闭包 840 MB/601 包，裁剪后预计 ~400 MB + 独立 Node ≈100 MB，**超出任务书 ≤150 MB 目标**；③ 本机 darwin-x64，ARM64/Windows 未验证（R-33）。处置见 D-011 |
| 2. 会话级取消不可用且补齐成本不可接受 | **不成立** | 方案 B 进程内 `sessionController.cancel` 可用（`boot-probe.err` 反射 + `commands.ts:519,526-540`）；方案 C 亦可用 |
| 3. 持久化无法满足零丢失 / 可回滚 / 历史可继续 | **不成立**（S2 实测） | E1：`request/context` 后 `kill -9`，磁盘 14 条事件（seq 0…13）完整；`appendLines` 写后立即 fsync + 失败回滚；E2：resume 自动补 `step/end` + `turn/end{interrupted}` + `session/end-seed`；E3：撕裂尾 `tornStart` 检测 + `truncate`+`fsync` 修复；E4：第二写者被拒。详见 `SPIKES.md`「S2 结论」与 D-008 |
| 4. 模型生态无法在可接受成本内适配 | **不成立**（S3 实测） | 假适配器以鸭子类型注册成功并跑通完整 turn（文本 + usage + `turn/end{completed}`）与工具路径（`tool/call` / `tool/result`）；`LlmAdapter` + `ctx.llm.registerAdapter` 是官方扩展点，无需 fork。详见 `SPIKES.md`「S3 结论」与 D-009 |
| 5. 许可、供应链或安全要求无法满足 | **暂不成立（待阶段 6 复核）** | `native/system` 为 BSD-3-Clause；遥测默认外发需 `DSH_TELEMETRY_DISABLED`（R-12）；沙箱 win32 仅 partial（R-15） |

**阶段 1 出口结论：通过（降级继续）**。

- 形态：方案 B（D-007）；控制面由自建 `octo-runtime` 插件暴露（SDK 协议面保持 8 个方法不变）。
- S2 持久化/回滚、S3 模型适配、S4 工具/MCP、S5 打包、S6 取消均有实跑结论（`SPIKES.md`）；降级项（删除、冷 session 取消、MCP OAuth、动态工具注册）已在 D-007 声明。
- No-Go 判据 1 的三项硬约束按 D-011（独立 Node 24 子进程 + 预装 profile）与用户范围收窄（仅 macOS x64，R-33）处置；判据 2–4 实测不成立，判据 5 在阶段 6 复核通过（`SECURITY_REVIEW.md`）。
- 自主评审：2026-12-12（阶段 1）；遗留风险见 `RISK_REGISTER.md`。
