# 决策日志

格式：**背景 / 候选 / 结论 / 影响 / 复审条件**。状态：`已定` / `待决策` / `已推翻`。

---

## 已定

### D-001 基线分支

- 背景：需要在不影响 `dev` 的前提下开展长程改造。
- 结论：使用 `exp/harness-base-switch`，基于 `origin/dev` @ `ea7f75d0a`。
- 影响：任务书 V1.0 建议的 `feat/deepseek-harness-runtime-migration` 不再使用。
- 复审条件：无。

### D-002 采用任务书 V1.1

- 背景：V1.0 隐含「DSH 可作为稳定 SDK 嵌入」的前提未经验证；现状盘点、契约、度量、工程管理不足。
- 结论：以 V1.1 为准，V1.0 保留作历史参考。
- 影响：阶段 1 增加 spike 与 No-Go 门禁；阶段 8 增加 Studio 中立化；多处「建设」改为「映射 + 补缺」。
- 复审条件：阶段 1 结论可能推翻部分范围。

### D-003 默认不 Fork DSH

- 背景：DSH 处于 developer preview，破坏性变更预期明确。
- 结论：扩展顺序为 patch 文件（profile 组合）→ 自建插件 → 上游 PR → 受控 patch（需 ADR 批准）。禁止无记录地长期维护改动过的 DSH 核心源码。
- 影响：任何 patch 必须记录原因、影响面、升级合并责任、移除条件。
- 复审条件：阶段 1 若判定必须 patch 才能满足关键能力，需新决策记录并经人工评审。

### D-004 产品层契约保持不变

- 背景：渲染层 `packages/app/octoapp` 有 110 处 `@opencode-ai/sdk/v2/client` + 32 处 `/v2` 导入，事件扇出由生成 `Event` union 驱动；server 约 20k 行。
- 候选：(a) 保持 HTTP + SSE + 生成 SDK 契约，Runtime Adapter 置于其后；(b) 新建统一 IPC Runtime Contract 并改造渲染层。
- 结论：(a)。SDK 重新生成仍走 `packages/sdk/js/script/build.ts`。
- 理由：渲染层事件 reducer 与 part 分类是硬编码契约，重写风险远高于适配；Adapter 可以合成/映射缺失事件。
- 影响：阶段 8 为「适配」而非「重写」；Studio board 的裸 fetch 契约与 `studio-session-data.ts` 镜像 store 需单独收敛。
- 复审条件：阶段 2 若发现契约无法兼容（例如事件语义冲突），需重新决策并评估渲染层改造范围。
- 证据：`docs/goal/deepseek-harness-migration/PHASE0_REPORT.md` §3（耦合点清单）；`packages/sdk/js/script/build.ts`（54 行，Effect HttpApi → openapi.json → `@hey-api/openapi-ts`）。
- 状态：已定（阶段 0 自主确认，2026-12-12）。

### D-017 任务书 V1.1 文件缺失时的规范基线

- 背景：`README.md` / `EXECUTION_PROMPT.md` / `DECISIONS.md` 均引用 `docs/goal/OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书 V1.1.md`，但仓库中只存在 **V1.0**（`docs/goal/OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书.md`，1478 行，标题写明「版本：V1.0」）。全仓检索 `附录 C` / `13.3` 仅命中迁移文档包（`SPIKES.md`、`INTEGRATION_ADR.md`、`EXECUTION_PROMPT.md`、`README.md`），未命中任何任务书正文。
- 候选：(a) 停下等待补充 V1.1；(b) 以 V1.0 正文 + 迁移文档包中已落地的 V1.1 派生内容（阶段划分、S1–S6 spike 卡、C1–C8 能力清单、附录 C 五条 No-Go 判据、13.3 人工决策清单）作为规范基线，并在所有引用处标注来源。
- 结论：(b)。
- 理由：V1.1 相对 V1.0 的增量内容已经以结构化形式落在 `SPIKES.md`（S1–S6）、`INTEGRATION_ADR.md`（附录 C 五条判据 + 四方案）、`EXECUTION_PROMPT.md`（13.3 决策清单、阶段要点）中，足以执行；缺失的只是散文正文。等待补充会违反「禁止提问/不得因困难而停」。
- 影响：所有阶段验收以「V1.0 正文 + 迁移文档包」为准；附录 C 判据以 `INTEGRATION_ADR.md` 的五条为准；13.3 决策清单以 `EXECUTION_PROMPT.md` §1 为准。若后续补入 V1.1 原文，需做一次差异复核（尤其第 9 章性能数值与第 12 章 patch 边界）。
- 复审条件：V1.1 原文出现时。
- 证据：`ls docs/goal/`（仅 2 个 md + 1 个目录）；`grep -rl "附录 C" --include="*.md" .` 输出仅 3 个迁移文档；`docs/goal/OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书.md:3` 「**版本：** V1.0」。

### D-018 锁定 DSH 版本

- 背景：阶段 0 要求锁定 DSH 版本（npm 版本 + commit），所有 spike 与实现必须使用同一版本。
- 候选：(a) npm `latest` = `0.2.2-rc.5`；(b) npm `alpha` = `0.3.0-alpha.1`（= 仓库 master HEAD）；(c) 旧 `0.2.1-rc.5`。
- 结论：锁定 **`@deepseek-ai/dsh@0.2.2-rc.5`**，对应 git tag `dsh-v0.2.2-rc.5` = commit `9c2670d3bce5275e0d1610272958121af87787bb`。
- 理由：`latest` 与 `next` dist-tag 均指向 `0.2.2-rc.5`，是官方当前推荐版本；`0.3.0-alpha.1` 为 alpha，破坏性变更风险更高且未进入 `latest`；DSH 仍处 developer preview，锁版本是 R-01 的唯一有效缓解。
- 影响：所有 spike、Adapter、插件、随包 runtime 必须固定 `0.2.2-rc.5`；升级必须走「升级窗口 + 回归门禁」，并重跑受影响的 spike。
- 复审条件：出现 P0 级缺陷只能在更高版本修复，或阶段 1 结论要求更高版本能力（如 C1 取消在更新版本中已提供）。
- 证据（2026-12-12 实测）：
  - `npm view @deepseek-ai/dsh version engines license dist-tags --json` → `{"version":"0.2.2-rc.5","engines":{"node":">=24.9.0"},"license":"MIT","dist-tags":{"latest":"0.2.2-rc.5","next":"0.2.2-rc.5","alpha":"0.3.0-alpha.1"}}`（`~/dsh-spikes/phase0/evidence/npm-dsh.json`）。
  - `git ls-remote --tags https://github.com/deepseek-ai/deepseek-harness.git` → `9c2670d3bce5275e0d1610272958121af87787bb refs/tags/dsh-v0.2.2-rc.5`；master HEAD = `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90`（= tag `dsh-v0.3.0-alpha.1`）。
  - 仓库根 `package.json`：`packageManager: pnpm@11.28.5`、`engines.node: >=24.9.0`、`license: MIT`（`~/dsh-spikes/phase0/evidence/dsh-root-package.json`）。
  - 本机 Node `v24.19.0` 满足 `>=24.9.0`；本机 pnpm `11.17.0` **低于** DSH 固定的 `11.28.5`（spike 安装需 `corepack`/`pnpm dlx` 指定版本，见 R-03）。

### D-019 npm dist-tag 陷阱：SDK 客户端/协议包必须显式固定版本

- 背景：`@deepseek-ai/dsh-sdk-client` 与 `@deepseek-ai/dsh-sdk-protocol` 的 `latest` dist-tag 仍指向 **旧版 `0.0.1-rc.1`**，而与 CLI `0.2.2-rc.5` 匹配的版本只发布在 **`next`** dist-tag 下。
- 候选：(a) 按 `npm i @deepseek-ai/dsh-sdk-client` 默认安装；(b) 显式固定 `@deepseek-ai/dsh-sdk-client@0.2.2-rc.5` 与 `@deepseek-ai/dsh-sdk-protocol@0.2.2-rc.5`。
- 结论：(b)，并在仓库中以精确版本（`exact`，根 `bunfig.toml` 已 `install.exact = true`）写入依赖与随包 runtime 清单。
- 理由：两版协议能力差异极大，直接决定集成形态可行性：
  - `0.0.1-rc.1`：client→server 仅 **3** 个方法（`initialize` / `session/prompt` / `shutdown`）；无 `profile` / `dshHome` / `patches` / `dshBin` 启动选项（必须显式 `command` + `args`）；无审批、无用户提问。
  - `0.2.2-rc.5`：client→server **8** 个方法；支持 `profile`（默认 `sdk`）、`patches`、`dshHome`、`dshBin`、`approvalRequests`、`onUserQuestion`、`client.onRequest()`。
- 影响：SPIKES.md 方案 A 的示例代码只在 `0.2.2-rc.5` 下成立；若误装 `latest` 会得到完全不同的协议面，spike 结论将失效。阶段 1 起所有脚本必须写死版本。
- 复审条件：上游把 `latest` 推进到 `>=0.2.2-rc.5` 之后。
- 证据：`npm view @deepseek-ai/dsh-sdk-client version dist-tags --json` → `{"version":"0.0.1-rc.1","dist-tags":{"latest":"0.0.1-rc.1","next":"0.2.2-rc.5","alpha":"0.3.0-alpha.1"}}`（`~/dsh-spikes/phase0/evidence/npm-sdk-client.json`）；两份协议类型对比见 `~/dsh-spikes/phase0/evidence/protocol-0.0.1-rc.1-types.d.ts` 与 `protocol-0.2.2-rc.5-types.d.ts`。

### D-020 DSH 协议事实偏差（相对任务书/SPIKES 描述）

- 背景：阶段 0 要求复核 DSH 事实基线并记录偏差。
- 结论：以下为**已复核确认**与**偏差**（证据均来自 npm tarball 源文件，2026-12-12）：
  - 确认：`sdk` 协议**无 cancel / session-close 方法**；放弃一轮只能 `close()` 关闭 runtime 进程（`client.d.ts` / README「No runtime cancellation request」）。
  - 确认：**无协议版本协商**（`0.0.1-rc.1` README 明示；`0.2.2-rc.5` 的 `InitializeResult` 仍只有 `serverInfo{name,version}`）。
  - 确认：**无「随包/内置 runtime 自动解析」**——DSH CLI 自身不解析 bundled runtime；TS 客户端要么显式给 `dshBin`，要么由 `installedDshBin()` 解析**同版本** `@deepseek-ai/dsh` 的 `bin.dsh`，且 `resolveDshBinFromManifests`（`packages/sdk/client/src/launch.ts:57-68`）要求两者**版本字符串完全相等**否则抛错。→ 桌面分发必须自带 runtime 且与 client 严格同版本。
  - 确认：`session.event` 通知**不带 offset/序号**，客户端订阅过滤为客户端侧（`subscribeSessionTree` 为 client-side scoping），**无重放**。
  - 确认：审批结果仅 `allowed-once | rejected | cancelled`，**不持久**；未安装 `onRequest` 处理器时审批 fail-closed 为 `unavailable`。
  - 确认：路由（provider/model）在 `initialize` 固定；`DeepSeekHarnessOptions` 只有 `cwd/provider/model/reasoningEffort/maxTokens/approvalRequests`。
  - **偏差 1**：任务书称协议有「7 个 client→server 方法」，`0.2.2-rc.5` 实为 **8** 个（`initialize`、`session/prompt`、`session/query`、`session/resume`、`session/wait`、`session/working-directory/get`、`session/working-directory/set`、`shutdown`）。
  - **偏差 2**：`SPIKES.md` 提到验证 `timeZone` 与 `session/resume` 的 `permissionMode`——`0.2.2-rc.5` 的 `HarnessClientOptions` **无 `timeZone`**，`SessionResumeParams` **只有 `sessionId`**（无 `permissionMode`）。这两项应从 spike 检查项中删除或改为「确认不存在」。
  - **偏差 3**：server→client 请求有两类而非一类：`approval/request`（`HarnessSdkClientRequestMap`）与 `user-question/ask`（`HarnessSdkHostRequestMap`），且 `user-question.cancelled` 是**通知**而非请求；另有 `session.query.completed` 通知（含 `finalResponse` / `finishReason`）。
  - **新增能力（任务书未记录）**：`session/query` 支持原生 slash command；prompt 支持内联 base64 图片块（`SdkEncodedImageBlock`，由 runtime 准入到其 durable attachment store）。
- 影响：SPIKES.md S1 检查项需按上述偏差修订；`session/query` + `session.query.completed` 使「命令式交互」在 SDK 路径可用；内联图片准入意味着附件二进制会进入 DSH attachment store（与「附件二进制不入事件日志」原则需在阶段 4 对齐）。
- 复审条件：DSH 版本升级；S1 实跑结果与类型定义不一致时以实跑为准。
- 证据：`~/dsh-spikes/phase0/evidence/protocol-0.2.2-rc.5-types.d.ts`（`HarnessSdkRequestMap` L196-229、`HarnessSdkNotificationMap` L181-194、`HarnessSdkClientRequestMap` L247-252、`HarnessSdkHostRequestMap` L57-62、`SessionResumeParams` L116-119）；`client-0.2.2-rc.5-types.ts`（`HarnessClientOptions` L24-55、`DeepSeekHarnessOptions` L58-71）；`protocol-0.0.1-rc.1-types.d.ts`（3 方法对照）。复现命令：`npm pack @deepseek-ai/dsh-sdk-client@0.2.2-rc.5 @deepseek-ai/dsh-sdk-protocol@0.2.2-rc.5 && tar xzf …`。

### D-021 DSH 源码级事实偏差与集成约束（`dsh-v0.2.2-rc.5` 仓库全量核验）

- 背景：D-020 只覆盖 npm 侧协议类型；阶段 0 还需核验任务书/CAPABILITY_MAP 中关于 profile、持久化、压缩、审批、沙箱、子代理、MCP、遥测等**源码级**声明，以免阶段 1 spike 基于错误前提。
- 结论（均为 `~/dsh-spikes/S1/deepseek-harness` @ `9c2670d3bce5275e0d1610272958121af87787bb` 实测，路径为仓库相对路径）：
  - **偏差 A（profile 名）**：`sdk-preset` **不存在**；官方模板仅 `acp` / `web` / `headless` / `sdk` / `sdk-minimal`（`packages/util/official-bundles/src/bundles.ts:10-26`）。自定义 profile 名可用（`apps/cli/src/args.ts:96,168`）；`desktop` profile 由 Electron 独占，CLI 直接拒绝（`args.ts:83-85`）。
  - **偏差 B（启动参数）**：`startupWaitMs`（5000）**不存在**；SDK 客户端只有 `initializeTimeoutMs`，默认 `10_000`（`packages/sdk/client/src/launch.ts:11-12,151`）。
  - **偏差 C（持久化）**：**唯一的 `SessionPersistence` 生产实现是 JSONL**（`packages/session/session-persistence-jsonl/src/index.ts:291`，全仓 `extends SessionPersistence` 仅此一处 + 测试替身）。`storage-sqlite` 是 KV facet 后端；`session-query-sqlite` 是**可丢弃的派生 FTS5 读模型**（`schema.ts:1,16-24,127`），base profile 里 `openAt: never` + `:memory:`（`packages/bundle/base/cordis.patch.yml:157-161`）。**任务书「官方 SQLite provider / 首次 open 导入 JSONL」不成立**；「首次打开导入」实际语义是派生索引的增量对账（`session-query-sqlite/src/index.ts:405-470`）与 JSONL 历史 generation 打开时的迁移准备（`session-persistence-jsonl/src/index.ts:388,572-600,690,715`）。
  - **偏差 D（tokenMeter 位置）**：`ctx.tokenMeter` 在 `packages/llm/token-meter/src/index.ts:80-99`，**不在 core**。
  - **偏差 E（MCP OAuth）**：DSH MCP **当前没有 OAuth 流程**（`packages/mcp/mcp-manager/README.md:178,192`：授权挑战表现为普通连接失败，无 needs-auth / token 存储 / 交互登录；`needs-auth` 状态仅预留）。OctoAgent 的 MCP OAuth 必须自建（D-015）。
  - **偏差 F（heap snapshot）**：harness 核心**不提供** heap-snapshot 设施；仅实验性 inspector 的 Worker 侧 Node inspector 适配器，Host 桥接能力显式返回 `undefined`（`packages/experimental/inspector/src/host/cdp/heap-profiler.ts:1-11`）。性能基线只能用 `process.memoryUsage()` / `getHeapStatistics()`。
  - **偏差 G（outputSchema 层级）**：`outputSchema` 是 subagent 服务/请求级字段与 provider 能力位（`packages/subagent/subagent/src/types.ts:136,183`；in-process `true`、out-of-process `false`），**不是** `tool-subagent` 的模型可见参数（后者 Config 仅 `provider`/`toolName`/`modelSelection`/`modelDiscovery`/`agentOptions`/`agentPreset`/`maxDepth`，`packages/subagent/tool-subagent/src/index.ts:81-98`）。
  - **命名 nuance（仍确认）**：委派深度在持久化头中叫 `delegationDepth`（`packages/core/session/src/types.ts:128`），运行时 `AgentOptions` 字段叫 `subagentDepth`，二者取 `max`（`packages/subagent/subagent/src/depth.ts:11-16,35`）。
  - **集成约束 1（唯一受支持的组合方式）**：扩展只能是「命名 `dsh` profile + 有序 patch 文件」，**不支持**另一个可执行入口 / 内联应用树 / 直接进程内挂载插件（`docs/architecture.md:43,45`；`AGENTS.md:13`；门禁 `scripts/verify-application-entrypoints.ts:27-29,110,120-126,156`）。含义：DSH 的门禁只约束其自身仓库，但**官方支持面**排除「把 DSH 当库在进程内挂插件」。因此方案 B（自建 profile + gateway）在支持面内，方案「进程内嵌 DSH runtime」不在。
  - **集成约束 2（patch 语义）**：patch 按行 id **整体替换 config**（不合并）或 `insert` 新行；层序为 profile bundles → profile patch → `$DSH_HOME/cordis.patch.yml` → `--patch` overlays → telemetry 开关；profile 根 `cordis.yml` 被强制重写为空 `[]`（`docs/architecture.md:25`；`apps/cli/src/profile-boot.ts:81-85,217,334`）。`dsh --profile <name> --dump-config` 可打印可覆盖的每一行（`docs/architecture.md:31-37`）。
  - **集成约束 3（Session/Workspace 控制器默认缺席）**：`@deepseek-ai/dsh-api-session-controller` 与 `-workspace-controller` **只在 `web-app` bundle 声明**（`packages/bundle/web-app/cordis.patch.yml:117-118,158-159`）。非 web 嵌入（headless / sdk / acp / 自建 profile）默认**没有** `ctx.sessionController` / `ctx.workspaceController`；要用必须在自写 patch 中 `insert`，并满足 `session-controller` 的 13 个硬依赖（`packages/api/session-controller/src/index.ts:136-150`：含 `workspaceRegistry`、`fileUploads`、`attachments`、`sessionQuery`、`typertGateway` 等；缺 `workspaceRegistry`/`fileUploads` 会一直 pending）。`sdk-app` 已补 `connection`/`file-upload`/`workspace`（`packages/bundle/sdk-app/cordis.patch.yml:61-68`），可作模板。
  - **关键正面发现 1（取消在 controller 层可用）**：SDK JSON-RPC 协议无 cancel，但 **`ctx.sessionController.cancel` 存在**（`packages/api/session-controller/src/commands.ts:519,526-540`），语义为「只取消已 attach 的 Agent、保留 inbox（`keepInbox: true`）、拒绝 subagent 子 session」。子 session 中断走 `subagents/interruptByUser`（`packages/subagent/subagent/src/index.ts:503`）。含义：D-013 的降级方案取决于集成形态——若走 session-controller（HTTP/gateway 路径）可获得真实取消；若走纯 `sdk` stdio JSON-RPC 则只能放弃一轮。这直接影响 D-007。
  - **关键正面发现 2（事件带 seq，可实现重放）**：线协议通知不带 offset，但 `SessionEvent` 自带单调 `seq`（`packages/core/session/src/types.ts:510-512`）、`inheritedEventCount`（`:150-155`）与 `seed`（`:151-153`）；未知事件类型若无 `ignorable: true` 必须拒绝重建（`:513-523`）。含义：Adapter 可基于持久化实现游标与重放，C5 判据可满足。`session-controller` 另有 `follow`（opening snapshot + gap-free 事件帧，`index.ts:609`）、`observeEvent`（`:553`）、`events`（`:542`，`page` 已 deprecated）。
  - **关键正面发现 3（附件 seam 与「二进制不入事件」一致）**：`AttachmentStore`（`packages/attachment/attachment/src/index.ts:77-277`）强制 **persist-before-event**；本地 CAS provider 落 `<DSH_HOME>/attachments/v1/{objects,file-objects,files}`，图片 id 为 `sha256:<hex>`（`attachment-local/src/store.ts:24-28,52-56`、`file-store.ts:75-83`）；`admitPromptContent` 在创建任何 message 之前把图片 part 提升为 durable ref（`index.ts:135`）。**Session 事件与模型可见 attachment block 只含引用与元数据，绝不含 base64 / object URL / 临时路径**（`docs/subsystems/attachment.md:5-7`）。含义：DSH 的附件模型正是 D-005 需要的资产层形态，阶段 4 可直接映射而非另造。
  - **关键正面发现 4（进程内调用不需要 HTTP）**：`TypertGatewayService.invoke/stream`（`packages/api/gateway/src/index.ts:424,453`）只需 `typert` + `remoteAccess`（`:215`），HTTP `/api` 与 WS mux 是 `ctx.inject` 可选注入。
  - **关键正面发现 5（模型适配是官方扩展点）**：`LlmAdapter` 为抽象基类（`packages/llm/llm/src/index.ts:223,317`），通过 `ctx.llm.registerAdapter(providers, adapter)` 注册（`:416`，重复注册抛 `DUPLICATE_ADAPTER`，`replace` 原子换路由 `:324-342`），必须带 `attributionHeaders()`（`:218-221`）；cookbook 明示第三方可加（`docs/cookbook/adding-an-llm-adapter.md:19`）。含义：AI SDK v6 桥接可作为**自建插件**落地，不需要 fork（D-003 成立）。
  - **关键正面发现 6（审批可持久）**：`approval/policy` 是**持久 session 事件**，「最后一条为会话覆盖」（`packages/interaction/user-approval/src/index.ts:31-46,59-72`）；无审批通道时工具管线 fail-closed（`packages/core/tools/src/pipeline.ts:445-448,476-477`）。含义：R-19（现有 always 不落盘）可用 DSH 事件模型补齐。
  - **安全项（必须处理）**：遥测默认 `FEEDBACK_ONLY` 且外发端点为 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`（`packages/bundle/base/cordis.patch.yml:202-232`）；**非空 `DSH_TELEMETRY_DISABLED`（含 `'0'`/`'false'`）即整体退出**（`:206-217`、`apps/cli/src/profile-boot.ts:334`）。OctoAgent runtime 必须默认设置该变量（或 patch 掉 `session-telemetry-otel` 行）。
  - **供应链项**：`native/system`（`@deepseek-ai/node-addon-system`，含 `landlock-run`）为 **BSD-3-Clause**（其余 380/385 个清单为 MIT）；平台包 `darwin-arm64/darwin-x64/linux-arm64/linux-x64`；消费者含 `sandbox-local`、`session-persistence-jsonl`、`bash-sandbox`、`ssh-helper-runtime`、`webworker-runtime`、`apps/desktop`。
  - **沙箱平台结论**：平台链 linux `bwrap→landlock`、darwin `seatbelt`、win32 `windows-acl`（`packages/sandbox/sandbox-local/src/index.ts:178-185`）；强制完整性 `bwrap/landlock/seatbelt = full`、**`windows-acl = partial`**（`:196-207`）；无可用后端时拒绝裸跑（`packages/sandbox/sandbox/src/index.ts:150-157`）；策略 per-call（`read-only`/`workspace-write`/`danger-full-access`，`:31-35,77-80`）。
  - **稳定性**：developer preview，明示会有破坏性变更（`README.md:13`）；公共 API 预稳定（`AGENTS.md:5`）；Session 数据不可丢弃（`docs/session-format-status.md`）。会话格式 `SESSION_FORMAT_VERSION = 4`（`packages/core/session/src/types.ts:90`），`latestFinalizedVersion = latestReleasedVersion = 4`（`docs/session-format-status.md:31-49`）。
- 影响：
  - `CAPABILITY_MAP.md` 已按本决策重写；`SPIKES.md` S1 检查项须删除 `sdk-preset` / `startupWaitMs` / `timeZone` / `permissionMode`，并新增「session-controller cancel 是否可用」「事件 seq 重放」「attachment persist-before-event」三项。
  - D-007（集成形态）候选需重评：纯 `sdk` stdio JSON-RPC 无取消；`session-controller` 路径有取消但需自建 profile + 13 个硬依赖。
  - D-008（持久化后端）候选需删除「官方 SQLite provider / 首次 open 导入 JSONL」。
  - D-005（附件资产）方向得到 DSH 附件模型的正向支撑。
  - 阶段 9 发布检查必须包含「`DSH_TELEMETRY_DISABLED` 已设置」与「BSD-3-Clause 原生模块已列入第三方清单与签名/公证范围」。
- 复审条件：DSH 版本升级；S1 实跑结果与源码不一致时以实跑为准。
- 证据：`~/dsh-spikes/S1/deepseek-harness`（`git -C … rev-parse HEAD` = `9c2670d3bce5275e0d1610272958121af87787bb`，`git describe --tags` = `dsh-v0.2.2-rc.5`）；复现命令 `git clone --depth 1 --branch dsh-v0.2.2-rc.5 https://github.com/deepseek-ai/deepseek-harness.git`。逐条 file:line 见本条正文与 `CAPABILITY_MAP.md`。
- 状态：已定（阶段 0 自主确认，2026-12-12）。

### D-005 附件资产改造范围与「历史消息 400」缺陷的处置

- 背景：
  - `docs/goal/统一附件资产管理与历史数据兼容改造.md` 定义了 P0–P5 的独立改造program；分支 `fix/attachment-asset-compat` 相对 `dev` **无提交、无远端**；`packages/opencode/src/attachment/` 为空目录；`FilePart` 无 `assetID`，附件以 base64 data URL 内联在 `part.data`。
  - 该文档 P0-01/P0-02 声称「历史会话消息接口返回 HTTP 400」，并猜测根因是 base64 data URL 体积。阶段 0 做了代码级复核（只读，未触碰真实用户数据）。
- 阶段 0 复核结论（证据均为 `packages/opencode/src` 相对路径）：
  - **缺陷仍然存在，但根因不是体积**：`GET /session/:id/message` 与 `GET /session/:id/message/:msgID` 的响应体在 Effect HttpApi 后端会做 `Schema.encodeUnknownEffect`（`server/routes/instance/httpapi/groups/session.ts:272-294` 声明 `success`）；编码失败抛 `HttpApiSchemaError`，其 `HttpServerRespondable` 实现返回**空 body 的 400**（`node_modules/effect/dist/unstable/httpapi/HttpApiError.js:20-22,396-421`）；本仓兜底中间件对 `HttpServerRespondable` defect 显式放行（`httpapi/middleware/error.ts:54-63`）。
  - **分页不对称解释了「limit=16 → 200 / limit=17 → 400」**：`httpapi/handlers/session.ts:202` 在**无 next cursor** 时 `return page.items`（走 schema 编码），而 `:210-216` 在**有 cursor** 时用 `HttpServerResponse.jsonUnsafe`（绕过编码）。因此「最后一页 / 全量读取」才会因脏数据 400，与图片体积无因果关系。
  - **写入路径无任何 schema 校验**：`session/session.ts:678-692` → `sync/index.ts:131-171,270-339` → `session/projectors.ts:92-110,124-142` 直接把 JSON 落库；读取侧 `session/message-v2.ts:688-730,1029-1064` 也无 decode（断言成 `Info`/`Part`）。→ 历史脏行（缺必填字段、负/非整数 token、未知 part `type`、未知 error `name`、`cost` 非有限数等）可以长期存在。
  - **客户端把失败当空会话**：`packages/app/octoapp/context/sync.tsx:333-346`（`messages.data ?? []`，无 status/error 判断）、`:363-421`（无 `.catch`）。
  - **v2 读路径是另一类风险（500 而非 400）**：`src/v2/session.ts:116-119,232,264` 用 `Schema.decodeUnknownSync` 严格解码。
  - **默认后端放大影响**：`packages/core/src/flag/flag.ts:16,94-96` 中 `HTTPAPI_DEFAULT_ON_CHANNELS = {dev, beta, local}`，dev/beta/local 默认走 Effect HttpApi；`prod/latest` 走 legacy Hono（`routes/instance/session.ts:857-886` 直接 `c.json`，响应不校验）。
  - **体积假设不成立**：`FilePart.url` / `TextPart.text` / `ToolStateCompleted.output` 均为无长度约束的 `Schema.String`（`session/message-v2.ts:188-198`），服务端无响应体上限，压缩中间件只做 gzip。
  - **未验证项**：具体哪一条历史行违反 schema 需读取真实用户 DB 才能定位——**本任务禁止读写真实用户 DB/会话/附件**，因此该定位留待产品侧用合成 fixture 或用户授权后复核。
- 候选：
  - (a) 把 P0–P5 附件资产 program 整体并入本分支；
  - (b) 完全不处理，留作风险；
  - (c) **只并入「读取路径容错 + 错误可观测」的最小修复**（不改变公开 schema 声明、不迁移数据），并把迁移所需的资产层（资产表 + 内容寻址存储 + 双读单写 + `FilePart.assetID`）作为阶段 4 的 `octo-attachment` 范围，映射到 DSH attachment seam；P1–P5 中与底座切换无关的产品改造不并入本分支。
  - (d) 现在（阶段 0）就改读取路径。
- 结论：**(c)**，并明确分期：
  - **阶段 2（契约层）** 交付：① `messages` / `message` handler 改为「响应体不做运行时强校验 + 单条异常隔离并记录 messageID/partID」（与已有 cursor 分支的 `jsonUnsafe` 行为对齐，保留 OpenAPI/SDK 的响应 schema 声明以免类型退化），并顺带修正 effect 后端分页响应头缺失 `Link` / `X-Next-Cursor` 的 expose（`test/server/httpapi-session.test.ts:727`，见 R-30）；② `httpapi/middleware/error.ts` 显式识别 `HttpApiSchemaError`，输出 `kind`（`Body`/`Query`/`Params`）与 cause 的错误日志；③ 客户端 `sync.tsx` 对非 2xx / 空 body 进入错误态，禁止把失败页写成 `[]`；④ 新增回归测试（缺 `tokens.reasoning` / 负 token / 未知 part type 的 fixture，断言无 cursor 与全量读取均 200 且坏消息被隔离，并断言两套后端行为一致）。
  - **阶段 4（持久化与历史迁移）** 交付：⑤ `session/message-v2.ts:688-730` 读取侧宽容模式（decode 失败保留原样 + `log.warn`），作为迁移脚本的公共入口；⑥ `src/v2/session.ts:116-119,232,264` 的严格解码同样错误隔离。
  - **资产层**（阶段 4 `octo-attachment`）：资产表 + 内容寻址存储 + 双读单写 + `FilePart.assetID`，形态对齐 DSH attachment seam（persist-before-event、事件只存引用、id = `sha256:<hex>`，见 D-021）。
  - **硬约束**：迁移必须保证**旧形态（data URL）与新形态（资产引用）都能通过 `MessageV2.WithParts` 的 encode**，否则会引入新的 400。
  - **不并入本分支**：P1–P5 中与底座切换无关的产品改造（资产库 UI 改造、用户自定义存储目录迁移工具等），由其独立 goal 文档跟踪。
- 理由：
  - 「历史会话可读」是迁移的硬性验收项；该缺陷会让历史会话在最后一页/全量读取时整页失败，且迁移脚本若严格解码历史行会以同样方式失败。
  - 修复面小且位于读取/契约层，不改数据、不改公开 schema 声明、不影响迁移形态决策；放在阶段 2/4 与其所属层一致，避免阶段 0（纯审计）范围膨胀。
  - 完整 P0–P5 program 与底座切换无耦合，强行并入会显著扩大本分支范围与评审面。
- 影响：
  - 阶段 2 增加 4 项读取契约子任务，阶段 4 增加 2 项读取宽容化子任务 + 资产层。
  - 阶段 4 的迁移器必须以 `message`/`part` JSON 为源并使用宽容解码入口（与 R-24 一致）。
  - 客户端行为变化：历史读取失败将从「静默空会话」变为「显式错误态」，属用户可见行为变化，需在发布说明中记录。
- 复审条件：产品侧用真实（授权）数据定位到具体脏行类型后，若发现需要放宽 `MessageV2` schema 本身（而非仅读取容错），需重新决策。
- 证据：`server/routes/instance/httpapi/handlers/session.ts:180-228`；`server/routes/instance/httpapi/groups/session.ts:272-294`；`server/routes/instance/httpapi/middleware/error.ts:54-63`；`session/message-v2.ts:188-198,278-288,316-328,412-425,470-481,555-595,662-669,688-730,1029-1064`；`session/session.ts:678-692`；`sync/index.ts:131-171,270-339`；`session/projectors.ts:92-110,124-142`；`src/v2/session.ts:116-119,232,264`；`packages/app/octoapp/context/sync.tsx:327-346,363-421`；`packages/core/src/flag/flag.ts:16,94-96`；现有测试 `test/server/session-messages.test.ts:77-167`、`test/server/httpapi-session.test.ts:323-325,402-422,462-480`（**无任何用例覆盖响应编码失败、含大 data URL 的 part 读取、客户端非 2xx 处理**）。
- 状态：已定（阶段 0 自主确认，2026-12-12）。

### D-022 阶段提交的文件范围（不提交用户既有未跟踪文档）

- 背景：`docs/goal/` 整个目录在 `origin/dev` 上未被跟踪。其中 `docs/goal/统一附件资产管理与历史数据兼容改造.md`（mtime 2026-12-11 12:39）是**本任务开始前就存在的用户文档**，其余（任务书 V1.0 与 `deepseek-harness-migration/`）是本任务产出。
- 候选：
  - (a) `git add docs/goal` 全部提交；
  - (b) 只提交本任务产出（任务书 + `deepseek-harness-migration/**`），保留附件文档为未跟踪；
  - (c) 把附件文档也纳入并顺手整理。
