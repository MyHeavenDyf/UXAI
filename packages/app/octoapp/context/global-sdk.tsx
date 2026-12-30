import { octoWarn } from "@/utils/octo-log"
import type { Event } from "@opencode-ai/sdk/v2/client"
import { createSimpleContext } from "@opencode-ai/ui/context"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { makeEventListener } from "@solid-primitives/event-listener"
import { batch, createSignal, onCleanup, onMount } from "solid-js"
import z from "zod"
import { createSdkForServer } from "@/utils/server"
import { setServerAuth } from "@/utils/headers"
import { markSSEAlive } from "@/utils/sse-liveness"
import { useLanguage } from "./language"
import { usePlatform } from "./platform"
import { ServerConnection, useServer } from "./server"
import { createPerfLogger, disposePerfLogger, perfConnectionKey, PERF_PREFIX } from "@/utils/perf-log"
import { startLongTaskMonitor } from "@/utils/long-task"
import { showToast } from "@opencode-ai/ui/toast"
import { SubmitReceipts } from "./submit-receipt"

const abortError = z.object({
  name: z.literal("AbortError"),
})

import {
  createEventStreamAlerts,
  createEventStreamResume,
  eventStreamText,
  type EventStreamAlert,
} from "./event-stream"

export * from "./event-stream"

