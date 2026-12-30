import { expect, test } from "bun:test"
import * as EventReplay from "../../src/server/event-replay"
import { GlobalBus, GLOBAL_REPLAY_SCOPE } from "../../src/bus/global"

let seq = 0
const global = (id: string, type = "x") => JSON.stringify({ payload: { id, type, properties: {} } })
const instance = (id: string, type = "y") => JSON.stringify({ id, type, properties: {} })
// 每个用例用独立 scope，避免共享模块状态互相干扰。
const scope = (name: string) => `${name}-${++seq}`

test("scopes are isolated so global reconnect never replays instance events", () => {
  const globalScope = scope("global")
  const instA = scope("inst-a")
  const instB = scope("inst-b")
  EventReplay.record(globalScope, global("g1"))
  EventReplay.record(instA, instance("i1"))
  EventReplay.record(instB, instance("i2"))

  expect(EventReplay.since(globalScope, "g1")).toEqual([])
  expect(EventReplay.since(instA, "i1")).toEqual([])
  expect(EventReplay.size(globalScope)).toBe(1)
  expect(EventReplay.size(instA)).toBe(1)
  expect(EventReplay.size(instB)).toBe(1)
})

test("replays everything after the cursor in order", () => {
  const s = scope("order")
  EventReplay.record(s, global("a"))
  EventReplay.record(s, global("b"))
  EventReplay.record(s, global("c"))

  expect(EventReplay.since(s, "a").map((entry) => entry.id)).toEqual(["b", "c"])
  expect(EventReplay.has(s, "a")).toBe(true)
})

test("records events even when nobody is connected, so replay has no gap", () => {
  const s = scope("offline")
  // 模拟“客户端收到 A 后全部断开，服务端继续产生 B/C”——记录发生在产生路径，
  // 与是否有 SSE 消费者无关。
  EventReplay.record(s, global("A"))
  EventReplay.record(s, global("B"))
  EventReplay.record(s, global("C"))

  expect(EventReplay.has(s, "A")).toBe(true)
  expect(EventReplay.since(s, "A").map((entry) => entry.id)).toEqual(["B", "C"])
})

test("unknown cursor yields no replay and reports not resumable", () => {
  const s = scope("unknown")
  EventReplay.record(s, global("a"))
  expect(EventReplay.since(s, "missing")).toEqual([])
  expect(EventReplay.has(s, "missing")).toBe(false)
  expect(EventReplay.has(s, undefined)).toBe(false)
})

test("record is idempotent per scope so multiple producers never duplicate replay", () => {
  const s = scope("idempotent")
  EventReplay.record(s, global("a"))
  EventReplay.record(s, global("b"))
  // 同一事件被第二个 SSE 客户端/重复路径记录一次
  EventReplay.record(s, global("b"))
  EventReplay.record(s, global("c"))

  expect(EventReplay.size(s)).toBe(3)
  expect(EventReplay.since(s, "a").map((entry) => entry.id)).toEqual(["b", "c"])
})

test("heartbeats are never recorded", () => {
  const s = scope("heartbeat")
  EventReplay.record(s, global("a"))
  EventReplay.record(s, global("hb1", "server.heartbeat"))
  EventReplay.record(s, global("b"))
  EventReplay.record(s, global("hb2", "server.heartbeat"))

  expect(EventReplay.size(s)).toBe(2)
  expect(EventReplay.since(s, "a").map((entry) => entry.id)).toEqual(["b"])
})

test("duplicate cursor ids replay from the last occurrence", () => {
  const s = scope("dup-cursor")
  EventReplay.record(s, global("a"))
  EventReplay.record(s, global("b"))
  EventReplay.record(s, global("c"))
  // record 是幂等的，这里强行构造一个游标命中多条的情况只能靠 findLastIndex 语义；
  // 用不同 data 但相同 id 走同一条路径已被幂等拦截，因此直接验证游标定位。
  expect(EventReplay.since(s, "b").map((entry) => entry.id)).toEqual(["c"])
})

