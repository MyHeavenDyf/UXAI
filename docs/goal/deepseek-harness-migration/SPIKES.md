# 阶段 1 Spike 任务卡（S1–S6）

**所属阶段：** 阶段 1（可行性验证与集成形态决策）
**前置：** 阶段 0 完成（DSH 版本已锁定、现状盘点与基线已建立）
**产出：** 每张卡的结论 + 证据，写入 `INTEGRATION_ADR.md`、`DECISIONS.md`、`RISK_REGISTER.md`、`CAPABILITY_MAP.md`
**门禁：** S1–S6 全部完成且附录 C「No-Go 与降级判据」逐条评估通过，方可进入阶段 2

---

## 0. 通用规则

1. **不动用户数据**：所有 spike 使用独立 `dshHome`、独立测试工作区、独立数据库文件；禁止读写真实用户会话与附件。
2. **不污染仓库**：DSH 源码克隆、pnpm 安装、spike 代码放在仓库外的临时目录（建议 `~/dsh-spikes/<S-id>/`）；仓库内只提交结论文档与必要脚本。
3. **环境失败 ≠ 通过**：沙箱 DNS、权限、临时目录等问题导致的失败必须如实记录并重试，不得记为通过（沿用 `docs/goal/附件资产改造进度.md` 的做法）。
4. **结论必须有证据**：每条结论附命令、日志摘录、包版本、DSH commit / npm 版本、复现步骤。
5. **版本锁定**：所有 spike 使用阶段 0 锁定的同一 DSH 版本；升级版本必须重跑受影响的 spike。
6. **依赖顺序**：S1 最先；S6 依赖 S1 结论；S2–S5 可并行。
7. **失败即记录**：任何 spike 判定为 Fail 或降级，必须同时写入风险登记与后续动作，不得只写结论。

### 结论记录模板（每张卡一份，追加到本文档末尾）

```markdown
### S<n> 结论（YYYY-MM-DD）

- DSH 版本 / commit：
- 执行人：
- 结论：Pass / 降级 / Fail
- 关键证据：（命令 + 日志摘录 + 文件路径）
- 未解决项：
- 后续动作：（负责人 + 期限）
- 对 No-Go 判据的影响：
```

---

## S1 集成形态（最高优先级）

**工期建议：** 3–5 天　**负责人角色：** 底座集成负责人
**要回答的问题：** DSH 能否以可接受的成本嵌入 OctoAgent，并提供任务书要求的六项关键能力？

### 关键能力清单（必须逐项给出 可用 / 降级 / 不可用）

| 编号 | 能力 | 任务书出处 |
|---|---|---|
| C1 | 会话级取消 / 中断 | 5.3、6.3、8.2、6.1 工具取消、7.3 任务取消 |
| C2 | 会话 list / fork / 删除 | 5.3 |
| C3 | 会话内切换模型、子 Agent 选模型 | 6.7、6.11 |
| C4 | 审批持久规则 + 跨重启恢复 | 6.4 |
| C5 | 事件游标与重放（断线补齐） | 5.3、6.3 |
| C6 | 动态工具注册 / 配置变更免重启 | 6.1、6.9 |
| C7 | MCP OAuth | 6.9 |
| C8 | 标题生成 | 6.11 |

### 准备

```sh
mkdir -p ~/dsh-spikes/S1 && cd ~/dsh-spikes/S1
node -v                     # 记录版本；DSH npm 要求 >= 24.9.0（engines.node）
corepack pnpm@11.28.5 -v    # DSH 固定 pnpm 11.28.5；npm install 会 ERESOLVE（R-22）
npm view @deepseek-ai/dsh version
npm view @deepseek-ai/dsh-sdk-client version          # 注意 latest 陷阱（D-019）
npm view @deepseek-ai/dsh-sdk-protocol version        # 同上
git clone --depth 1 --branch dsh-v0.2.2-rc.5 https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness && git rev-parse HEAD             # 期望 9c2670d3bce5275e0d1610272958121af87787bb
corepack pnpm@11.28.5 install --ignore-scripts        # 本机 pnpm 11.17.0 不满足要求
```

> 阶段 0 已完成的源码级核验（D-021）使以下检查项**由「验证是否存在」改为「实跑确认行为」**：
> `sdk-preset` profile 不存在；`startupWaitMs` 不存在（只有 `initializeTimeoutMs`，默认 10 000）；`session/resume` 无 `permissionMode`；`HarnessClientOptions` 无 `timeZone`；DSH MCP 无 OAuth 流程；持久化只有 JSONL 一个生产 provider。spike 中若再出现「已确认不存在」的项，直接记录为「与 D-021 一致」。

### 方案 A：`sdk` stdio（基线，必做）

```sh
mkdir -p ~/dsh-spikes/S1/a && cd ~/dsh-spikes/S1/a
npm init -y
corepack pnpm@11.28.5 add @deepseek-ai/dsh@0.2.2-rc.5 @deepseek-ai/dsh-sdk-client@0.2.2-rc.5 @deepseek-ai/dsh-sdk-protocol@0.2.2-rc.5
```

> 版本必须**显式固定**（D-019）：`@deepseek-ai/dsh-sdk-client` / `-protocol` 的 `latest` 仍是 `0.0.1-rc.1`（3 个方法、无 `profile`/`dshHome`/`patches`/`dshBin`）。

最小验证脚本（按 `@deepseek-ai/dsh-sdk-client` README）：

```ts
import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client"

await using harness = new DeepSeekHarness({
  profile: "sdk",
  dshHome: "/absolute/path/to/isolated-dsh-home",
  patches: ["./automation.cordis.yml"],
  provider: "deepseek-official",
  model: "deepseek-v4-flash",
})
const result = await harness.run("say hi")
console.log(result.sessionId, result.finalResponse, result.finishReason)
```

逐项验证：

- **C1**：调用 `harness.run()` 后尝试取消；**预期**协议无 cancel 方法（源码 `packages/sdk/server/src/server.ts:501-541` 只有 8 个方法，`default` 分支报错），只能 `close()` 杀进程；记录 `session.status` 与进程退出行为；验证杀进程后同进程其他会话是否一并终止。**对照**：session-controller 层有 `cancel`（见方案 B），本项必须实测两种形态的差异。
- **C2**：确认协议无 list / fork / delete；验证能否通过直接读持久化存储实现 list（注意单写者所有权 `SessionAlreadyOwnedError`）。
- **C3**：在 `initialize` 之后尝试切换模型；确认路由固定（`server.ts:215-255,572-596`）；**确认 `session/resume` 只有 `sessionId`（无 `permissionMode`）**。
- **C4**：`approvalRequests: true` + `harness.client.onRequest()` 处理 `approval/request`；验证结果仅 `allowed-once | rejected | cancelled`；杀进程后重启，验证待审批请求是否丢失。**对照**：DSH 内部 `approval/policy` 是持久 session 事件（`packages/interaction/user-approval/src/index.ts:31-46,59-72`），需确认该事件是否在 sdk 路径可读可写。
- **C5**：`harness.client.subscribeSessionTree(id)` 收集 `session.event`；断线重连后验证能否从某 offset 补齐（**预期**：线协议通知无 offset）。**关键**：事件本身带单调 `seq`（`packages/core/session/src/types.ts:510-512`）且有 `inheritedEventCount` / `seed`，需实测「按 seq 从持久化补齐」的可行性与代价。
- **C6**：通过 patch 增删工具，验证是否必须重启（`sdk` profile 关闭 HMR，`packages/bundle/sdk-app/cordis.patch.yml`）。
- **C7**：尝试 MCP OAuth 授权流程；**预期 Fail**（`packages/mcp/mcp-manager/README.md:178,192` 明示无 OAuth / 无 needs-auth）；记录自建 OAuth 的最小落点（credential-record + authorization seam + `needs-auth` 状态）。
- **C8**：验证 `sdk` profile 是否禁用模型生成标题（源码已确认 `session-title-llm` disabled）。
- **附件（新增）**：发送带内联 base64 图片块的 prompt，验证 **persist-before-event**（图片在 user event 追加前落到 `<dshHome>/attachments/v1`）与「事件/模型可见 block 只含引用不含 base64」（`docs/subsystems/attachment.md:5-7`）；记录 `attachmentId` 形态（`sha256:<hex>`）与限额。
- 附加：`onUserQuestion` 回调、`session/wait`、`setWorkingDirectory`、`session/query`（slash command）+ `session.query.completed`、`initializeTimeoutMs`（默认 10 000）、错误类型（`JsonRpcResponseError` / `RequestTimeoutError` / `SdkProtocolError` / `TransportClosedError`）、`maxTokensAsSuccess`（sdk 默认 true）、stdout 纯净性、插件污染 stdout 的风险。

### 方案 B：自建 profile + gateway + 自定义 RPC

目标：验证「profile + patch 文件」组合下能否获得 `@Remote` 能力（`prompt`、`cancel`、`interruptByUser`、`selectModel`、`fork`、`list`）而**不加载浏览器应用**。

