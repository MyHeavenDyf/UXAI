export const PERF_PREFIX = {
  message: "[OCTO-PERF][HTTP][message]",
  session: "[OCTO-PERF][HTTP][session]",
  sseEvent: "[OCTO-PERF][SSE][event]",
  sseDispatch: "[OCTO-PERF][SSE][dispatch]",
  dedup: "[OCTO-PERF][DEDUP]",
  slow: "[OCTO-PERF][SLOW]",
} as const

export const PERF_TRACE_HEADER = "x-octo-trace-id"

export function newPerfTraceId() {
  return crypto.randomUUID()
}

type PerfLevel = "debug" | "info" | "warn" | "error"

type PerfClient = {
  app: {
    log: (
      input: {
        directory?: string
        service?: string
        level?: PerfLevel
        message?: string
        extra?: Record<string, unknown>
      },
      options?: { headers?: Record<string, string>; signal?: AbortSignal },
    ) => Promise<unknown>
  }
}

export type PerfLogger = {
  debug(prefix: string, event: string, extra?: Record<string, unknown>): void
  info(prefix: string, event: string, extra?: Record<string, unknown>): void
  warn(prefix: string, event: string, extra?: Record<string, unknown>): void
  error(prefix: string, event: string, extra?: Record<string, unknown>): void
}

const LEVEL_ORDER: Record<PerfLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

// 批量上报：最初每条事件一次 POST /log（单次会话切换实测 67 次），renderer 卡顿时还会成批
// 延后上报，导致服务端时间戳与客户端测量互相矛盾。改为本地聚合 + 有界队列。
//
// 早期版本在 flush 阶段按 traceId 再次分组并 Promise.all 并发发送：HTTP Header 只能带一个
// traceId，于是「一次 flush」退化成「N 个 traceId = N 个请求」的伪批量。现在一次 flush 只发
// 一个请求，traceId / level / occurredAt 全部作为事件字段保留，不再用外层 Header 伪造。
const FLUSH_INTERVAL_MS = 2000
// 距上次发送开始的最小间隔。取值需与「点击会话后 5 秒内日志请求 ≤ 2 次」的验收指标配套：
// 2s 定时 + 1s 最小间隔在 5 秒窗口内最多可发约 5 次，因此取 2500ms。
const MIN_SEND_INTERVAL_MS = 2500
const MAX_BATCH = 50
const MAX_BATCH_BYTES = 128 * 1024
const MAX_ENTRY_BYTES = 8 * 1024
const MAX_QUEUE = 500
const MAX_QUEUE_BYTES = 1024 * 1024
const REQUEST_TIMEOUT_MS = 3000
const BACKOFF_MIN_MS = 2000
const BACKOFF_MAX_MS = 30000
// 事件序列化后还要加 reportDelayMs 等字段，字节预算留出余量。
const ENTRY_BYTES_RESERVE = 128

type Entry = {
  client: PerfClient
  level: PerfLevel
  prefix: string
  occurredAt: number
  bytes: number
  /** 已完成安全序列化与快照的 JSON 纯数据，可直接交给 SDK 再次 stringify。 */
  payload: Record<string, unknown>
}

type Scheduler = {
  identity?: string
  queue: Entry[]
  queueBytes: number
  timer?: ReturnType<typeof setTimeout>
  controller?: AbortController
  inflight: boolean
  disposed: boolean
  dropped: number
  lastSentAt: number
  backoffMs: number
  backoffUntil: number
  loggers: Set<LoggerState>
}

type LoggerState = {
  client: PerfClient
  directory?: string
  scheduler: Scheduler
  disposed: boolean
}

// 同一 Renderer 内按「服务器连接身份」共享调度器：同一连接最多一个日志请求在途。
const byIdentity = new Map<string, Scheduler>()
// 未提供连接身份时退回按 client 实例隔离（兼容旧调用方）。
const byClient = new WeakMap<PerfClient, Scheduler>()
const loggerStates = new WeakMap<PerfLogger, LoggerState>()

const counters = {
  enqueued: 0,
  droppedByQueue: 0,
  droppedByTransport: 0,
  droppedOversize: 0,
  truncated: 0,
  batches: 0,
  sentEvents: 0,
  failedBatches: 0,
  httpErrors: 0,
  transportErrors: 0,
  timeouts: 0,
  aborted: 0,
}

/** 本地诊断快照：不发 HTTP、不递归，避免日志链路自监控再次放大请求。 */
export function perfLogStats() {
  return { ...counters }
}

