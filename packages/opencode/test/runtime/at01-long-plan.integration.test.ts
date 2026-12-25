import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * AT01 验收：单次 `/goal` 输入，10–20 步 UI/UX 任务 —— 无人工「继续」。
 *
 * 被测实现一律不 mock：DSH 子进程、tool bridge、TaskPlan、Evidence、事件桥、
 * 会话映射都是生产代码。唯一被替身的是**模型 provider**（本地 OpenAI 兼容
 * SSE 服务），与 `service.integration.test.ts` / `m2-delegation` 同款。
 *
 * 覆盖：
 * 1. 父会话一次 prompt 后，模型自己 `octo_plan_create` 建 12 步计划：
 *    6 步串联依赖链、两个可并行分支、1 个 `sideEffect: true` 步骤；
 * 2. 之后没有任何人工输入：模型按依赖顺序自行
 *    `octo_plan_ready` → `octo_plan_claim` → `bash` → `octo_plan_complete`，
 *    每步带自己的 fence 与命令证据，直到全部步骤完成；
 * 3. 每一步都有自己的 Evidence（fence / command 一致、互不串号）；
 *    计划最终 `accepted`；全程只有一次 turn（没有人工「继续」）；
 * 4. 失败修复：一步的 bash 第一次非零退出 → 模型 `octo_plan_fail` →
 *    重排 → 重试成功，其它分支的 Evidence 与状态不变。
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeAT01 = DSH_BIN ? describe : describe.skip

// ---------------------------------------------------------------------------
// Stub 模型 provider
// ---------------------------------------------------------------------------

type StubCall = { id: string; name: string; args: Record<string, unknown> }

type ToolResult = { text: string; isError: boolean }

type RequestState = {
  /** 模型在这段对话里已经发出的工具调用 id，按发出顺序。 */
  issued: string[]
  /** 已回来的工具结果，按 call id。 */
  results: Map<string, ToolResult>
  /** 会话角色（goal）。 */
  role: string
  /** 场景标记（S1 / S2）。 */
  scenario: string
}

const stubRequests: Array<Record<string, unknown>> = []
const stubLog: string[] = []
/** 场景 → planId，由脚本从 `octo_plan_create` 的结果里学到。 */
const planIds = new Map<string, string>()
/** `场景:角色` → 下一步要发的工具调用（null = 直接给文本答案，turn 结束）。 */
const scripts = new Map<string, (state: RequestState) => StubCall[] | null>()
/** stub 自己发的每个调用 id 的元信息（模型侧「记忆」）。 */
const callMeta = new Map<string, { kind: string; stepId?: string; attempt?: number; command?: string }>()
/** 结果一旦见过就记住：压缩或重放之后仍然查得到 fence。 */
const seenResults = new Map<string, ToolResult>()
/** 每个场景的模型侧进度。 */
const journals = new Map<string, Journal>()
/** 每次 `octo_plan_ready` 的返回，供测试断言「存在可并行分支」。 */
const readySnapshots: Array<{ scenario: string; stepIds: string[] }> = []

type Journal = {
  planId?: string
  seq: number
  /** 每个步骤已经发出的 claim 次数（= attempt 序号）。 */
  attempts: Map<string, number>
  fence?: number
  milestone: boolean
  resyncs: number
  claimRefusals: number
}

function journalOf(scenario: string): Journal {
  const existing = journals.get(scenario)
  if (existing) return existing
  const created: Journal = {
    seq: 0,
    attempts: new Map<string, number>(),
    milestone: false,
    resyncs: 0,
    claimRefusals: 0,
  }
  journals.set(scenario, created)
  return created
}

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

const ROLE_TOKEN = /\[\[AT01:([A-Za-z0-9-]+):([a-z0-9-]+)\]\]/

