# OctoAgent Design/Make 日志上报优化方案书

- 文档版本：V1.1（基于 dev 分支实际代码逐条核对后修订）
- 日期：2026-12-18
- 适用范围：OctoAgent Desktop（Windows/macOS）、浏览器运行模式；优先覆盖 Design/Make 会话切换
- 基线：dev 分支（V1.1 核对时 HEAD 见 PR 描述）；开发前需重新记录实际 HEAD SHA 并复核本文引用的函数
- 优先级：P0（会话切换性能专项，范围由 M0 决策点收敛）；P1（日志架构演进）

## 0. V1.1 修订摘要

V1.0 的方向与主要事实成立，本版修正/补充以下内容（均已在 dev 分支核对到具体代码位置）：

| # | 修订项 | 位置 |
|---|---|---|
| R1 | 新增已确认事实：Effect HttpApi 的 `/log` **无认证中间件**，与 Hono 不一致（既存安全缺口） | §1、§5.5 |
| R2 | 新增已确认事实：`/log` 请求**自身会写日志**（HttpApi + fetch 路径未 `disableLogger`），放大效应强于 V1.0 假设 | §1、§3、§5.5 |
| R3 | 修正兼容探测语义：workspace 模式下 Hono **不挂载 `/log`**，404 不等于「不支持 batch」 | §1、§5.2 |
| R4 | 新增待验证项：两个后端**均无请求体大小限制**，V1.0 要求的「解析前限流」需先验证实现位置 | §1、§5.2 |
| R5 | 补齐前端队列身份 key 的派生来源（`ServerConnection.HttpBase`），并记录现状 batcher 无 dispose 的泄漏路径 | §1、§3、§4、§5.3 |
| R6 | 修正参数与验收指标的自相矛盾（`minSendIntervalMs` 与「5 秒内 ≤ 2 次」） | §5.3、§9 |
| R7 | 明确两处**行为变更**：去掉外层 trace header 后服务端 traceId 语义变化；关闭开关时清空队列 | §5.1、§5.4 |
| R8 | 补齐测试执行方式（`octoapp` 不在默认 test root、需 pinned bun）与 `perf-log` 零覆盖现状 | §8 |
| R9 | 补齐 SDK / 插件 / 文档 / 现有 parity 测试的影响面 | §5.2、§12 |
| R10 | M0 增加**范围决策点**：证据不足时 P0 收缩为 M1 + 单在途上限 | §10 |

## 1. 背景与目标

用户反馈：Design/Make 切换历史会话时，Network 中出现数十个本地 POST /log 请求，复杂历史会话存在明显卡顿。此前性能专项已引入性能打点、异步日志落盘及消息分页，但日志上报自身可能成为额外的性能负担。

**本次目标：在保留关键诊断信息与全链路可追踪性的前提下，显著减少日志 HTTP 请求及资源竞争，实现可控、低开销、故障不影响业务的性能日志链路。**

事实与待验证事项：

- 已确认：当前 perf-log.ts 按 SDK Client 聚合日志，2 秒定时、50 条触发发送、500 条队列上限；发送阶段按 traceId 拆分，并用 Promise.all 并发发送（`perf-log.ts:44-46,65,96-138`）。
- 已确认：Sync 消息加载为每次请求生成独立 traceId（`sync.tsx:386`），因此不同消息请求的日志通常无法在同一个 HTTP 上报中合并。
- 已确认：Make 会话恢复可能加载多个子会话；SSE 未能增量恢复时也可能触发多个强制同步。子会话恢复入口 `make/index.tsx:1551` 未传 `limit`，落到 `sync.tsx:555-559` 的默认 `initialMessagePageSize = 800`（另一入口 `syncChildSessionOnce` 传 `MAKE_INITIAL_MESSAGE_PAGE = 20`，两条路径页大小不一致）。
- 已确认：当前服务端普通请求日志中间件跳过 /log，核心日志模块已有异步有界队列与文件滚动机制；不能笼统归因于同步文件写入或递归日志。
- 已确认（V1.1 新增）：**Effect HttpApi 的 `control` / `global` group 未声明 `.middleware(Authorization)`**（`groups/control.ts`、`groups/global.ts` 全文无 `.middleware(`；对比 `groups/artifact.ts:228`、`groups/session.ts:547-549` 均有），而 Hono 侧有全局 `AuthMiddleware`（`middleware.ts:47-60`，`/log` 照常生效）。即 HttpApi 路径的 `/log` 当前**无认证**，属既存安全缺口，本次不得继承到 `/log/batch`。
- 已确认（V1.1 新增）：**`/log` 请求自身会产生日志**。`LoggerMiddleware` 仅精确跳过 `c.req.path === "/log"`（`middleware.ts:64`）；而 HttpApi + fetch 路径 `httpapi/server.ts:232-246` 的 `HttpRouter.toWebHandler` **未传 `disableLogger`**（仅 `server.ts:258-263` 的 `listenHttpApi` 传了），Effect 默认 `HttpMiddleware.logger` 会对每个请求写响应日志。因此「N 个 `/log` 请求」实际对应「N 个请求 + N 条日志写入」，放大效应强于 V1.0 的假设。
- 已确认（V1.1 新增）：`Flag.OPENCODE_WORKSPACE_ID` 开启时 Hono **完全不挂载 `ControlPlaneRoutes`**（`server.ts:121-129` 提前 return，`ControlPlaneRoutes()` 仅在 `server.ts:140` 的非 workspace 分支挂载），此时 `/log` 直接 404。
- 已确认（V1.1 新增）：两个后端**均无请求体大小限制**（全仓库无 `maxBodySize` / `bodyLimit`；Hono 走 `c.req.json()`，Effect 4.0.0-beta.59 的 `HttpRouter` / `@effect/platform-node` 无该选项）。
- 已确认（V1.1 新增）：`packages/core/src/util/log.ts` 的 `stats()`（`log.ts:339-353`）**没有任何外部消费者**，仅 `startSummary`（`log.ts:295-307`）内部每 60s 读取一次；暴露诊断快照需新增读取路径。
- 已确认（V1.1 新增）：前端 batcher 为 `WeakMap<PerfClient, Batcher>`（`perf-log.ts:65`），**无 dispose / 清理路径**；而 client 实例会被频繁重建（`sdk.tsx:17-22` 的 `createMemo` 依赖 `directory()`；`global-sdk.tsx:399-407` 的 `createClient` 无缓存；`directory-layout.tsx:73` 用 `<Show keyed>` 在切目录时整体重挂）。典型单 Renderer 同时存在 ≥3 个 batcher，旧 batcher 的 timer 闭包会阻止 GC。
- 已确认（V1.1 新增）：现状 `perf-log.ts:121-131` 把 `...entry.extra` 展开在 `traceId` / `occurredAt` **之后**，业务字段可覆盖保留字段——这是既存 bug，§5.3 的约束即针对它。
- 待验证：本次用户实际 HAR 中的 /log 数量、发起方、batchSize、service 分布、连接排队与会话首屏耗时的关系。本文不将风险推断等同于已证实的用户侧根因。
- 待验证（V1.1 新增）：请求体大小限制在两个后端的可行实现位置（是否需在中间件层手动读取 stream，或改用反向代理/适配器层限制）。
- 待验证（V1.1 新增）：`/log` 请求（含其自身产生的日志）在用户卡顿场景中的实际耗时占比。此项决定 §10 的范围决策点。

## 2. 优化边界

### 本次必须完成

1. 修复按 traceId 拆分请求导致的伪批量上报。
2. 实现全局有界日志队列、并发上限、发送节流、超时、失败保护。
3. 保持 traceId、独立日志级别、事件发生时间、服务端接收时间的可读与可检索。
4. 统一性能日志配置、采样、隐私字段过滤与诊断指标。
5. 完成单元、集成、真实客户端 HAR 对照验证及回滚方案。

**V1.1**：以上清单的最终范围由 §10 的 M0 决策点收敛。若 M0 证据不足以支撑日志链路是主要瓶颈，第 2–4 项降级为 P1，P0 只保留第 1 项与单在途并发上限。

### 不纳入本次 P0 的业务改造

主子会话分页、历史产物懒加载、SSE 恢复调度属于相关但独立的性能专项。本次应记录业务请求变化，不能通过关闭会话恢复、减少必要数据或隐藏业务失败来达到日志指标。Make 子会话恢复入口未传 limit 的问题可另建任务并开展完整历史显示验证。P1 可探索独立 IPC 日志通道，非 P0 合入前置条件。

**V1.1 补充的范围风险**：子会话恢复（`child-session-restore.ts:148` 并发 3、每请求 `limit=800`、未缓存时约 2N 个业务请求 + 2N 个独立 traceId）既是业务请求的主要放大器，也是 `/log` 请求数的主要放大器。把它排除在 P0 外是合理取舍，但意味着**日志链路优化本身很可能无法单独解决用户卡顿**。因此 M0 必须量化 `/log`（含其自身产生的日志写入）在卡顿场景中的耗时占比，并据此触发 §10 的范围决策点。此外，《Design 会话切换卡顿修复方案》记录的截图里仅有 2 个 `POST /log`，与「数十个」的反馈不一致，M0 需先确认两者是否为同一场景（Design vs Make、是否含多子会话）。

## 3. 现状与代码定位

