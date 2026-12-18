import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { attachRuntimeEventBridge } from "../../src/runtime/event-bridge"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

/**
 * AT-05「重复 chunk」：同一 attempt 的同一分片被重复投递时，界面不得出现重复的
 * provisional 行、不得闪回、也不得把同一段文本追加两次。
 *
 * 帧形状取自 DSH 运行时（`@deepseek-ai/dsh-agent-loop` 的 `AssistantStreamAttempt`）：
 * `revision` 由「每个已挂载 Session 一个计数器」逐帧分配（`assistantStreamRevision`），
 * `index` 是 attempt 内逐帧自增的块序号。因此 `(attemptId, revision, index)` 唯一标识
 * 一帧，重复投递必然是这三个值都相同。
 */
type Seen = { type: string; properties: Record<string, unknown> }

const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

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

const deltas = (seen: Seen[]) =>
  seen.filter((event) => event.type === "message.part.delta").map((event) => String(event.properties.delta))

const removals = (seen: Seen[]) =>
  seen
    .filter((event) => event.type === "message.removed")
    .map((event) => (event.properties as { messageID: string }).messageID)

/** DSH 的会话级 revision 计数器：每一帧（start/chunk/end）都取下一个值。 */
let revision = 0
const frame = (attemptId: string, index: number, text: string) => ({
  type: "part.delta",
  sessionId: "ses_dsh",
  attemptId,
  revision: ++revision,
  index,
  chunk: { type: "text-delta", index: 0, text },
})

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

describe("AT-05 重复 chunk（同一 attempt 的同一分片被投递两次）", () => {
  beforeEach(async () => {
    await resetDatabase()
    revision = 0
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("同一分片重复投递：只有一行 provisional、不闪回、文本不重复", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const first = frame("att-1", 0, "hello ")
    const second = frame("att-1", 1, "world")
    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-1", turn: 1, step: 1 })
      emit(first)
      emit(second)
      // 同一帧被投递第二次（控制面 SSE 重连重放 / 同一帧被重复 publish）。
      emit(second)
      emit(commit(2, 1, 1, "hello world"))
    })

    // 不重复：只有一行 provisional 行，重复投递没有重建它。
    expect(provisional(seen).map((info) => info.id)).toEqual(["msg_stream_att-1"])
    // 不重复：同一段文本只追加一次。
    expect(deltas(seen)).toEqual(["hello ", "world"])
    // 不闪回：commit 之前没有任何移除，commit 时才移除这一行。
    const removedAt = seen.findIndex((event) => event.type === "message.removed")
    const committedAt = seen.findIndex((event) => event.type === "message.updated" && (event.properties.info as { id: string }).id === "msg_final")
    expect(removedAt).toBeGreaterThan(-1)
    expect(committedAt).toBeGreaterThan(removedAt)
    expect(removals(seen)).toEqual(["msg_stream_att-1"])
  })

  test("重复投递夹在两帧之间：不重建 provisional 行，也不丢后续分片", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-1", turn: 1, step: 1 })
      const one = frame("att-1", 0, "a")
      emit(one)
      emit(one)
      emit(frame("att-1", 1, "b"))
      emit(frame("att-1", 2, "c"))
    })

    expect(provisional(seen).map((info) => info.id)).toEqual(["msg_stream_att-1"])
    expect(deltas(seen)).toEqual(["a", "b", "c"])
    expect(removals(seen)).toEqual([])
  })

  test("内容相同但 revision/index 不同的两帧都必须投递（去重不得造成丢失）", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-1", turn: 1, step: 1 })
      // 模型完全可以连续吐出两段一模一样的文本：它们是两帧，不是重复投递。
      emit(frame("att-1", 0, "the "))
      emit(frame("att-1", 1, "the "))
    })

    expect(provisional(seen).map((info) => info.id)).toEqual(["msg_stream_att-1"])
    expect(deltas(seen)).toEqual(["the ", "the "])
  })

  test("commit 之后重复投递的同一分片既不重建行也不追加文本", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const live = frame("att-1", 0, "live ")
    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-1", turn: 1, step: 1 })
      emit(live)
      emit(commit(2, 1, 1, "live text"))
      // 结算之后同一帧又被重放一次。
      emit(live)
    })

    expect(provisional(seen).map((info) => info.id)).toEqual(["msg_stream_att-1"])
    expect(deltas(seen)).toEqual(["live "])
  })
})
