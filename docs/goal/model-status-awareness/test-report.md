# 测试报告（test-report）

所有命令均在对应包目录执行，bun 版本 `1.3.13`（`bunx --bun bun@1.3.13`）。本报告包含 PR #1270 最新一轮（代码提交 `2791796d4`，已合入 `origin/dev` @ `426aa2d14`）的结果。

> **PR #1279 语义变更提示**：本报告为变更前的执行记录，其中「请求开始 → busy / 变黄」的描述已过时。
> 变更后本地占用不参与颜色决策；最新结果见本文件末尾「PR #1279 复测」。

> 数字口径：**本地实跑**结果；CI（Linux / Windows unit、E2E、Nix Eval、TypeCheck）需以 PR #1270 最新一次 workflow 为准，未完成前不得视为通过。

## 1. 自动化测试（最终执行结果）

| 范围 | 命令 | 结果 |
|---|---|---|
| 服务端单测 + 集成 + 路由 | `bunx --bun bun@1.3.13 test --timeout 60000 test/model-status test/server/model-status-routes.test.ts` | **147 pass / 0 fail**（12 文件） |
| 服务端类型检查 | `bun typecheck`（packages/opencode） | 通过 |
| 前端单测 | `bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils/model-key.test.ts ./octoapp/context/model-status-store.test.ts` | **16 pass / 0 fail** |
| 前端类型检查 | `bun typecheck`（packages/app） | 通过 |

### 服务端测试构成（`test/model-status/`）

| 文件 | 覆盖 |
|---|---|
| `key.test.ts` | modelKey 往返、含 `/` `::` 空格 `%` 的 modelID、非法 key |
| `redact.test.ts` | 头部/Bearer/sk- 前缀/查询参数脱敏、截断 |
| `classify.test.ts` | 取消、网络、超时、401/403/404/402、429 限流 vs 额度、5xx、Retry-After 三种格式、错误对象提取 |
| `tracker.test.ts` | 计数、幂等结束、多模型/多会话、重试复用 requestID、辅助种类不计数、超时清理、监听器异常隔离 |
| `engine.test.ts` | 合成表、reasonCode、过期、retryAfter 优先、确定性错误、网络错误、置信度、签名 |
| `manager.test.ts`（25） | 初始化 unknown、busy→available、多会话、多 Provider、幂等、重试、辅助请求、**重试只计一次失败**、**不同请求仍升级**、成功清零、鉴权/模型级/限流/额度/网络、恢复、取消、事件与 sequence 单调、**原子快照**、过期清扫、**健康失效**、**跨目录客户端级聚合**、feature flag（env + config + `enabled()`）、实例销毁清理 |
| `probe.test.ts`（13） | 2xx/401/403-404-405/429/5xx/网络/超时、**调用方取消**、**使用 provider 提供的 fetch 与 dispatcher**、只发 GET /models、错误脱敏、白名单 |
| `provider-endpoint.test.ts`（6） | **`Provider.probeEndpoint` 与真实调用同源**：baseURL/apiKey/headers（含 model headers）、per-model 端点、provider 级 baseURL 优先、`${ENV}` 替换、显式 authorization 不被覆盖、缺 key 标记 |
| `health.test.ts`（16） | 按端点分组（多模型一次探测）、**per-model 端点独立健康**、不支持即停止、**invalidate 重新探测**、任务复用、并发上限、连续失败升级与恢复、retryAfter 抑制、网络错误不升级、手动刷新限频、旧探测结果不覆盖新调用结果、**stop 中止在飞探测**、**关闭功能后不探测**、按 modelKey 刷新、白名单外不探测 |
| `llm-integration.test.ts`（6） | **真实 `llm.stream` + 本地 mock provider**：进行中 busy、完成后 available、并发 active=2、辅助请求不占用、取消不误报、401 标红、429 标黄 |
| `test/server/model-status-routes.test.ts`（3） | Hono 与 HttpApi 双后端：列表、手动刷新后变 available、未知 modelKey 404、空刷新 400 |

### 前端测试

| 文件 | 覆盖 |
|---|---|
| `octoapp/utils/model-key.test.ts` | 与服务端算法一致、往返、非法 key |
| `octoapp/context/model-status-store.test.ts`（8） | 快照基线、只应用更新事件、丢弃过期/重复事件、**旧快照不回滚**、**force 重新基线（重连/服务重启）**、checking 状态、**断连一律 unknown** |

## 2. 评审问题对应的新增测试

