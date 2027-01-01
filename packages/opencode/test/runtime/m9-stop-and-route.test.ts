import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M9-01 / M9-02 / M9-03 acceptance against a real DSH runtime.
 *
 * - a prompt is refused while a stop is being confirmed, and no turn starts;
 * - a confirmed stop really means nothing of the session runs any more: the
 *   queued inbox work is removed (DSH's cancel keeps it) and a turn that started
 *   after the stop was requested is never reported as stopped;
 * - a read path neither records nor changes the route a session ran on, while a
 *   prompt records the route it really used.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM9 = DSH_BIN ? describe : describe.skip

describeM9("M9 stop coordination and route persistence", () => {
  let stub: Server
  let workspace = ""
  let calls = 0
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      calls += 1
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : ""
      const slow = calls === 1 || body.includes("M9-SLOW")
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      if (slow) {
        for (let index = 0; index < 40; index++) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: `piece-${index} ` } }] })
        }
      } else {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "fast OK" } }] })
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m9-stop-"))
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
          "octo-m9": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M9",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m9-key" },
            models: { "m9-model": { name: "M9 Model" }, "m9-other": { name: "M9 Other" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m9"
    process.env.OPENCODE_RUNTIME_MODEL = "m9-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  /** Every `turn/start` the session's log holds; a session that was never materialized has none. */
  const turnStarts = async (dshSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const page = await runtime.control.events(dshSessionID, 0, 5_000).catch((error: unknown) => {
      if ((error as { code?: string } | undefined)?.code === "session/not-found") return { events: [] as unknown[] }
      throw error
    })
    return (page.events as Array<{ type?: string }>).filter((event) => event.type === "turn/start").length
  }

  /** The passive state of a session; one that was never materialized runs nothing. */
  const stateOf = async (dshSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const state = await runtime.control.state(dshSessionID).catch((error: unknown) => {
      if ((error as { code?: string } | undefined)?.code === "session/not-found") {
        return { cursor: 0, active: false, running: false, queue: [], pendingInput: [] }
      }
      throw error
    })
    return { runtime, state }
  }

  const waitFor = async (check: () => Promise<boolean>, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await check()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }

  test("a prompt is refused while the session is being stopped and no turn starts", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { SubmitGate } = await import("../../src/runtime/submit-gate")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 stop" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    const stop = SubmitGate.beginStop([mapping.dshSessionID])
    await expect(submitRuntimePromptAsync(created.id, [{ type: "text", text: "must not run" }])).rejects.toMatchObject({
      code: "session/stopping",
    })
    expect(await turnStarts(mapping.dshSessionID)).toBe(0)
    SubmitGate.endStop(stop)
  }, 120_000)

  test("a confirmed stop removes the queued inbox work and starts no further turn", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync, abortAndConfirmSession } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { SubmitGate } = await import("../../src/runtime/submit-gate")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 inbox" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    const runtime = await getRuntime(workspace)

    // The first stub answer is slow, so the turn stays running long enough for a
    // second prompt to be queued behind it.
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "slow turn" }])).toBe(true)
    expect(
      await waitFor(async () => (await runtime.control.state(mapping.dshSessionID)).running === true),
    ).toBe(true)
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "queued behind the turn" }])).toBe(true)
    expect(
      await waitFor(async () => ((await runtime.control.state(mapping.dshSessionID)).queue ?? []).length > 0),
    ).toBe(true)

    expect(await abortAndConfirmSession(created.id, 20_000)).toBe(true)
    const state = await runtime.control.state(mapping.dshSessionID)
    expect(state.running).toBe(false)
    expect((state.queue ?? []).length).toBe(0)
    // The queued prompt never became a turn.
    expect(await turnStarts(mapping.dshSessionID)).toBe(1)
    // The stop released the gate again.
    expect(SubmitGate.stopping(mapping.dshSessionID)).toBe(false)
  }, 240_000)

  test("a turn that starts after the watermark is detected", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync, turnStartedSince } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 watermark" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!

    const before = (await stateOf(mapping.dshSessionID)).state.cursor
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "watermark probe" }])).toBe(true)
    expect(await waitFor(async () => (await stateOf(mapping.dshSessionID)).state.running === false)).toBe(true)
    const { runtime } = await stateOf(mapping.dshSessionID)
    expect(await turnStartedSince(runtime.control, mapping.dshSessionID, before)).toBe(true)
    const after = (await stateOf(mapping.dshSessionID)).state.cursor
    expect(await turnStartedSince(runtime.control, mapping.dshSessionID, after)).toBe(false)
  }, 240_000)

  test("a read path records no route, a prompt records the route it ran on", async () => {
    const { getRuntime, runtimeForSession } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync, getRuntimeSessionMessages } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    // A session that exists in DSH but whose route was never recorded: the turn
    // is submitted on the runtime directly, so no prompt path wrote a route.
    const runtime = await getRuntime(workspace)
    const dshSessionID = `ses_m9_read_${Date.now().toString(36)}`
    const octoSessionID = `ses_m9_read_octo_${Date.now().toString(36)}`
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, migrated: false })
    await runtime.submit(dshSessionID, [{ type: "text", text: "read probe" }])
    await runtime.wait(dshSessionID)

    const read = await runtimeForSession(dshSessionID, workspace)
    expect(read.model).toBe("m9-model")
    expect((await getRuntimeSessionMessages(octoSessionID))?.length).toBeGreaterThan(0)
    // Reading must not decide which model a later recovery runs on.
    expect(RuntimeSessionMap.get(dshSessionID)?.provider).toBeUndefined()
    expect(RuntimeSessionMap.get(dshSessionID)?.model).toBeUndefined()

    // A prompt records the route it really used.
    const created = await createRuntimeSession({ directory: workspace, title: "m9 prompt route" })
    expect(
      await submitRuntimePromptAsync(created.id, [{ type: "text", text: "route probe" }], {
        route: { provider: "octo-m9", model: "m9-other" },
      }),
    ).toBe(true)
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(RuntimeSessionMap.get(mapping.dshSessionID)?.provider).toBe("octo-m9")
    expect(RuntimeSessionMap.get(mapping.dshSessionID)?.model).toBe("m9-other")
  }, 240_000)


  test("an accepted dispatch whose attempt died is recovered, not resubmitted (M9-05)", async () => {
    const { getRuntime, continueRecoveredPlan } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Dispatch } = await import("../../src/runtime/dispatch")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 accepted" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    // M9-05 covers the legacy TaskPlan compensation path. A native session owns
    // its own Goal driver and is never continued by a sweep (A09), so the
    // mapping binds the legacy engine before the plan is recovered.
    RuntimeSessionMap.upsert({
      dshSessionID: mapping.dshSessionID,
      octoSessionID: created.id,
      directory: workspace,
      engine: "legacy",
      migrated: false,
    })
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "accepted probe" }])).toBe(true)
    expect(await waitFor(async () => (await stateOf(mapping.dshSessionID)).state.running === false)).toBe(true)

    // The id of the prompt the log really holds.
    const runtime = await getRuntime(workspace)
    const page = await runtime.control.events(mapping.dshSessionID, 0, 5_000)
    const logged = (page.events as Array<{ type?: string; data?: { id?: string } }>).find(
      (event) => event.type === "user/message",
    )
    const messageID = logged?.data?.id
    expect(typeof messageID).toBe("string")

    const plan = TaskPlan.create({ title: "m9 accepted", sessionID: created.id, steps: [{ id: "build", title: "build" }] })
    const claim = Dispatch.begin({ planId: plan.planId, kind: "auto-continue", recoveryEpoch: 0 })
    expect(claim.claimed).toBe(true)
    expect(Dispatch.dispatching(claim.record.actionId, claim.owner)).toBe(true)
    expect(Dispatch.accepted(claim.record.actionId, claim.owner, messageID)).toBe(true)

    // The attempt died before it could commit its marker or settle the record.
    await continueRecoveredPlan(plan.planId, workspace)

    expect(Dispatch.get(claim.record.actionId)?.status).toBe("settled")
    expect(TaskPlan.status(plan.planId).autoContinue).toBe("submitted")
  }, 240_000)

  test("an accepted dispatch whose prompt is gone opens a new generation (M9-05)", async () => {
    const { continueRecoveredPlan } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { TaskPlan, planRecoveryEpoch } = await import("../../src/runtime/task-plan")
    const { Dispatch } = await import("../../src/runtime/dispatch")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 accepted gone" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    // Same as above: the recovery path under test is the legacy one (A09).
    RuntimeSessionMap.upsert({
      dshSessionID: mapping.dshSessionID,
      octoSessionID: created.id,
      directory: workspace,
      engine: "legacy",
      migrated: false,
    })
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "gone probe" }])).toBe(true)
    expect(await waitFor(async () => (await stateOf(mapping.dshSessionID)).state.running === false)).toBe(true)

    const plan = TaskPlan.create({ title: "m9 gone", sessionID: created.id, steps: [{ id: "build", title: "build" }] })
    const claim = Dispatch.begin({ planId: plan.planId, kind: "auto-continue", recoveryEpoch: 0 })
    expect(Dispatch.dispatching(claim.record.actionId, claim.owner)).toBe(true)
    // A receipt no log holds: the generation's prompt never reached DSH.
    expect(Dispatch.accepted(claim.record.actionId, claim.owner, "msg_m9_never_logged")).toBe(true)
    const epoch = planRecoveryEpoch(plan.planId)

    await continueRecoveredPlan(plan.planId, workspace)

    expect(planRecoveryEpoch(plan.planId)).toBeGreaterThan(epoch)
  }, 240_000)

  test("a provably absent submission is retryable although the session owns a live agent (M9-09)", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync, getRuntimeReceiptStatus } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { SubmitReceiptStore, placeholderFor } = await import("../../src/runtime/submit-receipt")
    const { createHash } = await import("node:crypto")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 receipt" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "receipt probe" }])).toBe(true)
    expect(await waitFor(async () => (await stateOf(mapping.dshSessionID)).state.running === false)).toBe(true)
    // The agent stays attached after the turn; that is not a running turn.
    expect((await stateOf(mapping.dshSessionID)).state.active).toBe(true)

    // The reconciler only proves absence when no prompt at all was logged since
    // the reservation (it allows one second of clock skew), so the earlier turn
    // has to be older than that window.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const blocks = [{ type: "text", text: "never sent" }]
    const hash = createHash("sha256").update(JSON.stringify(blocks)).digest("hex")
    expect(SubmitReceiptStore.begin(mapping.dshSessionID, "m9-absent", hash, placeholderFor(blocks))).toBe(true)

    expect((await getRuntimeReceiptStatus(created.id, "m9-absent")).status).toBe("retry")
  }, 240_000)

  test("a session whose stop cannot be confirmed is not deleted (M9-13)", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync, deleteRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { SubmitGate } = await import("../../src/runtime/submit-gate")
    const { RuntimeInstances } = await import("../../src/runtime/runtime-registry")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 delete" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "delete probe" }])).toBe(true)
    expect(await waitFor(async () => (await stateOf(mapping.dshSessionID)).state.running === false)).toBe(true)

    // A submit that never settles keeps the stop unconfirmed: deleting under it
    // would leave a turn writing a log that no longer exists.
    const ticket = SubmitGate.enter(mapping.dshSessionID)!
    expect(await deleteRuntimeSession(created.id)).toBe(false)
    expect(RuntimeSessionMap.byOctoSession(created.id)).toBeDefined()
    SubmitGate.leave(ticket)

    // Once the stop is confirmed the session is deleted, and nothing of it stays
    // bound in memory.
    expect(await deleteRuntimeSession(created.id)).toBe(true)
    expect(RuntimeSessionMap.byOctoSession(created.id)).toBeUndefined()
    expect(RuntimeInstances.forSession(mapping.dshSessionID)).toBeUndefined()
  }, 300_000)

  test("deleting a session stops its running turn first (M9-01 / M9-02 / M9-13)", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync, deleteRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "m9 delete running" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "M9-SLOW delete while running" }])).toBe(true)
    expect(await waitFor(async () => (await stateOf(mapping.dshSessionID)).state.running === true)).toBe(true)

    expect(await deleteRuntimeSession(created.id)).toBe(true)
    expect(RuntimeSessionMap.byOctoSession(created.id)).toBeUndefined()
  }, 300_000)

  test("switching the model of a session uses the runtime that already owns it (M9-11)", async () => {
    const { runtimeForPrompt } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync, getRuntimeSessionMessages } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const a = await createRuntimeSession({ directory: workspace, title: "m9 switch a" })
    const b = await createRuntimeSession({ directory: workspace, title: "m9 switch b" })
    expect(await submitRuntimePromptAsync(a.id, [{ type: "text", text: "a probe" }])).toBe(true)
    expect(await submitRuntimePromptAsync(b.id, [{ type: "text", text: "b probe" }])).toBe(true)
    const mappingA = RuntimeSessionMap.byOctoSession(a.id)!
    const mappingB = RuntimeSessionMap.byOctoSession(b.id)!
    expect(await waitFor(async () => (await stateOf(mappingA.dshSessionID)).state.running === false)).toBe(true)
    expect(await waitFor(async () => (await stateOf(mappingB.dshSessionID)).state.running === false)).toBe(true)

    const owner = await runtimeForPrompt(mappingA.dshSessionID, workspace)
    expect(owner.model).toBe("m9-model")

    // A switches model while B keeps the old one: a second runtime could not
    // resume A, whose write handle the first one still holds.
    const switched = await runtimeForPrompt(mappingA.dshSessionID, workspace, { provider: "octo-m9", model: "m9-other" })
    expect(switched).toBe(owner)
    expect(RuntimeSessionMap.get(mappingA.dshSessionID)?.model).toBe("m9-other")
    expect(RuntimeSessionMap.get(mappingB.dshSessionID)?.model).toBe("m9-model")

    expect(
      await submitRuntimePromptAsync(a.id, [{ type: "text", text: "switched probe" }], {
        route: { provider: "octo-m9", model: "m9-other" },
      }),
    ).toBe(true)
    expect(await waitFor(async () => (await stateOf(mappingA.dshSessionID)).state.running === false)).toBe(true)
    const rows = (await getRuntimeSessionMessages(a.id)) ?? []
    expect(JSON.stringify(rows)).toContain("switched probe")
  }, 300_000)

  test("a read path rebuilds the route the session really ran on", async () => {
    const { runtimeForSession } = await import("../../src/runtime/service")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const dshSessionID = `ses_m9_rebuild_${Date.now().toString(36)}`
    const octoSessionID = `ses_m9_rebuild_octo_${Date.now().toString(36)}`
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, migrated: false })
    RuntimeSessionMap.setRoute(dshSessionID, { provider: "octo-m9", model: "m9-other" })

    const runtime = await runtimeForSession(dshSessionID, workspace)
    // The default route is m9-model; a read must not fall back to it.
    expect(runtime.model).toBe("m9-other")
    expect(RuntimeSessionMap.get(dshSessionID)?.model).toBe("m9-other")
  }, 240_000)
})
