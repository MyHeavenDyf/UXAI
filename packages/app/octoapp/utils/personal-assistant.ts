/**
 * 个人助手 WebSocket 服务。
 *
 * 双向通信：JSON 文本帧，上行用 action 字段、下行用 type 字段。
 *
 * 上行帧：
 *   - init：{action:'init', account, mac}——连接建立后握手；pending 状态用默认浏览器
 *     打开 webUrl 等待服务端推送 ready，expired 重发 init，error 帧回调 onInitError
 *     （调用方 toast + 关开关 + stopAssistantService）
 *   - send：{action:'send', account, ctx, text}——模型回复推送给个人助手；text ≤ 4000
 *     字符（超长预拆分多条），send_result 按 code/error 处理（TEXT_TOO_LONG 再拆、
 *     ASSISTANT_NOT_CONNECTED 稍后重试、UNKNOWN 重连但**勿重发**）
 *   - ping：每 20s 一轮心跳；连续 2 轮无 pong 判异常重连（重连含完整 init 握手）
 *
 * 下行帧：init_result / send_result / message / pong。message（个人助手推送过来的消息）
 * 回调 onMessage，由调用方分发到 ctx.sessionId 对应的 session 发给模型。
 *
 * 协议判定全部抽成纯函数（classifyInitResult / classifySendResult / splitSendText /
 * classifyCreateResult / classifyCreateStatusResult 等）供单测；客户端状态为模块单例，
 * 由 PersonalAssistantRunner（octo.tsx RouterRoot 内）随开关 + 登录态启停，Make 页
 * idle 推送经公共接口 assistantSend 投递。
 * 公共接口两件套：assistantSend ctx 校验 + send_result 回执）与 assistantSubscribe（下行 message 订阅，注册表
 * 存活整个应用运行期——全局订阅跨服务重启有效）。
 */

import { createSignal, type Accessor } from "solid-js"
import { tracker } from "./tracker"

// ── 协议纯函数（供单测） ─────────────────────────────────────────────────────

/** 内网固定部署地址（需求方确认硬编码） */
export const ASSISTANT_WS_BASE = "wss://octo.hdesign.huawei.com/octo-welink-assist"

export function assistantWsUrl(account: string): string {
  return `${ASSISTANT_WS_BASE}/ws?account=${encodeURIComponent(account)}`
}

/** send 帧 text 上限（服务端 TEXT_TOO_LONG 口径） */
export const ASSISTANT_SEND_TEXT_MAX = 4000

/** 服务端 INVALID_PARAMS 口径：ctx 需为对象且 JSON 序列化 ≤2000 字符（客户端同口径预校验） */
export const ASSISTANT_CTX_MAX_CHARS = 2000

/** ctx 序列化（服务端口径预检）：循环引用等不可序列化 → undefined */
function serializeCtx(ctx: AssistantCtx): string | undefined {
  try {
    return JSON.stringify(ctx)
  } catch {
    return undefined
  }
}

/**
 * send 帧 text 拆分：每段 ≤max 字符；顺延 UTF-16 代理对边界（emoji/扩展字符
 * 不在中间截断成乱码）。空文本返回空数组（不发送）。
 */
export function splitSendText(text: string, max: number = ASSISTANT_SEND_TEXT_MAX): string[] {
  if (!text) return []
  if (text.length <= max) return [text]
  const chunks: string[] = []
  let from = 0
  while (from < text.length) {
    let end = Math.min(from + max, text.length)
    // 末位是高位代理 → 配对的低位代理在段外，顺延 1 保持字符完整
    if (end < text.length) {
      const prev = text.charCodeAt(end - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) end++
    }
    chunks.push(text.slice(from, end))
    from = end
  }
  return chunks
}

/** send 帧 ctx：会话 + 自定义上下文（原样随 message 帧返回，服务端按 sessionId 判定分发）。
 *  sessionId/sessionTitle/agent 为 §8 公共接口必校验字段；project/version/folder 为既有
 */
export type AssistantCtx = {
  sessionId: string
  sessionTitle: string
  agent: string
  project?: string
  version?: string
  folder?: string
  /** 机器 IPv4（需求 §send ctx）——连接层自动注入（assistantSend 缺失时补 state.ip），发送方无需传 */
  ip?: string
  [key: string]: unknown
}

export function buildInitFrame(account: string, mac: string) {
  return { action: "init", account, mac }
}

export function buildSendFrame(account: string, ctx: AssistantCtx, text: string) {
  return { action: "send", account, ctx, text }
}

export function buildPingFrame() {
  return { action: "ping" }
}

export type InitResult =
  | { kind: "ready" }
  | { kind: "pending"; webUrl: string }
  | { kind: "expired" }
  | { kind: "error"; error: string; msg: string }
  | { kind: "unknown" }

