import { describe, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// 运行方式（必须带 --conditions=browser，否则 .tsx 依赖链解析到 solid 的 server 产物）:
//   cd packages/app && /Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
//     test --conditions=browser --preload ./happydom.ts \
//     ./octoapp/components/agent-task-center/task-center-loading-reason.m10.test.tsx --timeout 300000
//
// M10-D-3（骨架屏与操作 loading）/ M10-D-7（失败原因可见）/ M10-D-9（步骤列表虚拟化）。
// 只替换 HTTP 传输与三个 context 导出；被测组件与动作函数全部走真实实现。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "task-center-loading-reason-m10-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { TaskPlanCard } = await import("./task-plan-card")
const { SessionTaskPlanDock } = await import("./session-task-plan")
const { dict: en } = await import("@/i18n/en")
const sdkContext = await import("@/context/sdk")
const syncContext = await import("@/context/sync")
const serverContext = await import("@/context/server")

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

const makePlan = (input: Partial<AgentTaskPlan> & { planId: string; title: string }): AgentTaskPlan => {
  const steps = input.steps ?? [step({ stepId: "s1", title: "构建", status: "running" })]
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

type Gate = { promise: Promise<void>; release: () => void }
const gate = (): Gate => {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release: () => release() }
}

async function harness(options: {
  rows: Array<{ createdAt: number; plan: AgentTaskPlan }>
  hold?: { list?: number; detail?: number; post?: number }
  onPost?: (input: { action: string; planId: string }) => unknown
}) {
  const url = `http://agent-task-${crypto.randomUUID()}.test`
  const rows = [...options.rows]
  const held = {
    list: Array.from({ length: options.hold?.list ?? 0 }, gate),
    detail: Array.from({ length: options.hold?.detail ?? 0 }, gate),
    post: Array.from({ length: options.hold?.post ?? 0 }, gate),
  }
  const taken = { list: 0, detail: 0, post: 0 }
  const requests: string[] = []

  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    const path = target.pathname
    requests.push(`${request.method} ${path}${target.search}`)
    if (path === "/agent-tasks") {
      const response = Response.json({ items: [...rows].sort((a, b) => b.createdAt - a.createdAt).map((row) => row.plan) })
      const waiting = held.list[taken.list++]
      return waiting ? waiting.promise.then(() => response) : response
    }
    const events = path.match(/^\/agent-tasks\/([^/]+)\/events$/)
    if (events) {
      return new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), {
        headers: { "content-type": "text/event-stream" },
      })
    }
    if (request.method === "POST") {
      const direct = path.match(/^\/agent-tasks\/([^/]+)\/(pause|cancel|continue)$/)
      const onStep = path.match(/^\/agent-tasks\/([^/]+)\/steps\/([^/]+)\/(force|approve|dispose)$/)
      if (!direct && !onStep) throw new Error(`Unexpected request: ${request.method} ${request.url}`)
      const planId = decodeURIComponent((direct ?? onStep)![1]!)
      const row = rows.find((item) => item.plan.planId === planId)
      const payload = options.onPost?.({ action: (direct ?? onStep)![direct ? 2 : 3]!, planId }) ?? { ok: true, plan: row?.plan }
      const waiting = held.post[taken.post++]
      const response = Response.json(payload)
      return waiting ? waiting.promise.then(() => response) : response
    }
    const detail = path.match(/^\/agent-tasks\/([^/]+)$/)
    if (detail) {
      const row = rows.find((item) => item.plan.planId === decodeURIComponent(detail[1]!))
      const response = row ? Response.json(row.plan) : new Response("not found", { status: 404 })
      const waiting = held.detail[taken.detail++]
      return waiting ? waiting.promise.then(() => response) : response
    }
    throw new Error(`Unexpected request: ${request.method} ${request.url}`)
  }

  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(transport as unknown as typeof fetch)
  const spies = [
    spyOn(sdkContext, "useSDK").mockReturnValue({ directory: "/test" } as unknown as ReturnType<typeof sdkContext.useSDK>),
    spyOn(syncContext, "useSync").mockReturnValue({
      session: { get: (id: string) => (id === "ses_main" ? { id, title: "主会话" } : undefined) },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(serverContext, "useServer").mockReturnValue({
      current: { type: "http", http: { url } },
    } as unknown as ReturnType<typeof serverContext.useServer>),
  ]

  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(() => createComponent(SessionTaskPlanDock, { sessionID: "ses_main", sessionIDs: ["ses_main"] } as never), container)
  await Bun.sleep(30)

  return {
    container,
    requests,
    held,
    text: () => container.textContent ?? "",
    query: (selector: string) => container.querySelector(selector),
    button: (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label)),
    dispose: () => {
      unmount()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
      fetchSpy.mockRestore()
    },
  }
}

