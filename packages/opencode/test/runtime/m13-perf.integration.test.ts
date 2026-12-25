import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 performance probe. It records the per-agent tool surface for the native
 * and legacy engines and a 30-sample history-read latency. The model is a
 * local stub; this is a backend probe, not a replacement for the UI P95 study.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

describeM13("M13 performance probe", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    stub = createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain
      }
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

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-perf-"))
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

  test("records per-engine tool counts and 30 history reads", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeSessionTools,
      getRuntimeSessionMessages,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const native = await createRuntimeSession({ directory: workspace, title: "perf native" })
    await promptRuntimeSession(native.id, [{ type: "text", text: "perf native seed" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    const nativeTools = (await getRuntimeSessionTools(native.id))?.tools ?? []

    const previousNative = process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    const legacy = await createRuntimeSession({ directory: workspace, title: "perf legacy" })
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = previousNative
    await promptRuntimeSession(legacy.id, [{ type: "text", text: "perf legacy seed" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    const legacyTools = (await getRuntimeSessionTools(legacy.id))?.tools ?? []

    console.log(
      "M13_TOOL_COMPARE",
      JSON.stringify({
        nativeCount: nativeTools.length,
        legacyCount: legacyTools.length,
        native: nativeTools,
        legacy: legacyTools,
      }),
    )

    // Warm the projection, then measure 30 reads of a short history.
    await getRuntimeSessionMessages(native.id)
    const samples: number[] = []
    for (let index = 0; index < 30; index++) {
      const started = performance.now()
      await getRuntimeSessionMessages(native.id)
      samples.push(performance.now() - started)
    }
    samples.sort((a, b) => a - b)
    const p95 = samples[Math.max(0, Math.ceil(samples.length * 0.95) - 1)] ?? 0
    console.log("M13_HISTORY_READ_30", JSON.stringify({ p50: samples[14], p95, samples: samples.length }))

    expect(nativeTools).toContain("get_goal")
    expect(nativeTools).not.toContain("octo_plan_create")
    expect(legacyTools).toContain("octo_plan_create")
    expect(legacyTools).not.toContain("get_goal")
    expect(p95).toBeGreaterThanOrEqual(0)
  }, 600_000)
})