function readState(body: Record<string, unknown>): RequestState {
  const issued: string[] = []
  const results = new Map<string, ToolResult>()
  const messages = (body.messages ?? []) as Array<Record<string, unknown>>
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string" && !issued.includes(call.id)) issued.push(call.id)
      }
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          const value = asRecord(block)
          if (value.type === "tool-call") {
            const id = value.id ?? value.toolCallId
            if (typeof id === "string" && !issued.includes(id)) issued.push(id)
          }
        }
      }
    }
    if (message.role === "tool") {
      const id = String(message.tool_call_id ?? message.toolCallId ?? "")
      const isError =
        message.isError === true ||
        (Array.isArray(message.content) &&
          message.content.some((block) => asRecord(block).isError === true))
      results.set(id, { text: textOf(message), isError })
    }
  }
  const token = messages
    .filter((message) => message.role === "user")
    .map((message) => ROLE_TOKEN.exec(textOf(message)))
    .filter((match) => match !== null)
    .at(-1)
  return { issued, results, role: token?.[2] ?? "", scenario: token?.[1] ?? "" }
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
// AT01 的 12 步计划
// ---------------------------------------------------------------------------

/**
 * s01 → s02 → s03 → s04 → s05 → s06：6 步串联依赖链。
 * s01 → s07 → s08 与 s01 → s09 → s10：两个可并行分支（s10 有副作用）。
 * s11 汇合 s06 + s08，s12 做最终验收。
 */
const PLAN_STEPS = [
  { id: "s01", title: "research" },
  { id: "s02", title: "design", dependsOn: ["s01"] },
  { id: "s03", title: "tokens", dependsOn: ["s02"] },
  { id: "s04", title: "layout", dependsOn: ["s03"] },
  { id: "s05", title: "implement", dependsOn: ["s04"] },
  { id: "s06", title: "unit tests", dependsOn: ["s05"] },
  { id: "s07", title: "copy", dependsOn: ["s01"] },
  { id: "s08", title: "assets", dependsOn: ["s07"] },
  { id: "s09", title: "a11y", dependsOn: ["s01"] },
  { id: "s10", title: "release", dependsOn: ["s09"], sideEffect: true },
  { id: "s11", title: "integration", dependsOn: ["s06", "s08"] },
  { id: "s12", title: "acceptance", dependsOn: ["s11"] },
].map((step) => ({ ...step, maxAttempts: 3 }))

type Flaky = { stepId: string; command: string }

/** 一条命令只属于一个步骤的某一次尝试，所以证据不会串号。 */
function commandFor(scenario: string, stepId: string, attempt: number, flaky?: Flaky) {
  if (flaky && flaky.stepId === stepId && attempt === 1) return flaky.command
  return `echo at01-${scenario}-${stepId}-a${attempt}`
}

