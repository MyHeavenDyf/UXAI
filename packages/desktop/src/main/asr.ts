import { ipcMain, net } from "electron"
import type { WebContents } from "electron"
import { BrowserWindow } from "electron"
import WebSocket from "ws"
import { localStorageAuth } from "./windows"
import { activeUiplusToken } from "./auth-login"

export type AsrResultEvent =
  | { type: "transcript"; sn: number; sentenceType: number; text: string; translate?: string }
  | { type: "error"; code?: string; message: string; recoverable: boolean }
  | { type: "closed" }

type AsrSession = {
  ws: WebSocket
  sender: WebContents
  seq: number
  talkId?: string
  connected: boolean
  finished: boolean
  queued: Buffer[]
  startWaiters: Array<(result: { ok: boolean; error?: string }) => void>
}

let session: AsrSession | undefined

const envValue = (key: string) =>
  process.env[key] ?? (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[`MAIN_VITE_${key}`]

const CHANNEL_ENDPOINTS = {
  // 凭证请求携带 uiplustoken 与登录 Cookie,必须走 HTTPS,禁止明文 HTTP 传输
  beta: {
    credentialUrl: "https://octo-beta.hdesign.huawei.com/pipeline/rest.root/dtsOperate/token/dynamic",
    wssUrl: "wss://slt.his-beta.huawei.com/sltAsr/his/asr/reg",
  },
  prod: {
    credentialUrl: "https://octo.hdesign.huawei.com/pipeline/rest.root/dtsOperate/token/dynamic",
    wssUrl: "wss://api.translate.huawei.com/sltAsr/his/asr/reg",
  },
} as const

const authRefreshUrl = () => {
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}
  return process.env.OCTO_AUTH_TOKEN_REFRESH_URL ?? viteEnv.OCTO_AUTH_TOKEN_REFRESH_URL ?? ""
}

const asrChannel = () => {
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}
  const explicit = process.env.ASR_CHANNEL ?? process.env.OCTO_CHANNEL ?? viteEnv.OCTO_CHANNEL ?? viteEnv.MAIN_VITE_ASR_CHANNEL
  if (explicit) return explicit === "prod" ? "prod" : "beta"
  const refreshUrl = authRefreshUrl()
  if (refreshUrl) return refreshUrl.includes("beta") ? "beta" : "prod"
  return "beta"
}

const asrConfig = () => ({
  wssUrl: envValue("ASR_WSS_URL") ?? CHANNEL_ENDPOINTS[asrChannel()].wssUrl,
  srcLang: envValue("ASR_SRC_LANG") ?? "zh",
  targetLang: envValue("ASR_TARGET_LANG") ?? "zh",
})

const credentialUrl = () => {
  const explicit = envValue("ASR_CREDENTIAL_URL")
  if (explicit) return explicit
  const refreshUrl = authRefreshUrl()
  if (refreshUrl && URL.canParse(refreshUrl)) {
    // 凭证请求携带 Cookie/uiplustoken:即使刷新地址是 http,派生凭证接口也强制 https,禁止明文传输
    const origin = new URL(refreshUrl)
    origin.protocol = "https:"
    return `${origin.origin}/pipeline/rest.root/dtsOperate/token/dynamic`
  }
  return CHANNEL_ENDPOINTS[asrChannel()].credentialUrl
}

const credentialCache = { appId: "", token: "", fetchedAt: 0, identity: "" }

const decodeBasicUsername = (authorization: string) => {
  const encoded = authorization.replace(/^Basic\s+/i, "")
  const username = Buffer.from(encoded, "base64").toString("utf8").split(":", 1)[0] ?? ""
  return username && !username.includes(" ") ? username : ""
}

