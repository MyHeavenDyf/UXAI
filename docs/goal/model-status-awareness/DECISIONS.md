# DECISIONS — Model Status Awareness

记录与任务书（v2）不一致或需要明确取舍的实现决策。每条包含：决策、原因、影响、备选。

基线：`origin/dev` @ `90d05ab00`，分支 `feat/model-status-awareness`。

---

## D-01 状态管理粒度：按实例（directory）单例，而非进程级单例

**决策**：ModelStatusManager 的状态按 `directory`（Instance）维护，同一 directory 下的所有会话、所有窗口共享一份；不同 directory 各自一份。

**原因**：

- `Provider` 的目录、模型、SDK 缓存全部是 `InstanceState`（per-directory `ScopedCache`），`packages/opencode/src/provider/provider.ts:1559`。
- 模型请求在 instance 上下文内发生（`session/llm.ts` 依赖 `InstanceState.context`）。
- 前端 `GET /provider` 也是按 directory 取的（`x-opencode-directory` 头）。
- 若做成进程级单例，需要跨 instance 聚合 provider 目录与请求，复杂度和出错面显著增大，且与"状态与请求同作用域"的直觉相悖。

**影响**：

- 同一项目的多窗口共享状态（满足"多窗口同步"）；不同项目窗口状态独立（符合 provider 配置可能不同的事实）。
- 任务书 3.3「进程级单例」的字面要求调整为「实例级单例 + 同实例内全局共享」，验收目标（不 per-session、不 per-window 重复创建检测器）不变。

**备选**：进程级单例 + 跨 instance 聚合（放弃，复杂度高且语义不清）。

---

## D-02 `providerInstanceId` = `providerID`（任务书 4.1.1 方案 C）

**决策**：第一版 `providerInstanceId` 直接等于 `providerID`。

**原因**：

- `cfg.provider` 是 `Record<providerID, Info>`，`auth.json` 也是 `Record<providerID, Info>`（`src/config/config.ts:237`、`src/auth/index.ts`），**同一 providerID 只有一份配置、一份凭证**。
- 多账号/多 baseURL 的需求在当前架构下通过"新建一个 providerID"表达（自定义 provider 表单 `dialog-custom-provider-form.ts` 校验 `/^[a-z0-9][a-z0-9-_]*$/`）。
- per-model 的 `api.url` 覆盖不影响唯一性，因为 `modelKey` 已经包含 `modelID`。

**影响**：`modelKey = providerID + "::" + encoded(modelID)`；将来若引入真正的多实例配置，只需扩展 `providerInstanceId` 的派生规则，`modelKey` 格式不变。

**风险**：若未来同一 providerID 支持多 baseURL，需要迁移（记录在 RISK_REGISTER R-01）。

---

## D-03 `modelKey` 生成算法

**决策**：

```text
modelKey = <providerID> + "::" + encodeURIComponent(modelID)
```

- 分隔符 `::`；`modelID` 做 `encodeURIComponent`（`/`、`:`、空格、`%` 等全部编码），因此 `::` 不会出现在编码后的 modelID 中，可逆解析。
- 作为 URL path 段使用时，调用方再做一次 `encodeURIComponent(modelKey)`。

**原因**：modelID 可能含 `/`（`provider.parseModel` 用 `rest.join("/")`），前端已有三种不统一的 key 写法（`:`、`/`、List key），需要统一且可逆。

**影响**：服务端 `src/model-status/key.ts` 与前端 `octoapp/utils/model-key.ts` 各实现一份相同算法，均有单元测试。

---

## D-04 对外字段名 `availability`

**决策**：对外状态字段使用 `availability`，不使用 `status`。

**原因**：`Provider.Model.status` 已被占用，语义是 models.dev 的发布状态（`alpha|beta|deprecated|active`，`src/provider/provider.ts:1331`），SDK 与前端都在用。

---

## D-05 事件命名使用点分小写

**决策**：

| 任务书 | 实际 |
|---|---|
| `model-status:changed` | `model.status.updated` |
| `model-status:snapshot` | `model.status.snapshot` |
| `model-status:check-started` | `model.status.check.started` |
| `model-status:check-completed` | `model.status.check.completed` |

**原因**：仓库事件命名规范是点分小写（`session.status`、`mcp.tools.changed`、`server.instance.disposed`），`BusEvent.define` 的注册表与 OpenAPI union 依赖该约定。