- 结论：**(b)**。
- 理由：不得把用户的既有未跟踪工作悄悄纳入本分支提交（可能与用户自己的分支/提交计划冲突）；本任务的结论文档已通过 D-005 引用该文档的内容与行号，引用不依赖它被跟踪。
- 影响：阶段提交后 `git status` 仍会显示 `?? docs/goal/统一附件资产管理与历史数据兼容改造.md`；发布检查需确认这不是「漏提交」，并在 `PROGRESS.md` 记录。
- 复审条件：用户明确要求把该文档纳入本分支时，改为 (a)。
- 证据：`git status --short`（仅 `?? docs/goal/`）；`ls -laT docs/goal`（两个文件 mtime 分别为 2026-12-11 12:39 与 2026-12-12 11:21）。
- 状态：已定（阶段 0 自主确认，2026-12-12）。

### D-007 集成形态：自建 profile（`sdk` 模板 + controller + 自建 `octo-runtime` 插件）

- 背景：任务书要求在阶段 1 用 S1 判定集成形态（A `sdk` stdio / B 自建 profile+gateway / C `acp` / D 受控 patch），并对附录 C 五条 No-Go 判据逐条评估。阶段 0 已完成源码级核验（D-020/D-021），阶段 1 完成三种形态的**实跑**。
- 候选与实测结论：
  - **A（`sdk` stdio）**：`initialize` 2051 ms；8 个方法可用；**11 个探测方法（含 `session/cancel`、`session/list`、`session/fork`、`session/selectModel`、`protocol/version`）全部 `-32603 unknown DeepSeek Harness SDK runtime method`**；事件带单调 `seq`（0…17）；附件 persist-before-event 成立（事件只含 `sha256:` 引用，无 base64）；无凭据时失败**只记录在 `assistant/attempt` 事件里**，`session/wait` 仍 resolve → 触发 **No-Go 判据 2**。
  - **B（自建 profile）**：以 `sdk` 为模板播种 profile（bundles = `dsh-base` + `dsh-sdk-app`），`insert` `session-controller` + `workspace-controller` 后组合树 117 行、**可正常启动且 SDK 协议回归通过**；**自建插件可行性已实测**（纯 ESM 具名导出 `name`/`apply`，`corepack pnpm@11.28.5 add file:…` 装入 profile 后成功挂载），`ctx` 上 `agents / sessions / sessionController / workspaceController / typert / typertGateway / remoteAccess / attachments / llm / sessionPersistence / sessionQuery / sessionProjections / fileUploads / workspaceRegistry / approval / tools / compaction` **全部 present**；`sessionController` 暴露 `cancel / create / prompt / list / search / fork / events / page / follow / observeEvent / observeProjections / projections / control / selectModel / modelCatalog / rename / promote / wait …`。**但插入 controller 不改变 SDK 协议面**（`session/cancel` 仍 unknown）→ 控制面必须由自建插件暴露。
  - **C（`acp` stdio）**：`initialize` 1246 ms；`session/new`（139 ms，返回 `model` + `reasoning_effort` 配置项）/ `session/list` / `session/resume` / `session/close` / `session/cancel` / `session/request_permission` 齐备；失败以 **JSON-RPC 错误**返回（优于 A）；`session/list` 在 `close` 后才可见（close 时 flush 持久化）；`set_config_option` 必须传编码值 `["provider","model"]`；**`promptCapabilities.image=false`**（`supportsAcpImagePrompts` 依赖 `llm.resolveModelInfo(...).inputModalities`）；**更新由已提交事件派生（`agent_thought_chunk` / `agent_message_chunk` / `tool_call` / `tool_call_update` / usage），无 token 级增量、无 seq/offset、无 transcript replay、无 elicitation**。
  - **D（受控 patch / fork）**：违反「默认不 fork」，且维护成本最高。
- 结论：**选 B**。patch 边界 = 2 行 `insert`（`session-controller`、`workspace-controller`）+ 1 行自建插件；不改 DSH 源码、不 fork。
- 理由：
  1. B 是唯一同时满足「控制面完整 + 事件高保真 + 不加载浏览器应用」的形态；
  2. 自建插件是官方扩展点（`docs/cookbook/extension-cookbook.md` 以 acp 为例；`packages/sdk/server/src/index.ts` 注释明确「Keep named plugin exports with no default export」），且已实测可挂载；
  3. A 触发 No-Go 判据 2；C 会造成用户可见的流式体验退化并迫使渲染层 reducer 重写，且图片能力取决于模型声明。
- 影响：
  - 阶段 2 必须交付 `octo-runtime` 插件（控制面 + 事件桥接），并决定控制面通道形态：(i) 保留 SDK stdio 数据面 + 自建控制面通道；或 (ii) `disabled: true` 关闭 `sdk-jsonrpc-server` 整体替换为自建 server 插件。
  - 桌面分发需随包携带 profile 的 `node_modules`（含自建插件）与 pnpm（R-22）。
  - **降级项**：`sessionController` 无 session 删除（需自建或向上游提 PR）；冷 session 不可取消；子 session 走 `subagents/interruptByUser`；MCP OAuth 需自建；动态工具注册需重启。
  - 升级成本 = patch 行数 × 上行 id 漂移，需用 `dsh --profile <name> --dump-config` 做漂移检查。
- 复审条件：
  - DSH 升级后 controller 硬依赖或服务形状发生破坏性变更；
  - S5 证明 profile `node_modules` 无法随桌面端稳定分发（则回退评估 C 或 A + 降级）；
  - 上游为 `sessionController` 增加 delete 后，可移除对应的自建删除实现。
- 证据：`~/dsh-spikes/S1/a/{s1-a-probe.mjs,run/probe.json,probe-run.log}`；`~/dsh-spikes/S1/a/s1-b-probe.mjs` + `~/dsh-spikes/S1/b/probe-b.json`；`~/dsh-spikes/S1/b/{prep.sh,dumps/*.config.yml,boot-probe.err,octo-probe-plugin/}`；`~/dsh-spikes/S1/c/{s1-c-probe.mjs,run/probe-c.json}`；DSH 源码 `packages/api/session-controller/src/{index.ts,commands.ts}`、`packages/acp/acp/{README.md,src/updates.ts,src/content.ts}`、`packages/sdk/server/src/{index.ts,server.ts}`；`INTEGRATION_ADR.md` 能力矩阵。
- 状态：已定（阶段 1 自主确认，2026-12-12）。

### D-008 持久化后端：DSH JSONL（v4 + zstd）为真相源 + 自建派生读模型

- 背景：任务书原候选含「官方 SQLite provider，首次 open 导入 JSONL」，阶段 0 已证伪（D-021：唯一生产实现是 JSONL，`storage-sqlite` 是 KV 后端，`session-query-sqlite` 是可丢弃派生索引）。S2 需要在「零丢失 / 可回滚 / 历史可继续」三条上给出实测结论。
- 候选：
  1. **DSH JSONL provider**（`@deepseek-ai/dsh-session-persistence-jsonl`）；
  2. JSONL + 自建派生读模型（参考 `session-query-sqlite` 的 `_reconcile` 思路）；
  3. 自研 `SessionPersistence` provider 适配现有 `opencode.db`（drizzle / WAL）。
- 结论：**1 + 2**——以 DSH JSONL 事件日志为**唯一真相源**，在现有 `opencode.db` 中**自建派生读模型**（列表 / 搜索 / 分类 / 洞察 / 分享预览 / Studio），由事件日志驱动；**阶段 4 不自研 `SessionPersistence` provider**，除非出现硬需求（见复审条件）。
- 理由（S2 实测）：
  - **零丢失**：`appendLines()` 写入后立即 `handle.sync()`（fsync），失败回滚（`truncate` + `sync`）；模型请求前、工具副作用前有语义 checkpoint（`session-checkpoint-policy`），checkpoint 失败 fail-closed；E1 在 `request/context` 后 `kill -9`，磁盘上 14 条事件（seq 0…13）完整可读。
  - **可回滚 / 可恢复**：撕裂尾可检测（`tornStart`）并在 resume 时 `truncate` + `fsync` 修复（E3）；崩溃后 resume 自动补 `step/end` + `turn/end{reason:{kind:"interrupted"}}` + `session/end-seed`（E2）；工具未完成时区分 `TOOL_NOT_STARTED` / `TOOL_OUTCOME_UNKNOWN` 并要求「不要盲目重试」。
  - **历史可继续**：`session/resume` 成功且不重放旧更新；格式迁移链 v0→v4 存在。
  - **单写者**：第二个写者被拒（`-32603 already owned by an active write handle`）——语义清晰，但需要改造现有并发写模型。
  - 自研 provider 风险高：必须自行保证 flush 耐久语义、撕裂尾修复、格式演进与单写者锁，且要长期跟随 DSH 的 seam 演进。
- 影响：
  - 阶段 4 迁移器：把 `message`/`part` JSON（**不是** v2 `session_message` 投影，R-24）转换为 DSH v4 事件日志；迁移前用现有 `VACUUM INTO` 模式备份；迁移必须单写者串行。
  - 现有直接读 `opencode.db` 的模块（Studio、session list/search、insight、share-preview、artifact）必须改为**读派生投影**；写入路径统一到事件日志（当前 `cli/cmd/import.ts:173-211`、`storage/json-migration.ts` 绕过事件系统）。
  - **多进程写模型改造**：server / CLI / desktop sidecar 只能有一个 session 写者；需要明确的 ownership 与错误呈现。
  - **session 删除**需自建（`sessionPersistence` 无 delete），必须遵守写锁并可回滚。
  - 「已确认消息零丢失」的产品定义需与 checkpoint 边界对齐（模型请求前 / 工具副作用前 / 下一请求边界）。
- 复审条件：
  - 需要把 `opencode.db` 作为唯一存储（例如合规要求单库备份）→ 重新评估候选 3；
  - DSH 升级改变 JSONL 格式或 seam 语义（`SESSION_FORMAT_VERSION` 变化）→ 重跑 S2；
  - 自建读模型的对账成本不可接受（需要 DSH 的 FTS/查询能力）→ 评估启用 `session-query-sqlite` 落盘。
- 证据：`~/dsh-spikes/S2/{s2-probe.mjs,read-log.mjs,run/s2.json}`；DSH 源码 `packages/session/session-persistence-jsonl/src/index.ts:1264-1465`（原子发布 / append+fsync / rollback / repair）、`packages/session/session-checkpoint-policy/src/index.ts:26-60`、`packages/core/session/src/repair.ts:53-120`、`packages/core/session/src/{types.ts:435,fork.ts:24,index.ts:716-731}`、`docs/subsystems/persistence.md`；`SPIKES.md`「S2 结论」。
- 状态：已定（阶段 1 自主确认，2026-12-12）。

### D-009 模型适配：自建 `octo-model` 插件（AI SDK v6 → DSH `LlmAdapter`）

- 背景：DSH 官方只有 `llm-deepseek` / `llm-pi-ai` 适配器；OctoAgent 现有 `provider/provider.ts`（2629 行）+ `transform.ts`（1369 行）+ 24 个 `BUNDLED_PROVIDERS`；且本 fork 的模型目录**已离线化**（构建期快照只含 1 个 provider `w3`，R-05/R-20）。S3 用假适配器验证了 `LlmAdapter` 契约。
- 候选：
  - (a) 用 `llm-pi-ai` 覆盖全部 provider；
  - (b) **自建 `octo-model` 插件**：把现有 AI SDK v6 provider 层桥接到 `LlmAdapter`；
  - (c) fork DSH 的 `llm-deepseek` 并扩展。
- 结论：**(b)**。
- 理由：
  - `ctx.llm.registerAdapter(providers, adapter)` 是官方扩展点，**不需要 fork**（D-003）；S3 实测**鸭子类型即可注册**（无 `instanceof` 校验），`stream()` 是唯一抽象方法。
  - 假适配器已跑通完整 turn（文本 + usage + `turn/end{completed}`）与工具路径（`tool/call` / `tool/result`），证明契约可满足。
  - 模型目录必须自建（离线化），正好由 `octo-model` 的 `listModels` / `resolveModel` 承担；`inputModalities` 直接决定附件图片能力（`supportsAcpImagePrompts`）。
  - (a) 需要把 24 个 provider 的语义塞进 pi-ai 的抽象，语义损耗与调试成本高；(c) 违反「默认不 fork」。
- 影响：
  - `octo-model` 必须实现：`providerInfo`（id 必须等于 provider、name 非空）、`listModels`、`resolveModel`（`context.contextWindow` / `inputModalities` / `reasoning` / `defaultMaxTokens` / `systemPromptUpdate` / `toolUpdate`）、`prepareCall`、**`stream`**（`StreamChunk`：`block-start` / `text-delta` / `reasoning-delta` / `tool-call-delta` / `block-end` / `usage` / `finish`），并遵守 `options.signal`。
  - **每个 provider HTTP 请求必须带 `attributionHeaders()`**。
  - `finish.reason` 必须正确映射（`stop` / `tool-calls` / `max-tokens` / `aborted` / `error`）——假适配器每轮返回 tool-call 会导致**无限 turn**（实测 `session/wait` 超时）。
  - 保留 `BUNDLED_PROVIDERS` 与 `ProviderTransform` 的可激活能力（**不得缩小范围**）；适配层需覆盖「快照内 provider（`w3`）+ config/插件来源」。
  - 假适配器同时解锁无凭据的 TTFT / 工具延迟 / 压缩 / 取消测试（`TEST_PLAN.md` §1 要求）。
- 复审条件：AI SDK v6 的 `fullStream` 无法无损映射到 `StreamChunk`（如 reasoning/tool-call 增量或 prompt cache 口径）；DSH 升级改变 `LlmAdapter` 契约。
- 证据：`~/dsh-spikes/S1/b/octo-fake-llm/index.js`；`~/dsh-spikes/S1/b/probe-s3.json`；`~/dsh-spikes/S1/a/s6-raw.mjs`；DSH 源码 `packages/llm/llm/src/index.ts:223-470`、`packages/llm/llm/src/types.ts:496-508`；`docs/cookbook/adding-an-llm-adapter.md`；`SPIKES.md`「S3 结论」。
- 状态：已定（阶段 1 自主确认，2026-12-12）。

### D-013 取消 / 中断：使用 `sessionController.cancel`，冷 session 与子 session 走降级

- 背景：SDK 协议无 cancel（S1-A）；S1-B 证明 controller 层有 cancel；S6 实测其语义。
- 候选：(a) 只能放弃一轮 / `close()` 杀进程；(b) `ctx.sessionController.cancel`；(c) 受控 patch 协议加 cancel。
- 结论：**(b)**，并明确降级语义：
  - 正常路径：`octo-runtime` 插件暴露 `cancel` → `ctx.sessionController.cancel({ sessionId })`；实测返回 `{"accepted":true}`，慢速模型流被中断，**已提交的部分输出保留**，`turn/end` 的 `reason = {"kind":"aborted","reason":{"kind":"user"}}`，会话回到 `idle` 且**保留 inbox**（`keepInbox: true`）→ 可继续对话。
  - **冷 session（未 attach）**：抛 `session/not-found (not attached)` → 产品侧先 attach 再取消，或直接返回「当前无进行中的任务」；不得静默成功。
  - **subagent 子 session**：controller 拒绝（`apiSessionSubagentOwnershipError`）→ 走 `subagents/interruptByUser`。
  - 取消**不是回滚**：工具副作用与已提交输出保留；未完成工具由 `repair` 语义标记 `TOOL_OUTCOME_UNKNOWN`，模型侧文案要求「不要盲目重试」。
- 理由：唯一能在不 fork 的前提下获得真实会话级取消的路径，且语义（保留 inbox、提交部分输出、标记 aborted/user）符合现有产品「取消后仍可继续对话」的预期。
- 影响：Adapter 必须把「取消中 / 已取消 / 部分输出已提交」映射为产品层事件；渲染层需要能显示被中断的 turn；`octo-runtime` 需要 attach 语义（何时 attach、冷 session 如何提示）。
- 复审条件：DSH 改变 `cancel` 的 `keepInbox` 语义或对未 attach session 的行为；产品要求「取消即回滚」（当前不支持，需 ADR）。
- 证据：`~/dsh-spikes/S1/a/s6-raw.mjs` 输出（`sessionController.cancel -> {"accepted":true}`、`turn/end{aborted,user}`、部分文本 14 字符）；`packages/api/session-controller/src/commands.ts:519-541`；`packages/subagent/subagent/src/index.ts:503`；`SPIKES.md`「S6 结论」。
- 状态：已定（阶段 1 自主确认，2026-12-12）。

### D-010 压缩：自建 `octo-compaction`（`CompactionEngine` 子类），先跑通 `compaction-basic` 再替换

- 背景：现有压缩实现 1684 行 + 4.6k 行测试；DSH 提供 `ctx.compaction` 抽象 Service 与唯一实现 `compaction-basic`。
- 候选：(a) 直接用 `compaction-basic`；(b) 自建 `CompactionEngine` 子类包装现有逻辑；(c) 保留现有压缩、不迁移。
- 结论：**(b)，且分两步**：阶段 5 先以 `compaction-basic` 打通链路（事件、锁、surfaceOp 替换、token meter），再实现 `octo-compaction` 接管触发策略、选区与摘要提示词。
- 理由：S4 核验显示 `CompactionEngine` 操作的是**表面位置 / seq**，写回方式是 `compaction/*` 事件 + 一条 `surfaceOp:{op:'replace'}` 的 `user/message`，并要求 `toolPairingBalancedBefore/After` 边界平衡、摘要必须走 `ctx.llm.stream()`（`llmStreamCall: true` 时记录完整 `rawOutput`）、锁用 start/end 配对（崩溃留孤儿锁）。现有实现基于 `MessageV2` parts，**无法薄包装**。
- 影响：
  - 现有 4.6k 行压缩测试只能作为**语义基线**，等价性需逐条评审（不得直接复用断言）。
  - 需覆盖：多轮压缩、超限恢复、工具结果裁剪（`ctx.toolResultPruner`）、图片 offload（`compaction-image-offload` 的 `image/offload` 事件）、`compaction/summary-error` 恢复瀑布、孤儿锁检测。
  - 阶段 5 验收以「压缩 Benchmark + 语义等价评审」为准，不以行数或测试复用率衡量。
- 复审条件：DSH 改变 `CompactionEngine` 抽象方法或事件负载；`compaction-basic` 已满足产品需求（则可只保留 (a)）。
- 证据：`docs/subsystems/compaction.md`；`packages/compaction/compaction/src/index.ts:88-200`；`SPIKES.md`「S4 结论」。
- 状态：已定（阶段 1 自主确认，2026-12-12）。

### D-011 DSH runtime 分发：独立 Node 24 子进程 + 预装 profile 依赖（不依赖 Electron 的 Node）

- 背景：S5 实测两个硬约束：① Electron 42.0.0（Node 24.15.0 / V8 14.8.178.14-electron.0）**不在 DSH `node-addon-require-builtin` 的支持指纹内**（仅 43.0.0 / 44.0.0 / 44.7.0 / 44.11.5 / 45.0.0-alpha.6），完整 boot 失败；② DSH 运行时闭包 **840 MB / 601 包**（未压缩）。
- 候选：
  - (a) 在 Electron `utilityProcess` 内运行 DSH（需升级 Electron 到 44.x）；
  - (b) **随包分发独立 Node 24 运行时，以普通子进程运行 DSH**；
  - (c) 受控 patch DSH 的 Electron 指纹校验。
- 结论：**(b)** 作为基线方案；**(a) 作为阶段 8 的优化选项**（升级 Electron 44.x 可省掉独立 Node）；**(c) 不采用**（违反默认不 fork，需 ADR）。
- 理由：
  - (b) 已在全部探针中验证可行（独立 Node 24.19.0 启动 dsh，握手 2051 ms，完整 turn 正常）；
  - (a) 需要桌面端大版本升级与回归，风险与周期都高于随包一个 Node；
  - (c) 会与上游指纹校验长期冲突。
- 影响：
  - 桌面端必须新增「DSH runtime 进程管理」：启动/守护/重启/退出清理、独立 `dshHome`、端口与凭据隔离；现有 sidecar（`utilityProcess`）继续承载 opencode server，两者并存。
  - **体积**：DSH 闭包 840 MB（裁剪 `office-kit`/`web`/前端/`experimental-inspector` 后预计 ~400 MB）+ 独立 Node ≈ 100 MB → **显著超出任务书「安装包体积增量 ≤ 150 MB」目标**；必须由产品接受增量，或在阶段 8/9 给出进一步裁剪（可能需要上游支持按 profile 裁剪依赖）。
  - profile 依赖**预装并随包携带**（`node_modules`），避免用户机器上执行 pnpm；构建链路需接入 `corepack pnpm@11.28.5`（R-22）。
  - 签名/公证范围需覆盖新增的 Node 二进制与 DSH 原生模块（`native/system` BSD-3-Clause）。
  - **ARM64 / Windows 未验证**（本机 darwin-x64，R-33）→ 阶段 9 前必须由 CI 或专用机器补证。
- 复审条件：Electron 升级到 DSH 支持的版本并通过桌面回归（则可切换到 (a)）；上游提供按 profile 裁剪依赖的官方方式（体积可降到目标内）；DSH 放宽 Electron 指纹校验。
- 证据：`~/dsh-spikes/S1/a/s5-electron-boot.mjs` 输出（`Unsupported/no-context` + 支持版本列表）；`packages/desktop/node_modules/electron`（42.0.0，`ELECTRON_RUN_AS_NODE=1` 实测 Node 24.15.0）；`~/dsh-spikes/S1/a/node_modules` 体积测量（840 MB / 601 包，含 top 占用清单）；`SPIKES.md`「S5 结论」。
- 状态：已定（阶段 1 自主确认，2026-12-12）。

### D-006 in-tree v2 事件模型：废弃，DSH Session Event Log 成为唯一真相源

- 背景：仓库内同时存在 v1（`MessageV2` + `message`/`part` JSON 列）与 v2（`src/v2/session-event.ts`、`session.next.*`、`SessionMessageTable`）。阶段 0 量化了耦合：`session → v2(13)`、`server → v2(8)`、`v2 → session(3)`（**循环依赖**）；v2 `session_message` 是**丢失 Delta 的投影**；事件日志表 `event`/`event_sequence` 仅在 `OPENCODE_EXPERIMENTAL_WORKSPACES` 下写入（R-24）。
- 候选：(a) 保留 v2 并与 DSH 事件模型并存；(b) 废弃 v2，v1 仅作为**迁移源**与过渡期读模型；(c) 废弃 v1，保留 v2 作为过渡读模型。
- 结论：**(b)**——DSH Session Event Log 是唯一真相源；in-tree v2 事件模型**进入废弃路径**（阶段 2 标记 deprecated、阶段 4 移除）；v1 `MessageV2` 在过渡期保留为**只读历史来源**与产品层契约的映射对象，**不得新增 v2 写入路径**。
- 理由：
  - 迁移后若保留 v2 写入，等于三套模型并存（R-08），且 v2 投影已丢失 Delta，无法作为历史来源；
  - v1 是当前产品层（HTTP + SSE + 生成 SDK）与大量模块（Studio/server/tool/memory/share）的既有依赖，必须作为**迁移源与过渡读模型**保留到阶段 4/8 完成；
  - DSH 事件日志已验证具备：单调 `seq`、可按 offset 读、崩溃修复、格式迁移链（S2）。
- 影响：
  - 阶段 2：Adapter 把 DSH 事件**映射**为现有产品层事件（保持 HTTP + SSE + 生成 SDK 契约不变，D-004）；禁止业务模块直接 import DSH 类型。
  - 阶段 4：迁移器以 `message`/`part` JSON 为源写入 DSH v4 事件日志；`src/v2/**` 与 `SessionMessageTable` 读路径在迁移完成后删除（需先确认无外部消费者）。
  - 过渡期必须存在**双写/双读**的明确边界：读模型从事件日志派生，写路径只有一条（事件日志）。
- 复审条件：发现 `src/v2/**` 有不可替代的外部消费者（SDK/插件）；或产品层契约无法由 DSH 事件映射（则需在 Adapter 层合成事件，而非恢复 v2）。
- 证据：`ARCHITECTURE.md` §1.5（`session → v2(13)`、`server → v2(8)`、`v2 → session(3)`）；`PHASE0_REPORT.md` §4.6/§4.7；R-08/R-24；`SPIKES.md`「S2 结论」（DSH 事件日志能力）。
- 状态：已定（阶段 1 出口自主确认，2026-12-12，作为阶段 2 的前置决策）。

### D-023 历史消息读取容错：整页不失败 + 坏行隔离 + 显式上报

- 背景：D-005 判定「历史会话读取可整页失败（HTTP 400 空 body）」为活跃缺陷，并把它分期到阶段 2（读取契约容错）与阶段 4（读取宽容化 / 资产层）。
- 候选：
  - (a) 放宽 `MessageV2` schema（会改变 OpenAPI/SDK 契约，类型退化）；
  - (b) 响应体不做运行时强校验 + **跳过**未通过校验的行 + 响应头列出被跳过的 messageID + 错误日志；
  - (c) 响应体不做运行时强校验但**保留**坏行原样返回（仅日志）。
- 结论：**(b) 用于 `GET /session/:id/message`（分页与全量）；单条 `GET /session/:id/message/:msgID` 采用 (c)**（保留原样 + 响应头 + 日志）。两套后端（Effect HttpApi 与 legacy Hono）行为一致。
- 理由：
  - 整页失败是当前最严重的用户可见问题（历史会话空白），必须消除；
  - 坏行若原样混在列表里，渲染层 reducer 可能因未知 `type` / 缺必填字段而整页崩溃，**隔离才是真正的容错**；
  - 单条读取没有「页」需要保护，保留原样可以让客户端/迁移工具拿到原始数据；
  - 不放宽 schema，OpenAPI 与生成 SDK 的类型保持不变。
- 影响：
  - 新增共享模块 `packages/opencode/src/server/routes/instance/message-inspect.ts`（`inspectMessages` / `invalidMessagesHeaders` / `X-Opencode-Invalid-Messages`），两套后端共用；
  - 响应体改用 `HttpServerResponse.jsonUnsafe` / `c.json`（不做响应编码）；声明的 endpoint schema 不变；
  - 客户端 `packages/app/octoapp/context/sync.tsx`：非 2xx / 空 body / SDK error **进入显式错误态**（`history.error(sessionID)`），**不再把失败页写成 `[]`**；读到 `X-Opencode-Invalid-Messages` 时告警；
  - `httpapi/middleware/error.ts` 显式识别 `HttpApiSchemaError`：`kind === "Body"`（响应编码失败）返回**带 JSON body 的 500**，`Query`/`Params` 保持 400 但记录 `kind` 与 cause；
  - CORS `exposedHeaders` 两套后端统一为 `["Content-Length","X-Request-Id","Link","X-Next-Cursor","X-Opencode-Invalid-Messages"]`，并移除 legacy 路由级覆盖（Effect 的 CORS 中间件会覆盖 handler 的同名头）→ **顺带修复了基线失败 `session HttpApi > matches legacy paginated message link headers`**（server 块基线失败 15 → 14）。
- 复审条件：产品要求「坏行必须可见而不是被跳过」（则改为 (c) + UI 标记）；或迁移后确认历史数据全部可校验（则可收紧为强校验）。
- 证据：
  - 新增回归测试 `packages/opencode/test/server/history-message-tolerance.test.ts`（两套后端 × 2 场景，4/4 通过）；
  - **反向验证**：临时 `git stash` 掉源码改动后，同一测试在 effect 后端得到 `Expected: 200 / Received: 400`（复现原缺陷），hono 后端因未隔离而失败；恢复改动后 4/4 通过；
  - `test/server` 全量：240 pass / 14 fail（基线 15 fail，减少的正是被修复的分页头用例，**无新增失败**）；
  - `packages/opencode` 与 `packages/app` 的 `bun typecheck` 均通过。
- 状态：已定（阶段 2 自主确认，2026-12-12）。

### D-024 双后端 OpenAPI 契约漂移修复（路由集合 + 参数 schema）

- 背景：R-30 记录了阶段 0 实测的 Effect HttpApi 与 legacy Hono 契约漂移：3 条未登记的 Effect 独有路由、2 处参数 schema 不一致。`test/server/httpapi-bridge.test.ts` 的两条断言因此在基线上失败。
- 处置（按 `packages/opencode/src/server/routes/instance/AGENTS.md`「优先修源 schema」）：
  1. `GET /global/update-readiness`：legacy Hono **已实现但没有 `describeRoute`**，因此不在生成的 OpenAPI 里 → 补上 `describeRoute`（summary/description/operationId + 与 Effect 端一致的 `z.object({ ready: z.boolean(), reason: z.string().optional() })`），使两套 spec 都记录该路由。
  2. `POST /workspace-upgrade/preview` / `POST /workspace-upgrade/run`：确认**只有 Effect 树实现**（`httpapi/groups/workspace-upgrade.ts`），属于测试注释所说的「intentionally have no legacy Hono counterpart」→ 按注释要求把这两条登记进断言白名单（断言仍然是「集合完全相等」，未放宽）。
  3. `POST /session/{sessionID}/portable-share` 的 `scope`：Effect 发 `enum:["project"]`，Hono 发 `const:"project"` → **改 Hono**（`z.literal` → `z.enum(["project"])`）。SDK 由 Effect spec 生成（`packages/sdk/js/script/build.ts:12` 默认 `httpapi`），因此改 Hono 不影响生成 SDK。
  4. `GET /session/portable-progress/{operationID}`：Hono 有 `minLength: 1`，Effect 没有 → **加强 Effect**（`Schema.String.check(Schema.isMinLength(1))`），不削弱 legacy 校验，SDK 类型不变。
- 影响：`test/server` 全量由 240 pass / 14 fail 变为 **242 pass / 12 fail**（基线 15 fail → 12 fail），**无新增失败**；`packages/opencode` typecheck 通过。
- 复审条件：SDK 生成源改为 Hono spec（则需反过来对齐）；或上游/产品要求 workspace-upgrade 也提供 legacy 路由。
- 证据：`test/server/httpapi-bridge.test.ts`（22 pass / 1 fail，剩余 1 条为既有的 Studio board 双栈行为差异）；`src/server/routes/global.ts`、`src/server/routes/instance/httpapi/groups/session.ts:530-534`、`src/server/routes/instance/session.ts:227`。
- 状态：已定（阶段 2 自主确认，2026-12-12）。

### D-025 控制面通道：SDK stdio 数据面 + `octo-runtime` 自建 loopback 控制面

- 背景：D-007 选定方案 B（`sdk` 模板 + 2 行 controller patch + 自建插件）。S1-B 实测：**插入 controller 不改变 SDK 协议面**（`session/cancel` 仍为 `unknown … method`），因此控制面必须由自建插件暴露。需要决定通道形态。
- 候选：
  - (i) **保留官方 SDK stdio 数据面（`@deepseek-ai/dsh-sdk-client`）+ 自建控制面通道**；
  - (ii) patch `disabled: true` 关闭 `sdk-jsonrpc-server`，由自建 server 插件接管 stdio，在 `transport.onRequest` 里先处理自有方法、其余委托 `HarnessSdkJsonRpcServer.handleRequest`；
  - (iii) 用 `typertGateway` 的 HTTP/WS 传输暴露 controller 的 `@Remote` 方法。
- 结论：**(i)**，控制面为 **`octo-runtime` 插件自建的 loopback HTTP 通道 + 每次启动生成的 bearer token**（仅 127.0.0.1，随机端口）；(ii) 与 (iii) 不采用。
- 理由：
  - (i) 只依赖**公开且有文档的 API**（SDK client + 我们自己拥有的通道），DSH 是明示破坏性变更的 developer preview，升级风险最低；
  - (ii) 需要依赖 `HarnessSdkJsonRpcServer`（`packages/sdk/server/src/server.ts:113-143` 的构造与 `handleRequest`）、自行提供 `sdkSessionActivation`、复刻 `initialize` 的 loader await 与 `shutdown` 退出语义——**把 Adapter 绑死在 DSH 内部类上**；
  - (iii) 会引入 DSH 的 Typert 传输栈与 Remote 描述符解析，复杂度和升级面都更大，而进程内直接调用 `ctx.sessionController.*` / `ctx.sessions.*` / `ctx.sessionPersistence.*` 已经足够（S1-B 反射确认）。
- 影响：
  - `octo-runtime` 插件（纯 ESM，具名导出 `name` / `inject` / `apply`，**只写 stderr**）职责：① 暴露控制面 HTTP（cancel / list / search / fork / selectModel / modelCatalog / events / follow / projections / session 状态 / 持久化 stat·list·read）；② 进程内直接调用 `ctx.sessionController` 等服务；③ 启动时把监听端口与 token 通过 **stderr 首行**（或约定的握手文件）告知父进程。
  - 父进程（Adapter）负责：spawn（**独立 Node 24**，D-011）、`DSH_HOME` 隔离、`env` 整体替换 + `DSH_TELEMETRY_DISABLED=1`、读取握手、生命周期与崩溃重启、token 保管。
  - 端口与 token 必须在每次启动时重新生成；token 通过 env 传入（仅本机 loopback 使用）。
  - 安全评审要点：loopback 绑定校验、token 不落日志、进程退出即失效。
- 复审条件：
  - 安全评审要求「不监听任何 socket」→ 改为 **stdio fd 3** 通道（父进程 `stdio: ['pipe','pipe','pipe','pipe']`，插件从 fd 3 读写）；
  - DSH 把 controller 能力纳入官方 SDK 协议（则可去掉自建控制面）；
  - 控制面方法数量增长到需要双向流（则评估 WebSocket）。
- 证据：S1-B `~/dsh-spikes/S1/b/boot-probe.err`（服务面反射）、`~/dsh-spikes/S1/b/probe-b.json`（插入 controller 后 `session/cancel` 仍 unknown）；`packages/sdk/server/src/{index.ts:45-104,server.ts:113-143}`（(ii) 的依赖面）；`INTEGRATION_ADR.md` 能力矩阵。
- 状态：已定（阶段 2 自主确认，2026-12-12）。

