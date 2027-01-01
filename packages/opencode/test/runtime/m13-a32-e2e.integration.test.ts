import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { spawn } from "node:child_process"
import os from "node:os"
import path from "node:path"

/**
 * M13 A32 end-to-end: one root goal delegates two native Team tasks to two real
 * DSH subagents. The children count a.txt/b.txt and write their counts; the
 * root aggregates report.md, validates it with a real bash command, and
 * completes the goal. Only the model provider is a stub.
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
  const role = userTexts.some((text) => text.includes("[[A32:child-a]]"))
    ? "child-a"
    : userTexts.some((text) => text.includes("[[A32:child-b]]"))
      ? "child-b"
      : userTexts.some((text) => text.includes("[[A32:seed]]"))
        ? "seed"
        : ""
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
  if (!state.issued.has("a32r1_create_a")) {
    return [
      {
        id: "a32r1_create_a",
        name: "team_task_create",
        args: { subject: "A32 count a", description: "count a.txt and write a.count", write_scopes: ["a.txt", "a.count"] },
      },
      {
        id: "a32r1_create_b",
        name: "team_task_create",
        args: { subject: "A32 count b", description: "count b.txt and write b.count", write_scopes: ["b.txt", "b.count"] },
      },
    ]
  }
  if (!state.issued.has("a32r1_sub_a")) {
    return [
      {
        id: "a32r1_sub_a",
        name: "subagent",
        args: {
          description: "count a.txt",
          prompt: "[[A32:child-a]] claim A32 count a, run wc -l a.txt, write a.count, complete the task",
          agent_preset: "octo_make",
        },
      },
      {
        id: "a32r1_sub_b",
        name: "subagent",
        args: {
          description: "count b.txt",
          prompt: "[[A32:child-b]] claim A32 count b, run wc -l b.txt, write b.count, complete the task",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  // End the round after delegating. DSH's goal-round driver waits for tree
  // work before starting the next round, so round 2 reads completed counts.
  return null
}

const rootRound2 = (state: RequestState): StubCall[] | null => {
  if (!state.issued.has("a32r2_cat")) {
    return [{ id: "a32r2_cat", name: "bash", args: { description: "read child counts", command: "cat a.count b.count" } }]
  }
  if (!state.issued.has("a32r2_write")) {
    const counts = (state.results.get("a32r2_cat") ?? "").match(/\d+/g)?.slice(0, 2) ?? []
    const a = Number(counts[0] ?? 0)
    const b = Number(counts[1] ?? 0)
    const report = `| file | lines |\n| --- | --- |\n| a.txt | ${a} |\n| b.txt | ${b} |\n| total | ${a + b} |\n`
    return [
      {
        id: "a32r2_write",
        name: "write",
        args: { file_path: "report.md", content: report },
      },
    ]
  }
  if (!state.issued.has("a32r2_validate")) {
    return [
      {
        id: "a32r2_validate",
        name: "bash",
        args: {
          description: "validate report",
          command:
            'test "$(cat a.count)" -eq 3 && test "$(cat b.count)" -eq 5 && test "$(wc -l < report.md)" -ge 5 && echo A32_OK',
        },
      },
      { id: "a32r2_get_goal", name: "get_goal", args: {} },
    ]
  }
  if (!state.issued.has("a32r2_complete")) {
    const goal = parseJson(state.results.get("a32r2_get_goal"))?.goal
    const record = asRecord(goal)
    if (typeof record.id !== "string" || typeof record.revision !== "number") return null
    return [
      {
        id: "a32r2_complete",
        name: "update_goal",
        args: { goal_id: record.id, revision: record.revision, action: "complete" },
      },
    ]
  }
  return null
}

const childScript =
  (prefix: string, file: string, subject: string) =>
  (state: RequestState): StubCall[] | null => {
    if (!state.issued.has(`${prefix}_list`)) {
      return [{ id: `${prefix}_list`, name: "team_task_list", args: { status: "pending" } }]
    }
    const tasks = parseJson(state.results.get(`${prefix}_list`))?.tasks
    if (!Array.isArray(tasks)) return null
    const task = tasks.map(asRecord).find((item) => item.subject === subject)
    if (task === undefined) return null
    const taskId = String(task.id)
    const revision = Number(task.revision)
    if (!state.issued.has(`${prefix}_claim`)) {
      return [
        {
          id: `${prefix}_claim`,
          name: "team_task_update",
          args: { task_id: taskId, expected_revision: revision, action: "claim" },
        },
      ]
    }
    const claimed = parseJson(state.results.get(`${prefix}_claim`))
    if (!state.issued.has(`${prefix}_bash`)) {
      return [{ id: `${prefix}_bash`, name: "bash", args: { description: "count lines", command: `wc -l ${file}` } }]
    }
    if (!state.issued.has(`${prefix}_write`)) {
      const count = /\b(\d+)\s+/.exec(state.results.get(`${prefix}_bash`) ?? "")?.[1] ?? "0"
      return [
        {
          id: `${prefix}_write`,
          name: "write",
          args: { file_path: `${file.replace(/\.txt$/, "")}.count`, content: `${count}\n` },
        },
      ]
    }
    if (!state.issued.has(`${prefix}_done`)) {
      return [
        {
          id: `${prefix}_done`,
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

describeM13("M13 A32 end-to-end: goal + teams + subagents + validation + deliverables", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  let restoreApprovals: (() => void) | undefined

  beforeAll(async () => {
    // 4b9c2dd11 的原生写入门禁要求宿主决定（tool-bridge → Approvals.request）。
    // 集成用例没有权限 UI 答复，这里按"无人值守策略允许写工具"处理：测试意图是
    // 验证业务流（目标 / 团队 / 交付件），不是验证拒绝路径。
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
        answer(res, null, "M13 A32")
        return
      }
      const state = readState(body)
      if (state.lastUser.includes("<goal_round>")) {
        answer(res, state.round <= 1 ? rootRound1(state) : rootRound2(state), "done")
        return
      }
      if (state.role === "seed") {
        answer(res, null, "seed done")
        return
      }
      if (state.role === "child-a") {
        answer(res, childScript("a32c1", "a.txt", "A32 count a")(state), "done")
        return
      }
      if (state.role === "child-b") {
        answer(res, childScript("a32c2", "b.txt", "A32 count b")(state), "done")
        return
      }
      answer(res, null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-a32-"))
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
    await writeFile(path.join(workspace, "a.txt"), "one\ntwo\nthree\n")
    await writeFile(path.join(workspace, "b.txt"), "one\ntwo\nthree\nfour\nfive\n")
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

    const git = (args: string[]) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn("git", args, { cwd: workspace, stdio: "ignore" })
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`git ${args.join(" ")} exited ${code}`))))
        child.on("error", reject)
      })
    await git(["init", "-q"])
    await git(["config", "user.email", "probe@example.com"])
    await git(["config", "user.name", "probe"])
    await git(["add", "."])
    await git(["commit", "-q", "-m", "baseline"])
  }, 240_000)

  afterAll(async () => {
    restoreApprovals?.()
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("the root goal completes with report.md and two completed team tasks", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      setRuntimeTeamTasksEnabled,
      runtimeGoalAction,
      getRuntimeGoal,
      getRuntimeTeamTasks,
      getRuntimeAgentInstances,
      getRuntimeSessionMessages,
      getRuntimeSessionDiff,
      shareRuntimeDeliverables,
      receivedSimulatedDeliverables,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 a32" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[A32:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await setRuntimeTeamTasksEnabled(root.id, true)
    await runtimeGoalAction(root.id, {
      action: "create",
      objective: "A32 count a.txt and b.txt with two subagents, write report.md, validate and complete",
      maxGoalRounds: 6,
    })

    let goal: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 180; attempt++) {
      goal = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (goal?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(goal?.phase).toBe("complete")

    const report = await Bun.file(path.join(workspace, "report.md")).text()
    expect(report).toContain("| a.txt | 3 |")
    expect(report).toContain("| b.txt | 5 |")
    expect(report).toContain("| total | 8 |")
    expect(await Bun.file(path.join(workspace, "a.count")).text()).toBe("3\n")
    expect(await Bun.file(path.join(workspace, "b.count")).text()).toBe("5\n")

    const board = await getRuntimeTeamTasks(root.id)
    const completed = (board?.tasks ?? []).filter((task) => task.status === "completed")
    expect(completed.map((task) => task.subject).sort()).toEqual(["A32 count a", "A32 count b"])
    expect(completed[0]?.ownerId).toBeDefined()
    expect(completed[1]?.ownerId).toBeDefined()
    expect(completed[0]?.ownerId).not.toBe(completed[1]?.ownerId)

    const view = await getRuntimeAgentInstances(root.id)
    const children = (view?.instances ?? []).filter((instance) => instance.origin === "subagent")
    expect(children.length).toBeGreaterThanOrEqual(2)

    const messages = JSON.stringify(await getRuntimeSessionMessages(root.id))
    expect(messages).toContain("A32_OK")

    // The real deliverable source: the session diff must list report.md as a
    // changed file, not just the workspace file the test can read directly.
    let diffs: Awaited<ReturnType<typeof getRuntimeSessionDiff>> = []
    for (let attempt = 0; attempt < 40; attempt++) {
      diffs = (await getRuntimeSessionDiff(root.id)) ?? []
      if (diffs.some((diff) => diff.file === "report.md")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const reportDiff = diffs.find((diff) => diff.file === "report.md")
    expect(reportDiff).toBeDefined()
    expect(reportDiff?.additions ?? 0).toBeGreaterThan(0)
    expect(reportDiff?.patch).toContain("a.txt")

    // A30: only an explicitly confirmed, currently authorized deliverable is
    // recorded by the simulated receiver; an injected path sends nothing.
    const beforeShare = receivedSimulatedDeliverables().length
    const receipt = await shareRuntimeDeliverables(root.id, {
      files: [{ sessionID: root.id, path: "report.md" }],
    })
    expect(receipt).toMatchObject({ live: true, receiver: "simulated", count: 1 })
    expect(receipt?.files).toEqual([{ sessionID: root.id, path: "report.md" }])
    expect(receivedSimulatedDeliverables().slice(beforeShare)).toEqual([
      expect.objectContaining({ rootSessionID: root.id, sessionID: root.id, path: "report.md" }),
    ])
    const afterConfirmed = receivedSimulatedDeliverables().length
    await expect(
      shareRuntimeDeliverables(root.id, { files: [{ sessionID: root.id, path: "not-a-deliverable.txt" }] }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" })
    expect(receivedSimulatedDeliverables().length).toBe(afterConfirmed)
  }, 900_000)
})
