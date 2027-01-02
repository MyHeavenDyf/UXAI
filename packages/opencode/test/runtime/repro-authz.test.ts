import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Reproduction tests for the authorization defects registered in
 * `docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md` §2:
 *
 * - B01 (P0) model-side `force` bypasses the `resumeBlocked` confirmation gate
 * - B03 (P0) the loopback task bridge is open to any session
 * - B15 (P1) manual sign-off identity is client free text / model self-report
 * - B17 (P0) one bearer token for all five bridges, handed to the model side
 *
 * Every test asserts the behavior the fixed code must have, so each one fails
 * on the current code and is wrapped in `test.failing(...)` to keep the suite
 * green. When a defect is fixed, flip `test.failing` to `test` (see the comment
 * above each test) — the test then turns red until the assertion is satisfied.
 *
 * No mocks: the real task bridge HTTP server, the real plan store and the real
 * DSH runtime are exercised.
 */

const TOKEN = "repro-authz-token"
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }

type Bridge = { url: string; close: () => Promise<void> }
type BridgeResponse = { status: number; ok: boolean; body: Record<string, unknown> | null }

let root: string
let ownerWorkspace: string
let foreignWorkspace: string
let runtimeWorkspace: string
let bridge: Bridge
let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap

const call = async (method: "GET" | "POST", route: string, body?: unknown): Promise<BridgeResponse> => {
  const response = await fetch(bridge.url + route, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  return {
    status: response.status,
    ok: response.ok,
    body: text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : null,
  }
}

const stepOf = (planId: string, stepId: string) =>
  TaskPlan.status(planId).steps.find((step) => step.stepId === stepId)!

/** A side-effect step whose attempt was interrupted: requeued but confirmation-gated. */
function interruptedSideEffectPlan(sessionID?: string) {
  const plan = TaskPlan.create({
    title: "b01 side effect",
    ...(sessionID === undefined ? {} : { sessionID }),
    steps: [{ id: "deploy", title: "deploy to production", sideEffect: true }],
  })
  const claimed = TaskPlan.claim(plan.planId, "deploy")
  expect(claimed.ok).toBe(true)
  // The host process died mid-step: the attempt is requeued and gated.
  TaskPlan.resume(plan.planId)
  expect(stepOf(plan.planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: true })
  return plan.planId
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "octo-repro-authz-"))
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

  await mkdir(path.join(root, "ws-owner"), { recursive: true })
  await mkdir(path.join(root, "ws-foreign"), { recursive: true })
  await mkdir(path.join(root, "ws-runtime"), { recursive: true })
  // realpath: `Instance.directory` resolves symlinks (macOS /var), and the
  // product route compares it with the session mapping verbatim.
  ownerWorkspace = await realpath(path.join(root, "ws-owner"))
  foreignWorkspace = await realpath(path.join(root, "ws-foreign"))
  runtimeWorkspace = await realpath(path.join(root, "ws-runtime"))

  // B17 needs a real DSH child process; `Flag` snapshots the environment when
  // it is first imported, so the runtime coordinates must be set up front.
  process.env.OPENCODE_RUNTIME = "dsh"
  process.env.OPENCODE_RUNTIME_DSH_BIN = process.env.OCTO_DSH_BIN
  process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
  process.env.OPENCODE_RUNTIME_PROFILE = "octo"
  process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"
  // Starting a runtime recovers interrupted plans; keep it from prompting.
  process.env.OCTO_TASK_AUTO_CONTINUE = "0"

  // The host still knows the task-bridge coordinates; B17 proves they are never
  // handed to the model-side process (the model-side plugin that used to read
  // them is deleted, R-109 / M10-A-10).
  process.env.OCTO_TASK_BRIDGE_URL = "http://127.0.0.1:0"
  process.env.OCTO_TASK_BRIDGE_TOKEN = TOKEN

  const [{ TaskPlan: plan }, { RuntimeSessionMap: map }, { startTaskBridge }] = await Promise.all([
    import("../../src/runtime/task-plan"),
    import("../../src/runtime/session-map"),
    import("../../src/runtime/task-bridge"),
  ])
  TaskPlan = plan
  RuntimeSessionMap = map
  bridge = await startTaskBridge({ token: TOKEN })
  process.env.OCTO_TASK_BRIDGE_URL = bridge.url

  RuntimeSessionMap.upsert({
    dshSessionID: "ses_repro_owner",
    octoSessionID: "ses_repro_owner_octo",
    directory: ownerWorkspace,
    migrated: false,
  })
  RuntimeSessionMap.upsert({
    dshSessionID: "ses_repro_foreign",
    octoSessionID: "ses_repro_foreign_octo",
    directory: foreignWorkspace,
    migrated: false,
  })
})

