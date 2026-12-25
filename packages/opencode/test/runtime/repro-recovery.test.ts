import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createServer, type Server as HttpServer } from "node:http"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { WithInstance } from "../../src/project/with-instance"
import { Server } from "../../src/server/server"
import {
  TaskPlan,
  beginAutoContinue,
  clearAutoContinue,
  commitAutoContinue,
  recoverInterruptedPlans,
} from "../../src/runtime/task-plan"
import { TaskRegistry } from "../../src/runtime/task-registry"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { startTaskBridge, type TaskBridge } from "../../src/runtime/task-bridge"
import { abortRuntimeSession } from "../../src/runtime/session-view"
import { resetDatabase } from "../fixture/db"

/**
 * Reproduction tests for the defect table in
 * `docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md` §2
 * (B02 / B04 / B08 / B09 / B10).
 *
 * Every reproduction asserts the behaviour a **fixed** implementation must
 * have, so it fails on the current code and is wrapped in `test.failing`.
 * The suite therefore stays green today and turns red the moment a defect is
 * fixed, which is the signal to flip `test.failing` back to `test`.
 *
 * A defect that could not be reproduced is written as a plain `test` that
 * asserts the behaviour that is already correct.
 *
 * No mocks: the real task registry (SQLite), the real task bridge, the real
 * Hono instance routes and — for B04/B10 — a real DSH child process are used.
 * Time-dependent behaviour (claim leases) is exercised by rewriting the stored
 * timestamps instead of sleeping.
 */

/** A process id that is guaranteed to be gone (reaped by `spawnSync`). */
let deadPid = 0

/** Rewrite fields of one step's stored payload (timestamps, owner pid, …). */
function patchStep(planId: string, stepId: string, patch: Record<string, unknown>) {
  const task = TaskRegistry.get(`${planId}:${stepId}`)
  if (!task) throw new Error(`unknown step task ${planId}:${stepId}`)
  TaskRegistry.update(task.id, { payload: { ...(task.payload as object), ...patch } as never })
}

const stepOf = (planId: string, stepId: string) => TaskPlan.status(planId).steps.find((step) => step.stepId === stepId)!

beforeAll(async () => {
  await resetDatabase()
  deadPid = Bun.spawnSync([process.execPath, "-e", "process.exit(0)"]).pid
  // The dead-owner fixture every recovery test depends on: if this pid were
  // reusable the reproduction tests below would silently "pass" as expected
  // failures, so the fixture is verified once, outside any `test.failing`.
  expect(() => process.kill(deadPid, 0)).toThrow()

  // Fixture self-check, also outside `test.failing`: a step whose lease ran out
  // must really be resumed by the recovery pass, and a plan that was never
  // auto-continued must really accept a marker. Both are preconditions of the
  // reproductions below; a broken fixture fails the suite loudly instead of
  // being swallowed by `test.failing`. M8-06: the dead pid alone recovers
  // nothing any more — a pid may have been reused — so the lease is expired.
  const plan = TaskPlan.create({ title: "fixture self-check", steps: [{ id: "a", title: "a" }] })
  expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
  patchStep(plan.planId, "a", { ownerPid: deadPid, leaseExpiresAt: Date.now() - 1_000 })
  expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([plan.planId])
  expect(beginAutoContinue(plan.planId)).toBe("opened")
})

// ---------------------------------------------------------------------------
// B02 — pause / continue must not settle a plan whose stop was not confirmed
// ---------------------------------------------------------------------------

