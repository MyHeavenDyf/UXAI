# 已知问题（known-issues）

## 本功能已知缺口

| ID | 问题 | 影响 | 现状 / 计划 |
|---|---|---|---|
| K-01 | ~~`agent/agent.ts` 旁路未采集~~ | — | **已修复**：`streamObject` / `generateObject` 已接入采集（`auxiliary` 种类，不计入用户可见占用，成功/失败仍写入健康维度） |
| K-02 | ~~探测使用 Provider 级 baseURL~~ | — | **已修复**：端点由 `Provider.probeEndpoint` 解析，按解析后的端点分组探测，健康按模型存储 |
| K-03 | HttpApi 后端把可选字段编码为 `null`（Hono 省略） | SDK 类型声明为可选，前端若直接使用需容忍 `null` | 前端当前不读取 `latencyMs` / `retryAfter`；建议后续在 `public.ts` 归一化 |
| K-04 | 未实现 L1/L2 探测（专用状态 API / 轻量健康接口） | 服务商繁忙/负载信息只能来自真实调用 | 有意为之：不使用未验证的 Provider API |
| K-05 | 白名单外 Provider（anthropic、bedrock、vertex、copilot、gitlab 等）不探测 | 这些 Provider 长期显示灰色 `unknown` | 有意为之；可通过真实调用结果（L4）转为可用/红 |
| K-06 | 前端 Tooltip 点击不触发（Kobalte 封装会压制点击） | 触屏设备只能通过 `title` / `aria-label` 获取状态 | 圆点已加 `title` + `aria-label` + `tabIndex`；如需触屏弹层需改用受控 `forceOpen` |
| K-07 | 前端「全局刷新」在弹窗（Dialog）形态位于搜索框右侧；Popover 子菜单形态位于工具条 | 两处入口位置不同 | 已实现两处；视觉统一待后续 |
| K-08 | 未做 Electron 壳层 E2E | 桌面端窗口切换/退出未自动化验证 | 记为人工验证项 |
| K-10 | 实例启动不发起探测（改为首次查询状态时启动） | 若无人查询状态则不会探测 | 前端挂载即拉取快照，用户侧无感知；如需「启动即探测」可在 bootstrap 调用 `syncWith`（曾导致测试 mock server 被抢占，见 D-15） |
| K-09 | Windows 未在本机验证 | 跨平台验收未闭环 | 依赖 CI Windows unit job；未推送故未实跑 |
| K-13 | `LOCAL_REQUEST_ACTIVE` / `LOCAL_REQUEST_QUEUED` 仍保留在枚举与 SDK 类型中，但引擎不再产出 | 消费方可能误以为仍会返回 | 有意保留以兼容旧版 sidecar 推送与 SDK 类型（D-23）；单测断言任何输入都不会产出 |
| K-14 | 不可探测 Provider 的首个请求进行中显示灰色（此前为黄色） | 用户可能误以为不可用 | 预期行为（D-19）：健康未知不因本地占用变黄；请求成功后转绿 |
| K-15 | 在途请求没有即时速度反馈 | 正在变慢的请求要等结束才变色 | 预期行为：样本只在请求结束时入窗，改动采样时机会破坏 attempt 隔离与失败样本口径 |
| K-16 | 过期判定按"距最后一次样本的间隔"，不按单个样本年龄逐条剔除 | 窗口内较早但未超期的样本仍参与占比 / 连续性判定 | 有意为之：逐条剔除会让稀疏使用（每次请求间隔 > `stale_ms`）永远拿不到结论；过期时整体重置窗口已覆盖误判风险 |
| K-17 | 请求条目（`tracker.ts`）的 `startedAt` / `updatedAt` 与 30min 兜底清扫仍使用墙上时钟 | 系统时间前跳可能提前清理在飞请求，后跳可能延迟泄漏清理 | 未纳入本次范围（仅速度样本与在途等待改为单调时钟）；后续可同样改用 `performance.now()` |
| K-18 | 「在途无响应」只看"已发出但未拿到首 token"，后端不知道工具执行 / 长生成 | 与对话内提示（60s 无任何增量，且排除工具执行）口径不同：首 token 已到但流中断时圆点不会变黄；工具执行期间后端可能误判 | 有意为之：后端没有工具执行信息，误报风险高于漏报；Tooltip 同时给出「在途请求已等待 Ns」便于判断 |

