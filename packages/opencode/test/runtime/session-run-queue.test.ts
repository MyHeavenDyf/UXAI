import { describe, expect, test } from "bun:test"
import { createSessionRunQueue } from "../../src/runtime/session-run-queue"

describe("session run queue", () => {
  test("serializes overlapping work for the same session", async () => {
    const run = createSessionRunQueue()
    const events: string[] = []
    const first = run("session-a", async () => {
      events.push("a:set")
      await new Promise((resolve) => setTimeout(resolve, 20))
      events.push("a:clear")
    })
    const second = run("session-a", async () => {
      events.push("b:set")
    })
    await Promise.all([first, second])
    expect(events).toEqual(["a:set", "a:clear", "b:set"])
  })

  test("runs different sessions independently", async () => {
    const run = createSessionRunQueue()
    const events: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = run("session-a", async () => {
      events.push("a:start")
      await gate
      events.push("a:end")
    })
    const second = run("session-b", async () => {
      events.push("b:start")
    })
    await second
    expect(events).toEqual(["a:start", "b:start"])
    release()
    await first
  })
})