### D-026 控制面与数据面的实现修订（阶段 2 落地）

- 背景：D-025 决定「官方 SDK stdio 数据面 + 自建 loopback 控制面」。实现时需要确定数据面是否引入 `@deepseek-ai/dsh-sdk-client` 依赖。
- 结论：
  1. **数据面使用自实现的原始 JSON-RPC stdio 客户端**（`packages/opencode/src/runtime/transport.ts`），**不引入** `@deepseek-ai/dsh-sdk-client` 依赖。
  2. **启动前校验 Node 运行时**（`assertNodeRuntime`）：拒绝 Bun 的 `node` shim 与低于 24.9.0 的版本，避免 DSH 抛 `Unsupported/no-context`（实测：`bunx --bun` 会把 Bun 的 node shim 放在 PATH 首位，报告 node 26.3.0，DSH 原生插件加载失败）。
  3. 控制面路由固定为：`GET /health`、`GET /session/list`、`GET /session/search`、`POST /session/cancel`、`POST /session/fork`、`POST /session/rename`、`POST /session/select-model`、`GET /session/model-catalog`、`GET /session/state`、`GET /session/events`（按 seq 从持久化重放）、`GET /session/persistence`、`GET /stream`（SSE，实时 `agent/assistant-stream`）。
  4. 错误映射：`session/not-found` → 404、`session/busy` / `agent-preset/conflict` → 409、非法请求 → 400、其余 500；Adapter 侧再归一为 `RuntimeError{kind}`。
- 理由：
  - 不引入 DSH 依赖可保持「业务层与 opencode 包不依赖 DSH 包」的边界，也避免 client 与 dsh 版本字符串必须相等的耦合；
  - SDK 协议只有 8 个方法 + 通知，分帧与错误处理简单（已用单元测试覆盖分片、错误、退出、server→client 请求）；
  - Node 预检把「环境不满足」变成显式错误，而不是运行时的原生插件加载失败。
- 影响：
  - `packages/octo-runtime`（DSH 插件）与 `packages/opencode/src/runtime`（Adapter）已落地；
  - 测试：`test/runtime` 11 个单元测试 + 5 个真实 DSH 集成测试（需 `OCTO_DSH_BIN`；未设置时自动跳过）；
  - 集成测试会**临时创建 profile**（`dsh-base` + `dsh-sdk-app` + 2 行 controller + octo-runtime + 测试用假 LLM 插件），插件通过 symlink 指向仓库目录，无需 pnpm 安装。
- 复审条件：SDK 协议发生不兼容变更（需重跑 `test/runtime` 并更新传输层）；或官方 client 提供了控制面能力（可替换自建控制面）。
- 证据：`packages/octo-runtime/index.js`；`packages/opencode/src/runtime/{transport,control,process,adapter,events}.ts`；`packages/opencode/test/runtime/{events,transport,integration}.test.ts`；实测输出「16 pass / 0 fail（含 5 个集成测试）」与「无 DSH 时 11 pass / 7 skip」。
- 状态：已定（阶段 2 自主确认，2026-12-12）。

### D-027 工具策略：先用 DSH 内置工具，OctoAgent 专有工具走「工具桥」增量接入

- 背景：阶段 3 需要恢复完整 Agent 执行能力。DSH `sdk` profile 实测提供 **30 个工具**（`request/header.tools`，S1-A）：`ask_user_question, bash, create_goal, edit, get_goal, glob, grep, job_kill, job_list, job_output, list_agents, plugin_manager, present, read, read_image, schedule_create, schedule_edit, schedule_list, schedule_view, send_message, skill, subagent, subagent_fork, todo_write, update_goal, wait_agent, web_fetch, workflow, working_directory, write`。OctoAgent 现有内置工具（`packages/opencode/src/tool/`）：`apply_patch, edit, extract_document, get_session_identity, glob, grep, insight_report_search, internel_image_generate, internel_style_template, invalid, jimeng_image_generate, knowledge_search, lsp, mcp-exa, plan, question, read, shell, skill, task, todo, tool-search, webfetch, websearch, write, load_components_docs`（另有插件工具与 MCP 工具）。
- 对照结论：

  | 类别 | 工具 | 处置 |
  |---|---|---|
  | 直接等价 | `read` `write` `edit` `glob` `grep` `bash`(shell) `web_fetch`(webfetch) `skill` `todo_write`(todo) `ask_user_question`(question) `subagent`(task) `working_directory` | 用 DSH 内置 |
  | DSH 独有能力 | `create_goal/get_goal/update_goal` `job_*` `schedule_*` `list_agents/send_message/wait_agent` `subagent_fork` `present` `workflow` `plugin_manager` `read_image` | 直接启用（阶段 7 评估 Agent Teams / 长程任务） |
  | OctoAgent 专有（DSH 无等价） | `apply_patch` `lsp` `websearch` `plan` `tool-search`（渐进披露）`knowledge_search` `insight_report_search` `extract_document` `get_session_identity` `jimeng_image_generate` `internel_image_generate` `internel_style_template` `load_components_docs` `mcp-exa` `invalid` | **工具桥**（见下） |

- 结论：
  1. **阶段 3 先以 DSH 内置工具 + 模型桥**跑通完整 Agent 执行（读/写/改/搜索/执行/子代理/技能/待办/提问）。
  2. OctoAgent 专有工具通过**工具桥**增量接入：DSH 插件用 `ctx.tools` 注册代理工具，执行时回调 OctoAgent 侧的 loopback HTTP（与模型桥同构），由 OctoAgent 用现有 `ToolRegistry` 执行。**不在 DSH 进程内重写这些工具**（它们依赖 Bun、SQLite、实例配置与权限体系）。
  3. `tool-search`（渐进披露）在 DSH 无等价（`ToolSchema.deferLoading` 是 DSH 侧概念，需评估是否可复用）。
- 理由：先让 runtime 可用、可验证，再按工具价值增量接入；避免在 DSH 进程内复制一套依赖 Bun 的工具栈。
- 影响：
  - 阶段 3 验收以「DSH 内置工具 + 模型桥可完成真实任务」为准；专有工具缺口进入阶段 6 的工具桥任务清单。
  - 工具桥需要：DSH 侧 `ctx.tools` 注册（名称/描述/JSON Schema 来自 OctoAgent 的工具定义）、OctoAgent 侧 `/runtime/tool/list` 与 `/runtime/tool/execute`、审批与权限语义对齐（DSH 审批只有 `allowed-once/rejected/cancelled`，OctoAgent 有 ruleset + always）、工具结果裁剪与 `toolResultPruner`。
  - **权限模型差异**必须在阶段 6 统一：OctoAgent 的 `Permission.Ruleset` 与 DSH 的 `permission-presets` + `approval/policy` 不是同一套语义。
- 复审条件：DSH 提供官方的「外部工具注册」扩展点（可省掉自建工具桥）；或专有工具在 DSH 侧重写成本低于桥接。
- 证据：S1-A `request/header.tools`（30 个工具名）；`packages/opencode/src/tool/` 目录清单与 `src/tool/registry.ts:1-60` 的导入；`docs/goal/deepseek-harness-migration/SPIKES.md` S1/S3。
- 状态：已定（阶段 3 自主确认，2026-12-12）。

### D-028 发布流水线门控：本 fork 允许但需显式开启

- 背景：`.github/workflows/publish.yml` 的 4 个 job 用 `if: github.repository == 'anomalyco/opencode'` 门控（version / build-cli / sign-cli-windows / build-electron），本 fork（`MyHeavenDyf/UXAI`）永远不满足；`GH_REPO` 还把 beta 仓库硬编码为 `anomalyco/opencode-beta`。任务书要求阶段 9 先修这个门控。
- 候选：(a) 直接把门控改成本 fork；(b) 允许本 fork 但要求显式开关；(c) 用 `vars.PUBLISH_REPOSITORY` 单变量。
- 结论：**(b)**——门控改为
  `github.repository == 'anomalyco/opencode' || (github.repository == 'MyHeavenDyf/UXAI' && vars.PUBLISH_ENABLED == 'true')`，
  并把 beta 仓库改为 `vars.BETA_REPO || 'anomalyco/opencode-beta'`。
- 理由：保留上游行为；本 fork 可发布，但**必须先设置仓库变量 `PUBLISH_ENABLED=true`**，避免在发布分支上误触发真实发布（本任务本身禁止发布）。beta 仓库名可配置，避免把 fork 的 beta 产物推到上游仓库。
- 影响：
  - 启用发布前需在仓库设置 `PUBLISH_ENABLED=true`（以及 beta 时的 `BETA_REPO`）；
  - `.github/workflows/stats.yml:12` 仍有同样的上游门控（统计工作流，不在本任务范围，未改）；
  - 本次改动**不触发任何发布**（无 tag、无 push）。
- 复审条件：产品要求 fork 默认允许发布（则改为 (a)）；或改用 `vars.PUBLISH_REPOSITORY` 统一管理。
- 证据：`.github/workflows/publish.yml`（4 处 `if` + `GH_REPO`）；用 `js-yaml` 解析验证 5 个 job 的 `if` 与 `GH_REPO` 表达式。
- 状态：已定（阶段 3 自主确认，2026-12-12，提前完成阶段 9 的该前置项）。

### D-029 工具桥设计（阶段 3.4 / 阶段 6 实现依据）

- 背景：D-027 决定 OctoAgent 专有工具通过工具桥接入。实现前需要确认 DSH 工具注册契约与参数格式。
- 已核验的 DSH 契约（`packages/core/tools/src/contracts.ts`、`index.ts:128-175`）：
  - 注册：`ctx.tools.register(definition, options?) → disposer`；`register` 会校验 `output` 必须是对象且含 `schema`（`JsonSchemaNode`）与 `render(args, value): ContentBlock[]`（`presentationMeta` 可选且必须是函数）、`timeoutMs` 类型，并拒绝保留名 `run_code`；**同名重复注册抛错**（按 scope 区分）。
  - `ToolDefinition extends ToolSchema`：`name` / `description` / `parameters`（**JSON Schema 对象**，`packages/llm/llm/src/types.ts:517-528`）+ `output` + `execute(args, exec): Promise<unknown>`（只返回声明的 canonical JSON 值）+ 可选 `projectContent` / `finalizeContent` / `timeoutMs`。
  - 执行上下文 `exec`（`ToolRunContext`）提供调用身份、取消信号与上下文延迟；实现必须转发 `exec.signal`。
  - 模型只看到 `name` / `description` / `parameters`（`schemas()` 白名单），`timeoutMs` 不发给模型。
- 设计：
  - **OctoAgent 侧**：`/runtime/tool/list` 返回 `[{ name, description, parameters }]`（直接复用我们工具的 `inputSchema` JSON Schema）；`/runtime/tool/execute` 接收 `{ name, args, sessionId }`，用现有 `ToolRegistry` 执行并返回 `{ value, content }`。
  - **DSH 侧插件**（`packages/octo-tool-bridge`）：对每个工具 `ctx.tools.register({ name, description, parameters, output: { schema: <宽松 JSON Schema>, render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }] }, execute: async (args, exec) => POST 桥并返回 value })`。
  - **会话上下文缺口（主要设计问题）**：OctoAgent 工具依赖 `ToolContext`（sessionID / messageID / agent / permission / abort）。DSH 会话与 opencode 会话不是同一实体，工具桥必须决定：为 DSH 会话在 opencode 侧维护**影子会话**（阶段 4 的会话映射），或只接入**无会话依赖**的工具（`websearch` / `knowledge_search` / `insight_report_search` / `extract_document` / `load_components_docs` / `internel_style_template` 等）。
  - **权限语义**：DSH 审批只有 `allowed-once / rejected / cancelled`；OctoAgent 是 `Permission.Ruleset` + always。工具桥必须在阶段 6 统一（不能在桥里绕过 DSH 审批）。
- 结论：先接入**无会话依赖**的专有工具（阶段 3.4），有会话依赖的工具（`get_session_identity`、图片生成、`tool-search` 渐进披露等）随阶段 4 的会话映射一起接入。
- 复审条件：DSH 提供官方的外部工具注册扩展点；或影子会话方案被阶段 4 的会话映射取代。
- 证据：`packages/core/tools/src/contracts.ts:20-70`、`packages/core/tools/src/index.ts:128-175`、`packages/llm/llm/src/types.ts:517-528`、`packages/core/tools/README.md`（`defineTool` 示例）。
- 状态：已定（阶段 3 自主确认，2026-12-12）。

### D-030 上下文对齐：OctoAgent 系统提示词块置于 DSH 系统消息之前

- 背景：DSH 自己组装系统提示词（persona、runtime-context 快照、技能目录、time-context），OctoAgent 另有 agent 提示词、环境块、项目指令、跨会话记忆与技能注入（`session/prompt.ts:918-945,1068`）。阶段 3 需要让 DSH runtime 的模型请求携带 OctoAgent 的上下文。
- 候选：(a) 用 DSH patch 覆盖 `system-prompt.personaPrefix`；(b) 在**模型桥**里注入 OctoAgent 上下文；(c) 在 DSH 进程内重写提示词模块。
- 结论：**(b)**——`src/runtime/context.ts` 的 `buildRuntimeContext` 组合 agent 提示词（无 agent 提示词时回落到 `SystemPrompt.provider(model)`，与 `prompt.ts:1068` 一致）、`SystemPrompt.environment(model)`、`Instruction.system()`、`MemoryStore.system(scopeID, budget, personal)`、`SystemPrompt.skills(agent)`；模型桥把这些块作为 `system` 消息**放在 DSH 自己的系统消息之前**。
- 理由：模型桥已经拥有真实的模型请求组装权，注入点最靠后也最准确；不需要 patch DSH，也不必在 DSH 进程内复制依赖 Bun/SQLite 的记忆与配置栈。
- 影响：
  - 记忆注入遵循现有规则：hidden/subagent agent 与 `memory` 配置关闭时跳过；
  - agent 选择目前来自请求体 `agent`（缺省用 `Agent.defaultAgent()`）；**DSH 会话 → OctoAgent agent 的映射在阶段 4 的影子会话中正式化**；
  - 顺序语义：OctoAgent 块在前（agent 身份与项目规则优先），DSH 的 persona/runtime-context 仍会送达模型；
  - 端到端验证：stub provider 收到的请求含多条 system 消息，且包含 `You are powered by the model named …` 与环境块。
- 复审条件：产品要求 DSH persona 优先；或 agent 映射需要按会话动态切换（阶段 4）。
- 证据：`packages/opencode/src/runtime/{context.ts,model-bridge.ts}`；`packages/opencode/test/runtime/model-bridge.integration.test.ts`（断言 system 消息数量与内容）；`session/prompt.ts:918-945,1068`。
- 状态：已定（阶段 3 自主确认，2026-12-12）。

### D-031 provider 兼容性矩阵：以桥级测试固化六类能力

- 背景：阶段 3 要求 provider 兼容性矩阵（流式 / reasoning / tool calling / 多模态 / usage / prompt cache）。
- 结论：用**桥级矩阵测试**（`test/runtime/model-matrix.test.ts`，opt-in）覆盖六类能力，stub OpenAI 兼容 provider 按 model id 切换行为：
  1. 流式文本（`block-start`/`text-delta`/`finish{stop}`）；
  2. reasoning（`reasoning` 块 + `reasoning-delta`）；
  3. tool calling（`tool-call` 块、原始 JSON arguments、`finish{tool-calls}`）；
  4. `length` → `finish{max-tokens}`；
  5. usage（含 `totalTokens`，缓存字段按 provider 能力出现）；
  6. provider 错误（HTTP 429）→ `finish{error}`。
- 过程中发现并修复的真实缺陷：`StreamChunkMapper.finish()` 在流已产生终止块（`finish` 或 `error`）后仍会追加一个 `finish{stop}`，导致 **DSH 收到两个终止块且最后一个是 stop**（掩盖了 `max-tokens` 与错误）。修复为「已终止则只关闭悬挂块，不再追加终止块」，并补了单元测试。
- 影响：矩阵为 opt-in（`OCTO_MODEL_MATRIX_TEST=1`），避免与其他 runtime 测试争用隔离环境；多模态（图片）仍待接入（图片块目前由插件内联为 data URL，尚未实现）。
- 复审条件：接入图片内联后补多模态用例；或新增 provider 家族需要额外断言。
- 证据：`packages/opencode/test/runtime/model-matrix.test.ts`（6 pass）；`packages/opencode/test/runtime/model-stream.test.ts`（9 pass，含「已终止不重复」用例）。
- 状态：已定（阶段 3 自主确认，2026-12-12）。

### D-032 历史迁移的 v4 事件格式约束（实测得出）

- 背景：阶段 4 的迁移器把 OctoAgent 的 `message`/`part` 行转换为 DSH v4 事件日志。实现中通过真实 DSH 校验迭代出三条**必须满足**的格式约束（否则 DSH 拒绝读取或拒绝 resume）。
- 约束（证据均来自 DSH 源码与实测错误）：
  1. **surface 事件必须带 `surfaceOp`**：`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result` 属于 surface-eligible 类型，缺少标记会抛 `SessionFormatError: <type> surfaceOp requires an object`（`packages/core/session/src/surface.ts:48-56,302-325`）。迁移时统一写 `surfaceOp: "append"`（顶层事件字段，不在 `data` 内）。
  2. **`tool/call` 必须先由 assistant 消息「广告」**：前一条 `assistant/message` 的 `content` 必须包含 `{ type: "tool-call", id, name, arguments }`，且 `tool/call` 事件的 `callId`/`name`/`arguments` 必须与之**完全一致**；`tool/result` 的 `message.toolCallId` 必须匹配（`packages/session/session-format-v3-to-v4/src/relationships.ts:150-180`）。否则抛 `tool/call <id> has no advertised tool lifecycle`。
  3. **已结算的 `assistant/message` 必须带 `turn`/`step` 与 `stream` 数组**：`assertAssistantSettlementShape`（`packages/core/session/src/index.ts:286-298`）要求 `turn`/`step` 为非负安全整数且 `Array.isArray(data.stream)`；迁移历史没有原始 attempt stream，写空数组。否则 resume 时抛 `seed assistant/message at index N has invalid settlement fields`。
- 迁移器设计（已实现）：
  - OctoAgent 侧 `src/runtime/history-export.ts` **只读**导出 `session` + `message`/`part`（以 `message`/`part` JSON 为源，不用 v2 投影，R-24）；
  - DSH 侧 `packages/octo-runtime` 的 `POST /migrate/session` 通过 `ctx.sessionPersistence.create/append/flush` 写入（格式、耐久与单写者由 DSH 负责，D-008）；
  - 事件顺序：`permission/preset` → `sandbox/mode` → `approval/policy` → 每轮 `turn/start` → `step/start` → `user/message`… → `assistant/message`（含 `tool-call` 块）→ `tool/call` → `tool/result` → `step/end` → `turn/end{completed}`；
  - 附件（`file` part）暂不迁移（需要资产层，阶段 4 后续）。
- 影响：
  - 迁移是**只读源 + 新写目标**，源库不被修改，天然可回滚（不切换即可）；
  - 影子会话映射（DSH session ↔ OctoAgent session）尚未建立，迁移后的会话在 OctoAgent 侧需要读模型投影才能展示（阶段 4 后续）；
  - 端到端验证：迁移后 `/session/events` 可重放、`/session/persistence` 可见、**`session/resume` 成功且 session active**。
- 复审条件：DSH 升级改变 v4 格式或校验；或迁移需要保留原始 attempt stream（则从 `part` 的 tool/text 增量重建 `stream`）。
- 证据：`packages/octo-runtime/index.js`（`migrateSession`）；`packages/opencode/src/runtime/history-export.ts`；`packages/opencode/test/runtime/migration.integration.test.ts`（1 pass / 14 断言：导出 2 条消息、迁移 1 轮、事件类型齐全、persistence 可见、resume 成功）。
- 状态：已定（阶段 4 自主确认，2026-12-12）。

### D-033 压缩：先以 `compaction-basic` 打通链路（阶段 5 第一步）

- 背景：D-010 决定分两步——先以 DSH 的 `compaction-basic` 打通压缩链路（事件、锁、surfaceOp 替换、token meter），再实现 `octo-compaction` 接管触发策略、选区与摘要提示词。
- 阶段 5 第一步已验证（真实 DSH + 模型桥 + stub provider）：
  - 通过 SDK 的 slash command 入口触发：`session/query` 发送 `[{ type: "text", text: "/compact" }]`，返回 `{ kind: "command" }`；
  - 事件日志出现完整生命周期：`compaction/start` → `compaction/summary`（含 `summary`）→ `compaction/end`；
  - 出现带 `surfaceOp: { op: "replace", startSeq, endSeq }` 的 `user/message`（唯一的 surface 变更）；
  - 摘要调用经模型桥完成（stub provider 收到请求）。
- 结论：`compaction-basic` 在我们的 profile（`sdk` 模板 + controller + octo-runtime + 模型桥）下**可用**，压缩链路已打通；`octo-compaction` 的目标是替换**触发策略 / 选区 / 摘要提示词**，而不是重写事件与锁语义。
- 影响：
  - Adapter 新增 `query()`（SDK 的普通输入与 slash command 入口）；
  - 阶段 5 后续：`octo-compaction`（`CompactionEngine` 子类）、与现有 1684 行实现的**语义等价评审**、工具结果裁剪（`ctx.toolResultPruner`）与图片 offload（`compaction-image-offload`）对齐、多轮压缩与超限恢复。
- 复审条件：现有压缩语义评审发现 `compaction-basic` 的选区/摘要不可接受（则必须实现 `octo-compaction`）；或 DSH 改变 `CompactionEngine` 抽象。
- 证据：`packages/opencode/test/runtime/compaction.integration.test.ts`（1 pass / 7 断言：三类事件齐全、`summary` 存在、`surfaceOp.op === "replace"`）；`packages/opencode/src/runtime/adapter.ts`（`query`）；`docs/subsystems/compaction.md`。
- 状态：已定（阶段 5 自主确认，2026-12-12）。

### D-034 runtime 开关与产品层接线（阶段 8 第一步）

- 背景：任务书的切换策略要求「开发验证 → 内部试运行（提供 Runtime 选择开关）→ 灰度 → 正式切换」。在此之前 DSH runtime 只存在于 Adapter 与测试中，产品层没有任何入口。
- 结论：
  - 新增访问时求值的 Flag：`OPENCODE_RUNTIME`（`dsh` 才启用）、`OPENCODE_RUNTIME_DSH_BIN`、`_DSH_HOME`、`_PROFILE`（默认 `octo`）、`_NODE_BIN`、`_PROVIDER`、`_MODEL`；
  - `src/runtime/service.ts` 按需启动并复用单个 DSH 进程，缺配置时抛出明确错误（不静默降级）；
  - 产品层新增**实验性**路由（两套后端都实现，路径与参数 OpenAPI 对齐）：
    `GET /experimental/runtime/status`、`GET /experimental/runtime/sessions`、`GET /experimental/runtime/session/:sessionID/messages`、`POST …/prompt`、`POST …/cancel`、`GET …/events`（SSE）。
- 理由：现有 session/message 契约完全不动，新增路由是**加法**，开启开关不可能回归现有 runtime；双后端都实现以免 dev/local（默认 effect-httpapi）与 prod/latest（hono）行为不一致。
- 影响：
  - 接线过程中发现并修复：Hono 侧若不补 `describeRoute`、不用 `SessionID.zod` 声明路径参数，会直接打破 `httpapi-bridge` 的**路由集合与参数 parity 断言**（effect 侧由 `httpapi/public.ts` 的参数 pattern 表补 `^ses.*`）。
  - 当前是「实验性入口」：DSH 会话尚未与产品层 session 列表/消息视图统一（读模型已就绪，UI 接线属阶段 8 后续）。
  - `test/server` 复跑两次均为 12 fail（与基线一致）；`provider HttpApi > matches legacy OAuth authorize response shapes` 在满载下偶发 30s 超时（单独运行 13.5s 通过）——记为负载敏感用例（R-29）。
- 复审条件：产品要求 DSH 会话出现在现有 session 列表（则需把读模型接入既有路由，而非新增路由）；或开关默认开启（需先完成阶段 9 验收）。
- 证据：`packages/core/src/flag/flag.ts`；`packages/opencode/src/runtime/service.ts`；`packages/opencode/src/server/routes/instance/{runtime.ts,httpapi/groups/runtime.ts,httpapi/handlers/runtime.ts}`；`packages/opencode/test/runtime/routes.test.ts`（3 pass）。
- 状态：已定（阶段 8 自主确认，2026-12-12）。

### D-035 压缩策略映射：OctoAgent 策略 → `compaction-basic` 配置（阶段 5）

- 背景：D-010/D-033 决定先以 `compaction-basic` 打通链路。`compaction-basic` 暴露策略配置（`thresholdRatio` / `headroomTokens` / `retainRatio`|`retainTokens` / `summarizationProvider|Model` / `maxTokens` / `compactionRetries` / `maxOverflowRetries` / `modelPolicies[]` / `auto`），但**没有摘要提示词覆盖**。
- 结论：把 OctoAgent 现有策略映射到该配置面（`src/runtime/service.ts` 的 `OCTO_COMPACTION_POLICY`，写入 profile patch 的 `compaction-basic` 行）：
  | OctoAgent | 值 | DSH 字段 |
  |---|---|---|
  | `session/overflow.ts` `COMPACTION_THRESHOLD` | `0.85` | `thresholdRatio` |
  | `session/compaction.ts` 保留近期上下文占比 `usable * 0.25` | `0.25` | `retainRatio` |
  | `SUMMARY_RESERVE_MIN` | `16_000` | `headroomTokens` |
  | 单次压缩内多级收缩（`SUMMARY_SHRINK_STEPS`） | 不可表达 | — |
  | `SUMMARY_RESERVE_SHARE = 0.15`（按窗口比例） | 不可表达（DSH 为绝对值） | — |
  | 保留近期 token 的 `[2_000, 15_000]` 夹取 | 不可表达 | — |
  | 摘要提示词 / 工具输出裁剪 2000 字符 | 不可表达（`compaction-basic` 无提示词配置） | — |
- 影响：
  - 触发阈值与保留比例已按我方策略生效；**摘要提示词、收缩步骤、比例型预留与夹取仍是缺口**，需要自研 `CompactionEngine` 才能补齐（阶段 5 后续）。
  - 语义等价评审的结论：**部分等价**（阈值/保留/重试可对齐；摘要与裁剪语义不同），必须保留我方压缩测试作为语义基线。
- 复审条件：产品要求摘要提示词与裁剪语义完全一致（则实现自研 engine）；或 DSH 为 `compaction-basic` 增加提示词/比例配置。
- 证据：`packages/opencode/src/runtime/{service.ts,profile.ts}`；`packages/opencode/test/runtime/profile.test.ts`（断言 patch 含 `thresholdRatio: 0.85` 等）；`session/overflow.ts:5`；`session/compaction.ts:52-89`；`packages/compaction/compaction-basic/src/types.ts`。
- 状态：已定（阶段 5 自主确认，2026-12-12）。

### D-036 profile 物化：产品只需环境变量即可启动 runtime

- 背景：D-007 的方案 B 依赖「命名 profile + patch 行」，但仓库里此前没有 profile 模板，测试都是手工搭 profile。产品要可发布，必须能仅凭环境变量启动。
- 结论：`src/runtime/profile.ts` 的 `ensureProfile` 负责物化 profile：
  - `package.json`（bundles = `dsh-base` + `dsh-sdk-app`）；
  - `cordis.patch.yml`：插入 `session-controller`、`workspace-controller`、三个 OctoAgent 插件行，以及 `compaction-basic` 的策略配置（D-035）；
  - `node_modules` 中为 OctoAgent 插件建立符号链接（发布时由安装步骤提供真实包）。
- `service.ts` 在启动前调用 `ensureProfile`，并**同时启动模型桥与工具桥**，把 `OCTO_MODEL_BRIDGE_URL/TOKEN`、`OCTO_TOOL_BRIDGE_URL/TOKEN`、`OCTO_MODEL_BRIDGE_PROVIDERS` 注入子进程环境。
- 影响：
  - 端到端验证（`test/runtime/service.integration.test.ts`）：仅设置 `OPENCODE_RUNTIME=dsh` 与 5 个环境变量，runtime 成功启动、profile 物化、两个桥就绪，**完整跑通一轮对话**（提交消息含 stub provider 的 `service OK`，且有实时 `part.delta`）。
  - 发布形态仍需：随包 Node 24（D-011）、DSH 运行时闭包、profile 依赖（当前用符号链接，生产应为已安装包）。
- 复审条件：profile 需要按用户/工作区定制；或插件改为 npm 安装而非链接。
- 证据：`packages/opencode/src/runtime/{profile.ts,service.ts}`；`packages/opencode/test/runtime/{profile.test.ts,service.integration.test.ts}`（2 + 1 项通过）。
- 状态：已定（阶段 5/8 自主确认，2026-12-12）。

### D-037 token meter 对齐与 Memory 适配方案（阶段 5）

- token meter：
  - DSH 的 `ctx.tokenMeter` 把用量聚合进**会话投影** `projections.values.tokenUsage`（`uncachedInputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`），控制面 `/session/list` 已返回；
  - 新增 `readTokenUsage(control, sessionId)` 与产品层路由 `GET /experimental/runtime/session/:sessionID/usage`（**两套后端都实现**，保持 parity），把 DSH 用量暴露给产品层；
  - 与 OctoAgent 现有 `MessageV2` usage（`tokens.input/output/reasoning/cache`）的字段口径差异：DSH 的 `uncachedInputTokens` 不含缓存命中，OctoAgent 的 `input` 语义需按 D-005/§4.3 对齐说明——**本步只做暴露，不改写既有计费展示**。
- Memory：
  - 现有 `MemoryExtract.extract` 通过 `input.sessions.messages({ sessionID })` 读取 **OctoAgent 会话消息**；DSH 会话在 opencode 侧没有对应消息行，因此**不能直接复用**；
  - 可行接缝：把 DSH 事件经读模型物化为 `MessageV2.WithParts`（`buildMessageViews` 已有简化视图，需补 `info`/`parts` 形状），并向 `extract` 注入一个只实现 `messages()` 的**影子 sessions 服务**（复用阶段 4.5 的 `runtime_session_map` 做身份解析）；
  - 触发点：Adapter 收到 `session.status → idle` 时触发一次提取（与现有 `session.idle` 语义一致），并复用现有守卫（`OCTO_DISABLE_MEMORY`、实例存活、配置开关）。
  - **本步只定方案**（实现列入阶段 5 剩余），因为需要先把消息物化与游标语义（`persist.readCursor` 按 messageID）对齐。
- 复审条件：产品要求 DSH 会话的记忆与现有会话完全一致（则必须实现物化 + 影子服务）；或 DSH 提供会话消息导出 API。
- 证据：`packages/opencode/src/runtime/read-model.ts`（`readTokenUsage`）；`src/server/routes/instance/{runtime.ts,httpapi/groups/runtime.ts,httpapi/handlers/runtime.ts}`；`src/memory/extract.ts:195-240`（`sessions.messages` 依赖）；`src/memory/worker.ts:193-213`（守卫与调用形态）。
- 状态：token meter 暴露已实现；Memory 适配方案已定（实现待做）。

### D-038 审批持久规则：「always」授权落盘（R-19 关闭）

- 背景：R-19 记录「权限 always 授权当前不落盘」（`permission/index.ts:260-266` 仅内存 `approved.push`；全仓仅 `:160` 读 `PermissionTable`），实例销毁即丢失。任务书阶段 6 要求「审批持久规则 + 跨重启恢复」。
- 结论：在 `Permission.reply` 的 `always` 分支落盘——把更新后的 `approved` 规则集写入 `PermissionTable`（按 `project_id` upsert），保留既有读取路径，因此**实例重建后授权自动恢复**。
- 影响：
  - 新增回归测试 `test/permission/persist.test.ts`：第一次实例 ask → reply always → 销毁全部实例 → 同目录第二次实例 ask **不再询问**（1 pass）。
  - 既有 `test/permission/next.test.ts` 需要**每测重置数据库**：这些测试共享 `ProjectID.global`（`project.ts:257` 在无法派生 id 时回落到全局 id），而持久化后前一个测试的 always 授权会泄漏到后一个测试，导致「timed out waiting for N pending」。已加 `beforeEach(resetDatabase)`（**只增加隔离，未删测试、未降低断言**），79 项全部通过；`test/permission` + `permission-task` 合计 **113 pass / 0 fail**。
- 复审条件：产品要求 always 授权按会话而非按项目持久；或需要「撤销已持久授权」的产品入口（当前无 UI 入口，仅数据层）。
- 证据：`packages/opencode/src/permission/index.ts`（reply 的 always 分支落盘 + 日志）；`packages/opencode/test/permission/{persist.test.ts,next.test.ts}`；`src/project/project.ts:255-258`（global project 回落）。
- 状态：已定（阶段 6 自主确认，2026-12-12）。

### D-039 Skill 根目录映射：OctoAgent 技能对 DSH 可见（阶段 6.2）

- 背景：OctoAgent 的技能来自 `~/.config/octo/skill`（统一目录，depth-1 `<name>/SKILL.md`）、项目 `.opencode/skill(s)`、`.claude/skills`、`.agents/skills`，并由 `skill_config.json` 过滤；DSH `skill-filesystem` 的默认根只有项目 `.dsh/skills`（rank 100）、`.agents/skills`（200）与用户根（400/500），**不包含** `.opencode/skill(s)`、`.claude/skills` 与 octo 全局目录。
- 结论：profile 物化时为 `skill-filesystem` 写入 `customSkillDirs`（rank 300，介于项目根与用户根之间）：
  `~/.config/octo/skill`、`<cwd>/.opencode/skill`、`<cwd>/.opencode/skills`、`<cwd>/.claude/skills`。
- 验证：service 集成测试在 workspace 写入 `.opencode/skill/octo-demo/SKILL.md`，跑一轮对话后断言**注入的运行时上下文包含 `octo-demo`**（2 pass）。
- 缺口（阶段 6 后续）：
  - `skill_config.json` 的 `import`/`type`/`agent` 过滤在 DSH 无等价（需要自建 skill provider 或过滤插件）；
  - DSH 的技能注入是「目录摘要 + `skill` 工具按需加载」，与我方 `skill.used` 追踪、Studio policy 的对齐尚未做；
  - 全局 `~/.config/octo/skill` 在测试中未覆盖（避免读用户真实配置）。