> 阶段 0 源码结论（D-021 + 阶段 0 追加核验）：
> - 唯一受支持的组合方式是「命名 profile + 有序 patch 文件」；**直接进程内挂载插件不是官方支持面**（`docs/architecture.md:43,45`）。
> - `dsh-api-session-controller` 与 `-workspace-controller` **只在 `web-app` bundle 声明**（`packages/bundle/web-app/cordis.patch.yml:117-118,158-159`），自建 profile 必须 `insert` 这两行。
> - `session-controller` 有 **13 个硬依赖**（`packages/api/session-controller/src/index.ts:136-150`：`agentDefaultModel` `agents` `attachments` `fileUploads` `fs` `llm` `remoteAccess` `sessions` `sessionProjections` `sessionQuery` `typert` `typertGateway` `workspaceRegistry`），缺 `workspaceRegistry` 或 `fileUploads` 会一直 pending。
> - **好消息（阶段 0 追加）**：`typert` / `typert-loader` / `typert-gateway`（`@deepseek-ai/dsh-api-gateway`）/ `api-remote-access` **已在 base bundle**（`packages/bundle/base/cordis.patch.yml:46-58`）；`connection` / `file-upload` / `workspace` **已在 sdk-app**（`packages/bundle/sdk-app/cordis.patch.yml:61-68`）；`attachment-local`（`:146`）、`session-query-sqlite`（`:157`）、`session-projection`（`:172`）、`agent-default-model`（`:90`）、`llm`（`:34`）亦在 base。→ **方案 B 很可能只需在 `sdk` profile 上 `insert` 两行 controller**，无需自造传输层。
> - `TypertGatewayService.invoke/stream`（`packages/api/gateway/src/index.ts:424,453`）只需 `typert` + `remoteAccess`（`:215`），HTTP `/api` 与 WS mux 是可选注入 → **进程内调用不需要 HTTP**。
> - patch 语法（`packages/bundle/sdk-app/cordis.patch.yml`）：`- id: X`（整体替换该行 config）/ `disabled: true` / `- insert:` 追加行（`id` + `name` + 可选 `inject` / `config`，值可用 `!!js` 表达式）；层序 bundles → profile patch → `$DSH_HOME/cordis.patch.yml` → `--patch` → telemetry 开关。
> - profile 目录 = `$DSH_HOME/profiles/<name>`，根 `cordis.yml` 会被强制重写为空 `[]`（`apps/cli/src/profile-boot.ts:81-85,198`）；`dsh --profile <name> --from-default-profile <template>` 可从官方模板播种；`dsh plugin --profile <name> add <pkg>` 走 pnpm（→ 打包需 pnpm，R-22）。
> - 候选 patch 草案已写好：`~/dsh-spikes/S1/b/octo-controllers.cordis.yml`（**必须用 `--dump-config` 实跑校验后再定稿**）。

**阶段 0 预跑结果（`zsh ~/dsh-spikes/S1/b/prep.sh`，2026-12-12，DSH `0.2.2-rc.5`，`DSH_HOME=~/dsh-spikes/S1/b/dsh-home`）**

| 项 | 结果 |
|---|---|
| `node ~/…/dsh/lib/bin.js --version` | `0.2.2-rc.5`，exit 0 |
| `--profile sdk --dump-config` | exit 0，13847 B，stderr 0 |
| `--profile sdk-minimal / web / headless / acp --dump-config` | 全部 exit 0（4818 / 46373 / 12671 / 12333 B） |
| `--profile sdk --dump-default-config` | exit 0 |
| `--profile sdk --dump-config-schema` | **exit 1**（stderr 仅一条 warning：`config/activationSkills/items: regular-expression syntax or Unicode semantics require native validation`；stdout 仍写出 699251 B）→ 记录为工具行为，阶段 1 复核 |
| `--profile octo --from-default-profile sdk-minimal --dump-config` | exit 0；生成 `$DSH_HOME/profiles/octo/{cordis.yml,cordis.patch.yml,package.json,pnpm-workspace.yaml}`，`package.json.dsh.profile.bundles = ["@deepseek-ai/dsh-sdk-minimal"]`，`cordis.patch.yml` 为空数组 `[]` |

**`sdk` profile 组合树（115 行）已包含 session-controller 的全部 13 个硬依赖**（按行 id / 包名核对 `~/dsh-spikes/S1/b/dumps/sdk.config.yml`）：

| inject | `sdk` dump 中的提供方 |
|---|---|
| `agentDefaultModel` | `agent-default-model` → `@deepseek-ai/dsh-agent-default-model`（:57） |
| `agents` | `agent` → `@deepseek-ai/dsh-agent`（:53） |
| `attachments` | `attachment-local` → `@deepseek-ai/dsh-attachment-local`（:88） |
| `fileUploads` | `file-upload` → `@deepseek-ai/dsh-client-file-upload`（:413） |
| `fs` | `fs-sandbox` → `@deepseek-ai/dsh-fs-sandbox`（:374） |
| `llm` | `llm` → `@deepseek-ai/dsh-llm`（:18） |
| `remoteAccess` | `remote-access` → `@deepseek-ai/dsh-api-remote-access`（:32） |
| `sessions` | `session` → `@deepseek-ai/dsh-session`（:22） |
| `sessionProjections` | `session-projection` → `@deepseek-ai/dsh-session-projection`（:99） |
| `sessionQuery` | `session-query-sqlite` → `@deepseek-ai/dsh-session-query-sqlite`（:90） |
| `typert` | `typert` → `@deepseek-ai/dsh-typert-registry`（:26） |
| `typertGateway` | `typert-gateway` → `@deepseek-ai/dsh-api-gateway`（:30） |
| `workspaceRegistry` | `workspace` → `@deepseek-ai/dsh-workspace`（:415） |

`sdk` dump **不含** `session-controller` / `workspace-controller`；`web` dump 含（:465 `session-controller`、:471 `workspace-files`、:485 `workspace-controller`）。

→ **方案 B 的最小形态很可能是「以 `sdk` 为模板播种自定义 profile + `insert` 两行 controller」**，无需自造传输层；阶段 1 必须实跑验证（能否启动、controller 是否 pending、`@Remote` 是否可调用）。注意模板应选 `sdk`（叠 base、含 connection/file-upload/workspace），不是 `sdk-minimal`。

步骤：

1. 准备脚本 `~/dsh-spikes/S1/b/prep.sh`：导出 `sdk` / `sdk-minimal` / `web` / `headless` / `acp` 的 `--dump-config`、`sdk` 的 `--dump-default-config` 与 `--dump-config-schema`，并用 `--from-default-profile sdk-minimal` 播种自定义 profile `octo`，逐个 dump 中 grep controller/gateway 行。
2. 在 `sdk` 模板上 `insert` `session-controller` + `workspace-controller`（草案），验证：能否无 Web 应用启动（`webStartup` 是否被间接依赖）；13 个 inject 是否全部满足（否则该行一直 pending）。
3. 验证：能否无 Web 应用启动；`@Remote` 方法是否可被外部客户端调用；**`cancel` 是否提供会话级取消**（`packages/api/session-controller/src/commands.ts:519,526-540`：只取消已 attach 的 Agent、保留 inbox、拒绝 subagent 子 session）；`list`/`search`/`fork`/`events`/`follow`/`projections` 是否可用；冷 session 不可取消的约束如何处理。
4. 验证自定义 JSON-RPC / WebSocket 服务插件的可行性（需要自建 DSH 插件包并 `dsh plugin --profile octo add`），以及 stdout 纯净性约束（`verify-application-entrypoints` 与 `sdk` 的 stdout 约定）。
5. 记录与官方 profile 的差异、升级时的合并成本（patch 行数 × 上游行 id 漂移）。

### 方案 C：`acp` profile

1. `dsh --profile acp` 启动，读取 `packages/bundle/acp-app/README.md`。
2. 验证 ACP 规范是否提供会话取消、会话列表、模型选择；映射到 C1–C8。
3. 记录与 DSH 内部语义（turn/step、事件、审批）的映射成本。

### 方案 D：受控 patch / fork 补协议

1. 在方案 A 或 B 基础上，评估补齐 C1（cancel）、C2（list/fork）、C4（审批持久）所需的最小改动：涉及哪些包、改动量、是否触及核心。
2. 评估上游 PR 可行性与升级合并成本。
3. 给出「patch 边界」建议（12.2）。

### 判定标准

- **Pass**：存在一个方案能以可接受成本提供 C1（会话级取消），且 C2–C8 均可实现或可降级。
- **降级**：C1 需通过 patch 或降级方案（进程级取消 + 状态恢复）实现，且风险可控。
- **Fail**：C1 完全不可用且补齐成本不可接受 → 触发附录 C 终止判据第 2 条。

### 产出

- `INTEGRATION_ADR.md`：四方案对比表 + C1–C8 能力矩阵 + 结论 + 降级方案 + patch 边界。
- `CAPABILITY_MAP.md`：更新「待验证」项。
- `RISK_REGISTER.md`：新增集成形态相关风险。

---

## S2 持久化选型

**工期建议：** 2–3 天　**负责人角色：** 数据迁移负责人
**要回答的问题：** 会话事件用什么后端存？能否满足「已确认消息零丢失 + 可回滚 + 历史可继续对话 + 读模型不退化」？

### 候选

1. DSH JSONL provider（`@deepseek-ai/dsh-session-persistence-jsonl`）——**唯一生产实现**（D-021 偏差 C）。
2. ~~`@deepseek-ai/dsh-session-persistence-sqlite`（首次 open 导入 JSONL，含派生表）~~ —— **该包不存在**：`storage-sqlite` 是 KV facet 后端，`session-query-sqlite` 是**可丢弃的派生 FTS5 读模型**（base profile 里 `openAt: never` + `:memory:`）。候选改为「JSONL + 自建派生读模型（可参考 `session-query-sqlite` 的对账思路 `_reconcile`）」。
3. 自研 `SessionPersistence` provider 适配现有 `opencode.db`（drizzle / WAL）。

### 步骤

1. 阅读 `docs/subsystems/session.md`、`docs/architecture.md:128`（JSONL generation 不可变发布）、`packages/session/{session-persistence,session-persistence-jsonl,session-checkpoint-policy}`、`packages/core/session/src/repair.ts`（`openTurnClosers` / `interruptedTurnClosers`）、`packages/session-query/session-query-sqlite`（派生索引与 `_reconcile`）、`packages/storage/storage-sqlite`（KV 后端，**非**会话持久化）。

