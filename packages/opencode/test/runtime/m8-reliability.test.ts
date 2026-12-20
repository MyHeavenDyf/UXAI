import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, realpath, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { eq } from "drizzle-orm"
import { resetDatabase } from "../fixture/db"
import { Database } from "../../src/storage/db"
import { RuntimeDispatchTable } from "../../src/runtime/dispatch.sql"

/**
 * M8-0 acceptance (see `docs/goal/OctoAgent_DSH_M8代码评审与优化任务书_20261217.md`):
 *
 * - B-03 a resume must not requeue attempts whose stop was never confirmed, and
 *   the model side cannot resume a plan at all (D-M8-04);
 * - M8-01 a dispatch record is owned from the moment it is claimed: a late
 *   callback of a superseded attempt cannot touch the new one;
 * - M8-02 an accepted record never falls back to a plain failure, and only a
 *   verifiable receipt marks it accepted;
 * - M8-03 an unproven submission is reconciled, not counted as a submit attempt
 *   and never settled because of a pending marker.
 *
 * No mocks: the real plan store, the real dispatch table, the real task bridge
 * and the real runtime instance registry. Time-dependent behaviour is exercised
 * by writing an already-expired lease instead of sleeping.
 */

let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let recoverInterruptedPlans: typeof import("../../src/runtime/task-plan").recoverInterruptedPlans
let beginAutoContinue: typeof import("../../src/runtime/task-plan").beginAutoContinue
let commitAutoContinue: typeof import("../../src/runtime/task-plan").commitAutoContinue
let authorizePlanAccess: typeof import("../../src/runtime/task-plan").authorizePlanAccess
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let RuntimeInstances: typeof import("../../src/runtime/runtime-registry").RuntimeInstances
let Dispatch: typeof import("../../src/runtime/dispatch").Dispatch
let TaskRegistry: typeof import("../../src/runtime/task-registry").TaskRegistry
let startTaskBridge: typeof import("../../src/runtime/task-bridge").startTaskBridge
let Evidence: typeof import("../../src/runtime/evidence").Evidence
let SubmitReceiptStore: typeof import("../../src/runtime/submit-receipt").SubmitReceiptStore
let PENDING_RECEIPT: typeof import("../../src/runtime/submit-receipt").PENDING_RECEIPT
let ControlPlane: typeof import("../../src/runtime/control").ControlPlane
let readOrCreateHostID: typeof import("../../src/runtime/runtime-registry").readOrCreateHostID
let continueRecoveredPlan: typeof import("../../src/runtime/service").continueRecoveredPlan
let confirmSessionsIdle: typeof import("../../src/runtime/session-view").confirmSessionsIdle
let workspace: string
/** A process id that is guaranteed to be gone (reaped by `spawnSync`). */
let deadPid = 0

const stepOf = (planId: string, stepId: string) => TaskPlan.status(planId).steps.find((step) => step.stepId === stepId)!

const mapSession = (dshSessionID: string, octoSessionID: string) =>
  RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, migrated: false })

/** Expire the lease of one running step without sleeping. */
const expireLease = (planId: string, stepId: string) => {
  const task = TaskRegistry.get(`${planId}:${stepId}`)!
  TaskRegistry.update(task.id, { payload: { ...(task.payload ?? {}), leaseExpiresAt: Date.now() - 1_000 } as never })
}

beforeAll(async () => {
  // The shared preload already isolates XDG dirs and points the database at an
  // in-memory file; this suite only needs a workspace of its own.
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-m8-"))
  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))

  const [plan, map, registry, dispatch, tasks, bridge] = await Promise.all([
    import("../../src/runtime/task-plan"),
    import("../../src/runtime/session-map"),
    import("../../src/runtime/runtime-registry"),
    import("../../src/runtime/dispatch"),
    import("../../src/runtime/task-registry"),
    import("../../src/runtime/task-bridge"),
  ])
  TaskPlan = plan.TaskPlan
  recoverInterruptedPlans = plan.recoverInterruptedPlans
  beginAutoContinue = plan.beginAutoContinue
  commitAutoContinue = plan.commitAutoContinue
  authorizePlanAccess = plan.authorizePlanAccess
  RuntimeSessionMap = map.RuntimeSessionMap
  RuntimeInstances = registry.RuntimeInstances
  Dispatch = dispatch.Dispatch
  TaskRegistry = tasks.TaskRegistry
  startTaskBridge = bridge.startTaskBridge

  const [evidence, receipts, control] = await Promise.all([
    import("../../src/runtime/evidence"),
    import("../../src/runtime/submit-receipt"),
    import("../../src/runtime/control"),
  ])
  Evidence = evidence.Evidence
  SubmitReceiptStore = receipts.SubmitReceiptStore
  PENDING_RECEIPT = receipts.PENDING_RECEIPT
  ControlPlane = control.ControlPlane
  confirmSessionsIdle = (await import("../../src/runtime/session-view")).confirmSessionsIdle
  readOrCreateHostID = registry.readOrCreateHostID
  continueRecoveredPlan = (await import("../../src/runtime/service")).continueRecoveredPlan

  deadPid = Bun.spawnSync([process.execPath, "-e", "process.exit(0)"]).pid
  // The dead-executor fixture every recovery assertion depends on.
  expect(() => process.kill(deadPid, 0)).toThrow()
})

