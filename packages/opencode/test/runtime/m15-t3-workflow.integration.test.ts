import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { isDsh04 } from "../../src/runtime/profile"

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
// 0.4 removed the workflow family outright (dsh-workflow / dsh-tool-workflow /
// dsh-workflow-ptc; `tool-workflow/*` journal events stay log-only for
// pre-0.4 logs). These tests drive the removed tool against a stub model, so
// they have no 0.4 counterpart until the product re-owns workflow
// orchestration — the whole group skips on 0.4+.
const DSH_VERSION = DSH_BIN
  ? (JSON.parse(readFileSync(path.join(path.dirname(DSH_BIN), "..", "package.json"), "utf8")) as { version: string }).version
  : undefined
const describeM15 = DSH_BIN && NODE_BIN && !isDsh04(DSH_VERSION) ? describe : describe.skip

type ModelRequest = {
  model?: string
  stream?: boolean
  messages?: Array<{ role?: string; content?: unknown }>
  tools?: Array<{ function?: { name?: string } }>
}

const contains = (value: unknown, needle: string): boolean => {
  if (typeof value === "string") return value.includes(needle)
  if (Array.isArray(value)) return value.some((item) => contains(item, needle))
  if (value && typeof value === "object") return Object.values(value).some((item) => contains(item, needle))
  return false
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
              id: "call_workflow_1",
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

describeM15("M15 T3: the workflow tool writes durable run and member events", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  let serverPort = 0
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  const requests: Array<{
    hasWorkflowTool: boolean
    hasToolResult: boolean
    isChild: boolean
    hasPluginIntent: boolean
  }> = []
  let background = false
  let parallel = false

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
        const toolNames = body.tools?.map((tool) => tool.function?.name) ?? []
        const hasToolResult = body.messages?.some((message) => message.role === "tool") ?? false
        const isChild =
          body.messages?.some((message) => message.role === "user" && contains(message.content, "child task")) ?? false
        const hasPluginIntent =
          contains(body.messages, "[Plugin tool intent]") && contains(body.messages, "workflow")
        requests.push({ hasWorkflowTool: toolNames.includes("workflow"), hasToolResult, isChild, hasPluginIntent })
        if (toolNames.length === 0) {
          return body.stream
            ? serveChunks(textChunks(id, created, model, "[]"))
            : Response.json({
                id,
                object: "chat.completion",
                created,
                model,
                choices: [{ index: 0, message: { role: "assistant", content: "[]" }, finish_reason: "stop" }],
              })
        }
        if (hasToolResult) {
          return body.stream
            ? serveChunks(textChunks(id, created, model, "workflow done"))
            : Response.json({
                id,
                object: "chat.completion",
                created,
                model,
                choices: [{ index: 0, message: { role: "assistant", content: "workflow done" }, finish_reason: "stop" }],
              })
        }
        if (isChild) {
          return body.stream
            ? serveChunks(textChunks(id, created, model, "child done"))
            : Response.json({
                id,
                object: "chat.completion",
                created,
                model,
                choices: [{ index: 0, message: { role: "assistant", content: "child done" }, finish_reason: "stop" }],
              })
        }
        const args = {
          script: parallel
            ? 'phase("review"); const [a, b] = await Promise.all([agent("child task a"), agent("child task b")]); phase("summary"); const summary = await agent("child task summary"); return { a, b, summary };'
            : 'phase("scan"); const result = await agent("child task"); return result',
          meta: parallel
            ? {
                name: "m15-parallel",
                description: "M15 parallel workflow test",
                phases: [{ title: "review" }, { title: "summary" }],
              }
            : { name: "m15-two-step", description: "M15 workflow test", phases: [{ title: "scan" }] },
          ...(background ? { run_in_background: true } : {}),
        }
        return body.stream
          ? serveChunks(toolChunks(id, created, model, "workflow", args))
          : Response.json({
              id,
              object: "chat.completion",
              created,
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_workflow_1",
                        type: "function",
                        function: { name: "workflow", arguments: JSON.stringify(args) },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            })
      },
    })
    serverPort = server.port ?? 0
    const baseURL = `http://127.0.0.1:${serverPort}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t3-"))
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

  test("a real model-driven run records run, phase, member, outcome and end", async () => {
    requests.length = 0
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const sessionId = "ses_m15_workflow"
    const parts: Array<{ type: string; text: string; synthetic?: boolean; metadata?: Record<string, unknown> }> = [
      { type: "text", text: "hello" },
      {
        type: "text",
        text: "[Plugin tool intent] The user selected the plugin tool `workflow` for this turn. Consider invoking it when the request requires it; this note is not user-visible text.",
        synthetic: true,
        metadata: { context: true, pluginTool: "workflow" },
      },
    ]
    const { toContentBlocks } = await import("../../src/runtime/session-view")
    const receipt = await runtime.submit(sessionId, toContentBlocks(parts))
    expect(receipt).toBeTruthy()

    let events: Array<{ type?: string; seq?: number; time?: number; data?: unknown }> = []
    for (let attempt = 0; attempt < 300; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      events = ((await runtime.control.events(sessionId, 0, 1000)).events ?? []) as typeof events
      const types = events.map((event) => event.type)
      if (types.includes("tool-workflow/run-end") && types.includes("turn/end")) break
    }
    const workflowEvents = events.filter((event) => String(event.type).startsWith("tool-workflow/"))
    expect(workflowEvents.map((event) => event.type)).toEqual([
      "tool-workflow/run-start",
      "tool-workflow/agent-start",
      "tool-workflow/agent-end",
      "tool-workflow/run-end",
    ])
    const [start, agentStart, agentEnd, end] = workflowEvents
    const startData = start.data as Record<string, unknown>
    const agentStartData = agentStart.data as Record<string, unknown>
    const agentEndData = agentEnd.data as Record<string, unknown>
    const endData = end.data as Record<string, unknown>
    expect(typeof startData.runId).toBe("string")
    expect(startData.name).toBe("m15-two-step")
    expect(agentStartData.runId).toBe(startData.runId)
    expect(agentStartData.seq).toBe(1)
    expect(agentStartData.label).toBe("child task")
    expect(agentStartData.phase).toBe("scan")
    expect(typeof agentStartData.childId).toBe("string")
    expect(agentStartData.childId).not.toBe(sessionId)
    expect(agentEndData.runId).toBe(startData.runId)
    expect(agentEndData.seq).toBe(1)
    expect(agentEndData.outcome).toBe("completed")
    expect(endData.runId).toBe(startData.runId)
    expect(endData.stopReason).toBe("completed")

    const serialized = JSON.stringify(events)
    expect(serialized).toContain("child done")
    expect(serialized).toContain("workflow done")
    expect(requests.some((request) => request.hasWorkflowTool)).toBe(true)
    expect(requests.some((request) => request.isChild)).toBe(true)
    expect(requests.some((request) => request.hasToolResult)).toBe(true)
    expect(requests.some((request) => request.hasPluginIntent)).toBe(true)
    expect(
      events.some(
        (event) =>
          event.type === "tool/call" && (event.data as { name?: string } | undefined)?.name === "workflow",
      ),
    ).toBe(true)

    const sessionTools = await runtime.control.sessionTools(sessionId)
    expect(sessionTools.live).toBe(true)
    expect(sessionTools.tools).toContain("workflow")

    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    RuntimeSessionMap.upsert({
      dshSessionID: sessionId,
      octoSessionID: sessionId,
      directory: workspace,
      migrated: false,
    })
    const { getRuntimeWorkflowTrace } = await import("../../src/runtime/session-view")
    const workflowTrace = await getRuntimeWorkflowTrace(sessionId)
    expect(workflowTrace?.events.map((event) => event.type)).toEqual([
      "tool-workflow/run-start",
      "tool-workflow/agent-start",
      "tool-workflow/agent-end",
      "tool-workflow/run-end",
    ])
    expect(workflowTrace?.trace.toolCalls.some((call) => call.name === "workflow")).toBe(true)
  }, 60_000)

  test("a background workflow records the durable run and the job id from its tool result", async () => {
    background = true
    requests.length = 0
    try {
      const { getRuntime } = await import("../../src/runtime/service")
      const runtime = await getRuntime()
      const sessionId = "ses_m15_workflow_bg"
      const receipt = await runtime.submit(sessionId, [{ type: "text", text: "hello" }])
      expect(receipt).toBeTruthy()

      let events: Array<{ type?: string; seq?: number; time?: number; data?: unknown }> = []
      for (let attempt = 0; attempt < 300; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        events = ((await runtime.control.events(sessionId, 0, 1000)).events ?? []) as typeof events
        if (events.some((event) => event.type === "tool-workflow/run-end")) break
      }
      const workflowEvents = events.filter((event) => String(event.type).startsWith("tool-workflow/"))
      expect(workflowEvents.map((event) => event.type)).toEqual([
        "tool-workflow/run-start",
        "tool-workflow/agent-start",
        "tool-workflow/agent-end",
        "tool-workflow/run-end",
      ])
      const serialized = JSON.stringify(events)
      expect(serialized).toMatch(/started in the background as job [^\s.]+/)
      expect(serialized).toContain("child done")
      expect(requests.some((request) => request.hasWorkflowTool)).toBe(true)
      expect(requests.some((request) => request.isChild)).toBe(true)
    } finally {
      background = false
    }
  }, 60_000)

  test("a parallel workflow runs review agents then a serial summary", async () => {
    parallel = true
    requests.length = 0
    try {
      const { getRuntime } = await import("../../src/runtime/service")
      const runtime = await getRuntime()
      const sessionId = "ses_m15_workflow_parallel"
      const receipt = await runtime.submit(sessionId, [{ type: "text", text: "parallel hello" }])
      expect(receipt).toBeTruthy()

      let events: Array<{ type?: string; data?: unknown }> = []
      for (let attempt = 0; attempt < 300; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        events = ((await runtime.control.events(sessionId, 0, 1000)).events ?? []) as typeof events
        if (
          events.some((event) => event.type === "tool-workflow/run-end") &&
          events.some((event) => event.type === "turn/end")
        ) {
          break
        }
      }
      const workflowEvents = events.filter((event) => String(event.type).startsWith("tool-workflow/"))
      const runStart = workflowEvents.find((event) => event.type === "tool-workflow/run-start")
      expect((runStart?.data as { name?: string } | undefined)?.name).toBe("m15-parallel")
      const starts = workflowEvents
        .filter((event) => event.type === "tool-workflow/agent-start")
        .map((event) => event.data as { label?: string; phase?: string })
      expect(starts.map((start) => start.label).sort()).toEqual([
        "child task a",
        "child task b",
        "child task summary",
      ])
      expect(starts.filter((start) => start.phase === "review").map((start) => start.label).sort()).toEqual([
        "child task a",
        "child task b",
      ])
      expect(starts.find((start) => start.label === "child task summary")?.phase).toBe("summary")
      const ends = workflowEvents
        .filter((event) => event.type === "tool-workflow/agent-end")
        .map((event) => event.data as { outcome?: string })
      expect(ends).toHaveLength(3)
      expect(ends.every((end) => end.outcome === "completed")).toBe(true)
      const runEnd = workflowEvents.find((event) => event.type === "tool-workflow/run-end")
      expect((runEnd?.data as { stopReason?: string } | undefined)?.stopReason).toBe("completed")
      expect(requests.filter((request) => request.isChild).length).toBeGreaterThanOrEqual(3)
      expect(JSON.stringify(events)).toContain("child done")
    } finally {
      parallel = false
    }
  }, 90_000)
})
