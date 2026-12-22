# 速度反馈（speed feedback）

模型响应明显变慢时把圆点从绿变黄。**这是本地实测推断，不代表服务商负载**（任务书原则五、§2.1.1）。

## 边界

- 速度**只到黄**，永不标红；不覆盖红 / provider 降级 / 过期 / 检测中。
- 不禁用选择、不自动切换模型；不新增推理请求、不消耗 token。
- `speed.enabled=false` 时不采集、不判定、UI 不显示。

## 信号源

| 信号 | 来源 | 说明 |
|---|---|---|
| TTFT（首 token 延迟） | 真实调用（`llm.ts` → `track.firstToken`） | 主信号，模型级 |
| 吞吐 tokens/s | 真实调用（`track.end(..., { durationMs, outputTokens })`） | 交叉验证：有吞吐基线时必须同时变慢，避免把"prompt 长"当变慢 |
| 探测延迟 | `GET /models`（`probe.latencyMs`） | **默认关闭**（`speed.probe_fallback`），仅在无真实调用数据时兜底 |

只统计 `primary` / `subagent` 请求；失败 / 取消 / 无首 token 的请求不产生样本。

样本时间戳（`SpeedSample.at`）与判定时钟一律使用**单调时钟**（`performance.now()`），与健康检测的
`checkedAtMono` / `retryAfterMono` 一致：系统时间前跳不会让样本提前过期（结论被清空），
后跳也不会让样本长期不失效。

## 判定（`src/model-status/speed.ts`，纯逻辑）

每个 `modelKey`（按 directory 隔离）维护最近 `window` 个样本与一个**只在正常样本上更新的 EMA 基线**（慢样本不能把基线拖高）。

```
slow(样本) = ttft > max(absolute_floor_ms, baseline × slow_ratio)      # 有基线
           = ttft > absolute_ttft_ms                                   # 冷启动
           且（有吞吐基线时）tokensPerSec < baselineTps / slow_ratio

降级为 slow 需同时满足：
  样本数 ≥ min_samples
  连续慢 ≥ consecutive_slow
  最近 min_samples 个样本中慢占比 ≥ slow_share

恢复：连续正常 ≥ recover_consecutive（滞回，防闪烁）
失效：距上次样本 > stale_ms → unknown（不再判慢；颜色回到健康状态，置信度降级）
      并**彻底重置**窗口 / 连续慢 / 连续正常 / 历史基线：过期样本不得参与下一次判定，
      必须重新积累 min_samples 且再次满足连续慢 + 占比后才可能判慢。
      `add()` 与 `evaluate()` 两条路径都会重置（探测兜底路径是直接 add，不经过 evaluate）。
```

## 与状态机的融合

只影响"服务健康 = healthy"这一行；本地运行（active / queued）不参与颜色决策：

| 服务健康 \ 响应性能 | speed normal / unknown | speed slow |
|---|---|---|
| healthy | 绿（`unknown` 时 `healthConfidence` 降级 + Tooltip「暂无性能样本」） | **黄 `LOCAL_SPEED_SLOW`** |
| degraded / unknown / unavailable | 不被速度覆盖 | 不被速度覆盖 |

`speed` / `speedDetail` 随 `ModelStatus` 一起下发；`signature()` 含 `speed`，状态变化会推送事件。

样本只在请求结束时入窗（`firstToken` 只记录不判定），因此在途请求不会即时变色。

## 配置（`config.model_status.speed`，默认开启、阈值保守）

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 一键关闭 |
| `min_samples` | 5 | 最小样本量 |
| `window` | 20 | 滑动窗口 |
| `slow_ratio` | 1.6 | 相对基线倍数 |
| `absolute_floor_ms` | 1500 | 相对判定的绝对下限 |
| `absolute_ttft_ms` | 8000 | 冷启动绝对阈值 |
| `slow_share` | 0.6 | 近期慢样本占比 |
| `consecutive_slow` | 2 | 连续慢次数 |
| `recover_consecutive` | 2 | 连续正常恢复 |
| `stale_ms` | 600000 | 结论有效期 |
| `probe_fallback` | `false` | 探测延迟兜底 |
| `probe_absolute_ms` | 3000 | 探测延迟阈值 |
| `probe_consecutive_slow` | 3 | 探测连续慢次数 |

## 可观测性

- `ModelStatus.metrics().speed`：`modelsWithSamples` / `slowModels`
- 日志：`model-status-speed:degraded` / `:recovered`（modelKey、p90、baseline、slowShare、source）

## UI

标题随 `reasonCode` 变化：`LOCAL_SPEED_SLOW` 显示「响应变慢（本地实测，不代表服务商负载）」并直接带上
`P90 6.2s · baseline 2.1s`（不再重复一条原因行）；Provider 降级类显示「服务繁忙」。
`speed = slow` 但原因不是 `LOCAL_SPEED_SLOW` 时，才单独追加一行「响应变慢（本地实测，不代表服务商负载）」。
`speed = unknown` 且服务可用时追加「暂无性能样本」。
原因行已是 `CHECKING` 时不再重复追加「正在检测模型状态…」。
占用行：`本客户端执行中 {{count}} 个请求` / `本客户端排队或重试中 {{count}} 个请求`。

## 测试

`test/model-status/speed.test.ts`（纯逻辑 10 例）、`engine.test.ts`（合成与签名）、`manager.test.ts`（端到端降级 / 恢复 / 辅助请求与失败请求不计入）。

## 未纳入本期

- 模型列表按速度排序
- 按 `inputTokens` 分桶归一化 TTFT
