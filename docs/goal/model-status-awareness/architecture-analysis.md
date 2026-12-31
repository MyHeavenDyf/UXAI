# P0 架构分析

基线：`origin/dev` @ `90d05ab00`（分支 `feat/model-status-awareness`）。所有结论已在该 commit 上核验，P1 起若基线变化需复核。

## 1. 进程与通信

| 事实 | 位置 |
|---|---|
| Electron 主进程用 `utilityProcess.fork` 拉起 sidecar，优雅退出 + 有界自动重启（1s/5s/15s） | `packages/desktop/src/main/index.ts`、`server.ts`、`sidecar.ts` |
| Provider 与 LLM 调用全部在 sidecar（`packages/opencode`） | `src/provider/provider.ts`、`src/session/llm.ts` |
| renderer ↔ sidecar：HTTP + SSE（`/global/event`，支持 `Last-Event-ID` 回放）；IPC 只管 OS/窗口/存储 | `src/server/routes/global.ts`、`src/server/event-replay.ts`、`packages/desktop/src/main/ipc.ts` |
| 前端只订阅 `/global/event` | `packages/app/octoapp/context/global-sdk.tsx:193` |
| 多窗口无 BroadcastChannel，每窗口独立 SSE | `packages/desktop/src/main/windows.ts`、`octoapp/context/global-sdk.tsx` |

**结论**：状态管理落在 sidecar；事件用 `Bus.publish` 发布即可自动转发到 `/global/event` 并进入回放缓冲；不新增 IPC。

## 2. Provider 层

| 事实 | 位置 |
|---|---|
| Provider 目录、模型、SDK、LanguageModel 缓存均为 per-directory `InstanceState` | `src/provider/provider.ts:1393-1401,1559` |
| 身份标识只有 `ProviderID` + `ModelID`，**无实例标识** | `src/provider/schema.ts` |
| 同一 providerID 只有一份 config 与一份 auth | `src/config/config.ts:237`、`src/auth/index.ts` |
| baseURL 优先级：`remoteApi ?? options.baseURL ?? model.api.url`（per-model 可覆盖），含 `varsLoaders` 与 `${ENV}` 替换 | `provider.ts:2100-2121` |
| apiKey：`options.apiKey ?? provider.key`；`requires_api_key && !api_key_configured` 直接 die | `provider.ts:2124,2524` |
| 代理：sidecar 启动时 `setGlobalProxyFromEnv()`；Bun fetch 不读 `HTTP_PROXY`；provider 请求走 `shouldUseBypassDispatcher` / `getBypassDispatcher` | `packages/desktop/src/main/sidecar.ts`、`src/util/network.ts`、`provider.ts:319-366` |
| 已有临时 `fetch-debug` logger 包裹所有 LLM fetch（含 `tee()`、SSE chunk idle timeout），带"移除方法"注释 | `provider.ts:49-317,2145-2398` |
| 无任何 provider 健康探测能力；唯一打 `/models` 的先例在 copilot 插件 | `src/plugin/github-copilot/models.ts:161` |
| 最佳探测缓存范式：60s cache / 10s timeout / 15s failure backoff / generation 防旧响应 | `src/plugin/model-headers.ts` |

## 3. 模型请求链路

| 事实 | 位置 |
|---|---|
| 唯一 `streamText` 入口，仅流式 | `src/session/llm.ts:357` |
| `stream()` = `Stream.scoped` + `acquireRelease(new AbortController, ctrl => ctrl.abort())`；scope 关闭即 abort | `llm.ts:450-471` |
| `onDispatched` 在 `run()` 成功后触发 | `llm.ts:461-466` |
| 请求期错误以 `fullStream` 的 `{type:"error"}` 事件投递，不是流失败；`processor.ts:539` 将其 throw | `llm.ts:358`、`src/session/processor.ts:538` |
| 取消/中断/提前 `takeUntil` 时 `abort` 事件不会被 pull 到 → 终态必须自己兜底 | `processor.ts:911,915-922` |
| 三层重试：AI SDK `maxRetries`（llm 层不可见）、processor 级 `SessionRetry`（5 次）、业务层 | `llm.ts:421`、`src/session/retry.ts`、`processor.ts:927-951` |
| 现有状态事件只有 session 粒度 `session.status` | `src/session/status.ts` |
| 调用方：processor（主/子 agent）、prompt（标题 ×2）、compaction（×2）、memory/extract、studio（×3） | 见 integration-points.md |
| 旁路：`agent/agent.ts:950-1011` 直接用 `streamObject`/`generateObject`，不经 LLM.Service | `src/agent/agent.ts` |

