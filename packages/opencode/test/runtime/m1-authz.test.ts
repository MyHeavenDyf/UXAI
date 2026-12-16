import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M1 acceptance tests for the authorization model introduced in D-114:
 *
 * - a product confirmation of an interrupted side-effect step is a one-time,
 *   expiring authorization that the next claim consumes;
 * - a session the owner delegated to may work on the plan's steps, but may not
 *   resume or cancel it, and may not touch another owner's plan.
 *
 * No mocks: the real plan store, the real session map and the real task bridge.
 */

const TOKEN = "m1-authz-token"
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }

let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let authorizePlanAccess: typeof import("../../src/runtime/task-plan").authorizePlanAccess
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let bridge: { url: string; close: () => Promise<void> }
let workspace: string

const call = async (method: "GET" | "POST", route: string, body?: unknown) => {
  const response = await fetch(bridge.url + route, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  return { status: response.status, ok: response.ok, body: text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : null }
}

const stepOf = (planId: string, stepId: string) =>
  TaskPlan.status(planId).steps.find((step) => step.stepId === stepId)!

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-m1-authz-"))
  const isolated = path.join(root, "isolated")
  for (const dir of ["data", "config", "state", "cache", "home"]) {
    await mkdir(path.join(isolated, dir), { recursive: true })
  }
  process.env.XDG_DATA_HOME = path.join(isolated, "data")
  process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
  process.env.XDG_STATE_HOME = path.join(isolated, "state")
  process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
  process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
  process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))

  const [plan, map, taskBridge] = await Promise.all([
    import("../../src/runtime/task-plan"),
    import("../../src/runtime/session-map"),
    import("../../src/runtime/task-bridge"),
  ])
  TaskPlan = plan.TaskPlan
  authorizePlanAccess = plan.authorizePlanAccess
  RuntimeSessionMap = map.RuntimeSessionMap
  bridge = await taskBridge.startTaskBridge({ token: TOKEN })

  RuntimeSessionMap.upsert({
    dshSessionID: "ses_m1_owner",
    octoSessionID: "ses_m1_owner_octo",
    directory: workspace,
    migrated: false,
  })
  RuntimeSessionMap.upsert({
    dshSessionID: "ses_m1_child",
    octoSessionID: "ses_m1_child_octo",
    directory: workspace,
    migrated: false,
    parentDSHSessionID: "ses_m1_owner",
  })
  RuntimeSessionMap.upsert({
    dshSessionID: "ses_m1_stranger",
    octoSessionID: "ses_m1_stranger_octo",
    directory: workspace,
    migrated: false,
  })
})

afterAll(async () => {
  await bridge.close()
})

describe("M1 one-time confirmation of an interrupted side-effect step", () => {
  beforeAll(async () => {
    await resetDatabase()
  })

  test("a confirmation authorizes exactly one attempt", () => {
    const plan = TaskPlan.create({
      title: "m1 force",
      sessionID: "ses_m1_owner_octo",
      steps: [{ id: "deploy", title: "deploy", sideEffect: true }],
    })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
    // The attempt dies mid side effect: the step is requeued and gated.
    TaskPlan.resume(plan.planId)
    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: true })

    // Without a confirmation nothing runs.
    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "resume-blocked" })

    TaskPlan.forceStep(plan.planId, "deploy")
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)

    // The confirmation was consumed: an interrupted retry needs a new one.
    TaskPlan.resume(plan.planId)
    expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: true })
    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "resume-blocked" })
    TaskPlan.cancel(plan.planId)
  })

  test("an expired confirmation authorizes nothing", () => {
    const plan = TaskPlan.create({
      title: "m1 force expiry",
      sessionID: "ses_m1_owner_octo",
      steps: [{ id: "deploy", title: "deploy", sideEffect: true }],
    })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
    TaskPlan.resume(plan.planId)
    // A confirmation that is already stale must not release the step.
    TaskPlan.forceStep(plan.planId, "deploy", { ttlMs: -1_000 })
    expect(TaskPlan.claim(plan.planId, "deploy")).toMatchObject({ ok: false, reason: "confirmation-expired" })
    TaskPlan.cancel(plan.planId)
  })
})

