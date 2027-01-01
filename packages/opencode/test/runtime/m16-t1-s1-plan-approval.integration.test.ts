import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"

/**
 * M16-T1: the exit_plan_mode approval round-trip over public surfaces only
 * (charter ① + ③ + ④). Findings: SPIKES.md S-M16-1; decision D2.
 *
 * Coverage (task-book DoD):
 * - approve: answering the review with the intent's approve label ends the
 *   turn with "Plan approved" (test 1);
 * - revision: a custom answer becomes PLAN_REVISION_REQUESTED feedback to the
 *   model, which re-submits a revised plan; the loop closes with an approval
 *   (tests 1-staleness, 2, 3);
 * - dismiss: rejecting the review keeps plan mode active (test 4);
 * - staleness: a settled review cannot be re-answered (test 1);
 * - the intent {kind, approve, callId} reaches the product Question info
 *   end-to-end (test 1).
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeS1 = DSH_BIN && NODE_BIN ? describe : describe.skip

type ModelRequest = {
  model?: string
  stream?: boolean
  tools?: Array<{ function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_calls?: unknown }>
}

const PLAN_V1 = ["# S1 Probe Plan", "", "1) survey the boundary surfaces", "2) implement the plan primitives", "3) verify with the real DSH matrix"].join("\n")
const PLAN_V2 = ["# S1 Probe Plan (revised)", "", "1) survey the boundary surfaces", "2) implement the plan primitives", "3) verify with the real DSH matrix", "4) add a rollback step"].join("\n")

const sse = (chunks: unknown[]) => {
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

type Runtime = Awaited<ReturnType<(typeof import("../../src/runtime/service"))["getRuntime"]>>
type RuntimeEvent = { type?: string; data?: unknown }
type PendingQuestion = {
  id: import("../../src/question/schema").QuestionID
  questions: ReadonlyArray<{ question?: string; header?: string; detail?: string; options?: ReadonlyArray<{ label?: string; description?: string }>; intent?: { kind?: string; approve?: string; callId?: string } }>
}

describeS1("M16-T1: exit_plan_mode approval probe", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  const requests: ModelRequest[] = []
  /** Plans the mock model submits per exit_plan_mode call, in order. */
  let planQueue: string[] = []

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as ModelRequest
        requests.push(body)
        const id = `chatcmpl-${requests.length}`
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        const offeredTools = (body.tools ?? []).map((tool) => tool.function?.name).filter(Boolean)

        // In plan mode DSH offers `exit_plan_mode`; submit the next queued plan.
        const plan = offeredTools.includes("exit_plan_mode") ? planQueue.shift() : undefined
        if (plan !== undefined) {
          const arguments_ = JSON.stringify({ plan })
          return body.stream
            ? sse([
                {
                  id,
                  object: "chat.completion.chunk",
                  created,
                  model,
                  choices: [
                    {
                      index: 0,
                      delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-s1-exit", type: "function", function: { name: "exit_plan_mode", arguments: arguments_ } }] },
                      finish_reason: null,
                    },
                  ],
                },
                { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
              ])
            : Response.json({
                id,
                object: "chat.completion",
                created,
                model,
                choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call-s1-exit", type: "function", function: { name: "exit_plan_mode", arguments: arguments_ } }] }, finish_reason: "tool_calls" }],
              })
        }

        const text = "done"
        return body.stream
          ? sse([
              { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
              { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
            ])
          : Response.json({ id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] })
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m16-s1-"))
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

  let runtime: Runtime | undefined
  const runtimeFor = async (fresh = false) => {
    const service = await import("../../src/runtime/service")
    if (fresh) await service.stopRuntime().catch(() => {})
    runtime = await service.getRuntime(workspace, undefined, { explicit: true })
    return runtime
  }

  const waitFor = async (deadlineMs: number, probe: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < Math.ceil(deadlineMs / 100); attempt++) {
      if (await probe()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }

  const eventsOf = async (sessionID: string) => ((await runtime!.control.events(sessionID, 0, 5000)).events ?? []) as RuntimeEvent[]
  const turnEnded = async (sessionID: string) => (await eventsOf(sessionID)).some((event) => event.type === "turn/end")
  const exitPlanCallSeen = async (sessionID: string) =>
    (await eventsOf(sessionID)).some((event) => event.type === "tool/call" && JSON.stringify(event.data).includes("exit_plan_mode"))
  const toolResultTexts = async (sessionID: string) => (await eventsOf(sessionID)).filter((event) => event.type === "tool/result").map((event) => JSON.stringify(event.data))

  const pendingQuestions = async (): Promise<readonly PendingQuestion[]> => {
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Question } = await import("../../src/question")
    return WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const question = yield* Question.Service
            return (yield* question.list()) as readonly PendingQuestion[]
          }),
        ),
    })
  }

  /** Warm the session, enter plan mode and submit a planning prompt. */
  const enterPlanAndSubmit = async (sessionID: string, options?: { freshRuntime?: boolean }) => {
    await runtimeFor(options?.freshRuntime)
    // Production prompts go through session-view, which upserts the session
    // mapping; raw adapter submits do not. Without the mapping the question
    // bridge cancels the ask (mapping MISS → dismissed review).
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: workspace, migrated: false })

    await runtime!.submit(sessionID, [{ type: "text", text: "hello" }])
    expect(await waitFor(30_000, () => turnEnded(sessionID))).toBe(true)
    const entered = (await runtime!.control.command(sessionID, "/plan")) as { execution?: { result?: { kind?: string } } }
    expect(entered.execution?.result?.kind).toBe("success")
    await runtime!.submit(sessionID, [{ type: "text", text: "make a plan: survey, implement, verify" }])
    expect(await waitFor(60_000, () => exitPlanCallSeen(sessionID))).toBe(true)
  }

  const firstPending = async () => {
    expect(await waitFor(30_000, async () => (await pendingQuestions()).length > 0)).toBe(true)
    const pending = (await pendingQuestions())[0]!
    console.info(`[m16-s1] question payload: ${JSON.stringify(pending.questions)}`)
    return pending
  }

  test("approving ends the turn, and a settled review cannot be re-answered", async () => {
    const { Questions } = await import("../../src/runtime/question")
    planQueue = [PLAN_V1]
    const sessionID = "ses_m16_s1_approve"
    await enterPlanAndSubmit(sessionID)

    const pending = await firstPending()
    const info = pending.questions[0]!
    expect(info.question).toBe("Approve this plan and leave plan mode?")
    expect(info.detail?.startsWith("# ")).toBe(true)
    const labels = (info.options ?? []).map((option) => option.label)
    expect(labels).toContain("Approve")
    expect(labels).toContain("Keep planning")
    // M16-T1: the intent passthrough reaches the product Question info.
    expect(info.intent?.kind).toBe("plan-review")
    expect(info.intent?.approve).toBe("Approve")
    expect(info.intent?.callId).toBe("call-s1-exit")

    await Questions.reply(pending.id, [["Approve"]])
    expect(await waitFor(60_000, () => turnEnded(sessionID))).toBe(true)
    const results = (await toolResultTexts(sessionID)).join(" ")
    expect(results).toContain("Plan approved")

    // Staleness: the settled review refuses a second, conflicting answer.
    expect(await Questions.reply(pending.id, [["Keep planning"]])).toBe(false)
    expect((await toolResultTexts(sessionID)).join(" ")).toBe(results)
  }, 180_000)

  test("feedback becomes revision input and the model re-submits a revised plan", async () => {
    const { Questions } = await import("../../src/runtime/question")
    planQueue = [PLAN_V1, PLAN_V2]
    const sessionID = "ses_m16_s1_loop"
    await enterPlanAndSubmit(sessionID, { freshRuntime: true })

    // First review: answer with revision feedback.
    const first = await firstPending()
    await Questions.reply(first.id, [["please add a rollback step"]])

    // The model receives PLAN_REVISION_REQUESTED and submits the revised plan.
    expect(await waitFor(60_000, async () => (await pendingQuestions()).some((request) => request.id !== first.id))).toBe(true)
    const second = (await pendingQuestions()).find((request) => request.id !== first.id)!
    expect(second.questions[0]?.detail).toContain("rollback step")
    expect(second.questions[0]?.intent?.kind).toBe("plan-review")

    // Second review: approve the revised plan and close the loop.
    await Questions.reply(second.id, [["Approve"]])
    expect(await waitFor(60_000, () => turnEnded(sessionID))).toBe(true)
    const results = (await toolResultTexts(sessionID)).join(" ")
    expect(results).toContain("their feedback: please add a rollback step")
    expect(results).toContain("Plan approved")
  }, 240_000)

  test("a settled review cannot be approved again after a reconnect", async () => {
    const { Questions } = await import("../../src/runtime/question")
    planQueue = [PLAN_V1]
    const sessionID = "ses_c07_reconnect"
    await enterPlanAndSubmit(sessionID, { freshRuntime: true })

    const pending = await firstPending()
    await Questions.reply(pending.id, [["Approve"]])
    expect(await waitFor(60_000, () => turnEnded(sessionID))).toBe(true)
    const before = (await toolResultTexts(sessionID)).join(" ")
    expect(before).toContain("Plan approved")
    const approvalsBefore = before.split("Plan approved").length - 1

    // Reconnect: stop the runtime and take a fresh one for the same workspace.
    await runtimeFor(true)

    let reply: unknown
    try {
      reply = await Questions.reply(pending.id, [["Approve"]])
    } catch (error) {
      reply = `threw: ${String((error as Error).message).slice(0, 120)}`
    }
    const after = (await toolResultTexts(sessionID)).join(" ")
    const approvalsAfter = after.split("Plan approved").length - 1
    console.log("C07_RECONNECT", JSON.stringify({ reply, approvalsBefore, approvalsAfter }))
    expect(approvalsAfter).toBe(approvalsBefore)
  }, 240_000)

  test("dismissing the review keeps planning and ends the turn", async () => {
    const { Questions } = await import("../../src/runtime/question")
    planQueue = [PLAN_V1]
    const sessionID = "ses_m16_s1_dismiss"
    await enterPlanAndSubmit(sessionID, { freshRuntime: true })

    const pending = await firstPending()
    await Questions.reject(pending.id)
    expect(await waitFor(60_000, () => turnEnded(sessionID))).toBe(true)
    const results = (await toolResultTexts(sessionID)).join(" ")
    expect(results).toContain("dismissed the plan review")
    const projection = await runtime!.control.projection(sessionID, "plan")
    expect((projection.values.plan as { active?: boolean } | undefined)?.active).toBe(true)
  }, 180_000)
})
