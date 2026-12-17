import { describe, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// 运行方式:
//   cd packages/app && bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts \
//     ./octoapp/components/agent-task-center
// 只替换 HTTP 传输;`createAgentTaskClient` / `watchAgentTask` / 动作函数与被测组件全部走真实实现。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-task-plan-m9-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { SessionTaskPlanDock } = await import("./session-task-plan")
const sdkContext = await import("@/context/sdk")
const syncContext = await import("@/context/sync")
const serverContext = await import("@/context/server")

type Row = { createdAt: number; plan: AgentTaskPlan }
type Gate = { promise: Promise<void>; release: () => void }
type SessionNode = { id: string; parentID?: string; title?: string }

const gate = (): Gate => {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release: () => release() }
}

const step = (input: Partial<AgentTaskStep> & { stepId: string; title: string }): AgentTaskStep =>
  ({
    taskId: `task:${input.stepId}`,
    spec: { id: input.stepId, title: input.title },
    status: "queued",
    blocked: false,
    attempts: 0,
    maxAttempts: 1,
    verificationRequired: false,
    checkpoints: [],
    resumeBlocked: false,
    ...input,
  }) as AgentTaskStep

const planOf = (input: Partial<AgentTaskPlan> & { planId: string; title: string }): AgentTaskPlan => {
  const steps = input.steps ?? []
  return {
    sessionID: "ses_main",
    milestones: [],
    revision: 1,
    acceptance: "pending",
    ...input,
    steps,
    counts: {
      queued: steps.filter((item) => item.status === "queued").length,
      running: steps.filter((item) => item.status === "running").length,
      succeeded: steps.filter((item) => item.status === "succeeded").length,
      failed: steps.filter((item) => item.status === "failed").length,
      cancelled: steps.filter((item) => item.status === "cancelled").length,
    },
  }
}

async function waitFor(check: () => boolean, timeout = 4000) {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await Bun.sleep(10)
  return check()
}

