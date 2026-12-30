# 合入 origin/dev（2026-12-30）后 DSH 底座功能影响分析

- 分析日期：2026-12-30
- 当前分支：`exp/harness-base-switch` @ `61b20108d`
- 本次 dev 合入：`56b3c3bcf`（父提交 `904fe55aa`（DSH 分支）+ `3d7ea3d90`（origin/dev））
- dev 侧上一次被逐项验证过的同步点是 trial merge `0f9721858`（基于 `origin/dev@876429e37`，2026-12-20）。本次 dev 比 trial 新约 10 天，新增 300+ 提交，所以不能直接沿用 M11-A-4/A-5 的结论。

> **实施状态（2026-12-30 晚）**：已按建议顺序完成 §2–§5 的隔离层修复并补测试（人工「继续生成」、DSH Insight outputs 工作目录、定时 Insight 上下文/MCP 资源采集/交付副本、模型用量上报、模型状态跟踪）；dev 原有的「非人工断流自动续跑」仍只在 legacy `SessionPrompt` 中，DSH 侧本次只保证人工继续与计划恢复。实施明细与验证见 §12。

## 0. 结论摘要

1. **DSH 桥接层本身没有被合并破坏。** `packages/opencode/src/runtime`、`packages/octo-*` 在 `904fe55aa -> 56b3c3bcf` 之间零改动；合并结果保留了 `schedule/worker.ts`、`session` handlers、`global` SSE（EventReplay + pending ask 重播）、`artifact.recursive_limit`、perf opt-in 等 DSH 分支。M16 Plan review / M17 插件页的代码与测试随 `61b20108d` 保留。
2. **风险集中在 dev 新增能力只接入了 legacy（in-tree）执行链路，DSH 路径静默缺失。** 按优先级：
   - P0：`session.continue`（手动「继续生成」/自动续跑/断线重连恢复）在 DSH 会话上必然 404/400；UI 却对 DSH 会话展示该入口。
   - P0：Insight 定时任务的**交付目录指令、文件卡片补存、MCP 资源下载、个人助手推送**只存在于 legacy `SessionPrompt` 路径；DSH 调度分支在 `runBackgroundEntry` 后直接 `return`，这些新能力全部不生效。更底层地，DSH 的 `octo_insight` 会话没有 legacy `OctoSessionWorkdirPlugin` 的 outputs 工作目录重定向，原生 write/edit/bash 默认写项目根目录，本次 dev 依赖 outputs 契约的新功能会被进一步放大成文件漏推/产物找不到。
   - P1：模型调用**用量上报**只挂在 `session/llm.ts`；DSH 走 `runtime/model-bridge.ts` 自己的 `streamText`，不会上报。
   - P1：模型**闲忙/首 token/速度**跟踪同样只挂在 legacy LLM 路径；DSH 真实调用不进入 `ModelStatus.track`。
3. **两处 trial 已验证的合并适配没有随本次合入带进来，本轮已补回：**
   - `m8-b10-event-order.test.ts` 未过滤 dev 新增的 `model.status.snapshot` → 合入后该用例稳定失败；已按 `844458da4` 过滤为会话事件，修复后 4 pass / 0 fail。
   - `packages/desktop/tsconfig.json` 的 `paths`（`ae354b187`）缺失 → clean worktree / CI 的 desktop typecheck 可能因项目引用把 app 源码拉进 desktop program 而失败；已补回并复跑通过（本次主工作树原已通过，有 .ts-dist）。
4. 既有且已知、与本次合入无关：Studio board 的 SQLite FK（D-R165-1，用户明确不做）；M14 `ctx.inject` 后，无 DSH 环境时部分 runtime 测试 stub 不完整（本机 64 个失败）。

## 1. 本次实际合并范围与验证口径

### 1.1 合并拓扑

```
61b20108d  Merge origin/exp/harness-base-switch (M16/M17/M14…) into exp/harness-base-switch
├─ 56b3c3bcf Merge origin/dev (3d7ea3d90) into exp/harness-base-switch
│  ├─ 904fe55aa 之前 DSH 分支 HEAD（M15 收口后）
│  └─ 3d7ea3d90 origin/dev
└─ 663445599 M16/M17（PR #1395）
```

- origin/dev 在分析时仍为 `3d7ea3d90`（`git ls-remote` 核对）。
- trial merge 的三个提交（`0f9721858`、`e39a48aeb`、`844458da4`、`ae354b187`）**都不是** `61b20108d` 的祖先，属于另一条本地分支 `exp/m11-a3-trial`。

### 1.2 已验证项

