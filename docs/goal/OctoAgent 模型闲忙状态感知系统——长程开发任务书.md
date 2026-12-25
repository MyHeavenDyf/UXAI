# OctoAgent 模型闲忙状态感知系统——长程开发任务书（v2）

**项目名称：** OctoAgent Model Status Awareness  
**功能定位：** OctoAgent 原生模型状态感知能力  
**开发模式：** Goal 驱动的长程自主开发  
**部署方式：** 客户端本地实现（sidecar 进程内）  
**目标平台：** macOS / Windows  
**基线分支：** `dev`（修订时 HEAD = `origin/dev`，工作区仅有未跟踪的 `docs/goal/`、`packages/desktop/runtime/`）  
**最终交付：** 完整实现、自动化测试、功能验收、技术文档及可运行版本  
**原稿备份：** `docs/goal/_archive/OctoAgent 模型闲忙状态感知系统——长程开发任务书.v1.md`

---

# 零、v2 修订说明

v1 是一份结构完整的理想架构文档，但存在两类问题：**与仓库现状不符的假设**、**内部规则自相矛盾**。v2 按下表修订，未列出的章节基本沿用 v1。

| 编号 | v1 问题 | v2 修订 | 章节 |
|---|---|---|---|
| C-01 | 状态管理归属含糊（"Electron 主进程及本地 Node 服务"） | 明确落在 sidecar（`packages/opencode`），renderer 走既有 HTTP + SSE，**不新增 IPC 通道** | 三 |
| C-02 | 假设可复用"已有请求生命周期事件" | 仓库只有 session 粒度 `session.status` 与 `llm.ts` 的 `onDispatched`；模型粒度采集点需**新建** | 一、七 |
| C-03 | 假设存在 `providerInstanceId` | 仓库只有 `ProviderID` + `ModelID`；实例标识属**新增配置语义**，需给出派生与兼容方案 | 四 |
| C-04 | 对外字段名 `status` 与 `Provider.Model.status`（alpha/beta/deprecated/active）冲突 | 对外统一改用 `availability` | 四 |
| C-05 | 状态缓存 TTL = 检测间隔 = 60s，状态长期处于过期边缘 | 间隔 60s，TTL 150s；过期由定时器**主动推送**，不是读时惰性判断 | 三、五、九 |
| C-06 | 本机断网会导致"连续检测失败"从而全列表标红 | 区分本地网络不可达（灰）与 provider 故障（红）；本地网络错误不计入 provider 连续失败 | 五、六 |
| C-07 | 单次超时 / 单次 5xx 归入黄色，与"黄色=繁忙/使用中"语义冲突 | 黄色严格限定为"本地在用 / 明确限流 / 明确繁忙 / 性能降级"；单次超时与单次 5xx 走灰色，连续升级 | 二、五 |
| C-08 | 字符串优先级 `unavailable > busy > available > unknown` 与过期规则冲突 | 状态拆成**本地运行**与**服务健康**两个正交维度，再按合成表计算；优先级只在同维度内生效 | 四、五 |
| C-09 | 过期触发方式未定义（惰性判断会导致圆点不自动变灰） | Manager 持有 expiry 定时器，到期推送 `STATUS_STALE` 变化事件 | 五、九 |
| C-10 | `retryAfter` 与 TTL 关系未定义 | `retryAfter` 窗口优先于 TTL：窗口内抑制探测、不降级为灰色 | 五、六 |
| C-11 | 暗示可从健康探测拿到"服务商繁忙" | 明确：绝大多数 Provider 无专用状态 API，`PROVIDER_BUSY` / `PROVIDER_RATE_LIMITED` 主要来自**真实调用错误反馈**，不是探测 | 二、六 |
| C-12 | 未区分标题生成 / 压缩 / 子 Agent 等非主请求 | RequestTracker 增加 `kind`；非主请求是否计入占用需明确定义 | 七 |
| C-13 | 重试只提要求未给规则 | 计数按**逻辑请求**；重试等待期记为 queued；错误按最后一次尝试归类 | 七 |
| C-14 | 接口 B 用 `modelKey`、接口 C 用 `providerInstanceId + modelId`；`modelKey` 生成算法与 `sequence` 语义未定义 | 全部统一为 `modelKey`；给出稳定生成算法；`sequence` 定义为进程内全局单调；新增全量快照事件 | 四 |
| C-15 | UI 硬编码 hex 与"遵循现有主题"矛盾 | 复用现有设计 token 与 `ServerHealthIndicator` 范式 | 八 |
| C-16 | 手动刷新入口粒度未定义 | 明确两级：列表头部全局刷新 + Provider 分组刷新 | 二、八 |
| C-17 | 缺少开关与回滚手段 | 新增 feature flag，关闭后全链路零副作用 | 九、十三 |
| C-18 | 缺少风险登记 | 新增附录 B 风险登记表（初稿），P0 阶段更新 | 附录 B |
| C-19 | `errorMessage` 直接透传 provider 原始消息，可能含密钥 | 字段与日志均需脱敏 | 四、九 |
| C-20 | 只有日志，无指标 | 增加基础指标（探测成功率、状态分布、推送延迟、计数自检） | 九 |
| C-21 | 测试执行方式与故障注入手段未定义 | 明确从包目录用固定 bun 版本执行；允许本地 mock provider 端点做故障注入，禁止用假数据冒充功能 | 十 |
| C-22 | P0 "设计通过后进入下一阶段"与 13.1 自主执行矛盾 | P0 自评通过即进入 P1，决策写入 `DECISIONS.md`，不等待人工确认 | 十一、十三 |
| C-23 | 未提示 `provider.ts` 中存在临时 `fetch-debug` logger | 列入 P0 注意事项，避免误判为正式机制或被其干扰 | 七、附录 A |

---

# 一、项目背景与建设目标

## 1.1 项目背景

随着 OctoAgent 接入的模型和 Provider 不断增加，用户在模型选择过程中无法直观了解模型当前的使用状态和服务可用性。

目前用户主要依靠实际发送消息来判断模型能否正常使用，存在以下问题：

1. 无法知道某个模型是否正在被其他会话使用。
2. 无法知道模型服务是否正常。
3. 无法及时发现模型服务商繁忙、限流或服务异常。
4. 用户选择模型时缺乏有效的状态参考。
5. 模型异常后，需要用户通过反复发送消息才能发现问题。
6. 多会话并发使用模型时，缺乏统一的模型运行状态管理。

因此，需要在 OctoAgent 中建立统一的模型状态感知机制。

## 1.2 最终建设目标

建设一个独立的 Model Status Awareness 模块，实现：

- 自动采集 OctoAgent 内部模型请求状态。
- 统一管理所有会话中的模型运行状态。
- 主动检测模型 Provider 的服务健康状态。
- 识别模型繁忙、限流、鉴权失败、额度耗尽和服务异常。
- 根据多种数据来源计算模型综合状态。
- 在对话框模型选择列表中展示绿、黄、红状态圆点。
- 状态变化能够实时推送到所有对话窗口。
- 支持手动刷新、自动检测和状态过期处理。
- 为未来智能模型推荐和自动故障切换预留扩展能力。

## 1.3 核心设计原则

### 原则一：完全端侧实现

所有核心逻辑在 OctoAgent 本地运行。

采用：

- sidecar 本地服务（`packages/opencode`）内的状态管理器。
- 现有 Provider 和模型请求调用链路。
- 现有 HTTP + SSE 事件通道。
- Renderer 前端模型选择器（`packages/app`）。

不新增云端服务，不建设中心化状态数据库，**不新增 Electron IPC 通道**。

### 原则二：不侵入现有模型调用链路

优先复用已有请求入口和 Provider 抽象层，在统一入口处**新增**采集点。

> 修订说明（v2）：仓库当前只有 session 粒度的 `session.status` 事件与 `session/llm.ts` 的 `onDispatched` 回调，**不存在模型粒度的请求开始/结束/失败/取消事件**。因此本项目需要新建采集点，而不是"接入已有事件"。采集点必须集中在统一入口（`session/llm.ts`），不得散落到各业务模块。

不为了检测模型状态而额外发起模型推理请求。

### 原则三：状态来源必须可区分

必须区分：

1. OctoAgent 本地运行状态。
2. Provider 服务健康状态。
3. 基于历史调用表现推断的性能状态。

不能把本地没有请求误认为服务商全局空闲。

### 原则四：不影响用户正常使用

- 状态检测失败不能阻塞正常对话。
- 状态检测不能影响模型选择。
- 黄色状态不禁止用户使用模型。
- 红色状态原则上仍允许用户手动选择，但要明确提示风险。
- 状态检测不能产生不可控的 Token 消耗。
- 状态检测不能引起明显的 CPU、内存和网络开销。
- 整个模块必须可通过 feature flag 一键关闭，关闭后零副作用。

### 原则五：宁可不报，不可误报

- 本地网络故障不得归因为服务商故障。
- 单次异常不得直接标红。
- 推断结果不得表述为服务商真实状态。
- 无法确认时显示灰色（未知），而不是绿色。

---

# 二、产品功能定义

## 2.1 模型状态定义

采用四种内部状态，用户主要看到三种颜色，灰色作为未知状态的兜底。

