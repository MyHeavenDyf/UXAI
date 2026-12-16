# Provider 探测适配（provider-adapters）

## 1. 探测分级与现实约束

| 等级 | 方式 | 本实现 |
|---|---|---|
| L1 专用状态 API | 服务状态/负载 | 未实现（无已验证的通用接口，不虚构能力） |
| L2 轻量健康接口 | 连通性 | 未实现（同上） |
| L3 模型列表/认证接口 | API 可达性、鉴权有效性 | **已实现**：`GET {baseURL}/models` |
| L4 历史调用表现 | 性能/稳定性推断 | **已实现**：真实调用的成功/失败结果写入健康维度，`source: inference` |

**重要**：`PROVIDER_BUSY` / `PROVIDER_RATE_LIMITED` 主要来自**真实调用**的错误反馈，探测无法回答「服务商当前负载」。探测只回答「服务是否可达、鉴权是否有效」。

## 2. 探测白名单（`probe.ts`）

仅对已验证支持 `/models` 的 SDK 发起探测：

```
@ai-sdk/openai-compatible, @ai-sdk/openai, @openrouter/ai-sdk-provider,
@ai-sdk/xai, @ai-sdk/mistral, @ai-sdk/groq, @ai-sdk/deepinfra,
@ai-sdk/cerebras, @ai-sdk/togetherai, @ai-sdk/perplexity, @ai-sdk/alibaba,
venice-ai-sdk-provider
```

不在白名单内的 Provider（如 anthropic、bedrock、vertex、copilot、gitlab 等）**不探测**，状态保持 `unknown`（灰），绝不使用未验证的端点。

## 3. 端点与鉴权解析（与 `Provider.resolveSDK` 同源）

```
baseURL = remoteApi ?? options.baseURL ?? model.api.url
url     = baseURL 去掉尾部 "/" + "/models"
apiKey  = options.apiKey ?? provider.key
headers = options.headers（+ Authorization: Bearer apiKey，若未显式提供）
```

- `${ENV}` 占位符用 `process.env` 替换（与 `Env` 服务一致）。
- `requires_api_key === true` 且没有 key → 不探测（视为未配置，而不是鉴权失败）。
- 探测请求**复用全局 fetch**，因此与真实请求共享代理/ dispatcher 行为；不做额外绕过。
- **不做**推理请求，不消耗 Token。

## 4. 探测结果映射

| 探测结果 | 处理 |
|---|---|
| 2xx | `healthy`，记录 `latencyMs`，失败计数清零 |
| 401 | `unavailable` + `AUTH_FAILED`（账号级） |
| 403 / 404 / 405 | 视为**不支持**，不更新健康状态，加入 unprobeable 集合，后续不再探测 |
| 429 | `degraded` + `PROVIDER_RATE_LIMITED`，解析 `Retry-After`（秒 / HTTP 日期 / `retry-after-ms`） |
| 5xx | provider 侧失败，计入连续失败（1 次 unknown → 2 次 degraded → 3 次 unavailable） |
| 超时（`AbortSignal.timeout`） | `REQUEST_TIMEOUT`，计入连续失败 |
| 网络错误 | `NETWORK_ERROR`，**不计入**连续失败 |

## 5. 调度（`health.ts`）

| 参数 | 默认 | 说明 |
|---|---|---|
| 自动检测间隔 | 60s | |
| 检测超时 | 5s | |
| 最大并发 | 3 | 超出排队 |
| TTL | 150s | ≥ 2× 间隔，避免长期处于过期边缘 |
| 启动分批 | 每批 2 个，批间隔 1s | |
| 手动刷新最小间隔 | 5s | |
| 任务复用 | 同一 Provider 在飞时复用 | 返回 `reused: true` |
| `retryAfter` 窗口 | 抑制探测 | |

- 探测按 **Provider 实例**发起：同一 Provider 下 20 个模型只发一次请求。
- 探测期间 `checking` 置位，事件 `model.status.check.started/completed` 通知前端。
- 实例销毁时停止定时器与在飞任务。

## 6. 已知限制

- 探测使用 Provider 级 baseURL；若某个模型通过 `model.provider.api` 覆盖了端点，探测不会单独覆盖该端点（状态可能与该模型实际端点不一致）。
- 未实现 L1/L2；未来若接入 Provider 专用状态 API，只需在 `probe.ts` 增加能力分支。