- 复审条件：需要按 `skill_config.json` 过滤（则自建 skill provider 插件）；或 DSH 提供 provider 级过滤配置。
- 证据：`packages/opencode/src/runtime/{profile.ts,service.ts}`（`skillDirs`）；`packages/opencode/test/runtime/{profile.test.ts,service.integration.test.ts}`；DSH `packages/skill/skill-filesystem/src/index.ts:48-75,251-260`。
- 状态：已定（阶段 6 自主确认，2026-12-12）。

### D-040 MCP 映射与 OAuth 路径（阶段 6.3）

- 背景：DSH `mcp-manager` 只支持 `stdio` 与 `streamable-http`，且**没有 OAuth**——授权挑战表现为普通连接失败，无 needs-auth、无 token 存储、无交互登录（`packages/mcp/mcp-manager/README.md:178,192`；Dev Note 指出 OAuth 应落在 credential-record 与 authorization seam 上，并保留 `needs-auth` 状态）。
- 结论：
  1. **映射**：新增 `packages/octo-mcp-bridge` 插件，把 OctoAgent 的 MCP 服务器（内置 + 配置）注册进 `ctx.mcpManager`；profile 物化时显式 `insert` `mcp-manager` 行（它只在 `web-app` bundle 声明），并 `inject: [credentials]`。
     - `local` → `stdio`（command/args/env）；`remote` → `streamable-http`（url/headers）；
     - DSH entry schema 要求显式 `toolCallTimeoutMs` / `closeTimeoutMs`，按我方 `timeout` 推导（缺省 5000；`startupTimeoutMs = max(30000, timeout)`）。
  2. **OAuth 路径（自建）**：以 OctoAgent 的 `McpAuth` 凭据记录为权威，桥暴露授权 seam：
     - `GET /runtime/mcp/auth/state?name=` → `{ hasTokens, expired }`（`McpAuth.get` + `isTokenExpired`）；
     - `POST /runtime/mcp/auth/start` → 复用我方 `MCP.startAuth`（返回 `authorizationUrl` + `oauthState`）；
     - `POST /runtime/mcp/auth/finish` → 复用我方 `MCP.finishAuth`；
     - 插件每 5s 轮询配置与 token，**token 出现后用 `Authorization: Bearer …` 重新注册**该服务器（dispose + register），从而在没有 DSH OAuth 的情况下完成授权闭环。
  3. 控制面新增 `GET /mcp/servers`（`ctx.mcpManager.list()`）与 `/mcp/auth/*` 代理，产品层可观测「needs-auth」并驱动授权。
- 影响：
  - 端到端验证：service 集成测试配置一个 `octo-test-mcp`（remote），断言 DSH `mcp-manager` 列表中出现该服务器、`auth/state` 返回 `hasTokens: false`（3 pass）。
  - 单元测试覆盖 `toDshEntry`：stdio 映射、remote + bearer 注入、禁用与不支持类型跳过（3 pass）。
  - 缺口：DSH 无 `needs-auth` 状态，插件目前以「注册 + 轮询 token」近似；我方 `skill_config`/`mcp` 的 per-agent 工具裁剪（`toolsForAgent`）在 DSH 侧未对齐；SSE transport 的 MCP 服务器 DSH 不支持（会跳过）。
- 复审条件：DSH 提供 OAuth/needs-auth；或需要 per-agent MCP 工具裁剪（则需自建 mcp-client 插件）。
- 证据：`packages/opencode/src/runtime/{mcp-bridge.ts,profile.ts,service.ts,control.ts}`；`packages/octo-mcp-bridge/index.js`；`packages/octo-runtime/index.js`（`/mcp/*` 路由）；`packages/opencode/test/runtime/{mcp-bridge.test.ts,service.integration.test.ts}`；DSH `packages/mcp/mcp-manager/src/index.ts:83-100,269-303`。
- 状态：已定（阶段 6 自主确认，2026-12-12）。

### D-041 插件体系映射：在桥边界应用我方插件 hook（阶段 6.4）

- 背景：OctoAgent 的插件体系是进程内 TS API（`packages/plugin` 18 个 hook + 14 个内置插件）；DSH 是 Cordis 插件体系，两者不兼容。DSH runtime 通过**模型桥 / 工具桥**跨越进程边界，因此插件落点选在桥上。
- 结论：在桥边界应用与 in-tree 相同语义的 hook：
  | hook | 落点 | 依据 |
  |---|---|---|
  | `tool.definition` | 工具桥 `/runtime/tool/list`（改写 description / parameters） | `src/tool/registry.ts:358` |
  | `tool.execute.before` | 工具桥 `/runtime/tool/execute`（改写 args） | `src/session/prompt.ts:1141` |
  | `tool.execute.after` | 工具桥 `/runtime/tool/execute`（改写 title / output / metadata） | `src/session/prompt.ts:1220` |
  | `chat.params` | 模型桥（temperature / topP / topK / maxOutputTokens / options） | `src/session/llm.ts:168-188` |
  | `chat.headers` | 模型桥（合并到 provider 请求头） | `src/session/llm.ts:186-205` |
- 不适用 / 未映射：`event`、`config`、`auth`、`provider`、`chat.message`、`permission.ask`、`command.execute.before`、`shell.env`、`experimental.*`（依赖 in-tree 会话/权限/命令模型；DSH 侧由 controller 与 approval 管线承担）。`tool`（插件自定义工具）已通过工具桥的 allow-list 之外机制未覆盖——插件注册的工具需要显式加入 `DEFAULT_TOOL_ALLOWLIST` 或改用 DSH 工具注册。
- 影响：
  - 插件在 DSH runtime 中**仍然生效**（参数/头部/工具定义/工具前后置），无需重写为 Cordis 插件；
  - 验证：工具桥 4 项、模型桥集成与 provider 矩阵（6 项）全部通过，无回归。
- 复审条件：需要 `shell.env` / `permission.ask` 等会话级 hook 在 DSH 生效（则需要更深的会话映射，阶段 4.5 的影子会话）。
- 证据：`packages/opencode/src/runtime/{tool-bridge.ts,model-bridge.ts}`；`packages/opencode/test/runtime/{tool-bridge.test.ts,model-matrix.test.ts,service.integration.test.ts}`。
- 状态：已定（阶段 6 自主确认，2026-12-12）。

### D-042 沙箱与安全姿态（阶段 6.5）

- 结论：
  1. **遥测强制关闭**：子进程环境固定 `DSH_TELEMETRY_DISABLED=1`，且环境整体替换父进程（不继承），测试断言父环境变量不泄漏。
  2. **权限预设收紧**：profile 物化整体替换 `permission` 行，只保留 `read-only` 与 `workspace-write`（均 `approval: ask`），**移除 `danger-full-access`（approval: never）**，`defaultPreset: workspace-write`；因此 Windows 的 partial 沙箱（`windows-acl`）始终有审批兜底。
  3. **审批持久**：`always` 授权按项目落盘并跨重启恢复（D-038）。
  4. **凭据**：MCP 以我方 `McpAuth` 为权威（D-040）；控制面 loopback + 每次启动生成的 bearer token（D-025/D-026）。
- 验证：profile 测试断言 patch **不含** `danger-full-access` 且含 `defaultPreset: workspace-write`；`process-env` 测试断言遥测关闭与不继承；service 集成测试确认 runtime 在该姿态下正常启动并完成一轮对话（3 pass）。
- 未决（阶段 9 前）：事件日志脱敏、保留期与删除权（DSH 无 session 删除）、第三方许可清单、ARM64/Windows 实机验证。
- 证据：`packages/opencode/src/runtime/{profile.ts,process.ts,service.ts}`；`packages/opencode/test/runtime/{profile.test.ts,process-env.test.ts,service.integration.test.ts}`；`docs/goal/deepseek-harness-migration/SECURITY_REVIEW.md` §3。
- 状态：已定（阶段 6 自主确认，2026-12-12）。

### D-043 多 Agent 委派：OctoAgent Agent → DSH Agent Preset（阶段 7.1–7.3）

- 背景：DSH 的委派面是 `ctx.subagents` provider（base 已挂 `spawn` / `fork`）与 `tool-subagent`；子 Agent 的「人设」只能通过 **agent preset**（Cordis 插件组合）注入。`agent-preset-registry` 与 preset 感知的 `tool-subagent` 只在 `web-app` bundle 声明，sdk profile 需要显式 `insert` / patch。OctoAgent 自己有 agent 注册表（`octo_make` / `octo_design` / `octo_code` 等，含 hidden）。
- 结论：
  1. profile 物化时 `insert` `agent-preset-registry`（`default` = 第一个可委派 agent），并 patch `tool-subagent` 行（`provider: spawn`、`toolName: subagent`、`allowedAgentPresets: [<可委派 agent id>]`）——patch 行会整体替换 config，因此重复 base 行的 `provider`/`toolName`。
  2. 新增 `packages/octo-agent-presets` 插件：从 agent 桥读取 OctoAgent agent 目录（**含完整 prompt**），为每个「非 hidden 且有 prompt」的 agent 注册一个 DSH preset，其唯一子插件是 `packages/octo-agent-persona`（`mountOnly`，只作为 preset 子插件挂载）。
  3. `octo-agent-persona` 用 `ctx.systemPrompt.section({ complete: true, interpolate: false })` 把该 agent 的 prompt 装成子 Agent 的**完整系统提示词**（sdk profile 无其它 complete section，不会冲突；`interpolate: false` 防止 OctoAgent prompt 里的花括号被变量插值破坏）。
  4. 控制面新增 `GET /agents/presets`（`ctx.agentPresets.list()`，含 `broken` 诊断）与 `GET /capabilities`（`subagents` / `agentTeams` / `jobs` / `agentPresets` / `mcpManager` 是否挂载）。
- 验证（真实 DSH）：
  - service 集成断言 preset 列表包含 `octo_make` 且**无 `broken`**（preset 激活失败会以 `broken` 上报，因此该断言同时证明 persona 子插件成功挂载）；
  - `GET /capabilities` 断言 `subagents` / `agentTeams` / `jobs` / `agentPresets` / `mcpManager` 全部为 true（阶段 7 的 provider / team / jobs 面确认可用）；
  - profile 单元测试断言 registry 行、`tool-subagent` allowlist，以及 persona 包**只链接不作为顶层行**。
- 缺口（如实记录）：
  - **未做端到端「模型真实委派」验证**：`subagent` 工具带 `agent_preset` 的实际子 Agent 运行需要真实 provider/model 调用，本轮未执行；preset 挂载与能力面已验证（R-44）。
  - `allowedAgentPresets` 在 profile 物化时是**静态快照**；运行期新增的 agent 不会自动进入 allowlist（需要重新物化 profile）。
- 复审条件：需要端到端委派验证（接真实 provider）；或需要运行期动态 allowlist（改由插件动态注册工具参数）。
- 证据：`packages/opencode/src/runtime/{profile.ts,service.ts,agent-bridge.ts,control.ts}`；`packages/octo-agent-presets/index.js`；`packages/octo-agent-persona/index.js`；`packages/octo-runtime/index.js`（`/agents/presets`、`/capabilities`）；`packages/opencode/test/runtime/{profile.test.ts,service.integration.test.ts}`；DSH `packages/preset/agent-preset-registry/src/{index.ts,definition.ts}`、`packages/subagent/tool-subagent/src/preset-selection.ts`。
- 状态：已定（阶段 7 自主确认，2026-12-12）。

### D-044 长程任务：跨进程 Task Registry + Plan / Checkpoint / Milestone / 验收（阶段 7.4–7.12）

- 背景：DSH 的 `jobs` 是**进程内**的、`goal` 生命周期绑定单个 session，DSH 的 `plan/` 只是 plan-mode（引导式），**没有跨进程可恢复的任务计划**；任务书要求「跨进程恢复长程任务」「不重复执行已完成的副作用任务」「最终结果具备明确验收状态」。
- 结论：在 OctoAgent 侧建立**持久**编排层（真相源仍是 DSH JSONL，任务表是派生控制数据）：
  1. `runtime_task` 表（`src/runtime/task-registry.sql.ts` + Drizzle 迁移 `migration/20261212080000_runtime_task`）：`queued/running/succeeded/failed/cancelled`、payload/result/error、时间戳。
  2. `TaskRegistry.claim(id, from, to)`：**compare-and-set**（`UPDATE … WHERE id=? AND status=?` + `RETURNING`），保证同一 step 只有一个执行者。
  3. `src/runtime/task-plan.ts`（`TaskPlan`）：plan = 一个 `plan` 任务 + 若干 `plan.step` 任务（id = `<planId>:<stepId>`，稳定且不可重复）：
     - 依赖与**环检测**、入参校验（空计划 / 重复 id / 未知依赖直接拒绝）；
     - `claim`（依赖未完成 → `blocked`；已 running → `already-running`；已结束 → `already-finished`）；
     - `complete`（**验证不通过按失败处理**，进入修复路径）；`fail`（`attempts < maxAttempts` 时**重新排队**并保留 `lastError` 作为修复上下文，否则终态 failed）；
     - `checkpoint`（每 step 持久化进度）、`milestone`（plan 级里程碑）；
     - `resume`（中断的 step 重新排队；**副作用 step 重新排队但保持 `resumeBlocked`**，必须 `force` 才能再次执行 → 不重复执行副作用）；
     - `cancel`；`run(executor, { concurrency, force, signal })`（并行执行、失败分支只阻塞其依赖链）；
     - `status` 给出**明确验收状态**：`pending` / `accepted`（全部成功）/ `partial`（部分成功）/ `rejected`（无成功）/ `cancelled`；被失败依赖阻塞的 step 不再让计划停留在 pending。
  4. `src/runtime/task-bridge.ts` + 控制面 `/tasks/*`：把 registry 与 plan 操作暴露给 DSH 与产品层（计划状态在 OctoAgent 库中，DSH 重启不丢）。
- 验证：
  - 单元（`test/runtime/task-plan.test.ts` 10 项 + `task-registry.test.ts` 4 项）：顺序依赖与验收、**不重复执行**（running/finished 拒领）、部分失败与阻塞、修复重试至耗尽、验证失败即失败、checkpoint/milestone、中断恢复与副作用保护、并发上限、非法计划拒绝、取消；
  - 控制面集成：通过 DSH 控制面创建计划 → 依赖未完成时拒领 → claim/checkpoint/milestone/complete → `acceptance: accepted`；
  - **跨进程证据脚本** `script/verify-task-durability.ts`（真实文件 DB）：关闭句柄后用独立 SQLite 句柄读回，确认计划/步骤/检查点/里程碑落盘，`resume` 后副作用 step 处于 `resumeBlocked` 且**不带 force 无法再次领取**。
- 缺口（如实记录）：
  - **step 的自动执行器尚未接入 DSH 委派**：`TaskPlan.run` 接受注入的 executor，控制面提供 claim/complete 手动驱动；「由 DSH subagent 自动执行 plan step」的接线未做（阶段 7 剩余项）。
  - 计划查询目前扫描 `runtime_task` 全表按 `planId` 过滤（步骤量级小，可接受；规模化需加索引列）。
- 复审条件：需要自动委派执行（则实现 DSH 侧 step executor）；或计划步骤数量达到需要专用索引的量级。
- 证据：`packages/opencode/src/runtime/{task-registry.sql.ts,task-registry.ts,task-plan.ts,task-bridge.ts,service.ts,control.ts}`；`packages/opencode/migration/20261212080000_runtime_task/`；`packages/opencode/test/runtime/{task-registry.test.ts,task-plan.test.ts,service.integration.test.ts}`；`packages/opencode/script/verify-task-durability.ts`。
- 状态：已定（阶段 7 自主确认，2026-12-12）。

### D-045 DSH 会话接入既有 session 列表 / 消息视图（阶段 8.4）

- 背景：产品层通过既有契约读取会话（`GET /session`、`GET /session/:id`、`GET /session/:id/message`），返回 `Session.Info` 与 `MessageV2.WithParts`。DSH 的 session id 形如 `session-1`，**不满足 OctoAgent `SessionID`（`ses` 前缀）**，且 DSH 事件日志里没有 assistant 行的 `parentID` / `path` / `cost` / `tokens` 等必填字段。
- 结论：
  1. 新增 `src/runtime/session-view.ts`：**产品面向的 id 用影子映射里的 `octo_session_id`**（`RuntimeSessionMap`，缺失时铸造 `ses_…` 并落盘），DSH id 只在内部使用；
  2. 列表项投影为 `Session.Info`：`projectID` 用 `Project.fromDirectory(directory)` 解析（失败回落 `ProjectID.global`）、`slug = dsh-<dshId>`、`time.created/updated`、`parentID` 取父会话的影子 id；**跳过 DSH 的 blank session**（无任何 turn，DSH 保留它用于复用）；标题来自派生读模型（`session/title` 事件），必要时刷新投影（每次列表最多刷新 10 个，避免全量读日志）；
  3. 消息投影复用 `toWithParts`，并**补齐 schema 必填字段**（`parentID` = 最近一条 user 消息、`mode: "dsh"`、`agent`、`path {cwd,root}`、`cost: 0`、`tokens` 全 0），id 归一化为 `msg_` / `prt_` 前缀；
  4. 三个路由在 `runtimeEnabled()` 时叠加 DSH 数据，**双后端同一实现**：Hono 与 Effect HttpApi 都调用 `mergeRuntimeSessions` / `getRuntimeSessionInfo` / `getRuntimeSessionMessages`，并同样走 `inspectMessages` 隔离（`X-Opencode-Invalid-Messages`）。
- 验证：
  - 单元（`test/runtime/session-view.test.ts` 3 项）：投影行**通过 `inspectMessages`（即两端后端共用的响应 schema 校验）**、assistant 必填字段、缺 `request/header` 时仍可用；
  - 集成（真实 DSH）：跑一轮对话后，DSH 会话出现在 `listRuntimeSessionInfos()`（`ses` 前缀 id、projectID、directory、时间戳），`getRuntimeSessionInfo` 可取单条，`getRuntimeSessionMessages` 返回 ≥2 条且文本含用户输入与模型输出，**`inspectMessages` 无 invalid**；与 in-tree 列表合并后不重复；
  - `test/runtime` **81 pass / 8 skip / 0 fail**；`test/server` **12 fail（与基线一致，无新增）**；typecheck 通过。
- 缺口（如实记录，R-46）：
  - **工具调用未投影为 message part**：`tool/call` / `tool/result` 事件暂未进入消息视图（只有 text / reasoning）；
  - **运行时会话不支持分页**：`limit` / `before` 对 DSH 会话无效（返回全量历史）；
  - **未接线标准 prompt 路由**：向 DSH 会话发消息仍走实验性 `/runtime/session/:id/prompt`，`POST /session/:id/message` 的流式契约尚未映射；
  - 列表每次最多刷新 10 个会话的投影，未刷新者标题回落到映射标题/默认值。
- 复审条件：需要工具调用在消息视图可见（补 ToolPart 投影）；或需要标准 prompt 路由映射（阶段 8.5/9）。
- 证据：`packages/opencode/src/runtime/{session-view.ts,memory.ts}`；`packages/opencode/src/server/routes/instance/session.ts`；`packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts`；`packages/opencode/test/runtime/{session-view.test.ts,service.integration.test.ts}`。
- 状态：已定（阶段 8 自主确认，2026-12-12）。

### D-046 工具调用投影 + Electron 主进程 runtime 接入（阶段 8.4 收口 / 8.5 Electron）

- 背景：
  1. R-46①：DSH 的 `tool/call` / `tool/result` 是独立事件，产品消息视图只投影了 text / reasoning，工具过程不可见；
  2. 阶段 8.5：桌面端 sidecar 通过 `utilityProcess.fork` 运行在 **Electron 42 的 Node** 内，而 DSH 不支持该指纹（R-37），必须以独立 Node 子进程承载（D-011）。
- 结论：
  1. **工具 part 投影**：`toWithParts` 缓冲 `tool/call`，挂到**同一轮的 assistant 消息**上（该轮没有 assistant 消息时刷入合成 assistant 行）；`tool/result` 把状态置为 `completed`（`output`/`title`/`metadata`/`time`）或 `error`；无结果的调用保持 `running`；`arguments` 非 JSON 时回落 `{ raw }`。投影行仍通过两端共用的 `inspectMessages`。
  2. **Electron 主进程**：`packages/desktop/src/main/runtime-env.ts` 的 `resolveRuntimeEnv` 只在 `OPENCODE_RUNTIME=dsh`（显式 opt-in）时启用，解析 `OPENCODE_RUNTIME_DSH_BIN`（显式值优先，否则 `<resources>/dsh/lib/bin.js`，**不存在则不启用**）、`OPENCODE_RUNTIME_DSH_HOME`（默认 `<userData>/dsh`，**隔离的 dshHome**）、`OPENCODE_RUNTIME_PROFILE`（默认 `octo`）、`OPENCODE_RUNTIME_NODE_BIN`（显式 → 捆绑 Node → PATH 上的 `node`；**拒绝 Electron 自身可执行文件**）、provider/model（缺失则不启用）；`createSidecarEnv` 合并结果并记录启用/未启用原因。运行期 Node 版本仍由 `assertNodeRuntime` 在 spawn 前校验。
- 验证：
  - 工具 part：单元 4 项（含 completed / error / running 三态与 `inspectMessages` 无 invalid）；`test/runtime` **82 pass / 8 skip / 0 fail**；
  - Electron：`packages/desktop` `runtime-env.test.ts` **7 pass**（默认关闭、捆绑解析、显式覆盖、捆绑 Node、拒绝 Electron 可执行文件、缺运行时、缺 provider/model）；`packages/desktop` typecheck 通过。
- 缺口：R-46 的分页、标准 prompt 路由、投影刷新上限仍未做；Studio 与资产库未接入 DSH 会话（R-47）。
- 证据：`packages/opencode/src/runtime/memory.ts`；`packages/opencode/test/runtime/session-view.test.ts`；`packages/desktop/src/main/{runtime-env.ts,runtime-env.test.ts,server.ts}`。
- 状态：已定（阶段 8 自主确认，2026--12-12）。

### D-047 R-34 处置：console-app 缺资源不进发布门禁（阶段 9）

- 背景：`packages/console/app/src/routes/index.tsx:4` 仍 `import video from "../asset/lander/opencode-min.mp4"`，而该文件在 `25f734e784`（"fix: remove"）被清空删除；落地页 `index.tsx:165-168` 仍在渲染 `<video src={video} poster={videoPoster}>`。
- 复核（2026-12-12，本分支与 `origin/dev` 一致）：
  - `git show origin/dev:packages/console/app/src/routes/index.tsx | sed -n '1,6p'` → **import 仍在**；
  - `git ls-tree -r --name-only origin/dev -- packages/console/app/src/asset/lander | grep -i mp4` → **无任何 mp4**；
  - `git show --stat 25f734e784` → 两个 mp4 被置空删除（`opencode-min.mp4` 10.4 MB、`opencode-comparison-min.mp4` 16.9 MB）。
  → 结论：**既有缺陷，与本分支无关**。
- 结论：**不修改**。理由：
  1. 修复需要产品决策——恢复 10 MB 落地页视频，还是删除落地页的视频区块（改变营销页视觉）；两者都不是底座切换的范围；
  2. `packages/console/app` 是 Cloudflare/SST 部署的营销站，**不在 CI 测试工作流**（`.github/workflows/test.yml` / `pr-standards.yml` 中的 `console` 命中均为 `console.log` 字样），也**不在桌面发布链路**（desktop 依赖 `opencode#build`，与 console-app 无关）；
  3. 阶段 9 的发布门禁因此定义为**按发布链路逐包构建**（`opencode` → `desktop` → `app` / `sdk` / `ui` / `storybook` / `enterprise`），console-app 的失败显式记录、不掩盖。
- 影响：根 `turbo build --continue` 仍会是 8/9；发布清单必须写明 console-app 未构建。
- 复审条件：产品侧决定恢复资源或移除视频区块；或 console-app 进入发布链路。
- 证据：`~/dsh-spikes/phase9/build/turbo-build-continue.log`；上述三条 git 命令输出；`docs/goal/deepseek-harness-migration/RISK_REGISTER.md` R-34。
- 状态：已定（阶段 9 自主确认，2026-12-12）。

### D-048 长程任务的模型驱动执行：plan 工具接入 DSH（阶段 7.13，关闭 R-45）

- 背景：R-45 要求把 plan step 自动派发给 DSH 子 Agent。复核 DSH 委派 API 后确认硬约束：`ctx.subagents.startActivation(spec)` 要求 `spec.parent` 是**精确的 live parent Agent**（`packages/subagent/subagent/src/index.ts:275-277` 会校验 `ctx.agents.get(spec.parent.id) === spec.parent`），因此**无法从 turn 之外**（控制面 / 后台执行器）发起委派。
- 结论：把执行权交给模型本身——新增 `packages/octo-task-bridge` 插件，向 `ctx.tools` 注册 10 个持久计划工具：`octo_plan_create` / `status` / `ready` / `claim` / `complete` / `fail` / `checkpoint` / `milestone` / `resume` / `cancel`，全部代理到 OctoAgent 的 task bridge（计划状态在 OctoAgent 库中，DSH 重启不丢）。DSH agent 的执行回路变为：**claim → 用 `subagent` + `agent_preset` 委派 → complete/fail**，`claim` 的 compare-and-set 仍保证同一 step 只有一个执行者，副作用 step 中断后仍需 `force`。
- 影响：
  - 控制面新增 `GET /tools`（`ctx.tools.definitions()` 的工具名），产品层可观测模型可见工具；
  - 不引入任何 turn 之外的隐式委派，符合 DSH 的 agent 生命周期约束。
- 验证：service 集成断言 10 个 `octo_plan_*` 工具在 DSH 中注册（轮询至出现，`9 pass / 0 fail`）；`test/runtime` **83 pass / 8 skip / 0 fail**；typecheck 通过。既有控制面 plan 集成测试继续覆盖 claim/complete/acceptance 语义。
- 缺口：端到端「模型真实委派执行一个 step」仍需真实 provider（R-44 未关闭）；工具描述已写明执行回路，但未做模型行为验证。
- 复审条件：DSH 提供 turn 外的委派入口；或需要在无人值守场景自动执行（则需要常驻 agent）。
- 证据：`packages/octo-task-bridge/index.js`；`packages/opencode/src/runtime/{service.ts,control.ts}`；`packages/octo-runtime/index.js`（`GET /tools`）；`packages/opencode/test/runtime/service.integration.test.ts`；DSH `packages/subagent/subagent/src/index.ts:264-292`、`packages/core/tools/src/index.ts:128-151,305-307`。
- 状态：已定（阶段 7 自主确认，2026-12-13）。

### D-049 端到端委派验证：`subagent` + `agent_preset` 真实跑通（阶段 7.14，收窄 R-44）

- 背景：R-44 记录「preset 注册与能力面已验证，但 `subagent` 工具带 `agent_preset` 的真实子 Agent 运行未验证」。真实 provider 凭据不可用，但委派链路本身可以用**受控 stub provider** 端到端验证。
- 结论：在 `service.integration.test.ts` 的 stub provider 上增加一条分支——**首个**包含 `delegate-probe` 的请求返回 `subagent` 工具调用（`{ description, prompt: "child task", agent_preset: "octo_make" }`），其余请求返回普通文本（只委派一次，避免无限委派循环）。测试随后断言：
  1. DSH 创建了 `parentSessionId === <父会话>` 的**子会话**（`control.listSessions()`）；
  2. stub provider 收到的**某个模型请求包含 OctoAgent `octo_make` agent prompt 的片段**——DSH 自身不可能产生该文本，因此这同时证明 preset 的 persona 插件（`complete: true` 系统提示词）**真的注入到了子 Agent 的模型请求**。
- 验证：`test/runtime/service.integration.test.ts` **10 pass / 0 fail**；`test/runtime` **84 pass / 8 skip / 0 fail**（330 断言）；typecheck 通过。
- 过程中发现并规避的真实陷阱：若 stub 对每轮都返回委派工具调用，父会话会在工具结果返回后**再次**请求委派 → 无限子 Agent 循环（首版实现 240s 超时并把 runtime 拖入 shutdown）。已改为「只委派一次」。
- 仍开放（R-44 剩余）：`allowedAgentPresets` 是 profile 物化时的**静态快照**，运行期新增 agent 不会进入 allowlist；本验证使用 stub provider 而非真实模型。
- 证据：`packages/opencode/test/runtime/service.integration.test.ts`（`delegates to an OctoAgent agent preset end to end`）；`packages/octo-agent-presets/index.js`、`packages/octo-agent-persona/index.js`。
- 状态：已定（阶段 7 自主确认，2026-12-13）。

### D-050 运行时会话分页与标准 prompt 契约（阶段 8.4 收口，R-46②③）

- 背景：R-46 记录 DSH 会话历史不支持 `limit`/`before` 分页，且标准 `POST /session/:id/message` 未映射（只能走实验性 `/runtime/session/:id/prompt`）。复核 in-tree 契约后确认：prompt 路由**不是 SSE**，而是等待整轮结束后写出**一条** `{ info, parts }`（Hono `session.ts` 的 `stream(... write(JSON.stringify(msg)))`；Effect 侧 `HttpServerResponse.stream` 单条 JSON）。
- 结论：
  1. **分页**：`pageRuntimeSessionMessages(octoSessionID, { limit, before })` 复用 in-tree 的 `MessageV2.cursor`（`(time, id)` 的 base64url 游标）语义——返回**早于游标的最新 `limit` 条**，`cursor` 指向本页最旧一条且仅当更早还有数据时存在；同毫秒的行按 id 排序。两端后端都据此设置 `Link` / `X-Next-Cursor`，并同样走 `inspectMessages` 隔离。
  2. **标准 prompt**：`promptRuntimeSession(octoSessionID, parts)` —— OctoAgent part → DSH content block（text 直传；file part 降级为 `[attachment: …]` 文本，**多模态内联仍是已知缺口**）→ `runtime.submit` → `runtime.wait` → 读回事件日志并返回**最后一条 assistant 行**的 `{ info, parts }`；非运行时会话返回 `undefined`，两端后端回落 in-tree。
- 验证：
  - 集成（真实 DSH）：`promptRuntimeSession` 返回 assistant 消息且文本含模型输出；分页以 `limit: 1` 逐页回溯，**行数 = 全量、无重复、时间非递增、末页无 cursor**；
  - `test/runtime` **85 pass / 8 skip / 0 fail**；`test/server` **12 fail（与基线一致，无新增）**；typecheck 通过。
- 仍开放：R-46④ 列表投影刷新上限（每次最多 10 个会话）；多模态附件内联；prompt 期间的实时增量仍走控制面 SSE（`/runtime/session/:id/events`），未映射到产品 `/event` 总线。
- 证据：`packages/opencode/src/runtime/session-view.ts`；`packages/opencode/src/server/routes/instance/session.ts`；`packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts`；`packages/opencode/test/runtime/service.integration.test.ts`。
- 状态：已定（阶段 8 自主确认，2026-12-13）。

### D-051 DSH 会话附件物化到资产库（阶段 8.5，R-47 资产库部分关闭）

- 背景：资产库按 `<workspace>/.octo/<sessionId>/outputs` 的目录约定列举（`src/server/routes/instance/artifact.ts`），而 DSH 的图片/文件附件存放在 `dshHome` 的**持久附件存储**中，只在事件日志里以 durable ref（`{ type: 'image'|'file', attachment: { attachmentId, mediaType?, name?, bytes } }`）出现 → DSH 会话在资产库里恒为空。
- 结论：
  1. `octo-runtime` 新增 `GET /session/attachments?sessionId=`：读会话事件日志（user / assistant / tool result 的 content block），收集 attachment ref，并用 `ctx.attachments.imageHostPath()` / `fileHostPath()` 解析成**宿主路径**返回；
  2. OctoAgent 侧 `materializeRuntimeSessionAssets(octoSessionID, directory)`：把附件复制到 `<directory>/.octo/<octoSessionID>/outputs/`（文件名清洗、按 mediaType 补扩展名、**已存在则跳过** → 幂等）；
  3. 两个后端的 `GET /artifact/list` 在 `runtimeEnabled()` 且带 `sessionId` 时**先物化再列举**（非运行时会话为 no-op，失败静默）；
  4. 顺带补齐 R-46⑤ 的一部分：`toContentBlocks` 把 **data URL 的图片 file part** 映射为 SDK encoded-image block（`{ type:'image', mimeType, data }`），由 DSH 准入为 durable ref；其它 file part 仍降级为文本占位。
- 验证（真实 DSH）：提交一张 1×1 PNG 的 prompt → DSH 准入为 durable 附件 → 物化后 `.octo/<影子 id>/outputs/probe.png` 存在且大小 > 0；重复物化结果一致（幂等）。`test/runtime` **86 pass / 8 skip / 0 fail**；`test/server` **12 fail（与基线一致）**；typecheck 通过。
- 仍开放：**Studio 历史媒体未接入**（`StudioHistoryTable` 由 in-tree part 回填，DSH 会话不写该索引）；非图片附件仍降级为文本占位。
- 证据：`packages/octo-runtime/index.js`（`/session/attachments`、`contentBlocksOf`）；`packages/opencode/src/runtime/{session-view.ts,control.ts}`；`packages/opencode/src/server/routes/instance/{artifact.ts,httpapi/handlers/artifact.ts}`；`packages/opencode/test/runtime/service.integration.test.ts`；DSH `packages/attachment/attachment/src/{index.ts,types.ts}`、`packages/sdk/server/src/server.ts:53-70`。
- 状态：已定（阶段 8 自主确认，2026-12-13）。

### D-052 DSH 会话媒体写入 Studio 历史索引（阶段 8.5，R-47 关闭）

