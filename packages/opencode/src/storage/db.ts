import { type SQLiteTransaction } from "drizzle-orm/sqlite-core"
import { sql } from "drizzle-orm"
export * from "drizzle-orm"
import { LocalContext } from "@/util/local-context"
import { lazy } from "../util/lazy"
import { Global } from "@opencode-ai/core/global"
import * as Log from "@opencode-ai/core/util/log"
import { NamedError } from "@opencode-ai/core/util/error"
import z from "zod"
import path from "path"
import { readFileSync, readdirSync, existsSync, statSync } from "fs"
import { Flag } from "@opencode-ai/core/flag/flag"
import { InstallationChannel } from "@opencode-ai/core/installation/version"
import { InstanceState } from "@/effect/instance-state"
import { iife } from "@/util/iife"
import { init, migrate } from "#db"

declare const OCTO_MIGRATIONS: { sql: string; timestamp: number; name: string }[] | undefined

export const NotFoundError = NamedError.create(
  "NotFoundError",
  z.object({
    message: z.string(),
  }),
)

const log = Log.create({ service: "db" })

export function getChannelPath() {
  if (["latest", "beta", "prod"].includes(InstallationChannel) || Flag.OPENCODE_DISABLE_CHANNEL_DB)
    return path.join(Global.Path.data, "opencode.db")
  const safe = InstallationChannel.replace(/[^a-zA-Z0-9._-]/g, "-")
  return path.join(Global.Path.data, `opencode-${safe}.db`)
}

export const Path = iife(() => {
  if (Flag.OPENCODE_DB) {
    if (Flag.OPENCODE_DB === ":memory:" || path.isAbsolute(Flag.OPENCODE_DB)) return Flag.OPENCODE_DB
    return path.join(Global.Path.data, Flag.OPENCODE_DB)
  }
  return getChannelPath()
})

export type Transaction = SQLiteTransaction<"sync", void>

type Client = ReturnType<typeof init>

type Journal = { sql: string; timestamp: number; name: string }[]

function applyMigrations(db: Client, entries: Journal) {
  migrate(db, resumableMigrations(db, entries))
}

export function resumableMigrations(db: Client, entries: Journal) {
  return entries.map((entry) => ({
    ...entry,
    sql: entry.sql.replace(
      /ALTER TABLE `([^`]+)` ADD `([^`]+)` [^;]+;/g,
      (statement, table, column) =>
        db.all<{ name: string }>(sql.raw(`PRAGMA table_info(\`${table}\`)`)).some((item) => item.name === column)
          ? "SELECT 1;"
          : statement,
    ),
  }))
}

function time(tag: string) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(tag)
  if (!match) return 0
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  )
}

function migrations(dir: string): Journal {
  const dirs = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

  const sql = dirs
    .map((name) => {
      const file = path.join(dir, name, "migration.sql")
      if (!existsSync(file)) return
      return {
        sql: readFileSync(file, "utf-8"),
        timestamp: time(name),
        name,
      }
    })
    .filter(Boolean) as Journal

  return sql.sort((a, b) => a.timestamp - b.timestamp)
}

export const Client = lazy(() => {
  log.info("opening database", { path: Path })

  const db = init(Path)

  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA synchronous = NORMAL")
  db.run("PRAGMA busy_timeout = 5000")
  db.run("PRAGMA cache_size = -64000")
  db.run("PRAGMA foreign_keys = ON")
  db.run("PRAGMA wal_checkpoint(PASSIVE)")
  // 自动 checkpoint 在提交语句内做 fsync + WAL→主库搬运:慢盘/杀毒机器实测单语句
  // 1013ms、事件循环 2.3s 零 CPU 停顿(2026-12-18 用户日志),正是「建第 N 个会话
  // 卡一下」的元凶。关掉,改空闲时机主动 TRUNCATE(见 maybeCheckpoint 及其
  // 兜底对策说明);OPENCODE_DB_IDLE_CHECKPOINT=0 可一键回退默认行为。
  if (IDLE_CHECKPOINT_ENABLED) db.run("PRAGMA wal_autocheckpoint = 0")
  if (!checkpointTimer) {
    checkpointTimer = setInterval(maybeCheckpoint, IDLE_CHECKPOINT_MS)
    checkpointTimer.unref?.()
  }

  // Apply schema migrations
  const entries =
    typeof OCTO_MIGRATIONS !== "undefined"
      ? OCTO_MIGRATIONS
      : migrations(path.join(import.meta.dirname, "../../migration"))
  if (entries.length > 0) {
    log.info("applying migrations", {
      count: entries.length,
      mode: typeof OCTO_MIGRATIONS !== "undefined" ? "bundled" : "dev",
    })
    if (Flag.OPENCODE_SKIP_MIGRATIONS) {
      for (const item of entries) {
        item.sql = "select 1;"
      }
    }
    applyMigrations(db, entries)
  }

  return db
})

