import { describe, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// 运行方式:
//   cd packages/app && bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts \
//     ./octoapp/components/agent-task-center
// 网络层 stub 沿用仓库既有做法(schedule-*.test.tsx / session-task-plan.repro.test.tsx 的 transport
// stub):只替换 HTTP 传输,`createAgentTaskClient` / `watchAgentTask` / 动作函数与被测组件本身
// 全部走真实实现。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-task-plan-m8-dom-test",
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
const routerContext = await import("@solidjs/router")

type Row = { createdAt: number; plan: AgentTaskPlan }
type Gate = { promise: Promise<void>; release: () => void }
type SessionNode = { id: string; parentID?: string; title?: string }

const gate = (): Gate => {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release: () => release() }
}

const step = (input: Partial<AgentTaskStep> & { stepId: string; title: string }): AgentTaskStep => ({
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
})

const countsOf = (steps: AgentTaskStep[]): AgentTaskPlan["counts"] => ({
  queued: steps.filter((item) => item.status === "queued").length,
  running: steps.filter((item) => item.status === "running").length,
  succeeded: steps.filter((item) => item.status === "succeeded").length,
  failed: steps.filter((item) => item.status === "failed").length,
  cancelled: steps.filter((item) => item.status === "cancelled").length,
})

const planOf = (input: Partial<AgentTaskPlan> & { planId: string; title: string }): AgentTaskPlan => {
  const steps = input.steps ?? []
  return {
    sessionID: "ses_main",
    milestones: [],
    revision: 1,
    acceptance: "pending",
    ...input,
    steps,
    counts: countsOf(steps),
  }
}

async function waitFor(check: () => boolean, timeout = 4000) {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await Bun.sleep(10)
  return check()
}

/**
 * Mounts the real dock against a fake HTTP transport that mirrors the real
 * server contract (`/agent-tasks` list newest-first + cursor, detail, SSE, and
 * the operator actions returning `{ ok, plan }`).
 */