async function harness(options: {
  rows: Row[]
  sessions: SessionNode[]
  /** Sessions the client store knows; defaults to `sessions`. */
  loaded?: SessionNode[]
  sessionIDs?: string[]
  hold?: { list?: number; detail?: number; post?: number }
  fail?: { post?: number }
  onPost?: (input: { action: string; planId: string; stepId?: string; body: unknown }) => unknown
  /**
   * The list keeps handing out the same cursor for this many list requests:
   * the protective cap must report a truncation instead of pretending the
   * short list is the whole family.
   */
  stuckCursorUntil?: number
  actionTimeoutMs?: number
}) {
  const url = `http://agent-task-${crypto.randomUUID()}.test`
  const rows = [...options.rows]
  const sessions = new Map(options.sessions.map((node) => [node.id, node]))
  const loaded = new Map((options.loaded ?? options.sessions).map((node) => [node.id, node]))
  const requests: string[] = []
  const bodies: Array<{ path: string; body: unknown }> = []
  const held = {
    list: Array.from({ length: options.hold?.list ?? 0 }, gate),
    detail: Array.from({ length: options.hold?.detail ?? 0 }, gate),
    post: Array.from({ length: options.hold?.post ?? 0 }, gate),
  }
  const taken = { list: 0, detail: 0, post: 0 }
  const fail = { post: options.fail?.post ?? 0 }
  const streams = new Map<string, { push: (event: unknown) => void; close: () => void }>()
  let listCalls = 0

  /** The real server expands `sessionIDs` to the whole delegated subtree. */
  const expand = (ids: string[]) => {
    const wanted = new Set(ids)
    for (let changed = true; changed; ) {
      changed = false
      for (const node of sessions.values()) {
        if (wanted.has(node.id)) continue
        if (node.parentID && wanted.has(node.parentID)) {
          wanted.add(node.id)
          changed = true
        }
      }
    }
    return wanted
  }

  const listResponse = (query: URLSearchParams) => {
    listCalls += 1
    const wanted = query.get("sessionIDs") === null ? undefined : expand(query.get("sessionIDs")!.split(","))
    const before = query.get("before") === null ? undefined : Number(query.get("before"))
    const limit = Math.min(Math.max(Number(query.get("limit") ?? 50), 1), 200)
    const matching = [...rows]
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((row) => wanted === undefined || (row.plan.sessionID !== undefined && wanted.has(row.plan.sessionID)))
      .filter((row) => before === undefined || row.createdAt < before)
    const page = matching.slice(0, limit)
    const hasMore = matching.length > page.length
    const forced = options.stuckCursorUntil !== undefined && listCalls <= options.stuckCursorUntil && page.length > 0
    return Response.json({
      items: page.map((row) => row.plan),
      ...(forced ? { cursor: 999_999 } : hasMore ? { cursor: page[page.length - 1]!.createdAt } : {}),
    })
  }

  const detailResponse = (planId: string) => {
    const row = rows.find((item) => item.plan.planId === planId)
    return row ? Response.json(row.plan) : new Response("not found", { status: 404 })
  }

  const abortError = () => Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
  const aborted = (signal: AbortSignal | null | undefined, promise: Promise<Response>) =>
    new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) return reject(abortError())
      signal?.addEventListener("abort", () => reject(abortError()))
      promise.then(resolve, reject)
    })

  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const signal = init?.signal ?? null
    const target = new URL(request.url)
    const path = target.pathname
    requests.push(`${request.method} ${path}${target.search}`)
    if (path === "/agent-tasks") {
      const response = listResponse(target.searchParams)
      const waiting = held.list[taken.list++]
      return aborted(signal, waiting ? waiting.promise.then(() => response) : Promise.resolve(response))
    }
    const events = path.match(/^\/agent-tasks\/([^/]+)\/events$/)
    if (events) {
      const planId = decodeURIComponent(events[1]!)
      let closed = false
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.set(planId, {
            push: (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
            close: () => {
              if (closed) return
              closed = true
              controller.close()
            },
          })
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    }
    if (request.method === "POST") {
      const direct = path.match(/^\/agent-tasks\/([^/]+)\/(pause|cancel|continue)$/)
      const onStep = path.match(/^\/agent-tasks\/([^/]+)\/steps\/([^/]+)\/(force|approve|dispose)$/)
      if (!direct && !onStep) throw new Error(`Unexpected request: ${request.method} ${request.url}`)
      const planId = decodeURIComponent((direct ?? onStep)![1]!)
      const body = await request
        .clone()
        .json()
        .catch(() => undefined)
      bodies.push({ path, body })
      const row = rows.find((item) => item.plan.planId === planId)
      const payload =
        options.onPost?.({
          action: (direct ?? onStep)![direct ? 2 : 3]!,
          planId,
          ...(onStep ? { stepId: decodeURIComponent(onStep[2]!) } : {}),
          body,
        }) ?? { ok: true, plan: row?.plan }
      if (fail.post > 0) {
        fail.post -= 1
        return aborted(signal, Promise.resolve(new Response("action exploded", { status: 500 })))
      }
      const waiting = held.post[taken.post++]
      return aborted(signal, waiting ? waiting.promise.then(() => Response.json(payload)) : Promise.resolve(Response.json(payload)))
    }
    const detail = path.match(/^\/agent-tasks\/([^/]+)$/)
    if (detail) {
      const response = detailResponse(decodeURIComponent(detail[1]!))
      const waiting = held.detail[taken.detail++]
      return aborted(signal, waiting ? waiting.promise.then(() => response) : Promise.resolve(response))
    }
    throw new Error(`Unexpected request: ${request.method} ${request.url}`)
  }

  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(transport as unknown as typeof fetch)
  const spies = [
    spyOn(sdkContext, "useSDK").mockReturnValue({ directory: "/test" } as unknown as ReturnType<typeof sdkContext.useSDK>),
    spyOn(syncContext, "useSync").mockReturnValue({
      session: { get: (id: string) => loaded.get(id) },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(serverContext, "useServer").mockReturnValue({
      current: { type: "http", http: { url } },
    } as unknown as ReturnType<typeof serverContext.useServer>),
  ]

  const container = document.createElement("div")
  document.body.append(container)
  const [sessionIDs, setSessionIDs] = createSignal<string[]>(options.sessionIDs ?? ["ses_main"])
  const unmount = render(
    () =>
      createComponent(SessionTaskPlanDock, {
        sessionID: "ses_main",
        get sessionIDs() {
          return sessionIDs()
        },
        ...(options.actionTimeoutMs === undefined ? {} : { actionTimeoutMs: options.actionTimeoutMs }),
      }),
    container,
  )
  await Bun.sleep(30)

  return {
    container,
    requests,
    bodies,
    rows,
    held,
    fail,
    setSessionIDs,
    text: () => container.textContent ?? "",
    listRequests: () => requests.filter((entry) => entry.startsWith("GET /agent-tasks?")),
    detailRequests: () => requests.filter((entry) => /^GET \/agent-tasks\/[^/]+$/.test(entry)),
    postRequests: () => requests.filter((entry) => entry.startsWith("POST ")),
    button: (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label)),
    refreshButton: () => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === "刷新") as HTMLButtonElement,
    errorBar: () => container.querySelector("[data-session-task-dock-error]"),
    retryButton: () => container.querySelector("[data-session-task-dock-retry]") as HTMLButtonElement | null,
    pushEvent: (planId: string) => {
      const stream = streams.get(planId)
      if (!stream) throw new Error(`no event stream for ${planId}`)
      stream.push({ planId, type: "updated", at: Date.now() })
    },
    dispose: () => {
      unmount()
      container.remove()
      streams.forEach((stream) => stream.close())
      spies.forEach((spy) => spy.mockRestore())
      fetchSpy.mockRestore()
    },
  }
}

