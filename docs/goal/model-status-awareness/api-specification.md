# 接口说明（api-specification）

所有接口挂在现有 instance 路由下，**不新增独立 HTTP Server，不新增 IPC**。Hono（默认后端）与 Effect HttpApi（SDK/OpenAPI 来源）双实现，行为对齐。

## 1. `GET /model-status`

返回当前实例所有已配置模型的状态快照。

```json
{
  "sequence": 74,
  "updatedAt": 1797396120549,
  "models": [
    {
      "modelKey": "mock::m1",
      "providerId": "mock",
      "providerInstanceId": "mock",
      "modelId": "m1",
      "availability": "available",
      "activeRequests": 0,
      "queuedRequests": 0,
      "checkedAt": 1797396118529,
      "updatedAt": 1797396120549,
      "latencyMs": 1,
      "reasonCode": "IDLE",
      "reason": "Service healthy",
      "retryAfter": null,
      "source": "provider_api",
      "healthConfidence": "high",
      "sequence": 39
    }
  ]
}
```

- 一次返回全部模型，不按模型拆分请求。
- 未检测的模型返回 `unknown`。
- 不含任何密钥；`reason` 已脱敏。
- `retryAfter` 为**绝对 epoch 毫秒**（探测退避窗口结束时间）。
- `inflightWaitMs`（可选）：本客户端"已发出但未拿到首 token"的在途请求最长等待毫秒数，仅用于展示；
  超过 `inflight_slow_ms`（默认 60s）时 `availability` 变为 `busy` + `LOCAL_INFLIGHT_SLOW`。
- 可选字段在 Hono 后端被省略，在 HttpApi 后端被编码为 `null`（见 known-issues）。

## 2. `GET /model-status/:modelKey`

- `modelKey` 必须 `encodeURIComponent`（例如 `mock%3A%3Am1`）。
- 未注册的模型返回 `404 {"error": "Unknown model: ..."}`。

## 3. `POST /model-status/refresh`

请求体：

```json
{ "modelKeys": ["mock::m1"], "providerInstanceIds": ["mock"], "all": false }
```

- 三者都为空 → `400`。
- 响应：`{ "tasks": [{ "providerInstanceId": "mock", "taskId": "req_...", "reused": false }] }`
- 同一 Provider 正在检测时复用任务（`reused: true`），不会重复发起。
- 手动刷新受最小间隔（默认 5s）与 `retryAfter` 窗口约束；被抑制时返回空任务列表。

## 4. 事件（SSE `/global/event`）

用 `Bus.publish` 发布，自动进入 instance + global 回放缓冲并转发到 `/global/event`。

| 事件 | payload |
|---|---|
| `model.status.updated` | `{ modelKey, status, sequence }` |
| `model.status.snapshot` | `{ models, sequence, reason: "init" \| "config-changed" \| "check-batch-completed" \| "reconnect" }` |
| `model.status.check.started` | `{ providerInstanceId, taskId, manual }` |
| `model.status.check.completed` | `{ providerInstanceId, taskId, result: "success" \| "failed" \| "reused" \| "cancelled" }` |

### sequence 语义

- **进程级（客户端级）全局单调递增**，每产生一个状态相关事件自增 1；跨目录共享同一序列，避免跨目录事件乱序。
- `GET /model-status` 的 `models` 与 `sequence` 由 `ModelStatus.snapshot()` 在**同一同步步骤**内捕获，保证原子一致。
- 前端规则：先应用快照，再只应用 `sequence` **严格大于**已应用最大值的增量；更小或相等的增量直接丢弃（乱序/回放保护）。
- **旧快照不会回滚状态**：`sequence` 小于已应用值的快照被丢弃（在途 HTTP 响应晚到时不会把 UI 拉回旧状态）。
- 重连（`server.connected`）或服务重启后使用 **force 快照**重新建立基线（服务端 sequence 会归零）。

### 何时推送

仅在签名变化时推送，签名 = `availability | reasonCode | activeRequests | queuedRequests | retryAfter | healthConfidence | speed | speedDetail | inflightWaitMs`。`checkedAt` / `updatedAt` / `latencyMs` 的变化不触发事件。

请求计数参与签名：占用变化仍会推送事件，这是 Tooltip 数字实时更新的唯一来源；
但计数变化**不会**改变 `availability` / `reasonCode` / `healthConfidence`。
`inflightWaitMs` 也参与签名：在途等待期间由清扫定时器（默认 5s）重算并推送，
Tooltip 的"已等待 Ns"与跨过阈值时的变色都依赖它。

### availability 语义

- `available`：服务健康且没有持续变慢证据（无性能样本时仍为 `available`，`healthConfidence` 降级）。
- `busy`：**只**表示 Provider 降级 / 限流 / 繁忙、本地实测变慢（`LOCAL_SPEED_SLOW`），
  或在途无响应（`LOCAL_INFLIGHT_SLOW`）；不再表示"本客户端有请求"。
- `unavailable`：模型 / 账号不可用。
- `unknown`：健康状态未知或过期。

`activeRequests` / `queuedRequests` 仅为展示字段，不能单独决定 `availability`；
只有"在途等待超过阈值"这一明确事实信号（`inflightWaitMs > inflight_slow_ms`）会让模型变黄。

## 5. SDK

`packages/sdk/js` 已重新生成（`./packages/sdk/js/script/build.ts`）：

```ts
const snapshot = await client.modelStatus.list({ directory })
const one = await client.modelStatus.get({ modelKey: encodeURIComponent("mock::m1"), directory })
await client.modelStatus.refresh({ directory, modelStatusRefresh: { all: true } })
```

类型：`ModelStatus`、`ModelStatusSnapshot`、`ModelStatusRefresh`、`ModelStatusRefreshResult`，事件类型 `EventModelStatusUpdated` / `EventModelStatusSnapshot` / `EventModelStatusCheckStarted` / `EventModelStatusCheckCompleted`。

## 6. 前端用法

```ts
const status = useModelStatus()
status.get(providerID, modelID) // ModelStatusValue | undefined
status.checking(providerID)     // boolean
status.connected               // SSE/快照是否可用
await status.refresh({ providerID }) // Provider 级刷新；不带参数为全局刷新
```
