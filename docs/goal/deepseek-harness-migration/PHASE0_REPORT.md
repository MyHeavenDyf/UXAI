# 阶段 0 报告：代码审计与基线

**日期：** 2026-12-12　**分支：** `exp/harness-base-switch`（基线 `origin/dev` @ `ea7f75d0a`）
**DSH 锁定版本：** `@deepseek-ai/dsh@0.2.2-rc.5` / tag `dsh-v0.2.2-rc.5` / commit `9c2670d3bce5275e0d1610272958121af87787bb`（D-018）

> 本报告只记录**实测证据**。未执行的验证标注为「未执行」，环境导致的失败如实记录。

---

## 1. 环境基线

| 项 | 实测值 | 命令 / 证据 |
|---|---|---|
| Node | `v24.19.0` | `node -v` |
| Bun（本机） | `1.4.0` | `bun -v` |
| Bun（仓库固定） | `bun@1.3.13` | 根 `package.json:7` `packageManager`；测试必须用 `bunx --bun bun@1.3.13 test …` |
| pnpm（本机） | `11.17.0` | `pnpm -v`；**低于** DSH 固定的 `pnpm@11.28.5`（DSH 根 `package.json`） |
| npm | `11.17.0` | `npm -v` |
| corepack | `0.35.0` | `corepack -v` |
| OS | macOS `Darwin 25.6.0`，**x86_64**（Intel Core i7-10700K，非 Rosetta） | `uname -a`；`node -p "process.arch"` = `x64` |
| CPU / 内存 | 16 逻辑核 / 32 GiB | `sysctl` |
| 已装 `@lydell/node-pty` 平台包 | 仅 `darwin-x64`（与本机架构一致） | `ls node_modules/.bun \| grep lydell` |

> **重要限定**：任务书与 No-Go 判据 1 要求「macOS **ARM64** / Windows x64 Electron 稳定运行与分发」。**本机是 Intel x86_64 macOS，Windows 完全不可用** → 阶段 0/1 的一切运行证据只覆盖 `darwin-x64`；ARM64 与 Windows 必须在阶段 8/9 通过 CI 或专用机器补证（登记为 R-33）。

**DSH 运行要求（实测）：** `@deepseek-ai/dsh@0.2.2-rc.5` → `engines.node >= 24.9.0`，`license: MIT`，bin `dsh = lib/bin.js`；仓库根 `packageManager: pnpm@11.28.5`。
本机 Node 满足 CLI 要求；pnpm 版本不满足 DSH 开发要求，spike 安装需显式指定 pnpm 版本（`corepack pnpm@11.28.5` / `pnpm dlx`），已登记为 R-03 的具体触发点。

## 2. DSH 事实复核（任务书第 2 章 / `CAPABILITY_MAP.md` / `SPIKES.md`）

复核方式：npm registry 元数据 + npm tarball 源文件（协议与客户端类型）+ 官方仓库 tag 锁定源码（`~/dsh-spikes/S1/deepseek-harness`，`--depth 1 --branch dsh-v0.2.2-rc.5`）。

### 2.1 版本与发布状态

| 事实 | 结论 | 证据 |
|---|---|---|
| CLI 最新版 | `0.2.2-rc.5`（`latest` = `next`） | `npm view @deepseek-ai/dsh version engines license dist-tags --json` |
| 仓库 master HEAD | `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90` = tag `dsh-v0.3.0-alpha.1` | `git ls-remote` |
| `dsh-v0.2.2-rc.5` commit | `9c2670d3bce5275e0d1610272958121af87787bb` | `git ls-remote --tags` |
| 子包版本 | 多数子包 `latest` 仍为 `0.0.1-rc.1`，与 CLI 不同步 | `npm view @deepseek-ai/dsh-sdk-client …`（D-019） |
| `@deepseek-ai/dsh-mcp-manager` | `latest = 0.2.2-rc.2`（低于 CLI 的 rc.5） | `~/dsh-spikes/phase0/evidence/npm-mcp-manager.json` |
| 许可 | 仓库 MIT；`dsh-sdk-client` / `dsh-sdk-protocol` 为 BSD-3-Clause | 各包 `package.json` |

### 2.2 SDK 协议（`0.2.2-rc.5`，与任务书描述的差异见 D-020）

client→server 请求（8 个）：`initialize`、`session/prompt`、`session/query`、`session/resume`、`session/wait`、`session/working-directory/get`、`session/working-directory/set`、`shutdown`。
server→client 通知（6 个）：`session.event`、`session.status`、`session.query.completed`、`subagent.started`、`subagent.finished`、`user-question.cancelled`。
server→client 请求（2 类）：`approval/request`（需 `approvalRequests: true` + `client.onRequest()`）、`user-question/ask`（`onUserQuestion` 回调）。

**已确认的限制（与任务书一致）：** 无 cancel / session-close；无协议版本协商；无随包 runtime 自动解析（client 需 `dshBin` 或严格同版本的 `@deepseek-ai/dsh`，`launch.ts:57-68`）；`session.event` 无 offset / 无重放、订阅过滤在客户端；审批结果仅 `allowed-once | rejected | cancelled` 且不持久（未装 handler 时 fail-closed 为 `unavailable`）；路由在 `initialize` 固定。

**已确认的偏差（写入 D-020）：** 方法数为 8 而非 7；`HarnessClientOptions` 无 `timeZone`；`SessionResumeParams` 无 `permissionMode`；server→client 请求为两类；新增 `session/query`（slash command）与内联 base64 图片块（`SdkEncodedImageBlock`）。

**关键陷阱（D-019）：** `@deepseek-ai/dsh-sdk-client` / `dsh-sdk-protocol` 的 `latest` 指向旧版 `0.0.1-rc.1`（仅 3 个方法、无 `profile`/`dshHome`/`patches`/`dshBin`）。必须显式固定 `0.2.2-rc.5`。

### 2.3 仓库结构（`dsh-v0.2.2-rc.5`）

`packages/` 下与本项目直接相关的包（实测目录名）：`acp`、`api`、`attachment`、`boot`、`bundle`、`client`、`compaction`、`context`、`core`、`credentials`、`fs`、`goal`、`guard`、`identity`、`jobs`、`llm`、`mcp`、`plan`、`sandbox`、`schedule`、`session`、`session-query`、`settings`、`skill`、`spill`、`storage`、`subagent`、`subprocess`、`team`、`telemetry`、`sdk`。
根脚本包含 `package:desktop:mac:arm64` / `package:desktop:win:x64` 等桌面打包任务（DSH 官方自带桌面端打包链路，可作为 S5 参考）。

> 能力级细节（profile 组成、持久化 provider、CompactionEngine 接口、sandbox 后端、subagent/team、skill/mcp、遥测默认行为）由阶段 1 spike 逐项验证，结果写入 `CAPABILITY_MAP.md` 与 `INTEGRATION_ADR.md`。

### 2.4 DSH 源码级核验（`dsh-v0.2.2-rc.5` @ `9c2670d3bce5275e0d1610272958121af87787bb`）

阶段 0 追加了对锁定 tag 源码的全量核验（结论与偏差写入 **D-021**，`CAPABILITY_MAP.md` 已重写）。要点：

**偏差（相对任务书 / 初稿）**

| 项 | 结论 | 证据 |
|---|---|---|
| `sdk-preset` profile | **不存在**；官方模板仅 `acp`/`web`/`headless`/`sdk`/`sdk-minimal`，自定义 profile 名可用，`desktop` 由 Electron 独占 | `packages/util/official-bundles/src/bundles.ts:10-26`；`apps/cli/src/args.ts:83-85,96,168` |
| `startupWaitMs`（5000） | **不存在**；SDK 客户端只有 `initializeTimeoutMs`，默认 `10_000` | `packages/sdk/client/src/launch.ts:11-12,151` |
| 官方 SQLite 会话持久化 / 首次 open 导入 JSONL | **不成立**；唯一 `SessionPersistence` 生产实现是 JSONL，`storage-sqlite` 是 KV 后端，`session-query-sqlite` 是可丢弃派生 FTS5 索引（base 里 `openAt: never` + `:memory:`） | `packages/session/session-persistence-jsonl/src/index.ts:291`；`packages/session-query/session-query-sqlite/src/schema.ts:1,16-24,127`；`packages/bundle/base/cordis.patch.yml:157-161` |
| `ctx.tokenMeter` 位置 | 在 `packages/llm/token-meter`，不在 core | `packages/llm/token-meter/src/index.ts:80-99` |
| MCP OAuth | **当前无 OAuth 流程**（无 needs-auth / token 存储 / 交互登录，状态仅预留） | `packages/mcp/mcp-manager/README.md:178,192` |
| heap snapshot 设施 | 核心**不提供**；仅实验性 inspector 的 Worker 侧适配器，Host 桥接显式返回 `undefined` | `packages/experimental/inspector/src/host/cdp/heap-profiler.ts:1-11` |
| `outputSchema` 层级 | subagent 服务/请求级字段与 provider 能力位，非 `tool-subagent` 模型可见参数 | `packages/subagent/subagent/src/types.ts:136,183`；`packages/subagent/tool-subagent/src/index.ts:81-98` |

**集成约束**

- 唯一受支持的组合方式 = 命名 profile + 有序 patch 文件；**直接进程内挂载插件不在支持面**（`docs/architecture.md:43,45`；`AGENTS.md:13`；门禁 `scripts/verify-application-entrypoints.ts`）。
- patch 按行 id **整体替换** config 或 `insert`；层序 bundles → profile patch → `$DSH_HOME/cordis.patch.yml` → `--patch` → telemetry 开关（`docs/architecture.md:25`；`apps/cli/src/profile-boot.ts:81-85,217,334`）。
- `session-controller` / `workspace-controller` **只在 `web-app` bundle 声明**；自建 profile 必须 `insert`，并满足 13 个硬依赖（缺 `workspaceRegistry`/`fileUploads` 会 pending）（`packages/bundle/web-app/cordis.patch.yml:117-118,158-159`；`packages/api/session-controller/src/index.ts:136-150`）。
- 进程内调用不需要 HTTP：`TypertGatewayService.invoke/stream` 只需 `typert` + `remoteAccess`（`packages/api/gateway/src/index.ts:215,424,453`）。

**关键正面发现**

