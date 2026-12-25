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
import { MCPDiagnostics } from "@/mcp/diagnostics"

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
  // 极端慢盘机器的 opt-in 杠杆:OPENCODE_DB_SYNCHRONOUS=off 时 checkpoint 不做
  // fsync(纯页拷贝),实测该机型 1MB checkpoint 从 ~1s 降到 ~0.2s。代价:掉电
  // 丢失最近若干秒的已提交事务(进程崩溃不丢,仅 OS/掉电级故障)——会话/消息
  // 数据可再生,用户可自行权衡;默认保持 NORMAL。
  if (process.env.OPENCODE_DB_SYNCHRONOUS === "off") db.run("PRAGMA synchronous = OFF")
  else db.run("PRAGMA synchronous = NORMAL")
  db.run("PRAGMA busy_timeout = 5000")
  db.run("PRAGMA cache_size = -64000")
  db.run("PRAGMA foreign_keys = ON")
  db.run("PRAGMA wal_checkpoint(PASSIVE)")
  // autocheckpoint 阈值 1000 页(4MB) → 256 页(1MB):慢盘/杀毒机器上单次
  // 语句级 checkpoint 实测 ~1s(1013ms use.slow),缩小到 1/4 让停顿降到
  // 感知阈值附近、频率 4×(快盘上每次 ~ms 级,开销可忽略);WAL 常态更小,
  // 读扫描也更短。方向与空闲 checkpoint 实验(已回退)相反——该机型实测
  // 「宁可频繁小停顿,不要罕见大停顿」。
  db.run("PRAGMA wal_autocheckpoint = 256")
  // 空闲 checkpoint(把 fsync 搬出用户操作路径)——默认关闭,显式 opt-in:
  // OPENCODE_DB_IDLE_CHECKPOINT=1。2026-12-18 用户机器(极慢磁盘/疑似杀毒
  // 实时扫描)实测净负收益:WAL 涨到 16MB 才收导致读放大(全天变慢),写
  // 持续时空闲不成立、硬上限强收造成 27.5s 级零 CPU 大停顿。默认恢复 SQLite
  // 原生 autocheckpoint;机制保留供确认有收益的机器显式开启(见 maybeCheckpoint)。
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

  MCPDiagnostics.schema(db)
  return db
})

// ── 空闲 checkpoint 调度(默认关闭,OPENCODE_DB_IDLE_CHECKPOINT=1 开启)──
// WAL 超过软阈值且「写空闲」≥10s(用 WAL 文件 mtime 判定,读不触碰 -wal)
// → TRUNCATE checkpoint;持续活跃时硬上限强制收一次防无限增长。调度与所有
// bun:sqlite 操作同在事件循环上,检查→执行是同步块,不会与事务交错。
// TRUNCATE busy=1 时跳过本轮重试;慢于阈值打 checkpoint.slow。
const IDLE_CHECKPOINT_MS = 30_000
const IDLE_REQUIRED_MS = 10_000
const WAL_SOFT_BYTES = 1024 * 1024
const WAL_HARD_BYTES = 16 * 1024 * 1024
const IDLE_CHECKPOINT_ENABLED = ["1", "true", "on"].includes(
  (process.env.OPENCODE_DB_IDLE_CHECKPOINT ?? "").toLowerCase(),
)
let checkpointTimer: ReturnType<typeof setInterval> | undefined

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
  const result = Client()
    .all<{ busy: number; log: number; checkpointed: number }>(sql.raw("PRAGMA wal_checkpoint(TRUNCATE)"))
    .at(0)
  if (result?.busy) {
    // 有并发读持有 WAL → 本轮放弃,下个 tick 再试
    log.debug("idle checkpoint busy, will retry", { walBytes })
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

export function use<T>(callback: (trx: TxOrDb) => T): T {
  try {
    return callback(ctx.use().tx)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      const effects: (() => void | Promise<void>)[] = []
      const result = ctx.provide({ effects, tx: Client() }, () => callback(Client()))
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
      const result = Client().transaction(txCallback, { behavior: options?.behavior })
      for (const effect of effects) effect()
      return result as NotPromise<T>
    }
    throw err
  }
}

export * as Database from "./db"