const mountCard = (props: Record<string, unknown> = {}, input?: AgentTaskPlan) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(TaskPlanCard, { plan: input ?? makePlan({ planId: "plan_1", title: "release plan" }), ...props } as never), root)
  return { root, cleanup: () => (dispose(), root.remove()) }
}

const dispositionPlan = () =>
  makePlan({
    planId: "plan_1",
    title: "release plan",
    steps: [
      step({ stepId: "deploy", title: "deploy", status: "failed", state: "awaiting_disposition", lastError: "timeout" }),
      step({ stepId: "audit", title: "audit", status: "succeeded", verificationRequired: true }),
    ],
  })

describe("M10-D-3 骨架屏与操作 loading", () => {
  test("首次加载：列表在途时 dock 渲染骨架，plan 到达后骨架消失", async () => {
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: makePlan({ planId: "plan_1", title: "运行中的计划" }) }],
      hold: { list: 1 },
    })
    try {
      expect(await waitFor(() => value.query("[data-session-task-dock-skeleton]") !== null)).toBe(true)
      expect(value.query("[data-session-task-dock]")).not.toBeNull()
      expect(value.text()).toContain("正在加载")
      expect(value.query("[data-session-task-dock-skeleton]")!.getAttribute("aria-busy")).toBe("true")
      value.held.list[0]!.release()
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      expect(value.query("[data-session-task-dock-skeleton]")).toBeNull()
    } finally {
      value.dispose()
    }
  })

  test("没有计划时会话不留下骨架（加载结束后 dock 不渲染）", async () => {
    const value = await harness({ rows: [] })
    try {
      await Bun.sleep(80)
      expect(value.query("[data-session-task-dock-skeleton]")).toBeNull()
      expect(value.query("[data-session-task-dock]")).toBeNull()
    } finally {
      value.dispose()
    }
  })

  test("切换计划：详情在途时显示切换中指示，落地后消失", async () => {
    const fresh = makePlan({ planId: "plan_new", title: "新计划", revision: 9, steps: [step({ stepId: "b", title: "新步骤", status: "running" })] })
    const settled = makePlan({ planId: "plan_old", title: "旧计划", revision: 2, steps: [step({ stepId: "a", title: "旧步骤", status: "succeeded" })] })
    const value = await harness({
      rows: [
        { createdAt: 3_000, plan: fresh },
        { createdAt: 2_000, plan: settled },
      ],
      hold: { detail: 4 },
    })
    try {
      expect(await waitFor(() => value.text().includes("新计划"))).toBe(true)
      const switcher = value.query("[data-session-task-dock-plan-switch]") as HTMLButtonElement
      expect(switcher).not.toBeNull()
      switcher.click()
      const option = value.query('[data-session-task-plan-option="plan_old"]') as HTMLButtonElement
      expect(option).not.toBeNull()
      option.click()
      expect(await waitFor(() => value.query("[data-session-task-dock-switching]") !== null)).toBe(true)
      value.held.detail.forEach((item) => item.release())
      expect(await waitFor(() => value.query("[data-session-task-dock-switching]") === null)).toBe(true)
    } finally {
      value.dispose()
    }
  })

  test("处置在途：处置面板 aria-busy 且显示处置中文案", () => {
    const [pending, setPending] = createSignal<string | undefined>(undefined)
    const root = document.createElement("div")
    document.body.appendChild(root)
    // The props object is handed over as-is: a getter keeps `pending` live,
    // where a spread would freeze it at mount time.
    const dispose = render(
      () =>
        createComponent(TaskPlanCard, {
          plan: dispositionPlan(),
          onDispose: () => undefined,
          get pending() {
            return pending()
          },
        } as never),
      root,
    )
    const cleanup = () => (dispose(), root.remove())
    const panel = root.querySelector("[data-agent-task-disposition]") as HTMLElement
    expect(panel.getAttribute("aria-busy")).toBe("false")
    setPending("task.pending.dispose")
    expect(panel.getAttribute("aria-busy")).toBe("true")
    expect(panel.textContent ?? "").toContain("处置中")
    cleanup()
  })

  test("签收在途：签收表单 aria-busy 且提交按钮禁用", () => {
    const [pending, setPending] = createSignal<string | undefined>(undefined)
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(TaskPlanCard, {
          plan: dispositionPlan(),
          onApprove: () => undefined,
          get pending() {
            return pending()
          },
        } as never),
      root,
    )
    const cleanup = () => (dispose(), root.remove())
    const signOff = [...root.querySelectorAll("button")].find((item) => item.textContent?.trim() === "签收") as HTMLButtonElement
    signOff.click()
    const form = root.querySelector("[data-agent-task-approve-form]") as HTMLElement
    expect(form).not.toBeNull()
    expect(form.getAttribute("aria-busy")).toBe("false")
    setPending("task.pending.approve")
    expect(form.getAttribute("aria-busy")).toBe("true")
    expect(form.textContent ?? "").toContain("提交中")
    const confirm = [...form.querySelectorAll("button")].find((item) => item.textContent?.includes("确认签收")) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    cleanup()
  })
})