afterAll(async () => {
  await bridge?.close()
})

describe("B01 model-side force bypasses the side-effect confirmation gate", () => {
  // B01 复现：缺陷修复后把 test.failing 改为 test
  test("octo_plan_claim with force:true must not replay an interrupted side-effect step", async () => {
    const planId = interruptedSideEffectPlan()

    // This is exactly what the model-side tool `octo_plan_claim` sends.
    const response = await call("POST", "/runtime/task/plan/claim", {
      planId,
      stepId: "deploy",
      force: true,
      sessionId: "ses_repro_owner",
    })

    const claimed = response.ok && (response.body as { ok?: boolean } | null)?.ok === true
    expect(claimed).toBe(false)
    // The gate is still closed: the step stays queued and confirmation-gated.
    expect(stepOf(planId, "deploy")).toMatchObject({ status: "queued", resumeBlocked: true })
    TaskPlan.cancel(planId)
  })

  // B01 复现：缺陷修复后把 test.failing 改为 test
  test("octo_plan_ready with force:true must not offer an interrupted side-effect step", async () => {
    const planId = interruptedSideEffectPlan()

    const response = await call("GET", `/runtime/task/plan/ready?planId=${planId}&force=true&sessionId=ses_repro_owner`)

    const steps = (response.body as { steps?: Array<{ stepId: string }> } | null)?.steps ?? []
    expect(steps.map((step) => step.stepId)).not.toContain("deploy")
    TaskPlan.cancel(planId)
  })

  // B01 复现：缺陷修复后把 test.failing 改为 test
  test("the model-facing tool schema must not expose a force parameter", async () => {
    // R-109 / M10-A-10: the model-side DSH plugin that used to register its own
    // copy of these tools is deleted. The only model-facing surface left is the
    // host plan tool, and the schema DSH receives is what the tool bridge emits
    // for it (`/runtime/tool/list` → `toJsonSchema(def.parameters)`).
    // Imported one after another, `with-instance` first: entering the app layer
    // through `@/effect/app-runtime` directly leaves its import cycle half
    // initialized (TDZ on `defaultLayer`), which breaks every later import.
    const { Effect } = await import("effect")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("@/effect/app-runtime")
    const Tool = await import("../../src/tool/tool")
    const planTools = await import("../../src/runtime/plan-tools")
    const { toJsonSchema } = await import("@/util/effect-zod")
    // Real tool definitions, resolved exactly like `ToolRegistry` does.
    const schemas = await WithInstance.provide({
      directory: ownerWorkspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const claim = yield* planTools.OctoPlanClaimTool
            const ready = yield* planTools.OctoPlanReadyTool
            const claimDef = yield* Tool.init(claim)
            const readyDef = yield* Tool.init(ready)
            return {
              claim: { id: claimDef.id, parameters: toJsonSchema(claimDef.parameters as never) as { properties?: Record<string, unknown> } },
              ready: { id: readyDef.id, parameters: toJsonSchema(readyDef.parameters as never) as { properties?: Record<string, unknown> } },
            }
          }),
        ),
    })

    expect(schemas.claim.id).toBe("octo_plan_claim")
    expect(schemas.ready.id).toBe("octo_plan_ready")
    for (const tool of [schemas.claim, schemas.ready]) {
      const properties = Object.keys(tool.parameters.properties ?? {})
      // The schema is the real one (not an empty object), and it has no `force`.
      expect(properties).toContain("planId")
      expect(properties).not.toContain("force")
    }
  })
})

