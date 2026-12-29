# 个人助手公共 API（assistantSend / assistantSubscribe）

> 模块位置：`packages/app/octoapp/utils/personal-assistant.ts`

## 概述

「云同步&推送」开关开启且登录态时，应用与个人助手服务维持 WebSocket 长连接（由 `PersonalAssistantRunner` 随开关启停，第三方无需关心连接生命周期））：

| 接口 | 方向 | 一句话 |
|---|---|---|
| `assistantSend` | 出站 | 推送文本给个人助手（WeLink 应用号侧展示），可收该次发送的回执 |
| `assistantSubscribe` | 入站 | 订阅 WeLink 侧回复回来的消息（按 sessionId 匹配，多播旁路观察） |
| `registerAssistantHandler` | 入站 | **认领某 agent 的下行 message 裁决权（独占注册，域接入正门）** |

---

## 1. `assistantSend` — 推送文本给个人助手

### 签名

```ts
import { assistantSend } from "@/utils/personal-assistant"

/** send 帧 ctx：sessionId/sessionTitle/agent 三必填；project/version/folder 为既有约定可选字段；
 *  其余字段用户可任意给（需求方契约「自定义上下文参数」，原样随 message 帧回传） */
type AssistantCtx = {
  sessionId: string
  sessionTitle: string
  agent: string
  project?: string
  version?: string
  folder?: string
  [key: string]: unknown   // ← 自定义字段开放（任意键值）
}

/** 该次 send 的 send_result 回执 */
type AssistantSendReceipt = {
  ok: boolean
  error?: string   // 错误码（ok=false 时）
  msg?: string     // 服务端错误描述
}

/** 返回值（可辨识联合，通知调用方拒绝原因） */
type AssistantSendResult =
  | { accepted: true }   // 已受理入队（连接中/未激活期间同样受理，激活后自动冲刷）
  | { accepted: false; reason: "invalid_ctx" | "not_running" }
//   invalid_ctx — ctx 三必填缺失（伴随 console.warn）
//   not_running — 服务未运行：开关关 / 未登录 / 非 Electron 无 MAC / 启动竞态窗口

assistantSend(ctx: AssistantCtx, text: string, onSendResult?: (receipt: AssistantSendReceipt) => void): AssistantSendResult
```

### 语义

- **ctx 必校验**：`sessionId` / `sessionTitle` / `agent` 任一为空 → `console.warn` + `{accepted: false, reason: "invalid_ctx"}`，不发送。
- **ctx 自定义字段开放**：除必填三字段外可任意携带自定义键值（对象/数组/数字均可），原样随 message 帧回传，供订阅方在回调里取回上下文。
- **ctx 序列化预校验（服务端 INVALID_PARAMS 口径）**：ctx 不可序列化（循环引用等）或 JSON 序列化超 2000 字符 → `{accepted: false, reason: "invalid_ctx"}` 本地直接拒绝，不发到服务端。
- **超长自动拆分**：text 超过 4000 字符自动预拆分多条 send 帧顺序送达（UTF-16 代理对不截断）。
- **排队语义**：连接中/未激活（ACTIVE）期间消息入队暂存，激活后自动冲刷——此阶段返回 `{accepted: true}`。仅**服务未运行**拒绝（`reason: "not_running"`：开关关 / 未登录 / 非 Electron 无 MAC / 启动窗口期）。`accepted: true` 仅表示**已受理入队**，不代表送达。
- **回执（第三参）**：send_result 每条 send 帧的 send_result 回调一次；可恢复错误的再拆/重试帧继承回调，其后续 send_result 各自再回调。回执不回调的场景：send_result 未按期到达（客户端 30s 超时按「重连勿重发」处理，无回执）。

### send_result 错误码（回执 error 字段取值）

