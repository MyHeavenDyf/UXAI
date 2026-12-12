import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { TaskRegistry } from "../../src/runtime/task-registry"
import { resetDatabase } from "../fixture/db"

describe("cross-process task registry", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("creates, transitions and finishes a task", () => {
    const task = TaskRegistry.create({ kind: "agent.delegate", sessionID: "ses_1", title: "delegate", payload: { agent: "octo_code" } })
    expect(task.status).toBe("queued")
    expect(task.payload).toEqual({ agent: "octo_code" })

    const running = TaskRegistry.update(task.id, { status: "running" })
    expect(running?.status).toBe("running")
    expect(running?.startedAt).toBeTypeOf("number")

    const done = TaskRegistry.update(task.id, { status: "succeeded", result: { output: "ok" } })
    expect(done?.status).toBe("succeeded")
    expect(done?.finishedAt).toBeTypeOf("number")
    expect(done?.result).toEqual({ output: "ok" })
  })

  test("reports interrupted work after a restart", () => {
    const queued = TaskRegistry.create({ kind: "long.task", title: "queued" })
    const running = TaskRegistry.create({ kind: "long.task", title: "running" })
    TaskRegistry.update(running.id, { status: "running" })

    expect(TaskRegistry.get(queued.id)?.status).toBe("queued")
    expect(TaskRegistry.interrupted().map((task) => task.id)).toEqual([running.id])
    expect(TaskRegistry.list().length).toBe(2)
  })

  test("records failures", () => {
    const task = TaskRegistry.create({ kind: "job" })
    const failed = TaskRegistry.update(task.id, { status: "failed", error: "boom" })
    expect(failed?.status).toBe("failed")
    expect(failed?.error).toBe("boom")
  })

  test("filters by status and ignores unknown ids", () => {
    const task = TaskRegistry.create({ kind: "job" })
    expect(TaskRegistry.list("queued").map((entry) => entry.id)).toEqual([task.id])
    expect(TaskRegistry.list("succeeded")).toEqual([])
    expect(TaskRegistry.update("missing", { status: "running" })).toBeUndefined()
  })
})