/**
 * init_result 分类（纯函数）：error 帧（INVALID_PARAMS / TRANS_NOT_CONFIGURED /
 * UNKOWN / CREATE_NOT_COMPLETED / 502 等）优先于 status；status ready|pending|expired
 * 按 webUrl 语义；非 init_result / 畸形帧 → unknown（调用方忽略，不做终态处理）。
 */
export function classifyInitResult(frame: Record<string, unknown> | null | undefined): InitResult {
  if (!frame || frame.type !== "init_result") return { kind: "unknown" }
  if (typeof frame.error === "string" && frame.error) {
    return { kind: "error", error: frame.error, msg: typeof frame.msg === "string" ? frame.msg : "" }
  }
  if (frame.status === "ready") return { kind: "ready" }
  if (frame.status === "pending") return { kind: "pending", webUrl: typeof frame.webUrl === "string" ? frame.webUrl : "" }
  if (frame.status === "expired") return { kind: "expired" }
  return { kind: "unknown" }
}

export type SendResult = { kind: "ok" } | { kind: "error"; error: string; msg: string } | { kind: "unknown" }

/** send_result 分类（纯函数）：code 200 → ok；error 帧按错误码处理；其余 unknown（忽略，挂起超时兜底） */
export function classifySendResult(frame: Record<string, unknown> | null | undefined): SendResult {
  if (!frame || frame.type !== "send_result") return { kind: "unknown" }
  if (frame.code === "200" || frame.code === 200) return { kind: "ok" }
  if (typeof frame.error === "string" && frame.error) {
    return { kind: "error", error: frame.error, msg: typeof frame.msg === "string" ? frame.msg : "" }
  }
  return { kind: "unknown" }
}

// ── §7 连接状态机协议（phase 驱动的创建/激活流程） ────────────────────────────

/** init_result 的 phase 字段：CREATE_PENDING(未创建助手) / ACTIVATE_PENDING(已创建未激活) / ACTIVE(已激活) */
export type AssistantPhase = "CREATE_PENDING" | "ACTIVATE_PENDING" | "ACTIVE"

/** 从 init_result 帧提取 phase（无字段/非法值 → undefined，调用方回退 status 语义） */
export function extractInitPhase(frame: Record<string, unknown> | null | undefined): AssistantPhase | undefined {
  const phase = frame?.phase
  if (phase === "CREATE_PENDING" || phase === "ACTIVATE_PENDING" || phase === "ACTIVE") return phase
  return undefined
}

export function buildCreateFrame(account: string, mac: string) {
  return { action: "create", account, mac }
}

export function buildCreateStatusFrame(account: string) {
  return { action: "create_status", account }
}

export function buildRegisterFrame(account: string) {
  return { action: "register", account }
}

export function buildUnbindFrame() {
  return { action: "unbind" }
}

/** create_result：二维码 + PC 链接 + 入口过期时间（缺字段帧返回 undefined，状态区保持旧数据） */
export function classifyCreateResult(
  frame: Record<string, unknown> | null | undefined,
): { pcUrl: string; expireTime: number; qrcodeDataUrl: string } | undefined {
  if (!frame || frame.type !== "create_result") return undefined
  const pcUrl = typeof frame.pcUrl === "string" ? frame.pcUrl : ""
  const qrcodeDataUrl = typeof frame.qrcodeDataUrl === "string" ? frame.qrcodeDataUrl : ""
  const expireTime = typeof frame.expireTime === "number" && Number.isFinite(frame.expireTime) ? frame.expireTime : 0
  if (!pcUrl && !qrcodeDataUrl) return undefined
  return { pcUrl, expireTime, qrcodeDataUrl }
}

export type CreateStatusResult =
  | { kind: "processing" }
  | { kind: "success" }
  | { kind: "expired" }
  | { kind: "error"; error: string }
  | { kind: "unknown" }

/**
 * create_status_result 分类（纯函数）：status 0/1 处理中继续轮询、2 成功、
 * 3 出错（关开关）；expired=true 二维码过期（关开关）；error 报错串（关开关）；
 * 其余 unknown（继续轮询直至 180s 上限）。
 */
export function classifyCreateStatusResult(
  frame: Record<string, unknown> | null | undefined,
): CreateStatusResult {
  if (!frame || frame.type !== "create_status_result") return { kind: "unknown" }
  if (frame.expired === true) return { kind: "expired" }
  if (typeof frame.error === "string" && frame.error) return { kind: "error", error: frame.error }
  if (frame.status === 0 || frame.status === 1) return { kind: "processing" }
  if (frame.status === 2) return { kind: "success" }
  if (frame.status === 3) return { kind: "error", error: "CREATE_STATUS_3" }
  return { kind: "unknown" }
}