2. 三种后端各跑一遍：创建会话 → 多轮 turn + 工具调用 → `flush` → 重启恢复 → fork → `stat`/`list`。
3. **耐久测试**：在 turn 中途 `kill -9`（分别在 append 未 flush、flush 中、turn 未闭合三种时刻），验证：撕裂尾部处理、interrupted turn closers 修复、已 flush 事件是否零丢失。
4. **单写者测试**：两个进程/两个 handle 同时 `open(id,'write')`，验证 `SessionAlreadyOwnedError` 行为；模拟迁移器与运行时并发。
5. **读模型性能**：造 1k / 10k 会话、每会话 200–2000 事件，测 `list` / `stat` 延迟与启动时间；确认不发生日志体全量扫描。
6. **共存测试**：与现有 `opencode.db` 同目录 / 同文件共存的可行性与锁冲突（WAL、busy_timeout）。
7. **格式演进**：验证 generation 不可变发布、`vN→vN+1` 迁移链、未知事件（`ignorable` 与否）的拒绝策略。
8. **体积**：对比 JSONL(zstd) 与 SQLite 的磁盘占用与单会话打开耗时。

### 判定标准

- **Pass**：至少一个后端满足零丢失（已 flush）、可回滚、单写者可控、读模型不退化。
- **降级**：需自研 provider，但工作量与风险可控（记录工期估算）。
- **Fail**：三者均无法满足耐久或读模型要求 → 触发终止判据第 3 条。

### 产出

- `CONTRACTS/persistence-semantics.md`：选型、所有权、耐久定义（「已确认」判定）、崩溃修复语义、读模型与缓存失效、格式演进。
- `DECISIONS.md`：持久化选型决策。
- 迁移影响评估（写入 `MIGRATION_REPORT.md` 草案）。

---

## S3 模型适配

**工期建议：** 3–5 天　**负责人角色：** 模型适配负责人
**要回答的问题：** 如何在 DSH 上保留 OctoAgent 的模型生态（AI SDK v6 + 约 20 provider + models.dev + `ProviderTransform`）？

### 步骤

1. 阅读 `docs/subsystems/llm-streaming.md`、`packages/llm/{llm,llm-deepseek,llm-pi-ai,llm-retry}` 的适配器接口。
2. 方案 a：写一个 DSH `LlmAdapter`，内部桥接现有 `packages/opencode/src/session/llm.ts`（`streamText` + `wrapLanguageModel`）与 `provider/provider.ts`（`getLanguage`）+ `provider/transform.ts`。验证：流式、reasoning、tool calling（含 `experimental_repairToolCall`）、多模态、usage 统计、prompt cache、provider 特定 options、小模型/标题模型。
3. 方案 b：评估 `dsh-llm-pi-ai` 覆盖的 provider 集合与能力差距（尤其 GLM / Qwen / OpenAI 兼容 / 自定义供应商、鉴权插件 codex / copilot / azure / cloudflare）。
4. 性能与成本：测量适配层开销（首 token、每 token 延迟）、prompt cache 前缀稳定性（工具 schema 变化是否破坏缓存）、token 统计一致性。
5. 路由与故障切换：DSH 路由在 turn 开始时快照；验证 OctoAgent 路由/故障切换如何叠加（是否需要插件层实现）。
6. 重试：对比 `session/retry.ts`（初始 2s、指数退避、jitter、最多 5 次）与 `dsh-llm-retry`。

### 判定标准

- **Pass**：现有模型全部可跑通对话 + 工具调用 + 流式，且无明显性能/成本退化。
- **降级**：个别 provider 需降级或延后（列清单与影响）。
- **Fail**：模型生态无法在可接受成本内适配 → 触发终止判据第 4 条。

### 产出

- `DECISIONS.md`：模型适配方案决策。
- 适配层接口草案（`CONTRACTS/` 或 `ARCHITECTURE.md`）。
- provider 兼容性矩阵（纳入 `TEST_PLAN.md`）。

---

## S4 压缩生产实现

**工期建议：** 3–5 天　**负责人角色：** 上下文/压缩负责人
**要回答的问题：** 能否以现有压缩逻辑实现 DSH `CompactionEngine` provider，并保持 4.6k 行压缩测试的等价语义？

### 步骤

1. 阅读 `docs/subsystems/compaction.md`、`packages/compaction/{compaction,compaction-basic,compaction-tool-result-pruner,compaction-image-offload}`、`packages/llm/token-meter`（**`ctx.tokenMeter` 在 llm 下，不在 core**，D-021 偏差 D）。
2. 梳理现有实现的可复用边界：`session/compaction.ts`（1684 行：prune / process / create、阈值 `PRUNE_MINIMUM`/`PRUNE_PROTECT`、`preserveRecentBudget`、`targetBudget`、`clipTailToolOutputs`、`validateSummary`、`refinePreviousSummary`、`finishClipOnly`、`writeContinueMessage`、`writeSkillRereadNotice`）、`overflow.ts`（`COMPACTION_THRESHOLD=0.85`、`MAX_COMPACTION_ATTEMPTS=3`、preflight）、`compaction-summary.ts`（`REQUIRED_HEADINGS`、validate、repair）。
3. 实现 provider 骨架，映射到 `compactIfNeeded` / `compactNow` / `compactRegion`，并对接 `ctx.tokenMeter`、`ctx.toolResultPruner`、image offload、`toolPairingBalancedBefore/After`。
4. 事件语义验证：`compaction/start` → `compaction/summary` → `user/message`（`surfaceOp: replace`）→ `compaction/end` 的顺序与孤儿锁检测；压缩后 system head 重建；多次压缩与超限恢复；noop 路径（现有实现写入带嵌套 provider metadata 的 assistant text part，需确认在新模型下如何表达）。
5. 摘要提纯与结构校验在新事件模型下的落点。
6. 用 fake/replay LLM 跑通现有 `test/session/compaction.test.ts`（3894 行）与 `revert-compact.test.ts`（759 行）的等价语义；记录差异清单（哪些断言需改写、为什么）。

### 判定标准

- **Pass**：provider 可用，关键行为与现有实现等价，测试差异可解释。
- **降级**：部分能力（如摘要提纯、clip-only 路径）需降级或延后。
- **Fail**：现有压缩能力无法在 DSH 事件模型下表达 → 触发终止判据第 3 条（数据/上下文安全）。

### 产出

- `DECISIONS.md`：压缩生产实现决策。
- 压缩 Benchmark 草案（纳入 `BENCHMARK/`）。
- 测试差异清单（纳入 `TEST_PLAN.md`）。

---

## S5 Electron 打包与运行环境

**工期建议：** 2–4 天　**负责人角色：** 发布/桌面负责人
**要回答的问题：** DSH runtime 能否随 OctoAgent 桌面端稳定分发、签名、公证并满足性能目标？

### 步骤

1. **Node 版本**：在 Electron 42 主进程与 `utilityProcess` 中打印 `process.versions.node`，对照 DSH 要求（npm `engines.node >= 24.9.0`；开发要求 24.22.3+/26.13.1+）。本机 Node 为 v24.19.0，需记录差异。
2. **运行方式**：验证 `utilityProcess.fork` / `child_process.spawn` 启动 `dshBin`（`@deepseek-ai/dsh` 的 `lib/bin.js`）的可行性。**注意**：client 未给 `dshBin` 时会用 `installedDshBin()` 解析同版本依赖，且 `resolveDshBinFromManifests` 要求 client 与 `@deepseek-ai/dsh` **版本字符串完全相等**（`packages/sdk/client/src/launch.ts:57-68`）→ 桌面分发需自带 runtime 并与 client 严格同版本。
3. **分发方式**：评估 (a) 随包分发 Node 24 + `dsh` + pnpm；(b) 依赖 Electron 内置 Node；(c) 打包为单文件可执行。记录体积、许可、签名影响。
4. **打包链路**：在现有 `prebuild.ts → build-node.ts → virtual:opencode-server → electron-vite → electron-builder` 上接入 DSH runtime；更新 `extraResources`；验证 macOS（dmg+zip、hardenedRuntime、notarize、entitlements）与 Windows（nsis、签名脚本）。
5. **原生模块**：确认 DSH 原生依赖（如 Linux landlock；macOS/Windows 沙箱后端）在两个目标平台的可用性与降级行为。
6. **性能**：测量冷启动增量（目标 ≤ 300 ms）、安装包体积增量（目标 ≤ 150 MB）、内存占用。
7. **隔离**：确认独立 `dshHome`、端口分配、与 DSH 官方桌面/CLI 同时安装时互不干扰。
8. **自动更新**：验证 runtime 随应用更新的一致性（版本不匹配时的行为）。
9. **发布流水线**：确认 `.github/workflows/publish.yml` 的 Electron 任务当前被 `if: github.repository == 'anomalyco/opencode'` 门控，评估重建方案（阶段 9 前置）。

### 判定标准

- **Pass**：两个平台可构建、签名、公证、启动、运行基本对话；体积与启动增量在目标内或可接受。
- **降级**：体积/启动超出目标但可接受（记录数值与理由）。
- **Fail**：无法在目标平台稳定运行或无法签名分发 → 触发终止判据第 1 条。

### 产出

- `DECISIONS.md`：runtime 分发方式与 `dshHome` 布局决策。
- `ARCHITECTURE.md`：进程与目录布局。
- `RELEASE_CHECKLIST.md`：新增 DSH 相关发布检查项。
- `RISK_REGISTER.md`：打包、签名、沙箱、升级一致性风险。

---

