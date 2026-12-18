import { describe, expect, test } from "bun:test"
import { extractForRuntimeSession, releaseMemorySessionState } from "../../src/runtime/memory"

/**
 * M10-A-3 / AT-20: memory extraction must not read the whole event log again
 * for every idle notice, and two idle notices of one session must never run two
 * concurrent full reads.
 *
 * Every case below stays on the cheap path (fewer than two messages), so what
 * is asserted is how the log was read, not what the extractor persisted.
 */
type Logged = { seq: number; type: string; time: number; data: Record<string, unknown> }

function fakeControl(log: Logged[]) {
  const calls: Array<{ from?: number; limit?: number }> = []
  return {
    calls,
    control: {
      events: async (_sessionID: string, from?: number, limit?: number) => {
        calls.push({ from, limit })
        const start = from ?? 0
        return { events: log.filter((event) => event.seq >= start).slice(0, limit ?? 5_000) }
      },
    },
  }
}

const userMessage = (seq: number, id: string): Logged => ({
  seq,
  type: "user/message",
  time: seq * 10,
  data: { id, role: "user", source: { kind: "user" }, content: [{ type: "text", text: "问题" }] },
})

/** Run one case with memory enabled and a known minimum interval. */
async function withMemory<T>(intervalMs: string | undefined, run: () => Promise<T>): Promise<T> {
  const previousDisabled = process.env.OCTO_DISABLE_MEMORY
  const previousInterval = process.env.OCTO_MEMORY_MIN_INTERVAL_MS
  delete process.env.OCTO_DISABLE_MEMORY
  if (intervalMs === undefined) delete process.env.OCTO_MEMORY_MIN_INTERVAL_MS
  else process.env.OCTO_MEMORY_MIN_INTERVAL_MS = intervalMs
  try {
    return await run()
  } finally {
    if (previousDisabled === undefined) delete process.env.OCTO_DISABLE_MEMORY
    else process.env.OCTO_DISABLE_MEMORY = previousDisabled
    if (previousInterval === undefined) delete process.env.OCTO_MEMORY_MIN_INTERVAL_MS
    else process.env.OCTO_MEMORY_MIN_INTERVAL_MS = previousInterval
  }
}

describe("M10-A-3 memory extraction: single-flight, minimum interval, incremental read", () => {
  test("two concurrent idle notices of one session share a single log read", async () => {
    const log = [userMessage(1, "msg_u")]
    const { calls, control } = fakeControl(log)
    await withMemory("0", async () => {
      const [first, second] = await Promise.all([
        extractForRuntimeSession({ control: control as never, dshSessionID: "ses_flight", directory: process.cwd() }),
        extractForRuntimeSession({ control: control as never, dshSessionID: "ses_flight", directory: process.cwd() }),
      ])
      expect(first).toEqual({ parsed: 0, applied: 0, outcome: "no-messages" })
      expect(second).toEqual(first)
      expect(calls).toEqual([{ from: 0, limit: 5_000 }])
    })
    releaseMemorySessionState("ses_flight")
  })

  test("the next extraction reads only what was appended since the last one", async () => {
    const log = [userMessage(1, "msg_u")]
    const { calls, control } = fakeControl(log)
    await withMemory("0", async () => {
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_delta", directory: process.cwd() })
      expect(calls).toEqual([{ from: 0, limit: 5_000 }])

      log.push({ seq: 2, type: "request/header", time: 20, data: { header: { config: { provider: "p", model: "m" } } } })
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_delta", directory: process.cwd() })
      // The read resumes at the last cached position (which doubles as the
      // integrity check) instead of re-reading the whole log from zero.
      expect(calls).toEqual([
        { from: 0, limit: 5_000 },
        { from: 1, limit: 5_000 },
      ])
    })
    releaseMemorySessionState("ses_delta")
  })

  test("an idle notice inside the minimum interval reads nothing", async () => {
    const log = [userMessage(1, "msg_u")]
    const { calls, control } = fakeControl(log)
    await withMemory("600000", async () => {
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_throttle", directory: process.cwd() })
      expect(calls).toHaveLength(1)

      log.push({ seq: 2, type: "request/header", time: 20, data: { header: { config: { provider: "p", model: "m" } } } })
      const result = await extractForRuntimeSession({
        control: control as never,
        dshSessionID: "ses_throttle",
        directory: process.cwd(),
      })
      expect(result).toEqual({ parsed: 0, applied: 0, outcome: "throttled" })
      expect(calls).toHaveLength(1)
    })
    releaseMemorySessionState("ses_throttle")
  })

  test("releasing a session drops its cached log, so the next read is a full one", async () => {
    const log = [userMessage(1, "msg_u")]
    const { calls, control } = fakeControl(log)
    await withMemory("0", async () => {
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_release", directory: process.cwd() })
      releaseMemorySessionState("ses_release")
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_release", directory: process.cwd() })
      expect(calls).toEqual([
        { from: 0, limit: 5_000 },
        { from: 0, limit: 5_000 },
      ])
    })
    releaseMemorySessionState("ses_release")
  })

  test("a rewritten log (seq went backwards) falls back to a full read", async () => {
    const log = [userMessage(1, "msg_u"), { seq: 5, type: "request/header", time: 50, data: { header: { config: { provider: "p", model: "m" } } } }]
    const { calls, control } = fakeControl(log)
    await withMemory("0", async () => {
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_rewrite", directory: process.cwd() })
      expect(calls).toEqual([{ from: 0, limit: 5_000 }])

      // The log was replaced by a shorter one whose seqs restart below the
      // cached position: the delta read would silently lose the new history.
      log.splice(0, log.length, userMessage(1, "msg_new"))
      await extractForRuntimeSession({ control: control as never, dshSessionID: "ses_rewrite", directory: process.cwd() })
      expect(calls).toEqual([
        { from: 0, limit: 5_000 },
        { from: 5, limit: 5_000 },
        { from: 0, limit: 5_000 },
      ])
    })
    releaseMemorySessionState("ses_rewrite")
  })
})