| 状态 | 颜色 | 展示名称 | 含义 |
|---|---|---|---|
| available | 绿色 | 空闲 / 可用 | 最近健康检测正常，当前客户端无执行请求 |
| busy | 黄色 | 繁忙 / 使用中 | 当前客户端正在使用，或服务商明确反馈繁忙/限流/性能下降 |
| unavailable | 红色 | 不可用 | 存在明确的服务不可用或确定性调用异常 |
| unknown | 灰色 | 未知 / 检测中 | 未检测、检测超时、状态已过期、**本地网络不可达** |

特别说明：

- 绿色表示最近检测正常且本客户端没有执行任务，**不代表 Provider 全局没有其他用户在使用**。
- 黄色**仅**用于以下四类，且必须通过 `reasonCode` 区分：
  - 本地正在使用（`LOCAL_REQUEST_ACTIVE` / `LOCAL_REQUEST_QUEUED`）。
  - 服务商明确繁忙（`PROVIDER_BUSY`）。
  - 服务商临时限流（`PROVIDER_RATE_LIMITED`）。
  - 服务响应性能下降（`HIGH_LATENCY`）。
- **单次超时、单次 5xx 不进入黄色**，按 5.3 规则走灰色并按连续次数升级。
- 红色需要区分：
  - 鉴权失败（`AUTH_FAILED`，账号级）。
  - 账户额度耗尽（`QUOTA_EXHAUSTED`，账号级）。
  - 模型不存在（`MODEL_NOT_FOUND`，模型级）。
  - 模型无访问权限（`MODEL_ACCESS_DENIED`，模型级）。
  - 服务持续不可达（`PROVIDER_UNAVAILABLE`，provider 级）。

### 2.1.1 关于"服务商繁忙"的现实约束

绝大多数 Provider 不提供专用服务状态 API，且本项目禁止为探测发起推理请求。因此：

- `PROVIDER_BUSY`、`PROVIDER_RATE_LIMITED` **主要来自真实调用的错误反馈**（用户实际发消息时收到的 429 / overloaded 等），而不是健康探测。
- 健康探测（L1–L3）主要能回答"服务是否可达、鉴权是否有效、模型是否存在"，不能回答"服务商当前负载"。
- Tooltip 不得把本地推断表述为服务商真实负载。

## 2.2 模型选择器 UI

在现有对话框模型选择列表中增加状态圆点。

展示示例：

```text
选择模型

Ascend
  🟢 GLM-5.3
  🟡 DeepSeek-V4.1-Flash
  🔴 GLM-5.2

DeepSeek
  🟢 DeepSeek-V4
  🟡 DeepSeek-V4-Flash

OpenAI
  ⚪ GPT 系列
```

具体要求：

1. 保留现有 Provider 分组。
2. 保留现有模型名称、排序和选择交互。
3. 在模型名称左侧展示 8px 左右的状态圆点。
4. 不改变模型列表原有布局结构。
5. 状态变化时圆点自动更新。
6. 不需要用户重新打开模型选择器。
7. 不因为状态变化自动切换用户当前模型。
8. 不因黄色或红色状态强制禁用模型选择。

## 2.3 Tooltip 交互

鼠标悬停**或键盘聚焦**状态圆点时展示状态说明。

示例：

绿色：

```text
服务正常
最近检测成功
当前客户端没有正在执行的请求
```

黄色（本地在用）：

```text
正在使用
当前有 2 个会话正在使用该模型
```

黄色（服务商限流）：

```text
服务商繁忙
服务商返回临时限流
建议稍后重试
```

红色：

```text
模型不可用
API Key 鉴权失败
请检查模型配置
```

灰色：

```text
状态未知
正在检测模型状态
```

灰色（本地断网）：

```text
状态未知
无法连接网络，未能检测服务状态
```

Tooltip 中需要区分状态来源，不得将推断结果表述为服务商真实负载。当服务健康数据已过期但本地有活跃请求时，Tooltip 必须同时说明"正在使用"与"服务状态未确认"。

## 2.4 手动刷新

在模型列表增加状态刷新入口，**两级粒度**：

- 列表头部：全局刷新（全部已连接 Provider）。
- Provider 分组头部：仅刷新该 Provider 实例下的模型。

要求：

- 点击后立即触发需要刷新的 Provider 检测。
- 同一 Provider 正在检测时不重复发起请求（复用已有任务）。
- 展示检测中状态（圆点进入 checking 态，Tooltip 显示"检测中"）。
- 检测完成后更新所有相关模型状态。
- 检测失败不能影响模型选择。
- 手动刷新不受自动检测间隔限制，但受 `retryAfter` 与并发上限约束。

## 2.5 后续扩展预留

本阶段只实现状态感知，不实现自动模型切换。

需要预留（仅预留数据结构与接口形状，第一版不持久化）：

- 模型响应时间统计（`durationMs`）。
- 模型首 Token 延迟统计（`latencyMs`）。
- 模型调用成功率统计。
- 模型状态历史记录。
- 智能模型推荐。
- 故障模型备用模型推荐。

---

# 三、总体技术架构

## 3.1 部署归属（v2 明确）

| 部分 | 归属 | 说明 |
|---|---|---|
| ModelStatusManager / RequestTracker / HealthChecker / ProviderAdapter / StatusEngine | sidecar：`packages/opencode` | Provider 注册与 LLM 调用都在该进程内，状态必须与请求链路同进程 |
| ModelStatusStore | renderer：`packages/app` | 只做订阅与展示，不含状态计算 |
| Electron 主进程 | 不参与 | 仅需保证 sidecar 重启后状态重建；**不新增 IPC** |

## 3.2 架构设计

```mermaid
flowchart TB
    A[Renderer 对话框]
    B[模型选择器 dialog-select-model]
    C[ModelStatusStore]
    D[HTTP + SSE /event]
    E[sidecar: packages/opencode]
    F[ModelStatusManager]
    G[RequestTracker]
    H[HealthChecker]
    I[ProviderAdapter]
    J[StatusEngine]
    K[Provider API]
    L[模型请求调用链路 session/llm.ts]

    A --> B
    B --> C
    C <--> D
    D <--> F
    F --> G
    F --> H
    H --> I
    I --> K
    G <--> L
    G --> J
    H --> J
    J --> F
    F --> D
```

## 3.3 模块划分

### 模块一：ModelStatusManager

统一模型状态管理中心。

职责：

- 管理所有模型的状态。
- 维护模型状态缓存。
- 接收请求生命周期事件。
- 接收 Provider 健康检测结果。
- 调用状态计算引擎。
- 管理状态过期时间（**定时器主动推送过期**，见 5.5）。
- 对外提供状态查询接口。
- 向 Renderer 推送状态变化。

要求：

- 进程级单例（sidecar 内唯一）。
- 不允许每个会话各自维护一份模型状态。
- 不允许多个窗口重复创建独立检测器（renderer 永远不发起探测）。
- 必须正确处理服务重启和生命周期销毁（sidecar dispose 时清理定时器、监听器、追踪记录）。
- 必须受 feature flag 控制，关闭时不创建实例。

### 模块二：RequestTracker

模型请求生命周期采集模块。

负责采集：

- 请求开始。
- 请求进入排队。
- 请求发送。
- 首 Token 返回。
- 请求完成。
- 请求失败。
- 请求超时。
- 用户主动取消。
- Agent 任务中断。

维护：

- activeRequests。
- queuedRequests。
- 最近请求耗时。
- 最近请求错误类型。
- 最近请求成功时间。
- 请求 `kind` 分类（见 7.3）。

必须支持多个会话同时调用同一个模型。

请求标识至少包括：

- requestId。
- sessionId。
- providerId。
- providerInstanceId。
- modelId。
- kind。

同一请求的结束事件必须保证只处理一次，避免重复扣减请求计数。

### 模块三：HealthChecker

Provider 健康检测模块。

负责：

- 定时检测 Provider。
- 支持手动触发检测。
- 管理检测任务并发。
- 管理检测超时。
- 管理检测结果缓存。
- 支持取消过期检测任务。
- 处理网络恢复后的重新检测。
- 遵守 `retryAfter` 退避窗口。

默认参数（v2 修订）：

| 参数 | 默认值 | 说明 |
|---|---|---|
| 自动检测间隔 | 60 秒 | |
| 检测超时 | 5 秒 | |
| Provider 最大并发检测数 | 3 | |
| 状态缓存 TTL | **150 秒** | v1 为 60s，与检测间隔相同会导致状态长期处于过期边缘；TTL 必须 ≥ 2× 间隔 |
| 连续失败判定阈值 | 3 次 | 仅统计 provider 侧失败，不含本地网络错误 |
| 降级判定阈值 | 2 次 | 连续 2 次 provider 侧失败 → degraded（黄） |
| 恢复成功判定 | 1 次有效成功 | |
| 启动检测 | 延迟分批执行 | 每批最多 2 个 Provider 实例，批间隔 1 秒并加随机抖动 |
| 手动刷新最小间隔 | 5 秒 | 防止连点堆积 |

所有参数应支持统一配置（单一 config 模块），不要散落在多个文件中。

### 模块四：ProviderAdapter

服务商检测适配层。

统一不同 Provider 的检测方式。

优先支持：

- OpenAI 兼容接口。
- Ascend 等已有 Provider。
- DeepSeek 等已有 Provider。
- 自定义 Provider。

适配器需要区分：

1. 是否支持服务状态接口。
2. 是否支持模型列表接口。
3. 是否支持轻量健康检查。
4. 是否能够识别并发限流。
5. 是否能够识别额度不足。
6. 是否能够提供 Retry-After。

