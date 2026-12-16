import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { resetDatabase } from "../fixture/db"

/**
 * AT19: a quota or network failure is a wait, not a failure.
 *
 * The plan keeps its goal and checkpoint, the step is not failed, and the wait
 * expires into a "continue again" signal for the supervisor sweep.
 */
describe("M3 step-level interruption states", () => {
  let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan

  beforeEach(async () => {
    await resetDatabase()
    TaskPlan = (await import("../../src/runtime/task-plan")).TaskPlan
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("a fresh step is queued, a claimed one is running", () => {
    const plan = TaskPlan.create({ title: "states", steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.status(plan.planId).steps[0]?.state).toBe("queued")
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    expect(TaskPlan.status(plan.planId).steps[0]?.state).toBe("running")
  })

  test("a requeued step reports queued_after_interruption and a retry reports recovering", () => {
    const plan = TaskPlan.create({ title: "states retry", steps: [{ id: "a", title: "a", maxAttempts: 3 }] })
    const first = TaskPlan.claim(plan.planId, "a")
    expect(first.ok).toBe(true)
    TaskPlan.fail(plan.planId, "a", "boom", undefined, first.ok ? first.fence : undefined)
    expect(TaskPlan.status(plan.planId).steps[0]?.state).toBe("queued_after_interruption")
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    expect(TaskPlan.status(plan.planId).steps[0]?.state).toBe("recovering")
  })

  test("an interrupted side-effect step reports awaiting_confirmation", () => {
    const plan = TaskPlan.create({ title: "states side effect", steps: [{ id: "a", title: "a", sideEffect: true }] })
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    // The plan-level interrupt requeues running steps; a side-effect one may
    // not run again without a product confirmation, and the model side has no
    // force for it.
    TaskPlan.interrupt(plan.planId)
    expect(TaskPlan.status(plan.planId).steps[0]?.state).toBe("awaiting_confirmation")
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(false)
  })
})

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

  test("a paused plan is never continued by the sweep", () => {
    const plan = TaskPlan.create({ title: "at19 paused", steps: [{ id: "a", title: "a" }] })
    TaskPlan.markWaiting(plan.planId, "429 rate limited", Date.now() - 1)
    expect(TaskPlan.waitingPlans()).toContain(plan.planId)
    TaskPlan.pause(plan.planId)
    expect(TaskPlan.waitingPlans()).not.toContain(plan.planId)
  })

  test("claiming a step ends the wait", () => {
    const plan = TaskPlan.create({ title: "at19 resume", steps: [{ id: "a", title: "a" }] })
    TaskPlan.markWaiting(plan.planId, "network unreachable", Date.now() + 60_000)
    expect(TaskPlan.status(plan.planId).waiting).toBeDefined()
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    expect(TaskPlan.status(plan.planId).waiting).toBeUndefined()
  })

  test("a plan that is not waiting is never listed", () => {
    const plan = TaskPlan.create({ title: "at19 idle", steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.waitingPlans()).not.toContain(plan.planId)
    expect(TaskPlan.status(plan.planId).waiting).toBeUndefined()
  })
})
