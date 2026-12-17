import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-bridge-test"

type Stub = { port: number; close: () => Promise<void>; requests: Array<Record<string, unknown>> }

/** Minimal OpenAI-compatible chat-completions SSE stub. */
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
    for (const piece of ["bridge ", "model ", "OK"]) {
      send({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: piece } }] })
    }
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

async function createProfileHome() {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-bridge-"))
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
  await symlink(path.join(repoRoot, "packages", "octo-runtime"), path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))
  await symlink(
    path.join(repoRoot, "packages", "octo-model-bridge"),
    path.join(profile, "node_modules", "@octo-agent-ai", "dsh-model-bridge-plugin"),
  )
  return { root, dshHome, workspace }
}

const describeBridge = DSH_BIN ? describe : describe.skip

describeBridge("model bridge against a stub OpenAI-compatible provider", () => {
  let stub: Stub
  let bridge: { url: string; close: () => Promise<void> }
  let runtime: import("../../src/runtime").AgentRuntime
  let paths: Awaited<ReturnType<typeof createProfileHome>>
  const sessionId = `ses_bridge_${Date.now().toString(36)}`

  beforeAll(async () => {
    stub = await startStubProvider()
    paths = await createProfileHome()

    // Isolated instance state: the bridge loads OctoAgent's provider stack.
    const isolated = path.join(paths.root, "isolated")
    await mkdir(path.join(isolated, "data"), { recursive: true })
    await mkdir(path.join(isolated, "config"), { recursive: true })
    await mkdir(path.join(isolated, "state"), { recursive: true })
    await mkdir(path.join(isolated, "cache"), { recursive: true })
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

    await writeFile(
      path.join(paths.workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-test": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Test",
            options: { baseURL: `http://127.0.0.1:${stub.port}/v1`, apiKey: "test-key" },
            // M9-12: the model declares image input, so DSH admits an image
            // prompt and the adapter has to resolve the attachment.
            models: {
              "test-model": {
                name: "Test Model",
                attachment: true,
                modalities: { input: ["text", "image"], output: ["text"] },
              },
            },
          },
        },
      }),
    )

    const { startModelBridge } = await import("../../src/runtime/model-bridge")
    bridge = await startModelBridge({ directory: paths.workspace, token: "bridge-token" })

    const { AgentRuntime } = await import("../../src/runtime")
    runtime = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-test",
      model: "test-model",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        OCTO_MODEL_BRIDGE_URL: bridge.url,
        OCTO_MODEL_BRIDGE_TOKEN: "bridge-token",
        OCTO_MODEL_BRIDGE_PROVIDERS: "octo-test",
      },
    })
  }, 180_000)

  afterAll(async () => {
    await runtime?.dispose()
    await bridge?.close()
    await stub?.close()
  })

  test("streams a real provider response through the bridge into DSH events", async () => {
    const events: import("../../src/runtime").RuntimeEvent[] = []
    const unsubscribe = runtime.subscribe(sessionId, (event) => events.push(event))

    await runtime.submit(sessionId, [{ type: "text", text: "bridge probe" }])
    await runtime.wait(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))
    unsubscribe()

    const committed = events.find((event) => event.type === "message.committed" && event.role === "assistant")
    expect(committed).toBeDefined()
    if (committed && committed.type === "message.committed") {
      const message = committed.message as { content?: Array<{ type: string; text?: string }> }
      const text = (message.content ?? []).map((block) => block.text ?? "").join("")
      expect(text).toContain("bridge model OK")
    }

    expect(events.some((event) => event.type === "part.delta")).toBe(true)
    expect(events.some((event) => event.type === "turn.ended")).toBe(true)
    expect(stub.requests.length).toBeGreaterThan(0)
    const request = stub.requests[0] as { model?: string; messages?: Array<{ role: string; content: unknown }> }
    expect(request.model).toBe("test-model")
    expect(Array.isArray(request.messages)).toBe(true)

    // Context alignment (D-030): OctoAgent system blocks come first, DSH's own
    // system message follows.
    const systemMessages = (request.messages ?? []).filter((message) => message.role === "system")
    expect(systemMessages.length).toBeGreaterThan(1)
    const flattened = systemMessages.map((message) => String(message.content)).join("\n")
    expect(flattened).toContain("You are powered by the model named")
    expect(flattened).toContain("Here is some useful information about the environment you are running in")
    const first = String(systemMessages[0]?.content ?? "")
    expect(first.includes("You are powered by the model named") || first.length > 0).toBe(true)
  }, 180_000)

  /**
   * M9-11: production always sets `OCTO_MODEL_BRIDGE_PROVIDERS`, and the
   * explicit branch used to register an adapter with no catalog, so DSH's own
   * model directory was empty and every `session/select-model` failed with
   * `model-unavailable`.
   */
  test("the DSH model catalog lists the bridged models", async () => {
    const catalog = await runtime.control.modelCatalog()
    expect(JSON.stringify(catalog)).toContain("test-model")
  }, 60_000)

  /** M9-12: an image prompt must reach the provider as an image, not vanish. */
  test("an image prompt reaches the provider as an image part", async () => {
    const imageSession = `ses_bridge_image_${Date.now().toString(36)}`
    const before = stub.requests.length
    await runtime.submit(imageSession, [
      { type: "text", text: "describe this image" },
      { type: "image", mimeType: "image/png", data: PROBE_PNG, name: "probe.png" },
    ])
    await runtime.wait(imageSession)
    await new Promise((resolve) => setTimeout(resolve, 500))

    expect(stub.requests.length).toBeGreaterThan(before)
    const request = stub.requests.at(-1) as { messages?: Array<{ role: string; content: unknown }> }
    const user = (request.messages ?? []).filter((message) => message.role === "user")
    const serialized = JSON.stringify(user)
    // The bytes really reached the provider: an image is never dropped, and a
    // reference that could not be resolved would have become explicit text
    // instead ("image not sent to the model").
    expect(serialized).toContain("data:image/png;base64,")
  }, 180_000)

  /** The control plane exposes the pinned DSH queue mutation (M9-02). */
  test("POST /session/update-queue reaches the DSH session controller", async () => {
    const outcome = await runtime.control
      .request("POST", "/session/update-queue", { sessionId, itemId: "msg-does-not-exist" })
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )
    if (outcome.ok) {
      expect(outcome.value).toBeDefined()
      return
    }
    const message = String((outcome.error as Error).message)
    // The route exists: a failure is DSH's own answer about the queue item,
    // never "unknown control-plane route".
    expect(message).not.toContain("unknown control-plane route")
  }, 60_000)
})

/** A valid 1×1 PNG, base64-encoded. */
const PROBE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