async function harness(options: {
  rows: Row[]
  sessions: SessionNode[]
  sessionID?: string
  sessionIDs?: string[]
  hold?: { list?: number; detail?: number; post?: number }
  fail?: { list?: number; detail?: number; post?: number }
  onPost?: (input: { action: string; planId: string; stepId?: string }) => unknown
}) {
  const url = `http://agent-task-${crypto.randomUUID()}.test`
  const rows = [...options.rows]
  const sessions = new Map(options.sessions.map((node) => [node.id, node]))
  const requests: string[] = []
  const held = {
    list: Array.from({ length: options.hold?.list ?? 0 }, gate),
    detail: Array.from({ length: options.hold?.detail ?? 0 }, gate),
    post: Array.from({ length: options.hold?.post ?? 0 }, gate),
  }
  // 请求按到达顺序依次占用闸门;数组本身不消费,测试可在事后 release。
  const taken = { list: 0, detail: 0, post: 0 }
  const fail = { list: options.fail?.list ?? 0, detail: options.fail?.detail ?? 0, post: options.fail?.post ?? 0 }
  const streams = new Map<string, { push: (event: unknown) => void; close: () => void }>()

  const listResponse = (query: URLSearchParams) => {
    const sessionID = query.get("sessionID") ?? undefined
    const wanted =
      query.get("sessionIDs") === null
        ? undefined
        : new Set(query.get("sessionIDs")!.split(",").map((id) => id.trim()).filter((id) => id.length > 0))
    const before = query.get("before") === null ? undefined : Number(query.get("before"))
    const limit = Math.min(Math.max(Number(query.get("limit") ?? 50), 1), 200)
    const matching = [...rows]
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((row) => sessionID === undefined || row.plan.sessionID === sessionID)
      .filter((row) => wanted === undefined || (row.plan.sessionID !== undefined && wanted.has(row.plan.sessionID)))
      .filter((row) => before === undefined || row.createdAt < before)
    const page = matching.slice(0, limit)
    return Response.json({
      items: page.map((row) => row.plan),
      ...(matching.length > limit && page.length > 0 ? { cursor: page[page.length - 1]!.createdAt } : {}),
    })
  }

  const detailResponse = (planId: string) => {
    const row = rows.find((item) => item.plan.planId === planId)
    return row ? Response.json(row.plan) : new Response("not found", { status: 404 })
  }

  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    const path = target.pathname
    requests.push(`${request.method} ${path}${target.search}`)
    if (path === "/agent-tasks") {
      const response = listResponse(target.searchParams)
      if (fail.list > 0) {
        fail.list -= 1
        return new Response("list exploded", { status: 500 })
      }
      const waiting = held.list[taken.list++]
      return waiting ? waiting.promise.then(() => response) : response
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
      const onStep = path.match(/^\/agent-tasks\/([^/]+)\/steps\/([^/]+)\/(force|approve)$/)
      if (!direct && !onStep) throw new Error(`Unexpected request: ${request.method} ${request.url}`)
      const planId = decodeURIComponent((direct ?? onStep)![1]!)
      const row = rows.find((item) => item.plan.planId === planId)
      const body = options.onPost?.({
        action: (direct ?? onStep)![direct ? 2 : 3]!,
        planId,
        ...(onStep ? { stepId: decodeURIComponent(onStep[2]!) } : {}),
      }) ?? { ok: true, plan: row?.plan }
      const response = Response.json(body)
      if (fail.post > 0) {
        fail.post -= 1
        return new Response("action exploded", { status: 500 })
      }
      const waiting = held.post[taken.post++]
      return waiting ? waiting.promise.then(() => response) : response
    }
    const detail = path.match(/^\/agent-tasks\/([^/]+)$/)
    if (detail) {
      const response = detailResponse(decodeURIComponent(detail[1]!))
      if (fail.detail > 0) {
        fail.detail -= 1
        return new Response("detail exploded", { status: 500 })
      }
      const waiting = held.detail[taken.detail++]
      return waiting ? waiting.promise.then(() => response) : response
    }
    throw new Error(`Unexpected request: ${request.method} ${request.url}`)
  }

  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(transport as unknown as typeof fetch)
  const spies = [
    spyOn(sdkContext, "useSDK").mockReturnValue({ directory: "/test" } as unknown as ReturnType<typeof sdkContext.useSDK>),
    spyOn(syncContext, "useSync").mockReturnValue({
      session: { get: (id: string) => sessions.get(id) },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(serverContext, "useServer").mockReturnValue({
      current: { type: "http", http: { url } },
    } as unknown as ReturnType<typeof serverContext.useServer>),
  ]

  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(SessionTaskPlanDock, {
        sessionID: options.sessionID ?? "ses_main",
        sessionIDs: options.sessionIDs ?? ["ses_main"],
      }),
    container,
  )
  await Bun.sleep(30)

  return {
    container,
    requests,
    rows,
    held,
    fail,
    dock: () => container.querySelector("[data-session-task-dock]"),
    text: () => container.textContent ?? "",
    listRequests: () => requests.filter((entry) => entry.startsWith("GET /agent-tasks?")),
    detailRequests: () => requests.filter((entry) => /^GET \/agent-tasks\/[^/]+$/.test(entry)),
    postRequests: () => requests.filter((entry) => entry.startsWith("POST ")),
    button: (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label)),
    toggle: () => container.querySelector("[data-agent-task-toggle]") as HTMLButtonElement | null,
    refreshButton: () => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === "刷新") as HTMLButtonElement,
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

