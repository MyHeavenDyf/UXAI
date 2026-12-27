import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeM15 = DSH_BIN && NODE_BIN ? describe : describe.skip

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

describeM15("M15 T2.2: a real plugin command is listed and runs in the DSH command plane", () => {
  let root: string
  let workspace: string
  let bundle: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as { model?: string; stream?: boolean }
        const id = "chatcmpl-m15-command"
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        return body.stream
          ? serveChunks(textChunks(id, created, model, "ok"))
          : Response.json({
              id,
              object: "chat.completion",
              created,
              model,
              choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            })
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-command-"))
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
    workspace = await realpath(workspace)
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

    bundle = path.join(root, "m15-command-plugin")
    await mkdir(bundle, { recursive: true })
    await writeFile(
      path.join(bundle, "package.json"),
      JSON.stringify({
        name: "m15-command-plugin",
        version: "1.0.0",
        private: true,
        type: "module",
        exports: { ".": "./index.js" },
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
      }),
    )
    await writeFile(
      path.join(bundle, "index.js"),
      `export const inject = ["commands"]
export function apply(ctx) {
  ctx.commands.register({
    definitionId: "m15-command",
    name: "m15-command",
    description: "M15 test plugin command",
    input: { hint: "<text>" },
    handler: ({ rawInput }) => ({
      kind: "success",
      text: "m15 command handled" + (rawInput ? ": " + rawInput.trim() : ""),
    }),
  })
}
`,
    )
    await writeFile(
      path.join(bundle, "cordis.patch.yml"),
      `- insert:
    - id: m15-command-plugin
      name: 'm15-command-plugin'
      config: {}
`,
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
    process.chdir(previousCwd)
    process.env = previousEnv
  })

  test("sessionCommands returns the native descriptor and the handler writes a command receipt", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    let runtime = await getRuntime()
    const sessionID = "ses_m15_command"
    await runtime.submit(sessionID, [{ type: "text", text: "create the session" }])
    for (let attempt = 0; attempt < 300; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const events = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []) as Array<{ type?: string }>
      if (events.some((event) => event.type === "turn/end")) break
    }

    const installed = (await runtime.control.plugin("install", {
      spec: bundle,
      requestId: "m15-t22-command-install",
      enabled: true,
      expected: { name: "m15-command-plugin", version: "1.0.0" },
    })) as { changed: boolean; application: string; bundle?: string }
    expect(installed.changed).toBe(true)
    expect(["applied", "restart-required"]).toContain(installed.application)
    if (installed.application !== "applied") {
      const { stopRuntime } = await import("../../src/runtime/service")
      await stopRuntime()
      runtime = await getRuntime(workspace, undefined, { explicit: true })
      await runtime.ensureLiveSession(sessionID)
    }

    let commands: Array<{
      name: string
      description: string
      input?: { hint?: string }
      definitionId?: string
    }> = []
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await runtime.control.sessionCommands(sessionID)
      commands = result.commands ?? []
      if (commands.some((command) => command.name === "m15-command")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(commands.some((command) => command.name === "m15-command")).toBe(true)
    expect(commands.find((command) => command.name === "m15-command")).toMatchObject({
      description: "M15 test plugin command",
      input: { hint: "<text>" },
      definitionId: "m15-command",
    })

    const executed = (await runtime.control.command(sessionID, "/m15-command hello world")) as {
      live: boolean
      execution?: { result?: { kind?: string; text?: string } }
    }
    expect(executed.live).toBe(true)
    expect(executed.execution?.result).toMatchObject({
      kind: "success",
      text: "m15 command handled: hello world",
    })
    const events = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []) as Array<{
      type?: string
      data?: unknown
    }>
    expect(events.some((event) => event.type === "command/run")).toBe(true)
    expect(events.some((event) => event.type === "command/done")).toBe(true)
    expect(JSON.stringify(events)).toContain("m15 command handled: hello world")
    expect(
      events.some(
        (event) =>
          event.type === "tool/call" &&
          (event.data as { name?: string } | undefined)?.name === "m15-command",
      ),
    ).toBe(false)

    await runtime.control.plugin("remove", { name: "m15-command-plugin" })
  }, 120_000)
})