// ---------------------------------------------------------------------------
// B-03 — a resume must not requeue an attempt whose stop is unconfirmed
// ---------------------------------------------------------------------------

describe("M8 B-03 resume needs a confirmed stop", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  const planWithRunningStep = () => {
    const plan = TaskPlan.create({
      title: "m8 resume",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
    return plan
  }

  test("a pause whose stop is unconfirmed refuses a resume", () => {
    const plan = planWithRunningStep()
    TaskPlan.pause(plan.planId)
    expect(TaskPlan.status(plan.planId).phase).toBe("pausing")

    expect(() => TaskPlan.resume(plan.planId)).toThrow(/pausing/)
    // The attempt nobody knows the state of stays exactly as it was.
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "running" })
    expect(TaskPlan.status(plan.planId).phase).toBe("pausing")
  })

  test("a continue whose stop is unconfirmed refuses a resume", () => {
    const plan = planWithRunningStep()
    TaskPlan.setPhase(plan.planId, "resuming")

    expect(() => TaskPlan.resume(plan.planId)).toThrow(/resuming/)
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "running" })
  })

  test("a confirmed stop resumes and requeues the attempt", () => {
    const plan = planWithRunningStep()
    TaskPlan.pause(plan.planId)

    const resumed = TaskPlan.resume(plan.planId, { stopConfirmed: true })

    expect(resumed.requeued).toEqual(["build"])
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "queued" })
    expect(TaskPlan.status(plan.planId).phase).toBe("running")
  })

  test("a plan that was never paused still resumes", () => {
    const plan = planWithRunningStep()

    const resumed = TaskPlan.resume(plan.planId)

    expect(resumed.requeued).toEqual(["build"])
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "queued" })
  })

  test("a recovery pass leaves an attempt that was claimed again alone", () => {
    // A live executor: only the lease of the first attempt is lost.
    const instanceID = RuntimeInstances.register({ directory: workspace, pid: process.pid })
    RuntimeInstances.bindSession("ses_m8_owner", instanceID)
    const plan = TaskPlan.create({
      title: "m8 recovery",
      sessionID: "ses_m8_owner_octo",
      steps: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
      ],
    })
    expect(TaskPlan.claim(plan.planId, "a", { workerSessionID: "ses_m8_owner_octo" }).ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "b", { workerSessionID: "ses_m8_owner_octo" }).ok).toBe(true)
    expireLease(plan.planId, "a")

    const recovered = recoverInterruptedPlans({ instanceID })
    expect(recovered.resumed.flatMap((entry) => entry.requeued)).toEqual(["a"])
    expect(stepOf(plan.planId, "b")).toMatchObject({ status: "running" })

    // The requeued step is claimed again: a fresh attempt with a fresh lease
    // must survive the next pass, even though the pass judged its predecessor.
    expect(TaskPlan.claim(plan.planId, "a", { workerSessionID: "ses_m8_owner_octo" }).ok).toBe(true)
    const second = recoverInterruptedPlans({ instanceID })
    expect(second.resumed).toEqual([])
    expect(stepOf(plan.planId, "a")).toMatchObject({ status: "running" })
    RuntimeInstances.unregister(instanceID)
  })
})

// ---------------------------------------------------------------------------
// B-03 / D-M8-04 — the model side cannot resume a plan
// ---------------------------------------------------------------------------

describe("M8 B-03 / D-M8-04 the model side cannot resume a plan", () => {
  const TOKEN = "m8-resume-token"
  let bridge: Awaited<ReturnType<typeof startTaskBridge>>

  beforeAll(async () => {
    bridge = await startTaskBridge({ token: TOKEN })
  })

  afterAll(async () => {
    await bridge?.close()
  })

  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  const post = async (route: string, body: unknown) => {
    const response = await fetch(bridge.url + route, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    return { status: response.status, ok: response.ok, body: (await response.json()) as Record<string, unknown> }
  }

  test("the task bridge refuses the resume route even for the owning session", async () => {
    const plan = TaskPlan.create({
      title: "m8 model resume",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)

    const response = await post("/runtime/task/plan/resume", { planId: plan.planId, sessionId: "ses_m8_owner" })

    expect(response.status).toBe(403)
    // The running attempt was not requeued behind the operator's back.
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "running" })
    // Cancel stays a model-side operation.
    expect((await post("/runtime/task/plan/cancel", { planId: plan.planId, sessionId: "ses_m8_owner" })).ok).toBe(true)
  })

  test("the hosted plan tools no longer expose a resume tool", async () => {
    const tools = (await import("../../src/runtime/plan-tools")) as Record<string, unknown> & { PLAN_TOOL_IDS: readonly string[] }

    expect(tools.PLAN_TOOL_IDS).not.toContain("octo_plan_resume")
    expect(tools).not.toHaveProperty("OctoPlanResumeTool")
  })

  test("no model-side plan plugin is left to register a second set of plan tools", async () => {
    // R-109 / M10-A-10: `packages/octo-task-bridge` — the model-side copy of the
    // plan tool schema — is deleted together with its staging entries, so the
    // two schemas can no longer drift apart. The package must stay gone, and the
    // only remaining model-facing plan surface (the host tools the tool bridge
    // exposes with `allow: [...PLAN_TOOL_IDS]`) must still refuse a resume.
    expect(existsSync(path.join(import.meta.dir, "..", "..", "..", "octo-task-bridge"))).toBe(false)

    const tools = (await import("../../src/runtime/plan-tools")) as Record<string, unknown> & { PLAN_TOOL_IDS: readonly string[] }
    expect(tools.PLAN_TOOL_IDS).not.toContain("octo_plan_resume")
    expect(tools.PLAN_TOOL_IDS).toContain("octo_plan_claim")
  })
})

