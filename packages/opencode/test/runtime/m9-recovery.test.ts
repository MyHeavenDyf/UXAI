import { beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M9-06 / M9-07 / M9-08 acceptance that needs no DSH process:
 *
 * - a reconciliation pass that never reached the idempotent submit is given back;
 * - every requeue (interrupt, resume, repair) opens a new recovery generation, so
 *   the generation that already auto-continued cannot suppress the next one;
 * - a cancelled plan is final: it cannot be resumed, keeps no pause flag and
 *   reports `cancelled`.
 */

let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let beginAutoContinue: typeof import("../../src/runtime/task-plan").beginAutoContinue
let commitAutoContinue: typeof import("../../src/runtime/task-plan").commitAutoContinue
let planRecoveryEpoch: typeof import("../../src/runtime/task-plan").planRecoveryEpoch
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let Dispatch: typeof import("../../src/runtime/dispatch").Dispatch
let workspace: string

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-m9-recovery-"))
  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))

  const plan = await import("../../src/runtime/task-plan")
  TaskPlan = plan.TaskPlan
  beginAutoContinue = plan.beginAutoContinue
  commitAutoContinue = plan.commitAutoContinue
  planRecoveryEpoch = plan.planRecoveryEpoch
  RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap
  Dispatch = (await import("../../src/runtime/dispatch")).Dispatch
})

beforeEach(async () => {
  await resetDatabase()
  RuntimeSessionMap.upsert({ dshSessionID: "ses_m9_owner", octoSessionID: "ses_m9_owner_octo", directory: workspace, migrated: false })
})

const planWith = (steps: Array<{ id: string; title: string; maxAttempts?: number; sideEffect?: boolean }>) =>
  TaskPlan.create({ title: "m9 recovery", sessionID: "ses_m9_owner_octo", steps })

describe("M9-06 reconciliation passes", () => {
  test("a pass that never reached the idempotent submit is given back", () => {
    const first = Dispatch.begin({ planId: "plan_m9_refund", kind: "auto-continue", recoveryEpoch: 0 })
    expect(first.claimed).toBe(true)
    expect(Dispatch.dispatching(first.record.actionId, first.owner)).toBe(true)
    expect(Dispatch.unknown(first.record.actionId, "unproven", first.owner)).toBe(true)

    const second = Dispatch.begin({ planId: "plan_m9_refund", kind: "auto-continue", recoveryEpoch: 0 })
    expect(second.claimed).toBe(true)
    expect(second.reconciled).toBe(true)
    expect(second.record.reconciliations).toBe(1)

    // The attempt was refused before it could ask whether the turn was queued.
    expect(Dispatch.dispatching(second.record.actionId, second.owner)).toBe(true)
    expect(Dispatch.refundReconciliation(second.record.actionId, second.owner)).toBe(true)
    expect(Dispatch.get(second.record.actionId)).toMatchObject({ status: "unknown", reconciliations: 0 })

    // The next sweep may reconcile again.
    const third = Dispatch.begin({ planId: "plan_m9_refund", kind: "auto-continue", recoveryEpoch: 0 })
    expect(third.reconciled).toBe(true)
    expect(third.record.reconciliations).toBe(1)
  })

  test("a refund is fenced: another token cannot give the pass back", () => {
    const claim = Dispatch.begin({ planId: "plan_m9_refund_owner", kind: "auto-continue", recoveryEpoch: 0 })
    Dispatch.dispatching(claim.record.actionId, claim.owner)
    Dispatch.unknown(claim.record.actionId, "unproven", claim.owner)
    const second = Dispatch.begin({ planId: "plan_m9_refund_owner", kind: "auto-continue", recoveryEpoch: 0 })
    // A late callback of a superseded attempt must not touch the record.
    expect(Dispatch.refundReconciliation(second.record.actionId, "not-the-owner")).toBe(false)
    expect(Dispatch.get(second.record.actionId)).toMatchObject({ status: "pending", reconciliations: 1 })
    // An empty token is refused outright.
    expect(() => Dispatch.refundReconciliation(second.record.actionId, undefined as never)).toThrow(/owner/)
  })
})

describe("M9-07 requeued work opens a new generation", () => {
  test("an interrupt that requeues work drops the marker of the old generation", () => {
    const plan = planWith([{ id: "build", title: "build" }])
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
    expect(beginAutoContinue(plan.planId)).toBe("opened")
    commitAutoContinue(plan.planId, planRecoveryEpoch(plan.planId))
    expect(beginAutoContinue(plan.planId)).toBe("submitted")

    const epoch = planRecoveryEpoch(plan.planId)
    TaskPlan.interrupt(plan.planId)

    expect(planRecoveryEpoch(plan.planId)).toBe(epoch + 1)
    // The generation that already auto-continued no longer suppresses this one.
    expect(beginAutoContinue(plan.planId)).toBe("opened")
    expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("queued")
  })

  test("a resume that requeues work opens a new generation", () => {
    const plan = planWith([{ id: "build", title: "build" }])
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
    const epoch = planRecoveryEpoch(plan.planId)

    TaskPlan.resume(plan.planId, { stopConfirmed: true })

    expect(planRecoveryEpoch(plan.planId)).toBe(epoch + 1)
    expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("queued")
    expect(TaskPlan.status(plan.planId).phase).toBe("running")
  })

  test("a resume that requeues nothing keeps the generation", () => {
    const plan = planWith([{ id: "build", title: "build" }])
    const epoch = planRecoveryEpoch(plan.planId)

    TaskPlan.resume(plan.planId, { stopConfirmed: true })

    expect(planRecoveryEpoch(plan.planId)).toBe(epoch)
  })

  test("a step that goes back for repair opens a new generation", () => {
    const plan = planWith([{ id: "build", title: "build", maxAttempts: 3 }])
    const claimed = TaskPlan.claim(plan.planId, "build")
    expect(claimed.ok).toBe(true)
    const epoch = planRecoveryEpoch(plan.planId)

    TaskPlan.fail(plan.planId, "build", "boom", undefined, claimed.ok ? claimed.fence : -1)

    expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("queued")
    expect(planRecoveryEpoch(plan.planId)).toBe(epoch + 1)
  })

  test("a terminal failure opens no generation", () => {
    const plan = planWith([{ id: "build", title: "build" }])
    const claimed = TaskPlan.claim(plan.planId, "build")
    const epoch = planRecoveryEpoch(plan.planId)

    TaskPlan.fail(plan.planId, "build", "boom", undefined, claimed.ok ? claimed.fence : -1)

    expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("failed")
    expect(planRecoveryEpoch(plan.planId)).toBe(epoch)
  })
})

describe("M9-08 a cancelled plan is final", () => {
  test("a cancelled plan cannot be resumed and keeps no pause flag", () => {
    const plan = planWith([{ id: "build", title: "build" }])
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)

    const cancelled = TaskPlan.cancel(plan.planId)

    expect(cancelled.phase).toBe("cancelled")
    expect(cancelled.acceptance).toBe("cancelled")
    expect(cancelled.paused).toBeUndefined()
    expect(() => TaskPlan.resume(plan.planId, { stopConfirmed: true })).toThrow(/cancelled/)
    expect(TaskPlan.status(plan.planId).phase).toBe("cancelled")
  })

  test("a cancelling plan is still refused, and only for being cancelling", () => {
    const plan = planWith([{ id: "build", title: "build" }])
    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
    TaskPlan.beginCancel(plan.planId)

    expect(() => TaskPlan.resume(plan.planId, { stopConfirmed: true })).toThrow(/cancelling/)
  })
})