| 错误码 | 含义 | 客户端行为 |
|---|---|---|
| `INVALID_PARAMS` | 缺 text / ctx 非对象或序列化超 2000 字符 | 丢弃 |
| `ACCOUNT_MISMATCH` | 帧中 account 与连接身份不一致 | 丢弃 |
| `TEXT_TOO_LONG` | text 超 4000（正常路径已预拆分，此为服务端口径变化兜底） | 对半再拆重发 |
| `ASSISTANT_NOT_CONNECTED` | 助手不在线 | 30s 后重试（上限 5 次） |
| `UNKNOWN` | 发送超时 | 重连但**勿重发**（需求方明确） |
| `502` | 服务端错误 | 丢弃 |

### 调用示例

```ts
const result = assistantSend(
  {
    sessionId: "ses_abc123",
    sessionTitle: "落地页设计",
    agent: "octo_make",
    project: "体验店",        // 既有约定可选字段
    version: "V3.2",          // 可选
    folder: "/Users/x/proj",  // 可选
    myTag: "order-42",        // 自定义字段——任意键值,原样回传
  },
  "页面已生成完毕，配色方案采用品牌规范第二套。",
  (receipt) => {
    if (receipt.ok) {
      console.info("已送达个人助手")
    } else {
      console.warn("推送失败:", receipt.error, receipt.msg)
    }
  },
)
if (!result.accepted) {
  if (result.reason === "invalid_ctx") {
    // ctx 三必填缺失——修正后重试
  }
  if (result.reason === "not_running") {
    // 服务未运行：开关未开 / 未登录 / 非桌面无 MAC——提示用户或跳过
  }
}
```

---

## 2. `assistantSubscribe` — 订阅 WeLink 回复

### 签名

```ts
import { assistantSubscribe } from "@/utils/personal-assistant"

/** 订阅回调入参：message 帧内容 + 真实发送时间（服务端 timestamp 字段，可能缺失） */
type AssistantMessage = {
  text: string
  ctx: Record<string, unknown>   // 你 send 时传入的 ctx 原样回传
  timestamp?: string
}

assistantSubscribe(sessionId: string, onMessage: (message: AssistantMessage) => void): () => void
```

### 语义

- **匹配规则**：下行 message 帧按 `ctx.sessionId` 分发——你用哪个 sessionId 发，就收到哪个会话的回复。`ctx` 是你 send 时传入的原样回传，可用于核对/取上下文。
- **`""` 桶**：sessionId 传 `""` 可收到**缺 ctx 的消息**（如「在WeLink中给我发送消息」按钮的欢迎语回声）。
- **去重**：同一 `(sessionId, 回调函数)` 重复注册只记一次，不会双收。
- **生命周期 = 整个应用运行期**：注册表独立于 WS 连接，`stopAssistantService`（开关切换/登出/致命错误）**不清空**——全局订阅跨服务重启持续有效。解绑靠返回的函数；不解绑则回调存活到应用退出（泄漏由订阅方负责）。
- **服务未运行也可注册**：连接恢复后消息自然流入。
- 回调内抛异常会被捕获（console.warn），不影响其他订阅者。

### 调用示例

**方式一：全局订阅（推荐）**——headless 模块/Runner 同级位置，应用启动即注册：

```ts
// 某个挂载在 RouterRoot 内的 headless 模块（不随页面卸载）
export function MyAssistantBridge() {
  const unbind = assistantSubscribe("ses_abc123", (message) => {
    console.info("WeLink 回复:", message.text, "时间:", message.timestamp)
    // 自行处理：写 store、发通知、路由到会话……
  })
  onCleanup(unbind)
  return null
}
```

**方式二：页面级订阅**——挂载订阅、卸载解绑：

```ts
onMount(() =>
  assistantSubscribe(sessionId, (message) => {
    setWeLinkReplies((prev) => [...prev, message])
  }),
)
// 返回的解绑函数交给 onCleanup，卸载时自动解绑
```

---

## 3. `registerAssistantHandler` — 认领 agent 的下行 message 裁决权

### 签名

