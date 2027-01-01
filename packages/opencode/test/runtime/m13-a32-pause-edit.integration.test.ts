import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 A32 branch combination: pause while a child is in a controllable wait,
 * confirm the paused goal starts no new round, edit the objective while paused,
 * resume, and let round 2 finish. The existing team task is not duplicated.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

type StubCall = { id: string; name: string; args: Record<string, unknown> }
type RequestState = { issued: Set<string>; results: Map<string, string>; lastUser: string; role: string; round: number }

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
  const userTexts = messages.filter((message) => message.role === "user").map(textOf)
  const lastText = userTexts.at(-1) ?? ""
  const role = userTexts.some((text) => text.includes("[[A32P:child]]")) ? "child" : "root"
  const round = Number(/Round:\s*(\d+)/.exec(lastText)?.[1] ?? 0)
  return { issued, results, lastUser: lastText, role, round }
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

const rootRound1 = (state: RequestState): StubCall[] | null => {
  if (!state.issued.has("a32p_create")) {
    return [
      {
        id: "a32p_create",
        name: "team_task_create",
        args: { subject: "A32P child task", description: "slow child then result", write_scopes: ["result.txt"] },
      },
    ]
  }
  if (!state.issued.has("a32p_sub")) {
    return [
      {
        id: "a32p_sub",
        name: "subagent",
        args: {
          description: "slow child",
          prompt: "[[A32P:child]] claim A32P child task, sleep 6, write result.txt, complete the task",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

const rootRound2 = (state: RequestState): StubCall[] | null => {
  if (!state.issued.has("a32p_cat")) {
    return [{ id: "a32p_cat", name: "bash", args: { description: "read child result", command: "cat result.txt" } }]
  }
  if (!state.issued.has("a32p_write")) {
    const result = (state.results.get("a32p_cat") ?? "").trim()
    return [
      {
        id: "a32p_write",
        name: "write",
        args: { file_path: "report.md", content: `# A32 pause/edit\n\n${result}\n` },
      },
    ]
  }
  if (!state.issued.has("a32p_validate")) {
    return [
      {
        id: "a32p_validate",
        name: "bash",
        args: {
          description: "validate report",
          command: 'test -f report.md && grep -q "child-result" report.md && echo A32P_OK',
        },
      },
      { id: "a32p_get_goal", name: "get_goal", args: {} },
    ]
  }
  if (!state.issued.has("a32p_complete")) {
    const goal = parseJson(state.results.get("a32p_get_goal"))?.goal
    const record = asRecord(goal)
    if (typeof record.id !== "string" || typeof record.revision !== "number") return null
    return [
      {
        id: "a32p_complete",
        name: "update_goal",
        args: { goal_id: record.id, revision: record.revision, action: "complete" },
      },
    ]
  }
  return null
}

const childScript = (state: RequestState): StubCall[] | null => {
  if (!state.issued.has("a32p_child_list")) {
    return [{ id: "a32p_child_list", name: "team_task_list", args: {} }]
  }
  const tasks = parseJson(state.results.get("a32p_child_list"))?.tasks
  if (!Array.isArray(tasks)) return null
  const task = tasks.map(asRecord).find((item) => item.subject === "A32P child task")
  if (task === undefined) return null
  if (!state.issued.has("a32p_child_claim")) {
    return [
      {
        id: "a32p_child_claim",
        name: "team_task_update",
        args: { task_id: String(task.id), expected_revision: Number(task.revision), action: "claim" },
      },
    ]
  }
  const claimed = parseJson(state.results.get("a32p_child_claim"))
  if (claimed?.status !== "in_progress") return null
  if (!state.issued.has("a32p_child_bash")) {
    return [
      {
        id: "a32p_child_bash",
        name: "bash",
        args: { description: "slow child wait", command: "sleep 10; echo child-result > result.txt" },
      },
    ]
  }
  if (!state.issued.has("a32p_child_done")) {
    return [
      {
        id: "a32p_child_done",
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

describeM13("M13 A32 pause/edit/resume branch combination", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  let restoreApprovals: (() => void) | undefined

  beforeAll(async () => {
    // 4b9c2dd11 的原生写入门禁要求宿主决定（tool-bridge → Approvals.request）。
    // 集成用例没有权限 UI 答复，这里按"无人值守策略允许写工具"处理：测试意图是
    // 验证业务流，不是验证拒绝路径。
    const { Approvals } = await import("../../src/runtime/approval")
    const original = Approvals.request.bind(Approvals)
    Approvals.request = async (params, gate) => {
      if (["bash", "write", "edit", "apply_patch"].includes(params.toolName)) return "allowed-once"
      return original(params, gate)
    }
    // Bun shares module state across test files in one process: restore it so the
    // approval suites that follow still see the real gate.
    restoreApprovals = () => {
      Approvals.request = original
    }
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const bodyText = chunks.length ? Buffer.concat(chunks).toString("utf8") : "{}"
      requests.push(bodyText)
      const body = asRecord(JSON.parse(bodyText))
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        answer(res, null, "A32P pause/edit")
        return
      }
      const state = readState(body)
      if (state.role === "child") {
        answer(res, childScript(state), "done")
        return
      }
      if (state.lastUser.includes("<goal_round>")) {
        answer(res, state.round <= 1 ? rootRound1(state) : rootRound2(state), "done")
        return
      }
      if (state.lastUser.includes("[[A32P:seed]]")) {
        answer(res, null, "seed done")
        return
      }
      answer(res, null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-a32p-"))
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
    restoreApprovals?.()
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("pause while the child runs, edit while paused, resume and finish without duplicating the task", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      getRuntimeTeamTasks,
      runtimeGoalAction,
      getRuntimeGoal,
      getRuntimeSessionMessages,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a32 pause/edit" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[A32P:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    await runtimeGoalAction(root.id, {
      action: "create",
      objective: "A32P original objective",
      maxGoalRounds: 5,
    })

    let taskInProgress = false
    for (let attempt = 0; attempt < 120; attempt++) {
      const tasks = (await getRuntimeTeamTasks(root.id))?.tasks ?? []
      taskInProgress = tasks.some((task) => task.subject === "A32P child task" && task.status === "in_progress")
      if (taskInProgress) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(taskInProgress).toBe(true)

    const current = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(current?.phase).toBe("active")
    await runtimeGoalAction(root.id, {
      action: "pause",
      ref: { id: String(current!.id), revision: Number(current!.revision) },
    })
    expect(((await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined)?.phase).toBe("paused")

    let childTaskCompleted = false
    for (let attempt = 0; attempt < 80; attempt++) {
      const tasks = (await getRuntimeTeamTasks(root.id))?.tasks ?? []
      childTaskCompleted = tasks.some((task) => task.subject === "A32P child task" && task.status === "completed")
      if (childTaskCompleted) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(childTaskCompleted).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const paused = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(paused?.phase).toBe("paused")
    expect(paused?.roundsStarted).toBe(1)

    // A32 also restarts during the pause. The disarmed paused goal and the
    // completed child task must survive; no new round may start.
    await stopRuntime(workspace)
    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const restarted = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(restarted?.id).toBe(paused?.id)
    expect(restarted?.phase).toBe("paused")
    expect(restarted?.activation).toBe("disarmed")
    expect(restarted?.roundsStarted).toBe(1)

    await runtimeGoalAction(root.id, {
      action: "edit",
      ref: { id: String(restarted!.id), revision: Number(restarted!.revision) },
      objective: "A32P edited objective",
    })
    const edited = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(edited?.phase).toBe("paused")
    expect(edited?.objective).toBe("A32P edited objective")
    expect(edited?.roundsStarted).toBe(1)

    await runtimeGoalAction(root.id, {
      action: "resume",
      ref: { id: String(edited!.id), revision: Number(edited!.revision) },
    })

    let complete: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 180; attempt++) {
      complete = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (complete?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(complete?.phase).toBe("complete")
    expect(complete?.objective).toBe("A32P edited objective")
    expect(complete?.roundsStarted).toBe(2)

    const report = await Bun.file(path.join(workspace, "report.md")).text()
    expect(report).toContain("child-result")
    const messages = JSON.stringify(await getRuntimeSessionMessages(root.id))
    expect(messages).toContain("A32P_OK")

    const finalBoard = await getRuntimeTeamTasks(root.id)
    const tasks = finalBoard?.tasks ?? []
    expect(tasks.filter((task) => task.subject === "A32P child task")).toHaveLength(1)
    expect(tasks.find((task) => task.subject === "A32P child task")?.status).toBe("completed")
  }, 900_000)

  test("A21: pause, edit, then clear while the child is still running keeps the child task visible", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      getRuntimeTeamTasks,
      runtimeGoalAction,
      getRuntimeGoal,
      getRuntimeSessionMessages,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a21 clear" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[A32P:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    await runtimeGoalAction(root.id, {
      action: "create",
      objective: "A21 original objective",
      maxGoalRounds: 5,
    })

    let taskInProgress = false
    for (let attempt = 0; attempt < 120; attempt++) {
      const tasks = (await getRuntimeTeamTasks(root.id))?.tasks ?? []
      taskInProgress = tasks.some((task) => task.subject === "A32P child task" && task.status === "in_progress")
      if (taskInProgress) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(taskInProgress).toBe(true)

    const current = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(current?.phase).toBe("active")
    await runtimeGoalAction(root.id, {
      action: "pause",
      ref: { id: String(current!.id), revision: Number(current!.revision) },
    })
    const paused = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(paused?.phase).toBe("paused")
    await runtimeGoalAction(root.id, {
      action: "edit",
      ref: { id: String(paused!.id), revision: Number(paused!.revision) },
      objective: "A21 edited objective",
    })
    const edited = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(edited?.phase).toBe("paused")
    expect(edited?.objective).toBe("A21 edited objective")

    const boardBefore = await getRuntimeTeamTasks(root.id)
    expect(boardBefore?.tasks?.find((task) => task.subject === "A32P child task")?.status).toBe("in_progress")
    await runtimeGoalAction(root.id, {
      action: "clear",
      ref: { id: String(edited!.id), revision: Number(edited!.revision) },
    })
    const cleared = (await getRuntimeGoal(root.id))?.goal
    expect(cleared ?? undefined).toBeUndefined()

    let childCompleted = false
    for (let attempt = 0; attempt < 120; attempt++) {
      const tasks = (await getRuntimeTeamTasks(root.id))?.tasks ?? []
      childCompleted = tasks.some((task) => task.subject === "A32P child task" && task.status === "completed")
      if (childCompleted) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(childCompleted).toBe(true)
    const boardAfter = await getRuntimeTeamTasks(root.id)
    expect(boardAfter?.tasks?.find((task) => task.subject === "A32P child task")?.status).toBe("completed")
    const messages = JSON.stringify(await getRuntimeSessionMessages(root.id))
    expect(messages).toContain("A32P child task")
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    expect((await getRuntimeGoal(root.id))?.goal ?? undefined).toBeUndefined()
  }, 600_000)
})