| 验证 | 结果 |
| --- | --- |
| `packages/opencode` `bun typecheck` | exit 0 |
| `packages/app` `bun typecheck` | exit 0 |
| `packages/desktop` `bun typecheck` | 修复 tsconfig paths 后 exit 0（§7） |
| `test/model-status` + `test/session/continue.test.ts` | 285 pass / 0 fail |
| `test/runtime/m8-b10-event-order.test.ts` | 修复前 **3 pass / 1 fail**（`Received "model.status.snapshot"`）；修复后 **4 pass / 0 fail**（§6） |
| `test/runtime` 无 DSH 环境 | 591 pass / 353 skip / 65 fail（其中 64 为既有 stub/环境类，B-10 为本次合入引入） |
| `test/runtime` 真实 DSH 0.3.0-rc.2 全量（B-10 修复后） | **807 pass / 9 skip / 71 fail**（887 tests / 141 files，783.75s）——与 M16 记录的本机 72 项环境基线求差后无新增失败（§8） |

环境：Bun 固定 `1.3.13`（`~/.bun/install/cache/@oven/bun-darwin-aarch64@1.3.13.../bin/bun`）；Node `24.22.3` 使用 `packages/desktop/runtime/node/bin/node`；DSH 0.3.0-rc.2 使用 `.tmp/dsh03/.../dsh/lib/bin.js`。

## 2. P0：DSH 会话的「继续生成 / 自动续跑」不可用

### 证据

dev 在 trial 之后新增了 `session.continue`（`7cb313a8d`，2026-12-22），以及自动续跑/流断恢复（`6a43ac47b`、`d63d97ce9`、`819067899` 等）。这些提交只改了 legacy `SessionPrompt` / `SessionProcessor` / 消息表。

合并后的两个后端端点都没有 DSH 分支：

- `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts:840-854`
  ```ts
  const continueSession = Effect.fn("SessionHttpApi.continueSession")(function* (ctx) {
    ...
    yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    ...
    const messages = yield* session.messages({ sessionID: ctx.params.sessionID })
    ...
    return yield* promptSvc.continue(...)
  })
  ```
- `packages/opencode/src/server/routes/instance/session.ts:1665-1690`（Hono 栈），同样先 `session.get` / `session.messages` / `prompt.continue`。

DSH 会话只存在于 `RuntimeSessionMap` + DSH 事件日志，不在 legacy `SessionTable`，所以 `session.get` 对未物化/DSH 会话返回 404（已物化的会话在 legacy 表也没有行）。另外：

- `packages/app/octoapp/pages/make/index.tsx:7164-7189`、`pages/insight/index.tsx:2700-2718` 无条件调用 `sdk.client.session.continue`；
- 但 `packages/app/octoapp/utils/runtime-capability.ts:21-29` 的 `RUNTIME_UNSUPPORTED_OPERATIONS` 没有 `session.continue`，服务端 `runtime/capability.ts` 矩阵也没有该行；
- dev 的自动续跑、流断重连只存在于 `session/processor.ts` / `session/prompt.ts`，DSH 使用 DSH 自己的 agent loop，不会触发。

### 实测形态

对 DSH 会话点击「继续生成」会得到 404/400（`session not found` / `Session has no messages`），前端 catch 后提示「继续生成失败」。dev 新增的 `SessionRecoveryNotice` / 恢复提示对 DSH 会话仍会显示按钮（`insight-turn.tsx:3380` 附近无条件渲染），构成可复现的错误入口。

### 修复方案

1. **最小止血（应立即做）**：把 `session.continue` 标记为 DSH 不支持，并在 UI 隐藏入口。
   - `runtime/capability.ts` 增加 `"session.continue": "unsupported"`；
   - `app/octoapp/utils/runtime-capability.ts` 同步加入镜像；
   - `make/index.tsx` / `insight/index.tsx` 的 `continueSession` 在 `isRuntimeSession` 时直接 `return`（或显示「DSH 会话请直接重新发送」）；
   - `SessionRecoveryNotice` 由调用方按 runtime 能力传入 `onAction={undefined}`。
2. **完整修复（推荐）**：在 `runtime/session-view.ts` 增加 `continueRuntimeSession(octoSessionID)`：
   - 读 DSH 事件投影（`getRuntimeSessionMessages` / `readRuntimeMessages`）；
   - 用 `SessionContinue.resumable(messages)` 判断；
   - 不可续跑直接返回最后一条；
   - 可续跑则用 `promptRuntimeSession` 提交恢复指令（按最后一条用户消息的模型路由），返回投影后的 assistant 消息。
   - 两个 HTTP 后端在 `runtimeEnabled() && isRuntimeSession(id)` 时先走该函数，再 fallback legacy；
   - 若要复刻 legacy 的「隐藏合成轮」：给恢复消息加一个产品标记（如固定前缀/元数据），在 `runtime/memory.ts` 的 `toWithParts` 对该标记的 `user/message` 生成 `synthetic: true`、`metadata.continue_recovery = true` 的文本 part，并让现有 `visible-message.ts` 隐藏它；否则用户会看到一条显式的「继续执行」用户消息。
