import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  attachRuntimeEventBridge,
  releaseSessionState,
  sweepSessionState,
  trackedSessionState,
} from "../../src/runtime/event-bridge"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

/**
 * M10-A-3 / AT-20: the per-session maps of the runtime event bridge must be
 * released when a session is deleted and when it has been idle for too long.
 *
 * Before the fix every map (`lastUser`, `lastUserTime`, `lastBoundary`,
 * `runtimeStatuses`, `lastRowCreated`, `staleStreams`, `toolCalls`,
 * `callBindings`, `committed*`, `streams`, …) only ever grew: nothing removed a
 * session's entries, so a long-lived host kept one entry per session it had
 * ever seen.
 */
type Fake = {
  emit: (event: unknown) => void
  detach: () => void
}

function attach(): Fake {
  let listener: (event: unknown) => void = () => {}
  const detach = attachRuntimeEventBridge({
    provider: "p",
    model: "m",
    onAnyEvent: (fn: (event: unknown) => void) => {
      listener = fn
      return () => {
        listener = () => {}
      }
    },
  } as never)
  return { emit: (event) => listener(event), detach: () => detach() }
}

const liveEvents = (sessionId: string) => [
  { type: "turn.started", sessionId, turn: 1, seq: 1 },
  { type: "session.status", sessionId, status: "running" },
  { type: "part.delta", sessionId, attemptId: "att-1", chunk: { type: "text-delta", index: 0, text: "hi" } },
  {
    type: "message.committed",
    sessionId,
    seq: 2,
    event: {
      type: "assistant/message",
      seq: 2,
      time: 30,
      data: { message: { id: "a1", source: { kind: "model" }, content: [{ type: "text", text: "hello" }] } },
    },
  },
  { type: "session.status", sessionId, status: "idle" },
]

describe("M10-A-3 runtime event bridge releases per-session state", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("deleting a session releases its state and leaves other sessions alone", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_a", octoSessionID: "ses_octo_a", directory: tmp.path, migrated: false })
    RuntimeSessionMap.upsert({ dshSessionID: "ses_b", octoSessionID: "ses_octo_b", directory: tmp.path, migrated: false })

    const bridge = attach()
    for (const event of liveEvents("ses_a")) bridge.emit(event)
    for (const event of liveEvents("ses_b")) bridge.emit(event)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(trackedSessionState()).toContain("ses_a")
    expect(trackedSessionState()).toContain("ses_b")

    releaseSessionState("ses_a")

    expect(trackedSessionState()).not.toContain("ses_a")
    // The other session keeps everything it needs.
    expect(trackedSessionState()).toContain("ses_b")

    bridge.detach()
  })

  test("a session idle past the expiry is swept", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_idle", octoSessionID: "ses_octo_idle", directory: tmp.path, migrated: false })

    const bridge = attach()
    for (const event of liveEvents("ses_idle")) bridge.emit(event)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(trackedSessionState()).toContain("ses_idle")

    // Nothing happened for an hour: the state is released.
    const released = sweepSessionState(Date.now() + 60 * 60 * 1000)
    expect(released).toBeGreaterThan(0)
    expect(trackedSessionState()).not.toContain("ses_idle")

    bridge.detach()
  })

  test("a fresh session is not swept by an ordinary sweep", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_fresh", octoSessionID: "ses_octo_fresh", directory: tmp.path, migrated: false })

    const bridge = attach()
    for (const event of liveEvents("ses_fresh")) bridge.emit(event)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(sweepSessionState(Date.now())).toBe(0)
    expect(trackedSessionState()).toContain("ses_fresh")

    bridge.detach()
  })

  test("a released session keeps working: the next event re-creates its state", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_again", octoSessionID: "ses_octo_again", directory: tmp.path, migrated: false })

    const bridge = attach()
    for (const event of liveEvents("ses_again")) bridge.emit(event)
    await new Promise((resolve) => setTimeout(resolve, 50))
    releaseSessionState("ses_again")
    expect(trackedSessionState()).not.toContain("ses_again")

    for (const event of liveEvents("ses_again")) bridge.emit(event)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(trackedSessionState()).toContain("ses_again")

    bridge.detach()
  })

  test("a detached bridge no longer holds or sweeps state", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_gone", octoSessionID: "ses_octo_gone", directory: tmp.path, migrated: false })

    const bridge = attach()
    for (const event of liveEvents("ses_gone")) bridge.emit(event)
    await new Promise((resolve) => setTimeout(resolve, 50))
    bridge.detach()

    expect(trackedSessionState()).not.toContain("ses_gone")
  })
})
