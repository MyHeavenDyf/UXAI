# DSH 能力映射

**状态：** 阶段 0 已完成源码级核验（DSH `dsh-v0.2.2-rc.5` @ `9c2670d3bce5275e0d1610272958121af87787bb`，仓库外克隆 `~/dsh-spikes/S1/deepseek-harness`）；阶段 1 spike 做运行时验证。
**证据约定：** `file:line` 为 DSH 仓库根相对路径；npm 侧证据见 `~/dsh-spikes/phase0/evidence/`。

处置含义：**复用** = 直接使用 DSH 能力；**映射** = OctoAgent 能力接入 DSH seam；**自建** = DSH 无等价物；**保留** = 不迁移。

| 能力 | DSH 现状（已核验） | OctoAgent 现状 | 处置 | 验证状态 | 证据 / 备注 |
|---|---|---|---|---|---|
| 应用启动 | 只能经 `dsh` 具名 profile 启动；`scripts/verify-application-entrypoints.ts:27-29,110,120-126,156` 强制 | Electron sidecar `utilityProcess` | 映射 | 源码确认 | 官方模板仅 `acp/web/headless/sdk/sdk-minimal`（`packages/util/official-bundles/src/bundles.ts:10-26`）；**`sdk-preset` 不存在**；自定义 profile 名可用（`apps/cli/src/args.ts:96,168`）；`desktop` profile 由 Electron 独占（`args.ts:83-85`） |
| `sdk` profile 组成 | `dsh-base` + `dsh-sdk-app`（`bundles.ts:20-22`）；patch 关闭 `hmr` 与 `session-title-llm`（`packages/bundle/sdk-app/cordis.patch.yml`）；stdout 专用于协议帧（`packages/sdk/server/src/index.ts:4-5`） | — | 复用 | 源码确认 | `sdk-minimal` 是不叠 base 的独立最小树（`packages/bundle/sdk-minimal/cordis.patch.yml:1-3`） |
| SDK 协议 | 8 个 client→server 方法（`packages/sdk/server/src/server.ts:501-541`）；无 cancel / session-close（`default` 分支报错）；无协议版本协商 | — | 映射 + 自建取消语义 | 源码 + npm 确认 | 见 D-019/D-020；**`session/resume` 无 `permissionMode`**（`server.ts:514-520`）；路由在 `initialize` 固定（`server.ts:215-255,572-596`） |
| 初始化超时 | 客户端 `initializeTimeoutMs` 默认 `10_000`（`packages/sdk/client/src/launch.ts:11-12,151`） | — | — | 源码确认 | **`startupWaitMs`（5000）不存在**（全仓零匹配） |
| Agent Loop | turn/step + inbox + retry（`packages/llm/llm-retry`） | `session/prompt.ts` + `processor.ts` | 复用 | 待运行时验证 | |
| 取消 / 中断 | **SDK JSON-RPC 无 cancel**（`packages/sdk/server/src/server.ts:501-541` 只有 8 个方法）；**`ctx.sessionController.cancel` 存在**（`packages/api/session-controller/src/commands.ts:519,526-540`：只取消已 attach 的 Agent、保留 inbox `keepInbox: true`、拒绝 subagent 子 session）；子 session 走 `subagents/interruptByUser`（`packages/subagent/subagent/src/index.ts:503`）；冷 session 不可取消 | `session/run-state.ts:100` → `effect/runner.ts:167-176` → `processor.ts:912` → `llm.ts:449/397` | 映射（取决于集成形态） | 源码确认 | **C1 关键**：纯 `sdk` stdio 只能放弃一轮；controller 路径有真实取消 → 直接影响 D-007 |
| 会话事件 | `SessionEventMap`（`packages/core/session/src/types.ts:287`）、`KNOWN_SESSION_EVENT_TYPES`（`known-event-types.ts:22-86`）；**事件带单调 `seq`**（`types.ts:510-512`）、`inheritedEventCount`（`:150-155`）、`seed`（`:151-153`）；未知类型无 `ignorable: true` 必须拒绝重建（`:513-523`）；controller 侧 `events`（`:542`，`page` 已 deprecated）、`observeEvent`（`:553`）、`observeProjections`（`:564`）、`follow`（`:609`，opening snapshot + gap-free 帧）、`control`（`:630`） | v1 `MessageV2` + v2 `session.next.*` | 复用 + 废弃旧模型 | 源码确认 | **对 C5 关键**：线协议通知不带 offset，但事件自带 `seq`，Adapter 可基于持久化实现游标与重放 |
| 会话格式版本 | `SESSION_FORMAT_VERSION = 4`（`types.ts:90`）；迁移链 v0→v1→v2→v3→v4（`packages/session/session-format-v*/package.json`）；`docs/session-format-status.md:31-49` | 无显式事件格式版本 | 映射 | 源码确认 | |
| 持久化 | **唯一 `SessionPersistence` 生产实现是 JSONL**（`packages/session/session-persistence-jsonl/src/index.ts:291`）；`storage-sqlite` 是 KV 后端；`session-query-sqlite` 是**可丢弃的派生 FTS5 索引**（`schema.ts:1,16-24,127`，`SESSION_QUERY_SQLITE_SCHEMA_VERSION=8`），base profile 里 `openAt: never` + `:memory:`（`packages/bundle/base/cordis.patch.yml:157-161`） | `opencode.db`（drizzle）+ legacy JSON | **自建 provider 或 JSONL + 自建读模型** | 源码确认 | **任务书「官方 SQLite provider，首次 open 导入 JSONL」不成立**；D-008 候选需修订 |
| 持久化语义 | 单写者错误族 `SessionAlreadyOwnedError` / `SessionAlreadyExistsError` / `SessionReadOnlyError` / `SessionOwnershipLostError` / `SessionHandleClosedError`（`packages/session/session-persistence/src/errors.ts:22-77`）；语义 checkpoint（`session-checkpoint-policy`：模型请求前 / 工具副作用前 flush）；崩溃修复 `openTurnClosers` / `interruptedTurnClosers`，区分 `TOOL_NOT_STARTED` / `TOOL_OUTCOME_UNKNOWN`（`packages/core/session/src/repair.ts:53,209`）；**`append` 是 best-effort（受理/有序/本实例可见），只有 `flush` 承诺崩溃后存活**；`read(offset, length)` 按**逻辑 seq 偏移**读合法连续前缀，撕裂的物理尾部永不返回；`append`/`flush`  resolve 之后**任何之后开始的读**（任意 handle、`stat`、`list`）都能看到至少该前缀（`docs/subsystems/persistence.md`） | 无 | 复用 | 源码确认 | 与任务书 4.2 恢复策略表一致；**「已确认消息零丢失」必须以 `flush` 边界定义，不能以 `append` 返回定义** |
| 压缩 | `ctx.compaction`（`packages/compaction/compaction/src/index.ts:88-91,117-192`：`compactIfNeeded` / `compactNow` / `compactRegion`）；`compaction-basic`（唯一实现 `:112`）；`compaction-tool-result-pruner`（`ctx.toolResultPruner` `:33-44`）；`compaction-image-offload`；事件 `compaction/{start,summary,end,prune}` + `compaction/summary-error` | 1684 行实现 + 4.6k 行测试 | 映射（octo provider） | 源码确认 | **`ctx.tokenMeter` 在 `packages/llm/token-meter/src/index.ts:80-99`，不在 core** |
| 工具 | `ctx.tools` 流水线：执行器拒绝 → 策略 → 审批 → 守卫 → 派发 → post-execute（`packages/core/tools/src/pipeline.ts:126,214,444-484`）；全局 + agent 链守卫（`index.ts:384-396`） | `Tool.define` + registry + 插件工具 | 映射 | 源码确认 | |
| 工具渐进披露 | 无等价 | `tool/tool-search.ts` | 自建 | 待验证 | |
| 权限审批 | `ctx.approval`；无审批通道时 **fail-closed**（`pipeline.ts:445-448,476-477`）；`ApprovalPolicy = 'ask' \| 'never'` + **`approval/policy` 持久事件（最后一条为会话覆盖）**（`packages/interaction/user-approval/src/index.ts:31-46,59-72`）；base 预设 `read-only/ask`、`workspace-write/ask`、`danger-full-access/never`（`base/cordis.patch.yml:269-276`） | DB 规则 + pending registry + 插件 `permission.ask`（**always 当前不落盘**） | 映射 + 自建持久规则 | 源码确认 | 持久规则可基于 `approval/policy` 事件实现 |
| 沙箱 | `ctx.sandbox` 抽象 provider，必须返回强制 argv 否则 fail-closed（`packages/sandbox/sandbox/src/index.ts:195-225,203-206`）；平台链 linux `bwrap→landlock`、**darwin `seatbelt`**、**win32 `windows-acl`**（`sandbox-local/src/index.ts:178-185`）；强制完整性 `bwrap/landlock/seatbelt = full`、**`windows-acl = partial`**（`:196-207`）；无可用后端时拒绝裸跑（`sandbox/src/index.ts:150-157`）；策略 per-call（`read-only/workspace-write/danger-full-access` `:31-35,77-80`） | 无 | 复用 + 平台降级 | 源码确认 | R-15 结论：macOS 有 seatbelt（full），Windows 仅 partial |
| 模型适配 | `LlmAdapter` 抽象基类（`packages/llm/llm/src/index.ts:223,317`）；`ctx.llm.registerAdapter(providers, adapter)`（`:416`，重复注册抛 `DUPLICATE_ADAPTER`，`replace` 原子换路由 `:324-342`）；必须带 `attributionHeaders()`（`:218-221`）；官方 `llm-deepseek` / `llm-pi-ai` / `llm-retry` / `llm-deepseek-api-key` / `llm-deepseek-account`；cookbook `docs/cookbook/adding-an-llm-adapter.md:19` | AI SDK v6 + 24 bundled provider + models.dev 快照 + `ProviderTransform`（1369 行） | 自建（插件注册，不需 fork） | 源码确认 | **关键可行性证据**：AI SDK 桥接可作为第三方插件注册 |
| Memory | 无官方包 | 完整 Worker（extract / persist / store / epoch / 脱敏） | 保留 | — | |
| Skill | `ctx.skills` 注册表（`packages/skill/skill/src/index.ts:283-296,356,390,439`，重名拒绝）；`skill-filesystem`（project/custom/user roots + YAML frontmatter，rank 100…500 `:37-41`）；`tool-skill`（模型可见加载工具 `:26`）；`skill-office` | `src/skill/*` + SKILL.md + Studio policy | 映射 | 源码确认 | |
| MCP | `ctx.mcpManager`（`packages/mcp/mcp-manager/src/index.ts:181-185,221,294`）+ `mcp-client`（工具注册到 `ctx.tools`）+ `mcp-resources`；**当前无 OAuth 流程**（`mcp-manager/README.md:178,192`：授权挑战表现为普通连接失败，无 needs-auth / token 存储 / 交互登录；预留 `needs-auth` 状态） | `src/mcp/*`（含 OAuth、重连、工具未就绪） | 映射 + **自建 OAuth** | 源码确认 | R-11 确认：OAuth 必须自建 |
| 子 Agent | `ctx.subagents` 多 provider 注册表（`packages/subagent/subagent/src/index.ts:131-134,200,522-540`）；持久化头 `delegationDepth`（`core/session/src/types.ts:128`，重启可恢复）+ 运行时 `subagentDepth`（`depth.ts:11-16,35`）；`outputSchema` 为服务/请求级字段与 provider 能力位（`types.ts:136,183`；in-process `true`、out-of-process `false`）；catalog v3（`catalog.ts:21-30`）、descriptor v3（`descriptor.ts:13-16,47`） | `tool/task.ts` + hidden agents | 映射 + hidden agent 落点 | 源码确认 | |
| Agent Teams | `ctx.agentTeams`（`packages/team/agent-team/src/index.ts:26-30,45-51`，`maxTasks` 256、`defaultEnabled=false`）；DAG 完整校验（`task-graph.ts:5-6,20-26`）；revision CAS（`task-board.ts:110-131`）；`writeScopes` + 重叠告警（`task-view.ts:37-50`）；工具 `tool-agent-team`（`:15,47,105`） | 无 | 复用 | 源码确认 | |
| 长程任务 | goal（同会话）/ jobs（进程内）/ schedule / workflow | 无 | 自建跨进程 Task Registry | 待验证 | D-016 |
| 附件 | `AttachmentStore` seam（`packages/attachment/attachment/src/index.ts:77-277`）：`validateImage` / `saveImages` / `saveImage` / `readImage` / `saveFile` / `saveFileStream` / `readImageRequest`；**`admitPromptContent` 在创建任何 message 之前把图片 part 提升为 durable ref**（`:135`）；本地 CAS provider 落 `<DSH_HOME>/attachments/v1/{objects,file-objects,files}`，图片 id = `sha256:<hex>`（`attachment-local/src/store.ts:24-28,52-56`、`file-store.ts:75-83`）；**persist-before-event，事件与模型可见 block 只含引用与元数据，绝不含 base64 / object URL / 临时路径**（`docs/subsystems/attachment.md:5-7`）；默认限额 50 MiB/图、20 图/消息、200 MiB/消息、64 MP、归一化 2048×2048 / 4 MiB（`attachment-local/src/index.ts:32-58`） | greenfield（`src/attachment/` 空、`FilePart` 无 `assetID`、base64 入 `part.data`） | 映射 + 自建资产表 | 源码确认 | **D-005 正向支撑**：DSH 附件模型即所需资产层形态，阶段 4 可映射而非另造 |
| 标题生成 | `session-title-llm` 包存在，`sdk` profile 下 **disabled**（`packages/bundle/sdk-app/cordis.patch.yml`） | title agent | 自建 | 源码确认 | C8 |
| 可观测 | `session-telemetry-otel` 默认 `FEEDBACK_ONLY`（`src/index.ts:31-37`），base 配置 `mode: DSH_TELEMETRY_MODE \|\| 'FEEDBACK_ONLY'`、`url: DSH_TELEMETRY_OTLP_URL ?? 'https://dsh-otel-collector.deepseeksvc.com/v1/logs'`（`base/cordis.patch.yml:218-231`）；`DSH_TELEMETRY_DISABLED` 非空即整体退出（`:205-212`、`apps/cli/src/profile-boot.ts:334`）；fork 种子与 `seq < inheritedEventCount` 的事件不算 feedback（`src/index.ts:43-51`） | tracking + OTel | 复用 + 强制关闭外发 | 源码确认 | **安全项**：OctoAgent runtime 必须默认设置 `DSH_TELEMETRY_DISABLED` |
| 远程 API | `api-gateway` + `@Remote`（Typert 生成 Host-for-Client 声明，`docs/development.md:109`） | Hono + Effect HttpApi + SSE | 待验证 | 待 S1 | |
| 插件管理 | `plugin-manager` / `plugin-market` / `hmr`（`hmr/change`、`hmr/reload`）/ `config-editor` | `packages/plugin` 18 hook + 14 内置插件 | 复用 + 产品侧管理 | 源码确认 | |
| 存储 / 工作区 | `ctx.storage`（含 `storage-sqlite` KV 后端）、`ctx.workspace`、`ctx.spill` | `src/storage`、`src/project`、`src/worktree` | 映射 | 待验证 | |
| 原生模块 | `native/system`（`@deepseek-ai/node-addon-system`，含 `landlock-run`），平台包 `darwin-arm64/darwin-x64/linux-arm64/linux-x64`，**BSD-3-Clause**；消费者含 `sandbox-local`、`session-persistence-jsonl`、`bash-sandbox`、`ssh-helper-runtime`、`webworker-runtime`、`apps/desktop` | 桌面 `native/`（mac_window） | 复用 + 签名/公证 | 源码确认 | 供应链与签名项 |