3. **自动续跑**：DSH 侧需要独立的恢复编排（事件桥识别 turn 结束且 `interrupted`/失败 → dispatch/恢复服务提交续跑提示），或明确将自动续跑标记为 DSH 不支持、只保留手动重新发送。不要复用 legacy `SessionProcessor` 的 `autoContinueAttempts`。
4. **测试**：mock provider 返回中途失败/断流 → `POST /session/:id/continue` 在 DSH 模式下返回 assistant 且 DSH 日志新增一轮；同时补 UI 可见性测试。

## 3. P0：Insight 定时任务的新交付链路在 DSH 调度路径不生效

### 3.1 更底层：DSH 会话缺少 Insight 工作目录重定向

在讨论定时交付前，先确认一个被本次 dev 新功能放大的既有 DSH 缺口：

- legacy 通过内建插件 `OctoSessionWorkdirPlugin`（`packages/opencode/src/agent/octo-session-workdir.ts`）在 `experimental.chat.system.transform` 与 `tool.execute.before` 里把 `octo_insight` 会话树的 `write`/`edit`/`read`/`glob`/`grep`/`bash` 默认基准重定向到 `.octo/<rootSessionID>/outputs/`；文件管理面板只读这个目录。
- DSH 会话的 `write`/`edit`/`bash` 是 DSH 原生工具，不经过 host 的 `Plugin` hooks（host tool bridge 只暴露 `websearch`/`extract_document`/`load_components_docs`/`internel_style_template` + plan tools，见 `runtime/tool-bridge.ts:55`、`runtime/service.ts:1018`）。
- `src/runtime` 没有任何 `setWorkingDirectory(...outputs)` 调用；`runtime/adapter.ts:464` 虽然暴露了 `session/working-directory/set` / `get`，但全仓库没有生产调用。
- 因此 DSH 的 `octo_insight` 会话（包括定时任务）默认写项目根目录，而不是 `.octo/<session>/outputs`；这与 legacy 语义不一致，且直接破坏文件管理面板、会话产物卡片、个人助手 WeLink 推送所依赖的目录契约。

建议把「何时把 DSH 会话的工作目录设为 outputs」纳入隔离层：

1. 在 `runtime/session-view.ts` / `runtime/control.ts` 增加 `setRuntimeWorkingDirectory(octoSessionID, path)`（走 `adapter.ts` 已有的 `session/working-directory/set`）；
2. 在 `createRuntimeSession` / 首次 prompt 时，如果该会话树的根 agent 是 `octo_insight`，将根与所有子会话的 working directory 设为 `path.join(directory, ".octo", rootOctoSessionID, "outputs")`（先 mkdir；注意 `working-directory/set` 在 live session 上的可用性与 resume 冲突，需要像 M10-A-1 一样在 resume/ensureLive 之后设置，不能运行时停在旧 cwd）；
3. 同时把 DSH 的 prompt context 里的 `Working directory` 声明改成 outputs 路径（legacy 插件是声明层 + 执行层双层，DSH 只有 DSH 自己的 working-directory 语义，要实测 DSH 系统提示是否随之变化）；
4. 加一个真实 DSH 测试：`octo_insight` 会话让模型 `write("a.md")`，断言落盘在 `.octo/<rootSessionID>/outputs/a.md`；子会话写入也落在根会话 outputs。

### 3.2 dev 新增交付链路的证据

dev 在 2026-12-28 新增（trial 之后）：

- `schedule/insight-delivery.ts`：`deliverInsightCards`（读取会话消息中的 `write`/`edit` tool part，复制 HTML/MD 到 `.octo/<session>/outputs`，回写 part metadata，再调用 `deliverResources`）。
- `schedule/insight-resources.ts`：`captureScheduledResources`（MCP `resource_link` 采集）。
- `schedule/worker.ts:230` `insightRunSystem(...)`（给定时 Insight 注入本次交付目录和执行说明）。
- 采集入口只在 legacy `session/prompt.ts:7,1087`：`captureScheduledResources(ctx.sessionID, key, result)`。
- `deliverInsightCards` 依赖 legacy `sessions.messages()` / `sessions.updatePart()`（`insight-delivery.ts:90-154`），返回 `MessageV2.ToolPart`。