describe("B02 pause/continue with an unconfirmed abort", () => {
  let workspace = ""
  const previousEnv = { ...process.env }
  const octoSessionID = "ses_repro_b02"
  let planId = ""

  beforeAll(async () => {
    workspace = await realpath(await mkdtemp(path.join(os.tmpdir(), "octo-repro-b02-")))
    // The abort of this session genuinely fails: the runtime is enabled but no
    // DSH binary/home is configured, so `abortRuntimeSession` rejects. This is
    // the real "stop not confirmed" path, not a stub.
    process.env.OPENCODE_RUNTIME = "dsh"
    delete process.env.OPENCODE_RUNTIME_DSH_BIN
    delete process.env.OPENCODE_RUNTIME_DSH_HOME
  })

  afterAll(() => {
    process.env = previousEnv
  })

  beforeEach(async () => {
    await resetDatabase()
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_repro_b02_dsh",
      octoSessionID,
      directory: workspace,
      migrated: false,
    })
    planId = TaskPlan.create({ title: "b02", sessionID: octoSessionID, steps: [{ id: "a", title: "a" }] }).planId
    expect(TaskPlan.claim(planId, "a").ok).toBe(true)
    // Precondition, asserted outside `test.failing` so a broken fixture is not
    // mistaken for the defect: the abort of this session really does fail.
    await expect(abortRuntimeSession(octoSessionID)).rejects.toThrow()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  // B02 复现：缺陷修复后把 test.failing 改为 test
  test("pause leaves the unconfirmed attempt unclaimable instead of requeueing it", async () => {
    await WithInstance.provide({
      directory: workspace,
      fn: async () => {
        const response = await Server.Legacy().app.request(`/agent-tasks/${planId}/pause`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencode-directory": workspace },
          body: "{}",
        })
        // The route answered (any status): what matters is the durable state.
        expect(response.status).toBeGreaterThanOrEqual(200)
      },
    })

    const step = stepOf(planId, "a")
    // The stop was never confirmed, so the attempt must not be settled and must
    // not be re-claimable by anybody (aborting is an ACK, not a real exit).
    expect(step.status).not.toBe("queued")
    expect(TaskPlan.claim(planId, "a").ok).toBe(false)
  })

  // B02 复现：缺陷修复后把 test.failing 改为 test
  test("continue leaves the unconfirmed attempt unclaimable instead of requeueing it", async () => {
    await WithInstance.provide({
      directory: workspace,
      fn: async () => {
        const response = await Server.Legacy().app.request(`/agent-tasks/${planId}/continue`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencode-directory": workspace },
          body: "{}",
        })
        expect(response.status).toBeGreaterThanOrEqual(200)
      },
    })

    const step = stepOf(planId, "a")
    expect(step.status).not.toBe("queued")
    expect(TaskPlan.claim(planId, "a").ok).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// B04 — recovery must follow the real executor's lease, attempt by attempt
// ---------------------------------------------------------------------------

describe("B04 per-attempt lease recovery", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  // B04 复现：缺陷修复后把 test.failing 改为 test
  test("only the attempt whose executor is gone is requeued, the live sibling keeps running", () => {
    const plan = TaskPlan.create({
      title: "b04 per attempt",
      steps: [
        { id: "dead", title: "dead" },
        { id: "live", title: "live" },
      ],
    })
    expect(TaskPlan.claim(plan.planId, "dead").ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "live").ok).toBe(true)
    // The attempt of `dead` is lost (its lease ran out); `live` is still being
    // executed. M8-06: a dead pid alone proves nothing, the lease decides.
    patchStep(plan.planId, "dead", { ownerPid: deadPid, leaseExpiresAt: Date.now() - 1_000 })

    recoverInterruptedPlans()

    expect(stepOf(plan.planId, "dead").status).toBe("queued")
    // Requeueing the whole plan would hand a step another runtime is executing
    // right now to a second runner.
    expect(stepOf(plan.planId, "live").status).toBe("running")
  })

  // B04 复现：缺陷修复后把 test.failing 改为 test
  test("an attempt that keeps checkpointing is not reclaimed when its claim timestamp ages out", () => {
    const plan = TaskPlan.create({ title: "b04 lease", steps: [{ id: "a", title: "a" }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)
    // The claim was taken longer ago than the fixed lease window, but the
    // executor is alive and still reporting progress.
    patchStep(plan.planId, "a", { claimedAt: Date.now() - 7 * 60 * 60 * 1000 })
    // A checkpoint is the executor's heartbeat (and carries its fence, B09).
    TaskPlan.checkpoint(plan.planId, "a", { progress: 1 }, claim.ok ? claim.fence : -1)

    expect(recoverInterruptedPlans().resumed).toEqual([])
    expect(stepOf(plan.planId, "a").status).toBe("running")
  })
})

// ---------------------------------------------------------------------------
// B08 — auto-continue must be idempotent per recovery generation
// ---------------------------------------------------------------------------

describe("B08 auto-continue generations", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  // B08 复现：缺陷修复后把 test.failing 改为 test
  test("a plan interrupted again in a later generation can be auto-continued again", () => {
    const plan = TaskPlan.create({ title: "b08", steps: [{ id: "a", title: "a" }] })
    expect(beginAutoContinue(plan.planId)).toBe("opened")
    commitAutoContinue(plan.planId, TaskPlan.status(plan.planId).recoveryEpoch)

    // A later generation: the plan is interrupted again after the first
    // auto-continue was already submitted.
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    patchStep(plan.planId, "a", { ownerPid: deadPid, leaseExpiresAt: Date.now() - 1_000 })
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([plan.planId])

    // A new recovery epoch must be allowed to ask the session to continue; a
    // `submitted` marker from the previous generation must not suppress it
    // forever.
    expect(beginAutoContinue(plan.planId)).toBe("opened")
  })

  test("the same generation is still deduplicated", () => {
    const plan = TaskPlan.create({ title: "b08 dedupe", steps: [{ id: "a", title: "a" }] })
    expect(beginAutoContinue(plan.planId)).toBe("opened")
    // A concurrent restart must not submit the same plan twice.
    expect(beginAutoContinue(plan.planId)).toBe("in-flight")
    commitAutoContinue(plan.planId, TaskPlan.status(plan.planId).recoveryEpoch)
    // Nothing new was interrupted, so the settled generation stays settled.
    expect(beginAutoContinue(plan.planId)).toBe("submitted")
  })

  test("a pending marker without a receipt is retried once it goes stale", () => {
    const plan = TaskPlan.create({ title: "b08 stale", steps: [{ id: "a", title: "a" }] })
    expect(beginAutoContinue(plan.planId)).toBe("opened")
    // The submit never produced a receipt; the marker must not block the next
    // restart forever.
    const task = TaskRegistry.get(plan.planId)!
    TaskRegistry.update(plan.planId, {
      payload: { ...(task.payload as object), autoContinueAt: Date.now() - 10 * 60_000 } as never,
    })
    expect(beginAutoContinue(plan.planId)).toBe("opened")
    // A cleared marker (failed submit) is retryable immediately.
    commitAutoContinue(plan.planId, TaskPlan.status(plan.planId).recoveryEpoch)
    clearAutoContinue(plan.planId)
    expect(beginAutoContinue(plan.planId)).toBe("opened")
  })
})

// ---------------------------------------------------------------------------
// B09 — mutations must be fenced and scoped to one plan + attempt
// ---------------------------------------------------------------------------

describe("B09 fenced and scoped plan mutations", () => {
  let bridge: TaskBridge

  beforeAll(async () => {
    bridge = await startTaskBridge({ token: "repro-b09" })
  })

  afterAll(async () => {
    await bridge.close()
  })

  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  // B09 复现：缺陷修复后把 test.failing 改为 test
  test("a checkpoint from a superseded attempt does not land in the current attempt", async () => {
    // The plan has a real owning session, so the bridge authorizes the caller
    // and the fence — not the authorization check — decides the outcome.
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_repro_b09_owner",
      octoSessionID: "ses_repro_b09_owner_octo",
      directory: process.cwd(),
      migrated: false,
    })
    const plan = TaskPlan.create({
      title: "b09 checkpoint",
      sessionID: "ses_repro_b09_owner_octo",
      steps: [{ id: "a", title: "a" }],
    })
    const first = TaskPlan.claim(plan.planId, "a")
    expect(first.ok).toBe(true)
    // The first attempt is cut short and a new runner claims the step.
    TaskPlan.resume(plan.planId)
    const second = TaskPlan.claim(plan.planId, "a")
    expect(second.ok).toBe(true)
    expect(second.ok && first.ok ? second.fence : -1).toBeGreaterThan(first.ok ? first.fence : 0)

    // The superseded runner still reports progress, carrying its own fence.
    const response = await fetch(`${bridge.url}/runtime/task/plan/checkpoint?planId=${plan.planId}`, {
      method: "POST",
      headers: { authorization: "Bearer repro-b09", "content-type": "application/json" },
      body: JSON.stringify({
        planId: plan.planId,
        stepId: "a",
        data: { from: "superseded" },
        fence: first.ok ? first.fence : 0,
        sessionId: "ses_repro_b09_owner",
      }),
    })
    expect(response.status).toBeGreaterThanOrEqual(200)

    const checkpoints = stepOf(plan.planId, "a").checkpoints
    expect(JSON.stringify(checkpoints)).not.toContain("superseded")
  })

  // B09 复现：缺陷修复后把 test.failing 改为 test
  test("interrupting one plan keeps the other plan's live claim in the same session", () => {
    const sessionID = "ses_repro_b09_interrupt"
    const paused = TaskPlan.create({ title: "paused plan", sessionID, steps: [{ id: "a", title: "a" }] })
    const other = TaskPlan.create({ title: "other plan", sessionID, steps: [{ id: "b", title: "b" }] })
    expect(TaskPlan.claim(paused.planId, "a").ok).toBe(true)
    expect(TaskPlan.claim(other.planId, "b").ok).toBe(true)

    TaskPlan.pause(paused.planId)
    TaskPlan.interrupt(paused.planId)

    // The untouched plan is still executing: its claim (used to bind tool
    // evidence to the running step) must survive the other plan's pause.
    expect(TaskPlan.activeClaim(sessionID)).toMatchObject({ planId: other.planId, stepId: "b" })
    expect(stepOf(other.planId, "b").status).toBe("running")
  })

  // B09 复现：缺陷修复后把 test.failing 改为 test
  test("cancelling one plan keeps the other plan's live claim in the same session", () => {
    const sessionID = "ses_repro_b09_cancel"
    const cancelled = TaskPlan.create({ title: "cancelled plan", sessionID, steps: [{ id: "a", title: "a" }] })
    const other = TaskPlan.create({ title: "other plan", sessionID, steps: [{ id: "b", title: "b" }] })
    expect(TaskPlan.claim(cancelled.planId, "a").ok).toBe(true)
    expect(TaskPlan.claim(other.planId, "b").ok).toBe(true)

    TaskPlan.cancel(cancelled.planId)

    expect(TaskPlan.activeClaim(sessionID)).toMatchObject({ planId: other.planId, stepId: "b" })
    expect(stepOf(other.planId, "b").status).toBe("running")
  })
})

