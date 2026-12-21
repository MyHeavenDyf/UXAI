import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import os from "node:os"
import path from "node:path"
import {
  TaskPlan,
  beginAutoContinue,
  commitAutoContinue,
  planBelongsToDirectory,
  planDshSessionID,
  recoverInterruptedPlans,
  stalledPlans,
} from "../../src/runtime/task-plan"
import { TaskRegistry } from "../../src/runtime/task-registry"
import { AgentTaskEvents, type AgentTaskEvent } from "../../src/runtime/agent-task-events"
import { Evidence } from "../../src/runtime/evidence"
import { attachRuntimeEventBridge } from "../../src/runtime/event-bridge"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"

describe("durable task plan", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("runs dependent steps in order and accepts the plan", async () => {
    const plan = TaskPlan.create({
      title: "release",
      steps: [
        { id: "build", title: "build" },
        { id: "test", title: "test", dependsOn: ["build"] },
        { id: "publish", title: "publish", dependsOn: ["test"], sideEffect: true },
      ],
    })
    expect(plan.acceptance).toBe("pending")
    expect(plan.steps.map((step) => step.stepId)).toEqual(["build", "test", "publish"])

    const order: string[] = []
    const status = await TaskPlan.run(plan.planId, async (step) => {
      order.push(step.stepId)
      return { result: { step: step.stepId }, verification: { passed: true, detail: "verified" } }
    })

    expect(order).toEqual(["build", "test", "publish"])
    expect(status.acceptance).toBe("accepted")
    expect(status.createdAt).toBeGreaterThan(0)
    expect(status.steps[0]?.verification?.at).toBeGreaterThan(0)
    expect(status.counts.succeeded).toBe(3)
    expect(status.steps.every((step) => step.verification?.passed === true)).toBe(true)
  })

  test("never runs a step twice and refuses a completed side-effect step", async () => {
    const plan = TaskPlan.create({ title: "once", steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })

    const first = TaskPlan.claim(plan.planId, "deploy")
    expect(first.ok).toBe(true)
    // A second claim while running must fail: single writer per step.
    expect(TaskPlan.claim(plan.planId, "deploy")).toEqual({ ok: false, reason: "already-running" })

    TaskPlan.complete(plan.planId, "deploy", {
      result: { url: "https://example" },
      verification: { passed: true, detail: "deployed" },
      fence: first.ok ? first.fence : -1,
    })
    expect(TaskPlan.claim(plan.planId, "deploy")).toEqual({ ok: false, reason: "already-finished" })

    let executions = 0
    const status = await TaskPlan.run(plan.planId, async () => {
      executions += 1
      return { verification: { passed: true, detail: "checked" } }
    })
    expect(executions).toBe(0)
    expect(status.acceptance).toBe("accepted")
  })

  test("keeps independent branches running when one step fails", async () => {
    const plan = TaskPlan.create({
      title: "partial",
      steps: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
        { id: "after-a", title: "after a", dependsOn: ["a"] },
      ],
    })

    const status = await TaskPlan.run(plan.planId, async (step) => {
      if (step.stepId === "a") throw new Error("boom")
      return { verification: { passed: true, detail: "checked " + step.stepId } }
    })

    expect(status.counts.succeeded).toBe(1)
    expect(status.counts.failed).toBe(1)
    // The dependent step is blocked, never executed.
    expect(status.steps.find((step) => step.stepId === "after-a")).toMatchObject({ status: "queued", blocked: true })
    expect(status.acceptance).toBe("partial")
  })

  test("repairs a failing step until its attempts run out", async () => {
    const plan = TaskPlan.create({ title: "repair", steps: [{ id: "flaky", title: "flaky", maxAttempts: 3 }] })

    const status = await TaskPlan.run(plan.planId, async () => {
      throw new Error("still broken")
    })

    const step = status.steps[0]!
    expect(step.attempts).toBe(3)
    expect(step.status).toBe("failed")
    expect(step.lastError).toBe("still broken")
    expect(status.acceptance).toBe("rejected")
  })

  test("a failed verification is a failure, not a success", async () => {
    const plan = TaskPlan.create({ title: "verify", steps: [{ id: "check", title: "check" }] })
    const claimed = TaskPlan.claim(plan.planId, "check")
    const status = TaskPlan.complete(plan.planId, "check", {
      result: { output: "looks wrong" },
      verification: { passed: false, detail: "output did not match" },
      fence: claimed.ok ? claimed.fence : -1,
    })
    expect(status.steps[0]).toMatchObject({ status: "failed", lastError: "verification failed: output did not match" })
    expect(status.acceptance).toBe("rejected")
  })

  test("a step that requires verification cannot complete without a verdict (P0-09)", () => {
    const plan = TaskPlan.create({ title: "verify-required", steps: [{ id: "build", title: "build", verify: true }] })
    const claimed = TaskPlan.claim(plan.planId, "build")
    const fence = claimed.ok ? claimed.fence : -1
    expect(() => TaskPlan.complete(plan.planId, "build", { result: { ok: true }, fence })).toThrow("requires a verification")

    const status = TaskPlan.complete(plan.planId, "build", {
      result: { ok: true },
      verification: { passed: true, detail: "build ok" },
      fence,
    })
    expect(status.acceptance).toBe("accepted")
    expect(status.steps[0]?.verificationRequired).toBe(true)
  })

  test("execution success without the required verdict is not accepted", () => {
    // A step that declares `verify` but is completed by a legacy runner without
    // a verdict must not turn the plan into `accepted`.
    const plan = TaskPlan.create({ title: "legacy", steps: [{ id: "a", title: "a", verify: true }] })
    TaskPlan.claim(plan.planId, "a")
    TaskRegistry.update(`${plan.planId}:a`, { status: "succeeded", result: { ok: true } })
    const status = TaskPlan.status(plan.planId)
    expect(status.acceptance).toBe("partial")
  })

  test("a stale attempt cannot complete a re-claimed step (P0-09 fencing)", () => {
    const plan = TaskPlan.create({ title: "fenced", steps: [{ id: "run", title: "run", sideEffect: true }] })

    const first = TaskPlan.claim(plan.planId, "run")
    expect(first.ok).toBe(true)
    const firstFence = first.ok ? first.fence : -1
    expect(firstFence).toBe(1)

    // Simulate a crash: the step is requeued and claimed again (force for the
    // side-effect step), which issues a new fence.
    TaskPlan.resume(plan.planId)
    const second = TaskPlan.claim(plan.planId, "run", { force: true })
    expect(second.ok).toBe(true)
    const secondFence = second.ok ? second.fence : -1
    expect(secondFence).toBe(2)

    // The old runner is fenced out.
    expect(() => TaskPlan.complete(plan.planId, "run", { fence: firstFence })).toThrow("stale step attempt")
    expect(() => TaskPlan.fail(plan.planId, "run", "late failure", undefined, firstFence)).toThrow("stale step attempt")

    // The current attempt completes and a retried completion is idempotent.
    expect(
      TaskPlan.complete(plan.planId, "run", {
        fence: secondFence,
        result: { ok: true },
        verification: { passed: true, detail: "verified" },
      }).acceptance,
    ).toBe("accepted")
    expect(
      TaskPlan.complete(plan.planId, "run", {
        fence: secondFence,
        result: { ok: true },
        verification: { passed: true, detail: "verified" },
      }).acceptance,
    ).toBe("accepted")
  })

  test("a passing verdict without evidence is rejected (sixth review P0-04)", () => {
    const plan = TaskPlan.create({ title: "no-evidence", steps: [{ id: "build", title: "build" }] })
    const claimed = TaskPlan.claim(plan.planId, "build")
    const fence = claimed.ok ? claimed.fence : -1
    expect(() => TaskPlan.complete(plan.planId, "build", { fence, verification: { passed: true } })).toThrow(
      "needs evidence",
    )
    // A command/test verdict must carry a zero exit code.
    expect(() =>
      TaskPlan.complete(plan.planId, "build", {
        fence,
        verification: { passed: true, kind: "test", command: "bun test", exitCode: 1 },
      }),
    ).toThrow("needs evidence")
    const status = TaskPlan.complete(plan.planId, "build", {
      fence,
      verification: { passed: true, kind: "test", command: "bun test", exitCode: 0 },
    })
    expect(status.acceptance).toBe("accepted")
  })

  test("a side-effect step cannot opt out of verification (sixth review P0-04)", () => {
    expect(() =>
      TaskPlan.create({ title: "opt-out", steps: [{ id: "deploy", title: "deploy", sideEffect: true, verify: false }] }),
    ).toThrow("cannot disable verification")
    // Non-side-effect steps may opt out explicitly, and then complete without a verdict.
    const plan = TaskPlan.create({ title: "plain-opt-out", steps: [{ id: "read", title: "read", verify: false }] })
    const claimed = TaskPlan.claim(plan.planId, "read")
    expect(claimed.ok).toBe(true)
    const status = TaskPlan.complete(plan.planId, "read", { fence: claimed.ok ? claimed.fence : -1 })
    expect(status.acceptance).toBe("accepted")
  })

  test("fail requires a running claimed step and matching fence (sixth review P1-01)", () => {
    const plan = TaskPlan.create({ title: "fail-state", steps: [{ id: "a", title: "a", verify: false }] })
    // Unclaimed: there is no fence to fail against (the state check wins).
    expect(() => TaskPlan.fail(plan.planId, "a", "boom")).toThrow("not running")
    const claimed = TaskPlan.claim(plan.planId, "a")
    const fence = claimed.ok ? claimed.fence : -1
    TaskPlan.complete(plan.planId, "a", { fence })
    expect(() => TaskPlan.fail(plan.planId, "a", "late", undefined, fence)).toThrow("not running")
    expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("succeeded")
  })

  test("completion without the claim fence is rejected (fifth review P1-05)", () => {
    const plan = TaskPlan.create({ title: "fence-required", steps: [{ id: "a", title: "a" }] })
    const claimed = TaskPlan.claim(plan.planId, "a")
    expect(claimed.ok).toBe(true)
    expect(() => TaskPlan.complete(plan.planId, "a", { result: { ok: true } })).toThrow("requires the fence")
    expect(() => TaskPlan.fail(plan.planId, "a", "boom")).toThrow("requires the fence")
  })

  test("a side-effect step requires verification by default (fifth review P0-02)", () => {
    const plan = TaskPlan.create({ title: "side-effect-verify", steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })
    const claimed = TaskPlan.claim(plan.planId, "deploy")
    const fence = claimed.ok ? claimed.fence : -1
    expect(TaskPlan.status(plan.planId).steps[0]?.verificationRequired).toBe(true)
    expect(() => TaskPlan.complete(plan.planId, "deploy", { fence })).toThrow("requires a verification")
    const status = TaskPlan.complete(plan.planId, "deploy", { fence, verification: { passed: true, detail: "verified" } })
    expect(status.acceptance).toBe("accepted")
  })

  test("records checkpoints and milestones", () => {
    const plan = TaskPlan.create({ title: "progress", steps: [{ id: "long", title: "long" }] })
    const claim = TaskPlan.claim(plan.planId, "long")
    const fence = claim.ok ? claim.fence : -1
    // B09: a checkpoint belongs to one attempt, so the fence is mandatory.
    TaskPlan.checkpoint(plan.planId, "long", { done: 10 }, fence)
    TaskPlan.checkpoint(plan.planId, "long", { done: 20 }, fence)
    const milestones = TaskPlan.milestone(plan.planId, "half-way", { percent: 50 })

    const status = TaskPlan.status(plan.planId)
    expect(status.steps[0]!.checkpoints).toHaveLength(2)
    expect(milestones).toHaveLength(1)
    expect(status.milestones[0]).toMatchObject({ name: "half-way" })
  })

  test("resumes an interrupted plan without repeating side effects", async () => {
    const plan = TaskPlan.create({
      title: "resume",
      steps: [
        { id: "read", title: "read" },
        { id: "write", title: "write", sideEffect: true },
      ],
    })
    TaskPlan.claim(plan.planId, "read")
    TaskPlan.claim(plan.planId, "write")

    // Simulate a crash: both steps are still "running" in the durable store.
    const resumed = TaskPlan.resume(plan.planId)
    expect(resumed.requeued).toEqual(["read"])
    expect(resumed.blocked).toEqual(["write"])

    // The side-effect step is not ready and cannot be claimed without force.
    expect(TaskPlan.ready(plan.planId).map((step) => step.stepId)).toEqual(["read"])
    expect(TaskPlan.claim(plan.planId, "write")).toEqual({ ok: false, reason: "resume-blocked" })

    const executions: string[] = []
    const status = await TaskPlan.run(plan.planId, async (step) => {
      executions.push(step.stepId)
      return { verification: { passed: true, detail: "checked" } }
    })
    expect(executions).toEqual(["read"])
    expect(status.acceptance).toBe("pending")

    // An explicit force lets the operator re-run the interrupted side effect.
    const forced = TaskPlan.claim(plan.planId, "write", { force: true })
    expect(forced.ok).toBe(true)
    TaskPlan.complete(plan.planId, "write", {
      verification: { passed: true, detail: "file written" },
      fence: forced.ok ? forced.fence : -1,
    })
    expect(TaskPlan.status(plan.planId).acceptance).toBe("accepted")
  })

  test("runs independent steps in parallel up to the concurrency limit", async () => {
    const plan = TaskPlan.create({
      title: "parallel",
      steps: [
        { id: "one", title: "one" },
        { id: "two", title: "two" },
        { id: "three", title: "three" },
      ],
    })

    let inFlight = 0
    let peak = 0
    const status = await TaskPlan.run(
      plan.planId,
      async () => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 20))
        inFlight -= 1
        return { verification: { passed: true, detail: "parallel step" } }
      },
      { concurrency: 2 },
    )

    expect(peak).toBe(2)
    expect(status.acceptance).toBe("accepted")
  })

  test("rejects invalid plans", () => {
    expect(() => TaskPlan.create({ title: "empty", steps: [] })).toThrow("at least one step")
    expect(() =>
      TaskPlan.create({ title: "dupe", steps: [{ id: "a", title: "a" }, { id: "a", title: "a" }] }),
    ).toThrow("unique")
    expect(() => TaskPlan.create({ title: "unknown", steps: [{ id: "a", title: "a", dependsOn: ["b"] }] })).toThrow(
      "unknown step",
    )
    expect(() =>
      TaskPlan.create({
        title: "cycle",
        steps: [
          { id: "a", title: "a", dependsOn: ["b"] },
          { id: "b", title: "b", dependsOn: ["a"] },
        ],
      }),
    ).toThrow("cycle")
  })

  test("cancels a plan", () => {
    const plan = TaskPlan.create({ title: "cancel", steps: [{ id: "a", title: "a" }, { id: "b", title: "b" }] })
    TaskPlan.claim(plan.planId, "a")
    const status = TaskPlan.cancel(plan.planId)
    expect(status.counts.cancelled).toBe(2)
    expect(status.acceptance).toBe("cancelled")
  })
})