describe("M10-D-7 失败原因可见", () => {
  test("折叠态 dock 可见 waiting（原因 + 重试时间）", async () => {
    const retryAt = new Date("2026-12-18T10:30:00Z").getTime()
    const value = await harness({
      rows: [
        {
          createdAt: 1_000,
          plan: makePlan({ planId: "plan_1", title: "等待中的计划", waiting: { reason: "rate limit", retryAt } }),
        },
      ],
    })
    try {
      expect(await waitFor(() => value.text().includes("等待中的计划"))).toBe(true)
      const chip = value.query("[data-session-task-dock-waiting]")
      expect(chip).not.toBeNull()
      expect(chip!.textContent ?? "").toContain("rate limit")
      expect(chip!.getAttribute("title") ?? "").toContain("rate limit")
      expect(chip!.getAttribute("title") ?? "").toContain(new Date(retryAt).toLocaleString())
    } finally {
      value.dispose()
    }
  })

  test("折叠态 dock 可见 autoContinue: pending", async () => {
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: makePlan({ planId: "plan_1", title: "待自动继续的计划", autoContinue: "pending" }) }],
    })
    try {
      expect(await waitFor(() => value.text().includes("待自动继续的计划"))).toBe(true)
      expect(value.query("[data-session-task-dock-autocontinue]")).not.toBeNull()
      expect(value.text()).toContain("待自动继续")
    } finally {
      value.dispose()
    }
  })

  test("折叠态 dock 可见 needs-operator 聚合计数", async () => {
    const value = await harness({
      rows: [
        {
          createdAt: 1_000,
          plan: makePlan({
            planId: "plan_1",
            title: "需要人工的计划",
            steps: [
              step({ stepId: "deploy", title: "deploy", status: "failed", state: "awaiting_disposition" }),
              step({ stepId: "audit", title: "audit", status: "succeeded", verificationRequired: true }),
              step({ stepId: "build", title: "build", status: "running" }),
            ],
          }),
        },
      ],
    })
    try {
      expect(await waitFor(() => value.text().includes("需要人工的计划"))).toBe(true)
      const chip = value.query("[data-session-task-dock-needs-operator]")
      expect(chip).not.toBeNull()
      expect(chip!.textContent ?? "").toContain("2")
    } finally {
      value.dispose()
    }
  })

  test("动作被服务端拒绝（ok:false）时显示原因，且计划照常更新", async () => {
    const running = makePlan({ planId: "plan_1", title: "运行中的计划", revision: 1 })
    const resuming = makePlan({ planId: "plan_1", title: "运行中的计划", revision: 2, phase: "resuming" })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: running }],
      onPost: () => ({ ok: false, reason: "stop-unconfirmed", plan: resuming }),
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      const toggle = () => value.query("[data-agent-task-toggle]") as HTMLButtonElement
      expect(await waitFor(() => toggle() !== null)).toBe(true)
      toggle().click()
      expect(await waitFor(() => value.query("[data-session-task-dock-notice]") !== null)).toBe(true)
      expect(value.query("[data-session-task-dock-notice]")!.textContent ?? "").toContain("服务端尚未确认会话已停止")
      // 拒绝不是错误：计划快照仍然落地，操作员看得到服务端状态。
      expect(value.text()).toContain("恢复中")
      expect(value.query("[data-session-task-dock-error]")).toBeNull()
    } finally {
      value.dispose()
    }
  })

  test("route-unknown 的拒绝原因可见", async () => {
    const running = makePlan({ planId: "plan_1", title: "运行中的计划", revision: 1 })
    const blocked = makePlan({
      planId: "plan_1",
      title: "运行中的计划",
      revision: 2,
      blocked: { reason: "route-unknown", at: 1 },
    })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: running }],
      onPost: () => ({ ok: false, reason: "route-unknown", plan: blocked }),
    })
    try {
      expect(await waitFor(() => value.text().includes("运行中的计划"))).toBe(true)
      value.button("详情")!.click()
      const toggle = () => value.query("[data-agent-task-toggle]") as HTMLButtonElement
      expect(await waitFor(() => toggle() !== null)).toBe(true)
      toggle().click()
      expect(await waitFor(() => value.query("[data-session-task-dock-notice]") !== null)).toBe(true)
      expect(value.query("[data-session-task-dock-notice]")!.textContent ?? "").toContain("会话没有记录运行路由")
    } finally {
      value.dispose()
    }
  })

  test("英文 locale 下新增文案不含中文", async () => {
    const running = makePlan({ planId: "plan_1", title: "release plan", revision: 1, waiting: { reason: "rate limit", retryAt: 1 } })
    const container = document.createElement("div")
    document.body.append(container)
    const url = `http://agent-task-${crypto.randomUUID()}.test`
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
      const target = new URL(new Request(input).url)
      if (target.pathname === "/agent-tasks") return Response.json({ items: [running] })
      if (target.pathname.endsWith("/events"))
        return new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), { headers: { "content-type": "text/event-stream" } })
      return Response.json(running)
    }) as unknown as typeof fetch)
    const spies = [
      spyOn(sdkContext, "useSDK").mockReturnValue({ directory: "/test" } as unknown as ReturnType<typeof sdkContext.useSDK>),
      spyOn(syncContext, "useSync").mockReturnValue({ session: { get: () => undefined } } as unknown as ReturnType<typeof syncContext.useSync>),
      spyOn(serverContext, "useServer").mockReturnValue({ current: { type: "http", http: { url } } } as unknown as ReturnType<typeof serverContext.useServer>),
    ]
    const english = (key: string) => {
      const value = (en as Record<string, string>)[key]
      if (typeof value !== "string" || value === "") throw new Error(`en.ts has no key: ${key}`)
      return value
    }
    const unmount = render(
      () => createComponent(SessionTaskPlanDock, { sessionID: "ses_main", sessionIDs: ["ses_main"], t: english } as never),
      container,
    )
    try {
      expect(await waitFor(() => (container.textContent ?? "").includes("release plan"))).toBe(true)
      expect(container.textContent ?? "").not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      unmount()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
      fetchSpy.mockRestore()
    }
  })
})