**发布方式**：使用 `Bus.publish`（模块级），它会自动写入 instance + global 两个回放缓冲并转发到 `GlobalBus`，前端订阅的 `/global/event` 天然收到。

---

## D-06 管理器实现为"按 directory 的普通模块单例"，不接入 Effect Layer 图

**决策**：`src/model-status/*` 使用普通 TypeScript 模块 + 模块级 `Map<directory, State>`，通过 `registerDisposer` 参与 instance 销毁；事件发布使用模块级 `Bus.publish` + `Instance.restore` 恢复上下文。

**原因**：

- 采集点位于 `session/llm.ts` 的热路径，改为依赖 Effect service 需要改动 `LLM.live` 的依赖类型、`defaultLayer`、`app-runtime`、`bootstrap`、studio 的两个独立 runtime 以及大量既有测试的 layer 组合，回归面过大，违反"不侵入现有模型调用链路"。
- `llm.ts` 已有模块级 `Bus.subscribe` 的先例。
- 状态变更是纯内存同步操作，同步 API 能保证计数顺序与幂等，避免异步间隙。

**影响**：

- 生命周期由 `registerDisposer`（`src/effect/instance-registry.ts`）保证，instance dispose 时清理状态、定时器。
- 单元测试可直接构造状态对象，无需 Effect runtime。
- 与仓库"优先 Effect service"的惯例有偏差，属于有意取舍（记录在此）。

---

## D-07 请求种类（kind）与占用口径

**决策**：`LLM.StreamInput` 新增可选字段 `modelRequest?: { requestID: string; kind: ModelRequestKind; attempt?: number }`。

| kind | 是否计入对外 `activeRequests`/`queuedRequests` | 来源 |
|---|---|---|
| `primary` | 是 | `session/processor.ts`（无 `parentSessionID`） |
| `subagent` | 是 | `session/processor.ts`（有 `parentSessionID`） |
| `title` | 否 | `session/prompt.ts` 标题生成 / 标题压缩 |
| `compaction` | 否 | `session/compaction.ts` |
| `auxiliary` | 否 | `memory/extract.ts`、`studio/*` |

未显式传入时按 `small === true → auxiliary`、`parentSessionID → subagent`、否则 `primary` 推断。

**原因**：任务书 7.3.1 要求标题/压缩/小模型不污染对外占用；否则用户会看到"没发消息却显示使用中"。

---

## D-08 重试计数规则

**决策**：

- **逻辑请求** = 一次 `SessionProcessor.process()` 调用，由 processor 生成 `requestID` 并在 `Effect.retry` 的多次 attempt 间复用。
- 每次 `llm.stream()` 调用 = 该逻辑请求的一次 **attempt**。
- 计数按逻辑请求：同一 `requestID` 重复 `begin` 不会重复计数，只更新 attempt。
- attempt 失败后条目进入 `queued`（重试待定）而不是移除，避免重试等待期状态闪烁；processor 在 `SessionRetry.policy.set`（确认将重试）与最终 `halt` / 中断路径上调用 `finish`，保证条目释放。
- 兜底：条目超过 `MAX_REQUEST_AGE_MS`（30 分钟）未结束时由过期扫描清理并打点，防止泄漏。

**原因**：`session/retry.ts` 的等待发生在 Effect Schedule 内，`llm.ts` 无法感知是否会重试；只有 processor 知道。

---

## D-09 路由双写

**决策**：新增路由同时实现 Hono（默认后端）与 Effect HttpApi（SDK/OpenAPI 来源），并重新生成 SDK。

**原因**：`src/server/backend.ts` 默认 Hono；`Server.openapi()` 与 SDK 生成只读 HttpApi 契约（`src/server/server.ts`、`packages/sdk/js/script/build.ts`）。`routes/instance/AGENTS.md` 要求两者行为对齐。

---

## D-10 探测请求复用 provider 的端点与代理解析

**决策**：健康探测的 baseURL / apiKey / headers 解析必须与 `Provider.resolveSDK` 同源（`remoteApi ?? options.baseURL ?? model.api.url`，含 `varsLoaders` 与 `${ENV}` 替换），并复用 `shouldUseBypassDispatcher` / `getBypassDispatcher`。

**原因**：探测若与真实请求走不同端点或不同代理路径，会出现"探测通、实际不通"的假阳性/假阴性。

---

## D-11 前端改造落在 `packages/app/octoapp`

