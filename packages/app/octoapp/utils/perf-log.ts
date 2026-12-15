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
      options?: { headers?: Record<string, string> },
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

// 批量上报：上一版每条事件一次 POST /log（本次日志 67 次），renderer 卡顿时还会成批
// 延后上报，导致服务端时间戳与客户端测量互相矛盾。改为本地聚合 + 有界队列。
const FLUSH_INTERVAL_MS = 2000
const MAX_BATCH = 50
const MAX_QUEUE = 500

type Entry = {
  level: PerfLevel
  prefix: string
  event: string
  extra?: Record<string, unknown>
  traceId: string
  directory?: string
  occurredAt: number
}

type Batcher = {
  queue: Entry[]
  timer?: ReturnType<typeof setTimeout>
  flushing: boolean
  dropped: number
}

const batchers = new WeakMap<PerfClient, Batcher>()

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
  const created: Batcher = { queue: [], flushing: false, dropped: 0 }
  batchers.set(client, created)
  return created
}

async function flush(client: PerfClient, batcher: Batcher) {
  if (batcher.flushing || batcher.queue.length === 0) return
  batcher.flushing = true
  if (batcher.timer) {
    clearTimeout(batcher.timer)
    batcher.timer = undefined
  }
  const batch = batcher.queue.splice(0, MAX_BATCH)
  const reportedAt = Date.now()
  const level = batch.reduce<PerfLevel>(
    (acc, entry) => (LEVEL_ORDER[entry.level] > LEVEL_ORDER[acc] ? entry.level : acc),
    "debug",
  )
  const traceId = batch.find((entry) => entry.traceId)?.traceId ?? ""
  const dropped = batcher.dropped
  batcher.dropped = 0
  try {
    await client.app.log(
      {
        service: "octo-perf",
        level,
        message: `${batch[0]!.prefix} event=batch count=${batch.length}`,
        extra: {
          batchSize: batch.length,
          dropped,
          // occurredAt / reportDelayMs 用于区分「事件真的发生得晚」与「上报被延迟」。
          events: batch.map((entry) => ({
            prefix: entry.prefix,
            event: entry.event,
            level: entry.level,
            occurredAt: entry.occurredAt,
            reportDelayMs: reportedAt - entry.occurredAt,
            ...(entry.directory ? { directory: entry.directory } : {}),
            ...(entry.extra ?? {}),
          })),
        },
      },
      { headers: traceId ? { [PERF_TRACE_HEADER]: traceId } : undefined },
    )
  } catch {
    // 性能日志失败不得影响业务。
  }
  batcher.flushing = false
  if (batcher.queue.length > 0) schedule(client, batcher)
}

function schedule(client: PerfClient, batcher: Batcher) {
  if (batcher.timer || batcher.flushing) return
  batcher.timer = setTimeout(() => {
    batcher.timer = undefined
    void flush(client, batcher)
  }, FLUSH_INTERVAL_MS)
}

function enqueue(client: PerfClient, entry: Entry) {
  const batcher = batcherFor(client)
  if (batcher.queue.length >= MAX_QUEUE) {
    if (LEVEL_ORDER[entry.level] < LEVEL_ORDER.warn) {
      batcher.dropped++
      return
    }
    const index = batcher.queue.findIndex((item) => LEVEL_ORDER[item.level] < LEVEL_ORDER[entry.level])
    if (index === -1) {
      batcher.dropped++
      return
    }
    batcher.queue.splice(index, 1)
    batcher.dropped++
  }
  batcher.queue.push(entry)
  if (batcher.queue.length >= MAX_BATCH) void flush(client, batcher)
  else schedule(client, batcher)
}

export function createPerfLogger(client: PerfClient, directory?: string): PerfLogger {
  const send = (level: PerfLevel, prefix: string, event: string, extra?: Record<string, unknown>) => {
    if (disabled()) return
    enqueue(client, {
      level,
      prefix,
      event,
      extra,
      traceId: typeof extra?.traceId === "string" ? extra.traceId : "",
      directory,
      occurredAt: Date.now(),
    })
  }
  return {
    debug: (prefix, event, extra) => send("debug", prefix, event, extra),
    info: (prefix, event, extra) => send("info", prefix, event, extra),
    warn: (prefix, event, extra) => send("warn", prefix, event, extra),
    error: (prefix, event, extra) => send("error", prefix, event, extra),
  }
}