```ts
import { registerAssistantHandler, type AssistantHandler } from "@/utils/personal-assistant"

/** handler 入参与 subscribe 回调同构（完整 message），可同步可异步 */
type AssistantHandler = (message: AssistantMessage) => void | Promise<void>

/** 返回 unreg 函数（注册成功）或 false（拒绝——任一键已被注册） */
registerAssistantHandler(agents: string | string[], handler: AssistantHandler): false | (() => void)
```

### 语义

- **裁决 vs 观察**：与 `assistantSubscribe` 的机制同为"收到消息执行回调"，差别在契约——handler 是该 agent 全部下行 message 的**唯一裁决方**（进会话 / 回填问答 / 丢弃，由域自决，Runner 移交后不再干预）；subscribe 是**多播旁路观察**（约定勿重复发送）。**知情可多播，处置必独占**——两层各守其分。
- **独占注册**：任一 agent 键已被注册 → `console.warn` + 返回 `false`（原 handler 不被覆盖）。独占是防双投递的结构性保证——同一回复被两域各自 prompt 进会话/推送，是运行期静默 bug，注册期报错把它提前暴露到注册时点。
- **多值键**：签名接受数组——域推送时用过的全部 agent 值都注册（如 Make 域的 `"Design"` / `"octo_make"` / `"octo_design"` 历史兼容三值）。
- **生命周期 = 应用运行期**：注册表独立于 WS 连接（`stopAssistantService` 不清空），重连后消息继续流入；unreg 函数供 headless 桥 remount 时 cleanup 旧注册、以新上下文重注册（带身份校验——只清自己注册的条目，不误清后注册者的所有权）。
- **handler 异常隔离**：执行抛错/慢不影响 WS 连接与观察通道（Runner 捕获 + warn）。
- **未注册 agent**：由分发 Runner 默认丢弃（既有 dropped 语义）。
- handler 拿到的是完整 message（`text` / `ctx` / `timestamp`——服务端 timestamp 可能缺失）。

### 调用示例

```ts
// 域侧 headless 桥（挂在应用根 headless runner 簇，不随页面卸载）
export function MyDomainAssistantBridge() {
  const handle = createMyDomainHandler(useGlobalSDK(), useGlobalSync())
  const unregister = registerAssistantHandler("octo_mydomain", (message) =>
    handle(message.text, message.ctx))
  onCleanup(() => { if (typeof unregister === "function") unregister() })
  return null
}
```

**参考实现**：`pages/insight/personal-assistant.ts` 的 `InsightAssistantBridge`（octo.tsx headless runner 簇挂载，认领 `INSIGHT_AGENT`）；分发侧查表见 `make/personal-assistant-runner.tsx` `handleAssistantMessage` 的 `assistantHandlerFor(agent)` 一级路由。

---

## 4. 第三方接入约定

1. **全局位置订阅（自救约定）**：需要全量接收 WeLink 回复的第三方，把订阅写到**全局位置**（应用启动即注册——headless 模块/Runner 同级），而非页面挂载周期内——应用运行期间不存在未注册窗口。
2. **应用关闭/断连期间的消息不可达**：WS 不存在时消息帧从未到达客户端，任何客户端机制（包括订阅）都无法补收；仅服务端排队可解。
3. **「收到」≠「进会话」**：`ctx.agent` 为 `"Design"` / `"octo_make"` / `"octo_design"` 三值之一（出站经 `mapCtxAgent` 统一映射为 "Design"，回声带 Design；旧帧兼容旧值，判定经 `isMakeCtxAgent`）的消息由全局 Runner 自动 prompt 进对应 session（订阅者只是旁路观察，勿重复发送）；**缺 agent/sessionId 的消息**由 Runner 在 Design 页新建 session 并导航（跨页不跳转）。**其他 agent 的会话**：经 `registerAssistantHandler` 注册该 agent 的裁决 handler（域接入正门，**不得直接修改 Runner 源码——见 §5 接入边界**）；未注册的 agent 由 Runner 默认丢弃。
4. **自定义字段可作回声路由标记**：ctx 开放索引签名，推送时携带的自定义字段（如 question 桥接的 `questionId`）会原样随 message 帧回传——第三方可用它把回复路由到自己的处理逻辑（Runner 已用 questionId 路由到 question.reply，仅认领自己推送时写入的标记）。