## S6 取消与恢复语义

**工期建议：** 2–3 天　**负责人角色：** 底座集成负责人（依赖 S1 结论）
**要回答的问题：** 在选定形态下，取消/中断/崩溃后的行为是什么？会不会重复执行副作用？

### 场景（每个都要有可复现脚本与预期结果）

| 编号 | 场景 | 预期 |
|---|---|---|
| X1 | 流式输出中取消 | 已输出前缀如何落盘（`assistant/message` + `interrupted`），UI 如何显示 |
| X2 | 工具执行中取消 | 工具结果缺失时的 closers 行为；外部副作用状态 |
| X3 | 审批等待中杀进程 | 重启后行为（失败关闭 / 恢复待审批） |
| X4 | 副作用工具执行中杀进程 | 重启后是否重放；幂等键是否生效 |
| X5 | turn 未闭合时杀进程 | interrupted turn closers；会话可继续对话 |
| X6 | 多会话并发时取消一个 | 其他会话是否受影响（方案 A 预期受影响） |
| X7 | 压缩过程中杀进程 | 孤儿压缩锁检测与恢复 |
| X8 | 迁移过程中杀进程 | 迁移可重入 / 可回滚 |

### 步骤

1. 基于 S1 选定形态搭建测试运行时，使用带外部副作用的测试工具（写文件 + 外部计数器服务）。
2. 逐场景执行，记录事件日志、磁盘状态、外部副作用次数。
3. 设计幂等键规范草案（生成规则、作用域、保留期）与外部状态查询接口。
4. 给出降级方案与用户可见行为说明（例如「取消 = 结束当前进程并从最近检查点恢复」）。

### 判定标准

- **Pass**：无重复副作用；中断后会话可继续；行为可向用户解释。
- **降级**：存在需要用户介入的场景（如 X3、X4），但有明确提示与恢复路径。
- **Fail**：存在不可控的重复副作用 → 触发终止判据第 2/3 条。

### 产出

- `CONTRACTS/persistence-semantics.md`：崩溃与恢复语义。
- 工具幂等规范草案（纳入 `CONTRACTS/`）。
- `RISK_REGISTER.md`：副作用与恢复风险。
- 用户可见行为说明草案（纳入发布说明）。

---

## S1 方案 A 结论（2026-12-12，阶段 1）

- DSH 版本 / commit：`@deepseek-ai/dsh@0.2.2-rc.5` / `dsh-v0.2.2-rc.5` / `9c2670d3bce5275e0d1610272958121af87787bb`（npm 包，非源码构建）
- 执行人：底座集成（自主执行）
- 结论：**Pass（协议面与附件/事件语义全部确认）**；C4/C6/C7 未在本轮覆盖（见「未解决项」）
- 关键证据：脚本 `~/dsh-spikes/S1/a/s1-a-probe.mjs`；原始结果 `~/dsh-spikes/S1/a/run/probe.json`；运行日志 `~/dsh-spikes/S1/a/probe-run.log`。环境：Node `v24.19.0`、独立 `dshHome=~/dsh-spikes/S1/a/run/dsh-home`、独立工作区、**传入 `env` 整体替换父环境**（仅 `PATH`/`HOME`/`TMPDIR`/`NODE_ENV` + `DSH_TELEMETRY_DISABLED=1`）、**未注入 `DEEPSEEK_API_KEY`**。

### A-1 握手与身份

- `initialize` 成功（2051 ms，含 dsh 子进程冷启动）；`serverInfo = { name: "deepseek-harness-sdk-runtime", version: "0.0.1" }`。
- **注意**：`serverInfo.version` 是 SDK server 自身常量 `0.0.1`，**不是 DSH 版本**，因此**无法用于版本协商或兼容性判断**；版本一致性只能靠 client 与 `@deepseek-ai/dsh` 的 manifest 版本字符串相等校验（`packages/sdk/client/src/launch.ts:57-68`）。

### A-2 协议面（8 方法之外的都不可用）

| 探测 | 结果 |
|---|---|
| `session/cancel`、`session/interrupt`、`session/close`、`session/create`、`session/list`、`session/fork`、`session/delete`、`session/events`、`session/selectModel`、`session/permission`、`protocol/version` | 全部 `JsonRpcResponseError` **code -32603**，`unknown DeepSeek Harness SDK runtime method: <method>` |
| 取消尝试（`session/cancel` on 真实 session） | 同上 → **协议层无取消**，只能放弃一轮或 `close()` |
| `session/wait`（未知 session） | `-32603` `unknown SDK session: ses_unknown_1`（不创建） |
| `session/resume`（未知 session） | `-32603` `session "ses_unknown_2" not found`（不创建） |
| `session/working-directory/get`（未知 session） | **成功并惰性创建 session**，返回工作目录（10 ms） |
| `session/working-directory/set` | 成功（278 ms），返回校验后的绝对路径 |
| `session/prompt`（text + image） | 成功，**只返回入队回执 `messageId`（uuid）**，1004 ms |
| `session/wait`（prompt 之后） | 成功（1 ms，本轮已结束） |
| `close()` | 成功，**96 ms**（协议 `shutdown` → stdin-EOF → SIGTERM → SIGKILL 阶梯未触发升级） |

### A-3 事件与重放（C5）

- 18 条 `session.event`，**`seq` 0…17 严格单调**；通知信封键 = `{ sessionId, event }`，事件键 = `{ type, seq, time, data }`；**线协议无 offset**（与 D-020 一致）。
- 事件序列（实测顺序）：`permission/preset` → `sandbox/mode` → `approval/policy` → `agent/inbox/spliced` → `turn/start` → `agent/inbox/spliced` → `step/start` → `system/message` → `user/message`×4 → `request/header` → `request/context` → `session/title` → `assistant/attempt` → `step/end` → `turn/end`；另有 2 条 `session.status`（`running` → `idle`）。
- **重放可行**：事件自带 `seq`，且持久化 handle 支持 `read(offset, length)`（`docs/subsystems/persistence.md`）→ Adapter 可用 seq 游标补齐，不必 patch 协议。
- `approval/policy` 事件内容 `{"policy":"ask"}`（seq=2）→ **审批策略是持久 session 事件**（与 D-021 一致）。

### A-4 附件（C-附件，persist-before-event 已证实）

- prompt 含内联 base64 图片块后，`<dshHome>/attachments/v1/objects/c4/c414cd0e…ce77`（70 B = 1×1 PNG）**在事件之前落盘**；另有 `attachments/v1/tmp/`。
- 事件中的图片块为**纯引用**：`{"type":"image","attachment":{"attachmentId":"sha256:c414…","mediaType":"image/png","width":1,"height":1,"bytes":70,"name":"probe-1x1.png"}}`；**序列化后的全部 18 条事件中不含 base64**（探针 `containsBase64Payload=false`、`containsAttachmentRef=true`）。
- 结论：DSH 附件模型即 D-005 所需资产层形态（内容寻址 + 事件只存引用）。

### A-5 上下文注入与工具面（对阶段 3/5 的输入）

- 4 条 `user/message`：`source.kind` 分别为 `user`（我们的 prompt）、`runtime-context`（工作目录 / 沙箱策略 / 审批可用性 / root agent 身份 / `send_message`+`list_agents` 提示）、技能目录（`<available_skills>`：`office`、`office-docx`、`office-pptx`、`office-xlsx`）、`time-context`（系统时区 `Asia/Shanghai`；**无 `timeZone` 客户端选项**，取系统时区）。
- `request/header` 携带 **30 个工具**：`ask_user_question, bash, create_goal, edit, get_goal, glob, grep, job_kill, job_list, job_output, list_agents, plugin_manager, present, read, read_image, schedule_create, schedule_edit, schedule_list, schedule_view, send_message, skill, subagent, subagent_fork, todo_write, update_goal, wait_agent, web_fetch, workflow, working_directory, write`；`config = {provider:"deepseek-official", model:"deepseek-v4-flash", maxTokens:256000, reasoningEffort:"high"}`，`adapterDefaults = {reasoningEffort:true, maxTokens:true}`。
- `request/context = {provider, model, contextWindow: 1000000}`（对应 `DSH_CONTEXT_WINDOW ?? 1000000`）。

### A-6 无凭据时的失败形态（重要）

- `assistant/attempt` 事件内 `stream` 末帧为 `{"type":"finish","reason":{"kind":"error","failure":{"message":"llm-deepseek: no API key for provider route \"deepseek-official\"; store DEEPSEEK_API_KEY through the credentials service …, or export DEEPSEEK_API_KEY in the launching environment","code":"MISSING_CREDENTIAL"}}}`。
- **客户端侧没有任何错误通知**：`session/wait` 正常 resolve、`session.status` 走 `running → idle`。→ Adapter 必须**从事件流解析失败**（`assistant/attempt` 的 finish reason），不能依赖 RPC 错误。

### A-7 标题生成（C8）

- `session/title` 事件 `{"title":"S1 probe: describe the attached","messageSeqs":[8],"source":{"kind":"fallback"}}` → `sdk` profile 下模型生成标题被禁用，退化为**首 prompt 截断 fallback**。

### A-8 持久化布局（对 S2 / 阶段 4 的输入）

```text
<dshHome>/sessions/<slugified-cwd>/<sessionId>/session.v4.jsonl.zstd   # 会话事件日志（v4，zstd 压缩）
<dshHome>/sessions/<slugified-cwd>/<sessionId>/session.lock            # 单写者锁
<dshHome>/storages/session_projcache/sessions/<sessionId>.json         # 派生投影缓存
<dshHome>/storages/workspace.json
<dshHome>/attachments/v1/{objects,tmp}
<dshHome>/.credentials.yaml                                            # 凭据（本次为空）
<dshHome>/profiles/sdk/{cordis.yml,cordis.patch.yml,package.json,pnpm-workspace.yaml}
```