describe("agent task API support", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("lists plans by session, workspace and acceptance with a cursor", () => {
    const session = `ses_list_${Date.now().toString(36)}`
    RuntimeSessionMap.upsert({ dshSessionID: session, octoSessionID: session, directory: "/tmp/ws-a", migrated: false })
    const first = TaskPlan.create({ title: "first", sessionID: session, steps: [{ id: "a", title: "a" }] })
    const second = TaskPlan.create({ title: "second", sessionID: session, steps: [{ id: "b", title: "b" }] })
    TaskPlan.create({ title: "elsewhere", steps: [{ id: "c", title: "c" }] })

    const bySession = TaskPlan.list({ sessionID: session })
    expect(bySession.items.map((plan) => plan.planId)).toEqual([second.planId, first.planId])
    expect(TaskPlan.list({ directory: "/tmp/ws-a" }).items.length).toBe(2)
    expect(TaskPlan.list({ directory: "/tmp/other" }).items.length).toBe(0)
    expect(TaskPlan.list({ sessionID: session, acceptance: "cancelled" }).items.length).toBe(0)

    const page = TaskPlan.list({ sessionID: session, limit: 1 })
    expect(page.items.length).toBe(1)
    expect(page.cursor).toBeNumber()
    const next = TaskPlan.list({ sessionID: session, limit: 1, before: page.cursor })
    expect(next.items[0]?.planId).not.toBe(page.items[0]?.planId)
  })

  test("forces an interrupted side-effect step and then claims it", () => {
    const plan = TaskPlan.create({ title: "deploy", steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
    const resumed = TaskPlan.resume(plan.planId)
    expect(resumed.blocked).toEqual(["deploy"])
    expect(TaskPlan.claim(plan.planId, "deploy")).toEqual({ ok: false, reason: "resume-blocked" })

    const forced = TaskPlan.forceStep(plan.planId, "deploy")
    expect(forced.steps[0]?.resumeBlocked).toBe(false)
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)
    expect(() => TaskPlan.forceStep(plan.planId, "deploy")).toThrow("not waiting")
  })

  test("manual sign-off records the product user and replaces the verdict", () => {
    const plan = TaskPlan.create({ title: "sign", steps: [{ id: "a", title: "a" }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    TaskPlan.complete(plan.planId, "a", {
      verification: { passed: true, detail: "runner says ok" },
      fence: claim.ok ? claim.fence : -1,
    })
    expect(() => TaskPlan.approveStep(plan.planId, "a", { passed: true, detail: "QA ok" }, "  ")).toThrow("product user id")

    const status = TaskPlan.approveStep(plan.planId, "a", { passed: true, detail: "QA verified" }, "user_42")
    expect(status.steps[0]?.verification).toMatchObject({
      passed: true,
      kind: "manual",
      detail: "QA verified",
      approver: "user_42",
    })
    expect(status.acceptance).toBe("accepted")
    expect(status.steps[0]?.attemptHistory).toMatchObject([{ outcome: "succeeded", fence: 1 }])
    const rejected = TaskPlan.approveStep(plan.planId, "a", { passed: false, detail: "QA recheck" }, "user_43")
    expect(rejected.steps[0]?.verificationHistory).toHaveLength(2)
    expect(rejected.steps[0]?.verificationHistory?.[0]).toMatchObject({
      passed: true,
      detail: "runner says ok",
    })
    expect(rejected.steps[0]?.verificationHistory?.[1]).toMatchObject({
      passed: true,
      detail: "QA verified",
      approver: "user_42",
    })
    expect(() => TaskPlan.approveStep(plan.planId, "missing", { passed: true, detail: "x" }, "user_42")).toThrow("unknown step")
  })

  test("publishes plan changes for the SSE endpoint", () => {
    const seen: AgentTaskEvent[] = []
    const unsubscribe = AgentTaskEvents.all((event) => seen.push(event))
    try {
      const plan = TaskPlan.create({ title: "events", steps: [{ id: "a", title: "a" }] })
      const claim = TaskPlan.claim(plan.planId, "a")
      TaskPlan.complete(plan.planId, "a", {
        verification: { passed: true, detail: "ok" },
        fence: claim.ok ? claim.fence : -1,
      })
      TaskPlan.cancel(plan.planId)
      expect(seen.map((event) => event.type)).toEqual(["created", "updated", "updated", "cancelled"])
      expect(seen.every((event) => event.planId === plan.planId)).toBe(true)

      const perPlan: AgentTaskEvent[] = []
      const off = AgentTaskEvents.forPlan("other-plan", (event) => perPlan.push(event))
      TaskPlan.milestone(plan.planId, "ignored")
      off()
      expect(perPlan.length).toBe(0)
    } finally {
      unsubscribe()
    }
  })
})

describe("phase E acceptance", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("drives a 12-step DAG to acceptance with bounded concurrency", async () => {
    const ids = [
      "prepare",
      "api",
      "ui",
      "unit",
      "e2e",
      "lint",
      "package",
      "sign",
      "upload",
      "deploy",
      "smoke",
      "announce",
    ]
    const dependencies: Record<string, string[]> = {
      prepare: [],
      api: ["prepare"],
      ui: ["prepare"],
      unit: ["api", "ui"],
      e2e: ["unit"],
      lint: ["api", "ui"],
      package: ["e2e", "lint"],
      sign: ["package"],
      upload: ["sign"],
      deploy: ["upload"],
      smoke: ["deploy"],
      announce: ["smoke"],
    }
    const plan = TaskPlan.create({
      title: "release train",
      steps: ids.map((id) => ({
        id,
        title: id,
        dependsOn: dependencies[id],
        ...(["upload", "deploy", "announce"].includes(id) ? { sideEffect: true } : {}),
      })),
    })

    const order: string[] = []
    let inFlight = 0
    let peak = 0
    const status = await TaskPlan.run(
      plan.planId,
      async (step) => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        order.push(step.stepId)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight -= 1
        return { result: { step: step.stepId }, verification: { passed: true, detail: `${step.stepId} ok` } }
      },
      { concurrency: 3 },
    )

    expect(status.acceptance).toBe("accepted")
    expect(status.counts.succeeded).toBe(12)
    expect(status.steps).toHaveLength(12)
    expect(peak).toBeLessThanOrEqual(3)
    for (const id of ids) {
      const index = order.indexOf(id)
      expect(index).toBeGreaterThanOrEqual(0)
      for (const dependency of dependencies[id]!) expect(order.indexOf(dependency)).toBeLessThan(index)
    }
  }, 120_000)

  test("recovers interruptible steps, blocks side effects until forced, and refuses late completions after cancel", () => {
    const plan = TaskPlan.create({
      title: "recoverable",
      steps: [
        { id: "build", title: "build" },
        { id: "deploy", title: "deploy", dependsOn: ["build"], sideEffect: true },
        { id: "notify", title: "notify", dependsOn: ["deploy"] },
      ],
    })

    expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
    TaskPlan.complete(plan.planId, "build", {
      verification: { passed: true, detail: "built" },
      fence: 1,
    })
    const deploy = TaskPlan.claim(plan.planId, "deploy")
    expect(deploy.ok).toBe(true)

    // The process died while deploying: requeue, but never re-run a side effect silently.
    const resumed = TaskPlan.resume(plan.planId)
    expect(resumed.requeued).toEqual([])
    expect(resumed.blocked).toEqual(["deploy"])
    expect(TaskPlan.claim(plan.planId, "deploy")).toEqual({ ok: false, reason: "resume-blocked" })
    expect(TaskPlan.forceStep(plan.planId, "deploy").steps.find((step) => step.stepId === "deploy")?.resumeBlocked).toBe(false)
    const retried = TaskPlan.claim(plan.planId, "deploy")
    expect(retried.ok).toBe(true)

    // Cancel while a step is running: a late tool result must not revive it.
    const cancelled = TaskPlan.cancel(plan.planId)
    // M9-08: a cancelled plan is final, whatever its steps did before.
    expect(cancelled.acceptance).toBe("cancelled")
    expect(cancelled.steps.find((step) => step.stepId === "deploy")?.status).toBe("cancelled")
    expect(() =>
      TaskPlan.complete(plan.planId, "deploy", {
        verification: { passed: true, detail: "late" },
        fence: retried.ok ? retried.fence : -1,
      }),
    ).toThrow("not running")
    expect(TaskPlan.claim(plan.planId, "notify")).toMatchObject({ ok: false })
  })
})

describe("trusted execution evidence (D-099)", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("side-effect completions need host evidence and bind its id", () => {
    const plan = TaskPlan.create({ title: "deploy", steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })
    const claim = TaskPlan.claim(plan.planId, "deploy")
    expect(claim.ok).toBe(true)
    const fence = claim.ok ? claim.fence : -1

    expect(() =>
      TaskPlan.complete(
        plan.planId,
        "deploy",
        { verification: { passed: true, detail: "model says done" }, fence },
        { requireEvidence: true },
      ),
    ).toThrow("requires trusted execution evidence")

    const evidence = Evidence.record({
      planId: plan.planId,
      stepId: "deploy",
      fence,
      tool: "bash",
      command: "deploy.sh --prod",
      exitCode: 0,
      output: "deployed",
    })
    TaskPlan.checkpoint(plan.planId, "deploy", { note: "halfway" }, fence)
    const status = TaskPlan.complete(
      plan.planId,
      "deploy",
      { verification: { passed: true, command: "deploy.sh --prod" }, fence },
      { requireEvidence: true },
    )
    expect(status.acceptance).toBe("accepted")
    expect(status.steps[0]?.verification).toMatchObject({
      passed: true,
      kind: "command",
      exitCode: 0,
      evidenceId: evidence.evidenceId,
    })
    expect(status.steps[0]?.attemptHistory?.[0]?.evidence?.[0]).toMatchObject({
      evidenceId: evidence.evidenceId,
      kind: "command",
      command: "deploy.sh --prod",
      exitCode: 0,
    })
    expect(status.steps[0]?.attemptHistory?.[0]?.evidence?.[0]?.at).toBeGreaterThan(0)
    expect(status.steps[0]?.attemptHistory?.[0]?.checkpoints).toHaveLength(1)
  })

  test("rejects mismatched commands and stale evidence fences", () => {
    const plan = TaskPlan.create({ title: "deploy", steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })
    const claim = TaskPlan.claim(plan.planId, "deploy")
    const fence = claim.ok ? claim.fence : -1
    Evidence.record({ planId: plan.planId, stepId: "deploy", fence, tool: "bash", command: "rm -rf /tmp/x", exitCode: 0 })

    expect(() =>
      TaskPlan.complete(
        plan.planId,
        "deploy",
        { verification: { passed: true, command: "deploy.sh" }, fence },
        { requireEvidence: true },
      ),
    ).toThrow("evidence command does not match")

    const stale = Evidence.record({ planId: plan.planId, stepId: "deploy", fence: fence + 1, tool: "bash", exitCode: 0 })
    expect(() =>
      TaskPlan.complete(
        plan.planId,
        "deploy",
        { verification: { passed: true, detail: "ok", evidenceId: stale.evidenceId }, fence },
        { requireEvidence: true },
      ),
    ).toThrow("stale evidence")
  })

  test("M12-2-2 rejects command evidence recorded by a non-command tool", () => {
    const plan = TaskPlan.create({ title: "deploy", steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })
    const claim = TaskPlan.claim(plan.planId, "deploy")
    const fence = claim.ok ? claim.fence : -1
    // A general tool may accept `command` and even report an exit code; that does
    // not prove a command ran under the executor.
    Evidence.record({
      planId: plan.planId,
      stepId: "deploy",
      fence,
      tool: "read",
      command: "npm test",
      exitCode: 0,
    })
    expect(() =>
      TaskPlan.complete(
        plan.planId,
        "deploy",
        { verification: { passed: true, kind: "command", command: "npm test" }, fence },
        { requireEvidence: true },
      ),
    ).toThrow('from tool "read"')
  })

  test("captures tool executions for the claimed step", () => {
    const dshID = `ses_evidence_${Date.now().toString(36)}`
    const octoID = `ses_octo_${Date.now().toString(36)}`
    RuntimeSessionMap.upsert({ dshSessionID: dshID, octoSessionID: octoID, directory: "/tmp/evidence-ws", migrated: false })
    const plan = TaskPlan.create({ title: "capture", sessionID: octoID, steps: [{ id: "deploy", title: "deploy", sideEffect: true }] })
    const claim = TaskPlan.claim(plan.planId, "deploy")
    expect(claim.ok).toBe(true)

    let emit: ((event: unknown) => void) | undefined
    attachRuntimeEventBridge({
      provider: "p",
      model: "m",
      onAnyEvent: (listener: (event: unknown) => void) => {
        emit = listener
        return () => {
          emit = undefined
        }
      },
    } as never)

    emit?.({ type: "tool.called", sessionId: dshID, callId: "call-1", name: "bash", arguments: JSON.stringify({ command: "deploy.sh" }) })
    emit?.({
      type: "tool.result",
      sessionId: dshID,
      callId: "call-1",
      // A real executor reports its exit code; the host never synthesizes one
      // (M2: a general tool result is not a command that ran).
      message: { content: [{ type: "text", text: "deployed" }], isError: false, metadata: { exitCode: 0 } },
    })

    const rows = Evidence.forStep(plan.planId, "deploy")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ planId: plan.planId, stepId: "deploy", fence: 1, command: "deploy.sh", exitCode: 0 })
    expect(rows[0]?.outputSummary).toBe("deployed")
  })
})

