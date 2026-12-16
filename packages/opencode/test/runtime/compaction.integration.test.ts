import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-compaction-test"

async function startStubProvider(): Promise<{ port: number; close: () => Promise<void>; requests: Array<Record<string, unknown>> }> {
  const requests: Array<Record<string, unknown>> = []
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}
    requests.push(body)
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "summary text" } }] })
    send({
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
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
  }
}

const describeCompaction = DSH_BIN ? describe : describe.skip

describeCompaction("compaction in the DSH runtime", () => {
  let stub: Awaited<ReturnType<typeof startStubProvider>>
  let bridge: { url: string; close: () => Promise<void> }
  let runtime: import("../../src/runtime").AgentRuntime
  let paths: { root: string; dshHome: string; workspace: string }
  const sessionId = `ses_compact_${Date.now().toString(36)}`

  beforeAll(async () => {
    stub = await startStubProvider()
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-compact-"))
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
    await symlink(path.join(repoRoot, "packages", "octo-runtime"), path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))
    await symlink(
      path.join(repoRoot, "packages", "octo-model-bridge"),
      path.join(profile, "node_modules", "@octo-agent-ai", "dsh-model-bridge-plugin"),
    )

    await writeFile(
      path.join(paths.workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-compact": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Compact",
            options: { baseURL: `http://127.0.0.1:${stub.port}/v1`, apiKey: "compact-key" },
            models: { "compact-model": { name: "Compact Model" } },
          },
        },
      }),
    )

    const { startModelBridge } = await import("../../src/runtime/model-bridge")
    bridge = await startModelBridge({ directory: paths.workspace, token: "compact-token" })

    const { AgentRuntime } = await import("../../src/runtime")
    runtime = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-compact",
      model: "compact-model",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        OCTO_MODEL_BRIDGE_URL: bridge.url,
        OCTO_MODEL_BRIDGE_TOKEN: "compact-token",
        OCTO_MODEL_BRIDGE_PROVIDERS: "octo-compact",
      },
    })
  }, 180_000)

  afterAll(async () => {
    await runtime?.dispose()
    await bridge?.close()
    await stub?.close()
  })

  test("manual /compact writes the durable compaction lifecycle", async () => {
    for (const text of ["first turn", "second turn", "third turn"]) {
      await runtime.submit(sessionId, [{ type: "text", text }])
      await runtime.wait(sessionId)
    }

    const result = await runtime.query(sessionId, [{ type: "text", text: "/compact" }])
    expect(result.kind).toBe("command")

    await new Promise((resolve) => setTimeout(resolve, 3000))

    const page = await runtime.control.events(sessionId, 0, 500)
    const events = page.events as Array<{ type: string; data?: Record<string, unknown>; surfaceOp?: unknown }>
    const types = events.map((event) => event.type)

    expect(types).toContain("compaction/start")
    expect(types).toContain("compaction/summary")
    expect(types).toContain("compaction/end")

    const summary = events.find((event) => event.type === "compaction/summary")
    expect(summary?.data?.["summary"]).toBeDefined()

    const replacement = events.find(
      (event) => event.type === "user/message" && typeof event.surfaceOp === "object" && event.surfaceOp !== null,
    )
    expect(replacement).toBeDefined()
    expect(replacement?.surfaceOp).toMatchObject({ op: "replace" })
  }, 240_000)
})
