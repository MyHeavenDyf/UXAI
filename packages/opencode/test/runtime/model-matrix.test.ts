import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const describeMatrix = process.env.OCTO_MODEL_MATRIX_TEST === "1" ? describe : describe.skip

type Mode = "text" | "reasoning" | "tool" | "length" | "error" | "usage-cache"

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/** Stub OpenAI-compatible provider whose behavior is selected by the model id. */
async function startStub(): Promise<{ port: number; close: () => Promise<void>; seen: Array<Record<string, unknown>> }> {
  const seen: Array<Record<string, unknown>> = []
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}
    seen.push(body)
    const mode = String(body.model ?? "").replace(/^matrix-/, "") as Mode

    if (mode === "error") {
      res.writeHead(429, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "rate limited", type: "rate_limit_error" } }))
      return
    }

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const chunk = (delta: Record<string, unknown>, finish?: string, usage?: Record<string, unknown>) =>
      sse(res, {
        id: "chatcmpl-matrix",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }],
        ...(usage ? { usage } : {}),
      })

    if (mode === "reasoning") {
      chunk({ role: "assistant", reasoning_content: "thinking" })
      chunk({ reasoning_content: " hard" })
      chunk({ content: "answer" })
      chunk({}, "stop", { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 })
    } else if (mode === "tool") {
      chunk({
        role: "assistant",
        tool_calls: [{ index: 0, id: "call_matrix", type: "function", function: { name: "working_directory", arguments: "{}" } }],
      })
      chunk({}, "tool_calls", { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 })
    } else if (mode === "length") {
      chunk({ role: "assistant", content: "truncated" })
      chunk({}, "length", { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 })
    } else if (mode === "usage-cache") {
      chunk({ role: "assistant", content: "cached" })
      chunk({}, "stop", {
        prompt_tokens: 10,
        completion_tokens: 2,
        total_tokens: 12,
        prompt_tokens_details: { cached_tokens: 6 },
      })
    } else {
      chunk({ role: "assistant", content: "hello" })
      chunk({}, "stop", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })
    }
    res.write("data: [DONE]\n\n")
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  return {
    port: typeof address === "object" && address ? address.port : 0,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

describeMatrix("provider compatibility matrix (bridge level)", () => {
  let stub: Awaited<ReturnType<typeof startStub>>
  let bridge: { url: string; close: () => Promise<void> }
  const token = "matrix-token"

  beforeAll(async () => {
    stub = await startStub()
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-matrix-"))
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

    const workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    const models = ["matrix-text", "matrix-reasoning", "matrix-tool", "matrix-length", "matrix-error", "matrix-usage-cache"]
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-matrix": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Matrix",
            options: { baseURL: `http://127.0.0.1:${stub.port}/v1`, apiKey: "matrix-key" },
            models: Object.fromEntries(models.map((id) => [id, { name: id }])),
          },
        },
      }),
    )

    const { startModelBridge } = await import("../../src/runtime/model-bridge")
    bridge = await startModelBridge({ directory: workspace, token })
  }, 120_000)

  afterAll(async () => {
    await bridge?.close()
    await stub?.close()
  })

  async function stream(model: string) {
    const response = await fetch(bridge.url + "/runtime/model/stream", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        provider: "octo-matrix",
        model,
        messages: [{ role: "user", content: [{ type: "text", text: "matrix" }] }],
      }),
    })
    expect(response.status).toBe(200)
    const text = await response.text()
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  }

  test("streaming text", async () => {
    const chunks = await stream("matrix-text")
    expect(chunks.some((chunk) => chunk.type === "block-start" && chunk.blockType === "text")).toBe(true)
    expect(chunks.some((chunk) => chunk.type === "text-delta")).toBe(true)
    const finish = chunks.at(-1) as { type: string; reason: { kind: string } }
    expect(finish.type).toBe("finish")
    expect(finish.reason.kind).toBe("stop")
  })

  test("reasoning blocks", async () => {
    const chunks = await stream("matrix-reasoning")
    expect(chunks.some((chunk) => chunk.type === "block-start" && chunk.blockType === "reasoning")).toBe(true)
    expect(chunks.some((chunk) => chunk.type === "reasoning-delta")).toBe(true)
    expect(chunks.some((chunk) => chunk.type === "text-delta")).toBe(true)
  })

  test("tool calling", async () => {
    const chunks = await stream("matrix-tool")
    const blockEnd = chunks.find((chunk) => chunk.type === "block-end") as { block: { type: string; name: string; arguments: string } }
    expect(blockEnd.block.type).toBe("tool-call")
    expect(blockEnd.block.name).toBe("working_directory")
    expect(JSON.parse(blockEnd.block.arguments)).toEqual({})
    const finish = chunks.at(-1) as { reason: { kind: string } }
    expect(finish.reason.kind).toBe("tool-calls")
  })

  test("length finish maps to max-tokens", async () => {
    const chunks = await stream("matrix-length")
    const finish = chunks.at(-1) as { reason: { kind: string } }
    expect(finish.reason.kind).toBe("max-tokens")
  })

  test("usage with cache fields", async () => {
    const chunks = await stream("matrix-usage-cache")
    const usage = chunks.find((chunk) => chunk.type === "usage") as { usage: Record<string, number> }
    expect(usage.usage.inputTokens).toBe(10)
    expect(usage.usage.outputTokens).toBe(2)
    expect(usage.usage.totalTokens).toBe(12)
  })

  test("provider errors surface as an error finish", async () => {
    const chunks = await stream("matrix-error")
    const finish = chunks.at(-1) as { type: string; reason: { kind: string; failure?: { message: string } } }
    expect(finish.type).toBe("finish")
    expect(finish.reason.kind).toBe("error")
    expect(String(finish.reason.failure?.message ?? "")).toContain("rate limited")
  })
})