// ---------------------------------------------------------------------------
// M8-01 — a dispatch record is owned from the moment it is claimed
// ---------------------------------------------------------------------------

describe("M8-01 dispatch ownership", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  const begin = (planId: string, epoch = 0) => Dispatch.begin({ planId, kind: "auto-continue", recoveryEpoch: epoch })

  test("a claimed record is owned and cannot be claimed twice", () => {
    const first = begin("plan_m8_claim")
    expect(first.claimed).toBe(true)
    expect(first.record).toMatchObject({ status: "pending", owner: first.owner, attempts: 1 })
    // The claimer holds it: neither a sweep nor a second supervisor may take it.
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(first.record.actionId)
    expect(begin("plan_m8_claim").claimed).toBe(false)
    expect(Dispatch.get(first.record.actionId)).toMatchObject({ status: "pending", attempts: 1 })
  })

  test("M11-B-3: a dispatch records the DSH job executing the attempt, fenced by its owner", () => {
    const { record, owner } = begin("plan_m8_job")
    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)
    expect(Dispatch.job(record.actionId, owner, "job-1")).toBe(true)
    expect(Dispatch.get(record.actionId)).toMatchObject({ jobId: "job-1", status: "dispatching", owner })

    // A stale attempt cannot replace the job that the current attempt recorded.
    expect(Dispatch.job(record.actionId, "not-the-owner", "job-2")).toBe(false)
    expect(Dispatch.job(record.actionId, owner, "")).toBe(false)
    expect(Dispatch.get(record.actionId)?.jobId).toBe("job-1")
  })

  test("a late callback of a superseded attempt cannot touch the record before the new attempt dispatches", () => {
    const first = begin("plan_m8_fence")
    expect(Dispatch.dispatching(first.record.actionId, first.owner, -1_000)).toBe(true)
    const second = begin("plan_m8_fence")
    expect(second.claimed).toBe(true)
    expect(second.owner).not.toBe(first.owner)

    // The new attempt has not entered `dispatching` yet: every late callback of
    // the superseded one is fenced out.
    expect(Dispatch.fail(first.record.actionId, "late failure", first.owner)).toBe(false)
    expect(Dispatch.settle(first.record.actionId, "msg_late", first.owner)).toBe(false)
    expect(Dispatch.accepted(first.record.actionId, first.owner, "msg_late")).toBe(false)
    expect(Dispatch.unknown(first.record.actionId, "late", first.owner)).toBe(false)
    expect(Dispatch.get(first.record.actionId)).toMatchObject({ status: "pending", owner: second.owner, attempts: 2 })

    // The current attempt may still do its own work.
    expect(Dispatch.dispatching(second.record.actionId, second.owner)).toBe(true)
    expect(Dispatch.accepted(second.record.actionId, second.owner, "msg_2")).toBe(true)
  })

  test("a transition without the owner token is refused", () => {
    const { record, owner } = begin("plan_m8_owner")
    expect(Dispatch.dispatching(record.actionId, owner)).toBe(true)

    expect(() => Dispatch.fail(record.actionId, "no token", undefined as never)).toThrow(/owner/)
    expect(() => Dispatch.settle(record.actionId, undefined, undefined as never)).toThrow(/owner/)
    expect(() => Dispatch.accepted(record.actionId, undefined as never, "msg")).toThrow(/owner/)
    expect(() => Dispatch.unknown(record.actionId, "no token", undefined as never)).toThrow(/owner/)
    expect(Dispatch.get(record.actionId)).toMatchObject({ status: "dispatching", owner })
  })

  test("a legacy row without an owner is reconciled with a fresh token (M9-06)", () => {
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(RuntimeDispatchTable)
        .values({
          action_id: "auto-continue:plan_m8_legacy:0",
          plan_id: "plan_m8_legacy",
          kind: "auto-continue",
          recovery_epoch: 0,
          idempotency_key: "auto-continue:plan_m8_legacy:0",
          status: "submitted",
          attempts: 1,
          created_at: now,
          updated_at: now,
        })
        .run(),
    )

    const taken = begin("plan_m8_legacy")

    // A legacy `submitted` row is read as `unknown`: it is reconciled through the
    // idempotent path and never burns a submit attempt.
    expect(taken.claimed).toBe(true)
    expect(taken.reconciled).toBe(true)
    expect(taken.record).toMatchObject({ status: "pending", owner: taken.owner, attempts: 1, reconciliations: 1 })
  })
})

// ---------------------------------------------------------------------------
// M8-02 — an accepted dispatch never falls back to a plain failure
// ---------------------------------------------------------------------------