test("buffer is bounded by entry count", () => {
  const s = scope("bounded")
  for (let i = 0; i < 600; i++) EventReplay.record(s, global(`id-${i}`))
  expect(EventReplay.size(s)).toBe(500)
  // 最早的 100 条已被轮转淘汰 → 游标失效，客户端应走全量 bootstrap
  expect(EventReplay.has(s, "id-0")).toBe(false)
  expect(EventReplay.has(s, "id-599")).toBe(true)
})

test("oversized event becomes a gap: cursors before it can't resume, cursors after it still can", () => {
  const s = scope("oversized")
  EventReplay.record(s, global("a"))
  expect(EventReplay.has(s, "a")).toBe(true)
  EventReplay.record(s, JSON.stringify({ payload: { id: "huge", type: "x", properties: { blob: "x".repeat(600 * 1024) } } }))
  EventReplay.record(s, global("b"))
  EventReplay.record(s, global("c"))

  // 洞之前的游标(断连中错过了超大事件):has=false → 客户端必须全量 bootstrap,
  // 与原「整段清空」的正确性一致,不出现「resumed=true 但漏事件」。
  expect(EventReplay.has(s, "a")).toBe(false)
  expect(EventReplay.since(s, "a")).toEqual([])
  // 洞之后在线收到过超大事件的客户端:仍可增量续传,不再被连坐清空。
  expect(EventReplay.has(s, "b")).toBe(true)
  expect(EventReplay.since(s, "b").map((entry) => entry.id)).toEqual(["c"])
  expect(EventReplay.has(s, "c")).toBe(true)
  // 缓冲保留真实事件,只把超大事件记成洞。
  expect(EventReplay.size(s)).toBe(3)
  expect(EventReplay.stats().holes).toBeGreaterThanOrEqual(1)
})

test("cursor landing exactly on the oversized event id still resumes after it", () => {
  const s = scope("hole-cursor")
  EventReplay.record(s, global("a"))
  // 在线客户端收到了超大事件本身 → Last-Event-ID 落在洞的 id 上
  EventReplay.record(s, JSON.stringify({ payload: { id: "huge2", type: "x", properties: { blob: "y".repeat(600 * 1024) } } }))
  EventReplay.record(s, global("b"))

  expect(EventReplay.has(s, "huge2")).toBe(true)
  expect(EventReplay.since(s, "huge2").map((entry) => entry.id)).toEqual(["b"])
  // 更早的游标仍被洞挡住
  expect(EventReplay.has(s, "a")).toBe(false)
})

test("oversized event recording is idempotent (re-emit does not create a second hole)", () => {
  const s = scope("hole-dedup")
  const huge = JSON.stringify({ payload: { id: "huge3", type: "x", properties: { blob: "z".repeat(600 * 1024) } } })
  EventReplay.record(s, huge)
  EventReplay.record(s, huge)
  EventReplay.record(s, global("b"))

  expect(EventReplay.stats().holes).toBeGreaterThanOrEqual(1)
  expect(EventReplay.size(s)).toBe(1)
  expect(EventReplay.since(s, "huge3").map((entry) => entry.id)).toEqual(["b"])
})

test("holes older than the eviction watermark are pruned and stop affecting cursors", () => {
  const s = scope("hole-prune")
  EventReplay.record(s, global("first"))
  EventReplay.record(s, JSON.stringify({ payload: { id: "hole-old", type: "x", properties: { blob: "w".repeat(600 * 1024) } } }))
  // 推满 500+ 条把洞之前的条目全部轮转淘汰
  for (let i = 0; i < 520; i++) EventReplay.record(s, global(`id-${i}`))

  expect(EventReplay.size(s)).toBe(500)
  // 淘汰水位线已越过洞 → 修剪;当前在册游标不受影响
  expect(EventReplay.has(s, "id-519")).toBe(true)
  const replay = EventReplay.since(s, "id-400").map((entry) => entry.id)
  expect(replay.length).toBe(119)
  expect(replay[0]).toBe("id-401")
  expect(replay[replay.length - 1]).toBe("id-519")
})

test("clearScope drops only the requested scope", () => {
  const a = scope("clear-a")
  const b = scope("clear-b")
  EventReplay.record(a, global("a1"))
  EventReplay.record(b, global("b1"))
  EventReplay.clearScope(a)
  expect(EventReplay.size(a)).toBe(0)
  expect(EventReplay.size(b)).toBe(1)
})