**决策**：前端只改 octoapp，不改 `packages/app/src`。

**原因**：`index.html` 加载 `/octoapp/entry.tsx`，`vite.js` alias `@` → octoapp，desktop renderer 挂载的也是 octoapp；`packages/app/src/app.tsx` 是上游遗留副本。

---

## D-12 Windows 验证方式

**决策**：单元/集成测试通过 CI 的 Windows job（`.github/workflows/test.yml` → `blacksmith-4vcpu-windows-2025`）验证；Electron 层端到端在 macOS 本地验证，Windows 端到端记为人工验证项。

**原因**：仓库没有 Windows 上的 Electron E2E 自动化。


---

## 评审轮新增决策（PR #1270）

### D-13 本地运行状态改为客户端级聚合

**决策**：请求追踪器（`RequestTracker`）提升为进程级单例，所有目录共享；Provider 健康、确定性标记、已注册模型仍按 directory 隔离。

**原因**：模型选择器展示的是全局模型列表，「本客户端是否正在使用」不应因请求发生在哪个目录而不同；而 Provider 配置（baseURL / key）确实可能按项目不同，健康结论必须隔离。

**影响**：任一目录的请求变化会触发所有「配置了该模型」的目录状态重算与事件发布；`sequence` 改为进程级单调，避免跨目录事件乱序。

### D-14 探测端点由 Provider 层解析（`Provider.probeEndpoint`）

**决策**：在 `provider.ts` 抽出共享的 `resolveEndpoint()`，`resolveSDK` 与新的 `Provider.probeEndpoint(model)` 共用；探测请求复用真实调用的 baseURL 优先级、`varsLoaders`、`${ENV}`、apiKey、headers（含 model headers）、自定义 `fetch` 与 bypass dispatcher。

**原因**：评审指出探测自行实现解析会与真实调用漂移，产生假绿/假红。

**影响**：探测按**解析后的端点**分组（同一 Provider 下不同 `api.url` 的模型各自探测、各自健康），健康状态改为**按模型**存储。

### D-15 实例启动不发起探测

**决策**：bootstrap 只注册模型（`registerWith`），不创建/启动 checker；探测在首次查询状态（`GET /model-status` / `refresh`）时启动。

**原因**：启动即探测会向 Provider 发起额外请求，在测试与后台场景中会干扰既有行为（实测导致 `test/session/llm.test.ts` 的 mock server 队列被抢占）。前端挂载即拉取快照，用户侧仍是「启动后自动检测」。

### D-16 一次逻辑请求最多贡献一次失败观测

**决策**：`attemptFailed` 按 `requestID` 去重，重试不会重复累计 `consecutiveFailures`。

**原因**：评审指出单次请求的多次重试会把 Provider 错误标红。

### D-17 快照与 sequence 原子一致 + 旧快照不回滚

**决策**：服务端 `ModelStatus.snapshot(ctx)` 在同一同步步骤内返回 models 与 sequence；前端丢弃 `sequence` 小于已应用值的快照（`force` 仅用于重连/服务重启后的重新基线）。

### D-18 断连一律显示未知

**决策**：前端 `availabilityOf()` 在未连接时返回 `unknown`，圆点与 Tooltip 均使用它；`server.connected` 触发强制重拉快照。

---

## 语义变更轮（PR #1279）：圆点不再表示"本客户端在用"

### D-19 本地占用不参与颜色决策

**决策**：`engine.compute()` 移除 `inUse → busy` 分支。圆点颜色只由「服务健康 + 响应性能」决定；
`activeRequests` / `queuedRequests` 仍是状态字段，但只用于展示。

**原因**：单个客户端的请求数不能代表 Provider 负载；只要有请求就变黄会让圆点失去信息量，
并且会**掩盖** Provider 限流 / 降级与健康过期的原因（此前本地占用分支优先级高于这些分支）。

**影响**：
- 降级 / 限流 / 过期原因现在能正确显示（本次修复的主要收益）。
- 不可探测 Provider 的首个请求进行中由黄变灰，成功后变绿。
- `tracker.ts` / `speed.ts` 不需要改动，仅回归。
- 属于产品语义变更：需产品确认，并同步 `state-machine.md` / `model-status-design.md` /
  `test-plan.md` / `acceptance-report.md` / `api-specification.md`。

**备选**：保留"占用即黄"、另加一档颜色（放弃：占用与服务状态语义混用）。

