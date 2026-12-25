import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 A08/A22: closing Teams, restarting the runtime, reading the durable
 * historical board while cold, then reopening Teams. The board stays visible
 * read-only and the historical tasks are not lost.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

describeM13("M13 Team close/restart/reopen", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-team-restart-"))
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

  test("the historical board is readable cold and reopening Teams restores its tools", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeTeamTasks,
      setRuntimeTeamTasksEnabled,
      createRuntimeTeamTask,
      getRuntimeSessionTools,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 team restart" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "team restart seed" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    const made = await createRuntimeTeamTask(root.id, {
      subject: "team history survives restart",
      description: "must remain readable when cold",
    })
    expect(made?.live).toBe(true)
    await setRuntimeTeamTasksEnabled(root.id, false)

    await stopRuntime(workspace)
    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })

    const cold = await getRuntimeTeamTasks(root.id)
    expect(cold?.live).toBe(false)
    expect(cold?.source).toBe("projection")
    expect(cold?.enabled).toBe(false)
    expect(cold?.tasks?.some((task) => task.subject === "team history survives restart")).toBe(true)

    await setRuntimeTeamTasksEnabled(root.id, true)
    let tools: string[] = []
    for (let attempt = 0; attempt < 60; attempt++) {
      tools = (await getRuntimeSessionTools(root.id))?.tools ?? []
      if (tools.includes("team_task_create")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(tools).toContain("team_task_create")
    const reopened = await getRuntimeTeamTasks(root.id)
    expect(reopened?.live).toBe(true)
    expect(reopened?.tasks?.some((task) => task.subject === "team history survives restart")).toBe(true)

    await setRuntimeTeamTasksEnabled(root.id, false)
    for (let attempt = 0; attempt < 60; attempt++) {
      tools = (await getRuntimeSessionTools(root.id))?.tools ?? []
      if (!tools.includes("team_task_create")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(tools).not.toContain("team_task_create")
  }, 600_000)
})
