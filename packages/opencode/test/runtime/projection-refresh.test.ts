import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { getProjection, refreshSessionProjection } from "../../src/runtime/read-model"
import { resetDatabase } from "../fixture/db"

const TOTAL = 12_000
const events = Array.from({ length: TOTAL }, (_, index) => ({
  type: index % 2 === 0 ? "user/message" : "assistant/message",
  seq: index + 1,
  time: index + 1,
  data: {},
}))

function fakeControl() {
  const calls: Array<{ fromSeq: number; limit: number }> = []
  return {
    calls,
    control: {
      events: async (_sessionId: string, fromSeq = 0, limit = 500) => {
        calls.push({ fromSeq, limit })
        return { events: events.filter((event) => event.seq > fromSeq).slice(0, limit), eventState: null }
      },
      state: async () => ({ running: false }),
    } as never,
  }
}

describe("session projection refresh", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("pages through a long history until it catches up", async () => {
    const { control, calls } = fakeControl()
    const projection = await refreshSessionProjection(control, {
      dshSessionID: "session-long",
      octoSessionID: "ses_long",
      directory: "/tmp/ws",
      migrated: false,
    })

    expect(projection.lastSeq).toBe(TOTAL)
    expect(projection.messageCount).toBe(TOTAL)
    // 12k events at 5k per page: three reads, the last one short.
    expect(calls).toHaveLength(3)
    expect(calls.map((call) => call.fromSeq)).toEqual([0, 5000, 10000])
    expect(getProjection("session-long")?.lastSeq).toBe(TOTAL)
  })

  test("a second refresh only reads the tail", async () => {
    const { control, calls } = fakeControl()
    const input = { dshSessionID: "session-tail", octoSessionID: "ses_tail", directory: "/tmp/ws", migrated: false }
    await refreshSessionProjection(control, input)
    calls.length = 0
    await refreshSessionProjection(control, input)
    // Nothing new after the watermark: one empty read, no full replay.
    expect(calls).toHaveLength(1)
    expect(calls[0]?.fromSeq).toBe(TOTAL)
  })

  test("concurrent refreshes of one session share a single catch-up", async () => {
    const { control, calls } = fakeControl()
    const input = { dshSessionID: "session-flight", octoSessionID: "ses_flight", directory: "/tmp/ws", migrated: false }
    await Promise.all([refreshSessionProjection(control, input), refreshSessionProjection(control, input)])
    expect(calls).toHaveLength(3)
  })
})
