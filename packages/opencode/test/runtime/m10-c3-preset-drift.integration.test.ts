import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ControlPlaneError } from "../../src/runtime/control"

/**
 * M10-C-3 / R-147: the preset drift endpoint against a **live** DSH runtime.
 *
 * The no-runtime half (switch off, nothing started, no side effect) is in
 * `test/server/m10-c3-preset-drift.test.ts`. This file starts a real runtime
 * itself — the endpoint never does — and pins three facts:
 *
 * - `GET /experimental/runtime/preset-drift` answers what the control plane's
 *   `agentPresetDrift()` answers, on both HTTP backends, with no extra field;
 * - `GET /tasks/list` on the control plane is 404 (D-114 removed the route), so
 *   the dead `control.tasks()` client method could only ever fail — the reason
 *   it is gone from `control.ts`.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM10 = DSH_BIN ? describe : describe.skip
const BACKENDS = ["hono", "effect-httpapi"] as const
const PATH = "/experimental/runtime/preset-drift"

const appFor = async (backend: (typeof BACKENDS)[number]) => {
  if (backend === "hono") {
    const { Server: HttpServer } = await import("../../src/server/server")
    return HttpServer.Legacy().app
  }
  const { Flag: FlagModule } = await import("@opencode-ai/core/flag/flag")
  FlagModule.OPENCODE_EXPERIMENTAL_HTTPAPI = true
  const { Server: HttpServer } = await import("../../src/server/server")
  return HttpServer.Default().app
}

describeM10("M10-C-3 preset drift diagnostic against a live runtime", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-drift-"))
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

    await mkdir(path.join(root, "ws"), { recursive: true })
    // The instance middleware resolves the directory header with `realpath`
    // (`AppFileSystem.resolve`), and runtimes are keyed by the directory they
    // were started with — so the test starts its runtime on the same resolved
    // path the endpoint will look it up by.
    workspace = await realpath(path.join(root, "ws"))
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-m10": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M10",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m10-key" },
            models: { "m10-model": { name: "M10 Model" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m10"
    process.env.OPENCODE_RUNTIME_MODEL = "m10-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  /** The runtime the test starts itself; the endpoint only ever observes one. */
  const liveRuntime = async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    return getRuntime(workspace)
  }

  test("the control plane answers the drift probe and GET /tasks/list is 404", async () => {
    const runtime = await liveRuntime()

    // The presets plugin syncs its catalog from the agent bridge; give it a few
    // cycles before asserting the shape.
    let drift: Awaited<ReturnType<typeof runtime.control.agentPresetDrift>> = null
    for (let attempt = 0; attempt < 20; attempt++) {
      drift = await runtime.control.agentPresetDrift()
      if (drift !== null) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(drift).not.toBeNull()
    expect(Object.keys(drift!).sort()).toEqual(["allowlist", "catalog", "missing", "stale"])

    // D-114 removed the route; the dead client method could only ever throw.
    const failure = await runtime.control
      .request("GET", "/tasks/list")
      .then(() => undefined)
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ControlPlaneError)
    expect((failure as ControlPlaneError).status).toBe(404)
  }, 180_000)

  for (const backend of BACKENDS) {
    test(`${backend}: the endpoint reports the live runtime's drift and nothing else`, async () => {
      const runtime = await liveRuntime()
      const direct = await runtime.control.agentPresetDrift()
      expect(direct).not.toBeNull()

      const response = await (await appFor(backend)).request(PATH, {
        headers: { "x-opencode-directory": workspace },
      })

      expect(response.status).toBe(200)
      const body = (await response.json()) as { started: boolean; drift: unknown }
      // Exactly two fields: no handshake token, bridge URL or control-plane URL.
      expect(Object.keys(body).sort()).toEqual(["drift", "started"])
      expect(body.started).toBe(true)
      expect(body.drift).toEqual(direct)
    }, 180_000)
  }
})
