import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M2 验收：真实 DSH 运行时 + 真实子代理委派 + 真实宿主 plan 工具。
 *
 * 被测实现一律不 mock：DSH 子进程、tool bridge、TaskPlan、Evidence、事件桥、
 * 会话映射按需补齐（ensureSessionMapping）都是生产代码。唯一被替身的是
 * **模型 provider**（本地 OpenAI 兼容 SSE 服务），与 `service.integration.test.ts`
 * 同款。脚本按「会话角色 + 这段对话里已经发出的工具调用」决定下一步，所以
 * DSH 一个 turn 里的多个 step 不会串。
 *
 * 覆盖：
 * 1. 父会话经宿主工具建计划，计划归属父会话的产品会话；
 * 2. 父会话一次 turn 内发出两个 `subagent` 调用，DSH 产生两个真实子会话；
 * 3. 子会话各自 `octo_plan_claim`（验证按需映射）、`bash`、`octo_plan_complete`；
 * 4. 每个步骤独立 Evidence：fence / command 各自匹配、互不串号；
 * 5. 一个子代理失败 → 步骤重排 → 重试成功，另一个步骤证据与状态不变；
 * 6. 反例：伪造证据、重复完成、迟到结果、越权、无真实退出码的命令验证；
 * 7. 两个步骤各自签收后 Plan 才 accepted。
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM2 = DSH_BIN ? describe : describe.skip

// ---------------------------------------------------------------------------
// Stub 模型 provider
// ---------------------------------------------------------------------------

type StubCall = { id: string; name: string; args: Record<string, unknown> }

type RequestState = {
  /** 这段对话里模型已经发出的工具调用 id。 */
  issued: Set<string>
  /** 已回来的工具结果，按 call id。 */
  results: Map<string, string>
  /** 会话角色（parent / parent2 / child-a / …）。 */
  role: string
  /** 场景标记（S1 / S2 / …）。 */
  scenario: string
}

const stubRequests: Array<Record<string, unknown>> = []
const stubLog: string[] = []
/** 场景 → planId，由父会话脚本从 `octo_plan_create` 的结果里学到。 */
const planIds = new Map<string, string>()
/** `场景:角色` → 下一步要发的工具调用（null = 直接给文本答案）。 */
const scripts = new Map<string, (state: RequestState) => StubCall[] | null>()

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

const ROLE_TOKEN = /\[\[M2:([A-Za-z0-9-]+):([a-z0-9-]+)\]\]/

function readState(body: Record<string, unknown>): RequestState {
  const issued = new Set<string>()
  const results = new Map<string, string>()
  const messages = (body.messages ?? []) as Array<Record<string, unknown>>
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string") issued.add(call.id)
      }
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          const value = asRecord(block)
          if (value.type === "tool-call") {
            const id = value.id ?? value.toolCallId
            if (typeof id === "string") issued.add(id)
          }
        }
      }
    }
    if (message.role === "tool") {
      results.set(String(message.tool_call_id ?? message.toolCallId ?? ""), textOf(message))
    }
  }
  // DSH 会在提示之后追加自己的 user 消息，所以取最后一条带标记的 user 消息
  // （父会话第二轮的提示带 `parent2` 标记）。
  const token = messages
    .filter((message) => message.role === "user")
    .map((message) => ROLE_TOKEN.exec(textOf(message)))
    .filter((match) => match !== null)
    .at(-1)
  const role = [...issued].some((id) => id.startsWith("m2_parent2_")) ? "parent2" : (token?.[2] ?? "")
  return { issued, results, role, scenario: token?.[1] ?? "" }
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

