import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 native Goal lifecycle: the model completes its own goal, the driver stops
 * at completion, and a finished goal can be followed by a new goal identity.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

type StubCall = { id: string; name: string; args: Record<string, unknown> }
type RequestState = { issued: Set<string>; results: Map<string, string> }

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

const goalRoundCount = () =>
  requests.filter((bodyText) => {
    if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) return false
    const body = asRecord(JSON.parse(bodyText))
    const lastUser = ((body.messages ?? []) as Array<Record<string, unknown>>)
      .filter((message) => message.role === "user")
      .at(-1)
    return lastUser !== undefined && textOf(lastUser).includes("<goal_round>")
  }).length

function readState(body: Record<string, unknown>): RequestState {
  const issued = new Set<string>()
  const results = new Map<string, string>()
  for (const message of (body.messages ?? []) as Array<Record<string, unknown>>) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string") issued.add(call.id)
      }
    }
    if (message.role === "tool") {
      results.set(String(message.tool_call_id ?? message.toolCallId ?? ""), textOf(message))
    }
  }
  return { issued, results }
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

async function slowAnswer(res: import("node:http").ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => {
    if (res.writableEnded || res.destroyed) return
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
  }
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  for (let index = 0; index < 300; index++) {
    if (res.writableEnded || res.destroyed) return
    await new Promise((resolve) => setTimeout(resolve, 100))
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: `slow-${index} ` } }] })
  }
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  res.write("data: [DONE]\n\n")
  res.end()
}

/** Read the current goal, then complete it. The prefix keeps goal rounds distinct
 * even though the conversation history still contains the previous goal's calls. */
const goalCompleteScript = (state: RequestState, prefix: string): StubCall[] | null => {
  if (!state.issued.has(`${prefix}_get`)) {
    return [{ id: `${prefix}_get`, name: "get_goal", args: {} }]
  }
  const goal = parseJson(state.results.get(`${prefix}_get`))?.goal
  const record = asRecord(goal)
  if (typeof record.id !== "string" || typeof record.revision !== "number") return null
  if (!state.issued.has(`${prefix}_complete`)) {
    return [
      {
        id: `${prefix}_complete`,
        name: "update_goal",
        args: { goal_id: record.id, revision: record.revision, action: "complete" },
      },
    ]
  }
  return null
}