describe("M8-02 an accepted dispatch is terminal for its generation", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  const begin = (planId: string, epoch = 0) => Dispatch.begin({ planId, kind: "auto-continue", recoveryEpoch: epoch })

  /** A record that is submitting right now. */
  const submitting = (planId: string) => {
    const claim = begin(planId)
    expect(Dispatch.dispatching(claim.record.actionId, claim.owner)).toBe(true)
    return claim
  }

  test("a failure after acceptance cannot move the record", () => {
    const { record, owner } = submitting("plan_m8_accepted")
    expect(Dispatch.accepted(record.actionId, owner, "msg_1")).toBe(true)

    // The turn is queued; a later persistence failure must not make the action
    // look retryable.
    expect(Dispatch.fail(record.actionId, "settling the marker failed", owner)).toBe(false)
    expect(Dispatch.get(record.actionId)).toMatchObject({ status: "accepted", receipt: "msg_1" })
    // It may still converge to settled.
    expect(Dispatch.settle(record.actionId, "msg_1", owner)).toBe(true)
    expect(Dispatch.get(record.actionId)?.status).toBe("settled")
  })

  test("an accepted record is never dispatched again", () => {
    const { record, owner } = submitting("plan_m8_accepted_twice")
    expect(Dispatch.accepted(record.actionId, owner, "msg_1")).toBe(true)

    // Even when the settle never happened (a crash right after the receipt).
    expect(begin("plan_m8_accepted_twice").claimed).toBe(false)
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(record.actionId)
    expect(Dispatch.get(record.actionId)?.status).toBe("accepted")
  })

  test("a receipt without a verifiable message id does not mark the record accepted", () => {
    const { record, owner } = submitting("plan_m8_no_receipt")

    expect(Dispatch.accepted(record.actionId, owner, undefined)).toBe(false)
    expect(Dispatch.accepted(record.actionId, owner, "")).toBe(false)
    expect(Dispatch.get(record.actionId)?.status).toBe("dispatching")
  })
})

// ---------------------------------------------------------------------------
// M8-03 — an unproven submission is reconciled, never counted as a submit
// ---------------------------------------------------------------------------

describe("M8-03 unproven submissions are reconciled", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  const begin = (planId: string, epoch = 0) => Dispatch.begin({ planId, kind: "auto-continue", recoveryEpoch: epoch })

  /** One unproven submit of an action. */
  const unproven = (planId: string) => {
    const claim = begin(planId)
    expect(claim.claimed).toBe(true)
    expect(Dispatch.dispatching(claim.record.actionId, claim.owner)).toBe(true)
    expect(Dispatch.unknown(claim.record.actionId, "receipt pending", claim.owner)).toBe(true)
    return claim.record.actionId
  }

  test("reconciling an unproven submission does not burn a submit attempt", () => {
    const actionId = unproven("plan_m8_unknown")

    // Six reconciliations in a row: not one of them spent a submit attempt.
    for (let round = 1; round <= 6; round++) {
      const next = begin("plan_m8_unknown")
      expect(next.claimed).toBe(true)
      expect(next.record).toMatchObject({ status: "pending", attempts: 1, reconciliations: round })
      expect(Dispatch.dispatching(next.record.actionId, next.owner)).toBe(true)
      expect(Dispatch.unknown(next.record.actionId, "still pending", next.owner)).toBe(true)
    }

    expect(Dispatch.get(actionId)).toMatchObject({ status: "unknown", attempts: 1, reconciliations: 6 })
  })

  test("a reconciliation that never resolves ends in an explicit operator state", () => {
    const actionId = unproven("plan_m8_stuck")

    let escalated = false
    for (let round = 0; round < 50 && !escalated; round++) {
      const claim = begin("plan_m8_stuck")
      if (!claim.claimed) {
        escalated = true
        break
      }
      expect(Dispatch.dispatching(claim.record.actionId, claim.owner)).toBe(true)
      expect(Dispatch.unknown(claim.record.actionId, "still pending", claim.owner)).toBe(true)
    }

    const stuck = Dispatch.get(actionId)!
    expect(escalated).toBe(true)
    // Neither settled nor retried: an operator has to look at it.
    expect(stuck.status).toBe("needs-operator")
    expect(stuck.error).toBeTruthy()
    expect(begin("plan_m8_stuck").claimed).toBe(false)
    expect(Dispatch.due().map((entry) => entry.actionId)).not.toContain(actionId)
  })

  test("an unproven submission stays reconcilable after its submit attempts are used up (M9-06)", () => {
    const actionId = unproven("plan_m8_exhausted")
    Database.use((db) =>
      db.update(RuntimeDispatchTable).set({ attempts: 5 }).where(eq(RuntimeDispatchTable.action_id, actionId)).run(),
    )

    const claim = begin("plan_m8_exhausted")

    // One idempotent submit can still prove whether the turn was queued, so the
    // escalation counts reconciliation passes only.
    expect(claim.claimed).toBe(true)
    expect(claim.reconciled).toBe(true)
    expect(Dispatch.get(actionId)?.status).toBe("pending")
  })

  test("an unproven submission needs an operator once its reconciliation passes are used up", () => {
    const actionId = unproven("plan_m8_reconciled_out")
    Database.use((db) =>
      db
        .update(RuntimeDispatchTable)
        .set({ attempts: 5, reconciliations: 12 })
        .where(eq(RuntimeDispatchTable.action_id, actionId))
        .run(),
    )

    const claim = begin("plan_m8_reconciled_out")

    expect(claim.claimed).toBe(false)
    expect(claim.escalated).toBe(true)
    expect(Dispatch.get(actionId)?.status).toBe("needs-operator")
  })

  test("an unresolved prompt of the same generation is not mistaken for a finished one", () => {
    const plan = TaskPlan.create({
      title: "m8 gate",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "a", title: "a" }],
    })

    expect(beginAutoContinue(plan.planId)).toBe("opened")
    // The submit was unproven: the marker stays pending and must not look like
    // "nothing to do" to the next attempt.
    expect(beginAutoContinue(plan.planId)).toBe("in-flight")

    // A marker older than the stale window is taken over.
    const task = TaskRegistry.get(plan.planId)!
    TaskRegistry.update(task.id, {
      payload: { ...(task.payload ?? {}), autoContinueAt: Date.now() - 10 * 60_000 } as never,
    })
    expect(beginAutoContinue(plan.planId)).toBe("opened")

    commitAutoContinue(plan.planId, 0)
    expect(beginAutoContinue(plan.planId)).toBe("submitted")
  })
})