| 文件（相对 UXAI 仓库） | 重点位置（V1.1 已核对） | 问题或作用 |
|---|---|---|
| packages/app/octoapp/utils/perf-log.ts | `44-46` 常量、`65` WeakMap、`96-138` 按 traceId 拆批 + `Promise.all`、`154-172` enqueue、`174-193` createPerfLogger | 按 Client 分队列，按 traceId 再拆批，并发发送；无 dispose；`extra` 可覆盖保留字段 |
| packages/app/octoapp/context/sync.tsx | `202` createPerfLogger、`221` initialMessagePageSize=800、`380-416` 消息加载 traceId、`555-559` limit 计算、`766-791` session 列表打点 | 消息加载 traceId、耗时、SSE 重连补同步 |
| packages/app/octoapp/context/global-sync.tsx | `214-224` sdkCache、`284` createPerfLogger（queryFn 内） | Session 列表性能日志 |
| packages/app/octoapp/context/global-sdk.tsx | `40-46` eventSdk + perf、`382-386` 业务 sdk、`399-407` createClient（无缓存） | SSE 与 Long Task 相关诊断；client 实例来源 |
| packages/app/octoapp/context/sdk.tsx | `17-22` `createMemo` 依赖 `directory()` | directory 变化即产生新 client → 新 batcher |
| packages/app/octoapp/pages/directory-layout.tsx | `73` `<Show when={resolved()} keyed>` | 切目录整体重挂 SDKProvider |
| packages/app/octoapp/utils/server.ts | `21-56` `createSdkForServer({ server, ... })` | 连接身份来源：`ServerConnection.HttpBase`（url / username / password） |
| packages/app/octoapp/utils/long-task.ts | `17-35` startLongTaskMonitor | Renderer 主线程长任务监控 |
| packages/app/octoapp/pages/make/index.tsx | `181` MAKE_INITIAL_MESSAGE_PAGE=20、`1519-1546` syncChildSessionOnce、`1543-1571` restoreChildSessionsFor（`1551` 未传 limit）、`4317-4320` 切换触发 | 子会话批量恢复触发业务请求 |
| packages/app/octoapp/utils/child-session-restore.ts | `131-151` worker 池（`148` 并发 3）、`153-166` 重试、`189-200` in-flight 去重 | 子会话恢复并发限制 |
| packages/opencode/src/server/routes/control/index.ts | `108-159` POST /log（单条 schema、返回 `true`） | Hono 日志接收接口；无 body limit |
| packages/opencode/src/server/routes/instance/httpapi/groups/control.ts | `16-28` LogInput、`30-33` ControlPaths、`61-72` endpoint | Effect HttpApi 契约；**group 无 `.middleware(Authorization)`** |
| packages/opencode/src/server/routes/instance/httpapi/handlers/control.ts | `26-30` log handler | 逐条 `logger[level](message, extra)`，返回 `true` |
| packages/opencode/src/server/routes/instance/httpapi/server.ts | `232-246` `toWebHandler`（**未传 `disableLogger`**） | HttpApi + fetch 路径下 `/log` 请求自身写日志 |
| packages/opencode/src/server/server.ts | `110-117` 中间件顺序、`121-129` workspace 提前 return、`140` ControlPlaneRoutes、`258-263` listenHttpApi `disableLogger: true` | 后端装配；workspace 模式下无 `/log` |
| packages/opencode/src/server/backend.ts | `13-16` `select()` | 进程内只启动一个后端 |
| packages/core/src/flag/flag.ts | `89-96` OPENCODE_EXPERIMENTAL_HTTPAPI | dev/beta/local 默认 effect-httpapi，stable 默认 hono |
| packages/opencode/src/server/middleware.ts | `47-60` AuthMiddleware、`62-77` LoggerMiddleware（`64` 精确匹配 `/log`） | `/log` 跳过普通请求日志，但 `/log/batch` 不会被跳过 |
| packages/opencode/src/util/perf.ts | `41-45` `traceIDFrom`（缺失则自生成 UUID）、`25-39` PerfTrace | 服务端 traceId 来源；去掉外层 header 会改变语义 |
| packages/core/src/util/log.ts | `19-30` 常量、`102-135` enqueue、`141-169` pump、`226-271` rotate、`274-293` enforceDirLimit、`295-307` startSummary、`339-353` stats、`457-465` logger LRU | 已有异步落盘、有界队列、背压与轮转；`stats()` 无外部消费者 |
| packages/app/octoapp/utils/tracker.ts | `108-135` sendInteraction/sendPage | 独立产品埋点 `/record/logger/*`（外部 baseUrl），本次不改 |
| packages/plugin/src/index.ts | `58-68` `PluginInput.client` | 插件持有完整 SDK，`app.log` 是插件可见契约 |
| packages/sdk/openapi.json、packages/sdk/js/src/{gen,v2/gen} | `/log` body `additionalProperties: false` | 改 schema 需重新生成 SDK（`./packages/sdk/js/script/build.ts`） |
| packages/opencode/test/server/httpapi-sdk.test.ts | `289`、`331` | `sdk.app.log` parity 断言（`log.data === true`） |
| packages/opencode/test/server/httpapi-bridge.test.ts | `900-909` | 「serves control log from Effect HttpApi」 |
| packages/opencode/script/httpapi-exercise.ts | `860-862` | 路由覆盖脚本 |

代码位置为 V1.1 核对时的定位，仍可能随提交漂移，不应依赖固定行号。仓库：https://github.com/MyHeavenDyf/UXAI/tree/dev

### 请求放大机制

```mermaid
flowchart TD
  A[Design/Make 切换会话] --> B[主会话与多个子会话消息加载]
  B --> C[每次加载生成独立 traceId]
  C --> D[PerfLogger 队列]
  D --> E[2秒或50条触发 flush]
  E --> F[按 traceId 分组]
  F --> G[Promise.all 批量并发 POST /log]
  G --> H[本地 HTTP 服务额外负载]
  H -. 可能加剧 .-> I[业务请求排队与渲染卡顿]
```

若 30 条事件分别对应 30 个 traceId，同一批次当前仍可能产生 30 个请求；真正批量上报只需 1 个请求（在大小上限与同一服务器约束内）。该例是理论推演，并非用户实测数据。

## 4. 目标架构

```mermaid
flowchart LR
  A[Message / Session / SSE / Long Task] --> B[PerfLogger API 保持兼容]
  B --> C[级别过滤/采样/脱敏/事件大小限制]
  C --> D[按服务器连接范围共享的有界队列]
  D --> E[单路低优先级批量调度]
  E --> F[POST /log/batch]
  F --> G[服务端校验并逐事件写入 Logger]
  G --> H[已有异步日志队列与轮转]
  D --> I[聚合自监控计数]
  F -. 老版本不支持 .-> J[兼容 /log 单请求批量信封]
  I --> K[本地诊断快照]
```

设计原则：

- 生产日志路径不阻塞业务调用、不 await 日志网络请求。
- 本地服务范围隔离：一个服务器连接身份对应一个队列；不同服务器、鉴权身份、生命周期不能混发。目录和 traceId 作为事件字段，而非拆分队列的依据。
- **连接身份 key 的派生（V1.1 补齐）**：不得继续用 client 对象身份（现状 `WeakMap<PerfClient, Batcher>`）。`createPerfLogger` 的签名需从 `(client, directory)` 改为 `(client, identity, directory)`，identity 由 `ServerConnection.HttpBase` 派生：`server.url` + 鉴权指纹（`username` + password 的不可逆摘要，禁止把明文口令放进 key 或日志）。`global-sdk.tsx:40/382`、`sdk.tsx:17`、`global-sync.tsx:214` 四处调用点需同步改造；`createSdkForServer`（`utils/server.ts:21-56`）已持有 `server`，是唯一可靠来源。
- **旧 batcher 的清理（V1.1 补齐）**：现状 batcher 无 dispose，timer 闭包会阻止 GC。改造后需提供显式 `dispose(identity)`，在服务器切换、`SDKProvider` 卸载、窗口关闭时调用；WeakMap 只能作为兜底，不能作为唯一回收手段。
- 每个本地服务同一时刻最多 1 个日志批次 in-flight。多 Renderer 场景 P0 至少确保单 Renderer/连接范围内唯一，若需进程全局约束，通过主进程或服务端限流实现并验证；不声称单例 Map 可天然跨窗口。
- 日志降级不能触发业务重试，诊断信息不能记录密钥或完整会话内容。
- 保留已存在的日志文件位置、日志前缀和检索习惯；不重复建设已有日志落盘模块。
- **服务端 traceId 语义（V1.1 补齐）**：批量模式下外层不再携带单一 `x-octo-trace-id`，服务端 `traceIDFrom`（`util/perf.ts:41-45`）会自生成 UUID，因此服务端日志行的 traceId 与事件 traceId 不再一致。检索必须以事件字段为准，并在文档与运维说明中显式声明；业务请求自身的 `x-octo-trace-id` 不变。

## 5. 实施设计

### 5.1 P0-A：真正批量传输

**最小修复**：删除 flush 中按 traceId 的 Map 分组及 Promise.all；一次 flush 只执行一次批量日志 HTTP 请求。每条事件继续保留 traceId、level、directory、occurredAt。在现有 /log 兼容模式下，使用一个批量信封承载事件列表，外层不再伪造某条事件的 traceId；业务请求原有 x-octo-trace-id 保持不变。

