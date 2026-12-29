import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"

/**
 * M16-T1 S1 spike (kept as a regression probe): the exit_plan_mode approval
 * round-trip over public surfaces only (charter ① + ③ + ④).
 *
 * Findings (SPIKES.md S-M16-1, decision D2):
 * - In plan mode DSH offers `exit_plan_mode({plan})`; the plan must be markdown
 *   starting with a `#` heading (DSH validation, observed).
 * - The call routes a structured review question through `user-question/ask`:
 *   `{id: "plan-review", header, question, detail: <plan text>, options:
 *   [Approve, Keep planning], intent: {kind: "plan-review", approve, callId}}`.
 *   Answering `{selected: ["Approve"]}` approves; other selections or custom
 *   text keep planning (feedback reaches the model); `{cancelled: true}`
 *   dismisses the review.
 * - The host must send `capabilities: {userQuestions: true}` at initialize
 *   (already does) and the session mapping must exist (product prompts upsert
 *   it; raw adapter submits do not — this probe records it explicitly).
 * - `plan/mode` events exist in the event log; the plan projection exposes
 *   `{active, pending}`.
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

const PLAN_TEXT = ["# S1 Probe Plan", "", "1) survey the boundary surfaces", "2) implement the plan primitives", "3) verify with the real DSH matrix"].join("\n")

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

describeS1("M16-T1 S1: exit_plan_mode approval probe", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  const requests: ModelRequest[] = []
  let exitPlanEmitted = false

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

        // In plan mode DSH offers `exit_plan_mode`; call it once with the probe plan.
        if (!exitPlanEmitted && offeredTools.includes("exit_plan_mode")) {
          exitPlanEmitted = true
          const arguments_ = JSON.stringify({ plan: PLAN_TEXT })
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

  const waitFor = async (deadlineMs: number, probe: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < Math.ceil(deadlineMs / 100); attempt++) {
      if (await probe()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }

  const askAndAnswer = async (
    sessionID: string,
    answer: (question: { id: import("../../src/question/schema").QuestionID; questions: Array<{ id?: string; question?: string; header?: string; detail?: string; options?: Array<{ label?: string; description?: string }>; intent?: { kind?: string; approve?: string; callId?: string } }> }) => Promise<void>,
    options?: { freshRuntime?: boolean },
  ) => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Question } = await import("../../src/question")
    const { Questions } = await import("../../src/runtime/question")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    // A fresh DSH process isolates this probe from the previous session's
    // in-flight state (the m15-t7 cold-restart pattern).
    if (options?.freshRuntime) await stopRuntime().catch(() => {})
    const runtime = await getRuntime(workspace, undefined, { explicit: true })
    RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: workspace, migrated: false })

    const eventsOf = async () => ((await runtime.control.events(sessionID, 0, 5000)).events ?? []) as Array<{ type?: string; data?: unknown }>
    const turnEnded = async () => (await eventsOf()).some((event) => event.type === "turn/end")
    const exitPlanCallSeen = async () => (await eventsOf()).some((event) => event.type === "tool/call" && JSON.stringify(event.data).includes("exit_plan_mode"))
    const pendingQuestions = async () =>
      WithInstance.provide({
        directory: workspace,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const question = yield* Question.Service
              return yield* question.list()
            }),
          ),
      })

    await runtime.submit(sessionID, [{ type: "text", text: "hello" }])
    expect(await waitFor(30_000, turnEnded)).toBe(true)

    const entered = (await runtime.control.command(sessionID, "/plan")) as { execution?: { result?: { kind?: string } } }
    expect(entered.execution?.result?.kind).toBe("success")

    await runtime.submit(sessionID, [{ type: "text", text: "make a plan: survey, implement, verify" }])
    expect(await waitFor(60_000, exitPlanCallSeen)).toBe(true)
    expect(await waitFor(30_000, async () => (await pendingQuestions()).length > 0)).toBe(true)

    const pending = await pendingQuestions()
    const question = pending[0]!
    console.info(`[m16-s1] ${sessionID} question payload: ${JSON.stringify(question.questions)}`)
    await answer(question as never)

    expect(await waitFor(60_000, turnEnded)).toBe(true)

    const events = await eventsOf()
    const toolResults = events.filter((event) => event.type === "tool/result").map((event) => JSON.stringify(event.data))
    const planModeEvents = events.filter((event) => event.type === "plan/mode").map((event) => JSON.stringify(event.data))
    console.info(`[m16-s1] ${sessionID} tool results: ${toolResults.join(" | ").slice(0, 500)}`)
    console.info(`[m16-s1] ${sessionID} plan/mode events: ${planModeEvents.join(" | ")}`)
    const projection = await runtime.control.projection(sessionID, "plan")
    console.info(`[m16-s1] ${sessionID} projection after settle: ${JSON.stringify(projection.values)}`)
    return { events, toolResults, planModeEvents, projection }
  }

  test("approving the plan review answers the question and ends the turn", async () => {
    const { Questions } = await import("../../src/runtime/question")
    const settled = await askAndAnswer("ses_m16_s1_approve", async (question) => {
      // The product Info drops the DSH item id/intent (S1 finding): identify the
      // review by its stable question text, plan detail and option labels.
      expect(question.questions[0]?.question).toBe("Approve this plan and leave plan mode?")
      expect(question.questions[0]?.detail?.startsWith("# ")).toBe(true)
      const labels = (question.questions[0]?.options ?? []).map((option) => option.label)
      expect(labels).toContain("Approve")
      expect(labels).toContain("Keep planning")
      // M16-T1: the intent passthrough reaches the product Question info.
      expect(question.questions[0]?.intent?.kind).toBe("plan-review")
      expect(question.questions[0]?.intent?.approve).toBe("Approve")
      expect(question.questions[0]?.intent?.callId).toBe("call-s1-exit")
      await Questions.reply(question.id, [["Approve"]])
    })
    expect(settled.events.some((event) => event.type === "turn/end")).toBe(true)
  }, 180_000)

  test("answering with custom feedback keeps planning and reaches the model", async () => {
    const { Questions } = await import("../../src/runtime/question")
    exitPlanEmitted = false
    const settled = await askAndAnswer(
      "ses_m16_s1_feedback",
      async (question) => {
        expect(question.questions[0]?.question).toBe("Approve this plan and leave plan mode?")
        await Questions.reply(question.id, [["please add a rollback step"]])
      },
      { freshRuntime: true },
    )
    // The revision request with the user's feedback is fed back to the model.
    expect(settled.toolResults.join(" ")).toContain("rollback")
    expect((settled.projection.values.plan as { active?: boolean } | undefined)?.active).toBe(true)
  }, 180_000)
})
