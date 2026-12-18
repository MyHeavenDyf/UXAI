import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { resetDatabase } from "../fixture/db"

/**
 * M10-A-4 — the event publication boundary of a nested transaction.
 *
 * `atomic()` publishes the events it queued as soon as *its own* call returns.
 * Two facts decide whether that is safe:
 *
 * - whether `atomic()` is really nested in production;
 * - whether `Database.transaction` opens a savepoint when it is already inside
 *   a transaction.
 *
 * Both are answered by the first two tests (they pass on any implementation
 * that shares one transaction, and fail on a savepoint implementation). The
 * last two assert the boundary itself: an event may reach the bus only after
 * the **outermost** transaction committed.
 */
describe("M10-A-4 nested transaction event boundary", () => {
  let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
  let AgentTaskEvents: typeof import("../../src/runtime/agent-task-events").AgentTaskEvents
  let Database: typeof import("../../src/storage/db").Database
  let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap

  beforeEach(async () => {
    await resetDatabase()
    TaskPlan = (await import("../../src/runtime/task-plan")).TaskPlan
    AgentTaskEvents = (await import("../../src/runtime/agent-task-events")).AgentTaskEvents
    Database = (await import("../../src/storage/db")).Database
    RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap
  })

  afterEach(async () => {
    await resetDatabase()
  })

  const swallow = (run: () => unknown) => {
    try {
      run()
      return false
    } catch {
      return true
    }
  }

  const map = (dshSessionID: string) =>
    RuntimeSessionMap.upsert({
      dshSessionID,
      octoSessionID: `${dshSessionID}_octo`,
      directory: "/tmp/m10-a4",
      migrated: false,
    })

  test("a nested Database.transaction is not a savepoint: an inner write survives an inner throw the outer swallows", () => {
    Database.transaction(() => {
      map("ses_m10a4_outer")
      swallow(() =>
        Database.transaction(() => {
          map("ses_m10a4_inner")
          throw new Error("inner fails")
        }),
      )
    })

    // A savepoint would have rolled `ses_m10a4_inner` back when the inner
    // transaction threw. It is still there, so the inner call reused the outer
    // transaction instead of opening a boundary of its own.
    expect(RuntimeSessionMap.get("ses_m10a4_outer")).toBeDefined()
    expect(RuntimeSessionMap.get("ses_m10a4_inner")).toBeDefined()
  })

  test("a nested Database.transaction has no commit of its own: the outer rollback undoes the inner write", () => {
    expect(
      swallow(() =>
        Database.transaction(() => {
          Database.transaction(() => map("ses_m10a4_rolled"))
          throw new Error("outer fails")
        }),
      ),
    ).toBe(true)

    expect(RuntimeSessionMap.get("ses_m10a4_rolled")).toBeUndefined()
  })

  test("no event reaches the bus before the outermost transaction committed (complete → fail nests)", () => {
    const plan = TaskPlan.create({ title: "m10-a4 nesting", steps: [{ id: "a", title: "a" }] })
    const claimed = TaskPlan.claim(plan.planId, "a")
    if (!claimed.ok) throw new Error("the step could not be claimed")

    const seen: string[] = []
    const off = AgentTaskEvents.all((event) => seen.push(`${event.planId}:${event.type}`))
    let inside = -1
    try {
      // `complete` runs inside one transaction and delegates a failed
      // verification to `fail`, which opens a nested `atomic()` of its own.
      Database.transaction(() => {
        TaskPlan.complete(plan.planId, "a", {
          fence: claimed.fence,
          verification: { passed: false, kind: "test", detail: "the check said no" },
        })
        inside = seen.length
      })
    } finally {
      off()
    }

    // Nothing may be announced while the outermost transaction can still roll
    // back: the bus only carries committed changes.
    expect(inside).toBe(0)
    expect(seen.length).toBeGreaterThan(0)
  })

  test("an outer rollback leaves no event on the bus", () => {
    const plan = TaskPlan.create({ title: "m10-a4 rollback", steps: [{ id: "a", title: "a" }] })

    const seen: string[] = []
    const off = AgentTaskEvents.all((event) => seen.push(`${event.planId}:${event.type}`))
    try {
      expect(
        swallow(() =>
          Database.transaction(() => {
            TaskPlan.pause(plan.planId)
            throw new Error("outer fails after the mutation")
          }),
        ),
      ).toBe(true)
    } finally {
      off()
    }

    expect(TaskPlan.status(plan.planId).paused).toBeUndefined()
    expect(seen).toEqual([])
  })
})