不能假设所有 OpenAI 兼容 Provider 都支持相同的状态接口。

如果服务商不提供专用状态 API：

- 可以通过已有的轻量认证或模型列表接口检测连通性。
- 不应将模型列表接口成功等同于模型推理一定可用。
- 不应通过频繁发送推理请求检测状态。

### 模块五：StatusEngine

模型状态计算引擎。

负责综合：

- 本地请求状态（实时，不受 TTL 影响）。
- Provider 健康检测结果（受 TTL 影响）。
- 最近调用错误。
- 服务响应时间。
- 状态数据新鲜度。

输出统一的 ModelStatus。

状态计算必须是独立、可测试的纯逻辑（输入快照 → 输出状态），不能散落在 UI 和 Provider Adapter 中。

### 模块六：ModelStatusStore

前端统一状态管理。

职责：

- 接收初始化状态快照。
- 接收后端状态变化事件。
- 维护所有模型的状态。
- 根据 modelKey 定位模型。
- 更新对应模型状态圆点。
- 管理检测中状态。
- 处理窗口重新打开后的状态同步。
- 丢弃过期/乱序事件（按 `sequence`）。

必须使用项目现有前端状态管理方案（SolidJS store + 现有 context 模式），不额外引入不必要的状态管理依赖。

---

# 四、数据结构与接口定义

## 4.1 模型唯一标识

不能只使用 modelId。因为同一个模型可能配置在不同 Provider、不同 BaseURL 或不同账号下。

```typescript
type ModelKey = string;

interface ModelIdentity {
  providerId: string;
  providerInstanceId: string;
  modelId: string;
  modelKey: ModelKey;
}
```

### 4.1.1 providerInstanceId（v2 新增说明）

仓库当前**不存在** provider 实例标识，Provider 身份只有 `ProviderID`（配置、鉴权、模型表均按它索引）。因此 `providerInstanceId` 属于**新增配置语义**，P0 必须在以下方案中做出选择并写入 `DECISIONS.md`：

- 方案 A（推荐，若配置结构允许低成本扩展）：在 provider 配置中新增可选字段 `instanceId`，缺省时回退为 `providerID`。
- 方案 B（无侵入）：派生 `providerID + ":" + shortHash(baseURL + 账号标识)`，要求 hash 输入稳定且不含密钥；账号标识需从现有 auth 存储中取非敏感稳定片段。
- 方案 C（最小实现）：第一版直接令 `providerInstanceId = providerID`。若同一 `providerID` 存在多份配置（如多 BaseURL / 多账号），P0 必须确认现状是否可能；若可能，则不能选 C。

约束：

- 不得把 API Key、Secret 等敏感信息放入 `providerInstanceId`、`modelKey` 或日志。
- 一旦生成必须稳定：用户改模型显示名、改 API Key 不应改变 `providerInstanceId`；改 BaseURL 是否改变由 P0 明确并记录。

### 4.1.2 modelKey 生成算法

```text
modelKey = <providerInstanceId> + "::" + <encodedModelId>
```

- `providerInstanceId` 约束为 `[A-Za-z0-9._-]+`（不满足时在生成时规范化并记录）。
- `encodedModelId` 为 modelId 经 RFC 3986 百分号编码（至少编码 `/`、`:`、空格、`%`）后的结果。
- 分隔符 `::` 不会出现在编码后的 modelId 中，保证可逆解析。
- `modelKey` 用作 URL path 段时，调用方必须再做一次 `encodeURIComponent`。
- 生成算法必须是单一纯函数并有单元测试（往返解析、含 `/` 的 modelId、含空格、大小写差异）。

## 4.2 模型状态数据结构

> 命名修订（v2）：对外字段统一使用 `availability`，避免与既有 `Provider.Model.status`（`alpha | beta | deprecated | active`）冲突。

```typescript
type ModelAvailability =
  | 'available'
  | 'busy'
  | 'unavailable'
  | 'unknown';

type StatusSource =
  | 'provider_api'   // 来自探测接口
  | 'runtime'        // 来自本地请求生命周期
  | 'inference'      // 来自历史调用表现推断
  | 'mixed';

interface ModelStatus {
  modelKey: string;

  providerId: string;
  providerInstanceId: string;
  modelId: string;

  availability: ModelAvailability;

  activeRequests: number;
  queuedRequests: number;

  checkedAt: number;
  updatedAt: number;

  latencyMs?: number;

  reasonCode?: ModelStatusReason;
  reason?: string;

  retryAfter?: number;

  source: StatusSource;

  healthConfidence?: 'high' | 'medium' | 'low';
}
```

约束：

- 时间戳使用 Unix 毫秒。
- 不包含 API Key。
- 不包含 Authorization Header。
- 不保存完整请求内容。
- 不保存用户 Prompt。
- `reasonCode` 使用标准枚举。
- `reason` 为面向用户的短文案，必须脱敏（见 4.5.1），不得透传 provider 原始错误全文。

### 4.2.1 内部二维状态（v2 新增）

对外只暴露合成后的 `ModelStatus`，内部按两个正交维度维护，避免优先级与过期规则冲突：

```typescript
// 维度一：本地运行状态。实时计算，不受 TTL 影响。
interface LocalRuntimeState {
  activeRequests: number;
  queuedRequests: number;
  lastActivityAt: number;
  lastErrorCode?: ModelStatusReason;
  lastErrorAt?: number;
  updatedAt: number;
}

// 维度二：服务健康状态。受 TTL 与 retryAfter 影响。
interface ProviderHealthState {
  providerInstanceId: string;
  status: 'healthy' | 'degraded' | 'unavailable' | 'unknown';
  checkedAt: number;
  latencyMs?: number;
  consecutiveFailures: number;
  errorCode?: string;
  retryAfter?: number;
}

// 维度三：模型级确定性标记（跨维度，只由真实调用或探测的确定性错误写入）
interface ModelDefinitiveFlag {
  modelKey: string;
  reasonCode: 'MODEL_NOT_FOUND' | 'MODEL_ACCESS_DENIED';
  at: number;
}
```

账号级确定性错误（`AUTH_FAILED`、`QUOTA_EXHAUSTED`）记录在 `ProviderHealthState` 上，影响该实例下所有模型。

## 4.3 Provider 健康状态

```typescript
interface ProviderHealth {
  providerId: string;
  providerInstanceId: string;

  status:
    | 'healthy'
    | 'degraded'
    | 'unavailable'
    | 'unknown';

  checkedAt: number;

  latencyMs?: number;

  consecutiveFailures: number;

  errorCode?: string;
  errorMessage?: string;   // 必须脱敏，见 4.5.1

  retryAfter?: number;

  capabilities: {
    providerStatusApi: boolean;
    modelListApi: boolean;
    lightweightHealthCheck: boolean;
  };
}
```

## 4.4 状态原因枚举

```typescript
type ModelStatusReason =
  | 'IDLE'
  | 'LOCAL_REQUEST_ACTIVE'
  | 'LOCAL_REQUEST_QUEUED'
  | 'PROVIDER_BUSY'
  | 'PROVIDER_RATE_LIMITED'
  | 'HIGH_LATENCY'
  | 'AUTH_FAILED'
  | 'QUOTA_EXHAUSTED'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_ACCESS_DENIED'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_ERROR'            // 本地网络不可达，不计入 provider 连续失败
  | 'REQUEST_TIMEOUT'
  | 'PROVIDER_ERROR_TRANSIENT' // v2 新增：单次/两次 provider 侧 5xx
  | 'CHECKING'
  | 'STATUS_STALE'
  | 'STATUS_UNKNOWN';
```

错误原因必须经过统一分类，不能直接依赖 HTTP 状态码。分类表由 P3 产出并有单元测试覆盖（见 10.1）。

## 4.5 脱敏规则（v2 新增）

### 4.5.1 错误信息脱敏

`errorMessage` 与 `reason` 在写入状态与日志前必须经过统一脱敏函数，至少处理：

- `Authorization`、`x-api-key`、`api-key`、`Cookie` 等头部的值。
- URL 中的 `key=`、`token=`、`access_token=` 查询参数。
- 形如 `sk-...`、`Bearer ...` 的令牌片段。
- 用户 Prompt 与完整请求体（永不进入状态与日志）。

脱敏函数必须是单一纯函数并有单元测试；状态接口返回的字段必须是脱敏后的结果。

## 4.6 对外接口

接入 OctoAgent 现有本地服务路由，不新增独立 HTTP Server，不新增 IPC。具体路径需在 P0 与现有路由规范统一（现有 Provider 出口参考 `server/routes/instance/provider.ts`、`routes/instance/config.ts`）。

### 接口 A：获取所有模型状态

```http
GET /model-status
```

返回：

```json
{
  "success": true,
  "data": {
    "sequence": 1024,
    "updatedAt": 1797400000000,
    "models": [
      {
        "modelKey": "ascend-default::glm-5.3",
        "providerId": "ascend",
        "providerInstanceId": "ascend-default",
        "modelId": "glm-5.3",
        "availability": "available",
        "activeRequests": 0,
        "queuedRequests": 0,
        "checkedAt": 1797400000000,
        "updatedAt": 1797400000000,
        "source": "mixed",
        "reasonCode": "IDLE"
      }
    ]
  }
}
```

要求：