| 评审项 | 测试 |
|---|---|
| P1-1 状态同步竞争 | `manager.test.ts`「snapshot returns models and the sequence…」；`model-status-store.test.ts`「an older snapshot never rolls the state back」「a forced snapshot re-baselines…」 |
| P1-2 重试故障误判 | `manager.test.ts`「retries of one logical request only count as a single failure」「separate logical requests still escalate」「a later successful request clears…」 |
| P1-3 断连状态失效 | `model-status-store.test.ts`「disconnect … forces unknown availability」 |
| P1-4 功能开关 | `manager.test.ts`「disabled flag / config level disable」+ `enabled()`；`health.test.ts`「a disabled feature stops probing」 |
| P1-5 探测准确性 | `provider-endpoint.test.ts`（6 例）；`probe.test.ts`「uses the provider supplied fetch and dispatcher」 |
| P2-1 配置变更重探 | `health.test.ts`「invalidate re-probes endpoints…」；`manager.test.ts`「invalidateHealth drops cached provider conclusions」 |
| P2-2 checker 生命周期 | `health.test.ts`「stop aborts in-flight probes…」；`probe.test.ts`「caller cancellation…」 |
| P2-3 快照原子一致 | `manager.test.ts`「snapshot returns models and the sequence they were captured with」 |
| P2-4 客户端级聚合 | `manager.test.ts`「request activity is aggregated across directories while health stays per directory」 |
| P2-5 旁路采集 | `agent.ts` 已接入（`test/agent` 无回归，见 §4） |
| P2-6 per-model 端点 | `health.test.ts`「per-model endpoints keep independent health」；`provider-endpoint.test.ts` |

## 3. 真机端到端验证（本地 macOS，真实后端 + 本地 mock provider + 浏览器）

| 场景 | 结果 |
|---|---|
| `GET /model-status` | 返回全部模型，未检测为 `unknown` |
| 探测 | mock 模型自动变为 `available`（`reasonCode: IDLE`，`latencyMs: 1~2`） |
| `POST /model-status/refresh` | `{"tasks":[{"providerInstanceId":"mock","reused":false}]}`，`checkedAt` 更新 |
| 单会话请求 | `available` → `busy`（`LOCAL_REQUEST_ACTIVE`，`activeRequests=1`）→ `available`；assistant `finish: stop` |
| 两会话并发 | `activeRequests` 峰值 **2** |
| SSE `/global/event` | 收到 `model.status.updated`，`sequence` 单调递增，含 busy→available |
| 前端渲染 | 圆点 `data-availability` 正确、class 为 `bg-icon-*` token、`aria-label` 为中文状态说明 |
| 前端实时同步 | 触发请求后 **无需刷新**，DOM 圆点 `available → busy → available` |
| 多窗口同步 | 两个标签页状态一致 |
| 刷新入口 | 子菜单工具条 + 对话框搜索区/分组头 |

> 说明：评审轮把「实例启动即探测」改为「首次查询状态时探测」，因此上表中「探测」一行由首次 `GET /model-status`（前端挂载即触发）驱动。

## 4. 回归核对（与基线逐项对比，均无回归）

| 测试 | 基线 | 当前 | 结论 |
|---|---|---|---|
| `test/provider/provider.test.ts` + `models.test.ts` | 58 pass / 35 fail | 58 pass / 35 fail | 一致（既有失败：fork 的 models 快照仅含 `w3`） |
| `test/session/llm.test.ts` | 9 pass / 5 fail | 9 pass / 5 fail | 一致 |
| `test/session/processor-effect.test.ts` | 17 pass / 2 fail | 17 pass / 2 fail | 一致 |
| `test/session/prompt.test.ts` | 71 pass / 2 fail | 71 pass / 2 fail | 一致 |
| `test/server/httpapi-bridge.test.ts` | 25 pass / 1 fail | 25 pass / 1 fail | 一致（差异仅涉及 session 路由参数） |
| `test/agent` | 63 pass / 2 fail | 63 pass / 2 fail | 一致 |

> 评审轮曾出现 `llm.test.ts` 由 5 fail 变为 7 fail：原因是 bootstrap 启动探测抢占了测试 mock server 的响应队列。已改为「启动只注册模型、首次查询才探测」（D-15），回归到基线。
> 多个测试文件**合并**执行时，`prompt.test.ts` 偶发额外失败（并发/时序敏感），单文件执行与基线一致。

## 5. 性能实测

