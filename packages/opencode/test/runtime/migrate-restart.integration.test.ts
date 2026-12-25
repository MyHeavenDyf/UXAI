import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M10 triage: a session imported by `migrateSessionToDsh` must stay usable after
 * a runtime restart.
 *
 * DSH validates the stored log on every read. A log whose first surface event is
 * not a `system/message` has no protected first surface head, so the first
 * `system/message` DSH itself appends (the system prompt of the next turn) makes
 * the stored log unreadable on the following read:
 * `stored log is corrupt: SessionFormatError: system/message requires a protected
 * first surface head`.
 *
 * No mocks: a real DSH child process, the real product migrator and a local stub
 * provider are used. All data lives in a temporary directory.
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROVIDER = "octo-migrate-restart"
const MODEL = "migrate-restart-model"
const SURFACE_TYPES = new Set(["system/message", "developer/message", "user/message", "assistant/message", "tool/result"])

const describeMigration = DSH_BIN ? describe : describe.skip

describeMigration("migrated sessions across runtime restarts", () => {
  let root: string
  let workspace: string
  let stub: Server
  let sessionId: string
  let richSessionId: string
  let productSessionId: string

  // The suite runs every file in one process: these variables configure the
  // runtime for every later file unless they are restored (`routes.test.ts`
  // asserts the "switch on but unconfigured" path and fails when a DSH binary
  // is left in the environment).
  const injectedKeys = [
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "OPENCODE_TEST_HOME",
    "OPENCODE_DB",
    "OPENCODE_RUNTIME",
    "OPENCODE_RUNTIME_DSH_BIN",
    "OPENCODE_RUNTIME_DSH_HOME",
    "OPENCODE_RUNTIME_PROFILE",
    "OPENCODE_RUNTIME_NODE_BIN",
  ] as const
  const previousEnv = new Map<string, string | undefined>()

  beforeAll(async () => {
    for (const key of injectedKeys) previousEnv.set(key, process.env[key])
    root = await mkdtemp(path.join(os.tmpdir(), "octo-migrate-restart-"))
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
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo-migrate-restart"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"

    stub = createServer(async (req, res) => {
      for await (const _chunk of req) void _chunk
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({
        id: "c",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const stubPort = (stub.address() as { port: number }).port

    await mkdir(path.join(root, "ws"), { recursive: true })
    workspace = await realpath(path.join(root, "ws"))
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        model: `${PROVIDER}/${MODEL}`,
        provider: {
          [PROVIDER]: {
            npm: "@ai-sdk/openai-compatible",
            name: "Migrate Restart Stub",
            options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "migrate-restart-key" },
            models: { [MODEL]: { name: "Migrate Restart Model" } },
          },
        },
      }),
    )

    const stamp = Date.now().toString(36)
    sessionId = `ses_mig_restart_${stamp}`
    richSessionId = `ses_mig_restart_rich_${stamp}`

    // Seed two OctoAgent-shaped histories directly in the isolated database:
    // ① a minimal synthetic one (one user + one assistant turn) and ② a richer
    // one (two turns, a tool call, a reasoning part and a file part).
    const { Database } = await import("@/storage/db")
    Database.use((db) => {
      const raw = (db as unknown as { $client: { run: (sql: string, params?: unknown[]) => unknown } }).$client
      raw.run(`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)`, [
        "legacy-project",
        workspace,
        1,
        1,
        "[]",
      ])
      const insertSession = (id: string, title: string, created: number) =>
        raw.run(
          `INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, "legacy-project", "legacy", workspace, title, "old", "octo_make", created, created + 1000],
        )
      const insertMessage = (id: string, owner: string, created: number, data: Record<string, unknown>) =>
        raw.run(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`, [
          id,
          owner,
          created,
          created,
          JSON.stringify(data),
        ])
      const insertPart = (id: string, message: string, owner: string, created: number, data: Record<string, unknown>) =>
        raw.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`, [
          id,
          message,
          owner,
          created,
          created,
          JSON.stringify(data),
        ])

      insertSession(sessionId, "历史会话", 1000)
      insertMessage("msg_user_1", sessionId, 1000, { role: "user", time: { created: 1000 } })
      insertPart("prt_user_1", "msg_user_1", sessionId, 1000, { type: "text", text: "历史问题" })
      insertMessage("msg_asst_1", sessionId, 1100, {
        role: "assistant",
        time: { created: 1100 },
        providerID: "octo-test",
        modelID: "test-model",
      })
      insertPart("prt_asst_1", "msg_asst_1", sessionId, 1100, { type: "text", text: "历史回答" })

      insertSession(richSessionId, "更真实的历史会话", 2000)
      insertMessage("msg_r_user_1", richSessionId, 2000, { role: "user", time: { created: 2000 } })
      insertPart("prt_r_user_1", "msg_r_user_1", richSessionId, 2000, { type: "text", text: "读取 a.txt" })
      insertPart("prt_r_user_2", "msg_r_user_1", richSessionId, 2001, {
        type: "file",
        mime: "text/plain",
        filename: "a.txt",
        url: "data:text/plain;base64,YQ==",
      })
      insertMessage("msg_r_asst_1", richSessionId, 2100, {
        role: "assistant",
        time: { created: 2100 },
        providerID: "octo-test",
        modelID: "test-model",
      })
      insertPart("prt_r_asst_1", "msg_r_asst_1", richSessionId, 2100, { type: "reasoning", text: "先读文件" })
      insertPart("prt_r_asst_2", "msg_r_asst_1", richSessionId, 2110, {
        type: "tool",
        tool: "read",
        callID: "call_legacy_1",
        state: { status: "completed", input: { filePath: "a.txt" }, output: "file contents" },
      })
      insertMessage("msg_r_user_2", richSessionId, 2200, { role: "user", time: { created: 2200 } })
      insertPart("prt_r_user_3", "msg_r_user_2", richSessionId, 2200, { type: "text", text: "再总结一下" })
      insertMessage("msg_r_asst_2", richSessionId, 2300, {
        role: "assistant",
        time: { created: 2300 },
        providerID: "octo-test",
        modelID: "test-model",
      })
      insertPart("prt_r_asst_3", "msg_r_asst_2", richSessionId, 2300, { type: "text", text: "总结完成" })
    })
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    await new Promise<void>((resolve) => stub.close(() => resolve()))
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  /** One "restart the runtime, then send a turn" cycle; returns the failure text or "ok". */
  const restartAndPrompt = async (dshSessionID: string, text: string) => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime(workspace)
    const cold = await getRuntime(workspace, { provider: PROVIDER, model: MODEL }, { explicit: true })
    try {
      await cold.submit(dshSessionID, [{ type: "text", text }])
      await cold.wait(dshSessionID)
      return "ok"
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  test("a migrated session still takes turns after every runtime restart", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { migrateSessionToDsh } = await import("../../src/runtime/migrate-session")
    const { SessionID } = await import("@/session/schema")

    const runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
    const migrated = await migrateSessionToDsh(runtime.control, SessionID.make(sessionId))
    expect(migrated.dshSessionID).toBe(sessionId)
    expect(migrated.turns).toBe(1)

    // The migrated log must open its surface with a `system/message`, or DSH has
    // no protected first surface head to protect.
    const page = await runtime.control.events(migrated.dshSessionID, 0, 200)
    const surface = (page.events as Array<{ type: string }>)
      .map((event) => event.type)
      .filter((type) => SURFACE_TYPES.has(type))
    expect(surface[0]).toBe("system/message")
    expect(surface).toContain("user/message")
    expect(surface).toContain("assistant/message")

    const outcome: string[] = []
    for (let cycle = 0; cycle < 3; cycle++) {
      outcome.push(await restartAndPrompt(migrated.dshSessionID, `restart ${cycle}`))
    }
    expect(outcome).toEqual(["ok", "ok", "ok"])
  }, 600_000)

  test("a richer migrated session (tool call, reasoning, file part) survives restarts too", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { migrateSessionToDsh } = await import("../../src/runtime/migrate-session")
    const { SessionID } = await import("@/session/schema")

    const runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
    const migrated = await migrateSessionToDsh(runtime.control, SessionID.make(richSessionId))
    expect(migrated.dshSessionID).toBe(richSessionId)
    expect(migrated.turns).toBe(2)

    const outcome: string[] = []
    for (let cycle = 0; cycle < 3; cycle++) {
      outcome.push(await restartAndPrompt(migrated.dshSessionID, `rich restart ${cycle}`))
    }
    expect(outcome).toEqual(["ok", "ok", "ok"])
  }, 600_000)

  test("control: a product-created session takes turns after every runtime restart", async () => {
    const { createRuntimeSession } = await import("../../src/runtime/session-view")
    const product = await createRuntimeSession({ directory: workspace, title: "control" })
    productSessionId = product.id

    const outcome: string[] = []
    for (let cycle = 0; cycle < 3; cycle++) {
      outcome.push(await restartAndPrompt(productSessionId, `control ${cycle}`))
    }
    expect(outcome).toEqual(["ok", "ok", "ok"])
  }, 600_000)
})
