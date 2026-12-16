# 状态机（state-machine）

## 1. 两个正交维度

| 维度 | 取值 | 是否受 TTL 影响 |
|---|---|---|
| 本地运行（**客户端级聚合**，跨目录共享） | `idle` / `queued` / `active` | 否（实时） |
| 服务健康（**按模型**，随解析后的端点隔离） | `healthy` / `degraded` / `unavailable` / `unknown` | 是（TTL + retryAfter） |
| 模型级确定性标记 | `MODEL_NOT_FOUND` / `MODEL_ACCESS_DENIED` | 否（直到一次成功调用/探测清除） |
| 账号级确定性错误 | `AUTH_FAILED` / `QUOTA_EXHAUSTED` | 否（同上） |

## 2. 合成表

| 服务健康 \ 本地运行 | idle | queued | active |
|---|---|---|---|
| healthy | available | busy | busy |
| degraded | busy | busy | busy |
| unknown | unknown | busy※ | busy※ |
| unavailable | unavailable | unavailable | unavailable |

※ `reasonCode = LOCAL_REQUEST_*`，`healthConfidence = low`，Tooltip 追加「服务状态未确认」。

模型级/账号级确定性错误优先于上表，直接 `unavailable`。

## 3. reasonCode 选择顺序

1. 模型级确定性标记
2. 账号级确定性错误
3. provider 连续失败达阈值（`PROVIDER_UNAVAILABLE`）
4. 本地运行（`LOCAL_REQUEST_ACTIVE` > `LOCAL_REQUEST_QUEUED`）
5. provider 降级（`PROVIDER_RATE_LIMITED` > `PROVIDER_BUSY` > `HIGH_LATENCY` > `PROVIDER_ERROR_TRANSIENT`）
6. `NETWORK_ERROR` / `REQUEST_TIMEOUT` / `STATUS_STALE` / `CHECKING` / `STATUS_UNKNOWN`
7. `IDLE`

## 4. 异常分类与升级

| 情况 | 处理 |
|---|---|
| 本地网络不可达（`ECONNREFUSED`/`ENOTFOUND`/`EAI_AGAIN`/`fetch failed` 等） | `unknown` + `NETWORK_ERROR`，**不计入** provider 连续失败 |
| 单次探测超时 | `unknown` + `REQUEST_TIMEOUT`，consecutiveFailures = 1 |
| 连续 2 次 provider 侧失败 | `degraded` → `busy` + `PROVIDER_ERROR_TRANSIENT` |
| 连续 3 次 provider 侧失败 | `unavailable` + `PROVIDER_UNAVAILABLE` |
| 401 | 立即 `unavailable` + `AUTH_FAILED`（账号级） |
| 403（真实调用） | 立即 `unavailable` + `MODEL_ACCESS_DENIED`（模型级） |
| 404（真实调用） | 立即 `unavailable` + `MODEL_NOT_FOUND`（模型级） |
| 402 / 额度类 429 | 立即 `unavailable` + `QUOTA_EXHAUSTED`（账号级） |
| 临时 429 | `degraded` → `busy` + `PROVIDER_RATE_LIMITED`，遵守 `retryAfter` |
| 探测返回 403/404/405 | 视为**不支持探测**，不更新健康状态，停止对该 Provider 的探测 |
| 用户取消 / 中断 | 不影响健康维度，仅释放本地计数 |

真实调用错误与探测错误共享该模型的 `consecutiveFailures`；本地网络错误与取消不计入。

**重试去重**：一次**逻辑请求**（同一 `requestID`）最多贡献**一次**失败观测，重试不会重复累计，因此单次请求的多次重试不会把 Provider 错误标红；后续成功调用会清零计数。

## 5. 过期与恢复

- 过期只作用于服务健康维度；本地运行维度永不过期。
- 由管理器定时器（默认 5s 扫描）主动推送 `STATUS_STALE`，不是读时惰性判断。
- `retryAfter` 窗口优先于 TTL：窗口内抑制探测、不降级为灰色。
- 红色恢复需要一次有效成功（探测成功或真实调用成功）。
- 成功调用会把健康置为 `healthy`（`source: inference`）并清零失败计数与确定性标记。

## 6. 防竞争

- 探测任务在**启动时**捕获 generation；应用结果时若 `generation < 当前 generation` 则丢弃，因此晚返回的旧探测不会覆盖更新的观测（真实调用结果总是取下一个 generation）。
- 请求结束事件幂等（`end` 对已结束的 requestID 返回 false）。
- 计数器按需从条目表派生，结构上不可能为负。

## 7. 状态转换

```
unknown → available / busy / unavailable
available → busy / unavailable / unknown
busy → available / unavailable / unknown
unavailable → available / busy / unknown
```
