import { usePlatform } from "@/context/platform"
import type { ServerConnection } from "@/context/server"
import { createSdkForServer } from "./server"

export type ServerHealth = { healthy: boolean; version?: string }

interface CheckServerHealthOptions {
  timeoutMs?: number
  signal?: AbortSignal
  retryCount?: number
  retryDelayMs?: number
}

const defaultTimeoutMs = 3000
const defaultRetryCount = 2
const defaultRetryDelayMs = 100
const cacheMs = 750
const healthCache = new Map<
  string,
  { at: number; done: boolean; fetch: typeof globalThis.fetch; promise: Promise<ServerHealth> }
>()

function cacheKey(server: ServerConnection.HttpBase) {
  return `${server.url}\n${server.username ?? ""}\n${server.password ?? ""}`
}

function timeoutSignal(timeoutMs: number) {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout
  if (timeout) {
    try {
      return {
        signal: timeout.call(AbortSignal, timeoutMs),
        clear: undefined as (() => void) | undefined,
      }
    } catch {}
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function retryable(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return false
  if (!(error instanceof Error)) return false
  if (error.name === "AbortError" || error.name === "TimeoutError") return false
  if (error instanceof TypeError) return true
  return /network|fetch|econnreset|econnrefused|enotfound|timedout/i.test(error.message)
}

export async function checkServerHealth(
  server: ServerConnection.HttpBase,
  fetch: typeof globalThis.fetch,
  opts?: CheckServerHealthOptions,
): Promise<ServerHealth> {
  const timeout = opts?.signal ? undefined : timeoutSignal(opts?.timeoutMs ?? defaultTimeoutMs)
  const signal = opts?.signal ?? timeout?.signal
  const retryCount = opts?.retryCount ?? defaultRetryCount
  const retryDelayMs = opts?.retryDelayMs ?? defaultRetryDelayMs
  const next = (count: number, error: unknown) => {
    if (count >= retryCount || !retryable(error, signal)) return Promise.resolve({ healthy: false } as const)
    return wait(retryDelayMs * (count + 1), signal)
      .then(() => attempt(count + 1))
      .catch(() => ({ healthy: false }))
  }
  const attempt = (count: number): Promise<ServerHealth> =>
    createSdkForServer({
      server,
      fetch,
      signal,
    })
      .global.health()
      .then((x) => (x.error ? next(count, x.error) : { healthy: x.data?.healthy === true, version: x.data?.version }))
      .catch((error) => next(count, error))
  return attempt(0).finally(() => timeout?.clear?.())
}

export function useCheckServerHealth() {
  const platform = usePlatform()
  const fetcher = platform.fetch ?? globalThis.fetch

  return (http: ServerConnection.HttpBase) => {
    const key = cacheKey(http)
    const hit = healthCache.get(key)
    const now = Date.now()
    if (hit && hit.fetch === fetcher && (!hit.done || now - hit.at < cacheMs)) return hit.promise
    const promise = checkServerHealth(http, fetcher).finally(() => {
      const next = healthCache.get(key)
      if (!next || next.promise !== promise) return
      next.done = true
      next.at = Date.now()
    })
    healthCache.set(key, { at: now, done: false, fetch: fetcher, promise })
    return promise
  }
}

// health 轮询器:固定间隔 → SSE 判活让路 + 失败指数退避。
// - SSE 近期有事件(含 10s 心跳):服务端确定活着,直接上报 healthy、不发 HTTP
//   探测,把连接池留给业务请求(卡顿期 3s 超时的探测只会加剧排队);
// - HTTP 探测失败:间隔翻倍(封顶),成功后回到基础间隔——避免「每 10s 必失败」
//   既反复烧连接又长期把 UI 钉在「不健康」(2026-12-17 HAR:7 次轮询全失败);
// - busy 保护:上一轮未完成不发起下一轮。
export function createHealthPoller(input: {
  check: () => Promise<ServerHealth>
  onResult: (healthy: boolean) => void
  sseAlive: (ms: number) => boolean
  intervalMs?: number
  maxIntervalMs?: number
  sseGraceMs?: number
}) {
  const intervalMs = input.intervalMs ?? 10_000
  const maxIntervalMs = input.maxIntervalMs ?? 60_000
  const sseGraceMs = input.sseGraceMs ?? 15_000
  let alive = false
  let busy = false
  let current = intervalMs
  let timer: ReturnType<typeof setTimeout> | undefined

  const schedule = () => {
    if (!alive) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(run, current)
  }

  const run = async () => {
    if (!alive || busy) return
    if (input.sseAlive(sseGraceMs)) {
      // SSE 活着 = 服务端健康:跳过探测的同时重置退避——否则上一轮故障拉长的
      // 间隔会延续到下一次断流,首轮探测最坏要等 60s(2026-12-17 复核项)。
      current = intervalMs
      input.onResult(true)
      schedule()
      return
    }
    busy = true
    const result = await input.check().then(
      (r) => r,
      () => ({ healthy: false }) as ServerHealth,
    )
    busy = false
    if (alive) {
      input.onResult(result.healthy)
      current = result.healthy ? intervalMs : Math.min(current * 2, maxIntervalMs)
    }
    schedule()
  }

  return {
    start() {
      if (alive) return
      alive = true
      void run()
    },
    stop() {
      alive = false
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
    },
  }
}
