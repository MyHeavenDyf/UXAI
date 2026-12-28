# 个人助手公共 API（assistantSend / assistantSubscribe）

> 模块位置：`packages/app/octoapp/utils/personal-assistant.ts`

## 概述

「云同步&推送」开关开启且登录态时，应用与个人助手服务维持 WebSocket 长连接（由 `PersonalAssistantRunner` 随开关启停，第三方无需关心连接生命周期））：

| 接口 | 方向 | 一句话 |
|---|---|---|
| `assistantSend` | 出站 | 推送文本给个人助手（WeLink 应用号侧展示），可收该次发送的回执 |
| `assistantSubscribe` | 入站 | 订阅 WeLink 侧回复回来的消息（按 sessionId 匹配） |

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

## 3. 第三方接入约定

1. **全局位置订阅（自救约定）**：需要全量接收 WeLink 回复的第三方，把订阅写到**全局位置**（应用启动即注册——headless 模块/Runner 同级），而非页面挂载周期内——应用运行期间不存在未注册窗口。
2. **应用关闭/断连期间的消息不可达**：WS 不存在时消息帧从未到达客户端，任何客户端机制（包括订阅）都无法补收；仅服务端排队可解。
3. **会话投递**：全局 Runner 已处理 Design（`octo_make` / `octo_design`）和 Insight（`octo_insight`）。订阅者只观察这些消息，勿重复投递。Insight 回复须匹配原主会话及其 `folder`，带 `questionId` 的回复只用于回答尚未处理的问题。无会话上下文的普通消息沿用 Design 新建会话逻辑。其他 Agent 仍需自行订阅并投递。

## 4. Insight 产物自动推送

共用「云同步&推送」开关。个人助手激活后，仅归档本轮 AI 生成并已落盘到当前会话 `outputs/` 的 HTML、Markdown 交付件。扩展名按 Insight 的 `resolveOutputType` 识别。上传附件、内联预览和未完成的任务不参与自动归档。

复用 Design 的 `uploadPackage` 和 `getDecompressStatus`，正文先发，归档成功后逐条推送返回的 `path`。自动推送不调用手动分享的 `createShare`。

---