function disabled() {
  try {
    return globalThis.localStorage?.getItem("octo-perf-log") === "0"
  } catch {
    return false
  }
}

/**
 * 连接身份 key：同一 url + 同一鉴权身份视为同一连接。
 * 口令只参与不可逆摘要，不以明文进入 key 或日志。
 */
export function perfConnectionKey(input: { url: string; username?: string; password?: string }) {
  const url = input.url.replace(/\/+$/, "")
  if (!input.password) return `${url}#anon`
  return `${url}#${fnv1a(`${input.username ?? "opencode"}:${input.password}`)}`
}

function fnv1a(value: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

function createScheduler(identity?: string): Scheduler {
  return {
    identity,
    queue: [],
    queueBytes: 0,
    inflight: false,
    disposed: false,
    dropped: 0,
    lastSentAt: 0,
    backoffMs: 0,
    backoffUntil: 0,
    loggers: new Set(),
  }
}

function schedulerFor(client: PerfClient, identity?: string) {
  if (identity) {
    const existing = byIdentity.get(identity)
    if (existing && !existing.disposed) return existing
    const created = createScheduler(identity)
    byIdentity.set(identity, created)
    return created
  }
  const existing = byClient.get(client)
  if (existing && !existing.disposed) return existing
  const created = createScheduler()
  byClient.set(client, created)
  return created
}

const encoder = new TextEncoder()

function utf8Bytes(value: string) {
  return encoder.encode(value).length
}

/** 循环引用 / BigInt 等会让 JSON.stringify 抛错，用 replacer 兜住，保证日志路径不抛。 */
function safeStringify(value: unknown) {
  const seen = new WeakSet<object>()
  return (
    JSON.stringify(value, (_key, item) => {
      if (typeof item === "bigint") return String(item)
      if (typeof item !== "object" || item === null) return item
      if (seen.has(item)) return "[Circular]"
      seen.add(item)
      return item
    }) ?? "null"
  )
}

/**
 * 入队前完成安全序列化 + 快照：
 * 1) 保留字段后写，extra 无法覆盖 traceId / occurredAt / level / prefix / event；
 * 2) 产物是 JSON 纯数据，SDK 再次 stringify 不会因循环引用 / BigInt 抛错；
 * 3) 与调用方对象解除引用，入队后业务侧再改对象不会污染已排队事件。
 */
function createEntry(
  state: LoggerState,
  level: PerfLevel,
  prefix: string,
  event: string,
  extra?: Record<string, unknown>,
): Entry | undefined {
  const occurredAt = Date.now()
  const traceId = typeof extra?.traceId === "string" ? extra.traceId : ""
  const reserved = {
    prefix,
    event,
    level,
    traceId,
    occurredAt,
    ...(state.directory ? { directory: state.directory } : {}),
  }

  const serialized = safeStringify({ ...(extra ?? {}), ...reserved })
  const bytes = utf8Bytes(serialized) + ENTRY_BYTES_RESERVE
  if (bytes <= MAX_ENTRY_BYTES) {
    return {
      client: state.client,
      level,
      prefix,
      occurredAt,
      bytes,
      payload: JSON.parse(serialized) as Record<string, unknown>,
    }
  }

  // 超限事件不整条丢弃：保留保留字段，extra 降级为摘要，避免大字段（如完整消息）进日志。
  counters.truncated++
  const summarized = safeStringify({
    ...reserved,
    truncated: true,
    originalBytes: bytes,
    keys: Object.keys(extra ?? {}).slice(0, 20),
  })
  const summarizedBytes = utf8Bytes(summarized) + ENTRY_BYTES_RESERVE
  // 保留字段本身超限（例如异常长的 prefix / event）时硬丢弃，保证单条硬上限真实有效。
  if (summarizedBytes > MAX_ENTRY_BYTES) {
    counters.droppedOversize++
    return undefined
  }
  return {
    client: state.client,
    level,
    prefix,
    occurredAt,
    bytes: summarizedBytes,
    payload: JSON.parse(summarized) as Record<string, unknown>,
  }
}

function schedule(scheduler: Scheduler, delay: number) {
  if (scheduler.timer || scheduler.inflight || scheduler.disposed) return
  scheduler.timer = setTimeout(() => {
    scheduler.timer = undefined
    void flush(scheduler)
  }, delay)
}

/** 队列硬上限：条数与字节都必须真实生效，淘汰低级别为 WARN/ERROR 预留额度。 */
function admit(scheduler: Scheduler, entry: Entry) {
  if (entry.bytes > MAX_QUEUE_BYTES) {
    scheduler.dropped++
    counters.droppedByQueue++
    return false
  }
  while (scheduler.queue.length >= MAX_QUEUE || scheduler.queueBytes + entry.bytes > MAX_QUEUE_BYTES) {
    const index = scheduler.queue.findIndex((item) => LEVEL_ORDER[item.level] < LEVEL_ORDER[entry.level])
    if (index === -1) {
      scheduler.dropped++
      counters.droppedByQueue++
      return false
    }
    const [evicted] = scheduler.queue.splice(index, 1)
    scheduler.queueBytes -= evicted?.bytes ?? 0
    scheduler.dropped++
    counters.droppedByQueue++
  }
  scheduler.queue.push(entry)
  scheduler.queueBytes += entry.bytes
  return true
}

/**
 * 取一个有界批次：同一批次只取同一个 client 的事件（不同 client 的鉴权 / directory 头不同，
 * 不能混发），其余事件留在队列等下一轮；批次条数与字节硬上限同时生效。
 */
function takeBatch(scheduler: Scheduler) {
  const batch: Entry[] = []
  let bytes = 0
  let client: PerfClient | undefined
  let index = 0
  while (index < scheduler.queue.length && batch.length < MAX_BATCH) {
    const candidate = scheduler.queue[index]!
    if (client && candidate.client !== client) {
      index++
      continue
    }
    if (candidate.bytes > MAX_BATCH_BYTES) {
      scheduler.queue.splice(index, 1)
      scheduler.queueBytes -= candidate.bytes
      counters.droppedOversize++
      continue
    }
    if (bytes + candidate.bytes > MAX_BATCH_BYTES) break
    if (!client) client = candidate.client
    scheduler.queue.splice(index, 1)
    scheduler.queueBytes -= candidate.bytes
    bytes += candidate.bytes
    batch.push(candidate)
  }
  return batch
}

function nextBackoff(current: number) {
  if (current <= 0) return BACKOFF_MIN_MS
  return Math.min(BACKOFF_MAX_MS, current * 2)
}

/**
 * SDK 默认不抛 HTTP 错误（throwOnError=false 时返回 { data, error, response }），
 * 必须显式识别，否则 4xx/5xx 会被统计成成功、也不会进入退避。
 */
function classifyResult(result: unknown) {
  if (!result || typeof result !== "object") return { failed: false, status: undefined as number | undefined }
  const value = result as { error?: unknown; response?: { status?: number; ok?: boolean } }
  const status = typeof value.response?.status === "number" ? value.response.status : undefined
  if (value.error !== undefined && value.error !== null) return { failed: true, status }
  if (status !== undefined && (status < 200 || status >= 300)) return { failed: true, status }
  if (value.response?.ok === false) return { failed: true, status }
  return { failed: false, status }
}

function recordFailure(scheduler: Scheduler, batch: Entry[], reason: "http" | "transport" | "timeout" | "aborted") {
  scheduler.backoffMs = nextBackoff(scheduler.backoffMs)
  scheduler.backoffUntil = Date.now() + scheduler.backoffMs
  counters.failedBatches++
  counters.droppedByTransport += batch.length
  if (reason === "http") counters.httpErrors++
  if (reason === "transport") counters.transportErrors++
  if (reason === "timeout") counters.timeouts++
  if (reason === "aborted") counters.aborted++
}

async function flush(scheduler: Scheduler) {
  // 唯一发送入口：in-flight、disposed、空队列、关闭开关、backoff、最小间隔全部在此统一拦截。
  if (scheduler.inflight || scheduler.disposed || scheduler.queue.length === 0) return
  if (disabled()) {
    reset(scheduler)
    return
  }
  const now = Date.now()
  if (now < scheduler.backoffUntil) {
    schedule(scheduler, scheduler.backoffUntil - now)
    return
  }
  const wait = MIN_SEND_INTERVAL_MS - (now - scheduler.lastSentAt)
  if (wait > 0) {
    schedule(scheduler, wait)
    return
  }

  const batch = takeBatch(scheduler)
  if (batch.length === 0) {
    if (scheduler.queue.length > 0) schedule(scheduler, FLUSH_INTERVAL_MS)
    return
  }

  scheduler.inflight = true
  if (scheduler.timer) {
    clearTimeout(scheduler.timer)
    scheduler.timer = undefined
  }

  const reportedAt = Date.now()
  const dropped = scheduler.dropped
  scheduler.dropped = 0
  scheduler.lastSentAt = reportedAt

  const level = batch.reduce<PerfLevel>(
    (acc, entry) => (LEVEL_ORDER[entry.level] > LEVEL_ORDER[acc] ? entry.level : acc),
    "debug",
  )
  const controller = new AbortController()
  scheduler.controller = controller
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  // 传输层若忽略 signal（自定义 fetch / 适配器），仍需保证 flush 一定收敛，
  // 否则 inflight 会永久为 true、后续批次全部卡死。
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("perf log request aborted")), { once: true })
  })

  try {
    const result = await Promise.race([
      batch[0]!.client.app.log(
        {
          service: "octo-perf",
          level,
          message: `${batch[0]!.prefix} event=batch count=${batch.length}`,
          extra: {
            batchSize: batch.length,
            dropped,
            // 每条事件保留自己的 traceId / level / occurredAt，不依赖 HTTP Header。
            events: batch.map((entry) => ({
              ...entry.payload,
              reportDelayMs: reportedAt - entry.occurredAt,
            })),
          },
        },
        { signal: controller.signal },
      ),
      aborted,
    ])
    const outcome = classifyResult(result)
    if (outcome.failed) recordFailure(scheduler, batch, "http")
    else {
      scheduler.backoffMs = 0
      scheduler.backoffUntil = 0
      counters.batches++
      counters.sentEvents += batch.length
    }
  } catch {
    // 性能日志失败不得影响业务；失败批次不重投（尽力而为），只统计并进入退避。
    recordFailure(scheduler, batch, scheduler.disposed ? "aborted" : timedOut ? "timeout" : "transport")
  } finally {
    clearTimeout(timeout)
    scheduler.controller = undefined
    scheduler.inflight = false
    if (!scheduler.disposed && scheduler.queue.length > 0) {
      const delay = Math.max(scheduler.backoffUntil - Date.now(), FLUSH_INTERVAL_MS)
      schedule(scheduler, delay)
    }
  }
}