1. **取消在 controller 层可用**：`sessionController.cancel`（`packages/api/session-controller/src/commands.ts:519,526-540`：只取消已 attach 的 Agent、保留 inbox、拒绝 subagent 子 session）；SDK JSON-RPC 无 cancel。→ C1 在方案 A 只能降级，在方案 B 可用。
2. **事件带单调 `seq`**（`packages/core/session/src/types.ts:510-512`）+ `inheritedEventCount` / `seed`；controller 提供 `events` / `observeEvent` / `observeProjections` / `follow`（`index.ts:542,553,564,609`）→ C5 可基于 seq + 持久化实现重放。
3. **附件 persist-before-event**：`admitPromptContent` 在创建 message 前把图片提升为 durable ref；本地 CAS `<DSH_HOME>/attachments/v1`，id = `sha256:<hex>`；**事件与模型可见 block 只含引用，绝不含 base64**（`packages/attachment/attachment/src/index.ts:77-277`；`docs/subsystems/attachment.md:5-7`）→ 直接支撑 D-005 资产层方向。
4. **模型适配是官方扩展点**：`LlmAdapter` 抽象基类 + `ctx.llm.registerAdapter`（`packages/llm/llm/src/index.ts:223,317,416`；`docs/cookbook/adding-an-llm-adapter.md:19`）→ AI SDK v6 桥接可作为自建插件，D-003（不 fork）成立。
5. **审批可持久**：`approval/policy` 是持久 session 事件（最后一条为会话覆盖）；无审批通道时工具管线 fail-closed（`packages/interaction/user-approval/src/index.ts:31-46,59-72`；`packages/core/tools/src/pipeline.ts:445-448,476-477`）→ 可补齐 R-19。
6. **重试是 durable 的**：`llm/retry` 事件在等待前写入日志（`packages/llm/llm-retry/src/index.ts:176-180`），跨进程恢复可重建重试计数。

**安全 / 供应链**

- 遥测默认 `FEEDBACK_ONLY`，外发端点 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`；**非空 `DSH_TELEMETRY_DISABLED`（含 `'0'`/`'false'`）即整体退出** → OctoAgent runtime 必须默认设置（`packages/bundle/base/cordis.patch.yml:202-232`；`apps/cli/src/profile-boot.ts:334`）。
- `native/system`（`@deepseek-ai/node-addon-system`）为 **BSD-3-Clause**（其余 380/385 清单为 MIT）；平台包 `darwin-arm64/darwin-x64/linux-arm64/linux-x64`。
- 沙箱平台链：linux `bwrap→landlock`、darwin `seatbelt`、win32 `windows-acl`；强制完整性 `bwrap/landlock/seatbelt = full`、**`windows-acl = partial`**；无可用后端时拒绝裸跑（`packages/sandbox/sandbox-local/src/index.ts:178-207`；`packages/sandbox/sandbox/src/index.ts:150-157`）。
- 稳定性：developer preview，明示破坏性变更（`README.md:13`）；会话格式 `SESSION_FORMAT_VERSION = 4`（`packages/core/session/src/types.ts:90`）。


## 3. 本仓库现状（代码级证据）

### 3.1 分层与进程

```text
Electron Main (packages/desktop/src/main)
  └─ utilityProcess.fork("sidecar.js")            desktop/src/main/server.ts:100-109
       └─ sidecar.ts:57-104 → import("virtual:opencode-server") → Server.listen
            └─ OpenCode Server：Hono 路由 + Effect HttpApi 双后端（server/server.ts:65-146）
                 └─ Session / Provider / Tool / Permission / Studio / Memory / MCP / Skill
                      └─ opencode.db（drizzle, WAL）+ 文件系统（<data>、<octoConfig>、.octo/）
