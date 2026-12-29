import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M16-T3: the team/task journal events that drive the board event stream,
 * verified end-to-end on real DSH.
 *
 * DSH's team journal appends a `team/task` event to the root session's durable
 * log on every task-board mutation. T3's routes re-read the board projection
 * when one of those arrives as a raw runtime event (`session.event`
 * notification → adapter `onAnyEvent`). This probe writes to the board through
 * the product's own board adapter and asserts the journal events reach the
 * host in-process bus.
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeT3 = DSH_BIN && NODE_BIN ? describe : describe.skip

describeT3("M16-T3: team/task journal events reach the host bus", () => {
  let root: string
  let workspace: string
  let server: ReturnType<typeof Bun.serve>
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body = (await req.json()) as { model?: string; stream?: boolean }
        const id = `chatcmpl-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const model = body.model ?? "test-model"
        const text = "ok"
        const chunks = [
          { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
          { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ]
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
            controller.close()
          },
        })
        return body.stream
          ? new Response(stream, { headers: { "content-type": "text/event-stream" } })
          : Response.json({ id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] })
      },
    })
    const baseURL = `http://127.0.0.1:${server.port ?? 0}/v1`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m16-t3-"))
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

  test("board writes surface as raw team/task runtime events", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, getRuntimeAgentInstances, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { claimBoardStep, createBoardPlan } = await import("../../src/runtime/plan-board")
    const { isTeamTaskEvent } = await import("../../src/runtime/agent-task-events")

    const runtime = await getRuntime(workspace, undefined, { explicit: true })
    const created = await createRuntimeSession({ directory: workspace, title: "m16 t3 journal events" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "team task journal probe" }], {
      route: { provider: "octo-test", model: "test-model" },
    })
    for (let attempt = 0; attempt < 40; attempt++) {
      const view = await getRuntimeAgentInstances(created.id)
      const instance = view?.instances.find((item) => item.dshSessionID === mapping.dshSessionID)
      if (instance?.status === "idle") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    const journalEvents: Array<{ sessionId: string; seq: number; eventType: string }> = []
    const unsubscribe = runtime.onAnyEvent((event) => {
      if (event.type === "raw" && isTeamTaskEvent(event)) {
        journalEvents.push({ sessionId: event.sessionId, seq: event.seq, eventType: event.eventType })
      }
    })

    // Two board mutations: the create writes one task, the claim rewrites it.
    const plan = await createBoardPlan({
      title: "team/task journal events",
      sessionID: created.id,
      steps: [{ id: "build", title: "Build", verify: false }],
    })
    expect(plan.source).toBe("board")
    expect(plan.boardSyncState).toBe("linked")
    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: created.id })
    expect(claimed.ok).toBe(true)

    for (let attempt = 0; attempt < 20 && journalEvents.length < 2; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    unsubscribe()
    console.info(`[m16-t3] journal events observed: ${JSON.stringify(journalEvents)}`)

    expect(journalEvents.length).toBeGreaterThanOrEqual(2)
    expect(journalEvents.every((event) => event.sessionId === mapping.dshSessionID || event.sessionId === created.id)).toBe(true)
  }, 240_000)
})
