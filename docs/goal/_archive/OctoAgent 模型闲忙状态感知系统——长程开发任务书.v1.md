# OctoAgent 模型闲忙状态感知系统——长程开发任务书

**项目名称：** OctoAgent Model Status Awareness  
**功能定位：** OctoAgent 原生模型状态感知能力  
**开发模式：** Goal 驱动的长程自主开发  
**部署方式：** Electron 客户端本地实现  
**目标平台：** macOS / Windows  
**最终交付：** 完整实现、自动化测试、功能验收、技术文档及可运行版本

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

- Electron 主进程及现有本地 Node.js 服务。
- 现有 Provider 和模型请求调用链路。
- 本地状态管理器。
- 现有 IPC / HTTP / Event 通信机制。
- Renderer 前端模型选择器。

不新增云端服务，不建设中心化状态数据库。

### 原则二：不侵入现有模型调用链路

优先复用已有请求生命周期和 Provider 抽象层。

通过请求开始、请求结束、请求失败、请求取消等事件采集状态。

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

---

# 二、产品功能定义

## 2.1 模型状态定义

采用四种内部状态，用户主要看到三种颜色，灰色作为未知状态的兜底。

| 状态 | 颜色 | 展示名称 | 含义 |
|---|---|---|---|
| available | 绿色 | 空闲 / 可用 | 最近健康检测正常，当前客户端无执行请求 |
| busy | 黄色 | 繁忙 / 使用中 | 当前客户端正在使用，或服务商反馈繁忙 |
| unavailable | 红色 | 不可用 | 存在明确的服务不可用或确定性调用异常 |
| unknown | 灰色 | 未知 / 检测中 | 未检测、检测超时或状态已过期 |

特别说明：

绿色表示最近检测正常且本客户端没有执行任务，不代表 Provider 全局没有其他用户在使用。

黄色状态需要区分：
- 本地正在使用。
- 服务商繁忙。
- 服务商限流。
- 服务响应性能下降。

红色状态需要区分：
- 鉴权失败。
- 账户额度耗尽。
- 模型不存在。
- 模型无访问权限。
- 服务持续不可达。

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

鼠标悬停状态圆点时展示状态说明。

示例：

绿色：

```text
服务正常
最近检测成功
当前客户端没有正在执行的请求
```

黄色：

```text
正在使用
当前有 2 个会话正在使用该模型
```

黄色：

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

Tooltip 中需要区分状态来源，不得将推断结果表述为服务商真实负载。

## 2.4 手动刷新

在模型列表增加状态刷新入口。

要求：

- 点击后立即触发需要刷新的 Provider 检测。
- 同一 Provider 正在检测时不重复发起请求。
- 展示检测中状态。
- 检测完成后更新所有相关模型状态。
- 检测失败不能影响模型选择。

## 2.5 后续扩展预留

本阶段只实现状态感知，不实现自动模型切换。

需要预留：

- 模型响应时间统计。
- 模型首 Token 延迟统计。
- 模型调用成功率统计。
- 模型状态历史记录。
- 智能模型推荐。
- 故障模型备用模型推荐。

---

# 三、总体技术架构

## 3.1 架构设计