合并后的 `schedule/worker.ts` DSH 分支（`:268-283`）：

```ts
if (runtimeEnabled()) {
  const parts = yield* services.prompts.resolvePromptParts(row.prompt)
  const created = yield* Effect.promise(() => runBackgroundEntry({ ... }))
  yield* recordSession(created.sessionID as unknown as SessionID)
  return
}
```

直接 `return`，因此以下 dev 新增逻辑只在 legacy 分支（`:290-336`）执行：

- `insightRunSystem(session.directory, session.id)`（`:317`）注入交付目录说明；
- `scheduledResources.set(...)` / `deliverInsightCards(...)`（`:326-335`）；
- `resolvePromptParts(row.prompt, { agent: row.agent })` 的 agent 化解析（DSH 分支未传 agent）。

同时 DSH 的 MCP 工具结果走 `runtime/mcp-bridge.ts` + `tool/result` 事件，不经过 `session/prompt.ts`，所以 `captureScheduledResources` 永远不会采集 DSH 的远程资源。

### 影响

- DSH 下由 `octo_insight` 定时任务生成的文件不会按 dev 新规则自动补存到交付目录，也不会把卡片 `metadata.filepath` 改到交付副本；
- `personal-assistant.ts`（WeLink 推送，`d4c83c4d3`、`0b1826a64`、`8f5b96250`）读取交付件时缺文件/漏推送；
- MCP 返回的 `resource_link` 不下载，个人助手/会话里缺附件；
- DSH 执行的模型仍然可能把文件写到任意工作区位置，因为没有交付目录指令。

### 修复方案

1. **交付目录指令先补上（低风险）**：
   - 给 `runtime/entry.ts` 的 `EntryPromptInput` 增加可选的 per-session 上下文（如 `context?: (sessionID: string) => string | undefined`）；
   - `promptRuntimeSession` 增加可选 `context`，在真正选中的 runtime 上调用 `control.setContext(dshSessionID, text)`，并 `finally` 清空；
   - `worker.ts` DSH 分支传入 `row.agent === "octo_insight" ? insightRunSystem(state.directory, id) : undefined`；
   - `resolvePromptParts(row.prompt, { agent: row.agent })` 与 legacy 对齐。
2. **让交付层与引擎解耦**：
   - 抽出 `ScheduleDelivery` port：`readAssistantParts(sessionID)`、`copyCard(...)`、`patchToolPart(sessionID, partID, metadata)`；
   - legacy 实现就是现有 `sessions.messages/updatePart`；
   - DSH 实现从 `toWithParts` 投影读取，回写用 `runtime/overlay.ts` 的 overlay（当前 overlay 只支持 delete/editText/revert，需要扩展 metadata overlay 或让卡片渲染直接回退到 `.octo/<session>/outputs` 扫描），**不要把 DSH 消息写进 legacy 表**。
3. **MCP 资源采集**：在 DSH `tool/result` 事件投影或 `runtime/mcp-bridge.ts` 的结果回传处，根据 DSH session → product session 映射调用 `captureScheduledResources`；注意只在 `scheduledResources` 命中的会话里采集，并保留现有 URL/大小/名称校验。
4. **测试**：DSH + mock provider 的定时 Insight 运行，断言：交付指令到达模型 system/context、HTML 文件进入 `.octo/<session>/outputs`、个人助手推送列表包含该文件、`resource_link` 被下载；无 DSH 时也应保留现有 legacy worker 测试。

## 4. P1：DSH 模型调用缺用量上报（dev 新功能）

### 证据

- `packages/opencode/src/session/llm.ts:888-905` 对 `finish-step` 调用 `ModelUsageReport.reportModelUsage({ requestId: response.id, provider, modelId, totalTokens, durationMs })`。
- DSH 模型调用走 `packages/opencode/src/runtime/model-bridge.ts:501` 自己的 `streamText`，`:536` 消费 `result.fullStream`；该文件没有 `ModelUsageReport` 引用。
- `grep ModelUsageReport` 全仓库只有 `session/llm.ts` 一处调用；desktop `OCTO_MODEL_USAGE_URL` 已注入（`packages/desktop/src/main/server.ts`）。

### 影响

DSH 会话的模型调用不会上报 token 用量；`reportModelUsage` 相关统计/接口在 DSH 模式下恒为空（dev 的 `199238f22`、`9cc4a8468` 等提交对 DSH 用户静默无效）。非错误、但会影响用量统计与后续计费口径。

### 修复方案

