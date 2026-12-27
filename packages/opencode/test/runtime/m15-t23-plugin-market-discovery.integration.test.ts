import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeM15 = DSH_BIN && NODE_BIN ? describe : describe.skip

type ModelRequest = {
  model?: string
  stream?: boolean
  tools?: Array<{ function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown }>
}

const textChunks = (id: string, created: number, model: string, text: string) => [
  {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  },
  { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
]

const toolChunks = (id: string, created: number, model: string, name: string, args: unknown) => [
  {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              index: 0,
              id: "call_plugin_market_1",
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  },
  { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
]

const serveChunks = (chunks: unknown[]) => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
  return new Response(stream, { headers: { "content-type": "text/event-stream" } })
}

const contentText = (content: unknown) => {
  if (typeof content === "string") return content
  try {
    return JSON.stringify(content)
  } catch {
    return String(content)
  }
}

describeM15("M15 T2.3: a model-driven plugin_market discovery reaches the native index", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  let indexServer: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  const requests: Array<{ hasPluginMarket: boolean; toolResultText?: string }> = []

  beforeAll(async () => {
    indexServer = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/index.json") return new Response("not found", { status: 404 })
        return Response.json({
          format: 1,
          title: "M15 Test Market",
          metadata: { categories: {}, labels: {}, sortKeys: {} },
          plugins: [
            {
              name: "m15-market-bundle",
              title: "M15 Market Bundle",
              description: "A local test market entry",
              metadata: { keywords: [], labels: [], sortKeys: {} },
              versions: [
                {
                  version: "1.0.0",
                  publishTimestamp: 1700000000,
                  source: { type: "npm" },
                  engines: {},
                },
              ],
            },
          ],
        })
      },
    })
    const indexURL = `http://127.0.0.1:${indexServer.port ?? 0}/index.json`

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as ModelRequest
        const id = `chatcmpl-${requests.length + 1}`
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        const hasPluginMarket = body.tools?.some((tool) => tool.function?.name === "plugin_market") ?? false
        const lastRole = body.messages?.at(-1)?.role
        const lastTool = body.messages?.at(-1)
        const toolResultText =
          lastRole === "tool" && lastTool !== undefined ? contentText(lastTool.content) : undefined
        requests.push({
          hasPluginMarket,
          ...(toolResultText === undefined ? {} : { toolResultText }),
        })
        if (!hasPluginMarket) return serveChunks(textChunks(id, created, model, "title"))
        if (lastRole !== "tool") {
          return serveChunks(
            toolChunks(id, created, model, "plugin_market", {
              action: "list_plugins",
              target: indexURL,
            }),
          )
        }
        return serveChunks(textChunks(id, created, model, "market checked"))
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t23-discovery-"))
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
          "octo-test": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Test",
            options: { baseURL, apiKey: "test-key" },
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

    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = NODE_BIN!
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-test"
    process.env.OPENCODE_RUNTIME_MODEL = "test-model"
    process.env.PATH = `${path.dirname(NODE_BIN!)}:/usr/local/bin:/usr/bin:/bin`
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    await server?.stop(true).catch(() => {})
    await indexServer?.stop(true).catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
  })

  test("plugin_market list_plugins records the native index install target", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const indexURL = `http://127.0.0.1:${indexServer.port ?? 0}/index.json`
    await runtime.control.plugin("market-set-indexes", { urls: [indexURL] })

    let listError: unknown
    let ready = false
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const indexes = (await runtime.control.plugin("market-list-indexes")) as {
          indexes: Array<{ url: string; error?: string }>
        }
        const entry = indexes.indexes.find((index) => index.url === indexURL)
        if (entry?.error) {
          throw new Error(entry.error)
        }
        if (entry) {
          ready = true
          break
        }
      } catch (error) {
        listError = error
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    if (!ready) throw listError

    const sessionID = "ses_m15_market_discovery"
    await runtime.submit(sessionID, [{ type: "text", text: "list the configured market plugins" }])
    for (let attempt = 0; attempt < 300; attempt++) {
      if (requests.some((request) => request.toolResultText?.includes("m15-market-bundle"))) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(requests.some((request) => request.hasPluginMarket)).toBe(true)
    const result = requests.find((request) => request.toolResultText?.includes("m15-market-bundle"))
    expect(result).toBeDefined()
    expect(result?.toolResultText).toContain("m15-market-bundle@1.0.0")
    const events = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []) as Array<{
      type?: string
      data?: unknown
    }>
    expect(
      events.some(
        (event) =>
          event.type === "tool/call" &&
          (event.data as { name?: string } | undefined)?.name === "plugin_market",
      ),
    ).toBe(true)
  }, 120_000)
})
