import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 native Teams: two real DSH subagents claim and complete two shared tasks
 * through DSH's own `team_task_*` tools. The only substitute is the model
 * provider; the DSH runtime, subagent delegation, team service, tool bridge and
 * session mappings are the production path.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

type StubCall = { id: string; name: string; args: Record<string, unknown> }
type RequestState = { issued: Set<string>; results: Map<string, string>; role: string }

const ROLE_TOKEN = /\[\[M13T:([a-z0-9-]+)\]\]/
const scripts = new Map<string, (state: RequestState) => StubCall[] | null>()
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
  const token = messages
    .filter((message) => message.role === "user")
    .map((message) => ROLE_TOKEN.exec(textOf(message)))
    .filter((match) => match !== null)
    .at(-1)
  return { issued, results, role: token?.[1] ?? "" }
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

const rootScript = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("m13_root_create_a")) {
    return [
      {
        id: "m13_root_create_a",
        name: "team_task_create",
        args: { subject: "M13 native task A", description: "count a.txt", write_scopes: ["a.txt"] },
      },
      {
        id: "m13_root_create_b",
        name: "team_task_create",
        args: { subject: "M13 native task B", description: "count b.txt", write_scopes: ["b.txt"] },
      },
    ]
  }
  if (!state.issued.has("m13_root_sub_a")) {
    return [
      {
        id: "m13_root_sub_a",
        name: "subagent",
        args: {
          description: "child a",
          prompt: "[[M13T:child-a]] claim and complete M13 native task A",
          agent_preset: "octo_make",
        },
      },
      {
        id: "m13_root_sub_b",
        name: "subagent",
        args: {
          description: "child b",
          prompt: "[[M13T:child-b]] claim and complete M13 native task B",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

const childScript =
  (role: string, subject: string) =>
  (state: RequestState): StubCall[] | null => {
    if (!state.issued.has(`${role}_list`)) {
      return [{ id: `${role}_list`, name: "team_task_list", args: { status: "pending" } }]
    }
    const tasks = parseJson(state.results.get(`${role}_list`))?.tasks
    if (!Array.isArray(tasks)) return null
    const task = tasks.map(asRecord).find((item) => item.subject === subject)
    if (task === undefined) return null
    const taskId = String(task.id)
    const revision = Number(task.revision)
    if (!state.issued.has(`${role}_claim`)) {
      return [
        {
          id: `${role}_claim`,
          name: "team_task_update",
          args: { task_id: taskId, expected_revision: revision, action: "claim" },
        },
      ]
    }
    const claimed = parseJson(state.results.get(`${role}_claim`))
    if (!state.issued.has(`${role}_complete`)) {
      return [
        {
          id: `${role}_complete`,
          name: "team_task_update",
          args: {
            task_id: taskId,
            expected_revision: Number(claimed?.revision ?? revision),
            action: "complete",
          },
        },
      ]
    }
    return null
  }

const a24RootScript = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a24_root_create_long")) {
    return [
      {
        id: "a24_root_create_long",
        name: "team_task_create",
        args: { subject: "A24 long", description: "run a long bash command", write_scopes: ["a24-long.log"] },
      },
      {
        id: "a24_root_create_short",
        name: "team_task_create",
        args: { subject: "A24 short", description: "complete quickly", write_scopes: ["a24-short.txt"] },
      },
    ]
  }
  if (!state.issued.has("a24_root_sub_long")) {
    return [
      {
        id: "a24_root_sub_long",
        name: "subagent",
        args: {
          description: "a24 long",
          prompt: "[[M13T:a24-long]] claim A24 long and run a long bash command",
          agent_preset: "octo_make",
        },
      },
      {
        id: "a24_root_sub_short",
        name: "subagent",
        args: {
          description: "a24 short",
          prompt: "[[M13T:a24-short]] claim and complete A24 short",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

const a24LongScript =
  (role: string, subject: string) =>
  (state: RequestState): StubCall[] | null => {
    if (!state.issued.has(`${role}_list`)) {
      return [{ id: `${role}_list`, name: "team_task_list", args: { status: "pending" } }]
    }
    const tasks = parseJson(state.results.get(`${role}_list`))?.tasks
    if (!Array.isArray(tasks)) return null
    const task = tasks.map(asRecord).find((item) => item.subject === subject)
    if (task === undefined) return null
    const taskId = String(task.id)
    const revision = Number(task.revision)
    if (!state.issued.has(`${role}_claim`)) {
      return [
        {
          id: `${role}_claim`,
          name: "team_task_update",
          args: { task_id: taskId, expected_revision: revision, action: "claim" },
        },
      ]
    }
    if (!state.issued.has(`${role}_bash`)) {
      return [
        {
          id: `${role}_bash`,
          name: "bash",
          args: {
            description: "active long command",
            command: "i=0; while [ $i -lt 120 ]; do echo tick-$i >> a24-long.log; i=$((i+1)); sleep 1; done",
          },
        },
      ]
    }
    return null
  }

const a07Root1 = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a07_create_alpha")) {
    return [
      {
        id: "a07_create_alpha",
        name: "team_task_create",
        args: { subject: "A07 alpha", description: "reassigned task", write_scopes: ["a07-alpha.txt"] },
      },
      {
        id: "a07_create_beta",
        name: "team_task_create",
        args: { subject: "A07 beta", description: "completed task", write_scopes: ["a07-beta.txt"] },
      },
    ]
  }
  if (!state.issued.has("a07_sub_a")) {
    return [
      {
        id: "a07_sub_a",
        name: "subagent",
        args: {
          name: "worker-a",
          description: "a07 alpha worker",
          prompt: "[[M13T:a07-child-a]] claim A07 alpha and wait",
          agent_preset: "octo_make",
        },
      },
      {
        id: "a07_sub_b",
        name: "subagent",
        args: {
          name: "worker-b",
          description: "a07 beta worker",
          prompt: "[[M13T:a07-child-b]] claim and complete A07 beta",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

const a07Root2 = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a07_list")) {
    return [{ id: "a07_list", name: "team_task_list", args: { status: "in_progress" } }]
  }
  const tasks = parseJson(state.results.get("a07_list"))?.tasks
  if (!Array.isArray(tasks)) return null
  const alpha = tasks.map(asRecord).find((item) => item.subject === "A07 alpha")
  if (alpha === undefined) return null
  if (!state.issued.has("a07_reassign")) {
    return [
      {
        id: "a07_reassign",
        name: "team_task_update",
        args: {
          task_id: String(alpha.id),
          expected_revision: Number(alpha.revision),
          action: "reassign",
          owner: "worker-b",
        },
      },
    ]
  }
  if (!state.issued.has("a07_message")) {
    return [
      {
        id: "a07_message",
        name: "send_message",
        args: { agent: "worker-a", message: "A07 message: please report" },
      },
    ]
  }
  return null
}

const a07ChildA = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a07_child_a_list")) {
    return [{ id: "a07_child_a_list", name: "team_task_list", args: { status: "pending" } }]
  }
  const tasks = parseJson(state.results.get("a07_child_a_list"))?.tasks
  if (!Array.isArray(tasks)) return null
  const alpha = tasks.map(asRecord).find((item) => item.subject === "A07 alpha")
  if (alpha === undefined) return null
  if (!state.issued.has("a07_child_a_claim")) {
    return [
      {
        id: "a07_child_a_claim",
        name: "team_task_update",
        args: { task_id: String(alpha.id), expected_revision: Number(alpha.revision), action: "claim" },
      },
    ]
  }
  return null
}

const a14Root = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a14_create_one")) {
    return [
      {
        id: "a14_create_one",
        name: "team_task_create",
        args: { subject: "A14 one", description: "overlap write one", write_scopes: ["shared.txt"] },
      },
      {
        id: "a14_create_two",
        name: "team_task_create",
        args: { subject: "A14 two", description: "overlap write two", write_scopes: ["shared.txt"] },
      },
    ]
  }
  if (!state.issued.has("a14_sub_a")) {
    return [
      {
        id: "a14_sub_a",
        name: "subagent",
        args: {
          name: "a14-a",
          description: "a14 a",
          prompt: "[[M13T:a14-child-a]] claim A14 one and write shared.txt",
          agent_preset: "octo_make",
        },
      },
      {
        id: "a14_sub_b",
        name: "subagent",
        args: {
          name: "a14-b",
          description: "a14 b",
          prompt: "[[M13T:a14-child-b]] claim A14 two and write shared.txt",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

const a14ChildA = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a14_child_a_list")) {
    return [{ id: "a14_child_a_list", name: "team_task_list", args: { status: "pending" } }]
  }
  const tasks = parseJson(state.results.get("a14_child_a_list"))?.tasks
  if (!Array.isArray(tasks)) return null
  const task = tasks.map(asRecord).find((item) => item.subject === "A14 one")
  if (task === undefined) return null
  if (!state.issued.has("a14_child_a_claim")) {
    return [
      {
        id: "a14_child_a_claim",
        name: "team_task_update",
        args: { task_id: String(task.id), expected_revision: Number(task.revision), action: "claim" },
      },
    ]
  }
  const claimed = parseJson(state.results.get("a14_child_a_claim"))
  if (claimed?.status !== "in_progress") return null
  if (!state.issued.has("a14_child_a_bash")) {
    return [
      {
        id: "a14_child_a_bash",
        name: "bash",
        args: { description: "overlap write one", command: "echo one >> shared.txt; sleep 30" },
      },
    ]
  }
  return null
}

const a14ChildB = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("a14_child_b_list")) {
    return [{ id: "a14_child_b_list", name: "team_task_list", args: { status: "pending" } }]
  }
  const tasks = parseJson(state.results.get("a14_child_b_list"))?.tasks
  if (!Array.isArray(tasks)) return null
  const task = tasks.map(asRecord).find((item) => item.subject === "A14 two")
  if (task === undefined) return null
  if (!state.issued.has("a14_child_b_claim")) {
    return [
      {
        id: "a14_child_b_claim",
        name: "team_task_update",
        args: { task_id: String(task.id), expected_revision: Number(task.revision), action: "claim" },
      },
    ]
  }
  const claimed = parseJson(state.results.get("a14_child_b_claim"))
  if (claimed?.status !== "in_progress") return null
  if (!state.issued.has("a14_child_b_bash")) {
    return [
      {
        id: "a14_child_b_bash",
        name: "bash",
        args: { description: "overlap write two", command: "echo two >> shared.txt; sleep 20" },
      },
    ]
  }
  if (!state.issued.has("a14_child_b_complete")) {
    return [
      {
        id: "a14_child_b_complete",
        name: "team_task_update",
        args: {
          task_id: String(task.id),
          expected_revision: Number(claimed.revision),
          action: "complete",
        },
      },
    ]
  }
  return null
}

describeM13("M13 native Teams: two real subagents share the native board", () => {
  let stub: Server
  let workspace = ""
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
      // Title provider requests are auxiliary; answer them without running the
      // role scripts so they never issue team tool calls.
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        answer(res, null, "M13 native teams")
        return
      }
      const state = readState(body)
      const script = scripts.get(state.role)
      answer(res, script ? script(state) : null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-teams-"))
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
    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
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

  test("root creates two tasks; two real subagents claim and complete them", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      getRuntimeTeamTasks,
      getRuntimeAgentInstances,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 native teams" })

    // Seed the root so it has a live Agent; the team switch needs one.
    scripts.set("seed", () => null)
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)

    scripts.set("root", rootScript())
    scripts.set("child-a", childScript("child-a", "M13 native task A"))
    scripts.set("child-b", childScript("child-b", "M13 native task B"))
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:root]] create and delegate" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })

    let board: Awaited<ReturnType<typeof getRuntimeTeamTasks>> | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      const tasks = board?.tasks ?? []
      if (tasks.length >= 2 && tasks.filter((task) => task.status === "completed").length >= 2) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(board?.live).toBe(true)
    const tasks = board?.tasks ?? []
    const taskA = tasks.find((task) => task.subject === "M13 native task A")
    const taskB = tasks.find((task) => task.subject === "M13 native task B")
    expect(taskA?.status).toBe("completed")
    expect(taskB?.status).toBe("completed")
    expect(taskA?.ownerId).toBeDefined()
    expect(taskB?.ownerId).toBeDefined()
    expect(taskA?.ownerId).not.toBe(taskB?.ownerId)

    const view = await getRuntimeAgentInstances(root.id)
    const children = (view?.instances ?? []).filter((instance) => instance.origin === "subagent")
    expect(children.length).toBeGreaterThanOrEqual(2)
  }, 600_000)

  test("A24 closing Teams keeps the active child; stopping one child stops its bash", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      getRuntimeTeamTasks,
      getRuntimeAgentInstances,
      getRuntimeSessionTools,
      interruptRuntimeSubagent,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a24" })
    scripts.set("a24-seed", () => null)
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:a24-seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    scripts.set("a24-root", a24RootScript())
    scripts.set("a24-long", a24LongScript("a24-long", "A24 long"))
    scripts.set("a24-short", childScript("a24-short", "A24 short"))
    // The root waits on the long child's subagent call, so do not await the
    // whole turn here: the test must close Teams and stop the child while that
    // turn is still active.
    const rootPrompt = promptRuntimeSession(
      root.id,
      [{ type: "text", text: "[[M13T:a24-root]] create tasks and delegate" }],
      { route: { provider: "octo-m13", model: "m13-model" } },
    ).catch(() => {})

    const logPath = path.join(workspace, "a24-long.log")
    const logLines = async () =>
      (await Bun.file(logPath).text().catch(() => ""))
        .split("\n")
        .filter((line) => line.length > 0).length

    let board: Awaited<ReturnType<typeof getRuntimeTeamTasks>> | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      const longTask = board?.tasks?.find((task) => task.subject === "A24 long")
      const shortTask = board?.tasks?.find((task) => task.subject === "A24 short")
      if (longTask?.status === "in_progress" && shortTask?.status === "completed" && (await logLines()) > 0) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    const longTask = board?.tasks?.find((task) => task.subject === "A24 long")
    const shortTask = board?.tasks?.find((task) => task.subject === "A24 short")
    expect(longTask?.status).toBe("in_progress")
    expect(shortTask?.status).toBe("completed")

    const view = await getRuntimeAgentInstances(root.id)
    const children = (view?.instances ?? []).filter((instance) => instance.origin === "subagent")
    const longChild = children.find(
      (instance) =>
        instance.dshSessionID === longTask?.ownerId ||
        instance.id === longTask?.ownerId ||
        instance.currentTask?.id === longTask?.id,
    )
    expect(longChild).toBeDefined()

    let rootTools = (await getRuntimeSessionTools(root.id))?.tools ?? []
    for (let attempt = 0; attempt < 40 && !rootTools.includes("team_task_create"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      rootTools = (await getRuntimeSessionTools(root.id))?.tools ?? []
    }
    expect(rootTools).toContain("team_task_create")
    const childToolsBefore = (await getRuntimeSessionTools(longChild!.dshSessionID))?.tools ?? []
    expect(childToolsBefore).toContain("team_task_create")

    await setRuntimeTeamTasksEnabled(root.id, false)
    let childTools: string[] = []
    for (let attempt = 0; attempt < 40; attempt++) {
      rootTools = (await getRuntimeSessionTools(root.id))?.tools ?? []
      childTools = (await getRuntimeSessionTools(longChild!.dshSessionID))?.tools ?? []
      if (!rootTools.includes("team_task_create") && !childTools.includes("team_task_create")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(rootTools).not.toContain("team_task_create")
    expect(childTools).not.toContain("team_task_create")

    // The active child's bash keeps running after Teams closes.
    const before = await logLines()
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(await logLines()).toBeGreaterThan(before)

    // Stop exactly this child; its bash must stop, but the other task stays completed.
    await interruptRuntimeSubagent(root.id, longChild!.dshSessionID)
    let previous = await logLines()
    let stable = 0
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const current = await logLines()
      stable = current === previous ? stable + 1 : 0
      previous = current
      if (stable >= 2) break
    }
    expect(stable).toBeGreaterThanOrEqual(2)
    const finalBoard = await getRuntimeTeamTasks(root.id)
    const finalLong = finalBoard?.tasks?.find((task) => task.subject === "A24 long")
    const finalShort = finalBoard?.tasks?.find((task) => task.subject === "A24 short")
    expect(finalShort?.status).toBe("completed")
    expect(finalLong?.status).toBe("in_progress")
    await rootPrompt
  }, 600_000)

  test("A07 parent reassigns one task and sends a message to only one child", async () => {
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
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a07" })
    scripts.set("a07-seed", () => null)
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:a07-seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    scripts.set("a07-root1", a07Root1())
    scripts.set("a07-root2", a07Root2())
    scripts.set("a07-child-a", a07ChildA())
    scripts.set("a07-child-b", childScript("a07-child-b", "A07 beta"))
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:a07-root1]] create and delegate" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })

    let board: Awaited<ReturnType<typeof getRuntimeTeamTasks>> | undefined
    for (let attempt = 0; attempt < 160; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      const tasks = board?.tasks ?? []
      const alpha = tasks.find((task) => task.subject === "A07 alpha")
      const beta = tasks.find((task) => task.subject === "A07 beta")
      if (
        alpha?.status === "in_progress" &&
        beta?.status === "completed" &&
        alpha.ownerId !== undefined &&
        beta.ownerId !== undefined
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const alphaTask = board?.tasks?.find((task) => task.subject === "A07 alpha")
    const betaTask = board?.tasks?.find((task) => task.subject === "A07 beta")
    expect(alphaTask?.status).toBe("in_progress")
    expect(betaTask?.status).toBe("completed")
    expect(alphaTask?.ownerId).toBeDefined()
    expect(betaTask?.ownerId).toBeDefined()

    const view = await getRuntimeAgentInstances(root.id)
    const children = (view?.instances ?? []).filter((instance) => instance.origin === "subagent")
    const childA = children.find(
      (instance) =>
        instance.dshSessionID === alphaTask?.ownerId ||
        instance.id === alphaTask?.ownerId ||
        instance.catalog?.name === "worker-a",
    )
    const childB = children.find(
      (instance) =>
        instance.dshSessionID === betaTask?.ownerId ||
        instance.id === betaTask?.ownerId ||
        instance.catalog?.name === "worker-b",
    )
    expect(childA).toBeDefined()
    expect(childB).toBeDefined()

    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:a07-root2]] reassign and message" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    let reassigned = board?.tasks?.find((task) => task.subject === "A07 alpha")
    for (let attempt = 0; attempt < 120; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      reassigned = board?.tasks?.find((task) => task.subject === "A07 alpha")
      if (reassigned?.ownerId === betaTask?.ownerId) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(reassigned?.ownerId).toBe(betaTask?.ownerId)
    expect(reassigned?.status).toBe("in_progress")

    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const childAMapping = RuntimeSessionMap.get(childA!.dshSessionID)
    const childASession =
      childA!.productSessionID ?? childAMapping?.octoSessionID ?? childA!.dshSessionID
    // The child's message view omits subagent user/inbox rows, so the model
    // request is the authoritative delivery evidence. The new turn appends a
    // second assistant response in that same conversation.
    let childAMessages = ""
    for (let attempt = 0; attempt < 120; attempt++) {
      childAMessages = JSON.stringify(await getRuntimeSessionMessages(childASession)) ?? ""
      if (childAMessages.split('"text":"done"').length - 1 >= 2) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(childAMessages.split('"text":"done"').length - 1).toBeGreaterThanOrEqual(2)

    const childARequests = requests
      .map((text) => {
        try {
          return asRecord(JSON.parse(text))
        } catch {
          return {}
        }
      })
      .filter((body) =>
        ((body.messages ?? []) as Array<Record<string, unknown>>).some(
          (message) => message.role === "user" && textOf(message).includes("[[M13T:a07-child-a]]"),
        ),
      )
    const delivered = childARequests
      .flatMap((body) => (body.messages ?? []) as Array<Record<string, unknown>>)
      .filter((message) => message.role === "user" && textOf(message).includes("A07 message"))
    expect(delivered).toHaveLength(1)

    const childBRequests = requests
      .map((text) => {
        try {
          return asRecord(JSON.parse(text))
        } catch {
          return {}
        }
      })
      .filter((body) =>
        ((body.messages ?? []) as Array<Record<string, unknown>>).some(
          (message) => message.role === "user" && textOf(message).includes("[[M13T:a07-child-b]]"),
        ),
      )
    expect(childBRequests.some((body) => JSON.stringify(body).includes("A07 message"))).toBe(false)
  }, 600_000)

  test("A14 overlapping write scopes warn; a stopped child leaves its task unfinished", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      getRuntimeTeamTasks,
      getRuntimeAgentInstances,
      interruptRuntimeSubagent,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a14" })
    scripts.set("a14-seed", () => null)
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13T:a14-seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    scripts.set("a14-root", a14Root())
    scripts.set("a14-child-a", a14ChildA())
    scripts.set("a14-child-b", a14ChildB())
    // The root's subagent tool calls wait for the children's first turns; do
    // not await the root prompt before observing the overlapping in-progress
    // window.
    const rootPrompt = promptRuntimeSession(
      root.id,
      [{ type: "text", text: "[[M13T:a14-root]] create and delegate" }],
      { route: { provider: "octo-m13", model: "m13-model" } },
    ).catch(() => {})

    const sharedPath = path.join(workspace, "shared.txt")
    const sharedText = async () => Bun.file(sharedPath).text().catch(() => "")
    let board: Awaited<ReturnType<typeof getRuntimeTeamTasks>> | undefined
    for (let attempt = 0; attempt < 160; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      const tasks = board?.tasks ?? []
      const one = tasks.find((task) => task.subject === "A14 one")
      const two = tasks.find((task) => task.subject === "A14 two")
      const text = await sharedText()
      const warned =
        (one?.writeScopeWarnings ?? []).some((warning) => warning.includes("overlap")) ||
        (two?.writeScopeWarnings ?? []).some((warning) => warning.includes("overlap"))
      if (
        one?.status === "in_progress" &&
        two?.status === "in_progress" &&
        warned &&
        text.includes("one") &&
        text.includes("two")
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const tasks = board?.tasks ?? []
    const one = tasks.find((task) => task.subject === "A14 one")
    const two = tasks.find((task) => task.subject === "A14 two")
    expect(one?.status).toBe("in_progress")
    expect(two?.status).toBe("in_progress")
    expect([...(one?.writeScopeWarnings ?? []), ...(two?.writeScopeWarnings ?? [])].some((warning) => warning.includes("overlap"))).toBe(true)
    expect(one?.ownerName).toBeDefined()
    expect(two?.ownerName).toBeDefined()
    const shared = await sharedText()
    expect(shared).toContain("one")
    expect(shared).toContain("two")

    const view = await getRuntimeAgentInstances(root.id)
    const children = (view?.instances ?? []).filter((instance) => instance.origin === "subagent")
    const childA = children.find(
      (instance) =>
        instance.dshSessionID === one?.ownerId ||
        instance.id === one?.ownerId ||
        instance.catalog?.name === "a14-a",
    )
    expect(childA).toBeDefined()
    await interruptRuntimeSubagent(root.id, childA!.dshSessionID)

    let completed = false
    for (let attempt = 0; attempt < 160; attempt++) {
      board = await getRuntimeTeamTasks(root.id)
      const latest = board?.tasks ?? []
      const beta = latest.find((task) => task.subject === "A14 two")
      completed = beta?.status === "completed"
      if (completed) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(completed).toBe(true)
    const finalTasks = board?.tasks ?? []
    expect(finalTasks.find((task) => task.subject === "A14 one")?.status).toBe("in_progress")
    expect(finalTasks.find((task) => task.subject === "A14 two")?.status).toBe("completed")
    const finalShared = await sharedText()
    expect(finalShared).toContain("one")
    expect(finalShared).toContain("two")
    await rootPrompt
  }, 600_000)
})