function fenceOf(text: string | undefined): number | undefined {
  const fence = parseJson(text)?.fence
  return typeof fence === "number" ? fence : undefined
}

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(res: import("node:http").ServerResponse, calls: StubCall[] | null, text: string) {
  if (!calls || calls.length === 0) {
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
    sse(res, {
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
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

// ---------------------------------------------------------------------------
// 脚本片段
// ---------------------------------------------------------------------------

/** 父会话：先经宿主工具建计划，再在同一次 turn 里委派若干子代理。 */
function parentScript(
  scenario: string,
  steps: Array<Record<string, unknown>>,
  children: Array<{ role: string; stepId: string; description: string }>,
) {
  return (state: RequestState): StubCall[] | null => {
    if (!state.issued.has("m2_parent_create")) {
      return [{ id: "m2_parent_create", name: "octo_plan_create", args: { title: `m2 ${scenario}`, steps } }]
    }
    const planId = String(parseJson(state.results.get("m2_parent_create"))?.planId ?? "")
    if (planId.length === 0) return null
    planIds.set(scenario, planId)
    if (state.issued.has("m2_parent_sub_0")) return null
    return children.map((child, index) => ({
      id: `m2_parent_sub_${index}`,
      name: "subagent",
      args: {
        description: child.description,
        prompt: `[[M2:${scenario}:${child.role}]] planId=${planId} stepId=${child.stepId}`,
        agent_preset: "octo_make",
      },
    }))
  }
}

/** 父会话第二轮：只委派一个重试子代理。 */
function retryParentScript(scenario: string, child: { role: string; stepId: string; description: string }) {
  return (state: RequestState): StubCall[] | null => {
    const planId = planIds.get(scenario) ?? ""
    if (state.issued.has("m2_parent2_sub") || planId.length === 0) return null
    return [
      {
        id: "m2_parent2_sub",
        name: "subagent",
        args: {
          description: child.description,
          prompt: `[[M2:${scenario}:${child.role}]] planId=${planId} stepId=${child.stepId}`,
          agent_preset: "octo_make",
        },
      },
    ]
  }
}

/** 领取 → bash → 完成（带 fence 与 verification）。 */
function claimRunComplete(
  scenario: string,
  tag: string,
  stepId: string,
  command: string,
  verification?: Record<string, unknown>,
) {
  return (state: RequestState): StubCall[] | null => {
    const planId = planIds.get(scenario) ?? ""
    const id = (suffix: string) => `m2_${tag}_${suffix}`
    if (!state.issued.has(id("claim"))) {
      return [{ id: id("claim"), name: "octo_plan_claim", args: { planId, stepId } }]
    }
    if (!state.issued.has(id("bash"))) {
      return [{ id: id("bash"), name: "bash", args: { description: "run", command } }]
    }
    if (!state.issued.has(id("done"))) {
      return [
        {
          id: id("done"),
          name: "octo_plan_complete",
          args: {
            planId,
            stepId,
            fence: fenceOf(state.results.get(id("claim"))),
            result: { ok: true },
            // M2: a model verdict must be a command verdict backed by the host
            // evidence of the command it names.
            verification: verification ?? { passed: true, kind: "command", command, detail: "child verified" },
          },
        },
      ]
    }
    return null
  }
}

/** 反复领取直到成功（重试子代理用），然后 bash + complete。 */
function retryChildScript(scenario: string, tag: string, stepId: string, command: string) {
  return (state: RequestState): StubCall[] | null => {
    const planId = planIds.get(scenario) ?? ""
    const claims = [...state.issued].filter((id) => id.startsWith(`m2_${tag}_claim`))
    const last = claims.at(-1)
    const lastResult = last === undefined ? undefined : parseJson(state.results.get(last))
    if (last === undefined || lastResult?.ok !== true) {
      if (claims.length >= 40) return null
      return [
        { id: `m2_${tag}_claim_${claims.length + 1}`, name: "octo_plan_claim", args: { planId, stepId } },
      ]
    }
    if (!state.issued.has(`m2_${tag}_bash`)) {
      return [{ id: `m2_${tag}_bash`, name: "bash", args: { description: "retry", command } }]
    }
    if (!state.issued.has(`m2_${tag}_done`)) {
      return [
        {
          id: `m2_${tag}_done`,
          name: "octo_plan_complete",
          args: {
            planId,
            stepId,
            fence: fenceOf(state.results.get(last)),
            result: { retried: true },
            verification: { passed: true, kind: "command", command, detail: "repaired" },
          },
        },
      ]
    }
    return null
  }
}

async function waitFor<T>(
  probe: () => T | Promise<T>,
  predicate: (value: T) => boolean,
  what: string,
  timeoutMs = 150_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (predicate(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 2000)}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

describeM2("M2 委派验收（真实 DSH）", () => {
  let stub: Server
  let stubPort = 0
  let workspace: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    // M13: this file exercises the legacy TaskPlan path explicitly.
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}) as Record<string, unknown>
      stubRequests.push(body)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const state = readState(body)
      const script = scripts.get(`${state.scenario}:${state.role}`)
      const calls = script ? script(state) : null
      stubLog.push(
        `${Date.now()} ${state.scenario}:${state.role} issued=[${[...state.issued].join(",")}] results=[${[...state.results.keys()].join(",")}] planned=[${(calls ?? []).map((call) => call.id).join(",")}]`,
      )
      answer(res, calls, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    stubPort = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m2-"))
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
          "octo-m2": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M2",
            options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "m2-key" },
            models: { "m2-model": { name: "M2 Model" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m2"
    process.env.OPENCODE_RUNTIME_MODEL = "m2-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  /** 建一个已映射的父会话并跑第一轮 turn。 */
  async function parentTurn(title: string, text: string) {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const created = await createRuntimeSession({ directory: workspace, title })
    await promptRuntimeSession(created.id, [{ type: "text", text }])
    return { id: created.id, mapping: RuntimeSessionMap.byOctoSession(created.id)! }
  }

  async function childSessions(parentDSH: string) {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const list = (await runtime.control.listSessions()) as { items: Array<Record<string, unknown>> }
    return list.items.filter((item) => item.parentSessionId === parentDSH)
  }

  // -------------------------------------------------------------------------
  test("1+2+3+4+7 父会话建计划，两个真实子代理并行领取、执行并各自签收", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { TaskPlan, authorizePlanAccess } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    await getRuntime()

    scripts.set(
      "S1:parent",
      parentScript(
        "S1",
        [
          { id: "step-a", title: "step a" },
          { id: "step-b", title: "step b" },
        ],
        [
          { role: "child-a", stepId: "step-a", description: "child a" },
          { role: "child-b", stepId: "step-b", description: "child b" },
        ],
      ),
    )
    scripts.set("S1:child-a", claimRunComplete("S1", "child-a", "step-a", "echo a"))
    scripts.set("S1:child-b", claimRunComplete("S1", "child-b", "step-b", "echo b"))

    // 7. 全程记录 Plan 验收状态，证明「两者都完成之前不得 accepted」。
    const snapshots: Array<{ planId: string; acceptance: string; succeeded: number; total: number }> = []
    const poller = setInterval(() => {
      for (const plan of TaskPlan.list({ limit: 200 }).items) {
        snapshots.push({
          planId: plan.planId,
          acceptance: plan.acceptance,
          succeeded: plan.counts.succeeded,
          total: plan.steps.length,
        })
      }
    }, 20)

    const parent = await parentTurn("m2 s1", "[[M2:S1:parent]] run the plan")
    const planId = planIds.get("S1") ?? ""
    expect(planId.length).toBeGreaterThan(0)

    // 1. 计划归属父会话的产品会话；两个步骤互相独立。
    const created = TaskPlan.status(planId)
    expect(created.sessionID).toBe(parent.id)
    expect(created.steps.map((step) => step.stepId)).toEqual(["step-a", "step-b"])
    expect(created.steps.every((step) => (step.spec.dependsOn ?? []).length === 0)).toBe(true)
    expect(authorizePlanAccess(planId, { octoSessionID: parent.id }).ok).toBe(true)

    // 2. 真实 DSH 产生了两个子会话，父指针指向父 DSH 会话。
    const children = await waitFor(
      () => childSessions(parent.mapping.dshSessionID),
      (items) => items.length >= 2,
      "two delegated child sessions",
    )
    expect(children).toHaveLength(2)

    // 7. 两个步骤都完成之前不得 accepted。
    const final = await waitFor(
      () => TaskPlan.status(planId),
      (status) => status.steps.every((step) => step.status === "succeeded"),
      "both steps succeeded",
    )
    clearInterval(poller)
    const observed = snapshots.filter((snapshot) => snapshot.planId === planId)
    expect(observed.length).toBeGreaterThan(0)
    // 存在「还没全部完成」的快照，且它们都不是 accepted。
    expect(observed.some((snapshot) => snapshot.succeeded < snapshot.total)).toBe(true)
    expect(
      observed.every((snapshot) => snapshot.acceptance !== "accepted" || snapshot.succeeded === snapshot.total),
    ).toBe(true)

    // 3. 子会话第一次调宿主工具时按需补齐了映射，并带上父链。
    const childMappings = children.map((item) => RuntimeSessionMap.get(String(item.sessionId)))
    expect(childMappings.every((mapping) => mapping !== undefined)).toBe(true)
    expect(childMappings.every((mapping) => mapping!.parentDSHSessionID === parent.mapping.dshSessionID)).toBe(true)
    // 委派链可处理步骤，但不能 resume / cancel。
    expect(authorizePlanAccess(planId, { dshSessionID: String(children[0]!.sessionId), directory: workspace }).ok).toBe(true)
    expect(
      authorizePlanAccess(planId, { dshSessionID: String(children[0]!.sessionId), directory: workspace }, { ownerOnly: true }).ok,
    ).toBe(false)

    // 4. 每个步骤各自一条 bash Evidence：fence 与 command 各自匹配、互不串号。
    const stepA = final.steps.find((step) => step.stepId === "step-a")!
    const stepB = final.steps.find((step) => step.stepId === "step-b")!
    const evidenceA = Evidence.forStep(planId, "step-a")
    const evidenceB = Evidence.forStep(planId, "step-b")
    const bashA = evidenceA.filter((row) => row.tool === "bash")
    const bashB = evidenceB.filter((row) => row.tool === "bash")
    expect(bashA).toHaveLength(1)
    expect(bashB).toHaveLength(1)
    expect(bashA[0]).toMatchObject({ stepId: "step-a", command: "echo a", fence: 1 })
    expect(bashB[0]).toMatchObject({ stepId: "step-b", command: "echo b", fence: 1 })
    expect(evidenceA.every((row) => row.command === undefined || row.command === "echo a")).toBe(true)
    expect(evidenceB.every((row) => row.command === undefined || row.command === "echo b")).toBe(true)
    // 证据归属执行它的子会话，而不是计划属主。
    const childOcto = new Set(childMappings.map((mapping) => mapping!.octoSessionID))
    expect(childOcto.has(bashA[0]!.sessionID!)).toBe(true)
    expect(childOcto.has(bashB[0]!.sessionID!)).toBe(true)
    expect(bashA[0]!.sessionID).not.toBe(bashB[0]!.sessionID)

    // 两步骤各自独立签收：各自的 verification 指向各自的宿主证据。
    expect(stepA.verification?.passed).toBe(true)
    expect(stepB.verification?.passed).toBe(true)
    expect(stepA.verification?.evidenceId).toBe(bashA[0]!.evidenceId)
    expect(stepB.verification?.evidenceId).toBe(bashB[0]!.evidenceId)
    expect(stepA.verification?.evidenceId).not.toBe(stepB.verification?.evidenceId)

    // 最终 Plan 验收通过才标 accepted。
    expect(TaskPlan.status(planId).acceptance).toBe("accepted")
  }, 240_000)

  // -------------------------------------------------------------------------
  test("5 一个子代理失败后步骤重排并修复成功，另一个步骤的状态与证据不受影响", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    await getRuntime()

    scripts.set(
      "S2:parent",
      parentScript(
        "S2",
        [
          { id: "step-a", title: "step a" },
          { id: "step-b", title: "step b", maxAttempts: 3 },
        ],
        [
          { role: "child-a", stepId: "step-a", description: "child a" },
          { role: "child-b", stepId: "step-b", description: "child b" },
        ],
      ),
    )
    scripts.set("S2:child-a", claimRunComplete("S2", "child-a", "step-a", "echo a"))
    // child-b：领取 → 执行 → 上报失败（模型侧 octo_plan_fail）。
    scripts.set("S2:child-b", (state) => {
      const planId = planIds.get("S2") ?? ""
      if (!state.issued.has("m2_child-b_claim")) {
        return [{ id: "m2_child-b_claim", name: "octo_plan_claim", args: { planId, stepId: "step-b" } }]
      }
      if (!state.issued.has("m2_child-b_bash")) {
        return [{ id: "m2_child-b_bash", name: "bash", args: { description: "run", command: "echo b-old" } }]
      }
      if (!state.issued.has("m2_child-b_fail")) {
        return [
          {
            id: "m2_child-b_fail",
            name: "octo_plan_fail",
            args: {
              planId,
              stepId: "step-b",
              fence: fenceOf(state.results.get("m2_child-b_claim")),
              error: "child-b boom",
            },
          },
        ]
      }
      return null
    })
    scripts.set("S2:parent2", retryParentScript("S2", { role: "child-c", stepId: "step-b", description: "child c retry" }))
    scripts.set("S2:child-c", retryChildScript("S2", "child-c", "step-b", "echo b-new"))

    const parent = await parentTurn("m2 s2", "[[M2:S2:parent]] run the plan")
    const planId = planIds.get("S2") ?? ""
    expect(planId.length).toBeGreaterThan(0)

    // step-a 先完成；记下它的证据作为「不受影响」的基线。
    await waitFor(
      () => TaskPlan.status(planId).steps.find((step) => step.stepId === "step-a")!,
      (step) => step.status === "succeeded",
      "step-a succeeded",
    )
    const stepAEvidenceBefore = Evidence.forStep(planId, "step-a")

    // step-b 被 child-b 领取后失败并重排（还有重试次数，所以不是终态失败）。
    const requeued = await waitFor(
      () => TaskPlan.status(planId).steps.find((step) => step.stepId === "step-b")!,
      (step) => step.status === "queued" && step.attempts === 1,
      "step-b requeued after the failure",
    )
    expect(requeued.lastError).toContain("child-b boom")
    expect(requeued.status).not.toBe("failed")

    // 第二轮：委派 child-c 修复 step-b。
    await promptRuntimeSession(parent.id, [{ type: "text", text: "[[M2:S2:parent2]] retry step-b" }])

    const repaired = await waitFor(
      () => TaskPlan.status(planId),
      (status) => status.steps.every((step) => step.status === "succeeded"),
      "both steps succeeded after the repair",
    )
    const stepB = repaired.steps.find((step) => step.stepId === "step-b")!
    expect(stepB.attempts).toBe(1)
    expect(stepB.result).toEqual({ retried: true })
    expect(stepB.verification?.passed).toBe(true)

    // 另一个步骤：状态与证据行完全不变。
    expect(repaired.steps.find((step) => step.stepId === "step-a")!.status).toBe("succeeded")
    expect(Evidence.forStep(planId, "step-a")).toEqual(stepAEvidenceBefore)

    // 修复后的证据属于新 attempt（fence 2），旧 attempt 的证据留在 fence 1。
    expect(Evidence.forStep(planId, "step-b", 1).some((row) => row.command === "echo b-old")).toBe(true)
    expect(Evidence.forStep(planId, "step-b", 2).some((row) => row.command === "echo b-new")).toBe(true)
    expect(TaskPlan.status(planId).acceptance).toBe("accepted")
  }, 240_000)

  // -------------------------------------------------------------------------
  test("6c 迟到结果：旧 attempt 的工具结果不计入新 attempt", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    const { isBoardPlan, interruptBoardPlan } = await import("../../src/runtime/plan-board")
    await getRuntime()

    scripts.set(
      "S3:parent",
      parentScript(
        "S3",
        [{ id: "step-a", title: "step a", maxAttempts: 3 }],
        [
          { role: "child-late", stepId: "step-a", description: "child late" },
          { role: "child-retry", stepId: "step-a", description: "child retry" },
        ],
      ),
    )
    // child-late：领取后跑一条慢命令，结果在 attempt 被重排之后才到。
    scripts.set("S3:child-late", (state) => {
      const planId = planIds.get("S3") ?? ""
      if (!state.issued.has("m2_child-late_claim")) {
        return [{ id: "m2_child-late_claim", name: "octo_plan_claim", args: { planId, stepId: "step-a" } }]
      }
      if (!state.issued.has("m2_child-late_bash")) {
        return [
          { id: "m2_child-late_bash", name: "bash", args: { description: "slow", command: "sleep 8; echo late-old" } },
        ]
      }
      return null
    })
    // child-retry：先轮询状态，等看到旧 attempt 真的跑起来、又被重排之后才领取，
    // 这样它不会和 child-late 抢第一次领取。
    scripts.set("S3:child-retry", (state) => {
      const planId = planIds.get("S3") ?? ""
      const polls = [...state.issued].filter((id) => id.startsWith("m2_child-retry_status"))
      const stepOf = (id: string | undefined) => {
        const status = id === undefined ? undefined : parseJson(state.results.get(id))
        return (status?.steps as Array<Record<string, unknown>> | undefined)?.find((step) => step.stepId === "step-a")
      }
      const seenRunning = polls.some((id) => stepOf(id)?.status === "running")
      const current = stepOf(polls.at(-1))
      const claims = [...state.issued].filter((id) => id.startsWith("m2_child-retry_claim"))
      const claimed = claims.at(-1)
      const claimResult = claimed === undefined ? undefined : parseJson(state.results.get(claimed))
      if (claimResult?.ok !== true) {
        if (seenRunning && current?.status === "queued") {
          return [
            { id: `m2_child-retry_claim_${claims.length + 1}`, name: "octo_plan_claim", args: { planId, stepId: "step-a" } },
          ]
        }
        if (polls.length >= 300) return null
        return [
          { id: `m2_child-retry_status_${polls.length + 1}`, name: "octo_plan_status", args: { planId } },
        ]
      }
      if (!state.issued.has("m2_child-retry_bash")) {
        return [{ id: "m2_child-retry_bash", name: "bash", args: { description: "retry", command: "echo late-new" } }]
      }
      if (!state.issued.has("m2_child-retry_done")) {
        return [
          {
            id: "m2_child-retry_done",
            name: "octo_plan_complete",
            args: {
              planId,
              stepId: "step-a",
              fence: fenceOf(state.results.get(claimed!)),
              result: { retried: true },
              verification: { passed: true, kind: "command", command: "echo late-new", detail: "repaired" },
            },
          },
        ]
      }
      return null
    })

    // 父会话的 turn 会被子代理拖住（完成通知会再开一个 step），所以这一轮用
    // 异步提交，宿主才能在慢命令还在跑的时候观察到中间状态。
    const created = await createRuntimeSession({ directory: workspace, title: "m2 s3" })
    const parent = { id: created.id, mapping: RuntimeSessionMap.byOctoSession(created.id)! }
    expect(await submitRuntimePromptAsync(parent.id, [{ type: "text", text: "[[M2:S3:parent]] run the plan" }])).toBe(
      true,
    )
    const planId = await waitFor(
      () => planIds.get("S3") ?? "",
      (id) => id.length > 0,
      "the parent created the plan",
    )

    // 等旧 attempt 的慢命令真的发出去了（结果还没回来）。
    await waitFor(
      () =>
        stubLog.filter(
          (line) => line.includes("S3:child-late") && line.includes("planned=[m2_child-late_bash]"),
        ).length,
      (count) => count > 0,
      "the slow command was issued",
    )
    await new Promise((resolve) => setTimeout(resolve, 500))
    const running = TaskPlan.status(planId).steps.find((step) => step.stepId === "step-a")!
    expect(running.status).toBe("running")
    expect(Evidence.forStep(planId, "step-a")).toEqual([])

    // 宿主把这次 attempt 打断重排（等价于进程被杀后的恢复路径）。
    if (isBoardPlan(planId)) {
      const interrupted = await interruptBoardPlan(planId)
      expect(interrupted.steps.find((step) => step.stepId === "step-a")?.status).toBe("queued")
    } else {
      const interrupted = TaskPlan.interrupt(planId)
      expect(interrupted.requeued).toContain("step-a")
    }

    // 重试子代理领取新 attempt（fence 2），此时旧命令仍在跑。
    const repaired = await waitFor(
      () => TaskPlan.status(planId).steps.find((step) => step.stepId === "step-a")!,
      (step) => step.status === "succeeded",
      "step-a succeeded on the new attempt",
    )
    expect(repaired.result).toEqual({ retried: true })

    // 等旧 attempt 的慢命令结果真的回来（它在新 attempt 之后才到）。
    await waitFor(
      () => Evidence.forStep(planId, "step-a", 1).length,
      (count) => count > 0,
      "the late result of the superseded attempt arrived",
      60_000,
    )

    // 旧 attempt 的结果迟到：只记在旧 fence 上，新 attempt 里没有它。
    const oldAttempt = Evidence.forStep(planId, "step-a", 1)
    const newAttempt = Evidence.forStep(planId, "step-a", 2)
    expect(oldAttempt.some((row) => row.command === "sleep 8; echo late-old")).toBe(true)
    expect(newAttempt.length).toBeGreaterThan(0)
    expect(newAttempt.every((row) => row.command === undefined || row.command === "echo late-new")).toBe(true)
    expect(newAttempt.some((row) => row.command === "sleep 8; echo late-old")).toBe(false)
    // 旧结果确实是在新 attempt 已经产生证据之后才到的（真正的「迟到」）。
    const lateRow = oldAttempt.find((row) => row.command === "sleep 8; echo late-old")!
    const newestOld = Math.min(...newAttempt.map((row) => row.createdAt))
    expect(lateRow.createdAt).toBeGreaterThan(newestOld)
  }, 240_000)

  // -------------------------------------------------------------------------
  test("6a 伪造证据：用另一个步骤的 evidenceId 完成当前步骤必须被拒", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    await getRuntime()

    scripts.set(
      "S4:parent",
      parentScript(
        "S4",
        [
          { id: "step-a", title: "step a" },
          { id: "step-b", title: "step b" },
        ],
        [
          { role: "child-a", stepId: "step-a", description: "child a" },
          { role: "child-b", stepId: "step-b", description: "child b" },
        ],
      ),
    )
    scripts.set("S4:child-a", claimRunComplete("S4", "child-a", "step-a", "echo a"))
    // child-b：正常领取并执行，但完成时引用 step-a 的证据 id。
    scripts.set("S4:child-b", (state) => {
      const planId = planIds.get("S4") ?? ""
      if (!state.issued.has("m2_child-b_claim")) {
        return [{ id: "m2_child-b_claim", name: "octo_plan_claim", args: { planId, stepId: "step-b" } }]
      }
      if (!state.issued.has("m2_child-b_bash")) {
        return [{ id: "m2_child-b_bash", name: "bash", args: { description: "run", command: "echo b" } }]
      }
      // 两个子代理并行跑，所以先轮询到 step-a 真的签收、拿到它的 evidenceId。
      const polls = [...state.issued].filter((id) => id.startsWith("m2_child-b_status"))
      const lastPoll = polls.at(-1)
      const status = lastPoll === undefined ? undefined : parseJson(state.results.get(lastPoll))
      const other = (status?.steps as Array<Record<string, unknown>> | undefined)?.find(
        (step) => step.stepId === "step-a",
      )
      const verification = asRecord(other?.verification)
      const evidenceId = typeof verification.evidenceId === "string" ? verification.evidenceId : undefined
      if (evidenceId === undefined) {
        if (polls.length >= 40) return null
        return [
          { id: `m2_child-b_status_${polls.length + 1}`, name: "octo_plan_status", args: { planId } },
        ]
      }
      if (!state.issued.has("m2_child-b_done")) {
        return [
          {
            id: "m2_child-b_done",
            name: "octo_plan_complete",
            args: {
              planId,
              stepId: "step-b",
              fence: fenceOf(state.results.get("m2_child-b_claim")),
              verification: { passed: true, kind: "command", command: "echo b", detail: "forged", evidenceId },
            },
          },
        ]
      }
      return null
    })

    const parent = await parentTurn("m2 s4", "[[M2:S4:parent]] run the plan")
    const planId = planIds.get("S4") ?? ""
    expect(planId.length).toBeGreaterThan(0)

    await waitFor(
      () => TaskPlan.status(planId).steps.find((step) => step.stepId === "step-a")!,
      (step) => step.status === "succeeded",
      "step-a succeeded",
    )
    // child-b 领了步骤、跑了命令，并带着 step-a 的证据 id 去完成。
    await waitFor(
      () => TaskPlan.status(planId).steps.find((step) => step.stepId === "step-b")!,
      (step) => Evidence.forStep(planId, "step-b").some((row) => row.tool === "bash"),
      "step-b produced its own evidence",
    )
    await waitFor(
      () => stubLog.filter((line) => line.includes("S4:child-b") && line.includes("planned=[m2_child-b_done]")).length,
      (count) => count > 0,
      "the forged completion was issued",
    )
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    const settled = TaskPlan.status(planId).steps.find((step) => step.stepId === "step-b")!
    expect(settled.status).toBe("running")
    expect(settled.verification).toBeUndefined()
    // 它自己的证据确实存在，说明被拒的原因不是「没有证据」。
    const own = Evidence.forStep(planId, "step-b").find((row) => row.tool === "bash")
    expect(own).toBeDefined()
    expect(own!.command).toBe("echo b")
    // 被拒的完成调用确实带着**另一个步骤**的 evidenceId（从子会话的真实事件日志里读）。
    const runtime = await getRuntime()
    const children = await childSessions(parent.mapping.dshSessionID)
    let forgedArguments = ""
    for (const child of children) {
      const events = (await runtime.control.events(String(child.sessionId), 0, 10_000)).events as Array<
        Record<string, unknown>
      >
      for (const event of events) {
        const data = asRecord(event.data)
        if (event.type === "tool/call" && data.callId === "m2_child-b_done") forgedArguments = String(data.arguments ?? "")
      }
    }
    const stepAEvidence = Evidence.forStep(planId, "step-a").find((row) => row.tool === "bash")!
    expect(stepAEvidence.evidenceId).not.toBe(own!.evidenceId)
    expect(asRecord(parseJson(forgedArguments)?.verification).evidenceId).toBe(stepAEvidence.evidenceId)
    expect(TaskPlan.status(planId).acceptance).not.toBe("accepted")
  }, 240_000)

  // -------------------------------------------------------------------------
  test("6b 重复完成：同一 fence 再次 complete 不产生二次副作用", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    await getRuntime()

    scripts.set(
      "S5:parent",
      parentScript("S5", [{ id: "step-a", title: "step a" }], [
        { role: "child-a", stepId: "step-a", description: "child a" },
      ]),
    )
    scripts.set("S5:child-a", (state) => {
      const planId = planIds.get("S5") ?? ""
      if (!state.issued.has("m2_child-a_claim")) {
        return [{ id: "m2_child-a_claim", name: "octo_plan_claim", args: { planId, stepId: "step-a" } }]
      }
      if (!state.issued.has("m2_child-a_bash")) {
        return [{ id: "m2_child-a_bash", name: "bash", args: { description: "run", command: "echo a" } }]
      }
      const fence = fenceOf(state.results.get("m2_child-a_claim"))
      const complete = (id: string) => ({
        id,
        name: "octo_plan_complete",
        args: {
          planId,
          stepId: "step-a",
          fence,
          result: { ok: true },
          verification: { passed: true, kind: "command", command: "echo a", detail: "verified" },
        },
      })
      if (!state.issued.has("m2_child-a_done")) return [complete("m2_child-a_done")]
      if (!state.issued.has("m2_child-a_done2")) return [complete("m2_child-a_done2")]
      return null
    })

    await parentTurn("m2 s5", "[[M2:S5:parent]] run the plan")
    const planId = planIds.get("S5") ?? ""
    expect(planId.length).toBeGreaterThan(0)

    const done = await waitFor(
      () => TaskPlan.status(planId).steps.find((step) => step.stepId === "step-a")!,
      (step) => step.status === "succeeded",
      "step-a succeeded",
    )
    const evidenceBefore = Evidence.forStep(planId, "step-a")
    const revisionBefore = TaskPlan.status(planId).revision
    expect(evidenceBefore.some((row) => row.tool === "bash")).toBe(true)

    // 等第二次 complete 的结果真正回来。
    await waitFor(
      () => stubLog.filter((line) => line.includes("S5:child-a") && line.includes("m2_child-a_done2")).length,
      (count) => count > 0,
      "the duplicate completion was answered",
    )
    await new Promise((resolve) => setTimeout(resolve, 2_000))

    const after = TaskPlan.status(planId).steps.find((step) => step.stepId === "step-a")!
    expect(after.status).toBe("succeeded")
    expect(after.result).toEqual(done.result)
    expect(after.verification).toEqual(done.verification)
    expect(after.attempts).toBe(done.attempts)
    // 没有第二份证据、没有第二次写入。
    expect(Evidence.forStep(planId, "step-a")).toEqual(evidenceBefore)
    expect(TaskPlan.status(planId).revision).toBe(revisionBefore)
  }, 240_000)

  // -------------------------------------------------------------------------
  test("6d 越权：未委派会话不能领取或完成该计划的步骤；委派子会话也不能取消计划", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const runtime = await getRuntime()

    scripts.set(
      "S6:parent",
      parentScript("S6", [{ id: "step-a", title: "step a" }], [
        { role: "child-a", stepId: "step-a", description: "child a" },
      ]),
    )
    scripts.set("S6:child-a", (state) => {
      const planId = planIds.get("S6") ?? ""
      if (!state.issued.has("m2_child-a_claim")) {
        return [{ id: "m2_child-a_claim", name: "octo_plan_claim", args: { planId, stepId: "step-a" } }]
      }
      if (!state.issued.has("m2_child-a_bash")) {
        return [{ id: "m2_child-a_bash", name: "bash", args: { description: "run", command: "echo a" } }]
      }
      // 委派子会话可以完成自己的步骤，但不能取消整个计划（ownerOnly）。
      if (!state.issued.has("m2_child-a_cancel")) {
        return [{ id: "m2_child-a_cancel", name: "octo_plan_cancel", args: { planId } }]
      }
      if (!state.issued.has("m2_child-a_done")) {
        return [
          {
            id: "m2_child-a_done",
            name: "octo_plan_complete",
            args: {
              planId,
              stepId: "step-a",
              fence: fenceOf(state.results.get("m2_child-a_claim")),
              result: { ok: true },
              verification: { passed: true, kind: "command", command: "echo a", detail: "verified" },
            },
          },
        ]
      }
      return null
    })
    // 陌生会话：既不是属主，也没有被委派。
    scripts.set("S6:stranger", (state) => {
      const planId = planIds.get("S6") ?? ""
      if (!state.issued.has("m2_stranger_claim")) {
        return [{ id: "m2_stranger_claim", name: "octo_plan_claim", args: { planId, stepId: "step-a" } }]
      }
      if (!state.issued.has("m2_stranger_complete")) {
        return [
          {
            id: "m2_stranger_complete",
            name: "octo_plan_complete",
            args: {
              planId,
              stepId: "step-a",
              fence: 1,
              verification: { passed: true, kind: "command", command: "echo a", detail: "stranger" },
            },
          },
        ]
      }
      return null
    })

    const parent = await parentTurn("m2 s6", "[[M2:S6:parent]] run the plan")
    const planId = planIds.get("S6") ?? ""
    expect(planId.length).toBeGreaterThan(0)
    expect(TaskPlan.status(planId).sessionID).toBe(parent.id)

    const stranger = await createRuntimeSession({ directory: workspace, title: "m2 stranger" })
    await promptRuntimeSession(stranger.id, [{ type: "text", text: "[[M2:S6:stranger]] steal the step" }])

    const settled = await waitFor(
      () => TaskPlan.status(planId),
      (status) => status.steps.every((step) => step.status === "succeeded"),
      "step-a succeeded despite the stranger",
    )
    // 陌生会话的领取与完成都被拒（宿主工具返回「拒绝执行」）。
    const strangerEvents = await runtime.control.events(stranger.id, 0, 10_000)
    const strangerText = JSON.stringify(strangerEvents.events)
    const refusals = (strangerText.match(/拒绝执行/g) ?? []).length
    expect(refusals).toBeGreaterThanOrEqual(2)
    // 陌生会话没有留下任何证据行。
    const { Evidence } = await import("../../src/runtime/evidence")
    const strangerEvidence = Evidence.forStep(planId, "step-a").filter((row) => row.sessionID === stranger.id)
    expect(strangerEvidence).toEqual([])
    // 委派子会话的 cancel 也被拒：计划没有被取消，步骤由真正的执行者签收。
    expect(settled.counts.cancelled).toBe(0)
    expect(settled.steps).toHaveLength(1)
    expect(settled.steps[0]!.verification?.detail).toBe("verified")
    expect(settled.acceptance).toBe("accepted")
  }, 240_000)

  // -------------------------------------------------------------------------
  test("6e 真实 DSH 的命令证据来自执行器，声称未执行的命令必须被拒", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    const runtime = await getRuntime()

    scripts.set(
      "S7:parent",
      parentScript("S7", [{ id: "step-a", title: "step a" }], [
        { role: "child-a", stepId: "step-a", description: "child a" },
      ]),
    )
    scripts.set("S7:child-a", (state) => {
      const planId = planIds.get("S7") ?? ""
      if (!state.issued.has("m2_s7_claim")) {
        return [{ id: "m2_s7_claim", name: "octo_plan_claim", args: { planId, stepId: "step-a" } }]
      }
      if (!state.issued.has("m2_s7_bash")) {
        return [{ id: "m2_s7_bash", name: "bash", args: { description: "run", command: "echo a" } }]
      }
      // 声称一条宿主从未执行过的命令：必须被拒。
      if (!state.issued.has("m2_s7_done")) {
        return [
          {
            id: "m2_s7_done",
            name: "octo_plan_complete",
            args: {
              planId,
              stepId: "step-a",
              fence: fenceOf(state.results.get("m2_s7_claim")),
              result: { ok: true },
              verification: { passed: true, kind: "command", command: "echo never-ran", detail: "verified" },
            },
          },
        ]
      }
      return null
    })

    const parent = await parentTurn("m2 s7", "[[M2:S7:parent]] run the plan")
    const planId = planIds.get("S7") ?? ""
    expect(planId.length).toBeGreaterThan(0)

    const rows = await waitFor(
      () => Evidence.forStep(planId, "step-a").filter((row) => row.tool === "bash"),
      (list) => list.length > 0,
      "step-a ran its command",
    )
    // 真实 DSH 的 bash 结果现在带真实退出码：干净退出记为 command 证据。
    expect(rows[0]!.kind).toBe("command")
    expect(rows[0]!.exitCode).toBe(0)
    expect(rows[0]!.command).toBe("echo a")
    // 控制类工具（octo_plan_*）不会成为步骤的执行证据。
    expect(Evidence.forStep(planId, "step-a").some((row) => row.tool.startsWith("octo_plan_"))).toBe(false)

    // 给子代理的完成尝试留出时间（被拒后步骤不会有 verification）。
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    // 声称的命令与宿主记录的命令不一致：步骤保持 running，不得签收。
    const step = TaskPlan.status(planId).steps.find((item) => item.stepId === "step-a")!
    expect(step.status).toBe("running")
    expect(TaskPlan.status(planId).acceptance).not.toBe("accepted")
  }, 240_000)
})
