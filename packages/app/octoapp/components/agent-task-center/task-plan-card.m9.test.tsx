import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// Bun's default JSX transform is React's; compile this one view with Solid's
// transform, exactly like the existing studio DOM tests.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "task-plan-card-m9-dom-test",
  setup(build) {
    build.onLoad({ filter: /task-plan-card\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { TaskPlanCard } = await import("./task-plan-card")

const step = (input: Partial<AgentTaskStep> & { stepId: string; title: string }): AgentTaskStep =>
  ({
    taskId: `task:${input.stepId}`,
    spec: { id: input.stepId, title: input.title, ...(input.spec ?? {}) },
    status: "queued",
    blocked: false,
    attempts: 0,
    maxAttempts: 1,
    verificationRequired: false,
    checkpoints: [],
    resumeBlocked: false,
    ...input,
  }) as AgentTaskStep

const planOf = (input: Partial<AgentTaskPlan> & { planId: string }): AgentTaskPlan => {
  const steps = input.steps ?? []
  return {
    title: "发布计划",
    milestones: [],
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

/** Mounts the card with a replaceable plan, so a plan switch can be simulated. */
const mount = (props: Partial<Parameters<typeof TaskPlanCard>[0]> = {}, input: AgentTaskPlan) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const [plan, setPlan] = createSignal(input)
  const dispose = render(
    () =>
      createComponent(TaskPlanCard, {
        get plan() {
          return plan()
        },
        ...props,
      }),
    root,
  )
  return { root, dispose, setPlan }
}

const button = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll("button")].find((item) => item.textContent?.includes(text)) as HTMLButtonElement | undefined

const disposePanel = (root: HTMLElement, stepId: string) =>
  root.querySelector(`[data-agent-task-disposition="${stepId}"]`) as HTMLElement | null

const dispositionStep = () =>
  step({
    stepId: "deploy",
    title: "部署到生产",
    status: "failed",
    resumeBlocked: true,
    state: "awaiting_disposition",
    effectOutcome: "unknown",
    lastError: "部署请求超时，回执未知",
    spec: { id: "deploy", title: "部署到生产", sideEffect: true },
  })

describe("M9-18 disposition entry", () => {
  test("an awaiting_disposition step offers the three dispositions and never 确认恢复", () => {
    const calls: Array<{ stepId: string; input: { action: string; detail?: string } }> = []
    const { root, dispose } = mount(
      { onForce: (stepId) => calls.push({ stepId, input: { action: `force:${stepId}` } }), onDispose: (stepId, input) => calls.push({ stepId, input }) },
      planOf({ planId: "plan_1", steps: [dispositionStep()] }),
    )
    try {
      // The backend always rejects force for these steps: the entry must be gone.
      expect(button(root, "确认恢复")).toBeUndefined()
      const panel = disposePanel(root, "deploy")
      expect(panel).not.toBeNull()
      // The step title, the last error and the unknown-effect risk are all visible.
      expect(panel!.textContent).toContain("部署到生产")
      expect(panel!.textContent).toContain("部署请求超时，回执未知")
      expect(panel!.textContent).toContain("结果不确定")

      const completed = button(panel!, "认定已完成")!
      const terminated = button(panel!, "终止")!
      const retry = button(panel!, "授权重试")!
      expect(completed).toBeDefined()
      expect(terminated).toBeDefined()
      expect(retry).toBeDefined()

      // `completed` needs a detail: the server requires detail or evidence.
      expect(completed.disabled).toBe(true)
      const input = panel!.querySelector("input") as HTMLInputElement
      input.value = "已在生产环境生效，截图见工单 42"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      expect(completed.disabled).toBe(false)
      completed.click()
      expect(calls).toEqual([
        { stepId: "deploy", input: { action: "completed", detail: "已在生产环境生效，截图见工单 42" } },
      ])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("retry warns about the duplicated side effect and needs a second confirmation", () => {
    const calls: Array<{ stepId: string; input: { action: string; detail?: string } }> = []
    const { root, dispose } = mount(
      { onDispose: (stepId, input) => calls.push({ stepId, input }) },
      planOf({ planId: "plan_1", steps: [dispositionStep()] }),
    )
    try {
      const panel = disposePanel(root, "deploy")!
      button(panel, "授权重试")!.click()
      // The first click only arms the decision: nothing is sent yet.
      expect(calls).toEqual([])
      expect(panel.textContent).toContain("可能发生两次")

      button(panel, "确认重试")!.click()
      expect(calls).toEqual([{ stepId: "deploy", input: { action: "retry" } }])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a disposition is never sent twice: double clicks and a lost response cannot duplicate it", () => {
    const calls: string[] = []
    const { root, dispose } = mount(
      { onDispose: (_stepId, input) => calls.push(input.action) },
      planOf({ planId: "plan_1", steps: [dispositionStep()] }),
    )
    try {
      const panel = disposePanel(root, "deploy")!
      const terminated = button(panel, "终止")!
      terminated.click()
      terminated.click()
      terminated.click()
      expect(calls).toEqual(["terminated"])

      // The response never came back (the step is still awaiting a
      // disposition): the card must not offer the same decision again.
      expect(button(panel, "终止")!.disabled).toBe(true)
      expect(button(panel, "认定已完成")!.disabled).toBe(true)
      expect(button(panel, "授权重试")!.disabled).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a disposed step that left the state closes its panel", () => {
    const { root, dispose, setPlan } = mount(
      { onDispose: () => undefined },
      planOf({ planId: "plan_1", steps: [dispositionStep()] }),
    )
    try {
      expect(disposePanel(root, "deploy")).not.toBeNull()
      setPlan(planOf({ planId: "plan_1", steps: [{ ...dispositionStep(), state: "queued", status: "queued", resumeBlocked: false }] }))
      expect(disposePanel(root, "deploy")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe("M9-19 unconfirmed stop stays retryable", () => {
  const running = () => planOf({ planId: "plan_1", steps: [step({ stepId: "s1", title: "构建", status: "running" })] })

  test("pausing re-issues the pause that produced the phase", () => {
    const calls: string[] = []
    const { root, dispose } = mount(
      { onPause: () => calls.push("pause"), onContinue: () => calls.push("continue"), onCancel: () => calls.push("cancel") },
      { ...running(), phase: "pausing", paused: true },
    )
    try {
      const toggle = root.querySelector("[data-agent-task-toggle]") as HTMLButtonElement
      expect(toggle.textContent).toContain("暂停中")
      expect(toggle.disabled).toBe(false)
      toggle.click()
      expect(calls).toEqual(["pause"])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("resuming re-issues the continue that produced the phase", () => {
    const calls: string[] = []
    const { root, dispose } = mount(
      { onPause: () => calls.push("pause"), onContinue: () => calls.push("continue"), onCancel: () => calls.push("cancel") },
      { ...running(), phase: "resuming" },
    )
    try {
      const toggle = root.querySelector("[data-agent-task-toggle]") as HTMLButtonElement
      expect(toggle.textContent).toContain("恢复中")
      expect(toggle.disabled).toBe(false)
      toggle.click()
      expect(calls).toEqual(["continue"])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("cancelling keeps a clickable cancel that re-issues the cancel", () => {
    const calls: string[] = []
    const { root, dispose } = mount(
      { onPause: () => calls.push("pause"), onContinue: () => calls.push("continue"), onCancel: () => calls.push("cancel") },
      { ...running(), phase: "cancelling", paused: true },
    )
    try {
      const cancel = button(root, "取消中")!
      expect(cancel).toBeDefined()
      expect(cancel.disabled).toBe(false)
      cancel.click()
      expect(calls).toEqual(["cancel"])
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe("M9-21 sign-off form", () => {
  const needsVerdict = (stepId: string) =>
    step({ stepId, title: `步骤 ${stepId}`, status: "succeeded", verificationRequired: true })

  test("a passing verdict needs a detail, and the form survives until the verdict lands", () => {
    const approvals: Array<{ stepId: string; input: { detail?: string; passed?: boolean; attempts?: number } }> = []
    const { root, dispose, setPlan } = mount(
      { onApprove: (stepId, input) => approvals.push({ stepId, input }) },
      planOf({ planId: "plan_1", steps: [needsVerdict("s1")] }),
    )
    try {
      button(root, "签收")!.click()
      const confirm = button(root, "确认签收")!
      // The server rejects a passing verdict without detail or evidence.
      expect(confirm.disabled).toBe(true)
      const input = root.querySelector("input") as HTMLInputElement
      input.value = "人工复核通过"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      expect(confirm.disabled).toBe(false)
      confirm.click()

      expect(approvals).toEqual([
        { stepId: "s1", input: { detail: "人工复核通过", passed: true, attempts: 0 } },
      ])
      // Nothing is cleared before the server confirms: the operator can retry
      // a lost response from the same form.
      expect(button(root, "确认签收")).toBeDefined()
      expect((root.querySelector("input") as HTMLInputElement).value).toBe("人工复核通过")

      // The verdict landed: the form closes on its own.
      setPlan(
        planOf({
          planId: "plan_1",
          steps: [{ ...needsVerdict("s1"), verification: { passed: true, detail: "人工复核通过" } }],
        }),
      )
      expect(button(root, "确认签收")).toBeUndefined()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("switching plans resets the form and a foreign step id is never submitted", () => {
    const approvals: Array<{ stepId: string; input: { detail?: string; passed?: boolean; attempts?: number } }> = []
    const { root, dispose, setPlan } = mount(
      { onApprove: (stepId, input) => approvals.push({ stepId, input }) },
      planOf({ planId: "plan_a", steps: [needsVerdict("s1")] }),
    )
    try {
      button(root, "签收")!.click()
      const input = root.querySelector("input") as HTMLInputElement
      input.value = "计划 A 的说明"
      input.dispatchEvent(new Event("input", { bubbles: true }))

      // The card is reused under a non-keyed <Show>: plan B has a different
      // step with the same position.
      setPlan(planOf({ planId: "plan_b", steps: [needsVerdict("b1")] }))
      expect(button(root, "确认签收")).toBeUndefined()
      expect(root.querySelector("input")).toBeNull()

      // Even if a stale form survived, its step id does not belong to plan B.
      button(root, "签收")!.click()
      const next = root.querySelector("input") as HTMLInputElement
      next.value = "计划 B 的说明"
      next.dispatchEvent(new Event("input", { bubbles: true }))
      button(root, "确认签收")!.click()
      expect(approvals).toEqual([
        { stepId: "b1", input: { detail: "计划 B 的说明", passed: true, attempts: 0 } },
      ])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("the form no longer asks for an approver identity the server ignores", () => {
    const { root, dispose } = mount({ onApprove: () => undefined }, planOf({ planId: "plan_1", steps: [needsVerdict("s1")] }))
    try {
      button(root, "签收")!.click()
      const inputs = [...root.querySelectorAll("input")] as HTMLInputElement[]
      expect(inputs).toHaveLength(1)
      expect(root.textContent).not.toContain("签收人")
      expect(root.textContent).not.toContain("产品用户 id")
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe("M9-08 a cancelled plan offers no continue and no cancel", () => {
  test("cancel keeps paused: true and a partial acceptance; the card must still refuse", () => {
    const cancelled = planOf({
      planId: "plan_1",
      phase: "cancelled",
      paused: true,
      acceptance: "partial",
      steps: [step({ stepId: "s1", title: "构建", status: "cancelled" })],
    })
    const { root, dispose } = mount(
      { onContinue: () => undefined, onPause: () => undefined, onCancel: () => undefined },
      cancelled,
    )
    try {
      expect(button(root, "继续执行")).toBeUndefined()
      expect(button(root, "取消任务")).toBeUndefined()
      expect(root.textContent).not.toContain("已暂停")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a cancelled acceptance without a cancelled phase is refused too", () => {
    const { root, dispose } = mount(
      { onContinue: () => undefined, onPause: () => undefined, onCancel: () => undefined },
      planOf({
        planId: "plan_1",
        acceptance: "cancelled",
        steps: [step({ stepId: "s1", title: "构建", status: "cancelled" })],
      }),
    )
    try {
      expect(button(root, "继续执行")).toBeUndefined()
      expect(button(root, "取消任务")).toBeUndefined()
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe("M9-23 backend states without a UI", () => {
  test("an in-flight action never disables the card's own refresh", () => {
    let refreshed = 0
    const { root, dispose } = mount(
      { busy: true, onRefresh: () => (refreshed += 1) },
      planOf({ planId: "plan_1", steps: [step({ stepId: "s1", title: "构建", status: "running" })] }),
    )
    try {
      const refresh = button(root, "刷新")!
      expect(refresh.disabled).toBe(false)
      refresh.click()
      expect(refreshed).toBe(1)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a waiting plan shows its reason and retryAt, and a pending auto-continue is visible", () => {
    const retryAt = Date.UTC(2026, 11, 17, 6, 30, 0)
    const { root, dispose } = mount(
      {},
      planOf({
        planId: "plan_1",
        waiting: { reason: "rate-limited", retryAt, count: 2 },
        autoContinue: "pending",
        steps: [step({ stepId: "s1", title: "构建", status: "queued" })],
      }),
    )
    try {
      expect(root.textContent).toContain("等待中")
      expect(root.textContent).toContain("rate-limited")
      expect(root.textContent).toContain(new Date(retryAt).toLocaleTimeString())
      expect(root.textContent).toContain("待自动继续")
    } finally {
      dispose()
      root.remove()
    }
  })
})