const runningPlan = (planId = "plan_1", title = "运行中的计划") =>
  planOf({ planId, title, revision: 1, steps: [step({ stepId: "s1", title: "构建", status: "running" })] })

describe("M9-20 continue idempotency", () => {
  test("a retry after a lost response reuses the key of the same operator intent", async () => {
    const paused = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 1,
      paused: true,
      steps: [step({ stepId: "s1", title: "构建" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: paused }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      fail: { post: 1 },
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      const toggle = () => value.container.querySelector("[data-agent-task-toggle]") as HTMLButtonElement
      expect(await waitFor(() => toggle() !== null)).toBe(true)
      expect(toggle().textContent).toContain("继续执行")
      toggle().click()
      expect(await waitFor(() => value.errorBar() !== null)).toBe(true)

      value.retryButton()!.click()
      expect(await waitFor(() => value.postRequests().length === 2)).toBe(true)
      expect(await waitFor(() => value.bodies.filter((entry) => entry.path.endsWith("/continue")).length === 2)).toBe(true)
      const continues = value.bodies.filter((entry) => entry.path.endsWith("/continue"))
      expect(continues).toHaveLength(2)
      // Same key on both attempts: the server must not enqueue a second prompt.
      expect((continues[0]!.body as { idempotencyKey: string }).idempotencyKey).toBe(
        (continues[1]!.body as { idempotencyKey: string }).idempotencyKey,
      )
    } finally {
      value.dispose()
    }
  })

  test("a second genuine click is a new intent and gets its own key", async () => {
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: { ...runningPlan(), paused: true, steps: [step({ stepId: "s1", title: "构建" })] } }],
      sessions: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      const toggle = () => value.container.querySelector("[data-agent-task-toggle]") as HTMLButtonElement
      expect(await waitFor(() => toggle() !== null)).toBe(true)
      toggle().click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)
      await Bun.sleep(50)
      toggle().click()
      expect(await waitFor(() => value.postRequests().length === 2)).toBe(true)
      expect(await waitFor(() => value.bodies.filter((entry) => entry.path.endsWith("/continue")).length === 2)).toBe(true)
      const keys = value.bodies.filter((entry) => entry.path.endsWith("/continue")).map((entry) => (entry.body as { idempotencyKey: string }).idempotencyKey)
      expect(new Set(keys).size).toBe(2)
    } finally {
      value.dispose()
    }
  })
})

