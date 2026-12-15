import type { Event } from "@opencode-ai/sdk/v2/client"
import { createSimpleContext } from "@opencode-ai/ui/context"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { makeEventListener } from "@solid-primitives/event-listener"
import { batch, onCleanup, onMount } from "solid-js"
import z from "zod"
import { createSdkForServer } from "@/utils/server"
import { useLanguage } from "./language"
import { usePlatform } from "./platform"
import { useServer } from "./server"
import { createPerfLogger, PERF_PREFIX } from "@/utils/perf-log"
import { startLongTaskMonitor } from "@/utils/long-task"

const abortError = z.object({
  name: z.literal("AbortError"),
})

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

    const eventSdk = createSdkForServer({
      signal: abort.signal,
      fetch: eventFetch,
      server: currentServer.http,
    })
    const perf = createPerfLogger(eventSdk)
    startLongTaskMonitor(perf)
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
    const HEARTBEAT_TIMEOUT_MS = 15_000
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
        console.warn("[global-sdk] event.start() called but already started")
        return run
      }
      started = true
      // stop() 不 await 旧循环，直接 start() 会出现两个 while 循环并存。
      // 这里先等上一轮 run 收敛，保证同一逻辑订阅只有一个有效连接。
      const previous = run
      run = (async () => {
        if (previous) await previous.catch(() => {})
        let connectSeq = 0
        // oxlint-disable-next-line no-unmodified-loop-condition -- `started` is set to false by stop() which also aborts; both flags are checked to allow graceful exit
        while (!abort.signal.aborted && started) {
          attempt = new AbortController()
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
            attempt?.abort()
          }
          abort.signal.addEventListener("abort", onAbort)
          try {
            const events = await eventSdk.global.event({
              signal: attempt.signal,
              // 关闭 SDK 内部无限重试，由外层循环统一负责退避与抖动。
              sseMaxRetryAttempts: 1,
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
            resetHeartbeat()
            for await (const event of events.stream) {
              resetHeartbeat()
              streamErrorLogged = false
              eventCount++
              const type: string = event.payload.type
              if (type === "server.heartbeat") heartbeats++
              if (type === "server.connected") {
                const props = (event.payload as { properties?: { connectionId?: unknown } }).properties
                const serverId = props?.connectionId
                if (typeof serverId === "string" && serverId) connectionId = serverId
                streamConnectionId = connectionId
                consecutiveFailures = 0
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
            attempt = undefined
            clearHeartbeat()
            if (watchdogTripped) closeReason = "heartbeat-timeout"
            perf.info(PERF_PREFIX.sseEvent, "connect.close", {
              connectionId,
              attempt: attemptNo,
              eventCount,
              heartbeats,
              closeReason,
              consecutiveFailures,
              lifetimeMs: Math.round((performance.now() - connectStartedAt) * 10) / 10,
            })
          }

          if (abort.signal.aborted || !started) return
          if (!firstFrameLogged) consecutiveFailures++
          if (consecutiveFailures > MAX_CONSECUTIVE_FAILURES) {
            perf.warn(PERF_PREFIX.sseEvent, "connect.retry.exhausted", {
              consecutiveFailures,
              backoffMs: backoffMs(consecutiveFailures),
            })
          }
          await wait(backoffMs(consecutiveFailures))
        }
      })().finally(() => {
        run = undefined
        flush()
      })
      return run
    }

    const stop = () => {
      started = false
      attempt?.abort()
      clearHeartbeat()
    }

    onMount(() => {
      makeEventListener(document, "visibilitychange", () => {
        if (document.visibilityState !== "visible") return
        if (!started) return
        if (Date.now() - lastEventAt < HEARTBEAT_TIMEOUT_MS) return
        attempt?.abort()
      })
    })

    onCleanup(() => {
      stop()
      abort.abort()
      flush()
    })

    const sdk = createSdkForServer({
      server: server.current.http,
      fetch: platform.fetch,
      throwOnError: true,
    })

    return {
      url: currentServer.http.url,
      client: sdk,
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