// ── 空闲 checkpoint 调度 ──────────────────────────────────────
// WAL 超过软阈值且 DB 空闲 ≥10s → TRUNCATE checkpoint(搬运+fsync 全部发生在
// 用户无操作的窗口);持续活跃导致一直没机会跑时,硬上限强制收一次兜底。
// 调度与所有 bun:sqlite 操作同在事件循环上,检查→执行是同步块,不会与
// 事务交错。
//
// 兜底对策(每项风险都有出口):
// - 逃生开关:OPENCODE_DB_IDLE_CHECKPOINT=0 关闭本机制,恢复 SQLite 默认
//   autocheckpoint(1000 页)——用户机器上若出现新问题可一键回退;
// - TRUNCATE 被并发读阻塞时返回 busy=1 → 跳过本轮下个 tick 重试,不重试轰炸;
// - checkpoint.slow 慢日志:兜底强收若在慢盘上停顿超阈值,日志直接可见可调参;
// - 硬上限 16MB:极端持续写入下单次强收 ~0.3-0.5s,仍优于默认「每 4MB 在
//   用户操作路径上停顿一次」的累计代价。
const IDLE_CHECKPOINT_MS = 30_000
const IDLE_REQUIRED_MS = 10_000
const WAL_SOFT_BYTES = 1024 * 1024
const WAL_HARD_BYTES = 16 * 1024 * 1024
const IDLE_CHECKPOINT_ENABLED = truthyEnv("OPENCODE_DB_IDLE_CHECKPOINT")
let checkpointTimer: ReturnType<typeof setInterval> | undefined

function truthyEnv(name: string) {
  const value = process.env[name]
  return !(value === "0" || value === "false" || value === "off")
}

function maybeCheckpoint() {
  if (!IDLE_CHECKPOINT_ENABLED) return
  if (Path === ":memory:") return
  let stat
  try {
    stat = statSync(`${Path}-wal`)
  } catch {
    return
  }
  const walBytes = stat.size
  if (stat.size < WAL_SOFT_BYTES) return
  // 只看 WAL 文件 mtime:读操作不触碰 -wal(读走 shm/WAL-index),mtime 变化 = 写。
  // 后台周期性读(schedule tick/状态查询)不会把「空闲」永久续期——这正是
  // 上一版 lastDbActivity 的缺陷,实测 45s 空闲后调度器始终不触发。
  const idleFor = Date.now() - stat.mtimeMs
  if (stat.size < WAL_HARD_BYTES && idleFor < IDLE_REQUIRED_MS) return
  const startedAt = Date.now()
  const result = Client()
    .all<{ busy: number; log: number; checkpointed: number }>(sql.raw("PRAGMA wal_checkpoint(TRUNCATE)"))
    .at(0)
  const durationMs = Date.now() - startedAt
  if (result?.busy) {
    // 有并发读持有 WAL → 本轮放弃,下个 tick 再试
    log.debug("idle checkpoint busy, will retry", { walBytes })
    return
  }
  if (durationMs >= SLOW_OP_MS) {
    log.warn("[OCTO-PERF][DB] event=checkpoint.slow", { durationMs, walBytes, thresholdMs: SLOW_OP_MS })
  }
}

export function close() {
  if (checkpointTimer) {
    clearInterval(checkpointTimer)
    checkpointTimer = undefined
  }
  if (!Client.loaded()) return
  Client().$client.close()
  Client.reset()
}

export type TxOrDb = Transaction | Client

const ctx = LocalContext.create<{
  tx: TxOrDb
  effects: (() => void | Promise<void>)[]
}>("database")

// 慢 DB 操作打点阈值:与 loop.monitor 的 warn 阈值同量级(事件循环 100ms 级
// 停顿的一半),一次 create 的单次提交通常 <2ms,慢机器上被拖到 50ms+ 即可定位。
const SLOW_OP_MS = 50

// 慢日志带调用栈:只在实际变慢时构造(正常路径零开销),下一份用户日志能
// 直接看到是哪条语句/哪个调用点在慢盘上停顿。
function slowStack() {
  return new Error().stack?.split("\n").slice(2, 7).join("\n")
}

export function use<T>(callback: (trx: TxOrDb) => T): T {
  try {
    return callback(ctx.use().tx)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      const effects: (() => void | Promise<void>)[] = []
      // bun:sqlite 全同步:顶层 use 是自动提交(每次写 = 一次磁盘级 WAL 提交)。
      // 慢事务打点与 transaction 同款——「建多个对话卡住」的机器相关性归因
      // (慢盘/杀毒实时扫描把每次提交拖到几十~几百 ms)直接靠这些日志量化。
      const startedAt = Date.now()
      const result = ctx.provide({ effects, tx: Client() }, () => callback(Client()))
      const durationMs = Date.now() - startedAt
      if (durationMs >= SLOW_OP_MS) {
        log.warn("[OCTO-PERF][DB] event=use.slow", { durationMs, thresholdMs: SLOW_OP_MS, stack: slowStack() })
      }
      for (const effect of effects) effect()
      return result
    }
    throw err
  }
}

export function effect(fn: () => any | Promise<any>) {
  const bound = InstanceState.bind(fn)
  try {
    ctx.use().effects.push(bound)
  } catch {
    bound()
  }
}

type NotPromise<T> = T extends Promise<any> ? never : T

export function transaction<T>(
  callback: (tx: TxOrDb) => NotPromise<T>,
  options?: {
    behavior?: "deferred" | "immediate" | "exclusive"
  },
): NotPromise<T> {
  try {
    return callback(ctx.use().tx)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      const effects: (() => void | Promise<void>)[] = []
      const txCallback = InstanceState.bind((tx: TxOrDb) => ctx.provide({ tx, effects }, () => callback(tx)))
      const startedAt = Date.now()
      const result = Client().transaction(txCallback, { behavior: options?.behavior })
      const durationMs = Date.now() - startedAt
      if (durationMs >= SLOW_OP_MS) {
        log.warn("[OCTO-PERF][DB] event=tx.slow", { durationMs, thresholdMs: SLOW_OP_MS, stack: slowStack() })
      }
      for (const effect of effects) effect()
      return result as NotPromise<T>
    }
    throw err
  }
}

export * as Database from "./db"