- 未解决项：
  - **C4 审批**未覆盖（需要触发需审批的工具；本轮无凭据导致模型未发起工具调用）。待补一个小 spike：用 patch 注入一个必然触发审批的只读工具或用 fake LLM adapter。
  - **C6 动态工具注册 / 免重启**未覆盖（需比较两次启动的 `request/header.tools`）。
  - **C7 MCP OAuth** 未在运行时触发（源码已确认无 OAuth；运行时验证可在后续补）。
  - `serverInfo.version = 0.0.1` 的语义需向上游确认（是否计划改为真实版本）。
- 后续动作：C4/C6/C7 在 S1 方案 B 或补充 spike 中完成（负责人：底座集成；期限：阶段 1 出口前）。
- 对 No-Go 判据的影响：**判据 2（会话级取消）**——方案 A **确认不可用**（协议无 cancel，仅能放弃一轮或 `close()` 杀进程）；判据 3（持久化）——JSONL v4 + zstd + 单写者锁，语义已在 A-8 记录，待 S2 深入；判据 4（模型生态）——`llm-deepseek` 缺失凭据时以 durable 事件记录失败，Adapter 需从事件解析。

---

## S1 方案 B 结论（2026-12-12，阶段 1）

- DSH 版本 / commit：同 A（npm `0.2.2-rc.5`）
- 执行人：底座集成（自主执行）
- 结论：**Pass —— 方案 B 完全可行，且是唯一同时满足「控制面完整 + 事件高保真 + 无浏览器应用」的形态**
- 关键证据：
  - `~/dsh-spikes/S1/b/prep.sh` → `dumps/{sdk,sdk-minimal,web,headless,acp}.config.yml`、`dumps/schema.json`、`dsh-home/profiles/octo{,2}/`
  - 自定义 profile：`node lib/bin.js --profile octo2 --from-default-profile sdk --dump-config` → `package.json.dsh.profile.bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-sdk-app"]`
  - patch：`~/dsh-spikes/S1/b/dsh-home/profiles/octo2/cordis.patch.yml`（`insert` `session-controller` + `workspace-controller` + `octo-probe`）
  - 组合树：`dumps/octo2-patched.config.yml`（117 行，含两行 controller）
  - SDK 协议回归：`~/dsh-spikes/S1/a/s1-b-probe.mjs` → `~/dsh-spikes/S1/b/probe-b.json`（initialize / working-directory / prompt / 18 条事件 seq 0…17 / wait / close 全部正常；`session/cancel` 仍为 `unknown … method`）
  - **自建插件可行性**：`~/dsh-spikes/S1/b/octo-probe-plugin/`（纯 ESM，具名导出 `name` + `apply`，无 default export）→ `corepack pnpm@11.28.5 add file:…` 装入 profile → `boot-probe.err` 输出 `[octo-probe] apply called`

### B-1 自建插件挂载成功，且 ctx 上服务齐全

```text
[octo-probe] apply called
[octo-probe] t+3s present=agents,sessions,sessionController,workspaceController,typert,typertGateway,
  remoteAccess,attachments,llm,sessionPersistence,sessionQuery,sessionProjections,fileUploads,
  workspaceRegistry,approval,tools,compaction
[octo-probe] t+3s missing=（空）
```

### B-2 进程内可用的控制面 API（实测反射结果）

| 服务 | 方法（节选） |
|---|---|
| `sessionController` | `cancel` `create` `prompt` `list` `search` `fork` `events` `page` `follow` `observeEvent` `observeProjections` `projections` `control` `controlState` `state` `selectModel` `modelCatalog` `initializeDefaultModel` `rename` `promote` `promotions` `wait` `updateQueue` `resolveAgent` `commands` `attachment` `agents` `fileApplications` `openPath` `openWorkspacePath` `revealPath` `verifyDesktopPath` `canOpenPath` `historyController` `stateController` `webController` `workspaceDesktop` `workspacePathApplications` `listState` `listWorkSliceMs` |
| `workspaceController` | `create` `delete` `config` `feed` `follow` `rename` `pinSession` `unpinSession` `archiveSession` `unarchiveSession` `insertSessionBefore` `insertBefore` `initializeDefault` `commands` |
| `typertGateway` | `invoke` `invokePrepared` `invokeRpc` `stream` `openStream` `openWireStream` `dispatchRpc` `prepareInvocation` `resolveDescriptor` `resolveParameter` `resolveReceiverContext` + remote-event 管线（`registerRemoteEvents` / `openRemoteEvents` / `consumeRemoteEvents` / `deliverRemoteEvent` / `settleRemoteEvent` …） |
| `sessions` | `create` `get` `list` `fork` `flush` `enter` `detachEntered` `announce` `emitDisposed` `projections` `registerMessageProjection` `messageProjections` `store` `prepare` `counter` `liveEntryFor` |
| `sessionPersistence` | `create` `open` `stat` `list` `exists` `flush` `acquireLease` `acquireWriteLease` `appendLines` `readStoredLog` `decodeStoredLog` `encodeEventBatch` `repair` `truncateTornTail` `rollbackAppend` `materialize` `compression` `listGenerations` `findLog` `locate` `publishStoredMigration` … |

→ **C1（取消）/ C2（list·fork·search）/ C3（会话内切模型）/ C5（events·follow·page·projections）在进程内全部可得**，无需 HTTP、无需浏览器应用。

### B-3 关键限制（实测）

- **插入 controller 不会改变 SDK 协议面**：`s1-b-probe.mjs` 仍得到 `unknown DeepSeek Harness SDK runtime method: session/cancel` → **必须由自建插件暴露控制面**（SDK server 只实现 8 个方法）。
- 两种落地方式（阶段 2 定稿）：
  - (i) **保留 SDK stdio 数据面 + 自建控制面通道**（插件开 loopback WS/HTTP，或复用 `typertGateway.invoke` 的进程内调用）；
  - (ii) **patch `disabled: true` 关掉 `sdk-jsonrpc-server`，整体换成自建 server 插件**（模板：`@deepseek-ai/dsh-sdk-jsonrpc-server`，`packages/sdk/server/src/index.ts:45` + `server.ts` 605 行）。
- 自建插件必须**只写 stderr**（sdk profile 的 stdout 专用于协议帧）。
- profile 依赖安装走 pnpm（`corepack pnpm@11.28.5 add file:…` 已验证），分发时需随包携带 profile 的 `node_modules` 或离线 store（R-22）。

- 未解决项：控制面通道的最终形态（i / ii）留到阶段 2；`octo-runtime` 插件的完整协议设计属阶段 2。
- 后续动作：阶段 2 设计 `octo-runtime` 插件协议（负责人：底座集成）。
- 对 No-Go 判据的影响：**判据 2（会话级取消）由「不可用」转为「可用」**——`sessionController.cancel` 进程内可达。

---

## S1 方案 C 结论（2026-12-12，阶段 1）

- DSH 版本 / commit：同 A
- 结论：**降级（能力足够但事件保真度不足）**
- 关键证据：`~/dsh-spikes/S1/c/s1-c-probe.mjs`（`@agentclientprotocol/sdk@1.4.0`）→ `~/dsh-spikes/S1/c/run/probe-c.json`；源码 `packages/acp/acp/{README.md,src/index.ts,src/updates.ts,src/content.ts}`；`dumps/acp.config.yml`（101 行，含 `attachment-local`、`session-persistence-jsonl`、`api-gateway`）

### C-1 实测结果

| 调用 | 结果 |
|---|---|
| `initialize` | `agentInfo={name:"deepseek-harness-acp", version:"0.0.1"}`；`agentCapabilities.mcpCapabilities.http=true`；**`promptCapabilities = {image:false, audio:false, embeddedContext:false}`**；`sessionCapabilities = {close:{}, list:{}, resume:{}}`；`authMethods=[]` |
| `session/new` | 139 ms；返回 `sessionId` + `configOptions`（`model` select：`["deepseek-official","deepseek-v4-flash"]`；`reasoning_effort` select：`off/low/high/max`） |
| `session/prompt`（无凭据） | **122 ms 内以 JSON-RPC 错误失败**：`RequestError -32603 Internal error: turn failed: llm-deepseek: no API key …`（与 sdk「只在事件里记录失败」不同，**ACP 直接把失败作为 RPC 错误**） |
| `session/cancel` | 接受（1 ms）；本轮无在途工作（prompt 已失败） |
| `session/update` | **0 条**（turn 在产生更新前失败）→ 更新形状未能运行时验证 |
| `session/list` | close 前 `[]`；**close 后返回 1 条** `{sessionId, cwd}` → 关闭时 flush 持久化后即可列出 |
| `session/set_config_option` | 我方传 `value:"deepseek-v4-flash"` 报 `Invalid params: unknown model option` → **必须传编码值** `["deepseek-official","deepseek-v4-flash"]` |
| `session/close` | 3 ms |

### C-2 源码确认的能力与限制（`packages/acp/acp/README.md`）

