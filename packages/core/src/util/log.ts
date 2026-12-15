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

// 硬上限：单文件 20MB、最多 5 个历史文件、目录总量受 MAX_TOTAL_BYTES 约束。
// 队列有界（条数 + 字节），满时优先丢弃低优先级日志并计数，绝不阻塞业务主链路。
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_ARCHIVES = 5
const MAX_TOTAL_BYTES = MAX_FILE_BYTES * (MAX_ARCHIVES + 1)
const MAX_QUEUE_ENTRIES = 2000
const MAX_QUEUE_BYTES = 8 * 1024 * 1024
const MAX_LOGGERS = 256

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

type Queued = { chunk: string; priority: number }

let stream: WriteStream | undefined
let streamBytes = 0
let queue: Queued[] = []
let queueBytes = 0
let pumping = false
let broken = false
let dropped = 0
let written = 0
let rotated = 0

function enqueue(chunk: string, priority: number) {
  if (broken) return
  if (queue.length >= MAX_QUEUE_ENTRIES || queueBytes + chunk.length > MAX_QUEUE_BYTES) {
    if (priority < levelPriority.ERROR) {
      dropped++
      return
    }
    const index = queue.findIndex((item) => item.priority < priority)
    if (index === -1) {
      dropped++
      return
    }
    queueBytes -= queue[index]!.chunk.length
    queue.splice(index, 1)
    dropped++
  }
  queue.push({ chunk, priority })
  queueBytes += chunk.length
  pump()
}

function pump() {
  if (pumping || broken) return
  pumping = true
  try {
    while (queue.length > 0) {
      if (!stream) break
      const item = queue[0]!
      if (streamBytes > 0 && streamBytes + item.chunk.length > MAX_FILE_BYTES) {
        pumping = false
        rotate()
        return
      }
      queue.shift()
      queueBytes -= item.chunk.length
      streamBytes += item.chunk.length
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
    broken = true
    stream = undefined
  }
  pumping = false
}

function open(target: string) {
  const next = createWriteStream(target, { flags: "a" })
  next.on("error", () => {
    // 日志系统异常不得导致业务请求失败：降级为静默丢弃。
    broken = true
    stream = undefined
  })
  stream = next
  streamBytes = 0
}

function rotate() {
  const current = stream
  stream = undefined
  rotated++
  void (async () => {
    try {
      current?.end()
      if (!logpath) return
      for (let index = MAX_ARCHIVES - 1; index >= 1; index--) {
        await fs.rename(`${logpath}.${index}`, `${logpath}.${index + 1}`).catch(() => {})
      }
      await fs.rename(logpath, `${logpath}.1`).catch(() => {})
      await enforceTotal(logpath)
    } finally {
      if (!broken) {
        open(logpath)
        pump()
      }
    }
  })()
}

async function enforceTotal(target: string) {
  const dir = path.dirname(target)
  const base = path.basename(target)
  const entries = await fs.readdir(dir).catch(() => [] as string[])
  const mine = entries.filter((entry) => entry === base || entry.startsWith(base + "."))
  const stats = await Promise.all(
    mine.map(async (entry) => {
      const info = await fs.stat(path.join(dir, entry)).catch(() => undefined)
      return { entry, size: info?.size ?? 0, mtime: info?.mtimeMs ?? 0 }
    }),
  )
  const total = stats.reduce((sum, item) => sum + item.size, 0)
  if (total <= MAX_TOTAL_BYTES) return
  let remaining = total
  for (const item of stats.sort((a, b) => a.mtime - b.mtime)) {
    if (remaining <= MAX_TOTAL_BYTES) break
    await fs.unlink(path.join(dir, item.entry)).catch(() => {})
    remaining -= item.size
  }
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
  broken = false
  dropped = 0
  written = 0
  rotated = 0
  stream?.end()
  stream = undefined
  open(logpath)
  sink = (chunk, priority) => enqueue(chunk, priority)
}

export function stats() {
  return {
    queue: queue.length,
    queueBytes,
    dropped,
    written,
    rotated,
    fileBytes: streamBytes,
    broken,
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
