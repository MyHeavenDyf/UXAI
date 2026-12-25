import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  boardPlanSignature,
  cancelBoardPlan,
  claimBoardStep,
  completeBoardStep,
  createBoardPlan,
  disposeBoardStep,
  failBoardStep,
  forceBoardStep,
  interruptBoardPlan,
  isBoardPlan,
  readyBoardPlan,
  recoverInterruptedBoardPlans,
  resumeBoardPlan,
  statusBoardPlan,
  type PlanBoardPort,
} from "../../src/runtime/plan-board"
import { TaskPlan, recoverInterruptedPlans } from "../../src/runtime/task-plan"
import { TaskRegistry } from "../../src/runtime/task-registry"
import { ControlPlaneError, type RuntimeTeamTask } from "../../src/runtime/control"
import { resetDatabase } from "../fixture/db"

type Call =
  | { kind: "create"; sessionID: string; input: Record<string, unknown> }
  | { kind: "update"; sessionID: string; input: Record<string, unknown> }

function task(id: string, revision: number, status: RuntimeTeamTask["status"] = "pending"): RuntimeTeamTask {
  return { id, revision, subject: id, description: id, status } as unknown as RuntimeTeamTask
}

function stubPort(
  options: {
    failUpdate?: (input: Record<string, unknown>) => boolean
    failCreate?: boolean
    failCreateUnconfirmed?: boolean
    failCreateTimeout?: boolean
    boardLive?: boolean
  } = {},
) {
  const calls: Call[] = []
  const tasks = new Map<string, RuntimeTeamTask>()
  let next = 1
  const port: PlanBoardPort = {
    async createTask(sessionID, input) {
      calls.push({ kind: "create", sessionID, input: input as Record<string, unknown> })
      if (options.failCreate) return undefined
      const id = `t${next++}`
      if (options.failCreateUnconfirmed) {
        const visible = task(id, 1)
        tasks.set(id, visible)
        throw Object.assign(
          new Error(`task "${id}" revision 1 is visible, but persistence was not confirmed; read the task before retrying`),
          { code: "TEAM_TASK_PERSISTENCE_UNCONFIRMED" },
        )
      }
      if (options.failCreateTimeout) {
        const visible = task(id, 1)
        tasks.set(id, visible)
        throw Object.assign(new Error("write timed out after the task became visible"), { code: "ETIMEDOUT" })
      }
      const created = task(id, 0)
      tasks.set(id, created)
      return { live: true, task: created }
    },
    async updateTask(sessionID, input) {
      calls.push({ kind: "update", sessionID, input: input as Record<string, unknown> })
      if (options.failUpdate?.(input as Record<string, unknown>)) throw new Error("stale board revision")
      const current = tasks.get(input.taskId)
      if (!current) throw new Error(`unknown board task ${input.taskId}`)
      const status =
        input.action === "claim"
          ? "in_progress"
          : input.action === "release"
            ? "pending"
            : input.action === "complete"
              ? "completed"
              : input.action === "delete"
                ? "deleted"
                : current.status
      const updated = task(current.id, current.revision + 1, status)
      tasks.set(current.id, updated)
      return { live: true, task: updated }
    },
    async readTasks() {
      return { live: options.boardLive ?? true, tasks: [...tasks.values()] }
    },
  }
  return { port, calls, tasks }
}

