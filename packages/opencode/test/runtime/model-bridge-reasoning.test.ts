import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M10-0-3 / AT-14: the reasoning effort selected in the UI must reach the
 * provider request, or the request must fail with a diagnosable error.
 *
 * Chain under test:
 *   UI variant → session-view `selectRuntimeModel` → DSH `session/select-model`
 *   → DSH `GenerateOptions.reasoningEffort` → plugin `stream()` body
 *   → host `/runtime/model/stream` → `streamText` provider options
 *   → provider request body.
 *
 * The host bridge used to declare `reasoningEffort` only in its request type
 * and never pass it to `streamText`, so a selected effort produced a request
 * body identical to an unselected one.
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-reasoning-test"
const TOKEN = "reasoning-bridge-token"

type Stub = { port: number; close: () => Promise<void>; requests: Array<Record<string, unknown>> }

/** Minimal OpenAI-compatible chat-completions SSE stub that records request bodies. */
async function startStubProvider(): Promise<Stub> {
  const requests: Array<Record<string, unknown>> = []
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}
    requests.push(body)
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
    send({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    send({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
    send({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return { port, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

/** Isolated instance state so the bridge loads OctoAgent's provider stack alone. */
async function createWorkspace(stub: Stub, root: string) {
  const workspace = path.join(root, "ws")
  await mkdir(workspace, { recursive: true })
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: {
        "octo-test": {
          npm: "@ai-sdk/openai-compatible",
          name: "Octo Test",
          options: { baseURL: `http://127.0.0.1:${stub.port}/v1`, apiKey: "test-key" },
          models: {
            reasoner: {
              name: "Reasoner",
              reasoning: true,
              // The product's own variant table: variant id → provider options.
              variants: { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } },
            },
          },
        },
      },
    }),
  )
  return workspace
}

async function isolateInstanceState(root: string) {
  const isolated = path.join(root, "isolated")
  for (const dir of ["data", "config", "state", "cache"]) await mkdir(path.join(isolated, dir), { recursive: true })
  process.env.XDG_DATA_HOME = path.join(isolated, "data")
  process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
  process.env.XDG_STATE_HOME = path.join(isolated, "state")
  process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
  process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
  process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
}

async function createProfileHome() {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-reasoning-"))
  const dshHome = path.join(root, "dsh-home")
  const profile = path.join(dshHome, "profiles", PROFILE)
  const workspace = path.join(root, "ws")
  await mkdir(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
  await mkdir(workspace, { recursive: true })

  await writeFile(
    path.join(profile, "package.json"),
    JSON.stringify(
      {
        name: `dsh-profile-${PROFILE}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
      },
      null,
      2,
    ),
  )
  await writeFile(path.join(profile, "cordis.yml"), "[]\n")
  await writeFile(
    path.join(profile, "cordis.patch.yml"),
    [
      "- insert:",
      "    - id: session-controller",
      "      name: '@deepseek-ai/dsh-api-session-controller'",
      "",
      "    - id: workspace-controller",
      "      name: '@deepseek-ai/dsh-api-workspace-controller'",
      "",
      "    - id: octo-runtime",
      "      name: '@octo-agent-ai/dsh-runtime-plugin'",
      "",
      "    - id: octo-model-bridge",
      "      name: '@octo-agent-ai/dsh-model-bridge-plugin'",
      "",
    ].join("\n"),
  )

  const repoRoot = path.resolve(import.meta.dirname, "../../../..")
  await symlink(
    path.join(repoRoot, "packages", "octo-runtime"),
    path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"),
  )
  await symlink(
    path.join(repoRoot, "packages", "octo-model-bridge"),
    path.join(profile, "node_modules", "@octo-agent-ai", "dsh-model-bridge-plugin"),
  )
  return { root, dshHome, workspace }
}

type Adapter = {
  resolveModel: (provider: string, model: string) => Promise<Record<string, unknown>>
  stream: (options: Record<string, unknown>) => AsyncGenerator<Record<string, unknown>>
}

/** Register the DSH-side plugin against a stub host bridge and return its adapter. */
async function pluginAdapter(base: string): Promise<Adapter> {
  process.env.OCTO_MODEL_BRIDGE_URL = base
  process.env.OCTO_MODEL_BRIDGE_TOKEN = TOKEN
  process.env.OCTO_MODEL_BRIDGE_PROVIDERS = "octo-test"
  const plugin = (await import("../../../octo-model-bridge/index.js")) as {
    apply: (ctx: {
      llm: { registerAdapter: (providers: string[], adapter: Adapter) => void }
      get: (name: string) => unknown
    }) => void
  }
  let captured: Adapter | undefined
  plugin.apply({
    llm: { registerAdapter: (_providers, value) => (captured = value) },
    get: () => undefined,
  })
  if (!captured) throw new Error("the plugin registered no adapter")
  return captured
}

describe("host model bridge: a selected reasoning effort reaches the provider", () => {
  let stub: Stub
  let bridge: { url: string; close: () => Promise<void> }

  const stream = async (body: Record<string, unknown>) => {
    const response = await fetch(`${bridge.url}/runtime/model/stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ provider: "octo-test", model: "reasoner", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], ...body }),
    })
    return { status: response.status, text: await response.text() }
  }

  beforeAll(async () => {
    stub = await startStubProvider()
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-reasoning-host-"))
    await isolateInstanceState(root)
    const workspace = await createWorkspace(stub, root)
    const { startModelBridge } = await import("../../src/runtime/model-bridge")
    bridge = await startModelBridge({ directory: workspace, token: TOKEN })
  }, 180_000)

  afterAll(async () => {
    await bridge?.close()
    await stub?.close()
  })

  test("the provider request body differs once an effort is selected", async () => {
    const before = stub.requests.length
    const baseline = await stream({})
    expect(baseline.status).toBe(200)
    const selected = await stream({ reasoningEffort: "high" })
    expect(selected.status).toBe(200)
    expect(stub.requests.length).toBe(before + 2)

    const plain = stub.requests.at(before) as Record<string, unknown>
    const effort = stub.requests.at(before + 1) as Record<string, unknown>
    // The observable difference AT-14 asks for: an unselected turn carries no
    // effort, a selected turn carries the variant's provider option.
    expect(plain.reasoning_effort).toBeUndefined()
    expect(effort.reasoning_effort).toBe("high")
    expect(JSON.stringify(effort)).not.toBe(JSON.stringify(plain))
  }, 120_000)

  test("an effort the model cannot map is a diagnosable error, never a silent drop", async () => {
    const before = stub.requests.length
    const response = await stream({ reasoningEffort: "ultra" })
    expect(response.status).toBe(400)
    expect(response.text).toContain("ultra")
    expect(response.text).toContain("UNSUPPORTED_REASONING_EFFORT")
    // No provider call was made with the dropped effort.
    expect(stub.requests.length).toBe(before)
  }, 120_000)

  test("the resolved model advertises the host variant ids as DSH efforts", async () => {
    const response = await fetch(`${bridge.url}/runtime/model/resolve?provider=octo-test&model=reasoner`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    const info = (await response.json()) as { reasoningEfforts?: Array<{ id: string; name: string }> }
    const ids = (info.reasoningEfforts ?? []).map((effort) => effort.id)
    // The config variants survive the merge with the provider layer's own
    // reasoning tiers (`ProviderTransform.variants`), so the advertised set is
    // the model's real variant table, not a fixed placeholder.
    expect(ids).toContain("low")
    expect(ids).toContain("high")
    expect(ids).not.toContain("ultra")
    expect(new Set(ids).size).toBe(ids.length)
  }, 60_000)
})

describe("DSH-side plugin: efforts declared to DSH are the host's own", () => {
  let stub: Server
  let base: string
  let resolvePayload: Record<string, unknown>
  const posted: Array<Record<string, unknown>> = []

  beforeAll(async () => {
    stub = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401)
        res.end()
        return
      }
      if (url.pathname === "/runtime/model/catalog") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ providers: [{ id: "octo-test", name: "Octo Test", models: [] }] }))
        return
      }
      if (url.pathname === "/runtime/model/resolve") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(resolvePayload))
        return
      }
      const chunks: Buffer[] = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        posted.push(JSON.parse(Buffer.concat(chunks).toString("utf8")))
        res.writeHead(200, { "content-type": "application/x-ndjson" })
        res.end(JSON.stringify({ type: "finish", reason: { kind: "stop" } }) + "\n")
      })
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`
    resolvePayload = {
      provider: "octo-test",
      id: "reasoner",
      name: "Reasoner",
      inputModalities: ["text"],
      contextWindow: 128_000,
      reasoning: true,
      reasoningEfforts: [
        { id: "low", name: "low" },
        { id: "high", name: "high" },
      ],
    }
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => stub.close(() => resolve()))
    delete process.env.OCTO_MODEL_BRIDGE_URL
    delete process.env.OCTO_MODEL_BRIDGE_TOKEN
    delete process.env.OCTO_MODEL_BRIDGE_PROVIDERS
  })

  test("resolveModel advertises every host variant id", async () => {
    const resolved = (await (await pluginAdapter(base)).resolveModel("octo-test", "reasoner")) as {
      reasoning?: { efforts?: Array<{ id: string; name: string }> }
    }
    expect((resolved.reasoning?.efforts ?? []).map((effort) => effort.id)).toEqual(["low", "high"])
  }, 60_000)

  test("stream forwards the effort DSH selected", async () => {
    const adapter = await pluginAdapter(base)
    for await (const _chunk of adapter.stream({
      provider: "octo-test",
      model: "reasoner",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      reasoningEffort: "high",
    })) {
      // drain
    }
    expect(posted.at(-1)?.reasoningEffort).toBe("high")
  }, 60_000)
})

const describeBridge = DSH_BIN ? describe : describe.skip

describeBridge("AT-14 end to end: UI effort selection changes the provider request", () => {
  let stub: Stub
  let bridge: { url: string; close: () => Promise<void> }
  let runtime: import("../../src/runtime").AgentRuntime
  let paths: Awaited<ReturnType<typeof createProfileHome>>
  const sessionId = `ses_reasoning_${Date.now().toString(36)}`

  beforeAll(async () => {
    stub = await startStubProvider()
    paths = await createProfileHome()
    await isolateInstanceState(paths.root)
    await createWorkspace(stub, paths.root)

    const { startModelBridge } = await import("../../src/runtime/model-bridge")
    bridge = await startModelBridge({ directory: paths.workspace, token: TOKEN })

    const { AgentRuntime } = await import("../../src/runtime")
    runtime = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-test",
      model: "reasoner",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        OCTO_MODEL_BRIDGE_URL: bridge.url,
        OCTO_MODEL_BRIDGE_TOKEN: TOKEN,
        OCTO_MODEL_BRIDGE_PROVIDERS: "octo-test",
      },
    })
  }, 180_000)

  afterAll(async () => {
    await runtime?.dispose()
    await bridge?.close()
    await stub?.close()
  })

  test("selecting an effort through session/select-model changes the next provider request", async () => {
    await runtime.submit(sessionId, [{ type: "text", text: "first turn" }])
    await runtime.wait(sessionId)
    const plain = stub.requests.at(-1) as Record<string, unknown>
    expect(plain.reasoning_effort).toBeUndefined()

    await runtime.control.sessionSelectModel({
      sessionId,
      provider: "octo-test",
      model: "reasoner",
      reasoningEffort: "high",
    })
    await runtime.submit(sessionId, [{ type: "text", text: "second turn" }])
    await runtime.wait(sessionId)
    const selected = stub.requests.at(-1) as Record<string, unknown>
    expect(selected.reasoning_effort).toBe("high")
  }, 180_000)

  test("an effort the model does not declare is rejected, not silently accepted", async () => {
    const outcome = await runtime.control
      .sessionSelectModel({ sessionId, provider: "octo-test", model: "reasoner", reasoningEffort: "ultra" })
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )
    expect(outcome.ok).toBe(false)
    expect(String((outcome as { error: unknown }).error)).toContain("ultra")
  }, 60_000)
})
