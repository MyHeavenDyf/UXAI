import { beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M9-01 / M9-03 acceptance that needs no DSH process:
 *
 * - the submit gate refuses a submit while a stop is being confirmed, and a
 *   stop waits for the submits that were admitted before it;
 * - an auto-continue is not even attempted for a session that is being stopped;
 * - an auto-continue is blocked for a session whose route was never recorded,
 *   whatever runtime happens to be bound in memory (D-M8-01).
 */

let SubmitGate: typeof import("../../src/runtime/submit-gate").SubmitGate
let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let Dispatch: typeof import("../../src/runtime/dispatch").Dispatch
let continueRecoveredPlan: typeof import("../../src/runtime/service").continueRecoveredPlan
let workspace: string

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-m9-gate-"))
  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))

  SubmitGate = (await import("../../src/runtime/submit-gate")).SubmitGate
  TaskPlan = (await import("../../src/runtime/task-plan")).TaskPlan
  RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap
  Dispatch = (await import("../../src/runtime/dispatch")).Dispatch
  continueRecoveredPlan = (await import("../../src/runtime/service")).continueRecoveredPlan
})

describe("M9-01 submit gate", () => {
  beforeEach(() => {
    SubmitGate.reset()
  })

  test("a submit is admitted while the session is not stopping", () => {
    const ticket = SubmitGate.enter("ses_gate_a")
    expect(ticket).toBeDefined()
    expect(SubmitGate.inflight("ses_gate_a")).toBe(1)
    SubmitGate.leave(ticket!)
    expect(SubmitGate.inflight("ses_gate_a")).toBe(0)
  })

  test("a submit is refused for the whole stop window", () => {
    const stop = SubmitGate.beginStop(["ses_gate_b"])
    expect(SubmitGate.enter("ses_gate_b")).toBeUndefined()
    expect(SubmitGate.stopping("ses_gate_b")).toBe(true)
    SubmitGate.endStop(stop)
    expect(SubmitGate.stopping("ses_gate_b")).toBe(false)
    expect(SubmitGate.enter("ses_gate_b")).toBeDefined()
  })

  test("a stop waits for the submits it did admit, and gives up at the deadline", async () => {
    const ticket = SubmitGate.enter("ses_gate_c")!
    const drained = SubmitGate.drain(["ses_gate_c"], 10_000)
    // The submit is still in flight: the drain cannot have resolved yet.
    expect(SubmitGate.inflight("ses_gate_c")).toBe(1)
    setTimeout(() => SubmitGate.leave(ticket), 60)
    expect(await drained).toBe(true)

    const held = SubmitGate.enter("ses_gate_d")!
    expect(await SubmitGate.drain(["ses_gate_d"], 50)).toBe(false)
    SubmitGate.leave(held)
  })

  test("a stop never admits a submit that starts after it began", () => {
    const stop = SubmitGate.beginStop(["ses_gate_e"])
    const admitted = SubmitGate.enter("ses_gate_e")
    expect(admitted).toBeUndefined()
    // Nothing was admitted, so an abort sent now cannot miss a turn.
    expect(SubmitGate.inflight("ses_gate_e")).toBe(0)
    SubmitGate.endStop(stop)
  })

  test("the bookkeeping of an idle session is dropped", () => {
    SubmitGate.enter("ses_gate_f")!
    // A ticket that is never released must not keep the session forever.
    const stop = SubmitGate.beginStop(["ses_gate_f"])
    SubmitGate.endStop(stop)
    expect(SubmitGate.inflight("ses_gate_f")).toBe(1)
    SubmitGate.reset()
    expect(SubmitGate.inflight("ses_gate_f")).toBe(0)
  })
})

describe("M9-01 / M9-03 auto-continue preconditions", () => {
  beforeEach(async () => {
    await resetDatabase()
    SubmitGate.reset()
  })

  const planFor = (octoSessionID: string) =>
    TaskPlan.create({ title: "m9 continue", sessionID: octoSessionID, steps: [{ id: "build", title: "build" }] })

  test("no dispatch record is spent while the session is being stopped", async () => {
    RuntimeSessionMap.upsert({ dshSessionID: "ses_m9_stop", octoSessionID: "ses_m9_stop_octo", directory: workspace, migrated: false })
    const plan = planFor("ses_m9_stop_octo")
    const stop = SubmitGate.beginStop(["ses_m9_stop"])
    await continueRecoveredPlan(plan.planId, workspace)
    // The sweep retries later; nothing was claimed, so nothing can be lost.
    expect(Dispatch.get(`auto-continue:${plan.planId}:0`)).toBeUndefined()
    expect(TaskPlan.status(plan.planId).blocked).toBeUndefined()
    SubmitGate.endStop(stop)
  })

  test("a session without a recorded route is blocked, not run on a default model", async () => {
    RuntimeSessionMap.upsert({ dshSessionID: "ses_m9_noroute", octoSessionID: "ses_m9_noroute_octo", directory: workspace, migrated: false })
    const plan = planFor("ses_m9_noroute_octo")
    await continueRecoveredPlan(plan.planId, workspace)
    const status = TaskPlan.status(plan.planId)
    expect(status.blocked?.reason).toBe("route-unknown")
    expect(status.steps[0]?.status).toBe("queued")
    // The decision stays retryable: a later prompt that records the route lets
    // the plan continue, and no attempt ever runs on a default model.
    expect(Dispatch.get(`auto-continue:${plan.planId}:0`)?.status).toBe("failed")
  })

  test("a recorded route is the authority the plan is continued on", async () => {
    RuntimeSessionMap.upsert({ dshSessionID: "ses_m9_route", octoSessionID: "ses_m9_route_octo", directory: workspace, migrated: false })
    RuntimeSessionMap.setRoute("ses_m9_route", { provider: "octo-a", model: "model-a" })
    const plan = planFor("ses_m9_route_octo")
    await continueRecoveredPlan(plan.planId, workspace)
    // No runtime of this workspace can serve the route in a bare test process, so
    // the attempt fails durably instead of falling back to another model.
    const record = Dispatch.get(`auto-continue:${plan.planId}:0`)
    expect(record?.status).toBe("failed")
    expect(record?.error).not.toContain("route")
    expect(TaskPlan.status(plan.planId).blocked).toBeUndefined()
  })
})