// ---------------------------------------------------------------------------
// B-02 — an upsert that names no parent must not cut the delegation chain
// ---------------------------------------------------------------------------

describe("M8 B-02 the delegation chain survives a rename", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_parent", "ses_m8_parent_octo")
  })

  // `workspace` is assigned in `beforeAll`, so the fixture is built per test.
  const child = () => ({ dshSessionID: "ses_m8_child", octoSessionID: "ses_m8_child_octo", directory: workspace, migrated: false })
  const childActor = () => ({ octoSessionID: "ses_m8_child_octo", dshSessionID: "ses_m8_child", directory: workspace })

  test("an upsert that names no parent keeps the stored one", () => {
    RuntimeSessionMap.upsert({ ...child(), parentDSHSessionID: "ses_m8_parent" })

    // What a rename writes: a title, and no parent.
    RuntimeSessionMap.upsert({ ...child(), title: "renamed" })

    expect(RuntimeSessionMap.get("ses_m8_child")).toMatchObject({ parentDSHSessionID: "ses_m8_parent", title: "renamed" })
  })

  test("a delegated child may still work on its parent's plan after a rename", () => {
    RuntimeSessionMap.upsert({ ...child(), parentDSHSessionID: "ses_m8_parent" })
    const plan = TaskPlan.create({ title: "m8 b02", sessionID: "ses_m8_parent_octo", steps: [{ id: "a", title: "a" }] })
    expect(authorizePlanAccess(plan.planId, childActor()).ok).toBe(true)

    RuntimeSessionMap.upsert({ ...child(), title: "renamed" })

    expect(authorizePlanAccess(plan.planId, childActor()).ok).toBe(true)
  })

  test("a parent that is named explicitly is still replaced", () => {
    RuntimeSessionMap.upsert({ ...child(), parentDSHSessionID: "ses_m8_parent" })

    RuntimeSessionMap.upsert({ ...child(), parentDSHSessionID: "ses_m8_other_parent" })

    expect(RuntimeSessionMap.get("ses_m8_child")?.parentDSHSessionID).toBe("ses_m8_other_parent")
  })
})

// ---------------------------------------------------------------------------
// B-04 — deleting a session leaves nothing behind for the sweep
// ---------------------------------------------------------------------------

