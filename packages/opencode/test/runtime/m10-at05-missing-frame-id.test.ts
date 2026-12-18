import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { attachRuntimeEventBridge } from "../../src/runtime/event-bridge"
import { fromAssistantStreamFrame } from "../../src/runtime/events"
import { streamFrameKey } from "../../src/runtime/adapter"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

/**
 * D-AT05-1：缺少 `revision` / `index` 的帧**不得被当成同一帧去重**。
 *
 * AT-05 的去重约定是「两字段皆为数字才去重」（`event-bridge.ts` 的 `rememberFrame`），
 * 但控制面映射把缺失值兜底成 `0`（`events.ts`），宿主层的实时帧去重也把缺失 revision
 * 兜底成 `0`（`adapter.ts`）——于是同一 attempt 的**不同**帧会共用 `…:0` 键而被误丢。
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

const deltas = (seen: Seen[]) =>
  seen.filter((event) => event.type === "message.part.delta").map((event) => String(event.properties.delta))

describe("D-AT05-1 缺少 revision/index 的帧", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("控制面映射保留缺失值（不得兜底成 0）", () => {
    const mapped = fromAssistantStreamFrame("ses_dsh", {
      type: "chunk",
      attemptId: "att-1",
      chunk: { type: "text-delta", index: 0, text: "hello " },
    }) as { revision?: unknown; index?: unknown } | undefined
    expect(mapped?.revision).toBeUndefined()
    expect(mapped?.index).toBeUndefined()
  })

  test("宿主实时帧去重键：缺失 revision 时不去重", () => {
    expect(streamFrameKey("ses_dsh", "att-1", 7)).toBe("ses_dsh:att-1:7")
    expect(streamFrameKey("ses_dsh", "att-1", undefined)).toBeUndefined()
    expect(streamFrameKey("ses_dsh", "att-1", "7")).toBeUndefined()
    expect(streamFrameKey("ses_dsh", "att-1", Number.NaN)).toBeUndefined()
  })

  test("同一 attempt 的两帧都缺 revision/index：两段文本都必须到达", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const first = fromAssistantStreamFrame("ses_dsh", {
      type: "chunk",
      attemptId: "att-1",
      chunk: { type: "text-delta", index: 0, text: "hello " },
    })
    const second = fromAssistantStreamFrame("ses_dsh", {
      type: "chunk",
      attemptId: "att-1",
      chunk: { type: "text-delta", index: 0, text: "world" },
    })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh", seq: 1, turn: 1 })
      emit({ type: "attempt.start", sessionId: "ses_dsh", attemptId: "att-1", turn: 1, step: 1 })
      emit(first)
      emit(second)
    })

    expect(deltas(seen)).toEqual(["hello ", "world"])
  })
})
