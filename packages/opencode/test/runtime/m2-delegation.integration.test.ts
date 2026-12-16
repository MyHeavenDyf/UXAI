import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M2 acceptance: real DSH runtime + real delegation + real host plan tools.
 *
 * Nothing under test is mocked: the DSH child process, the tool bridge, the
 * plan store, the evidence table and the event bridge are the production
 * implementations. Only the model provider is a local stub (an OpenAI
 * compatible SSE server), exactly like `service.integration.test.ts`.
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM2 = DSH_BIN ? describe : describe.skip

// ---------------------------------------------------------------------------
// Stub model provider
// ---------------------------------------------------------------------------

type StubCall = { id: string; name: string; args: Record<string, unknown> }

type RequestState = {
  /** Tool call ids this conversation already contains (model side). */
  issued: Set<string>
  /** Tool results that came back, by call id. */
  results: Map<string, string>
  /** Role token of the session (`parent` / `child-a` / …). */
  role: string
  /** Scenario token (`S1`, …). */
  scenario: string
  /** Last user message of the conversation. */
  lastUser: string
}

const stubRequests: Array<Record<string, unknown>> = []
const stubLog: string[] = []
/** Scenario → plan id, learned by the parent script from `octo_plan_create`. */
const planIds = new Map<string, string>()

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function textOf(message: Record<string, unknown>): string {
  const content = message.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => {
      const value = asRecord(block)
      return value.type === "text" || value.type === undefined ? String(value.text ?? "") : ""
    })
    .join("\n")
}

function readState(body: Record<string, unknown>): RequestState {
  const issued = new Set<string>()
  const results = new Map<string, string>()
  const messages = (body.messages ?? []) as Array<Record<string, unknown>>
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string") issued.add(call.id)
      }
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          const value = asRecord(block)
          if (value.type === "tool-call") {
            const id = value.id ?? value.toolCallId
            if (typeof id === "string") issued.add(id)
          }
        }
      }
    }
    if (message.role === "tool") {
      const id = String(message.tool_call_id ?? message.toolCallId ?? "")
      results.set(id, textOf(message))
    }
  }
  // The role is told by the call ids this conversation already carries; only a
  // session's very first request has none, and that one is identified by the
  // token in its own user prompt.
  let role = ""
  for (const id of issued) {
    const match = /^m2_([a-z0-9]+)_/.exec(id)
    if (match) role = match[1]!
  }
  const lastUser = messages.filter((message) => message.role === "user").map(textOf).at(-1) ?? ""
  // DSH appends its own user-role context messages after the prompt, so the
  // session token is read from the first user message that carries one.
  const token = messages
    .filter((message) => message.role === "user")
    .map((message) => /\[\[M2:([A-Za-z0-9-]+):([a-z0-9-]+)\]\]/.exec(textOf(message)))
    .find((match) => match !== null)
  if (role === "" && token) role = token[2]!
  return { issued, results, role, scenario: token?.[1] ?? "", lastUser }
}

function parseJson(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined
  try {
    return asRecord(JSON.parse(text))
  } catch {
    const match = /\{[\s\S]*\}/.exec(text)
    if (!match) return undefined
    try {
      return asRecord(JSON.parse(match[0]))
    } catch {
      return undefined
    }
  }
}

function fenceOf(text: string | undefined): number | undefined {
  const fence = parseJson(text)?.fence
  return typeof fence === "number" ? fence : undefined
}

/** Scenario scripts: `scenario:role` → next tool calls (null = plain answer). */
const scripts = new Map<string, (state: RequestState) => StubCall[] | null>()

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(res: import("node:http").ServerResponse, calls: StubCall[] | null, text: string) {
  if (!calls || calls.length === 0) {
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
    sse(res, {
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
    return
  }
  sse(res, {
    id: "c",
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        },
      },
    ],
  })
  sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  res.write("data: [DONE]\n\n")
  res.end()
}