```mermaid
flowchart TB
    A[Renderer 对话框]
    B[模型选择器]
    C[ModelStatusStore]
    D[IPC / HTTP / Event]
    E[OctoAgent 本地服务]
    F[ModelStatusManager]
    G[RequestTracker]
    H[HealthChecker]
    I[ProviderAdapter]
    J[StatusEngine]
    K[Provider API]
    L[模型请求调用链路]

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

## 3.2 模块划分

### 模块一：ModelStatusManager

统一模型状态管理中心。

职责：

- 管理所有模型的状态。
- 维护模型状态缓存。
- 接收请求生命周期事件。
- 接收 Provider 健康检测结果。
- 调用状态计算引擎。
- 管理状态过期时间。
- 对外提供状态查询接口。
- 向 Renderer 推送状态变化。

要求：

- 全局单例或等价的进程级实例。
- 不允许每个会话各自维护一份模型状态。
- 不允许多个窗口重复创建独立检测器。
- 必须正确处理服务重启和生命周期销毁。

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

必须支持多个会话同时调用同一个模型。

请求标识至少包括：

- requestId。
- sessionId。
- providerId。
- providerInstanceId。
- modelId。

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

默认参数：

| 参数 | 默认值 |
|---|---|
| 自动检测间隔 | 60 秒 |
| 检测超时 | 5 秒 |
| Provider 最大并发检测数 | 3 |
| 状态缓存 TTL | 60 秒 |
| 连续失败判定阈值 | 3 次 |
| 恢复成功判定 | 1 次有效成功 |
| 启动检测 | 延迟分批执行 |

所有参数应支持统一配置，不要散落在多个文件中。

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

- 本地请求状态。
- Provider 健康检测结果。
- 最近调用错误。
- 服务响应时间。
- 状态数据新鲜度。

输出统一的 ModelStatus。

状态计算必须是独立、可测试的纯逻辑，不能散落在 UI 和 Provider Adapter 中。

### 模块六：ModelStatusStore

前端统一状态管理。

职责：

- 接收初始化状态。
- 接收后端状态变化事件。
- 维护所有模型的状态。
- 根据 providerInstanceId + modelId 定位模型。
- 更新对应模型状态圆点。
- 管理检测中状态。
- 处理窗口重新打开后的状态同步。

必须使用项目现有前端状态管理方案，不额外引入不必要的状态管理依赖。

---

# 四、数据结构与接口定义

## 4.1 模型唯一标识

不能只使用 modelId。

因为同一个模型可能配置在不同 Provider、不同 BaseURL 或不同账号下。

建议：

```typescript
type ModelKey = string;

interface ModelIdentity {
  providerId: string;
  providerInstanceId: string;
  modelId: string;
  modelKey: ModelKey;
}
```

modelKey 应由以下信息稳定生成：

```text
providerInstanceId + modelId
```

providerInstanceId 必须能够区分不同的 Provider 配置实例。

不得把 API Key、Secret 等敏感信息放入 modelKey 或日志。

如果现有配置没有稳定的实例 ID，应设计兼容方案，优先复用已有配置标识。

## 4.2 模型状态数据结构

```typescript
type ModelAvailability =
  | 'available'
  | 'busy'
  | 'unavailable'
  | 'unknown';

type StatusSource =
  | 'provider_api'
  | 'runtime'
  | 'inference'
  | 'mixed';

interface ModelStatus {
  modelKey: string;

  providerId: string;
  providerInstanceId: string;
  modelId: string;

  status: ModelAvailability;

  activeRequests: number;
  queuedRequests: number;

  checkedAt: number;
  updatedAt: number;

  latencyMs?: number;

