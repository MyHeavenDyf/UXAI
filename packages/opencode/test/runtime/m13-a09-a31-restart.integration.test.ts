import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database } from "../../src/storage/db"
import { RuntimeTaskTable } from "../../src/runtime/task-registry.sql"
import type { PlanBoardPort } from "../../src/runtime/plan-board"

/**
 * M13 A09/A31: run four upgrade samples on one real DSH child, restart the
 * child, and prove the old plan path and the parallel native family do not
 * compensate one another. The no-stock family remains new, history is
 * untouched, the active legacy plan recovers once, and the unresolved board
 * compensation replays against its own task only.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

const requests: string[] = []
const autoContinueCount = (planID: string) => requests.filter((body) => body.includes(planID)).length

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(res: import("node:http").ServerResponse, text: string) {
  sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
  sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  res.write("data: [DONE]\n\n")
  res.end()
}

describeM13("M13 A09/A31 four-sample running restart", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const bodyText = chunks.length ? Buffer.concat(chunks).toString("utf8") : "{}"
      requests.push(bodyText)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        answer(res, "A31 restart title")
        return
      }
      answer(res, "A31 seed received")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-a31-"))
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

    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-m13": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M13",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m13-key" },
            models: { "m13-model": { name: "M13 Model" } },
          },
        },
      }),
    )
    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m13"
    process.env.OPENCODE_RUNTIME_MODEL = "m13-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("old and native families restart together without cross-compensation", async () => {
    const service = await import("../../src/runtime/service")
    const view = await import("../../src/runtime/session-view")
    const board = await import("../../src/runtime/plan-board")
    const taskPlan = await import("../../src/runtime/task-plan")
    const registry = await import("../../src/runtime/task-registry")

    await service.getRuntime(workspace, undefined, { explicit: true })
    const port: PlanBoardPort = {
      createTask: (sessionID, input) => view.createRuntimeTeamTask(sessionID, input),
      updateTask: (sessionID, input) => view.updateRuntimeTeamTask(sessionID, input),
      readTasks: (sessionID) => view.getRuntimeTeamTasks(sessionID),
    }

    const createLegacy = async (title: string) => {
      process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
      try {
        const session = await view.createRuntimeSession({ directory: workspace, title })
        await view.promptRuntimeSession(session.id, [{ type: "text", text: `A31 ${title} seed` }], {
          route: { provider: "octo-m13", model: "m13-model" },
        })
        expect(view.getRuntimeSessionEngine(session.id)).toBe("legacy")
        await view.setRuntimeTeamTasksEnabled(session.id, true)
        return session
      } finally {
        delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
      }
    }

    // 1) History only: a completed old plan.
    const history = await createLegacy("A31 history")
    const historyPlan = await board.createBoardPlan(
      { title: "A31 history plan", sessionID: history.id, steps: [{ id: "done", title: "Done", verify: false }] },
      port,
    )
    const historyClaim = await board.claimBoardStep(historyPlan.planId, "done", {}, port)
    expect(historyClaim.ok).toBe(true)
    await board.completeBoardStep(
      historyPlan.planId,
      "done",
      { fence: historyClaim.ok ? historyClaim.fence : -1, result: {}, verification: { passed: true, detail: "history" } },
      {},
      port,
    )

    // 2) Active: a running legacy board step, recovered on the next child start.
    const active = await createLegacy("A31 active")
    const activePlan = await board.createBoardPlan(
      { title: "A31 active plan", sessionID: active.id, steps: [{ id: "work", title: "Work", verify: false }] },
      port,
    )
    const activeClaim = await board.claimBoardStep(activePlan.planId, "work", {}, port)
    expect(activeClaim.ok).toBe(true)

    // 3) Unresolved compensation: local completion committed, board response lost.
    const pending = await createLegacy("A31 pending")
    const pendingPlan = await board.createBoardPlan(
      { title: "A31 pending plan", sessionID: pending.id, steps: [{ id: "work", title: "Work", verify: false }] },
      port,
    )
    const pendingClaim = await board.claimBoardStep(pendingPlan.planId, "work", {}, port)
    expect(pendingClaim.ok).toBe(true)
    const lostPort: PlanBoardPort = {
      ...port,
      async updateTask(sessionID, input) {
        if (input.action === "complete") throw new Error("A31 board response lost")
        return port.updateTask(sessionID, input)
      },
    }
    await expect(
      board.completeBoardStep(
        pendingPlan.planId,
        "work",
        {
          fence: pendingClaim.ok ? pendingClaim.fence : -1,
          result: {},
          verification: { passed: true, detail: "pending" },
        },
        {},
        lostPort,
      ),
    ).rejects.toThrow("A31 board response lost")

    // 4) No stock: a new native root stores its Team task on the native board
    // and creates no old TaskPlan row. It runs in parallel with the legacy work.
    const native = await view.createRuntimeSession({ directory: workspace, title: "A31 native" })
    await view.promptRuntimeSession(native.id, [{ type: "text", text: "A31 native seed" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    expect(view.getRuntimeSessionEngine(native.id)).toBe("native")
    await view.setRuntimeTeamTasksEnabled(native.id, true)
    const nativeTask = await view.createRuntimeTeamTask(native.id, {
      subject: "A31 native task",
      description: "something the native family owns",
    })
    expect(nativeTask?.live).toBe(true)

    const beforeRows = Database.use((db) => db.select().from(RuntimeTaskTable).orderBy(RuntimeTaskTable.id).all())
    const historyBefore = taskPlan.TaskPlan.status(historyPlan.planId)
    expect(taskPlan.TaskPlan.status(pendingPlan.planId).steps[0]?.status).toBe("succeeded")
    expect((registry.TaskRegistry.get(pendingPlan.planId)?.payload as { boardPending?: unknown[] }).boardPending).toHaveLength(1)
    expect(autoContinueCount(activePlan.planId)).toBe(0)

    // Real host-child restart: the next explicit start runs the recovery scan.
    await service.stopRuntime(workspace)
    await service.getRuntime(workspace, undefined, { explicit: true })
    for (let attempt = 0; attempt < 120 && autoContinueCount(activePlan.planId) === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    // A09: the auto-continue is for the active legacy plan only. The native
    // family never receives an old plan prompt or old task rows.
    expect(autoContinueCount(activePlan.planId)).toBe(1)
    expect(taskPlan.TaskPlan.status(activePlan.planId).steps[0]?.status).toBe("queued")
    const nativeRows = Database.use((db) =>
      db.select().from(RuntimeTaskTable).all().filter((row) => row.session_id === native.id),
    )
    expect(nativeRows).toEqual([])
    const nativeBoard = await view.getRuntimeTeamTasks(native.id)
    expect(nativeBoard?.tasks?.find((task) => task.subject === "A31 native task")?.status).toBe("pending")

    // A31 pending compensation is replayed against its own legacy task only.
    expect((registry.TaskRegistry.get(pendingPlan.planId)?.payload as { boardPending?: unknown[] }).boardPending).toEqual([])
    const pendingBoard = await view.getRuntimeTeamTasks(pending.id)
    expect(pendingBoard?.tasks?.[0]?.status).toBe("completed")

    // A31 history is not rewritten, and no second scheduler/plan row appeared.
    expect(taskPlan.TaskPlan.status(historyPlan.planId).steps.map((step) => step.status)).toEqual(
      historyBefore.steps.map((step) => step.status),
    )
    const afterRows = Database.use((db) => db.select().from(RuntimeTaskTable).all())
    expect(afterRows.filter((row) => row.kind === "plan")).toHaveLength(
      beforeRows.filter((row) => row.kind === "plan").length,
    )
    expect(afterRows.filter((row) => row.kind !== "plan").length).toBe(
      beforeRows.filter((row) => row.kind !== "plan").length,
    )

    // Rollback after the restart affects only a new root; the native family and
    // its Team task remain readable and bound to native.
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    try {
      expect(view.getRuntimeSessionEngine(native.id)).toBe("native")
      const stillNative = await view.getRuntimeTeamTasks(native.id)
      expect(stillNative?.tasks?.some((task) => task.subject === "A31 native task")).toBe(true)
      const rolledBack = await view.createRuntimeSession({ directory: workspace, title: "A31 rollback root" })
      expect(view.getRuntimeSessionEngine(rolledBack.id)).toBe("legacy")
    } finally {
      delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    }
  }, 900_000)
})