/** 「在WeLink中给我发送消息」按钮（ACTIVE 态）发送的固定欢迎语文本 */
export const ASSISTANT_GREETING_TEXT = "您好！我是Octo Agent, 随时可以开始对话哦~"

/** unbind_result 分类（纯函数）*/
export function classifyUnbindResult(
  frame: Record<string, unknown> | null | undefined,
): { ok: boolean; msg: string } | undefined {
  if (!frame || frame.type !== "unbind_result") return undefined
  return { ok: frame.ok === true, msg: typeof frame.msg === "string" ? frame.msg : "" }
}

/** 登录账号：localStorage.userInfo.account（JSON）；缺失/格式异常返回空串 */
export function currentAccount(): string {
  try {
    const raw = localStorage.getItem("userInfo")
    if (!raw) return ""
    const account = (JSON.parse(raw) as { account?: unknown }).account
    return typeof account === "string" ? account : ""
  } catch {
    return ""
  }
}

function parseFrame(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "string") return undefined
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

// ── 客户端（模块单例） ────────────────────────────────────────────────────────

const HEARTBEAT_INTERVAL_MS = 20_000
const MAX_MISSED_PONGS = 2
const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 30_000
const SEND_RESULT_TIMEOUT_MS = 30_000
const SEND_RETRY_DELAY_MS = 30_000
const MAX_SEND_RETRIES = 5
const CREATE_STATUS_POLL_INTERVAL_MS = 2_000
const CREATE_STATUS_POLL_MAX_MS = 180_000

/**
 * [welink] 帧日志缓冲：**无开关、默认开启**——每条 WS 出站/入站帧无条件存入
 * `globalThis.__welinkLog` 数组（DevTools 直接读取 / JSON 导出），FIFO 上限
 * 1000 条丢最旧；条目在帧发送/接收当下用 new Date() 打时间戳。置新数组
 * （`__welinkLog = []`）即清空，下一条日志继续写入新数组。不打印控制台
 * （缓冲取代了原条件打印——常开会刷屏）。
 */
const WELINK_LOG_CAP = 1000
function welinkLog(tag: "→" | "←", frame: unknown) {
  const global = globalThis as Record<string, unknown>
  if (!Array.isArray(global.__welinkLog)) global.__welinkLog = []
  const buffer = global.__welinkLog as unknown[]
  buffer.push({ time: new Date().toISOString(), tag, frame })
  if (buffer.length > WELINK_LOG_CAP) buffer.splice(0, buffer.length - WELINK_LOG_CAP)
}

/**
 * - assistantSend 第三参：**这条 send 对应的 send_result 回执**
 *   含再拆/重试帧各自的后续回执
 */
export type AssistantSendReceipt = { ok: boolean; error?: string; msg?: string }

/** subscribe 回调入参：message 帧 + 真实发送时间（服务端 timestamp 字段，可能缺失） */
export type AssistantMessage = { text: string; ctx: Record<string, unknown>; timestamp?: string }

/**
 * agent 级分发 handler（裁决通道）：注册方获得该 agent 全部下行 message 的处置权——
 * Runner 查表命中即移交、不再干预（进会话/回填/丢弃由 handler 自决）。
 * 与 subscribe 的差别不在机制在契约：handler 独占裁决、subscribe 多播旁路观察。
 */
export type AssistantHandler = (message: AssistantMessage) => void | Promise<void>

/**
 * assistantSend 返回值（可辨识联合，通知调用方拒绝原因）：
 * - accepted: true——已受理入队（连接中/未激活期间同样受理，激活后自动冲刷）
 * - invalid_ctx——ctx 三必填（sessionId/sessionTitle/agent）缺失（伴随 console.warn）
 * - not_running——服务未运行（开关关 / 未登录 / 非 Electron 无 MAC / 启动竞态窗口）
 */
export type AssistantSendResult = { accepted: true } | { accepted: false; reason: "invalid_ctx" | "not_running" }

export type AssistantServiceOpts = {
  account: string
  mac: string
  /** 设备当前网卡 IPv4 地址（send 帧 ctx.ip 连接层注入——机器属性与 mac 同款经 opts 注入，
   *  模块保持纯净不直接碰 desktop API；拿不到传空串） */
  ip?: string
  /** init pending（旧流程兼容）时用默认浏览器打开 webUrl（desktop openLink / window.open 由调用方决定） */
  openWebUrl: (url: string) => void
  /** 激活链致命错误（init_result error 帧 / create_status 终态错误 status=3|expired|error）：
   *  调用方 toast + 关开关 + stopAssistantService（需求方语义：直接关闭开关） */
  onFatalError: (error: string, msg: string) => void
  /** 个人助手下行 message：text + 原样回传的 ctx + 真实发送时间（服务端 timestamp，可能缺失） */
  onMessage: (text: string, ctx: Record<string, unknown>, timestamp?: string) => void
  /** unbind_result 回调（「没有收到消息」解绑结果）*/
  onUnbindResult?: (ok: boolean, msg: string) => void
  /** WS 工厂（测试注入）；缺省 new WebSocket(url) */
  socketFactory?: (url: string) => WebSocket
}

