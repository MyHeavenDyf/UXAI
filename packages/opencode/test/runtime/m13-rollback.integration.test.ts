import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database } from "../../src/storage/db"
import { RuntimeSessionMapTable } from "../../src/runtime/session-map.sql"
import { RuntimeTaskTable } from "../../src/runtime/task-registry.sql"

/**
 * M13 A16/A26: the rollback switch affects new roots only. A native session's
 * goal/team state stays readable after the switch, and a newly created root
 * binds legacy. The DSH process itself is not restarted.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

describeM13("M13 unified rollback switch", () => {
  let stub: Server
  let workspace = ""
  let jobIssued = false
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const bodyText = chunks.length ? Buffer.concat(chunks).toString("utf8") : "{}"
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "rollback title" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      if (bodyText.includes("[[M13R:job]]") && !jobIssued) {
        jobIssued = true
        send({
          id: "c",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "rollback_job",
                    type: "function",
                    function: {
                      name: "bash",
                      arguments: JSON.stringify({
                        description: "rollback background job",
                        command: "for i in 1 2 3 4 5 6 7 8 9 10; do echo rollback-$i; sleep 1; done",
                        run_in_background: true,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-rollback-"))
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
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("existing native goal/team survives the switch; a new root binds legacy", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeSessionEngine,
      getRuntimeSessionTools,
      setRuntimeTeamTasksEnabled,
      createRuntimeTeamTask,
      getRuntimeTeamTasks,
      getRuntimeJobs,
      readRuntimeJob,
      killRuntimeJob,
      runtimeGoalAction,
      getRuntimeGoal,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const native = await createRuntimeSession({ directory: workspace, title: "rollback native" })
    await promptRuntimeSession(native.id, [{ type: "text", text: "rollback native seed" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(native.id, true)
    const made = await createRuntimeTeamTask(native.id, {
      subject: "rollback native task",
      description: "must survive the switch",
    })
    expect(made?.live).toBe(true)

    // A background Job must also be part of the coexisting native state.
    await promptRuntimeSession(native.id, [{ type: "text", text: "[[M13R:job]] start" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    let jobs: Array<Record<string, unknown>> = []
    for (let attempt = 0; attempt < 80; attempt++) {
      jobs = (await getRuntimeJobs(native.id))?.jobs ?? []
      if (jobs.length > 0) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(jobs.length).toBeGreaterThan(0)

    await runtimeGoalAction(native.id, {
      action: "create",
      objective: "rollback native goal",
      maxGoalRounds: 1,
    })
    expect(getRuntimeSessionEngine(native.id)).toBe("native")

    // A31 rollback samples: history-only and pending-compensation rows. The
    // active sample is the native session above; the no-existing sample is the
    // new root created after the switch.
    const now = Date.now()
    const seededTasks = [
      { id: "plan-a31-history", session: "ses-a31-history", kind: "plan", status: "succeeded", payload: { phase: "accepted" } },
      { id: "step-a31-history", session: "ses-a31-history", kind: "plan.step", status: "succeeded", payload: { status: "succeeded" } },
      {
        id: "plan-a31-pending",
        session: "ses-a31-pending",
        kind: "plan",
        status: "running",
        payload: { phase: "running", boardPending: [{ taskId: "task-1", operation: "create" }] },
      },
    ]
    const beforeTasks = Database.use((db) => {
      db.insert(RuntimeSessionMapTable)
        .values([
          {
            dsh_session_id: "dsh-a31-history",
            octo_session_id: "ses-a31-history",
            directory: workspace,
            created_at: now,
            updated_at: now,
            migrated: false,
            materialized: true,
            engine: "legacy",
          },
          {
            dsh_session_id: "dsh-a31-pending",
            octo_session_id: "ses-a31-pending",
            directory: workspace,
            created_at: now,
            updated_at: now,
            migrated: false,
            materialized: true,
            engine: "legacy",
          },
        ])
        .run()
      for (const task of seededTasks) {
        db.insert(RuntimeTaskTable)
          .values({
            id: task.id,
            session_id: task.session,
            kind: task.kind,
            status: task.status,
            payload: task.payload,
            created_at: now,
            updated_at: now,
          })
          .run()
      }
      return db.select().from(RuntimeTaskTable).orderBy(RuntimeTaskTable.id).all()
    })
    expect(beforeTasks).toHaveLength(seededTasks.length)

    const previous = process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    try {
      expect(getRuntimeSessionEngine(native.id)).toBe("native")
      const board = await getRuntimeTeamTasks(native.id)
      expect(board?.tasks?.some((task) => task.subject === "rollback native task")).toBe(true)
      const goal = (await getRuntimeGoal(native.id))?.goal as Record<string, unknown> | undefined
      expect(goal?.objective).toBe("rollback native goal")

      const stillJobs = (await getRuntimeJobs(native.id))?.jobs ?? []
      expect(stillJobs.length).toBeGreaterThan(0)
      const jobId = String(stillJobs[0]?.id)
      let jobText = ""
      for (let attempt = 0; attempt < 40; attempt++) {
        const read = await readRuntimeJob(native.id, jobId, 0)
        const raw = read?.read?.text
        jobText = typeof raw === "string" ? raw : ""
        if (jobText.includes("rollback-")) break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(jobText).toContain("rollback-")
      await killRuntimeJob(native.id, jobId)

      // A31: the rollback switch preserves the history-only and pending
      // compensation rows, and does not create a new scheduler row.
      const afterTasks = Database.use((db) =>
        db.select().from(RuntimeTaskTable).orderBy(RuntimeTaskTable.id).all(),
      )
      expect(afterTasks).toEqual(beforeTasks)
      expect(getRuntimeSessionEngine("ses-a31-history")).toBe("legacy")
      expect(getRuntimeSessionEngine("ses-a31-pending")).toBe("legacy")

      const legacy = await createRuntimeSession({ directory: workspace, title: "rollback legacy" })
      expect(getRuntimeSessionEngine(legacy.id)).toBe("legacy")
      await promptRuntimeSession(legacy.id, [{ type: "text", text: "rollback legacy seed" }], {
        route: { provider: "octo-m13", model: "m13-model" },
      })
      const tools = (await getRuntimeSessionTools(legacy.id))?.tools ?? []
      expect(tools).toContain("octo_plan_create")
      expect(tools).not.toContain("get_goal")
      expect(tools).not.toContain("team_task_create")
    } finally {
      process.env.OPENCODE_RUNTIME_NATIVE_AGENT = previous
    }
  }, 600_000)
})
