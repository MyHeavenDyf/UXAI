# 模型状态设计（model-status-design）

## 1. 数据结构

```ts
type ModelAvailability = "available" | "busy" | "unavailable" | "unknown"
type StatusSource = "provider_api" | "runtime" | "inference" | "mixed"

type ModelStatusReason =
  | "IDLE" | "LOCAL_REQUEST_ACTIVE" | "LOCAL_REQUEST_QUEUED"
  | "PROVIDER_BUSY" | "PROVIDER_RATE_LIMITED" | "HIGH_LATENCY"
  | "AUTH_FAILED" | "QUOTA_EXHAUSTED" | "MODEL_NOT_FOUND" | "MODEL_ACCESS_DENIED"
  | "MODEL_NOT_LISTED" | "LOCAL_SPEED_SLOW" | "LOCAL_INFLIGHT_SLOW"
  | "PROVIDER_UNAVAILABLE" | "NETWORK_ERROR" | "REQUEST_TIMEOUT"
  | "PROVIDER_ERROR_TRANSIENT" | "CHECKING" | "STATUS_STALE" | "STATUS_UNKNOWN"

interface ModelStatus {
  modelKey: string
  providerId: string
  providerInstanceId: string
  modelId: string
  availability: ModelAvailability
  activeRequests: number
  queuedRequests: number
  checkedAt: number
  updatedAt: number
  latencyMs?: number
  reasonCode?: ModelStatusReason
  reason?: string
  retryAfter?: number
  source: StatusSource
  healthConfidence?: "high" | "medium" | "low"
  sequence: number
}
```

内部三维状态：

- **本地运行**（实时，不受 TTL 影响）：`activeRequests`、`queuedRequests`、`lastError`。
- **服务健康**（受 TTL / retryAfter 影响）：`healthy | degraded | unavailable | unknown`、`consecutiveFailures`、`checkedAt`、`retryAfter`。
- **模型级确定性标记**：`MODEL_NOT_FOUND` / `MODEL_ACCESS_DENIED`。
- 账号级确定性错误（`AUTH_FAILED` / `QUOTA_EXHAUSTED`）记在 provider 实例上，影响该实例全部模型。

## 2. 合成规则

| 服务健康 \ 响应性能 | speed normal / unknown | speed slow |
|---|---|---|
| healthy | available（`unknown` 时 `healthConfidence` 降级） | busy（`LOCAL_SPEED_SLOW`） |
| degraded | busy | busy（降级原因码优先） |
| unknown | unknown | unknown |
| unavailable | unavailable | unavailable |

本地运行（`activeRequests` / `queuedRequests`）**不参与颜色决策**，只作为展示字段
（PR #1279 变更：此前 `queued` / `active` 直接返回 `busy`，并掩盖降级与过期原因）。
存在模型级确定性标记时直接 `unavailable`。
「在途无响应」（`inflightWaitMs > inflight_slow_ms`：已发出、仍未拿到首 token）参与颜色，
用独立 reasonCode `LOCAL_INFLIGHT_SLOW`，优先于健康过期，但低于红色与 provider 降级。

`reasonCode` 选择顺序（取第一个命中）：

1. 模型级确定性标记
2. 账号级确定性错误
3. provider 连续失败达阈值（`PROVIDER_UNAVAILABLE`）
4. provider 降级（`PROVIDER_RATE_LIMITED` > `PROVIDER_BUSY` > `HIGH_LATENCY` > `PROVIDER_ERROR_TRANSIENT`）
5. 在途无响应 → `LOCAL_INFLIGHT_SLOW`
6. 无新鲜健康数据（`CHECKING` / `STATUS_STALE` / `STATUS_UNKNOWN` / `NETWORK_ERROR` / `MODEL_NOT_LISTED`）
7. healthy + speed slow → `LOCAL_SPEED_SLOW`
8. `IDLE`
9. 其余 `unknown`

