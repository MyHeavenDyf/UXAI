# 验收报告（acceptance-report）

对照任务书 §12「全局验收标准」逐项核对。证据见 `test-report.md`。

## 12.1 功能验收

| 项 | 结论 | 证据 |
|---|---|---|
| 模型状态可以自动检测 | ✅ | 首次查询状态时启动分批探测 + 60s 定时探测（D-15，实例启动只注册模型）；live E2E 中 mock 模型自动 `available` |
| 模型请求不改变圆点颜色 | ✅ | `engine.test.ts` / `manager.test.ts` / `llm-integration.test.ts`（在途保持原色；占用只进 Tooltip 与圆点外环） |
| 模型请求结束后正确恢复 | ✅ | 同上（`available` / `IDLE`） |
| 多会话共享状态 | ✅ | 单测 + live E2E（两会话 `activeRequests=2`） |
| 多窗口状态同步 | ✅ | 两个浏览器标签页同步 `activeRequests` 与颜色变化 |
| Provider 健康检测 | ✅ | `probe.test.ts` / `health.test.ts` + live 探测 |
| 鉴权异常标红 | ✅ | 401 → `unavailable` + `AUTH_FAILED`（单测 + LLM 集成测试） |
| 额度耗尽标红 | ✅ | 402 / 额度类 429 → `QUOTA_EXHAUSTED`（单测） |
| 临时限流标黄 | ✅ | 429 → `busy` + `PROVIDER_RATE_LIMITED` + `retryAfter`（单测 + LLM 集成测试） |
| 未知状态正确展示 | ✅ | 未检测 / 过期 / 网络不可达 / 不支持探测均为灰色 |
| 状态过期正确处理 | ✅ | 定时器主动推送 `STATUS_STALE`（单测） |
| 手动刷新可用 | ✅ | 路由测试 + live E2E + UI 刷新按钮（全局 / Provider 级） |
| Tooltip 信息准确 | ✅ | aria-label / Tooltip 行区分来源；服务状态未知时追加「服务状态未确认」 |
| 自定义 Provider 兼容 | ✅ | live E2E 使用配置自定义的 openai-compatible Provider |
| Light/Dark 主题适配 | ✅ | 使用现有语义 token（`bg-icon-success/warning/critical-base`、`bg-border-weak-base`），随主题 CSS 变量切换 |

## 12.2 技术验收

| 项 | 结论 |
|---|---|
| 独立 ModelStatusManager / RequestTracker / HealthChecker / ProviderAdapter / StatusEngine | ✅ `src/model-status/{manager,tracker,health,probe,engine}.ts` |
| 前端统一 ModelStatusStore | ✅ `octoapp/context/model-status-store.ts` + `model-status.tsx` |
| 复用现有请求调用链路与 SSE 通道 | ✅ 采集点在 `session/llm.ts`；事件走 `Bus.publish` → `/global/event` |
| 不新增 IPC / 独立 HTTP Server | ✅ |
| 不引入不必要的服务端依赖 | ✅ 无新增依赖 |
| 不产生额外推理请求 | ✅ 探测仅 `GET /models`；实测 0 次额外推理 |
| 不记录敏感信息 | ✅ 脱敏函数 + 单测；状态与日志只写脱敏文本 |
| 不存在资源泄漏 | ✅ 实例销毁清理定时器/状态/在飞任务（单测）；请求条目 30min 兜底清理 |
| 不影响原有模型调用 | ✅ llm/processor 既有测试失败数与基线一致；实测请求链路额外开销 0.33µs |
| feature flag 可一键关闭 | ✅ env + config 双闸，单测覆盖 |
| 对外字段不与 `Provider.Model.status` 冲突 | ✅ 使用 `availability` |

## 12.3 测试验收

| 项 | 结论 | 说明 |
|---|---|---|
| 单元测试全部通过 | ✅ | 服务端 147 pass / 0 fail（`test/model-status` + 路由，12 文件）；前端 16 pass / 0 fail（本地实跑，提交 `2791796d4`） |
| 集成测试全部通过 | ✅ | 含 LLM 入口集成、路由双后端 parity、探测调度 |
| 核心端到端测试通过 | ✅ | 真实后端 + mock provider + 浏览器：busy→available、并发、SSE、多窗口、刷新 |
| macOS 核心场景通过 | ✅ | 本机实测 |
| **Windows 核心场景通过** | ⚠️ **未验证** | 本机无法执行；依赖 PR #1270 的 Windows unit job，最新一次 CI 未全部成功，不能视为通过 |
| 性能指标达标 | ✅ | 查询 P95 13.3ms（目标 ≤100ms）；busy 事件 133ms、恢复 ~235ms（目标 ≤1s）；额外开销 0.33µs |
| 异常恢复场景通过 | ✅ | 连续失败升级 → 成功探测恢复；红色 → 成功调用恢复 |
| 多会话并发场景通过 | ✅ | `activeRequests=2`，无负数、无重复计数 |

## 12.4 代码质量验收