type OutboundSend = { ctx: AssistantCtx; text: string; retries: number; onSendResult?: (receipt: AssistantSendReceipt) => void }

type AssistantState = {
  running: boolean
  ready: boolean
  account: string
  mac: string
  /** 设备 IPv4（send 帧 ctx.ip 注入源；启动时快照——运行期切网不热更） */
  ip: string
  opts: AssistantServiceOpts | undefined
  socket: WebSocket | undefined
  socketListeners: AbortController | undefined
  heartbeatTimer: ReturnType<typeof setInterval> | undefined
  awaitingPong: boolean
  missedPongs: number
  reconnectTimer: ReturnType<typeof setTimeout> | undefined
  reconnectDelayMs: number
  retryTimer: ReturnType<typeof setTimeout> | undefined
  outbound: OutboundSend[]
  activeSend: { item: OutboundSend; timer: ReturnType<typeof setTimeout> } | undefined
  webUrlOpened: boolean
  createStatusTimer: ReturnType<typeof setInterval> | undefined
  createStatusStartedAt: number
  /** message 帧订阅注册表（观察通道，多播旁路） */
  messageObservers: Map<string, Set<(message: AssistantMessage) => void>>
  /** agent 级分发注册表（裁决通道，独占——见 registerAssistantHandler） */
  agentHandlers: Map<string, AssistantHandler>
  pushedSessionIds: Set<string>
}

const state: AssistantState = {
  running: false,
  ready: false,
  account: "",
  mac: "",
  ip: "",
  opts: undefined,
  socket: undefined,
  socketListeners: undefined,
  heartbeatTimer: undefined,
  awaitingPong: false,
  missedPongs: 0,
  reconnectTimer: undefined,
  reconnectDelayMs: RECONNECT_BASE_MS,
  retryTimer: undefined,
  outbound: [],
  activeSend: undefined,
  webUrlOpened: false,
  createStatusTimer: undefined,
  createStatusStartedAt: 0,
  messageObservers: new Map(),
  agentHandlers: new Map(),
  pushedSessionIds: new Set(),
}

// ── §7 连接状态信号（设置页状态区渲染源；模块单例，Solid 响应式） ─────────────

/** "off"(开关关/未启动) | "connecting"(连接中) | CREATE_PENDING | ACTIVATE_PENDING | ACTIVE */
export type AssistantPhaseSignal = "off" | "connecting" | AssistantPhase
const [assistantPhase, setAssistantPhase] = createSignal<AssistantPhaseSignal>("off")
/** 当前连接/激活状态（设置页状态区按此三态渲染；off 时不显示状态区） */
export const readAssistantPhase: Accessor<AssistantPhaseSignal> = assistantPhase

/** create_result 数据（二维码图片 + PC 链接 + 过期时间），CREATE_PENDING 态状态区渲染用 */
export type AssistantCreateResult = { pcUrl: string; expireTime: number; qrcodeDataUrl: string }
const [assistantCreateResult, setAssistantCreateResult] = createSignal<AssistantCreateResult | undefined>(undefined)
export const readAssistantCreateResult: Accessor<AssistantCreateResult | undefined> = assistantCreateResult

export function isAssistantServiceRunning(): boolean {
  return state.running
}

/** 运行中服务的 account(未运行返回 undefined)——Runner 防误重启判定用
 *  (登录态抖动重估时,已在运行且账号相同则不重启) */
export function assistantRunningAccount(): string | undefined {
  return state.running ? state.account : undefined
}

/**
 * 出站 ctx.agent 映射:**octo_make / octo_design → "Design"**(需求方契约演进:
 * 最初示例 octo_design,后改为字面 "Design")。仅映射 send 帧的 ctx.agent 字段;
 * session.prompt/create 的 agent 参数(真实会话 agent)不映射。入站分发经
 * isMakeCtxAgent 同时接受 Design 与两个旧值(回声带映射后的 "Design";
 * 旧帧/未经映射的直发消息可能是 octo_make/octo_design)。
 */
export function mapCtxAgent(agent: string): string {
  return agent === "octo_make" || agent === "octo_design" ? "Design" : agent
}