---

## 5. 接入边界（源码贡献约束）

> 本节约束接入方在**代码层面**的行为（上文各节约束运行时行为）。措辞用禁令而非建议：「无需改源码」的能力陈述曾在合并中被绕过——域分支被直接写进 Runner 源码（INSIGHT_AGENT 硬编码分支，后已迁移为注册接入），故明确以下边界。

**域接入只允许两种代码动作**：

| 允许 | 说明 | 先例 |
|---|---|---|
| 调用公共 API | `assistantSend` / `assistantSubscribe` / `registerAssistantHandler` + 附录只读 helpers | 各域出站推送、观察、认领裁决权 |
| 自有文件 + 挂载一行 | handler / 桥组件写在**域自己的目录**（如 `pages/insight/personal-assistant.ts`）；headless 桥经 `octo.tsx` 挂载**一行**（共享挂载点，同 InsightQueueRunner / ChatFollowupQueueRunner 既有模式） | `InsightAssistantBridge` |

**连接与分发中枢文件为「云同步&推送」维护方独占，接入方不得修改**：

| 文件 | 职责 | 为什么不能由接入方改 |
|---|---|---|
| `utils/personal-assistant.ts` | WS 连接/握手/心跳/重连 + send 队列与回执 + 分发注册表 | 连接唯一性（MAC+account）、排队/重试/回执是全局契约 |
| `make/personal-assistant-runner.tsx` | 连接生命周期启停 + 下行分发（注册表一级路由 + Make 域逻辑） | 分发优先级 / 默认丢弃 / 欢迎语语义由管理方统一裁决；直接加分支 = 劫持分发 |
| `make/utils/make-mount-bridge.ts` | 挂载标记 + 跨页待补地址 consume-once | 跨页防双发语义 |
| `make/utils/archive-core.ts`、`make/utils/auto-archive.ts` 等 | 归档共享管线 + 持久去重集 | MakeContent / Runner 双路径幂等保证 |

> import 复用不受限（Insight 复用 `auto-archive` / `html-assets-zip` 是正当的基建共享）；约束的是**修改**。
> **违规处理**：review 拒回；历史违例以注册制迁移收尾（INSIGHT_AGENT 分支 → `InsightAssistantBridge`）。需要新的分发能力（新 agent 语义 / 新路由规则 / 新回执语义）→ 向维护方提需求，由维护方扩展接口——而不是各自改中枢。

---

## 6. 附录：相关接口

| 接口 | 说明 |
|---|---|
| `isAssistantServiceRunning()` | 服务是否在运行（开关开 + 登录 + MAC 就绪）；不运行时 `assistantSend` 返回 `{accepted:false, reason:"not_running"}`（需要预判时可先调本接口） |
| `readAssistantPhase()` | 连接/激活状态 signal：`"off" \| "connecting" \| "CREATE_PENDING" \| "ACTIVATE_PENDING" \| "ACTIVE"`（设置页状态区渲染源） |
| `assistantGreet()` | 发送固定欢迎语（设置页 ACTIVE 态按钮用；ctx sessionId 置空，回声走新建 session 分支） |
| `assistantUnbind()` | 发送 unbind 帧解绑当前个人助手（设置页 ACTIVE 态「没有收到消息」文本用；结果经服务启动项 `onUnbindResult` 回调——失败 toast msg 不自动关闭，成功后服务端推 phase=CREATE_PENDING 状态机自动回退） |
| `assistantHandlerFor(agent)` | 分发查表（Runner 一级路由内部使用；注册方一般无需直接调用） |
| `startAssistantService` / `stopAssistantService` | 服务启停——**由 PersonalAssistantRunner 管理**，第三方不要直接调用 |
