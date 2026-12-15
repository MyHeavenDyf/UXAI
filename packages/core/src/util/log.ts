export * as Log from "./log"

import path from "path"
import fs from "fs/promises"
import { createWriteStream, type WriteStream } from "fs"
import * as Global from "../global"
import z from "zod"
import { Glob } from "./glob"

export const Level = z.enum(["DEBUG", "INFO", "WARN", "ERROR"]).meta({ ref: "LogLevel", description: "Log level" })
export type Level = z.infer<typeof Level>

const levelPriority: Record<Level, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
}
const keep = 10

// 硬上限：单文件 20MB、最多 5 个归档、整个日志目录 MAX_DIR_BYTES。
// 队列同时限制条数与 UTF-8 字节数；满时循环淘汰低优先级日志并计数，绝不阻塞业务主链路。
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_ARCHIVES = 5
const MAX_DIR_BYTES = 200 * 1024 * 1024
const MAX_QUEUE_ENTRIES = 2000
const MAX_QUEUE_BYTES = 8 * 1024 * 1024
const MAX_ENTRY_BYTES = 1 * 1024 * 1024
const MAX_LOGGERS = 256
const SUMMARY_INTERVAL_MS = 60_000

let level: Level = "INFO"

function shouldLog(input: Level): boolean {
  return levelPriority[input] >= levelPriority[level]
}

export type Logger = {
  debug(message?: any, extra?: Record<string, any>): void
  info(message?: any, extra?: Record<string, any>): void
  error(message?: any, extra?: Record<string, any>): void
  warn(message?: any, extra?: Record<string, any>): void
  tag(key: string, value: string): Logger
  clone(): Logger
  time(
    message: string,
    extra?: Record<string, any>,
  ): {
    stop(): void
    [Symbol.dispose](): void
  }
}

const loggers = new Map<string, Logger>()

export const Default = create({ service: "default" })

export interface Options {
  print: boolean
  dev?: boolean
  level?: Level
}

let logpath = ""
export function file() {
  return logpath
}

type Queued = { chunk: string; priority: number; bytes: number }

let stream: WriteStream | undefined
let streamBytes = 0
let queue: Queued[] = []
let queueBytes = 0
let pumping = false
let degraded = false
let dropped = 0
let written = 0
let rotated = 0
let truncated = 0
let rotationFailures = 0
let failures = 0
let summaryTimer: ReturnType<typeof setInterval> | undefined

function toStderr(chunk: string) {
  try {
    process.stderr.write(chunk)
  } catch {
    // stderr 也不可写时只能放弃，不能让日志系统抛错影响业务。
  }
}

function truncateToBytes(chunk: string, limit: number) {
  // 按 UTF-8 字节截断，避免切在多字节字符中间。
  const buf = Buffer.from(chunk, "utf8")
  if (buf.length <= limit) return chunk
  let end = limit
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString("utf8") + "…[truncated]\n"
}

function enqueue(chunk: string, priority: number) {
  // 写入失败后不能永久静默丢弃 ERROR/WARN：降级到 stderr，其余级别计数丢弃。
  if (degraded) {
    if (priority >= levelPriority.WARN) toStderr(chunk)
    else dropped++
    return
  }
  let bytes = Buffer.byteLength(chunk, "utf8")
  if (bytes > MAX_ENTRY_BYTES) {
    chunk = truncateToBytes(chunk, MAX_ENTRY_BYTES)
    bytes = Buffer.byteLength(chunk, "utf8")
    truncated++
  }
  // 循环淘汰直到同时满足条数与字节上限；单条已保证 <= MAX_ENTRY_BYTES < MAX_QUEUE_BYTES。
  while (
    queue.length > 0 &&
    (queue.length >= MAX_QUEUE_ENTRIES || queueBytes + bytes > MAX_QUEUE_BYTES)
  ) {
    let index = -1
    let lowest = priority
    for (let i = 0; i < queue.length; i++) {
      if (queue[i]!.priority < lowest) {
        lowest = queue[i]!.priority
        index = i
      }
    }
    if (index === -1) {
      dropped++
      return
    }
    queueBytes -= queue[index]!.bytes
    queue.splice(index, 1)
    dropped++
  }
  queue.push({ chunk, priority, bytes })
  queueBytes += bytes
  pump()
}

function pump() {
  if (pumping || degraded) return
  pumping = true
  try {
    while (queue.length > 0) {
      if (!stream) break
      const item = queue[0]!
      if (streamBytes > 0 && streamBytes + item.bytes > MAX_FILE_BYTES) {
        pumping = false
        rotate()
        return
      }
      queue.shift()
      queueBytes -= item.bytes
      streamBytes += item.bytes
      written++
      if (!stream.write(item.chunk)) {
        stream.once("drain", () => {
          pumping = false
          pump()
        })
        return
      }
    }
  } catch {
    degrade()
  }
  pumping = false
}