V1.1 补充：

- 兼容信封**已经存在**（现状 `perf-log.ts:110-136` 就是 `extra.events` 承载多条），因此 M1 只需去掉分组与并发，schema 无需改动，属于低风险改动。
- 去掉外层 `x-octo-trace-id` header 后，服务端 `traceIDFrom`（`util/perf.ts:41-45`）会自生成 UUID，服务端日志行的 traceId 与事件 traceId 不再一致。这是**可接受但必须声明**的语义变化（见 §4），不得静默发生；如需保留服务端关联，应在 PR 说明中给出检索方式。
- 同一 PR 必须修掉 `extra` 覆盖保留字段的既存 bug（`perf-log.ts:121-131` 把 `...entry.extra` 展开在最后），否则合并批次后覆盖影响面从「单组」扩大到「整批」。

建议同时提供原生 /log/batch，由后端逐条调用对应级别的 Logger，保持可检索的单事件日志行。兼容模式外层 level 使用批次最高级别，但服务端旧版仅记录一行 JSON，不保证逐条日志级别过滤；因此原生批量协议是完整目标。

### 5.2 P0-B：统一事件协议

建议 POST /log/batch 请求格式（字段名称可与仓库类型约定协调）：

```json
{
  "schemaVersion": 1,
  "batchId": "unique-batch-id",
  "reportedAt": 1797595200000,
  "events": [
    {
      "eventId": "unique-event-id",
      "service": "octo-perf",
      "level": "info",
      "prefix": "[OCTO-PERF][HTTP][message]",
      "event": "request.complete",
      "traceId": "original-request-trace-id",
      "directory": "redacted-or-normalized-workspace",
      "occurredAt": 1797595199500,
      "extra": {
        "totalDurationMs": 260,
        "resultCount": 20,
        "trigger": "session-open"
      }
    }
  ],
  "stats": {
    "droppedSinceLastReport": 0,
    "sampledSinceLastReport": 0
  }
}
```

响应建议：

```json
{
  "accepted": 1,
  "rejected": 0,
  "batchId": "unique-batch-id"
}
```

- accepted 表示通过校验并提交日志处理，并不表示磁盘持久化成功；如服务端 logger 暂无可观测的逐条接受回执，须在接口契约中明确统计语义，不虚报落盘成功。
- 使用 Zod 或仓库现行 schema 校验事件字段，限制条数、UTF-8 JSON 字节数及嵌套对象复杂度；在 JSON 解析前设置请求体大小限制。
- **请求体大小限制的可行性待验证（V1.1）**：现状两个后端均无 body limit（Hono 走 `c.req.json()`；Effect 4.0.0-beta.59 的 `HttpRouter` / `@effect/platform-node` 无 `maxBodySize` / `bodyLimit` 选项，全仓库无相关配置）。M3 需先确定实现位置（Hono 中间件读取 stream / Effect 侧自定义中间件 / 适配器层），无法实现时必须在文档中声明「仅靠 schema 与条数限制」并评估风险。
- 服务端记录 receivedAt 与客户端 occurredAt，reportDelayMs 可按客户端 reportedAt - occurredAt 计算；不可跨时钟直接计算准确网络延迟。
- 后端只对 perf 专用路由或服务应用该策略，不破坏其他插件已有 app.log 单条接口。兼顾 Hono 与实际启用的 Effect HTTP 后端，确保路由、schema、SDK 生成文件及客户端调用方式一致。
- **SDK / 插件 / 文档影响面（V1.1）**：`app.log` 是公开契约（`packages/sdk/openapi.json` 中 body 为 `additionalProperties: false`），插件通过 `PluginInput.client`（`packages/plugin/src/index.ts:58-68`）拿到完整 SDK。新增 `/log/batch` 需：① 同步改 Hono（`routes/control/index.ts:108-159`）与 Effect（`groups/control.ts:61-72` + `handlers/control.ts:26-30`）两侧 schema；② 重新生成 SDK（`./packages/sdk/js/script/build.ts`）；③ 更新 `packages/web/src/content/docs/*/sdk.mdx` 与 `*/plugins.mdx`；④ 保持现有断言通过或显式更新：`test/server/httpapi-sdk.test.ts:289,331`、`test/server/httpapi-bridge.test.ts:900-909`、`script/httpapi-exercise.ts:860-862`。
- 保留旧 POST /log 兼容。后端明确宣告支持 batch，或首个请求得到 404/405/明确版本不支持后走兼容单批；不得把所有 400/401/500 都当作不支持而重复洪泛发送。
- **404 语义歧义与 workspace 模式（V1.1）**：`Flag.OPENCODE_WORKSPACE_ID` 开启时 Hono 不挂载 `ControlPlaneRoutes`（`server.ts:121-129`），`/log` 本身即 404。因此 **404 不能作为「不支持 batch」的判据**。能力探测必须满足：① 每个连接身份只探测一次并缓存结果；② 探测失败后进入长退避而不是持续重试；③ 兼容回退不可用时（`/log` 也不存在）直接进入 DISABLED 并在诊断快照中标记原因，而不是循环发送。

### 5.3 P0-C：调度器、状态机与背压

| 参数 | 初始建议值 | 说明 |
|---|---:|---|
| flushIntervalMs | 2000 | 队列非空时触发 |
| minSendIntervalMs | 2500 | 距上次发送开始最小间隔，防止持续满队列触发风暴。**V1.1 修正**：原 1000ms 与 §9「点击后 5 秒内 ≤ 2 次」矛盾（2s 定时 + 1s 最小间隔在 5 秒窗口内最多可发约 5 次）；取 2500ms 使 5 秒窗口内最多 2 次。若实测需要更密发送，必须同步放宽 §9 指标，而不是只改参数 |
| maxBatchEntries | 50 | 单批最多条数 |
| maxBatchBytes | 128 KiB | JSON 编码后的实际 UTF-8 字节限制 |
| maxEntryBytes | 8 KiB | 超限摘要或截断安全字段 |
| maxQueueEntries | 500 | 总条数上限 |
| maxQueueBytes | 1 MiB | 总内存序列化预算 |
| maxInflightPerConnection | 1 | 连接范围内单批在途 |
| requestTimeoutMs | 3000 | 可取消的传输超时 |
| backoffMs | 2s 起、30s 封顶 | 失败期间保护本地服务 |
| summaryIntervalMs | 60000 | 自监控低频聚合 |

以上为可调默认值，不是实测最优值。根据目标机器 A/B 数据调整，不得无限扩大队列或并发。参数与验收指标必须成对修改：任何放宽 `minSendIntervalMs` / `flushIntervalMs` 的改动，都要同步复核 §9 的请求次数指标。

状态机：

| 状态 | 进入条件 | 行为 | 下一状态 |
|---|---|---|---|
| IDLE | 队列为空 | 不启动周期空请求 | SCHEDULED |
| SCHEDULED | 首条事件入队 | 维护唯一 timer；到期或达到阈值后检查速率门槛 | FLUSHING |
| FLUSHING | 到发送时机且无在途 | 完成受限批次快照并开始一个 HTTP 请求 | IDLE / SCHEDULED / BACKOFF |
| BACKOFF | 请求失败、超时、限流 | 不立即补发；统计失败，后续受控发送 | SCHEDULED |
| DISABLED | 诊断开关关闭 | 不接收新的普通性能事件；清除 timer 及排队事件，尽力中止在途 | IDLE |
| DISPOSED | 服务器切换、销毁 | 取消 timer/在途、释放队列，防止旧日志发往新服务。**V1.1**：现状无任何 dispose 路径，本状态是新增能力，需在 `SDKProvider` 卸载、服务器切换、窗口关闭三处显式调用 `dispose(identity)` | 终态 |

调度伪代码：

```typescript
// 示意：实际需适配现有 SDK、fetch、生命周期、超时与取消能力。
function enqueue(entry: PerfEntry) {
  if (!enabled || disposed) return
  const safe = normalizeAndRedact(entry)
  if (!admitWithPriorityAndByteBudget(safe)) return
  scheduleSingleFlush()
}

async function flush() {
  if (!enabled || disposed || flushing || !queue.length) return
  if (!canSendNow()) { scheduleSingleFlush(); return }
  flushing = true
  const batch = takeBoundedBatch(queue)
  try {
    await sendBatchWithTimeout(batch)
    recordTransportSuccess()
  } catch (error) {
    recordTransportFailure(error, batch)
    enterBackoff()
  } finally {
    flushing = false
    if (enabled && !disposed && queue.length) scheduleSingleFlush()
  }
}
```

- 默认失败批次不自动重投（诊断日志为尽力而为），统计丢失；后续正常事件按退避策略发送。若未来要求可靠重试，需配合 batchId 去重、最大重试次数和 TTL，避免重复记录。
- 队列满时优先淘汰 DEBUG/INFO，为 WARN/ERROR 预留额度；如果高优先级本身已超限，仍需有界并计数，不做无界保护。所有计数按原子快照传递，避免同一丢弃数在多批重复计入。
- 高级别事件也进入统一队列，不允许绕过并发限制同步发请求。错误日志在本地保留能力可另行设计。
- 不在 transport 失败回调中再次调用同一网络日志 transport。
- 所有 event.extra 不能覆盖保留字段（traceId、occurredAt、level、eventId）。