describe("M1 delegated sessions", () => {
  beforeAll(async () => {
    await resetDatabase()
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m1_owner",
      octoSessionID: "ses_m1_owner_octo",
      directory: workspace,
      migrated: false,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m1_child",
      octoSessionID: "ses_m1_child_octo",
      directory: workspace,
      migrated: false,
      parentDSHSessionID: "ses_m1_owner",
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m1_stranger",
      octoSessionID: "ses_m1_stranger_octo",
      directory: workspace,
      migrated: false,
    })
  })

  test("a delegated child may claim and report its step, but never resume or cancel", async () => {
    const plan = TaskPlan.create({
      title: "m1 delegation",
      sessionID: "ses_m1_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })

    const claim = await call("POST", "/runtime/task/plan/claim", {
      planId: plan.planId,
      stepId: "build",
      sessionId: "ses_m1_child",
    })
    expect(claim.ok).toBe(true)

    const checkpoint = await call("POST", "/runtime/task/plan/checkpoint", {
      planId: plan.planId,
      stepId: "build",
      data: { progress: 1 },
      // B09: progress belongs to the attempt that wrote it.
      fence: (claim.body as { fence?: number } | null)?.fence,
      sessionId: "ses_m1_child",
    })
    expect(checkpoint.ok).toBe(true)
    expect(stepOf(plan.planId, "build").checkpoints).toHaveLength(1)

    const resume = await call("POST", "/runtime/task/plan/resume", { planId: plan.planId, sessionId: "ses_m1_child" })
    expect(resume.ok).toBe(false)
    const cancel = await call("POST", "/runtime/task/plan/cancel", { planId: plan.planId, sessionId: "ses_m1_child" })
    expect(cancel.ok).toBe(false)
    // The plan is untouched by the refused operations.
    expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("running")
    TaskPlan.cancel(plan.planId)
  })

  test("a session that was not delegated may not touch the plan", async () => {
    const plan = TaskPlan.create({
      title: "m1 stranger",
      sessionID: "ses_m1_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    for (const [method, route, body] of [
      ["POST", "/runtime/task/plan/claim", { planId: plan.planId, stepId: "build", sessionId: "ses_m1_stranger" }],
      ["GET", `/runtime/task/plan/status?planId=${plan.planId}&sessionId=ses_m1_stranger`, undefined],
      ["GET", `/runtime/task/plan/ready?planId=${plan.planId}&sessionId=ses_m1_stranger`, undefined],
      ["POST", "/runtime/task/plan/resume", { planId: plan.planId, sessionId: "ses_m1_stranger" }],
    ] as const) {
      const response = await call(method, route, body)
      expect(response.ok).toBe(false)
    }
    expect(stepOf(plan.planId, "build").status).toBe("queued")
    TaskPlan.cancel(plan.planId)
  })

  test("a caller without any session identity is refused", () => {
    const plan = TaskPlan.create({
      title: "m1 anonymous",
      sessionID: "ses_m1_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    expect(authorizePlanAccess(plan.planId, {}).ok).toBe(false)
    expect(authorizePlanAccess(plan.planId, { dshSessionID: "ses_m1_unknown" }).ok).toBe(false)
    TaskPlan.cancel(plan.planId)
  })
})

// ---------------------------------------------------------------------------
// Test isolation: these suites repoint the process environment (XDG dirs,
// OPENCODE_DB, runtime flags). Bun runs every file in one process, so the
// original environment is restored afterwards — otherwise later files in a
// full-suite run inherit a temp data directory and fail.
// ---------------------------------------------------------------------------
const ORIGINAL_ENV = { ...process.env }
afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})