在 `model-bridge.ts` 的 `for await (const part of result.fullStream)` 中：

- 记录 `start-step` 的时间；
- 在 `finish-step` 时读取 `event.response?.id` 与 `event.usage`（与 `StreamChunkMapper` 中 `normalizeUsage` 同源），按 legacy 相同公式计算 `totalTokens`，调用 `ModelUsageReport.reportModelUsage`；
- `durationMs = Date.now() - stepStartedAt`；
- `maxRetries: 0` 已设置，无需处理重试；
- 只对带有非空 `response.id` 的 step 上报，保持与 legacy 一致。

建议抽成纯函数（例如 `modelUsageFromStep(event, model)`）做单测，覆盖缺 `response`、缺 `usage`、`totalTokens` 缺省由 input+output 计算等情形。

## 5. P1：DSH 调用不进入模型状态跟踪（闲忙 / 首 token / 速度）

### 证据

- legacy：`agent/agent.ts:1156`（子任务）、`session/llm.ts:812` `begin`、`:845` `sent`、`:914` `firstToken`、`:783` `end`、`:808` `attemptFailed`。
- DSH：`runtime/model-bridge.ts` 只有 `streamText`，没有 `ModelStatus.track.*` 调用；`grep ModelStatus` 在 `src/runtime` 无命中。
- `model-status` 的健康探测仍会发 `model.status.snapshot`（所以 UI 的可用性、探针、refresh 可用；这也是 §6 B-10 测试收到额外事件的原因），但真实 DSH 请求不会产生 busy/first-token/speed 样本。

### 影响

dev 的「模型闲忙状态感知」中依赖真实请求的部分（busy 指示、首 token 延迟、速度样本、失败/取消归因）在 DSH 模式下不准确或恒 idle；该问题在合入前已存在于 DSH 路径，但本次 dev 又加强了这套逻辑（`4a0a26ca2`、`776bf812a`、`eb70fec10` 等），DSH 侧仍然完全吃不到。

### 修复方案

在 `model-bridge.ts` 围绕 `streamText` 加与 legacy 对称的跟踪：

- 每次模型请求生成 requestID（或复用 `response.id` 作为 requestId——注意 `begin` 需要在响应前调用，可先本地生成，end 时用 response id 关联）；
- `ModelStatus.track.begin({ requestID, sessionID: body.sessionId, providerID, modelID, kind, speedKind, performanceEligible }, instanceCtx)`；
- 发出请求后 `sent`；首个非空 `text-delta`/`reasoning-delta` 调 `firstToken`；结束（成功/取消/失败）在 finally 中调 `end`，异常调 `attemptFailed`；
- 需要拿到 `instanceCtx`（`WithInstance.provide` 内），注意不要跨实例泄漏；
- 不要把它塞进 DSH 内部（边界宪章：DSH 零改动，只改隔离层）。

## 6. 合并回归（已修复）：B-10 事件顺序测试被 dev 的 `model.status.snapshot` 打断

### 证据

- 当前 HEAD 实测：
  ```
  (fail) M8 B-10 real publish path > a commit batch is fully on the bus before the next publish of the session
  Expected: "todo.updated"
  Received: "model.status.snapshot"
  ```
- 原因：`packages/opencode/test/runtime/m8-b10-event-order.test.ts:157-161` 直接断言 `seen` 的最后一条是 `todo.updated`，而 dev 的 model-status 会在同一全局总线发布 `model.status.snapshot`（M11-A-4 已观察到该事件）。
- 该修复已存在于 trial 分支 `844458da4`，但**不在** `61b20108d` 中。

### 修复

按 trial 的修复，只比较会话发布相关事件：

```ts
const order = seen
  .map((event) => event.type)
  .filter((type) => type === "message.part.updated" || type === "todo.updated")
```

这不是产品 bug，但属于本次合入相对 trial 验证基线的真实回归；本轮已修改该测试并复跑，`4 pass / 0 fail`。

## 7. 合并回归（已修复）：desktop clean-worktree typecheck 适配未带入

### 证据

- trial `ae354b187` 给 `packages/desktop/tsconfig.json` 增加了：
  ```json
  "paths": {
    "@opencode-ai/app": ["../app/node_modules/.ts-dist/src/index.d.ts"],
    "@/*": ["../app/node_modules/.ts-dist/octoapp/*", "../app/node_modules/.ts-dist/src/*"]
  }
  ```