describeM13("M13 native Goal lifecycle", () => {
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
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        answer(res, null, "M13 goal lifecycle")
        return
      }
      if (bodyText.includes("M14 pure goal body") && bodyText.includes("<goal_round>")) {
        answer(res, goalCompleteScript(readState(body), "m14ctx"), "done")
        return
      }
      if (bodyText.includes("M14 image goal") && bodyText.includes("<goal_round>")) {
        answer(res, goalCompleteScript(readState(body), "m14img"), "done")
        return
      }
      const lastUser = ((body.messages ?? []) as Array<Record<string, unknown>>)
        .filter((message) => message.role === "user")
        .at(-1)
      const lastText = lastUser === undefined ? "" : textOf(lastUser)
      if (lastText.includes("[[M13G:seed]]")) {
        answer(res, null, "seed done")
        return
      }
      if (lastText.includes("M13 goal edited")) {
        answer(res, goalCompleteScript(readState(body), "m13g3"), "done")
        return
      }
      if (lastText.includes("M13 goal edit") || lastText.includes("M13 goal restart")) {
        await slowAnswer(res)
        return
      }
      if (lastText.includes("M13 goal")) {
        const prefix = lastText.includes("M13 goal second") ? "m13g2" : "m13g1"
        answer(res, goalCompleteScript(readState(body), prefix), "done")
        return
      }
      answer(res, null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-goal-"))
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
            models: {
              "m13-model": {
                name: "M13 Model",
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

  test("a model-completed goal stops; a later goal gets a new identity", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      runtimeGoalAction,
      getRuntimeGoal,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 goal lifecycle" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13G:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })

    const created = await runtimeGoalAction(root.id, {
      action: "create",
      objective: "M13 goal complete",
      maxGoalRounds: 5,
    })
    const firstId = String(created?.goal?.id ?? "")
    expect(firstId.length).toBeGreaterThan(0)

    let firstGoal: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      firstGoal = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (firstGoal?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(firstGoal?.phase).toBe("complete")

    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const mapping = RuntimeSessionMap.byOctoSession(root.id)!
    const runtime = await getRuntime()
    for (let attempt = 0; attempt < 60; attempt++) {
      const state = await runtime.control.state(mapping.dshSessionID).catch(() => undefined)
      if (state && state.running === false && (state.queue ?? []).length === 0) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    const afterComplete = goalRoundCount()
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(goalRoundCount()).toBe(afterComplete)

    const second = await runtimeGoalAction(root.id, {
      action: "create",
      objective: "M13 goal second",
      maxGoalRounds: 5,
    })
    const secondId = String(second?.goal?.id ?? "")
    expect(secondId.length).toBeGreaterThan(0)
    expect(secondId).not.toBe(firstId)

    let secondGoal: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      secondGoal = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (secondGoal?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(secondGoal?.phase).toBe("complete")
  }, 600_000)

  test("a paused goal stays disarmed across a runtime restart and does not auto-continue", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      runtimeGoalAction,
      getRuntimeGoal,
    } = await import("../../src/runtime/session-view")

    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const root = await createRuntimeSession({ directory: workspace, title: "m13 goal restart" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13G:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    const created = await runtimeGoalAction(root.id, {
      action: "create",
      objective: "M13 goal restart",
      maxGoalRounds: 5,
    })
    const goalId = String(created?.goal?.id ?? "")
    expect(goalId.length).toBeGreaterThan(0)

    // Wait until the goal round really reached the provider.
    for (let attempt = 0; attempt < 60; attempt++) {
      if (
        requests.some(
          (bodyText) =>
            bodyText.includes("M13 goal restart") &&
            bodyText.includes("<goal_round>") &&
            !bodyText.includes("Generate the session title") &&
            !bodyText.includes("Update the session title"),
        )
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(
      requests.some(
        (bodyText) =>
          bodyText.includes("M13 goal restart") &&
          bodyText.includes("<goal_round>") &&
          !bodyText.includes("Generate the session title") &&
          !bodyText.includes("Update the session title"),
      ),
    ).toBe(true)

    const current = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(current?.id).toBe(goalId)
    await runtimeGoalAction(root.id, {
      action: "pause",
      ref: { id: goalId, revision: Number(current?.revision) },
    })

    let paused: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 60; attempt++) {
      paused = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (paused?.phase === "paused") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(paused?.phase).toBe("paused")
    const roundsBefore = goalRoundCount()

    await stopRuntime(workspace)
    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const after = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(after?.id).toBe(goalId)
    expect(after?.phase).toBe("paused")
    expect(after?.activation).toBe("disarmed")
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(goalRoundCount()).toBe(roundsBefore)
  }, 600_000)


  test("editing a paused goal keeps it paused, then resume starts one round with the new objective", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      runtimeGoalAction,
      getRuntimeGoal,
    } = await import("../../src/runtime/session-view")

    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const root = await createRuntimeSession({ directory: workspace, title: "m13 goal edit" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13G:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    const created = await runtimeGoalAction(root.id, {
      action: "create",
      objective: "M13 goal edit",
      maxGoalRounds: 5,
    })
    const goalId = String(created?.goal?.id ?? "")
    expect(goalId.length).toBeGreaterThan(0)

    for (let attempt = 0; attempt < 60; attempt++) {
      if (
        requests.some(
          (bodyText) =>
            bodyText.includes("M13 goal edit") &&
            bodyText.includes("<goal_round>") &&
            !bodyText.includes("Generate the session title") &&
            !bodyText.includes("Update the session title"),
        )
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    const current = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    await runtimeGoalAction(root.id, {
      action: "pause",
      ref: { id: goalId, revision: Number(current?.revision) },
    })
    let paused: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 60; attempt++) {
      paused = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (paused?.phase === "paused") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(paused?.phase).toBe("paused")

    const edited = await runtimeGoalAction(root.id, {
      action: "edit",
      objective: "M13 goal edited",
      ref: { id: goalId, revision: Number(paused?.revision) },
    })
    const editedGoal = edited?.goal as Record<string, unknown> | undefined
    expect(editedGoal?.id).toBe(goalId)
    expect(editedGoal?.objective).toBe("M13 goal edited")
    expect(editedGoal?.phase).toBe("paused")
    expect(editedGoal?.activation).toBe("disarmed")

    const pausedRounds = goalRoundCount()
    await new Promise((resolve) => setTimeout(resolve, 750))
    expect(goalRoundCount()).toBe(pausedRounds)

    await runtimeGoalAction(root.id, {
      action: "resume",
      ref: { id: goalId, revision: Number(editedGoal?.revision) },
    })
    for (let attempt = 0; attempt < 60; attempt++) {
      if (
        requests.some(
          (bodyText) =>
            bodyText.includes("M13 goal edited") &&
            bodyText.includes("<goal_round>") &&
            !bodyText.includes("Generate the session title") &&
            !bodyText.includes("Update the session title"),
        )
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    let completed: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 60; attempt++) {
      completed = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (completed?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(completed?.id).toBe(goalId)
    expect(completed?.objective).toBe("M13 goal edited")
    expect(completed?.phase).toBe("complete")
  }, 600_000)

  test("a context part stays out of a /goal objective and reaches the model", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, commandRuntimeNative, getRuntimeGoal } = await import("../../src/runtime/session-view")

    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const root = await createRuntimeSession({ directory: workspace, title: "m14 command context" })
    const objective = "M14 pure goal body\n  indented line"
    const before = requests.length

    const execution = await commandRuntimeNative(root.id, `/goal ${objective}`, [
      { type: "text", text: "[M14_CONTEXT] /tmp/artifacts\n---", synthetic: true, metadata: { context: true } },
    ])
    expect(execution?.kind).toBe("command")
    const created = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(created?.objective).toBe(objective)

    for (let attempt = 0; attempt < 120; attempt++) {
      if (
        requests
          .slice(before)
          .some(
            (bodyText) =>
              bodyText.includes("M14 pure goal body") &&
              bodyText.includes("[M14_CONTEXT]") &&
              bodyText.includes("<goal_round>"),
          )
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const goalRequests = requests
      .slice(before)
      .filter((bodyText) => bodyText.includes("M14 pure goal body") && bodyText.includes("<goal_round>"))
    expect(goalRequests.some((bodyText) => bodyText.includes("[M14_CONTEXT]"))).toBe(true)
    for (const bodyText of goalRequests) {
      const body = asRecord(JSON.parse(bodyText))
      const goalMessage = ((body.messages ?? []) as Array<Record<string, unknown>>)
        .filter((message) => asRecord(message).role === "user")
        .map(asRecord)
        .find((message) => textOf(message).includes("<goal_round>"))
      expect(goalMessage).toBeDefined()
      expect(textOf(goalMessage!)).not.toContain("[M14_CONTEXT]")
      expect(textOf(goalMessage!)).toContain("M14 pure goal body")
      expect(textOf(goalMessage!)).toContain("  indented line")
    }

    let completed: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      completed = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (completed?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(completed?.objective).toBe(objective)
    expect(completed?.phase).toBe("complete")
  }, 600_000)

  test("a command image reaches the model while the /goal objective stays clean", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, commandRuntimeNative, getRuntimeGoal } = await import("../../src/runtime/session-view")

    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const root = await createRuntimeSession({ directory: workspace, title: "m14 command image" })
    const objective = "M14 image goal"
    const before = requests.length

    const execution = await commandRuntimeNative(root.id, `/goal ${objective}`, [
      { type: "text", text: "[M14_CONTEXT] /tmp/artifacts\n---", synthetic: true, metadata: { context: true } },
      {
        type: "file",
        mime: "image/png",
        filename: "pixel.png",
        url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    ])
    expect(execution?.kind).toBe("command")
    const created = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
    expect(created?.objective).toBe(objective)

    for (let attempt = 0; attempt < 120; attempt++) {
      const seen = requests.slice(before)
      const hasImage = seen.some((bodyText) => bodyText.includes("iVBORw0KGgo") || bodyText.includes("image_url"))
      const hasGoalRound = seen.some(
        (bodyText) => bodyText.includes(objective) && bodyText.includes("<goal_round>"),
      )
      if (hasImage && hasGoalRound) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const goalRequests = requests
      .slice(before)
      .filter((bodyText) => bodyText.includes(objective) && bodyText.includes("<goal_round>"))
    expect(goalRequests.length).toBeGreaterThan(0)
    const imageRequest = requests
      .slice(before)
      .find((bodyText) => bodyText.includes("iVBORw0KGgo") || bodyText.includes("image_url"))
    expect(imageRequest).toBeDefined()
    expect(imageRequest).toContain("Reference attachments for the goal objective.")
    for (const bodyText of goalRequests) {
      const body = asRecord(JSON.parse(bodyText))
      const goalMessage = ((body.messages ?? []) as Array<Record<string, unknown>>)
        .filter((message) => asRecord(message).role === "user")
        .map(asRecord)
        .find((message) => textOf(message).includes("<goal_round>"))
      expect(goalMessage).toBeDefined()
      expect(textOf(goalMessage!)).not.toContain("[M14_CONTEXT]")
      expect(textOf(goalMessage!)).toContain(objective)
    }

    let completed: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      completed = (await getRuntimeGoal(root.id))?.goal as Record<string, unknown> | undefined
      if (completed?.phase === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(completed?.objective).toBe(objective)
    expect(completed?.phase).toBe("complete")
  }, 600_000)

  test("plan mode is readable from the DSH plan projection", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, commandRuntimeNative } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    await getRuntime(workspace, { provider: "octo-m13", model: "m13-model" }, { explicit: true })
    const root = await createRuntimeSession({ directory: workspace, title: "m14 plan projection" })
    const runtime = await getRuntime()
    const mapping = RuntimeSessionMap.byOctoSession(root.id)!

    await commandRuntimeNative(root.id, "/plan", [])
    const on = await runtime.control.projection(mapping.dshSessionID, "plan")
    expect((on.values.plan as { active?: boolean } | undefined)?.active).toBe(true)

    await commandRuntimeNative(root.id, "/plan off", [])
    const off = await runtime.control.projection(mapping.dshSessionID, "plan")
    expect((off.values.plan as { active?: boolean } | undefined)?.active).toBe(false)
  }, 600_000)

})