- **支持**：`session/new` `session/list` `session/resume` `session/close` `session/set_config_option`（model + reasoning_effort）`session/prompt` **`session/cancel` / `$/cancel_request`** `session/update` `session/request_permission`；单连接多会话；持久化 list/resume/close 跨重启；fork 出现在 list/resume（含 `parentSession`），`origin: subagent` 排除。
- **不支持**：`session/load`、删除、fork 操作、额外目录、SSE/ACP-transport MCP、modes、commands、plans、terminals、客户端文件系统操作、**elicitation（用户提问）**。
- **事件保真度**：`updates.ts` 从**已提交**的 DSH 事件派生 `agent_thought_chunk` / `agent_message_chunk` / `tool_call` / `tool_call_update` / usage → **按已提交消息块推送，不是 token 级增量**；raw provider deltas、retry attempts、DSH presentation data **不上线**。
- **图片**：`supportsAcpImagePrompts`（`content.ts:89-104`）要求 `attachments` + `llm` + `attachments.imageLimits.mediaTypes` 含图片 + **`llm.resolveModelInfo(provider, model).inputModalities` 含 `image`**；本轮 `deepseek-v4-flash` 判定为 false → **图片能力取决于具体模型声明**。
- 官方客户端：`@deepseek-ai/dsh-subagent-acp`（npm `next=0.2.2-rc.5`，`latest` 仍是 `0.0.1-rc.1`——同 D-019 陷阱）。

### C-3 判定

- 控制面（取消/列表/恢复/关闭/会话内切模型/权限）**优于方案 A**，且有现成官方客户端，**成本最低**。
- 但**事件保真度不足**：无 token 级流式、无 retry/raw delta、无事件 seq/offset（`hasSeq=false`），且 `promptCapabilities.image=false`（依赖模型声明）、无 elicitation。渲染层当前依赖细粒度事件（增量文本、工具状态、reasoning），改为「已提交块」会显著改变产品体验并需要重写 reducer。
- 未解决项：`session/update` 的实际形状（需一次成功 turn 才能观察）；图片能力在目标模型上的实际取值。
- 对 No-Go 判据的影响：判据 2（取消）**满足**；但会引入「流式体验退化」的新风险，不作为首选。

---

## S2 结论（2026-12-12，阶段 1）

- DSH 版本 / commit：同 S1（npm `0.2.2-rc.5`）
- 执行人：底座集成（自主执行）
- 结论：**Pass（JSONL v4 后端满足「已确认消息零丢失 / 可回滚 / 历史可继续对话」的三项核心要求）**
- 关键证据：
  - 编排脚本 `~/dsh-spikes/S2/s2-probe.mjs`（**必须用 node 运行**：Bun 作为父进程 spawn dsh 会触发 `node-addon-require-builtin unsupported`）；结果 `~/dsh-spikes/S2/run/s2.json`
  - 日志读取器 `~/dsh-spikes/S2/read-log.mjs` + `zstd-bundle.mjs`（由锁定 tag 的 `session-persistence-jsonl/src/zstd.ts` 打包）
  - 源码：`packages/session/session-persistence-jsonl/src/index.ts`、`packages/session/session-checkpoint-policy/src/index.ts`、`packages/core/session/src/repair.ts`、`packages/core/session/src/fork.ts`、`docs/subsystems/persistence.md`

### S2-1 布局与格式（实测）

- `<dshHome>/sessions/<slug(cwd)>/<sessionId>/session.v4.jsonl.zstd`：**拼接 zstd 帧**容器（本次实测 5–6 帧），首帧为 header 行 `{"type":"session","version":4,"id":…,"createdAt":…,"cwd":…,"isSeeded":false,"delegationDepth":0}`，其后每帧一批事件行。
- 同目录 `session.lock`（跨进程内核写锁）；`<dshHome>/storages/session_projcache/sessions/<id>.json`（派生投影缓存）。
- 磁盘上的 18 条事件与线协议收到的 18 条 `session.event` **完全一致**（seq 0…17）。

### S2-2 耐久边界（E1，`kill -9`）

- 在收到 `request/context`（seq 13）后立刻 `SIGKILL` 子进程（退出信号 `SIGKILL`），磁盘日志为 **14 条事件（seq 0…13）**，最后一条正是 `request/context`。
- → **模型请求前缀在派发前已 durable**，与 `session-checkpoint-policy` 的 `afterCheckpoint`（`await ctx.sessions.flush(session)` 后才 `yield* next()`）一致；工具调用在记录 call 之后、执行 body 之前 checkpoint；checkpoint 失败 **fail-closed**（下游 adapter / 工具体不被调用）。
- 实现层：`appendLines()` **写入后立即 `handle.sync()`（fsync）**，失败时 `rollbackAppend()`（`truncate` + `sync`）回滚，避免重复 seq；新建会话用 **temp-write → fsync → `link()` 发布 → 目录 fsync** 保证崩溃可见性。
- → 结论：**在 JSONL provider 上，`append` 即耐久**（seam 文档所说「append best-effort、flush 才是屏障」是**契约层**表述，允许其他后端缓冲；本 provider 不缓冲）。若将来自研 provider，必须自行保证 flush 语义。

### S2-3 崩溃修复（E2，resume）

- 崩溃后 `session/resume` 成功（`{}`），**不重放旧更新（0 条通知）**，日志新增 3 条：`14:step/end`、`15:turn/end`（`data = {"turn":1,"reason":{"kind":"interrupted"}}`）、`16:session/end-seed`。
- → **interrupted turn closers 生效**；`repair.ts` 的 `openTurnClosers` 会为未匹配的工具调用补合成结果，并区分 `TOOL_NOT_STARTED` / `TOOL_OUTCOME_UNKNOWN`，模型可见文案明确要求「不要盲目重试，先确认外部状态」。
- `session/end-seed`（`packages/core/session/src/types.ts:435`、`fork.ts:24`、`index.ts:716-731`）是**种子历史边界标记**，用于区分「已结束生命周期的未匹配开标记」，不是活跃信号。

### S2-4 撕裂尾（E3）

- 把日志文件**截断 25 字节**（制造不完整的最后一帧）→ 读取器得到 `frameCount=4`、`tornStart=13305`、可读 16 条事件。
- 随后 `session/resume` 成功，日志恢复为 `13386 B / 5 帧 / 17 事件 / tornStart=null` → **撕裂尾被丢弃并补齐尾部**（`repair()` = `truncate` + `fsync`）。
- 反例（记录在案）：向文件追加**随机字节**会被判为 `corrupt Zstandard session log: invalid frame magic at byte N`（**损坏**而非撕裂尾）→ 真实磁盘损坏不会被静默吞掉。

### S2-5 单写者（E4）

- 两个进程同时 `session/resume` 同一 session：先者成功 `{}`，后者 `-32603 session "…" is already owned by an active write handle`。
- → 与 `SessionAlreadyOwnedError` 语义一致；**现有 `opencode.db` 的多进程并发写模型必须改造**（server / CLI / desktop sidecar 只能有一个写者）。

### S2-6 源码确认但未运行时验证

- **fork**：`inheritedEventCount` 作为存储元数据随 header 保存（不进可重放日志）；`fork.ts` 在边界后追加 `session/end-seed{inherited:true}`；SDK 协议无 fork 方法（需走 `sessions.fork` / `sessionController.fork`）。
- **格式演进**：`session-format-v0-to-v1`、`v1-to-v2`、`v2-to-v3`、`v3-to-v4` 四个迁移包存在；`session/end-seed` 在 v0→v1 有专门 disposition。
- **读模型**：`session-query-sqlite` 是可丢弃的派生 FTS5 索引（base profile 里 `openAt: never` + `:memory:`）；`session-projection` / `session-projection-cache` 提供投影。
- **删除**：`sessionPersistence` 反射面**没有 delete**（只有 `create/open/stat/list/exists/flush/…`）→ session 删除需自建（必须遵守写锁）。

- 未解决项：fork 与格式迁移的运行时验证；`session-query-sqlite` 的对账（`_reconcile`）行为；自研读模型与 DSH 投影的职责划分。
- 后续动作：阶段 4 设计「JSONL 事件日志为真相源 + 自建派生读模型」，并把 `opencode.db` 现有读模型（列表/搜索/洞察/分享预览）改写为投影。
- 对 No-Go 判据的影响：**判据 3（持久化）不成立**——零丢失（append 即 fsync + 请求前 checkpoint）、可回滚（撕裂尾修复 + 崩溃补 closers + 格式迁移链）、历史可继续（resume 不重放但可继续对话）。

---

## S3 结论（2026-12-12，阶段 1）

- DSH 版本 / commit：同 S1
- 结论：**Pass —— `LlmAdapter` 契约可用「鸭子类型」注册，自建适配器可行（已用假适配器跑通完整 turn）**
- 关键证据：
  - 假适配器插件 `~/dsh-spikes/S1/b/octo-fake-llm/index.js`（纯 ESM，`inject = ['llm','sessionController']`，`ctx.llm.registerAdapter(['octo-fake'], adapter)`）
  - 探针 `~/dsh-spikes/S1/a/s3-probe.mjs` → `~/dsh-spikes/S1/b/probe-s3.json`；原始 S6 探针 `~/dsh-spikes/S1/a/s6-raw.mjs`

### S3-1 适配器契约（实测）

- 注册**不需要** `instanceof LlmAdapter`（`packages/llm/llm/src/index.ts:409-470` 只调用 `providerInfo` / `providerRetryPolicy` 等方法）；必须实现：
  - `providerInfo(provider) → {id, name}`（`id` 必须等于 provider，`name` 非空，否则 `INVALID_ADAPTER`）；
  - `listModels(provider)`（目录驱动入口需要；返回空数组时 GUI 无可选模型）；
  - `resolveModel(provider, model, signal) → LlmResolvedModelInfo`（可带 `context.contextWindow`、`inputModalities`、`reasoning`、`defaultMaxTokens`、`systemPromptUpdate`、`toolUpdate`）；
  - `prepareCall(provider, model, signal) → {model, stream}`；
  - **`stream(options) → AsyncIterable<StreamChunk>`（唯一抽象方法）**，必须遵守 `options.signal`；
  - 可选 `providerRetryPolicy` / `imageRequestPricing` / `imageRequestTarget`。