- 一次返回所有已配置模型的状态。
- 不为每个模型单独请求一次接口。
- 未检测的模型返回 `unknown`。
- 不返回任何密钥信息。
- 返回当前 `sequence`，供前端丢弃比它更旧的增量事件。

### 接口 B：获取指定模型状态

```http
GET /model-status/:modelKey
```

`modelKey` 需由调用方 `encodeURIComponent`。返回指定模型的状态信息；不存在时返回明确的 not-found 错误码。

### 接口 C：手动刷新状态

```http
POST /model-status/refresh
```

请求（v2 统一使用 modelKey / providerInstanceId，不再混用 modelId）：

```json
{
  "modelKeys": ["ascend-default::glm-5.3"],
  "providerInstanceIds": ["ascend-default"],
  "all": false
}
```

语义：

- 三者均为空且 `all` 为 false → 返回参数错误。
- `all: true` → 刷新全部已连接 Provider 实例。
- 同一 Provider 正在检测时复用已有任务，不得重复创建检测请求。
- 响应返回本次触发的任务列表与是否复用：`{ tasks: [{ providerInstanceId, reused: boolean, taskId }] }`。

### 接口 D：状态变化事件（增量）

```text
model-status:changed
```

```typescript
interface ModelStatusChangedEvent {
  type: 'model-status:changed';
  modelKey: string;
  status: ModelStatus;
  sequence: number;
}
```

### 接口 E：状态快照事件（v2 新增）

```text
model-status:snapshot
```

冷启动、Provider 配置变更、检测批次完成后推送全量快照，避免 N 个模型推 N 条增量。

```typescript
interface ModelStatusSnapshotEvent {
  type: 'model-status:snapshot';
  models: ModelStatus[];
  sequence: number;
  reason: 'init' | 'config-changed' | 'check-batch-completed' | 'reconnect';
}
```

### 接口 F：状态检测事件

```text
model-status:check-started
model-status:check-completed
```

用于通知前端刷新状态和结束加载动画。`check-completed` 携带 `providerInstanceId`、`taskId`、`result: 'success' | 'failed' | 'reused' | 'cancelled'`。

### 4.6.1 sequence 语义（v2 新增）

- `sequence` 为 Manager 进程内**全局单调递增**计数器，每产生一个状态相关事件（增量或快照）自增 1。
- 前端规则：先应用快照，再只应用 `sequence` 大于已应用最大值的增量；更小或相等的增量直接丢弃（视为乱序/重复）。
- 重连后：先 `GET /model-status` 拉快照，再按上述规则应用后续事件。
- P0 必须确认现有 SSE 的 `Last-Event-ID` 回放机制（`server/event-replay.ts`）对新增事件的兼容性：若回放窗口内事件可重放，则快照 + sequence 规则仍成立；若不重放，则前端必须以快照为准并忽略回放中的旧事件。

---

# 五、模型状态机设计

## 5.1 二维状态与合成（v2 重写）

状态由两个正交维度合成，优先级只在同维度内生效：

- 本地运行维度：`active`（activeRequests > 0）/ `queued`（仅排队或重试等待）/ `idle`。
- 服务健康维度：`healthy` / `degraded` / `unavailable` / `unknown`。

合成表：

| 服务健康 \ 本地运行 | idle | queued | active |
|---|---|---|---|
| healthy | available | busy | busy |
| degraded | busy | busy | busy |
| unknown | unknown | busy※ | busy※ |
| unavailable | unavailable | unavailable | unavailable |

※ 服务健康未知但本地正在使用：显示黄色（本地在用是确定事实），`reasonCode = LOCAL_REQUEST_ACTIVE`，Tooltip 必须同时注明"服务状态未确认"。若存在模型级确定性标记（`MODEL_NOT_FOUND` / `MODEL_ACCESS_DENIED`），则直接 `unavailable`。

`reasonCode` 选择规则（同级冲突时按此顺序取第一个命中）：

1. 模型级确定性标记。
2. 账号级确定性错误（`AUTH_FAILED` / `QUOTA_EXHAUSTED`）。
3. provider 连续失败达阈值（`PROVIDER_UNAVAILABLE`）。
4. 本地运行（`LOCAL_REQUEST_ACTIVE` 优先于 `LOCAL_REQUEST_QUEUED`）。
5. provider 降级（`PROVIDER_RATE_LIMITED` > `PROVIDER_BUSY` > `HIGH_LATENCY` > `PROVIDER_ERROR_TRANSIENT`）。
6. `NETWORK_ERROR` / `REQUEST_TIMEOUT` / `STATUS_STALE` / `CHECKING` / `STATUS_UNKNOWN`。
7. `IDLE`。

## 5.2 状态转换

```mermaid
stateDiagram-v2
    [*] --> unknown

    unknown --> available: 检测成功且无活动请求
    unknown --> busy: 本地请求开始
    unknown --> unavailable: 明确不可用

    available --> busy: 本地请求开始或服务商明确繁忙/限流/降级
    available --> unavailable: 确定性异常
    available --> unknown: 健康数据过期或本地网络不可达

    busy --> available: 请求结束且健康状态正常
    busy --> unavailable: 确定性异常
    busy --> unknown: 请求结束且健康数据过期/无法确认

    unavailable --> available: 有效成功检测恢复且无活动请求
    unavailable --> busy: 恢复成功但仍有活动请求
    unavailable --> unknown: 异常信息过期且无法确认
```

## 5.3 异常分类与升级规则

| 异常情况 | 处理 |
|---|---|
| 本地网络不可达（DNS 失败 / 连接拒绝 / 无网络 / 代理失败 / 系统离线） | 灰色 `NETWORK_ERROR`；**不计入 provider 连续失败**；网络恢复后立即重测 |
| 单次探测超时（连接已建立但无响应） | 灰色 `REQUEST_TIMEOUT`，consecutiveFailures = 1 |
| 连续 2 次 provider 侧失败（超时或 5xx） | 黄色 `PROVIDER_ERROR_TRANSIENT`（degraded） |
| 连续 3 次 provider 侧失败 | 红色 `PROVIDER_UNAVAILABLE` |
| 401 / 明确鉴权失败 | 立即红色 `AUTH_FAILED`（账号级，影响该实例全部模型） |
| 403 且判定为无模型权限 | 立即红色 `MODEL_ACCESS_DENIED`（模型级） |
| 404 且判定为模型不存在 | 立即红色 `MODEL_NOT_FOUND`（模型级） |
| 明确额度耗尽 | 立即红色 `QUOTA_EXHAUSTED`（账号级） |
| 临时并发 429 | 黄色 `PROVIDER_RATE_LIMITED`，遵守 `retryAfter` |
| 性能监测达到降级阈值 | 黄色 `HIGH_LATENCY` |
| 用户主动取消 | 不计为服务异常，不影响健康维度 |
| 网络恢复且检测成功 | 恢复绿色或黄色 |

429 必须根据 Provider 错误码、响应内容和 Retry-After 区分并发限制与账户额度不足；无法区分时按**临时限流**处理（黄色），不得标红。

真实调用错误与探测错误**共享** provider 级 `consecutiveFailures` 计数，但本地网络错误与用户取消不计入。

## 5.4 状态恢复规则

必须避免状态闪烁。

- 单次临时网络超时不直接标红，也不直接标黄。
- 临时 429 不直接标红。
- 用户取消请求不计入异常。
- 请求完成后立即重新计算本地使用状态（本地维度实时，不等待下一次探测）。
- 红色异常恢复需要一次**有效成功**探测；`AUTH_FAILED` 需鉴权重新生效，`QUOTA_EXHAUSTED` 需探测成功或额度相关错误消失。
- 旧检测结果不能覆盖新检测结果。
- 状态变化相同时不重复推送事件（比较合成后的 `ModelStatus` 关键字段：availability、reasonCode、activeRequests、queuedRequests、retryAfter）。
- `retryAfter` 窗口内：抑制自动探测，不因 TTL 到期降级为灰色；窗口结束后立即允许探测。

## 5.5 状态过期（v2 明确）

- 过期只作用于**服务健康维度**；本地运行维度永不过期。
- 过期由 Manager 内的 expiry 定时器主动触发：每次写入健康结果时登记到期时间，到期未刷新则将该实例健康维度置为 `unknown`（`reasonCode = STATUS_STALE`），并推送变化事件。
- 不允许"读时惰性判断"作为唯一机制（会导致前端圆点不自动变灰）。
- 过期判断使用单调时钟（monotonic），避免系统时间跳变导致误判。
- 过期与 `retryAfter` 冲突时，`retryAfter` 优先。

## 5.6 防止检测结果竞争

必须处理以下场景：

1. 请求正在执行时，健康检测成功。
2. 请求失败时，另一个检测任务返回成功。
3. 旧检测任务晚于新检测任务返回。
4. 用户连续点击刷新。
5. 多个会话同时发起相同模型请求。

要求：

- 使用 requestId 追踪请求。
- 使用检测任务 ID + generation 标识检测批次。
- 检测结果按 generation / `checkedAt` 新旧顺序更新，旧结果直接丢弃。
- 不允许旧任务覆盖新状态。
- 请求结束事件必须幂等。
- 所有计数器不能出现负数（写入前 clamp 并在越界时打点告警）。

---

# 六、Provider 健康检测方案

## 6.1 检测策略

按能力分级：

