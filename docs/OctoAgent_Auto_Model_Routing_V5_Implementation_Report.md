# Auto 智能选模 V5.0：修改说明与实际测试结果

日期：2026-12-19。当前分支：`dev`。基线：`876429e37f8f2a64c986a4f993246f8d4f53dc2b`，工作区修改未提交。

## 实现范围

- 在 Insight 和 Design 共用的模型选择器中，将「自动 Auto」放在展开后的具体模型列表首项（「模型」右侧子菜单），沿用会话及标签页选择持久化。默认选择规则不变，Auto 不显示独立状态灯。
- 通过现有 Config、Provider、模型目录与 model-status 读取候选。严格健康分层；可比较样本使用 TTFT P50 与 TPS EMA 估算耗时，同层保持当前任务模型亲和性；数据不足使用稳定 modelKey 顺序。
- 不新增健康服务、数据库、主动推理探测、HTTP 接口、额外 LLM 分类、并行竞速或事件连接。
- 复用现有速度窗口，增加内部样本可比性标识。未知、长上下文、多模态、推理及含工具执行的性能样本不用于可信速度排序；不改变原状态灯速度判定。
- Auto 每个逻辑调用最多三次实际 SDK 发送，关闭 SDK 重试，并关闭 Processor 对 Auto 的外层重试。手动模式保留原重试路径。
- 首包及流式空闲共用等待设置，默认 60 秒，允许 15–600 秒整数。只在模型发送时开始计时；正文、推理及工具参数的有效增量重置计时，工具执行暂停计时。
- 每次尝试使用独立 AbortController。超时、目录更新、凭据撤销和用户取消会阻止旧流继续提交内容、调用工具或修复工具调用。旧凭据请求及旧探测结果不能更新新作用域健康状态。
- 复用既有 SessionStatus，恢复超过两秒才显示「正在尝试其他可用模型…」，有效进展后清除。实际模型保存在原 assistant 消息字段中，原因和耗时记入摘要日志。
- Auto 的标题任务在首个主调用释放灰色试用许可后启动；标题、压缩均解析真实模型，避免将 `auto` 发送给 Provider 或写入真实模型最近使用记录。

## 必须说明的安全边界

现有代码没有完整的跨 Provider 数据转发授权与质量门槛服务，因此增加最小配置 `modelRouting.allowedModels`，表示已明确批准数据转发及任务质量的 `provider/model` 集合。它不替代服务端目录权限、凭据、启用状态及能力检查。未配置时拒绝所有 Auto 候选；入口显示为禁用，并通过悬停说明提示配置已授权、已连接的可见候选。本次未为任何真实模型自动授权。显式关闭 feature flag 或限定单一 Provider 的选择器仍隐藏 Auto。

```json
{
  "modelRouting": {
    "enabled": true,
    "failoverEnabled": true,
    "idleTimeoutMs": 60000,
    "allowedModels": ["approved-provider/approved-model"]
  }
}
```

配置中的示例 ID 必须替换为实际获准且完成质量评测的模型。关闭 `enabled` 后，历史 Auto 选择明确报错并要求手动选模。

当前 Harness 会即时持久化推理、正文及工具参数，没有可证明安全的片段替换事务。因此本版只在尚未提交内容、未开始工具执行时恢复；已经提交的推理、正文、未完成工具参数均保留并停止，不透明删除或重放。已执行工具的当前调用不会自动切换，正常下一 Step 沿用原 Harness 生命周期。

401、额度耗尽、安全拒绝、403、400、离线及未知本地错误不自动绕过。429 遵守 Retry-After；502/503/504 和无响应超时只在安全边界内恢复。灰色试用在同一目录实例中最多一个，失败候选短暂冷却。未验证适配器及自定义 fetch 不参与 Auto；首版备用模型要求相同 SDK 协议，避免复用不兼容的预处理上下文。

## 实际测试

所有测试从包目录执行，测试运行时为仓库固定的 `bun@1.3.13`。类型检查使用包内 `bun typecheck`。

| 检查 | 实际结果 |
|---|---|
| 后端功能、安全、假时钟、速度窗口、请求跟踪及 SDK 集成 | 97 通过，1 个专用性能用例在功能套件中跳过；0 失败 |
| 最后补充的旧作用域结果隔离及 RequestTracker 回归 | 54 通过，0 失败 |
| 前端选模、变体、模型状态、目录、会话及标签页回归 | 73 通过，0 失败 |
| 专用路由性能用例 | 1 通过，0 失败；绿色候选完整路径 P95 9.528ms |
| opencode / app 类型检查 | 包内 `bun typecheck` 通过；输出保存在日志目录 |
| SDK | 已执行 `./packages/sdk/js/script/build.ts`，生成 Config 中的 modelRouting 类型 |
| 差异检查 | `git diff --check` 通过 |

### Insight / Design 入口调整补测

实际执行共 39 项，全部通过：4 项真实 Solid/Kobalte 组件 DOM 测试，以及 35 项选模、变体、排序和标签页回归。验证 Auto 位于具体模型列表之前、点击后的逻辑模型及回调、输入框名称、选中勾选、切回手动模型、未授权时禁用、feature flag 隐藏及 Provider 限定；分别验证 Insight 与 Design（内部标签名 make）的 Auto 选择持久化和新对话恢复。`bun typecheck` 通过。前端 DOM 测试注入模型状态和语言上下文，没有调用真实上游或完成整页浏览器端到端验收。