### D-20 健康但无性能样本 = 绿色 + 置信度降级

**决策**：`speed = unknown`（冷启动未满 `min_samples`、样本过期、速度检测关闭）时，
健康为 `healthy` 仍返回 `available`，但 `healthConfidence` 降级（`provider_api` → `medium`，
`inference` → `low`），Tooltip 标注「暂无性能样本」。

**原因**：无样本既不能证明正常也不能证明变慢。若判黄会让空闲模型长期变黄，并间接让
"请求数"重新影响颜色（停请求 → 样本过期 → 变黄）；若判灰则会把"服务可用"误报成未知。

**影响**：灰色只由健康维度触发；性能维度未知不产生黄/灰。

**备选**：判灰（放弃：与"服务可用"矛盾）；判黄（放弃：空闲即黄）。

### D-21 `signature()` 保留请求计数

**决策**：`signature()` 继续包含 `activeRequests` / `queuedRequests`，请求数变化仍推送
`model.status.updated`；但计数变化不得改变 `availability` / `reasonCode` / `healthConfidence`。

**原因**：Tooltip 数字实时更新依赖该事件；从签名移除计数会让 Tooltip 停止更新。

**影响**：事件量与现状一致；后续若要降量，再单独评估"拆分为独立 usage 事件"。

### D-22 `source` 语义重定义

**决策**：`source` = 健康来源（`provider_api` / `inference`）；无新鲜健康时为 `runtime`；
结论由本地速度推断驱动（`LOCAL_SPEED_SLOW`）时为 `mixed`。不再由 `inUse` 决定。

**原因**：占用不再参与决策，`mixed` / `runtime` 的旧语义会失真。

### D-23 `LOCAL_REQUEST_*` 保留枚举但不再产出

**决策**：`LOCAL_REQUEST_ACTIVE` / `LOCAL_REQUEST_QUEUED` 保留在 `REASON_CODES`（标注
`@deprecated`），引擎不再返回；新增单测断言任何输入都不会产出这两个 reasonCode。

**原因**：删除会破坏 SDK 生成类型与旧版 sidecar 推送的兼容；保留但不可达可兼顾安全与兼容。

**备选**：彻底删除并重新生成 SDK（放弃：破坏面更大）。

### D-24 UI：标题随 `reasonCode` 变化，占用改用外环

**决策**：
- 标题不再固定取 `availability` 文案：`LOCAL_SPEED_SLOW` → 「响应较慢」，Provider 降级类 → 「服务繁忙」。
- 新增 queued 行与「暂无性能样本」行。
- "本客户端正在使用"改用圆点外环（`data-in-use` + ring）表达，不占用绿 / 黄 / 红 / 灰四色。

**原因**：本地实测变慢显示为「繁忙」会误导用户；移除占用颜色后需要一个非颜色的占用信号。

**影响**：文案与 Tooltip 逻辑抽到纯函数 `octoapp/utils/model-status-text.ts` 并单测覆盖。

### D-25 在途无响应参与颜色（`LOCAL_INFLIGHT_SLOW`）

**决策**：新增"在途等待"维度——本客户端**已发出、仍在执行、尚未拿到首 token** 的请求，
等待超过 `inflight_slow_ms`（默认 60s）时返回 `busy` + `LOCAL_INFLIGHT_SLOW`，
并把最长等待 `inflightWaitMs` 随状态下发（Tooltip 显示「在途请求已等待 Ns」）。
优先级：低于红色与 provider 降级，高于健康过期 / 未知；排队等重试、已出首 token 的请求不计入。

**原因**：圆点原本只反映跨请求统计（样本在请求结束时才入窗），导致"对话里已提示模型响应较慢、
指示灯仍是绿的"。在途无响应是**当前事实**，与"请求数量"不同，不违反 D-19。

**影响**：
- 等待时长用单调时钟（`TrackedRequest.updatedAtMono`），与 D-20/D-22 的时钟口径一致。
- `inflightWaitMs` 参与 `signature()`：在途期间由清扫定时器（默认 5s）重算并推送，Tooltip 与变色都依赖它。
- 阈值可配置（`config.model_status.inflight_slow_ms`）；SDK 已重新生成。
- 已知边界见 `known-issues.md` K-18：后端不知道工具执行 / 长生成，可能与对话提示口径不一致。

**备选**：只在 Tooltip 显示等待时长、不变色（放弃：用户反馈的正是"灯还是绿的"）。

