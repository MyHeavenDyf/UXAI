import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Phase 9 resilience evidence: fault injection (kill the runtime mid-turn and
 * recover) and a small stress run (sequential + concurrent turns).
 *
 * The runtime is started directly (not through the service singleton) so this
 * file can restart it on the same `dshHome`.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-resilience-test"
const describeResilience = DSH_BIN ? describe : describe.skip

type Stub = { port: number; close: () => Promise<void>; requests: Array<Record<string, unknown>>; delayMs: () => number }

async function startStubProvider(): Promise<Stub> {
  const requests: Array<Record<string, unknown>> = []
  let delayMs = 0
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    requests.push(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {})
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "resilience OK" } }] })
    send({
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  return {
    port: typeof address === "object" && address ? address.port : 0,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    delayMs: () => delayMs,
    // exposed through a setter on the object to keep the type simple
    ...({ setDelay: (value: number) => (delayMs = value) } as Record<string, unknown>),
  } as Stub & { setDelay: (value: number) => void }
}

describeResilience("runtime resilience: fault injection and stress", () => {
  let stub: Awaited<ReturnType<typeof startStubProvider>>
  let bridge: { url: string; close: () => Promise<void> }
  let paths: { root: string; dshHome: string; workspace: string }
  const startRuntime = async () => {
    const { AgentRuntime } = await import("../../src/runtime")
    return AgentRuntime.start({
      dshBin: DSH_BIN!,
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-resilience",
      model: "resilience-model",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        OCTO_MODEL_BRIDGE_URL: bridge.url,
        OCTO_MODEL_BRIDGE_TOKEN: "resilience-token",
        OCTO_MODEL_BRIDGE_PROVIDERS: "octo-resilience",
      },
    })
  }

  beforeAll(async () => {
    stub = await startStubProvider()
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-resilience-"))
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

    paths = { root, dshHome: path.join(root, "dsh-home"), workspace: path.join(root, "ws") }
    const profile = path.join(paths.dshHome, "profiles", PROFILE)
    await mkdir(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
    await mkdir(paths.workspace, { recursive: true })

    await writeFile(
      path.join(profile, "package.json"),
      JSON.stringify({
        name: `dsh-profile-${PROFILE}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
      }),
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

    await writeFile(
      path.join(paths.workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-resilience": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Resilience",
            options: { baseURL: `http://127.0.0.1:${stub.port}/v1`, apiKey: "resilience-key" },
            models: { "resilience-model": { name: "Resilience Model" } },
          },
        },
      }),
    )

    const { startModelBridge } = await import("../../src/runtime/model-bridge")
    bridge = await startModelBridge({ directory: paths.workspace, token: "resilience-token" })
  }, 180_000)

  afterAll(async () => {
    await bridge?.close()
    await stub?.close()
  })

  test("survives a SIGKILL mid-turn and recovers on a fresh process", async () => {
    const runtime = await startRuntime()
    const sessionId = `ses_kill_${Date.now().toString(36)}`

    // A committed turn first, so the log holds history before the crash.
    await runtime.submit(sessionId, [{ type: "text", text: "before the crash" }])
    await runtime.wait(sessionId)

    // Then a turn that never finishes: the provider stalls and the child dies.
    ;(stub as unknown as { setDelay: (value: number) => void }).setDelay(10_000)
    await runtime.submit(sessionId, [{ type: "text", text: "during the crash" }])
    await new Promise((resolve) => setTimeout(resolve, 700))
    process.kill(runtime.pid!, "SIGKILL")

    const waitError = await runtime.wait(sessionId).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(waitError).toBeDefined()

    // Recovery: a brand new process on the same dshHome still sees the session
    // and its committed history, and accepts new work.
    ;(stub as unknown as { setDelay: (value: number) => void }).setDelay(0)
    const recovered = await startRuntime()
    try {
      const list = await recovered.control.listSessions()
      expect((list.items as Array<{ sessionId: string }>).some((item) => item.sessionId === sessionId)).toBe(true)

      const page = await recovered.control.events(sessionId, 0, 1000)
      const text = JSON.stringify(page.events)
      expect(text).toContain("before the crash")

      await recovered.submit(sessionId, [{ type: "text", text: "after recovery" }])
      await recovered.wait(sessionId)
      const after = await recovered.control.events(sessionId, 0, 1000)
      expect(JSON.stringify(after.events)).toContain("after recovery")
    } finally {
      await recovered.dispose()
    }
  }, 300_000)

  test("accepts concurrent submits on a live session", async () => {
    const runtime = await startRuntime()
    try {
      const sessionId = `ses_race_${Date.now().toString(36)}`
      await runtime.submit(sessionId, [{ type: "text", text: "first" }])
      await runtime.wait(sessionId)

      await Promise.all([
        runtime.submit(sessionId, [{ type: "text", text: "race a" }]),
        runtime.submit(sessionId, [{ type: "text", text: "race b" }]),
      ])
      await runtime.wait(sessionId)

      const page = await runtime.control.events(sessionId, 0, 10_000)
      const text = JSON.stringify(page.events)
      expect(text).toContain("race a")
      expect(text).toContain("race b")
    } finally {
      await runtime.dispose()
    }
  }, 300_000)

  test("resumes a cold session before concurrent submits", async () => {
    const sessionId = `ses_cold_${Date.now().toString(36)}`
    const first = await startRuntime()
    await first.submit(sessionId, [{ type: "text", text: "before restart" }])
    await first.wait(sessionId)
    await first.dispose()

    const runtime = await startRuntime()
    try {
      await Promise.all([
        runtime.submit(sessionId, [{ type: "text", text: "cold a" }]),
        runtime.submit(sessionId, [{ type: "text", text: "cold b" }]),
      ])
      await runtime.wait(sessionId)
      const page = await runtime.control.events(sessionId, 0, 10_000)
      const text = JSON.stringify(page.events)
      expect(text).toContain("before restart")
      expect(text).toContain("cold a")
      expect(text).toContain("cold b")
    } finally {
      await runtime.dispose()
    }
  }, 300_000)

  test("reports an error once the control plane is gone", async () => {
    const runtime = await startRuntime()
    await runtime.dispose()
    const error = await runtime.control.listSessions().then(
      () => undefined,
      (failure: unknown) => failure,
    )
    expect(error).toBeDefined()
  }, 180_000)

  test("runs sequential and concurrent turns without loss", async () => {
    const runtime = await startRuntime()
    try {
      const sequential = `ses_seq_${Date.now().toString(36)}`
      for (let index = 0; index < 12; index++) {
        await runtime.submit(sequential, [{ type: "text", text: `turn ${index}` }])
        await runtime.wait(sequential)
      }
      const page = await runtime.control.events(sequential, 0, 10_000)
      const assistant = (page.events as Array<{ type: string }>).filter((event) => event.type === "assistant/message")
      expect(assistant.length).toBe(12)

      const concurrent = Array.from({ length: 5 }, (_, index) => `ses_par_${index}_${Date.now().toString(36)}`)
      await Promise.all(
        concurrent.map(async (sessionId) => {
          for (let index = 0; index < 3; index++) {
            await runtime.submit(sessionId, [{ type: "text", text: `parallel ${index}` }])
            await runtime.wait(sessionId)
          }
        }),
      )
      for (const sessionId of concurrent) {
        const events = await runtime.control.events(sessionId, 0, 10_000)
        const turns = (events.events as Array<{ type: string }>).filter((event) => event.type === "assistant/message")
        expect(turns.length).toBe(3)
      }
    } finally {
      await runtime.dispose()
    }
  }, 300_000)
})
