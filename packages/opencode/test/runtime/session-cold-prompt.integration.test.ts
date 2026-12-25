import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * A persisted session that has no live Agent (for example after the desktop
 * restarts) must still be promptable through the SDK.
 *
 * The product validates the composer's model before it submits. That routing
 * step binds the session to the runtime but must not call
 * `session/select-model`: DSH's control plane would resume the cold session
 * with its own Agent, which the SDK server cannot attach to. The prompt then
 * fails with `already exists` followed by
 * `already owned by an active write handle`.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeCold = DSH_BIN ? describe : describe.skip

const PROVIDER = "octo-cold"
const MODEL = "cold-model"

describeCold("a cold persisted session after a restart", () => {
  let stub: Server
  let workspace = ""
  const requests: string[] = []
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      requests.push(Buffer.concat(chunks).toString("utf8"))
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({
        id: "c",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-cold-prompt-"))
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
          [PROVIDER]: {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Cold",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "cold-key" },
            models: { [MODEL]: { name: "Cold Model" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = PROVIDER
    process.env.OPENCODE_RUNTIME_MODEL = MODEL
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  const idle = async (dshSessionID: string) => {
    const { runtimeForSession } = await import("../../src/runtime/service")
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      const runtime = await runtimeForSession(dshSessionID, workspace)
      const state = await runtime.control.state(dshSessionID).catch(() => undefined)
      if (state && state.running === false && (state.queue ?? []).length === 0) return
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    throw new Error("the turn never went idle")
  }

  const conversations = () =>
    requests.filter(
      (body) => !body.includes("Generate the session title") && !body.includes("Update the session title"),
    )

  test("prompting a cold persisted session does not open it through the control plane", async () => {
    const { createRuntimeSession, selectRuntimeModel, submitRuntimePromptAsync } = await import(
      "../../src/runtime/session-view"
    )
    const { stopRuntime } = await import("../../src/runtime/service")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "cold prompt" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!

    // Materialize the session with a real SDK prompt, then dispose every
    // runtime to reproduce the state after a desktop restart: the DSH log and
    // the product mapping survive, no Agent is live.
    expect(
      await submitRuntimePromptAsync(created.id, [{ type: "text", text: "warm-up" }], {
        route: { provider: PROVIDER, model: MODEL },
      }),
    ).toBe(true)
    await idle(mapping.dshSessionID)
    await stopRuntime()

    // The prompt handler validates the composer's route before submitting.
    await selectRuntimeModel(created.id, { model: { providerID: PROVIDER, modelID: MODEL } })

    // The SDK prompt must lazily resume/create the Agent. Before the fix this
    // control-plane select resumed the session first and the SDK prompt failed
    // with "already exists", followed by "already owned by an active write
    // handle" from the resume fallback.
    expect(
      await submitRuntimePromptAsync(created.id, [{ type: "text", text: "after-restart" }], {
        route: { provider: PROVIDER, model: MODEL },
      }),
    ).toBe(true)
    await idle(mapping.dshSessionID)
    expect(conversations().some((body) => body.includes("after-restart"))).toBe(true)
  }, 300_000)
})