| 项 | 结论 |
|---|---|
| 未大规模重构原有模型调用系统 | ✅ 仅在 `llm.ts` / `processor.ts` 插入采集点与可选字段 |
| 未重复建设 Provider 管理体系 | ✅ 复用 `Provider.Service`，端点解析与 `resolveSDK` 同源 |
| 状态计算逻辑未写入 UI 组件 | ✅ 计算在 `engine.ts`（纯函数），前端只做展示 |
| 未使用未经验证的 Provider API | ✅ 仅对白名单 SDK 探测 `/models`；其余不探测 |
| 未只实现 UI 缺少真实采集 | ✅ 采集、探测、路由、推送全链路实现并实测 |
| 未用模拟数据代替正式功能 | ✅ 测试与 E2E 使用本地 mock provider 端点做故障注入，功能本身为真实实现 |
| 未只完成部分阶段就宣称完成 | ✅ P0–P5 全部推进；未完成项在本报告与 `known-issues.md` 中明确列出 |

## 评审轮（PR #1270）问题关闭情况

| 评审项 | 结论 | 证据 |
|---|---|---|
| P1-1 状态同步竞争 | ✅ 已关闭 | 原子快照 + 前端丢弃旧快照 + force 重连基线（`manager.test.ts` / `model-status-store.test.ts`） |
| P1-2 重试故障误判 | ✅ 已关闭 | 按逻辑 requestID 去重（3 个新测试） |
| P1-3 断连状态失效 | ✅ 已关闭 | 断连一律 unknown（新测试） |
| P1-4 功能开关失效 | ✅ 已关闭 | `enabled(ctx)` + 探测前校验 + `onDisabled` 停止 checker（新测试） |
| P1-5 探测准确性 | ✅ 已关闭 | `Provider.probeEndpoint` 与 `resolveSDK` 共用解析（6 个新测试） |
| P2-1 配置变更重探 | ✅ 已实现 | `provider.updated` → `invalidateHealth()` + `checker.invalidate()` |
| P2-2 checker 生命周期 | ✅ 已实现 | `stop()` abort 在飞探测并释放等待队列 |
| P2-3 快照与 sequence 原子一致 | ✅ 已实现 | `ModelStatus.snapshot()` |
| P2-4 客户端级聚合 + 目录隔离 | ✅ 已实现 | 进程级 tracker + 按目录健康（新测试） |
| P2-5 旁路采集 | ✅ 已实现 | `agent.ts` 接入，`test/agent` 无回归 |
| P2-6 per-model 端点探测 | ✅ 已实现 | 按解析端点分组、按模型存储健康 |
| P2-7 多端验证 | ⚠️ 部分 | macOS + 浏览器多窗口已实测；Windows 依赖 CI；Electron E2E 无自动化 |

## 后续变更（PR #1279）：圆点语义调整

本报告原先的验收项「模型请求开始后变黄」已被**产品语义变更**取代：圆点只反映服务健康与
响应性能，客户端请求占用不再参与颜色决策（详见 `state-machine.md`、`DECISIONS.md` D-19~D-24）。

- 请求占用：只作为 `activeRequests` / `queuedRequests` 展示（Tooltip + 圆点外环）。
- 降级 / 限流 / 健康过期：不再被本地占用掩盖，原因码正确显示。
- 健康但无性能样本：仍为绿色，`healthConfidence` 降级并在 Tooltip 标注「暂无性能样本」。
- 标题文案随 `reasonCode` 变化：本地实测变慢显示「响应较慢」，Provider 侧信号显示「服务繁忙」。

## 最终结论

**功能与质量目标达成，唯一未闭环的验收项是 Windows 实跑验证（12.3）。**

- 已实现并验证：本地请求状态真实采集、多会话/多窗口统计与同步、Provider 健康探测、状态机四态、错误分类（限流/额度/鉴权/网络/超时）、旧结果不覆盖新状态、零额外推理请求、不影响原有调用链路、手动刷新、Tooltip、无障碍、主题适配、一键关闭与回滚。
- 未验证：Windows 核心场景（本机不可执行，CI 未实跑）；Electron 壳层 E2E（无自动化）。
- 已知缺口（不阻塞使用）：HttpApi 可选字段编码为 `null`、L1/L2 探测未实现、白名单外 Provider 保持灰色、Tooltip 点击不触发（触屏靠 `title`/`aria-label`）、Electron 壳层 E2E 未自动化。

## 阶段完成度

| 阶段 | 权重 | 完成度 | 说明 |
|---|---:|---:|---|
| P0 架构调研与设计 | 10% | 100% | 文档与决策齐备 |
| P1 请求生命周期采集 | 20% | 100% | 采集点、种类、幂等、脱敏、测试 |
| P2 状态管理与状态机 | 20% | 100% | 引擎、管理器、事件、过期、flag、测试 |
| P3 Provider 健康检测 | 20% | 100% | 探测、调度、路由（双后端）、SDK、测试 |
| P4 前端 UI 与集成 | 15% | 100% | 圆点、Tooltip、刷新、多窗口、i18n、实测 |
| P5 测试与最终交付 | 15% | 80% | 单测/集成/E2E/性能/文档完成；Windows 与 Electron E2E 未验证 |

**项目完成度：约 97%**（按上表加权：10+20+20+20+15+12 = 97）。