/** 入站分发判定:Make 域 ctx.agent(回声兼容 Design/octo_make/octo_design 三值) */
export function isMakeCtxAgent(agent: string): boolean {
  return agent === "Design" || agent === "octo_make" || agent === "octo_design"
}

/** 启动个人助手服务（重复调用自动先停旧连接；登录态/开关由调用方判定） */
export function startAssistantService(opts: AssistantServiceOpts) {
  if (state.running) stopAssistantService()
  state.running = true
  state.ready = false
  state.account = opts.account
  state.mac = opts.mac
  state.ip = opts.ip ?? ""
  state.opts = opts
  state.reconnectDelayMs = RECONNECT_BASE_MS
  state.outbound = []
  state.activeSend = undefined
  setAssistantCreateResult(undefined)
  setAssistantPhase("connecting")
  connect()
  startHeartbeat()
}

/** 停止服务（开关关闭 / 登出 / 激活链致命错误）：断连、清计时器、清待发队列。
 *  **不清 subscribe 注册表**——生命周期为整个应用运行期，全局订阅跨服务重启有效 */
export function stopAssistantService() {
  state.running = false
  state.ready = false
  state.opts = undefined
  stopHeartbeat()
  stopCreateStatusPoll()
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = undefined
  }
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = undefined
  }
  if (state.activeSend) {
    clearTimeout(state.activeSend.timer)
    state.activeSend = undefined
  }
  state.outbound = []
  state.pushedSessionIds.clear()
  setAssistantCreateResult(undefined)
  setAssistantPhase("off")
  cleanupSocket()
}

/**
 * §8 公共接口（出站）：推送模型回复文本给个人助手（按 4000 字符预拆分多条 send 帧排队）。
 *
 * - ctx 必校验：sessionId / sessionTitle / agent 三属性任一为空 → console.warn + `{accepted:false, reason:"invalid_ctx"}`
 * - ctx 序列化预校验（服务端 INVALID_PARAMS 口径）：不可序列化（循环引用等）或 >2000 字符 → 同 invalid_ctx 本地拒绝
 */
export function assistantSend(
  ctx: AssistantCtx,
  text: string,
  onSendResult?: (receipt: AssistantSendReceipt) => void,
): AssistantSendResult {
  if (!ctx.sessionId || !ctx.sessionTitle || !ctx.agent) {
    console.warn("[assistant] assistantSend ctx 缺少必填属性（sessionId/sessionTitle/agent），已拒绝", {
      sessionId: ctx.sessionId,
      sessionTitle: ctx.sessionTitle,
      agent: ctx.agent,
    })
    return { accepted: false, reason: "invalid_ctx" }
  }
  // 机器属性注入（需求 §send ctx：ip = 当前机器 IP 地址——与 account/mac 同类，属
  // 连接层职责而非域职责，故在 §8 层统一补齐：所有域的 ctx（Make/Insight/greet）自动
  // 获得、域侧零改动零遗漏）。发送方显式带了 ip 则尊重不覆盖；注入在序列化预校验
  // 之前——2000 字符预算核算含 ip。
  const sendCtx = ctx.ip === undefined ? { ...ctx, ip: state.ip } : ctx
  // 服务端 INVALID_PARAMS 口径预校验：ctx 序列化超 2000 字符服务端必拒——本地提前拒绝
  const serializedCtx = serializeCtx(sendCtx)
  if (serializedCtx === undefined || serializedCtx.length > ASSISTANT_CTX_MAX_CHARS) {
    console.warn("[assistant] assistantSend ctx 非法（不可序列化或序列化超 2000 字符），已拒绝", {
      size: serializedCtx?.length,
    })
    return { accepted: false, reason: "invalid_ctx" }
  }
  if (!state.running) return { accepted: false, reason: "not_running" }

  if (sendCtx.sessionId) state.pushedSessionIds.add(sendCtx.sessionId)
  for (const chunk of splitSendText(text)) state.outbound.push({ ctx: sendCtx, text: chunk, retries: 0, onSendResult })
  if (state.ready) pumpOutbound()
  return { accepted: true }
}

/** 本服务生命周期内推送过的会话 */
export function isSessionPushedByService(sessionId: string): boolean {
  return state.pushedSessionIds.has(sessionId)
}

/**
 * §8 公共接口（入站）：订阅 ctx.sessionId 匹配的下行 message 帧（message 观察的唯一入口）。
 *
 * - 注册表按 (sessionId, 回调函数) Set 去重；**生命周期 = 整个应用运行期**——
 */
export function assistantSubscribe(sessionId: string, onMessage: (message: AssistantMessage) => void): () => void {
  if (typeof onMessage !== "function") return () => {}
  const set = state.messageObservers.get(sessionId) ?? new Set()
  set.add(onMessage)
  state.messageObservers.set(sessionId, set)
  return () => {
    const observers = state.messageObservers.get(sessionId)
    if (!observers) return
    observers.delete(onMessage)
    if (observers.size === 0) state.messageObservers.delete(sessionId)
  }
}

