import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Phase E (process-level acceptance):
 * 1. Host/DSH process is killed while plan steps are running; restarting the
 *    runtime requeues safe steps and blocks side-effect steps until forced.
 * 2. Cancelling a running product turn actually aborts the DSH turn (the slow
 *    upstream is cut off and the session stays usable for the next turn).
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describePhaseE = DSH_BIN ? describe : describe.skip

describePhaseE("process-level task acceptance", () => {
  const previousEnv = { ...process.env }
  let server: Server
  let workspace = ""
  let calls = 0

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      calls += 1
      const slow = calls === 1
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      if (slow) {
        for (let index = 0; index < 300; index++) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          if (res.writableEnded || res.destroyed) return
          send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: `piece-${index} ` } }] })
        }
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "SLOW-END" } }] })
      } else {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "fast OK" } }] })
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const address = server.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-phase-e-"))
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
          "phase-e": {
            npm: "@ai-sdk/openai-compatible",
            name: "Phase E",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "phase-e-key" },
            models: { "phase-e-model": { name: "Phase E Model" } },
          },
        },
      }),
    )

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "phase-e"
    process.env.OPENCODE_RUNTIME_MODEL = "phase-e-model"
    process.env.OCTO_TASK_AUTO_CONTINUE = "0"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.env = previousEnv
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  test("killing the DSH process mid-plan requeues safe steps and blocks side effects", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const { TaskPlan } = await import("../../src/runtime/task-plan")

    const plan = TaskPlan.create({
      title: "kill recovery",
      steps: [
        { id: "safe", title: "safe" },
        { id: "deploy", title: "deploy", sideEffect: true },
      ],
    })
    expect(TaskPlan.claim(plan.planId, "safe").ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "deploy").ok).toBe(true)

    const runtime = await getRuntime(workspace)
    expect(runtime.pid).toBeNumber()
    // Simulate a hard host/DSH kill, not a graceful dispose.
    process.kill(runtime.pid!, "SIGKILL")
    await new Promise((resolve) => setTimeout(resolve, 500))
    await stopRuntime(workspace)

    // Recovery only resumes steps whose executor is gone or whose lease ran
    // out (ninth review P0-05 / M8-06); these were claimed before any runtime
    // existed, so model a host crash the way it leaves them: no executor this
    // process knows, and a lease that ran out. A dead pid alone proves nothing
    // any more — it may have been reused.
    const { TaskRegistry } = await import("../../src/runtime/task-registry")
    const deadOwner = Bun.spawnSync([process.execPath, "-e", "process.exit(0)"]).pid
    for (const task of TaskRegistry.list()) {
      if (task.kind === "plan.step" && (task.payload as { planId?: string }).planId === plan.planId) {
        TaskRegistry.update(task.id, {
          payload: { ...(task.payload as object), ownerPid: deadOwner, leaseExpiresAt: Date.now() - 1_000 } as never,
        })
      }
    }

    // Starting again runs recoverInterruptedPlans(): safe steps are requeued,
    // side-effect steps stay blocked until an operator forces them.
    await getRuntime(workspace, undefined, { explicit: true })
    const status = TaskPlan.status(plan.planId)
    const safe = status.steps.find((step) => step.stepId === "safe")
    const deploy = status.steps.find((step) => step.stepId === "deploy")
    expect(safe).toMatchObject({ status: "queued", resumeBlocked: false })
    expect(deploy).toMatchObject({ status: "queued", resumeBlocked: true })
    expect(TaskPlan.claim(plan.planId, "deploy")).toEqual({ ok: false, reason: "resume-blocked" })
  }, 300_000)

  test("cancel aborts the running DSH turn and keeps the session usable", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { abortRuntimeSession, createRuntimeSession, getRuntimeSessionMessages, promptRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    const runtime = await getRuntime(workspace, undefined, { explicit: true })
    const session = await createRuntimeSession({ directory: workspace, title: "phase-e cancel" })
    const route = { provider: "phase-e", model: "phase-e-model" }

    const events: Array<{ type: string; reason?: unknown }> = []
    const unsubscribe = runtime.subscribe(session.id, (event) => events.push(event as never))
    const waitFor = async (check: () => boolean, timeout = 20_000) => {
      const deadline = Date.now() + timeout
      while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
      return check()
    }

    const first = promptRuntimeSession(session.id, [{ type: "text", text: "slow probe" }], { route })
    // Cancel once the upstream is actually streaming, not before DSH starts.
    expect(await waitFor(() => events.some((event) => event.type === "part.delta"))).toBe(true)
    await abortRuntimeSession(session.id)
    const outcome = await first.catch((error: unknown) => ({ error }))
    unsubscribe()
    const firstText =
      outcome && "parts" in outcome
        ? outcome.parts.map((part) => ("text" in part ? (part.text ?? "") : "")).join("")
        : ""
    const ended = events.find((event) => event.type === "turn.ended")
    expect(ended?.reason).toMatchObject({ kind: "aborted" })
    // The abort cut the 30s stream short: the final marker never arrived.
    expect(firstText).not.toContain("SLOW-END")

    // The DSH session survives cancellation: the next turn answers normally.
    const second = await promptRuntimeSession(session.id, [{ type: "text", text: "fast probe" }], { route })
    const secondText = (second?.parts ?? []).map((part) => ("text" in part ? (part.text ?? "") : "")).join("")
    expect(secondText).toContain("fast OK")
    const rows = (await getRuntimeSessionMessages(session.id)) ?? []
    expect(rows.length).toBeGreaterThanOrEqual(3)
    expect(runtime.pid).toBeNumber()
  }, 300_000)
})
