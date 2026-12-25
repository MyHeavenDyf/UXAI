import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { existsSync, readdirSync, rmSync } from "node:fs"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Reproduction tests for the defects registered in
 * `docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md` §2:
 *
 * - B06 (P1) task-bridge stores the raw DSH session id while owner / directory
 *   lookups expect the product (Octo) session id.
 * - B07 (P1) deleting one session stops the whole shared Runtime process.
 * - B12 (P1) `readSessionEvents` downgrades every 404 to an empty history page.
 *
 * M0 only writes the tests: each reproduction asserts the behaviour that is
 * correct **after** the fix, so it fails on today's code and is wrapped in
 * `test.failing`. Flip `test.failing` to `test` once the defect is fixed.
 *
 * No mocks: the B06 tests drive the real loopback task bridge against the real
 * database, the B07/B12 tests drive a real DSH runtime (gated on
 * `OCTO_DSH_BIN`, exactly like the other integration files in this directory).
 * The only stand-in is the model provider endpoint (a local SSE server), which
 * is an external dependency of the runtime and not code under test.
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
const describeDsh = DSH_BIN ? describe : describe.skip

const previousCwd = process.cwd()
const previousEnv = { ...process.env }

// ---------------------------------------------------------------- isolation
// Every `src/` module reads its flags and its database path at import time, so
// the isolated environment has to exist before the first dynamic import below.
const root = await mkdtemp(path.join(os.tmpdir(), "octo-repro-session-"))
const isolated = path.join(root, "isolated")
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
const dshHome = path.join(root, "dsh-home")

process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
process.env.OPENCODE_RUNTIME = "dsh"
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN ?? ""
process.env.OPENCODE_RUNTIME_DSH_HOME = dshHome
process.env.OPENCODE_RUNTIME_NODE_BIN = NODE_BIN
process.env.OPENCODE_RUNTIME_PROVIDER = "octo-repro-a"
process.env.OPENCODE_RUNTIME_MODEL = "a-model"
process.env.OPENCODE_RUNTIME_MAX_WORKSPACES = "4"
process.env.OPENCODE_RUNTIME_IDLE_MS = "3600000"
process.env.OCTO_TASK_AUTO_CONTINUE = "0"
process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
process.chdir(workspace)

// ------------------------------------------------------------- model stub
/** Every model request the runtime sent to the stub provider. */
const stubRequests: Array<Record<string, unknown>> = []
/** Requests parked until the test releases them (in-flight turn simulation). */
const gates = new Map<string, () => void>()
let stub: Server | undefined
let stubPort = 0

async function startStub() {
  stub = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}) as Record<string, unknown>
    stubRequests.push(body)
    const raw = JSON.stringify(body)
    const gate = /SLOW-GATE-(\w+)/.exec(raw)?.[1]
    if (gate) {
      await new Promise<void>((resolve) => gates.set(gate, resolve))
      gates.delete(gate)
    }
    try {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: `OK ${gate ?? "plain"}` } }] })
      send({
        id: "c",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    } catch {
      // The runtime was killed mid-turn: the socket is gone, which is the point
      // of the B07 reproduction.
    }
  })
  await new Promise<void>((resolve) => stub!.listen(0, "127.0.0.1", () => resolve()))
  stubPort = (stub!.address() as { port: number }).port
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: {
        "octo-repro-a": {
          npm: "@ai-sdk/openai-compatible",
          name: "Octo Repro A",
          options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "repro-key" },
          models: { "a-model": { name: "A Model" } },
        },
        "octo-repro-b": {
          npm: "@ai-sdk/openai-compatible",
          name: "Octo Repro B",
          options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "repro-key" },
          models: { "b-model": { name: "B Model" } },
        },
      },
    }),
  )
}

/** Release a parked model request once the runtime has really started the turn. */
async function releaseGate(name: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (!gates.has(name)) {
    if (Date.now() > deadline) throw new Error(`the runtime never started the gated turn ${name}`)
    await Bun.sleep(50)
  }
  gates.get(name)!()
}

async function waitForStubRequest(needle: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (!stubRequests.some((request) => JSON.stringify(request).includes(needle))) {
    if (Date.now() > deadline) throw new Error(`the runtime never sent a model request containing ${needle}`)
    await Bun.sleep(50)
  }
}

afterAll(async () => {
  const { stopRuntime } = await import("../../src/runtime/service")
  await stopRuntime().catch(() => {})
  process.chdir(previousCwd)
  // Restore in place: replacing the `process.env` object detaches it from the
  // real environment, so later files in the same bun process would set
  // variables that child processes never see (this broke the HttpApi suites in
  // a full-suite run).
  for (const key of Object.keys(process.env)) {
    if (!(key in previousEnv)) delete process.env[key]
  }
  Object.assign(process.env, previousEnv)
  if (stub) await new Promise<void>((resolve) => stub!.close(() => resolve()))
})

