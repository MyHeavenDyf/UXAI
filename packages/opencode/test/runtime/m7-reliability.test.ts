import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { eq } from "drizzle-orm"
import { Database } from "../../src/storage/db"
import { RuntimeDispatchTable } from "../../src/runtime/dispatch.sql"
import { resetDatabase } from "../fixture/db"

/**
 * M7 production-reliability acceptance (see
 * `docs/goal/deepseek-harness-migration/M7_RELIABILITY_TASKBOOK.md`):
 *
 * - M7-1 an expired one-time confirmation returns the step to
 *   `awaiting_confirmation` and can be confirmed again;
 * - M7-2 an attempt records the runtime instance that really serves its
 *   session, and a runtime exit only recovers its own attempts;
 * - M7-3 a dispatch record survives a crash in every window: nothing is marked
 *   accepted before a receipt exists, leases expire, stale owners are fenced
 *   out and a permanent failure stops retrying;
 * - M7-4 a failed side-effect step is never re-armed automatically.
 *
 * No mocks: the real plan store, the real dispatch table and the real runtime
 * instance registry. Time-dependent behaviour is exercised by writing an
 * already-expired lease/grant instead of sleeping.
 */

let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let recoverInterruptedPlans: typeof import("../../src/runtime/task-plan").recoverInterruptedPlans
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let RuntimeInstances: typeof import("../../src/runtime/runtime-registry").RuntimeInstances
let Dispatch: typeof import("../../src/runtime/dispatch").Dispatch
let TaskRegistry: typeof import("../../src/runtime/task-registry").TaskRegistry
let workspace: string
/** A process id that is guaranteed to be gone (reaped by `spawnSync`). */
let deadPid = 0

const stepOf = (planId: string, stepId: string) => TaskPlan.status(planId).steps.find((step) => step.stepId === stepId)!

const mapSession = (dshSessionID: string, octoSessionID: string) =>
  RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, migrated: false })

beforeAll(async () => {
  // The shared preload already isolates XDG dirs and points the database at an
  // in-memory file; this suite only needs a workspace of its own.
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-m7-"))
  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))

  const [plan, map, registry, dispatch, tasks] = await Promise.all([
    import("../../src/runtime/task-plan"),
    import("../../src/runtime/session-map"),
    import("../../src/runtime/runtime-registry"),
    import("../../src/runtime/dispatch"),
    import("../../src/runtime/task-registry"),
  ])
  TaskPlan = plan.TaskPlan
  recoverInterruptedPlans = plan.recoverInterruptedPlans
  RuntimeSessionMap = map.RuntimeSessionMap
  RuntimeInstances = registry.RuntimeInstances
  Dispatch = dispatch.Dispatch
  TaskRegistry = tasks.TaskRegistry

  deadPid = Bun.spawnSync([process.execPath, "-e", "process.exit(0)"]).pid
  // The dead-executor fixture every recovery assertion depends on.
  expect(() => process.kill(deadPid, 0)).toThrow()
})

// ---------------------------------------------------------------------------
// M7-1 — an expired confirmation must not lock the step out
// ---------------------------------------------------------------------------

