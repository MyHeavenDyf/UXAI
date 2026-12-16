import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { resetDatabase } from "../fixture/db"

/**
 * AT19: a quota or network failure is a wait, not a failure.
 *
 * The plan keeps its goal and checkpoint, the step is not failed, and the wait
 * expires into a "continue again" signal for the supervisor sweep.
 */
describe("AT19 transient provider waits", () => {
  let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan

  beforeEach(async () => {
    await resetDatabase()
    TaskPlan = (await import("../../src/runtime/task-plan")).TaskPlan
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("a waiting plan is neither failed nor accepted, and keeps its step", () => {
    const plan = TaskPlan.create({ title: "at19", steps: [{ id: "a", title: "a" }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)

    const status = TaskPlan.markWaiting(plan.planId, "429 rate limited", Date.now() + 60_000)
    expect(status.waiting?.reason).toContain("429")
    expect(status.steps[0]?.status).toBe("running")
    expect(status.acceptance).not.toBe("accepted")
    // Not yet due: the sweep must not continue it.
    expect(TaskPlan.waitingPlans()).toEqual([])
  })

  test("the wait expires into a continue signal", () => {
    const plan = TaskPlan.create({ title: "at19 due", steps: [{ id: "a", title: "a" }] })
    TaskPlan.markWaiting(plan.planId, "network unreachable", Date.now() - 1)
    expect(TaskPlan.waitingPlans()).toContain(plan.planId)
  })

  test("a plan that is not waiting is never listed", () => {
    const plan = TaskPlan.create({ title: "at19 idle", steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.waitingPlans()).not.toContain(plan.planId)
    expect(TaskPlan.status(plan.planId).waiting).toBeUndefined()
  })
})
