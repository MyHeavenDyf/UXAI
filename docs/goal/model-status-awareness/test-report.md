# 测试报告（test-report）

所有命令均在对应包目录执行，bun 版本 `1.3.13`（`bunx --bun bun@1.3.13`）。

## 1. 自动化测试（最终执行结果）

| 范围 | 命令 | 结果 |
|---|---|---|
| 服务端单测 + 集成 + 路由 | `bunx --bun bun@1.3.13 test --timeout 60000 test/model-status test/server/model-status-routes.test.ts` | **106 pass / 0 fail**（10 文件，267 断言） |
| 服务端类型检查 | `bun typecheck`（packages/opencode） | 通过 |
| 前端单测 | `bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils/model-key.test.ts ./octoapp/context/model-status-store.test.ts ./octoapp/i18n/parity.test.ts` | **11 pass / 0 fail** |
| 前端相关目录回归 | `... ./octoapp/utils ./octoapp/context/model-status-store.test.ts ./octoapp/i18n/parity.test.ts` | **119 pass / 0 fail**（23 文件） |
| 前端类型检查 | `bun typecheck`（packages/app） | 通过 |

### 服务端测试构成（`test/model-status/`）

| 文件 | 覆盖 |
|---|---|
| `key.test.ts` | modelKey 往返、含 `/` `::` 空格 `%` 的 modelID、非法 key |
| `redact.test.ts` | 头部/Bearer/sk- 前缀/查询参数脱敏、截断 |
| `classify.test.ts` | 取消、网络、超时、401/403/404/402、429 限流 vs 额度、5xx、Retry-After 三种格式、错误对象提取 |
| `tracker.test.ts` | 计数、幂等结束、多模型/多会话、重试复用 requestID、辅助种类不计数、超时清理、监听器异常隔离 |
| `engine.test.ts` | 合成表、reasonCode、过期、retryAfter 优先、确定性错误、网络错误、置信度、签名 |
| `manager.test.ts` | 初始化 unknown、busy→available、多会话、多 Provider、幂等、重试、辅助请求、鉴权/模型级/限流/额度/网络/连续失败升级、恢复、取消、事件与 sequence 单调、过期清扫、feature flag（env + config）、实例销毁清理 |
| `probe.test.ts` | 端点解析（baseURL / model.api.url / remoteApi / `${ENV}` / 显式头）、不可探测场景、2xx/401/403-404-405/429/5xx/网络/超时、只发 GET /models、错误脱敏 |
| `health.test.ts` | Provider 级合并（多模型只探测一次）、不支持即停止、任务复用、并发上限、连续失败升级与恢复、retryAfter 抑制、网络错误不升级、手动刷新限频、旧探测结果不覆盖新调用结果、按 modelKey 刷新 |
| `llm-integration.test.ts` | **真实 `llm.stream` + 本地 mock provider**：进行中 busy、完成后 available、并发 active=2、辅助请求不占用、取消不误报、401 标红、429 标黄 |
| `test/server/model-status-routes.test.ts` | Hono 与 HttpApi 双后端：列表、手动刷新后变 available、未知 modelKey 404、空刷新 400 |

### 前端测试

| 文件 | 覆盖 |
|---|---|
| `octoapp/utils/model-key.test.ts` | 与服务端算法一致、往返、非法 key |
| `octoapp/context/model-status-store.test.ts` | 快照基线、只应用更新事件、丢弃过期/重复事件、旧快照不降低 sequence、checking 状态、断连标记 |

## 2. 真机端到端验证（本地 macOS，真实后端 + 本地 mock provider）

环境：后端 `packages/opencode` 起在 `127.0.0.1:4096`（`OPENCODE_CONFIG` 指向含 mock provider 的配置），mock provider 在 `localhost:4599`（`GET /v1/models` + 4 秒 SSE 流），前端 `packages/app` dev server 在 `4444`。

