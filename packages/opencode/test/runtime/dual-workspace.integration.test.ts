import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Phase E: two workspaces run their first/next prompts at the same time.
 * Each workspace owns its runtime (D-066) and its sessions/answers must not
 * leak into the other.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeDual = DSH_BIN ? describe : describe.skip

describeDual("dual-workspace parallel prompts", () => {
  const previousEnv = { ...process.env }
  let stub: Server
  let workspaceA = ""
  let workspaceB = ""
  const requests: string[] = []

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      requests.push(Buffer.concat(chunks).toString("utf8"))
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ws OK" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-dual-ws-"))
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

    const config = JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: {
        "dual-ws": {
          npm: "@ai-sdk/openai-compatible",
          name: "Dual WS",
          options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "dual-key" },
          models: { "dual-model": { name: "Dual Model" } },
        },
      },
    })
    workspaceA = path.join(root, "ws-a")
    workspaceB = path.join(root, "ws-b")
    for (const workspace of [workspaceA, workspaceB]) {
      await mkdir(workspace, { recursive: true })
      await writeFile(path.join(workspace, "opencode.json"), config)
    }

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "dual-ws"
    process.env.OPENCODE_RUNTIME_MODEL = "dual-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("runs two workspaces concurrently without mixing sessions", async () => {
    const { getRuntime, runtimesForDirectory } = await import("../../src/runtime/service")
    const { createRuntimeSession, getRuntimeSessionMessages, promptRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const route = { provider: "dual-ws", model: "dual-model" }

    const runtimeA = await getRuntime(workspaceA, route)
    const runtimeB = await getRuntime(workspaceB, route)
    expect(runtimeA.pid).toBeNumber()
    expect(runtimeB.pid).toBeNumber()
    expect(runtimeA.pid).not.toBe(runtimeB.pid)
    expect(runtimesForDirectory(workspaceA).length).toBe(1)
    expect(runtimesForDirectory(workspaceB).length).toBe(1)

    const sessionA = await createRuntimeSession({ directory: workspaceA, title: "A" })
    const sessionB = await createRuntimeSession({ directory: workspaceB, title: "B" })
    const text = (message: { parts?: Array<{ type?: string; text?: string }> } | undefined) =>
      (message?.parts ?? []).map((part) => ("text" in part ? (part.text ?? "") : "")).join("")

    const [answerA, answerB] = await Promise.all([
      promptRuntimeSession(sessionA.id, [{ type: "text", text: "probe-A" }], { route }),
      promptRuntimeSession(sessionB.id, [{ type: "text", text: "probe-B" }], { route }),
    ])
    expect(text(answerA)).toContain("ws OK")
    expect(text(answerB)).toContain("ws OK")
    // The M12 title provider makes one auxiliary request per session; the
    // conversation path itself must send exactly one request per prompt.
    const conversation = requests.filter(
      (body) => !body.includes("Generate the session title") && !body.includes("Update the session title"),
    )
    expect(conversation).toHaveLength(2)
    expect(conversation.some((body) => body.includes("probe-A") && !body.includes("probe-B"))).toBe(true)
    expect(conversation.some((body) => body.includes("probe-B") && !body.includes("probe-A"))).toBe(true)

    expect(RuntimeSessionMap.byOctoSession(sessionA.id)?.directory).toBe(workspaceA)
    expect(RuntimeSessionMap.byOctoSession(sessionB.id)?.directory).toBe(workspaceB)
    const rowsA = (await getRuntimeSessionMessages(sessionA.id)) ?? []
    const rowsB = (await getRuntimeSessionMessages(sessionB.id)) ?? []
    expect(rowsA.every((row) => row.info.sessionID === sessionA.id)).toBe(true)
    expect(rowsB.every((row) => row.info.sessionID === sessionB.id)).toBe(true)
    const historyText = (rows: typeof rowsA) =>
      rows.flatMap((row) => row.parts).map((part) => ("text" in part ? (part.text ?? "") : "")).join("")
    expect(historyText(rowsA)).toContain("ws OK")
    expect(historyText(rowsA)).not.toContain("probe-B")
    expect(historyText(rowsB)).toContain("ws OK")
    expect(historyText(rowsB)).not.toContain("probe-A")
  }, 300_000)
})