## 4. 服务端路由与事件

| 事实 | 位置 |
|---|---|
| 默认后端 Hono；`Flag.OPENCODE_EXPERIMENTAL_HTTPAPI` 才走 Effect HttpApi | `src/server/backend.ts:13-16` |
| OpenAPI / SDK 只从 HttpApi 契约生成 | `src/server/server.ts:163`、`packages/sdk/js/script/build.ts` |
| `routes/instance/AGENTS.md` 要求 Hono 与 HttpApi 行为对齐 | — |
| 事件注册是模块副作用：`BusEvent.define` 进全局 registry，自动进 OpenAPI union、SSE、回放 | `src/bus/bus-event.ts:12-19` |
| `Bus.publish` 同时写 instance + global 回放缓冲并 `GlobalBus.emit` | `src/bus/index.ts:95-122` |
| 回放缓冲：500 条 / 4MB，单条 > 512KB 清空该 scope | `src/server/event-replay.ts:11-14` |
| 生命周期范式：`InstanceState.make` + `registerDisposer` + `Effect.addFinalizer` | `src/effect/instance-state.ts`、`src/schedule/worker.ts:225-257` |

## 5. 前端（octoapp）

| 事实 | 位置 |
|---|---|
| 真实 root 是 octoapp（`index.html` → `/octoapp/entry.tsx`，vite alias `@` → octoapp） | `packages/app/index.html`、`vite.js`、`tsconfig.json` |
| 模型选择器 `ModelList` 未导出，行渲染在 `:106-117`，`itemWrapper` 已包 `Tooltip` + `ModelTooltip` | `octoapp/components/dialog-select-model.tsx` |
| 圆点范式：`size-1.5 rounded-full` + `bg-icon-success-base` / `bg-icon-warning-base` / `bg-icon-critical-base` / `bg-border-weak-base` | `octoapp/components/server/server-row.tsx:116-127` |
| warning 语义 token 已存在并在 MCP 状态使用 | `packages/ui/src/styles/theme.css`、`octoapp/components/status-popover-body.tsx:330` |
| Tooltip 为 Kobalte 封装：hover + focus 触发；点击会压制提示（`onPointerDownCapture={arm}`） | `packages/ui/src/components/tooltip.tsx:119-141` |
| 事件消费范式：`useGlobalSDK().event.listen` + 自建 store（避免改 `global-sync.tsx` 的 jk- 注入块） | `octoapp/context/global-sdk.tsx`、`global-sync.tsx:403-467` |
| i18n 字典在 `octoapp/i18n/{en,zh}.ts`，`t` 强类型，新增 key 必须加 en | `octoapp/context/language.tsx` |
| 测试：octoapp 需显式传路径 + `--conditions=browser`；组件测试用 bun plugin + 动态 import | `packages/app/AGENTS.md`、`octoapp/components/schedule-create-dialog.test.tsx` |

## 6. 测试与工具链

- `packages/opencode`：测试全在 `test/<domain>/`，无源码旁测试；`bunx --bun bun@1.3.13 test --timeout 30000 <path>`。
- Effect 测试：`testEffect(layer)` → `it.effect / it.live / it.instance`（`test/lib/effect.ts`）；fixture：`tmpdir`、`tmpdirScoped`、`provideInstance`、`provideTmpdirInstance`、`disposeAllInstances`。
- 路由 parity 测试模板：`test/server/httpapi-provider.test.ts`；SSE 模板：`test/server/httpapi-event.test.ts`。
- CI：`.github/workflows/test.yml` 有 linux + windows 两个 unit job（`bun turbo test:ci`）。

## 7. 现状缺口

- 全仓无 `model-status` / `modelStatus` 相关实现（grep 零命中）。
- 无模型粒度请求生命周期事件、无 per-model in-flight 计数。
- 无 provider 健康探测。
