# 集成点清单（integration-points）

基线 `origin/dev` @ `90d05ab00`。所有行号以该 commit 为准，实施时需复核。

## A. 服务端新增文件

| 文件 | 职责 |
|---|---|
| `src/model-status/key.ts` | `modelKey` 生成/解析（`providerID::encodeURIComponent(modelID)`） |
| `src/model-status/redact.ts` | 错误信息脱敏（header / query token / Bearer / sk- 前缀） |
| `src/model-status/schema.ts` | 原因枚举、`ModelStatus` / `ProviderHealth` schema、事件定义 |
| `src/model-status/tracker.ts` | 请求生命周期追踪（per-directory 状态，幂等结束） |
| `src/model-status/engine.ts` | 纯函数状态合成（二维合成表 + reasonCode 选择） |
| `src/model-status/manager.ts` | 按 directory 的单例：聚合 tracker + health，sequence、过期定时器、事件发布 |
| `src/model-status/probe.ts` | Provider 探测适配（端点/鉴权/代理解析与 `resolveSDK` 同源） |
| `src/model-status/health.ts` | 探测调度（并发上限、任务复用、retryAfter 退避、失败计数） |
| `src/config/model-status.ts` | 配置段（Effect Schema + zod 派生） |

## B. 服务端修改点

| 文件 | 改动 |
|---|---|
| `src/session/llm.ts` | `StreamInput` 增加 `modelRequest?: { requestID, kind, attempt? }`；在 `stream()` 内插入 begin / sent / first-token / 终态采集；`run()` 失败也要结束条目 |
| `src/session/processor.ts:907` | 生成逻辑 `requestID`，传入 `llm.stream`；在 `SessionRetry.policy.set`（`:931`）标记重试中；在 `Effect.catch(halt)` / `onInterrupt` 路径调用 finish 兜底 |
| `src/session/prompt.ts`（标题 `:304`、`:385`） | 传 `kind: "title"` |
| `src/session/compaction.ts`（`:898`、`:1287`） | 传 `kind: "compaction"` |
| `src/memory/extract.ts:411` | 传 `kind: "auxiliary"` |
| `src/studio/prompt-expansion.ts:447`、`src/studio/studio-service.ts:1013,1270` | 传 `kind: "auxiliary"` |
| `src/config/config.ts` | 挂载 `model_status` 配置段 |
| `src/server/routes/instance/model-status.ts`（新） | Hono 路由 |
| `src/server/routes/instance/index.ts` | `.route("/model-status", ...)` + HttpApi 转发块 |
| `src/server/routes/instance/httpapi/groups/model-status.ts`（新） | HttpApi 契约 |
| `src/server/routes/instance/httpapi/handlers/model-status.ts`（新） | HttpApi 实现 |
| `src/server/routes/instance/httpapi/api.ts` | `.addHttpApi(ModelStatusApi)` |
| `src/server/routes/instance/httpapi/server.ts` | 注册 handlers |
| `src/agent/agent.ts:950-1011` | 旁路（`streamObject`/`generateObject`）——第一版不采集，记录为已知缺口 |

## C. SDK

`./packages/sdk/js/script/build.ts`（生成 OpenAPI + client + types）。

## D. 前端（octoapp）

| 文件 | 改动 |
|---|---|
| `octoapp/utils/model-key.ts`（新） | 与服务端一致的 `modelKey` 算法 + 单测 |
| `octoapp/context/model-status.tsx`（新） | `createSimpleContext` + `event.listen` + 快照拉取 + `sequence` 丢弃 + 刷新 |
| `octoapp/octo.tsx`（`ModelsProvider` 旁） | 挂 `ModelStatusProvider` |
| `octoapp/components/dialog-select-model.tsx` | 行内 8px 圆点（`:106-117`）、状态文案（`itemWrapper` / `model-tooltip.tsx`）、刷新入口（`action` / 分组头） |
| `octoapp/i18n/en.ts`、`zh.ts` | `model.status.*` key |

## E. 生命周期与清理

- 状态按 directory 存于模块级 `Map`，首次访问创建。
- 创建时 `registerDisposer((dir) => ...)`（`src/effect/instance-registry.ts`）清理该 directory 的状态、定时器、在飞探测。
- 事件发布使用模块级 `Bus.publish`（`src/bus/index.ts:201`）+ `Instance.restore(ctx, ...)` 恢复 instance 上下文。

## F. 不改动

- `packages/app/src/**`（上游遗留副本）。
- `src/provider/provider.ts` 的 `fetch-debug` logger（保持原样，不依赖它）。
- Electron 主进程 / IPC。