- 背景：Studio 历史（`StudioHistoryTable`）由 in-tree 的 `studio_generation` 与导入会话的 **tool part** 回填（`materializeStudioSessionParts`），DSH 会话两者都没有 → 历史恒为空。既有导入路径已经证明：只要提供「已完成 tool part + `state.attachments`（data URL 的 file part）」即可写入历史索引。
- 结论：
  1. `materializeRuntimeStudioMedia(directory, octoSessionID)`：取该会话的 durable 附件（控制面 `/session/attachments`），**仅图片**，读宿主路径字节构造 `data:<mime>;base64,…`，为每个附件合成一个 completed tool part（`callID = dsh_media_<attachmentId>`，**跨次稳定 → 幂等**），交给既有 `materializeStudioSessionParts` 写入；
  2. `syncRuntimeStudioMedia(directory, limit=20)`：按目录遍历 DSH 会话映射并逐个物化（best-effort、失败静默）；**目录匹配做 realpath 归一**——DSH 报告的是解析后的 cwd，macOS 上与调用方路径差一个 `/var → /private/var` 符号链接（首次实现因此匹配到 0 个会话，已修）；
  3. 两个后端的 `GET /studio/history` 在 `runtimeEnabled()` 时先同步再列举。
- 验证（真实 DSH）：提交 1×1 PNG → 资产物化 → `syncRuntimeStudioMedia` 写入 > 0 → `listStudioHistoryMedia` 出现 `sessionID = <影子 id>`、`url` 以 `data:image/png` 开头、`kind = image` 的条目。`test/runtime` **86 pass / 8 skip / 0 fail**；`test/server` **12 fail（与基线一致）**；`test/studio` **213 pass / 3 fail（与基线 216/3 一致）**；typecheck 通过。
- 缺口：仅图片附件进入历史（非图片附件仍降级为文本占位）；缩略图/宽高未填（DSH ref 有 width/height，后续可补）。
- 证据：`packages/opencode/src/runtime/session-view.ts`；`packages/opencode/src/server/routes/instance/{studio.ts,httpapi/handlers/studio.ts}`；`packages/opencode/test/runtime/service.integration.test.ts`；`packages/opencode/src/studio/studio-history-service.ts`（`materializeStudioSessionParts` / `importedToolImages`）。
- 状态：已定（阶段 8 自主确认，2026-12-13）。

### D-053 阶段 5 收口：CompactionEngine 不自研，记录不可等价项（阶段 5）

- 背景：D-035 把 OctoAgent 的压缩策略映射到 DSH `compaction-basic`（阈值 0.85 / 保留 0.25 / 预留 16000 / 重试 1），并记录三处不可表达：**摘要提示词**、**收缩步骤**、**比例型摘要预留**。任务书阶段 5 要求「自研 `CompactionEngine` 或正式记录不可等价项的处置」。
- 复核（2026-12-13）：
  1. **收缩步骤其实已具备**：`dsh-base` 已挂 `compaction-tool-result-pruner`（`thresholdChars: 8192 / headChars: 4096 / tailChars: 1024`，在压缩触发时先裁剪超大工具结果，可能直接解除压力而跳过摘要）与 `compaction-image-offload`（图片超预算时替换为占位并重试）——即 OctoAgent「先收缩再摘要」的语义已有对应实现；
  2. **摘要提示词确实不可表达**：`compaction-basic` 的 `COMPACTION_INSTRUCTION` 是 `summarizer.ts` 内的**常量**，包内唯一的扩展点是 `compaction/summary-error` waterfall（用于失败恢复，不改提示词）；配置键集合是封闭的（`validateKeys` 会拒绝未知键）；
  3. **比例型摘要预留不可表达**：DSH 只有固定 `headroomTokens`。
- 结论：**不自研 `CompactionEngine`**。理由：
  - 自研需要完整实现 `CompactionEngine` 的三个抽象方法（`compactIfNeeded` / `compactNow` / `compactRegion`）以及 durable checkpoint 标记、surface region 平衡、LLM 摘要与重试——相当于 fork `compaction-basic`（`index.ts` + `region.ts` + `summarizer.ts` 数百行），用未验证的新后端替换一个已验证的后端；
  - 剩余差异是**摘要措辞与预留比例**，属于摘要质量而非产品契约（压缩链路的事件形状、surfaceOp、读模型、token meter 均已对齐，D-033/D-037）；
  - 收益/风险不对称：自研只换来提示词一致，风险是压缩这一高风险路径整体回归。
- 影响：阶段 5 判定为**已完成（以「等价 + 显式记录差异」方式）**；控制面 `GET /capabilities` 新增 `compaction` / `toolResultPruner` / `tokenMeter` 三项作为运行时证据。
- 验证：集成断言三项能力均为 true（`13 pass / 0 fail`，含既有压缩集成测试）；`test/runtime` 全量见本轮提交。
- 复审条件：产品要求摘要结构与 OctoAgent 完全一致；或 DSH 提供 summarizer 指令 hook / 比例型预留配置。
- 证据：`packages/octo-runtime/index.js`（`/capabilities`）；`packages/opencode/test/runtime/{service.integration.test.ts,compaction.integration.test.ts}`；DSH `packages/bundle/base/cordis.patch.yml:352-356,435-446`、`packages/compaction/compaction-basic/src/{config.ts,summarizer.ts}`、`packages/compaction/compaction/src/index.ts:121-200`。
- 状态：已定（阶段 5 自主确认，2026-12-13）。

### D-054 故障注入与压力验证；重启后会话需 resume（阶段 9.10/9.11）

- 背景：阶段 9 要求故障注入与压力测试；首轮与第二轮验收均未执行。
- 结论：新增 `test/runtime/resilience.integration.test.ts`（直接启动 `AgentRuntime`，不经过 service 单例，以便在同一 `dshHome` 上重启）：
  1. **故障注入（SIGKILL）**：先提交一轮已提交的对话，再让 stub provider 停滞 10s 并在 turn 进行中 `SIGKILL` 子进程 → 断言 `wait` 拒绝；随后**在同一 `dshHome` 上启动全新进程**，断言会话仍在列表中、已提交历史可读（`before the crash`）、且可继续提交新 turn（`after recovery`）；
  2. **控制面消失**：`dispose()` 后调用控制面必须报错（不得静默成功）；
  3. **压力**：单会话 12 轮顺序 turn + 5 个会话 × 3 轮并发 turn，全部完成且每会话 assistant 消息数符合预期。
- 过程中发现并修复的真实缺陷：**运行时重启后 `session/prompt` 对已存在会话返回 `session "…" already exists`**（SDK 要求先 `session/resume`）。`AgentRuntime.submit` 现在在捕获该错误时**自动 resume 并重试一次**。
- 验证：`resilience.integration.test.ts` **3 pass / 0 fail**；`test/runtime` **89 pass / 8 skip / 0 fail**（367 断言）；typecheck 通过。
- 缺口：压力规模仍小（无 provider 凭据，无法做真实负载）；未做长时间稳定性（8 小时）与内存泄漏观测。
- 证据：`packages/opencode/test/runtime/resilience.integration.test.ts`；`packages/opencode/src/runtime/adapter.ts`（`submit` 的 resume 重试）；DSH `packages/sdk/protocol/src/types.ts:119-122,208-218`、`packages/sdk/server/src/server.ts:514-520`。
- 状态：已定（阶段 9 自主确认，2026-12-14）。

### D-055 Electron 主进程冒烟：Electron 42 下 DSH 独立子进程可用（阶段 8.5 / 9.9）

- 背景：阶段 9 的 Electron E2E 未执行；R-37 记录 DSH 不支持 Electron 42 的运行时指纹，因此 D-011 决定以独立 Node 子进程承载。缺少「在真实 Electron 进程内验证过」的证据。
- 结论：新增 `packages/desktop/scripts/electron-runtime-smoke.cjs`（Electron 主进程脚本，不创建窗口）：在 **Electron 42.0.0** 进程内以普通 `child_process` 启动 `node <dsh bin> --profile …`（最小 profile：base + sdk-app + session/workspace controller + `octo-runtime`），等待控制面握手，然后断言：
  1. `/health` 返回 `ok: true`，且 DSH 子进程的 `node` 版本为**真实 Node 24.19.0**（不是 Electron 的 24.15.0，也不是 Bun shim）→ D-011 成立；
  2. `/session/list` 可用；
  3. 缺少 bearer token 的请求返回 **401**（控制面鉴权生效）。
- 验证：连续 3 次运行均 `ok: true`（`electron 42.0.0 / node 24.15.0` 父进程，`dshPid` 子进程 `node 24.19.0`，`rejectsMissingToken: true`）。
- 缺口：这只是**主进程级冒烟**，不含 renderer/UI 交互、不含 sidecar 打包产物与自动更新路径；完整 Electron E2E 仍未执行。
- 复审条件：需要在 CI（macOS/Windows）跑完整桌面 E2E；或桌面 sidecar 打包方式变化。
- 证据：`packages/desktop/scripts/electron-runtime-smoke.cjs`；运行输出 `ELECTRON_SMOKE {"electron":"42.0.0","node":"24.15.0","ok":true,…,"health":{"ok":true,…,"node":"24.19.0"},"rejectsMissingToken":true}`。**2026-12-16 第九轮评审（4.1）注**：原 `usesBundledNode` 断言恒真（另一行已保证 `NODE_BIN !== process.execPath`），并未真正验证 D-011；现已改为比较子进程 `health.node` 与 `NODE_BIN` 的实际版本，该证据须重跑。
- 状态：已定（阶段 9 自主确认，2026-12-14）。

### D-056 投影增量刷新，取消每次 10 个会话的上限（阶段 8.4，R-46④ 关闭）

- 背景：R-46④ 记录会话列表每次最多刷新 10 个会话的派生投影（其余标题回落），因为刷新要读整份事件日志。
- 结论：`projectEvents(events, base?)` 支持**增量投影**——以已存投影的 `lastSeq`/计数为基线，跳过 `seq <= base.lastSeq` 的事件并在其上累加；`refreshSessionProjection` 改为从已存水位 `control.events(sessionId, previous.lastSeq, …)` **只读尾部**。因此 `listRuntimeSessionInfos` 不再设上限，所有过期会话都会被刷新。
- 验证：`test/runtime/read-model.test.ts` 新增 2 项（重叠尾部不重复计数、无新事件时保持基线）→ **7 pass**；`test/runtime` **91 pass / 8 skip / 0 fail**；typecheck 通过。
- 风险与边界：若 DSH 对历史做了 surface 压缩（`surfaceOp: replace`），增量计数可能与全量不一致——列表只用于展示计数与标题，消息视图始终读事件日志，不受影响。
- 证据：`packages/opencode/src/runtime/{read-model.ts,session-view.ts}`；`packages/opencode/test/runtime/read-model.test.ts`。
- 状态：已定（阶段 8 自主确认，2026-12-14）。

### D-057 实时增量暂不接入产品 `/event` 总线（阶段 8.4，R-46⑥ 处置）

- 背景：R-46⑥ 记录 DSH 的实时增量（`agent/assistant-stream`）目前只经控制面 SSE（`/runtime/session/:id/events`）转发，未映射到产品 `/event` 总线（`message.updated` / `message.part.updated` / `message.part.delta`）。
- 复核（2026-12-14）：
  1. in-tree 通过 `SyncEvent.run(MessageV2.Event.Updated | PartUpdated, …)` 发布（`src/studio/studio-service.ts:1409-1417` 等），**技术路径存在**；
  2. 但投影出的 part id 是**每次读取现算**的（`prt_<messageID>_<index>`），实时 delta 若用另一套 id，客户端随后 `GET /session/:id/message` 拿到的行无法与增量对齐——需要先落地**稳定的 part 身份**；
  3. 向 Bus 发布一个**在 in-tree 库里不存在**的 session 的消息事件，会触发假定 DB 行存在的 in-tree 消费者（sync / studio / processor）；
  4. 本环境**无法做 renderer/UI 级验证**（无 UI E2E），未验证的桥接有把产品弄坏的风险。
- 结论：**暂不接入**，保持「控制面 SSE + 投影读模型」的现状；不宣称产品 UI 已有实时增量。缓解：UI 可在 `turn.ended` 后重取消息，或直接订阅 `/runtime/session/:id/events`。
- 复审条件：具备 UI 级 E2E 验证能力；或实现跨读取稳定的 part 身份（把投影 part id 固化到映射表）。
- 证据：`packages/opencode/src/runtime/{events.ts,memory.ts,session-view.ts}`；`packages/opencode/src/server/routes/instance/event.ts`；`src/studio/studio-service.ts:1409-1417`。
- 状态：**已被 D-063 取代**（2026-12-14：改为先落地、总线级验证）。

### D-058 用户决策（2026-12-14）与 R-34 处置

用户对本轮清单的答复（原文要点）与处置：

| 项 | 用户决定 | 处置 |
|---|---|---|
| R-34 console-app | 「你帮我做决定」 | **删除落地页视频区块**（`src/routes/index.tsx` 的 `data-component="video"` 与 `src/routes/zen/index.tsx` 的 `data-component="comparison"`）及其 mp4/poster import。理由：`25f734e78` 已把两个 mp4（10.4 MB / 16.9 MB）删除，说明产品意图是去掉视频；恢复二进制与该意图相悖，且会让仓库重新背上 27 MB 资产。`console-app` 现在**构建成功**（`bun run build` exit 0），R-34 关闭 |
| 含 provider 的 benchmark | 「要怎么提供」 | 见 **D-060**：提供 `script/benchmark-provider.ts`，凭据只经环境变量传入，不入库、不打印 |
| ARM64 / Windows | 「不用打包 ARM64 / windows 版本」 | 发布范围收窄为 **macOS x64**；R-33 相应改为「已接受范围」 |
| R-48 压缩差异、R-38 体积 | 「接受」 | 两项风险转为**已接受**（D-053 / R-38 不再阻塞发布） |
| R-44 真实 provider 委派 + 动态 allowlist | 「需要」 | 动态 allowlist 见 **D-059**（漂移检测）；真实 provider 验证待凭据（走 D-060 的同一机制） |
| 推送 / 合并 / 打 tag / 发布 | 「允许」 | 在发布门禁通过后执行（见发布清单）；**不 force push、不改写历史** |

- 状态：已定（用户决策，2026-12-14）。

### D-059 委派 allowlist 漂移检测（R-44 动态化）

- 背景：`tool-subagent` 的 `agent_preset` 枚举在 profile 物化时固定；运行期新增的 OctoAgent agent 会注册成 preset，但**不可选**。
- 结论：
  1. profile 物化时把 allowlist 通过 `OCTO_AGENT_PRESET_ALLOWLIST` 传给 `octo-agent-presets` 插件；
  2. 插件每 30s 重新拉取 agent 目录，**只注册新出现的 preset**（幂等），并通过 `ctx.provide('octoAgentPresets', { drift })` 暴露 `{ allowlist, catalog, missing, stale }`，发现 `missing` 时写 stderr；
  3. 控制面新增 `GET /agents/presets/drift`，产品层可据此提示「重启 runtime 以启用新 agent」。
- 验证：集成断言 `drift.missing` 为空且 `catalog` 含 `octo_make`（service 集成 **12 pass / 0 fail**）；typecheck 通过。
- 仍开放：用**真实 provider** 跑一次带 `agent_preset` 的委派（需凭据）。
- 证据：`packages/octo-agent-presets/index.js`；`packages/opencode/src/runtime/{service.ts,control.ts}`；`packages/octo-runtime/index.js`；`packages/opencode/test/runtime/service.integration.test.ts`。
- 状态：已定（阶段 7 自主确认，2026-12-14）。

### D-060 含 provider 的 benchmark：凭据提供方式

- 结论：新增 `packages/opencode/script/benchmark-provider.ts`，凭据**只经环境变量**提供，不写入仓库、不打印：
  - `OCTO_BENCH_BASE_URL`（OpenAI 兼容 base URL）
  - `OCTO_BENCH_API_KEY`
  - `OCTO_BENCH_MODEL`
  - 可选：`OCTO_BENCH_PROVIDER_ID`（默认 `octo-bench`）、`OCTO_BENCH_RUNS`（默认 5）、`OCTO_BENCH_PROMPT`
- 运行：`OCTO_DSH_BIN=<dsh>/lib/bin.js bunx --bun bun@1.3.13 run script/benchmark-provider.ts`（在 `packages/opencode` 下），输出一行 `BENCHMARK {…}`：TTFT p50/p95、整轮 p50/p95、工具调用次数与 p50/p95、token 用量。
- 隔离：临时 `dshHome` / 工作区 / 数据库；API key 只写进临时工作区的 `opencode.json`。
- 状态：已定（用户要求提供方式，2026-12-14）。**未执行**（尚无凭据）。

### D-061 不合并 `dev`，在当前分支演进（用户决策，2026-12-14）

- 背景：用户授权推送/合并/打 tag/发布后，我已把分支推送到 `origin/exp/harness-base-switch`；直接推送 `dev` 被分支保护拒绝（`protected branch hook declined`），本环境无 `gh` CLI。
- 用户结论：**不需要合入 `dev`，在当前分支持续演进**。
- 处置：
  - 结论已写入任务书 `docs/goal/OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书.md` **第十七章「执行结论与分支策略」**（含分支策略、平台与体积范围、阶段状态、可发布判定）；
  - 发布清单 §10 相应改为「不合并 `dev`；分支已在 origin 上演进；打 tag / 发布需用户确认」。
- 影响：`origin/dev` 与本分支将长期分叉（当前 65 提交领先、0 behind，已两次合入上游改动）；后续需定期 `git merge origin/dev` 保持同步。
- 状态：已定（用户决策，2026-12-14）。

### D-062 DSH 成为默认 Agent Runtime（评审 P0，用户决策 2026-12-14）

- 背景：第三轮评审把「DSH 尚未真正成为默认 Agent Runtime」列为 P0；用户决定「当前分支的代码改为 DSH 为默认 runtime」。
- 结论：
  1. **默认翻转**：`runtimeMode()` 默认 `dsh`；`OPENCODE_RUNTIME` 取 `in-tree` / `legacy` / `off` / `false` / `0` 时显式回落到旧 loop（兼容/回滚开关）。不再需要 `OPENCODE_RUNTIME=dsh`。
  2. **不静默回落**：DSH 未配置（缺 `OPENCODE_RUNTIME_DSH_BIN` / `DSH_HOME` / provider / model）时 `getRuntime()` 抛出可执行的错误并提示 `OPENCODE_RUNTIME=in-tree`，**不会**悄悄用旧 loop 顶替。
  3. **测试显式选择**：`test/preload.ts` 设 `OPENCODE_RUNTIME=in-tree`（`??=`），既有测试套件继续验证 in-tree 路径；`test/runtime/*` 显式设 `dsh`。
  4. **标准路由接入 DSH**（双后端同一实现）：
     - `POST /session`（创建）：铸造产品 session id 并**直接用作 DSH session id**（稳定身份映射），首条 prompt 时由 SDK 惰性创建 DSH 会话；
     - `POST /session/:id/message`（同步 prompt）：已有（D-050）；
     - `POST /session/:id/prompt_async`：入队不等待，返回 204；
     - `POST /session/:id/abort`：经控制面取消；冷会话的 not-found 视为幂等成功；
     - 列表 / 单条 / 消息 / 分页：已有（D-045/D-050）。
  5. **执行链路追踪**：DSH 处理的会话路由返回 `x-opencode-runtime: dsh` 响应头；`runtimeStatus()` 增加 `mode`。
- 过程中发现并规避的坑：用 `sessionController.create` 预创建会话会留下 live agent，SDK 的 `session/prompt` 对该 id 返回 `already exists`、随后 `session/resume` 又因「already owned by an active write handle」失败 → 改为**身份映射 + SDK 惰性创建**。
- 验证：`test/runtime` **95 pass / 8 skip / 0 fail**（新增 mode 单测 3 项 + 默认运行时创建/prompt/async/abort 集成 1 项）；`test/permission` 113 pass / 0 fail；`test/server` **12 fail（与之前一致，无新增）**；typecheck 通过。
- 仍开放（评审 P0 其余项）：模型/Agent/Reasoning/工具参数的完整透传校验；旧 loop 的移除（当前作为显式回滚路径保留）；产品 UI 与 Studio 的默认行为验收。
- 证据：`packages/opencode/src/runtime/{service.ts,session-view.ts}`；`packages/opencode/src/server/routes/instance/{session.ts,httpapi/handlers/session.ts}`；`packages/opencode/test/{preload.ts,runtime/mode.test.ts,runtime/service.integration.test.ts}`。
- 状态：已定（用户决策 + 阶段 9 自主实现，2026-12-14）。

### D-063 实时事件桥接到产品总线（评审 §3.4，用户决策：先落地、总线级验证）

- 背景：D-057 曾因「投影 part id 每次现算、实时增量无法与后续读取对齐」且「无 UI 级验证」而暂缓；用户决定**在无 UI E2E 的前提下先行落地，只做总线级验证**。
- 结论：
  1. `message.committed` 运行时事件**携带原始 DSH 事件**；桥接层用**与历史读模型完全相同的投影**（`toWithParts`）生成行，因此事件里的 message/part id 与后续 `GET /session/:id/message` 返回的**完全一致**（稳定身份，无需额外持久化）；
  2. 向产品 Bus 发布 `message.updated` 与 `message.part.updated`（**只发总线事件，不写 in-tree sync 行**，避免让假定 DB 行存在的消费者出错）；
  3. `AgentRuntime.onAnyEvent()` 提供全局监听；`service` 启动后挂载桥接。
- 验证（总线级）：订阅 Bus → 创建会话并跑一轮 → 断言收到两类事件，且 id 集合与读模型一致（service 集成 15 pass / 0 fail）。
- 仍开放：**token 级增量**（`part.delta`）未桥接；renderer/UI 级验证未做（无桌面自动化条件）。
- 证据：`packages/opencode/src/runtime/{events.ts,adapter.ts,event-bridge.ts,service.ts}`；`packages/opencode/test/runtime/service.integration.test.ts`。
- 状态：已定（用户决策 + 阶段 9 自主实现，2026-12-14）。**取代 D-057**（D-057 的「暂不接入」结论作废）。

### D-064 token 级增量桥接（`message.part.delta`，评审 §3.4 收口）

- 背景：D-063 只桥接了提交消息（`message.updated` / `message.part.updated`）；评审还要求 token 级增量。DSH 的线协议**不暴露提交前的消息身份**（`agent/assistant-stream` 帧只有 `attemptId/revision/index/chunk`，`assistant/attempt` 只在失败/中止路径落盘），因此**无法在不伪造 id 的前提下做"边流边发"**——伪造 id 会造成重复消息与状态倒退。
- 结论：**catch-up 增量**：提交后的 `assistant/message` 事件内嵌 durable stream（`data.stream`，聚合记录 `{ type: 'text-chunks' | 'reasoning-chunks', index, texts: string[] }`）；桥接层按 block index 顺序把 text/reasoning 记录映射到**投影出的 part**，随后发布 `message.part.delta`（`field: "text"`，与 in-tree 一致），id 与读模型完全一致。
- 验证（总线级）：订阅 Bus → 跑一轮 → 断言收到 `message.part.delta`，其 `messageID`/`partID` 属于读模型集合，且**同一 part 的 delta 拼接结果等于该 part 的最终文本**（service 集成 8 断言通过；`test/runtime` 111 pass / 0 fail）。
- 权衡：增量在提交后瞬间补发（而非逐 token 实时），换取「不重复、不丢失、id 一致」；真正的逐 token 实时需要 DSH 暴露提交前的消息/ part 身份（上游 PR）或产品接受合成 id。
- 证据：`packages/opencode/src/runtime/event-bridge.ts`；`packages/opencode/test/runtime/service.integration.test.ts`；DSH `packages/llm/llm/src/assistant-stream.ts:20-47`、`packages/core/agent-loop/src/agent.ts:505-560`。
- 状态：已定（阶段 9 自主实现，2026-12-14）。

### D-065 第四轮评审 P0-05 / P1-02 / P1-01 / P1-08 整改

- **P0-05 异步 prompt 不得静默回退**：`prompt_async` 先按映射判断是否为 DSH 会话；是则直接 `await submitRuntimePromptAsync`（失败向上抛 → 500，不再 fake 204、不再回落旧 Prompt Service）；非 DSH 会话才走旧路径。新增 `isRuntimeSession()`。
- **P1-02 Effect 分页分支**：新增共享读函数 `readRuntimeMessages(id, {limit, before})`（有 limit 走 `pageRuntimeSessionMessages`，否则全量），Hono 与 Effect 两个 handler 都改用它 —— 分页分支不再被「先全量读取」短路。
- **P1-01 事件顺序**：桥接改为 `message.updated` → **空文本 PartUpdated（塑形）** → `PartDelta`（追加）→ **最终 PartUpdated（权威快照）**。app reducer 的 delta 是 `existing + delta` 追加，因此快照必须最后，避免重复文本。
- **P1-08 凭据随机性**：控制面 token（`process.ts`）、bridge token（`service.ts`）、任务 id（`task-registry.ts`）由 `Math.random` 改为 `crypto.randomUUID()`。
- 验证：`test/runtime` **106 pass / 8 skip / 0 fail**（433 断言；新增 `prompt-async` 3 项：映射判定、运行时不静默成功、非运行时回落）；service 集成 15 pass（含分页分支与事件顺序断言）；typecheck 通过。
- 证据：`packages/opencode/src/runtime/{session-view.ts,event-bridge.ts,process.ts,task-registry.ts}`；`packages/opencode/src/server/routes/instance/{session.ts,httpapi/handlers/session.ts}`；`packages/opencode/test/runtime/{prompt-async.test.ts,service.integration.test.ts}`。
- 状态：已定（阶段 9 评审整改，2026-12-14）。

### D-066 第四轮评审 5 项决策（用户，2026-12-14）

| # | 决策点 | 用户决定 | 采纳后的实现方向 |
|---|---|---|---|
| 1 | 多 Workspace 隔离 | 征求建议 | **建议：每个 Workspace 一个独立 DSH 进程**（见下） |
| 2 | DSH 不支持的会话操作（fork/share/revert/单消息编辑） | **这些功能还需要** | 不能只返回 501：fork 用 DSH 原生 fork（含按消息 seq）；share/export 由投影生成 portable 包；revert 与单消息编辑用**读模型覆盖层**（见限制） |
| 3 | 审批 UI | **需要** | 把 DSH `approval/request` 转发为产品事件 + 待审批表 + 回复路由，UI 侧接现有审批组件 |
| 4 | 全入口统一 | **Studio 不需要**；其余仍需 | Schedule / Design / Insight / 后台任务走 DSH；Studio 保持现有链路 |
| 5 | 不可等价 Prompt 参数 | **先忽略**，但要列出影响范围 | 不再返回 400；字段被忽略并记录警告/指标；影响范围见下 |

**多 Workspace 隔离建议（回应 #1）**：选 **每 Workspace 一个独立 DSH 子进程**。

- 理由：DSH 的技能根、MCP、工具白名单、cwd 都是**进程级**；单进程内仅靠 `session/working-directory/set` 只能改会话 cwd，无法阻止工具/技能/MCP 跨项目串用，也挡不住客户端伪造目录。
- 代价：单 runtime 实测 RSS 约 490 MB（8 小时 soak 峰值 491 MB）；3 个并发 Workspace ≈ 1.5 GB，32 GB 机器可接受；可加 LRU 上限（如最多 4 个活跃 runtime，空闲 10 分钟回收）。
- 备选（不推荐）：单进程 + 会话级 cwd + 显式 fail-closed 的工具/技能白名单 —— 实现更复杂且边界更脆。

**#2 的实现与限制（必须如实记录）**：
- fork：DSH 原生支持（`session/fork`，可按 seq）；产品 `messageID` → 投影里的 `seq` 映射后即可「在指定消息处 fork」。
- share/export：DSH 无分享服务，但导出只需消息+文件 → 由 **投影** 生成 portable 包（读取路径可用；分享 URL 需要产品侧上传服务）。
- revert/unrevert、单消息编辑/删除：DSH 事件日志是**追加式**，无法真正重写历史 → 只能做**读模型覆盖层**（墓碑/替换，仅影响产品展示与后续导出），模型自身的上下文不会被改写；这一点必须在产品文案中说明。

**#5 忽略参数的影响范围**：`noReply`（不再跳过回复）、`tools`（工具开关不生效）、`format`（结构化输出不生效）、`system`（自定义系统提示不生效）、`extra`（透传字段不生效）。忽略时记录 `runtime.unsupported_prompt_field` 事件与计数，便于产品侧观察。

- 状态：已定（用户决策，2026-12-14）。

### D-067 审批转发：DSH `approval/request` → 现有 Permission 服务（P0-06）

- 背景：DSH 在受控操作前通过 server→client 的 `approval/request` 向宿主询问；此前适配器**固定回 `cancelled`**（全部拒绝），产品侧没有任何审批 UI 入口。第四轮评审 P0-06 要求「审批 UI 需要」，而用户已明确 Studio 之外不新造 UI。
- 候选：
  1. 新增独立审批事件/表/路由 + 新 UI —— 需要改三端 UI，违背「影响最小化」。
  2. **复用产品既有 `Permission` 服务**（推荐）：`Permission.ask` 已发布 `permission.asked`、维护待审批表并持久化 `always` 规则，现有 TUI/桌面/Web 都能展示与回复。
- 结论：选 2。`RuntimeApproval.request()` 把 DSH 请求映射成 `Permission.ask`：
  - `permission` / `patterns` = DSH `toolName`；`metadata` 带 `runtime: "dsh"`、`callId`、`reason`；`requestID` 复用产品 `PermissionID`。
  - 结果映射：ask 成功 → `allowed-once`；被拒（含规则 deny）→ `rejected`；运行时销毁/会话中止 → `cancelled`（fail closed）。
  - 未映射的 DSH 会话一律 `cancelled`，绝不静默放行。
  - `AgentRuntime.start` 现在以 `approvalRequests: true` 初始化；`dispose()`/`abortRuntimeSession()` 会把该会话的待审批项以 `reject` 收尾，避免 UI 永远等待。
- 影响：审批 UI、待审批表、回复路由**零新增**（`POST /session/:id/permission/:id` 已存在）；`always` 规则继续按项目持久化。产品配置里的 `deny` 规则会让 DSH 请求直接 `rejected`，符合既有权限语义。
- 证据：`packages/opencode/src/runtime/approval.ts`；`packages/opencode/src/runtime/adapter.ts`（`approval/request` 分支、`dispose`）；`packages/opencode/src/runtime/service.ts`（`approvalRequests: true`）；`test/runtime/approval.test.ts`（4 项：放行/拒绝/取消/未映射）；`test/runtime/approval-adapter.test.ts`（真实 stdio 适配器链路，断言返回值 `{outcome:"allowed-once"}`）。
- 状态：已定（阶段 9 评审整改，2026-12-14）。

### D-068 工具调用去重：同一个 tool call 只产生一个 block

- 背景：AI SDK 对支持流式入参的 provider 会同时发出 `tool-input-*` 与完整 `tool-call` part。`StreamChunkMapper` 在 `tool-input-end` 关闭并删除 block 后，完整 `tool-call` 又开了第二个 block，导致 DSH 日志出现两个同 id 的 tool-call 并**执行两次**（真实 DSH 集成测试中表现为 `SessionFormatError: repeats advertised tool call`）。这不是测试桩的问题，真实 provider 同样会走这条路径。
- 结论：mapper 记录已关闭的 tool-call id，后续同名完整 part 只更新 `hasToolCall`，不再开 block；新增单测断言 `block-start`/`block-end` 各只有 1 个。
- 影响：修复重复执行副作用工具的风险（写文件、发请求、跑命令各执行两次）。
- 证据：`packages/opencode/src/runtime/model-stream.ts`；`packages/opencode/test/runtime/model-stream.test.ts`（新增 1 项）。
- 状态：已定（阶段 9 评审整改，2026-12-14）。

### D-069 每个 Workspace 一个 DSH 运行时进程（P0-02 / D-066 #1）

- 背景：DSH 的技能根、MCP 服务器、工具白名单与 `cwd` 都是**进程级**；此前的单例 runtime 以 `process.cwd()` 启动，同一 server 打开第二个工作区时两者共享这些进程级事实，无法做到隔离。
- 结论：
  - `getRuntime(directory)` 按**真实路径**维护 `Map<directory, {runtime, bridges, profile, lastUsed}>`；会话按 `RuntimeSessionMap` 里的 `directory` 路由到自己的 runtime（`session-view` 全部读写/提示/中止/fork/模型选择都改为 `getRuntime(mapping.directory)`）。
  - 每个 runtime 拥有独立的 5 个 bridge（model / tool / mcp / agent / task）与独立 profile 目录：本进程 cwd 用 `OPENCODE_RUNTIME_PROFILE`（默认 `octo`），其他工作区追加路径哈希后缀，避免两份技能根/插件配置互相覆盖。
  - 上限与回收：`OPENCODE_RUNTIME_MAX_WORKSPACES`（默认 4）按 LRU 回收，`OPENCODE_RUNTIME_IDLE_MS`（默认 10 分钟）回收空闲 runtime；回收时同时关闭 bridge。
  - `stopRuntime()` 无参关闭全部，传目录只关该工作区；`runningWorkspaces()` 与 `runtimeStatus().workspaces` 暴露当前活跃工作区。
- 影响：并发 3 个工作区约 1.5 GB RSS（单 runtime 实测约 490 MB）；`test/runtime/multi-workspace.test.ts` 用最小 DSH 桩断言「不同目录不同 pid、同目录复用、超限回收最久未用」。
- 已知限制（R-51）：单次 turn 运行超过空闲窗口且期间有新工作区启动时，该 runtime 仍可能被回收；会话日志是持久化的，下一条 prompt 会 resume，但该 turn 会被中断。
- 证据：`packages/opencode/src/runtime/service.ts`（registry/reclaim/profileFor）；`packages/opencode/src/runtime/session-view.ts`；`test/runtime/multi-workspace.test.ts`（2 项）。
- 状态：已定（阶段 9 评审整改，2026-12-14）。

### D-070 Schedule 等后台入口走默认 Runtime（P0-08）

- 背景：`schedule/worker.ts` 直接调用 in-tree 的 `Session.Service.create` + `SessionPrompt.prompt`，所以定时任务永远绕过 DSH；其余入口（Insight/Design 交互、会话、`task` 委派）已经走标准会话路由 —— 在 DSH 默认开启时自动使用 runtime（`task` 工具不在工具桥 allowlist 中，改用 DSH 原生 `subagent` + agent preset）。
- 结论：
  - 新增 `runBackgroundEntry()`（`src/runtime/entry.ts`）：创建产品会话（带 `agent` 元数据）→ `selectRuntimeModel`（行上固定模型时）→ `promptRuntimeSession`；超时先 `abortRuntimeSession` 再把运行标为失败。
  - `schedule/worker.ts` 在 `runtimeEnabled()` 时走该入口，否则保持原 in-tree 分支；prompt 模板仍由产品侧 `resolvePromptParts` 解析，`@file` 提及两侧行为一致。
  - 真实 DSH 集成测试：创建定时任务 → `tick` → 运行行 `success`、`session_id` 命中 `RuntimeSessionMap`、会话消息包含提示词与模型回答。