describe("pause / resume", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("pause blocks claims and resume makes ready steps claimable again", () => {
    const plan = TaskPlan.create({ title: "pausable", steps: [{ id: "a", title: "a" }, { id: "b", title: "b", dependsOn: ["a"] }] })
    expect(TaskPlan.ready(plan.planId).map((step) => step.stepId)).toEqual(["a"])

    const paused = TaskPlan.pause(plan.planId)
    expect(paused.paused).toBe(true)
    expect(paused.lifecycle?.map((event) => event.type)).toEqual(["paused"])
    expect(TaskPlan.ready(plan.planId)).toEqual([])
    expect(TaskPlan.claim(plan.planId, "a")).toEqual({ ok: false, reason: "blocked" })

    const resumed = TaskPlan.resume(plan.planId)
    expect(resumed.status.paused).toBeUndefined()
    expect(resumed.status.lifecycle?.map((event) => event.type)).toEqual(["paused", "resumed"])
    expect(TaskPlan.ready(plan.planId).map((step) => step.stepId)).toEqual(["a"])
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
  })

  test("stalled-plan recovery skips paused plans", () => {
    const plan = TaskPlan.create({ title: "paused recovery", steps: [{ id: "a", title: "a" }] })
    TaskPlan.pause(plan.planId)
    expect(stalledPlans().some((status) => status.planId === plan.planId)).toBe(false)
  })

  test("interrupting a paused plan leaves no step running", () => {
    const plan = TaskPlan.create({
      title: "interrupt",
      steps: [
        { id: "a", title: "a" },
        { id: "deploy", title: "deploy", sideEffect: true },
      ],
    })
    expect(TaskPlan.claim(plan.planId, "a").ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)

    TaskPlan.pause(plan.planId)
    const interrupted = TaskPlan.interrupt(plan.planId)
    expect(interrupted.requeued).toEqual(["a"])
    expect(interrupted.blocked).toEqual(["deploy"])
    expect(interrupted.status.paused).toBe(true)
    expect(interrupted.status.counts.running).toBe(0)
    expect(interrupted.status.steps.find((step) => step.stepId === "deploy")?.resumeBlocked).toBe(true)
    // The aborted attempt can no longer complete the step it had claimed.
    expect(() => TaskPlan.complete(plan.planId, "a", { fence: 1, verification: { passed: true, detail: "late" } })).toThrow(
      "not running",
    )
  })

  test("a running step exposes its claim and a live owner", () => {
    const plan = TaskPlan.create({ title: "liveness", steps: [{ id: "a", title: "a" }] })
    TaskPlan.claim(plan.planId, "a")
    const running = TaskPlan.status(plan.planId).steps[0]!
    expect(running.claimedAt).toBeNumber()
    expect(running.ownerPid).toBe(process.pid)
    expect(running.ownerAlive).toBe(true)

    TaskPlan.resume(plan.planId)
    expect(TaskPlan.status(plan.planId).steps[0]?.ownerAlive).toBeUndefined()
  })

  test("a step whose later-ordered dependency failed is blocked", () => {
    const plan = TaskPlan.create({
      title: "forward",
      steps: [
        { id: "a", title: "a", dependsOn: ["b"] },
        { id: "b", title: "b" },
      ],
    })
    const claim = TaskPlan.claim(plan.planId, "b")
    TaskPlan.fail(plan.planId, "b", "boom", undefined, claim.ok ? claim.fence : -1)
    expect(TaskPlan.status(plan.planId).steps.find((step) => step.stepId === "a")?.blocked).toBe(true)
  })

  test("revision advances with every write and the auto-continue state is exposed", async () => {
    const plan = TaskPlan.create({ title: "revision", steps: [{ id: "a", title: "a" }] })
    const created = TaskPlan.status(plan.planId).revision
    await Bun.sleep(2)
    TaskPlan.claim(plan.planId, "a")
    const claimed = TaskPlan.status(plan.planId).revision
    expect(claimed).toBeGreaterThan(created)

    expect(beginAutoContinue(plan.planId)).toBe("opened")
    expect(TaskPlan.status(plan.planId).autoContinue).toBe("pending")
    commitAutoContinue(plan.planId, TaskPlan.status(plan.planId).recoveryEpoch)
    expect(TaskPlan.status(plan.planId).autoContinue).toBe("submitted")
  })
})