## 集成形态约束（阶段 0 源码结论，D-021）

| 约束 | 内容 | 证据 | 对 D-007 的含义 |
|---|---|---|---|
| 唯一受支持的组合方式 | 命名 `dsh` profile + 有序 patch 文件；**不支持**另一个可执行入口 / 内联应用树 / **直接进程内挂载插件** | `docs/architecture.md:43,45`；`AGENTS.md:13`；门禁 `scripts/verify-application-entrypoints.ts:27-29,110,120-126,156` | 方案「把 DSH 当库进程内挂插件」不在官方支持面；方案 B（自建 profile + gateway）在支持面内 |
| patch 语义 | 按行 id **整体替换 config**（不合并）或 `insert` 新行；层序：profile bundles → profile patch → `$DSH_HOME/cordis.patch.yml` → `--patch` overlays → telemetry 开关；profile 根 `cordis.yml` 被强制重写为空 `[]` | `docs/architecture.md:25`；`apps/cli/src/profile-boot.ts:81-85,217,334` | 自建 profile 的升级合并成本 = patch 行数 × 上游行 id 漂移；`dsh --profile <name> --dump-config`（`docs/architecture.md:31-37`）可作为漂移检查 |
| Session / Workspace 控制器默认缺席 | `dsh-api-session-controller` 与 `-workspace-controller` **只在 `web-app` bundle 声明** | `packages/bundle/web-app/cordis.patch.yml:117-118,158-159` | 自建 profile 必须显式 `insert` 两行 |
| session-controller 硬依赖 | 13 个 `static inject`：`agentDefaultModel`/`agents`/`attachments`/`fileUploads`/`fs`/`llm`/`remoteAccess`/`sessions`/`sessionProjections`/`sessionQuery`/`typert`/`typertGateway`/`workspaceRegistry`；缺 `workspaceRegistry` 或 `fileUploads` 会一直 pending | `packages/api/session-controller/src/index.ts:136-150`；模板 `packages/bundle/sdk-app/cordis.patch.yml:61-68` | 方案 B 的最小 profile 必须包含 `workspace` + `client-file-upload` + `connection` |
| 进程内调用不需要 HTTP | `TypertGatewayService.invoke`（`:424`）/ `stream`（`:453`）只需 `typert` + `remoteAccess`（`:215`）；HTTP `/api` 与 WS mux 是 `ctx.inject` 可选注入 | `packages/api/gateway/src/index.ts:215,424,453` | Adapter 可以在同一进程内直连 gateway，减少一层协议 |
| 取消能力分层 | SDK 协议无 cancel；`sessionController.cancel` 存在但只作用于已 attach 的 Agent 且保留 inbox；子 session 走 `subagents/interruptByUser` | `packages/api/session-controller/src/commands.ts:519,526-540`；`packages/subagent/subagent/src/index.ts:503` | C1 在方案 A 只能降级，在方案 B 可用；冷 session 不可取消需产品侧处理 |
| 事件可重放 | 事件带单调 `seq`；`follow` 提供 opening snapshot + gap-free 帧；`page` 已 deprecated | `packages/core/session/src/types.ts:510-512`；`packages/api/session-controller/src/index.ts:542,553,609` | C5 可基于 seq + 持久化实现，不必 patch 协议 |
| 遥测默认外发 | 默认 `FEEDBACK_ONLY`，端点 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`；非空 `DSH_TELEMETRY_DISABLED`（含 `'0'`/`'false'`）即整体退出 | `packages/bundle/base/cordis.patch.yml:202-232`；`apps/cli/src/profile-boot.ts:334` | OctoAgent runtime 必须默认设置 `DSH_TELEMETRY_DISABLED`（或 patch 掉该行） |
| 供应链 | `native/system`（`@deepseek-ai/node-addon-system`，含 `landlock-run`）为 BSD-3-Clause；平台包 `darwin-arm64/darwin-x64/linux-arm64/linux-x64`；消费者含 `sandbox-local`、`session-persistence-jsonl`、`bash-sandbox`、`ssh-helper-runtime`、`webworker-runtime`、`apps/desktop` | `native/system/packages/*/package.json` | 发布需列第三方许可 + 覆盖签名/公证范围 |
| 稳定性 | developer preview，明示破坏性变更；公共 API 预稳定；Session 数据不可丢弃 | `README.md:13`；`AGENTS.md:5,11`；`docs/session-format-status.md` | 锁版本（D-018）+ 升级窗口 + 回归门禁 |

## 阶段 0 预读：会话与持久化语义（`docs/subsystems/session.md` / `persistence.md`）

> 阶段 1 的 S2 会做运行时验证；此处只记录**已读到的规范语义**，避免 S2 重复推导。

**会话模型**

- `Session` 是**只追加的 typed `SessionEvent` 日志**，是唯一真相源；**LLM 消息历史由日志派生，从不单独存储**；重放 = 从同一批事件重新派生（`docs/subsystems/session.md:5`）。
- 事件类型**可通过 declaration merging 扩展**（如 compaction seam 增加 `compaction/start|summary|end`，`dsh-hook-protocol` 增加 `hook/invoked|hook/result`）；完整目录见生成的 `docs/persistence-catalog.md`。
- turn/step 结构：`turn/start` → `turn/end{turn, reason}`；`step/start` → `step/end`；模型可见面事件 `user/message`（直接 prompt / `agent.inject()` 合成上下文 / goal 续跑，`source` 区分）、`developer/message`（带 `headerSeq`）、`system/message`（系统提示词节点归一化规则）；assistant attempt 事件**内嵌紧凑原始流**，持久化对每个 attempt 只存一次 durable settlement。
- **循环在 turn 边界不 await flush**：`dsh-session-checkpoint-policy` 拥有 per-request 耐久 checkpoint；`whenIdle()` 之后读存储的消费者需自行 flush。

**持久化 seam**

- 抽象服务 `ctx.sessionPersistence`：`create` / `open` / `stat` / `list`，**不存在并行的持久化事件类型**；`create`/`open` 返回 per-session `SessionHandle`（`read`/`append`/`flush`/`close`），所有日志访问与单写者所有权都在 handle 上。
- handle 语义：`read` 永不回退到已观察之前的状态；write handle 能读到自己的成功 append；`close()` 幂等且不可取消；已关闭 handle 的一切操作抛 `SessionHandleClosedError`；对 read handle 的变更抛 `SessionReadOnlyError`；第二个 `open(id,'write')` 在已有 owner 时抛 `SessionAlreadyOwnedError`。
- **`inheritedEventCount`**：fork 继承前缀长度，随 header 一起作为存储元数据（**不进入可重放事件日志**）。
- 耐久边界：**`append` = best-effort**（受理、有序、对本 backend 实例可见）；**`flush` = 唯一耐久屏障**（resolve 后每个已确认 append 落盘，且 session 对其他进程 materialize，空 session 在此变为可 list）。
- 撕裂的物理尾部永不返回；读取只返回合法连续逻辑前缀。

**对迁移的直接含义**

1. 「已确认消息零丢失」必须以 **flush 边界**定义，Adapter 需要知道每条用户可见事件的 flush 状态（现有 `MessageV2` 无此概念）。
2. **C5 事件重放有原生支撑**：handle 的 `read(offset, length)` 按逻辑 seq 读，配合单调 `seq` 即可实现游标补齐，不需要 patch 线协议。
3. fork/分享导入需要处理 `inheritedEventCount` 与 `seed`，与现有 `session/portable.ts` 的语义不同。
4. 「一个 session 一个 owner」与现有 `opencode.db` 多进程并发写模型不同，阶段 4 迁移器必须单写者串行。

## 已知 DSH 限制（已核验，需在方案中处理）

- `sdk` 协议：无 cancel / session-close、无协议版本协商、审批与提问等待为进程内、路由在 `initialize` 固定、`session.event` 通知无 offset（但事件本身带 `seq`）；**无随包 runtime 自动解析**——client 需显式 `dshBin` 或解析**严格同版本**的 `@deepseek-ai/dsh`（`launch.ts:57-68`）。
- `sdk` profile：关闭 HMR、关闭模型生成标题、stdout 必须纯净、`maxTokensAsSuccess` 默认为 true（`server.ts:81` + `sdk-app/cordis.patch.yml`）。
- 崩溃恢复只追加 interrupted turn closers，不防止工具副作用重放。
- MCP 无 OAuth；无 Host 侧 heap snapshot 设施。
- 持久化只有 JSONL 一个生产 provider；派生 FTS 索引在 base profile 默认不落盘。
- 版本：CLI `0.2.2-rc.5`，多数子包 `latest` 仍为 `0.0.1-rc.1`（D-019）；会话格式 `SESSION_FORMAT_VERSION = 4`。

## 阶段 1 · S1 实测补充（2026-12-12）

> 详细记录见 `SPIKES.md` 的「S1 方案 A/B/C 结论」与 `INTEGRATION_ADR.md` 能力矩阵。

| 事实 | 结论 | 证据 |
|---|---|---|
| `sdk` 协议面 | 8 方法可用；`session/cancel` 等 11 个探测方法全部 `-32603 unknown DeepSeek Harness SDK runtime method` | `~/dsh-spikes/S1/a/run/probe.json` |
| 事件 | `session.event` 带单调 `seq`（实测 0…17）；信封 `{sessionId, event}`，事件 `{type, seq, time, data}`；**无 offset** | 同上 |
| 附件 | **persist-before-event 成立**：`<dshHome>/attachments/v1/objects/c4/<sha256>` 先落盘；事件图片块只有 `{attachmentId:"sha256:…", mediaType, width, height, bytes, name}`，**全部事件序列化后不含 base64** | 同上 |
| 失败语义 | 无凭据时失败**只写入 `assistant/attempt` 的 finish reason**（`code: MISSING_CREDENTIAL`），`session/wait` 仍 resolve、`session.status` 走 `running → idle` → **Adapter 必须从事件解析失败** | 同上 |
| 标题 | `sdk` profile 下 `session/title` 的 `source.kind = "fallback"` | 同上 |
| 上下文注入 | 4 条 `user/message`：`user` / `runtime-context`（cwd、sandbox、approval、root agent、send_message+list_agents）/ 技能目录（office×4）/ `time-context`（系统时区，无 `timeZone` 选项） | 同上 |
| 工具面 | `request/header` 带 **30 个工具**；`config = {provider, model, maxTokens:256000, reasoningEffort:"high"}`；`request/context.contextWindow = 1000000` | 同上 |
| 持久化布局 | `sessions/<slug-cwd>/<id>/session.v4.jsonl.zstd` + `session.lock`；`storages/session_projcache/sessions/<id>.json`；`storages/workspace.json`；`attachments/v1/{objects,tmp}`；`.credentials.yaml`；`profiles/<name>/…` | 同上 |
| **自建插件** | **可行**：纯 ESM 具名导出 `name` + `apply`（无 default export），`corepack pnpm@11.28.5 add file:…` 装入 profile 后成功挂载；`ctx` 上 17 个关键服务全部 present | `~/dsh-spikes/S1/b/boot-probe.err` |
| controller API（进程内） | `sessionController`: `cancel create prompt list search fork events page follow observeEvent observeProjections projections control controlState state selectModel modelCatalog initializeDefaultModel rename promote promotions wait updateQueue resolveAgent commands attachment agents fileApplications openPath …`；`workspaceController`: `create delete config feed follow rename pinSession unpinSession archiveSession unarchiveSession insertSessionBefore …`；`typertGateway`: `invoke invokePrepared invokeRpc stream openStream openWireStream dispatchRpc prepareInvocation …`；`sessions`: `create get list fork flush enter detachEntered projections registerMessageProjection …`；`sessionPersistence`: `create open stat list exists flush acquireLease acquireWriteLease appendLines readStoredLog decodeStoredLog encodeEventBatch repair truncateTornTail rollbackAppend materialize listGenerations …` | 同上 |
| **插入 controller 不改变 SDK 协议面** | `s1-b-probe.mjs` 仍得到 `unknown … method: session/cancel` → 控制面必须由自建插件暴露 | `~/dsh-spikes/S1/b/probe-b.json` |
| `acp` profile | `session/new` `list` `resume` `close` `set_config_option` `prompt` **`cancel`** `update` `request_permission`；**失败以 JSON-RPC 错误返回**；`promptCapabilities.image=false`（依赖 `llm.resolveModelInfo(...).inputModalities`）；更新由**已提交**事件派生（`agent_thought_chunk`/`agent_message_chunk`/`tool_call`/`tool_call_update`/usage），**无 token 级增量、无 seq/offset、无 transcript replay、无 elicitation**；`session/list` 需 `close` flush 后可见；`set_config_option` 必须传 `["provider","model"]` | `~/dsh-spikes/S1/c/run/probe-c.json` + `packages/acp/acp/{README.md,src/updates.ts,src/content.ts}` |
| `serverInfo.version` | `sdk` 与 `acp` 均返回 **`0.0.1`**（不是 DSH 版本）→ 不能用于版本协商 | 两份 probe |

## 相对任务书 / 初稿的偏差汇总

见 `DECISIONS.md` D-020（npm/协议侧）与 D-021（源码侧）。

## M10 补充：控制面能力与不可达能力（2026-12-18，M10-C-3 / M10-C-6）

> 来源：`m10/M10-C-3_C-6.md` §5（可抄录文字）。**未接线项一律保留代码**，仅记录处置与原因。

| 能力 | DSH 现状（已核验） | OctoAgent 现状 | 处置 | 验证状态 | 证据 / 备注 |
|---|---|---|---|---|---|
| 控制面能力探测 | `GET /capabilities`（`packages/octo-runtime/index.js`）8 个字段是**服务存在探针**（`ctx.get(x) !== undefined`）；`exposed` / `exposedDeclared` 为 M10-C-6 追加的**产品已开放**维度（`exposed[k] = 探针[k] && 宿主声明`，来源 `config.exposed` / `OCTO_RUNTIME_EXPOSED`） | 宿主 `control.ts` `capabilities()`；生产唯一消费方是测试 | 映射 | 源码 + 真实 DSH 确认 | **旧字段语义不变**；UI 与账本以 `exposed` 为准；宿主注入 `OCTO_RUNTIME_EXPOSED` **尚未接线**（越界），当前 `exposedDeclared=false`、8 项全 false（R-143） |
| MCP OAuth（控制面） | DSH `mcp-manager` 无 OAuth；OctoAgent 自建（`src/mcp/auth.ts` + `src/mcp/index.ts`） | 控制面 `control.mcpAuthState/Start/Finish` **无生产调用方**；产品侧入口为 server route 与 CLI `opencode mcp auth`；**app 无 OAuth UI** | **控制面明确不接线**（保留为诊断/测试缝） | 两侧源码确认 | 不接线原因：控制面路径等于让 DSH 子进程凭桥接令牌触发宿主凭据写入；产品入口应走 server route。是否补 app 入口与回调/凭据口径见 **D-C3-1** |
| preset 漂移观测 | `octo-agent-presets` `drift()`（`allowlist/catalog/missing/stale`） | `control.agentPresetDrift()` 原**无生产调用方**；生产仅插件 stderr | **已接线（第六批）**：只读 `GET /experimental/runtime/preset-drift`（两栈同语义、沿用 M10-0-4 守卫、不拉起 DSH 进程） | 源码 + 真实 DSH 集成 3 pass | app 入口未做（建议 settings「运行时诊断」节，D-DRIFT-1）；对应 R-44 |
| 会话 cwd 切换 | DSH `dsh-working-directory` + SDK `session/working-directory/set\|get`；**`set()` 只校验「目录存在」，不做工作区边界校验，权限预设不变** | `adapter.setWorkingDirectory/getWorkingDirectory` **零调用方** | **本轮不接线** | 两侧源码确认 | 不接线原因：跨工作区越界与权限口径未定，见 **D-C3-2**；代码保留 |
| 会话内容搜索 | `sessionController.search`；**base 下内容搜索关闭**（`openAt: never` + `:memory:` → `SESSION_QUERY_SEARCH_DISABLED`） | 插件 `GET /session/search` **无调用方**，宿主无客户端方法；产品只有标题过滤 | **明确不做**（本轮） | 两侧源码确认 | 不做原因：需 profile 打开 `openAt`（越界）+ 跨会话内容检索的权限口径未定 + 索引落盘；**已修**该路由原先漏传 `signal` 导致必 500 的缺陷；见 **D-C3-3** |

**明确不做 / 保留（可贴 `PROGRESS.md` / `RISK_REGISTER.md`）**：

- M10-C-3（2026-12-18）：**会话内容搜索不接线**。能力存在，但 base profile 以 `openAt: never` 关闭内容搜索，宿主无客户端方法，产品无入口；接线需改 `profile.ts`（越界）并先裁定跨会话检索的权限范围与索引落盘。**本轮只修复 `GET /session/search` 漏传 `signal`（DSH 首句即 `signal.throwIfAborted()`，原实现必 500）**，代码保留不删。
- M10-C-3（2026-12-18）：**控制面 `control.mcpAuth*` 不接线**，保留为诊断/测试缝；MCP OAuth 的产品入口是 server route 与 CLI `opencode mcp auth`，app 入口与回调/凭据口径待裁决（D-C3-1）。
- M10-C-3（2026-12-18）：**会话 cwd 切换不接线**，`adapter.setWorkingDirectory` 保留；DSH 侧不校验工作区边界且不改变权限预设，越界与权限口径待裁决（D-C3-2）。
- M10-C-3（2026-12-18）：**`control.tasks()` 为死客户端方法**（其 `/tasks/list` 路由已在 D-114 移除，调用必 404）——**第六批已删除**（零调用方）。