describe("M8 B-04 deleting a session cleans up every product row", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  test("dispatch, evidence and receipt rows of the session are gone", async () => {
    const plan = TaskPlan.create({ title: "m8 b04", sessionID: "ses_m8_owner_octo", steps: [{ id: "a", title: "a" }] })
    const claimed = TaskPlan.claim(plan.planId, "a")
    expect(claimed.ok).toBe(true)
    Evidence.record({
      planId: plan.planId,
      stepId: "a",
      sessionID: "ses_m8_owner",
      fence: claimed.ok ? claimed.fence : -1,
      tool: "bash",
      command: "true",
      exitCode: 0,
    })
    expect(Dispatch.begin({ planId: plan.planId, kind: "auto-continue", recoveryEpoch: 0 }).claimed).toBe(true)
    expect(SubmitReceiptStore.begin("ses_m8_owner", "key-1", "hash-1", PENDING_RECEIPT)).toBe(true)

    const { deleteRuntimeSession } = await import("../../src/runtime/session-view")
    expect(await deleteRuntimeSession("ses_m8_owner_octo")).toBe(true)

    expect(Dispatch.list(plan.planId)).toEqual([])
    expect(Evidence.forStep(plan.planId, "a")).toEqual([])
    expect(SubmitReceiptStore.get("ses_m8_owner", "key-1")).toBeUndefined()
    // Nothing is left for the sweep to pick up and fail on.
    expect(Dispatch.due()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// B-06 — the session list is paged
// ---------------------------------------------------------------------------

describe("M8 B-06 the control-plane session list is followed to its end", () => {
  let server: Server
  let control: InstanceType<typeof ControlPlane>
  const requests: Array<string | null> = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const cursor = url.searchParams.get("cursor")
      requests.push(cursor)
      const page =
        cursor === null
          ? { items: [{ sessionId: "s1" }], cursor: "c1" }
          : cursor === "c1"
            ? { items: [{ sessionId: "s2" }], cursor: "c2" }
            : cursor === "c2"
              ? // A control plane that hands out a cursor already seen must not loop forever.
                { items: [{ sessionId: "s3" }], cursor: "c1" }
              : { items: [{ sessionId: "loop" }], cursor: "c1" }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(page))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const address = server.address()
    const port = typeof address === "object" && address ? address.port : 0
    control = new ControlPlane({ url: `http://127.0.0.1:${port}`, token: "m8-b06" })
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()))
  })

  test("every page is read", async () => {
    const items = (await control.listAllSessions()) as Array<{ sessionId: string }>

    expect(items.map((item) => item.sessionId)).toEqual(["s1", "s2", "s3"])
    expect(requests.slice(0, 3)).toEqual([null, "c1", "c2"])
  })

  test("a repeated cursor stops the walk", async () => {
    const before = requests.length
    // `/session/list?cursor=loop` is answered with the cursor `c1` again; the
    // walk must stop instead of looping.
    const items = (await control.listAllSessions("loop")) as Array<{ sessionId: string }>

    expect(items.map((item) => item.sessionId)).toEqual(["loop", "s2", "s3"])
    expect(requests.length - before).toBeLessThanOrEqual(4)
  })
})

// ---------------------------------------------------------------------------
// M8-04 — a cancel whose stop is unconfirmed is not final
// ---------------------------------------------------------------------------

describe("M8-04 a cancel waits for a confirmed stop", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  const planWithRunningStep = () => {
    const plan = TaskPlan.create({
      title: "m8 cancel",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
    return plan
  }

  test("a cancel request keeps the plan in cancelling and refuses new claims", () => {
    const plan = planWithRunningStep()

    const status = TaskPlan.beginCancel(plan.planId)

    expect(status.phase).toBe("cancelling")
    expect(TaskPlan.ready(plan.planId)).toEqual([])
    expect(TaskPlan.claim(plan.planId, "build")).toMatchObject({ ok: false, reason: "blocked" })
    // Nobody knows whether the attempt stopped: it stays exactly as it was and
    // the plan is not final.
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "running" })
    expect(TaskPlan.status(plan.planId).acceptance).toBe("pending")
  })

  test("a confirmed stop terminates the plan", () => {
    const plan = planWithRunningStep()
    TaskPlan.beginCancel(plan.planId)

    const cancelled = TaskPlan.cancel(plan.planId)

    expect(cancelled.phase).toBe("cancelled")
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "cancelled" })
    expect(TaskPlan.status(plan.planId).acceptance).toBe("cancelled")
  })

  test("nothing may be claimed while a stop is unconfirmed", () => {
    for (const phase of ["pausing", "resuming", "cancelling"] as const) {
      const plan = TaskPlan.create({
        title: `m8 ${phase}`,
        sessionID: "ses_m8_owner_octo",
        steps: [{ id: "a", title: "a" }],
      })
      TaskPlan.setPhase(plan.planId, phase)

      expect(TaskPlan.ready(plan.planId)).toEqual([])
      expect(TaskPlan.claim(plan.planId, "a")).toMatchObject({ ok: false, reason: "blocked" })
    }
  })

  test("a cancelling plan cannot be resumed", () => {
    const plan = planWithRunningStep()
    TaskPlan.beginCancel(plan.planId)

    expect(() => TaskPlan.resume(plan.planId, { stopConfirmed: true })).toThrow(/cancelling/)
  })

  test("a late completion after a confirmed cancel is fenced", () => {
    const plan = TaskPlan.create({
      title: "m8 late",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    const claimed = TaskPlan.claim(plan.planId, "build")
    expect(claimed.ok).toBe(true)
    const fence = claimed.ok ? claimed.fence : -1
    TaskPlan.beginCancel(plan.planId)
    TaskPlan.cancel(plan.planId)

    expect(() =>
      TaskPlan.complete(plan.planId, "build", { fence, verification: { passed: true, detail: "too late" } }),
    ).toThrow()
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "cancelled" })
  })
})

// ---------------------------------------------------------------------------
// M8-05 — an exhausted side-effect step waits for an operator
// ---------------------------------------------------------------------------