- `StreamChunk` 联合（`packages/llm/llm/src/types.ts:496-508`）：`block-start{index, blockType}` / `text-delta{index, text}` / `reasoning-delta{index, text}` / `tool-call-delta{index, id, name?, argumentsDelta}` / `block-end{index, block}` / `usage{usage}` / `finish{reason, replayState?}`；`FinishReason` = `stop | tool-calls | max-tokens | aborted{failure} | error{failure}`。
- **实测结果（s3-text）**：完整 turn 成功——`assistant/message`（`content:[{type:'text',text:'OK from fake adapter'}]`，`source:{kind:'model',provider:'octo-fake',model:'fake-1'}`，`usage:{inputTokens:10,outputTokens:20,totalTokens:30}`）→ `step/end` → `turn/end{reason:{kind:'completed'}}`，`session.status` `running → idle`，`session/wait` resolve。
- **实测结果（s3-tool）**：`tool/call{turn,step,callId,name,arguments}` → `tool/result{message:{role:'tool',source:{kind:'tool',callId},toolCallId,content,isError}}` 正常产生；工具真实执行（`working_directory` 返回工作区路径）。假适配器每轮都返回同一 tool call，因此会**无限循环**（`session/wait` 30s 超时）——这本身说明 **turn 结束由模型是否返回非 tool-calls 决定**，Adapter 必须正确映射 `finish.reason`。
- 适配器收到的 `GenerateOptions`（stderr 记录）：`provider/model/reasoningEffort/temperature/maxTokens/system/messages(roles)/tools(names)/signal`；loop 构建的请求**首条为 system role**，工具 schema 完整传入（30 个工具）。
- **每个 provider HTTP 请求必须带 `attributionHeaders()`**（`LlmAdapter` 文档注释）→ 桥接 AI SDK 时需在 fetch 层注入。

### S3-2 对 OctoAgent 的含义

- 现有 `provider/provider.ts`（2629 行）+ `transform.ts`（1369 行）+ 24 个 `BUNDLED_PROVIDERS` 需要被桥接到 `StreamChunk` 语义；**模型目录必须自建**（本 fork 已离线化，构建期快照只含 `w3`，R-05/R-20）。
- `inputModalities` 直接决定 ACP/附件图片能力（`supportsAcpImagePrompts` 读 `llm.resolveModelInfo`）→ 桥接层必须正确声明模态。
- 假适配器证明：**无凭据也能跑完整 turn**，因此阶段 3/9 的 TTFT、工具延迟、压缩、取消测试都可以用 replay/fake 适配器复现（满足 `TEST_PLAN.md` §1 的要求）。

- 未解决项：AI SDK v6 `fullStream` → `StreamChunk` 的完整映射（reasoning、tool-call 增量、usage 口径、prompt cache 字段）；`replayState` 的语义；`toolHistory` / `toolUpdate`（渐进披露）。
- 后续动作：阶段 3 实现 `octo-model` 插件（D-009）。
- 对 No-Go 判据的影响：**判据 4（模型生态）不成立**——适配器是官方扩展点且已实测可注册可流式。

---

## S6 结论（2026-12-12，阶段 1）

- 结论：**Pass —— 会话级取消在 controller 层可用，语义清晰**
- 关键证据：`~/dsh-spikes/S1/a/s6-raw.mjs`（原始 stdio 客户端 + 假适配器慢速流 + 插件内 `ctx.sessionController.cancel`）

### S6-1 实测

| 项 | 结果 |
|---|---|
| 触发 | 插件在**第一次模型流开始后 1200 ms** 调用 `ctx.sessionController.cancel({ sessionId })` |
| 返回 | `[octo-fake] sessionController.cancel -> {"accepted":true}` |
| 效果 | 慢速流（400 字符 / 2 字符每片 / 150 ms）被中断；提交了**部分输出**（`assistant/message` 内容为 14 个字符）；随后 `step/end` → `turn/end`，`reason = {"kind":"aborted","reason":{"kind":"user"}}` |
| 会话状态 | `session.status` `running → idle`；会话仍可继续对话 |
| inbox | `cancel` 使用 `keepInbox: true`（`commands.ts:538`）→ **排队中的用户消息不会被丢弃** |

### S6-2 约束（源码 + 实测）

- **冷 session 不可取消**：`ctx.agents.get(sessionId) === undefined` → 抛 `RemoteError('session/not-found', 'session "…" not found (not attached)')`。
- **subagent 子 session 被拒绝**：`hasApiSessionSubagentOwner` → `apiSessionSubagentOwnershipError`；子 session 必须走 `subagents/interruptByUser`（`packages/subagent/subagent/src/index.ts:503`）。
- **SDK 协议无 cancel**（S1-A）→ 必须由 `octo-runtime` 插件暴露。
- 取消**不是**回滚：已提交的部分输出与工具副作用保留；未完成的工具调用由 `repair` 语义处理（`TOOL_OUTCOME_UNKNOWN`）。

- 未解决项：取消与「审批等待中」「压缩中」「子 agent 运行中」的交互；取消后的重试语义（是否允许自动重试）。
- 后续动作：阶段 2 在 `octo-runtime` 暴露 `cancel`；产品侧定义冷 session 与子 session 的用户可见行为（D-013）。
- 对 No-Go 判据的影响：**判据 2 不成立**（与 S1-B 一致）。

---

## S4 结论（2026-12-12，阶段 1）

- 结论：**降级 —— 压缩能力可映射到 `CompactionEngine`，但选择/裁剪逻辑必须按 DSH 表面模型重写，现有 4.6k 行测试只能作为语义基线**
- 关键证据：`docs/subsystems/compaction.md`；`packages/compaction/compaction/src/index.ts:88-200`；`packages/compaction/{compaction-basic,compaction-tool-result-pruner,compaction-image-offload}`；`packages/session/session-checkpoint-policy`

### S4-1 seam 形状

- `ctx.compaction` 是**抽象 Service**（`class CompactionEngine extends Service`，`constructor(ctx)`，一个 context 只能加载一个实现），三个抽象方法：
  - `compactIfNeeded(agent, trigger, signal)`——`trigger` 为「正常压力」或「provider 确认的上下文溢出」；
  - `compactNow(agent, signal, sourceCommandId?)`——手动压缩，需**先同步开启 idle task**，再选区、写 `compaction/start`；
  - `compactRegion(start, end, agent, signal?)`——按**表面位置**（不是数值 seq 序）强制压缩，两端必须 `toolPairingBalancedBefore/After` 平衡。
- **耐久生命周期**：`compaction/start{turn}`（锁；`turn=null` 表示手动）→ 摘要 → `compaction/summary{summary, rawOutput?, llmStreamCall?, shadowedRange, shadowedSeqs, shadowedTokenCount, provider, model, maxTokens?, usage?}` → 一条带 `surfaceOp:{op:'replace', startSeq, endSeq}` 的 `user/message` → `compaction/end{turn, error?}`。锁包住整个操作，**中途崩溃会留下可检测的孤儿锁**（有 start 无 end）。
- 恢复：事件 `compaction/summary-error`（waterfall）允许在摘要失败时同步记录对已选输入的持久变更后再重试。
- 相关 seam：`ctx.toolResultPruner`（`compaction-tool-result-pruner`）、`compaction-image-offload`（`image/offload` 事件，携带 `seq` + `imageIndexes`）。
- 唯一实现是 `compaction-basic`；`ctx.tokenMeter` 在 `packages/llm/token-meter`。

### S4-2 与 OctoAgent 现状的差距

| 维度 | 现状（`session/compaction.ts` 1684 行 + `overflow.ts` + `compaction-summary.ts`） | DSH 要求 |
|---|---|---|
| 操作对象 | `MessageV2` parts（v1 JSON） | **表面位置 / seq**（`SessionEvent` 派生历史） |
| 写回方式 | 生成新 message/part 行 | `compaction/*` 事件 + 一条 `surfaceOp: replace` 的 `user/message` |
| 并发控制 | 现有锁（内存/表） | 事件日志锁（start/end 配对，孤儿可检测） |
| 摘要调用 | 现有 LLM 调用 | 必须走 `ctx.llm.stream()`，并在 `llmStreamCall: true` 时记录完整 `rawOutput` |
| 边界校验 | 现有规则 | `toolPairingBalancedBefore/After`（工具调用与结果必须成对） |

- 结论：**不是薄包装**。触发策略、选区、裁剪、摘要提示词可以复用思路与参数，但必须在新模型上重写；现有 4.6k 行压缩测试只能作为**语义基线**（等价性需逐条评审）。
- 未解决项：现有「工具结果裁剪 / 图片 offload」与 `toolResultPruner` / `image-offload` 的语义差异；多轮压缩与超限恢复在新模型下的行为。
- 后续动作：阶段 5 实现 `octo-compaction`（`CompactionEngine` 子类），先跑通 `compaction-basic` 再替换（D-010）。
- 对 No-Go 判据的影响：无直接判据；登记为阶段 5 的主要工作量风险。

---

## S5 结论（2026-12-12，阶段 1）

- 结论：**降级 —— 可分发，但存在两个硬约束：Electron 版本不在 DSH 支持指纹内、运行闭包体积远超任务书目标**
- 关键证据：`~/dsh-spikes/S1/a/s5-electron-boot.mjs`（用 Electron 的 Node 启动 DSH）；`packages/desktop/node_modules/electron`（42.0.0）；`~/dsh-spikes/S1/a` 的 `node_modules` 体积测量

### S5-1 Electron 内运行 DSH：**当前不可行**

