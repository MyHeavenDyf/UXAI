import { describe, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// 运行方式（必须带 --conditions=browser，否则 .tsx 依赖链解析到 solid 的 server 产物）:
//   cd packages/app && /Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
//     test --conditions=browser --preload ./happydom.ts \
//     ./octoapp/components/agent-task-center/task-center-a11y-i18n.m10.test.tsx --timeout 300000
//
// M10-D-1（i18n）/ M10-D-2（可访问性）/ M10-D-4（窄屏）的复现与验收。
// 只替换 HTTP 传输与三个 context 导出；被测组件、`createAgentTaskClient`、
// `watchAgentTask` 与动作函数全部走真实实现。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "task-center-a11y-i18n-m10-dom-test",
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
const { SubmitReceiptStatus } = await import("@/components/submit-receipt-status")
const { dict: en } = await import("@/i18n/en")
const { dict: zh } = await import("@/i18n/zh")
const { SubmitReceipts } = await import("@/context/submit-receipt")
const sdkContext = await import("@/context/sdk")
const syncContext = await import("@/context/sync")
const serverContext = await import("@/context/server")

const CJK = /[\u4e00-\u9fff]/

/** The translator the app's LanguageProvider hands to a component under the English locale. */
const english = (key: string) => {
  const value = (en as Record<string, string>)[key]
  if (typeof value !== "string" || value === "") throw new Error(`en.ts has no key: ${key}`)
  return value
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

/** ASCII-only plan data: any Chinese in the DOM can only come from the component itself. */
const plan = (input: Partial<AgentTaskPlan> = {}): AgentTaskPlan => {
  const steps = input.steps ?? [
    step({ stepId: "build", title: "build", status: "succeeded", attempts: 2 }),
    step({ stepId: "deploy", title: "deploy", status: "running" }),
  ]
  return {
    planId: "plan_1",
    title: "release plan",
    sessionID: "ses_main",
    revision: 1,
    acceptance: "pending",
    milestones: [{ name: "built", at: 1 }],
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

const mountCard = (props: Record<string, unknown> = {}, input: AgentTaskPlan = plan()) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(TaskPlanCard, { plan: input, ...props } as never), root)
  return { root, dispose, cleanup: () => (dispose(), root.remove()) }
}

/** A step awaiting an operator disposition, plus one that still needs a sign-off. */
const dispositionPlan = () =>
  plan({
    steps: [
      step({
        stepId: "deploy",
        title: "deploy",
        status: "failed",
        attempts: 1,
        state: "awaiting_disposition",
        lastError: "timeout",
      } as Partial<AgentTaskStep> & { stepId: string; title: string }),
      step({ stepId: "audit", title: "audit", status: "succeeded", verificationRequired: true }),
    ],
  })

async function waitFor(check: () => boolean, timeout = 4000) {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await Bun.sleep(10)
  return check()
}

/** Minimal dock harness: one plan, real client, stubbed transport and contexts. */
async function dock(options: { t?: (key: string) => string; plans?: AgentTaskPlan[] } = {}) {
  const url = `http://agent-task-${crypto.randomUUID()}.test`
  const rows = (options.plans ?? [plan({ planId: "plan_1", title: "release plan" })]).map((item, index) => ({
    createdAt: 1_000 - index,
    plan: item,
  }))
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    if (target.pathname === "/agent-tasks") return Response.json({ items: rows.map((row) => row.plan) })
    if (target.pathname.endsWith("/events"))
      return new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), {
        headers: { "content-type": "text/event-stream" },
      })
    const detail = target.pathname.match(/^\/agent-tasks\/([^/]+)$/)
    if (detail) {
      const row = rows.find((item) => item.plan.planId === decodeURIComponent(detail[1]!))
      return row ? Response.json(row.plan) : new Response("not found", { status: 404 })
    }
    throw new Error(`Unexpected request: ${request.method} ${request.url}`)
  }
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(transport as unknown as typeof fetch)
  const spies = [
    spyOn(sdkContext, "useSDK").mockReturnValue({ directory: "/test" } as unknown as ReturnType<typeof sdkContext.useSDK>),
    spyOn(syncContext, "useSync").mockReturnValue({
      session: { get: (id: string) => (id === "ses_main" ? { id, title: "main session" } : undefined) },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(serverContext, "useServer").mockReturnValue({
      current: { type: "http", http: { url } },
    } as unknown as ReturnType<typeof serverContext.useServer>),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () => createComponent(SessionTaskPlanDock, { sessionID: "ses_main", sessionIDs: ["ses_main"], ...(options.t ? { t: options.t } : {}) } as never),
    container,
  )
  await Bun.sleep(50)
  return {
    container,
    text: () => container.textContent ?? "",
    toggle: () => container.querySelector("[data-session-task-dock-toggle]") as HTMLButtonElement | null,
    cleanup: () => {
      unmount()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
      fetchSpy.mockRestore()
    },
  }
}

describe("M10-D-1 i18n", () => {
  test("英文 locale 下任务卡片不渲染中文硬编码", () => {
    const { root, cleanup } = mountCard({ t: english }, dispositionPlan())
    expect(root.textContent ?? "").not.toMatch(CJK)
    cleanup()
  })

  test("英文 locale 下 dock（折叠态 + 展开态）不渲染中文硬编码", async () => {
    const value = await dock({ t: english })
    expect(await waitFor(() => value.text().includes("release plan"))).toBe(true)
    expect(value.text()).not.toMatch(CJK)
    value.toggle()!.click()
    await Bun.sleep(20)
    expect(value.text()).not.toMatch(CJK)
    value.cleanup()
  })

  test("英文 locale 下收据条不渲染中文硬编码", async () => {
    // The production path: the reconciler owns the reason, so it must be a
    // translatable key rather than a Chinese string baked into the store.
    SubmitReceipts.reset()
    SubmitReceipts.start("ses_1", "msg_1")
    const { createReceiptReconciler, RECEIPT_POLICY } = await import("@/context/submit-receipt")
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_1",
      fetch: async () => ({ status: "unknown" as const }),
      policy: { maxAttempts: 1, firstDelayMs: 0, maxDelayMs: 0 } as unknown as Partial<typeof RECEIPT_POLICY>,
      timers: { set: (fn) => (queueMicrotask(fn), 1), clear: () => undefined },
    })
    reconciler.start()
    await waitFor(() => SubmitReceipts.get("ses_1", "msg_1")?.status === "needs-operator")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SubmitReceiptStatus, { sessionID: "ses_1", t: english } as never), root)
    expect(root.textContent ?? "").not.toMatch(CJK)
    dispose()
    root.remove()
    SubmitReceipts.reset()
  })

  test("任务中心文案 key 在 en.ts 与 zh.ts 中都存在，且英文值不含中文", async () => {
    const { taskTextFallback } = await import("./text")
    const keys = Object.keys(taskTextFallback)
    expect(keys.length).toBeGreaterThan(50)
    for (const key of keys) {
      const englishValue = (en as Record<string, string>)[key]
      const chineseValue = (zh as Record<string, string>)[key]
      expect(typeof englishValue, `en.ts 缺少 ${key}`).toBe("string")
      expect(typeof chineseValue, `zh.ts 缺少 ${key}`).toBe("string")
      expect(englishValue, `en.ts 的 ${key} 仍是中文`).not.toMatch(CJK)
      expect(chineseValue).toBe(taskTextFallback[key as keyof typeof taskTextFallback])
    }
  })
})