  reasonCode?: string;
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
- reasonCode 使用标准枚举。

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
  errorMessage?: string;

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
  | 'NETWORK_ERROR'
  | 'REQUEST_TIMEOUT'
  | 'CHECKING'
  | 'STATUS_STALE'
  | 'STATUS_UNKNOWN';
```

错误原因必须经过统一分类，不能直接依赖 HTTP 状态码。

## 4.5 对外接口

优先接入 OctoAgent 现有本地服务接口和 IPC，不新增独立 HTTP Server。

接口逻辑定义如下，具体路径需要在代码调研阶段与现有路由规范统一。

### 接口 A：获取所有模型状态

```http
GET /model-status
```

返回：

```json
{
  "success": true,
  "data": {
    "updatedAt": 1797400000000,
    "models": [
      {
        "modelKey": "ascend:glm-5.3",
        "providerId": "ascend",
        "providerInstanceId": "ascend-default",
        "modelId": "glm-5.3",
        "status": "available",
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
- 未检测的模型返回 unknown。
- 不返回任何密钥信息。

### 接口 B：获取指定模型状态

```http
GET /model-status/:modelKey
```

返回指定模型的状态信息。

### 接口 C：手动刷新状态

```http
POST /model-status/refresh
```

请求：

```json
{
  "providerInstanceId": "ascend-default",
  "modelId": "glm-5.3"
}
```

支持：

- 指定模型刷新。
- 指定 Provider 刷新。
- 全部 Provider 刷新。

同一个 Provider 正在检测时，应复用已有任务，不得重复创建检测请求。

### 接口 D：状态变化事件

建议事件：

```text
model-status:changed
```

事件结构：

```typescript
interface ModelStatusChangedEvent {
  type: 'model-status:changed';
  modelKey: string;
  status: ModelStatus;
  sequence: number;
}
```

sequence 用于识别乱序和过期事件。

### 接口 E：状态检测完成事件

```text
model-status:check-completed
```

用于通知前端刷新状态和结束加载动画。

---

# 五、模型状态机设计

## 5.1 状态转换

```mermaid
stateDiagram-v2
    [*] --> unknown

    unknown --> available: 检测成功且无活动请求
    unknown --> busy: 本地请求开始
    unknown --> unavailable: 明确不可用

    available --> busy: 本地请求开始或服务商繁忙
    available --> unavailable: 确定性异常
    available --> unknown: 状态过期

    busy --> available: 请求结束且健康状态正常
    busy --> unavailable: 确定性异常
    busy --> unknown: 状态数据过期且无法确认

    unavailable --> available: 检测恢复成功
    unavailable --> busy: 恢复成功但仍有活动请求
    unavailable --> unknown: 异常信息过期且无法确认
```

## 5.2 状态优先级

采用以下优先级：

```text
unavailable > busy > available > unknown
```

但状态计算不能简单使用字符串优先级，必须结合状态来源和有效期。

计算规则：

### 规则一：不可用

出现以下情况：

- 确定性鉴权失败。
- 确认账户额度耗尽。
- 确认模型不存在。
- 确认模型没有访问权限。
- Provider 连续检测失败达到阈值。

### 规则二：繁忙

出现以下情况：

- activeRequests > 0。
- queuedRequests > 0。
- Provider 返回明确繁忙。
- Provider 返回临时并发限流。
- 性能监测达到降级阈值。

### 规则三：空闲

同时满足：

- 最近一次有效健康检测成功。
- 没有确定性异常。
- activeRequests = 0。
- queuedRequests = 0。
- 健康检测数据没有过期。

### 规则四：未知

出现以下情况：

- 尚未检测。
- 检测任务未完成。
- 检测结果过期。
- 检测接口不支持且没有其他有效健康信息。
- 客户端刚启动。

## 5.3 状态恢复规则

必须避免状态闪烁。

- 单次临时网络超时不直接标红。
- 临时 429 不直接标红。
- 用户取消请求不计入异常。
- 请求完成后立即重新计算本地使用状态。
- 红色异常恢复需要有效的成功检测。
- 旧检测结果不能覆盖新检测结果。
- 状态变化相同时不重复推送事件。

建议：

| 异常情况 | 处理 |
|---|---|
| 单次超时 | 黄色或未知，等待重试 |
| 连续 3 次检测失败 | 红色 |
| 401 / 明确鉴权失败 | 红色 |
| 明确额度耗尽 | 红色 |
| 临时并发 429 | 黄色 |
| 5xx 单次发生 | 黄色 |
| 5xx 连续发生 | 红色 |
| 用户主动取消 | 不计为服务异常 |
| 网络恢复且检测成功 | 恢复绿色或黄色 |

429 必须根据 Provider 错误码、响应内容和 Retry-After 区分并发限制与账户额度不足。

## 5.4 防止检测结果竞争

必须处理以下场景：

1. 请求正在执行时，健康检测成功。
2. 请求失败时，另一个检测任务返回成功。
3. 旧检测任务晚于新检测任务返回。
4. 用户连续点击刷新。
5. 多个会话同时发起相同模型请求。

要求：

- 使用 requestId 追踪请求。
- 使用检测任务 ID 或 generation 标识检测批次。
- 检测结果按新旧顺序更新。
- 不允许旧任务覆盖新状态。
- 请求结束事件必须幂等。
- 所有计数器不能出现负数。

---

# 六、Provider 健康检测方案

## 6.1 检测策略

按能力分级：

| 等级 | 检测方式 | 可获得信息 |
|---|---|---|
| L1 | Provider 专用状态 API | 服务状态、可能的负载信息 |
| L2 | Provider 轻量健康接口 | 服务连通性 |
| L3 | 模型列表或认证接口 | API 可访问性 |
| L4 | 历史实际调用统计 | 性能和稳定性推断 |

注意：

L3 检测成功不代表模型推理一定成功。

L4 是推断结果，不能冒充 Provider 返回的真实状态。

## 6.2 检测执行流程

```mermaid
flowchart TD
    A[触发状态检测] --> B{Provider 是否支持专用状态 API}
    B -->|是| C[调用专用状态 API]
    B -->|否| D{是否支持轻量健康接口}
    D -->|是| E[调用轻量健康接口]
    D -->|否| F[使用历史请求表现]
    C --> G[统一结果分类]
    E --> G
    F --> G
    G --> H[更新 Provider 健康状态]
    H --> I[更新关联模型状态]
    I --> J[推送状态变化事件]
```

## 6.3 探测频率控制

默认策略：

- 60 秒一次健康检测。
- 首次打开模型选择器时，优先检查过期数据。
- 手动刷新时立即检测。
- 网络恢复时触发重新检测。
- 已有检测任务时不重复发起。
- 不在每个模型选择器实例中独立执行检测。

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

---

# 七、模型请求生命周期集成

这是本项目最重要的研发工作之一。

## 7.1 接入现有调用链路

开发前必须完整梳理：

- 模型 Provider 注册位置。
- 模型请求统一入口。
- 流式请求入口。
- 非流式请求入口。
- 请求重试逻辑。
- 请求取消逻辑。
- 请求超时处理。
- Agent 工具调用及模型二次请求。
- 会话并发处理。
- 多 Provider 模型配置。

优先在统一请求生命周期增加采集点。

不要在每一个模型调用业务模块中重复增加状态代码。

## 7.2 生命周期事件

```typescript
type ModelRequestEvent =
  | {
      type: 'request:start';
      requestId: string;
      sessionId: string;
      modelKey: string;
    }
  | {
      type: 'request:queued';
      requestId: string;
      modelKey: string;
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
4. 重试请求需要区分逻辑请求和底层尝试。
5. 不能因 Agent 工具调用造成重复统计。
6. 请求生命周期结束后必须释放追踪资源。
7. 不能影响原有流式输出和响应时间。

建议使用 try/finally 或项目现有等价机制保证结束事件执行。

---

# 八、前端 UI 实施要求

## 8.1 模型列表

在现有模型列表项中增加状态指示器。

建议：

- 8px 圆点。
- 绿色：#16A34A。
- 黄色：#EAB308。
- 红色：#DC2626。
- 灰色：#9CA3AF。

实际颜色需要遵循 OctoAgent 现有主题和深色模式规范。

## 8.2 主题适配

必须支持：

- Light Mode。
- Dark Mode。
- 不同屏幕尺寸。
- 不同模型名称长度。
- 不同 Provider 分组数量。

状态圆点不能改变模型名称原有对齐方式。

## 8.3 状态更新

必须支持：

- 首次打开列表时获取状态。
- 状态变化时实时更新。
- 多窗口同步。
- 窗口重新打开后恢复当前状态。
- 断开连接后显示未知状态。
- 事件重连后重新拉取完整状态快照。

## 8.4 无障碍要求

不能只通过颜色表达状态。

同时提供：

- Tooltip 文本。
- 可访问性标签。
- 状态描述。
- 明确异常原因。

---

# 九、配置、缓存与资源管理

## 9.1 数据存储

第一版采用内存状态管理。

不需要新建 SQLite 数据表或远程数据库。

客户端重启后：

- 不恢复旧的绿色状态作为实时状态。
- 重新进入 unknown。
- 后台重新执行健康检测。

如果后续需要保存历史性能数据，再独立设计持久化方案。

## 9.2 资源管理

必须避免：

- 定时器重复创建。
- 窗口销毁后事件仍持续推送。
- 请求结束后追踪记录未释放。
- 检测请求堆积。
- 多次刷新产生并发检测。
- 状态事件无限积累。

支持服务关闭、客户端退出时清理所有定时器和监听器。

## 9.3 日志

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
```

日志至少包含：

- providerId。
- modelId。
- requestId（请求相关）。
- status。
- reasonCode。
- latencyMs。
- checkedAt。
- activeRequests。
- queuedRequests。

禁止记录 API Key、Token、Authorization Header 和完整用户请求内容。

---

# 十、测试方案

测试是最终交付的一部分，不允许只完成代码后宣称任务完成。

## 10.1 单元测试

### ModelStatusManager

- 初始化状态正确。
- 同一模型状态更新正确。
- 不同 Provider 的相同 modelId 不冲突。
- 状态缓存正确。
- 状态过期正确。
- 重复事件不会重复计数。
- 请求结束后计数正确。
- 多个会话并发计数正确。

### RequestTracker

- 请求开始后 activeRequests + 1。
- 请求结束后 activeRequests - 1。
- 请求失败后正确释放。
- 用户取消后正确释放。
- 重复结束事件不会导致负数。
- 多模型并发互不影响。
- 重试过程不会产生重复逻辑请求。

### StatusEngine

覆盖：

- unknown → available。
- unknown → busy。
- available → busy。
- busy → available。
- available → unavailable。
- unavailable → available。
- available → unknown。
- busy → unknown。
- 红色异常恢复。
- 状态过期。
- 旧检测结果覆盖新结果。
- Provider 限流和额度耗尽区分。

### ProviderAdapter

覆盖：

- 正常响应。
- 网络超时。
- 401。
- 403。
- 404。
- 429。
- 5xx。
- 响应格式错误。
- Provider 不支持检测接口。
- Retry-After 解析。
- 自定义 Provider 兼容。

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
| INT-009 | 网络断开 | 不再错误显示绿色 |
| INT-010 | 网络恢复 | 自动重新检测 |
| INT-011 | 状态超过 TTL | 显示灰色 |
| INT-012 | 手动刷新 | 触发检测并更新 |
| INT-013 | 多窗口同时打开 | 状态保持一致 |
| INT-014 | 检测接口不支持 | 不影响正常使用 |
| INT-015 | 服务重启 | 状态重新初始化 |
| INT-016 | 用户取消请求 | 不误报模型异常 |
| INT-017 | 模型请求超时 | 按规则进入降级或异常状态 |
| INT-018 | 同一 Provider 多模型 | 避免重复 Provider 探测 |
| INT-019 | 连续点击刷新 | 不产生重复检测任务 |
| INT-020 | 旧检测结果延迟返回 | 不覆盖新状态 |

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
11. 模拟 Provider 鉴权失败。
12. 模拟网络异常。
13. 手动刷新状态。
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

上述性能目标应在本地测试环境验证，不能只根据代码推测。

## 10.5 跨平台测试

macOS：

- Electron 主进程。
- 本地 Node 服务。
- IPC 通信。
- 窗口切换。
- 客户端退出。

Windows：

- Electron 主进程。
- 本地 Node 服务。
- IPC 通信。
- 多窗口。
- 网络断开与恢复。
- 客户端重启。

两个平台均需通过核心测试用例。

---

# 十一、分阶段研发计划

整个项目分为六个阶段。

## P0：现有架构调研与技术设计

目标：充分理解 OctoAgent 当前代码结构，避免重复建设和错误接入。

任务：

1. 分析 Electron 主进程与 Renderer 架构。
2. 分析本地 Node 服务的启动与生命周期。
3. 梳理 Provider 注册和模型配置结构。
4. 找到统一模型请求入口。
5. 梳理流式、非流式、重试、取消等生命周期。
6. 梳理现有 IPC、HTTP、Event 通信方式。
7. 确认现有模型列表组件。
8. 确认前端状态管理方案。
9. 确认已有日志和测试体系。
10. 输出详细架构分析和技术设计文档。

交付：

- architecture-analysis.md
- model-status-design.md
- integration-points.md
- test-plan.md

验收：

- 明确所有核心代码接入点。
- 不存在重复实现模型请求链路的设计。
- 确认多会话共享状态的实现位置。
- 确认多窗口同步方式。
- 设计通过后进入下一阶段。

## P1：模型请求生命周期采集

目标：先准确知道 OctoAgent 当前哪些模型正在使用。

任务：

1. 实现 RequestTracker。
2. 接入统一模型请求入口。
3. 接入流式请求生命周期。
4. 接入非流式请求生命周期。
5. 接入请求成功、失败、取消和超时。
6. 处理请求重试。
7. 处理多个会话同时使用同一模型。
8. 建立统一模型唯一标识。
9. 编写完整单元测试。

交付：

- RequestTracker。
- 请求生命周期事件。
- 单元测试。
- 接入说明。

验收：

- 同一模型多会话并发统计正确。
- 请求结束后计数准确。
- 不会出现负数。
- 不影响现有请求流程。
- 流式请求和非流式请求均覆盖。

## P2：模型状态管理与状态机

目标：建立完整的本地模型状态管理能力。

任务：

1. 实现 ModelStatusManager。
2. 实现 StatusEngine。
3. 实现模型状态缓存。
4. 实现状态优先级。
5. 实现状态过期。
6. 实现异常恢复。
7. 实现检测任务版本控制。
8. 实现状态变化事件。
9. 实现统一错误分类。
10. 编写状态机全量测试。

交付：

- ModelStatusManager。
- StatusEngine。
- ModelStatus 数据结构。
- 状态机测试。

验收：

- 所有状态转换符合设计。
- 多会话状态正确。
- 多 Provider 状态互不干扰。
- 旧状态不能覆盖新状态。
- 状态过期和异常恢复正确。

## P3：Provider 健康检测

目标：识别模型服务商是否正常，以及模型是否存在明确异常。

任务：

1. 实现 ProviderAdapter 接口。
2. 实现 HealthChecker。
3. 优先接入已有 Provider。
4. 支持轻量健康检测。
5. 支持模型列表检测。
6. 实现 HTTP 错误分类。
7. 实现 429 限流和额度耗尽区分。
8. 实现超时和重试机制。
9. 实现并发限制。
10. 实现检测缓存。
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

## P4：前端 UI 与完整链路集成

目标：用户能够直观查看模型状态。

任务：

1. 在模型选择器增加状态圆点。
2. 实现状态 Tooltip。
3. 实现状态刷新入口。
4. 实现 ModelStatusStore。
5. 接入后端状态查询接口。
6. 接入状态变化事件。
7. 实现多窗口同步。
8. 实现 Light/Dark 主题适配。
9. 实现未知状态和加载状态。
10. 实现异常状态提示。
11. 完成 UI 自动化测试。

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
11. 检查日志与隐私安全。
12. 检查是否引入性能回退。
13. 修复所有发现的问题。
14. 完成代码 Review。
15. 输出最终交付报告。

交付：

- 完整代码。
- 自动化测试。
- 测试报告。
- 架构设计文档。
- 接口说明。
- Provider 适配说明。
- 用户功能说明。
- 已知问题清单。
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
- [ ] 状态过期正确处理。
- [ ] 手动刷新可用。
- [ ] Tooltip 信息准确。
- [ ] 自定义 Provider 兼容。
- [ ] Light/Dark 主题适配。

## 12.2 技术验收

- [ ] 独立 ModelStatusManager。
- [ ] 独立 RequestTracker。
- [ ] 独立 HealthChecker。
- [ ] 独立 ProviderAdapter。
- [ ] 独立 StatusEngine。
- [ ] 前端统一 ModelStatusStore。
- [ ] 复用现有请求调用链路。
- [ ] 不引入不必要的服务端依赖。
- [ ] 不产生额外推理请求。
- [ ] 不记录敏感信息。
- [ ] 不存在资源泄漏。
- [ ] 不影响原有模型调用。

## 12.3 测试验收

- [ ] 单元测试全部通过。
- [ ] 集成测试全部通过。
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
- 不允许通过模拟数据代替正式功能。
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

不允许每完成一个阶段就等待用户输入“继续”。

## 13.2 研发纪律

- 基于当前稳定开发分支开展工作。
- 开始前检查工作区和未提交修改。
- 不覆盖用户已有的未提交代码。
- 每个阶段形成可独立验证的提交。
- 不允许为通过测试而删除已有测试。
- 不允许通过跳过测试、屏蔽错误来伪造通过结果。
- 不允许未经验证就修改已有 Provider 行为。
- 不允许引入不必要的第三方依赖。
- 每次重要改动执行相关回归测试。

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