import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { attachRuntimeEventBridge, enqueuePublish } from "../../src/runtime/event-bridge"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

type Seen = { type: string; properties: Record<string, unknown> }

const settle = () => new Promise((resolve) => setTimeout(resolve, 200))

/** Resolve once the queue has drained everything enqueued before the sentinel. */
function drain(directory: string) {
  let done = () => {}
  const reached = new Promise<void>((resolve) => {
    done = resolve
  })
  enqueuePublish(directory, async () => done())
  return reached
}

describe("M8 B-10 publish queue", () => {
  test("runs tasks of one directory strictly in enqueue order", async () => {
    const order: string[] = []
    // The second task is the fast one: without a queue it would finish first
    // and its event would reach the bus before the slow one.
    enqueuePublish("/dir-a", async () => {
      await Bun.sleep(40)
      order.push("first")
    })
    enqueuePublish("/dir-a", async () => {
      order.push("second")
    })
    await drain("/dir-a")

    expect(order).toEqual(["first", "second"])
  })

  test("a failing publish only logs and does not block later events", async () => {
    const order: string[] = []
    enqueuePublish("/dir-b", async () => {
      order.push("first")
      throw new Error("bus is down")
    })
    enqueuePublish("/dir-b", async () => {
      order.push("second")
    })
    await drain("/dir-b")

    expect(order).toEqual(["first", "second"])
  })

  test("keeps directories independent and stays usable after draining", async () => {
    const order: string[] = []
    enqueuePublish("/dir-c", async () => {
      await Bun.sleep(60)
      order.push("slow")
    })
    enqueuePublish("/dir-d", async () => {
      order.push("other")
    })
    await drain("/dir-d")
    expect(order).toEqual(["other"])

    await drain("/dir-c")
    expect(order).toEqual(["other", "slow"])

    // A drained directory must accept new work right away, in order.
    enqueuePublish("/dir-c", async () => {
      order.push("again-1")
    })
    enqueuePublish("/dir-c", async () => {
      order.push("again-2")
    })
    await drain("/dir-c")
    expect(order).toEqual(["other", "slow", "again-1", "again-2"])
  })
})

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

describe("M8 B-10 real publish path", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("a commit batch is fully on the bus before the next publish of the session", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      // One commit carrying many parts: a single `publish` with a long batch of
      // bus events, immediately followed by a second, tiny publish.
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 2,
          time: 30,
          data: {
            message: {
              id: "msg_a",
              source: { kind: "model", provider: "p", model: "m" },
              content: Array.from({ length: 60 }, (_, index) => ({ type: "text", text: `part ${index}` })),
            },
          },
        },
      })
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 3,
        eventType: "todo/write",
        data: { todos: [{ content: "after commit", status: "pending" }] },
      })
    })

    // dev's model-status feature emits its own global snapshot while the commit
    // batch is being projected; it is unrelated to the session publish order.
    // Keep the assertion scoped to the session events this test drives.
    const order = seen
      .map((event) => event.type)
      .filter((type) => type === "message.part.updated" || type === "todo.updated")
    expect(order.filter((type) => type === "message.part.updated").length).toBeGreaterThan(0)
    // The second publish must land after the whole first batch.
    expect(order.at(-1)).toBe("todo.updated")
    expect(order.indexOf("todo.updated")).toBe(order.length - 1)
  })
})