function degrade() {
  failures++
  degraded = true
  stream = undefined
  // 把队列里尚未落盘的 WARN/ERROR 立刻转给 stderr，避免关键日志随队列一起丢弃。
  const pending = queue
  queue = []
  queueBytes = 0
  for (const item of pending) {
    if (item.priority >= levelPriority.WARN) toStderr(item.chunk)
    else dropped++
  }
  toStderr(`[log] file sink failed, degraded to stderr (failures=${failures})\n`)
}

function open(target: string, initialBytes = 0) {
  const next = createWriteStream(target, { flags: "a" })
  next.on("error", () => {
    // 日志系统异常不得导致业务请求失败：降级到 stderr，而不是永久静默。
    degrade()
  })
  stream = next
  // 按传入的真实大小初始化，避免滚动失败后计数归零导致单文件突破上限。
  streamBytes = initialBytes
  degraded = false
}

/**
 * 等待文件句柄真正 close（'close' 事件），而不是 end() 的 finish 回调：
 * Windows 下 fd 未释放时 rename 会 EBUSY/EPERM。
 *
 * 返回 true 仅代表「确认已关闭」。超时或 error 返回 false——调用方此时不得再打开
 * 第二个写入流，否则新旧两个流会同时写同一路径。
 */
function closeStream(target: WriteStream | undefined): Promise<boolean> {
  if (!target) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (clean: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(clean)
    }
    const timer = setTimeout(() => {
      toStderr("[log] stream close timed out, handle may still be open\n")
      finish(false)
    }, 2000)
    timer.unref?.()
    target.once("close", () => finish(true))
    target.once("error", () => finish(false))
    target.end()
  })
}

function rotate() {
  const current = stream
  stream = undefined
  void (async () => {
    try {
      const cleanClose = await closeStream(current)
      if (!cleanClose) {
        // 句柄可能仍未释放：不能再打开第二个流写同一文件，明确降级到 stderr。
        // 恢复需要进程重启，这是评审要求的「优先降级」策略。
        degrade()
        return
      }
      if (!logpath) return
      for (let index = MAX_ARCHIVES - 1; index >= 1; index--) {
        await fs.rename(`${logpath}.${index}`, `${logpath}.${index + 1}`).catch(() => {})
      }
      const rolled = await fs.rename(logpath, `${logpath}.1`).then(
        () => true,
        () => false,
      )
      await enforceDirLimit(path.dirname(logpath))
      if (degraded) return
      if (rolled) {
        // 只有真正 rename 成功才算一次成功滚动。
        rotated++
        rotationFailures = 0
        open(logpath, 0)
      } else {
        // rename 失败：旧文件仍在。必须按真实大小继续计数，否则 streamBytes=0 会让
        // 单文件无上限增长，20MB 硬上限失效。
        rotationFailures++
        const size = await fs.stat(logpath).then((info) => info.size).catch(() => streamBytes)
        toStderr(`[log] rotate failed, keep existing file (size=${size} failures=${rotationFailures})\n`)
        if (rotationFailures >= 3 && size >= MAX_FILE_BYTES) {
          // 连续滚动失败且文件已达上限：明确降级，避免无限重试与无上限增长。
          degrade()
          return
        }
        open(logpath, size)
      }
      pump()
    } catch {
      degrade()
    }
  })()
}

/** 整个日志目录（含其他进程留下的时间戳文件与全部归档）总空间硬上限。 */
async function enforceDirLimit(dir: string) {
  const entries = await fs.readdir(dir).catch(() => [] as string[])
  const logs = entries.filter((entry) => entry.includes(".log"))
  const stats = await Promise.all(
    logs.map(async (entry) => {
      const info = await fs.stat(path.join(dir, entry)).catch(() => undefined)
      return { entry, size: info?.size ?? 0, mtime: info?.mtimeMs ?? 0 }
    }),
  )
  let total = stats.reduce((sum, item) => sum + item.size, 0)
  if (total <= MAX_DIR_BYTES) return
  const current = path.basename(logpath)
  for (const item of stats.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= MAX_DIR_BYTES) break
    // 正在写入的当前文件不删，交给滚动处理。
    if (item.entry === current) continue
    await fs.unlink(path.join(dir, item.entry)).catch(() => {})
    total -= item.size
  }
}