## 仓库既有失败（非本次引入，已用 stash 基线核对）

| 测试 | 失败数 | 说明 |
|---|---|---|
| `test/session/llm.test.ts` | 5 | 缺少 google/gemini 等 fixture（`ProviderModelNotFoundError`） |
| `test/session/processor-effect.test.ts` | 2 | 上下文估算相关断言 |
| `test/session/prompt.test.ts` | 2 | task tool metadata / unknown agent 提示 |
| `test/server/httpapi-bridge.test.ts` | 1 | session 路由参数 parity（**不含** `/model-status`） |

`prompt.test.ts` 与 `compaction.test.ts`、`httpapi-bridge.test.ts` **合并**执行时曾额外出现 4 个失败，单文件重跑未复现，判断为并发/时序敏感，未做进一步处理。

## 过程中发现并已修复的问题

| 问题 | 修复 |
|---|---|
| 脱敏正则顺序导致 Bearer token 残留 | 头部规则吞到行尾并先于 token 规则执行 |
| `classify` 未识别 `MessageAbortedError` | 增加名称判断 |
| processor 的 retry `set` 回调访问不到局部 requestID | 改用 create 作用域的 `activeModelRequestID` |
| Effect 内 `Instance.current`（ALS）不一定可用 | manager 所有公开函数接受显式 `InstanceContext` |
| 探测 generation 在结果时分配，导致晚返回的旧探测覆盖新调用结果 | generation 改为任务启动时捕获，并与调用结果共享同一计数器 |
| manager `get()` 对未注册模型返回 200 | 仅对已注册/在追踪的模型返回状态，其余 404 |
| Popover 子菜单没有搜索框因而没有刷新入口 | 子菜单新增状态工具条与刷新按钮 |
| bootstrap 启动探测抢占测试 mock server 响应队列（`llm.test.ts` 5→7 fail） | 启动只注册模型，探测改为首次查询状态时启动（D-15） |
| 探测端点解析与真实调用漂移 | 抽出共享 `resolveEndpoint()`，新增 `Provider.probeEndpoint`（D-14） |
| 重试导致 Provider 被误标红 | 按逻辑 requestID 去重失败观测（D-16） |
| 旧快照回滚状态 / sequence 与数据不一致 | 服务端原子快照 + 前端丢弃旧快照（D-17） |
| 断连后仍显示绿色 | 断连一律 unknown（D-18） |
| 关闭功能后 checker 仍在探测 | 探测前校验开关 + `onDisabled` 停止 checker |
| `refresh()` 因并发/在飞任务返回多条任务 | 按 Provider 复用任务；测试覆盖 |

## 综合评审轮（服务端 + 前端 + 外部评审意见）修复