| 场景 | 结果 |
|---|---|
| `GET /model-status` | 返回全部模型，未检测为 `unknown`（含 `mock::m1`、`mock::m2`） |
| 启动分批探测 | mock 模型自动变为 `available`（`reasonCode: IDLE`，`latencyMs: 1~2`） |
| `POST /model-status/refresh` | `{"tasks":[{"providerInstanceId":"mock","reused":false}]}`，`checkedAt` 更新 |
| 单会话请求 | `available` → `busy`（`LOCAL_REQUEST_ACTIVE`，`activeRequests=1`）→ 请求结束 → `available`；assistant 消息 `finish: stop` |
| 两会话并发 | `activeRequests` 峰值 **2** |
| SSE `/global/event` | 收到 6 条 `model.status.updated`，`sequence` 单调递增（61→66 / 69→74），含 busy→available |
| 前端渲染 | 子菜单内 4~6 个圆点：`data-availability` 正确，class 为 `bg-icon-success-base` / `bg-border-weak-base`，`aria-label` 为中文状态说明（如「可用 · 最近检测成功，当前客户端没有正在执行的请求」） |
| 前端实时同步 | 触发请求后 **无需刷新**，DOM 圆点由 `available` → `busy`（「繁忙 · 当前客户端正在执行请求 · 当前客户端有 1 个请求正在执行」）→ `available` |
| 多窗口同步 | 两个浏览器标签页同时显示相同状态（`available` → 同时 `busy` → 同时 `available`） |
| 刷新入口 | 子菜单工具条出现「刷新模型状态」按钮；对话框列表的搜索区与 Provider 分组头同样带刷新入口 |
| 截图 | 已截取模型子菜单（灰点=未探测/不支持，绿点=可用，右上角刷新图标） |

## 3. 性能实测

| 指标 | 目标 | 实测 |
|---|---|---|
| 状态查询接口 | P95 ≤ 100ms | `GET /model-status` 60 次：**P50 12.6ms / P95 13.3ms**（含 curl 进程启动开销） |
| 请求链路额外同步开销 | < 1ms | tracker `begin+sent+firstToken+end` 20 万次：**0.33µs / 请求** |
| 请求开始后状态更新 | P95 ≤ 1s | prompt 发出后 **133ms** 收到首个 `busy` 事件 |
| 请求结束后状态更新 | P95 ≤ 1s | 流结束后 **~235ms** 收到 `available` 事件 |
| 额外模型推理请求 | 0 | 探测只发 `GET /models`；live E2E 中未产生任何额外推理请求 |
| 状态计数负数 | 0 | 计数器按需派生；单测覆盖重复结束 |
| 多窗口状态不一致 | 0 | 两标签页实测一致 |

## 4. 回归核对（既有失败，非本次引入）

| 测试 | 结果 | 说明 |
|---|---|---|
| `test/session/llm.test.ts` | 9 pass / 5 fail | stash 掉本次改动后**完全一致**（缺 google/gemini 等 fixture） |
| `test/session/processor-effect.test.ts` | 17 pass / 2 fail | 基线一致 |
| `test/session/prompt.test.ts` | 71 pass / 2 fail | 基线一致；与 compaction/bridge 合并跑时曾出现 4 个额外失败，单文件重跑未复现（并发/时序敏感） |
| `test/server/httpapi-bridge.test.ts` | 1 fail | 基线一致；差异仅涉及 session 路由参数，**不含** `/model-status` |

## 5. 未执行 / 无法本地验证

- **Windows**：本机为 macOS，无法执行。仓库 CI 有 `blacksmith-4vcpu-windows-2025` 的 unit job（`.github/workflows/test.yml` → `bun turbo test:ci`），本次改动未推送，因此**未获得 Windows 实跑结果**；Electron 层 E2E 在 Windows 无自动化，记为人工验证项。
- **Electron 桌面端 E2E**：本次真机验证使用后端 + Web dev server，未启动 Electron 壳。
- **真实服务商**：未使用用户真实 Provider 发起请求（避免 Token 消耗），端到端使用本地 mock provider；探测白名单外的真实 Provider 仅验证了「保持灰色」这一行为。