- 当前 `61b20108d` 的 desktop `tsconfig.json` 没有该字段；本次主工作树 `bun typecheck` exit 0 是因为 `packages/app/node_modules/.ts-dist` 已存在。clean checkout / CI 先跑 desktop typecheck 时，project reference 会把 app 源码拉进 desktop program，与 Electron 全局类型冲突（`Window.api`/`ElectronAPI`、`fetch.preconnect`）且 `@/*` 无映射。
- 根因/验证见 M11-A-5 §9、`ae354b187`。

### 修复

已把 4 行 `paths` 补回 `packages/desktop/tsconfig.json`，保留 `references` 以保证 app 声明构建顺序；本轮复跑 `packages/desktop` `bun typecheck` exit 0。完整 clean worktree（删除 `packages/app/node_modules/.ts-dist` 后）仍需 CI/新 clone 复验。

## 8. 真实 DSH 0.3 全量回归结果

命令（`packages/opencode`）：

```bash
OPENCODE_RUNTIME=dsh \
OCTO_DSH_BIN=<repo>/.tmp/dsh03/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js \
OCTO_NODE_BIN=<repo>/packages/desktop/runtime/node/bin/node \
OCTO_TOOL_BRIDGE_TEST=1 \
bun test test/runtime --timeout 300000
```

**结果（B-10 修复后）：807 pass / 9 skip / 71 fail**（887 tests / 141 files，783.75s）。

- 本机基线参考：M16 记录（2026-12-28）本机 DSH 0.3/0.4 有 72 个与版本无关的环境类失败（878 tests / 135 files）。本次 71 项失败全部落在 M16 记录的同一批本机环境/测试 stub 类别内（M10-C-4 S1 / M11-B-3 / M13 queue / M9-16 / M10-A-7 / M10-C-6 / M10-C-3 的 DSH 测试 stub 与 manifest 校验等，详见 M16 记录）；与基线 72 项的差值对应已修复的 B-10，**未观察到 dev 新增能力相关失败**。
- 结论：**本次 dev 合入在真实 DSH 0.3 的 runtime 测试中只引入/暴露了 B-10 这一项确定性回归，已修复**；其余失败属于既有本机环境/测试问题。之前 M14 `ctx.inject` 造成的 64 个无-DSH 环境失败仍存在（测试 stub 问题，见 §10），与本次合入无关。

## 9. 未受本次合入影响 / 已核对保留的 DSH 能力

| 能力 | 核对结论 |
| --- | --- |
| `packages/opencode/src/runtime/*`（60+ 文件） | `git diff 904fe55aa 56b3c3bcf -- packages/opencode/src/runtime` 为空 |
| `packages/octo-runtime` / `octo-model-bridge` / `octo-mcp-bridge` / `octo-tool-bridge` / `octo-agent-*` | 本次 dev 合并无改动；仅 `61b20108d` 带来 M17 对 `octo-runtime/index.js`、`runtime/control.ts`、`runtime/profile.ts` 的增量 |
| 全局 SSE 回放 | 采用 dev `EventReplay` + `Last-Event-ID`，保留 `emitPendingAsks` / pending question 重播（`server/routes/global.ts:180-182`、`httpapi/handlers/global.ts:74-78`） |
| Artifact 递归扫描上限 | dev `artifact.recursive_limit` + DSH 分支双端使用（`config.ts:178`、`artifact-shared.ts:106`） |
| 定时任务 DSH 主路径 | 保留 `runtimeEnabled()` 分支、`Approvals.registerPolicy`、超时 abort（`schedule/worker.ts:268-283`、`runtime/entry.ts`） |
| 权限自动审批/会话级审批 | dev 为客户端状态（`context/permission.tsx`、`permission-auto-respond.ts`）；DSH approval 仍走 `runtime/approval.ts` + agent ruleset，legacy permission 表结构变更不涉及 DSH |
| Memory 自动读取放行 | dev 写在 `agent/agent.ts` 的 permission ruleset；DSH `runtime/approval.ts` 会合并 `agent.permission`，该规则对 DSH 生效 |
| `octo_insight` 内置 MCP 绑定 | dev 改 `agent.ts` 的 `mcp` 字段；DSH `runtime/mcp-bridge.ts:368-382` 按 Session 的 governed agent 读取 `Agent.Info.mcp`，绑定对 DSH 生效 |
| Fork 带 title / before | dev 新增参数；DSH handlers 已 fork 后 `renameRuntimeSession` 并支持 `before`（`session-view.ts` `forkRuntimeSession`） |
| M16 Plan review / M17 插件页 | `61b20108d` 的文档验收记录显示合入后已做实机冒烟；本次 typecheck 全绿 |

## 10. 已知、与本次合入无关的遗留

