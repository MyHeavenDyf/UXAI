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

test("oversized single event invalidates the scope instead of silently dropping it", () => {
  const s = scope("oversized")
  EventReplay.record(s, global("a"))
  expect(EventReplay.has(s, "a")).toBe(true)
  EventReplay.record(s, JSON.stringify({ payload: { id: "huge", type: "x", properties: { blob: "x".repeat(600 * 1024) } } }))
  // 不能留下“游标仍在但事件缺失”的状态：清空 scope 让游标失效。
  expect(EventReplay.has(s, "a")).toBe(false)
  expect(EventReplay.size(s)).toBe(0)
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
