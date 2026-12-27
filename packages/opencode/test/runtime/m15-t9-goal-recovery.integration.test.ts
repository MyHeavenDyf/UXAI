import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeM15 = DSH_BIN && NODE_BIN ? describe : describe.skip

type ModelRequest = {
  model?: string
  stream?: boolean
  tools?: Array<{ function?: { name?: string } }>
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

describeM15("M15 T9: cold goal recovery", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  let requestCount = 0

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as ModelRequest
        const id = `chatcmpl-${++requestCount}`
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        const text = body.tools && body.tools.length > 0 ? "ok" : "[]"
        return body.stream
          ? serveChunks(textChunks(id, created, model, text))
          : Response.json({
              id,
              object: "chat.completion",
              created,
              model,
              choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
            })
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t9-"))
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

  test("a cold goal keeps its real revision and its continue action is explicit", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const { getRuntimeGoal } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const sessionID = "ses_m15_goal"
    RuntimeSessionMap.upsert({
      dshSessionID: sessionID,
      octoSessionID: sessionID,
      directory: workspace,
      engine: "native",
      migrated: false,
    })

    let runtime = await getRuntime(workspace, undefined, { explicit: true })
    await runtime.submit(sessionID, [{ type: "text", text: "hello" }])
    for (let attempt = 0; attempt < 300; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const events = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []) as Array<{ type?: string }>
      if (events.some((event) => event.type === "turn/end")) break
    }

    await runtime.control.goalAction(sessionID, {
      action: "create",
      objective: "M15 cold goal recovery",
      maxGoalRounds: 1,
    })

    type GoalTestView = {
      id: string
      revision: number
      objective: string
      phase: string
      maxGoalRounds: number
      blockedReason?: { code?: string; message?: string }
      roundsStarted: number
      activation: string
    }

    let blocked = await getRuntimeGoal(sessionID)
    for (let attempt = 0; attempt < 300; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      blocked = await getRuntimeGoal(sessionID)
      if (
        blocked?.goal?.phase === "blocked" &&
        (blocked?.goal as GoalTestView | undefined)?.blockedReason?.code === "round-limit"
      ) {
        break
      }
    }
    const blockedGoal = blocked?.goal as GoalTestView | undefined
    expect(blockedGoal?.phase).toBe("blocked")
    expect(blockedGoal?.blockedReason?.code).toBe("round-limit")
    expect(blockedGoal?.revision).toBe(2)
    if (!blockedGoal) throw new Error("blocked goal missing")

    const beforeRestart = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []).length
    await stopRuntime()
    runtime = await getRuntime(workspace, undefined, { explicit: true })
    const cold = await getRuntimeGoal(sessionID)
    expect(cold?.live).toBe(false)
    const coldGoal = cold?.goal as GoalTestView | undefined
    expect(coldGoal).toBeDefined()
    if (!coldGoal) throw new Error("cold goal missing")
    expect(coldGoal.id).toBe(blockedGoal.id)
    expect(coldGoal.revision).toBe(blockedGoal.revision)
    expect(coldGoal.phase).toBe("blocked")
    expect(coldGoal.activation).toBe("disarmed")

    const afterColdRead = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []).length
    expect(afterColdRead).toBe(beforeRestart)

    await runtime.ensureLiveSession(sessionID)
    let resumeError: unknown
    try {
      await runtime.control.goalAction(sessionID, {
        action: "resume",
        ref: { id: coldGoal.id, revision: coldGoal.revision },
      })
    } catch (error) {
      resumeError = error
    }
    expect((resumeError as { code?: string } | undefined)?.code).toBe("GOAL_INVALID_TRANSITION")
    expect((resumeError as Error | undefined)?.message).toContain("exhausted 1 goal rounds")
    const afterRefusal = await getRuntimeGoal(sessionID)
    const afterRefusalGoal = afterRefusal?.goal as GoalTestView | undefined
    expect(afterRefusalGoal?.phase).toBe("blocked")
    expect(afterRefusalGoal?.revision).toBe(blockedGoal.revision)
  }, 90_000)

  test("the /goal command enters the native session command path", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace, undefined, { explicit: true })
    const sessionID = "ses_m15_goal_command"
    await runtime.submit(sessionID, [{ type: "text", text: "hello" }])
    for (let attempt = 0; attempt < 300; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const events = ((await runtime.control.events(sessionID, 0, 1000)).events ?? []) as Array<{ type?: string }>
      if (events.some((event) => event.type === "turn/end")) break
    }

    const executed = (await runtime.control.command(sessionID, "/goal M15 command goal")) as {
      execution?: { result?: { kind?: string } }
    }
    expect(executed.execution?.result?.kind).toBe("success")
    const goal = await runtime.control.goal(sessionID)
    expect(goal.goal?.objective).toBe("M15 command goal")
  }, 90_000)
})