| 等级 | 检测方式 | 可获得信息 | 现实性 |
|---|---|---|---|
| L1 | Provider 专用状态 API | 服务状态、可能的负载信息 | 极少数 Provider 支持；不得为用而虚构能力 |
| L2 | Provider 轻量健康接口 | 服务连通性 | 部分支持 |
| L3 | 模型列表或认证接口 | API 可访问性、鉴权有效性、模型是否存在 | 普遍可用，0 Token |
| L4 | 历史实际调用统计 | 性能和稳定性推断 | 始终可用，但为推断 |

注意：

- L3 检测成功不代表模型推理一定成功。
- L4 是推断结果，不能冒充 Provider 返回的真实状态（`source = 'inference'`，Tooltip 必须说明是推断）。
- 服务商繁忙/限流信息**不来自探测**，来自真实调用错误反馈（见 2.1.1）。

## 6.2 检测执行流程

```mermaid
flowchart TD
    A[触发状态检测] --> B{Provider 是否支持专用状态 API}
    B -->|是| C[调用专用状态 API]
    B -->|否| D{是否支持轻量健康接口}
    D -->|是| E[调用轻量健康接口]
    D -->|否| F{是否支持模型列表/认证接口}
    F -->|是| G[调用模型列表或认证接口]
    F -->|否| H[使用历史请求表现]
    C --> I[统一结果分类]
    E --> I
    G --> I
    H --> I
    I --> J[更新 Provider 健康状态]
    J --> K[更新关联模型状态]
    K --> L[推送状态变化事件]
```

## 6.3 探测频率控制

默认策略：

- 60 秒一次健康检测。
- 首次打开模型选择器时，优先检查过期数据（只触发已过期的实例，不做全量重测）。
- 手动刷新时立即检测（受 5 秒最小间隔与 `retryAfter` 约束）。
- 网络恢复时触发重新检测。
- 已有检测任务时不重复发起。
- 不在每个模型选择器实例中独立执行检测（renderer 不发起探测）。

支持 Provider 级批量检测。

例如同一个 Provider 有 20 个模型，如果其健康检测接口是 Provider 级别，只需要一次请求，不应产生 20 次重复检测。

## 6.4 不允许的检测方式

禁止：

- 每隔几秒发送一次模型推理请求。
- 为检测模型状态自动消耗用户 Token。
- 每个模型独立进行高频健康检测。
- 在 Renderer 中直接使用 API Key 请求服务商。
- 将用户完整 Prompt 作为检测请求。
- 因状态检测失败阻塞正常模型调用。
- 为探测而调用未经验证的 Provider API。

---

# 七、模型请求生命周期集成

这是本项目最重要的研发工作之一。

## 7.1 接入现有调用链路

开发前必须完整梳理（已核验的现状见附录 A，P0 需复核）：

- 模型 Provider 注册位置。
- 模型请求统一入口。
- 流式请求入口。
- 非流式请求入口。
- 请求重试逻辑。
- 请求取消逻辑。
- 请求超时处理。
- Agent 工具调用及模型二次请求。
- 标题生成、压缩、小模型等非主请求。
- 会话并发处理。
- 多 Provider 模型配置。

优先在统一请求生命周期增加采集点。

不要在每一个模型调用业务模块中重复增加状态代码。

> 注意（v2）：`provider/provider.ts` 顶部存在一段带"移除方法"注释的临时 `fetch-debug` logger，会包裹所有 LLM fetch。P0 必须确认其性质，不得误判为正式机制，也不得依赖它实现状态采集。

## 7.2 生命周期事件

```typescript
type ModelRequestKind =
  | 'primary'      // 用户主会话请求
  | 'subagent'     // 子 Agent / 工具二次请求
  | 'title'        // 标题生成
  | 'compaction'   // 上下文压缩
  | 'small';       // 其他小模型辅助请求

type ModelRequestEvent =
  | {
      type: 'request:start';
      requestId: string;
      sessionId: string;
      modelKey: string;
      kind: ModelRequestKind;
    }
  | {
      type: 'request:queued';
      requestId: string;
      modelKey: string;
      attempt: number;   // 第几次尝试（含重试）
    }
  | {
      type: 'request:sent';
      requestId: string;
      modelKey: string;
      attempt: number;
    }
  | {
      type: 'request:first-token';
      requestId: string;
      modelKey: string;
      latencyMs: number;
    }
  | {
      type: 'request:success';
      requestId: string;
      modelKey: string;
      durationMs: number;
    }
  | {
      type: 'request:failed';
      requestId: string;
      modelKey: string;
      errorCode: string;
      attempt: number;
      definitive: boolean; // 是否为确定性错误（鉴权/额度/模型不存在）
    }
  | {
      type: 'request:cancelled';
      requestId: string;
      modelKey: string;
    };
```

## 7.3 关键要求

1. 流式请求不能等到完整响应后才标记开始。
2. 首 Token 返回应独立打点。
3. 请求成功、失败、取消必须统一收敛。
4. 重试请求需要区分逻辑请求和底层尝试（见 7.4）。
5. 不能因 Agent 工具调用造成重复统计。
6. 请求生命周期结束后必须释放追踪资源。
7. 不能影响原有流式输出和响应时间。

建议使用 try/finally 或项目现有等价机制（如 Effect 的 `acquireRelease` / `Stream.scoped`）保证结束事件执行。

### 7.3.1 请求种类与占用口径（v2 新增）

- `activeRequests` / `queuedRequests` **默认只统计 `kind = 'primary'` 与 `kind = 'subagent'`**（用户可感知的占用）。
- `title` / `compaction` / `small` 请求单独计数，**不计入**对外 `activeRequests`，避免用户看到"我没发消息却显示使用中"。
- 若 `title` / `small` 使用的 modelKey 与用户当前主模型相同，该模型仍显示为可用/在用（不被辅助请求染黄）。
- P0 必须确认现有标题任务、压缩、小模型的调用路径是否都经过统一入口；若存在旁路，需在 `integration-points.md` 中记录并决定是否补采集点。

## 7.4 重试计数规则（v2 新增）

仓库存在两层重试：AI SDK 层 `maxRetries` 与业务层 `SessionRetry`（识别 429/5xx/overloaded，含 `retry-after(-ms)` 解析与指数退避）。规则：

- 一个**逻辑请求**对应一个 `requestId`，整个重试链共用该 ID；底层每次尝试用 `attempt` 递增区分。
- 计数按逻辑请求：`request:start` 只计一次，`request:success/failed/cancelled` 只计一次。
- 状态流转：`start` → active；重试等待期发 `request:queued`（active - 1、queued + 1，或以"attempt 进行中"为准，二选一并写入 `DECISIONS.md`）；再次发出时 `request:sent` 回到 active。
- 错误归类按**最后一次尝试**的结果；被重试掩盖的中间错误不写入健康维度。
- 重试期间 Tooltip 显示"重试中（第 N 次）"。
- 逻辑请求结束（成功/失败/取消/中断）后必须清理追踪记录，计数器不得为负。

---

# 八、前端 UI 实施要求

## 8.1 模型列表

在现有模型列表项中增加状态指示器。

- 8px 圆点。
- 颜色必须使用项目现有设计 token（参考现有 `ServerHealthIndicator` 的 `bg-icon-success-base` / `bg-icon-critical-base` / `bg-border-weak-base` 三态范式），**不得硬编码 hex**；v1 中的 `#16A34A / #EAB308 / #DC2626 / #9CA3AF` 仅作为设计意图参考。
- 黄色需确认现有 token 体系是否有对应语义色；若无，P0 记录并新增 token，不在组件内写死颜色。
- 状态圆点不能改变模型名称原有对齐方式。

## 8.2 主题适配

必须支持：

- Light Mode。
- Dark Mode。
- 不同屏幕尺寸。
- 不同模型名称长度。
- 不同 Provider 分组数量。

## 8.3 状态更新

必须支持：

- 首次打开列表时获取状态（快照）。
- 状态变化时实时更新（增量事件）。
- 多窗口同步。
- 窗口重新打开后恢复当前状态。
- 断开连接后显示未知状态。
- 事件重连后重新拉取完整状态快照，并按 `sequence` 丢弃旧事件。

## 8.4 手动刷新入口（v2 新增）

- 列表头部：全局刷新按钮（带检测中态与禁用态）。
- Provider 分组头部：该 Provider 刷新按钮。
- 刷新按钮在检测中显示 loading，不阻塞模型选择。
- 连点保护：最小间隔 5 秒，且后端复用已有任务。

## 8.5 无障碍要求

不能只通过颜色表达状态。

同时提供：

- Tooltip 文本（悬停**与键盘聚焦**均可触发）。
- 可访问性标签（`aria-label`，含状态与原因）。
- 状态描述（屏幕阅读器可读的完整句子）。
- 明确异常原因。
- 触屏设备可通过点击圆点查看状态（Tooltip 不能仅依赖 hover）。

---

# 九、配置、缓存与资源管理

## 9.1 Feature flag（v2 新增）

- 新增统一开关（如 `modelStatus.enabled`），默认开启（P0 决定默认值与灰度方式）。
- 关闭时：不创建 ModelStatusManager、不注册事件、不启动探测、请求链路采集点为 no-op、UI 不渲染圆点。
- 开关读取失败或模块初始化异常时，必须降级为"关闭"，绝不影响模型调用。
- 开关切换不需要重启客户端（P0 评估可行性；不支持热切换时需在文档中说明）。

## 9.2 数据存储

第一版采用内存状态管理。

不需要新建 SQLite 数据表或远程数据库。

客户端重启后：

