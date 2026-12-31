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
  /**
   * M10-D-9: release this logger. The pending flush timer is cleared and the
   * queue dropped, so a torn-down provider never POSTs `/log` afterwards and
   * later writes from its `finally` blocks cannot resurrect the timer.
   * Optional on the base type because placeholder loggers (NOOP) need not be
   * disposable; loggers created by `createPerfLogger` always provide it.
   */
  dispose?(): void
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
// 传输超过该时长仍未收敛视为「卡死」：停止发送并计数，绝不为了腾位置而重叠发请求。
const HARD_STALL_MS = 30000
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

/**
 * 连接级在途账本。**生命周期独立于 Scheduler**：Scheduler 销毁并重建（同一连接）后，
 * 旧请求可能尚未结束，此时新 Scheduler 必须继续受同一账本约束，
 * 否则会出现「旧请求还在跑、新请求继续发」的重叠。
 */
type Ledger = {
  pending: number
  since: number
  stallCounted: boolean
  /**
   * 仍引用该账本的活跃 Scheduler 数量。
   * 回收条件必须是「无活跃 Scheduler 引用 且 在途归零」：
   * 新 Scheduler 接管旧账本时必须恢复活跃状态，否则账本会被提前删除，
   * 之后同连接再新建 Scheduler 就会拿到全新账本，在途保护再次失效。
   */
  owners: number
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
  ledger: Ledger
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
// 在途账本按连接身份保存，跨 Scheduler 生命周期生效。
const ledgers = new Map<string, Ledger>()
const clientLedgers = new WeakMap<PerfClient, Ledger>()
const loggerStates = new WeakMap<PerfLogger, LoggerState>()

const counters = {
  enqueued: 0,
  droppedByQueue: 0,
  droppedByTransport: 0,
  droppedOversize: 0,
  // 关闭开关 / 销毁时清空队列造成的丢失：必须可观测，不能静默丢。
  droppedByDisable: 0,
  droppedByDispose: 0,
  truncated: 0,
  // 日志入口异常（getter / Proxy / 序列化抛错）被隔离的次数。
  entryErrors: 0,
  batches: 0,
  sentEvents: 0,
  failedBatches: 0,
  httpErrors: 0,
  transportErrors: 0,
  timeouts: 0,
  aborted: 0,
  // 传输超过硬上限仍未收敛的次数（该连接会停止发送，直到它收敛）。
  stalledTransports: 0,
}

/** 本地诊断快照：不发 HTTP、不递归，避免日志链路自监控再次放大请求。 */
export function perfLogStats() {
  return { ...counters }
}

/** Opt-in telemetry: on in dev builds, off in production unless explicitly enabled with `octo-perf-log=1` (ninth review 4.2). */
export function perfLogEnabled() {
  try {
    const override = globalThis.localStorage?.getItem("octo-perf-log")
    if (override === "1") return true
    if (override === "0") return false
    return Boolean(import.meta.env?.DEV)
  } catch {
    return false
  }
}

function disabled() {
  return !perfLogEnabled()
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

function ledgerFor(identity: string | undefined, client: PerfClient): Ledger {
  if (identity) {
    const existing = ledgers.get(identity)
    if (existing) return existing
    const created: Ledger = { pending: 0, since: 0, stallCounted: false, owners: 0 }
    ledgers.set(identity, created)
    return created
  }
  const existing = clientLedgers.get(client)
  if (existing) return existing
  const created: Ledger = { pending: 0, since: 0, stallCounted: false, owners: 0 }
  clientLedgers.set(client, created)
  return created
}

function createScheduler(identity: string | undefined, ledger: Ledger): Scheduler {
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
    ledger,
  }
}

function schedulerFor(client: PerfClient, identity?: string) {
  // 账本必须先于 Scheduler 解析：即使旧 Scheduler 已销毁，只要旧请求未收敛，
  // 新 Scheduler 也要继承同一份在途账本。
  const ledger = ledgerFor(identity, client)
  if (identity) {
    const existing = byIdentity.get(identity)
    if (existing && !existing.disposed) return existing
    const created = createScheduler(identity, ledger)
    // 接管账本即恢复活跃：引用计数 +1，账本不得再被提前回收。
    ledger.owners++
    byIdentity.set(identity, created)
    return created
  }
  const existing = byClient.get(client)
  if (existing && !existing.disposed) return existing
  const created = createScheduler(undefined, ledger)
  ledger.owners++
  byClient.set(client, created)
  return created
}

/** 只有「无活跃 Scheduler 引用 且 在途归零」的账本才允许回收。 */
function reclaimLedger(scheduler: Scheduler) {
  const ledger = scheduler.ledger
  if (ledger.owners > 0 || ledger.pending > 0) return
  if (scheduler.identity && ledgers.get(scheduler.identity) === ledger) ledgers.delete(scheduler.identity)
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
  // 不再因 inflight 而拒绝排期：flush 自身会按在途账本 / inflight 拦截，
  // 保留定时器是为了在传输卡死时仍能周期性复查并计数（否则统计会永久停更）。
  if (scheduler.timer || scheduler.disposed) return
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

function recordFailure(scheduler: Scheduler, batch: Entry[], reason: "http" | "transport" | "aborted") {
  scheduler.backoffMs = nextBackoff(scheduler.backoffMs)
  scheduler.backoffUntil = Date.now() + scheduler.backoffMs
  counters.failedBatches++
  counters.droppedByTransport += batch.length
  if (reason === "http") counters.httpErrors++
  if (reason === "transport") counters.transportErrors++
  if (reason === "aborted") counters.aborted++
}

/**
 * 发送入口。任何同步 / 异步异常都不得产生未处理 rejection、不得让 inflight 永久锁定、
 * 也不得泄漏 timer，因此最外层再兜一层。
 */
async function flush(scheduler: Scheduler) {
  try {
    await flushOnce(scheduler)
  } catch {
    counters.entryErrors++
    scheduler.inflight = false
    scheduler.controller = undefined
    if (!scheduler.disposed && scheduler.queue.length > 0) schedule(scheduler, FLUSH_INTERVAL_MS)
  }
}

async function flushOnce(scheduler: Scheduler) {
  // 唯一发送入口：disposed、空队列、关闭开关、在途、backoff、最小间隔全部在此统一拦截。
  if (scheduler.disposed || scheduler.queue.length === 0) return
  if (disabled()) {
    reset(scheduler, "disable")
    return
  }
  // 旧请求可能仍在执行（实测：客户端 abort 后传输 promise 会 reject，但服务端请求未必结束）。
  // 在途名额按「传输是否收敛」计，且账本跨 Scheduler 生命周期：旧请求没收敛就绝不发新请求。
  const ledger = scheduler.ledger
  if (ledger.pending > 0) {
    if (!ledger.stallCounted && Date.now() - ledger.since > HARD_STALL_MS) {
      counters.stalledTransports++
      ledger.stallCounted = true
    }
    schedule(scheduler, FLUSH_INTERVAL_MS)
    return
  }
  if (scheduler.inflight) return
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
  // 超时只做「软超时」：计数并进入退避，但**不 abort 底层请求**。
  // 实测表明客户端 abort 后传输 promise 会 reject，而服务端请求可能仍在执行，
  // 若此时放行新请求就会重叠。取消能力不可依赖，单在途必须靠「等传输收敛」保证。
  const softTimeout = setTimeout(() => {
    counters.timeouts++
    scheduler.backoffMs = nextBackoff(scheduler.backoffMs)
    scheduler.backoffUntil = Date.now() + scheduler.backoffMs
  }, REQUEST_TIMEOUT_MS)

  try {
    // 请求创建本身可能同步抛错（client 结构异常 / getter 抛错），必须与注册一起纳入 try。
    const transport = Promise.resolve(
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
    )
    registerTransport(scheduler, transport)

    const result = await transport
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
    recordFailure(scheduler, batch, scheduler.disposed ? "aborted" : "transport")
  } finally {
    clearTimeout(softTimeout)
    scheduler.controller = undefined
    scheduler.inflight = false
    if (!scheduler.disposed && scheduler.queue.length > 0) {
      const delay = Math.max(scheduler.backoffUntil - Date.now(), FLUSH_INTERVAL_MS)
      schedule(scheduler, delay)
    }
  }
}

function registerTransport(scheduler: Scheduler, transport: Promise<unknown>) {
  const ledger = scheduler.ledger
  ledger.pending++
  if (ledger.pending === 1) ledger.since = Date.now()
  ledger.stallCounted = false
  void transport.then(
    () => settleTransport(scheduler),
    () => settleTransport(scheduler),
  )
}

function settleTransport(scheduler: Scheduler) {
  const ledger = scheduler.ledger
  ledger.pending = Math.max(0, ledger.pending - 1)
  if (ledger.pending > 0) return
  ledger.since = 0
  ledger.stallCounted = false
  reclaimLedger(scheduler)
}

function reset(scheduler: Scheduler, reason: "disable" | "dispose") {
  if (scheduler.timer) {
    clearTimeout(scheduler.timer)
    scheduler.timer = undefined
  }
  // 队列与尚未上报的丢弃计数都要计入统计，避免销毁 / 关闭时静默丢失。
  const lost = scheduler.queue.length + scheduler.dropped
  if (lost > 0) {
    if (reason === "disable") counters.droppedByDisable += lost
    else counters.droppedByDispose += lost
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
  options?: string | { directory?: string; identity?: string },
): PerfLogger & { dispose(): void } {
  const directory = typeof options === "string" ? options : options?.directory
  const scheduler = schedulerFor(client, typeof options === "string" ? undefined : options?.identity)
  const state: LoggerState = { client, directory, scheduler, disposed: false }
  scheduler.loggers.add(state)

  const send = (level: PerfLevel, prefix: string, event: string, extra?: Record<string, unknown>) => {
    // dispose 之后旧 logger 永久失效：既不重新创建调度器，也不重新入队。
    if (state.disposed || scheduler.disposed) return
    if (disabled()) return
    // 完整异常隔离：extra 可能是带 getter / Proxy 的对象，取值与序列化都可能抛错；
    // 日志链路的任何异常都不得影响业务调用方。
    try {
      const entry = createEntry(state, level, prefix, event, extra)
      if (!entry) return
      enqueue(scheduler, entry)
    } catch {
      counters.entryErrors++
    }
  }

  const logger: PerfLogger & { dispose(): void } = {
    debug: (prefix, event, extra) => send("debug", prefix, event, extra),
    info: (prefix, event, extra) => send("info", prefix, event, extra),
    warn: (prefix, event, extra) => send("warn", prefix, event, extra),
    error: (prefix, event, extra) => send("error", prefix, event, extra),
    dispose: () => disposePerfLogger(logger),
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
  reset(scheduler, "dispose")
  // 销毁时**不 abort** 在途请求：实测表明 abort 会让客户端 Promise 提前收敛，
  // 而服务端请求可能仍在执行，此时释放在途名额会让同连接的新 Scheduler 发出重叠请求。
  // 正确做法是保留名额直到传输自然收敛；本 Scheduler 已停止发送，不会再有新请求。
  scheduler.controller = undefined
  // 引用计数 -1；账本只有在「无活跃 Scheduler 引用 且 在途归零」时才回收。
  const ledger = scheduler.ledger
  ledger.owners = Math.max(0, ledger.owners - 1)
  reclaimLedger(scheduler)
  if (scheduler.identity) {
    if (byIdentity.get(scheduler.identity) === scheduler) byIdentity.delete(scheduler.identity)
    return
  }
  if (byClient.get(state.client) === scheduler) byClient.delete(state.client)
}