describe("M8-E session-task-plan", () => {
  test("后台刷新进行中触发操作员动作：busy 不卡死，动作响应落地", async () => {
    const running = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 1,
      steps: [step({ stepId: "s1", title: "构建", status: "running" })],
    })
    const paused = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 2,
      paused: true,
      steps: [step({ stepId: "s1", title: "构建", status: "queued" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: running }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      // 操作员动作(pause)在途
      hold: { post: 1 },
      onPost: ({ action }) => (action === "pause" ? { ok: true, plan: paused } : { ok: true, plan: running }),
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      // 只有一个计划:不显示切换控件
      expect(value.container.querySelector("[data-session-task-dock-plan-switch]")).toBeNull()
      // 窄屏样式随组件一起渲染(不监听 resize)
      expect(value.container.querySelector("style")?.textContent).toContain("@media (max-width: 560px)")
      value.button("详情")!.click()
      expect(await waitFor(() => value.toggle() !== null)).toBe(true)

      // 操作员点击「暂停」,请求在途
      value.toggle()!.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)
      expect(value.text()).toContain("暂停中…")

      // 动作在途期间,后台 SSE 刷新完成并落地:不得作废进行中的动作
      value.pushEvent("plan_1")
      expect(await waitFor(() => value.detailRequests().length >= 2)).toBe(true)
      await Bun.sleep(60)
      expect(value.text()).toContain("暂停中…")

      // 动作响应落地
      value.held.post[0]!.release()
      expect(await waitFor(() => value.text().includes("已暂停"))).toBe(true)
      await Bun.sleep(60)

      // busy 必须复位:刷新按钮可用,pending 文案消失
      expect(value.refreshButton().disabled).toBe(false)
      expect(value.text()).not.toContain("暂停中…")
      expect(value.toggle()!.textContent).toBe("继续执行")
    } finally {
      value.dispose()
    }
  })

  test("两个计划时可切换,且操作只作用于选中计划", async () => {
    const settled = planOf({
      planId: "plan_old",
      title: "旧计划",
      revision: 3,
      acceptance: "accepted",
      paused: true,
      steps: [step({ stepId: "a", title: "旧步骤", status: "succeeded" })],
    })
    const fresh = planOf({
      planId: "plan_new",
      title: "新计划",
      revision: 9,
      steps: [step({ stepId: "b", title: "新步骤", status: "running" })],
    })
    const value = await harness({
      rows: [
        { createdAt: 3_000, plan: fresh },
        { createdAt: 2_000, plan: settled },
      ],
      sessions: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      // 默认选中仍在进行的计划
      expect(await waitFor(() => value.text().includes("新计划"))).toBe(true)
      expect(value.container.querySelector("[data-session-task-plan-option]")).toBeNull()

      const switcher = value.container.querySelector("[data-session-task-dock-plan-switch]") as HTMLButtonElement
      expect(switcher).not.toBeNull()
      switcher.click()

      const options = [...value.container.querySelectorAll("[data-session-task-plan-option]")] as HTMLButtonElement[]
      // 服务端顺序,最新在前
      expect(options.map((item) => item.getAttribute("data-session-task-plan-option"))).toEqual(["plan_new", "plan_old"])
      expect(options[0]!.textContent).toContain("新计划")
      expect(options[0]!.textContent).toContain("0/1 · 0%")
      expect(options[0]!.textContent).toContain("进行中")
      expect(options[1]!.textContent).toContain("旧计划")
      expect(options[1]!.textContent).toContain("已结束")

      options[1]!.click()
      // 切换后重新拉取该计划
      expect(await waitFor(() => value.detailRequests().some((entry) => entry.includes("plan_old")))).toBe(true)
      expect(await waitFor(() => options[1]!.getAttribute("aria-pressed") === "true")).toBe(true)
      expect(options[0]!.getAttribute("aria-pressed")).toBe("false")

      value.button("详情")!.click()
      expect(await waitFor(() => value.container.querySelector('[data-agent-task-step="a"]') !== null)).toBe(true)
      expect(value.container.querySelector('[data-agent-task-step="b"]')).toBeNull()

      value.button("取消任务")!.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)
      expect(value.postRequests()[0]).toBe("POST /agent-tasks/plan_old/cancel")
    } finally {
      value.dispose()
    }
  })

  test("读取失败落到错误条并提供重试入口", async () => {
    const plan = planOf({
      planId: "plan_1",
      title: "可重试的计划",
      revision: 1,
      steps: [step({ stepId: "s1", title: "构建", status: "running" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      fail: { list: 99 },
    })
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => rejections.push(reason)
    process.on("unhandledRejection", onRejection)
    try {
      const bar = () => value.container.querySelector("[data-session-task-dock-error]")
      expect(await waitFor(() => bar() !== null)).toBe(true)
      expect(bar()!.textContent).toContain("500")
      const retry = value.container.querySelector("[data-session-task-dock-retry]") as HTMLButtonElement
      expect(retry).not.toBeNull()

      value.fail.list = 0
      retry.click()
      expect(await waitFor(() => value.text().includes("可重试的计划"))).toBe(true)
      expect(await waitFor(() => bar() === null)).toBe(true)
      // 失败必须落到 error,而不是 unhandled rejection
      expect(rejections).toEqual([])
    } finally {
      process.off("unhandledRejection", onRejection)
      value.dispose()
    }
  })

  test("展开区渲染 Agent 拓扑,并跳转到会话存储认识的真实子会话", async () => {
    const navigated: string[] = []
    const navigateSpy = spyOn(routerContext, "useNavigate").mockReturnValue(
      ((path: string) => navigated.push(path)) as unknown as ReturnType<typeof routerContext.useNavigate>,
    )
    const plan = planOf({
      planId: "plan_1",
      title: "带子会话的计划",
      revision: 1,
      steps: [
        step({ stepId: "plan", title: "规划" }),
        step({ stepId: "build", title: "构建", status: "running", workerSessionID: "ses_child", workerAgent: "octo_code" }),
        step({ stepId: "audit", title: "审计", workerSessionID: "ses_unknown" }),
      ],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan }],
      sessions: [
        { id: "ses_main", title: "主会话" },
        { id: "ses_child", parentID: "ses_main", title: "子会话" },
      ],
    })
    try {
      expect(await waitFor(() => value.text().includes("带子会话的计划"))).toBe(true)
      expect(value.container.querySelector("[data-agent-topology]")).toBeNull()

      value.button("详情")!.click()
      const topology = () => value.container.querySelector("[data-agent-topology]")
      expect(await waitFor(() => topology() !== null)).toBe(true)
      expect(topology()!.textContent).toContain("Agent 拓扑")
      expect(topology()!.textContent).toContain("主会话")
      expect(topology()!.textContent).toContain("子会话")
      expect(topology()!.textContent).toContain("octo_code")
      expect(topology()!.textContent).toContain("构建")

      // 只有会话存储认识的会话才是链接;未知会话只渲染文本
      const links = [...value.container.querySelectorAll("[data-agent-topology-open]")] as HTMLButtonElement[]
      expect(links).toHaveLength(2)
      expect(topology()!.textContent).toContain("ses_unknown")
      links[1]!.click()
      expect(navigated).toEqual(["/make/ses_child"])
    } finally {
      navigateSpy.mockRestore()
      value.dispose()
    }
  })

  test("没有路由上下文时不渲染假链接", async () => {
    const plan = planOf({
      planId: "plan_1",
      title: "带子会话的计划",
      revision: 1,
      steps: [step({ stepId: "build", title: "构建", status: "running", workerSessionID: "ses_child" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan }],
      sessions: [{ id: "ses_main", title: "主会话" }, { id: "ses_child", parentID: "ses_main", title: "子会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("带子会话的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.container.querySelector("[data-agent-topology]") !== null)).toBe(true)
      expect(value.container.querySelectorAll("[data-agent-topology-open]")).toHaveLength(0)
      expect(value.text()).toContain("子会话")
    } finally {
      value.dispose()
    }
  })

  test("单 Agent 计划不重复渲染 Agent 拓扑", async () => {
    const plan = planOf({
      planId: "plan_1",
      title: "单 Agent 计划",
      revision: 1,
      steps: [
        step({ stepId: "s1", title: "需求梳理", status: "running", workerSessionID: "ses_main", workerAgent: "octo_make" }),
        step({ stepId: "s2", title: "视觉系统", workerSessionID: "ses_main", workerAgent: "octo_make" }),
      ],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan }],
      sessions: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("单 Agent 计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.container.querySelector('[data-component="agent-task-card"]') !== null)).toBe(true)
      // 主 Agent 独自执行全部步骤时,拓扑只是计划卡步骤列表的副本,不应再渲染。
      expect(value.container.querySelector("[data-agent-topology]")).toBeNull()
      expect(value.text()).toContain("需求梳理")
      expect(value.text()).toContain("视觉系统")
    } finally {
      value.dispose()
    }
  })

  test("cancelling 与 blocked 的展示", async () => {
    const plan = planOf({
      planId: "plan_1",
      title: "取消中的计划",
      revision: 4,
      phase: "cancelling",
      paused: true,
      blocked: { reason: "route-unknown", at: 1_700_000_000_000 },
      steps: [step({ stepId: "s1", title: "构建", status: "running" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan }],
      sessions: [{ id: "ses_main", title: "主会话" }],
    })
    try {
      expect(await waitFor(() => value.text().includes("取消中的计划"))).toBe(true)
      expect(value.text()).toContain("取消中")
      expect(value.text()).toContain("需要重新发起")
      expect(value.text()).toContain("会话没有记录运行路由")
      expect(value.text()).toContain("服务端尚未确认会话已停止")

      value.button("详情")!.click()
      expect(await waitFor(() => value.container.querySelector('[data-agent-task-step="s1"]') !== null)).toBe(true)
      const cancel = value.button("取消中…") as HTMLButtonElement
      expect(cancel).toBeDefined()
      // M9-19: an unconfirmed stop is only resolved when the same operation is
      // issued again, so `cancelling` must keep a clickable exit.
      expect(cancel.disabled).toBe(false)
      cancel.click()
      expect(await waitFor(() => value.postRequests().length === 1)).toBe(true)
      expect(value.postRequests()[0]).toBe("POST /agent-tasks/plan_1/cancel")
      // 未确认的停止不是终态
      expect(value.text()).not.toContain("已取消")
      expect(value.text()).not.toContain("已验收")
    } finally {
      value.dispose()
    }
  })

  test("动作返回 ok:false(停止未确认)时不得显示成成功终态", async () => {
    const running = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 1,
      steps: [step({ stepId: "s1", title: "构建", status: "running" })],
    })
    const unconfirmed = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 5,
      phase: "cancelling",
      paused: true,
      acceptance: "cancelled",
      steps: [step({ stepId: "s1", title: "构建", status: "running" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: running }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      onPost: ({ action }) =>
        action === "cancel" ? { ok: false, reason: "stop-unconfirmed", plan: unconfirmed } : { ok: true, plan: running },
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.button("取消任务") !== undefined)).toBe(true)

      value.button("取消任务")!.click()
      // 动作响应落地后,相位是 cancelling 而不是终态
      expect(await waitFor(() => value.text().includes("服务端尚未确认会话已停止"))).toBe(true)
      expect(value.text()).toContain("取消中")
      expect(value.text()).not.toContain("已取消")
      const cancel = value.button("取消中…") as HTMLButtonElement
      // M9-19: 重试入口必须可达
      expect(cancel.disabled).toBe(false)
      // 动作结束后 busy 复位
      expect(value.refreshButton().disabled).toBe(false)
    } finally {
      value.dispose()
    }
  })

  test("动作失败落到错误条,重试会重新发起同一动作", async () => {
    const running = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 1,
      steps: [step({ stepId: "s1", title: "构建", status: "running" })],
    })
    const paused = planOf({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 2,
      paused: true,
      steps: [step({ stepId: "s1", title: "构建", status: "queued" })],
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: running }],
      sessions: [{ id: "ses_main", title: "主会话" }],
      fail: { post: 1 },
      onPost: ({ action }) => (action === "pause" ? { ok: true, plan: paused } : { ok: true, plan: running }),
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      expect(await waitFor(() => value.toggle() !== null)).toBe(true)

      value.toggle()!.click()
      const bar = () => value.container.querySelector("[data-session-task-dock-error]")
      expect(await waitFor(() => bar() !== null)).toBe(true)
      expect(bar()!.textContent).toContain("500")
      // 失败不会让 busy 卡住
      expect(value.refreshButton().disabled).toBe(false)
      expect(value.text()).not.toContain("暂停中…")

      ;(value.container.querySelector("[data-session-task-dock-retry]") as HTMLButtonElement).click()
      expect(await waitFor(() => value.postRequests().length === 2)).toBe(true)
      expect(value.postRequests().every((entry) => entry === "POST /agent-tasks/plan_1/pause")).toBe(true)
      expect(await waitFor(() => value.text().includes("已暂停"))).toBe(true)
      expect(await waitFor(() => bar() === null)).toBe(true)
    } finally {
      value.dispose()
    }
  })
})
