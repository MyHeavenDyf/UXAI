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

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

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

describe("runtime event bridge streaming rows", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("streams one provisional row per attempt and removes it at commit when the ids differ", async () => {
    await using tmp = await tmpdir()
    // Forked and DSH-native sessions have a product id distinct from the DSH id.
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })
    const delta = (text: string) => ({
      type: "part.delta",
      sessionId: "ses_dsh",
      attemptId: "att-1",
      chunk: { type: "text-delta", index: 0, text },
    })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit(delta("hel"))
      emit(delta("lo"))
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 3,
          time: 30,
          data: { message: { id: "msg_final", source: { kind: "model" }, content: [{ type: "text", text: "hello" }] } },
        },
      })
    })

    const of = (type: string) => seen.filter((event) => event.type === type)
    const streamed = of("message.updated").filter((event) => (event.properties.info as { id: string }).id !== "msg_final")
    // Every delta reuses the same live state instead of starting a new row.
    expect(streamed).toHaveLength(1)
    expect(streamed[0]!.properties.sessionID).toBe("ses_octo")
    expect(of("message.part.delta")).toHaveLength(2)
    // The provisional row is addressed by the product id and cleaned up at commit.
    expect(of("message.removed")).toHaveLength(1)
    expect(of("message.removed")[0]!.properties).toEqual({
      sessionID: "ses_octo",
      messageID: (streamed[0]!.properties.info as { id: string }).id,
    })
    expect(of("message.updated").at(-1)!.properties.info).toMatchObject({ id: "msg_final", sessionID: "ses_octo" })
  })
})