/**
 * §8 补充：注册 agent 级分发 handler——各域（Make/Insight/…）向分发中枢认领自己
 * agent 的下行 message 裁决权，**无需改 Runner 源码**。
 *
 * - **独占**：任一键已被注册 → console.warn + 返回 false（防同一回复被两域双投递/
 *   双推送——双投递是运行期静默 bug，注册期报错把它提前暴露）；成功返回 unreg 函数
 * - 多值键：注册签名接受数组（Make 域的 "Design"/"octo_make"/"octo_design" 历史兼容）
 * - 生命周期 = 应用运行期：注册表独立于 WS 连接（stopAssistantService 不清空），
 *   重连后消息继续流入；unreg 供 headless 桥 remount 时 cleanup 旧注册再重注册
 * - handler 收到完整 message（text/ctx/timestamp），异常由 Runner 捕获不影响通道
 * - 未注册 agent 由 Runner 默认丢弃（既有语义）
 */
export function registerAssistantHandler(agents: string | string[], handler: AssistantHandler): false | (() => void) {
  if (typeof handler !== "function") return false
  const keys = Array.isArray(agents) ? agents : [agents]
  if (keys.some((a) => state.agentHandlers.has(a))) {
    console.warn("[assistant] registerAssistantHandler 拒绝：agent 已注册（独占，防双投递）", keys)
    return false
  }
  for (const a of keys) state.agentHandlers.set(a, handler)
  return () => {
    for (const a of keys) {
      // 身份校验：只清自己注册的条目（桥 remount 竞态下不误清后注册者的所有权）
      if (state.agentHandlers.get(a) === handler) state.agentHandlers.delete(a)
    }
  }
}

/** 分发查表（Runner 一级路由用）：命中 = 该 agent 有注册的裁决方。 */
export function assistantHandlerFor(agent: string): AssistantHandler | undefined {
  return state.agentHandlers.get(agent)
}

/**
 * 「在WeLink中给我发送消息」按钮：发送固定欢迎语（§7）。
 */
export function assistantGreet(): boolean {
  if (!state.running) return false
  state.outbound.push({
    ctx: { sessionId: "", sessionTitle: "", agent: mapCtxAgent("octo_make") },
    text: ASSISTANT_GREETING_TEXT,
    retries: 0,
  })
  if (state.ready) pumpOutbound()
  return true
}

/**
 * 「没有收到消息」入口。
 */
export function assistantUnbind(): boolean {
  if (!state.running) return false
  const socket = state.socket
  if (!socket || socket.readyState !== WebSocket.OPEN) return false
  socket.send(JSON.stringify(buildUnbindFrame()))
  return true
}

// ── 内部实现 ─────────────────────────────────────────────────────────────────

function connect() {
  if (!state.running) return
  cleanupSocket()
  state.ready = false
  state.webUrlOpened = false
  stopCreateStatusPoll()
  setAssistantPhase("connecting")
  const url = assistantWsUrl(state.account)
  const socket = state.opts?.socketFactory?.(url) ?? new WebSocket(url)
  state.socket = socket
  state.socketListeners = new AbortController()
  const signal = state.socketListeners.signal
  socket.addEventListener("open", handleOpen, { signal })
  socket.addEventListener("message", handleMessage, { signal })
  socket.addEventListener("close", () => scheduleReconnect("socket"), { signal })
  socket.addEventListener("error", () => scheduleReconnect("socket"), { signal })
}

function cleanupSocket() {
  state.socketListeners?.abort()
  state.socketListeners = undefined
  state.socket?.close()
  state.socket = undefined
}

function sendRaw(frame: unknown) {
  const socket = state.socket
  if (!socket || socket.readyState !== WebSocket.OPEN) return
  socket.send(JSON.stringify(frame))
}

function handleOpen() {
  // 新连接重置心跳与退避；init 握手开始
  state.reconnectDelayMs = RECONNECT_BASE_MS
  state.awaitingPong = false
  state.missedPongs = 0
  sendRaw(buildInitFrame(state.account, state.mac))
}

/** 主动重连（心跳丢失 / send_result 超时 / UNKNOWN）：弃当前 socket，退避调度 connect */
function reconnectNow(reason: "heartbeat" | "send-timeout" | "unknown") {
  if (!state.running) return
  if (state.activeSend) {
    clearTimeout(state.activeSend.timer)
    state.activeSend = undefined
  }
  cleanupSocket()
  state.ready = false
  scheduleReconnect(reason)
}

