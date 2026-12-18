# Provider 探测适配（provider-adapters）

## 1. 探测分级与现实约束

| 等级 | 方式 | 本实现 |
|---|---|---|
| L1 专用状态 API | 服务状态/负载 | 未实现（无已验证的通用接口，不虚构能力） |
| L2 轻量健康接口 | 连通性 | 未实现（同上） |
| L3 模型列表/认证接口 | API 可达性、鉴权有效性 | **已实现**：`GET {baseURL}/models` |
| L4 历史调用表现 | 性能/稳定性推断 | **已实现**：真实调用的成功/失败结果写入健康维度，`source: inference` |

**重要**：`PROVIDER_BUSY` / `PROVIDER_RATE_LIMITED` 主要来自**真实调用**的错误反馈，探测无法回答「服务商当前负载」。探测只回答「服务是否可达、鉴权是否有效」。

## 2. 端点解析：与真实调用同源（`Provider.probeEndpoint`）

探测**不再自行解析**端点。`provider.ts` 抽出共享的 `resolveEndpoint()`，`resolveSDK` 与 `Provider.probeEndpoint(model)` 共用同一套逻辑：

```
baseURL = remoteApi ?? options.baseURL ?? model.api.url
         （含 provider varsLoaders 与 ${ENV} 替换）
apiKey  = options.apiKey ?? provider.key
headers = options.headers + model.headers
fetch   = options.fetch（自定义 fetch）
dispatcher = 本地 provider 的 bypass dispatcher（与真实请求一致）
url     = baseURL 去掉尾部 "/" + "/models"
```

因此：

- 探测与真实调用使用**同一个 URL、同一组 header、同一个 fetch/dispatcher**，不会出现「探测通、实际不通」。
- per-model `api.url` 覆盖天然生效：探测按**解析后的端点**分组，每个端点探测一次，结果写入该端点下的所有模型。
- 健康状态按**模型**存储（`Map<modelKey, HealthState>`），不同端点的模型互不影响。

## 3. 探测白名单（`probe.ts`）

仅对已验证支持 `/models` 的 SDK 发起探测：

```
@ai-sdk/openai-compatible, @ai-sdk/openai, @openrouter/ai-sdk-provider,
@ai-sdk/xai, @ai-sdk/mistral, @ai-sdk/groq, @ai-sdk/deepinfra,
@ai-sdk/cerebras, @ai-sdk/togetherai, @ai-sdk/perplexity, @ai-sdk/alibaba,
venice-ai-sdk-provider
```

不在白名单内的 Provider（anthropic、bedrock、vertex、copilot、gitlab 等）**不探测**，状态保持 `unknown`（灰），绝不使用未验证的端点。`requires_api_key` 且没有 key 的 Provider 也不探测。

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
| 调用方取消（实例销毁 / stop） | 中止探测，不记录任何结论 |

## 5. 调度（`health.ts`）

| 参数 | 默认 | 说明 |
|---|---|---|
| 自动检测间隔 | 60s | |
| 检测超时 | 5s | |
| 最大并发 | 3 | 超出排队 |
| TTL | 150s | ≥ 2× 间隔，避免长期处于过期边缘 |
| 启动分批 | 每批 2 个 Provider，批间隔 1s | |
| 手动刷新最小间隔 | 5s | |
| 任务复用 | 同一端点在飞时复用 | 返回 `reused: true` |
| `retryAfter` 窗口 | 抑制探测 | |

生命周期：

- **实例启动不探测**（只注册模型）；首次查询状态时创建 checker 并启动分批探测 + 定时探测。
- `stop()` 会 **abort 在飞探测**、清空任务表并释放等待队列；实例销毁时自动调用。
- 功能关闭（`configure({enabled:false})` / env flag）时通过 `ModelStatus.onDisabled` 停止该目录 checker。
- `provider.updated`（配置/目录变化）时清空健康缓存、清除 unprobeable 结论并重新探测。

## 6. 已知限制

- 未实现 L1/L2；未来若接入 Provider 专用状态 API，只需在 `probe.ts` 增加能力分支。
- 探测使用 `GET /models`，**不产生任何推理请求与 Token 消耗**。
