import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * R-64: two sessions in the **same** workspace, each on a different provider,
 * send their first turn at the same time.
 *
 * A DSH process has one default session route, so a shared workspace runtime
 * answered the second session with the first provider's model. Runtimes are now
 * scoped by workspace + provider + model and every prompt is routed to the
 * runtime started with the composer's route; this test is the regression.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeRouting = DSH_BIN ? describe : describe.skip

type Stub = {
  port: number
  requests: string[]
  close: () => Promise<void>
}

async function startStub(answer: string): Promise<Stub> {
  const requests: string[] = []
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    requests.push(Buffer.concat(chunks).toString("utf8"))
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: answer } }] })
    send({
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return { port, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

const textOf = (message: { parts?: Array<{ type?: string; text?: string }> } | undefined) =>
  (message?.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("")

describeRouting("two providers, one workspace: concurrent first turns", () => {
  const previousEnv = { ...process.env }
  let one: Stub
  let two: Stub
  let workspace = ""

  beforeAll(async () => {
    one = await startStub("provider-one OK")
    two = await startStub("provider-two OK")

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-r64-"))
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
          "provider-one": {
            npm: "@ai-sdk/openai-compatible",
            name: "Provider One",
            options: { baseURL: `http://127.0.0.1:${one.port}/v1`, apiKey: "one-key" },
            models: { "m-one": { name: "M One" } },
          },
          "provider-two": {
            npm: "@ai-sdk/openai-compatible",
            name: "Provider Two",
            options: { baseURL: `http://127.0.0.1:${two.port}/v1`, apiKey: "two-key" },
            models: { "m-two": { name: "M Two" } },
          },
        },
      }),
    )

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "provider-one"
    process.env.OPENCODE_RUNTIME_MODEL = "m-one"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.env = previousEnv
    await one.close().catch(() => {})
    await two.close().catch(() => {})
  })

  test("routes each first turn to the runtime of its own provider", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { getRuntime, runtimesForDirectory, runtimeForSession } = await import("../../src/runtime/service")

    // Two runtimes in one workspace, each started with its own route.
    const runtimeOne = await getRuntime(workspace, { provider: "provider-one", model: "m-one" })
    const runtimeTwo = await getRuntime(workspace, { provider: "provider-two", model: "m-two" })
    expect(runtimeOne.pid).toBeNumber()
    expect(runtimeTwo.pid).toBeNumber()
    expect(runtimeOne.pid).not.toBe(runtimeTwo.pid)
    expect(runtimesForDirectory(workspace).length).toBe(2)

    const sessionOne = await createRuntimeSession({ directory: workspace, title: "one" })
    const sessionTwo = await createRuntimeSession({ directory: workspace, title: "two" })

    // First turns run concurrently: neither may inherit the other's route.
    const [answerOne, answerTwo] = await Promise.all([
      promptRuntimeSession(sessionOne.id, [{ type: "text", text: "one-probe" }], {
        route: { provider: "provider-one", model: "m-one" },
      }),
      promptRuntimeSession(sessionTwo.id, [{ type: "text", text: "two-probe" }], {
        route: { provider: "provider-two", model: "m-two" },
      }),
    ])

    expect(textOf(answerOne)).toContain("provider-one OK")
    expect(textOf(answerTwo)).toContain("provider-two OK")

    // Each upstream saw exactly its own session's prompt. The auxiliary title
    // request is not a conversation turn and is excluded.
    const conversation = (bodies: string[]) =>
      bodies.filter(
        (body) => !body.includes("Generate the session title") && !body.includes("Update the session title"),
      )
    const oneConversation = conversation(one.requests)
    const twoConversation = conversation(two.requests)
    expect(oneConversation.length).toBe(1)
    expect(twoConversation.length).toBe(1)
    expect(oneConversation[0]).toContain("one-probe")
    expect(oneConversation[0]).not.toContain("two-probe")
    expect(twoConversation[0]).toContain("two-probe")
    expect(twoConversation[0]).not.toContain("one-probe")

    // Cancellation/rename/fork resolve to the process that owns the session.
    const ownerOne = await runtimeForSession(sessionOne.id, workspace)
    const ownerTwo = await runtimeForSession(sessionTwo.id, workspace)
    expect(ownerOne.pid).toBe(runtimeOne.pid)
    expect(ownerTwo.pid).toBe(runtimeTwo.pid)
  }, 300_000)
})