describe("M10-D-9 步骤列表虚拟化", () => {
  const manySteps = (count: number) =>
    Array.from({ length: count }, (_, index) => step({ stepId: `s${index}`, title: `step ${index}` }))

  test("步骤很多时只渲染窗口内的行", () => {
    const { root, cleanup } = mountCard({}, makePlan({ planId: "plan_1", title: "big plan", steps: manySteps(200) }))
    const rows = [...root.querySelectorAll("[data-agent-task-step]")]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(60)
    expect(rows[0]!.getAttribute("data-agent-task-step")).toBe("s0")
    cleanup()
  })

  test("滚动后窗口移动，且不渲染全部步骤", async () => {
    const { root, cleanup } = mountCard({}, makePlan({ planId: "plan_1", title: "big plan", steps: manySteps(200) }))
    const scroller = root.querySelector("[data-agent-task-steps]") as HTMLElement
    scroller.scrollTop = 4_000
    scroller.dispatchEvent(new Event("scroll"))
    await Bun.sleep(20)
    const rows = [...root.querySelectorAll("[data-agent-task-step]")]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(60)
    expect(rows[0]!.getAttribute("data-agent-task-step")).not.toBe("s0")
    cleanup()
  })

  test("步骤不多时不做虚拟化（全部渲染）", () => {
    const { root, cleanup } = mountCard({}, makePlan({ planId: "plan_1", title: "small plan", steps: manySteps(10) }))
    expect(root.querySelectorAll("[data-agent-task-step]")).toHaveLength(10)
    expect(root.querySelector("[data-agent-task-steps-pad-top]")).toBeNull()
    cleanup()
  })
})