- 限制（R-51）：`row.permission`（headless deny 快照）与 `row.agent` 的 **agent preset 选择**在 SDK 会话路径不可表达：
  - 权限：DSH 用自身 approval 预设（workspace-write + ask，D-067 已把审批接到产品 UI），不应用 in-tree 的规则快照；
  - agent：`createRuntimeSession` 只把 `agent` 记在产品映射里，顶层 DSH 会话使用 profile 默认 preset；`octo_*` 代理的行为差异需要在产品文案/调度说明中标注，后续需要 DSH 暴露会话级 agent preset 选择（或控制面 `agentPresets.select` 桥）。
- 证据：`packages/opencode/src/runtime/entry.ts`；`packages/opencode/src/schedule/worker.ts`；`packages/opencode/test/runtime/service.integration.test.ts`（“runs a scheduled task through the DSH runtime”）。
- 状态：已定（阶段 9 评审整改，2026-12-14）。

### D-071 打包产物必须随包 DSH 插件目录（发布阻塞修复）

- 背景：UI 级 Electron E2E 暴露 `path.resolve(undefined)` —— `repoRoot()` 使用 `import.meta.dir`，它只在 Bun 存在；桌面 sidecar 由 Node 承载，`import.meta.dir` 为 `undefined`，且打包后也不存在 monorepo `packages/` 布局。结果：桌面端一旦启用 DSH 就 500（`getRuntime` 立即抛错）。
- 结论：
  - `pluginRoot()`：`OPENCODE_RUNTIME_PLUGIN_ROOT` 优先；否则从本模块向上最多 10 层寻找含 `packages/octo-runtime` 的目录（源码/测试布局）；都没有时给出可执行错误。
  - `opencode/script/build-node.ts` 把 8 个插件包（runtime/model/tool/mcp/agent-presets/task/agent-persona）复制到 `dist/node/runtime-plugins/`；`electron-builder.config.ts` 以 `extraResources` 发布到 `resources/runtime-plugins`。
  - `desktop/src/main/runtime-env.ts` 在检测到随包插件目录时注入 `OPENCODE_RUNTIME_PLUGIN_ROOT`。
  - 同时修正 P0-01 的桌面门槛：不再要求 `OPENCODE_RUNTIME_PROVIDER/MODEL` 才能启用 DSH，模型由 sidecar 从用户配置解析（env 仍可覆盖）。
- 证据：上述文件；`packages/desktop/src/main/runtime-env.test.ts`（8 项，新增「无 provider/model 仍启用」「随包 plugin root」）。
- 状态：已定（阶段 9 发布阻塞，2026-12-14）。

### D-072 幂等提交（P0-05 剩余项）

- 背景：P0-05 已禁止 DSH 异步提交失败后静默回落到旧 Loop，但评审还要求「幂等提交 ID 与明确错误状态，异常时查询实际入队结果」——同一请求重试时不得重复入队。
- 结论：
  - `AgentRuntime.submit(sessionId, blocks, idempotencyKey?)`：提供 key 时经 `createSubmitCache` 缓存/合并（TTL 10 分钟）。并发的重试共享同一个 in-flight 提交；成功后的重复请求直接拿到同一 receipt；失败不缓存（重试会真正重试）。
  - key 来源：请求头 `x-opencode-idempotency-key` 优先，否则用请求体里的 `messageID`（`message:<id>`）；`promptRuntimeSession` / `submitRuntimePromptAsync` 把 key 传到适配器。
  - 双后端（Hono / Effect）都读取同一个头，行为一致。
- 影响：网络超时/重复点击不会产生第二段 turn；调用方仍可省略 key（行为与之前一致）。
- 证据：`packages/opencode/src/runtime/submit-cache.ts`；`adapter.ts`（receipts）；`session-view.ts`（`submitKeyFrom`）；两个路由文件；`test/runtime/submit-cache.test.ts`（4 项：重复 key、并发合并、失败不缓存、过期重提交）；`test/runtime/prompt-async.test.ts`（key 来源）。
- 状态：已定（阶段 9 评审整改，2026-12-14）。

### D-073 第五轮评审 P0-01：桌面 DSH/Node 资源闭环

- 背景：`runtime-env.ts` 期望 `resources/dsh/lib/bin.js` 与 `resources/node/bin/node`，但 `extraResources` 只发布了插件包；资源缺失时 `resolveRuntimeEnv()` 返回 disabled，而 sidecar 的 `runtimeMode()` 仍默认 DSH → 干净桌面环境启动即失败（评审 P0-01）。
- 结论：
  - 新增 `packages/desktop/scripts/stage-runtime-resources.ts`：从 `OCTO_DSH_SOURCE`（默认 `~/dsh-spikes/S1/a/node_modules`）复制 DSH 闭包到 `resources/dsh/node_modules`、从 `OCTO_NODE_BIN` 复制 Node 到 `resources/node/bin/node`，并写 `resources/runtime-manifest.json`（版本、bin 相对路径、插件清单）。要求 Node ≥ 24.9、8 个插件包齐全，否则非零退出。
  - 新增 `verify-runtime-resources.ts`：校验 manifest、DSH bin、Node bin、`opencode/dist/node/runtime-plugins/<name>/index.js`；失败即退出 1（供打包前使用）。
  - `electron-builder.config.ts` 增加 `resources/dsh`、`resources/node`、`resources/runtime-manifest.json` 三条 `extraResources`；`resources/{dsh,node,runtime-manifest.json}` 加入 `.gitignore`（840 MB 不入库）。
  - `server.ts`：`resolveRuntimeEnv()` disabled 时**显式**设置 `OPENCODE_RUNTIME=in-tree` 并告警，消除「无提示的中间状态」。
  - `runtime-env.ts` 支持 `OPENCODE_RESOURCES_PATH` 覆盖（测试/打包共用同一解析逻辑），并据此注入 `OPENCODE_RUNTIME_PLUGIN_ROOT`。
- 验证：本地已 stage 真实 DSH 0.2.2-rc.5 + Node 24.19.0 + 7 个插件；`spawnLocalServer` 走随包路径时使用 `resources/dsh/.../lib/bin.js` 与 `resources/node/bin/node`。
- 证据：`packages/desktop/scripts/{stage-runtime-resources,verify-runtime-resources}.ts`；`packages/desktop/src/main/{runtime-env,server}.ts`；`packages/desktop/electron-builder.config.ts`。
- 状态：已定（阶段 9 第五轮评审整改，2026-12-14）。

### D-074 第五轮评审 P0-02/P1-05：验收默认强制 + Fence 必填

- 背景：`verify` 是可选字段、DSH 工具 `stepSchema` 未暴露它，模型自述成功即可 accepted；`fence` 也仅在传入时校验。
- 结论：
  - `PlanStepSpec.sideEffect === true` 时**默认 `verify: true`**（创建时写入 spec），因此任何改动外部世界的步骤必须给出独立 verification verdict；`PlanStatus.acceptance === "accepted"` 仍要求所有 verify 步骤通过。
  - `TaskPlan.complete/fail` 在步骤已有 claim fence 时**强制要求** `fence`（缺失即报错）；fence 不匹配仍为 stale 拒绝；同 fence 重复 complete 幂等。
  - `octo_plan_*` 工具 schema 暴露 `verify`，`complete`/`fail` 的 `fence` 进入 required 列表，工具描述说明副作用步骤默认需要验证。
  - `TaskPlan.run()` 内部把 claim 返回的 fence 传给 complete/fail。
- 验证：`test/runtime/task-plan.test.ts` 15 项（新增「缺 fence 拒绝」「副作用默认要求验证」；既有用例改为携带 fence）；typecheck 通过。
- 证据：`packages/opencode/src/runtime/task-plan.ts`；`packages/octo-task-bridge/index.js`。
- 状态：已定（2026-12-14）。

### D-075 第五轮评审 P1-03/P1-04：Runtime 生命周期隔离与活跃保护

- P1-03：`AgentRuntime` 记录自己接触过的 session；`dispose()` 只取消这些 session 的待审批项，释放 Workspace A 不再影响 B。
- P1-04：`RuntimeEntry.active` 计数；`promptRuntimeSession` 在等待 turn 期间 mark busy/idle，异步提交由 idle 回调释放；回收时 busy 的 runtime 既不按空闲回收也不按 LRU 淘汰；达到上限且其余都 busy 时**允许临时超限**并告警，而不是中断 turn。
- 证据：`packages/opencode/src/runtime/{adapter,service,session-view}.ts`；`test/runtime/multi-workspace.test.ts` 仍通过。
- 状态：已定（2026-12-14）。

### D-076 第五轮评审 P1-06：Auto Continue 状态机

- 背景：原实现先标记再提交，提交失败后计划永远不会再自动续跑。
- 结论：`beginAutoContinue`（pending）→ 提交成功 `commitAutoContinue`（submitted）→ 失败 `clearAutoContinue`；pending 超过 5 分钟视为陈旧可重试；submitted 不再重复。`service.ts` 使用该状态机。
- 证据：`packages/opencode/src/runtime/task-plan.ts`；`packages/opencode/src/runtime/service.ts`。
- 状态：已定（2026-12-14）。

### D-077 UI E2E 暴露的打包/产品缺陷修复

- **模块环导致层未定义**：`app-runtime` 与 `workspace`/`server`/`session` 存在静态环，Rollup 把 `Layer.mergeAll` 参数求值成 `undefined`（`Workspace.defaultLayer`），桌面端 DSH 启动即崩。修复：
  - `app-runtime` 改为**惰性**创建 layer/runtime（`appLayer()` + `runtimeHandle()`），并在构建时对 52 个 layer 命名校验，缺失时输出具体层名；
  - `workspace.ts` 不再静态依赖 `SessionPrompt`（只用 `cancel`，改用 `SessionRunState`）与 `InstanceBootstrap`（改为函数内动态导入）；
  - worktree 适配器通过 `app-runtime-ref` 晚绑定运行时，切断 `app-runtime → workspace → adapters → worktree → app-runtime`。
- **模型 ID 含斜杠**：应用侧 `config.model.split("/")` 只取前两段，`provider/vendor/model` 被截断导致模型不可用；改为按**第一个**斜杠切分（与 `Provider.parseModel` 一致），共两处（`app/src/context/local.tsx`、`app/octoapp/context/local.tsx`）。
- **空会话刷新后消失**：新建会话只有映射、没有 DSH 事件；`listRuntimeSessionInfos` 现在会并入该目录的持久映射（无 projection 也显示），并在 Global scope 汇总运行中的 workspace 与已持久化映射。
- **`/experimental/session` 未合并 runtime**：侧栏「最近」使用该端点，两个后端都补上 `mergeRuntimeSessions`。
- **目录符号链接**：macOS `/var → /private/var`，列表过滤改用 `realpath` 比较；`getRuntimeSessionInfo` 使用映射自己的目录。
- 证据：上述文件；`packages/opencode/test/runtime/multi-workspace.test.ts`、`service.integration.test.ts`、`packages/desktop/src/main/runtime-env.test.ts`；UI E2E 已通过「启动、隔离工作区、server 连接、经 API 创建 DSH 会话、侧栏列出并打开会话」。
- 状态：已定（2026-12-14）。

### D-078 第五轮评审 P1-07：幂等 Receipt 持久化 + 冲突语义

- 背景：`createSubmitCache` 是进程内 Map，server 重启后同 key 会重复入队；同 key 不同 payload 没有冲突检测。
- 结论：
  - 新表 `submit_receipt(session_id, key, payload_hash, receipt, created_at)`（迁移 `20261214120110_submit_receipt`）。
  - `AgentRuntime.submit`：有 key 时先查持久 receipt——hash 相同直接复用（跨重启幂等），hash 不同抛 `idempotency/conflict`；未命中则走进程内 single-flight，成功后写库并按 10 分钟 TTL 清理。
  - 双后端 prompt/prompt_async 把冲突映射为 **409** `{error:{name:"IdempotencyConflict",code:"idempotency/conflict"}}`。
  - 仍存在的窗口：同一 key 在两个进程同时首次提交时可能各入队一次（单 server 部署下不可达），已在 R-54 记录。
- 证据：`packages/opencode/src/runtime/{submit-receipt.sql.ts,submit-receipt.ts,adapter.ts}`；`test/runtime/submit-receipt.test.ts`（3 项）。
- 状态：已定（2026-12-14）。

### D-079 第五轮评审 P0-03：OctoAgent Agent persona 注入到 DSH 顶层会话

- 背景：DSH SDK 会话路径不能选择会话级 agent preset（`agentPresets.select` 需要 live Agent，而 SDK 惰性创建的会话在首轮 prompt 前不存在）。但顶层会话真正需要的是 **OctoAgent agent 的 prompt/persona/技能/记忆策略**，这部分由模型桥的 `buildRuntimeContext()` 负责。
- 结论：
  - `model-bridge` 解析 `body.sessionId` 对应的产品映射，若映射记录了 `agent`（`runtimeAgentForDSH`），就用它构建系统上下文；否则退回 DSH 自己的 agent 名。这样交互式会话（`octo_make` 等）和定时任务（`octo_insight`/`octo_design`）都获得正确的 OctoAgent persona，DSH 内部 preset 仍是 profile 默认值。
  - 移除定时任务的 agent fail-closed；仅记录「persona 覆盖默认 preset」的信息日志。
  - 仍不等价的部分：DSH 的 agent preset 还会影响内置工具/提示模板；OctoAgent agent 的模型偏好由 `selectRuntimeModel`（行上固定模型时）决定。
- 证据：`packages/opencode/src/runtime/{model-bridge,session-view,entry}.ts`；`test/runtime/prompt-async.test.ts`（映射 agent）；`test/runtime/service.integration.test.ts` 定时任务仍通过。
- 状态：已定（2026-12-14）。

### D-080 第五轮评审 P1-08：DSH `user-question/ask` 接入产品 Question dock

- 背景：适配器此前对 `user-question/ask` 固定返回 `{cancelled:true}`，产品没有任何运行时提问入口。
- 根因（调试中确认）：产品 `Question.Option.description` 是**必填**，而 DSH 的 option 描述可选；直接映射会让 `Question.ask` 在 schema 解码时抛错并静默消失。另外 `Question.ask` 不能指定请求 id，取消时对不上号。
- 结论：
  - `Questions.request()` 把 DSH 问题映射为产品 `Question.Info`（option description 缺省用 label；无 options 时给一个自由文本选项；`multiSelect → multiple`）。
  - `Question.ask` 增加可选 `id`，运行时用自己生成的 `QuestionID` 发起，取消/`dispose` 时精确 reject。
  - `initialize` 声明 `capabilities.userQuestions = true`；适配器把 DSH `user-question/ask` 转成产品事件与回复；答案按原 question id 回填 `{answers:[{id,selected}]}`。
  - 未映射会话、拒绝、取消都 fail closed 返回 `{cancelled:true}`。
- 证据：`packages/opencode/src/runtime/{question.ts,adapter.ts}`；`packages/opencode/src/question/index.ts`；`test/runtime/question.test.ts`（3 项：显示并回答、取消、未映射）。
- 状态：已定（2026-12-14）。

### D-081 第六轮 P0-01/P0-02：资源路径统一 + 构建链闭环

- 问题：暂存脚本把 DSH 放在 `resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`，而 `runtime-env` 仍按 `resources/dsh/lib/bin.js` 查找；stage/verify 也未接入 prebuild/package/release。
- 结论：
  - `runtime-env` 优先读取 `runtime-manifest.json` 的 `dsh.bin` / `node.bin`，显式 `OPENCODE_RUNTIME_DSH_BIN` 仍最高优先；manifest 缺失才回退旧的平铺猜测。
  - `stage-runtime-resources`：`realpathSync` Node 后才复制（避免 Homebrew Cellar 链接）；DSH 版本固定（`OCTO_DSH_VERSION`，默认 `0.2.2-rc.5`）；manifest 记录 arch；版本/架构一致时幂等跳过。
  - `prebuild` 在 `OCTO_REQUIRE_RUNTIME_RESOURCES=1` 时 stage+verify；`package*` 脚本先 verify；`release.ts` 显式 stage+verify。
  - `electron-builder.files` 排除 `resources/{dsh,node,runtime-manifest.json}`，只由 `extraResources` 发布，避免 asar 重复。
- 验证：本地真实 stage（DSH 0.2.2-rc.5 + Node 24.19.0 + 7 插件）；`verify-runtime-resources: ok`；**打包资源路径的 Electron E2E**（无 `OPENCODE_RUNTIME_DSH_BIN`、`OPENCODE_RESOURCES_PATH=resources`）创建出的会话为 `slug: dsh-ses_...`（DSH 会话），证明 sidecar 最终运行在 DSH。
- 证据：`packages/desktop/{scripts/stage-runtime-resources.ts,scripts/verify-runtime-resources.ts,scripts/prebuild.ts,scripts/release.ts,src/main/runtime-env.ts,electron-builder.config.ts}`；`packages/desktop/src/main/runtime-env.test.ts`（9 项）。
- 状态：已定（2026-12-14）。

### D-082 第六轮 P0-03：Model Bridge 传递真实 Session ID

- 问题：`octo-model-bridge` 的 `/runtime/model/stream` 请求体没有 `sessionId`，`runtimeAgentForDSH(body.sessionId)` 永远查不到会话，Persona 注入无法闭环。
- 结论：DSH `GenerateOptions.sessionId`（loop 会为每个请求盖章）原样转发；桥仍用映射表解析产品 agent。真实 provider 集成测试证明：
  - `octo_design` 会话的模型请求包含「你是一位资深设计师…」；
  - `octo_insight` 会话包含「你是专业的用户研究分析师…」且**不含**设计人格，证明不同会话上下文不串用。
- 证据：`packages/octo-model-bridge/index.js`；`packages/opencode/test/runtime/service.integration.test.ts`（“injects the product agent persona…”）。
- 状态：已定（2026-12-14）。

### D-083 第六轮 P0-04 / P1-01：验证证据与 Fail 状态机

- 结论：
  - 每个步骤默认 `verify=true`（可用 `verify:false` 显式豁免）；`sideEffect: true` 时禁止 `verify:false`。
  - `Verification` 增加 `kind`（command/test/manual/external）、`command`、`exitCode`、`evidence`；通过的 verdict 必须有证据：command/test 需要 `command` + `exitCode === 0`，其余需要 `detail` 或 `evidence`；仅 `{passed:true}` 会被拒绝。
  - `TaskPlan.fail` 要求步骤处于 `running`、存在当前 fence 且完全匹配；成功后迟到的 fail 不再能覆盖。
- 测试：`task-plan.test.ts` 21 项（缺证据、test 非零退出、sideEffect 禁止 opt-out、未 claim/成功后迟到 fail 等反例）。
- 证据：`packages/opencode/src/runtime/task-plan.ts`；`packages/octo-task-bridge/index.js`。
- 状态：已定（2026-12-14）。

### D-084 第六轮 P1-02：事件级分页

- 结论：
  - 全量读取改为按 5,000 事件分页，直到短页，移除 100,000 固定上限（`collectRuntimeEvents`）。
  - 消息分页改为**尾窗口**：用投影 `lastSeq` 从尾部读取并逐步扩大窗口，只读取一页所需的尾部事件，再按 `(time,id)` 游标切片。
- 测试：`session-view.test.ts` 用 100,050 事件断言完整读取、单页不超过 5,000。
- 证据：`packages/opencode/src/runtime/session-view.ts`；`packages/opencode/test/runtime/session-view.test.ts`。
- 状态：已定（2026-12-14）。

### D-085 第六轮 P1-03/P1-04：Auto Continue 稳定键 + Receipt 先占位

- Auto Continue：提交使用稳定 key `auto-continue:<planId>`，提交前 `markRuntimeBusy`，避免崩溃后重复提交与被 LRU 回收。
- Receipt：
  - 入队**前**写入 `{pending:true}` 占位；成功后提交 receipt，明确拒绝（not-found/busy/protocol/control）会清除占位；
  - 命中 pending 占位时返回 `idempotency/pending`，**不重复入队**；占位与 receipt 共用 10 分钟 TTL 清理；
  - 明确语义：传输层结果未知时宁可让客户端轮询会话，也不冒重复提交风险（不是 exactly-once）。
- 测试：`submit-receipt.test.ts`（placeholder → commit → clear）。
- 证据：`packages/opencode/src/runtime/{adapter,service,submit-receipt}.ts`。
- 状态：已定（2026-12-14）。

### D-086 第六轮收口：Electron UI E2E 全通过（打包资源 + 真实模型）

- 背景：长期未通过的「选择模型 → 输入 → 真实回答」根因不是 DSH：renderer 的模型选择器通过 `useProviders()` 读取 **global** provider 列表（`#/make/<id>` 没有 `dir` 路由参数），而测试把 provider 只写进了 **项目** `opencode.json`，于是 `connected` 里没有该 provider、`currentModel()` 为空、composer 被禁用。
- 结论：E2E 把 provider/model 写入隔离的 **全局** `XDG_CONFIG_HOME/opencode/opencode.json`（与真实用户的全局/云端 provider 一致）；会话级模型选择仍由 `workspace:model-selection` 预置；应用通过 `OPENCODE_RESOURCES_PATH` 使用随包的 DSH + Node，不设置 `OPENCODE_RUNTIME_DSH_BIN`。
- 结果（真实 provider `volcengine/deepseek-v4.1-flash`，打包资源路径）：
  - 应用启动、隔离工作区、server 连接、DSH 会话创建/列出/打开、composer 可用；
  - `prompt_async` 204 → assistant 提交 `E2E_OK` → UI 渲染、不重复、刷新后仍在；**12/12 PASS**。
- 证据：`~/dsh-spikes/e2e/e2e.mjs`；运行日志 `SUMMARY {"passed":12,"total":12}`（根目录 `octo-e2e-run-TFFcWK`）。
- 状态：已定（2026-12-14）。

### D-087 第六轮 P0-05：Schedule headless permission 映射到 DSH 审批

- 问题：`runBackgroundEntry` 只传 agent/model/timeout，`row.permission` 的冻结 deny 规则没有到达 DSH；无人值守任务可能等待 UI 审批。
- 结论：
  - 新增 `Approvals.registerPolicy(dshSessionID, ruleset)`：对定时任务的 DSH 会话，规则集是**权威**的——`allow` → `allowed-once`，`deny`/未命中 → `rejected`，**不进入产品 UI 等待**；运行结束清除策略。
  - `runBackgroundEntry` 接收 `permission`，创建会话后注册、finally 清除；`schedule/worker` 传入 `row.permission`。
  - 无法映射的语义（例如 DSH preset 自带工具的差异）继续记录在 R-53；未显式 allow 的一律 fail closed。
- 测试：`approval.test.ts`（allow/deny/未命中，且 `Permission.list()` 为空）；定时任务集成测试仍通过；`test/runtime` 161 用例 0 fail（584 断言）。
- 证据：`packages/opencode/src/runtime/{approval,entry}.ts`；`packages/opencode/src/schedule/worker.ts`。
- 状态：已定（2026-12-14）。

### D-088 第六轮 P1-05：两个真实 Workspace 的端到端隔离验证

- 结论：新增真实 DSH 集成测试 `test/runtime/two-workspaces.integration.test.ts`：同一进程启动两个 Workspace 的 runtime（不同 pid），分别创建/提示会话，验证：
  - `list` 只返回本目录会话；`get` 使用映射自己的目录；
  - `rename` 只影响 A（并修正了投影标题未同步的问题）；
  - `export` 产物导入后只含 A 的文本；
  - `share` 的两个上传包分别只含各自 workspace 的探针文本，描述取各自标题。
- 顺带修复：`sharePortableSession` 原来强制 `Session.Service.get(sessionID)`，DSH 会话没有 in-tree 行 → 分享 500；有 `entries` 时改用投影中的 info，并跳过 in-tree busy 查询。`renameRuntimeSession` 同步更新投影标题，列表立即反映。
- 证据：`packages/opencode/test/runtime/two-workspaces.integration.test.ts`（1 pass，24 断言）；`packages/opencode/src/session/portable.ts`；`packages/opencode/src/runtime/{session-view,read-model}.ts`。
- 状态：已定（2026-12-14）。

### D-089 第六轮 P1-06：Session CRUD 能力矩阵 + 产品侧叠加实现

- 结论：
  - 新增 `RUNTIME_CAPABILITY_MATRIX`（`src/runtime/capability.ts`），逐项标注 `native / overlay / overlay-files / overlay-empty / unsupported`，并通过 `runtimeStatus().sessionCapabilities` 暴露；501 响应继续列出支持操作。
  - **Archive/Pin/Reorder**：新表 `runtime_session_meta`（迁移 `20261214134017_runtime_session_meta`），列表默认隐藏已归档，支持 `archived/pinned/order=sort_order` 过滤与排序；`PATCH /session/:id` 与 `POST /session/reorder` 双后端接入。
  - **Delete**：先 cancel + `stopRuntime(directory)`（确保没有 live agent 持有日志），再删除该会话的 DSH 日志目录与产品侧映射/投影/覆盖层/任务/资产目录；重启 runtime 不会复活。
  - **Todo**：返回产品 Todo 表（展示叠加层；DSH todo 工具尚未镜像为事件）。
  - **Children**：按投影的 parent 关系返回；**Diff**：DSH 无文件快照，端点返回空数组（`overlay-empty`），不再 501。
  - 仍不支持（501，矩阵注明）：`session.unshare`、`sharePreview`、`init`、`summarize`、`shell`、`update.permission`。
- 验证：运行时集成「archive/pin/children/todo/delete + 磁盘目录删除 + 重启不复活」1 pass（14 断言）；`test/runtime` **163 pass / 8 skip / 0 fail**（626 断言）；route-policy 4 项同步。
- 证据：`packages/opencode/src/runtime/{capability.ts,session-meta.ts,session-meta.sql.ts,session-view.ts}`；`packages/opencode/src/server/routes/instance/{session.ts,httpapi/handlers/session.ts,experimental.ts,httpapi/handlers/experimental.ts}`。
- 状态：已定（2026-12-14）。

### D-090 第六轮 R-54：幂等占位的跨进程互斥

- 结论：
  - `SubmitReceiptStore.begin` 改为 **IMMEDIATE 事务内 check-and-insert**，返回“是否由本调用方插入”；只有插入成功的一方能入队，另一进程得到 `idempotency/pending`，不会重复提交。
  - `prune` 只清理**已提交**的 receipt；`{pending:true}` 占位永不过期（fail closed），避免“崩溃后过期重试”造成重复入队。代价：若在 begin 与 DSH enqueue 之间崩溃，该 key 会一直返回 pending，需要人工清理（宁可丢一次重试，不重复执行）。
  - 明确语义：这是 at-most-once 的提交保护，不是 exactly-once；DSH 侧没有可对账的入队查询 API。
- 测试：`submit-receipt.test.ts` 4 项（第二次 begin=false、pending 不被 prune、committed 正常过期）。
- 证据：`packages/opencode/src/runtime/{submit-receipt,adapter}.ts`。
- 状态：已定（2026-12-14）。

### D-091 第六轮 R-53：OctoAgent Agent 工具策略映射到 DSH Preset

- 背景：此前 preset 只注入 persona，DSH preset 的工具面等于部署默认；OctoAgent 各 Agent 的整工具 deny/allow 没有被执行。
- 结论：
  - 新增插件 `@octo-agent-ai/dsh-agent-tools-plugin`（`packages/octo-agent-tools`）：作为 preset 的子插件，读取该 Agent 的 permission ruleset，对 **整工具规则**（`pattern: "*"`）计算 deny/allow，并调用 `ctx.tools.restrict()`；带参数模式的规则（如 `task` 仅允许特定子代理类型、`edit` 路径规则）不映射为工具掩码，继续由审批链执行。
  - `octo-agent-presets` 为每个可委派 Agent 同时挂载 persona + tools；agent-bridge 的目录新增 `permission` 字段。
  - 控制面 `GET /tools?agentPreset=<id>` 通过 `agentPresets.acquireScope` 读取该 preset 作用域的工具集合，用于核对。
- 验证（真实 DSH）：全局工具面含 `websearch/todo_write/edit`；`octo_make` 作用域三者均被移除，且 `subagent` 保留（task 为参数模式规则，不掩码）。
- 剩余（R-53 收窄）：**顶层会话**由 SDK 首次 prompt 惰性创建，路径没有 preset 参数；在首轮前无法选择会话级 preset，因此顶层仍是 profile 默认 preset（persona 已注入）。彻底对齐需要 DSH 暴露“创建时指定 preset”或允许按 session 选择。
- 证据：`packages/octo-agent-tools/index.js`；`packages/octo-agent-presets/index.js`；`packages/octo-runtime/index.js`；`packages/opencode/src/runtime/agent-bridge.ts`；`test/runtime/service.integration.test.ts`（“applies the OctoAgent agent tool policy to presets”）。
- 状态：已定（2026-12-14）。

### D-092 可发布产物：随包 DSH/Node 的 unsigned .app

- 背景：只用 `extraResources` 声明 `runtime/dsh` 时，electron-builder 的 `files`/默认过滤器会丢掉 `node_modules`，打包产物里没有 DSH（v1 实测 `Resources/dsh` 不存在）。
- 结论：
  - 暂存目录移出 `resources/`（`packages/desktop/runtime/{dsh,node,runtime-manifest.json}`，gitignored），避免与 `files: resources/**` 相交。
  - 用 `afterPack` 钩子把 `runtime/dsh`、`runtime/node`、manifest 直接 `cpSync` 到 app 的 `Contents/Resources`；`verbatimSymlinks` 保留 pnpm 链接；缺失时构建失败。
  - `stage` 的幂等检查同时比对插件清单与 DSH bin 是否存在（新增 `octo-agent-tools` 后会重新暂存）。
- 验证（macOS x64，unsigned）：`CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev -- --dir` → `dist/mac/Octo Agent Dev.app`：
  - `Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`（840 MB）
  - `Resources/node/bin/node`（234 MB，universal）
  - `Resources/runtime-manifest.json`、`Resources/runtime-plugins`（8 个插件）
  - `app.asar` 246 MB（未重复包含 DSH）
  - 随包 Node 启动随包 DSH：`Resources/node/bin/node .../dsh/lib/bin.js --version` → `0.2.2-rc.5`
- 证据：`packages/desktop/{electron-builder.config.ts,scripts/stage-runtime-resources.ts,scripts/verify-runtime-resources.ts}`；`/tmp/octo-package-dir4.log`。
- 状态：已定（2026-12-14）。

### D-093 顶层会话 preset 限制：显式签收（R-53 收口）

- 事实（上游协议证据）：`@deepseek-ai/dsh-sdk-protocol` 的 client→server 方法表只有 8 个：`initialize`、`session/prompt`、`session/query`、`session/resume`、`session/wait`、`session/working-directory/get`、`session/working-directory/set`、`shutdown`；其中 `SessionPromptParams = { sessionId, contentBlocks }`，没有 preset 字段，也没有 session 创建方法。会话由 SDK 在首轮 prompt 时惰性创建，创建时没有 `agentPreset` 参数。`agentPresets.select(agent, preset)` 需要 live Agent，无法在首轮前对未知会话调用。Host 侧只有 schedule 子系统有“创建时指定 agentPreset”的 provider，本 profile 未挂载。
- 已对齐的部分：
  - 顶层会话的 **persona / 系统提示 / 技能 / 记忆上下文**按产品 Agent 注入（D-079/D-082）；
  - **审批**（含 headless 定时任务的冻结规则）由产品语义决定（D-067/D-087）；
  - **委派 preset**（`subagent` + `agent_preset`）的 persona 与**整工具策略**已映射（D-091）。
- 残留（显式签收，不再作为改代码项）：顶层会话的工具可用集取 **profile 默认 preset**；若某 Agent 依赖其专属工具拒绝/允许（如 `octo_make` 禁止 websearch），顶层会话不会自动套用。缓解：
  - 需要严格工具隔离的 Agent 通过 `subagent` 委派执行（已等价）；
  - 产品可通过 profile 默认 preset（`delegable[0]`）选择最常见的顶层 Agent；
  - 待 DSH 暴露会话创建时 preset 选择（或 SDK 支持 `agentPreset`）后解除（记录为上游依赖）。
- 签收范围：仅 macOS x64、当前 SDK 路径；不影响委派与定时任务的策略等价性。复审条件：DSH `session/prompt` 支持 preset 参数或 Host 创建 provider 在 SDK 组合中可用。
- 候选修复与取舍（可行性评估，2026-12-14）：
  1. **Host 预创建 + 全面改走控制面 prompt**：`sessionController.create(id, { setup: ctx => agentPresets.mount(ctx, preset) })` 可在创建时绑定 preset；但既有实测表明预创建后 SDK `session/prompt` 无法 attach（`already exists`，`session/resume` 报 `already owned by an active write handle`）。要采用必须把 adapter 的 `session/prompt`/receipt/幂等/resume 全部迁到控制面 `sessionController.prompt`，并重验 fork、事件投影、SSE、UI E2E——属于独立变更，需要自己的全量回归与 8h soak，不能与本次验收同批。
  2. **懒创建后、首轮前 select**：`session/prompt` 入队即启动首轮，没有暴露“创建完成、轮次未开始”的 Hook；`agentPresets.select` 是 Remote，只能对已知 live Agent 调用，存在竞态。
  3. **每个产品 Agent 一个 DSH profile/进程**：内存 ×N，破坏“每 Workspace 一个 runtime”与跨 agent fork，否决。
  4. **上游协议增加 `agentPreset`**：最干净的解法，但需 DSH 变更，超出本分支控制。