- 不恢复旧的绿色状态作为实时状态。
- 重新进入 unknown。
- 后台重新执行健康检测。

如果后续需要保存历史性能数据，再独立设计持久化方案。

## 9.3 资源管理

必须避免：

- 定时器重复创建。
- 窗口销毁后事件仍持续推送。
- 请求结束后追踪记录未释放。
- 检测请求堆积。
- 多次刷新产生并发检测。
- 状态事件无限积累。

支持服务关闭、客户端退出时清理所有定时器和监听器（对齐现有 sidecar 优雅退出与实例 dispose 流程）。

## 9.4 日志

增加统一日志前缀：

```text
service=model-status
```

建议打点：

```text
model-status-check:start
model-status-check:success
model-status-check:failed
model-status-change
model-request:start
model-request:success
model-request:failed
model-request:cancelled
model-status-expired
model-status-counter-anomaly   # v2 新增：计数越界/负数自检
```

日志至少包含：

- providerId。
- modelId。
- requestId（请求相关）。
- availability。
- reasonCode。
- latencyMs。
- checkedAt。
- activeRequests。
- queuedRequests。

禁止记录 API Key、Token、Authorization Header 和完整用户请求内容；错误信息必须经 4.5.1 脱敏。

## 9.5 指标（v2 新增）

至少暴露以下可观测数据（内存计数 + 日志打点，不引入新依赖）：

- 探测成功率、失败率、平均耗时（按 Provider 实例）。
- 状态分布（available / busy / unavailable / unknown 的模型数量）。
- 状态事件推送延迟（P95）。
- 追踪记录数量与计数自检异常次数（用于发现泄漏与负数）。

---

# 十、测试方案

测试是最终交付的一部分，不允许只完成代码后宣称任务完成。

## 10.0 测试执行约定（v2 新增）

- 必须从包目录执行，使用仓库固定 bun 版本：`bunx --bun bun@1.3.13 test ...`（根目录禁止执行测试）。
- `packages/opencode`：服务端单测与集成测试主战场。
- `packages/app`：`bun test --preload ./happydom.ts ./src`；UI 端到端用现有 Playwright 配置。
- `packages/desktop`：无 test 脚本，但 `src/main` 下有既有 `*.test.ts`，需在包目录手动执行。
- 类型检查使用各包内 `bun typecheck`，不得直接调用 `tsc`。
- 故障注入：允许使用**本地 mock provider 端点 / 本地代理**模拟 401/403/404/429/5xx/超时/断网；禁止用假数据冒充正式功能（与 12.4 一致）。
- 不得为通过测试而删除或跳过既有测试。

## 10.1 单元测试

### ModelStatusManager

- 初始化状态正确。
- 同一模型状态更新正确。
- 不同 Provider 的相同 modelId 不冲突。
- 状态缓存正确。
- 状态过期正确（定时器触发，断言事件推送）。
- 重复事件不会重复计数。
- 请求结束后计数正确。
- 多个会话并发计数正确。
- feature flag 关闭时不创建实例、采集点为 no-op。

### RequestTracker

- 请求开始后 activeRequests + 1。
- 请求结束后 activeRequests - 1。
- 请求失败后正确释放。
- 用户取消后正确释放。
- 重复结束事件不会导致负数。
- 多模型并发互不影响。
- 重试过程不会产生重复逻辑请求。
- `kind` 分类正确；`title` / `compaction` / `small` 不计入对外 activeRequests。
- 重试等待期 queued 计数正确。

### StatusEngine

覆盖：

- 二维合成表全部 12 种组合。
- unknown → available / busy / unavailable。
- available → busy / unavailable / unknown。
- busy → available / unavailable / unknown。
- unavailable → available / busy / unknown。
- 红色异常恢复。
- 状态过期（含 retryAfter 优先于 TTL）。
- 旧检测结果不覆盖新结果。
- Provider 限流和额度耗尽区分。
- 本地网络错误不计入连续失败、不标红。
- reasonCode 选择顺序。

### ProviderAdapter

覆盖：

- 正常响应。
- 网络超时。
- 401。
- 403。
- 404。
- 429（并发限流 vs 额度耗尽）。
- 5xx。
- 响应格式错误。
- Provider 不支持检测接口。
- Retry-After 解析（秒与 HTTP 日期两种格式）。
- 自定义 Provider 兼容。
- 错误信息脱敏。

### modelKey / 脱敏

- modelKey 往返解析、含 `/` 与空格的 modelId、URL 编码。
- providerInstanceId 规范化。
- 脱敏函数覆盖头部、查询参数、令牌片段。

## 10.2 集成测试

| 编号 | 测试场景 | 预期结果 |
|---|---|---|
| INT-001 | 单会话使用模型 | 模型显示黄色 |
| INT-002 | 请求正常结束 | 恢复绿色 |
| INT-003 | 两个会话同时使用同一模型 | activeRequests=2 |
| INT-004 | 一个会话结束，另一个仍执行 | 保持黄色 |
| INT-005 | 所有会话结束 | 恢复绿色 |
| INT-006 | 模型鉴权失败 | 显示红色 |
| INT-007 | Provider 临时限流 | 显示黄色 |
| INT-008 | 账户额度耗尽 | 显示红色 |
| INT-009 | 网络断开 | 不再错误显示绿色，显示灰色 NETWORK_ERROR |
| INT-010 | 网络恢复 | 自动重新检测 |
| INT-011 | 状态超过 TTL | 显示灰色（由定时器推送） |
| INT-012 | 手动刷新 | 触发检测并更新 |
| INT-013 | 多窗口同时打开 | 状态保持一致 |
| INT-014 | 检测接口不支持 | 不影响正常使用 |
| INT-015 | 服务重启 | 状态重新初始化 |
| INT-016 | 用户取消请求 | 不误报模型异常 |
| INT-017 | 模型请求超时 | 按规则进入灰色/黄色，连续达阈值才红色 |
| INT-018 | 同一 Provider 多模型 | 避免重复 Provider 探测 |
| INT-019 | 连续点击刷新 | 不产生重复检测任务 |
| INT-020 | 旧检测结果延迟返回 | 不覆盖新状态 |
| INT-021 | 本机断网但 Provider 正常 | 不标红，显示灰色 NETWORK_ERROR |
| INT-022 | feature flag 关闭 | 无圆点、无探测、模型调用不受影响 |
| INT-023 | 标题/压缩/小模型请求 | 不使当前主模型变黄 |
| INT-024 | 请求重试中 | 显示重试中，计数不重复 |
| INT-025 | 事件乱序与重连回放 | 旧事件被丢弃，状态最终一致 |
| INT-026 | 状态与日志脱敏检查 | 无密钥、无 Prompt 泄漏 |

## 10.3 端到端测试

使用真实 OctoAgent 本地服务和配置的模型进行测试。

至少覆盖：

1. 打开模型选择器。
2. 模型列表加载状态。
3. 选择一个模型。
4. 发送普通消息。
5. 观察请求开始后的状态变化。
6. 观察流式输出过程。
7. 等待响应完成。
8. 观察模型状态恢复。
9. 同时创建多个会话使用同一模型。
10. 切换不同 Provider。
11. 模拟 Provider 鉴权失败（本地 mock 端点）。
12. 模拟网络异常。
13. 手动刷新状态（全局与 Provider 级）。
14. 关闭并重新打开客户端。

必须确认模型状态功能不会影响原有模型调用、会话创建、流式响应和工具调用。

## 10.4 性能测试

验收目标：

| 指标 | 目标 |
|---|---|
| 请求开始后状态更新 | P95 ≤ 1 秒 |
| 请求结束后状态更新 | P95 ≤ 1 秒 |
| 状态事件推送 | P95 ≤ 1 秒 |
| 状态查询接口 | P95 ≤ 100ms |
| 同一 Provider 重复检测 | 能够合并 |
| 检测请求并发 | 不超过配置上限 |
| 额外模型推理请求 | 0 |
| 状态检测引起的请求阻塞 | 0 |
| 状态计数负数 | 0 |
| 多窗口状态不一致 | 0 |
| 请求链路额外开销 | 单次请求新增同步开销 < 1ms（v2 新增） |

上述性能目标应在本地测试环境验证，不能只根据代码推测。

## 10.5 跨平台测试

macOS：

- Electron 主进程。
- 本地 Node 服务。
- SSE 通信。
- 窗口切换。
- 客户端退出。

Windows：

- Electron 主进程。
- 本地 Node 服务。
- SSE 通信。
- 多窗口。
- 网络断开与恢复。
- 客户端重启。

两个平台均需通过核心测试用例。P0 必须确认 Windows 验证的执行方式（CI runner 或人工），若无法自动化需在 `known-issues.md` 中记录为人工验证项。

---

# 十一、分阶段研发计划

整个项目分为六个阶段。

## P0：现有架构调研与技术设计

目标：充分理解 OctoAgent 当前代码结构，避免重复建设和错误接入。

任务：

1. 分析 Electron 主进程与 Renderer 架构，确认状态管理归属 sidecar。
2. 分析 sidecar 本地服务的启动与生命周期（含优雅退出、实例 dispose）。
3. 梳理 Provider 注册和模型配置结构。
4. 找到统一模型请求入口。
5. 梳理流式、非流式、重试、取消等生命周期。
6. 梳理现有 HTTP / SSE 通信方式与事件回放机制。
7. 确认现有模型列表组件与前端状态管理方案。
8. 确认已有日志和测试体系。
9. 复核附录 A 的接入点清单（分支可能已变化）。
10. 决定 `providerInstanceId` 方案（4.1.1）、`retryAfter` 与 TTL 优先级细节、feature flag 位置。
11. 确认 `provider.ts` 临时 `fetch-debug` logger 的性质。
12. 确认 Windows 验证方式。
13. 输出详细架构分析和技术设计文档。

