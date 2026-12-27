import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { PermissionID } from "../../src/permission/schema"

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeM15 = DSH_BIN && NODE_BIN ? describe : describe.skip

type ModelRequest = {
  model?: string
  stream?: boolean
  tools?: Array<{ function?: { name?: string } }>
  messages?: Array<{ role?: string }>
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
              id: "call_plugin_install_1",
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

describeM15("M15 T2.3: a model-driven plugin_manager install waits for the native approval", () => {
  let root: string
  let workspace: string
  let bundle: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  const requests: Array<{ hasPluginManager: boolean; hasToolResult: boolean }> = []
  let dshSessionID: string
  const octoSessionID = "ses_m15_plugin_dialog"

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as ModelRequest
        const id = `chatcmpl-${requests.length + 1}`
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        const hasPluginManager =
          body.tools?.some((tool) => tool.function?.name === "plugin_manager") ?? false
        const hasToolResult = body.messages?.some((message) => message.role === "tool") ?? false
        requests.push({ hasPluginManager, hasToolResult })
        if (!hasPluginManager) return serveChunks(textChunks(id, created, model, "title"))
        if (body.messages?.at(-1)?.role !== "tool") {
          return serveChunks(
            toolChunks(id, created, model, "plugin_manager", {
              action: "install_bundle",
              target: bundle,
              enabled: true,
            }),
          )
        }
        return serveChunks(textChunks(id, created, model, "plugin handled"))
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t23-dialog-"))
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

    bundle = path.join(root, "m15-dialog-bundle")
    await mkdir(bundle, { recursive: true })
    await writeFile(
      path.join(bundle, "package.json"),
      JSON.stringify({
        name: "m15-dialog-bundle",
        version: "1.0.0",
        description: "M15 dialog bundle",
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
      }),
    )
    await writeFile(path.join(bundle, "cordis.patch.yml"), "[]\n")

    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = NODE_BIN!
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-test"
    process.env.OPENCODE_RUNTIME_MODEL = "test-model"
    process.env.PATH = `${path.dirname(NODE_BIN!)}:/usr/local/bin:/usr/bin:/bin`

    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    await server?.stop(true).catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
  })

  const listPending = async () => {
    const { Effect } = await import("effect")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { Permission } = await import("../../src/permission")
    return WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const permission = yield* Permission.Service
            return yield* permission.list()
          }),
        ),
    })
  }

  const reply = async (requestID: PermissionID, decision: "once" | "reject") => {
    const { Effect } = await import("effect")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { Permission } = await import("../../src/permission")
    await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const permission = yield* Permission.Service
            yield* permission.reply({ requestID, reply: decision })
          }),
        ),
    })
  }

  test("rejecting the native approval leaves the profile unchanged; allowing it installs once", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const runtime = await getRuntime()
    dshSessionID = `m15-dialog-dsh-${Date.now()}`
    RuntimeSessionMap.upsert({
      dshSessionID,
      octoSessionID,
      directory: workspace,
      agent: "octo_make",
      migrated: false,
    })

    await runtime.submit(dshSessionID, [{ type: "text", text: "install the dialog test bundle" }])

    let pending = await listPending()
    for (let attempt = 0; attempt < 200 && pending.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      pending = await listPending()
    }
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({
      permission: "plugin_manager",
      patterns: ["plugin_manager"],
    })
    expect(String(pending[0]!.metadata?.reason ?? "")).toContain("install_bundle")
    expect(String(pending[0]!.metadata?.reason ?? "")).toContain(bundle)

    await reply(pending[0]!.id, "reject")
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (requests.some((request) => request.hasToolResult)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(requests.some((request) => request.hasPluginManager)).toBe(true)
    expect(requests.some((request) => request.hasToolResult)).toBe(true)

    const afterReject = (await runtime.control.plugin("list-bundles")) as {
      bundles: Array<{ name: string }>
    }
    expect(afterReject.bundles.map((entry) => entry.name)).not.toContain("m15-dialog-bundle")

    await runtime.submit(dshSessionID, [{ type: "text", text: "install the dialog test bundle again" }])
    pending = await listPending()
    for (let attempt = 0; attempt < 200 && pending.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      pending = await listPending()
    }
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ permission: "plugin_manager", patterns: ["plugin_manager"] })
    await reply(pending[0]!.id, "once")

    let installed = false
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const bundles = (await runtime.control.plugin("list-bundles")) as {
        bundles: Array<{ name: string }>
      }
      if (bundles.bundles.some((entry) => entry.name === "m15-dialog-bundle")) {
        installed = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(installed).toBe(true)

    const events = ((await runtime.control.events(dshSessionID, 0, 1000)).events ?? []) as Array<{
      type?: string
      data?: unknown
    }>
    expect(
      events.some(
        (event) =>
          event.type === "tool/call" &&
          (event.data as { name?: string } | undefined)?.name === "plugin_manager",
      ),
    ).toBe(true)

    const removed = (await runtime.control.plugin("remove", { name: "m15-dialog-bundle" })) as {
      changed: boolean
    }
    expect(removed.changed).toBe(true)
  }, 180_000)
})