Renderer (packages/app/octoapp) ── 生成 SDK (@opencode-ai/sdk) ── HTTP + SSE
```

- sidecar 启动：`desktop/src/main/index.ts:383-413`（端口 `getSidecarPort()`、随机 password）→ `server.ts:90-233`（`utilityProcess.fork`，`execArgv: ["--max-old-space-size=2048"]`，健康检查 `GET /global/health`，启动超时 60s / 停止超时 6s）。
- sidecar env：`server.ts:261-337`（`OCTO_*` 端点、`OCTO_TOOL_SEARCH=1`、`OPENCODE_RIPGREP_PATH`、`OPENCODE_PLUGIN_SDK_DIR` 等）。
- 打包链路：`desktop/scripts/prebuild.ts`（copy-icons → `opencode/script/build-node.ts` → prepare-plugin-sdk）→ `electron-vite build` → `electron-builder`；`extraResources` 见 `desktop/electron-builder.config.ts:51-98`。

### 3.2 关键调用链（代码级证据）

`$SRC` = `packages/opencode/src`；`$SDK` = `packages/sdk/js`。

**后端选择**：`server/server.ts:58-78`（Hono / Effect HttpApi 二选一）← `server/backend.ts:13`（`Flag.OPENCODE_EXPERIMENTAL_HTTPAPI`，默认 `hono`，`packages/core/src/flag/flag.ts:94-96`）。**两套后端都必须覆盖**（阶段 8 适配时不可只改一套）。

**主链路（Effect HttpApi）**

| # | 跳 | 证据 |
|---|---|---|
| 1 | HTTP handler `prompt` / `promptAsync` / `abort` / `summarize` | `server/routes/instance/httpapi/handlers/session.ts:350,373,299,328` |
| 2 | service 获取 | 同上 `:64-67`（`SessionPrompt.Service` / `SessionCompaction` / `SessionRunState`） |
| 3 | `SessionPrompt.prompt` | `session/prompt.ts:1944` |
| 4 | 建用户消息 / 标题 / 提醒 | `prompt.ts:1463` / `:242` / `:378` |
| 5 | `runLoop` / `loop` | `prompt.ts:1992` / `:2375` |
| 6 | 溢出与压缩判定 | `prompt.ts:2120,2137` + `session/overflow.ts:17`（`MAX_COMPACTION_ATTEMPTS=3` `:15`） |
| 7 | `processor.create` / `handle.process` | `prompt.ts:2209` / `:2280` |
| 8 | 预检 + 流 | `session/processor.ts:842,874` |
| 9 | `llm.stream` | `processor.ts:904` → `session/llm.ts:445` → `:84 run` |
| 10 | AI SDK `streamText` | `session/llm.ts:352`（`activeTools:393`、`toolChoice:395`、`abortSignal:397`） |
| 11 | Provider 解析 | `provider/provider.ts:2360 getProvider` / `:2365 getModel` / `:2411 getLanguage` |
| 12 | 请求变换 | `provider/transform.ts:477 message` / `:1014 options` / `:1199 providerOptions` / `:1249 maxOutputTokens` / `:1253 schema` |
| 13 | 工具解析与上下文 | `prompt.ts:515 resolveTools` / `:543 context` |
| 14 | 内置工具执行（含 plugin 钩子） | `prompt.ts:649`（`:658 tool.execute.before`、`:683 tool.execute.after`） |
| 15 | MCP 工具包装 | `prompt.ts:718`（`:725/:745` 钩子、`:785 [octo:artifact]`） |
| 16 | 元工具（渐进披露） | `prompt.ts:824 search_tools` / `:840 execute_tool`；`tool/tool-search.ts:4 DeferredTool` |
| 17 | 请求组装 | `prompt.ts:884 prepareRequest`（`:906/:979 activeTools`） |
| 18 | 工具定义 / 注册 | `tool/tool.ts:133 Tool.define` / `tool/registry.ts:297 tools` |
| 19 | 工具调用事件与生命周期 | `processor.ts:321 handleEvent`、`:421 tool-call`、`:426 ToolCalls.start`、`:489 completeToolCall`、`:517 failToolCall` |
| 20 | 收尾 / 中断 / 重试 | `processor.ts:736 cleanup`、`:801 halt`、`:912 onInterrupt`、`:924 Effect.retry(SessionRetry.policy)` |
| 21 | 落库 | `session/session.ts:678 updateMessage` / `:684 updatePart` / `:884 updatePartDelta` |
| 22 | 投影 | `session/projectors.ts:70-145`（v1）+ `session/projectors-next.ts:29-116`（v2）；`server/projectors.ts:5-23 initProjectors` |
| 23 | 事件出队与扇出 | `sync/index.ts:131 run` → `:270 process` → `:317 ProjectBus.publish` → `:324 GlobalBus.emit` |

**Legacy Hono 对等链路**：`server/routes/instance/session.ts:1044`（同步 prompt）、`:1092`（异步）、`:1134`（command）、`:928/:957`（abort）、`:734`（summarize）。

**压缩支路**：`session/compaction.ts:472 isOverflow` / `:479 estimate` / `:505 clearOversizedToolOutputs` / `:589 select` / `:646 prune` / `:692 processCompaction` / `:1599 create`；常量 `PRUNE_MINIMUM`/`PRUNE_PROTECT`（`:50-51`）；摘要校验 `session/compaction-summary.ts:1-9 REQUIRED_HEADINGS` / `:18 validate` / `:28 repair`；事件 `compaction.ts:30-48`（`session.compacted` / `session.compaction.estimated`）；noop 防护 `prompt.ts:2159-2171,2335-2348`。

**取消 / 中断（三层耦合）**：`session/run-state.ts:100 cancel` → `effect/runner.ts:163 forkChild` / `:167-176`（`Cause.hasInterruptsOnly` → `onInterrupt`）→ `session/processor.ts:912-919`（`halt(new DOMException("Aborted","AbortError"))`）→ `session/llm.ts:449 acquireRelease(AbortController)` / `:397 abortSignal`。HTTP 入口 `httpapi/handlers/session.ts:299`、legacy `routes/instance/session.ts:957`。子任务中断 `prompt.ts:1156,1190` + `tool/task.ts:138-145`。

**Subagent**：`tool/task.ts:34 TaskTool` → `:74-106 Session.create({parentID})` → `:149 ops.prompt` → `prompt.ts:1088 handleSubtask`（`:1141/:1220` 钩子）；候选清单 `tool/registry.ts:282 describeTask`；父子可见性 `httpapi/handlers/session.ts:165 children`。

**事件 / SSE 扇出**：`bus/bus-event.ts:12 define`（全局注册表）→ 事件源 `session/session.ts:325`、`session/message-v2.ts:625`、`session/compaction.ts:30`、`session/status.ts:36`、`server/event.ts:5`（+ v2 `v2/session-event.ts` 经 `v2/event.ts:44-51` 门控）→ `bus/index.ts:94 publish`（`:108 GlobalBus.emit`）/ `sync/index.ts:317,324` → SSE `httpapi/event.ts:15-29`（10s heartbeat）· `httpapi/handlers/global.ts:39-45` · legacy `routes/instance/event.ts:12` → OpenAPI union `httpapi/api.ts:33 Schema.Union(BusEvent.effectPayloads())` + `groups/global.ts:15-20` → SDK `$SDK/src/v2/gen/types.gen.ts:7 export type Event`（由 `$SDK/script/build.ts:17-21` 生成）。

> 迁移注意：SSE 载荷直接来自 `BusEvent`/`SyncEvent` **注册表**，新增事件类型会自动进入 OpenAPI 与 SDK `Event` union；新 runtime 若不复用该注册表，必须提供等价的 union 生成链，否则渲染层契约漂移。

**v1 / v2 使用面**：v1 `MessageV2` 为全量主路径（`prompt.ts`/`processor.ts`/`compaction.ts`/`retry.ts`/`overflow.ts` + 产品层）；v2 仅双写旁路（`prompt.ts:66-69`、`processor.ts:36-38`、`compaction.ts:23-24`）+ 投影（`projectors-next.ts`）+ 只读 HTTP（`httpapi/groups/v2/*`、`handlers/v2*`）。`v2/tool-output.ts`、`v2/auth.ts`、`v2/schema.ts` 未接入 runtime。

**核心文件规模**：`session/prompt.ts` 2756、`session/processor.ts` 988、`session/llm.ts` 496、`session/session.ts` 1008、`session/message-v2.ts` 1300、`session/compaction.ts` 1684、`provider/provider.ts` 2629、`provider/transform.ts` 1369、`tool/registry.ts` 408、`tool/tool-search.ts` 249、`agent/agent.ts` 975、`permission/index.ts` 334、`sync/index.ts` 403、`v2/session-event.ts` 407、`v2/session-message-updater.ts` 416。

**runtime 内的 Octo 硬编码分支（迁移必须逐条处理）**：`prompt.ts:95-106`（`STUDIO_IMAGE_TOOLS` + `octo_studio`）、`prompt.ts:905-911`（强制 `toolChoice:"required"`）、`prompt.ts:623-633`（生图工具绕过 defer）、`prompt.ts:265-272`（`octo_insight` 标题剥离 synthetic parts）、`prompt.ts:398`（`octo_ai` 兼容分支）、`prompt.ts:785`（`[octo:artifact]`）、`processor.ts:184`（`proto_replanner` 特判）、`overflow.ts:6,18,20`（`DESIGN_AGENTS` 白名单、`octo_insight`/`proto_replanner` 永不溢出）、`registry.ts:300-345`（insight 专属工具 gate、`apply_patch` 摘除）。

**产品层 → runtime 直接依赖（阶段 8 必改适配层）**：
- `studio/studio-service.ts:49-57` + `:810-813`（自建 `makeRuntime(Provider/LLM/Agent/Config)`）、`:1054,1269`（`llm.stream`）、`:1418,1556,1652,1700,1764,2794`（`SyncEvent.run(Session.Event.Updated)`）。
- `studio/prompt-recommendation.ts:13-17` + `:93-129`（直读 `PartTable` 手工反序列化）、`:139,240`（`SyncEvent.run`）、`:379-409`（手工构造 `MessageV2.User/Assistant`）。
- `studio/prompt-expansion.ts:4-8` + `:15,17,378,395,447-449`；`studio/prompt-expansion-preview.ts:2-7,17-31`；`studio/prompt-recommendation-state.ts:2-3,39`；`studio/studio-history-service.ts:5-7,300-301,881,932-933,1043-1045`；`studio/studio-media-thumbnail.ts:6-7,114-116,134,254`；`studio/studio-board-service.ts:22,46-47,97-117,572-574,854-856`。
- `memory/extract.ts:4-10,198-201,372,441`；`memory/worker.ts:5-9`。
- `tracking/calls.ts:5`、`tracking/store.ts:3,4,14`；`control-plane/workspace.ts:23-25,171-172`；`share/share-next.ts:7,9,10`；`project/bootstrap.ts:9-12`；`effect/app-runtime.ts:17-43`（全量 runtime layer 装配点）；`acp/agent.ts:42,47`；`plugin/index.ts:15`；`skill/index.ts:8,13`；`update/readiness.ts:2`；`cli/cmd/*`（12 个文件）。
- HTTP 层：`httpapi/handlers/session.ts:3-24`、`httpapi/server.ts:7-45`、`httpapi/handlers/{studio,insight,config,experimental,instance,permission,provider,sync,tui,workspace-upgrade,v2*}.ts`、`httpapi/middleware/{error,workspace-routing}.ts`、legacy `routes/instance/{session,config,experimental,index,permission,provider,sync,tui}.ts`、`server/middleware.ts:1,4`、`server/workspace.ts:10`。


### 3.3 模块清单与 runtime 耦合

| 模块 | 目录 / 规模 | 入口 | 对 runtime 的直接依赖 | HTTP / IPC 面 |
|---|---|---|---|---|
| Skill | `src/skill/`（index 481、discovery 116、events 8） | `Skill.Interface`（`skill/index.ts:84`） | `Agent.Info`、`Permission.evaluate`、`Session.Event.Error`（动态 import `:104`）、`InstanceState`/`Bus`/`Config`/`Ripgrep` | `GET /skill`、`POST /skill/refresh`、`GET /skill/available`（`server/routes/instance/index.ts:478-560`）；桌面 IPC `get-skills-config` 等 11 个（`desktop/src/main/ipc.ts:1281-1456`） |
| MCP | `src/mcp/`（index 1207、reconnect 1112、oauth-* 446、auth 144） | `MCP.Interface`（`mcp/index.ts:297`） | `agent.mcp`、`Permission.disabled/merge`（`session/prompt.ts:609-613`）、`Bus` | `server/routes/instance/mcp.ts`（8 端点）；OAuth 回调端口固定 `19876`（`mcp/oauth-provider.ts:14`） |
| Memory | `src/memory/`（persist 880、extract 668、worker 283、debug 231、store 55） | `MemoryWorker.start`（`worker.ts:53`）、`MemoryExtract.extract`（`extract.ts:195`） | **重耦合**：`extract.ts:4-10` 直接 import `LLM`/`MessageV2`/`Session`/`Agent`/`Provider`；`worker.ts:53-64` 需 `bus/sessions/agents/provider/llm/config` | `server/routes/instance/memory.ts`（list / remove topic） |
| Agent / Subagent | `src/agent/`（agent.ts 975 + 8 个 octo-* + `prompt/*.txt` + `proto/`） | `Agent.Interface`（`agent.ts:84`）；`TaskTool`（`tool/task.ts:34`） | `Config`/`Provider`/`Auth`/`Plugin`/`Skill`/`Permission`/`Truncate`/`ProviderTransform`/`OtelTracer`（`agent.ts:1-56`）；`TaskPromptOps` 必须由 `ctx.extra.promptOps` 注入（`tool/task.ts:128-129`） | `GET /agent`（`index.ts:455-477`）；`task` 工具无独立端点 |
| Permission / Question | `src/permission/`（334+163+53+16+15）、`src/question/`（237） | `Permission.Interface`（`permission/index.ts:131`） | `Bus`、`InstanceState`、`PermissionTable`、`Database`；消费方 `tool/tool.ts:26`、`tool/task.ts:48`、`session/prompt.ts`（8 处）、`session/llm.ts:18-19` | `POST /permission/:requestID/reply`、`GET /permission`（`server/routes/instance/permission.ts:17,55`）；事件 `permission.asked/replied` |
| Provider | `src/provider/`（provider 2629、transform 1369、auth 228、models 220、error 213 + vendored copilot ~4.5k） | `Provider.Interface`（`provider.ts:1373`）、`ProviderTransform` | 24 个 `@ai-sdk/*` bundled provider（`provider.ts:456-484`）；`BUNDLED_PROVIDERS` + 自定义 loader（`:486-525`） | `server/routes/instance/provider.ts`（163 行）、`GET /config/providers` |
| Server | `src/server/` | `server/server.ts`（343 行） | 双后端（Hono / Effect HttpApi）；`instance` 子组 19 个（`routes/instance/index.ts:206-223`）；HttpApi `InstanceHttpApi`（`httpapi/api.ts:41-62`） | SSE：`routes/instance/event.ts:13`（heartbeat 10s、`server.connected`）；Effect 版 `httpapi/event.ts:16-30` |
| Studio | `src/studio/`（21 文件 ~8.6k 行；`studio-service.ts` 3485） | 各 service | **耦合最深**：`studio-service.ts:49-57` 直连 `MessageV2`/`Session`/`MessageTable`/`PartTable`/`SessionTable`/`Provider`/`Config`/`LLM`/`Agent`/`SyncEvent`；`prompt-recommendation.ts:13-20`、`prompt-expansion.ts:4-10` 同类 | HttpApi **34 端点**（`httpapi/groups/studio.ts:373-716`）+ Hono 遗留 27 路由（`routes/instance/studio.ts:204-662`）+ `studio-global` |
| 资产 / 附件 | `src/attachment/` **空目录**；能力分散在 `server/routes/instance/artifact*`（536+680+571 行）、`src/tracking/`（9 文件 ~1.6k 行）、`src/studio/studio-history*` | `ArtifactStore`（`tracking/store.ts`）、`ToolCalls`（`tracking/calls.ts`）、`ArtifactSender`（`tracking/sender.ts`） | `tracking/store.ts:3-13`（`MessageTable`/`PartTable`/`MessageV2`/`tool-search`）；`session/prompt.ts:648-670`；`tool/task.ts:133-134` | `httpapi/groups/artifact.ts`（9 端点）；桌面 `get-assets-config`/`set-assets-config`（`ipc.ts:1312,1321`） |
| Desktop | `packages/desktop/src/main`（ipc 2126、index 938、server 357、sidecar 288、migrate 425…） | `spawnLocalServer`（`server.ts:90`） | 通过 HTTP + IPC 与 server 交互；**119 处** `ipcMain.handle/on` | 见 §3.1 |
| Plugin | `packages/plugin/src/index.ts`（333 行） | `PluginInput`/`Plugin`（`:57,75`） | 18 个 hook（`:222-333`，含 `permission.ask`、`tool.execute.before/after`、`experimental.session.compacting` 等） | 服务端 `plugin/index.ts`（`INTERNAL_PLUGINS` 14 个 `:73-88`） |
| STT | `packages/desktop/src/main/asr.ts`（240）+ `asr-url.ts`（39） | `registerAsrIpc()`（`asr.ts:171`） | **与 opencode server 无耦合**（不经过 sidecar HTTP） | IPC `asr-start` / `asr-feed` / `asr-finish` / `asr-result` |

### 3.4 已知耦合点（迁移必须处理）

1. Studio 直连 `Session`/`MessageV2`/`LLM`/`Provider`/`Agent` 与三张 session 表；`studio-generation` 等 7 张自有表 FK 指向 `session`。
2. Memory extract/worker 直接依赖 runtime service 接口。
3. Permission「always」**当前不落盘**：`permission/index.ts:260-266` 只 `approved.push` 到内存，全仓仅 `permission/index.ts:160` 读 `PermissionTable`（迁移若要求持久规则必须补齐写入）。
4. **模型目录已完全离线化（阶段 0 精确核验）**：`provider/models.ts:158-181` 中磁盘缓存加载、网络拉取（`models.dev/api.json`）、定时刷新全部被注释，`populate` 只走构建期快照 `src/provider/models-snapshot.js`，无快照时兜底返回 `{}`。实测该快照**只含 1 个 provider**：`w3`（name `Octo`，npm `@ai-sdk/openai-compatible`，api `https://provide.hdesign.huawei.com/octo-llm-beta/v1/`，7 个模型）。因此：
   - 运行时模型集合 = 快照 `w3` + 用户 `config.provider` 自定义 provider + 插件 auth loader（`provider.ts:1787-1834`）+ `custom(dep)` 自定义 loader（`:525`）；`BUNDLED_PROVIDERS`（`:456-484`，24 个 `@ai-sdk/*`）只有在存在对应 provider 条目时才会被激活。
   - **直接后果**：`test/provider/provider.test.ts`（35 失败）与 `test/provider/amazon-bedrock.test.ts`（6 失败）断言 models.dev 的 provider（anthropic / bedrock 等），在本 fork 上**按设计必然失败**，与网络无关（本机 `curl https://models.dev/api.json` 返回 200）。
   - **对迁移的含义**：模型适配的真实范围不是「24 个 provider」，而是「1 个 OpenAI 兼容 provider + 配置/插件来源」；但**不得据此缩小范围**——`BUNDLED_PROVIDERS` 与 `ProviderTransform`（1369 行）仍须保留可激活能力，阶段 3 的兼容性矩阵必须同时覆盖「快照内 provider」与「配置/插件 provider」。
5. MCP OAuth 回调固定端口 `19876` 与 sidecar 端口分配需协调。
6. Skill ↔ Studio 双向耦合（`studio/studio-skill-policy.ts` ← `skill/index.ts:340,349`）。
7. 渲染层：110 处 `@opencode-ai/sdk/v2/client` + 32 处 `/v2` 导入；事件扇出由生成 `Event` union 驱动；Studio board 走裸 `fetch` + zod，`studio-session-data.ts` 维护镜像 store。
8. in-tree v1（`MessageV2`）与 v2（`session.next.*` / `SessionMessageTable`）两套模型并存。

### 3.5 定制点（OctoAgent 特有，非上游 OpenCode）

- Agent 注册表中的 octo_* / proto_* / ict_pattern / antd_to_eview* 系列（`agent/agent.ts:159-800`）与 `agent/prompt/*.txt`、`agent/proto/`。
- `src/studio/`（8.6k 行）、`src/tracking/`（洞察资产交付）、`src/memory/`（Memory Worker）、`src/skill/`（含 `~/.config/octo/skill` 与 `skill_config.json`）。
- `src/agent/octo-*.ts`（upload-inject、insight-dispatch、session-workdir、task-serialize、shell-context、product-assets）。
- 内置 MCP（`config/builtin-mcp.ts:11-43`：`uxr-tool`/`pixso`/`octo-d2c`）、内置插件（`plugin/index.ts:73-88`）、vendored Copilot SDK（`provider/sdk/copilot/**`）。
- `OCTO_*` 环境变量与桌面 IPC 面（119 个 channel）。


### 3.6 运行时噪音与调试残留（阶段 0 追加，影响 stdio 形态与日志卫生）

- `packages/opencode/src` 内共 **150 处 `console.log`**：`cli` 104（CLI 正常输出）、`tool` 17、`agent` 10、`studio` 7、`server` 5、`auth` 3、`session` 2、`util` 1、`config` 1。**非 CLI 的 46 处在 server 进程内写 stdout**。
- 其中 `src/auth/index.ts:63,69,86` 在**每次** `Auth.all()` / `Auth.set()` 调用时打印 `[auth.all] from …` / `[auth.set] writing …`（热路径噪音，且会暴露 auth 文件路径）。
- `src/index.ts:1-3` 顶部存在**临时调试 import** `import "@/util/debug-abort"`（`src/util/debug-abort.ts` 自述「临时调试模块…移除方法：删除本文件」），以及 `src/index.ts:5-6` 的 `setupBypassProxyForLocalProviders()`（为华为内网域名追加 `NO_PROXY`）。
- **对迁移的含义**：
  1. DSH `sdk` profile 要求 **stdout 专用于协议帧**（`packages/sdk/server/src/index.ts:4-5`）。若 OctoAgent 侧任何组件以 stdio 承载协议（或未来把 server 放进 stdio 管道），这 46 处 stdout 写入会破坏帧流 → 阶段 2 的 Adapter 设计必须假定「我们的进程 stdout 不干净」，日志一律走 `Log` 模块或 stderr。
  2. `Auth.all()` 的热路径日志会在高频调用下放大 I/O，迁移时应顺手收敛到 `Log.create({service:"auth"})`（**属于既有技术债，不在本分支顺手修改**，登记为 R-31）。
  3. `debug-abort` 与代理兜底属于既有调试残留，本分支不动；但阶段 9 的发布检查需确认它们不影响打包与签名。

## 4. 持久化结构与迁移目录

### 4.1 SQLite（drizzle）表清单

`sqliteTable(` 在 `packages/` 下共 30 处 / 22 张表，全部位于 `packages/opencode/src`（`packages/console/core` 用 `mysqlTable`，与本地库无关）。

| 域 | 表 | 定义位置 |
|---|---|---|
| 会话核心 | `session` / `message` / `part` / `todo` / `session_message` / `permission` | `session/session.sql.ts:16-134` |
| 项目/工作区 | `project` / `workspace` | `project/project.sql.ts:5-17`、`control-plane/workspace.sql.ts:6-17` |
| 账号 | `account` / `account_state` / `control_account`(LEGACY) | `account/account.sql.ts:6-39` |
| 分享 | `session_share` | `share/share.sql.ts:5-13` |
| 同步事件日志 | `event_sequence` / `event` | `sync/event.sql.ts:3-17` |
| 会话分类/分组 | `session_category` / `session_group` / `session_group_mapping` | `session/session-category.sql.ts:8-19`、`session/session-group.sql.ts:10-45` |
| Studio | `studio_board` / `studio_board_submission` / `studio_board_operation` / `studio_generation` / `studio_media_thumbnail` / `studio_history` / `studio_history_excluded` | `studio/studio-board.sql.ts:7-43`、`studio/studio-generation.sql.ts:9-41`、`studio/studio-media-thumbnail.sql.ts:9-42`、`studio/studio-history.sql.ts:6-68` |
| 追踪/洞察 | `agent_tool_call` / `agent_tool_call_parent` / `insight_artifact_delivery_{turn,task,event,receipt}` | `tracking/calls.sql.ts:3-22`、`tracking/delivery.sql.ts:3-49` |

关键事实：

- `message.data` / `part.data` 是**整块 JSON**（`InfoData` / `PartData`，去掉 id/sessionID/messageID，`session.sql.ts:12-14`），读取时拼回（`session/message-v2.ts:688-701`）。
- 写入**全部经由 SyncEvent → projector**：`Session.updateMessage/updatePart/removePart`（`session/session.ts:678-692,860-882`）→ `session/projectors.ts:70-145`。
- v2 双写投影 `session/projectors-next.ts:29-116` → `session_message` 表；**Delta 类事件投影为空**（`:170,177,193,203`），即 v2 表是投影而非完整日志。
- 事件日志表 `event` / `event_sequence` **仅在 `Flag.OPENCODE_EXPERIMENTAL_WORKSPACES` 开启时写入**（`sync/index.ts:284-308`）；`EventV2.run` 另受 `Flag.OPENCODE_EXPERIMENTAL_EVENT_SYSTEM` 门控（`v2/event.ts:44-51`）。默认部署下事件日志基本为空，**当前事实来源仍是 `message`/`part` 的 JSON 列**。
- 导入路径绕过事件系统：`cli/cmd/import.ts:173-211` 直接 insert 三张表；`storage/json-migration.ts` 同理。

### 4.2 迁移机制与 DB 路径

- drizzle 配置 `packages/opencode/drizzle.config.ts:1-10`（`schema: ./src/**/*.sql.ts`，`out: ./migration`）。
- 迁移目录 `packages/opencode/migration/`：**32 个时间戳目录**，每目录仅 `migration.sql`（部分含 `snapshot.json`），**无 `_journal.json`**。
- 应用：dev 模式读目录（`storage/db.ts:67-98`），打包模式由 `script/build.ts:20-48` 内联为 `OCTO_MIGRATIONS`（`db.ts:18,113-116`）；打开库后立即 `applyMigrations`（`db.ts:100-131`）；`resumableMigrations()`（`db.ts:54-65`）把已存在的 `ALTER TABLE … ADD` 改写为 `SELECT 1;` 实现幂等；`Flag.OPENCODE_SKIP_MIGRATIONS` 可整体跳过（`db.ts:122-126`）。
- DB 路径：`storage/db.ts:29-42`（`Global.Path.data/opencode.db`，channel 变体 `opencode-<channel>.db`，`Flag.OPENCODE_DB` 可覆盖为绝对路径或 `:memory:`）。
- PRAGMA（`db.ts:105-110`）：`journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`、`cache_size=-64000`、`foreign_keys=ON`。
- 根路径：`packages/core/src/global.ts:9-31`（`xdg-basedir`：`data/config/state/cache` + `octoConfig = xdgConfig/octo`；`OPENCODE_TEST_HOME` 覆盖 `home`）。**隔离实验方法**：设置 `XDG_DATA_HOME/XDG_CONFIG_HOME/XDG_STATE_HOME/XDG_CACHE_HOME` + `OPENCODE_TEST_HOME` + `OPENCODE_DB` 即可完全隔离（现有测试即使用临时目录 `/var/folders/.../opencode-test-data-<pid>/`，见基线日志）。

### 4.3 遗留 JSON 存储

- 通用 JSON 存储服务 `storage/storage.ts`（根 `<data>/storage`，`storage.ts:231`），含 `Storage.migration.1/2`（`storage.ts:88-218`）。
- **仍在使用的 key**：`["session_diff", sessionID]` → `<data>/storage/session_diff/<sid>.json`（写：`session/summary.ts:119,142`、`session/revert.ts:98`；读：`session/session.ts:847-851`）。
- JSON→SQLite 一次性迁移：`storage/json-migration.ts:25-429`（扫描 project/session/message/part/todo/permission/session_share 七类文件，ID 取自文件路径），入口 `src/index.ts:126-161`（以 `opencode.db` 是否存在为 marker）与 `cli/cmd/db.ts:65-111`。
- 其他：`v2/auth.ts:47-127`（auth.json 迁移）、`config/config.ts:459-468`（legacy config）、`cli/cmd/tui/config/tui-migrate.ts:101`。

### 4.4 附件 / 图片现状（与 R-09 一致，且有更强证据）

- `src/attachment/` **为空目录**（`ls -la` 实测 0 文件）。
- `FilePart = { type:"file", mime, filename?, url, source? }`（`session/message-v2.ts:188-198`），**无 `assetID`**；`url` 直接进 `part.data` JSON。
- base64 data URL 产生点：MCP 工具结果（`session/prompt.ts:753-775`，`:761`）、Read 工具读图片（`prompt.ts:1767-1787`、`tool/read.ts:237`）、用户 prompt 本地文件（`prompt.ts:1775-1786`）、`tool/webfetch.ts:137-146`、`acp/agent.ts:1021-1056`、`file/index.ts:533-557`、`project/project.ts:373-375`。
- 消费侧已承认体积问题：`session/share-preview.ts:84`（「tool output and data URLs can be megabytes」）、`util/token.ts:18`（data URL 走 `MEDIA_TOKEN_ESTIMATE`）。
- 磁盘上的媒体（不在 DB）：Studio 缩略图 `.octo/<sid>/thumbnails/*.webp`（`studio/studio-media-thumbnail.ts:90-100,713-714`）、会话产物 `.octo/<sid>/{outputs,uploads}`（`agent/octo-session-workdir.ts:70-77`）、批注 `comments/`（`comment/index.ts:51-94`）。

### 4.5 备份 / 回滚 / 导出导入现状

- 两套 `VACUUM INTO` 备份先例（**可直接复用为阶段 4 迁移备份模式**）：
  - `session/session-chat-migration.ts`（备份 `<db>.chat-migrate-bak-<ts>`，永不覆盖/删除 `:30-32,169`；`backupAndVerify` `:154-182`；`verifyBackupFile` `:199-235`；`readBackup` `:94-105`）。
  - `session/workspace-upgrade.ts`（`<db>.ws-upgrade-bak-<ts>` `:34,357`；`backupAndVerify` `:349-377`；文件复制 + DB 路径引用改写 `:159-189,229-301`；原件永不删除 `:19-23`）。
- 导出/导入：`cli/cmd/export.ts:221-291`（含脱敏器 `:10-219`）、`cli/cmd/import.ts:80-217`、Portable 会话包 `session/portable.ts`（manifest `:49-117`、`exportPortableSession:445`、`importPortableSession:1074`）。
- **缺口**：无通用整库备份/恢复命令；`cli/cmd/uninstall.ts:92-95` 仅删除目录。

### 4.6 读模型

分页 `session/message-v2.ts:1029-1064`（base64url cursor）；批量 hydrate `:706-730`；压缩折叠 `:1130-1191`；会话列表 `session/session.ts:940-1006`、带分类 `session/session-category-query.ts:15-296`、Insight 独立查询 `session/session-insight-query.ts:24-69`；**分享预览为纯 SQL JSON 投影、不 hydrate**（`session/share-preview.ts:76-248`）；v2 读模型 `v2/session.ts:149-265`；Studio 读 `studio/studio-service.ts` 等（20+ 处）。

### 4.7 对迁移的关键结论

1. 事件日志（`event`/`event_sequence`）当前是 flag 门控旁路，不能作为历史来源；真值在 `message`/`part` JSON 列。
2. v2 `session_message` 是投影且丢失 Delta，不能直接当事件日志用。
3. 附件以 MB 级 base64 内联在 `part.data`，与「附件二进制不入事件日志」原则直接冲突 → 阶段 4 必须先有资产层（D-005）。
4. 导入/迁移路径绕过事件系统，迁移到事件日志时必须重写这些写入路径。
5. `session_diff` 仍是活的 JSON 落盘，需纳入迁移范围。


## 5. 测试基线

### 5.1 执行方式与限制

- 仓库根 `test` 脚本按设计直接退出 1（`do-not-run-tests-from-root` 守卫），所有测试必须在包目录内运行。
- 固定 runner：`bunx --bun bun@1.3.13 test --timeout 30000`（`packageManager` 固定 `bun@1.3.13`；本机默认 bun 为 1.4.0，1.4+ 在 `packages/app` 的 `.tsx` 导入链上报 `Export named 'jsxDEV' not found` 假失败）。
- **`packages/opencode` 无法在单进程内跑完**（R-26）：单进程全量运行在 267 个测试文件中的第 31 个之后以 SIGABRT（exit 134）中止，无 bun 汇总输出。日志：`~/dsh-spikes/baseline/opencode-test.log`（8360 行，21 条 `(fail)`，因非 TTY 无 pass 标记）。
- 因此阶段 0 基线采用**按 `test/<dir>` 分块、每块独立进程、junit 落盘**：
  - `~/dsh-spikes/baseline/run-chunks.sh`（已完成：account…plugin）
  - `~/dsh-spikes/baseline/run-chunks2.sh`（fake…v2 + 根目录文件**按路径显式传入**；第一版脚本把根目录块写成 `test`，会再次单进程全量重跑，已修正）
  - `~/dsh-spikes/baseline/aggregate.sh`（junit → markdown 汇总 + 失败明细）
  - 汇总：`~/dsh-spikes/baseline/chunks/summary.tsv`、`summary2.tsv`、`aggregate.md`
- 其他包：`~/dsh-spikes/baseline/other.sh`（`packages/core` 全量 + CI 子集、`packages/ui`、`packages/app` 的 `test:ci` / `test:voice:ci` / `test:studio:ci`、`packages/desktop` 原始运行）。

### 5.2 分块结果

**`packages/opencode`：267 个测试文件全部覆盖，3383 个用例，142 个失败，0 个 error。**（完整表与失败明细：`~/dsh-spikes/baseline/chunks/aggregate.md`；junit：`~/dsh-spikes/baseline/chunks/*.junit.xml`）

| 目录 | 文件 | exit | 用例 | 失败 | 目录 | 文件 | exit | 用例 | 失败 |
|---|---|---|---|---|---|---|---|---|---|
| account | 2 | 0 | 26 | 0 | patch | 1 | 0 | 20 | 0 |
| acp | 2 | 0 | 11 | 0 | permission | 3 | 0 | 91 | 0 |
| agent | 3 | 1 | 63 | 2 | plugin | 17 | 1 | 185 | 3 |
| auth | 1 | 0 | 4 | 0 | project | 7 | 1 | 74 | 2 |
| bus | 3 | 0 | 18 | 0 | provider | 9 | 1 | 297 | **41** |
| cli | 23 | 1 | 145 | 1 | pty | 4 | 0 | 10 | 0 |
| config | 10 | 1 | 218 | 7 | question | 2 | 0 | 20 | 0 |
| control-plane | 2 | 1 | 34 | **16** | server | 43 | 1 | 251 | 15 |
| effect | 5 | 0 | 50 | 0 | session | 27 | 1 | 571 | 15 |
| file | 6 | 1 | 88 | 5 | share | 1 | 1 | 7 | 5 |
| filesystem | 1 | 0 | 24 | 0 | shell | 1 | 0 | 5 | 0 |
| fixture | 1 | 0 | 2 | 0 | skill | 6 | 1 | 40 | 11 |
| format | 1 | 1 | 11 | 1 | snapshot | 1 | 0 | 53 | 0 |
| git | 1 | 0 | 9 | 0 | storage | 5 | 1 | 38 | 1 |
| ide | 1 | 1 | 10 | 2 | studio | 18 | 1 | 216 | 3 |
| installation | 1 | 0 | 9 | 0 | sync | 1 | 0 | 10 | 0 |
| lsp | 4 | 0 | 31 | 0 | tool | 24 | 1 | 357 | 3 |
| mcp | 6 | 1 | 34 | 8 | tracking | 3 | 0 | 45 | 0 |
| memory | 3 | 1 | 89 | 1 | update | 1 | 0 | 3 | 0 |
| | | | | | util | 15 | 0 | 189 | 0 |
| | | | | | v2 | 1 | 0 | 4 | 0 |
| | | | | | root（`test/permission-task.test.ts`） | 1 | 0 | 21 | 0 |

`test/fake/` 与 `test/lib/` 无 `*.test.ts`，已跳过（脚本记录 `SKIP`）。

**其他包**（`~/dsh-spikes/baseline/other/summary.tsv`）

| 包 | 命令 | exit | 用例 | 失败 |
|---|---|---|---|---|
| `packages/core` | 全量 `bun test --timeout 30000` | 1 | 207 | 2 |
| `packages/core` | CI 子集（3 个 studio-board 文件） | 0 | 42 | 0 |
| `packages/ui` | `bun test src` | 0 | 32 | 0 |
| `packages/app` | `test:ci`（`./src`） | 0 | 328 | 0 |
| `packages/app` | `test:voice:ci` | 0 | 14 | 0 |
| `packages/app` | `test:studio:ci` | 0 | 315 | 0 |
| `packages/desktop` | 原始 `bun test`（无 `test` 脚本；20 个文件） | 0 | 205 | 0 |

### 5.3 失败用例分类（142 个，全部为 `origin/dev@ea7f75d0a` 既有失败）

> 本分支对 tracked 文件**零改动**（`git diff origin/dev` 为空），因此以下全部是基线既有失败，不是迁移引入。

| 类别 | 数量 | 代表用例 | 根因判定 | 证据 |
|---|---|---|---|---|
| **A. 模型目录离线化（按设计必然失败）** | 46 | `test/provider/provider.test.ts`（35）、`test/provider/amazon-bedrock.test.ts`（6）、`test/session/llm.test.ts`（5：`ProviderModelNotFoundError: vivgrid/gemini-3.1-pro-preview`） | `provider/models.ts:158-181` 只用构建期快照，快照只含 `w3`；测试断言 models.dev 的 provider。本机 `curl https://models.dev/api.json` = 200，**与网络无关** | `chunks/provider.log`、`chunks/session.log:9116` |
| **B. 宿主机配置依赖** | 11 | `test/skill/skill.test.ts` 全部 11 项（期望 5/6/4，实得 1/2/0，**恒定差 4**） | `src/skill/index.ts:207-211` 扫描 `Global.Path.octoConfig/skill`（`XDG_CONFIG_HOME/octo/skill`，**不受 `OCTO_TEST_HOME` 影响**）并用 `skill_config.json` 过滤；期望值把参考机器上的 4 个 skill 写死 | `chunks/skill.log`（11 组 Expected/Received） |
| **C. 双后端契约漂移** | 15 | `test/server/httpapi-bridge.test.ts`（3）、`httpapi-session.test.ts`（1）、`httpapi-cors.test.ts`（2）、`httpapi-ui.test.ts`（5）、`httpapi-instance-context.test.ts`（2）、`httpapi-mcp.test.ts`（1）、`httpapi-instance.legacy.test.ts`（1） | 见 R-30：3 条未登记 Effect 独有路由、2 处参数 schema 不一致、分页 expose 头、CORS 预检、UI fallback 503 | `chunks/server.log:1149-1259,582,141,815` |
| **D. `No such file or directory`（已定位：后台 fiber 越过临时目录生命周期）** | 20 | `test/control-plane/workspace.test.ts`（16）、`test/session/prompt.test.ts`（4 个 shell/cancel 用例） | **已定位**（阶段 0 单文件复现 + 诊断插桩）：① 用 `-t` 单独运行 `create propagates configure failures` 仍失败；② 临时把断言换成 try/catch 打印后，**`createWorkspace` 正确以 `configure exploded` 拒绝（用例本身通过）**，`No such file or directory` 变成 `# Unhandled error between tests` 的**独立未处理拒绝**，并被 bun 归因到当前 await 行导致 `(fail)`；③ 最小复现（同调用路径、同 `tmpdir({git:true})`、同 flag）**不复现**。→ 根因是 `withInstance` 用 `await using tmp` 在用例结束时删除临时目录，而 workspace/会话的后台 fiber（如 `Effect.forkDetach` 的同步循环、shell 子进程）仍在运行；`CrossSpawnSpawner` 的 `cwd()` 会先 `fs.access(opts.cwd)`（`packages/core/src/cross-spawn-spawner.ts:104-108`），目录已删 → `PlatformError.SystemError`「No such file or directory」→ 未处理拒绝。属**测试隔离/清理缺陷**，不是 runtime 产品缺陷，但会掩盖真实回归 | `chunks/control-plane.log`、`chunks/session.log:2170,2267,2329,2426`；诊断输出见本节末 |
| **E. fork 定制导致的行为漂移** | 15 | `test/config/config.test.ts`（7：jsonc 覆盖顺序、account env 模板、MCP enabled 覆盖、deep merge、wellknown 3 项）、`test/agent/agent.test.ts`（2：`octo-d2c` MCP 被挂到 `octo_make`/`octo_design`）、`test/share/share-next.test.ts`（5：`baseUrl` 为 `""` 而非 `https://opncd.ai`）、`packages/core` `observability.test.ts`（1：`opencode.client` 取 `desktop` 而非 `OCTO_CLIENT=cli`） | 本 fork 相对上游改了配置加载、内置 MCP、分享默认 URL 与遥测属性来源 | `chunks/config.log:118,146`、`chunks/agent.log:528,562`、`chunks/share.log`、`other/core-full.log:1-25` |
| **F. 时序 / 文件监听敏感** | 10 | `test/file/watcher.test.ts`（5）、`test/project/vcs.test.ts`（2）、`test/session/prompt.test.ts`（1 超时）、`test/plugin/meta.test.ts`（3，并发计数 12 vs 15） | 同一文件在单进程全量与分块下失败数不同（watcher 1 vs 5）→ 不稳定 | `chunks/file.log`、`chunks/project.log`、`chunks/plugin.log` |
| **G. 迁移/工具/其它单点** | 25 | `test/storage/studio-board-migration.test.ts`（1）、`test/studio/*`（3）、`test/tool/*`（3）、`test/mcp/*`（8）、`test/cli/tui/plugin-loader.test.ts`（1）、`test/format/format.test.ts`（1）、`test/memory/memory.test.ts`（1）、`test/session/processor-effect.test.ts`（2）、`test/session/portable-*.test.ts`（2）、`test/ide/ide.test.ts`（2） | 逐项见下 | — |

**需要单独记录的两项**

- `test/storage/studio-board-migration.test.ts:8`（`SQLiteError: no such column: session.studio_mode`）：失败 SQL 在 `migration/20261207085926_studio_sidebar_v2/migration.sql`，引用 `session.studio_mode`（由 `migration/20261116071302_studio_board` 添加）。测试用「排除名字含 `studio_board` 的迁移」构造「pre-canvas 库」，导致集合内部不自洽 → **测试夹具缺陷**；但同时暴露最新迁移对该列**无保护依赖**，阶段 4 的迁移器必须保证可重入与列存在性检查。
- `packages/core` `test/effect/cross-spawn-spawner.test.ts:103`：期望 `/var/folders/...`，实得 `/private/var/folders/...` → **macOS `/var` 符号链接**导致的测试假设问题，非产品缺陷。

**单进程全量 vs 分块的差异（阶段 0 实测）**

| 文件 | 单进程全量（`opencode-test.log`） | 分块独立进程 |
|---|---|---|
| `test/file/watcher.test.ts` | 1 失败 | 5 失败 |
| `test/ide/ide.test.ts` | 2 失败 | 2 失败 |
| `test/studio/studio-history-service.test.ts` | 2 失败 | 2 失败 |
| `test/studio/studio-generation-cancel.test.ts` | 1 失败 | 1 失败 |
| `test/memory/memory.test.ts` | 1 失败 | 1 失败 |
| `test/skill/skill.test.ts` | 12 失败（含 `skill-available` 等） | 11 失败（`skill.test.ts`） |
| `test/update/readiness.test.ts` | 3 失败 | **0 失败**（`update` 块 3 用例全通过） |

→ `update` 块在单进程下失败、分块下通过，进一步证明**跨测试状态污染**存在（R-26/R-29）。

**D 类诊断记录（阶段 0 自主复现，2026-12-12）**

```text
# 命令（在 packages/opencode 内）
bunx --bun bun@1.3.13 test --timeout 30000 test/control-plane/workspace.test.ts -t "create propagates configure failures"
# 原始结果：exit 1，(fail)，error: No such file or directory（无堆栈）

# 临时把 `await expect(createWorkspace(...)).rejects.toThrow("configure exploded")` 换成 try/catch 打印后：
DIAG: { "message": "configure exploded", "stack": ["... workspace.test.ts:480:23", "... src/effect/bridge.ts:40:56", ...] }
# Unhandled error between tests
# error: No such file or directory
# 结果：1 pass / 0 fail / 1 error
```

结论：`create` 路径本身正确；失败来自**与断言无关的未处理拒绝**（临时目录已删除后，后台 fiber 仍以该目录为 `cwd` 触发 `fs.access`）。诊断文件与对测试文件的临时改动均已还原（`git status` 仅剩 `?? docs/goal/`）。

### 5.4 构建基线

| 命令 | 结果 | 证据 |
|---|---|---|
| `bunx --bun bun@1.3.13 turbo typecheck` | **12/12 包通过，exit 0** | `~/dsh-spikes/baseline/turbo-typecheck.log` |
| `bunx --bun bun@1.3.13 turbo build` | **exit 1**：`@opencode-ai/console-app#build` 失败后中止（1 successful / 9 total） | `~/dsh-spikes/baseline/turbo-build.log` |
| `bunx --bun bun@1.3.13 turbo build --continue` | **7 successful / 9 total，10m51s，exit 1**；失败：`@opencode-ai/console-app#build`、`@octo-agent-ai/desktop#build` | `~/dsh-spikes/baseline/turbo-build-continue.log` |
| `packages/desktop` 单独 `bunx --bun bun@1.3.13 run build` | **exit 0**（`prebuild` → `opencode/script/build-node.ts` 生成 `dist/node` → electron-vite 三端构建，renderer `✓ built in 26.79s`） | `~/dsh-spikes/baseline/desktop-build.log` |

**两个失败均为 `origin/dev` 既有缺陷，与迁移无关**

1. `@opencode-ai/console-app`：`src/routes/index.tsx:4` import `../asset/lander/opencode-min.mp4`，该文件已在 `25f734e78`（2026-08-15「fix: remove」）删除且未被 gitignore → `Could not resolve "../asset/lander/opencode-min.mp4"`（R-34）。该包不在 CI 与桌面发布链路。
2. `@octo-agent-ai/desktop`：`turbo.json` 的 `build.dependsOn: []` 使 9 个包并行；`opencode#build`（`packages/opencode/script/build.ts:167` `rm -rf dist`）删掉了 `desktop#build` 的 `prebuild`（`packages/desktop/scripts/prebuild.ts:9` → `bun script/build-node.ts`）刚生成的 `packages/opencode/dist/node`，导致 `[opencode:copy-server-assets] ENOENT: scandir '../opencode/dist/node'`（R-36）。**按顺序单独构建 desktop 成功（exit 0）**，证实是任务顺序问题而非代码问题。

**构建副作用（已处理）**：`turbo build` 的 `@opencode-ai/sdk#build`（= `packages/sdk/js/script/build.ts`）重新生成了 `packages/sdk/js/src/v2/gen/types.gen.ts`，新增 `memory.batch_tokens?: number`（server 侧定义在 `packages/opencode/src/config/memory.ts:21`）→ **已提交的生成 SDK 与当前 schema 不同步**（R-35）。阶段 0 已 `git checkout` 还原该文件，保持「零代码改动」；工作区仅剩 `?? docs/goal/`。

**结论**：现有版本**可以构建**（typecheck 12/12；app / sdk / plugin / opencode / enterprise / storybook / web 构建成功；desktop 按顺序构建成功），但**仓库根 `turbo build` 不可用**——阶段 9 的构建门禁必须改为按发布链路显式顺序构建。

## 6. 性能基线

### 6.1 测量方法（阶段 0）

- 脚本：`~/dsh-spikes/baseline/perf.sh`（仓库外，不提交）。
- 隔离：每次运行使用全新临时根目录，`XDG_DATA_HOME` / `XDG_CONFIG_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME` / `OPENCODE_TEST_HOME` / `OPENCODE_DB` 全部指向该根；工作区为该根下新建的 `git init` 仓库；**不读写真实用户配置、会话、附件与数据库**（`packages/core/src/global.ts:9-16` 的路径全部由 `xdg-basedir` 派生）。
- 启动命令：`bunx --bun bun@1.3.13 run --conditions=browser src/index.ts serve --port <p> --hostname 127.0.0.1`（与 `packages/opencode/package.json` 的 `dev` 脚本一致，固定 `bun@1.3.13`）；不设置 `OPENCODE_SERVER_PASSWORD`。
- 采集项：进程启动 → `GET /global/health` 返回 200 的冷启动耗时；ready 时 RSS；`opencode.db` 字节数；`GET /session`（带 `x-opencode-directory`）首次与第二次耗时（实例 bootstrap 与热路径）；`GET /event`（SSE）状态码与首字节时间；请求后 RSS。
- 次数：5 次冷启动（全新根目录 + 全新进程）。

### 6.2 本阶段**未执行**的指标（如实记录，非通过）

| 指标 | 未执行原因 | 计划 |
|---|---|---|
| TTFT（首 token 延迟） | 需要模型 provider 凭据；本任务禁止使用真实用户凭据 | 阶段 3/9 用 fake / replay LLM 适配器测量（`TEST_PLAN.md` §5） |
| token 吞吐 | 同上 | 同上 |
| 工具调用延迟 | 同上 | 同上 |
| 并发 ≥ 5 Session | 依赖上面的 fake 适配器 | 阶段 9 |
| 8 小时连续运行内存增长 | 属于阶段 9 故障注入 F-14 | 阶段 9 |

### 6.3 实测结果

脚本：`~/dsh-spikes/baseline/perf.sh`；原始数据：`~/dsh-spikes/baseline/perf/results.tsv`；每次运行的 server 日志：`~/dsh-spikes/baseline/perf/run-<n>.log`。5 次冷启动，每次使用**全新**临时根目录（XDG 全套 + `OPENCODE_TEST_HOME` + `OPENCODE_DB`）与全新 `git init` 工作区；每次启动前确认端口空闲（`port_free_before=yes`），结束后按监听进程 pid 确定性回收。

| run | 冷启动→`/global/health` 200 | ready 时 RSS | 请求后 RSS | `opencode.db` | `GET /session` 首次 | 第二次 | `GET /event` 状态 / 首字节 |
|---|---|---|---|---|---|---|---|
| 1 | 3546 ms | 470 504 KB (≈459 MiB) | 810 256 KB (≈791 MiB) | 4 096 B | 200 / 12.2 ms | 3.8 ms | 200 / 8.6 ms |
| 2 | 5626 ms | 506 972 KB (≈495 MiB) | 938 672 KB (≈917 MiB) | 4 096 B | 200 / 17.0 ms | 158.8 ms | 200 / 168.4 ms |
| 3 | 3553 ms | 465 560 KB (≈455 MiB) | 1 209 756 KB (≈1 181 MiB) | 4 096 B | 200 / 8.6 ms | 14.9 ms | 200 / 10.5 ms |
| 4 | 5654 ms | 467 632 KB (≈457 MiB) | 903 180 KB (≈882 MiB) | 4 096 B | 200 / 12.1 ms | 6.3 ms | 200 / 154.4 ms |
| 5 | 5531 ms | 468 356 KB (≈457 MiB) | 979 824 KB (≈957 MiB) | 4 096 B | 200 / 22.6 ms | 156.3 ms | 200 / 14.5 ms |

**统计**

| 指标 | min | 中位数 | max | 说明 |
|---|---|---|---|---|
| 冷启动（进程启动 → `/global/health` 200） | 3546 ms | **5531 ms** | 5654 ms | 呈双峰（约 3.5 s / 约 5.6 s），与磁盘/模块缓存状态相关；**5 次样本不足以给 P95**，阶段 9 需 20 次 |
| ready 时 RSS | 455 MiB | **457 MiB** | 495 MiB | 仅启动 + 迁移 + 监听 |
| 请求后 RSS（2× `/session` + SSE 握手） | 791 MiB | **917 MiB** | 1 181 MiB | 实例 bootstrap 后显著上升，方差大 |
| `GET /session`（实例 bootstrap） | 8.6 ms | **12.2 ms** | 22.6 ms | 带 `x-opencode-directory` |
| `GET /event`（SSE 首字节） | 8.6 ms | **14.5 ms** | 168.4 ms | 状态码均 200 |

**数据库体积**：新建隔离库在完成迁移后 `opencode.db` 仅 4 096 B，但 WAL 未 checkpoint 时 `-wal` 约 404 KB、`-shm` 32 KB（`run-1/data/`）。→ 「DB 体积」基线必须**同时记录主库与 WAL**；空库数值不代表真实用户库规模，阶段 4 迁移评估需用真实规模的合成数据。

**结论与限定**

- 「现有版本能够正常运行」成立：隔离环境下 server 5/5 次启动成功，`/global/health`、`/session`、`/event` 均返回 200。
- 冷启动中位数 5.5 s、ready RSS ≈457 MiB、请求后 RSS ≈0.8–1.2 GB —— **这是 DSH 接入前必须对比的基线**（任务书第 9 章要求「Runtime 启动不得明显退化」）。
- 本节所有数据均在 **darwin-x64** 上取得（R-33）；TTFT / 吞吐 / 工具延迟 / 并发 / 8 小时内存**未执行**（§6.2）。

## 7. 功能迁移清单

处置含义：**复用** = 直接用 DSH 能力；**映射** = 现有能力接入 DSH seam；**自建** = DSH 无等价物；**保留** = 不迁移、保持现状。验证状态在阶段 1–8 逐项更新（同步 `CAPABILITY_MAP.md`）。

| 功能 | 现有模块（证据） | 迁移方式 | 目标落点 | 验收用例 | 阶段 |
|---|---|---|---|---|---|
| Agent Loop | `session/prompt.ts` / `processor.ts` / `llm.ts` | 复用 DSH turn/step + inbox | Runtime Adapter 之后 | 阶段 2 契约测试；阶段 3 回归 | 2、3 |
| 模型生态 | `provider/provider.ts`（2629）、`transform.ts`（1369）、24 个 bundled provider、vendored copilot | 自建 DSH `LlmAdapter` 桥接 AI SDK v6 | octo-model 插件 | provider 兼容性矩阵（流式/reasoning/tool call/多模态/usage/cache） | 3 |
| 工具注册与生命周期 | `tool/tool.ts`（`Tool.define`）、`tool/registry.ts`（`tools(model, agent)` `:297-375`）、23 个工具测试 | 映射到 `ctx.tools` + 守卫流水线 | octo-tools 插件 | 全部内置工具用例；幂等键与副作用不重复 | 3、6 |
| tool-search 渐进披露 | `tool/tool-search.ts` | 自建（DSH 无等价） | octo-tools 插件 | 渐进披露用例 | 3 |
| 系统提示词 / 上下文注入 | `session/prompt.ts`（system 段、`<available_user_mcp_tools>` `:946-966`、memory 注入 `:918-938`） | 映射 + 保留分层上下文 | octo-context 插件 | 提示词等价性对比 | 3、5 |
| Token 统计 | `util/token.ts`、`session/llm.ts` usage | 映射到 `ctx.tokenMeter` | octo-context 插件 | token 统计一致性 | 3、5 |
| 多模态 / 图片输入 | `session/prompt.ts:1775-1787`、FilePart data URL | 映射到 DSH attachment seam + 资产层 | octo-attachment 插件 | 多模态专项 | 3、4 |
| 上下文压缩 | `session/compaction.ts`（1684）、`overflow.ts`、`compaction-summary.ts` + 4.6k 行测试 | 映射：octo `CompactionEngine` provider | octo-compaction 插件 | 现有压缩测试等价语义 + Benchmark | 5 |
| 工具结果裁剪 / 图片 offload | 现有 prune / clipTailToolOutputs | 映射到 `ctx.toolResultPruner` + image offload | octo-compaction 插件 | 裁剪用例 | 5 |
| Memory | `src/memory/`（persist 880 / extract 668 / worker 283） | 保留 + 适配 DSH 生命周期与事件 | octo-memory 插件 | 提取/读取/隔离/无重复写入 | 5 |
| Session 持久化 | `session/session.sql.ts`、`storage/db.ts`、`projectors*.ts`、`sync/event.sql.ts` | 映射：Session Persistence Adapter（后端待 S2） | octo-persistence 插件 | 耐久/单写者/崩溃修复/fork/格式演进 | 4 |
| 历史数据迁移 | `storage/json-migration.ts`、`session/session-chat-migration.ts`、`workspace-upgrade.ts`、`session/portable.ts`、`cli/cmd/{export,import}.ts` | 自建迁移器（复用 `VACUUM INTO` 备份模式） | 迁移子系统 | 只读校验 / 可回滚 / 历史可继续对话 | 4 |
| 附件 / 资产 | `src/attachment/`（空）、`artifact*` 路由、`tracking/`、`studio-history*` | 自建资产表 + 内容寻址存储（双读单写） | octo-attachment 插件 | 附件专项 + 迁移校验 | 4 |
| 会话恢复 / fork / 分享导入 | `session/portable.ts`、`share/`、`cli/cmd/import.ts` | 映射 + 自建读模型 | octo-session 插件 | 恢复 / fork / 分享导入用例 | 4 |
| 读模型（列表/搜索/分类/洞察/分享预览） | `session-category-query.ts`、`session-insight-query.ts`、`share-preview.ts` | 自建（事件派生读模型） | 读模型层 | 列表/搜索/洞察/预览回归 | 4 |
| Skill | `src/skill/`（SKILL.md + `skill_config.json` + Studio policy + `skill.used` 追踪） | 映射到 DSH skill provider registry + filesystem provider | octo-skill 插件 | 现有 Skill 全部可用 + 使用追踪 | 6 |
| MCP | `src/mcp/`（含 OAuth、重连、工具未就绪） | 映射到 `dsh-mcp-manager` + 自建 OAuth 路径 | octo-mcp 插件 | 现有 MCP 全部可用；无重复注册/连接泄漏 | 6 |
| 权限审批 | `src/permission/`（ruleset + pending registry；**always 不落盘**） | 映射 `ctx.approval` + 自建持久规则 | octo-security 插件 | 审批持久规则 + 跨重启恢复 | 6 |
| 沙箱 | 无（现状无沙箱） | 复用 `ctx.sandbox` + 平台降级 | octo-security 插件 | 高风险操作默认审批 | 6 |
| 插件体系 | `packages/plugin`（18 hook）+ `src/plugin/`（14 内置插件） | 复用 DSH 插件管理 + 产品侧管理界面 | octo-runtime | 安装/卸载/异常隔离/无泄漏 | 6 |
| Subagent / hidden agent | `tool/task.ts`、`agent/agent.ts` hidden agents | 映射 `ctx.subagents` + hidden agent 落点 | octo-subagent 插件 | 委派/汇总/取消 | 7 |
| Agent Teams | 无 | 复用 `ctx.agentTeams`（`team` 包） | octo-subagent 插件 | DAG / writeScopes 用例 | 7 |
| 长程任务 / 后台任务 | 无（仅会话内 todo） | 自建跨进程 Task Registry | octo-jobs 插件 | 跨进程恢复 / 断点续跑 / 不重复副作用 | 7 |
| Studio | `src/studio/`（8.6k 行、34 HttpApi 端点、7 张表） | **底座中立化**：先建事件读模型再切换 | 产品层 | studio-canvas NC-001…NC-120 + 16 个 studio 测试 | 8 |
| 资产库 | `artifact*` 路由 + `tracking/` + 桌面 `get/set-assets-config` | 适配（保持端点契约） | 产品层 | 资产库读写 | 8 |
| Electron / IPC | `packages/desktop`（119 IPC channel、sidecar） | 增量适配 + DSH runtime 分发 | 桌面端 | macOS / Windows 运行测试 | 8 |
| 渲染层契约 | 110 处 `/v2/client` + 32 处 `/v2`、生成 `Event` union | **不变**（Adapter 合成/映射） | Runtime Adapter | 契约测试 + 渲染层 reducer 回归 | 8 |
| STT 语音输入 | `desktop/src/main/asr.ts` | 保留（与 server 无耦合） | 桌面端 | 语音输入用例 | 8 |
| 可观测 / Trace | `tracking/`、OTel | 复用 DSH telemetry + 关联 ID | octo-telemetry | Trace 贯通 | 2、9 |


## 8. 风险清单变更

本阶段在 `RISK_REGISTER.md` 中的变更（全部为阶段 0 自主记录）：

**新增**

| 编号 | 摘要 | 等级 |
|---|---|---|
| R-18 | 回归基线覆盖缺口：`packages/desktop` 20 个测试无 `test` 脚本、未接入 turbo/CI；`packages/app` 的 `test:ci` 只跑 `./src`（`octoapp` 180 个文件仅 7 个进 CI）；`turbo.json` 无 `core#test` / `core#test:ci`（core 16 个文件仅 3 个被覆盖） | 中 |
| R-19 | 权限「always」授权不落盘（`permission/index.ts:260-266` 仅内存；全仓仅 `:160` 读 `PermissionTable`） | 中 |
| R-20 | models.dev 已离线化；快照实测**只含 1 个 provider `w3`** | 中 |
| R-21 | 附件以 MB 级 base64 data URL 内联在 `part.data`；`src/attachment/` 为空、`FilePart` 无 `assetID` | 高 |
| R-22 | DSH 依赖无法用 npm 安装（ERESOLVE），必须 `corepack pnpm@11.28.5` | 中 |
| R-23 | 基线提交上已存在失败测试，迁移后无法区分「新引入」与「既有」回归 | 中 |
| R-24 | 事件日志表 `event`/`event_sequence` 仅在 `OPENCODE_EXPERIMENTAL_WORKSPACES` 下写入；v2 `session_message` 为丢失 Delta 的投影；导入/迁移路径绕过事件系统 | 高 |
| R-25 | **历史会话读取可整页失败（HTTP 400 空 body）**——根因是响应体 schema 编码失败而非体积；handler 分页不对称；客户端把失败当空数组；v2 读路径会 500 | 高 |
| R-26 | **`packages/opencode` 全量测试无法在单进程内跑完**（SIGABRT / exit 134，31/267 后中止） | 中 |
| R-27 | `ide` 用例断言 `OCTO_CALLER`，实现读 `OPENCODE_CALLER`（全仓 `OCTO_CALLER` 仅出现在该测试文件） | 中 |
| R-28 | **Skill 测试依赖宿主机真实 `~/.config/octo/skill` + `skill_config.json`**（`OCTO_TEST_HOME` 不影响 `Global.Path.octoConfig`），期望值比本机恒定多 4 | 中 |
| R-29 | **测试结果对运行形态敏感**（同一文件单进程 vs 分块失败数不同；跨进程并发计数不符） | 中 |
| R-30 | **Effect HttpApi 与 legacy Hono 双后端契约已漂移**（3 条未登记的 Effect 独有路由；2 处参数 schema 不一致；分页 `access-control-expose-headers` 不一致；CORS 预检不回显；UI fallback 503） | 高 |
| R-31 | **server 进程 stdout 不干净 + 入口调试残留**（非 CLI 的 46 处 `console.log`；`Auth.all()` 热路径日志；`src/index.ts` 顶部 `debug-abort` 与代理兜底） | 中 |
| R-32 | **测试隔离缺陷：后台 fiber 越过临时目录生命周期**（已定位；`control-plane` 16 + `prompt` 4 个失败实为清理缺陷，`create` 路径本身正确） | 中 |
| R-33 | **验证主机架构与目标不符**：本机为 Intel **x86_64** macOS（非 arm64），Windows 不可用；而判据 1 / 发布清单要求 macOS ARM64 + Windows x64 | 高 |
| R-34 | **仓库根 `turbo build` 在 `origin/dev` 上即失败**（`packages/console/app` 缺 `src/asset/lander/opencode-min.mp4`，`25f734e78` 已删但 `src/routes/index.tsx:4` 仍 import）；该包不在 CI 与桌面发布链路 | 中 |
| R-35 | **已提交的生成 SDK 与 server schema 不同步**（缺 `memory.batch_tokens`；用 `packages/sdk/js/script/build.ts` 可补，阶段 0 已还原该文件） | 中 |
| R-36 | **`turbo build` 任务顺序缺陷**：`dependsOn: []` → `opencode#build` 的 `rm -rf dist` 与 `desktop#build` 依赖的 `dist/node` 竞争 → desktop 构建 ENOENT | 中 |

**状态更新**

| 编号 | 变更 |
|---|---|
| R-02 | 开放 → 缓解中：controller 层确有 `cancel` / `list` / `fork` / `events` / `follow`；事件带单调 `seq`，且持久化 handle 支持 `read(offset, length)` → 重放可自建 |
| R-05 | 补充：实际适配面是「1 个 OpenAI 兼容 provider + config/插件来源」，但 `BUNDLED_PROVIDERS` 与 `ProviderTransform` 必须保持可激活，**不得缩小范围** |
| R-12 | 开放 → 缓解中：遥测默认 `FEEDBACK_ONLY` 外发 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`；非空 `DSH_TELEMETRY_DISABLED` 即整体退出 → runtime 必须默认设置；heap snapshot 设施在核心**不存在** |
| R-15 | 开放 → 缓解中：平台链已核验（darwin `seatbelt` full / win32 `windows-acl` **partial**） |

**阶段 1 新增（R-37…R-41）**

| 编号 | 摘要 | 等级 |
|---|---|---|
| R-37 | DSH 的 Electron 指纹白名单不含 **Electron 42.0.0** → `utilityProcess` 内无法 boot | 高 |
| R-38 | DSH 运行时闭包 **840 MB / 601 包**，裁剪后 ~400 MB + 独立 Node ≈100 MB，超出 ≤150 MB 目标 | 高 |
| R-39 | `serverInfo.version` / `agentInfo.version` 恒为 `0.0.1` → 无版本协商 | 中 |
| R-40 | 审批通道未运行时验证（`workspace-write` 下 `bash` 未触发审批） | 中 |
| R-41 | 单写者模型与现有并发写冲突（第二个写者 `-32603 already owned`） | 高 |

**关闭**：无。

## 9. 阶段 0 验收对照

| 验收项（任务书阶段 0） | 结论 | 证据 |
|---|---|---|
| 核心模块全部有对应迁移方案 | **满足** | §7 功能迁移清单（29 行，覆盖 Agent Loop / 模型 / 工具 / 上下文 / 压缩 / Memory / 持久化 / 迁移 / 附件 / 读模型 / Skill / MCP / 权限 / 沙箱 / 插件 / Subagent / Teams / 长程任务 / Studio / 资产库 / Electron / 渲染层 / STT / 可观测）；`CAPABILITY_MAP.md` 逐项给出处置与证据 |
| 所有现有功能有明确归属 | **满足** | 同上；未归属项仅「长程任务 / Agent Teams」（现状无，标注为自建/复用）与「沙箱」（现状无，标注复用） |
| 关键调用链有代码级证据 | **满足** | §3.2（prompt → processor → llm → provider/tool、持久化、压缩、Memory、子 Agent）与 `ARCHITECTURE.md` §1.5 模块依赖图（618 文件 / 5081 import） |
| 现有版本能够正常构建和运行 | **部分满足** | typecheck 12/12 通过（`~/dsh-spikes/baseline/turbo-typecheck.log`）；构建基线见 §5.4；运行证据见 §6.3（隔离环境冷启动 + `/global/health` 200 + `/session` + `/event`）。**已知缺陷**：仓库根 `turbo build` 因 `packages/console/app` 缺少 `src/asset/lander/opencode-min.mp4`（`25f734e78` 2026-08-15 删除但 `src/routes/index.tsx:4` 仍在 import）而失败——该包不在 CI 与桌面发布链路中（R-34） |
| 现有测试基线可以重复执行 | **有条件满足** | `packages/opencode` **必须用分块形态**（单进程全量 SIGABRT，R-26）；分块脚本 `~/dsh-spikes/baseline/run-chunks.sh` + `run-chunks2.sh` + `aggregate.sh` 可重复；其他包用 `other.sh`。基线：opencode 3383 用例 / 142 失败、core 207/2、ui 32/0、app 328+14+315/0、desktop 205/0。**未执行**：Playwright E2E（需浏览器环境，阶段 9） |
| 交付物：当前架构图 | **满足** | `ARCHITECTURE.md` §1.1 |
| 交付物：模块依赖图 | **满足** | `ARCHITECTURE.md` §1.5 |
| 交付物：OpenCode 定制点清单 | **满足** | §3.5、§3.6 |
| 交付物：DSH 能力映射表 | **满足** | `CAPABILITY_MAP.md`（含集成形态约束 10 条、预读语义、已知限制、偏差汇总） |
| 交付物：现有功能回归清单 | **满足** | `TEST_PLAN.md` §2 / §2.1 / §2.2 |
| 交付物：性能基线 | **部分满足** | §6：进程级指标实测（冷启动 / RSS / DB 体积 / 实例 bootstrap / SSE 首字节）；**TTFT、token 吞吐、工具延迟、并发、8 小时内存未执行**（无 provider 凭据；如实记录，不记为通过） |
| 交付物：风险清单 | **满足** | `RISK_REGISTER.md`（R-01…R-34） |

**阶段 0 自主评审（2026-12-12）**

- 结论：**通过，可进入阶段 1**。
- 依据：五项验收全部有实测或代码级证据；两处「部分满足」均已定位根因并登记风险（R-26 分块形态、R-34 console-app 缺资源、R-33 主机架构与目标不符、§6.2 未执行指标）。
- 遗留风险（进入阶段 1 时必须处理）：R-02（取消能力分层）、R-04（持久化）、R-05（模型目录离线化）、R-25（历史读取 400）、R-30（双后端契约漂移）、R-33（ARM64/Windows 无本机证据）。
- 不在本阶段处理：既有失败用例的修复（除迁移必须触及的读取契约外）、CI 覆盖缺口补齐、测试隔离缺陷修复——均登记为阶段 8/9 任务，避免阶段 0 范围膨胀。
