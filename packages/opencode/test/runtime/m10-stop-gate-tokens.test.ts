import { beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M10-0-2 acceptance (AT-02): overlapping stops must not reopen the gate.
 *
 * Two stop operations can cover the same session (an operator stop and a
 * delete, a plan pause and a session abort). The first one to finish used to
 * clear the single `stopping` flag in its `finally`, so the second one was
 * still inside its confirm window while new submits were admitted again, and
 * `release` dropped the entry as soon as `inflight` hit zero, so the second
 * caller's `drain` could no longer see any state.
 *
 * Four timings are covered: A ends first, B ends first, A times out, B times
 * out. Until the last token is released both a plain submit and an
 * auto-continue must be refused.
 */

let SubmitGate: typeof import("../../src/runtime/submit-gate").SubmitGate
let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let Dispatch: typeof import("../../src/runtime/dispatch").Dispatch
let continueRecoveredPlan: typeof import("../../src/runtime/service").continueRecoveredPlan
let workspace: string

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-gate-"))
  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))

  SubmitGate = (await import("../../src/runtime/submit-gate")).SubmitGate
  TaskPlan = (await import("../../src/runtime/task-plan")).TaskPlan
  RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap
  Dispatch = (await import("../../src/runtime/dispatch")).Dispatch
  continueRecoveredPlan = (await import("../../src/runtime/service")).continueRecoveredPlan
})

describe("M10-0-2 overlapping stop tokens", () => {
  beforeEach(() => {
    SubmitGate.reset()
  })

  test("A ends first: the gate stays closed until the last token is released", () => {
    const a = SubmitGate.beginStop(["ses_m10_a"])
    const b = SubmitGate.beginStop(["ses_m10_a"])
    SubmitGate.endStop(a)
    // B is still inside its confirm window.
    expect(SubmitGate.stopping("ses_m10_a")).toBe(true)
    expect(SubmitGate.enter("ses_m10_a")).toBeUndefined()
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_a")).toBe(false)
    expect(SubmitGate.enter("ses_m10_a")).toBeDefined()
  })

  test("B ends first: the gate stays closed until the last token is released", () => {
    const a = SubmitGate.beginStop(["ses_m10_b"])
    const b = SubmitGate.beginStop(["ses_m10_b"])
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_b")).toBe(true)
    expect(SubmitGate.enter("ses_m10_b")).toBeUndefined()
    SubmitGate.endStop(a)
    expect(SubmitGate.stopping("ses_m10_b")).toBe(false)
    expect(SubmitGate.enter("ses_m10_b")).toBeDefined()
  })

  test("A times out: its own release must not reopen the gate", async () => {
    const ticket = SubmitGate.enter("ses_m10_c")!
    const a = SubmitGate.beginStop(["ses_m10_c"])
    const b = SubmitGate.beginStop(["ses_m10_c"])
    // A's drain gives up at its deadline and its `finally` releases its token.
    expect(await SubmitGate.drain(["ses_m10_c"], 50)).toBe(false)
    SubmitGate.endStop(a)
    expect(SubmitGate.stopping("ses_m10_c")).toBe(true)
    expect(SubmitGate.enter("ses_m10_c")).toBeUndefined()
    // B keeps waiting for the submit A could not drain.
    const draining = SubmitGate.drain(["ses_m10_c"], 5_000)
    SubmitGate.leave(ticket)
    expect(await draining).toBe(true)
    expect(SubmitGate.stopping("ses_m10_c")).toBe(true)
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_c")).toBe(false)
  })

  test("B times out: the gate stays closed while A is still confirming", async () => {
    const ticket = SubmitGate.enter("ses_m10_d")!
    const a = SubmitGate.beginStop(["ses_m10_d"])
    const b = SubmitGate.beginStop(["ses_m10_d"])
    expect(await SubmitGate.drain(["ses_m10_d"], 50)).toBe(false)
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_d")).toBe(true)
    expect(SubmitGate.enter("ses_m10_d")).toBeUndefined()
    SubmitGate.leave(ticket)
    expect(await SubmitGate.drain(["ses_m10_d"], 5_000)).toBe(true)
    SubmitGate.endStop(a)
    expect(SubmitGate.stopping("ses_m10_d")).toBe(false)
    expect(SubmitGate.enter("ses_m10_d")).toBeDefined()
  })

  test("a released submit never drops the entry of a session that is still being stopped", () => {
    const ticket = SubmitGate.enter("ses_m10_e")!
    const a = SubmitGate.beginStop(["ses_m10_e"])
    const b = SubmitGate.beginStop(["ses_m10_e"])
    SubmitGate.leave(ticket)
    // `inflight` is zero, but the second stop still needs the entry.
    expect(SubmitGate.inflight("ses_m10_e")).toBe(0)
    expect(SubmitGate.stopping("ses_m10_e")).toBe(true)
    SubmitGate.endStop(a)
    expect(SubmitGate.stopping("ses_m10_e")).toBe(true)
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_e")).toBe(false)
  })

  test("a drain does not settle while a stop began after it started", async () => {
    const ticket = SubmitGate.enter("ses_m10_f")!
    const a = SubmitGate.beginStop(["ses_m10_f"])
    const draining = SubmitGate.drain(["ses_m10_f"], 200)
    // A newer stop lands while this caller is draining: the picture it would
    // report is stale, so it must keep waiting instead of settling.
    const b = SubmitGate.beginStop(["ses_m10_f"])
    SubmitGate.leave(ticket)
    expect(await draining).toBe(false)
    SubmitGate.endStop(a)
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_f")).toBe(false)
  })

  test("endStop is idempotent and a foreign token releases nothing", () => {
    const a = SubmitGate.beginStop(["ses_m10_g"])
    const b = SubmitGate.beginStop(["ses_m10_g"])
    SubmitGate.endStop(a)
    SubmitGate.endStop(a)
    expect(SubmitGate.stopping("ses_m10_g")).toBe(true)
    SubmitGate.endStop(b)
    SubmitGate.endStop(b)
    expect(SubmitGate.stopping("ses_m10_g")).toBe(false)
    expect(SubmitGate.enter("ses_m10_g")).toBeDefined()
  })
})

describe("M10-0-2 auto-continue under overlapping stops", () => {
  beforeEach(async () => {
    await resetDatabase()
    SubmitGate.reset()
  })

  test("no dispatch record is spent while a second stop still holds the session", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10_stop",
      octoSessionID: "ses_m10_stop_octo",
      directory: workspace,
      migrated: false,
    })
    const plan = TaskPlan.create({
      title: "m10 continue",
      sessionID: "ses_m10_stop_octo",
      steps: [{ id: "build", title: "build" }],
    })
    const a = SubmitGate.beginStop(["ses_m10_stop"])
    const b = SubmitGate.beginStop(["ses_m10_stop"])
    SubmitGate.endStop(a)
    await continueRecoveredPlan(plan.planId, workspace)
    expect(Dispatch.get(`auto-continue:${plan.planId}:0`)).toBeUndefined()
    expect(TaskPlan.status(plan.planId).blocked).toBeUndefined()
    SubmitGate.endStop(b)
  })
})