1. Studio board / board 会话 FK（D-R165-1）：用户明确不做；DSH 下依赖 SQLite session 行的 Studio 用例仍失败。
2. 无 DSH 环境跑 `test/runtime` 时有 64 个失败：M14 给 `octo-runtime/index.js` 加了 `ctx.inject(['systemPrompt'], ...)`，但若干集成测试自建的 fake ctx 没有 `inject` 方法。该问题在合入前（`904fe55aa`）已存在，不是 dev 新引入；修复方向是让 fake ctx 提供 `inject`/`systemPrompt` stub，或让这些 DSH 场景测试正确 skip。
3. trial 分支并非本分支祖先：本次合入原本没有使用 trial 的最终修复（`844458da4`、`ae354b187`），这两项已在本轮 §6/§7 补回；其余 trial 冲突解法（EventReplay + pending ask、schedule worker DSH 分支、artifact recursive limit、perf opt-in、fork title 等）经核对已由本次合入的冲突解决保留。

## 11. 建议执行顺序

1. ~~补 §7（desktop tsconfig paths）与 §6（B-10 测试过滤）~~ —— 本轮已完成并复测。
2. ~~给 `session.continue` 加 capability 门控~~ —— 本轮改为直接实现 DSH continue（`overlay`），无需隐藏入口。
3. ~~实现 §2 的 DSH continue~~ —— 人工继续已实现并做真实 DSH 集成测试；dev 的通用「非人工断流自动续跑」仍未移植，保留为后续项（见 §12）。
4. ~~先补 DSH Insight 会话的 outputs working-directory（§3.1），再做 §3 的 DSH 定时 Insight 交付指令与交付层解耦~~ —— 本轮已实现。
5. ~~实现 §4 用量上报；§5 模型状态跟踪~~ —— 本轮已实现。
6. 用真实 DSH 0.3.0-rc.2 对 `test/runtime`、`test/server`（DSH 模式）、`packages/app`、`packages/desktop` 做基线对比回归（本轮已跑 typecheck、定向集成、部分全量；完整矩阵可在合入前再跑一遍）。


## 12. 本轮实施结果（2026-12-30）

### 12.1 DSH session.continue（§2）

- 新增 `packages/opencode/src/runtime/continue-recovery.ts`：恢复提示词与私有标记、投影剥离函数。
- `packages/opencode/src/runtime/session-view.ts` 新增 `continueRuntimeSession`：读 DSH 投影消息 → `SessionContinue.resumable` → 用 `promptRuntimeSession` 提交恢复提示（按最后用户消息的模型路由），并发点击共享同一提交。
- `packages/opencode/src/runtime/memory.ts`：将带私有标记的 DSH `user/message` 投影为 `synthetic: true` 的隐藏恢复轮（`continue_recovery` + root user id），并赋予 `turn/end` completed 的 `finish: "stop"`，使正常完成不会被误判为可继续。
- 两个 HTTP 后端 handlers 增加 DSH 分支（先于 legacy `session.get`），`runtime/capability.ts` 增加 `"session.continue": "overlay"`。
- 测试：
  - `test/runtime/memory.test.ts` 新增投影隐藏轮 / finish 映射单测；
  - `test/runtime/service.integration.test.ts` 新增真实 DSH 集成用例「continues an interrupted DSH turn through the product overlay」：先完成一次工具步骤后断流，再继续，断言恢复轮隐藏、标记剥离、最终 assistant 为 `service OK`；
  - 复跑 `test/session/continue.test.ts`、`test/runtime/capability.test.ts`。

**仍保留**：dev 在 `session/prompt.ts` / `session/processor.ts` 里针对非人工场景（定时任务、子代理、API 直调）的「断流自动续跑」没有移植到 DSH。DSH 计划恢复已有自己的自动续跑（`runtime/service.ts`、`task-plan.ts`）；人工「继续生成」现已可用。若要补齐定时/子代理的自动续跑，应在 DSH 事件桥/后台 entry 侧按同样 `SessionContinue.resumable` 条件加有限重试，而不是复用 legacy processor。

### 12.2 DSH Insight outputs 工作目录（§3.1）

- `session-view.ts` 新增 `applyRuntimeInsightWorkdir`：沿 `RuntimeSessionMap.ancestry` 找根会话；根 agent 为 `octo_insight` 时，将当前会话（含子会话）通过 DSH 原生 `session/working-directory/set` 切到 `.octo/<rootOctoSessionID>/outputs`（自动建目录）。在同步/异步 prompt 与 DSH query 命令入口（`promptRuntimeSession`、`submitRuntimePromptAsync`、`commandRuntimeSession`、`commandRuntimeNative`）调用。
- 测试：`test/runtime/service.integration.test.ts` 新增真实 DSH 用例：`octo_insight` 会话让模型调原生 `write("probe.md")`，断言落盘在 `.octo/<session>/outputs/probe.md`。