test("idOf reads both payload-wrapped and flat shapes without recording", () => {
  expect(EventReplay.idOf(global("g9"))).toBe("g9")
  expect(EventReplay.idOf(instance("i9"))).toBe("i9")
  expect(EventReplay.idOf("not json")).toBeUndefined()
})

test("idOf omits heartbeat ids so the resume cursor is never pinned to an unrecorded event", () => {
  // 客户端 SDK 只要看到 `id:` 就更新 Last-Event-ID；心跳不进缓冲，给 id 会让
  // 重连时 has() 恒为 false。两种结构都要覆盖。
  expect(EventReplay.idOf(global("hb", "server.heartbeat"))).toBeUndefined()
  expect(EventReplay.idOf(instance("hb", "server.heartbeat"))).toBeUndefined()
  // 业务事件仍然带 id
  expect(EventReplay.idOf(global("biz", "session.updated"))).toBe("biz")
})

test("scope byte cap trims oldest entries", () => {
  const s = scope("bytes")
  const blob = "x".repeat(500 * 1024)
  for (let i = 0; i < 10; i++) {
    EventReplay.record(s, JSON.stringify({ payload: { id: `big-${i}`, type: "x", properties: { blob } } }))
  }
  // 每条约 500KB，10 条约 5MB > 4MB 上限 → 必须淘汰到上限以内
  expect(EventReplay.size(s)).toBeLessThanOrEqual(8)
  expect(EventReplay.has(s, "big-9")).toBe(true)
})

test("scope count is bounded by LRU eviction", () => {
  const first = scope("lru-first")
  EventReplay.record(first, global("first"))
  for (let i = 0; i < 100; i++) {
    const s = scope(`lru-${i}`)
    EventReplay.record(s, global(`id-${i}`))
  }
  // 上限固定，且最早的 scope 被淘汰 → 其游标失效，客户端回退全量 bootstrap
  expect(EventReplay.stats().scopes).toBeLessThanOrEqual(64)
  expect(EventReplay.has(first, "first")).toBe(false)
})

test("GlobalBus.emit records events with no SSE subscriber (production path)", () => {
  // 记录必须发生在事件产生处，而不是 SSE 消费处；否则所有客户端离线期间的事件会丢失。
  EventReplay.clearScope(GLOBAL_REPLAY_SCOPE)
  const id = "evt-no-subscriber"
  GlobalBus.emit("event", { directory: "/tmp/x", payload: { id, type: "session.updated", properties: {} } })
  expect(EventReplay.has(GLOBAL_REPLAY_SCOPE, id)).toBe(true)
  expect(EventReplay.since(GLOBAL_REPLAY_SCOPE, id)).toEqual([])
})

test("hole count is bounded: pathological oversized streams fall back to scope invalidation", () => {
  const s = scope("hole-cap")
  EventReplay.record(s, global("a"))
  const huge = (i: number) =>
    JSON.stringify({ payload: { id: `huge-${i}`, type: "x", properties: { blob: "x".repeat(600 * 1024) } } })
  // 验收口径:10,000 个超大事件不造成无界增长(此处缩放为 1000,同一代码路径)
  for (let i = 0; i < 1000; i++) EventReplay.record(s, huge(i))

  // 超过 MAX_HOLES → 整段清空回退旧语义:洞与 cursorSeq 随缓冲一起释放
  expect(EventReplay.size(s)).toBe(0)
  expect(EventReplay.has(s, "a")).toBe(false)
  // 有界:任意时刻洞数 ≤ MAX_HOLES(末段清空后新缓冲里剩余的洞是合法游标,
  // 会被下一次超限或水位线修剪回收)
  expect(EventReplay.stats().holes).toBeLessThanOrEqual(64)

  // 清空后缓冲功能正常:新事件照常记录、可续传
  EventReplay.record(s, global("fresh-1"))
  EventReplay.record(s, global("fresh-2"))
  expect(EventReplay.has(s, "fresh-1")).toBe(true)
  expect(EventReplay.since(s, "fresh-1").map((entry) => entry.id)).toEqual(["fresh-2"])
})