describe("M7-1 an expired confirmation can be confirmed again", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m7_owner", "ses_m7_owner_octo")
  })

  /** A side-effect step whose attempt was interrupted and now waits for a confirmation. */
  const gated = () => {
    const plan = TaskPlan.create({
      title: "m7 confirmation",
      sessionID: "ses_m7_owner_octo",
      steps: [{ id: "deploy", title: "deploy", sideEffect: true }],
    })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
    TaskPlan.resume(plan.planId)
    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: true })
    return plan
  }

  test("an expired confirmation returns the step to awaiting_confirmation", () => {
    const plan = gated()
    TaskPlan.forceStep(plan.planId, "deploy", { ttlMs: -1_000 })

    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "confirmation-expired" })

    const step = stepOf(plan.planId, "deploy")
    expect(step).toMatchObject({ status: "queued", resumeBlocked: true, state: "awaiting_confirmation", confirmationExpired: true })
    // The model must not be offered a step it can only fail to claim.
    expect(TaskPlan.ready(plan.planId).map((entry) => entry.stepId)).not.toContain("deploy")
  })

  test("the operator confirms again and the old grant authorizes nothing", () => {
    const plan = gated()
    TaskPlan.forceStep(plan.planId, "deploy", { ttlMs: -1_000 })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(false)

    // The step waits for a confirmation again, so a new grant can be issued.
    expect(() => TaskPlan.forceStep(plan.planId, "deploy")).not.toThrow()
    expect(stepOf(plan.planId, "deploy").confirmationExpired).toBeUndefined()

    const claimed = TaskPlan.claim(plan.planId, "deploy")
    expect(claimed.ok).toBe(true)
    // One confirmation authorizes exactly one attempt.
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(false)
  })

  test("a grant that outlived its attempt authorizes nothing", () => {
    const plan = gated()
    TaskPlan.forceStep(plan.planId, "deploy")
    // The grant was issued for the next attempt's fence; a superseded one must
    // not release the step (M7-1 grant binding).
    const task = TaskRegistry.get(`${plan.planId}:deploy`)!
    const payload = task.payload as { forceGrant?: { issuedAt: number; expiresAt: number; fence?: number } }
    TaskRegistry.update(task.id, {
      payload: { ...payload, forceGrant: { ...payload.forceGrant!, fence: 99 } } as never,
    })

    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "confirmation-expired" })
    expect(stepOf(plan.planId, "deploy")).toMatchObject({ resumeBlocked: true, state: "awaiting_confirmation" })
  })
})

// ---------------------------------------------------------------------------
// M7-2 — the executor is the runtime that serves the session
// ---------------------------------------------------------------------------

describe("M7-2 executor identity", () => {
  const registered: string[] = []

  const register = (pid: number) => {
    const instanceID = RuntimeInstances.register({ directory: workspace, pid })
    registered.push(instanceID)
    return instanceID
  }

  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m7_a", "ses_m7_a_octo")
    mapSession("ses_m7_b", "ses_m7_b_octo")
  })

  afterEach(() => {
    for (const instanceID of registered.splice(0)) RuntimeInstances.unregister(instanceID)
  })

  test("two runtimes of one workspace: each claim records its own session's instance", () => {
    const a = register(process.pid)
    const b = register(process.pid)
    RuntimeInstances.bindSession("ses_m7_a", a)
    RuntimeInstances.bindSession("ses_m7_b", b)

    const planA = TaskPlan.create({ title: "a", sessionID: "ses_m7_a_octo", steps: [{ id: "s", title: "s" }] })
    const planB = TaskPlan.create({ title: "b", sessionID: "ses_m7_b_octo", steps: [{ id: "s", title: "s" }] })
    expect(TaskPlan.claim(planA.planId, "s", { workerSessionID: "ses_m7_a_octo" }).ok).toBe(true)
    expect(TaskPlan.claim(planB.planId, "s", { workerSessionID: "ses_m7_b_octo" }).ok).toBe(true)

    // The directory alone cannot tell them apart — the session binding does.
    expect(stepOf(planA.planId, "s")).toMatchObject({ runtimeInstanceID: a, executorSource: "session" })
    expect(stepOf(planB.planId, "s")).toMatchObject({ runtimeInstanceID: b, executorSource: "session" })
  })

  test("a runtime exit only recovers the attempts it really executed", () => {
    const dead = register(deadPid)
    const live = register(process.pid)
    RuntimeInstances.bindSession("ses_m7_a", dead)
    RuntimeInstances.bindSession("ses_m7_b", live)

    const planA = TaskPlan.create({ title: "a", sessionID: "ses_m7_a_octo", steps: [{ id: "s", title: "s" }] })
    const planB = TaskPlan.create({ title: "b", sessionID: "ses_m7_b_octo", steps: [{ id: "s", title: "s" }] })
    expect(TaskPlan.claim(planA.planId, "s", { workerSessionID: "ses_m7_a_octo" }).ok).toBe(true)
    expect(TaskPlan.claim(planB.planId, "s", { workerSessionID: "ses_m7_b_octo" }).ok).toBe(true)

    const recovered = recoverInterruptedPlans({ instanceID: dead })

    expect(recovered.resumed.map((entry) => entry.planId)).toEqual([planA.planId])
    expect(stepOf(planA.planId, "s").status).toBe("queued")
    // The sibling runtime keeps executing its own attempt.
    expect(stepOf(planB.planId, "s").status).toBe("running")
  })

  test("a reclaimed instance is no longer an executor", () => {
    const a = register(process.pid)
    RuntimeInstances.bindSession("ses_m7_a", a)
    const plan = TaskPlan.create({ title: "a", sessionID: "ses_m7_a_octo", steps: [{ id: "s", title: "s" }] })
    expect(TaskPlan.claim(plan.planId, "s", { workerSessionID: "ses_m7_a_octo" }).ok).toBe(true)
    expect(stepOf(plan.planId, "s").executorAlive).toBe(true)

    RuntimeInstances.unregister(a)

    expect(stepOf(plan.planId, "s").executorAlive).toBe(false)
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([plan.planId])
  })

  test("an unbound session falls back to the directory and says so", () => {
    const a = register(process.pid)
    const plan = TaskPlan.create({ title: "legacy", sessionID: "ses_m7_a_octo", steps: [{ id: "s", title: "s" }] })
    expect(TaskPlan.claim(plan.planId, "s", { workerSessionID: "ses_m7_a_octo" }).ok).toBe(true)
    // No binding: the directory is the only thing left, and the step records it.
    expect(stepOf(plan.planId, "s")).toMatchObject({ runtimeInstanceID: a, executorSource: "directory" })
  })
})