### 5.4 P0-D：日志分级及采样

| 类型 | 默认模式 | 诊断模式 |
|---|---|---|
| DEBUG request.start 等 | 默认不入队 | 按配置保留 |
| INFO 正常快速请求 | 低频采样或按窗口聚合计数/耗时摘要 | 保存完整但受限批次 |
| WARN 慢请求 | 保留，重复异常可按窗口聚合并记录计数与最大耗时 | 保留详细事件 |
| ERROR | 优先保留 | 优先保留 |
| SSE 重连/首帧异常 | 保留关键状态变化 | 保留生命周期及关联字段 |
| Renderer Long Task | 保留超过阈值的汇总及代表事件 | 可提高明细采样率 |

采样必须记录 sampled/dropped 数量；不应采样掉单次关键错误、无法解释的重连异常或用低采样数据冒充完整 P95。服务端详细业务日志维持其既有级别策略。

兼容现有 localStorage 键 octo-perf-log=0，默认模式建议 normal。支持 off/normal/diagnostic 三种模式及诊断模式自动过期。配置尽量使用已有设置基础设施，不在 P0 强制增加 UI。

**V1.1 行为变更声明**：现状 `disabled()`（`perf-log.ts:67-73`）只在 `send()` 入口检查（`perf-log.ts:176`），关闭后**队列中已有事件仍会按 timer 上报**；且全仓库无任何写入该键的代码，只能在 DevTools 手动设置。T11 要求「关闭时清除 timer 与待发送队列」属于**有意的语义变更**，需在 PR 说明中写明，避免被当作回归。

### 5.5 P0-E：服务端与日志文件

- 复用 packages/core/src/util/log.ts 的异步日志 sink；禁止在接口中 await 每条文件写入。
- 按事件级别调用对应 logger，在每条日志中保留 service、prefix、event、traceId、occurredAt、receivedAt、batchId 等字段，便于 grep。
- 将 /log/batch 纳入与 /log 等价的日志中间件排除规则，避免批量接口产生额外高频诊断日志。**V1.1**：`LoggerMiddleware` 是精确匹配（`middleware.ts:64`），必须显式扩展为 `/log` 与 `/log/batch`；同时 **HttpApi + fetch 路径需补 `disableLogger`**（`httpapi/server.ts:232-246` 的 `toWebHandler` 当前未传，导致 `/log` 请求自身写日志），否则批量接口会继续放大日志写入。
- **认证一致性（V1.1，P0）**：`groups/control.ts` / `groups/global.ts` 当前未声明 `.middleware(Authorization)`（对比 `groups/artifact.ts:228`、`groups/session.ts:547-549`），即 HttpApi 路径 `/log` 无认证。`/log/batch` 必须在**两个后端都强制认证**，并建议顺带修复既有 `/log` 的缺口；若本次不修，必须在风险表中显式记录该既存缺口及其影响。
- 接口认证、来源控制与现有本地服务安全策略一致，不新增开放的任意文件写入能力。
- 设置批次频率、请求体大小、service 名称及字段限制；对异常输入返回明确错误码，不泄露日志内容。**V1.1**：服务端限流当前不存在，需新增；且 `Log.create({ service })` 有 256 条 LRU 上限（`log.ts:457-465`，注释已说明 `/log` 使用客户端传入的 service 名），批量接口必须限制可用 service 名白名单，避免打爆 LRU。
- 客户端预算与服务端上限需对齐：服务端 `MAX_QUEUE_ENTRIES = 2000`、`MAX_QUEUE_BYTES = 8MB`、`MAX_ENTRY_BYTES = 1MB`（`log.ts:26-28`）。客户端 `maxQueueBytes = 1 MiB` / `maxEntryBytes = 8 KiB` 远小于服务端上限，属于安全侧；但仍需在压测中确认批量投递不会触发服务端 `degrade()`（`log.ts:171-184`）。
- 对 token、Authorization、API Key、Cookie、prompt、完整消息、base64、附件内容等敏感/大字段采用允许列表或脱敏摘要。目录和 session 标识根据诊断权限最小化；不要把用户历史日志直接发往外部系统。
- 日志文件继续沿用已实现的大小、归档、目录总量与降级策略。**V1.1**：`Log.stats()`（`log.ts:339-353`）**当前没有任何外部消费者**，仅 `startSummary`（`log.ts:295-307`）内部每 60s 读取；因此 §6 的 `serverLoggerQueue / dropped / degraded` 指标需要**新增读取路径**（如低频诊断接口或专用日志行），不能假设已有能力。

### 5.6 P1：Electron 独立 IPC 日志通道

P0 数据验证后评估：Renderer 只做轻量事件入队，通过现有安全 preload/IPC 暴露专门的异步批量日志接口，Main/独立工作线程统一处理本机落盘。仅允许结构化日志事件，不接受任意路径或原始命令；跨窗口协调并发、鉴权、生命周期、内存与退出时限。浏览器模式继续使用 /log/batch；若 Main 与服务端日志文件分离，必须定义关联与导出方式，避免丢失服务端 trace 证据。IPC 不天然保证低 CPU 成本，需要实际测量序列化及主进程负载。

## 6. 可观测性与诊断

增加低频、非递归的日志传输统计（建议暴露本地快照，而非每个计数都发 HTTP）：

| 指标 | 含义 |
|---|---|
| enqueued / sampled / droppedByLevel | 输入、采样、丢弃量 |
| queueEntries / queueBytes / highWatermark | 当前积压与峰值 |
| flushCount / sentEvents / batchSize | 批次效率 |
| inflight / transportTimeouts / failedBatches | 传输并发及失败 |
| reportDelayMs | 客户端事件发生到上报延迟 |
| serverAccepted / serverRejected | 按接口真实返回语义统计 |
| serverLoggerQueue / dropped / degraded | 已有后端日志 sink 状态（**V1.1**：`Log.stats()` 无外部消费者，需新增读取路径，见 §5.5） |
| switchToFirstPaintMs | 点击会话至新会话真实内容呈现 |

预期检索示例（日志字段格式随最终实现适配）：

```text
service=octo-perf [OCTO-PERF][HTTP][message] event=request.complete traceId=... batchId=... totalDurationMs=...
service=octo-perf [OCTO-PERF][SSE][event] event=connect.close connectionId=...
service=octo-perf [OCTO-PERF][SLOW] event=renderer.long_task durationMs=...
```

禁止使用服务端日志中全局相邻日志的 +Nms 当成请求执行耗时；必须使用该请求独有的 traceId、起止测量或 HAR 数据。

## 7. 用户侧问题复现与 A/B 测试