function scheduleReconnect(reason: string) {
  if (!state.running || state.reconnectTimer) return
  tracker.interaction({ module: "design", name: "assistant-reconnect", extend: JSON.stringify({ reason }) })
  const delay = state.reconnectDelayMs
  state.reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_MS)
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = undefined
    connect()
  }, delay)
}

function startHeartbeat() {
  stopHeartbeat()
  state.heartbeatTimer = setInterval(() => {
    const socket = state.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    // 上一轮 ping 未收 pong → 计一次；连续 2 轮丢失判异常重连
    if (state.awaitingPong) {
      state.missedPongs++
      if (state.missedPongs >= MAX_MISSED_PONGS) {
        console.warn("[assistant] 心跳连续丢失，重连")
        state.missedPongs = 0
        state.awaitingPong = false
        reconnectNow("heartbeat")
        return
      }
    }
    state.awaitingPong = true
    socket.send(JSON.stringify(buildPingFrame()))
  }, HEARTBEAT_INTERVAL_MS)
}

function stopHeartbeat() {
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer)
  state.heartbeatTimer = undefined
}

function handleMessage(event: MessageEvent) {
  const frame = parseFrame(event.data)
  if (!frame) return
  if (frame.type === "pong") {
    state.awaitingPong = false
    state.missedPongs = 0
    return
  }
  if (frame.type === "init_result") {
    handleInitResult(classifyInitResult(frame), extractInitPhase(frame))
    return
  }
  if (frame.type === "send_result") {
    handleSendResult(classifySendResult(frame))
    return
  }
  if (frame.type === "create_result") {
    const result = classifyCreateResult(frame)
    if (!result) return
    setAssistantCreateResult(result)
    startCreateStatusPoll()
    return
  }
  if (frame.type === "create_status_result") {
    handleCreateStatusResult(classifyCreateStatusResult(frame))
    return
  }
  if (frame.type === "unbind_result") {
    const result = classifyUnbindResult(frame)
    if (result) state.opts?.onUnbindResult?.(result.ok, result.msg)
    return
  }
  if (frame.type === "message") {
    const text = typeof frame.text === "string" ? frame.text : ""
    const ctx = frame.ctx && typeof frame.ctx === "object" ? (frame.ctx as Record<string, unknown>) : {}
    const timestamp = typeof frame.timestamp === "string" ? frame.timestamp : undefined
    welinkLog("←", frame)
    state.opts?.onMessage(text, ctx, timestamp)
    broadcastMessageEvent(text, ctx, timestamp)
  }
  // 其余 type 忽略
}

function handleInitResult(result: InitResult, phase: AssistantPhase | undefined) {
  if (result.kind === "error") {
    state.opts?.onFatalError(result.error, result.msg)
    return
  }
  if (phase === "CREATE_PENDING") {
    enterCreatePending()
    return
  }
  if (phase === "ACTIVATE_PENDING") {
    enterActivatePending()
    return
  }
  if (phase === "ACTIVE" || result.kind === "ready") {
    enterActive()
    return
  }
  if (result.kind === "pending") {
    // 用默认浏览器打开 webUrl 让用户完成操作，等服务端推送 init_result(ready)
    // （同一次连接多个 pending 帧只开一次）
    if (!state.webUrlOpened && result.webUrl) {
      state.webUrlOpened = true
      state.opts?.openWebUrl(result.webUrl)
    }
    return
  }
  if (result.kind === "expired") {
    // init 过期 → 重发 init 帧（同连接）
    sendRaw(buildInitFrame(state.account, state.mac))
    return
  }
  // unknown：畸形 init_result 忽略，不做终态处理
}

/** CREATE_PENDING：发起创建（create 帧）。ready 复位 */
function enterCreatePending() {
  if (assistantPhase() === "CREATE_PENDING") return
  state.ready = false
  setAssistantPhase("CREATE_PENDING")
  sendRaw(buildCreateFrame(state.account, state.mac))
}

/** ACTIVATE_PENDING：发起绑定（register 帧）*/
function enterActivatePending() {
  stopCreateStatusPoll()
  if (assistantPhase() === "ACTIVATE_PENDING") return
  state.ready = false
  setAssistantPhase("ACTIVATE_PENDING")
  sendRaw(buildRegisterFrame(state.account))
}

/** ACTIVE：就绪，冲刷待发队列（回复推送/欢迎语此前排队等待） */
function enterActive() {
  stopCreateStatusPoll()
  setAssistantPhase("ACTIVE")
  state.ready = true
  pumpOutbound()
}

/**
 * create_status 轮询（2s 间隔，180s 上限）
 */