describe("M11-B-3 board-backed plan adapter", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("M12-2-4 board plans confirm through the board adapter only", async () => {
    const { port } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "force plan",
        sessionID: "ses_test",
        steps: [{ id: "deploy", title: "Deploy", sideEffect: true }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "deploy", {}, port)
    expect(claimed.ok).toBe(true)
    await interruptBoardPlan(plan.planId, port)
    expect(() => TaskPlan.forceStep(plan.planId, "deploy")).toThrow("board-backed")
    const forced = await forceBoardStep(plan.planId, "deploy", {}, port)
    expect(forced.steps.find((step) => step.stepId === "deploy")?.resumeBlocked).toBe(false)
  })

  test("M12-2-3 completeBoardStep keeps a durable pending op and recovery replays it", async () => {
    const { port, tasks } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "replay plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", {}, port)
    expect(claimed.ok).toBe(true)
    const original = port.updateTask
    let down = true
    port.updateTask = async (sessionID, input) => {
      if (down && input.action === "complete") throw new Error("board down")
      return original(sessionID, input)
    }
    await expect(
      completeBoardStep(
        plan.planId,
        "build",
        {
          fence: claimed.ok ? claimed.fence : -1,
          result: {},
          verification: { passed: true, detail: "ok" },
        },
        {},
        port,
      ),
    ).rejects.toThrow("board down")
    expect((TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown }).boardPending).toEqual([
      { stepId: "build", action: "complete" },
    ])

    down = false
    await recoverInterruptedBoardPlans({ port })

    expect((TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown }).boardPending).toEqual([])
    expect(tasks.get("t1")?.status).toBe("completed")
  })

  test("M12-2-3 createBoardPlan removes orphan board tasks when materialization fails", async () => {
    const base = stubPort()
    let created = 0
    const port: PlanBoardPort = {
      ...base.port,
      async createTask(sessionID, input) {
        created += 1
        if (created === 2) throw new Error("second board create failed")
        return base.port.createTask(sessionID, input)
      },
    }
    await expect(
      createBoardPlan(
        {
          title: "orphan plan",
          sessionID: "ses_test",
          steps: [
            { id: "build", title: "Build", verify: false },
            { id: "test", title: "Test", verify: false },
          ],
        },
        port,
      ),
    ).rejects.toThrow("second board create failed")
    expect(base.tasks.get("t1")?.status).toBe("deleted")
  })

  test("M12.1-2-1 confirming an ineligible step sends no board write", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "force guard plan",
        sessionID: "ses_test",
        steps: [{ id: "deploy", title: "Deploy", sideEffect: true }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "deploy", {}, port)
    expect(claimed.ok).toBe(true)
    const updates = calls.filter((call) => call.kind === "update").length
    await expect(forceBoardStep(plan.planId, "deploy", {}, port)).rejects.toThrow(
      "not waiting for side-effect confirmation",
    )
    expect(calls.filter((call) => call.kind === "update").length).toBe(updates)
  })

  test("M12.1-2-3 a lost complete response syncs the authoritative revision on replay", async () => {
    const { port, tasks } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "lost response plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", {}, port)
    if (!claimed.ok) throw new Error("claim failed")
    const original = port.updateTask
    port.updateTask = async (sessionID, input) => {
      const result = await original(sessionID, input)
      if (input.action === "complete") throw new Error("response lost")
      return result
    }
    await expect(
      completeBoardStep(
        plan.planId,
        "build",
        { fence: claimed.fence, result: {}, verification: { passed: true, detail: "ok" } },
        {},
        port,
      ),
    ).rejects.toThrow("response lost")
    const task = tasks.get("t1")!
    expect(task.status).toBe("completed")
    const before = TaskRegistry.get(`${plan.planId}:build`)!
    expect((before.payload as { dshRevision?: number }).dshRevision).toBeLessThan(task.revision)
    await recoverInterruptedBoardPlans({ port })
    const after = TaskRegistry.get(`${plan.planId}:build`)!
    expect((after.payload as { dshRevision?: number }).dshRevision).toBe(task.revision)
    expect((after.payload as { boardPending?: unknown[] }).boardPending ?? []).toEqual([])
  })

  test("M12.1-2-5 a pending op that never replays escalates after the retry cap", async () => {
    const { port } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "cap plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", {}, port)
    if (!claimed.ok) throw new Error("claim failed")
    port.updateTask = async () => {
      throw new Error("still down")
    }
    await expect(
      completeBoardStep(
        plan.planId,
        "build",
        { fence: claimed.fence, result: {}, verification: { passed: true, detail: "ok" } },
        {},
        port,
      ),
    ).rejects.toThrow("still down")
    for (let attempt = 0; attempt < 5; attempt++) await recoverInterruptedBoardPlans({ port })
    const payload = TaskRegistry.get(plan.planId)?.payload as {
      boardPending?: Array<{ escalated?: boolean }>
      boardFailure?: string
    }
    expect(payload.boardPending?.[0]?.escalated).toBe(true)
    expect(payload.boardFailure).toContain("operator")
  })

  test("createBoardPlan creates DSH tasks in dependency order and links dependencies", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "board plan",
        sessionID: "ses_test",
        steps: [
          { id: "build", title: "Build", prompt: "Build it", verify: false },
          { id: "test", title: "Test", dependsOn: ["build"], verify: false },
        ],
      },
      port,
    )

    expect(plan.source).toBe("board")
    expect(plan.boardSyncState).toBe("linked")
    expect(isBoardPlan(plan.planId)).toBe(true)
    expect(plan.steps.find((step) => step.stepId === "build")?.dshTaskId).toBe("t1")
    expect(plan.steps.find((step) => step.stepId === "test")?.dshTaskId).toBe("t2")
    expect(calls.filter((call) => call.kind === "create")).toHaveLength(2)
    expect(calls.find((call) => call.kind === "update" && call.input.action === "set_dependencies")?.input).toMatchObject({
      taskId: "t2",
      expectedRevision: 0,
      action: "set_dependencies",
      blockedBy: ["t1"],
    })
  })

  test("claim/complete use CAS revisions and keep the product overlay in sync", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "complete plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) throw new Error("claim failed")
    expect(calls.find((call) => call.kind === "update" && call.input.action === "claim")?.input).toMatchObject({
      taskId: "t1",
      expectedRevision: 0,
      action: "claim",
    })

    const completed = await completeBoardStep(
      plan.planId,
      "build",
      { result: { ok: true }, fence: claimed.fence },
      {},
      port,
    )
    expect(completed.steps[0].status).toBe("succeeded")
    expect(calls.find((call) => call.kind === "update" && call.input.action === "complete")?.input).toMatchObject({
      taskId: "t1",
      expectedRevision: 1,
      action: "complete",
    })
  })

  test("fail releases or deletes the board task and keeps the failure in the overlay", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "fail plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const failed = await failBoardStep(plan.planId, "build", "boom", undefined, claimed.fence, {}, port)
    expect(failed.steps[0].status).toBe("failed")
    expect(failed.steps[0].lastError).toBe("boom")
    expect(calls.some((call) => call.kind === "update" && call.input.action === "delete")).toBe(true)
  })

  test("a refused product claim releases the board claim", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "blocked plan",
        sessionID: "ses_test",
        steps: [
          { id: "build", title: "Build", verify: false },
          { id: "test", title: "Test", dependsOn: ["build"], verify: false },
        ],
      },
      port,
    )
    const refused = await claimBoardStep(plan.planId, "test", { workerSessionID: "ses_test" }, port)
    expect(refused.ok).toBe(false)
    expect(calls.some((call) => call.kind === "update" && call.input.action === "release")).toBe(true)
    expect(TaskPlan.status(plan.planId).steps.find((step) => step.stepId === "test")?.status).toBe("queued")
  })

  test("a stale board revision is surfaced without claiming the product step", async () => {
    const { port } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "stale plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const conflictPort = stubPort({ failUpdate: () => true })
    await expect(claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, conflictPort.port)).rejects.toThrow(
      "stale board revision",
    )
    expect(TaskPlan.status(plan.planId).steps[0].status).toBe("queued")
  })

  test("direct product writes to a board-backed plan are rejected", async () => {
    const { port } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "guard plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    expect(() => TaskPlan.claim(plan.planId, "build")).toThrow("board-backed")
    expect(() => TaskRegistry.update(plan.steps[0].taskId, { status: "running" })).toThrow("board-backed")
    expect(() => TaskRegistry.update(plan.planId, { status: "cancelled" })).toThrow("board-backed")
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    expect(claimed.ok).toBe(true)
  })

  test("a cold board fails create closed and marks the plan failed", async () => {
    const { port } = stubPort({ failCreate: true })
    await expect(
      createBoardPlan(
        {
          title: "cold plan",
          sessionID: "ses_test",
          steps: [{ id: "build", title: "Build", verify: false }],
        },
        port,
      ),
    ).rejects.toThrow('DSH task board is not live for plan')
    const plan = TaskPlan.list().items.find((candidate) => candidate.title === "cold plan")
    expect(plan).toBeDefined()
    expect(TaskPlan.status(plan!.planId).boardSyncState).toBe("failed")
  })

  test("an unconfirmed create fails closed, keeps the task visible, and does not retry", async () => {
    const { port, calls, tasks } = stubPort({ failCreateUnconfirmed: true })
    await expect(
      createBoardPlan(
        {
          title: "unconfirmed plan",
          sessionID: "ses_test",
          steps: [{ id: "deploy", title: "Deploy", verify: false }],
        },
        port,
      ),
    ).rejects.toThrow('task "t1" revision 1')
    const plan = TaskPlan.list().items.find((candidate) => candidate.title === "unconfirmed plan")
    expect(plan).toBeDefined()
    const status = TaskPlan.status(plan!.planId)
    expect(status.boardSyncState).toBe("failed")
    expect(status.boardFailure).toContain('task "t1" revision 1')
    expect(calls.filter((call) => call.kind === "create")).toHaveLength(1)
    expect(calls.some((call) => call.kind === "update")).toBe(false)
    expect(tasks.get("t1")?.revision).toBe(1)
    const read = await port.readTasks!("ses_test")
    expect(read?.tasks?.some((task) => task.id === "t1" && task.revision === 1)).toBe(true)
    const again = await port.readTasks!("ses_test")
    expect(again?.tasks?.some((task) => task.id === "t1")).toBe(true)
    expect(calls.filter((call) => call.kind === "create")).toHaveLength(1)
  })

  test("a timed-out task write fails closed, keeps the task visible, and does not retry", async () => {
    const { port, calls, tasks } = stubPort({ failCreateTimeout: true })
    await expect(
      createBoardPlan(
        {
          title: "timed out plan",
          sessionID: "ses_test",
          steps: [{ id: "deploy", title: "Deploy", verify: false }],
        },
        port,
      ),
    ).rejects.toThrow("write timed out")
    const plan = TaskPlan.list().items.find((candidate) => candidate.title === "timed out plan")
    expect(plan).toBeDefined()
    const status = TaskPlan.status(plan!.planId)
    expect(status.boardSyncState).toBe("failed")
    expect(status.boardFailure).toContain("write timed out")
    expect(calls.filter((call) => call.kind === "create")).toHaveLength(1)
    expect(calls.some((call) => call.kind === "update")).toBe(false)
    expect(tasks.get("t1")?.revision).toBe(1)
    const read = await port.readTasks!("ses_test")
    expect(read?.tasks?.some((task) => task.id === "t1" && task.revision === 1)).toBe(true)
  })

  test("a board failure after product completion is visible on the plan", async () => {
    const { port } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "complete failure plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const failing = stubPort({ failUpdate: () => true })
    await expect(
      completeBoardStep(plan.planId, "build", { fence: claimed.fence }, {}, failing.port),
    ).rejects.toThrow("stale board revision")
    const status = TaskPlan.status(plan.planId)
    expect(status.boardSyncState).toBe("failed")
    expect(status.steps[0].status).toBe("succeeded")
  })

  test("a failed task with dependents falls back to release when DSH refuses delete", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "dependent fail plan",
        sessionID: "ses_test",
        steps: [
          { id: "build", title: "Build", verify: false },
          { id: "test", title: "Test", dependsOn: ["build"], verify: false },
        ],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const dependentPort: PlanBoardPort = {
      ...port,
      async updateTask(sessionID, input) {
        if (input.action === "delete") {
          throw new ControlPlaneError("team task still has dependents", 409, "TEAM_TASK_HAS_DEPENDENTS")
        }
        return port.updateTask(sessionID, input)
      },
    }
    const failed = await failBoardStep(plan.planId, "build", "boom", undefined, claimed.fence, {}, dependentPort)
    expect(failed.steps.find((step) => step.stepId === "build")?.status).toBe("failed")
    expect(failed.steps.find((step) => step.stepId === "test")?.blocked).toBe(true)
    expect(calls.some((call) => call.kind === "update" && call.input.action === "release")).toBe(true)
  })

  test("cancelBoardPlan deletes queued board tasks dependents first", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "cancel plan",
        sessionID: "ses_test",
        steps: [
          { id: "build", title: "Build", verify: false },
          { id: "test", title: "Test", dependsOn: ["build"], verify: false },
        ],
      },
      port,
    )
    expect(() => TaskPlan.cancel(plan.planId)).toThrow("board-backed")
    const cancelled = await cancelBoardPlan(plan.planId, port)
    expect(cancelled.steps.every((step) => step.status === "cancelled")).toBe(true)
    expect(cancelled.boardSyncState).not.toBe("failed")
    const deletes = calls
      .filter((call) => call.kind === "update" && call.input.action === "delete")
      .map((call) => call.input.taskId)
    expect(deletes).toEqual(["t2", "t1"])
  })

  test("interrupt and resume release running board tasks", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "pause plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    expect(() => TaskPlan.interrupt(plan.planId)).toThrow("board-backed")
    const interrupted = await interruptBoardPlan(plan.planId, port)
    expect(interrupted.steps[0].status).toBe("queued")
    expect(interrupted.phase).toBe("paused")
    expect(calls.some((call) => call.kind === "update" && call.input.action === "release")).toBe(true)
    expect(() => TaskPlan.resume(plan.planId, { stopConfirmed: true })).toThrow("board-backed")
    const resumed = await resumeBoardPlan(plan.planId, port)
    expect(resumed.phase).toBe("running")
  })

  test("dispose completed attests a side-effect step and completes the board task", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "dispose plan",
        sessionID: "ses_test",
        steps: [{ id: "deploy", title: "Deploy", sideEffect: true, verify: true }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "deploy", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const failed = await failBoardStep(
      plan.planId,
      "deploy",
      "unknown effect",
      undefined,
      claimed.fence,
      { effectOutcome: "unknown" },
      port,
    )
    expect(failed.steps[0].state).toBe("awaiting_disposition")
    const disposed = await disposeBoardStep(
      plan.planId,
      "deploy",
      { action: "completed", approver: "operator", detail: "attested" },
      port,
    )
    expect(disposed.steps[0].status).toBe("succeeded")
    expect(calls.some((call) => call.kind === "update" && call.input.action === "complete")).toBe(true)
  })

  test("dispose completed claims a pending board task before completing it", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "dispose claim plan",
        sessionID: "ses_test",
        steps: [{ id: "deploy", title: "Deploy", sideEffect: true, verify: true }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "deploy", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    await failBoardStep(
      plan.planId,
      "deploy",
      "unknown effect",
      undefined,
      claimed.fence,
      { effectOutcome: "unknown" },
      port,
    )
    let inProgress = false
    const fallbackPort: PlanBoardPort = {
      ...port,
      async updateTask(sessionID, input) {
        if (input.action === "claim") {
          inProgress = true
          return port.updateTask(sessionID, input)
        }
        if (input.action === "complete" && !inProgress) {
          throw new ControlPlaneError("only an in-progress task can complete", 409, "TEAM_TASK_INVALID_TRANSITION")
        }
        return port.updateTask(sessionID, input)
      },
    }
    const disposed = await disposeBoardStep(
      plan.planId,
      "deploy",
      { action: "completed", approver: "operator", detail: "attested" },
      fallbackPort,
    )
    expect(disposed.steps[0].status).toBe("succeeded")
    expect(calls.filter((call) => call.kind === "update").map((call) => call.input.action)).toEqual(
      expect.arrayContaining(["claim", "complete"]),
    )
  })

  test("host recovery skips board-backed plans instead of requeueing them", async () => {
    const { port } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "recovery plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const step = TaskRegistry.list().find((task) => task.id === `${plan.planId}:build`)!
    TaskRegistry.update(step.id, {
      payload: { ...(step.payload as object), leaseExpiresAt: Date.now() - 1_000 } as never,
    })
    expect(recoverInterruptedPlans().resumed.map((entry) => entry.planId)).not.toContain(plan.planId)
    expect(TaskPlan.status(plan.planId).steps[0].status).toBe("running")
  })

  test("host recovery releases a board task before requeueing the product step", async () => {
    const { port, calls } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "board recovery plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const step = TaskRegistry.list().find((task) => task.id === `${plan.planId}:build`)!
    TaskRegistry.update(step.id, {
      payload: { ...(step.payload as object), leaseExpiresAt: Date.now() - 1_000 } as never,
    })
    const recovered = await recoverInterruptedBoardPlans({ port })
    expect(recovered.resumed.map((entry) => entry.planId)).toContain(plan.planId)
    expect(TaskPlan.status(plan.planId).steps[0].status).toBe("queued")
    expect(calls.some((call) => call.kind === "update" && call.input.action === "release")).toBe(true)
  })

  test("host recovery defers a cold board instead of requeueing", async () => {
    const { port, calls } = stubPort({ boardLive: false })
    const plan = await createBoardPlan(
      {
        title: "cold recovery plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const step = TaskRegistry.list().find((task) => task.id === `${plan.planId}:build`)!
    TaskRegistry.update(step.id, {
      payload: { ...(step.payload as object), leaseExpiresAt: Date.now() - 1_000 } as never,
    })
    const recovered = await recoverInterruptedBoardPlans({ port })
    expect(recovered.resumed).toEqual([])
    expect(recovered.deferred).toContain(plan.planId)
    expect(TaskPlan.status(plan.planId).steps[0].status).toBe("running")
    expect(calls.some((call) => call.kind === "update" && call.input.action === "release")).toBe(false)
  })

  test("statusBoardPlan merges completed DSH tasks without writing the product cache", async () => {
    const { port, tasks } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "read merge plan",
        sessionID: "ses_test",
        steps: [
          { id: "build", title: "Build", verify: false },
          { id: "test", title: "Test", dependsOn: ["build"], verify: false },
        ],
      },
      port,
    )
    const buildId = plan.steps[0].dshTaskId!
    const buildTask = tasks.get(buildId)!
    tasks.set(buildId, { ...buildTask, status: "completed" })
    const merged = await statusBoardPlan(plan.planId, port)
    expect(merged.boardRead).toBe("live")
    expect(merged.steps[0].status).toBe("succeeded")
    expect(merged.steps[1].blocked).toBe(false)
    expect(merged.counts.succeeded).toBe(1)
    expect(TaskPlan.status(plan.planId).steps[0].status).toBe("queued")
    const ready = await readyBoardPlan(plan.planId, port)
    expect(ready.map((step) => step.stepId)).toContain("test")
  })

  test("statusBoardPlan reflects a native release and deletion", async () => {
    const { port, tasks } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "read release plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const taskId = plan.steps[0].dshTaskId!
    const boardTask = tasks.get(taskId)!
    tasks.set(taskId, { ...boardTask, status: "pending" })
    expect((await statusBoardPlan(plan.planId, port)).steps[0].status).toBe("queued")
    tasks.set(taskId, { ...boardTask, status: "deleted" })
    expect((await statusBoardPlan(plan.planId, port)).steps[0].status).toBe("cancelled")
  })

  test("statusBoardPlan reports a cold board without merging", async () => {
    const { port } = stubPort({ boardLive: false })
    const plan = await createBoardPlan(
      {
        title: "read cold plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: "ses_test" }, port)
    if (!claimed.ok) throw new Error("claim failed")
    const status = await statusBoardPlan(plan.planId, port)
    expect(status.boardRead).toBe("cold")
    expect(status.steps[0].status).toBe("running")
  })

  test("boardPlanSignature changes when the read view changes", async () => {
    const { port, tasks } = stubPort()
    const plan = await createBoardPlan(
      {
        title: "signature plan",
        sessionID: "ses_test",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const before = boardPlanSignature(await statusBoardPlan(plan.planId, port))
    const taskId = plan.steps[0].dshTaskId!
    tasks.set(taskId, { ...tasks.get(taskId)!, status: "completed" })
    const after = boardPlanSignature(await statusBoardPlan(plan.planId, port))
    expect(after).not.toBe(before)
  })
})
