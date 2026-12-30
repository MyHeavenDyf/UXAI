# 测试计划（test-plan）

执行约定：

- `packages/opencode`：`bunx --bun bun@1.3.13 test --timeout 30000 test/model-status/<file>.test.ts`（必须在该包目录执行）。
- `packages/app`：`bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/<file>`（tsx 需 `--conditions=browser`，且显式传路径）。
- 类型检查：各包内 `bun typecheck`。
- 故障注入：本地 mock provider 端点（`Bun.serve`）模拟 401/403/404/429/5xx/超时/断网；禁止用假数据冒充功能。

## 单元测试

### key
- 往返解析、含 `/` 与空格的 modelID、含 `::` 的 modelID、URL 编码。

### redact
- Authorization / x-api-key / Cookie 头、`key=`/`token=`/`access_token=` 查询参数、`sk-...`、`Bearer ...`。

### tracker
- begin → active +1；end → -1；失败/取消正确释放；重复 end 不产生负数。
- 多模型并发互不影响；多会话同模型计数正确。
- 同 `requestID` 重复 begin 不重复计数（重试）。
- `kind` 分类：`title`/`compaction`/`auxiliary` 不计入对外计数。
- 重试中（queued）计数正确。
- 条目超时清理。

### engine
- 合成表（健康 × 速度）与 reasonCode 选择顺序。
- 本地占用（active / queued）不参与颜色决策，且不掩盖降级 / 限流 / 过期原因。
- 健康但无性能样本仍为绿色，`healthConfidence` 降级；任何输入都不返回 `LOCAL_REQUEST_*`。
- 过期（TTL / retryAfter 优先）；旧检测结果不覆盖新结果。
- 本地网络错误不计入连续失败、不标红。
- 429 限流 vs 额度耗尽区分。

### manager
- 初始化全 unknown；同 modelId 不同 provider 不冲突。
- 状态变化才推送事件，sequence 单调。
- 过期定时器触发推送。
- feature flag 关闭时不创建状态、采集为 no-op。

### probe / health
- 端点解析与 `resolveSDK` 一致（含 per-model `api.url`、`${ENV}`）。
- 正常 / 超时 / 401 / 403 / 404 / 429 / 5xx / 响应格式错误 / 不支持探测。
- Retry-After 解析（秒与 HTTP 日期）。
- Provider 级合并（多模型只探测一次）、并发上限、任务复用、`retryAfter` 退避。

## 集成测试（服务端）

| 编号 | 场景 | 预期 |
|---|---|---|
| INT-001 | 单会话使用模型 | 颜色不因请求变化（`activeRequests=1`） |
| INT-002 | 请求正常结束 | available |
| INT-003 | 两会话同模型 | activeRequests=2 |
| INT-004 | 一会话结束另一会话仍执行 | 颜色不变，`activeRequests=1` |
| INT-005 | 全部结束 | available |
| INT-006 | 鉴权失败 | unavailable + AUTH_FAILED |
| INT-007 | 临时限流 | busy + PROVIDER_RATE_LIMITED |
| INT-008 | 额度耗尽 | unavailable + QUOTA_EXHAUSTED |
| INT-009 | 网络断开 | unknown + NETWORK_ERROR |
| INT-010 | 网络恢复 | 自动重新检测 |
| INT-011 | 超过 TTL | unknown + STATUS_STALE（主动推送） |
| INT-012 | 手动刷新 | 触发检测并更新 |
| INT-013 | 多窗口 | 状态一致（同一 directory 共享） |
| INT-014 | 检测接口不支持 | 不影响正常使用 |
| INT-015 | 实例销毁/重建 | 状态重新初始化 |
| INT-016 | 用户取消 | 不误报异常 |
| INT-017 | 请求超时 | 按 1/2/3 次规则升级 |
| INT-018 | 同 Provider 多模型 | 只探测一次 |
| INT-019 | 连续刷新 | 不重复创建任务 |
| INT-020 | 旧检测结果延迟返回 | 不覆盖新状态 |
| INT-021 | 本机断网但 Provider 正常 | 不标红 |
| INT-022 | feature flag 关闭 | 无事件、无探测、调用不受影响 |
| INT-023 | 标题/压缩/辅助请求 | 不计入占用、不影响颜色 |
| INT-024 | 请求重试中 | queued 计数正确、颜色不变 |
| INT-025 | 事件乱序与重连 | 旧事件被丢弃，最终一致 |
| INT-026 | 状态与日志脱敏 | 无密钥、无 Prompt |
| INT-027 | Provider 限流且本地有请求 | busy + PROVIDER_RATE_LIMITED（不被占用掩盖） |
| INT-028 | 健康过期且本地有请求 | unknown + STATUS_STALE（不被占用掩盖） |
| INT-029 | 不可探测 Provider 首个请求 | 进行中 unknown，成功后 available |
| INT-030 | 健康但无性能样本 | available + 置信度降级 + Tooltip「暂无性能样本」 |
| INT-031 | 在途请求变慢 | 颜色不变，结束后按样本判定 |

路由 parity：Hono 与 HttpApi 对同一请求返回一致结构（照 `test/server/httpapi-provider.test.ts`）。

## 前端测试

- `octoapp/utils/model-key.test.ts`：与服务端一致的算法。
- `octoapp/utils/model-status-text.test.ts`：标题随 `reasonCode` 变化、占用只作为附加行、
  「暂无性能样本」、断连与旧版负载兼容。
- `octoapp/context/model-status.test.ts`：快照应用、`sequence` 丢弃、事件合并、刷新、重连重拉。
- 组件测试（可选，单文件跑）：圆点 class 与 `aria-label`、Tooltip 文案、刷新按钮不触发模型选择。

## 端到端

Playwright（`packages/app/e2e`）或手动：打开模型选择器 → 发送消息（颜色不变）→ 持续变慢后转黄 →
恢复后转绿 → 多会话（计数正确）→ 手动刷新 → 重启客户端。

## 性能

请求开始/结束/事件推送 P95 ≤ 1s；查询接口 P95 ≤ 100ms；单请求额外同步开销 < 1ms；额外推理请求 = 0；计数负数 = 0。

## 跨平台

macOS 本地 + CI Windows unit job；Electron E2E 仅 macOS 自动验证，Windows 记为人工项。