### 12.3 DSH 定时 Insight 交付与个人助手链路（§3.2）

- `runtime/entry.ts` 增加 `context`（每次 run 的会话级 DSH context，prompt 后清理）与 `onCreated`（拿到产品 session 后挂 scheduledResources，结束清理）；返回产品 `session` 信息。
- `runtime/session-view.ts` `promptRuntimeSession` 支持 `context`，在选中的 runtime 上 `setContext` 并在 `finally` 清空。
- `schedule/worker.ts` DSH 分支改为：
  - 传 `agent` 解析 prompt parts；
  - `octo_insight` 时给 `runBackgroundEntry` 传 `insightRunSystem` 上下文与 scheduledResources 生命周期；
  - `onCreated` 捕获产品 session；用 `Effect.exit` 接住 run 结果，即使运行失败也读取 DSH 投影消息并调用 `deliverRuntimeInsightCards`，然后再把失败传播给 `finishRun`（run 行回填仍在 runBackgroundEntry 返回后，与合入前 DSH 行为一致，未改变 D-6 的时序）。
- `schedule/insight-delivery.ts` 新增 `deliverRuntimeInsightCards`：基于 DSH 投影中的 `write/edit` tool part 复制交付副本到 outputs（不依赖 legacy `Session.updatePart`），并调用 `deliverResources` 下载 MCP 远程资源；`cardSource` 兼容 DSH `metadata.path`。
- `runtime/event-bridge.ts` 在 `tool.result` 时把内容交给 `captureScheduledResources`，使 DSH 的 MCP `resource_link` 进入 scheduledResources。
- 测试：
  - `test/schedule/insight-runtime-delivery.test.ts`（DSH metadata.path 卡片复制、跨目录 HTML bundle 复制）；
  - `test/runtime/event-bridge.test.ts` 新增 MCP resource_link 采集用例；
  - `test/schedule/worker.test.ts` 原 legacy 行为回归 14 pass。
- 说明：DSH 投影卡片本身不改写 `metadata.filepath`（没有 legacy part store；overlay 目前不支持 metadata），但文件已复制到 `.octo/<session>/outputs`，文件管理与个人助手读取 outputs 时可见。需要卡片直接指向副本时，后续可给 `runtime/overlay.ts` 增加 metadata overlay。

### 12.4 DSH 模型用量上报与模型状态跟踪（§4、§5）

- `runtime/model-bridge.ts`：
  - 从 AI SDK `finish-step` 读取 `response.id` 与 usage，调用 `ModelUsageReport.reportModelUsage`（与 `session/llm.ts` 相同字段/口径）；导出纯函数 `modelUsageFromStep` 做单测。
  - 在 DSH 模型调用上接入 `ModelStatus.track.begin/sent/firstToken/tool/attemptFailed/end`，覆盖正常完成、失败、取消与响应销毁路径。
- 测试：`test/runtime/model-bridge-catalog.test.ts` 新增 usage 提取用例；`test/model-usage/report.test.ts` 回归。

### 12.5 本轮验证（截至写入时）

- `packages/opencode` typecheck：exit 0
- `packages/app` typecheck：exit 0
- `packages/desktop` typecheck：exit 0
- 真实 DSH 0.3 定向集成：
  - continue overlay：pass
  - insight outputs workdir：pass
  - background per-run context：pass
  - `test/runtime/service.integration.test.ts` 全量（最终代码，连跑两次取稳定结果）：**44 pass / 3 fail**；3 个失败是 M16 记录的既有本机 M13 服务环境失败（pausing/clearing goal、normal prompt extra requests），无新增；期间一次额外的 M13 fork 用例失败在单独复跑时通过，属既有偶发。
- 单测：`memory.test.ts` / `event-bridge.test.ts` / `insight-runtime-delivery.test.ts` / `worker.test.ts` / `model-bridge-catalog.test.ts` / `model-usage/report.test.ts` 均通过。
- 真实 DSH 0.3 全量 `test/runtime`（最终代码）：**815 pass / 9 skip / 72 fail**（896 tests / 141 files，791.84s）。基线（修复前）为 807 pass / 9 skip / 71 fail；测试总数由 887 增至 896，新增用例全部通过，失败集合多出 1 项既有偶发 `M13 a fork is a new native root and does not copy the legacy board plan`（单独复跑通过，完整 service integration 多次运行 2/3 通过），其余 71 项与 M16 记录的本机环境基线一致。