- 处置：本次保持签收；把候选 1 作为“若产品要求顶层严格工具隔离”的后续独立工作项（含新回归 + 8h soak）；候选 4 作为上游依赖跟踪。
- 证据：`packages/octo-agent-presets/index.js`、`packages/octo-agent-tools/index.js`、`packages/opencode/src/runtime/{session-view,context,model-bridge}.ts`；`test/runtime/service.integration.test.ts`（preset 工具策略）。
- 状态：已签收（2026-12-14）。

### D-094 无默认模型时的启动引导：列表降级 + 首个 prompt 携带模型启动 runtime

- 背景：干净安装/用户配置只有 provider、没有顶层 `model` 时，DSH runtime 无法启动；`GET /session` 因列表要启动 runtime 而返回 **500**（用户实测：`no model configured for the DeepSeek Harness runtime`），整个侧栏不可用。
- 结论：
  1. **列表降级**：`listRuntimeSessionInfos` 捕获 runtime 启动失败，warn 一次并跳过该目录 → 用 `runtime_session_map` 的映射/投影返回产品会话，不再 500；`/experimental/session` 同样恢复 200。无顶层 `model` 时，`resolveProviderModel` 优先选择**已配置且带凭据**的第一个 provider/model（跳过无凭据的 provider），使列表、历史读取与默认 prompt 都能工作；UI 选择的模型仍按请求覆盖。
  2. **按请求启动**：`getRuntime(directory, route?)` 接受 `{provider, model}`；`selectRuntimeModel`、两条 prompt 路由（Hono + Effect）与后台 entry 把请求里的 `model` 作为启动路由。首个 prompt 即可在无配置默认模型时启动 runtime。
  3. `sessionSelectModel` 对尚不存在的会话（懒创建）返回 `session/not-found` 时视为 no-op（启动路由已生效），不再阻断 prompt。
- 不做：不猜测/回退到"第一个 provider"（未认证时会得到更迷惑的 provider 错误）；用户需在 UI 选择模型。
- 验证：
  - 复现脚本（provider 无 `model`）：`GET /session` **200 `[]`**、`/experimental/session` **200 `[]`**、携带 `model` 的 prompt **200**（stub provider 返回 OK）。
  - 新增 `test/runtime/model-bootstrap.test.ts`：列表降级 + 显式模型启动 runtime，**2 pass**；`test/runtime` 全量 **167 pass / 8 skip / 0 fail**（649 断言）。
- 状态：已修复（2026-12-15）。

### D-095 隐藏 DSH 上下文注入消息（"hi 显示很多信息"）

- 背景：DSH 把运行时上下文、skill 目录、时间快照作为**合成 user/message** 写入事件日志（`source.kind` = `runtime-context` / `skill-catalog` / `time-context`）。投影层把它们当作用户消息，UI 在用户只发 "hi" 时显示多条大段 `<system-reminder>`。
- 结论：`toWithParts` 只过滤上述已知注入 kind，真实用户消息（`kind: "user"`，含 `[Workspace]` 前缀）与未知 kind（命令等）保留；记忆提取同样不再把这些注入当对话。
- 验证：真实会话 `/session/:id/message` 仅剩 user + assistant；UI 截图 `/tmp/app-session.png`；`memory.test.ts` 新增注入过滤用例（7 pass）。
- 状态：已修复（2026-12-15）。

### D-096 实时流式输出：agent/assistant-stream → 产品事件总线

- 背景：DSH 的事件日志只落 committed 消息，UI 通过 `message.part.delta` 渲染增量。旧实现是在 commit 后按 durable stream 回放（用户看到"一次性吐出"）。
- 结论：
  1. `octo-runtime` 订阅 `agent/assistant-stream` 时加 `{ global: true }`——该事件在 Agent 的 scoped context 上发出，普通 root listener 收不到（这是此前无 Live 帧的根因）。
  2. `event-bridge` 把 live `text-delta`/`reasoning-delta` 写成**临时消息**（`msg_stream_*` / `prt_*`）并实时发 `message.part.delta`；commit 时同一批 `message.removed` 删除临时行，再发权威消息与 part（不再回放 deltas）。
  3. 若 commit 先于控制面帧到达（Loopback SSE 慢于 SDK 通知），在 commit 后丢弃该会话的迟到 chunk；`turn.started` 清除抑制，避免下一轮被误丢。
- 验证：直连 AgentRuntime + 慢速 stub（3 个 500ms chunk）实测 `part.delta` 在 1275/1775/2214ms 到达，assistant commit 在 2215ms；此前为 0 个 live delta。`/global/event`（UI 使用的全局流）实测收到 `message.updated×3 / part.updated×3 / part.delta×3 / message.removed×1`；`service.integration.test.ts` 断言 committed 事件 id 与历史读模型一致、provisional 行必须被移除。`test/runtime` 170 pass/0 fail。
- 未覆盖：本机 Electron 在隔离配置下窗口/页面多次提前关闭，未能稳定取得 UI 逐字截图；事件已到达 UI 使用的 `/global/event`，但 `octo-make-turn` 是否逐字渲染需真机点验（若仍一次性出现，下一步查该组件的 part 订阅）。
- 状态：已实现（2026-12-15）。

### D-097 模型选择：列表占位模型 + 首个 prompt 按所选模型重启 runtime

- 背景：无顶层 `model` 时列表/历史读取需要一个 runtime；启动时用"第一个带凭据的 provider"作为占位。用户在输入框选择的模型可能不同（截图：meta 显示 MiniMax，composer 显示 volcengine）。
- 结论：`AgentRuntime` 记录启动 `provider/model`；`promptRuntimeSession` 在会话尚未活跃且请求模型不同时，先 `stopRuntime` 再以请求模型重启（仅当没有 live agent，避免打断其他会话）。`selectRuntimeModel` 对尚不存在的会话仍视为 no-op（首轮由启动路由生效）。
- 验证：配置 `octo-a/model-a`（首个带凭据）+ `octo-b/model-b`；先 `GET /session` 用 octo-a 启动 runtime，再以 `octo-b/model-b` prompt → 返回 assistant `modelID = "model-b"`。
- 状态：已修复（2026-12-15）。

### D-098 Pending Receipt 对账（at-most-once → 可见恢复路径）

- 背景（第七轮 §3.4）：placeholder 先写、enqueue 后 commit；崩溃窗口内 pending 永久不确定。系统不能盲目重试（可能重复执行），也不能把 pending 当成功。
- 结论：
  1. `enqueue` 返回后立即把 SDK 的 `messageId` 写进 placeholder（`{pending:true,messageId}`），缩小不可判定窗口。
  2. 重试命中 pending 时，用 `POST /session` 的 `messageId` 在 DSH 事件日志中查找 `user/message`：
     - 找到 → 说明已入队，补写 committed receipt 并返回成功（幂等）；
     - 未找到且会话无 live agent → 证明未入队，清除 placeholder 并允许本次重试；
     - 其余（无 messageId / 会话活跃 / 事件读取失败）→ 保持 pending，返回 `idempotency/pending`，绝不猜测。
  3. 决策逻辑抽成纯函数 `decideReceiptReconciliation`，便于单测与后续 UI 恢复入口复用。
- 验证：`test/runtime/submit-receipt.test.ts` **6 pass / 15 断言**（queued/retry/unknown、markQueued、prune 策略）。
- 第八轮整改（P1-A/P1-B）：
  - TTL 清理不再用 JSON 字符串比较状态；`prune` 解析 `pending`，**任何 pending（含带 messageId 的）都不清理**，无法解析也 fail-closed。
  - 对账改为**分页读取整段事件日志**（5,000/页，读到不足一页为止；示例 300,000 事件），读取不完整/超限返回 `unknown`，只有证明缺失且无 active agent 才 retry。
  - 回归：`begin → markQueued → prune(0)` 仍在；300k 事件中第 250k 条的消息可被找到、缺失判 missing、读取异常判 incomplete。
- 残余：UI 尚未展示 pending 的"对账中/需人工"状态；D-098 只保证后端语义正确。
- 状态：已实现并完成第八轮整改（2026-12-15）。

### D-099 Verification 可信证据（第七轮工作包 C，设计）

- 现状：command 验证的 `command`/`exitCode`/`detail` 由调用方（模型）填写，`verificationHasEvidence()` 只能做结构性校验；高风险操作仍可能"自报通过"。
- 设计（后续实现，不阻塞当前候选版本）：
  1. 受信任执行器（产品 bash 工具/后台 runner）在真实执行后生成 `evidenceId`（含 stepId、fence、command、exitCode、输出摘要、时间），写入只追加的证据表。
  2. `TaskPlan.complete` 的 `verification` 对 `sideEffect: true` 或 `risk: "high"` 的步骤**必须**带 `evidenceId`，并校验其与 step/fence/命令一致；没有证据只能标记 `blocked`/待人工签收。
  3. manual/external 验证要求明确的签收人（产品用户 id），不得由模型自报。
- 验收：高风险步骤无法仅凭 `detail` 通过；伪造/过期 evidence 被拒绝。
- 状态：待实现（2026-12-15 记录，第七轮工作包 C）。

### D-100 第八轮 P1-C：一个 Workspace 注册全部已配置 Provider

- 背景：Runtime 启动时 `OCTO_MODEL_BRIDGE_PROVIDERS` 只传启动用的一个 provider；Session B 切换到另一个已配置 provider 时，Model Bridge 没有对应 adapter。
- 结论：启动 runtime 时把该 Workspace **全部已配置 provider** 一并注册（同步），请求仍按 `provider + model + sessionId` 路由；已有会话可通过 `sessionSelectModel` 切到任意已配置 provider，无需重启 Workspace runtime。
- 残余：**新建**会话在首轮前无法 select（SDK 惰性创建），若同 Workspace 已有活跃 agent，重启会被跳过，首轮仍可能使用 runtime 启动 provider；记 R-64，待 DSH 支持创建时 preset/model 或按 provider 多 runtime 路由。
- 验证：`configuredProviderIds` 注入全部 provider；现有 `answerModel=model-b` 路由测试；并发双 Provider 首轮场景仍未覆盖（R-64）。
- 状态：部分实现（2026-12-15，P1-C 主路径）。

### D-101 第九轮：事件按目录别名扇出，修复打包 UI 流式不渲染

- 现象：打包 app 中 `/global/event` 已收到 `message.updated / part.updated / part.delta`，renderer 的 `[gsdk]` 也收到事件，但 make 页的 `message/part` 始终为空；模型回复只能靠刷新/提交后重拉出现。
- 根因：同一物理 Workspace 有两个 child store —— 客户端 `sdk.directory` 是 `/var/...`（未解析符号链接），事件目录是服务端规范化后的 `/private/var/...`。两个 store 的 `path.directory` 都解析为 `/private/var/...`，事件只写进其中一个，页面读另一个。
- 结论：`global-sync` 不再只按精确 key 找 store，而是用 `directoryTargets`（精确 key + `path.directory` 解析为同一目录的所有 store）把事件扇出到全部别名 store。新增纯函数单测 3 例；修复前 make 页的 `message[ses]` 恒为空，修复后 user + assistant 两条都写入页面所读 store，提交后 DOM 文本持续 11.5s 不消失（逐字证据见 D-103）。
- 影响：仅前端事件分发，不改变服务端协议；多写一份 store 的比例等于同一 Workspace 的路径别名数量（正常 2 个）。

### D-102 第九轮：重复选择同一模型导致第二条消息 500

- 现象：第二条消息 `POST /session/:id/message` 500，错误 `session/model-unavailable: Select an available model before sending a message`，栈在 `selectRuntimeModel` → `ControlPlane.request`。
- 根因：composer 每条消息都带 model，`selectRuntimeModel` 每次都调用 `sessionSelectModel`；DSH 用 LLM catalog 校验，catalog 过期时即使 runtime 已经在跑同一模型也会报不可用。实际模型切换由 `promptRuntimeSession` 的 `route` 重启逻辑完成（D-097）。
- 结论：新增 `needsSessionModelSelect`，仅当请求模型与 runtime 当前 `provider/model` 不同才发 select；`session/model-unavailable` 与 `session/not-found` 一样按可恢复处理，让随后的 route 重启/惰性建会话继续。单测 3 例。
- 残余：R-64（同 Workspace 双 Provider 并发首轮）仍开放；真正切换模型且已有活跃 agent 时的行为仍依赖 DSH。

### D-103 第九轮：消息顺序按 `time.created`，不依赖 DSH 的 UUID id

- 现象：修好事件 store 后，流式文本出现，但提交瞬间消失（D-101 之后仍然复现）。
- 根因：DSH 消息 id 是 UUID（如 user `msg_a771...`、assistant `msg_a0a7...`），不是单调递增；`event-reducer` 为支持 `Binary.search` 仍按 id 排序 store，而 `InsightTurn.assistantMsgs` 从「当前用户消息」在数组中向后扫描。提交后的 assistant 行因为 id 更小被排到 user 行之前，扫描不到 → 消息不可见；流式临时行 `msg_stream_...` 恰好排在后面，所以先出现、提交后消失。
- 结论：UI 侧需要“本用户轮次有哪些 assistant 消息”的地方（`assistantMsgs`、`formSubmitted`、`revertArtifacts`、`isLatestTurn`）先按 `time.created`（同时间再用 id）排序，再按原语义扫描；store 仍按 id 排序以保持 `Binary.search` 的 O(log n)。
- 验证：慢速 stub（`STR → STREAM → STREAMING`，每 800ms 一块）打包 UI E2E：DOM 在 1.25s 出现 `STR`、2.0s 出现 `STREAM`、随后 `STREAMING`，提交后 11.5s 采样文本保持不变；标准 E2E 12/12（含“不重复”“刷新保留”）。

### D-104 第九轮：按 Workspace + Provider + Model 路由 runtime，关闭 R-64

- 现象：同一 Workspace 的两个会话使用不同 Provider，各自的首条消息并发发送时，第二个会话的首轮可能使用第一个会话/启动时的 provider（`answerModel` 与 UI 选择不一致）；根因是 DSH 会话首轮惰性创建、一个 runtime 只有一个默认 route，而旧注册表按目录唯一。
- 结论：runtime 注册表键改为 `directory + provider + model`；`getRuntime(dir, route)` 总是返回以该 route 启动的进程；新增 `runtimeForPrompt`（同一会话已绑定时复用；route 变化且 owner 空闲时先停止旧进程再在新进程 resume；owner 忙碌时保持不中断）、`bindRuntimeSession`/`runtimeForSession`（cancel/rename/fork/command/历史读取落到会话所属进程）、`runtimesForDirectory`（列表聚合同一 Workspace 的所有 runtime）、`ensureProfileOnce`（同 profile 并发启动串行化写盘）。
- 代价：同一 Workspace 可存在多个 DSH 进程，仍受 `OPENCODE_RUNTIME_MAX_WORKSPACES`（现为 runtime 上限，默认 4）+ 空闲/忙碌 LRU 约束；不同 provider 的会话不再互相影响。
- 验证：新增 `test/runtime/provider-routing.integration.test.ts`：同一 Workspace 两个 provider、两个会话并发首轮 → 两个 runtime PID 不同、两个 stub 各自只收到本会话的提示词、回答分别来自对应 provider，`runtimeForSession` 落到正确进程（1 pass / 14 expect）。`test/runtime` 164 pass / 14 skip / 1 fail（唯一失败仍是 `multi-workspace.test.ts` 的既有 beforeAll hook 超时）；标准与逐字流式打包 UI E2E 均 12/12。

### D-105 第九轮：Product Task API（阶段 B）

- 背景：长程任务的 Registry/Plan/恢复已在底座内可用，但产品没有查看/控制入口（R-65，约 15%）。
- 结论：新增 `AgentTasksApi`（Instance HttpApi）与 `AgentTaskEvents` 进程内状态总线：
  - `GET /agent-tasks`（workspace + sessionID + acceptance + limit/before 分页）与 `GET /agent-tasks/:planId` 返回 `PlanStatus`。
  - SSE `/agent-tasks/:planId/events` 推送 `created/updated/continue/cancelled/force/approved` + 心跳；重连后先拉详情快照。
  - `continue` 先 `TaskPlan.resume` 再以幂等 key 提交继续提示词（默认 key 绑定当前 counts，显式 key 可覆盖）；`cancel` 先标记取消再 `abortRuntimeSession` 中止 DSH 当前轮，避免取消后 step 仍被完成。
  - `force` 仅解除 `resumeBlocked`（副作用步骤确认），`approve` 要求产品用户 id 并写 `kind:"manual"` verdict，模型不能自签。
  - 所有路由声明 InstanceContext / WorkspaceRouting / Authorization；按实例目录校验 plan 归属。
- 验证：`TaskPlan.list/forceStep/approveStep` + 事件总线单测（task-plan 22 pass）；`test/server/httpapi-agent-tasks.test.ts` 1 pass / 9 expect（列表、详情、force 400→成功、cancel partial、404）；`httpapi-parity` 2 pass。
- 残余：阶段 C–D（Agent Task Center UI、Task Plan Card、Pending Receipt 状态）与阶段 E 验收；R-65 仍开放。

### D-106 第九轮：Agent Task Center UI + Session Task Plan Card（阶段 C–D）

- 背景：阶段 B 已有 `/agent-tasks` API 与 SSE，但产品无查看/控制入口（R-65）。
- 结论：
  - `context/agent-task.ts` 定义 Plan/Step/Event 类型、fetch 客户端（Basic auth + `x-opencode-directory`）、SSE 订阅与 `planProgress/planIsActive/needsSignOff`。
  - Titlebar 统一入口 `TaskCenter`：两个 Tab（Agent 任务 / 文件传输）；Agent Tab 用 `AgentTaskPanel` 展示计划列表与 PlanStatus 详情，动作继续/取消/确认副作用/签收/刷新；文件传输复用抽出的 `FileTaskPanel`（原 `TaskList` 保留）。
  - `SessionTaskPlan` 在对话区域按 `sessionID` 拉取并订阅计划，渲染 `TaskPlanCard`（进度、步骤状态、重试、side-effect、resumeBlocked、验证/签收人、里程碑、操作）。
  - 签收必须填产品用户 id；UI 不调用 `octo_plan_*`、不伪造 fence。
- 验证：`agent-task.test.ts` 10 pass（列表/动作 URL/SSE 解析/派生状态），`task-plan-card.test.tsx` 2 pass（DOM 渲染与签收表单），app 相关套件 293 pass / 0 fail；新增打包 UI 探针（拦截 Task API）17/17 PASS。
- 残余：Pending Receipt 状态 UI；阶段 E（10+ step、kill 恢复、取消中止）验收。

### D-107 阶段 E（部分）：12 步 DAG、恢复与取消竞态

- 结论：新增 `task-plan` 验收测试：
  - 12 步 DAG（prepare→api/ui→unit/e2e/lint→package→sign→upload→deploy→smoke→announce），并发上限 3，依赖顺序全部满足，最终 `accepted`、12/12 成功。
  - 运行中 side-effect 步骤（deploy）中断：`resume` 不 requeue 副作用步骤，标记 `resumeBlocked`；未 force 时 `claim` 返回 `resume-blocked`，`forceStep` 后可重新 claim。
  - 运行中取消：步骤变 `cancelled`，迟到 `complete` 抛 `not running`，依赖它的步骤无法 claim。
- 验证：task-plan 24 pass / 128 expect。
- 残余：真实 Host kill/客户端重启/双 Workspace 并行/文件传输无回归/真实 DSH 取消中止未演练。

### D-108 第九轮：Pending Receipt 状态 API + UI

- 背景：D-098 的幂等提交/对账只在服务端；用户发送失败或断连时无法判断消息是否已入队。
- 结论：
  - 新增 `GET /session/:sessionID/receipt?key=|messageID=`（新 HTTP API + legacy Hono 双后端），返回 `queued/unknown/retry/missing`；`getRuntimeReceiptStatus` 复用 `SubmitReceiptStore` + `findUserMessage`：已提交=queued；占位有 messageId 时查事件日志（找到=queued，不完整/会话活跃=unknown，缺失且空闲=retry）；无 messageId=unknown，绝不猜测重试。
  - DSH 会话的发送改走 `prompt_async`（in-tree 保持流式 prompt）：同一条消息的 `messageID` 同时作为幂等 key；客户端 `SubmitReceipts` 展示 submitting → queued / reconciling / unknown / retry / failed，retry 复用同一 key（不会产生第二轮）。
  - 会话内新增 `SubmitReceiptStatus` 行（可关闭、可安全重试），失败后自动对账。
- 验证：`httpapi-receipt.test.ts` 双后端 1 pass / 12 expect（queued/unknown/missing）；`submit-receipt` 单测 5 pass、组件 DOM 2 pass；打包 UI E2E 注入首次 `prompt_async` 500 → 显示“可安全重试” → 重试后只发一次且变为“已入队”，随后回答正常渲染（14/14 PASS）。

### D-109 阶段 E（进程级）：Host kill 恢复与取消中止

- 结论：新增 `phase-e.integration.test.ts`（真实 DSH + stub provider）：
  - 计划中两个 running 步骤（safe、sideEffect deploy）时 `SIGKILL` DSH 进程，重启 runtime 触发 `recoverInterruptedPlans`：safe 重新排队，deploy 排队但 `resumeBlocked`，未 force 时 claim 返回 `resume-blocked`。
  - 慢速上游流式到 `part.delta` 后调用产品 `abortRuntimeSession`：`turn.ended.reason.kind === "aborted"`，最终标记 `SLOW-END` 未到达；同一 DSH 会话随后 `fast probe` 正常返回 `fast OK`（取消后会话可用）。
- 验证：phase-e 2 pass / 12 expect；`test/runtime` 172 pass / 14 skip / 1 fail（既有 multi-workspace hook 超时）。

### D-110 第九轮：回合耗时显示 0 秒

- 现象：`octo-make-turn-meta` 的模型响应时间恒为 `0 秒`。
- 根因：DSH 提交消息只带 commit 时间；`toWithParts` 单独投影一条 `assistant/message` 时没有前序事件，`created` 与 `completed` 相同。实时提交路径正是只取提交事件做投影，所以权威行耗时 0；流式临时行也在首块时把 created/completed 设为同一时间。
- 结论：
  - `toWithParts` 支持 `boundary` 选项；实时提交投影用该会话最近一条用户消息的 DSH 时间作为本轮起点。
  - 多步回合用上一个 user/assistant/tool 事件时间作为下一条 assistant 的 `created`，保证耗时与叙事顺序正确。
  - 流式临时消息创建时也使用用户消息时间作为 `created`。
- 验证：新增 session-view 单测（单独提交 + 多步边界）；慢速 stub 打包 UI E2E 的 `octo-make-turn-meta` 从 `0 秒` 变为 `3 秒`。

### D-111 阶段 E 剩余验收：双 Workspace、App 重启、文件传输回归

- 双 Workspace 并行：`dual-workspace.integration.test.ts`（真实 DSH + stub）——A/B 两 workspace 各自 runtime（PID 不同），并发首轮 prompt 均返回，两个上游请求各自只含本 workspace 的 probe，session 映射/历史不串（1 pass / 18 expect）。
- App 整体重启：`e2e-restart.mjs`（打包资源）——慢速回合进行中 SIGKILL App 进程，同一 userData/workspace 重新启动；用户消息仍只有 1 条、receipt 为 `queued`（未丢）、第二轮 prompt 被接受并回答；12/12 PASS。
- 文件传输中心回归：统一 Task Center 的“文件传输”Tab 切换通过（`e2e-task-center.mjs` 19/19）；文件面板复用原 `FileTaskPanel`，`TaskList` 保留兼容。
- 残余：真实业务任务（模型实际调用 `octo_plan_*`）的长时间演练，列为发布后真实负载验收。

### D-112 第十轮：任务进度移到对话框上方（DSH 一致）

- 用户要求：长程任务进度不要放在头像旁，改为和 DSH 一致显示在对话框上方。
- 结论：
  - 标题栏恢复为原文件传输入口（`TaskList`），移除 Agent 任务中心标题栏入口。
  - 新增 `SessionTaskPlanDock`：在 Design 会话输入框上方显示紧凑进度条（标题、done/total、百分比、当前步骤），点击"详情"展开完整 `TaskPlanCard`（步骤、继续/取消/暂停/确认/签收）。
  - 两处输入框（空态/对话中）都挂载 dock；会话内 Task Plan Card 从消息区移除，避免重复。
- 验证：打包 UI 探针 `dock shows above the composer` / `dock expands to the plan detail` / `task progress survives a client reload` 均通过（dock 文本示例："长程任务 / E2E 长程任务 / 1/2 · 50% / 等待 · 部署 / 详情"）。

### D-113 第十轮：可信 evidenceId 实现（D-099）

- 背景：D-099 之前只有设计，高风险步骤的验证证据可由模型自报（R-63）。
- 结论：
  - 新增 `runtime_evidence` 表（evidence_id/plan_id/step_id/session_id/fence/tool/command/exit_code/output_hash/output_summary/created_at）。
  - Host 在 `tool.called`/`tool.result` 事件里，按会话的 active claim（`TaskPlan.claim` 设置、complete/fail 清除）记录真实执行证据；模型不写表。
  - `TaskPlan.complete(..., { requireEvidence: true })`（tool bridge 固定传 true）对 side-effect 步骤强制要求可信证据：可用显式 `verification.evidenceId`，否则自动绑定该 step/fence 的最新证据；校验 plan/step/fence/命令/exitCode，失败即拒绝。
  - `TaskPlan.run` 作为受信任内部执行器，为每个步骤记录证据后再完成（保持 12 步验收可用）。
  - `octo_plan_complete` 增加可选 `evidenceId` 参数；UI 展示 `可信证据 evd_…`。
- 验证：task-plan 新增 3 例（无证据拒绝、命令/围栏不匹配拒绝、tool 事件采集证据）；service integration 的 control-plane plan 用例补证据后通过；`test/runtime` 181 pass / 14 skip / 1 既有 hook 超时。

### D-114 第十轮：`/goal` 入口与 Pause

- `/goal`：新增内置命令（`Default.GOAL` + `template/goal.txt`），用户输入 `/goal <目标>` 时提示 Agent 用 `octo_plan_*` 建立并执行长程计划，与 DSH 的 goal 入口一致。DSH 会话没有原生 `/goal`，命令路由在服务端展开模板后以普通 prompt 提交（`/goal` 已出现在 `/command` 列表）。
- Pause：
  - `PlanStatus.paused`；`TaskPlan.pause` 标记暂停并发布事件；`ready()`/`claim()`/`run()` 在暂停时拒绝新步骤；`resume()` 清除暂停。
  - API `POST /agent-tasks/:planId/pause`：标记暂停并 `abortRuntimeSession` 中止当前 DSH 轮（DSH 无原生暂停），恢复时 `resume` 会 requeue 运行中的步骤（side-effect 仍 `resumeBlocked`）。
  - UI：dock/card 显示“已暂停”，暂停按钮 + 继续执行；`stalledPlans`/启动恢复跳过暂停计划。
- 验证：task-plan 新增 pause/resume 2 例（29 pass / 146 expect）。

### D-115 第十轮：任务进度显示优化与重启一致性

- 显示优化（按用户截图反馈）：
  - 展开的卡片不再重复 dock 头部的标题/进度/计数（inline 模式只保留验收状态 + 刷新 + 步骤/里程碑/操作）。
  - 每步的验证结论/错误改为步骤行下的两行摘要（超出省略，hover 看全文），删除原来单独的一大段“验证通过…”列表，避免重复步骤名与撑高卡片。
  - dock 头部标题最大 30%、进度条 90px，当前步骤使用 flex 省略并带 `title`；`resumeBlocked` 显示“等待确认 · 步骤”，暂停显示“已暂停”，无当前步骤时区分“有失败步骤/待处理/验收状态”。
  - Pending Receipt 状态条从消息列表顶部移到输入框上方（与任务 dock 同区），不再出现在会话头部；E2E 断言 receipt 的 y 坐标小于发送按钮。
- 中断重启一致性：
  - `watchAgentTask` 在 SSE 建立/重连时合成一次 `updated` 刷新快照，避免重启期间没有新事件时 UI 仍显示旧的“运行中”。
  - dock 每次挂载按 session 拉取计划；恢复后 side-effect 步骤显示“等待确认”，计数/进度与卡片一致。
- 验证：app 相关 233 pass；dock E2E 14/14（`等待确认 · 部署`）；Receipt E2E 的 `receipt is shown above the composer` 通过（y=580 < 727）。

### D-116 第十轮：移植 dev 的 P0 事件/同步修复

- 背景：`dev`（9967fe133）在对话实时性上有一批本分支缺失的修复：SSE 心跳 watchdog/退避/generation、queue 优先级与重连补拉、`session-meta` 单入口去重、`activeDirectory` 首条消息优先、sync 错误态/性能日志。
- 结论：
  - 直接采用 dev 的 `context/global-sdk.tsx`、`global-sync/queue.ts`、`session-meta.ts`、`bootstrap.ts`、`sync.tsx` 及依赖的 `utils/{perf-log,long-task,inflight-cache}.ts`。
  - 在 dev 的 `global-sync.tsx` 上重新应用本分支的**目录别名 fan-out**（D-101）；在 dev 的 `sync.tsx` 上重新应用本分支的**历史读取错误态**（非 2xx/空 body/无效行）。
  - make 页的 P1（子会话恢复/文件列表竞态/产物自动刷新）依赖大量 dev 新模块（child-session-restore、schedule、artifact-refresh、mention 截断等），本轮先回退 make 页到本分支版本，P1 单列后续。
- 验证：`bun typecheck` 通过；app 相关 **312 pass / 0 fail**（含 dev 的 queue/session-meta 测试）；标准打包 E2E **12/12**。

### D-117 第十轮：任务 dock 创建即时出现与主按钮样式

- 现象 1：创建长程任务后输入框上方的 dock 不出现，切换 session 才显示。
  - 原因：dock 只在 mount/session 变化时拉取一次计划；计划由 Agent 在本轮中途创建，没有 per-plan SSE 可订阅。
  - 修复：在“无计划且当前 session 为 busy”时每 1.5s 拉取一次计划；找到后立即挂载 per-plan SSE 并停止轮询。
- 现象 2：任务卡片“继续执行”按钮空白。
  - 原因：Solid 编译模板时把 `style` 静态抽出，运行时的 `{...smallButton, background, color}` spread 又把 background 覆盖回白色，而 color 保留白色。
  - 修复：抽出完整的 `primaryButton` 常量对象，`style={primaryButton}`，避免静态/动态样式混用。
- 验证：dock E2E **15/15**，`primary task action has visible styling` 通过（`bg=rgb(10,89,247)`、`color=white`）。

### D-120 第十轮：任务 dock 发现回归（命令/子会话创建）+ 真实 UI 验收

- 现象：用户用 `/goal` 创建计划后，输入框上方 dock 仍不出现，切换 session 才出现。
- 根因：
  - 计划由命令/工具链创建，页面本地没有发起提交；基于 `session_status === busy` 的轮询在部分路径（命令路由/子会话）拿不到 busy，导致不再拉取。
  - 计划可能登记在 plan/pattern/子代理会话上，主会话按单 id 精确匹配会漏掉。
- 修复：
  - dock 在“无计划且页面可见”时每 2s 拉取；不再依赖本地 busy 状态。
  - 候选会话集合 = 主会话 + `childSessionIDs`；按 session 的 parentID 链（最多 4 层）匹配计划归属。
- 真实 UI 验收（真实 provider，会话保持不切换）：`/goal` 后 **4 秒**出现 dock，显示 `0/2 · 0% · 运行中 · echo`；展开后步骤齐全，主按钮 `rgb(10,89,247)` 白字；drill 12/12。
- 说明：这是“创建后不显示”的根因修复；如果更新后仍复现，需要该会话的 `/agent-tasks?sessionID=...` 返回与 `data-turn-id` 信息。

### D-118 第十轮：dev 对比剩余的 P1 差异（未移植）

- make 页：dev 已有子会话成功标记/in-flight 去重/恢复、文件列表竞态保护、递归扫描、`artifact-refresh` 自动刷新、`@` 搜索截断状态、addon/design-files 更新；本分支仍为旧版。
- 这些依赖 dev 的 `child-session-restore`/`schedule`/`artifact-refresh` 等新模块，直接整页替换会牵出日程、侧栏等非对话功能；列为下一工作包，按模块逐个迁移。
- 影响：子会话/文件列表在竞态或工具写文件后可能滞后；流式/重连/首条消息冷启动已由 D-116 对齐。

### D-119 第十轮：移植 dev 的 P1 make 页修复

- 结论：采用 dev 的 `pages/make/index.tsx`（去掉日程按钮/`useScheduleSessions` 等依赖，日程后端本分支未移植），并保留本分支的输入框上方 `SessionTaskPlanDock` / `SubmitReceiptStatus` 与 DSH 异步提交/回执逻辑。
- 一并采用：
  - `utils/child-session-restore.ts` + in-flight 去重/成功标记/统一恢复入口；
  - `artifact-file-api.ts` + `artifact-refresh.ts`（请求版本号、project/session 刷新身份、工具写文件后自动刷新）；
  - `mention-popover` 的 `truncated` 截断状态与递归扫描；addon-menu/design-files 面板更新。
- 验证：typecheck 通过；app 相关 **329 pass / 0 fail**（新增 dev 的 child-session/artifact/mention 测试）；标准打包 E2E **12/12**；dock E2E **15/15**；Receipt 位置/安全重试通过。
- 未移植：日程页/侧栏/标题栏（需要 dev 的 schedule 后端 `agent` 字段、`Schedule.update`、`schedule.updated` 事件），记为 R-71（非对话 UI）。

### D-114 第十一轮 M1：桥接授权与凭据架构（B01 / B03 / B15 / B17，设计）

- 背景与事实（2026-12-16 静态复核，代码坐标可复查）：
  1. `runtime/service.ts:511-551`：model / tool / mcp / agent / task 五个 bridge **共用同一个 bearer token**，并通过 `OCTO_TASK_BRIDGE_URL` / `OCTO_TASK_BRIDGE_TOKEN` 等环境变量下发到 DSH 子进程。
  2. `runtime/task-bridge.ts:10-20`：源码注释明写 claim / complete / fail / checkpoint **对任意 session 开放**；只有 resume / cancel 走 `requireOwner`，而 `requireOwner` 依据的是**调用方提供的** `body.sessionId`。
  3. `packages/octo-task-bridge/index.js:189`：插件从 `exec?.agent?.session?.id ?? exec?.sessionId`（DSH 工具执行上下文，非模型参数）取 sessionId 并在 POST 时附带，模型参数无法覆盖它；但 **GET（`octo_plan_status` / `octo_plan_ready`）不带任何身份**。
  4. 因此真实授权边界依赖「DSH 进程内代码可信」这一假设：同进程内的任意代码（MCP server、模型驱动的 shell、其它插件）可读取 env 中的 token，并任意伪造 `body.sessionId`。
  5. 附带发现（B06 交叉）：桥接层创建 plan 时把 **DSH session id** 写入 `plan.sessionID`，而 `requireOwner` 用映射后的 **Octo id** 比较 → 模型侧 `octo_plan_resume` / `octo_plan_cancel` 实际恒不匹配。
