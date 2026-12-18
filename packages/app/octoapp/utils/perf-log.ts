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
// 上一版在 flush 阶段按 traceId 再次分组并 Promise.all 并发发送：HTTP Header 只能带一个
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
// 单条事件序列化后还要加 reportDelayMs 等字段，字节预算留出余量。
const ENTRY_BYTES_RESERVE = 128

type Entry = {
  level: PerfLevel
  prefix: string
  occurredAt: number
  bytes: number
  // 已合并 extra 并保证保留字段不被覆盖的事件体。
  payload: Record<string, unknown>
}

type Batcher = {
  queue: Entry[]
  queueBytes: number
  timer?: ReturnType<typeof setTimeout>
  controller?: AbortController
  flushing: boolean
  disposed: boolean
  dropped: number
  lastSentAt: number
  backoffMs: number
}

const batchers = new WeakMap<PerfClient, Batcher>()

const counters = {
  enqueued: 0,
  droppedByQueue: 0,
  droppedByTransport: 0,
  truncated: 0,
  batches: 0,
  sentEvents: 0,
  failedBatches: 0,
  timeouts: 0,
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

function batcherFor(client: PerfClient): Batcher {
  const existing = batchers.get(client)
  if (existing) return existing
  const created: Batcher = {
    queue: [],
    queueBytes: 0,
    flushing: false,
    disposed: false,
    dropped: 0,
    lastSentAt: 0,
    backoffMs: 0,
  }
  batchers.set(client, created)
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
 * 事件体：extra 先展开，保留字段后写，保证业务字段无法覆盖 traceId / occurredAt / level 等。
 * （上一版把 extra 展开在最后，业务字段可以覆盖保留字段。）
 */
function buildPayload(input: {
  level: PerfLevel
  prefix: string
  event: string
  extra?: Record<string, unknown>
  traceId: string
  directory?: string
  occurredAt: number
}) {
  return {
    ...(input.extra ?? {}),
    prefix: input.prefix,
    event: input.event,
    level: input.level,
    traceId: input.traceId,
    occurredAt: input.occurredAt,
    ...(input.directory ? { directory: input.directory } : {}),
  }
}

function measure(payload: Record<string, unknown>) {
  return utf8Bytes(safeStringify(payload)) + ENTRY_BYTES_RESERVE
}

function createEntry(input: {
  level: PerfLevel
  prefix: string
  event: string
  extra?: Record<string, unknown>
  traceId: string
  directory?: string
  occurredAt: number
}): Entry {
  const payload = buildPayload(input)
  const bytes = measure(payload)
  if (bytes <= MAX_ENTRY_BYTES) return { level: input.level, prefix: input.prefix, occurredAt: input.occurredAt, bytes, payload }

  // 超限事件不整条丢弃：保留保留字段，extra 降级为摘要，避免大字段（如完整消息）进日志。
  counters.truncated++
  const summarized = buildPayload({
    ...input,
    extra: {
      truncated: true,
      originalBytes: bytes,
      keys: Object.keys(input.extra ?? {}).slice(0, 20),
    },
  })
  return {
    level: input.level,
    prefix: input.prefix,
    occurredAt: input.occurredAt,
    bytes: measure(summarized),
    payload: summarized,
  }
}

function schedule(client: PerfClient, batcher: Batcher, delay: number) {
  if (batcher.timer || batcher.flushing || batcher.disposed) return
  batcher.timer = setTimeout(() => {
    batcher.timer = undefined
    void flush(client, batcher)
  }, delay)
}

function takeBatch(batcher: Batcher) {
  const batch: Entry[] = []
  let bytes = 0
  while (batcher.queue.length > 0 && batch.length < MAX_BATCH) {
    const next = batcher.queue[0]!
    // 至少取一条，避免单条超限事件永远卡住队列。
    if (batch.length > 0 && bytes + next.bytes > MAX_BATCH_BYTES) break
    batcher.queue.shift()
    batcher.queueBytes -= next.bytes
    bytes += next.bytes
    batch.push(next)
  }
  return batch
}

function admit(batcher: Batcher, entry: Entry) {
  const overEntries = batcher.queue.length >= MAX_QUEUE
  const overBytes = batcher.queueBytes + entry.bytes > MAX_QUEUE_BYTES
  if (!overEntries && !overBytes) {
    batcher.queue.push(entry)
    batcher.queueBytes += entry.bytes
    return true
  }
  // 队列满时优先淘汰低级别，为 WARN/ERROR 预留额度；高级别自身超限时同样有界丢弃。
  const index = batcher.queue.findIndex((item) => LEVEL_ORDER[item.level] < LEVEL_ORDER[entry.level])
  if (index === -1) {
    batcher.dropped++
    counters.droppedByQueue++
    return false
  }
  const [evicted] = batcher.queue.splice(index, 1)
  batcher.queueBytes -= evicted?.bytes ?? 0
  batcher.dropped++
  counters.droppedByQueue++
  batcher.queue.push(entry)
  batcher.queueBytes += entry.bytes
  return true
}

function nextBackoff(current: number) {
  if (current <= 0) return BACKOFF_MIN_MS
  return Math.min(BACKOFF_MAX_MS, current * 2)
}

async function flush(client: PerfClient, batcher: Batcher) {
  if (batcher.flushing || batcher.disposed || batcher.queue.length === 0) return

  // 行为变更：关闭开关后不再把队列里已排队的事件发出去，直接清空。
  if (disabled()) {
    reset(batcher)
    return
  }

  const wait = MIN_SEND_INTERVAL_MS - (Date.now() - batcher.lastSentAt)
  if (wait > 0) {
    schedule(client, batcher, wait)
    return
  }

  batcher.flushing = true
  if (batcher.timer) {
    clearTimeout(batcher.timer)
    batcher.timer = undefined
  }

  const batch = takeBatch(batcher)
  const reportedAt = Date.now()
  const dropped = batcher.dropped
  batcher.dropped = 0
  batcher.lastSentAt = reportedAt

  const level = batch.reduce<PerfLevel>(
    (acc, entry) => (LEVEL_ORDER[entry.level] > LEVEL_ORDER[acc] ? entry.level : acc),
    "debug",
  )
  const controller = new AbortController()
  batcher.controller = controller
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  // 传输层若忽略 signal（自定义 fetch / 适配器），仍需保证 flush 一定收敛，
  // 否则 flushing 会永久为 true、后续批次全部卡死。
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("perf log request aborted")), { once: true })
  })

  try {
    await Promise.race([
      client.app.log(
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
    batcher.backoffMs = 0
    counters.batches++
    counters.sentEvents += batch.length
  } catch {
    // 性能日志失败不得影响业务；失败批次不重投（尽力而为），只统计并进入退避。
    batcher.backoffMs = nextBackoff(batcher.backoffMs)
    counters.failedBatches++
    counters.droppedByTransport += batch.length
    if (timedOut) counters.timeouts++
  } finally {
    clearTimeout(timeout)
    batcher.controller = undefined
    batcher.flushing = false
    if (!batcher.disposed && batcher.queue.length > 0) {
      schedule(client, batcher, batcher.backoffMs > 0 ? batcher.backoffMs : FLUSH_INTERVAL_MS)
    }
  }
}

function reset(batcher: Batcher) {
  if (batcher.timer) {
    clearTimeout(batcher.timer)
    batcher.timer = undefined
  }
  batcher.queue.length = 0
  batcher.queueBytes = 0
  batcher.dropped = 0
}

function enqueue(client: PerfClient, entry: Entry) {
  const batcher = batcherFor(client)
  if (batcher.disposed) return
  if (!admit(batcher, entry)) return
  counters.enqueued++
  if (batcher.queue.length >= MAX_BATCH) void flush(client, batcher)
  else schedule(client, batcher, FLUSH_INTERVAL_MS)
}

export function createPerfLogger(client: PerfClient, directory?: string): PerfLogger {
  const send = (level: PerfLevel, prefix: string, event: string, extra?: Record<string, unknown>) => {
    if (disabled()) return
    enqueue(
      client,
      createEntry({
        level,
        prefix,
        event,
        extra,
        traceId: typeof extra?.traceId === "string" ? extra.traceId : "",
        directory,
        occurredAt: Date.now(),
      }),
    )
  }
  return {
    debug: (prefix, event, extra) => send("debug", prefix, event, extra),
    info: (prefix, event, extra) => send("info", prefix, event, extra),
    warn: (prefix, event, extra) => send("warn", prefix, event, extra),
    error: (prefix, event, extra) => send("error", prefix, event, extra),
  }
}

/**
 * 释放某个 client 的队列与 timer。SDKProvider 卸载、服务器切换、窗口关闭时调用，
 * 避免旧 batcher 的 timer 闭包长期存活、以及旧日志发往新服务。
 */
export function disposePerfLogger(client: PerfClient) {
  const batcher = batchers.get(client)
  if (!batcher) return
  batcher.disposed = true
  reset(batcher)
  batcher.controller?.abort()
  batcher.controller = undefined
  batchers.delete(client)
}
