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

describeM15("M15 T11: native session permission presets", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  let requestCount = 0

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as ModelRequest
        const id = `chatcmpl-${++requestCount}`
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        const text = body.tools && body.tools.length > 0 ? "ok" : "[]"
        return body.stream
          ? serveChunks(textChunks(id, created, model, text))
          : Response.json({
              id,
              object: "chat.completion",
              created,
              model,
              choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
            })
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t11-"))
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
    process.chdir(previousCwd)
    process.env = previousEnv
  })

  test("the native /permission command switches one live session and leaves another unchanged", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    const waitForTurn = async (sessionID: string) => {
      await runtime.submit(sessionID, [{ type: "text", text: "hello" }])
      for (let attempt = 0; attempt < 300; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        const events = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []) as Array<{ type?: string }>
        if (events.some((event) => event.type === "turn/end")) return
      }
      throw new Error(`session ${sessionID} did not finish its first turn`)
    }

    const a = "ses_m15_perm_a"
    const b = "ses_m15_perm_b"
    await waitForTurn(a)
    await waitForTurn(b)

    const bare = (await runtime.control.command(a, "/permission")) as {
      live: boolean
      execution?: { result?: { kind?: string; text?: string } } | null
    }
    expect(bare.live).toBe(true)
    expect(bare.execution?.result?.kind).toBe("success")
    expect(bare.execution?.result?.text).toContain("current preset workspace-write")
    expect(bare.execution?.result?.text).toContain("read-only")

    const setAReadOnly = (await runtime.control.command(a, "/permission read-only")) as {
      execution?: { result?: { kind?: string; text?: string } } | null
    }
    expect(setAReadOnly.execution?.result?.kind).toBe("success")
    const setB = (await runtime.control.command(b, "/permission read-only")) as {
      execution?: { result?: { kind?: string; text?: string } } | null
    }
    expect(setB.execution?.result?.kind).toBe("success")
    const setA = (await runtime.control.command(a, "/permission workspace-write")) as {
      execution?: { result?: { kind?: string; text?: string } } | null
    }
    expect(setA.execution?.result?.kind).toBe("success")
    expect(setA.execution?.result?.text).toBe("preset workspace-write")

    const aPermission = await runtime.control.projection(a, "permissions")
    const bPermission = await runtime.control.projection(b, "permissions")
    expect((aPermission.values.permissions as { currentValue?: string }).currentValue).toBe("workspace-write")
    expect((bPermission.values.permissions as { currentValue?: string }).currentValue).toBe("read-only")

    const aEvents = ((await runtime.control.events(a, 0, 1000)).events ?? []) as Array<{
      type?: string
      data?: Record<string, unknown>
    }>
    const lastPermission = [...aEvents].reverse().find((event) => event.type === "permission/preset")
    const lastSandbox = [...aEvents].reverse().find((event) => event.type === "sandbox/mode")
    const lastApproval = [...aEvents].reverse().find((event) => event.type === "approval/policy")
    expect(lastPermission?.data?.preset).toBe("workspace-write")
    expect(lastSandbox?.data?.mode).toBe("workspace-write")
    expect(lastApproval?.data?.policy).toBe("ask")
  }, 90_000)
})