describe("M8-05 an exhausted side-effect step needs a disposition", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  /** A side-effect step whose last attempt failed and whose effect is unknown. */
  const exhausted = (maxAttempts = 1) => {
    const plan = TaskPlan.create({
      title: "m8 dispose",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "deploy", title: "deploy", sideEffect: true, maxAttempts }],
    })
    const claimed = TaskPlan.claim(plan.planId, "deploy")
    expect(claimed.ok).toBe(true)
    TaskPlan.fail(plan.planId, "deploy", "timeout after the deploy call", undefined, claimed.ok ? claimed.fence : -1)
    return plan
  }

  test("the step is failed, gated and visible as awaiting a disposition", () => {
    const plan = exhausted()

    expect(stepOf(plan.planId, "deploy")).toMatchObject({
      status: "failed",
      resumeBlocked: true,
      state: "awaiting_disposition",
      effectOutcome: "unknown",
    })
    // Neither the model nor a plain confirmation may replay it.
    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "already-finished" })
    expect(() => TaskPlan.forceStep(plan.planId, "deploy")).toThrow(/disposition/)
  })

  test("an authorized retry requeues the step exactly once", () => {
    const plan = exhausted()
    TaskPlan.disposeStep(plan.planId, "deploy", { action: "retry", approver: "operator" })

    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: false })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
    // One authorization, one attempt; a second disposition is refused.
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(false)
    expect(() => TaskPlan.disposeStep(plan.planId, "deploy", { action: "retry", approver: "operator" })).toThrow()
  })

  test("an expired retry authorization authorizes nothing", () => {
    const plan = exhausted()
    TaskPlan.disposeStep(plan.planId, "deploy", { action: "retry", approver: "operator", ttlMs: -1_000 })

    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "confirmation-expired" })
    expect(stepOf(plan.planId, "deploy")).toMatchObject({ resumeBlocked: true })
  })

  test("an operator may attest that the effect already happened", () => {
    const plan = exhausted()
    TaskPlan.disposeStep(plan.planId, "deploy", {
      action: "completed",
      approver: "operator",
      detail: "checked the cluster: release 42 is live",
    })

    const step = stepOf(plan.planId, "deploy")
    expect(step).toMatchObject({ status: "succeeded", effectOutcome: "applied" })
    expect(step.verification).toMatchObject({ passed: true, kind: "external", approver: "operator" })
    expect(TaskPlan.status(plan.planId).acceptance).toBe("accepted")
  })

  test("an operator may terminate the step for good", () => {
    const plan = exhausted()
    TaskPlan.disposeStep(plan.planId, "deploy", { action: "terminated", approver: "operator" })

    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "failed", resumeBlocked: false, state: "failed" })
    expect(() => TaskPlan.disposeStep(plan.planId, "deploy", { action: "retry", approver: "operator" })).toThrow()
  })

  test("a step that never needed a disposition is refused", () => {
    const plan = TaskPlan.create({
      title: "m8 plain",
      sessionID: "ses_m8_owner_octo",
      steps: [{ id: "a", title: "a" }],
    })

    expect(() => TaskPlan.disposeStep(plan.planId, "a", { action: "retry", approver: "operator" })).toThrow()
  })

  test("a disposition needs an operator identity", () => {
    const plan = exhausted()

    expect(() => TaskPlan.disposeStep(plan.planId, "deploy", { action: "retry", approver: "  " })).toThrow()
  })
})

// ---------------------------------------------------------------------------
// M8-04 — "the wait call returned" is not a stop; only the runtime's state is
// ---------------------------------------------------------------------------

