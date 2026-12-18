import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { attachRuntimeEventBridge } from "../../src/runtime/event-bridge"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

type Seen = { type: string; properties: Record<string, unknown> }

const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

/** Collect bus events published for one directory while `run` emits runtime events. */
async function observe(directory: string, run: (emit: (event: unknown) => void) => void) {
  const seen: Seen[] = []
  const unsubscribe = await WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const bus = yield* Bus.Service
          return yield* bus.subscribeAllCallback((event: Seen) => {
            seen.push(event)
          })
        }),
      ),
  })
  let emit: (event: unknown) => void = () => {}
  attachRuntimeEventBridge({
    provider: "p",
    model: "m",
    onAnyEvent: (listener: (event: unknown) => void) => {
      emit = listener
      return () => {
        emit = () => {}
      }
    },
  } as never)
  run((event) => emit(event))
  await settle()
  unsubscribe()
  return seen
}

const provisional = (seen: Seen[]) =>
  seen
    .filter((event) => event.type === "message.updated")
    .map((event) => event.properties.info as { id: string })
    .filter((info) => info.id.startsWith("msg_stream_"))

const commit = (seq: number, turn: number, step: number, text = "authoritative") => ({
  type: "message.committed",
  sessionId: "ses_dsh",
  seq,
  event: {
    type: "assistant/message",
    seq,
    time: 30,
    data: {
      turn,
      step,
      message: { id: "msg_final", source: { kind: "model" }, content: [{ type: "text", text }] },
    },
  },
})

/**
 * DSH 帧形状（`AssistantStreamAttempt`）：`revision` 由会话级计数器逐帧分配，
 * `index` 在一个 attempt 内逐帧递增。AT-05 起 event-bridge 按
 * `(attemptId, revision, index)` 去重，所以这里的每一帧都必须拿到自己的
 * revision/index —— 断言不变，只让夹具与真实帧一致。
 */
let frameRevision = 0
const frameIndexes = new Map<string, number>()
const chunk = (attemptId: string, text: string) => {
  const index = frameIndexes.get(attemptId) ?? 0
  frameIndexes.set(attemptId, index + 1)
  return {
    type: "part.delta",
    sessionId: "ses_dsh",
    attemptId,
    revision: ++frameRevision,
    index,
    chunk: { type: "text-delta", index: 0, text },
  }
}

describe("M10-0-8 (M9-38) a session stream that lost the race stays expired", () => {
  beforeEach(async () => {
    await resetDatabase()
    frameRevision = 0
    frameIndexes.clear()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("AT-19: a commit with no live stream does not produce a provisional row for late chunks", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      // The SDK notification beats the loopback SSE: no chunk was ever seen.
      emit(commit(2, 1, 1))
      emit(chunk("att-1", "late "))
      emit(chunk("att-1", "text"))
    })

    expect(provisional(seen)).toEqual([])
    // Only the authoritative row, and no delta replayed on top of it.
    expect(seen.filter((event) => event.type === "message.part.delta")).toEqual([])
    const updated = seen.filter((event) => event.type === "message.updated")
    expect(updated).toHaveLength(1)
    expect((updated[0]!.properties.info as { id: string }).id).toBe("msg_final")
  })

  test("late chunks of several attempts after the commit are all dropped", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit(commit(2, 1, 1))
      emit(chunk("att-1", "late "))
      emit(chunk("att-2", "other attempt"))
      emit(chunk("", "no attempt id"))
    })

    expect(provisional(seen)).toEqual([])
    expect(seen.filter((event) => event.type === "message.part.delta")).toEqual([])
  })

  test("an SSE reconnect replaying the settled attempt does not lift the expiry", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit(commit(2, 1, 1))
      // The control-plane stream has no cursor: a reconnect replays the frames of
      // the attempt the commit already settled, including its `start`.
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-1", turn: 1, step: 1 })
      emit(chunk("att-1", "replayed "))
      emit(chunk("att-1", "text"))
    })

    expect(provisional(seen)).toEqual([])
    expect(seen.filter((event) => event.type === "message.part.delta")).toEqual([])
  })

  test("the next step of the turn lifts the expiry and streams again", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit(commit(2, 1, 1))
      emit(chunk("att-1", "late"))
      // A new step starts after the commit (durable, ordered): its attempt is live.
      emit({ type: "step.started", sessionId: "ses_dsh", seq: 3, turn: 1, step: 2 })
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-2", turn: 1, step: 2 })
      emit(chunk("att-2", "next "))
      emit(chunk("att-2", "answer"))
    })

    const streamed = provisional(seen)
    expect(streamed).toHaveLength(1)
    expect(streamed[0]!.id).toBe("msg_stream_att-2")
    const deltas = seen
      .filter((event) => event.type === "message.part.delta")
      .map((event) => String(event.properties.delta))
    expect(deltas).toEqual(["next ", "answer"])
  })

  test("the next turn lifts the expiry and streams again", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit(commit(2, 1, 1))
      emit(chunk("att-1", "late"))
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 3, turn: 2 })
      emit(chunk("att-2", "new turn"))
    })

    expect(provisional(seen).map((info) => info.id)).toEqual(["msg_stream_att-2"])
  })

  test("a committed attempt never re-creates a row while another attempt streams", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit(chunk("att-1", "live "))
      emit(commit(2, 1, 1))
      emit({ type: "step.started", sessionId: "ses_dsh", seq: 3, turn: 1, step: 2 })
      emit(chunk("att-2", "next "))
      // A late frame of the attempt the commit settled arrives while att-2 streams.
      emit(chunk("att-1", "late "))
      emit(chunk("att-2", "answer"))
    })

    // att-1 streamed once before the commit, att-2 streams after it; the late
    // frame of att-1 neither re-creates its row nor evicts the live row of att-2.
    expect(provisional(seen).map((info) => info.id)).toEqual(["msg_stream_att-1", "msg_stream_att-2"])
    const deltas = seen
      .filter((event) => event.type === "message.part.delta")
      .map((event) => String(event.properties.delta))
    expect(deltas).toEqual(["live ", "next ", "answer"])
    expect(
      seen
        .filter((event) => event.type === "message.removed")
        .map((event) => (event.properties as { messageID: string }).messageID),
    ).toEqual(["msg_stream_att-1"])
  })
})