| 指标 | 目标 | 实测 |
|---|---|---|
| 状态查询接口 | P95 ≤ 100ms | `GET /model-status` 60 次：**P50 12.6ms / P95 13.3ms** |
| 请求链路额外同步开销 | < 1ms | tracker `begin+sent+firstToken+end` 20 万次：**0.33µs / 请求** |
| 请求开始后状态更新 | P95 ≤ 1s | prompt 发出后 **133ms** 收到首个 `busy` 事件 |
| 请求结束后状态更新 | P95 ≤ 1s | 流结束后 **~235ms** 收到 `available` 事件 |
| 额外模型推理请求 | 0 | 探测仅 `GET /models` |
| 状态计数负数 | 0 | 计数器按需派生 |
| 多窗口状态不一致 | 0 | 两标签页实测一致 |

## 6. 未执行 / 无法本地验证

- **Windows**：本机为 macOS；CI 的 Windows unit job 结果见 PR #1270 的 checks（本次改动推送后重跑）。
- **Electron 壳层 E2E**：无自动化，记为人工验证项。
- **真实服务商**：未使用用户真实 Provider 发起请求（避免 Token 消耗），端到端使用本地 mock provider。

## 7. PR #1279 复测（圆点语义调整后）

| 范围 | 命令 | 结果 |
|---|---|---|
| 服务端单测 + 集成 + 路由 | `bunx --bun bun@1.3.13 test test/model-status test/server/model-status-routes.test.ts` | **176 pass / 0 fail**（13 文件） |
| 服务端类型检查 | `bun typecheck`（packages/opencode） | 通过 |
| 前端文案纯函数 | `bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils/model-status-text.test.ts` | **9 pass / 0 fail** |
| 前端 utils + store | `bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils ./octoapp/context/model-status-store.test.ts` | **133 pass / 0 fail**（23 文件） |
| 前端类型检查 | `bun typecheck`（packages/app） | 通过 |

改动覆盖：`engine.ts`（移除 `inUse → busy`、`source` 重定义、无性能样本降级置信度）、
`reason.ts`（`LOCAL_REQUEST_*` 标注不再产出）、`model-status-indicator.tsx` +
`utils/model-status-text.ts`（标题随 `reasonCode`、queued 行、暂无性能样本行、占用外环）、
中英文文案，以及 `engine.test.ts` / `manager.test.ts` / `llm-integration.test.ts` 的断言改写与新增用例。

### P1 修复：速度样本过期后彻底重置

`SpeedTracker` 过期时原先只把 `state` 置为 `unknown`，窗口 / 连续计数 / 基线仍然保留，
新样本会与过期状态结合而仅凭一条慢样本重新判慢。现改为 `add()` 与 `evaluate()` 两条路径
都在过期时 `clear()`（窗口、连续慢 / 正常、TTFT 与吞吐基线全部清空），样本不足时也不再沿用旧结论。

| 范围 | 命令 | 结果 |
|---|---|---|
| 服务端单测 + 集成 + 路由 | `bunx --bun bun@1.3.13 test test/model-status test/server/model-status-routes.test.ts` | **180 pass / 0 fail**（13 文件） |
| 新增回归用例 | `speed.test.ts`（3 例）+ `manager.test.ts`（1 例） | 修复前 4 fail / 修复后全绿 |
| 服务端类型检查 | `bun typecheck`（packages/opencode） | 通过 |

### P2-2 修复：速度样本改用单调时钟

`recordSpeedSample` / `recordProbeSpeed` / `speedInput` / `speedMetrics` 原先用 `Date.now()` 打样本时间戳
并判定过期，与健康检测的 `checkedAtMono` 不一致：系统时间前跳会提前清空结论，后跳会让样本长期不失效。
现统一改为 `performance.now()`（`SpeedSample.at` 与 `evaluate(config, now)` 必须同一时钟）。

| 范围 | 命令 | 结果 |
|---|---|---|
| 服务端单测 + 集成 + 路由 | `bunx --bun bun@1.3.13 test test/model-status test/server/model-status-routes.test.ts` | **181 pass / 0 fail**（13 文件） |
| 新增回归用例 | `manager.test.ts`（样本时间戳为单调时钟） | 修复前 1 fail / 修复后全绿 |
| 服务端类型检查 | `bun typecheck`（packages/opencode） | 通过 |

未在本轮执行：Windows / Linux CI（推送后由 workflow 覆盖）、Electron E2E、真实服务商验证。