function startSummary() {
  if (summaryTimer) return
  summaryTimer = setInterval(() => {
    const snapshot = stats()
    // 只在出现异常时输出，避免「每条日志再生成一条日志」。
    if (snapshot.dropped === 0 && !snapshot.degraded && snapshot.queue < MAX_QUEUE_ENTRIES / 2) return
    const line = `[log] summary queue=${snapshot.queue} queueBytes=${snapshot.queueBytes} dropped=${snapshot.dropped} written=${snapshot.written} rotated=${snapshot.rotated} truncated=${snapshot.truncated} failures=${snapshot.failures} fileBytes=${snapshot.fileBytes} degraded=${snapshot.degraded}\n`
    if (degraded) toStderr(line)
    else enqueue(line, levelPriority.WARN)
    dropped = 0
  }, SUMMARY_INTERVAL_MS)
  summaryTimer.unref?.()
}

let sink: (chunk: string, priority: number) => void = (chunk) => {
  process.stderr.write(chunk)
}

export async function init(options: Options) {
  if (options.level) level = options.level
  void cleanup(Global.Path.log)
  if (options.print) return
  logpath = path.join(
    Global.Path.log,
    options.dev ? "dev.log" : new Date().toISOString().split(".")[0].replace(/:/g, "") + ".log",
  )
  await fs.truncate(logpath).catch(() => {})
  queue = []
  queueBytes = 0
  pumping = false
  degraded = false
  dropped = 0
  written = 0
  rotated = 0
  truncated = 0
  failures = 0
  stream?.end()
  stream = undefined
  rotationFailures = 0
  open(logpath, 0)
  sink = (chunk, priority) => enqueue(chunk, priority)
  startSummary()
}

export function stats() {
  return {
    queue: queue.length,
    queueBytes,
    dropped,
    written,
    rotated,
    truncated,
    failures,
    rotationFailures,
    fileBytes: streamBytes,
    degraded,
    loggers: loggers.size,
  }
}

async function cleanup(dir: string) {
  const files = (
    await Glob.scan("????-??-??T??????.log", {
      cwd: dir,
      absolute: false,
      include: "file",
    }).catch(() => [])
  )
    .filter((file) => path.basename(file) === file)
    .sort()
  if (files.length <= keep) return

  const doomed = files.slice(0, -keep)
  await Promise.all(doomed.map((file) => fs.unlink(path.join(dir, file)).catch(() => {})))
  await enforceDirLimit(dir)
}

function formatError(error: Error, depth = 0): string {
  const result = error.message
  return error.cause instanceof Error && depth < 10
    ? result + " Caused by: " + formatError(error.cause, depth + 1)
    : result
}

let last = Date.now()
export function create(tags?: Record<string, any>) {
  tags = tags || {}

  const service = tags["service"]
  if (service && typeof service === "string") {
    const cached = loggers.get(service)
    if (cached) {
      // 刷新插入顺序，使 LRU 淘汰不会误删活跃 logger。
      loggers.delete(service)
      loggers.set(service, cached)
      return cached
    }
  }

  function build(message: any, extra?: Record<string, any>) {
    const prefix = Object.entries({
      ...tags,
      ...extra,
    })
      .filter(([_, value]) => value !== undefined && value !== null)
      .map(([key, value]) => {
        const prefix = `${key}=`
        if (value instanceof Error) return prefix + formatError(value)
        if (typeof value === "object") return prefix + JSON.stringify(value)
        return prefix + value
      })
      .join(" ")
    const next = new Date()
    const diff = next.getTime() - last
    last = next.getTime()
    return [next.toISOString().split(".")[0], "+" + diff + "ms", prefix, message].filter(Boolean).join(" ") + "\n"
  }

  function emit(input: Level, message?: any, extra?: Record<string, any>) {
    if (!shouldLog(input)) return
    sink(input + " " + build(message, extra), levelPriority[input])
  }

  const result: Logger = {
    debug(message?: any, extra?: Record<string, any>) {
      emit("DEBUG", message, extra)
    },
    info(message?: any, extra?: Record<string, any>) {
      emit("INFO", message, extra)
    },
    error(message?: any, extra?: Record<string, any>) {
      emit("ERROR", message, extra)
    },
    warn(message?: any, extra?: Record<string, any>) {
      emit("WARN", message, extra)
    },
    tag(key: string, value: string) {
      if (tags) tags[key] = value
      return result
    },
    clone() {
      return create({ ...tags })
    },
    time(message: string, extra?: Record<string, any>) {
      const now = Date.now()
      result.info(message, { status: "started", ...extra })
      function stop() {
        result.info(message, {
          status: "completed",
          duration: Date.now() - now,
          ...extra,
        })
      }
      return {
        stop,
        [Symbol.dispose]() {
          stop()
        },
      }
    },
  }

  if (service && typeof service === "string") {
    // /log 路由使用客户端传入的 service 名，Map 必须有界，否则可被撑爆。
    while (loggers.size >= MAX_LOGGERS) {
      const oldest = loggers.keys().next()
      if (oldest.done) break
      loggers.delete(oldest.value)
    }
    loggers.set(service, result)
  }

  return result
}
