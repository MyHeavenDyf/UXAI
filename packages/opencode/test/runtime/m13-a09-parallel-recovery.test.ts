import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "../../src/storage/db"
import { TaskPlan } from "../../src/runtime/task-plan"
import { TaskRegistry } from "../../src/runtime/task-registry"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { RuntimeTaskTable } from "../../src/runtime/task-registry.sql"
import {
  claimBoardStep,
  completeBoardStep,
  createBoardPlan,
  recoverInterruptedBoardPlans,
  type PlanBoardPort,
} from "../../src/runtime/plan-board"
import type { RuntimeTeamTask } from "../../src/runtime/control"
import { eq } from "drizzle-orm"

/**
 * A09: a restart can observe several sessions in one workspace at once. Board
 * compensation is scoped to the owning legacy family; a native root keeps its
 * own Goal/Team driver and never receives an old TaskPlan prompt or task write.
 */
function task(id: string, revision: number, status: RuntimeTeamTask["status"] = "pending"): RuntimeTeamTask {
  return { id, revision, subject: id, description: id, status } as unknown as RuntimeTeamTask
}

function sessionPorts() {
  const calls: Array<{ kind: "create" | "update"; sessionID: string; input: Record<string, unknown> }> = []
  const boards = new Map<string, Map<string, RuntimeTeamTask>>()
  let next = 1
  const board = (sessionID: string) => {
    const existing = boards.get(sessionID)
    if (existing) return existing
    const created = new Map<string, RuntimeTeamTask>()
    boards.set(sessionID, created)
    return created
  }
  const port: PlanBoardPort = {
    async createTask(sessionID, input) {
      calls.push({ kind: "create", sessionID, input: input as Record<string, unknown> })
      const created = task(`task-${next++}`, 0)
      board(sessionID).set(created.id, created)
      return { live: true, task: created }
    },
    async updateTask(sessionID, input) {
      calls.push({ kind: "update", sessionID, input: input as Record<string, unknown> })
      const tasks = board(sessionID)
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
    async readTasks(sessionID) {
      return { live: true, tasks: [...board(sessionID).values()] }
    },
  }
  return { port, calls, boards }
}

describe("M13 A09 parallel old/new board recovery", () => {
  beforeEach(async () => {
    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
  })
  afterEach(async () => {
    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
  })

  test("old compensation replays only the legacy board, never a parallel native task", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_legacy_a09",
      octoSessionID: "ses_legacy_a09",
      directory: "/tmp/a09",
      engine: "legacy",
      migrated: false,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_native_a09",
      octoSessionID: "ses_native_a09",
      directory: "/tmp/a09",
      engine: "native",
      migrated: false,
    })
    const { port, calls, boards } = sessionPorts()
    const plan = await createBoardPlan(
      {
        title: "A09 legacy plan",
        sessionID: "ses_legacy_a09",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", {}, port)
    expect(claimed.ok).toBe(true)

    // The native root's own DSH task lives in the same workspace. It is not an
    // old TaskPlan step and must not be a recovery candidate.
    await port.createTask("ses_native_a09", { subject: "native task", description: "native" })
    const nativeTask = boards.get("ses_native_a09")!.values().next().value!

    // Simulate a host crash after the local step was completed but before the
    // board complete landed. The durable compensation record remains.
    const update = port.updateTask
    port.updateTask = async (sessionID, input) => {
      if (input.action === "complete") throw new Error("board connection lost")
      return update(sessionID, input)
    }
    await expect(
      completeBoardStep(
        plan.planId,
        "build",
        { fence: claimed.ok ? claimed.fence : -1, result: {}, verification: { passed: true, detail: "ok" } },
        {},
        port,
      ),
    ).rejects.toThrow("board connection lost")
    port.updateTask = update
    expect((TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown[] }).boardPending).toHaveLength(1)

    const before = calls.length
    const recovered = await recoverInterruptedBoardPlans({ port })
    expect(recovered.failed).toEqual([])
    expect(recovered.resumed).toEqual([])
    const recoveryCalls = calls.slice(before)
    expect(recoveryCalls.length).toBeGreaterThan(0)
    expect(recoveryCalls.every((call) => call.sessionID === "ses_legacy_a09")).toBe(true)
    expect((TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown[] }).boardPending).toEqual([])
    expect(boards.get("ses_legacy_a09")!.get(plan.steps[0].dshTaskId!)?.status).toBe("completed")
    // The parallel native task was neither read as an old step nor written.
    expect(boards.get("ses_native_a09")!.get(nativeTask.id)).toEqual(nativeTask)

    // A native family has no old task rows after recovery. The unrelated
    // legacy plan still owns its single old record.
    const nativeRows = Database.use((db) =>
      db.select().from(RuntimeTaskTable).where(eq(RuntimeTaskTable.session_id, "ses_native_a09")).all(),
    )
    expect(nativeRows).toEqual([])
    expect(databasePlanCount()).toBe(1)
  })

  test("a stale legacy record that references a native session is left untouched", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_native_stale_a09",
      octoSessionID: "ses_native_stale_a09",
      directory: "/tmp/a09",
      engine: "native",
      migrated: false,
    })
    const { port, calls, boards } = sessionPorts()
    const plan = await createBoardPlan(
      {
        title: "A09 stale native-reference plan",
        sessionID: "ses_native_stale_a09",
        steps: [{ id: "build", title: "Build", verify: false }],
      },
      port,
    )
    const claimed = await claimBoardStep(plan.planId, "build", {}, port)
    expect(claimed.ok).toBe(true)
    const update = port.updateTask
    port.updateTask = async (sessionID, input) => {
      if (input.action === "complete") throw new Error("board connection lost")
      return update(sessionID, input)
    }
    await expect(
      completeBoardStep(
        plan.planId,
        "build",
        { fence: claimed.ok ? claimed.fence : -1, result: {}, verification: { passed: true, detail: "ok" } },
        {},
        port,
      ),
    ).rejects.toThrow("board connection lost")
    port.updateTask = update
    const before = calls.length
    const pending = (TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown[] }).boardPending
    const steps = TaskPlan.status(plan.planId).steps.map((step) => step.status)

    const recovered = await recoverInterruptedBoardPlans({ port })
    expect(recovered.resumed).toEqual([])
    expect(recovered.failed).toEqual([])
    expect(calls.length).toBe(before)
    expect(boards.get("ses_native_stale_a09")!.get(plan.steps[0].dshTaskId!)?.status).toBe("in_progress")
    expect((TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown[] }).boardPending).toEqual(pending)
    expect(TaskPlan.status(plan.planId).steps.map((step) => step.status)).toEqual(steps)
  })
})

function databasePlanCount() {
  return Database.use((db) =>
    db.select().from(RuntimeTaskTable).all().filter((row) => row.kind === "plan").length,
  )
}