const resolveCredential = async (sender: WebContents): Promise<{ appId: string; token: string; error?: string }> => {
  const appId = envValue("ASR_APP_ID") ?? ""
  const token = envValue("ASR_TOKEN") ?? ""
  const url = credentialUrl()
  const win = BrowserWindow.fromWebContents(sender)
  const auth = win && !win.isDestroyed() ? await localStorageAuth(win).catch(() => null) : null
  const headers = new Headers({ accept: "application/json" })
  const liveToken = activeUiplusToken() ?? auth?.uiplusToken
  if (liveToken) headers.set("uiplustoken", liveToken)
  const jarCookies = win && !win.isDestroyed()
    ? await win.webContents.session.cookies.get({ url }).catch(() => [])
    : []
  const jarCookie = jarCookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ")
  const mergedCookie = [jarCookie, auth?.uiplusCookie ?? ""].filter(Boolean).join("; ")
  if (mergedCookie) headers.set("Cookie", mergedCookie)
  // 缓存按登录态隔离:uiplustoken / Cookie 任一变化(切账号、重新登录、token 刷新)即失效
  const identity = `${liveToken ?? ""}|${mergedCookie}`
  if (credentialCache.appId && credentialCache.token && credentialCache.identity === identity && Date.now() - credentialCache.fetchedAt < 60_000) {
    return { appId: credentialCache.appId, token: credentialCache.token }
  }
  const loginHint = liveToken ? "" : "未检测到登录态；"
  const response = await net.fetch(url, { headers, signal: AbortSignal.timeout(5000) }).catch(() => undefined)
  const payload = await response?.json().catch(() => undefined) as { content?: string; success?: boolean; errorCode?: number; errorMessage?: string | null } | undefined
  const fetchedToken = payload?.content ?? ""
  if (response?.ok && payload?.success && fetchedToken.startsWith("Basic ")) {
    const fetchedAppId = appId || decodeBasicUsername(fetchedToken)
    credentialCache.appId = fetchedAppId
    credentialCache.token = fetchedToken
    credentialCache.fetchedAt = Date.now()
    credentialCache.identity = identity
    return { appId: fetchedAppId, token: fetchedToken }
  }
  if (appId && token) return { appId, token }
  const detail = !response
    ? "凭证接口无法访问（网络不通或超时，请检查内网/VPN 与系统代理）"
    : !response.ok
      ? `凭证接口返回 HTTP ${response.status}`
      : `凭证接口拒绝（errorCode ${payload?.errorCode ?? "unknown"}${payload?.errorMessage ? "，" + payload.errorMessage : ""}）`
  return { appId, token, error: `${loginHint}${detail}` }
}

const asrErrorMessages: Record<string, string> = {
  "7001": "ASR 连接或引擎错误，请检查音频格式与 token",
  "7002": "切换语种失败",
  "7003": "请求参数错误，请检查 appid 与音频分片",
}

const emit = (state: AsrSession, event: AsrResultEvent) => {
  if (state.sender.isDestroyed()) return
  state.sender.send("asr-result", event)
}

const sendAudio = (state: AsrSession, audio: Buffer, end: number) => {
  if (state.ws.readyState !== WebSocket.OPEN) return
  state.seq += 1
  state.ws.send(
    JSON.stringify({
      msg_type: "audio",
      data: { audio_data: audio.toString("base64"), seq: state.seq, talk_id: state.talkId, end },
    }),
  )
}

const destroySession = (state: AsrSession, reason?: { ok: boolean; error?: string }) => {
  if (session === state) session = undefined
  if (reason) state.startWaiters.splice(0).forEach((resolve) => resolve(reason))
  try {
    state.ws.close()
  } catch {
    // noop
  }
}

const handleMessage = (state: AsrSession, text: string) => {
  const message = JSON.parse(text) as {
    msg_type?: string
    data?: { talk_id?: string; message?: string; sentence_type?: number; sn?: number; text?: string; translate?: string }
  }
  if (message.msg_type === "connected") {
    if (message.data?.talk_id) state.talkId = message.data.talk_id
    state.connected = true
    state.startWaiters.splice(0).forEach((resolve) => resolve({ ok: true }))
    state.queued.splice(0).forEach((buffer) => sendAudio(state, buffer, 0))
    return
  }
  if (message.msg_type === "text") {
    const data = message.data
    if (!data?.text?.trim()) return
    emit(state, { type: "transcript", sn: data.sn ?? 0, sentenceType: data.sentence_type ?? 0, text: data.text, translate: data.translate })
    return
  }
  if (message.msg_type === "error") {
    const code = message.data?.message ?? ""
    if (code === "7001") credentialCache.fetchedAt = 0
    const mapped = asrErrorMessages[code] ?? `语音识别服务错误(${code || "unknown"})`
    emit(state, { type: "error", code, message: mapped, recoverable: false })
    destroySession(state, { ok: false, error: mapped })
  }
}

