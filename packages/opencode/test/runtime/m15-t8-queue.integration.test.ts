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

describeM15("M15 T8: native queue actions", () => {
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
        const tools = body.tools && body.tools.length > 0
        // Keep the first run busy long enough to enqueue and act on follow-ups.
        if (tools) await new Promise((resolve) => setTimeout(resolve, 3_000))
        const text = tools ? "ok" : "[]"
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

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t8-"))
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

  test("two queued follow-ups can be edited, steered and retained across stop, then removed", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace, undefined, { explicit: true })
    const sessionID = "ses_m15_queue"
    const inbox = async () => {
      const projection = await runtime.control.projection(sessionID, "inbox")
      const value = projection.values.inbox as
        | {
            "next-turn"?: Array<{ id: string; content: Array<{ type?: string; text?: string }> }>
            "next-step"?: Array<{ id: string; content: Array<{ type?: string; text?: string }> }>
          }
        | undefined
      const textOf = (item: { content: Array<{ type?: string; text?: string }> }) =>
        item.content.find((block) => block.type === "text")?.text
      return {
        nextTurn: (value?.["next-turn"] ?? []).map((item) => ({ id: item.id, text: textOf(item) })),
        nextStep: (value?.["next-step"] ?? []).map((item) => ({ id: item.id, text: textOf(item) })),
      }
    }

    await runtime.submit(sessionID, [{ type: "text", text: "first" }])
    await new Promise((resolve) => setTimeout(resolve, 200))
    const second = await runtime.submit(sessionID, [{ type: "text", text: "second" }])
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await inbox()).nextTurn.some((item) => item.id === second.messageId)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect((await inbox()).nextTurn).toEqual([{ id: second.messageId, text: "second" }])

    await runtime.control.queueAction(sessionID, second.messageId, { kind: "edit", text: "second edited" })
    expect((await inbox()).nextTurn).toEqual([{ id: second.messageId, text: "second edited" }])

    const third = await runtime.submit(sessionID, [{ type: "text", text: "third" }])
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await inbox()).nextTurn.length === 2) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect((await inbox()).nextTurn).toEqual([
      { id: second.messageId, text: "second edited" },
      { id: third.messageId, text: "third" },
    ])
    await runtime.control.queueAction(sessionID, third.messageId, { kind: "steer" })
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await inbox()).nextStep.some((item) => item.id === third.messageId)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect((await inbox()).nextTurn).toEqual([{ id: second.messageId, text: "second edited" }])
    expect((await inbox()).nextStep).toEqual([{ id: third.messageId, text: "third" }])

    await runtime.control.cancel(sessionID)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect((await inbox()).nextTurn).toEqual([{ id: second.messageId, text: "second edited" }])
    expect((await inbox()).nextStep).toEqual([{ id: third.messageId, text: "third" }])

    await runtime.control.queueAction(sessionID, third.messageId, { kind: "remove" })
    expect((await inbox()).nextStep).toEqual([])

    await runtime.control.queueAction(sessionID, second.messageId, { kind: "remove" })
    expect((await inbox()).nextTurn).toEqual([])

    await runtime.submit(sessionID, [{ type: "text", text: "third first" }])
    await new Promise((resolve) => setTimeout(resolve, 200))
    const fourth = await runtime.submit(sessionID, [{ type: "text", text: "fourth" }])
    expect((await inbox()).nextTurn).toEqual([{ id: fourth.messageId, text: "fourth" }])

    await runtime.control.queueAction(sessionID, fourth.messageId, { kind: "steer" })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const steered = await inbox()
    expect(steered.nextTurn).toEqual([])
    expect(steered.nextStep).toEqual([{ id: fourth.messageId, text: "fourth" }])
  }, 90_000)
})