describe("M10-D-2 可访问性", () => {
  test("处置输入与签收输入都有可编程确定的 label", () => {
    const { root, cleanup } = mountCard({ onDispose: () => undefined, onApprove: () => undefined }, dispositionPlan())
    const disposeInput = root.querySelector("[data-agent-task-disposition-detail]") as HTMLInputElement
    expect(disposeInput).not.toBeNull()
    expect(disposeInput.getAttribute("aria-label")).toBeTruthy()
    expect(disposeInput.id).not.toBe("")
    const labelled = [...root.querySelectorAll("label")].some((item) => item.getAttribute("for") === disposeInput.id)
    expect(labelled).toBe(true)

    const signOff = [...root.querySelectorAll("button")].find((item) => item.textContent?.trim() === "签收")
    expect(signOff).toBeDefined()
    signOff!.click()
    const approveInput = root.querySelector("[data-agent-task-approve-detail]") as HTMLInputElement | null
    expect(approveInput).not.toBeNull()
    expect(approveInput!.getAttribute("aria-label")).toBeTruthy()
    cleanup()
  })

  test("状态变化有 aria-live 区域", () => {
    const { root, cleanup } = mountCard({ onDispose: () => undefined }, dispositionPlan())
    const live = [...root.querySelectorAll("[aria-live]")]
    expect(live.length).toBeGreaterThan(0)
    expect(live.some((item) => item.getAttribute("aria-live") === "polite")).toBe(true)
    cleanup()
  })

  test("步骤色点只是装饰：状态另有文字", () => {
    const { root, cleanup } = mountCard({ t: english }, dispositionPlan())
    const dots = [...root.querySelectorAll("[data-agent-task-step] > div > span:first-child")]
    expect(dots.length).toBeGreaterThan(0)
    for (const dot of dots) expect(dot.getAttribute("aria-hidden")).toBe("true")
    const step = root.querySelector('[data-agent-task-step="deploy"]') as HTMLElement
    expect(step.textContent ?? "").toContain(english("task.status.failed"))
    cleanup()
  })

  test("展开/折叠按钮带 aria-expanded 与 aria-controls，且受控区域存在", async () => {
    const value = await dock({ t: english })
    expect(await waitFor(() => value.toggle() !== null)).toBe(true)
    const toggle = value.toggle()!
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    const controls = toggle.getAttribute("aria-controls")
    expect(controls).toBeTruthy()
    toggle.click()
    await Bun.sleep(20)
    expect(value.toggle()!.getAttribute("aria-expanded")).toBe("true")
    expect(value.container.querySelector(`#${controls}`)).not.toBeNull()
    value.cleanup()
  })

  test("签收表单打开后焦点进入输入框，关闭后焦点回到签收按钮", async () => {
    const { root, cleanup } = mountCard({ onApprove: () => undefined, t: english }, dispositionPlan())
    const signOff = [...root.querySelectorAll("button")].find((item) => item.textContent?.trim() === english("task.step.signOff")) as HTMLButtonElement
    signOff.click()
    await Bun.sleep(10)
    const input = root.querySelector("[data-agent-task-approve-detail]") as HTMLInputElement
    expect(document.activeElement).toBe(input)
    const cancel = [...root.querySelectorAll("button")].find((item) => item.textContent?.trim() === english("task.action.cancel")) as HTMLButtonElement
    cancel.click()
    await Bun.sleep(10)
    expect(document.activeElement).toBe(signOff)
    cleanup()
  })

  test("授权重试确认打开后焦点进入确认按钮，取消后焦点回到授权重试按钮", async () => {
    const { root, cleanup } = mountCard({ onDispose: () => undefined, t: english }, dispositionPlan())
    const panel = root.querySelector("[data-agent-task-disposition]") as HTMLElement
    const retry = panel.querySelector('[data-agent-task-disposition-action="retry"]') as HTMLButtonElement
    retry.click()
    await Bun.sleep(10)
    const confirm = panel.querySelector("[data-agent-task-disposition-retry-confirm]") as HTMLButtonElement
    expect(document.activeElement).toBe(confirm)
    const cancel = [...panel.querySelectorAll("button")].find((item) => item.textContent?.trim() === english("task.action.cancel")) as HTMLButtonElement
    cancel.click()
    await Bun.sleep(10)
    expect(document.activeElement).toBe(retry)
    cleanup()
  })
})

describe("M10-D-4 窄屏", () => {
  test("任务卡片与收据条都带 <400px 的窄屏样式", () => {
    const { root, cleanup } = mountCard({ onDispose: () => undefined }, dispositionPlan())
    const cardStyle = [...root.querySelectorAll("style")].map((item) => item.textContent ?? "").join("\n")
    expect(cardStyle).toContain("max-width: 400px")
    expect(cardStyle).toContain("data-agent-task-disposition-detail")
    cleanup()

    SubmitReceipts.reset()
    SubmitReceipts.start("ses_2", "msg_2")
    const receipt = document.createElement("div")
    document.body.appendChild(receipt)
    const dispose = render(() => createComponent(SubmitReceiptStatus, { sessionID: "ses_2" } as never), receipt)
    const receiptStyle = [...receipt.querySelectorAll("style")].map((item) => item.textContent ?? "").join("\n")
    expect(receiptStyle).toContain("max-width: 400px")
    dispose()
    receipt.remove()
    SubmitReceipts.reset()
  })
})