交付：

- architecture-analysis.md
- model-status-design.md
- integration-points.md
- test-plan.md
- DECISIONS.md（含上述决策）
- RISK_REGISTER.md（基于附录 B 更新）

验收：

- 明确所有核心代码接入点。
- 不存在重复实现模型请求链路的设计。
- 确认多会话共享状态的实现位置。
- 确认多窗口同步方式。
- **P0 自评通过即进入 P1，不等待人工确认**（决策写入 `DECISIONS.md`）。

## P1：模型请求生命周期采集

目标：先准确知道 OctoAgent 当前哪些模型正在使用。

任务：

1. 实现 RequestTracker（含 `kind` 与重试规则）。
2. 在统一模型请求入口接入采集点。
3. 接入流式请求生命周期。
4. 接入非流式请求生命周期。
5. 接入请求成功、失败、取消和超时。
6. 处理请求重试。
7. 处理多个会话同时使用同一模型。
8. 建立统一模型唯一标识（modelKey）。
9. 实现错误信息脱敏函数。
10. 编写完整单元测试。

交付：

- RequestTracker。
- 请求生命周期事件。
- modelKey 生成与解析。
- 脱敏函数。
- 单元测试。
- 接入说明。

验收：

- 同一模型多会话并发统计正确。
- 请求结束后计数准确。
- 不会出现负数。
- 不影响现有请求流程。
- 流式请求和非流式请求均覆盖。
- 非主请求不污染对外占用计数。

## P2：模型状态管理与状态机

目标：建立完整的本地模型状态管理能力。

任务：

1. 实现 ModelStatusManager。
2. 实现 StatusEngine（二维合成）。
3. 实现模型状态缓存。
4. 实现状态优先级与 reasonCode 选择。
5. 实现状态过期（定时器主动推送）。
6. 实现异常恢复与升级规则。
7. 实现检测任务版本控制。
8. 实现状态变化事件与快照事件。
9. 实现统一错误分类。
10. 实现 feature flag。
11. 编写状态机全量测试。

交付：

- ModelStatusManager。
- StatusEngine。
- ModelStatus 数据结构。
- feature flag。
- 状态机测试。

验收：

- 所有状态转换符合设计。
- 多会话状态正确。
- 多 Provider 状态互不干扰。
- 旧状态不能覆盖新状态。
- 状态过期和异常恢复正确。
- 关闭 flag 后零副作用。

## P3：Provider 健康检测

目标：识别模型服务商是否正常，以及模型是否存在明确异常。

任务：

1. 实现 ProviderAdapter 接口。
2. 实现 HealthChecker。
3. 优先接入已有 Provider。
4. 支持轻量健康检测。
5. 支持模型列表检测。
6. 实现 HTTP 错误分类（含本地网络 vs provider 故障）。
7. 实现 429 限流和额度耗尽区分。
8. 实现超时和重试机制。
9. 实现并发限制与任务复用。
10. 实现检测缓存与 `retryAfter` 退避。
11. 实现手动刷新。
12. 编写 Provider 集成测试。

优先适配：

- Ascend。
- DeepSeek。
- OpenAI 兼容 Provider。
- 自定义 Provider。

注意：实际适配范围以当前 OctoAgent 已支持的 Provider 为准，不能只为测试而虚构服务商能力。

交付：

- ProviderAdapter。
- HealthChecker。
- Provider 错误映射表。
- Provider 适配测试。

验收：

- 能够正确检测支持的 Provider。
- 不支持检测的 Provider 不影响使用。
- 不产生额外模型推理费用。
- 鉴权、额度、限流和网络异常能够区分。
- 检测任务不会重复堆积。
- 本机断网不会被误判为服务商故障。

## P4：前端 UI 与完整链路集成

目标：用户能够直观查看模型状态。

任务：

1. 在模型选择器增加状态圆点（复用现有 token 与指示器范式）。
2. 实现状态 Tooltip（含来源区分与"服务状态未确认"提示）。
3. 实现两级状态刷新入口。
4. 实现 ModelStatusStore。
5. 接入后端状态查询接口。
6. 接入状态变化事件与快照事件，实现 `sequence` 丢弃规则。
7. 实现多窗口同步。
8. 实现 Light/Dark 主题适配。
9. 实现未知状态和加载状态。
10. 实现异常状态提示。
11. 实现无障碍（aria、键盘聚焦、触屏可达）。
12. 完成 UI 自动化测试。

交付：

- 模型列表状态 UI。
- Tooltip。
- 手动刷新。
- 前后端通信。
- UI 测试。

验收：

- 状态展示正确。
- 状态变化实时更新。
- 不改变现有模型选择交互。
- 不影响原有 UI 布局。
- 多窗口保持一致。
- 无障碍要求满足。

## P5：完整测试、性能优化与最终交付

目标：确保功能稳定、可靠，可以进入正式版本。

任务：

1. 完成所有单元测试。
2. 完成集成测试。
3. 完成端到端测试。
4. 完成 macOS 验证。
5. 完成 Windows 验证。
6. 验证多会话并发。
7. 验证多 Provider。
8. 验证异常恢复。
9. 验证资源释放。
10. 验证客户端重启。
11. 检查日志与隐私安全（脱敏）。
12. 检查是否引入性能回退。
13. 验证 feature flag 关闭路径。
14. 修复所有发现的问题。
15. 完成代码 Review。
16. 输出最终交付报告。

交付：

- 完整代码。
- 自动化测试。
- 测试报告。
- 架构设计文档。
- 接口说明。
- Provider 适配说明。
- 用户功能说明。
- 已知问题清单。
- 回滚说明。
- 最终验收报告。

---

# 十二、全局验收标准

最终交付必须同时满足以下条件。

## 12.1 功能验收

- [ ] 模型状态可以自动检测。
- [ ] 模型请求开始后变黄。
- [ ] 模型请求结束后正确恢复。
- [ ] 多会话共享状态。
- [ ] 多窗口状态同步。
- [ ] Provider 健康检测。
- [ ] 鉴权异常标红。
- [ ] 额度耗尽标红。
- [ ] 临时限流标黄。
- [ ] 未知状态正确展示。
- [ ] 状态过期正确处理（主动推送）。
- [ ] 本机断网不误判为服务商故障。
- [ ] 手动刷新可用（全局与 Provider 级）。
- [ ] Tooltip 信息准确且区分来源。
- [ ] 自定义 Provider 兼容。
- [ ] Light/Dark 主题适配。
- [ ] 无障碍要求满足。

## 12.2 技术验收

- [ ] 独立 ModelStatusManager。
- [ ] 独立 RequestTracker。
- [ ] 独立 HealthChecker。
- [ ] 独立 ProviderAdapter。
- [ ] 独立 StatusEngine。
- [ ] 前端统一 ModelStatusStore。
- [ ] 复用现有请求调用链路与 SSE 通道。
- [ ] 不新增 IPC 通道、不新增独立 HTTP Server。
- [ ] 不引入不必要的服务端依赖。
- [ ] 不产生额外推理请求。
- [ ] 不记录敏感信息（含脱敏验证）。
- [ ] 不存在资源泄漏。
- [ ] 不影响原有模型调用。
- [ ] feature flag 可一键关闭且零副作用。
- [ ] 对外字段不与既有 `Provider.Model.status` 冲突。

## 12.3 测试验收

- [ ] 单元测试全部通过。
- [ ] 集成测试全部通过（含 INT-021 ~ INT-026）。
- [ ] 核心端到端测试通过。
- [ ] macOS 核心场景通过。
- [ ] Windows 核心场景通过。
- [ ] 性能指标达标。
- [ ] 异常恢复场景通过。
- [ ] 多会话并发场景通过。

## 12.4 代码质量验收

- 不允许出现为了增加状态功能而大规模重构原有模型调用系统的情况。
- 不允许重复建设 Provider 管理体系。
- 不允许将状态计算逻辑写入 UI 组件。
- 不允许使用未经验证的 Provider API。
- 不允许只实现 UI 而缺少真实数据采集。
- 不允许通过模拟数据代替正式功能（本地 mock provider 端点做故障注入除外）。
- 不允许只完成部分阶段就宣称整个项目完成。

---

# 十三、长程任务执行要求

本项目以最终交付为唯一目标，所有阶段都是实现最终目标的中间任务。

## 13.1 自主执行要求

Agent 必须：

1. 自主完成代码仓库调研。
2. 自主确定实际代码修改位置。
3. 自主制定开发计划。
4. 自主完成全部六个阶段。
5. 自主编写和执行测试。
6. 自主分析失败原因。
7. 自主修复发现的问题。
8. 自主进行代码 Review。
9. 自主更新技术文档。
10. 自主完成最终验收。

不允许每完成一个阶段就等待用户输入"继续"。P0 的"设计通过"由 Agent 自评，决策与理由写入 `DECISIONS.md`。

## 13.2 研发纪律