// ---------------------------------------------------------------------------
// M7-3 — dispatch records survive a crash in every window
// ---------------------------------------------------------------------------

describe("M7-3 dispatch state machine", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  const begin = (planId: string, epoch = 0) => Dispatch.begin({ planId, kind: "auto-continue", recoveryEpoch: epoch })

  /** Run a claimed record's lease out without sleeping. */
  const expireLease = (actionId: string) =>
    Database.use((db) =>
      db.update(RuntimeDispatchTable).set({ lease_expires_at: 0 }).where(eq(RuntimeDispatchTable.action_id, actionId)).run(),
    )

  test("nothing is marked accepted before a receipt exists", () => {
    const { record, claimed, owner } = begin("plan_pending")
    expect(claimed).toBe(true)
    // The old implementation wrote `submitted` before the submit and never
    // retried it; a decision that was not attempted yet must stay retryable.
    expect(record.status).toBe("pending")
    // The claimer holds it (M8-01); a sweep may take it over once the lease runs out.
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)
    expireLease(record.actionId)
    expect(Dispatch.due().map((entry) => entry.actionId)).toContain(record.actionId)

    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)
    expect(Dispatch.get(record.actionId)?.status).toBe("dispatching")
    // Only a receipt moves it on.
    expect(Dispatch.accepted(record.actionId, owner, "msg_1")).toBe(true)
    expect(Dispatch.get(record.actionId)).toMatchObject({ status: "accepted", receipt: "msg_1" })
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)
  })

  test("a live lease keeps a concurrent supervisor out, an expired one is taken over", () => {
    const { record, owner } = begin("plan_lease")
    expect(Dispatch.dispatching(record.actionId, owner, 60_000)).toBe(true)
    expect(begin("plan_lease").claimed).toBe(false)
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)

    // The attempt crashed: its lease runs out (written as already expired) and
    // the next sweep takes the record over.
    const crashed = begin("plan_lease_expired")
    expect(Dispatch.dispatching(crashed.record.actionId, crashed.owner, -1_000)).toBe(true)
    expect(Dispatch.due().map((entry) => entry.actionId)).toContain(crashed.record.actionId)
    const takeover = begin("plan_lease_expired")
    expect(takeover.claimed).toBe(true)
    expect(takeover.record.attempts).toBe(2)
    expect(takeover.record.status).toBe("pending")
  })

  test("a late receipt from a superseded attempt cannot overwrite the new state", () => {
    const first = begin("plan_fence")
    expect(Dispatch.dispatching(first.record.actionId, first.owner, -1_000)).toBe(true)
    const second = begin("plan_fence")
    expect(second.claimed).toBe(true)
    expect(Dispatch.dispatching(second.record.actionId, second.owner)).toBe(true)

    // The old attempt finally got its receipt — too late.
    expect(Dispatch.accepted(first.record.actionId, first.owner, "msg_late")).toBe(false)
    expect(Dispatch.settle(first.record.actionId, "msg_late", first.owner)).toBe(false)
    expect(Dispatch.get(first.record.actionId)?.status).toBe("dispatching")
  })

  test("a definite failure backs off and stops after the attempt cap", () => {
    const { record, owner } = begin("plan_fail")
    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)
    expect(Dispatch.fail(record.actionId, "submit rejected", owner)).toBe(true)

    const failed = Dispatch.get(record.actionId)!
    expect(failed.status).toBe("failed")
    expect(failed.retryAt).toBeGreaterThan(Date.now())
    // Not due yet: the backoff is respected.
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)

    // Every further attempt burns one of the capped tries; once they are used
    // up the action needs an operator instead of retrying forever (M7-7).
    for (let attempt = 0; attempt < 10; attempt++) {
      const current = Dispatch.get(record.actionId)!
      if (current.attempts >= 5) break
      // The backoff is time-based; rewrite it instead of sleeping.
      Database.use((db) =>
        db.update(RuntimeDispatchTable).set({ retry_at: 0 }).where(eq(RuntimeDispatchTable.action_id, record.actionId)).run(),
      )
      const next = begin("plan_fail")
      expect(next.claimed).toBe(true)
      expect(Dispatch.dispatching(record.actionId, next.owner)).toBe(true)
      expect(Dispatch.fail(record.actionId, "submit rejected", next.owner)).toBe(true)
    }
    const exhausted = Dispatch.get(record.actionId)!
    expect(exhausted.attempts).toBe(5)
    expect(exhausted.retryAt).toBeUndefined()
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)
  })

  test("an unproven submission is never resent blindly", () => {
    const { record, owner } = begin("plan_unknown")
    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)
    // The submit may or may not have been queued.
    expect(Dispatch.unknown(record.actionId, "receipt pending", owner)).toBe(true)
    const unproven = Dispatch.get(record.actionId)!
    expect(unproven.status).toBe("unknown")
    // No retry time: nothing may resend it on a timer.
    expect(unproven.retryAt).toBeUndefined()

    // A sweep may re-enter it, but only through the idempotent submit path
    // (the service re-submits with the same key and lets the runtime's own
    // receipt reservation decide).
    expect(Dispatch.due().map((entry) => entry.actionId)).toContain(record.actionId)
    expect(begin("plan_unknown").claimed).toBe(true)
    // Reconciling is not submitting (M8-03): the pass is counted separately and
    // no submit attempt is spent.
    expect(Dispatch.get(record.actionId)).toMatchObject({ attempts: 1, reconciliations: 1 })
  })

  test("a cancel stops an attempt in flight and fences its receipt", () => {
    const { record, owner } = begin("plan_cancel")
    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)

    expect(Dispatch.cancelPlan("plan_cancel")).toBe(true)
    expect(Dispatch.get(record.actionId)?.status).toBe("cancelled")
    // The turn may still be queued, but the record must not settle as delivered.
    expect(Dispatch.accepted(record.actionId, owner, "msg_1")).toBe(false)
    expect(Dispatch.settle(record.actionId, "msg_1", owner)).toBe(false)
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)
  })

  test("a generation that has nothing to do settles instead of retrying", () => {
    const { record, owner } = begin("plan_settle")
    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)
    expect(Dispatch.settle(record.actionId, undefined, owner)).toBe(true)
    expect(Dispatch.get(record.actionId)?.status).toBe("settled")
    expect(begin("plan_settle").claimed).toBe(false)
  })

  test("one generation is dispatched once, a later generation may dispatch again", () => {
    const first = begin("plan_epoch", 0)
    expect(first.claimed).toBe(true)
    expect(Dispatch.dispatching(first.record.actionId, first.owner)).toBe(true)
    expect(Dispatch.accepted(first.record.actionId, first.owner, "msg_1")).toBe(true)
    expect(Dispatch.settle(first.record.actionId, "msg_1", first.owner)).toBe(true)

    expect(begin("plan_epoch", 0).claimed).toBe(false)
    expect(begin("plan_epoch", 1).claimed).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// M7-4 — a failed side-effect step is never re-armed automatically
// ---------------------------------------------------------------------------

describe("M7-4 side-effect failures", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m7_owner", "ses_m7_owner_octo")
  })

  const planWith = (spec: { sideEffect?: boolean; maxAttempts?: number }) =>
    TaskPlan.create({ title: "m7 effect", sessionID: "ses_m7_owner_octo", steps: [{ id: "deploy", title: "deploy", ...spec }] })

  test("an unproven external effect gates the step instead of retrying it", () => {
    const plan = planWith({ sideEffect: true, maxAttempts: 3 })
    const claimed = TaskPlan.claim(plan.planId, "deploy")
    expect(claimed.ok).toBe(true)
    TaskPlan.fail(plan.planId, "deploy", "timeout after the deploy call", undefined, claimed.ok ? claimed.fence : -1)

    const step = stepOf(plan.planId, "deploy")
    expect(step).toMatchObject({
      status: "queued",
      resumeBlocked: true,
      state: "awaiting_confirmation",
      effectOutcome: "unknown",
      attempts: 1,
    })
    // Neither the model nor the runner may replay it without a new confirmation.
    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "resume-blocked" })
    expect(TaskPlan.ready(plan.planId).map((entry) => entry.stepId)).not.toContain("deploy")

    TaskPlan.forceStep(plan.planId, "deploy")
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
  })

  test("a host that proves the operation never started may retry", () => {
    const plan = planWith({ sideEffect: true, maxAttempts: 3 })
    const claimed = TaskPlan.claim(plan.planId, "deploy")
    expect(claimed.ok).toBe(true)
    TaskPlan.fail(plan.planId, "deploy", "the tool refused before running", undefined, claimed.ok ? claimed.fence : -1, {
      effectOutcome: "not-started",
    })

    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: false, effectOutcome: "not-started" })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
  })

  test("a step without side effects still retries while attempts remain", () => {
    const plan = planWith({ maxAttempts: 2 })
    const claimed = TaskPlan.claim(plan.planId, "deploy")
    expect(claimed.ok).toBe(true)
    TaskPlan.fail(plan.planId, "deploy", "boom", undefined, claimed.ok ? claimed.fence : -1)

    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: false })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
  })

  test("a side-effect step whose attempts are used up fails terminally", () => {
    const plan = planWith({ sideEffect: true })
    const claimed = TaskPlan.claim(plan.planId, "deploy")
    expect(claimed.ok).toBe(true)
    TaskPlan.fail(plan.planId, "deploy", "boom", undefined, claimed.ok ? claimed.fence : -1)

    expect(stepOf(plan.planId, "deploy").status).toBe("failed")
    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "already-finished" })
  })
})