function reset(scheduler: Scheduler) {
  if (scheduler.timer) {
    clearTimeout(scheduler.timer)
    scheduler.timer = undefined
  }
  scheduler.queue.length = 0
  scheduler.queueBytes = 0
  scheduler.dropped = 0
}

function enqueue(scheduler: Scheduler, entry: Entry) {
  if (scheduler.disposed) return
  if (!admit(scheduler, entry)) return
  counters.enqueued++
  // 达到条数阈值只是「请求发送」，是否真的发送由 flush 统一判定（含 backoff / 最小间隔）。
  if (scheduler.queue.length >= MAX_BATCH) void flush(scheduler)
  else schedule(scheduler, FLUSH_INTERVAL_MS)
}

export function createPerfLogger(
  client: PerfClient,
  options?: { directory?: string; identity?: string },
): PerfLogger {
  const scheduler = schedulerFor(client, options?.identity)
  const state: LoggerState = { client, directory: options?.directory, scheduler, disposed: false }
  scheduler.loggers.add(state)

  const send = (level: PerfLevel, prefix: string, event: string, extra?: Record<string, unknown>) => {
    // dispose 之后旧 logger 永久失效：既不重新创建调度器，也不重新入队。
    if (state.disposed || scheduler.disposed) return
    if (disabled()) return
    const entry = createEntry(state, level, prefix, event, extra)
    if (!entry) return
    enqueue(scheduler, entry)
  }

  const logger: PerfLogger = {
    debug: (prefix, event, extra) => send("debug", prefix, event, extra),
    info: (prefix, event, extra) => send("info", prefix, event, extra),
    warn: (prefix, event, extra) => send("warn", prefix, event, extra),
    error: (prefix, event, extra) => send("error", prefix, event, extra),
  }
  loggerStates.set(logger, state)
  return logger
}

/**
 * 释放某个 logger。同一连接上的最后一个 logger 被释放时，连同调度器一起销毁：
 * 取消 timer、abort 在途请求、清空队列，并从注册表移除。
 * 已 dispose 的 logger 不会因后续调用重新创建队列。
 */
export function disposePerfLogger(logger: PerfLogger) {
  const state = loggerStates.get(logger)
  if (!state || state.disposed) return
  state.disposed = true
  const scheduler = state.scheduler
  scheduler.loggers.delete(state)
  if (scheduler.loggers.size > 0) return

  scheduler.disposed = true
  reset(scheduler)
  scheduler.controller?.abort()
  scheduler.controller = undefined
  if (scheduler.identity) {
    if (byIdentity.get(scheduler.identity) === scheduler) byIdentity.delete(scheduler.identity)
    return
  }
  if (byClient.get(state.client) === scheduler) byClient.delete(state.client)
}