export const { use: useGlobalSDK, provider: GlobalSDKProvider } = createSimpleContext({
  name: "GlobalSDK",
  init: () => {
    const language = useLanguage()
    const server = useServer()
    const platform = usePlatform()
    const abort = new AbortController()

    const eventFetch = (() => {
      if (!platform.fetch || !server.current) return
      try {
        const url = new URL(server.current.http.url)
        const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1"
        if (url.protocol === "http:" && !loopback) return platform.fetch
      } catch {
        return
      }
    })()

    const currentServer = server.current
    if (!currentServer) throw new Error(language.t("error.globalSDK.noServerAvailable"))
    setServerAuth(currentServer.http)
    // SSE 判活按服务器隔离:本事件流连接的目标服务器 key(health 轮询据此让路)。
    const sseServerKey = ServerConnection.key(currentServer)

    const eventSdk = createSdkForServer({
      signal: abort.signal,
      fetch: eventFetch,
      server: currentServer.http,
    })
    const perf = createPerfLogger(eventSdk, { identity: perfConnectionKey(currentServer.http) })
    const stopLongTaskMonitor = startLongTaskMonitor(perf)
    const alerts = createEventStreamAlerts()
    const resume = createEventStreamResume()
    const notify = (alert: EventStreamAlert | undefined) => {
      if (!alert) return
      showToast({
        title: eventStreamText(alert.key, language.locale()).replace("{{error}}", String(alert.params?.error ?? "")),
        variant: alert.variant,
        duration: alert.variant === "error" ? 8_000 : 4_000,
      })
    }
    const emitter = createGlobalEmitter<{
      [key: string]: Event
    }>()

    type Queued = { directory: string; payload: Event }
    const FLUSH_FRAME_MS = 16
    const STREAM_YIELD_MS = 8
    // 单一重连循环：有上限的指数退避 + 全抖动，避免多 renderer 同时重连惊群。
    // 上一版外层固定 250ms、SDK 内层 3s→30s 无限重试，两层节奏不一致且无抖动。
    const RECONNECT_BASE_MS = 500
    const RECONNECT_MAX_MS = 30_000
    const MAX_CONSECUTIVE_FAILURES = 8
    // 连接生命周期信号：断连 / 心跳超时 / 重连中都会置为 false，
    // 订阅方（模型状态等）据此立即失效，而不是继续展示陈旧数据。
    const [connected, setConnected] = createSignal(false)

    let queue: Queued[] = []
    let buffer: Queued[] = []
    const coalesced = new Map<string, number>()
    const staleDeltas = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = 0
    let streamConnectionId = ""
    let consecutiveFailures = 0

    const backoffMs = (failures: number) => {
      const base = Math.min(RECONNECT_BASE_MS * 2 ** Math.max(0, failures - 1), RECONNECT_MAX_MS)
      return Math.round(base * (0.5 + Math.random() * 0.5))
    }

    const deltaKey = (directory: string, messageID: string, partID: string) => `${directory}:${messageID}:${partID}`

    const key = (directory: string, payload: Event) => {
      if (payload.type === "session.status") return `session.status:${directory}:${payload.properties.sessionID}`
      if (payload.type === "lsp.updated") return `lsp.updated:${directory}`
      if (payload.type === "message.part.updated") {
        const part = payload.properties.part
        return `message.part.updated:${directory}:${part.messageID}:${part.id}`
      }
    }

    const flush = () => {
      if (timer) clearTimeout(timer)
      timer = undefined

      if (queue.length === 0) return

      const events = queue
      const skip = staleDeltas.size > 0 ? new Set(staleDeltas) : undefined
      queue = buffer
      buffer = events
      queue.length = 0
      coalesced.clear()
      staleDeltas.clear()

      last = Date.now()
      batch(() => {
        for (const event of events) {
          if (skip && event.payload.type === "message.part.delta") {
            const props = event.payload.properties
            if (skip.has(deltaKey(event.directory, props.messageID, props.partID))) continue
          }
          const dispatchStartedAt = performance.now()
          emitter.emit(event.directory, event.payload)
          const dispatchMs = Math.round((performance.now() - dispatchStartedAt) * 10) / 10
          if (dispatchMs > 100) {
            perf.warn(PERF_PREFIX.slow, "sse.dispatch", {
              connectionId: streamConnectionId || "-",
              eventType: event.payload.type,
              durationMs: dispatchMs,
            })
          }
        }
      })

      buffer.length = 0
    }

    const schedule = () => {
      if (timer) return
      const elapsed = Date.now() - last
      timer = setTimeout(flush, Math.max(0, FLUSH_FRAME_MS - elapsed))
    }

    let streamErrorLogged = false
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
    const aborted = (error: unknown) => abortError.safeParse(error).success

    let attempt: AbortController | undefined
    let run: Promise<void> | undefined
    let started = false
    // 每次 start/stop 递增。旧循环靠它判定自己已失效，避免 stop→start 后
    // 旧循环看到 started=true 继续重连、两个循环并存。
    let generation = 0
    let cancelBackoff: (() => void) | undefined
    const HEARTBEAT_TIMEOUT_MS = 15_000
    // 连接稳定判定：持续时间足够且确实收到过心跳/业务事件，才重置失败计数。
    // 之前只要收到 server.connected 就清零，导致「建连后立刻断开」仍以 250~500ms 快速重连。
    const STABLE_CONNECTION_MS = 30_000
    let lastEventAt = Date.now()
    let heartbeat: ReturnType<typeof setTimeout> | undefined
    let watchdogTripped = false
    const resetHeartbeat = () => {
      lastEventAt = Date.now()
      if (heartbeat) clearTimeout(heartbeat)
      heartbeat = setTimeout(() => {
        watchdogTripped = true
        attempt?.abort()
      }, HEARTBEAT_TIMEOUT_MS)
    }
    const clearHeartbeat = () => {
      if (!heartbeat) return
      clearTimeout(heartbeat)
      heartbeat = undefined
    }

    const start = () => {
      if (started) {
        octoWarn("[global-sdk] event.start() called but already started")
        return run
      }
      started = true
      const myGeneration = ++generation
      // 显式重新启动视为一次新的连接尝试，不继承上一轮的失败计数。
      consecutiveFailures = 0
      // stop() 不 await 旧循环，直接 start() 会出现两个 while 循环并存。
      // 这里先等上一轮 run 收敛；旧循环同时靠 generation 判定自己已失效。
      const previous = run
      run = (async () => {
        if (previous) await previous.catch(() => {})
        let connectSeq = 0
        while (!abort.signal.aborted && started && generation === myGeneration) {
          const localAttempt = new AbortController()
          attempt = localAttempt
          lastEventAt = Date.now()
          watchdogTripped = false
          const connectStartedAt = performance.now()
          let connectionId: string = crypto.randomUUID()
          const attemptNo = ++connectSeq
          let eventCount = 0
          let heartbeats = 0
          let firstFrameLogged = false
          let firstBusinessLogged = false
          let closeReason = "stream-end"
          const onAbort = () => {
            localAttempt.abort()
          }
          abort.signal.addEventListener("abort", onAbort)
          try {
            const events = await eventSdk.global.event({
              signal: localAttempt.signal,
              // 关闭 SDK 内部无限重试，由外层循环统一负责退避与抖动。
              sseMaxRetryAttempts: 1,
              onSseEvent: (event) => resume.record(event.id),
              ...(resume.headers() ? { headers: resume.headers() } : {}),
              onSseError: (error) => {
                if (aborted(error)) return
                if (streamErrorLogged) return
                streamErrorLogged = true
                console.error("[global-sdk] event stream error", {
                  url: currentServer.http.url,
                  fetch: eventFetch ? "platform" : "webview",
                  error,
                })
              },
            })
            let yielded = Date.now()
            // 建连只启动 watchdog,不判活:「连上但无帧」的服务端停摆要靠 HTTP 探测发现。
            resetHeartbeat()
            for await (const event of events.stream) {
              resetHeartbeat()
              // 实际数据帧(含心跳)到达 = 该服务器确定活着:health 轮询据此让路。
              markSSEAlive(sseServerKey)
              streamErrorLogged = false
              eventCount++
              const type: string = event.payload.type
              if (type === "server.heartbeat") heartbeats++
              if (type === "server.connected") {
                const props = (event.payload as { properties?: { connectionId?: unknown } }).properties
                const serverId = props?.connectionId
                if (typeof serverId === "string" && serverId) connectionId = serverId
                streamConnectionId = connectionId
                notify(alerts.connected())
                setConnected(true)
                // 不在这里清零 consecutiveFailures：建连后立刻断开仍应累计失败次数。
                if (!firstFrameLogged) {
                  firstFrameLogged = true
                  perf.info(PERF_PREFIX.sseEvent, "connect.first_frame", {
                    connectionId,
                    attempt: attemptNo,
                    firstFrameMs: Math.round((performance.now() - connectStartedAt) * 10) / 10,
                  })
                }
              } else if (
                !firstBusinessLogged &&
                type !== "server.heartbeat" &&
                type !== "server.instance.disposed" &&
                type !== "sync"
              ) {
                firstBusinessLogged = true
                perf.info(PERF_PREFIX.sseEvent, "connect.first_business_event", {
                  connectionId,
                  attempt: attemptNo,
                  eventType: type,
                  firstEventMs: Math.round((performance.now() - connectStartedAt) * 10) / 10,
                  eventSeq: eventCount,
                })
              }
              const directory = event.directory ?? "global"
              if (event.payload.type === "sync") {
                continue
              }

              const payload = event.payload as Event

              const k = key(directory, payload)
              if (k) {
                const i = coalesced.get(k)
                if (i !== undefined) {
                  queue[i] = { directory, payload }
                  if (payload.type === "message.part.updated") {
                    const part = payload.properties.part
                    staleDeltas.add(deltaKey(directory, part.messageID, part.id))
                  }
                  continue
                }
                coalesced.set(k, queue.length)
              }
              queue.push({ directory, payload })
              schedule()

              if (Date.now() - yielded < STREAM_YIELD_MS) continue
              yielded = Date.now()
              await wait(0)
            }
          } catch (error) {
            closeReason = aborted(error) ? "aborted" : "error"
            if (!aborted(error)) {
              perf.warn(PERF_PREFIX.sseEvent, "connect.error", {
                connectionId,
                attempt: attemptNo,
                eventCount,
                heartbeats,
                lifetimeMs: Math.round((performance.now() - connectStartedAt) * 10) / 10,
                error: String(error),
              })
            }
            if (!aborted(error) && !streamErrorLogged) {
              streamErrorLogged = true
              console.error("[global-sdk] event stream failed", {
                url: currentServer.http.url,
                fetch: eventFetch ? "platform" : "webview",
                error,
              })
            }
            console.error("[global-sdk] event stream catch block:", error)
          } finally {
            abort.signal.removeEventListener("abort", onAbort)
            // 只清理自己这一代的 attempt，避免旧循环的 finally 清掉新循环的连接。
            if (attempt === localAttempt) attempt = undefined
            clearHeartbeat()
            setConnected(false)
            if (watchdogTripped) closeReason = "heartbeat-timeout"
            const lifetimeMs = Math.round((performance.now() - connectStartedAt) * 10) / 10
            perf.info(PERF_PREFIX.sseEvent, "connect.close", {
              connectionId,
              attempt: attemptNo,
              eventCount,
              heartbeats,
              closeReason,
              consecutiveFailures,
              lifetimeMs,
            })
            // 主动 stop / generation 失效 / 组件卸载触发的中断不算连接失败，
            // 否则频繁 start/stop 会人为累加失败计数并继承退避等待。
            const abortedByUs = !started || generation !== myGeneration || abort.signal.aborted
            // M10-D-9：失败必须对用户可见（此前只有 console.error / perf.warn）。
            // 心跳超时与流被服务端正常结束同样是断线；一次抖动不提示，连续失败才提示。
            if (!abortedByUs) notify(alerts.failed(closeReason))
            // 只有连接真正稳定（持续足够久且收到过心跳或业务事件）才重置失败计数；
            // 建连后立刻断开（心跳超时 / 网络抖动）必须累计，否则会退化成 250~500ms 快速重连。
            const stable = firstFrameLogged && lifetimeMs >= STABLE_CONNECTION_MS && (heartbeats > 0 || eventCount > 1)
            if (stable) consecutiveFailures = 0
            else if (!abortedByUs) consecutiveFailures++
          }

          if (abort.signal.aborted || !started || generation !== myGeneration) return
          // 明确策略：持续重试（桌面应用必须能自愈），但退避封顶 30s；
          // 超过 MAX_CONSECUTIVE_FAILURES 只告警一次，不进入永久降级。
          if (consecutiveFailures === MAX_CONSECUTIVE_FAILURES) {
            perf.warn(PERF_PREFIX.sseEvent, "connect.retry.exhausted", {
              consecutiveFailures,
              backoffMs: backoffMs(consecutiveFailures),
              policy: "keep-retrying-with-capped-backoff",
            })
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              cancelBackoff = undefined
              resolve()
            }, backoffMs(consecutiveFailures))
            // stop() 必须能立刻打断退避等待，否则旧 generation 会挂住 30s。
            cancelBackoff = () => {
              clearTimeout(timer)
              cancelBackoff = undefined
              resolve()
            }
          })
          if (generation !== myGeneration || !started) return
        }
      })().finally(() => {
        // 旧 run 的 finally 不能清掉新 run。
        if (generation === myGeneration) run = undefined
        flush()
      })
      return run
    }

    const stop = () => {
      started = false
      // 使旧 generation 永久失效：即便它还在退避等待或重连中也会立即退出。
      generation++
      attempt?.abort()
      cancelBackoff?.()
      clearHeartbeat()
      setConnected(false)
    }

    onMount(() => {
      makeEventListener(document, "visibilitychange", () => {
        if (document.visibilityState !== "visible") return
        if (!started) return
        if (Date.now() - lastEventAt < HEARTBEAT_TIMEOUT_MS) return
        attempt?.abort()
      })
      // M10-D-9：离线提示 + 网络恢复后立即重连（此前无人监听 online/offline，
      // 断网时用户只看到界面不再更新）。
      if (typeof window === "object") {
        makeEventListener(window, "offline", () => notify(alerts.offline()))
        makeEventListener(window, "online", () => {
          alerts.online()
          // 旧连接多半已经死了：立刻打断，让外层循环马上重连而不是等心跳超时。
          if (started) attempt?.abort()
        })
      }
    })

    onCleanup(() => {
      stop()
      abort.abort()
      flush()
      // M10-D-9：卸载后不得再留批量上报定时器，也不得让收据 reconciler 继续轮询。
      // 先停 observer，再释放 logger：避免 observer 继续往已 dispose 的队列写事件。
      stopLongTaskMonitor()
      disposePerfLogger(perf)
      SubmitReceipts.dispose()
    })

    const sdk = createSdkForServer({
      server: server.current.http,
      fetch: platform.fetch,
      throwOnError: true,
    })

    return {
      url: currentServer.http.url,
      // 同一服务器连接（含鉴权身份）共享一个日志调度器，保证最多一个日志请求在途。
      logIdentity: perfConnectionKey(currentServer.http),
      client: sdk,
      get connected() {
        return connected()
      },
      event: {
        on: emitter.on.bind(emitter),
        listen: emitter.listen.bind(emitter),
        start,
      },
      createClient(opts: Omit<Parameters<typeof createSdkForServer>[0], "server" | "fetch">) {
        const s = server.current
        if (!s) throw new Error(language.t("error.globalSDK.serverNotAvailable"))
        return createSdkForServer({
          server: s.http,
          fetch: platform.fetch,
          ...opts,
        })
      },
    }
  },
})