| 问题 | 修复 |
|---|---|
| `/models` 未返回的模型也被标绿 | 探测解析响应体并带出 id 集合；按 `model.api.id` 逐模型判定，列表可解析但未命中 → `unknown`（不标红、不计失败） |
| 探测任务同步结束后仍写入 `tasks`，后续刷新永远“复用”已完成任务 | `refresh()` 先注册任务再执行 |
| 探测被取消时不发 `check.completed`，前端刷新按钮永久禁用 | 取消路径也发 `cancelled`；前端 checking 改为按 `taskId` 维护 |
| 缺 API Key 直接标红会误伤自定义 Header 鉴权 | `hasApiKey` 同时识别标准鉴权头（authorization / x-api-key / api-key） |
| `groupKey` 拼接明文 Header | 改为哈希指纹 |
| 未分类错误计入 provider 连续失败；403/404 无条件判模型级确定性红 | `unknown` 不再升级；403/404 需服务商明确证据，否则按 transient 升级 |
| 一次逻辑请求的首次观测胜出（500 之后的 401 被丢弃；取消消耗名额） | 按观测强度去重：definitive 可覆盖弱观测，`ignore` 不消耗名额 |
| 过期/延迟使用 `Date.now()` | 新鲜度与延迟改用单调时钟（`checkedAtMono` / `retryAfterMono` / `performance.now()`） |
| 读接口会发布事件并推进 sequence | `list` / `get` / `snapshot` 改为 `publish: false` |
| 快照事件只发 `config-changed` | 首次注册发 `init`，探测批次结束发 `check-batch-completed`（批次内不再逐模型发增量） |
| §9.4 日志打点 / §9.5 指标缺失，日志未脱敏 | 补齐 `model-status-check:*`、`model-request:*`、`model-status-change`、`model-status-expired`、`model-status-counter-anomaly` 与 `ModelStatus.metrics()`；日志错误统一脱敏 |
| `reason` 透传 provider 原始错误体 | `reason` 只用固定短文案；错误体仅保留在内部 `errorMessage` |
| 探测错误体先截断后脱敏 | 改为先脱敏（`Redact.text` 内部截断） |
| Hono 与 HttpApi 错误体不一致 | 两端统一为 SDK 声明的 `NotFoundError` / `BadRequestError` 形状，并补 parity 测试 |
| 功能关闭时仍渲染圆点（以空列表推断） | 快照响应新增显式 `enabled` 字段（SDK 已重新生成） |
| **前端整个 App 被 gate 在 `GET /model-status` 上，失败即永久白屏** | `gate: false`；首屏快照 `force` + 失败重试；基线建立前丢弃增量事件 |
| 断连后仍显示旧绿色 | GlobalSDK 暴露响应式 `connected`；断连立即置灰并清 checking，重连强制重建基线 |
| 增量更新合并导致已清除字段残留 | `applyUpdate` 改为 `reconcile` 整体替换 |
| 事件负载无校验，畸形事件会中断全局事件 flush | 形状校验 + handler 整体 try/catch |
| 手动刷新失败把整个客户端标记为断连 | 刷新失败不再改 `connected` |
| 圆点隐藏时模型名称对齐跳动 | 固定宽度槽位 |
| 手写 SVG 取代共享 `IconButton` | 回归 `IconButton` |

### 第二轮综合评审（GPT 评审 + 复核）修复

| 问题 | 修复 |
|---|---|
| `isModelListed` 尾段匹配会把 `vendor-a/model-x` 与 `vendor-b/model-x` 判为同一个模型（假绿） | 只有**恰好一侧**带 `vendor/` 前缀时才按尾段匹配；两侧都有前缀且不同 → 不匹配；有 `api.id` 时只用 `api.id` 判定 |
| 探测路径 403 无条件当作“不支持探测”，吞掉真实鉴权错误 | 403 有明确凭据证据才进分类器（→ `AUTH_FAILED`）；其余保持 unknown 且**不缓存** `unprobeable` |
| 取消 / 超时被当作“不支持探测”并永久停探 | `unsupported` 增加 `terminal` 标记，仅 404 / 405 缓存 |
| `/models` 响应体先整体读入内存再判 5MB | 改为流式读取、按实际字节累计，超限立即 `cancel` |
| 快照接口失败与 SSE 断连混为一谈，失败后不自愈 | 分离处理：接口失败按有上限的指数退避重试，断连暂停、重连立即重拉，成功 / 切目录 / 卸载清理定时器 |
| 分支落后 `dev` | 已合入 `origin/dev` @ `426aa2d14`（无冲突），并补齐 dev 新增 stub provider 的 `probeEndpoint` |

### 仍然开放

| ID | 问题 | 现状 |
|---|---|---|
| K-06 | 圆点 Tooltip 仍是原生 `title`，键盘聚焦 / 触屏不弹出 | 未改：圆点嵌在行级 Tooltip 内，改成嵌套 Kobalte Tooltip 需要真机验证视觉；行级 Tooltip 已含状态行 |
| K-11 | `reason` 不再透传 provider 错误体，API 消费方拿不到细节 | 有意为之（§4.2）；需要细节时读 `reasonCode` |
| K-12 | 400 的 HttpApi 响应体仍由 Effect 默认序列化，未与 Hono 完全一致 | SDK 声明以 `BadRequestError` 为准；Hono 已对齐该形状 |

## 未处理项（明确不修）

- `src/provider/provider.ts` 顶部的临时 `fetch-debug` logger（带「移除方法」注释）：按任务书要求不改动、不依赖。
- `packages/app/src/**` 上游遗留副本：前端改造只落在 octoapp。