describeM2("M2 delegation acceptance (real DSH)", () => {
  let stub: Server
  let stubPort = 0
  let workspace: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}) as Record<string, unknown>
      stubRequests.push(body)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const state = readState(body)
      const script = scripts.get(`${state.scenario}:${state.role}`)
      stubLog.push(
        `scenario=${state.scenario} role=${state.role} issued=[${[...state.issued].join(",")}] results=[${[...state.results.keys()].join(",")}]`,
      )
      if (!script) {
        answer(res, null, "no script")
        return
      }
      answer(res, script(state), "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    stubPort = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m2-"))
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
          "octo-m2": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M2",
            options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "m2-key" },
            models: { "m2-model": { name: "M2 Model" } },
          },
        },
      }),
    )
    process.chdir(workspace)

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m2"
    process.env.OPENCODE_RUNTIME_MODEL = "m2-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("explore", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const runtime = await getRuntime()

    scripts.set("S1:parent", (state) => {
      if (!state.issued.has("m2_parent_create")) {
        return [
          {
            id: "m2_parent_create",
            name: "octo_plan_create",
            args: {
              title: "m2 exploration",
              steps: [
                { id: "step-a", title: "step a", maxAttempts: 2 },
                { id: "step-b", title: "step b", maxAttempts: 3 },
              ],
            },
          },
        ]
      }
      const planId = String(parseJson(state.results.get("m2_parent_create"))?.planId ?? "")
      if (planId.length > 0) planIds.set("S1", planId)
      if (!state.issued.has("m2_parent_sub_a") && planId.length > 0) {
        return [
          {
            id: "m2_parent_sub_a",
            name: "subagent",
            args: {
              description: "child a",
              prompt: `[[M2:S1:child-a]] planId=${planId} stepId=step-a`,
              agent_preset: "octo_make",
            },
          },
          {
            id: "m2_parent_sub_b",
            name: "subagent",
            args: {
              description: "child b",
              prompt: `[[M2:S1:child-b]] planId=${planId} stepId=step-b`,
              agent_preset: "octo_make",
            },
          },
        ]
      }
      return null
    })

    const child = (scenario: string, tag: string, stepId: string, command: string) => (state: RequestState) => {
      const planId = planIds.get(scenario) ?? ""
      const id = (suffix: string) => `m2_${tag}_${suffix}`
      if (!state.issued.has(id("claim"))) {
        return [{ id: id("claim"), name: "octo_plan_claim", args: { planId, stepId } }]
      }
      if (!state.issued.has(id("bash"))) {
        return [{ id: id("bash"), name: "bash", args: { description: "run", command } }]
      }
      if (!state.issued.has(id("done"))) {
        return [
          {
            id: id("done"),
            name: "octo_plan_complete",
            args: {
              planId,
              stepId,
              fence: fenceOf(state.results.get(id("claim"))),
              result: { ok: true },
              verification: { passed: true, kind: "review", detail: "child verified" },
            },
          },
        ]
      }
      return null
    }

    scripts.set("S1:child-a", child("S1", "child-a", "step-a", "echo a"))
    scripts.set("S1:child-b", child("S1", "child-b", "step-b", "echo b"))

    const parent = await createRuntimeSession({ directory: workspace, title: "m2 parent" })
    const mapping = RuntimeSessionMap.byOctoSession(parent.id)!
    await promptRuntimeSession(parent.id, [{ type: "text", text: "[[M2:S1:parent]] please run the plan" }])

    const planId = planIds.get("S1") ?? ""
    console.log("PLANID", planId)
    for (let attempt = 0; attempt < 60; attempt++) {
      const status = planId ? TaskPlan.status(planId) : undefined
      if (status && status.steps.every((step) => step.status === "succeeded")) break
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }

    console.log("STUBLOG", stubLog.join("\n"))
    console.log(
      "STUBREQ0",
      JSON.stringify(
        ((stubRequests[0]?.messages ?? []) as Array<Record<string, unknown>>).map((message) => ({
          role: message.role,
          text: textOf(message).slice(-400),
          keys: Object.keys(message),
        })),
      ),
    )
    console.log("STUBREQ0 TOOLS", JSON.stringify(((stubRequests[0]?.tools ?? []) as unknown[]).map((tool) => asRecord(tool).name ?? asRecord(asRecord(tool).function).name)))
    const sessions = (await runtime.control.listSessions()) as { items: Array<Record<string, unknown>> }
    console.log(
      "SESSIONS",
      JSON.stringify(
        sessions.items.map((item) => ({
          sessionId: item.sessionId,
          parentSessionId: item.parentSessionId,
          cwd: item.cwd,
        })),
      ),
    )
    const events = await runtime.control.events(mapping.dshSessionID, 0, 10_000)
    console.log("PARENT EVENTS", JSON.stringify(events.events).slice(0, 6000))
    const status = planId ? TaskPlan.status(planId) : undefined
    await Bun.write(
      "/tmp/m2-explore.json",
      JSON.stringify(
        {
          status,
          evidence: ["step-a", "step-b"].flatMap((stepId) => (planId ? Evidence.forStep(planId, stepId) : [])),
          stubLog,
          childEvents: await Promise.all(
            sessions.items
              .filter((item) => item.parentSessionId !== undefined)
              .map(async (item) => ({
                sessionId: item.sessionId,
                events: (await runtime.control.events(String(item.sessionId), 0, 10_000)).events,
              })),
          ),
        },
        null,
        2,
      ),
    )
    expect(status).toBeDefined()
  }, 240_000)
})