1. 记录客户端版本、安装包对应提交、操作系统、目录数量、目标会话消息数及子会话数。**V1.1 追加**：必须记录服务端后端（`hono` / `effect-httpapi`，见 `backend.ts:13-16`；dev/beta/local channel 默认 effect-httpapi）、是否设置 `OPENCODE_SERVER_PASSWORD`、是否处于 workspace 模式（`OPENCODE_WORKSPACE_ID`）——这三项直接决定 `/log` 的认证、自身日志写入与 404 行为。必要时采集脱敏的诊断日志。
2. DevTools Network 清空记录，固定同一环境、同一目标会话、同一缓存状态及测试步骤；记录所有 localhost /log、/log/batch、message、session、event 请求。
3. 在 Payload 查看 service、message、extra.batchSize、traceId、events。确认是否存在大量 batchSize=1 且 traceId 不同的日志；排除 /record/logger/* 产品埋点和其他来源。
4. A：旧版正常日志；B：旧版关闭 octo-perf-log=0 后刷新；C：优化版 normal；D：优化版 diagnostic。每组至少 30 次切换，冷热缓存分开，交替或重复执行以降低热缓存和背景任务偏差。
5. 对照 HAR 的 Queueing/Stalled、Waiting/TTFB、业务请求次数及体积、Renderer long task、CPU/内存、首屏可交互时间。Event/SSE 请求持续打开为正常特征，不能单凭总时长判断慢。
6. 关闭日志的对照只用于定位，不作为正式修复。测试后恢复原配置：localStorage.removeItem("octo-perf-log")（若原值并非默认，应恢复原值）。

测试矩阵：简单/复杂历史会话、20/200/800+ 历史消息、0/3/30+ 子会话、跨目录、连续快速切换、后台生成中、SSE 重连、休眠恢复、慢/不可用本地服务、Windows/macOS；浏览器模式至少覆盖核心协议与兼容性。

## 8. 自动化测试要求

| 编号 | 场景 | 必须验证 |
|---|---|---|
| T01 | 30 条小事件各有不同 traceId，同连接同一发送窗口 | 1 次批量 HTTP；30 个 traceId 全部保留 |
| T02 | 50 条触发 + timer 同时执行 | 无重复 flush、无并发超过 1 |
| T03 | 超 50 条或 128 KiB | 分为有界批次，顺序及事件计数可解释 |
| T04 | 多个 Client 指向同一连接 | 共享调度器，不因 Client 实例分裂 |
| T05 | 两个服务器/不同鉴权身份 | 事件不串服务，生命周期独立 |
| T06 | 500 条/1 MiB 队列超限 | 内存有界，优先淘汰低级别日志，丢弃计数准确 |
| T07 | 超大 UTF-8、多字节字段、循环对象、恶意保留字段 | 不崩溃，脱敏/截断/拒绝符合规则 |
| T08 | 超时、网络失败、429、500 | 有限退避，不重试风暴，不阻塞业务 |
| T09 | 老后端明确不支持 batch | 回退到一次 /log 批量信封，不逐条发送 |
| T10 | 新后端混合等级批量 | 单条行可检索、级别正确、独立时间与 traceId 保留 |
| T11 | off/normal/diagnostic 切换 | 关闭旧 timer/待发送队列，模式正确，诊断到期 |
| T12 | 服务器切换、窗口关闭、组件销毁 | 无悬挂 timer、旧队列误发或内存泄漏 |
| T13 | 日志接口自身报错 | 不产生递归 transport 日志 |
| T14 | 业务回归 | 主/子会话消息、产物、SSE、生成中状态、产品埋点功能无回退 |
| T15 | 多窗口/持续高频入队 | 符合声明的限流范围；统计、内存、磁盘边界稳定 |
| T16 | 敏感数据与认证 | 不泄露凭据、越权请求拒绝、无外部发送 |
| T17 | 低延迟、慢请求及 SSE 关联 | 所需关键日志可独立定位，事件顺序以 occurredAt 解读 |
| T18 | 两种后端路由、SDK 新旧组合 | 支持路径、兼容语义与错误码一致，无重复请求 |
| T19 | `/log` 与 `/log/batch` 的认证（V1.1） | 两个后端行为一致：无凭据均拒绝；不得出现「Hono 拒绝、HttpApi 放行」 |
| T20 | workspace 模式（V1.1） | `/log` 404 时不循环重试，能力探测只做一次并进入长退避/DISABLED，诊断快照记录原因 |
| T21 | 请求体超限与超大批次（V1.1） | 解析前拒绝或安全截断，不产生半写日志，不放大服务端 `degrade()` |

**执行方式（V1.1，必须按此执行，否则会出现「0 个用例通过」的假验收）**：

- `packages/app` 的 `bunfig.toml` 中 `[test] root = "./src"`，`package.json` 的 `test` / `test:unit` / `test:ci` 也都指向 `./src`，**默认 `bun test` 跑不到 `octoapp`**。必须显式传路径：
  `bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp`（在 `packages/app` 目录下执行）。
- 必须使用仓库 pinned 的 bun（根 `package.json` 的 `packageManager`，当前 `bun@1.3.13`）。本地 bun 1.4+ 会误报 `Export named 'jsxDEV' not found`，且**零断言被执行**，会把真实回归伪装成通过。
- 涉及 Solid DOM 的用例需追加 `--conditions=browser`，否则 `solid-js/web` 解析到 server build，`ResizeObserver` 相关逻辑静默失效。
- 服务端用例在 `packages/opencode` 下执行（如 `test/server/httpapi-sdk.test.ts`、`test/server/httpapi-bridge.test.ts`），并注意 `routes/instance/AGENTS.md` 的 parity 要求：改动 Hono 路由需同步 Effect HttpApi group/handler，并补 parity 覆盖。
- **`perf-log.ts` 与 `long-task.ts` 目前零测试覆盖**（`packages/app/octoapp/utils/` 下无对应 `*.test.ts`），T01–T13 全部为新增用例，不存在可复用的既有基线。
- 仓库风格要求尽量避免 mock（根 `AGENTS.md`）；建议通过**注入可控 transport / 可控时钟**验证调度行为，而不是 mock 整个模块。

使用 fake timers、可控 Promise 与可注入 transport 验证调度精确行为；后端集成测真实 HTTP/schema/日志 sink。真实 Electron 至少验证 Windows 和 macOS 的关键路径。测试用例优先使用仓库现有 Bun/测试工具链，并记录实际执行命令、通过数、失败原因；不能只以 typecheck 通过作为验收。

## 9. 验收标准与合入门禁

以下为建议目标，应根据基线明确测试窗口与机器条件，不能用目标值代替测量。

| 指标 | P0 验收目标 |
|---|---|
| 30 个独立 traceId、大小未超限的同窗口事件 | 1 次 HTTP 批量请求 |
| 普通会话切换稳定窗口（点击后 5 秒、无其他后台活动） | 性能日志 HTTP 请求 ≤ 2 次（**V1.1**：与 §5.3 的 `minSendIntervalMs = 2500` 配套；调整参数必须同步调整本指标） |
| 相同复杂会话复现路径 | 日志 HTTP 请求较旧版降低 ≥ 90%（基线存在充分请求量时） |
| 日志 HTTP 并发 | 每 Renderer/连接范围 ≤ 1；全局范围须按实际架构声明并测量 |
| 长时间持续写日志 | 队列条数/字节有界，无持续增长或泄漏 |
| 正常日志对业务首屏的额外影响 | 相比同版关闭日志组，P95 首屏增量目标 ≤ 100ms（同机同条件） |
| 业务首屏性能 | 不回退；缓存命中目标 P95 ≤ 300ms、普通冷加载目标 P95 ≤ 1s，跨模块目标非日志专项单独承诺 |
| 关键诊断 | WARN/ERROR、traceId、原始发生时间可检索，丢失有计数 |
| 认证与安全（V1.1） | `/log` 与 `/log/batch` 在两个后端认证行为一致；无凭据请求被拒绝；不泄露日志内容 |
| 服务端日志写入量（V1.1） | 批量接口不得因中间件/Effect logger 产生额外高频日志；`/log` 请求自身不再写请求日志 |
| 兼容与稳定 | 新旧前后端兼容，日志失败不影响发送消息、切换会话、Agent 任务及 SSE |
| 自动化 | T01–T21 核心用例通过，平台差异及未验证项显式记录 |

当超过单批字节数或持续背景生成时，日志请求可以超过普通会话指标，但必须满足并发、节流、队列和相对降幅要求。不能用关闭日志功能或减少业务同步来达标。

## 10. 分阶段开发计划

| 里程碑 | 任务 | 完成条件 |
|---|---|---|
| M0 基线取证 | 回查发起方、HAR、旧/新版 /log 代码路径；记录后端（hono/effect-httpapi）、鉴权与 workspace 模式 | 证据表、版本 SHA、A/B 基线、**范围决策结论** |
| M1 最小止血 | 去掉 traceId 拆批；使用单请求信封；限制在途并发；修 `extra` 覆盖保留字段；声明去掉外层 trace header 的语义变化 | T01/T02 通过，原 traceId 可按事件字段定位 |
| M2 调度治理 | 连接身份共享队列（`ServerConnection.HttpBase` 派生）、字节边界、限流、超时、背压、显式 dispose 生命周期 | T03–T08/T11–T13 通过；无悬挂 timer 与旧队列误发 |
| M3 协议与服务 | /log/batch、独立事件日志、双后端与兼容、脱敏、**认证 parity**、**`disableLogger`**、body limit 可行性验证 | T09/T10/T16–T21 通过；SDK/文档/现有 parity 测试同步更新 |
| M4 端到端验证 | Debug/normal/off 对照，复杂会话、跨目录、Windows/macOS | 验收表全部填实际值，业务回归通过 |
| M5 架构演进（P1） | IPC 独立通道与多窗口全局限制评估 | 独立 ADR、基准数据及演进计划 |

**M0 范围决策点（V1.1 新增，P0 范围由它决定）**：M0 结束时必须给出「`/log` 链路（含其自身产生的日志写入）在用户卡顿场景中的耗时与请求占比」量化结论，并按下表收敛范围：

| M0 结论 | P0 范围 |
|---|---|
| `/log` 相关请求/日志写入占比显著（例如请求数占切换期请求总数 ≥ 20%，或 HAR 中存在明显 Queueing/Stalled 排队） | 执行 M1–M4 全量 |
| 占比低且无排队证据，但存在请求数放大（多 traceId 拆批） | **P0 收缩为 M1 + 单在途并发上限**；M2/M3 降级为 P1，按独立任务排期 |
| 既无放大也无占比（复现路径中 `/log` 请求数极少） | 仅保留 M1 作为低风险清理，M2–M4 全部降级；把资源投向子会话 `limit=800` 与 1+N 级联专项 |

M1 可作为低风险独立 PR 尽快止血，但如现有旧接口的批次日志语义不足，必须在 PR 说明兼容模式限制并安排 M3。每个阶段独立提交、可审阅、可回退。任何版本不得删掉用于用户问题定位的既有关键字段。**范围收缩属于正常结论，不得为「做完 M1–M4」而编造证据。**

## 11. 风险与回滚

| 风险 | 控制措施 |
|---|---|
| trace 关联丢失 | 业务请求继续传 header；日志批次每条保留 traceId；逐条检索自动化 |
| 诊断日志缺失或合并后级别误判 | 原生 batch 独立级别；兼容语义明确；队列丢弃计数 |
| 老版本服务接口不支持 | 能力探测与单批兼容回退；保留原 /log |
| 队列长驻、切换服务误发 | 连接身份隔离、dispose、取消和有界容量 |
| 日志风暴导致本地服务拥塞 | 单路传输、速率限制、字节限制、退避 |
| 批量请求过大反而增加 CPU | 解析前体积限制、序列化预算、真实低端机测试 |
| 采样影响性能统计可信度 | 明确采样策略与独立直方图；不要把采样结果当全量 |
| IPC 引起 Main 卡顿或安全边界扩大 | P1 独立验证、严格 payload 与来源校验 |
| 新接口继承 HttpApi 无认证缺口（V1.1） | `/log/batch` 在两个后端都强制认证；补 parity 测试 T19；既有 `/log` 缺口单独记录并跟进 |
| Effect logger 未关闭导致日志放大（V1.1） | `toWebHandler` 补 `disableLogger` 或路由级排除；验收项「服务端日志写入量不增加」 |
| 404 被误判为「不支持 batch」（V1.1） | 能力探测每连接只做一次；workspace 模式直接进入 DISABLED 并记录原因（T20） |
| 请求体大小限制无法实现（V1.1） | M3 先验证实现位置；不可行时降级为 schema + 条数限制，并在文档中声明残留风险 |
| batcher 泄漏 / 旧队列误发（V1.1） | 显式 `dispose(identity)`；T12 覆盖服务器切换、窗口关闭、组件卸载 |

回退开关：在配置系统中提供 batch-v1 / compat-batch / off，优先回退为 compat-batch；仅紧急诊断场景允许临时关闭性能日志。不建议恢复逐条并发 /log 的旧行为。保留原 API 兼容，部署失败时可独立回滚新增接口与调度器，回滚过程不改变会话数据库格式。

## 12. 交付清单

- 源码修改及接口 schema / SDK 更新。**V1.1 明确影响面**：① Hono `routes/control/index.ts:108-159` 与 Effect `groups/control.ts:61-72` + `handlers/control.ts:26-30` 两侧 schema；② 重新生成 SDK（`./packages/sdk/js/script/build.ts`，注意 `packages/sdk/openapi.json` 中 `/log` body 为 `additionalProperties: false`）；③ 更新 `packages/web/src/content/docs/*/sdk.mdx` 与 `*/plugins.mdx`；④ 保持或显式更新 `test/server/httpapi-sdk.test.ts:289,331`、`test/server/httpapi-bridge.test.ts:900-909`、`script/httpapi-exercise.ts:860-862`；⑤ 遵守 `routes/instance/AGENTS.md` 的 Hono/HttpApi parity 要求。
- 调度器单测、双后端或实际支持后端集成测试、Electron 回归记录。**V1.1**：需记录实际执行命令（含 `bunx --bun bun@1.3.13`、`--preload ./happydom.ts ./octoapp`、必要时 `--conditions=browser`）与通过/失败用例数；`perf-log` 现状零覆盖，新增用例需说明基线。
- 优化前后 HAR（脱敏）、日志样例及性能对比表。
- 版本与兼容性说明、配置项说明、回滚操作。
- PR 描述列出实际源码路径、提交 SHA、测试命令、结果及仍未实测的平台。
- **M0 范围决策结论**（V1.1）：`/log` 链路占比的量化依据，以及 P0 是否收缩为 M1 + 单在途上限。
- 任何未通过门禁的项目不得宣称已完成；如需例外，列明风险及后续负责人。

## 13. 给开发 Agent 的长程任务提示词

> 请以本方案书为实施任务书，在 UXAI 当前 dev 基线上建立独立优化分支，先记录 HEAD SHA 并核对现有 /log、perf-log、SDK 与双后端路径。**先执行 M0 取证并给出范围决策结论**：若 `/log` 链路（含其自身产生的日志写入）占比低且无排队证据，P0 收缩为 M1 + 单在途并发上限，M2/M3 降级为 P1——范围收缩是正常结论，不得为「做完 M1–M4」编造证据。按 M0—M4 自主推进日志性能专项，优先修复按 traceId 拆批造成的日志风暴，再实现连接范围共享的有界队列（连接身份由 `ServerConnection.HttpBase` 派生，不得继续用 client 对象身份）、单并发/节流/退避、显式 dispose、原生批量接口及旧版兼容。`/log/batch` 必须在 Hono 与 Effect HttpApi 两侧都强制认证，并补 `disableLogger`/中间件排除，避免批量接口产生额外日志；能力探测不得把 404 一律当作「不支持 batch」（workspace 模式下 `/log` 本身即 404）。必须保留每条事件的 traceId、级别、发生时间和关键诊断字段，不改动会话业务语义，不以关闭日志代替修复；去掉外层 trace header、关闭开关时清空队列属于行为变更，必须在 PR 说明中显式声明。测试必须按 §8 的命令执行（`packages/app` 默认 test root 为 `./src`，需显式跑 `./octoapp` 并使用仓库 pinned bun），记录可复现命令、通过/失败用例数与量化指标；不能只以 typecheck 通过作为验收。如环境无法验证真实客户端，明确阻塞项和剩余验收，不编造结果。每阶段完成后更新任务进度、风险和测试证据，遇到可修复问题持续自主迭代；涉及改变协议兼容性、删除诊断能力、修复既有 `/log` 认证缺口或需要外部权限时再向负责人确认。最终提供 PR 及完整验收报告，P1 IPC 演进单独规划。

## 14. 实施记录（M1 + M2 模块内治理）

本节记录在 `docs/make-log-upload-plan-v1.1` 分支上的实际落地范围与证据。**未取得真实客户端 HAR**（无用户侧复现环境），因此按 §10 决策点收敛范围：只做可静态验证、可用单测覆盖的改动，不动服务端协议。

### 已实施

| 项 | 内容 | 位置 |
|---|---|---|
| M1 真正批量 | 删除 flush 中按 traceId 的 Map 分组与 `Promise.all`；一次 flush 只发一个请求 | `packages/app/octoapp/utils/perf-log.ts` |
| M1 保留字段保护 | 事件体改为「先展开 extra、后写保留字段」，业务字段不再能覆盖 `traceId` / `occurredAt` / `level` / `prefix` / `event` | 同上 |
| M2 调度治理 | `minSendIntervalMs = 2500`（与 §9「5 秒 ≤ 2 次」配套）、单批 50 条 / 128 KiB、单条 8 KiB 超限降级为摘要、队列 500 条 / 1 MiB、3s 可取消超时、失败退避 2s→30s 且失败批次不重投 | 同上 |
| M2 生命周期 | 新增 `disposePerfLogger(client)`；在 `global-sdk.tsx`（eventSdk）与 `sync.tsx`（快照 client）卸载时释放队列与 timer | `perf-log.ts`、`context/global-sdk.tsx`、`context/sync.tsx` |
| 可观测 | 新增 `perfLogStats()` 本地快照（enqueued / droppedByQueue / droppedByTransport / truncated / batches / sentEvents / failedBatches / timeouts），不发 HTTP、不递归 | `perf-log.ts` |
| 健壮性 | 序列化用 replacer 兜住循环引用与 BigInt；传输层忽略 signal 时用 `Promise.race` 保证 flush 一定收敛，避免 `flushing` 永久为 true | `perf-log.ts` |
| 测试 | 新增 `perf-log.test.ts`（9 个用例，覆盖 T01/T02/T03/T06/T07/T08/T11/T12 的客户端侧语义） | `packages/app/octoapp/utils/perf-log.test.ts` |

### 行为变更（必须在 PR 说明中声明）

1. 批量请求**不再携带外层 `x-octo-trace-id` header**，服务端 `traceIDFrom` 会自生成 UUID；检索以事件字段中的 `traceId` 为准。业务请求自身的 header 不变。
2. `octo-perf-log=0` 关闭后，**队列中已排队的事件不再上报**（原实现只拦截新事件）。

### 未实施（需独立 PR 或真实客户端证据）

- M3 原生 `/log/batch`、双后端 schema、SDK 重新生成、web 文档与 parity 测试更新。
- HttpApi `control` / `global` group 的认证缺口修复（§5.5 R1），属安全变更，需单独评审。
- HttpApi + fetch 路径的 `disableLogger`（§5.5 R2）。
- 请求体大小限制（§5.2 R4，实现位置未验证）。
- 连接身份统一（§4 R5）：当前仍按 client 实例分队列，未改为 `ServerConnection.HttpBase` 派生身份；`global-sync.tsx` 的 sdkCache client 未接入 dispose。
- 分级采样（§5.4）与 P1 IPC 通道。
- M4 真实客户端 HAR 对照与 §9 量化验收：**未执行**，因此本文不宣称任何性能收益数字。

### 自测证据

- `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils ./octoapp/context`（`packages/app`）：413 pass / 0 fail。
- 全量 `./octoapp`：2160 pass / 336 fail；基线（stash 掉本次改动）为 2151 pass / 336 fail，失败集合不变，差值即新增的 9 个用例。
- `bun run typecheck`（`packages/app`）：仍为 dev 上既有的 3 个错误（`schedule-content.test.tsx:64`、`make/index.tsx:2987/2988`），本次改动未新增类型错误。

## 15. 第二轮：PR #1299（2e503bd）合入阻塞修复

本轮按评审提出的 7 项阻塞问题修复，**不扩大服务端协议改造范围**（仍只用现有 `POST /log`，未新增 `/log/batch`）。

| # | 评审问题 | 修复 | 位置 |
|---|---|---|---|
| 1 | 未实现连接级共享调度器 | 新增 `perfConnectionKey({ url, username?, password? })`（口令只参与 FNV-1a 摘要，不入 key/日志）；`createPerfLogger(client, { directory, identity })` 按连接身份共享调度器，`inflight` 保证同一 Renderer、同一连接最多一个请求在途；批次只取同一 client 的事件，避免混用鉴权 / directory 头 | `perf-log.ts`、`global-sdk.tsx`（暴露 `logIdentity`）、`sdk.tsx`、`sync.tsx`、`global-sync.tsx` |
| 2 | 退避可被新日志入队绕过 | 引入 `backoffUntil` 时间戳；`flush()` 作为**唯一发送入口**统一检查 disposed / 空队列 / 关闭开关 / `backoffUntil` / 最小间隔；入队达阈值只「请求发送」，不再直接发请求 | `perf-log.ts` |
| 3 | 队列字节容量越界 | `admit()` 改为循环淘汰直到条数与字节同时满足；单条超 `MAX_ENTRY_BYTES` 先降级摘要，仍超限则硬丢弃（`droppedOversize`）；`takeBatch()` 对超 `MAX_BATCH_BYTES` 的单条直接丢弃而不是放行 | `perf-log.ts` |
| 4 | 入队前未做安全序列化与快照 | 入队即 `safeStringify`（循环引用 → `"[Circular]"`，BigInt → 字符串）并 `JSON.parse` 回写为纯 JSON 快照：SDK 再次 stringify 不会抛错，且入队后业务侧改对象不再污染事件 | `perf-log.ts` |
| 5 | dispose 后旧 logger 重建队列；Long Task / GlobalSync 缓存生命周期缺失 | logger 持有自己的 `LoggerState`，dispose 后永久失效且不再查找/创建调度器；同一连接最后一个 logger 释放时才销毁调度器（清 timer、abort 在途、清队列、移出注册表）；`startLongTaskMonitor` 改为返回 `stop()` 并在 `global-sdk` 卸载时先停 observer 再 dispose；`global-sync` 新增 `perfCache`，与 `sdkCache` 同生命周期，`onDispose` 一并释放 | `perf-log.ts`、`long-task.ts`、`global-sdk.tsx`、`global-sync.tsx` |
| 6 | SDK HTTP 错误未识别 | 新增 `classifyResult()`：SDK 默认不抛（返回 `{ data, error, response }`），显式识别 `error` / 非 2xx / `response.ok === false`；失败计数区分 `httpErrors` / `transportErrors` / `timeouts` / `aborted`，成功才计入 `batches` / `sentEvents` | `perf-log.ts` |
| 7 | 缺少自动化测试与真实客户端对照 | 新增/扩充单测（19 用例）与**真实 SDK 集成测试**（5 用例，真实 `createOpencodeClient` + 子进程 `Bun.serve` 真实 TCP）；Windows/macOS 会话切换 HAR 对照**未执行**，见下 | `perf-log.test.ts`、`perf-log.sdk.test.ts` |

### 行为变更（累计）

1. 批量请求不再携带外层 `x-octo-trace-id` header，检索以事件字段 `traceId` 为准。
2. `octo-perf-log=0` 关闭后已排队事件不再上报。
3. 同一服务器连接的多个 SDK client 现在共享一个调度器（原先每个 client 一条队列），单批只取同一 client 的事件。
4. 超限事件可能被摘要或硬丢弃，丢弃量在 `perfLogStats()` 中可观测。

### 自测证据

- `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils ./octoapp/context`：**428 pass / 0 fail**（较上一轮 +15：单测 9 → 19，新增真实 SDK 集成 5）。
- 真实 SDK 集成测试覆盖：同连接双 client 合并为一次真实 `POST /log` 且 `maxInflight === 1`；循环引用 / BigInt 真实请求成功；服务端 500 在 SDK 不抛与 `throwOnError` 两种客户端下分别计入 `httpErrors` / `transportErrors`；成功计入 `batches` / `sentEvents`。
- 为消除新增类型错误，4 个既有测试 fixture 补齐 `logIdentity`（`schedule-content`、`schedule-create-dialog`、`schedule-sidebar-section`、`studio-session-sections`）。
- `bun run typecheck`（`packages/app`）：仍只有 dev 既有的 3 个错误（`schedule-content.test.tsx:65` 缺 `connected`、`make/index.tsx:2987/2988`），本轮未新增。
- 组合运行 `./octoapp/utils ./octoapp/context ./octoapp/components/schedule-sidebar-section.test.tsx ./octoapp/pages/studio/studio-session-sections.test.tsx` 时后两个文件因 `@solidjs/router` 的 `useLocation` 导出解析失败而失败；**在上一提交（未含本轮改动）上复现同样 2 个失败**，属既有问题。

### 阻塞项（未完成，不得宣称已验收）

- **Windows/macOS 真实客户端会话切换 HAR 对照未执行**：当前环境没有可复现的桌面客户端与用户侧会话数据，且 `packages/app/AGENTS.md` 明确禁止重启应用 / 服务进程。因此 §9 的量化验收（5 秒内 ≤ 2 次、降幅 ≥ 90%、P95 首屏增量 ≤ 100ms）**仍无实测数据**。
- 真实 SDK 集成测试中，服务端运行在独立子进程、并关闭了 happy-dom 的同源策略（本包 bunfig 预加载 happy-dom 会替换全局 `Response`/`fetch`，进程内 `Bun.serve` 不可用）。它验证的是「真实 SDK + 真实 TCP + 真实 JSON 序列化」，**不等价于 Electron 渲染进程内的端到端验证**。
- M3 原生批量接口按约定暂不推进，待 M1 实测数据（HAR）出来后再决策。

## 16. 第三轮（最终）：合入阻塞修复与验收报告

### 16.1 评审建议合理性分析

| # | 建议 | 结论 | 依据 |
|---|---|---|---|
| 1 | GlobalSync 整体卸载时强制释放所有 PerfLogger 与 SDK 缓存 | **合理，已实施** | 现状只在 `children.onDispose(directory)` 里按目录淘汰；整体卸载时 `perfCache` / `sdkCache` 不清理，模块级 `byIdentity` 会继续持有 Scheduler，迟到的异步 `queryFn` 还会把缓存重建 |
| 2 | 验证 Electron 传输层 AbortSignal 取消能力，修复「超时后旧请求仍在跑、新请求继续发」 | **合理，且实测证明比建议更严重** | 真实 SDK + 真实 TCP 实测：客户端 abort 后传输 promise 立即 reject，但服务端请求仍在执行（`requests=2, inflight=2, maxInflight=2`）。即**客户端收敛 ≠ 请求结束**，任何「abort 后放行新请求」的设计都会重叠 |
| 3 | 日志入口完整异常隔离 | **合理，已实施** | `extra` 可能是带 getter / Proxy 的对象，`{...extra}` 展开即会抛错并冒泡到业务调用方 |
| 4 | 真实 SDK 集成测试等待全量发送完成，验证单在途 / 无重复 / 数量一致 | **合理，已实施** | 上一轮只等首个请求，无法发现丢事件、重复或后期间隔重叠 |
| 5 | 完善丢弃统计，避免销毁 / 关闭时静默丢失 | **合理，已实施** | `reset()` 直接清空队列，未计入任何计数 |
| 6 | 同步 dev、解决冲突、完成 CI 与 HAR 对照 | **部分可做** | 同步 dev 与冲突可做；CI 只能以本地 typecheck + 测试替代；**Windows/macOS HAR 对照仍无法执行**（无客户端环境，且禁止重启应用 / 服务进程） |

### 16.2 修复内容

| # | 修复 | 位置 |
|---|---|---|
| 1 | `global-sync` 新增 `disposed` 标记与整体卸载 `onCleanup`：强制 dispose 全部 PerfLogger、清空 `perfCache` / `sdkCache`；卸载后 `sdkFor` 不再写缓存、`perfFor` 返回 `NOOP_PERF_LOGGER`，杜绝异步回调重建 | `context/global-sync.tsx` |
| 2 | **取消能力不再被依赖**：超时改为「软超时」（计数 + 退避，**不 abort**）；在途名额按「底层传输是否收敛」计（`pendingTransports`），旧请求未收敛前绝不发新请求；超过 `HARD_STALL_MS = 30s` 计 `stalledTransports` 并继续停发；销毁时仍尽力 abort，但调度器已停止发送 | `utils/perf-log.ts` |
| 3 | `send()` 整体 `try/catch` 隔离，异常计入 `entryErrors`，业务调用方永不收到日志链路异常 | `utils/perf-log.ts` |
| 4 | 真实 SDK 集成测试新增「多 Client 全量发送完成」用例：120 事件跨 2 个 client，等待全部到达后断言事件总数一致、traceId 无重复、`maxInflight === 1`、每批只含单 client | `utils/perf-log.sdk.test.ts` |
| 5 | `reset(scheduler, reason)` 统计销毁 / 关闭时的丢失（`droppedByDispose` / `droppedByDisable`，含尚未上报的丢弃计数） | `utils/perf-log.ts` |
| 6 | 合并 `origin/dev`（`bd3b92db2`），解决 `schedule-content.test.tsx` 冲突：保留本分支 `logIdentity` 与 dev 的 `connected`，并去掉 dev 侧重复的 `connected` 键（对象字面量重复键会报 TS1117） | 合并提交 `054993a4a` |

### 16.3 行为变更（相对上一轮）

1. **超时不再 abort 底层请求**（改为软超时 + 停发）。原因见 16.1 第 2 条：取消能力不可依赖，重叠风险高于超时收益。
2. 传输卡死（> 30s 未收敛）时该连接**停止发送**并计数，不再为了「腾位置」而重叠发送；队列继续按硬上限淘汰，丢弃量可观测。
3. GlobalSync 整体卸载后，迟到的异步回调拿到的是空 logger，不再产生任何日志请求。

### 16.4 自测证据

- `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils ./octoapp/context`：**433 pass / 0 fail**（单测 22 + 真实 SDK 集成 7）。
- 全量 `./octoapp`：**2183 pass / 360 fail**；合并 dev 后、不含本轮改动的基线为 **2178 pass / 360 fail**——失败集合不变，差值即本轮新增用例。
- `bun run typecheck`（`packages/app`）：**通过（exit 0）**。合并 dev 后既有的 3 个错误已被 dev 修复，本轮未新增任何类型错误。
- 真实 SDK 集成实测输出：`requests=1 maxInflight=1 serverAborted=0 softTimeouts=1`——旧请求挂起期间未发出第二个请求，且服务端未观察到取消（与「不依赖取消能力」的设计一致）。

### 16.5 最终验收结论

- **M1（真正批量）+ M2（模块内调度治理）客户端侧已完成并有自动化测试覆盖**：伪批量、保留字段覆盖、退避绕过、容量越界、序列化异常、dispose 重建、SDK 错误识别、连接级单在途、整体卸载泄漏、丢弃统计均已修复并有对应用例。
- **未完成 / 不得宣称已验收**：
  - §9 量化验收（5 秒内 ≤ 2 次、降幅 ≥ 90%、P95 首屏增量 ≤ 100ms）**无实测数据**——Windows/macOS 真实客户端 HAR 对照未执行。
  - 远端 CI 未运行；本报告以本地 typecheck + 测试为准。
  - 真实 SDK 集成测试使用子进程服务并关闭 happy-dom 同源策略，**不等价于 Electron 渲染进程内端到端验证**；Electron 传输层的取消能力仍未实测（本轮已改为不依赖它）。
- M3 原生批量接口按约定暂不推进，待 M1 实测数据（HAR）出来后再决策。

## 17. 第四轮：Scheduler 生命周期与请求创建异常边界

### 17.1 建议合理性分析

| # | 建议 | 结论 | 依据 |
|---|---|---|---|
| 1 | 同一连接的 Scheduler 销毁并重建后，旧请求未结束前不得发新请求 | **合理，已实施** | 上一轮把在途计数放在 Scheduler 上（`pendingTransports`），而 `disposePerfLogger` 会销毁 Scheduler 并从 `byIdentity` 移除；此时同一连接新建的 Scheduler 在途计数归零，会在旧请求仍执行时发出新请求——连接级单在途约束被跨生命周期击穿 |
| 2 | 请求创建与传输注册纳入完整 try/catch/finally | **合理，已实施** | 上一轮 `client.app.log(...)` 在 `try` 之外调用：SDK 同步抛错（client 结构异常 / getter 抛错）会让 `flush` 以异常结束，`inflight` 永久为 true、`softTimeout` 泄漏，且 `void flush()` 产生未处理 Promise rejection |

### 17.2 修复内容

| # | 修复 | 位置 |
|---|---|---|
| 1 | 引入**连接级在途账本** `Ledger { pending, since, stallCounted, orphaned }`，按连接身份（无身份时按 client）保存在模块级 `ledgers` / `clientLedgers`，**生命周期独立于 Scheduler**；`schedulerFor` 先解析账本再决定是否新建 Scheduler，因此销毁重建后仍受同一账本约束；账本在「已销毁且在途归零」时才回收 | `utils/perf-log.ts` |
| 2 | `flush` 拆为 `flush`（最外层兜底，永不 reject）+ `flushOnce`；**请求创建与传输注册移入 try**，同步抛错走 `recordFailure`；`finally` 始终清理 `softTimeout` / `controller` / `inflight` 并重新排期；`Promise.resolve(...)` 归一化非 Promise 返回值 | `utils/perf-log.ts` |

### 17.3 行为变更

- 传输卡死或同步抛错时，连接级在途保护**跨 Scheduler 生命周期**生效：宁可停发并计数（`stalledTransports`），也不重叠发送。
- 同步抛错不再产生未处理 rejection，`inflight` 不会永久锁定，后续批次可继续发送。

### 17.4 自测证据

- 新增 2 个用例（均已验证**在上一提交 `6e00a83b7` 上会失败**，修复后通过）：
  - 「Scheduler 销毁并重建后，旧请求未收敛前不发新请求」
  - 「SDK 同步抛错：不产生未处理 rejection，inflight 不永久锁定」
- `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils ./octoapp/context`：**435 pass / 0 fail**（单测 24 + 真实 SDK 集成 7）。
- 全量 `./octoapp`：**2185 pass / 360 fail**；合并 dev 后、不含本轮改动的基线为 **2178 pass / 360 fail**，失败集合不变。
- `bun run typecheck`（`packages/app`）：通过（exit 0）。
- 真实 SDK 集成实测：`requests=1 maxInflight=1 serverAborted=0 softTimeouts=1`。

### 17.5 验收结论（不变）

客户端侧 M1 + M2 已完成并有自动化覆盖；**§9 量化验收仍无实测数据**（Windows/macOS 真实客户端 HAR 对照未执行、远端 CI 未运行），不得宣称性能收益数字；M3 原生批量接口待实测数据后再决策。

## 18. 第五轮：连接级 Ledger 的两个生命周期边界

### 18.1 建议合理性分析

| # | 建议 | 结论 | 依据 |
|---|---|---|---|
| 1 | 新 Scheduler 接管旧 Ledger 时恢复活跃状态，修正 `orphaned` 与回收条件，禁止仍被活跃 Scheduler 引用的 Ledger 被提前删除 | **合理，已实施** | 上一轮用 `orphaned` 布尔标记：dispose 置 true、新 Scheduler 接管时**不复位**；当旧请求收敛时 `settleTransport` 会因 `orphaned` 直接把账本从 `ledgers` 删除——即使此时新 Scheduler 仍活跃引用它。之后同连接再建 Scheduler 会拿到**全新账本**（在途归零），在途保护再次失效 |
| 2 | Scheduler 销毁时避免因主动 abort 导致客户端 Promise 提前收敛、服务端请求仍在执行而错误释放在途名额 | **合理，已实施** | 上一轮 dispose 会 `controller.abort()`；实测已证明「客户端 Promise 收敛 ≠ 服务端请求结束」，abort 恰好会提前释放名额，让同连接的新 Scheduler 发出重叠请求 |

### 18.2 修复内容

| # | 修复 | 位置 |
|---|---|---|
| 1 | `Ledger.orphaned` 改为**引用计数 `owners`**；`schedulerFor` 新建 Scheduler 时 `owners++`（接管即恢复活跃）；新增 `reclaimLedger()`，回收条件统一为「`owners === 0` 且 `pending === 0`」，dispose 与 settleTransport 都走它 | `utils/perf-log.ts` |
| 2 | dispose **不再 abort** 在途请求：保留在途名额直到传输自然收敛；本 Scheduler 已停止发送，不会产生新请求 | `utils/perf-log.ts` |

### 18.3 行为变更

- 销毁 logger 不再中止在途日志请求（改为等待自然收敛 + 计数），以换取连接级单在途不被跨生命周期击穿。
- 账本回收条件由「已销毁 + 在途归零」改为「无活跃 Scheduler 引用 + 在途归零」。

### 18.4 自测证据

- 新增 / 改写用例（**均已验证在上一提交 `4fe1ad9` 上会失败**，修复后通过）：
  - 「销毁不再 abort：在途名额保持占用，旧请求收敛前不发新请求」
  - 「A→B→C 连续 Scheduler 重建：账本不被提前回收，全程单在途」（覆盖「B 活跃期间账本被提前回收 → C 立即发送」的缺陷路径）
  - 真实 SDK 新增「销毁重建后仍保持 HTTP 单在途（A→B→C）」：实测 `requests=3 maxInflight=1`
- `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils ./octoapp/context`：**437 pass / 0 fail**（单测 25 + 真实 SDK 集成 8）。
- 全量 `./octoapp`：**2187 pass / 360 fail**；合并 dev 后基线 **2178 pass / 360 fail**，失败集合不变。
- `bun typecheck`（仓库根，等价 CI typecheck job）：**12/12 通过**。
- `bun turbo test:ci test:voice:ci test:studio:ci`（等价 CI unit job）：**7/8 成功**；`opencode#test:ci` 在本机以 `Trace/BPT trap`（exit 133）原生崩溃，本轮改动不涉及 `packages/opencode`，属本机环境问题。

### 18.5 合入前需要知道的两件事

1. **CI 的 unit job 不覆盖本次新增测试**：`packages/app` 的 `test:ci` 只跑 `./src`，`test:studio:ci` 只跑 studio 相关路径；`octoapp/utils/perf-log*.test.ts` 不在任何 CI 任务中。若要让本轮测试进 CI，需要单独调整 `package.json` 脚本——属范围外，留作独立跟踪项。
2. 远端 CI 结论以实际 PR 检查为准；本报告只覆盖本地等价命令。