export function registerAsrIpc() {
  // asr-start 串行化:并发调用可能都处于凭证获取阶段而各自创建 WebSocket,后建者覆盖全局
  // session 后前者成为孤儿连接;串行后第二个请求能看到第一个的会话状态
  let startChain: Promise<unknown> = Promise.resolve()
  const serializeStart = <T>(task: () => Promise<T>): Promise<T> => {
    const next = startChain.then(task, task)
    startChain = next.catch(() => undefined)
    return next
  }

  ipcMain.handle("asr-start", (event) =>
    serializeStart(async () => {
      const { appId, token, error } = await resolveCredential(event.sender)
      const { wssUrl, srcLang, targetLang } = asrConfig()
      if (!appId || !token) {
        return { ok: false, error: error ?? "获取语音识别凭证失败：请先登录，或配置 ASR_APP_ID/ASR_TOKEN" }
      }
      if (session) {
        if (session.sender.isDestroyed() || session.finished) destroySession(session)
        // 仅同一窗口复用活跃会话:跨窗口复用会导致转写事件仍发往原窗口,新窗口永远收不到结果
        else if (session.sender.id === event.sender.id) return { ok: true }
        else return { ok: false, error: "语音识别会话正被其他窗口使用，请先结束该窗口的听写" }
      }
      const url = `${wssUrl}?appid=${encodeURIComponent(appId)}&src_lang=${encodeURIComponent(srcLang)}&target_lang=${encodeURIComponent(targetLang)}`
      const ws = new WebSocket(url, { headers: { Authorization: token } })
      const state: AsrSession = { ws, sender: event.sender, seq: 0, connected: false, finished: false, queued: [], startWaiters: [] }
      session = state
      ws.on("message", (data) => {
        if (session === state) handleMessage(state, data.toString())
      })
      ws.on("close", () => {
        if (session !== state) return
        session = undefined
        state.startWaiters.splice(0).forEach((resolve) => resolve({ ok: false, error: "语音服务连接已断开" }))
        emit(state, { type: "closed" })
      })
      ws.on("error", () => {
        if (session !== state) return
        // 先通知 renderer(已连接场景 startWaiters 已清空,不 emit 前端将永远停在录音态)
        emit(state, { type: "error", code: "ws", message: "语音识别服务连接失败，请检查网络与鉴权配置", recoverable: false })
        destroySession(state, { ok: false, error: "语音识别服务连接失败，请检查网络与鉴权配置" })
      })
      setTimeout(() => {
        if (session === state && !state.connected) destroySession(state, { ok: false, error: "语音服务连接超时" })
      }, 10000)
      return await new Promise<{ ok: boolean; error?: string }>((resolve) => state.startWaiters.push(resolve))
    }))

  ipcMain.handle("asr-feed", (_event, chunk: ArrayBuffer) => {
    if (!session || session.finished) return
    const buffer = Buffer.from(chunk)
    if (session.connected) sendAudio(session, buffer, 0)
    else if (session.queued.length < 100) session.queued.push(buffer)
  })

  ipcMain.handle("asr-finish", (_event, chunk?: ArrayBuffer) => {
    if (!session || session.finished) return
    const state = session
    state.finished = true
    // Flush the last valid frame with end=1; if less than 40ms, pad with silence to 40ms; if there is no remainder, fall back to a pure 40ms silent ending.
    const tail = chunk ? Buffer.from(chunk) : Buffer.alloc(0)
    const audio = tail.length >= 1280 ? tail : Buffer.concat([tail, Buffer.alloc(1280 - tail.length)])
    if (state.connected) sendAudio(state, audio, 1)
    else state.queued.push(audio)
  })
}