describe("interrupted-plan recovery ownership (ninth review P0-05)", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  /** Overwrite the process that owns a plan's running step. */
  function setOwnerPid(planId: string, ownerPid: number) {
    const step = TaskRegistry.list().find((task) => task.kind === "plan.step" && (task.payload as { planId?: string }).planId === planId)!
    TaskRegistry.update(step.id, { payload: { ...(step.payload as object), ownerPid } as never })
  }

  /** Run a step's lease out without sleeping. */
  function expireLease(planId: string, stepId: string) {
    const step = TaskRegistry.list().find((task) => task.id === `${planId}:${stepId}`)!
    TaskRegistry.update(step.id, { payload: { ...(step.payload as object), leaseExpiresAt: Date.now() - 1_000 } as never })
  }

  test("a step whose lease is alive is not resumed, one whose lease ran out is", () => {
    const live = TaskPlan.create({ title: "live", steps: [{ id: "a", title: "a" }] })
    const dead = TaskPlan.create({ title: "dead", steps: [{ id: "a", title: "a" }] })
    expect(TaskPlan.claim(live.planId, "a").ok).toBe(true)
    expect(TaskPlan.claim(dead.planId, "a").ok).toBe(true)
    // Both attempts record this process as their owner.
    expect(TaskPlan.status(live.planId).steps[0]?.status).toBe("running")

    // Nothing is interrupted while the owner is alive: another runtime starting
    // in the same workspace must not requeue the work being executed.
    expect(recoverInterruptedPlans().resumed).toEqual([])
    expect(TaskPlan.status(live.planId).steps[0]?.status).toBe("running")

    const exited = Bun.spawnSync([process.execPath, "-e", "process.exit(0)"])
    setOwnerPid(dead.planId, exited.pid)

    // M8-06: a pid proves nothing — it may have been reused — so a dead owner
    // pid alone does not recover the attempt.
    expect(recoverInterruptedPlans().resumed).toEqual([])

    // The lease is the authority: once it runs out the attempt is recovered.
    expireLease(dead.planId, "a")
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).toEqual([dead.planId])
    expect(TaskPlan.status(dead.planId).steps[0]?.status).toBe("queued")
    expect(TaskPlan.status(live.planId).steps[0]?.status).toBe("running")
  })

  test("auto-continue only targets plans whose session belongs to the runtime's workspace", () => {
    const here = path.join(os.tmpdir(), "octo-plan-here")
    const elsewhere = path.join(os.tmpdir(), "octo-plan-elsewhere")
    RuntimeSessionMap.upsert({ dshSessionID: "ses_plan_here", octoSessionID: "ses_plan_here", directory: here, migrated: false })
    RuntimeSessionMap.upsert({ dshSessionID: "ses_plan_other_dsh", octoSessionID: "ses_plan_other", directory: elsewhere, migrated: false })
    const local = TaskPlan.create({ title: "local", sessionID: "ses_plan_here", steps: [{ id: "a", title: "a" }] })
    const remote = TaskPlan.create({ title: "remote", sessionID: "ses_plan_other", steps: [{ id: "a", title: "a" }] })

    expect(planBelongsToDirectory(local.planId, here)).toBe(true)
    expect(planBelongsToDirectory(remote.planId, here)).toBe(false)
    expect(planBelongsToDirectory(remote.planId, elsewhere)).toBe(true)
    // Forked and DSH-native sessions have a product id distinct from the DSH id.
    expect(planDshSessionID(local.planId)).toBe("ses_plan_here")
    expect(planDshSessionID(remote.planId)).toBe("ses_plan_other_dsh")
  })
})