describe("M9-22 async state", () => {
  test("a hung operator action times out instead of locking every control", async () => {
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: runningPlan() }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      hold: { post: 1 },
      actionTimeoutMs: 200,
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.button("取消任务") !== undefined)).toBe(true)
      value.button("取消任务")!.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)

      // The POST never answers: the action must abort on its own.
      expect(await waitFor(() => value.errorBar() !== null, 2000)).toBe(true)
      expect(value.refreshButton().disabled).toBe(false)
      expect(value.text()).not.toContain("取消中…")
    } finally {
      value.dispose()
    }
  })

  test("refresh and plan switching stay available while an action is in flight", async () => {
    const old = planOf({
      planId: "plan_old",
      title: "旧计划",
      revision: 3,
      acceptance: "accepted",
      steps: [step({ stepId: "a", title: "旧步骤", status: "succeeded" })],
    })
    const value = await harness({
      rows: [
        { createdAt: 2_000, plan: runningPlan() },
        { createdAt: 1_000, plan: old },
      ],
      sessions: [{ id: "ses_main", title: "主会话" }],
      hold: { post: 1 },
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.button("取消任务") !== undefined)).toBe(true)
      value.button("取消任务")!.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)

      // busy must not disable refresh…
      expect(value.refreshButton().disabled).toBe(false)
      // …nor the plan switcher.
      const switcher = value.container.querySelector("[data-session-task-dock-plan-switch]") as HTMLButtonElement
      switcher.click()
      const options = [...value.container.querySelectorAll("[data-session-task-plan-option]")] as HTMLButtonElement[]
      expect(options).toHaveLength(2)
      options[1]!.click()
      expect(await waitFor(() => value.text().includes("旧计划"))).toBe(true)
      value.held.post[0]!.release()
    } finally {
      value.dispose()
    }
  })

  test("discovering a delegated child session does not tear the scope down", async () => {
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: runningPlan() }],
      sessions: [{ id: "ses_main", title: "主会话" }, { id: "ses_child", parentID: "ses_main", title: "子会话" }],
      hold: { post: 1 },
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.button("取消任务") !== undefined)).toBe(true)
      value.button("取消任务")!.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)
      const listsBefore = value.listRequests().length

      // A delegated child appears in the family while the action is in flight.
      value.setSessionIDs(["ses_main", "ses_child"])
      await Bun.sleep(80)

      // Selection, the in-flight action and its pending label all survive.
      expect(value.container.querySelector('[data-agent-task-step="s1"]')).not.toBeNull()
      expect(value.container.querySelector("[data-agent-task-toggle]")).not.toBeNull()
      expect(value.text()).toContain("取消中…")
      expect(value.postRequests()).toHaveLength(1)
      expect(value.listRequests().length).toBe(listsBefore)
      value.held.post[0]!.release()
    } finally {
      value.dispose()
    }
  })

  test("an action error is scoped to its plan, cleared by a newer snapshot and loses its retry elsewhere", async () => {
    const old = planOf({
      planId: "plan_old",
      title: "旧计划",
      revision: 3,
      acceptance: "accepted",
      steps: [step({ stepId: "a", title: "旧步骤", status: "succeeded" })],
    })
    const value = await harness({
      rows: [
        { createdAt: 2_000, plan: runningPlan() },
        { createdAt: 1_000, plan: old },
      ],
      sessions: [{ id: "ses_main", title: "主会话" }],
      fail: { post: 1 },
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.button("取消任务") !== undefined)).toBe(true)
      value.button("取消任务")!.click()
      expect(await waitFor(() => value.errorBar() !== null)).toBe(true)
      expect(value.retryButton()).not.toBeNull()

      // Switching plan hides the other plan's action error and its retry.
      const switcher = value.container.querySelector("[data-session-task-dock-plan-switch]") as HTMLButtonElement
      switcher.click()
      const options = [...value.container.querySelectorAll("[data-session-task-plan-option]")] as HTMLButtonElement[]
      options[1]!.click()
      expect(await waitFor(() => value.text().includes("旧计划"))).toBe(true)
      expect(value.errorBar()).toBeNull()
      expect(value.retryButton()).toBeNull()
    } finally {
      value.dispose()
    }
  })

  test("a snapshot newer than the failed action clears its error", async () => {
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: runningPlan() }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      fail: { post: 1 },
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.button("取消任务") !== undefined)).toBe(true)
      value.button("取消任务")!.click()
      expect(await waitFor(() => value.errorBar() !== null)).toBe(true)

      // The server writes a newer snapshot of the same plan.
      value.rows[0] = {
        createdAt: 1_000,
        plan: planOf({
          planId: "plan_1",
          title: "运行中的计划",
          revision: 9,
          steps: [
            step({ stepId: "s1", title: "构建", status: "running" }),
            step({ stepId: "s2", title: "测试", status: "succeeded" }),
          ],
        }),
      }
      // A background event (not an operator action) brings the newer snapshot.
      value.pushEvent("plan_1")
      expect(await waitFor(() => value.text().includes("1/2"))).toBe(true)
      expect(value.errorBar()).toBeNull()
    } finally {
      value.dispose()
    }
  })
})