```text
code: 'Unsupported/no-context'
error: 'unsupported Electron runtime fingerprint: Node 24.15.0, V8 14.8.178.14-electron.0
        (supported Electron versions: 43.0.0, 44.0.0, 44.7.0, 44.11.5, 45.0.0-alpha.6)'
diagnostics: { mode: 'napi', product: 'require-builtin', node: '24.15.0', napi_version: 10,
               platform: 'darwin', arch: 'x64', has_v8_context: false, status: 'Unsupported/no-context' }
```

- Electron 42.0.0 内置 **Node 24.15.0 / V8 14.8.178.14-electron.0**（满足 DSH `engines.node >= 24.9.0`），但 DSH 的 `node-addon-require-builtin`（原生插件加载）**只支持 Electron 43.0.0 / 44.0.0 / 44.7.0 / 44.11.5 / 45.0.0-alpha.6** → **在 Electron 42 的 `utilityProcess` 内无法启动 DSH**。
- `--version` 与 `--dump-config` 可以运行（不加载原生插件），完整 boot 失败。
- 用**独立 Node 24.19.0** 启动则完全正常（本阶段全部探针均如此）。

### S5-2 体积

| 项 | 实测 |
|---|---|
| DSH 运行时闭包（`@deepseek-ai/dsh` + sdk-client + sdk-protocol 的 prod 依赖） | **840 MB（未压缩），601 个包** |
| 最大占用 | `@deepseek-ai/libreoffice-kit-darwin-x64` 163 MB、`libreoffice-kit-wasm` 145 MB、`sherpa-onnx-darwin-x64` 36 MB、`openai` 34 MB、`experimental-inspector` 28 MB、`node-pty` 26 MB、`client-ui-sidebar-documentpreview` 23 MB、`dsh-web-frontend` 20 MB、`sharp-libvips-darwin-x64` 19 MB、`@anthropic-ai/sdk` 14 MB、`@google/genai` 13 MB |
| 冷启动 | dsh 子进程 spawn → `initialize` 完成 **2051 ms**（S1-A） |

- 可裁剪项（profile 层不 insert / disable）：`office-kit` + `tool-office` + `skill-office` + `workspace-dependencies`（约 308 MB）、`web`/前端（约 43 MB）、`experimental-inspector`（28 MB）→ 预计可降到 **~400 MB**；其余为 `@deepseek-ai/dsh` 自身依赖，需上游或自定义打包才能进一步裁剪。
- 任务书第 9 章目标「安装包体积增量 ≤ 150 MB」**当前无法满足**（即使裁剪后仍约 400 MB + 独立 Node ≈ 100 MB）。

### S5-3 结论与后续

- **必须用独立 Node 24 运行时承载 DSH 进程**（普通子进程，不是 `utilityProcess`），除非升级 Electron 到 44.x。
- profile 依赖安装需要 pnpm（已验证 `corepack pnpm@11.28.5 add file:…`）；分发时应**预装 profile 的 `node_modules` 并随包携带**，避免用户机器上跑 pnpm。
- 原生模块：`native/system`（BSD-3-Clause）平台包 `darwin-arm64/darwin-x64/linux-arm64/linux-x64`；本机只验证了 **darwin-x64**（R-33）。
- 未解决项：ARM64 / Windows 的实际运行与签名公证（需 CI/专用机器）；裁剪后的实际体积；Electron 升级到 44.x 的桌面端回归成本。
- 对 No-Go 判据的影响：**判据 1 不能判定为「不成立」**——存在两个硬约束（Electron 42 不受支持、体积超目标），需要在阶段 8/9 解决或由产品接受（见 D-011）。

---

## 汇总门禁表（阶段 1 出口）

| Spike | 结论 | 对 No-Go 判据的影响 | 后续动作 |
|---|---|---|---|
| S1 集成形态 | **Pass**（A/B/C 三形态实跑；**D-007 选 B**） | 判据 2：**不成立**（B/C 均有取消） | 阶段 2 实现 `octo-runtime` 插件 |
| S2 持久化选型 | **Pass**（E1 耐久 / E2 崩溃修复 / E3 撕裂尾 / E4 单写者；**D-008**） | 判据 3：**不成立** | 阶段 4 迁移器 + 自建读模型 |
| S3 模型适配 | **Pass**（假适配器跑通完整 turn 与工具路径；**D-009**） | 判据 4：**不成立** | 阶段 3 实现 `octo-model` |
| S4 压缩实现 | **降级**（需按表面模型重写；**D-010**） | 无直接判据；阶段 5 主要工作量风险 | 阶段 5 先跑通 `compaction-basic` 再替换 |
| S5 Electron 打包 | **降级**（Electron 42 不受支持 + 体积 840 MB；**D-011**） | 判据 1：**未判定**（两个硬约束） | 阶段 8/9：独立 Node 分发、裁剪体积、CI 补 ARM64/Windows |
| S6 取消与恢复 | **Pass**（`cancel → accepted`，`turn/end{aborted,user}`，部分输出保留，inbox 保留；**D-013**） | 判据 2：**不成立** | 阶段 2 暴露 cancel；产品定义冷 session / 子 session 行为 |

**阶段 1 自主评审（2026-12-12）**

- 结论：**降级继续**（不终止）。S1–S6 全部完成并留有可复现证据；附录 C 五条判据中 2/3/4 **不成立**，5 **暂不成立**（待阶段 6 安全评审），1 **未判定**。
- 依据：见各 spike 结论与 `INTEGRATION_ADR.md`；关键决策 D-007（方案 B）、D-008（JSONL 真相源）、D-009（自建模型适配器）、D-010（自建压缩引擎）、D-011（独立 Node 分发）、D-013（取消语义）。
- 遗留风险（进入阶段 2 时必须携带）：
  - **R-33 / 判据 1**：本机仅 darwin-x64；ARM64 与 Windows 无证据；Electron 42 不在 DSH 支持指纹内 → 必须独立 Node 分发；
  - **体积**：DSH 闭包 840 MB（裁剪后 ~400 MB）+ Node ≈100 MB，超出任务书 ≤150 MB 目标 → 需产品接受或阶段 8/9 进一步裁剪；
  - **C4 审批通道**未运行时验证（`bash` 在 `workspace-write` 下未触发审批）→ 阶段 6 必须构造必然审批的操作；
  - **C6 动态工具注册**需重启（与现状一致）；
  - **C7 MCP OAuth** 需自建；
  - 方案 B 的控制面通道形态（i / ii）留到阶段 2 定稿。
- 不在本阶段处理：DSH 上游 PR、Electron 升级、turbo/CI 改造。

---

## M16 Spike 任务卡(S-M16-1,任务书 V1.1 T1)

### S-M16-1 结论(2026-12-28)

- DSH 版本 / commit:`@deepseek-ai/dsh@0.3.0-rc.2`(pristine npm,`~/octo-dsh-runtime`;manifest 聚合 `72572de5…`)
- 执行人:Agent(M16-T1 S1,自主)
- 结论:**Pass——首选形态成立,无需降级**。Plan 批准的全部素材都已在四个公开面上,不需要 DSH 配合任何新接口。
- 关键证据(`packages/opencode/test/runtime/m16-t1-s1-plan-approval.integration.test.ts`,真实 DSH + mock provider,2 pass):
  - plan 模式经命令面 `/plan` 进入,事件面出现 `plan/mode {active:true}`;模型工具列表新增 `exit_plan_mode`;计划参数须为 `#` 标题开头的 markdown(DSH 校验)。
  - `exit_plan_mode` 触发 **`user-question/ask`**(stdio 协议,initialize 已声明 `capabilities.userQuestions`):载荷 `{requestId, sessionId, questions:[{id:"plan-review", header:"Plan review", question:"Approve this plan and leave plan mode?", detail:<计划全文>, options:[Approve / Keep planning], intent:{kind:"plan-review", approve:"Approve", callId}}]}`——**结构化、含计划正文与工具 callId 关联**。
  - 批准:应答 `{selected:["Approve"]}` → 工具结果 `"Plan approved — plan mode exited; carry out the plan starting with your next step."`,回合结束;模式关闭在下个模型步生效(projection `active` 在本回合末仍为 true,`plan/mode` 事件仅有进入一条)。
  - 修改意见:custom 文本应答 → 工具结果错误 `"The user chose to keep planning; their feedback: <用户原文>"`(`PlanModeError/PLAN_REVISION_REQUESTED`)回流模型;plan 模式保持 active。
  - 驳回:`{cancelled:true}` → `"The user dismissed the plan review to reply in their own words; plan mode remains active."`,回合结束。
- **隔离层缺口(T1 实现清单)**:
  1. `Questions.request` 的产品 Info 映射**丢弃了 DSH 问题的 `id` 与 `intent`**——前端目前只能按文本识别 plan-review;桥需保留 `intent`(kind/approve/callId)透传到产品 Question 模型与 SSE;
  2. 批准/修改/驳回全部可复用既有 question 应答通道,无需新增控制面路由(任务书 D2 的"首选控制面原语"修正为"question 通道 + intent 透传");
  3. 陈旧保护天然存在:question 已被解析/驳回后 reply 无效(Question 服务 deferred 语义),revision 即 requestID + callId。
- 附带发现(测试脚手架,非产品缺陷):adapter 层裸 `submit` 不落 session 映射(生产走 session-view 会落),问题桥因此 MISS→自动驳回;spike 测试显式 upsert 映射,并复用 m15-t7 的 runtime 冷重启模式隔离跨会话干扰。
- 未解决项:plan projection 的 `pending` 字段语义未深究(本探测中恒为 false);T3 的 board 变更 hook 探测未做(列 T3 批次)。
- 后续动作:T1 按"intent 透传 → NativePlanReview"实现(责任:M16;入口:任务书 V1.1 T1)。