日志为 `auto-entry-dom.log`、`auto-entry-regression.log` 和 `auto-entry-typecheck.log`。本次入口调整只复用配置与本地状态读取，不增加网络请求、轮询或计时器；没有重跑后端性能基准。

本地集成使用 `Bun.serve` 及真实 Provider SDK，不替换 `streamText` 或工具执行实现。已实际验证：503 合法备用、429 冷却、三次发送上限、未授权零发送、不兼容图片零发送、403/400 零绕过、手动模式不切换、15 秒首包超时、已有正文后停止且保留正文、取消后无备用发送、未知模型并发门控、凭据撤销、工具副作用只执行一次，以及两秒恢复提示的出现和清除。

假单调时钟验证 15/60/120/600 秒边界及休眠唤醒保护。短周期流测试验证持续有效输出延长等待、空增量不重置、迟到内容隔离、取消后工具调度被拒绝。图片、嵌套截图、工具协议、上下文及输出预算、健康分层、性能过期和配置非法值均有确定性测试。

### 既有回归并未全绿

首次扩大回归执行 324 项：282 通过、42 失败，其中两项插件配置用例涉及依赖安装并长时间阻塞。对比时排除这两项，其余相同的 322 项使用相同依赖及生成的 `models-snapshot.js`：

| 版本 | 通过 | 失败 |
|---|---:|---:|
| 修改前 HEAD | 279 | 43 |
| 当前版本 | 281 | 41 |

失败名称集合对比没有发现当前版本独有的失败。HEAD 额外的两个 Harness 失败涉及中断/时序，不能据此宣称本次修复或性能提升。共同失败主要涉及旧模型目录夹具与现有 Provider/LLM 用例，以及 Harness 计时/上下文用例。完整失败名称和日志随报告保存。

最初导出的 HEAD 缺少 Git 忽略的生成模型快照，出现不可比结果；已同步同一快照重跑，以上采用同步后的结果。不能把这次“未发现新增失败”表述为全量回归通过。

## 性能测量与限制

环境：macOS Darwin 22.6.0，x64，Intel i5-7360U 2.30GHz，4 个逻辑 CPU，8 GiB 内存。测量对象是服务端内存缓存 Selector，不含 Provider 初始化或上游网络。64 个候选，预热 100 次，采样 1000 次，并发 1；固定文本上下文，无额外 HTTP/LLM 调用。

早期未知健康候选的单独测量：P50 **0.344ms**、P95 **1.143ms**、最大 **265.698ms**；选模阶段新增 HTTP 请求 **0**、状态 sequence 增量 **0**。最大值体现宿主调度长尾，不能从 P95 推导最大延迟保证。

同时运行 HEAD/当前完整回归和类型检查时，同一未知健康候选测量曾出现 P95 **50.230ms**、最大 **1946.999ms**。这一失败结果保留在日志中。专用性能测试通过 `OCTO_ROUTING_BENCH=1` 单独运行，避免把重型检查争用误当成普通功能测试失败。

最终另以 **64 个绿色候选、每模型五个可比性能样本** 验证完整排序路径，预热及采样数量相同：P50 **0.575ms**、P95 **9.528ms**、最大 **974.548ms**，新增 HTTP 请求 **0**、状态 sequence 增量 **0**。P95 通过 10ms 门禁，但接近阈值；该主机存在明显调度长尾，不能据此承诺其他负载与设备的性能。原始结果在 `performance.log`。

没有完成真实获授权上游服务的至少 30 次可比任务评测、端到端耗时/质量 Benchmark、Renderer 帧率与 SSE 全链路性能测量，也没有进行完整产品界面人工点击验收。本次不宣称任务耗时降低 20%、恢复率达到 95%、切换开销 P95 达到 500ms 或真实服务发布验收通过。

## 日志与复现

原始结果位于 `artifacts/auto-model-routing-v5/`，包含功能、安全、前端、性能、类型检查、HEAD/当前回归及失败名称对比。测试数据为本地测试模型与固定短文本，未调用真实业务模型。

```bash
# packages/opencode
bunx --bun bun@1.3.13 test --timeout 30000 \
  test/session/model-routing.test.ts test/session/model-routing-integration.test.ts \
  test/model-status/manager.test.ts test/model-status/speed.test.ts test/model-status/tracker.test.ts
bunx --bun bun@1.3.13 test --timeout 30000 \
  test/model-status/manager.test.ts test/model-status/tracker.test.ts
OCTO_ROUTING_BENCH=1 bunx --bun bun@1.3.13 test --timeout 30000 \
  --test-name-pattern 'warm cached routing' test/session/model-routing-integration.test.ts
bun typecheck
```

发布前仍需解决或确认既有回归失败，完成真实模型质量与全链路性能验收，再按 V5.0 进行主动选择 Auto 的内部灰度。回滚可关闭 `modelRouting.enabled`，保留手动选模和历史消息。
