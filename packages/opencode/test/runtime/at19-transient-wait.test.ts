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

describe("AT19 classification through the event bridge", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  /** Emit one `turn.ended` for a session that holds a claim, through the bridge. */
  async function turnEnded(reason: unknown) {
    const { attachRuntimeEventBridge } = await import("../../src/runtime/event-bridge")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { tmpdir } = await import("../fixture/fixture")
    const tmp = await tmpdir()
    // Unique ids per call: the file's other suites reset the database, and a
    // shared session id made a neighbouring reset land inside this helper.
    const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const dsh = `ses_bridge_${suffix}`
    const octo = `ses_bridge_octo_${suffix}`
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({ title: "at19 bridge", sessionID: octo, steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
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
    emit({ type: "turn.ended", sessionId: dsh, seq: 9, reason })
    await new Promise((resolve) => setTimeout(resolve, 30))
    return TaskPlan.status(plan.planId)
  }

  test("a DSH-shaped quota failure (reason.error) puts the plan in a wait", async () => {
    const status = await turnEnded({
      kind: "error",
      error: { code: "RATE_LIMIT", message: "429 rate limit exceeded", status: 429 },
    })
    expect(status.waiting?.reason).toContain("429")
  })

  test("a network failure nested under reason.error is a wait", async () => {
    const status = await turnEnded({ kind: "error", error: { code: "NETWORK", message: "fetch failed: ECONNRESET" } })
    expect(status.waiting).toBeDefined()
  })

  test("a permanent failure is not treated as transient", async () => {
    const status = await turnEnded({
      kind: "error",
      error: { code: "POLICY", message: "network policy violation", status: 403 },
    })
    expect(status.waiting).toBeUndefined()
  })

  test("a permanent failure whose message mentions 429 is not a wait", async () => {
    const status = await turnEnded({
      kind: "error",
      error: { code: "CONTEXT_LENGTH", message: "This model's maximum context length is 429 tokens", status: 400 },
    })
    expect(status.waiting).toBeUndefined()
  })

  test("a billing quota failure is permanent, not a wait", async () => {
    const status = await turnEnded({
      kind: "error",
      error: { code: "insufficient_quota", message: "You exceeded your current quota, check your plan", status: 429 },
    })
    expect(status.waiting).toBeUndefined()
  })

  test("the real DSH shape of a throttled provider is a wait", async () => {
    // Observed from a real DSH turn against a provider answering HTTP 429:
    // `{ code: "MODEL_ERROR", message: "Rate limit reached for requests" }` —
    // no status, a generic code, the signal only in the message.
    const status = await turnEnded({
      kind: "error",
      error: { code: "MODEL_ERROR", message: "Rate limit reached for requests" },
    })
    expect(status.waiting).toBeDefined()
  })

  test("a provider-requested retry delay is a wait", async () => {
    const status = await turnEnded({ kind: "error", error: { code: "UNKNOWN", providerRetryAfterMs: 5_000 } })
    expect(status.waiting).toBeDefined()
  })

  test("a message word that only looks like a timeout is not a wait", async () => {
    const status = await turnEnded({
      kind: "error",
      error: { code: "TOOL_ACTIVATION_FAILED", message: "invalid tool timeout configuration" },
    })
    expect(status.waiting).toBeUndefined()
  })

  test("an unclassifiable failure is not treated as transient", async () => {
    const status = await turnEnded({ kind: "error", error: { code: "UNKNOWN" } })
    expect(status.waiting).toBeUndefined()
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

  test("an accepted plan is never continued by the sweep", () => {
    const plan = TaskPlan.create({ title: "at19 accepted", steps: [{ id: "a", title: "a" }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)
    TaskPlan.markWaiting(plan.planId, "429 rate limited", Date.now() - 1)
    // This case is about the sweep's filter, not about evidence: the step is
    // completed without requiring a host evidence row.
    TaskPlan.complete(
      plan.planId,
      "a",
      {
        // `kind: "manual"` with a detail is one of the accepted evidence
        // shapes; this case only exercises the sweep's filter.
        verification: { passed: true, kind: "manual", detail: "unit test" },
        fence: claim.ok ? claim.fence : undefined,
      },
      { requireEvidence: false },
    )
    expect(TaskPlan.status(plan.planId).acceptance).toBe("accepted")
    expect(TaskPlan.waitingPlans()).not.toContain(plan.planId)
  })

  test("a wait never shortens a lease that already runs longer", () => {
    const plan = TaskPlan.create({ title: "at19 lease", steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    const before = TaskPlan.status(plan.planId).steps[0]?.leaseExpiresAt ?? 0
    expect(before).toBeGreaterThan(0)
    TaskPlan.markWaiting(plan.planId, "429 rate limited", Date.now() - 1_000)
    const after = TaskPlan.status(plan.planId).steps[0]?.leaseExpiresAt ?? 0
    expect(after).toBeGreaterThanOrEqual(before)
  })

  test("repeated transient failures stop waiting instead of looping forever", () => {
    const plan = TaskPlan.create({ title: "at19 cap", steps: [{ id: "a", title: "a" }] })
    let waiting = 0
    for (let round = 0; round < 8; round++) {
      const status = TaskPlan.markWaiting(plan.planId, "429 rate limited", Date.now() - 1)
      if (status.waiting !== undefined) waiting += 1
      else break
    }
    // The cap (5) keeps a broken plan from being retried forever; the wait is
    // cleared once the waits are exhausted.
    expect(waiting).toBe(5)
    expect(TaskPlan.status(plan.planId).waiting).toBeUndefined()
  })

  test("a plan that is not waiting is never listed", () => {
    const plan = TaskPlan.create({ title: "at19 idle", steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.waitingPlans()).not.toContain(plan.planId)
    expect(TaskPlan.status(plan.planId).waiting).toBeUndefined()
  })
})