// ---------------------------------------------------------------------------
// B04 (executor identity) and B10 — real DSH child process
// ---------------------------------------------------------------------------

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeDsh = DSH_BIN ? describe : describe.skip

describeDsh("B04/B10 with a real DSH child process", () => {
  let stub: HttpServer
  let root = ""
  let workspaceA = ""
  let workspaceB = ""
  const previousEnv = { ...process.env }
  const previousCwd = process.cwd()

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      void chunks
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    root = await mkdtemp(path.join(os.tmpdir(), "octo-repro-dsh-"))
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

    workspaceA = path.join(root, "ws-a")
    workspaceB = path.join(root, "ws-b")
    for (const workspace of [workspaceA, workspaceB]) {
      await mkdir(workspace, { recursive: true })
      await writeFile(
        path.join(workspace, "opencode.json"),
        JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          provider: {
            "repro-dsh": {
              npm: "@ai-sdk/openai-compatible",
              name: "Repro DSH",
              options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "repro-key" },
              models: { "repro-model": { name: "Repro Model" } },
            },
          },
        }),
      )
    }

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "repro-dsh"
    process.env.OPENCODE_RUNTIME_MODEL = "repro-model"
    // One live runtime at most, so LRU pressure is deterministic.
    process.env.OPENCODE_RUNTIME_MAX_WORKSPACES = "1"
    process.env.OCTO_TASK_AUTO_CONTINUE = "0"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  }, 120_000)

  beforeEach(async () => {
    await resetDatabase()
  })

  // B04 复现：缺陷修复后把 test.failing 改为 test
  test("a step whose DSH executor was killed is recovered while the host process lives", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspaceA)
    expect(runtime.pid).toBeNumber()

    // The plan belongs to a session of this workspace's runtime, so the real
    // executor of the attempt is the DSH child, not the host process.
    const dshSessionID = `ses_repro_b04_${Date.now().toString(36)}`
    const octoSessionID = `${dshSessionID}_octo`
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspaceA, migrated: false })
    const plan = TaskPlan.create({ title: "b04 executor", sessionID: octoSessionID, steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)

    // Only the DSH child dies; the host process that recorded the claim lives.
    process.kill(runtime.pid!, "SIGKILL")
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    await stopRuntime(workspaceA)

    // Nobody executes the attempt any more, so it must be recoverable. The
    // runtime-exit trigger may already have recovered it, so the assertion is
    // on the durable state rather than on this call doing the work.
    recoverInterruptedPlans()
    expect(stepOf(plan.planId, "a").status).toBe("queued")
  }, 300_000)

  // B10 复现：缺陷修复后把 test.failing 改为 test
  test("an idle event without a matching turn does not release another session's busy marker", async () => {
    const { getRuntime, markRuntimeBusy, runtimesForDirectory } = await import("../../src/runtime/service")
    const runtimeA = await getRuntime(workspaceA, undefined, { explicit: true })
    expect(runtimeA.pid).toBeNumber()

    // Session A has a turn in flight (the product's async submit path).
    markRuntimeBusy(runtimeA, "ses_repro_b10_a")

    // Another session of the same runtime runs a turn that never got a busy
    // marker (a direct runtime submit), so its idle event has no matching turn.
    const other = `ses_repro_b10_other_${Date.now().toString(36)}`
    await runtimeA.submit(other, [{ type: "text", text: "unmatched idle probe" }])
    await runtimeA.wait(other)
    await new Promise((resolve) => setTimeout(resolve, 1_000))

    // LRU pressure: starting the second workspace must not reclaim a runtime
    // that still has an in-flight turn.
    await getRuntime(workspaceB, undefined, { explicit: true })
    expect(runtimesForDirectory(workspaceA)).toContain(runtimeA)
  }, 300_000)

  test("a busy runtime survives the same LRU pressure (control for the idle bookkeeping)", async () => {
    const { getRuntime, markRuntimeBusy, markRuntimeIdle, runtimesForDirectory, stopRuntime } = await import(
      "../../src/runtime/service"
    )
    await stopRuntime()
    const runtimeA = await getRuntime(workspaceA, undefined, { explicit: true })
    expect(runtimeA.pid).toBeNumber()

    // One turn starts and ends, another one is still in flight.
    markRuntimeBusy(runtimeA, "ses_repro_b10_control_done")
    markRuntimeIdle(runtimeA, "ses_repro_b10_control_done")
    markRuntimeBusy(runtimeA, "ses_repro_b10_control_live")

    // The cap is one live runtime: only an idle runtime may be reclaimed.
    await getRuntime(workspaceB, undefined, { explicit: true })
    expect(runtimesForDirectory(workspaceA)).toContain(runtimeA)
  }, 300_000)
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
