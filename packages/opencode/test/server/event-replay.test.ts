import { expect, test } from "bun:test"
import * as EventReplay from "../../src/server/event-replay"

const global = (id: string) => JSON.stringify({ payload: { id, type: "x", properties: {} } })
const instance = (id: string) => JSON.stringify({ id, type: "y", properties: {} })

test("scopes are isolated so global reconnect never replays instance events", () => {
  EventReplay.record("global", global("g1"))
  EventReplay.record("instance:/a", instance("i1"))
  EventReplay.record("instance:/b", instance("i2"))

  expect(EventReplay.since("global", "g1")).toEqual([])
  expect(EventReplay.since("instance:/a", "i1")).toEqual([])
  expect(EventReplay.size("global")).toBe(1)
  expect(EventReplay.size("instance:/a")).toBe(1)
  expect(EventReplay.size("instance:/b")).toBe(1)
})

test("replays everything after the cursor in order", () => {
  EventReplay.record("replay-order", global("a"))
  EventReplay.record("replay-order", global("b"))
  EventReplay.record("replay-order", global("c"))

  const replay = EventReplay.since("replay-order", "a")
  expect(replay.map((entry) => entry.id)).toEqual(["b", "c"])
  expect(EventReplay.has("replay-order", "a")).toBe(true)
})

test("unknown cursor yields no replay and reports not resumable", () => {
  EventReplay.record("unknown-cursor", global("a"))
  expect(EventReplay.since("unknown-cursor", "missing")).toEqual([])
  expect(EventReplay.has("unknown-cursor", "missing")).toBe(false)
  expect(EventReplay.has("unknown-cursor", undefined)).toBe(false)
})

test("duplicate ids replay from the last occurrence so events are not delivered twice", () => {
  EventReplay.record("dup", global("a"))
  EventReplay.record("dup", global("b"))
  // 模拟异常写入的重复 id
  EventReplay.record("dup", global("a"))
  EventReplay.record("dup", global("c"))

  expect(EventReplay.since("dup", "a").map((entry) => entry.id)).toEqual(["c"])
})

test("buffer is bounded", () => {
  for (let i = 0; i < 600; i++) EventReplay.record("bounded", global(`id-${i}`))
  expect(EventReplay.size("bounded")).toBe(500)
  // 最早的 100 条已被轮转淘汰
  expect(EventReplay.has("bounded", "id-0")).toBe(false)
  expect(EventReplay.has("bounded", "id-599")).toBe(true)
})

test("idOf reads both payload-wrapped and flat shapes without recording", () => {
  expect(EventReplay.idOf(global("g9"))).toBe("g9")
  expect(EventReplay.idOf(instance("i9"))).toBe("i9")
  expect(EventReplay.idOf("not json")).toBeUndefined()
  expect(EventReplay.size("idOf-probe")).toBe(0)
})