describe("M9-24 family plans", () => {
  test("a plan owned by a delegated child the store never loaded is listed", async () => {
    const childPlan = planOf({
      planId: "plan_child",
      title: "子会话计划",
      sessionID: "ses_child",
      revision: 4,
      steps: [step({ stepId: "c1", title: "子步骤", status: "running" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: childPlan }],
      // The server knows the whole subtree; the client store has never loaded
      // the child, so a local re-filter would drop the plan.
      sessions: [{ id: "ses_main", title: "主会话" }, { id: "ses_child", parentID: "ses_main" }],
      loaded: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("子会话计划"))).toBe(true)
    } finally {
      value.dispose()
    }
  })

  test("the server's family answer is not re-filtered with the local store", async () => {
    const main = planOf({
      planId: "plan_main",
      title: "主会话计划",
      sessionID: "ses_main",
      revision: 2,
      steps: [step({ stepId: "m1", title: "主步骤", status: "running" })],
    })
    const childPlan = planOf({
      planId: "plan_child",
      title: "子会话计划",
      sessionID: "ses_child",
      revision: 4,
      steps: [step({ stepId: "c1", title: "子步骤", status: "succeeded" })],
    })
    const value = await harness({
      rows: [
        { createdAt: 2_000, plan: main },
        { createdAt: 1_000, plan: childPlan },
      ],
      sessions: [{ id: "ses_main", title: "主会话" }, { id: "ses_child", parentID: "ses_main" }],
      loaded: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("主会话计划"))).toBe(true)
      const switcher = value.container.querySelector("[data-session-task-dock-plan-switch]") as HTMLButtonElement
      expect(switcher).not.toBeNull()
      switcher.click()
      const options = [...value.container.querySelectorAll("[data-session-task-plan-option]")] as HTMLButtonElement[]
      expect(options.map((item) => item.textContent)).toEqual([
        expect.stringContaining("主会话计划"),
        expect.stringContaining("子会话计划"),
      ])
    } finally {
      value.dispose()
    }
  })
})

describe("M9-18 dispose wiring", () => {
  test("the card's disposition reaches the dispose route with the operator's decision", async () => {
    const disposition = planOf({
      planId: "plan_1",
      title: "待处置的计划",
      revision: 2,
      steps: [
        step({
          stepId: "deploy",
          title: "部署",
          status: "failed",
          resumeBlocked: true,
          state: "awaiting_disposition",
          effectOutcome: "unknown",
          lastError: "回执未知",
        }),
      ],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: disposition }],
      sessions: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("待处置的计划"))).toBe(true)
      value.button("详情")!.click()
      const panel = () => value.container.querySelector('[data-agent-task-disposition="deploy"]') as HTMLElement | null
      expect(await waitFor(() => panel() !== null)).toBe(true)
      // No force entry for a disposition step.
      expect(value.button("确认恢复")).toBeUndefined()

      const input = panel()!.querySelector("input") as HTMLInputElement
      input.value = "已生效"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      const completed = [...panel()!.querySelectorAll("button")].find((item) => item.textContent?.includes("认定已完成")) as HTMLButtonElement
      completed.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)
      expect(value.postRequests()[0]).toBe("POST /agent-tasks/plan_1/steps/deploy/dispose")
      expect(await waitFor(() => value.bodies.length === 1)).toBe(true)
      expect(value.bodies[0]!.body).toEqual({ action: "completed", detail: "已生效" })
    } finally {
      value.dispose()
    }
  })
})

describe("M9-25 truncation", () => {
  test("a truncated list says so and offers to load more", async () => {
    const value = await harness({
      rows: [
        { createdAt: 3_000, plan: runningPlan("plan_new", "最新计划") },
        { createdAt: 2_000, plan: runningPlan("plan_mid", "中间计划") },
        { createdAt: 1_000, plan: runningPlan("plan_old", "最旧计划") },
      ],
      sessions: [{ id: "ses_main", title: "主会话" }],
      // The server keeps handing out the same cursor for the first two list
      // requests: the walk must report a truncation instead of looping.
      stuckCursorUntil: 2,
    })
    try {
      expect(await waitFor(() => value.text().includes("最新计划"))).toBe(true)
      const notice = () => value.container.querySelector("[data-session-task-dock-truncated]") as HTMLElement | null
      expect(await waitFor(() => notice() !== null)).toBe(true)
      expect(notice()!.textContent).toContain("截断")

      const more = [...notice()!.querySelectorAll("button")].find((item) => item.textContent?.includes("继续加载")) as HTMLButtonElement
      expect(more).toBeDefined()
      const before = value.listRequests().length
      more.click()
      expect(await waitFor(() => value.listRequests().length > before)).toBe(true)
      // The follow-up asks for the cursor the first page ended on.
      expect(value.listRequests().at(-1)).toContain("before=")
      // Once the server stops handing out a cursor, the notice goes away.
      expect(await waitFor(() => notice() === null)).toBe(true)
    } finally {
      value.dispose()
    }
  })
})
