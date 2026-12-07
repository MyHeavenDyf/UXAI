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
 * 协议判定全部抽成纯函数（classifyInitResult / classifySendResult / splitSendText 等）
 * 供单测；客户端状态为模块单例，由 PersonalAssistantRunner（octo.tsx RouterRoot 内）
 * 随开关 + 登录态启停，Make 页 idle 推送经 assistantSend 投递。
 */

// ── 协议纯函数（供单测） ─────────────────────────────────────────────────────

/** 内网固定部署地址（需求方确认硬编码） */
export const ASSISTANT_WS_BASE = "ws://10.68.114.211:3211"

export function assistantWsUrl(account: string): string {
  return `${ASSISTANT_WS_BASE}/ws?account=${encodeURIComponent(account)}`
}

/** send 帧 text 上限（服务端 TEXT_TOO_LONG 口径） */
export const ASSISTANT_SEND_TEXT_MAX = 4000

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

/** send 帧 ctx：会话 + 项目选择上下文（原样随 message 帧返回，服务端按 sessionId 判定分发） */
export type AssistantCtx = {
  sessionId: string
  sessionTitle: string
  agent: string
  project: string
  version: string
  folder: string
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

export type AssistantServiceOpts = {
  account: string
  mac: string
  /** init pending 时用默认浏览器打开 webUrl（desktop openLink / window.open 由调用方决定） */
  openWebUrl: (url: string) => void
  /** init 握手 error 帧（错误码 + 描述）：调用方 toast + 关开关 + stopAssistantService */
  onInitError: (error: string, msg: string) => void
  /** 个人助手下行 message：text + 原样回传的 ctx，调用方按 ctx.sessionId 分发到对应 session */
  onMessage: (text: string, ctx: Record<string, unknown>) => void
  /** WS 工厂（测试注入）；缺省 new WebSocket(url) */
  socketFactory?: (url: string) => WebSocket
}

type OutboundSend = { ctx: AssistantCtx; text: string; retries: number }

type AssistantState = {
  running: boolean
  ready: boolean
  account: string
  mac: string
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
}

const state: AssistantState = {
  running: false,
  ready: false,
  account: "",
  mac: "",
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
}

export function isAssistantServiceRunning(): boolean {
  return state.running
}

/** 启动个人助手服务（重复调用自动先停旧连接；登录态/开关由调用方判定） */
export function startAssistantService(opts: AssistantServiceOpts) {
  if (state.running) stopAssistantService()
  state.running = true
  state.ready = false
  state.account = opts.account
  state.mac = opts.mac
  state.opts = opts
  state.reconnectDelayMs = RECONNECT_BASE_MS
  state.outbound = []
  state.activeSend = undefined
  connect()
  startHeartbeat()
}

/** 停止服务（开关关闭 / 登出 / init 错误）：断连、清计时器、清待发队列 */
export function stopAssistantService() {
  state.running = false
  state.ready = false
  state.opts = undefined
  stopHeartbeat()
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
  cleanupSocket()
}

/**
 * 推送模型回复文本给个人助手：按 4000 字符预拆分多条 send 帧排队。
 * 服务未运行（开关关 / 未登录）返回 false 且丢弃——调用方应先判 isAssistantServiceRunning。
 */
export function assistantSend(ctx: AssistantCtx, text: string): boolean {
  if (!state.running) return false
  for (const chunk of splitSendText(text)) state.outbound.push({ ctx, text: chunk, retries: 0 })
  if (state.ready) pumpOutbound()
  return true
}

// ── 内部实现 ─────────────────────────────────────────────────────────────────

function connect() {
  if (!state.running) return
  cleanupSocket()
  state.ready = false
  state.webUrlOpened = false
  const url = assistantWsUrl(state.account)
  const socket = state.opts?.socketFactory?.(url) ?? new WebSocket(url)
  state.socket = socket
  state.socketListeners = new AbortController()
  const signal = state.socketListeners.signal
  socket.addEventListener("open", handleOpen, { signal })
  socket.addEventListener("message", handleMessage, { signal })
  socket.addEventListener("close", scheduleReconnect, { signal })
  socket.addEventListener("error", scheduleReconnect, { signal })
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

/** 主动重连（心跳丢失 / send_result 超时）：弃当前 socket，退避调度 connect */
function reconnectNow() {
  if (!state.running) return
  if (state.activeSend) {
    clearTimeout(state.activeSend.timer)
    state.activeSend = undefined
  }
  cleanupSocket()
  state.ready = false
  scheduleReconnect()
}

function scheduleReconnect() {
  if (!state.running || state.reconnectTimer) return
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
        reconnectNow()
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
    handleInitResult(classifyInitResult(frame))
    return
  }
  if (frame.type === "send_result") {
    handleSendResult(classifySendResult(frame))
    return
  }
  if (frame.type === "message") {
    const text = typeof frame.text === "string" ? frame.text : ""
    const ctx = frame.ctx && typeof frame.ctx === "object" ? (frame.ctx as Record<string, unknown>) : {}
    state.opts?.onMessage(text, ctx)
  }
  // 其余 type 忽略
}

function handleInitResult(result: InitResult) {
  if (result.kind === "ready") {
    state.ready = true
    pumpOutbound()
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
  if (result.kind === "error") {
    state.opts?.onInitError(result.error, result.msg)
    return
  }
  // unknown：畸形 init_result 忽略，不做终态处理
}

function handleSendResult(result: SendResult) {
  const active = state.activeSend
  if (!active || result.kind === "unknown") return // 无在途 send（迟到/重复/畸形响应）：忽略，挂起超时兜底
  clearTimeout(active.timer)
  state.activeSend = undefined
  if (result.kind === "ok") {
    pumpOutbound()
    return
  }
  if (result.error === "TEXT_TOO_LONG") {
    // 防御：预拆分后仍超长（服务端口径变化）→ 对半再拆重新排队
    const half = Math.max(1, Math.ceil(active.item.text.length / 2))
    const chunks = splitSendText(active.item.text, half)
    state.outbound.unshift(...chunks.map((text) => ({ ctx: active.item.ctx, text, retries: active.item.retries })))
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
    reconnectNow()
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
      reconnectNow()
    }, SEND_RESULT_TIMEOUT_MS),
  }
  socket.send(JSON.stringify(buildSendFrame(state.account, item.ctx, item.text)))
}
