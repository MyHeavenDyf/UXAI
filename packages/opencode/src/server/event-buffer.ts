import { GlobalBus, type GlobalEvent } from "@/bus/global"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "event-buffer" })

/**
 * M10-D-9 (R-138): `Last-Event-ID` 断线增量补发所需的**有界环形缓冲**。
 *
 * 断线窗口内的事件必须能被补发，而服务端此前从不写 SSE `id:`，客户端
 * `Last-Event-ID` 因此永远是惰性的。记录必须发生在**事件产生路径**
 * （`GlobalBus.emit`）而不是 SSE 发送路径：否则所有客户端都断开期间产生的事件
 * 不会进缓冲，重连时就会「命中游标却无事件可补」，客户端带着 `resumed=true`
 * 跳过全量重同步，状态永久不同步。
 *
 * 与已删除的 `src/server/event-replay.ts`（R-71 判定为只写不读的死代码）的关系：
 * 本模块**不是**它的恢复版，只覆盖「global 事件流 + 单调 id + 环形缓冲 + 溢出降级」
 * 这一条最小闭环，且**只有一个写入口**（`record`，挂在 GlobalBus 上）。若将来恢复
 * `event-replay`，必须先下线本模块，禁止两套缓冲双写。
 *
 * 关键不变量：
 * - 每个 GlobalBus 事件恰好分配一个单调递增序号，id 形如 `<epoch>:<seq>`；
 *   epoch 每进程随机，因此**进程重启后旧游标必然失效**（显式降级，不会误判续传）。
 * - 缓冲保留的是「序号连续的后缀」：淘汰永远从最旧开始，所以
 *   `cursor + 1 >= oldestSeq` 即代表游标之后的事件一条未丢。
 * - 任何无法保证「一条不丢」的情况（epoch 不符 / 游标超前 / 已被淘汰 / 单条超大）
 *   一律返回 `degraded`，由调用方回 `resumed: false`，客户端走全量重同步。
 *   **绝不静默丢事件**。
 * - `server.connected` / `server.heartbeat` 由各连接自行合成，**不进缓冲也不带 id**：
 *   客户端只要看到 `id:` 行就会推进游标，若给它们发 id，游标会指向缓冲里查不到的
 *   位置，下次重连必然降级。
 */

/** 最多保留的事件条数（超出后从最旧开始淘汰）。 */
export const MAX_EVENTS = 2_000
/** 最多保留的累计字节数（与条数上限同时生效，先到先淘汰）。 */
export const MAX_BYTES = 8 * 1024 * 1024
/** 单条事件超过该字节数只记录「墓碑」：序号连续，但该条不可回放 → 命中即降级。 */
export const MAX_ENTRY_BYTES = 1024 * 1024

/** 一帧 SSE：`id` 缺省表示该帧不推进客户端游标（心跳 / server.connected）。 */
export type Frame = { id?: string; data: string }

/** `none` = 无游标的新连接；`resumed` = 游标之后的事件已全部补发；`degraded` = 无法保证不丢，客户端必须全量重同步。 */
export type ResumeStatus = "none" | "resumed" | "degraded"

type Entry = { id: string; seq: number; data: string | undefined; bytes: number }

type Plan =
  | { status: "none"; reason: string; entries: Entry[] }
  | { status: "resumed"; reason: string; entries: Entry[] }
  | { status: "degraded"; reason: string; entries: Entry[] }

const epoch = crypto.randomUUID()
const ring: Array<Entry | undefined> = new Array(MAX_EVENTS)
const listeners = new Set<(frame: Frame) => void>()
let head = 0
let size = 0
let bytes = 0
let seq = 0
let armed = false

function evictOldest() {
  const dropped = ring[head]
  ring[head] = undefined
  head = (head + 1) % MAX_EVENTS
  size -= 1
  bytes -= dropped?.bytes ?? 0
}

function push(entry: Entry) {
  if (size === MAX_EVENTS) evictOldest()
  ring[(head + size) % MAX_EVENTS] = entry
  size += 1
  bytes += entry.bytes
  // 字节上限与条数上限同时生效；至少保留最新一条，避免缓冲被清空后游标语义错乱。
  while (bytes > MAX_BYTES && size > 1) evictOldest()
}

function record(event: GlobalEvent) {
  const data = JSON.stringify(event)
  const current = ++seq
  const id = `${epoch}:${current}`
  const length = Buffer.byteLength(data, "utf8")
  const replayable = length <= MAX_ENTRY_BYTES
  push({ id, seq: current, data: replayable ? data : undefined, bytes: replayable ? length : 0 })
  for (const listener of listeners) listener({ id, data })
}

function arm() {
  if (armed) return
  armed = true
  // 记录器只挂一次且永不解绑：客户端全部断开期间产生的事件同样要进缓冲。
  GlobalBus.on("event", record)
}

function retained(after: number) {
  return Array.from({ length: size }, (_, index) => ring[(head + index) % MAX_EVENTS]!).filter(
    (entry) => entry.seq > after,
  )
}

function degraded(reason: string): Plan {
  log.warn("resume degraded", { reason, seq, size })
  return { status: "degraded", reason, entries: [] }
}

function plan(lastEventId?: string): Plan {
  const header = lastEventId?.trim()
  if (!header) return { status: "none", reason: "no-cursor", entries: [] }
  const [cursorEpoch, rawSeq] = header.split(":")
  const cursor = Number(rawSeq)
  if (cursorEpoch !== epoch) return degraded("unknown-epoch")
  if (!Number.isSafeInteger(cursor) || cursor < 0) return degraded("invalid-cursor")
  if (cursor > seq) return degraded("cursor-ahead")
  if (cursor === seq) return { status: "resumed", reason: "up-to-date", entries: [] }
  const oldest = seq - size + 1
  if (cursor + 1 < oldest) return degraded("evicted")
  const entries = retained(cursor)
  if (entries.some((entry) => entry.data === undefined)) return degraded("oversized-entry")
  return { status: "resumed", reason: "replay", entries }
}

/**
 * 订阅全局事件流，并（若有可用游标）**先按序补发**游标之后的事件，再接上实时流。
 *
 * 整个过程是同步的：游标判定、缺帧补发、监听器注册之间不可能插入新的 emit，
 * 因此补发与实时流之间既不会重复也不会乱序。
 */
export function open(listener: (frame: Frame) => void, lastEventId?: string) {
  arm()
  const resolved = plan(lastEventId)
  if (resolved.status === "resumed") {
    for (const entry of resolved.entries) listener({ id: entry.id, data: entry.data! })
  }
  listeners.add(listener)
  return {
    status: resolved.status,
    reason: resolved.reason,
    replayed: resolved.status === "resumed" ? resolved.entries.length : 0,
    unsubscribe: () => {
      listeners.delete(listener)
    },
  }
}

/** 观测用：当前序号、保留条数与字节数。 */
export function stats() {
  return { epoch, seq, size, bytes, listeners: listeners.size }
}

/** 仅供测试：清空缓冲与监听器，回到未挂载状态。 */
export function reset() {
  listeners.clear()
  if (armed) GlobalBus.off("event", record)
  armed = false
  head = 0
  size = 0
  bytes = 0
  seq = 0
  ring.fill(undefined)
}