/** DSH 的 bash 渲染：非零退出码带尾部标记；被信号杀掉没有退出码。 */
function failedBash(result: ToolResult | undefined) {
  if (result === undefined) return false
  if (result.isError) return true
  return /\[exit code: [1-9]\d*\]/.test(result.text) || /\[killed by signal:/.test(result.text)
}

/**
 * 单个会话的模型脚本：自己建计划，然后 ready → claim → bash → complete 循环，
 * 直到全部步骤成功；中间不依赖任何人工输入。
 */
function goalScript(scenario: string, flaky?: Flaky) {
  return (state: RequestState): StubCall[] | null => {
    const journal = journalOf(scenario)
    const call = (
      kind: string,
      name: string,
      args: Record<string, unknown>,
      meta: { stepId?: string; attempt?: number; command?: string } = {},
    ): StubCall => {
      journal.seq += 1
      const id = `at01_${scenario}_${journal.seq}_${kind}`
      callMeta.set(id, { kind, ...meta })
      return { id, name, args }
    }
    const create = () =>
      call("create", "octo_plan_create", { title: `at01 ${scenario}`, steps: PLAN_STEPS })
    const ready = () => call("ready", "octo_plan_ready", { planId: journal.planId })
    const status = () => call("status", "octo_plan_status", { planId: journal.planId })
    const milestone = () =>
      call("milestone", "octo_plan_milestone", { planId: journal.planId, name: "at01-done", data: { scenario } })

    const last = state.issued.at(-1)
    const lastResult = last === undefined ? undefined : (state.results.get(last) ?? seenResults.get(last))
    if (last !== undefined && state.results.has(last)) seenResults.set(last, state.results.get(last)!)
    const meta = last === undefined ? undefined : callMeta.get(last)

    // 没有可识别的上一个调用（全新对话，或压缩丢掉了最后一条结果）：从宿主
    // 的真实状态重新同步，绝不重复建计划。
    if (meta === undefined || lastResult === undefined) {
      if (journal.planId === undefined) {
        if (state.issued.length > 0) return null
        return [create()]
      }
      return [status()]
    }

    const parsed = parseJson(lastResult.text) ?? {}
    switch (meta.kind) {
      case "create": {
        journal.planId = String(parsed.planId ?? "")
        if (journal.planId.length === 0) return null
        planIds.set(scenario, journal.planId)
        return [ready()]
      }
      case "ready": {
        const steps = Array.isArray(parsed.steps) ? (parsed.steps as Array<Record<string, unknown>>) : []
        const stepIds = steps.map((step) => String(step.stepId ?? step.id ?? ""))
        readySnapshots.push({ scenario, stepIds })
        if (stepIds.length === 0) return [status()]
        const stepId = stepIds[0]!
        const attempt = (journal.attempts.get(stepId) ?? 0) + 1
        journal.attempts.set(stepId, attempt)
        return [call("claim", "octo_plan_claim", { planId: journal.planId, stepId }, { stepId, attempt })]
      }
      case "claim": {
        if (parsed.ok !== true) {
          journal.claimRefusals += 1
          if (journal.claimRefusals > 20) return null
          return [ready()]
        }
        journal.fence = typeof parsed.fence === "number" ? parsed.fence : undefined
        const stepId = meta.stepId!
        const attempt = meta.attempt!
        const command = commandFor(scenario, stepId, attempt, flaky)
        return [call("bash", "bash", { description: `at01 ${stepId}`, command }, { stepId, attempt, command })]
      }
      case "bash": {
        const stepId = meta.stepId!
        const fence = journal.fence
        if (fence === undefined) return [status()]
        if (failedBash(lastResult)) {
          return [
            call(
              "fail",
              "octo_plan_fail",
              { planId: journal.planId, stepId, fence, error: `at01 bash failed: ${meta.command}` },
              { stepId, attempt: meta.attempt, command: meta.command },
            ),
          ]
        }
        return [
          call(
            "complete",
            "octo_plan_complete",
            {
              planId: journal.planId,
              stepId,
              fence,
              result: { stepId, attempt: meta.attempt },
              // 模型侧的完成必须指向宿主记录的命令证据。
              verification: { passed: true, kind: "command", command: meta.command, detail: `at01 ${stepId}` },
            },
            { stepId, attempt: meta.attempt, command: meta.command },
          ),
        ]
      }
      case "complete":
      case "fail":
        return [ready()]
      case "status": {
        const steps = Array.isArray(parsed.steps) ? (parsed.steps as Array<Record<string, unknown>>) : []
        if (steps.length > 0 && steps.every((step) => step.status === "succeeded")) {
          if (parsed.acceptance === "accepted" && !journal.milestone) {
            journal.milestone = true
            return [milestone()]
          }
          return null
        }
        const running = steps.find((step) => step.status === "running")
        if (running) {
          // 只有在对话被压缩时才会走到这里：从宿主状态接着把这一步做完。
          const stepId = String(running.stepId ?? "")
          const attempt = journal.attempts.get(stepId) ?? 1
          const command = commandFor(scenario, stepId, attempt, flaky)
          return [call("bash", "bash", { description: `at01 ${stepId}`, command }, { stepId, attempt, command })]
        }
        journal.resyncs += 1
        if (journal.resyncs > 20) return null
        return [ready()]
      }
      case "milestone":
        return null
      default:
        return null
    }
  }
}

async function waitFor<T>(
  probe: () => T | Promise<T>,
  predicate: (value: T) => boolean,
  what: string,
  timeoutMs = 240_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (predicate(value)) return value
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 4000)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

describeAT01("AT01 长程计划验收（真实 DSH，单次 /goal 输入）", () => {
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
      const last = state.issued.at(-1)
      stubLog.push(
        `${Date.now()} ${state.scenario}:${state.role} last=${last ?? "-"} planned=[${(calls ?? []).map((call) => call.id).join(",")}]`,
      )
      answer(res, calls, "at01 done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    stubPort = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-at01-"))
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
          "octo-at01": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo AT01",
            options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "at01-key" },
            models: { "at01-model": { name: "AT01 Model" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-at01"
    process.env.OPENCODE_RUNTIME_MODEL = "at01-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  /** 建会话并**只提交一次** prompt（模拟 `/goal` 的单次输入）。 */
  async function goalTurn(title: string, text: string) {
    const { createRuntimeSession, submitRuntimePromptAsync } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const created = await createRuntimeSession({ directory: workspace, title })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text }])).toBe(true)
    return { id: created.id, dshSessionID: mapping.dshSessionID }
  }

  // -------------------------------------------------------------------------
  test("1+2+3 单次输入：模型自建 12 步计划并自行跑完，无人工继续，证据逐条对应", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    const runtime = await getRuntime()

    scripts.set("S1:goal", goalScript("S1"))

    // 全程采样：任何时刻都不允许有步骤在它的依赖还没成功时就在跑。
    const violations: string[] = []
    const observedRunning = new Set<string>()
    const poller = setInterval(() => {
      for (const plan of TaskPlan.list({ limit: 200 }).items) {
        const byId = new Map(plan.steps.map((step) => [step.stepId, step]))
        for (const step of plan.steps) {
          if (step.status !== "running") continue
          observedRunning.add(step.stepId)
          for (const dependency of step.spec.dependsOn ?? []) {
            if (byId.get(dependency)?.status !== "succeeded") {
              violations.push(`${step.stepId} ran while ${dependency} was ${byId.get(dependency)?.status}`)
            }
          }
        }
      }
    }, 20)

    const goal = await goalTurn("at01 s1", "[[AT01:S1:goal]] /goal 交付这个 12 步 UI/UX 任务")
    const planId = await waitFor(
      () => planIds.get("S1") ?? "",
      (id) => id.length > 0,
      "the model created the plan",
    )

    const final = await waitFor(
      () => TaskPlan.status(planId),
      (status) => status.steps.every((step) => step.status === "succeeded"),
      "all 12 steps succeeded",
    )
    clearInterval(poller)

    // 1. 计划的形状：12 步、6 步串联链、两个可并行分支、1 个副作用步骤。
    expect(final.steps).toHaveLength(12)
    expect(final.sessionID).toBe(goal.id)
    const spec = new Map(final.steps.map((step) => [step.stepId, step.spec]))
    expect(spec.get("s10")!.sideEffect).toBe(true)
    const chain = ["s01", "s02", "s03", "s04", "s05", "s06"]
    for (const [index, stepId] of chain.entries()) {
      if (index === 0) expect(spec.get(stepId)!.dependsOn ?? []).toEqual([])
      else expect(spec.get(stepId)!.dependsOn).toContain(chain[index - 1]!)
    }
    // 两个分支只挂在 s01 上，彼此互不依赖。
    expect(spec.get("s07")!.dependsOn).toEqual(["s01"])
    expect(spec.get("s09")!.dependsOn).toEqual(["s01"])
    expect(spec.get("s08")!.dependsOn).toEqual(["s07"])
    expect(spec.get("s10")!.dependsOn).toEqual(["s09"])
    // 宿主自己报告过「同时有多个可领取步骤」——真的存在可并行分支。
    const parallel = readySnapshots.filter((snapshot) => snapshot.scenario === "S1" && snapshot.stepIds.length >= 2)
    expect(parallel.length).toBeGreaterThan(0)
    expect(parallel.some((snapshot) => snapshot.stepIds.includes("s07") && snapshot.stepIds.includes("s09"))).toBe(true)

    // 2. 依赖顺序：没有任何一步在依赖成功之前跑起来。
    expect(violations).toEqual([])
    expect(observedRunning.size).toBe(12)

    // 3. 每一步都有自己的命令证据：fence / command / evidenceId 一致，互不串号。
    const evidenceIds = new Set<string>()
    for (const step of final.steps) {
      const expected = `echo at01-S1-${step.stepId}-a1`
      expect(step.fence).toBe(1)
      expect(step.attempts).toBe(0)
      const rows = Evidence.forStep(planId, step.stepId, step.fence)
      expect(rows.length).toBeGreaterThan(0)
      const bash = rows.filter((row) => row.tool === "bash")
      expect(bash).toHaveLength(1)
      expect(bash[0]).toMatchObject({ stepId: step.stepId, command: expected, fence: 1, kind: "command", exitCode: 0 })
      expect(bash[0]!.sessionID).toBe(goal.id)
      // 这一步的其它证据行（如果有）也只属于它自己的命令。
      expect(rows.every((row) => row.command === undefined || row.command === expected)).toBe(true)
      // 签收指向的正是这条宿主证据。
      expect(step.verification?.passed).toBe(true)
      expect(step.verification?.kind).toBe("command")
      expect(step.verification?.command).toBe(expected)
      expect(step.verification?.evidenceId).toBe(bash[0]!.evidenceId)
      evidenceIds.add(bash[0]!.evidenceId)
      // 控制类工具不会成为步骤的执行证据。
      expect(rows.some((row) => row.tool.startsWith("octo_plan_"))).toBe(false)
    }
    expect(evidenceIds.size).toBe(12)

    // 计划最终验收通过。
    expect(TaskPlan.status(planId).acceptance).toBe("accepted")

    // 模型自己在同一个 turn 里收尾：记下最终里程碑（没有人工输入）。
    const settled = await waitFor(
      () => TaskPlan.status(planId),
      (status) => status.milestones.some((entry) => entry.name === "at01-done"),
      "the model recorded the closing milestone on its own",
    )
    expect(settled.acceptance).toBe("accepted")

    // 全程没有人工「继续」：测试只提交了一次 prompt，会话也只开了一个 turn。
    const rawEvents = (await runtime.control.events(goal.dshSessionID, 0, 100_000)).events as Array<
      Record<string, unknown>
    >
    const turns = rawEvents.filter((event) => event.type === "turn/start").length
    const stepStarts = rawEvents.filter((event) => event.type === "step/start").length
    // DSH 自己会在一个 turn 里追加 user 消息，所以「没有人工继续」的判据是：
    // 只开了一个 turn，且带我们那句 prompt 的 user 消息只有一条。
    const humanPrompts = rawEvents.filter(
      (event) => event.type === "user/message" && JSON.stringify(event).includes("[[AT01:S1:goal]]"),
    ).length
    console.log("AT01 S1 turns", JSON.stringify({ turns, humanPrompts, stepStarts }))
    expect(turns).toBe(1)
    expect(humanPrompts).toBe(1)
    expect(stepStarts).toBeGreaterThan(40)

    // 记录总步数、尝试次数与 recoveryEpoch。
    const summary = {
      planId,
      steps: final.steps.length,
      attempts: Object.fromEntries(final.steps.map((step) => [step.stepId, step.attempts])),
      totalAttempts: final.steps.reduce((sum, step) => sum + step.attempts, 0),
      recoveryEpoch: final.recoveryEpoch,
      turns,
      humanPrompts,
      stepStarts,
      milestones: settled.milestones.map((entry) => entry.name),
    }
    console.log("AT01 S1 summary", JSON.stringify(summary))
    expect(summary.recoveryEpoch).toBe(0)
    expect(summary.totalAttempts).toBe(0)
    expect(summary.milestones).toContain("at01-done")
  }, 300_000)

  // -------------------------------------------------------------------------
  test("4 失败修复：一步 bash 失败 → octo_plan_fail → 重排 → 重试成功，其它分支不受影响", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { Evidence } = await import("../../src/runtime/evidence")
    await getRuntime()

    scripts.set("S2:goal", goalScript("S2", { stepId: "s09", command: "exit 7" }))

    // 采样：抓住「s09 失败并被重排」的那一刻，并记下其它步骤当时的证据。
    const requeuedSnapshots: Array<{ status: string; attempts: number }> = []
    let baseline: Map<string, ReturnType<typeof Evidence.forStep>> | undefined
    const poller = setInterval(() => {
      for (const plan of TaskPlan.list({ limit: 200 }).items) {
        const step = plan.steps.find((item) => item.stepId === "s09")
        if (!step) continue
        if (step.attempts >= 1 && step.status === "queued") {
          requeuedSnapshots.push({ status: step.status, attempts: step.attempts })
          if (baseline === undefined) {
            baseline = new Map(
              plan.steps
                .filter((item) => item.status === "succeeded")
                .map((item) => [item.stepId, Evidence.forStep(plan.planId, item.stepId)]),
            )
          }
        }
      }
    }, 20)

    await goalTurn("at01 s2", "[[AT01:S2:goal]] /goal 交付这个 12 步 UI/UX 任务")
    const planId = await waitFor(
      () => planIds.get("S2") ?? "",
      (id) => id.length > 0,
      "the model created the plan",
    )

    const final = await waitFor(
      () => TaskPlan.status(planId),
      (status) => status.steps.every((step) => step.status === "succeeded"),
      "all steps succeeded after the repair",
    )
    clearInterval(poller)

    // 失败的那一步被重排（不是终态失败），然后重试成功。
    expect(requeuedSnapshots.length).toBeGreaterThan(0)
    const flaky = final.steps.find((step) => step.stepId === "s09")!
    expect(flaky.status).toBe("succeeded")
    expect(flaky.attempts).toBe(1)
    expect(flaky.fence).toBe(2)
    expect(flaky.lastError).toContain("at01 bash failed")
    expect(flaky.verification?.passed).toBe(true)
    expect(flaky.verification?.command).toBe("echo at01-S2-s09-a2")

    // 旧 attempt 的证据留在 fence 1，且不是一条成功的命令。
    const oldAttempt = Evidence.forStep(planId, "s09", 1)
    expect(oldAttempt.some((row) => row.command === "exit 7")).toBe(true)
    const failedRow = oldAttempt.find((row) => row.command === "exit 7")!
    expect(failedRow.kind === "tool" || failedRow.exitCode !== 0).toBe(true)
    // 新 attempt 的证据只属于新命令。
    const newAttempt = Evidence.forStep(planId, "s09", 2)
    expect(newAttempt.length).toBeGreaterThan(0)
    expect(newAttempt.every((row) => row.command === undefined || row.command === "echo at01-S2-s09-a2")).toBe(true)
    expect(newAttempt.some((row) => row.command === "exit 7")).toBe(false)
    expect(flaky.verification?.evidenceId).toBe(newAttempt.find((row) => row.tool === "bash")!.evidenceId)

    // 其它分支：只有 s09 被重排过，状态与证据完全不变。
    expect(final.steps.filter((step) => step.attempts > 0).map((step) => step.stepId)).toEqual(["s09"])
    expect(baseline).toBeDefined()
    for (const [stepId, rows] of baseline!) {
      expect(Evidence.forStep(planId, stepId)).toEqual(rows)
      expect(final.steps.find((step) => step.stepId === stepId)!.status).toBe("succeeded")
    }
    // 失败之前完成的分支（s07 → s08）确实在基线里。
    expect([...baseline!.keys()]).toContain("s07")
    expect([...baseline!.keys()]).toContain("s08")

    expect(TaskPlan.status(planId).acceptance).toBe("accepted")

    const summary = {
      planId,
      steps: final.steps.length,
      attempts: Object.fromEntries(final.steps.map((step) => [step.stepId, step.attempts])),
      totalAttempts: final.steps.reduce((sum, step) => sum + step.attempts, 0),
      recoveryEpoch: final.recoveryEpoch,
      requeued: requeuedSnapshots.length,
      failedEvidence: { kind: failedRow.kind, exitCode: failedRow.exitCode, fence: failedRow.fence },
      untouched: [...baseline!.keys()],
    }
    console.log("AT01 S2 summary", JSON.stringify(summary))
  }, 300_000)
})
