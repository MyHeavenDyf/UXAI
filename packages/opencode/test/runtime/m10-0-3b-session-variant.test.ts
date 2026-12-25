import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M10-0-3b / AT-14 (second half): the reasoning effort the composer selects must
 * really reach DSH through the host's session layer, and an effort DSH refuses
 * must surface as a diagnosable error instead of a silent drop.
 *
 * Chain under test (the host side only — the bridge/DSH half is covered by
 * `model-bridge-reasoning.test.ts`):
 *   payload.variant → session-view `selectRuntimeModel` → DSH `session/select-model`
 *   → prompt path `runtimeForPrompt(route)` → provider request body.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM10 = DSH_BIN ? describe : describe.skip

const PROVIDER = "octo-m103b"
const MODEL = "reasoner"

describeM10("M10-0-3b: a selected reasoning effort reaches DSH through the session layer", () => {
  let stub: Server
  const requests: Array<Record<string, unknown>> = []
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      requests.push(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {})
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({
        id: "c",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-03b-"))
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
            name: "Octo M10-0-3b",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m10-key" },
            models: {
              [MODEL]: {
                name: "Reasoner",
                reasoning: true,
                variants: { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } },
              },
            },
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

  const conversationRequests = () =>
    requests.filter((request) => {
      const body = JSON.stringify(request)
      return !body.includes("Generate the session title") && !body.includes("Update the session title")
    })

  const idle = async (dshSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      const state = await runtime.control.state(dshSessionID).catch(() => undefined)
      if (state && state.running === false && (state.queue ?? []).length === 0) return
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    throw new Error("the turn never went idle")
  }

  test("an effort selected while the model stays the same reaches the provider request", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync, selectRuntimeModel } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "m10-0-3b effort" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!

    // First turn: no effort selected at all.
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "first" }], {
      route: { provider: PROVIDER, model: MODEL },
    })).toBe(true)
    await idle(mapping.dshSessionID)
    expect(conversationRequests().at(-1)?.reasoning_effort).toBeUndefined()

    // The composer switches only the reasoning effort; the model is unchanged.
    await selectRuntimeModel(created.id, { model: { providerID: PROVIDER, modelID: MODEL }, variant: "high" })

    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "second" }], {
      route: { provider: PROVIDER, model: MODEL },
    })).toBe(true)
    await idle(mapping.dshSessionID)
    // Gap 1: the host never issued session/select-model for the effort.
    // Gap 3: the prompt path re-selected the model without the effort and wiped it.
    expect(conversationRequests().at(-1)?.reasoning_effort).toBe("high")
  }, 300_000)

  test("an effort DSH refuses is a diagnosable error, never a silent drop", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync, selectRuntimeModel } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "m10-0-3b unsupported" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "first" }], {
      route: { provider: PROVIDER, model: MODEL },
    })).toBe(true)
    await idle(mapping.dshSessionID)

    const outcome = await selectRuntimeModel(created.id, {
      model: { providerID: PROVIDER, modelID: MODEL },
      variant: "ultra",
    }).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    // Gap 2: session/model-unavailable used to be swallowed for an explicitly
    // requested effort, so the caller was told the selection succeeded.
    expect(outcome.ok).toBe(false)
    const error = (outcome as { error: Record<string, unknown> }).error
    expect(error.code).toBe("session/reasoning-effort-unavailable")
    expect(String(error.message)).toContain("ultra")
    expect(Array.isArray(error.supported)).toBe(true)
    expect(error.supported as string[]).toContain("high")
    expect(error.provider).toBe(PROVIDER)
    expect(error.model).toBe(MODEL)
  }, 300_000)
})