describe("M8-04 a stop is confirmed from the runtime's own state", () => {
  const idle = { running: false, queued: 0 }

  test("every session idle confirms the stop at once", async () => {
    const probed: string[] = []

    const confirmed = await confirmSessionsIdle(
      async (sessionID) => {
        probed.push(sessionID)
        return idle
      },
      ["ses_a", "ses_b"],
      1_000,
    )

    expect(confirmed).toBe(true)
    expect(probed).toEqual(["ses_a", "ses_b"])
  })

  test("a session that is still running is never confirmed", async () => {
    const confirmed = await confirmSessionsIdle(
      async (sessionID) => (sessionID === "ses_child" ? { running: true, queued: 0 } : idle),
      ["ses_owner", "ses_child"],
      150,
      20,
    )

    expect(confirmed).toBe(false)
  })

  test("a queued prompt is not a stopped session", async () => {
    const confirmed = await confirmSessionsIdle(async () => ({ running: false, queued: 1 }), ["ses_owner"], 150, 20)

    expect(confirmed).toBe(false)
  })

  test("a probe that fails is not a stop", async () => {
    const confirmed = await confirmSessionsIdle(
      async () => {
        throw new Error("control plane is gone")
      },
      ["ses_owner"],
      150,
      20,
    )

    expect(confirmed).toBe(false)
  })

  test("a session that goes idle in time is confirmed", async () => {
    let polls = 0

    const confirmed = await confirmSessionsIdle(
      async () => (++polls < 3 ? { running: true, queued: 0 } : idle),
      ["ses_owner"],
      1_000,
      10,
    )

    expect(confirmed).toBe(true)
    expect(polls).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// M8-06 — a runtime instance identity is unique per host and per start
// ---------------------------------------------------------------------------

describe("M8-06 runtime instance identity", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  const planWith = () =>
    TaskPlan.create({ title: "m8 identity", sessionID: "ses_m8_owner_octo", steps: [{ id: "a", title: "a" }] })

  test("instance ids are unique per host and per start", () => {
    const a = RuntimeInstances.register({ directory: workspace, pid: process.pid, hostID: "host-a" })
    const b = RuntimeInstances.register({ directory: workspace, pid: process.pid, hostID: "host-a" })
    const c = RuntimeInstances.register({ directory: workspace, pid: process.pid, hostID: "host-b" })

    expect(new Set([a, b, c]).size).toBe(3)
    expect(RuntimeInstances.get(a)?.hostID).toBe("host-a")
    expect(RuntimeInstances.get(c)?.hostID).toBe("host-b")
    for (const id of [a, b, c]) RuntimeInstances.unregister(id)
  })

  test("the host identity is generated once per runtime home and kept private", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "octo-m8-host-"))
    const other = await mkdtemp(path.join(os.tmpdir(), "octo-m8-host-"))

    const first = readOrCreateHostID(home)

    expect(readOrCreateHostID(home)).toBe(first)
    expect(readOrCreateHostID(other)).not.toBe(first)
    expect((await stat(path.join(home, "octo-host-id"))).mode & 0o777).toBe(0o600)
  })

  test("an instance this process never knew is not judged by its pid", () => {
    const plan = planWith()
    expect(TaskPlan.claim(plan.planId, "a", { runtimeInstanceID: "rt_other-host_unknown", executorPid: process.pid }).ok).toBe(true)

    // The pid is alive, but it belongs to nothing this process knows: only the
    // lease decides, so a fresh lease keeps the attempt.
    expect(stepOf(plan.planId, "a").executorAlive).toBeUndefined()
    expect(recoverInterruptedPlans().resumed).toEqual([])
    expireLease(plan.planId, "a")
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([plan.planId])
  })

  test("a legacy attempt without an instance waits for its lease", () => {
    const plan = planWith()
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)

    expect(stepOf(plan.planId, "a")).toMatchObject({ executorSource: "none" })
    expect(stepOf(plan.planId, "a").executorAlive).toBeUndefined()
    expect(recoverInterruptedPlans().resumed).toEqual([])
    expireLease(plan.planId, "a")
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([plan.planId])
  })

  test("an instance this process stopped is gone even when its pid is alive", () => {
    const plan = planWith()
    const instanceID = RuntimeInstances.register({ directory: workspace, pid: process.pid })
    expect(TaskPlan.claim(plan.planId, "a", { runtimeInstanceID: instanceID, executorPid: process.pid }).ok).toBe(true)
    expect(stepOf(plan.planId, "a").executorAlive).toBe(true)

    RuntimeInstances.unregister(instanceID)

    // A reused pid must not resurrect a runtime this process stopped.
    expect(stepOf(plan.planId, "a").executorAlive).toBe(false)
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([plan.planId])
  })

  test("the registry of stopped instances is bounded", () => {
    const ids = Array.from({ length: 600 }, () => RuntimeInstances.register({ directory: workspace }))
    for (const id of ids) RuntimeInstances.unregister(id)

    expect(RuntimeInstances.isStopped(ids.at(-1)!)).toBe(true)
    // The oldest ids are forgotten: an attempt that old is "unknown", and its
    // lease decides.
    expect(RuntimeInstances.isStopped(ids[0]!)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// M8-07 — a recovered plan runs on the route its session really used
// ---------------------------------------------------------------------------

describe("M8-07 the route of a session is persisted", () => {
  beforeEach(async () => {
    await resetDatabase()
    mapSession("ses_m8_owner", "ses_m8_owner_octo")
  })

  const planWith = () =>
    TaskPlan.create({ title: "m8 route", sessionID: "ses_m8_owner_octo", steps: [{ id: "a", title: "a" }] })

  test("a recorded route is read back and survives an upsert that omits it", () => {
    RuntimeSessionMap.setRoute("ses_m8_owner", { provider: "deepseek", model: "chat" })

    expect(RuntimeSessionMap.get("ses_m8_owner")).toMatchObject({ provider: "deepseek", model: "chat" })
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m8_owner",
      octoSessionID: "ses_m8_owner_octo",
      directory: workspace,
      title: "renamed",
      migrated: false,
    })
    expect(RuntimeSessionMap.get("ses_m8_owner")).toMatchObject({ provider: "deepseek", model: "chat", title: "renamed" })
  })

  test("a session without a recorded route blocks the plan instead of guessing a model", async () => {
    const plan = planWith()

    await continueRecoveredPlan(plan.planId)

    // D-M8-01: no default route, no silent execution on another model.
    expect(TaskPlan.status(plan.planId).blocked).toMatchObject({ reason: "route-unknown" })
    expect(Dispatch.due()).toEqual([])
  })

  test("a recorded route is used to rebuild the runtime", async () => {
    const plan = planWith()
    RuntimeSessionMap.setRoute("ses_m8_owner", { provider: "deepseek", model: "chat" })

    await continueRecoveredPlan(plan.planId)

    // No runtime can be started in this environment: the decision stays durable
    // and retryable, and the plan is not blocked.
    expect(TaskPlan.status(plan.planId).blocked).toBeUndefined()
    expect(Dispatch.get(`auto-continue:${plan.planId}:0`)?.status).toBe("failed")
  })

  test("working on the plan again clears the block", async () => {
    const plan = planWith()
    await continueRecoveredPlan(plan.planId)
    expect(TaskPlan.status(plan.planId).blocked).toBeDefined()

    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)

    expect(TaskPlan.status(plan.planId).blocked).toBeUndefined()
  })
})