// ===================================================================== B06
describe("B06 task bridge keeps DSH ids and product ids apart", () => {
  const here = path.join(root, "b06-workspace")
  const elsewhere = path.join(root, "b06-other-workspace")
  let bridge: { url: string; close: () => Promise<void> } | undefined
  const token = "repro-b06-token"
  // B06 maps a cold session that has no live DSH runtime; it exercises the
  // legacy TaskPlan path. The board-backed bridge path is covered by the
  // real-DSH board tests, so pin this describe to legacy mode explicitly.
  let previousBoardMode: string | undefined

  beforeAll(() => {
    previousBoardMode = process.env.OPENCODE_RUNTIME_TASK_BOARD
  })

  const call = async (route: string, body?: Record<string, unknown>) => {
    const response = await fetch(`${bridge!.url}${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }

  beforeEach(async () => {
    process.env.OPENCODE_RUNTIME_TASK_BOARD = "off"
    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_owner",
      octoSessionID: "ses_octo_owner",
      directory: here,
      migrated: false,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_other",
      octoSessionID: "ses_octo_other",
      directory: elsewhere,
      migrated: false,
    })
    const { startTaskBridge } = await import("../../src/runtime/task-bridge")
    bridge = await startTaskBridge({ token })
  })

  afterEach(async () => {
    await bridge?.close()
    bridge = undefined
    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
    if (previousBoardMode === undefined) delete process.env.OPENCODE_RUNTIME_TASK_BOARD
    else process.env.OPENCODE_RUNTIME_TASK_BOARD = previousBoardMode
  })

  // B06 复现：缺陷修复后把 test.failing 改为 test
  test("the session that owns a plan can cancel it through the model tools; resume is a product operation", async () => {
    const created = await call("/runtime/task/plan/create", {
      title: "bridge owned",
      steps: [{ id: "a", title: "a" }],
      // What `octo_plan_create` sends: the DSH agent session id.
      sessionId: "ses_dsh_owner",
    })
    expect(created.status).toBe(200)
    const planId = String(created.body.planId)

    const resumed = await call("/runtime/task/plan/resume", { planId, sessionId: "ses_dsh_owner" })
    // M8 B-03 / D-M8-04: requeueing running attempts needs a confirmed stop.
    expect(resumed.status).toBe(403)

    const cancelled = await call("/runtime/task/plan/cancel", { planId, sessionId: "ses_dsh_owner" })
    expect(cancelled.status).toBe(200)
    // M9-14: the model asks for a cancel; the plan enters `cancelling` and is
    // final only once the host confirmed that the executing turn stopped.
    expect((cancelled.body as { phase?: string }).phase).toBe("cancelling")
    expect((cancelled.body as { acceptance?: string }).acceptance).not.toBe("cancelled")

    // Fail-closed: another session (and an unmapped one) still may not touch it.
    const other = await call("/runtime/task/plan/create", {
      title: "not yours",
      steps: [{ id: "a", title: "a" }],
      sessionId: "ses_dsh_owner",
    })
    const otherPlanId = String(other.body.planId)
    expect((await call("/runtime/task/plan/resume", { planId: otherPlanId, sessionId: "ses_dsh_other" })).status).not.toBe(200)
    expect((await call("/runtime/task/plan/cancel", { planId: otherPlanId, sessionId: "ses_dsh_unknown" })).status).not.toBe(200)
  })

  // B06 复现：缺陷修复后把 test.failing 改为 test
  test("a plan created by the model resolves to its product session, workspace and DSH session", async () => {
    const { TaskPlan, planBelongsToDirectory, planDshSessionID } = await import("../../src/runtime/task-plan")
    const created = await call("/runtime/task/plan/create", {
      title: "bridge owned",
      steps: [{ id: "a", title: "a" }],
      sessionId: "ses_dsh_owner",
    })
    const planId = String(created.body.planId)

    // Directory ownership (auto-continue only continues plans of its workspace).
    expect(planBelongsToDirectory(planId, here)).toBe(true)
    expect(planBelongsToDirectory(planId, elsewhere)).toBe(false)
    // The DSH session the auto-continue prompt must be submitted to.
    expect(planDshSessionID(planId)).toBe("ses_dsh_owner")
    // The product lists a session's plans by the product session id.
    expect(TaskPlan.list({ sessionID: "ses_octo_owner" }).items.map((plan) => plan.planId)).toContain(planId)
    expect(TaskPlan.list({ sessionID: "ses_octo_other" }).items.map((plan) => plan.planId)).not.toContain(planId)
  })
})

// ===================================================================== B12
describeDsh("B12 a materialized session whose event log is gone must not read as empty", () => {
  beforeAll(async () => {
    await startStub()
  })

  /** Remove one session's durable DSH log, the way a lost/corrupt home would. */
  function removeSessionLog(dshSessionID: string) {
    const sessionsRoot = path.join(dshHome, "sessions")
    if (!existsSync(sessionsRoot)) throw new Error(`no DSH session store under ${sessionsRoot}`)
    let removed = 0
    for (const scope of readdirSync(sessionsRoot)) {
      const dir = path.join(sessionsRoot, scope, dshSessionID)
      if (!existsSync(dir)) continue
      rmSync(dir, { recursive: true, force: true })
      removed += 1
    }
    if (removed === 0) throw new Error(`no durable log for ${dshSessionID} under ${sessionsRoot}`)
  }

  // B12 复现：缺陷修复后把 test.failing 改为 test
  test("reading the history of a materialized session with a lost log surfaces a diagnosable error", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, getRuntimeSessionMessages } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const session = await createRuntimeSession({ directory: workspace, title: "b12 history" })
    await promptRuntimeSession(session.id, [{ type: "text", text: "b12 probe" }])
    const before = (await getRuntimeSessionMessages(session.id)) ?? []
    expect(JSON.stringify(before)).toContain("b12 probe")

    // The session really exists and really has history; only its durable log is
    // gone (disk loss, a wiped DSH home, a half-restored backup).
    await stopRuntime()
    removeSessionLog(RuntimeSessionMap.byOctoSession(session.id)!.dshSessionID)
    // The workspace was explicitly stopped by the test; an implicit read must
    // not start it again. Start it explicitly before checking the lost log.
    await getRuntime(workspace, undefined, { explicit: true })

    // A diagnosable failure, not a silently empty conversation.
    await expect(getRuntimeSessionMessages(session.id)).rejects.toThrow()
  }, 240_000)

  test("a session that was never materialized still reads as an empty history", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, getRuntimeSessionMessages } = await import("../../src/runtime/session-view")
    await getRuntime(workspace, undefined, { explicit: true })
    // Guard for the fix: the empty page is correct for a session the runtime
    // never materialized (the product maps it before the first prompt).
    const session = await createRuntimeSession({ directory: workspace, title: "b12 empty" })
    expect(await getRuntimeSessionMessages(session.id)).toEqual([])
  }, 240_000)
})

// ===================================================================== B07
describeDsh("B07 deleting one session must not take the shared runtime down", () => {
  beforeAll(async () => {
    await startStub()
  })

  // B07 复现：缺陷修复后把 test.failing 改为 test
  test("deleting session C leaves the process that serves sessions A and B running", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, deleteRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )

    const a = await createRuntimeSession({ directory: workspace, title: "b07 A" })
    const b = await createRuntimeSession({ directory: workspace, title: "b07 B" })
    const c = await createRuntimeSession({ directory: workspace, title: "b07 C" })
    await promptRuntimeSession(a.id, [{ type: "text", text: "b07 A probe" }])
    await promptRuntimeSession(b.id, [{ type: "text", text: "b07 B probe" }])

    const before = await getRuntime(workspace)
    expect(before.pid).toBeNumber()

    expect(await deleteRuntimeSession(c.id)).toBe(true)

    // Same workspace, same provider, same model: A and B keep the same process.
    const after = await getRuntime(workspace)
    expect(after.pid).toBe(before.pid)
  }, 240_000)

  // B07 复现：缺陷修复后把 test.failing 改为 test
  test("deleting session C does not interrupt session A's in-flight turn", async () => {
    const { createRuntimeSession, promptRuntimeSession, deleteRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )

    const a = await createRuntimeSession({ directory: workspace, title: "b07 A live" })
    const c = await createRuntimeSession({ directory: workspace, title: "b07 C live" })
    await promptRuntimeSession(a.id, [{ type: "text", text: "b07 A warmup" }])

    const pending = promptRuntimeSession(a.id, [{ type: "text", text: "SLOW-GATE-a" }])
    // Never let an unhandled rejection escape before the assertion below.
    const settled = pending.then(
      (message) => ({ ok: true as const, message }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForStubRequest("SLOW-GATE-a")

    expect(await deleteRuntimeSession(c.id)).toBe(true)
    await releaseGate("a")

    const outcome = await settled
    expect(outcome.ok).toBe(true)
    expect(JSON.stringify(outcome.ok ? outcome.message : outcome.error)).toContain("OK a")
  }, 240_000)

  // B07 复现：已翻转（真实 DSH 下连续通过；本分支与 HEAD 行为一致）。
  test("migrating session A to another model does not stop the process serving session B", async () => {
    const { runtimeForSession } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const a = await createRuntimeSession({ directory: workspace, title: "b07 A migrate" })
    const b = await createRuntimeSession({ directory: workspace, title: "b07 B migrate" })
    await promptRuntimeSession(a.id, [{ type: "text", text: "b07 A route a" }])
    await promptRuntimeSession(b.id, [{ type: "text", text: "b07 B route a" }])

    const bDsh = RuntimeSessionMap.byOctoSession(b.id)!.dshSessionID
    const before = await runtimeForSession(bDsh, workspace)
    expect(before.pid).toBeNumber()

    // The composer switched A to another provider/model of the same workspace.
    // Only A may be released and re-bound; B keeps the process it is bound to.
    // (A's own turn is not the subject here: today it fails with `busy` because
    // the shared process is killed while A's write handle is still open.)
    await promptRuntimeSession(a.id, [{ type: "text", text: "b07 A route b" }], {
      route: { provider: "octo-repro-b", model: "b-model" },
    }).catch(() => undefined)

    const after = await runtimeForSession(bDsh, workspace)
    expect(after.pid).toBe(before.pid)
  }, 240_000)
})