- 结论（M1 实现方向）：
  1. **凭据拆分**：每个 bridge 使用独立 token；**task bridge 凭据不再经 env 下发**。
  2. **plan 工具改为宿主侧工具，经 tool bridge 暴露**（本轮选定方案，等价于「宿主代理调用」）：把 `octo_plan_*` 从 `packages/octo-task-bridge` 的直连 HTTP 插件，改为注册在宿主 `ToolRegistry` 的宿主工具，经 `startToolBridge` 的 `/runtime/tool/list` + `/runtime/tool/execute` 暴露给 DSH。收益：
     - 工具执行上下文由宿主构造（`tool-bridge.ts:154-171` 已有 `ctx.sessionID = mapping.octoSessionID`），**天然拿到产品会话 ID**，B06 的口径混存对新计划自然消失；
     - 复用 tool bridge 既有闸门：未知 session fail-closed、agent 可见性、`Permission.ask` 审批、plugin before/after 钩子 → 与 B14「agent + session 规则统一应用于 native/bridge/MCP 工具」一致；
     - 模型侧进程不再持有 task bridge 坐标（`OCTO_TASK_BRIDGE_URL` / `_TOKEN` 从 DSH env 移除），task bridge 退化为**产品 API / 宿主恢复专用**通道。
  3. **统一授权模型**：所有 task 操作必须校验 plan 归属（owner 或显式 DelegationGrant）、workspace 一致、attempt / fence 一致；未知映射一律 fail-closed。tool bridge 侧与 task bridge 侧（产品 API）使用同一套判定。
  4. **移除模型侧 force**：`octo_plan_claim` / `octo_plan_ready` 的工具 schema 与 bridge 路由（含 GET 查询串）都不再接受 `force`；`resumeBlocked` 步骤只能由产品端 `forceStep` 解除，授权与 attempt / 目标副作用 / 有效期绑定并**原子单次消费**。
  5. **完成态可信**：sideEffect / 高风险步骤必须引用宿主记录的 `evidenceId`（沿用 D-099/D-113）；模型自报的 `verification` 只能作为说明；manual / external 签收必须是可信产品身份（B15），不得使用客户端自由文本。Hono 与 Effect 两个后端同改。
  6. **残余风险（明确声明）**：DSH 单进程承载多会话，同一 runtime 进程内的会话互相冒充**无法用密码学手段完全阻止**（tool bridge 同样信任调用方传入的 DSH session id）。上述措施的目标是把越权范围压缩到「同一 runtime 内、且目标 plan 确实属于被冒充会话」，并通过宿主侧证据绑定使伪造的完成态无效；跨 workspace、跨 plan、未知 session 一律拒绝。
- 验收：任务书 M1 验收项 + `packages/opencode/test/runtime/repro-authz.test.ts` / `repro-session.test.ts`（B06）复现用例全部翻转；`test/runtime` 与 opt-in 套件保持全绿。
- 状态：**已实现**（2026-12-16，M1）。落地情况：
  - `packages/opencode/src/runtime/plan-tools.ts`（新增）：10 个 `octo_plan_*` 宿主工具，经 `ToolRegistry` 注册并由 tool bridge 的 `allow` 暴露（`service.ts` 传 `PLAN_TOOL_IDS`）。
  - `service.ts`：五个 bridge 各自独立 token；**`OCTO_TASK_BRIDGE_URL` / `_TOKEN` 不再注入 DSH env**；profile 不再挂载 `dsh-task-bridge` 插件。
  - `task-bridge.ts`：全部路由（含 GET）要求可解析的调用方会话，并按 `authorizePlanAccess` 判定；`list` 只返回调用方可见的计划；`force` 从 ready/claim 移除（含 GET 查询串）。
  - `task-plan.ts`：新增 `planOwner` / `authorizePlanAccess`（owner / 父链委派 / workspace / fail-closed），`list({sessionID})`、`planBelongsToDirectory`、`planDshSessionID` 统一按映射解析（**无需数据重写**，历史 DSH id 与新产品 id 都能解析；无法映射的 id 不猜目录，直接拒绝）。
  - `session-map`：新增 `parent_dsh_session_id` 列与迁移 `20261216135839_runtime_session_map_parent`，`ensureMapping` 持续刷新父链；新增 `resolve()` 与 `ancestry()`。
  - `forceStep` 改为签发**一次性、限时**授权（`forceGrant`，默认 15 分钟），下一次成功 claim 原子消费；过期返回 `confirmation-expired`。
  - `complete`：模型侧路径（`requireEvidence`）对**所有需要验收的步骤**强制宿主记录的 evidence，不再只限 sideEffect；模型自述只能作为说明。
  - 签收身份：`approveStep` 的 approver 由宿主 `localOperatorIdentity()`（`src/runtime/operator.ts`）提供，Hono 与 Effect 两个后端都忽略客户端字段。
  - **移除**：`octo-runtime` 插件的 `/tasks/*` 控制面转发与 `control.ts` 的 `plan*` 客户端方法（该往返必须在 DSH 进程内持有宿主凭据，正是 B17 要消除的）；集成测试改为验证「宿主工具已注册 + 宿主驱动计划全生命周期 + 授权判定」。
  - B14：`approval.ts`（session ruleset 合并、未知 agent fail-closed、别名双向映射 + deny 优先、无人值守也查 deny）、`tool-bridge.ts`（session ruleset 合并 + 执行前 deny 判定）、`extract_document`（realpath 边界 + `external_directory` 授权）、`instance-context.ts`（新增 `containsPathResolved`）。
  - B18：`mcp-bridge.ts` 改为宿主代理（HTTP 代理 + stdio relay），list 响应不含任何凭据/上游地址/header/env；`decideMcpGrant` 决定下发与 withheld。

---

> **M13 适用性（D-121）**：D-114 的“DSH 会话没有原生 `/goal`、命令路由展开模板”只适用于 **legacy 引擎**会话。M13 起新根会话走 DSH `ctx.commands.execute` 的原生 `/goal`，不展开模板；旧会话保留 D-114 路径。

### D-115 第十一轮 M6：与 origin/dev 的三方集成（本地集成分支）

- 背景：`exp/harness-base-switch` 与 `origin/dev`（`e0b2600b4`）分叉 132 个提交；试合并 23 个冲突文件 / 57 个冲突块（`TRIAL_MERGE_CONFLICTS.md`）。
- 结论：在**本地集成分支 `exp/harness-integration`** 上完成合并（提交 `e1b9dbfeb`，双父：`442c8650c` + `e0b2600b4`）。未推送、未合入 dev；`exp/harness-base-switch` 本身未被改动。
- 五个取舍点的裁决：
  - **A 定时任务模型必选**：采用 dev（无模型拦截 + 预填最近可见模型）；DSH runtime 路径仍可在模型缺省时运行。
  - **B perf 遥测**：保持 HEAD 的生产默认关闭（`perf-log.ts` / `long-task.ts` 取 HEAD）；dev 的 `@/util/perf` 随 traceId 前导干净合入并被使用（原先担心它不存在，实际已随合并进入）。
  - **C 递归文件索引上限**：采用 dev 的可配置 `artifact.recursive_limit`（默认 5000），保留 HEAD 的 `truncated` 与竞态修复，两个后端同源。
  - **D schedule 历史常驻拉取**：采用 dev（`runningTaskIds` 置灰「立即运行」依赖它）。
  - **E fork title**：DSH fork 成功后用 `renameRuntimeSession` 补标题（Hono 与 Effect 两侧一致）。
- 关键能力合并：`httpapi/handlers/session.ts`（dev traceId + HEAD runtime 投影与非法行隔离，三个出口都过 `inspectMessages`）；CORS 两文件取并集且一致（已核实 middleware 覆盖 handler 自设的 expose 头）；`schedule/worker.ts`（保留 DSH runtime 主路径，legacy 路径建会话前解析默认模型）；`instance/schedule.ts` 保留 `model: null` 清除语义并同步 SDK 类型。
- 附带修复：dev 的 model-status 采集点在 in-tree `session/llm.ts`，DSH 流量会静默漏采 → 在 `runtime/model-bridge.ts` 补齐 begin/sent/firstToken/end/attemptFailed 生命周期，并按 DSH 会话父链区分 primary/subagent。
- 验证：`packages/opencode` 与 `packages/app` 的 `bun typecheck` 通过；`test/runtime`（真实 DSH + tool-bridge/model-matrix opt-in）**300 pass / 0 fail**（51 文件）；SDK 用 `./packages/sdk/js/script/build.ts` 重新生成。
- 残余：跨域分页头的浏览器可读性未做真机验证；DSH fork 的 title 走「fork 后 rename」，未做运行时验证；全量套件回归与桌面打包、真实模型矩阵、性能包线仍属 M6 未完成项。

### D-116 第十二轮 M7：生产可靠性加固（长程任务四条链路）

- 背景：2026-12-17 评审报告（HEAD `5a03639b9`）提出 4 个 P1；独立代码核验（HEAD `1e57504f6`）确认全部成立，
  并补出 3 项报告未覆盖的问题（后台续跑无异常处理 + `begin` 竞态、取消不阻止在飞 submit、Dispatch 无重试上限）。
  任务书见 `M7_RELIABILITY_TASKBOOK.md`。
- 结论：四项正确性修复全部落地，不改动任何已决策事项（不合入/不推送、不优化 R-92/R-93、不重跑 8h soak、不做签名公证）。
  1. **授权过期**：过期不再锁定步骤——`claim` 在同一事务内把步骤恢复为 `awaiting_confirmation`，
     `ready()` 不再把过期 grant 的步骤暴露给模型，`forceStep` 可重新签发，且 grant 绑定到**下一次 attempt 的 fence**。
  2. **执行者身份**：新增 `RuntimeInstances.forSession`；claim 按 explicit → session → directory 解析并记录
     `executorSource`；`continueRecoveredPlan` 按 session owner 选 runtime（无绑定时**仅**在唯一 live runtime 时兜底，
     否则记 failed + backoff，绝不向别的 runtime 提交）；`recoverInterruptedPlans({instanceID})` 只恢复本实例的 attempt；
     本进程停止的实例不再回退到 pid 判活。
  3. **Dispatch 状态机**：`submitted` 拆成 `pending/dispatching/accepted`（+ `settled/failed/cancelled/unknown`）；
     **提交前不再写「已提交」**；`dispatching` 带租约与 owner（fencing，迟到回执不得覆盖新状态）；`begin` 改为
     `immediate` 事务 + `onConflictDoNothing`；「提交成功但回执丢失」复用既有 `SubmitReceiptStore` 幂等预留与对账
     （`idempotency/pending` → `unknown`，不盲目重发）；未交付 DSH 的路径显式释放 busy；`DISPATCH_MAX_ATTEMPTS = 5`。
  4. **副作用失败**：`fail()` 对 `sideEffect` 步骤默认 `queued + resumeBlocked`，只有宿主显式
     `effectOutcome: "not-started"` 才允许自动重试；模型侧工具与桥接路径**不传**该参数。
- 理由：这四条链路的失败模式都是**重复执行外部副作用**或**任务永久停滞**，属于正确性而非性能；
  修复都复用既有机制（grant、attempt fence、submit receipt 幂等预留），不引入新的存储或协议。
- 影响：新增迁移 `20261217093000_runtime_dispatch_lease`（`owner` / `lease_expires_at`，旧行兼容）；
  `Dispatch.submitted()` 移除；`repro-evidence.test.ts` B05-2 改为授权后领取（原验证目标不变）；
  `PlanStep` / `AgentTaskStep` 新增 `executorSource` / `confirmationExpired` / `confirmationExpiresAt` / `effectOutcome`（增量字段）。
- 复审条件：真实 DSH 环境（`OCTO_DSH_BIN`）下补跑双 Runtime 崩溃恢复与进程级 Dispatch 故障注入；
  若将来改变「不合入」决定，需按 `MERGE_RECOMMENDATION.md` 的门禁重新全量验证。
- 证据：`test/runtime/m7-reliability.test.ts`（19 例）、`task-plan-card.test.tsx`（2 例）、
  `test/runtime` 259 pass / 134 skip / 0 fail（55 文件）、`bun typecheck`（opencode + app）、
  `TEST_MATRIX.md` §27、`RISK_REGISTER.md` R-95…R-100 + R-127（原误编为 R-94，2026-12-18 去重；R-94 为 M6 长历史内存）。

### D-121 M13：原生 Goal/Teams/Jobs 与旧 TaskPlan 的双路径边界

- 背景：M13 要求同一根会话及其协作子树只有一条任务执行路径；新路径由 DSH 管理 Goal、自动续轮、Agent 通信和共享任务板，Octo 负责交互、授权、观测和交付件。
- 结论：
  - **引擎绑定**：`runtime_session_map.engine` 在第一次写入前绑定 `native` 或 `legacy`。迁移把升级前的全部映射回填为 `legacy`；新根默认 `native`，独立 fork 是新根（不继承父 Board 写权限），子会话继承根。`OPENCODE_RUNTIME_NATIVE_AGENT=0` 是统一回退开关，只影响新根，不切换已绑定任务。
  - **原生路径**：`/goal` 走 DSH `ctx.commands.execute`，由 `command-goal` 写入 `command/run`/`command/done`，不展开成模型提示词；产品经 SDK `session/query` 进入该入口，执行前 `ensureLive`（新会话由 SDK 懒创建，重启后的冷会话先 resume），执行后 flush 命令事件。Goal/Team/Subagent/Jobs 共用 DSH 状态。native 会话通过 `tools.restrict` 隐藏 `octo_plan_*`，旧计划恢复扫描不接管无 TaskPlan 的原生会话。
  - **旧路径**：M12.2 的 TaskPlan、Board 适配器、补偿 outbox、签收和恢复扫描全部保留；legacy 会话通过 `tools.restrict` 隐藏 `team_task_*` 与 Goal 工具，产品 native 写路由返回 `409 engine/legacy`。旧计划不自动转换为 Goal，不默认提供逐步骤签收。
  - **Team 工具**：M12-2-1 的“全局禁用 tool-agent-team”被本决策取代：DSH Team 模式按根会话保存、默认关闭，原生工具由 DSH 按模式动态收回；旧路径的隔离由引擎掩码保证，而不是全局关闭。
  - **交付件/Jobs**：产品面板只读展示共享任务板，按根会话聚合子会话产物；Jobs 输出按需读取、限长并脱敏；停止操作由 DSH job registry 校验会话归属和当前状态。
- 影响：新增 `runtime_session_map.engine` 迁移；`octo-runtime` 新增 `/session/command`、`/session/tools`、`/session/subagent/interrupt` 与引擎掩码；Hono/HttpApi 两个 runtime 栈新增 native 写路由；`PRODUCT_EXPOSED_CAPABILITIES` 增加 `agentTeams`、`jobs`。
- 验证：真实 DSH 0.3.0-rc.2 下 native/legacy 工具掩码、`/goal` 查询不产生模型请求、命令历史、自动续轮与轮次上限、长请求在途暂停、暂停中编辑/resume、模型完成目标与重启后 `activation=disarmed`、两个真实子 Agent 通过 `team_task_*` 认领并完成共享任务、回退开关不影响已绑定会话均已跑；旧计划/读写桥/profile 回归通过。全量结果见 `m13/README.md`。A01–A32 全矩阵中其余项、性能 UI P95、完整回退演练仍属未完成项；A32 端到端（含暂停/重启/编辑/恢复）已通过。
- 残余：模型请求底层 abort 传播未确认；桌面 `.app` 已用 DSH 0.3.0-rc.2 + Node 24.23.0 重建并通过 packaged runtime/Electron smoke，DMG 生成受当前宿主 `hdiutil` 限制；分享能力按宿主限制禁用。

### D-122 M16：DSH 零改动边界宪章（用户裁决；D1 显式化）

- 背景：用户 2026-12-28 裁决「不改 DSH 任何代码，只修改隔离层」。审计基线 `0a5bd3334` 确认现状合规：octo-* 与 host 侧对 `@deepseek-ai/*` 静态 import 均为 0（仅 JSDoc 引用 cordis Context）；「cordis patch」为 DSH 官方 profile 配置机制（patch 的是插件配置，非源码）；DSH 安装为 pristine npm 包。
- 结论：
  - **边界**：隔离层接触 DSH 仅四个公开面——stdio JSON-RPC（①）、profile 组合（②）、cordis 插件注入（③）、自有回环控制面（④）。契约：`CONTRACTS/boundary-charter.md`。
  - **禁止清单**：改 DSH 安装目录任何文件；fork/源码级 patch；隔离层对 `@deepseek-ai/*` 的 import（JSDoc 类型仅 cordis `Context`，octo-* package.json 不得声明 `@deepseek-ai/*` 依赖）；绕 API 直写其 storages；依赖内部文件布局（profile `!!js` 解析白名单，当前仅 `@deepseek-ai/dsh-agent-preset`）。
  - **D1 显式化**：模型/工具/MCP 经回环桥由 Octo 资源层执行（`model-bridge`/`tool-bridge`/`mcp-bridge`），DSH 只拥有循环语义；不迁移（防腐层模式）。
  - **能力分界**：七项核心能力 + 跨切面（权限审批/队列/会话权限）见 `CONTRACTS/capability-ownership.md`；Plan Mode 批准原语为唯一真缺口（M16-T1），revision 由隔离层自维护，不要求 DSH 配合。
- 影响：新增守护测试三件套 `test/runtime/boundary-{imports,yaml-js,manifest}.test.ts` 与 `dsh-manifest.json`（0.3.0-rc.2，837 文件，聚合 `72572de5…`）；DSH 升级流程固化为「换包 → `OCTO_BOUNDARY_MANIFEST_UPDATE=1` 重签 → 跑版本矩阵」；五个桥模块与 `octo-runtime` 头部加契约指针。
- 验证：boundary-imports 5 pass / boundary-yaml-js 3 pass / boundary-manifest 签名与验证各 2 pass（无 `OCTO_DSH_BIN` 时整组 skip，3 skip）；opencode typecheck exit 0。
- 残余：T4 升级演练批（npm `0.4.0-rc.1` 矩阵）未执行；守护测试的 CI 挂载待做。

### D-123 M16：注入服务清单基线（公开面③）

- 背景：边界耦合风险集中在 `octo-runtime` 消费的 cordis 注入服务形状，需要显式基线供版本矩阵锁定。
- 结论：基线为 `sessionController`、`sessions`、`sessionPersistence`、`agents`、`agentTeams`、`goals`、`jobs`、`subagents`、`pluginManager`、`pluginMarket`；新增服务消费 = 契约变更（charter 递增版本 + 本文件登记）。
- 影响：DSH 升级矩阵须覆盖上述服务形状；M16-T1/T3 新原语只允许从该清单与公开面①②④组合。
- 验证：与 D-122 同批守护测试。
- 残余：服务形状的显式 schema 契约测试未写，列入 T4 版本矩阵范围。

### D-124 M16：legacy 引擎冻结（fix-only，用户裁决约束下执行）

- 背景：任务书 V1.1 T2。native 已是新会话默认（D-121），双引擎并行维护成本高；`task-plan.ts`（2055 行，split 口径）需封顶。边界约束（D-122）不涉及本决策——legacy 全在隔离层内。
- 结论：
  - **冻结**：legacy 路径只修不增；新能力一律只做 native 侧；
  - **回滚路径保留**：`OPENCODE_RUNTIME_NATIVE_AGENT=0`（语义回归在 `m13-engine.test.ts`）；**删除条件** = 生产库 `script/legacy-inventory.ts` 报告 `activeLegacySessions = 0` 且 DSH 发布正式版；
  - **互斥表单一权威**：`LEGACY_DENY`/`NATIVE_DENY` 仅在 `octo-runtime/index.js` 定义，host 侧零副本（`m16-t2-legacy-freeze.test.ts` 断言）；
  - **行数封顶**：`task-plan.ts` ≤ 2055 行，由 `m16-t2-legacy-freeze.test.ts` 回归断言；超限须在 DECISIONS 显式豁免并说明为何不能落在 native 侧。
- 影响：新增 `packages/opencode/script/legacy-inventory.ts`（存量统计：映射按 engine 分桶 + 按 `hasActiveLegacyPlan` 逐 owner 扫描，含无映射的 pre-M13 计划属主）与 `test/runtime/m16-t2-legacy-freeze.test.ts` 四条守卫。
- 验证：m16-t2-legacy-freeze 4 pass / 0 fail；本机口径 inventory（`~/.local/share/opencode/opencode-local.db`）：4 映射全 native、0 活跃 legacy；boundary 三件套 10 pass；opencode typecheck exit 0。
- 残余：**生产机器的权威存量未采集**（须在生产库跑 inventory 后方可评估删除）；T4 升级演练后复核冻结条件。

### D-125 M17：打开 profile 的 HMR，插件变更即时生效（公开面②）

- 背景：`dsh-sdk-app` 组合包把 base 的 `hmr` 行设为 `disabled: true`；Octo 的 profile 以 sdk 为模板，于是每次安装、开关、卸载插件都只被保存（`restart-required` / `no-hmr`），要重启运行时才生效。DSH 网页版启用 HMR，装完即可用。
- 结论：生成的 profile patch 追加覆盖行 `- id: hmr / disabled: false / config: root: []`（与 base 相同的“只监听配置、不监听源码模块”），并把 `hmr` 加入 `requiredIds`，既有 profile 下次 `ensureProfile` 自动补齐。两个基线版本（0.2.2-rc.5、0.3.0-rc.2）的 sdk-app 以同一行关闭 HMR，覆盖行对两者都适用。
- 影响：`packages/opencode/src/runtime/profile.ts`、`profile.test.ts`；新增真实 DSH 测试 `plugin-manager.integration.test.ts`。
- 验证：真实 DSH 0.3.0-rc.2 下安装、关闭、打开、卸载均返回 `application: applied`（此前为 `restart-required`），每步之后 host 的回环控制面与 SDK JSON-RPC（一轮完整对话）均正常，插件市场与其他已装插件保持挂载；DSH 安装 manifest 校验通过；产品 profile（`m15-t1-profile-market.integration.test.ts`）在放开限时后通过。
- 残余：`0.2.2-rc.5` 未实跑；`m15-t1-profile-market.integration.test.ts` 在本机默认 5 秒限时下超时（改动前即如此），未调整其限时。

### D-126 M17：插件配置编辑走 DSH 自带的两个编辑器（公开面③，契约 v1.1）

- 背景：插件页此前只能安装、开关、更新、卸载；插件自身的配置项无法在 Octo 界面修改。DSH 的网页插件页没有通用表单——配置界面由各插件用 React 自行注册——Octo 不加载 DSH 网页，这条路不可用。
- 结论：
  - **两个 DSH 自带服务**：`ctx.settings`（`dsh-settings`）按条目 id 描述插件声明为即时生效（volatile）的字段，并带 schema、修订号和脱敏；写入走 `update(ns, patch, expectedRevision)`，过期写入以 `SETTINGS_CONFLICT` 拒绝。`ctx.configEditor`（`dsh-config-editor`）读写可寻址行的完整原始配置，写入走 `editRow(entry, change)`，插件拒绝的配置写入失败并回滚。
  - **隔离层新增四个回环路由**（`octo-runtime`，公开面④）：`GET /plugins/config/forms`、`POST /plugins/config/form`、`GET /plugins/config/raw?entryId=`、`POST /plugins/config/raw`；host `ControlPlane.plugin(...)` 增加同名四个操作，HTTP 面 `/experimental/runtime/plugins` 同步放行。
  - **界面**：按 DSH 给出的 schema 自动生成表单（字符串/数字/开关/枚举/列表/JSON），只发送被修改的字段，因此 DSH 从不返回的密钥不会被覆盖；另提供完整配置的 JSON 编辑。Octo 必需扩展保持只读（与开关一致）。
  - **契约变更**：公开面③冻结清单增加 `configEditor`、`settings`（宪章 v1.1，`boundary-services.test.ts` 同步冻结）。
- 影响：`packages/octo-runtime/index.js`、`packages/opencode/src/runtime/control.ts`、`packages/opencode/src/server/routes/instance/httpapi/groups/runtime.ts`、`packages/app/octoapp/components/plugin-config-panel.tsx`、`utils/plugin-config-schema.ts`、插件设置页接线与中英文案。
- 验证：真实 DSH 0.3.0-rc.2 下（`plugin-manager.integration.test.ts`）读取表单、修改即时字段即时生效、越界值被拒（400）、过期修订号被拒（409）、完整配置读写与回滚、不可寻址行返回 404，每步之后 host 两条通道（回环控制面、SDK JSON-RPC 一轮对话）均正常；`boundary-services` 冻结集一致；app/opencode typecheck 通过；表单 schema 单测 6 项、面板组件测试 4 项、插件设置页既有 7 项通过。
- 残余：完整配置仅支持 JSON 编辑（DSH 原生为各插件自绘表单）；`0.2.2-rc.5` 未实跑；真实界面端到端（点击、保存、重启后回读）未在打包版执行。

### D-127 M17：安装体验与「发现」页对齐 DSH 原生（公开面②④，无新增注入服务）

- 背景：安装只有"检查来源 → 确认"两步，安装源要手填；失败只显示错误码；pnpm 拦下依赖安装脚本时没有出路。「发现」页只按相关度取第一页 50 条，没有分类、标签、排序，详情文档以纯文本截断显示，版本列表只显示前 8 个。
- 结论：
  - **安装源**：新增回环路由 `GET /plugins/registries`（DSH `pluginManager.registries()`：pnpm 自身源、备选源）与 `GET /plugins/registries/probe`（隔离层自行并发探测 npm 官方源与 npmmirror 的 `-/ping`，1.5 秒时限，首个 2xx 胜出，结果含"都不通"缓存 5 分钟，与 DSH 网页安装框一致）。界面默认"自动选择"，可选 pnpm 自身源、镜像或自定义地址，选择记在 `localStorage`（`octo.plugins.registry`）；对话预填带 registry 时落到"自定义"。预检身份改用同一个已选源（此前预检与确认对 registry 的取值不一致会让确认被作废）。
  - **失败处置**：按 DSH 的 `packageResult.kind`、`error.code`、`failedAt`、`pendingBuilds` 归类为一句话原因，并只给出有用的操作：重试；`failedAt: registry` 时"更换安装源"，且 spec 为注册表包名且非 `not-found` 时"改用国内镜像"（镜像不替代 Git 主机或本地路径）；`pendingBuilds` 非空时"允许这些脚本并重试"（携带 `approvedBuilds`）。操作在失败运行结算并刷新列表前保持禁用。
  - **发现页**：查询带上 `category`、`labels`、`sort`（相关度/索引顺序/发布时间升降/索引声明的排序键）、`offset` 与上一页的 `fetchedAt`，输入停止 250 毫秒后自动搜索；卡片显示发布日期与标签（点标签即筛选）；"显示更多"续接同一份索引文档。
  - **详情页**：详细说明文档用应用既有 Markdown 组件渲染；版本按发布时间倒序全部列出，标注推荐、预发布、已安装、兼容/已豁免/不兼容与发布日期，兼容版本可单独安装。
  - **已安装包的版本列表**：标注 dist-tag、预发布、已弃用（含弃用说明）与发布日期；已弃用版本不提供更新。
  - 顺带修复：再次点击当前已选索引会清空结果而不重新搜索（索引列表加载后会自动选中第一项并搜索）。
- 影响：`packages/octo-runtime/index.js`（两条路由）、`control.ts` 与 HTTP 面操作列表（`registries`、`registries-probe`）、`settings-plugins.tsx`、新增 `utils/plugin-install-failure.ts`（纯函数）及中英文案。
- 验证：真实 DSH 0.3.0-rc.2 下 `registries` 返回 pnpm 源与 npmmirror 备选、探测路由两个源均探测且结果为其中之一或 `null`；以本地索引服务验证分类、标签、分类加标签、发布时间排序、声明排序键排序、文本搜索与两页续接（`fetchedAt`）均与预期一致。组件测试 5 项新增（安装源选择、构建脚本放行重试、国内镜像、发现页筛选分页排序、详情文档与版本标注）加既有 7 项通过；纯函数单测 5 项；app/opencode typecheck 通过。
- 残余：真实 npm/npmmirror 网络下的探测与安装未在打包版执行；"改用国内镜像"只对注册表包名生效；`0.2.2-rc.5` 未实跑。

### D-128 M17：插件设置面板加载时整页闪白（界面缺陷修复）

- 现象：在设置里切到"插件"面板、切换"已安装/发现"或打开插件的配置面板时，设置对话框背后的会话页面短暂白屏（显示启动 Splash）后重新出现。
- 原因：应用根部的 `<Suspense>`（`octo.tsx`）的回退画面是全窗口 Splash。Solid 的资源（`createResource`）在渲染期间创建时会向**最近的** Suspense 边界登记，即使界面只读取它的 `.latest`/`.loading` 而不读取取值函数；插件面板没有自己的边界，于是它每次首次加载列表、搜索结果、安装源或配置，都让根部边界重新进入回退。仓库里 `pages/_shell/sidebar.tsx`、`agent-task-center/agent-instances-entry.tsx` 记录过同一类问题（针对重新读取），处理方式是把资源值镜像进普通信号。
- 结论：插件设置面板和插件配置面板各自包一层本地 `<Suspense>`（回退为面板内的"加载中"文字），加载状态只出现在面板内部；同时把界面里所有资源取值改为 `.latest`，使之后的重新读取（安装、开关后的刷新）不再触发任何边界。保留"加载中"文案替代原有的"尚未安装插件"空状态，避免首屏误报。
- 验证：新增组件测试 `never re-suspends the boundary above it while its own data loads`——把面板包在一个可观测回退的 `<Suspense>` 下，模拟每次响应延迟 30 毫秒，依次执行挂载、切到"发现"、展开插件行并打开配置面板、打开手动安装卡，断言上层回退从未出现；去掉本地边界后该测试失败（出现 4 次回退），恢复后通过。插件相关界面与单测 28 项通过，app typecheck 通过。
- 残余：未在打包版真实界面中目视确认。

### D-129 M17：插件能力在真实界面中的端到端验证（浏览器自动化）

- 做法：以隔离的临时数据目录（XDG 目录、`OPENCODE_DB`、`OPENCODE_RUNTIME_DSH_HOME` 均指向 `.tmp/plugin-e2e/isolated`，不触碰用户真实数据）启动真实后端（`OPENCODE_RUNTIME=dsh`，DSH 0.3.0-rc.2，profile `octo-e2e-*`）与前端开发服务器，用仓库自带的 Playwright 驱动本机 Chrome 操作真实界面。全局配置里放入一个指向本地假模型服务的测试提供商；假模型固定先调用插件的工具、再把工具结果原样回复。测试插件 `octo-e2e-plugin` 提供模型工具 `octo_hello` 与一个即时生效的配置项 `greeting`。
- 结果（全部在真实界面中操作）：
  - 打开“设置 → 插件”即启动运行时并列出内置插件；通过“添加插件 → 检查来源 → 确认安装”从本地目录安装测试插件，安装源自动选到国内镜像，安装后立即出现在列表并“已启用”；
  - 配置面板显示即时配置项，把 `greeting` 从 `hello` 改为“你好”并保存，重新打开后值保持；
  - 新建对话发送“请通过插件向我问好”：假模型收到的可用工具列表包含 `octo_hello`，DSH 执行了该工具，最终回复为 `PLUGIN_TOOL_RESULT 你好, OctoAgent! (from octo-e2e-plugin)`，即模型调用插件工具成功且使用了界面保存的配置；
  - 通过开关关闭插件后，新一轮对话报 `unknown tool "octo_hello"`；重新打开后工具恢复（无需重启运行时）；
  - 通过“移除”卸载后，插件行与配置表单均消失；
  - 打开插件页、切换“已安装/发现”、来回切换设置标签页期间，应用级启动画面出现 0 次（D-128 的修复在真实界面中成立）。
- 由本次验证发现并修复的两个界面缺陷：
  - 配置面板按插件行的 Loader 编号（`include:<row>`）查找表单，而 DSH 的表单以 profile patch 编号（`<row>`）为键，导致真实环境中表单不显示；现以 `patchId` 查找表单、以 `entryId` 寻址完整配置；
  - DSH `settings.describe()` 返回的 schema 已只含即时字段并去掉了 `volatile` 标记，而解析器要求该标记，导致表单为空；现按“带标记则取带标记者，否则全部为即时字段”解析，并以真实返回格式补了单测。
- 测试插件本身的两处用法修正（非工程问题）：DSH 工具定义必须提供 `output.render`；即时配置项须以 `.get()` 读取当前值。
- 观察：通过 DSH 插件管理器卸载后，profile 的 `cordis.patch.yml` 里会残留一条只含 `id`/`name` 的覆盖项（该行已不存在，无实际作用），属 DSH 自身行为。
- 残余：假模型只验证了“调用插件工具”这一种路径，未覆盖真实模型；“发现”页仅确认可打开，未用真实插件索引安装；未在打包版（Electron）中执行。

## 待决策

| 编号 | 决策 | 依赖 | 期限 |
|---|---|---|---|
| D-012 | 是否停止跟进 OpenCode 上游（当前无 upstream remote，fork 基线 `6ff833a22` ≈ v1.14.41，上游已到 v1.18.31） | 阶段 4 后 | 阶段 4 |
| D-014 | 审批持久规则与跨重启恢复方案 | S1、S6 | 阶段 6 |
| D-015 | MCP OAuth 实现路径 | S1 | 阶段 6 |
| D-016 | 跨进程 Task Registry 与 DSH goal / team / jobs 的边界 | 阶段 7 | 阶段 7 |

---

## 已推翻

（无）
