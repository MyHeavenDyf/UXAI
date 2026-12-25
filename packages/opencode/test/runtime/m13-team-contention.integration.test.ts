import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 A06: two real subagents compete for the same team task. DSH's CAS lets
 * exactly one claim it; the other sees a stale-revision error and stops. The
 * winner completes the task and then the blocked dependent task.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

type StubCall = { id: string; name: string; args: Record<string, unknown> }
type RequestState = { issued: Set<string>; results: Map<string, string>; marker: string }

const requests: string[] = []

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
    }
    if (message.role === "tool") {
      results.set(String(message.tool_call_id ?? message.toolCallId ?? ""), textOf(message))
    }
  }
  const marker = messages
    .filter((message) => message.role === "user")
    .map((message) => /\[\[A06:([a-z0-9-]+)\]\]/.exec(textOf(message))?.[1])
    .filter((value): value is string => value !== undefined)
    .at(-1)
  return { issued, results, marker: marker ?? "" }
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

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(res: import("node:http").ServerResponse, calls: StubCall[] | null, text: string) {
  if (!calls || calls.length === 0) {
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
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

const rootSetup = (state: RequestState): StubCall[] | null => {
  if (!state.issued.has("a06_create_a")) {
    return [
      {
        id: "a06_create_a",
        name: "team_task_create",
        args: { subject: "A06 contested", description: "exactly one child may own this", write_scopes: ["contested.txt"] },
      },
    ]
  }
  if (!state.issued.has("a06_create_b")) {
    const taskA = parseJson(state.results.get("a06_create_a"))
    const id = typeof taskA?.id === "string" ? taskA.id : undefined
    if (id === undefined) return null
    return [
      {
        id: "a06_create_b",
        name: "team_task_create",
        args: {
          subject: "A06 dependent",
          description: "blocked until A06 contested completes",
          blocked_by: [id],
          write_scopes: ["dependent.txt"],
        },
      },
    ]
  }
  if (!state.issued.has("a06_sub_1")) {
    return [
      {
        id: "a06_sub_1",
        name: "subagent",
        args: {
          description: "contender one",
          prompt:
            "[[A06:child-1]] claim A06 contested. If the claim is stale, stop. If you win, complete it and then claim and complete A06 dependent.",
          agent_preset: "octo_make",
        },
      },
      {
        id: "a06_sub_2",
        name: "subagent",
        args: {
          description: "contender two",
          prompt:
            "[[A06:child-2]] claim A06 contested. If the claim is stale, stop. If you win, complete it and then claim and complete A06 dependent.",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

const childScript =
  (prefix: string) =>
  (state: RequestState): StubCall[] | null => {
    if (!state.issued.has(`${prefix}_list1`)) {
      return [{ id: `${prefix}_list1`, name: "team_task_list", args: {} }]
    }
    const list1 = parseJson(state.results.get(`${prefix}_list1`))?.tasks
    if (!Array.isArray(list1)) return null
    const taskA = list1.map(asRecord).find((task) => task.subject === "A06 contested")
    if (taskA === undefined) return null
    if (!state.issued.has(`${prefix}_claim_a`)) {
      return [
        {
          id: `${prefix}_claim_a`,
          name: "team_task_update",
          args: {
            task_id: String(taskA.id),
            expected_revision: Number(taskA.revision),
            action: "claim",
          },
        },
      ]
    }
    const claimedA = parseJson(state.results.get(`${prefix}_claim_a`))
    if (claimedA?.status !== "in_progress") return null
    if (!state.issued.has(`${prefix}_complete_a`)) {
      return [
        {
          id: `${prefix}_complete_a`,
          name: "team_task_update",
          args: {
            task_id: String(taskA.id),
            expected_revision: Number(claimedA.revision),
            action: "complete",
          },
        },
      ]
    }
    if (!state.issued.has(`${prefix}_list2`)) {
      return [{ id: `${prefix}_list2`, name: "team_task_list", args: {} }]
    }
    const list2 = parseJson(state.results.get(`${prefix}_list2`))?.tasks
    if (!Array.isArray(list2)) return null
    const taskB = list2.map(asRecord).find((task) => task.subject === "A06 dependent")
    if (taskB === undefined || taskB.ready !== true || taskB.status !== "pending") return null
    if (!state.issued.has(`${prefix}_claim_b`)) {
      return [
        {
          id: `${prefix}_claim_b`,
          name: "team_task_update",
          args: {
            task_id: String(taskB.id),
            expected_revision: Number(taskB.revision),
            action: "claim",
          },
        },
      ]
    }
    const claimedB = parseJson(state.results.get(`${prefix}_claim_b`))
    if (claimedB?.status !== "in_progress") return null
    if (!state.issued.has(`${prefix}_complete_b`)) {
      return [
        {
          id: `${prefix}_complete_b`,
          name: "team_task_update",
          args: {
            task_id: String(taskB.id),
            expected_revision: Number(claimedB.revision),
            action: "complete",
          },
        },
      ]
    }
    return null
  }

describeM13("M13 A06 team task contention and dependency", () => {
  let stub: Server
  let workspace = ""
  let dshHome = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const bodyText = chunks.length ? Buffer.concat(chunks).toString("utf8") : "{}"
      requests.push(bodyText)
      const body = asRecord(JSON.parse(bodyText))
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        answer(res, null, "A06 contention")
        return
      }
      const state = readState(body)
      if (state.marker === "seed") {
        answer(res, null, "seed done")
        return
      }
      if (state.marker === "root") {
        answer(res, rootSetup(state), "done")
        return
      }
      if (state.marker === "child-1") {
        answer(res, childScript("a06c1")(state), "done")
        return
      }
      if (state.marker === "child-2") {
        answer(res, childScript("a06c2")(state), "done")
        return
      }
      answer(res, null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-a06-"))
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
          "octo-m13": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M13",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m13-key" },
            models: { "m13-model": { name: "M13 Model" } },
          },
        },
      }),
    )
    dshHome = path.join(root, "dsh-home")
    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = dshHome
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m13"
    process.env.OPENCODE_RUNTIME_MODEL = "m13-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("one child claims the contested task; the other sees stale; the winner completes the dependent task", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      getRuntimeTeamTasks,
      getRuntimeAgentInstances,
      getRuntimeSessionMessages,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a06" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[A06:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[A06:root]] run the contention" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })

    let board: Awaited<ReturnType<typeof getRuntimeTeamTasks>> | undefined
    for (let attempt = 0; attempt < 180; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      const tasks = board?.tasks ?? []
      if (tasks.length >= 2 && tasks.every((task) => task.status === "completed")) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    const tasks = board?.tasks ?? []
    const contested = tasks.find((task) => task.subject === "A06 contested")
    const dependent = tasks.find((task) => task.subject === "A06 dependent")
    expect(contested?.status).toBe("completed")
    expect(dependent?.status).toBe("completed")
    expect(contested?.ownerId).toBeDefined()
    expect(dependent?.ownerId).toBe(contested?.ownerId)
    expect(dependent?.blockedBy).toContain(contested?.id)

    const rootMessages = await getRuntimeSessionMessages(root.id)
    expect(rootMessages).toBeDefined()
    const createB = (rootMessages ?? [])
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool" && asRecord(part).callID === "a06_create_b")
    expect(createB).toBeDefined()
    const createBOutput = JSON.parse(String(asRecord(asRecord(createB).state).output ?? "{}"))
    expect(createBOutput.subject).toBe("A06 dependent")
    expect(createBOutput.ready).toBe(false)
    expect(createBOutput.blockedBy).toContain("task-1")

    const view = await getRuntimeAgentInstances(root.id)
    const children = (view?.instances ?? []).filter((instance) => instance.origin === "subagent")
    expect(children.length).toBeGreaterThanOrEqual(2)

    const files = await Array.fromAsync(
      new Bun.Glob("**/session.v4.jsonl.zstd").scan({ cwd: path.join(dshHome, "sessions") }),
    )
    const logs = await Promise.all(
      files.map(async (file) => {
        const bytes = await Bun.file(path.join(dshHome, "sessions", file)).bytes()
        return Buffer.from(Bun.zstdDecompressSync(bytes)).toString("utf8")
      }),
    )
    expect(logs.filter((log) => log.includes("stale team task")).length).toBe(1)
  }, 900_000)
})