`LOCAL_REQUEST_ACTIVE` / `LOCAL_REQUEST_QUEUED` 保留在枚举中但引擎不再产出（兼容旧版推送与 SDK 类型）。

`source`：健康来源（`provider_api` / `inference`）；无新鲜健康为 `runtime`；
由本地推断（速度 / 在途）驱动时为 `mixed`。

## 3. 异常分类与升级

| 情况 | 处理 |
|---|---|
| 本地网络不可达（DNS/连接拒绝/无网络/代理失败） | `unknown` + `NETWORK_ERROR`，**不计入** provider 连续失败 |
| 单次探测超时 | `unknown` + `REQUEST_TIMEOUT`，consecutiveFailures = 1 |
| 连续 2 次 provider 侧失败 | `degraded` → `busy` + `PROVIDER_ERROR_TRANSIENT` |
| 连续 3 次 provider 侧失败 | `unavailable` + `PROVIDER_UNAVAILABLE` |
| 401 | 立即 `unavailable` + `AUTH_FAILED`（账号级） |
| 403 无模型权限 | 立即 `unavailable` + `MODEL_ACCESS_DENIED`（模型级） |
| 404 模型不存在 | 立即 `unavailable` + `MODEL_NOT_FOUND`（模型级） |
| 明确额度耗尽 | 立即 `unavailable` + `QUOTA_EXHAUSTED`（账号级） |
| 临时并发 429 | `degraded` → `busy` + `PROVIDER_RATE_LIMITED`，遵守 `retryAfter` |
| 用户取消 | 不影响健康维度 |

真实调用错误与探测错误共享 provider 级连续失败计数；本地网络错误与用户取消不计入。

## 4. 过期与恢复

- 过期只作用于服务健康维度；本地运行维度永不过期。
- 过期由定时器主动推送（不使用读时惰性判断），到期置 `unknown` + `STATUS_STALE` 并发布事件。
- 判断使用单调时钟。
- `retryAfter` 窗口优先于 TTL：窗口内抑制探测、不降级为灰色。
- 红色恢复需要一次有效成功探测。
- 状态未变化不重复推送（比较 availability / reasonCode / activeRequests / queuedRequests / retryAfter / healthConfidence / speed / speedDetail / inflightWaitMs）。

## 5. 参数默认值

| 参数 | 默认值 |
|---|---|
| 自动检测间隔 | 60s |
| 检测超时 | 5s |
| Provider 最大并发检测 | 3 |
| 状态缓存 TTL | 150s |
| 降级阈值 | 连续 2 次 |
| 不可用阈值 | 连续 3 次 |
| 启动分批 | 每批 2 个实例，批间隔 1s + 抖动 |
| 手动刷新最小间隔 | 5s |
| 请求条目最大存活 | 30min（防泄漏兜底） |
| 在途无响应阈值 `inflight_slow_ms` | 60s（无首 token 的在途请求） |

统一在 `src/model-status/config.ts` 维护，支持 `config.model_status` 覆盖与 `Flag.OCTO_DISABLE_MODEL_STATUS` 硬关。

## 6. 事件

| 事件 | payload |
|---|---|
| `model.status.updated` | `{ modelKey, status, sequence }` |
| `model.status.snapshot` | `{ models, sequence, reason }` |
| `model.status.check.started` | `{ providerInstanceId, taskId, manual }` |
| `model.status.check.completed` | `{ providerInstanceId, taskId, result }` |

`sequence` 为每个 directory 状态内的全局单调递增计数器；前端先应用快照，再只应用 `sequence` 更大的增量。

## 7. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/model-status` | 全量快照 + `sequence` |
| GET | `/model-status/:modelKey` | 单模型（modelKey 需 `encodeURIComponent`） |
| POST | `/model-status/refresh` | `{ modelKeys?, providerInstanceIds?, all? }`，返回 `{ tasks: [{ providerInstanceId, taskId, reused }] }` |

Hono 与 Effect HttpApi 双实现，行为对齐。