function startCreateStatusPoll() {
  stopCreateStatusPoll()
  state.createStatusStartedAt = Date.now()
  state.createStatusTimer = setInterval(() => {
    if (Date.now() - state.createStatusStartedAt >= CREATE_STATUS_POLL_MAX_MS) {
      console.warn("[assistant] create_status 轮询超 180s，停止（等待服务端 init_result 兜底）")
      stopCreateStatusPoll()
      return
    }
    sendRaw(buildCreateStatusFrame(state.account))
  }, CREATE_STATUS_POLL_INTERVAL_MS)
}

function stopCreateStatusPoll() {
  if (state.createStatusTimer) clearInterval(state.createStatusTimer)
  state.createStatusTimer = undefined
}

function handleCreateStatusResult(result: CreateStatusResult) {
  if (state.createStatusTimer === undefined) return // 未在轮询中（迟到/重复响应）：忽略
  if (result.kind === "processing" || result.kind === "unknown") return
  stopCreateStatusPoll()
  if (result.kind === "success") {
    enterActivatePending()
    return
  }
  if (result.kind === "expired") {
    state.opts?.onFatalError("QR_EXPIRED", "二维码已过期")
    return
  }
  state.opts?.onFatalError(result.error, "创建个人助手失败")
}

function broadcastMessageEvent(text: string, ctx: Record<string, unknown>, timestamp?: string) {
  const sessionId = typeof ctx.sessionId === "string" ? ctx.sessionId : ""
  const observers = state.messageObservers.get(sessionId)
  if (!observers) return
  for (const observer of observers) {
    try {
      observer({ text, ctx, timestamp })
    } catch (err) {
      console.warn("[assistant] message observer 回调异常", { err })
    }
  }
}

function handleSendResult(result: SendResult) {
  const active = state.activeSend
  if (!active || result.kind === "unknown") return // 无在途 send（迟到/重复/畸形响应）：忽略，挂起超时兜底
  clearTimeout(active.timer)
  state.activeSend = undefined
  if (result.kind === "ok") {
    active.item.onSendResult?.({ ok: true })
    pumpOutbound()
    return
  }
  active.item.onSendResult?.({ ok: false, error: result.error, msg: result.msg })
  tracker.interaction({
    module: "design",
    name: "assistant-send-fail",
    extend: JSON.stringify({ error: result.error, msg: (result.msg ?? "").slice(0, 100) }),
  })
  if (result.error === "TEXT_TOO_LONG") {
    // 防御：预拆分后仍超长（服务端口径变化）→ 对半再拆重新排队
    const half = Math.max(1, Math.ceil(active.item.text.length / 2))
    const chunks = splitSendText(active.item.text, half)
    state.outbound.unshift(
      ...chunks.map((text) => ({ ctx: active.item.ctx, text, retries: active.item.retries, onSendResult: active.item.onSendResult })),
    )
    pumpOutbound()
    return
  }
  if (result.error === "ASSISTANT_NOT_CONNECTED") {
    // 助手不在线，稍后重试（有上限，超限丢弃）
    if (active.item.retries < MAX_SEND_RETRIES) {
      state.outbound.unshift({ ...active.item, retries: active.item.retries + 1 })
      if (state.retryTimer) clearTimeout(state.retryTimer)
      state.retryTimer = setTimeout(pumpOutbound, SEND_RETRY_DELAY_MS)
    } else {
      console.warn("[assistant] send 重试超限，丢弃", { text: active.item.text.slice(0, 50) })
    }
    return
  }
  if (result.error === "UNKNOWN") {
    // 发送超时 → 重连，勿重发（需求方明确）
    console.warn("[assistant] send_result UNKNOWN，重连（不重发）")
    reconnectNow("unknown")
    return
  }
  // INVALID_PARAMS / ACCOUNT_MISMATCH / 502：丢弃 + 记录
  console.warn("[assistant] send 失败，丢弃", { error: result.error, msg: result.msg })
}

/** 逐帧串行发送（send_result 无关联 id，一条在途确认后再发下一条） */
function pumpOutbound() {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = undefined
  }
  const item = state.outbound.shift()
  if (!item || !state.running) return
  const socket = state.socket
  if (!state.ready || !socket || socket.readyState !== WebSocket.OPEN) {
    state.outbound.unshift(item)
    return
  }
  state.activeSend = {
    item,
    timer: setTimeout(() => {
      // send_result 未按期到达 → 按发送超时处理：重连、不重发
      console.warn("[assistant] send_result 超时，重连（不重发）")
      state.activeSend = undefined
      reconnectNow("send-timeout")
    }, SEND_RESULT_TIMEOUT_MS),
  }
  const frame = buildSendFrame(state.account, item.ctx, item.text)
  welinkLog("→", frame)
  socket.send(JSON.stringify(frame))
}