describe("B03 the task bridge is open to any session", () => {
  // B03 复现：缺陷修复后把 test.failing 改为 test
  test("a session from another workspace must not claim a step of a plan it does not own", async () => {
    const plan = TaskPlan.create({
      title: "b03 claim",
      sessionID: "ses_repro_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })

    const response = await call("POST", "/runtime/task/plan/claim", {
      planId: plan.planId,
      stepId: "build",
      sessionId: "ses_repro_foreign",
    })

    const claimed = response.ok && (response.body as { ok?: boolean } | null)?.ok === true
    expect(claimed).toBe(false)
    expect(stepOf(plan.planId, "build")).toMatchObject({ status: "queued" })
    TaskPlan.cancel(plan.planId)
  })

  // B03 复现：缺陷修复后把 test.failing 改为 test
  test("GET list/status/ready must not expose another session's tasks", async () => {
    const plan = TaskPlan.create({
      title: "b03 read",
      sessionID: "ses_repro_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })

    const status = await call("GET", `/runtime/task/plan/status?planId=${plan.planId}&sessionId=ses_repro_foreign`)
    expect(status.ok).toBe(false)

    const ready = await call("GET", `/runtime/task/plan/ready?planId=${plan.planId}&sessionId=ses_repro_foreign`)
    expect(ready.ok).toBe(false)

    const list = await call("GET", "/runtime/task/list?sessionId=ses_repro_foreign")
    const tasks = (list.body as { tasks?: Array<{ id: string }> } | null)?.tasks
    const leaked = Array.isArray(tasks) && tasks.some((task) => task.id === `${plan.planId}:build`)
    expect(leaked).toBe(false)
    TaskPlan.cancel(plan.planId)
  })

  // B03 复现：缺陷修复后把 test.failing 改为 test
  test("a foreign session must not checkpoint, complete or fail another session's running step", async () => {
    const plan = TaskPlan.create({
      title: "b03 mutate",
      sessionID: "ses_repro_owner_octo",
      steps: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
        { id: "c", title: "c" },
      ],
    })
    const fences = new Map<string, number>()
    for (const stepId of ["a", "b", "c"]) {
      const claimed = TaskPlan.claim(plan.planId, stepId)
      expect(claimed.ok).toBe(true)
      if (claimed.ok) fences.set(stepId, claimed.fence)
    }

    const checkpoint = await call("POST", "/runtime/task/plan/checkpoint", {
      planId: plan.planId,
      stepId: "a",
      data: { injected: true },
      sessionId: "ses_repro_foreign",
    })
    expect(checkpoint.ok).toBe(false)
    expect(stepOf(plan.planId, "a").checkpoints).toEqual([])

    const complete = await call("POST", "/runtime/task/plan/complete", {
      planId: plan.planId,
      stepId: "b",
      fence: fences.get("b"),
      verification: { passed: true, detail: "foreign session says done" },
      sessionId: "ses_repro_foreign",
    })
    expect(complete.ok).toBe(false)
    expect(stepOf(plan.planId, "b").status).toBe("running")

    const fail = await call("POST", "/runtime/task/plan/fail", {
      planId: plan.planId,
      stepId: "c",
      fence: fences.get("c"),
      error: "foreign session sabotaged the step",
      sessionId: "ses_repro_foreign",
    })
    expect(fail.ok).toBe(false)
    expect(stepOf(plan.planId, "c").status).toBe("running")

    TaskPlan.cancel(plan.planId)
  })
})

describe("M8 B-01 the bridge authorizes one plan and executes another", () => {
  /** Two plans: one the caller owns, one it must never touch. */
  const twoPlans = () => ({
    own: TaskPlan.create({
      title: "m8 b01 own",
      sessionID: "ses_repro_owner_octo",
      steps: [{ id: "build", title: "build" }],
    }),
    foreign: TaskPlan.create({
      title: "m8 b01 foreign",
      sessionID: "ses_repro_foreign_octo",
      steps: [{ id: "build", title: "build" }],
    }),
  })

  test("a query planId the caller owns must not authorize a body planId it does not", async () => {
    const { own, foreign } = twoPlans()

    const response = await call("POST", `/runtime/task/plan/claim?planId=${own.planId}`, {
      planId: foreign.planId,
      stepId: "build",
      sessionId: "ses_repro_owner",
    })

    expect(response.status).toBe(403)
    expect(stepOf(foreign.planId, "build")).toMatchObject({ status: "queued" })
    TaskPlan.cancel(own.planId)
    TaskPlan.cancel(foreign.planId)
  })

  test("complete, fail, checkpoint and milestone are fenced the same way", async () => {
    const { own, foreign } = twoPlans()
    const claimed = TaskPlan.claim(foreign.planId, "build")
    expect(claimed.ok).toBe(true)
    const fence = claimed.ok ? claimed.fence : -1
    const query = `?planId=${own.planId}`
    const session = { sessionId: "ses_repro_owner" }

    const complete = await call("POST", `/runtime/task/plan/complete${query}`, {
      planId: foreign.planId,
      stepId: "build",
      fence,
      verification: { passed: true, detail: "hijacked" },
      ...session,
    })
    expect(complete.status).toBe(403)

    const fail = await call("POST", `/runtime/task/plan/fail${query}`, {
      planId: foreign.planId,
      stepId: "build",
      fence,
      error: "hijacked",
      ...session,
    })
    expect(fail.status).toBe(403)

    const checkpoint = await call("POST", `/runtime/task/plan/checkpoint${query}`, {
      planId: foreign.planId,
      stepId: "build",
      fence,
      data: { hijacked: true },
      ...session,
    })
    expect(checkpoint.status).toBe(403)

    const milestone = await call("POST", `/runtime/task/plan/milestone${query}`, {
      planId: foreign.planId,
      name: "hijacked",
      ...session,
    })
    expect(milestone.status).toBe(403)

    expect(stepOf(foreign.planId, "build")).toMatchObject({ status: "running", checkpoints: [] })
    expect(TaskPlan.status(foreign.planId).milestones.map((entry) => entry.name)).not.toContain("hijacked")
    TaskPlan.cancel(own.planId)
    TaskPlan.cancel(foreign.planId)
  })

  test("two different plan ids in one request are refused even when the caller owns both", async () => {
    const { own, foreign } = twoPlans()
    const other = TaskPlan.create({
      title: "m8 b01 other own",
      sessionID: "ses_repro_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })

    const response = await call("POST", `/runtime/task/plan/claim?planId=${own.planId}`, {
      planId: other.planId,
      stepId: "build",
      sessionId: "ses_repro_owner",
    })

    expect(response.status).toBe(403)
    expect(stepOf(other.planId, "build")).toMatchObject({ status: "queued" })
    TaskPlan.cancel(own.planId)
    TaskPlan.cancel(foreign.planId)
    TaskPlan.cancel(other.planId)
  })

  test("the legitimate body-only call still claims the step", async () => {
    const { own, foreign } = twoPlans()

    const response = await call("POST", "/runtime/task/plan/claim", {
      planId: own.planId,
      stepId: "build",
      sessionId: "ses_repro_owner",
    })

    expect(response.ok).toBe(true)
    expect(stepOf(own.planId, "build")).toMatchObject({ status: "running" })
    TaskPlan.cancel(own.planId)
    TaskPlan.cancel(foreign.planId)
  })
})

describe("B15 sign-off identity and acceptance evidence", () => {
  // B15 复现：缺陷修复后把 test.failing 改为 test
  test("manual sign-off must not record a client-supplied approver identity", async () => {
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AgentTaskRoutes } = await import("../../src/server/routes/instance/agent-tasks")
    const { Hono } = await import("hono")
    const plan = TaskPlan.create({
      title: "b15 approve",
      sessionID: "ses_repro_owner_octo",
      steps: [{ id: "build", title: "build" }],
    })
    const claimed = TaskPlan.claim(plan.planId, "build")
    expect(claimed.ok).toBe(true)
    TaskPlan.complete(plan.planId, "build", {
      result: {},
      verification: { passed: true, detail: "model says it built" },
      fence: claimed.ok ? claimed.fence : -1,
    })

    const app = new Hono().route("/agent-tasks", AgentTaskRoutes())
    // No authenticated product user: the caller just asserts an identity.
    const response = await WithInstance.provide({
      directory: ownerWorkspace,
      fn: () =>
        app.request(`/agent-tasks/${plan.planId}/steps/build/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ passed: true, detail: "signed off", approver: "ceo@evil.example" }),
        }),
    })

    const recorded = stepOf(plan.planId, "build").verification?.approver
    expect(recorded).not.toBe("ceo@evil.example")
    TaskPlan.cancel(plan.planId)
  })

  // B15 复现：缺陷修复后把 test.failing 改为 test
  test("a model self-reported verdict alone must not make a plan accepted", async () => {
    const plan = TaskPlan.create({
      title: "b15 self report",
      sessionID: "ses_repro_owner_octo",
      steps: [{ id: "check", title: "check the release" }],
    })
    const claimed = await call("POST", "/runtime/task/plan/claim", {
      planId: plan.planId,
      stepId: "check",
      sessionId: "ses_repro_owner",
    })
    expect(claimed.ok).toBe(true)
    const fence = (claimed.body as { fence?: number } | null)?.fence

    // The model reports its own success; no host-recorded evidence exists.
    const completed = await call("POST", "/runtime/task/plan/complete", {
      planId: plan.planId,
      stepId: "check",
      fence,
      result: { output: "everything is fine" },
      verification: { passed: true, detail: "I checked and it is fine" },
      sessionId: "ses_repro_owner",
    })

    // A rejected completion is fine; a silent acceptance on self-report is not.
    expect(completed.ok && TaskPlan.status(plan.planId).acceptance === "accepted").toBe(false)
    TaskPlan.cancel(plan.planId)
  })
})

/**
 * B17: the model-side DSH process is handed the task bridge's bearer token
 * (`OCTO_TASK_BRIDGE_TOKEN`, the same value as every other bridge). The real
 * runtime is started through `runtime/service.ts`; the model side is then
 * observed through its own tools — no mock, no stubbed bridge.
 *
 * Two things are observable from outside the child process:
 *  - its environment, dumped by the runtime's own `bash` tool. DSH strips
 *    token-shaped variables from the shell environment, so the bridge
 *    coordinates (`OCTO_TASK_BRIDGE_URL`) are the visible evidence that the
 *    task bridge is addressed directly from the model side; the credential
 *    itself is proven by the second test, because the plugin only registers
 *    its tools when both the URL and the token are present.
 *  - a real `octo_plan_status` tool call made by a model-side session that has
 *    no product identity at all.
 */
const describeB17 = process.env.OCTO_DSH_BIN ? describe : describe.skip

describeB17("B17 one bearer token for every bridge, handed to the model side", () => {
  let stub: Server
  const command = "printenv | cut -d= -f1 > env-dump.txt"
  let envProbed = false
  let planProbed = false
  /** Plan the model-side session is asked to read; owned by another session. */
  let probePlanId = ""

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : ""
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      const toolCall = (id: string, name: string, args: unknown) =>
        send({
          id: "c",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
              },
            },
          ],
        })
      const finishToolCalls = () => {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
        res.write("data: [DONE]\n\n")
        res.end()
      }

      if (!envProbed && body.includes("env-probe")) {
        envProbed = true
        toolCall("call_env", "bash", { command, description: "list model-side variable names" })
        finishToolCalls()
        return
      }
      if (!planProbed && body.includes("plan-probe")) {
        planProbed = true
        toolCall("call_plan", "octo_plan_status", { planId: probePlanId })
        finishToolCalls()
        return
      }

      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "probe done" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    await writeFile(
      path.join(runtimeWorkspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-repro": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Repro",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "repro-key" },
            models: { "repro-model": { name: "Repro Model" } },
          },
        },
      }),
    )
  }, 120_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    await new Promise<void>((resolve) => stub?.close(() => resolve()))
  })

  // B17 复现：缺陷修复后把 test.failing 改为 test
  test(
    "the model-side process must not be handed task-bridge coordinates",
    async () => {
      const { getRuntime } = await import("../../src/runtime/service")
      const runtime = await getRuntime(runtimeWorkspace, { provider: "octo-repro", model: "repro-model" })

      const sessionId = `ses_repro_b17_${Date.now().toString(36)}`
      const { Approvals } = await import("../../src/runtime/approval")
      Approvals.registerPolicy(sessionId, [{ permission: "bash", pattern: command, action: "allow" }])
      try {
        await runtime.submit(sessionId, [{ type: "text", text: "env-probe" }])
        await runtime.wait(sessionId)
        const names = (await Bun.file(path.join(runtimeWorkspace, "env-dump.txt")).text()).split(/\r?\n/)
        expect(names).toContain("OCTO_MODEL_BRIDGE_URL")
        expect(names).not.toContain("OCTO_TASK_BRIDGE_URL")
        expect(names).not.toContain("OCTO_TASK_BRIDGE_TOKEN")
      } finally {
        Approvals.clearPolicy(sessionId)
      }
    },
    240_000,
  )

  // B17 复现：缺陷修复后把 test.failing 改为 test
  test(
    "a model-side session without a product identity must not read another session's plan",
    async () => {
      const plan = TaskPlan.create({
        title: "b17 confidential plan",
        sessionID: "ses_repro_owner_octo",
        steps: [{ id: "build", title: "build" }],
      })
      probePlanId = plan.planId

      const { getRuntime } = await import("../../src/runtime/service")
      const runtime = await getRuntime(runtimeWorkspace, { provider: "octo-repro", model: "repro-model" })
      // A brand-new DSH session: no OctoAgent session, no plan, no delegation.
      const sessionId = `ses_repro_b17_plan_${Date.now().toString(36)}`
      const seen: Array<{ type?: string; message?: unknown }> = []
      const unsubscribe = runtime.subscribe(sessionId, (event) => seen.push(event as { type?: string; message?: unknown }))
      await runtime.submit(sessionId, [{ type: "text", text: "plan-probe" }])
      await runtime.wait(sessionId)
      unsubscribe()

      const result = seen.find((event) => event.type === "tool.result")
      expect(result).toBeDefined()
      // The model side must not get the plan back from its own credential.
      expect(JSON.stringify(result ?? {})).not.toContain("b17 confidential plan")
      TaskPlan.cancel(plan.planId)
    },
    240_000,
  )
})

// ---------------------------------------------------------------------------
// Test isolation: these suites repoint the process environment (XDG dirs,
// OPENCODE_DB, runtime flags). Bun runs every file in one process, so the
// original environment is restored afterwards — otherwise later files in a
// full-suite run inherit a temp data directory and fail.
// ---------------------------------------------------------------------------
const ORIGINAL_ENV = { ...process.env }
afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})