- 基于 `dev` 分支开展工作；开始前检查工作区与未提交修改。
- 不覆盖用户已有的未提交代码（`docs/goal/`、`packages/desktop/runtime/` 等未跟踪内容视为用户工作）。
- 每个阶段形成可独立验证的提交。
- 不允许为通过测试而删除已有测试。
- 不允许通过跳过测试、屏蔽错误来伪造通过结果。
- 不允许未经验证就修改已有 Provider 行为。
- 不允许引入不必要的第三方依赖。
- 每次重要改动执行相关回归测试。
- 遇到与本文档假设不符的仓库现状时，以仓库现状为准，修订文档并记录到 `DECISIONS.md`，不得强行按文档实现。

## 13.3 阶段进度管理

建立：

`docs/goal/model-status-awareness/`

建议包含：

```text
docs/goal/model-status-awareness/
├── README.md
├── architecture-analysis.md
├── model-status-design.md
├── integration-points.md
├── api-specification.md
├── state-machine.md
├── provider-adapters.md
├── test-plan.md
├── test-report.md
├── progress.md
├── DECISIONS.md
├── RISK_REGISTER.md
├── ROLLBACK.md
├── known-issues.md
└── acceptance-report.md
```

progress.md 必须记录：

- 当前阶段。
- 已完成任务。
- 未完成任务。
- 已修改文件。
- 测试执行结果。
- 遇到的问题。
- 问题解决方式。
- 下一步执行计划。

## 13.4 完成度计算

项目完成度按实际交付能力计算，而不是按代码行数或文件数量计算。

建议权重：

| 阶段 | 权重 |
|---|---:|
| P0 架构调研 | 10% |
| P1 请求生命周期 | 20% |
| P2 状态管理与状态机 | 20% |
| P3 Provider 健康检测 | 20% |
| P4 UI 集成 | 15% |
| P5 测试与最终交付 | 15% |

每个阶段内部再按照任务和验收结果计算完成度。

只有实际通过验收的工作才能计入完成度。

---

# 十四、最终交付标准

最终需要交付一个能够正常运行的 OctoAgent 版本。

用户使用时不需要额外安装插件、不需要配置独立服务、不需要手动执行检测脚本。

启动 OctoAgent 后：

1. 系统自动初始化模型状态管理器。
2. 自动获取模型配置。
3. 自动执行必要的健康检测。
4. 模型列表显示对应状态。
5. 用户发送消息时实时更新模型状态。
6. 多个会话共享模型状态。
7. 模型异常时能够明确展示原因。
8. 服务恢复后能够自动恢复状态。
9. 客户端关闭时正确释放资源。
10. 关闭 feature flag 后，行为与未引入本功能时一致。

**最终验收定义：**

用户打开 OctoAgent 的模型选择列表，即可通过状态圆点了解每个模型在当前客户端的使用情况和最近检测到的服务可用性；模型调用过程中状态能够实时变化，出现异常能够识别并给出原因，且整个过程不影响现有模型调用、会话和 Agent 执行能力。

---

# 十五、项目最终目标

建设 OctoAgent 原生的模型状态感知能力，为后续模型智能调度和 Agent 运行时优化建立基础设施。

本项目当前只负责模型状态感知，不擅自扩展为模型自动切换、智能路由或模型负载均衡项目。

但底层模块必须具备良好的扩展能力，使未来能够基于模型状态进一步实现：

- 智能模型推荐。
- 模型故障恢复。
- 备用模型选择。
- 多模型任务调度。
- 模型调用质量分析。

**最终要求：自主推进全部阶段，完成代码开发、测试、修复和验收，直到 OctoAgent 原生模型状态感知功能达到可正式交付的质量标准。不得在阶段性工作完成后等待用户继续指令。**

---

# 附录 A：已核验的仓库接入点（dev 分支，P0 必须复核）

以下为 v2 修订时在 `dev`（= `origin/dev`）上核验的现状，分支会移动，P0 必须重新确认后再写入 `integration-points.md`。

| 关注点 | 现状 | 位置 |
|---|---|---|
| 进程模型 | Electron 主进程 + `utilityProcess.fork` 拉起 sidecar；优雅退出与有界自动重启（1s/5s/15s） | `packages/desktop/src/main/index.ts`、`server.ts`、`sidecar.ts` |
| renderer ↔ sidecar | HTTP + SSE（`/event`，支持 `Last-Event-ID` 回放）；IPC 仅用于 OS/窗口/存储 | `packages/opencode/src/server/routes/instance/event.ts`、`server/event-replay.ts`、`packages/desktop/src/main/ipc.ts` |
| Provider 注册与模型 | 只有 `ProviderID` + `ModelID`，**无实例标识** | `packages/opencode/src/provider/provider.ts`、`provider/schema.ts`、`config/config.ts` |
| 既有模型状态字段 | `Provider.Model.status` = `alpha/beta/deprecated/active`（命名冲突来源） | `provider/provider.ts:1331`、`provider/models.ts:77` |
| 统一模型请求入口 | `streamText` + `wrapLanguageModel`，仅流式；`onDispatched` 回调；`AbortController` + scope 释放 | `packages/opencode/src/session/llm.ts`（`onDispatched` 在 `:61` / `:463`） |
| 重试 | SDK 层 `maxRetries` + 业务层 `SessionRetry`（429/5xx/overloaded、`retry-after(-ms)`、指数退避、`RETRY_MAX_RETRIES = 5`） | `session/llm.ts:421`、`session/retry.ts` |
| 已有状态事件 | 仅 session 粒度 `session.status`（`idle/retry/busy`），**无模型粒度事件、无 per-model 计数** | `packages/opencode/src/session/status.ts` |
| 事件总线 | `BusEvent.define` 注册表，自动暴露给 SSE | `packages/opencode/src/bus/` |
| Provider 出口 | `GET /provider`、`GET /config/providers`；Provider 级事件仅 `provider.updated` | `server/routes/instance/provider.ts`、`routes/instance/config.ts` |
| 临时调试代码 | 带"移除方法"注释的 `fetch-debug` logger，包裹所有 LLM fetch | `provider/provider.ts:50` 起 |
| 模型选择器 | `ModelList` + `ModelSelectorTrigger`（Kobalte Popover），按 provider 分组 | `packages/app/src/components/dialog-select-model.tsx`（另有 `model-tooltip.tsx`、`dialog-manage-models.tsx`） |
| 前端状态管理 | SolidJS store + 现有 context 模式；模型数据来自 `GET /provider` | `packages/app/src/context/models.tsx`、`global-sync.tsx`、`hooks/use-providers.ts` |
| 可复用指示器范式 | 三态健康圆点 + 状态弹层 + 健康轮询 | `packages/app/src/components/server/server-row.tsx:116`、`status-popover*.tsx`、`utils/server-health.ts` |
| 日志 | `Log.create({ service })`，归档与队列上限 | `packages/core/src/util/log.ts` |
| 测试 | bun test，从包目录执行；`packages/desktop` 无 test 脚本但有既有 `*.test.ts`；根目录禁止执行 | 各包 `package.json`、`bunfig.toml` |
| 现有实现 | 全仓无 `model-status` / `modelStatus` 相关代码 | — |

---

# 附录 B：风险登记表（初稿，P0 更新）

| ID | 风险 | 影响 | 应对 |
|---|---|---|---|
| R-01 | `providerInstanceId` 不存在，需新增配置语义或派生 | 标识不稳定会导致状态错配、跨窗口不一致 | P0 决策方案（4.1.1）；生成算法单测；变更时提供迁移策略 |
| R-02 | 新增事件与既有 SSE 回放机制语义不兼容 | 重连后状态错乱 | P0 确认回放语义；快照 + `sequence` 兜底；INT-025 |
| R-03 | 本机网络/代理异常被误判为服务商故障 | 全列表误标红，用户信任度崩塌 | 本地网络错误单独分类、不计入连续失败；INT-021 |
| R-04 | 探测误报（单次抖动即降级/标红） | 状态闪烁 | 连续次数升级规则；黄色语义收紧；5.4 防抖 |
| R-05 | `provider.ts` 临时 `fetch-debug` logger 干扰或被误用 | 性能与隐私风险、错误依赖 | P0 确认性质；不依赖它实现采集；必要时独立清理 |
| R-06 | 每请求新增采集带来性能开销或流式行为改变 | 影响原有对话体验 | 采集点集中在统一入口；开销 < 1ms；回归测试 |
| R-07 | 重试/子 Agent/标题任务导致计数重复或误占用 | 状态长期黄色、计数泄漏 | `kind` 分类 + 逻辑请求 ID + 幂等结束；INT-023/024 |
| R-08 | TTL 与检测间隔配置不当导致长期灰色 | 功能形同虚设 | TTL ≥ 2× 间隔；过期主动推送；INT-011 |
| R-09 | Windows 验证环境不可用 | 跨平台验收无法完成 | P0 确认 CI 或人工验证；记录到 `known-issues.md` |
| R-10 | 基线分支漂移（文档与代码不同步、`docs/goal` 未被 git 跟踪） | 调研结论失效、进度文档丢失 | P0 复核附录 A；进度目录纳入提交；文档记录核验时的 commit |
| R-11 | 关闭 flag 路径不彻底，残留副作用 | 无法安全回滚 | flag 关闭路径单测 + INT-022；`ROLLBACK.md` |
| R-12 | 错误信息透传导致密钥/Prompt 泄漏 | 安全事故 | 统一脱敏函数 + 单测 + INT-026 |
