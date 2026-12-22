import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan } from "../../context/agent-task"

// Bun's default JSX transform is React's; compile this one view with Solid's
// transform, exactly like the existing studio DOM tests.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-task-card-dom-test",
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
const { WORKBENCH_INSPECT_STEP_EVENT } = await import("./workbench-link")

const plan = (): AgentTaskPlan => ({
  planId: "plan_1",
  title: "发布计划",
  counts: { queued: 1, running: 0, succeeded: 1, failed: 0, cancelled: 0 },
  acceptance: "pending",
  milestones: [{ name: "构建完成", at: 1 }],
  steps: [
    {
      stepId: "build",
      taskId: "task:build",
      spec: { id: "build", title: "构建", verify: true },
      status: "succeeded",
      blocked: false,
      attempts: 1,
      maxAttempts: 1,
      verificationRequired: true,
      checkpoints: [],
      resumeBlocked: false,
    },
    {
      stepId: "deploy",
      taskId: "task:deploy",
      spec: { id: "deploy", title: "部署", sideEffect: true },
      status: "queued",
      blocked: false,
      attempts: 0,
      maxAttempts: 1,
      verificationRequired: true,
      checkpoints: [],
      resumeBlocked: true,
    },
  ],
})

const mount = (props: Partial<Parameters<typeof TaskPlanCard>[0]> = {}, input: AgentTaskPlan = plan()) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(TaskPlanCard, { plan: input, ...props }), root)
  return { root, dispose }
}

const button = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll("button")].find((item) => item.textContent?.includes(text))

describe("TaskPlanCard", () => {
  test("requests the linked workbench DAG for a step", () => {
    const details: unknown[] = []
    const listener = (event: Event) => details.push((event as CustomEvent).detail)
    window.addEventListener(WORKBENCH_INSPECT_STEP_EVENT, listener)
    const { root, dispose } = mount({})
    try {
      const button = root.querySelector('[data-agent-task-step-dag="build"]') as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(details).toEqual([{ stepId: "build", planId: "plan_1" }])
    } finally {
      dispose()
      root.remove()
      window.removeEventListener(WORKBENCH_INSPECT_STEP_EVENT, listener)
    }
  })

  test("renders progress, steps, milestones and operator actions", () => {
    const calls: string[] = []
    const verified: AgentTaskPlan = {
      ...plan(),
      steps: [{ ...plan().steps[0]!, verification: { passed: true, detail: "构建通过" } }, plan().steps[1]!],
    }
    const { root, dispose } = mount(
      {
        onContinue: () => calls.push("continue"),
        onCancel: () => calls.push("cancel"),
        onForce: (stepId) => calls.push(`force:${stepId}`),
      },
      verified,
    )
    try {
      expect(root.textContent).toContain("发布计划")
      expect(root.textContent).toContain("1/2")
      expect(root.textContent).toContain("50%")
      expect(root.textContent).toContain("等待确认")
      expect(root.textContent).toContain("部署")
      expect(root.textContent).toContain("里程碑：构建完成")

      // A gated side-effect step becomes the single primary action; pause and
      // cancel sit next to it instead of behind a "…" menu.
      expect(button(root, "继续执行")).toBeUndefined()
      expect(button(root, "…")).toBeUndefined()
      button(root, "确认恢复")!.click()
      button(root, "取消任务")!.click()
      expect(calls).toEqual(["force:deploy", "cancel"])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("one control pauses while steps run and continues once the plan is paused", () => {
    const calls: string[] = []
    const actions = { onContinue: () => calls.push("continue"), onPause: () => calls.push("pause") }
    const running: AgentTaskPlan = {
      ...plan(),
      counts: { queued: 0, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
      steps: [plan().steps[0]!, { ...plan().steps[1]!, resumeBlocked: false, status: "running" }],
    }

    const live = mount(actions, running)
    try {
      expect(button(live.root, "继续执行")).toBeUndefined()
      button(live.root, "暂停")!.click()
      expect(calls).toEqual(["pause"])
    } finally {
      live.dispose()
      live.root.remove()
    }

    const held = mount(actions, { ...running, paused: true })
    try {
      expect(button(held.root, "暂停")).toBeUndefined()
      button(held.root, "继续执行")!.click()
      expect(calls).toEqual(["pause", "continue"])
    } finally {
      held.dispose()
      held.root.remove()
    }
  })

  test("lists every step in one bounded scroll area, with no expand/collapse toggle", () => {
    const queued = (stepId: string, dependsOn: string[], blocked = false): AgentTaskPlan["steps"][number] => ({
      stepId,
      taskId: `task:${stepId}`,
      spec: { id: stepId, title: stepId, dependsOn },
      status: "queued",
      blocked,
      attempts: 0,
      maxAttempts: 1,
      verificationRequired: false,
      checkpoints: [],
      resumeBlocked: false,
    })
    const settled: AgentTaskPlan = {
      ...plan(),
      counts: { queued: 2, running: 1, succeeded: 1, failed: 1, cancelled: 0 },
      steps: [
        {
          ...plan().steps[0]!,
          verification: { passed: true, detail: "ok", evidenceId: "evd_36305c9f2a" },
          // A finished step's executor is gone by design: its diagnostics stay hidden.
          leaseExpiresAt: 1,
          executorAlive: false,
          workerAgent: "octo_make",
        } as AgentTaskPlan["steps"][number],
        { ...plan().steps[1]!, resumeBlocked: false, status: "running" },
        {
          ...queued("migrate", []),
          status: "failed",
          lastError: "迁移脚本退出码 1",
        },
        queued("announce", ["deploy"]),
        queued("cleanup", ["migrate"], true),
      ],
    }
    const { root, dispose } = mount({}, settled)
    try {
      const step = (id: string) => root.querySelector(`[data-agent-task-step="${id}"]`)
      expect(step("build")).not.toBeNull()
      expect(step("deploy")).not.toBeNull()
      expect(step("migrate")).not.toBeNull()
      expect(step("announce")).not.toBeNull()
      expect(step("cleanup")).not.toBeNull()
      expect(root.textContent).toContain("依赖未满足")
      expect(root.textContent).toContain("验证通过 · ok")
      // The list itself scrolls instead of hiding steps behind a toggle.
      expect(button(root, "展开全部步骤")).toBeUndefined()
      expect(button(root, "收起其余步骤")).toBeUndefined()
      const list = root.querySelector("[data-agent-task-steps]") as HTMLElement
      expect(list.style.maxHeight).toBe("260px")
      expect(list.style.overflowY).toBe("auto")
      // Internal handles and settled-step diagnostics never reach the visible row.
      expect(root.textContent).not.toContain("evd_36305c")
      expect(root.textContent).not.toContain("证据")
      expect(root.textContent).not.toContain("租约已过期")
      expect(root.textContent).not.toContain("执行器已退出")
      expect(root.textContent).not.toContain("预期 Agent")
      expect(root.textContent).not.toContain("octo_make")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("cancel keeps its slot and the control answers the click before the server does", () => {
    const running: AgentTaskPlan = {
      ...plan(),
      counts: { queued: 0, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
      steps: [plan().steps[0]!, { ...plan().steps[1]!, resumeBlocked: false, status: "running" }],
    }
    const actions = { onContinue: () => undefined, onPause: () => undefined, onCancel: () => undefined }
    const control = (root: HTMLElement) => root.querySelector("[data-agent-task-toggle]") as HTMLButtonElement

    // Running: the control pauses. Paused: the same control continues. In both
    // states it is the last button, right of "取消任务", and the same size.
    for (const [input, label] of [[running, "暂停"], [{ ...running, paused: true }, "继续执行"]] as const) {
      const { root, dispose } = mount(actions, input)
      try {
        const cancel = button(root, "取消任务") as HTMLButtonElement
        const toggle = control(root)
        expect(toggle.textContent).toBe(label)
        expect(cancel.nextElementSibling).toBe(toggle)
        expect(cancel.style.minWidth).toBe(toggle.style.minWidth)
        expect(cancel.style.height).toBe(toggle.style.height)
      } finally {
        dispose()
        root.remove()
      }
    }

    // The request is still in flight: the label and the greyed-out state must
    // not wait for the plan snapshot the server has not confirmed yet.
    // M10-D-1: `pending` is an i18n key now, so the control's state machine
    // cannot depend on the rendered language.
    const { root, dispose } = mount({ ...actions, pending: "task.pending.continue" }, { ...running, paused: true })
    try {
      const toggle = control(root)
      expect(toggle.textContent).toBe("继续中…")
      expect(toggle.disabled).toBe(true)
      expect(toggle.style.cursor).toBe("not-allowed")
      expect(root.textContent).toContain("恢复中")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("passed verification keeps long evidence out of the row and in the tooltip", () => {
    const long = "在工作区执行 shell 校验：docs/01-spec.md 存在且 67518 字节；含 58 个标题行、11 个一级章节".repeat(3)
    const input: AgentTaskPlan = {
      ...plan(),
      counts: { queued: 0, running: 0, succeeded: 1, failed: 1, cancelled: 0 },
      steps: [
        {
          ...plan().steps[0]!,
          verification: { passed: true, detail: long, evidenceId: "evd_1" },
        },
        {
          ...plan().steps[1]!,
          status: "failed",
          verification: { passed: false, detail: "退出码 1" },
        },
      ],
    }
    const { root, dispose } = mount({}, input)
    try {
      const passed = root.querySelector('[data-agent-task-verification="build"]') as HTMLElement
      expect(passed.textContent).toBe("验证通过")
      expect(passed.getAttribute("title")).toContain(long)
      expect(passed.getAttribute("title")).toContain("证据 evd_1")

      // A failed verdict keeps its reason visible: it is what the operator must act on.
      const failed = root.querySelector('[data-agent-task-verification="deploy"]') as HTMLElement
      expect(failed.textContent).toContain("验证未通过 · 退出码 1")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a running step keeps the internal agent name out of the visible row", () => {
    const input: AgentTaskPlan = {
      ...plan(),
      counts: { queued: 0, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
      steps: [
        plan().steps[0]!,
        { ...plan().steps[1]!, status: "running", workerAgent: "octo_make" },
      ],
    }
    const { root, dispose } = mount({}, input)
    try {
      const row = root.querySelector('[data-agent-task-step="deploy"]') as HTMLElement
      expect(row.textContent).not.toContain("octo_make")
      expect(row.querySelector('[title*="octo_make"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  // M9-21: the server ignores a client-sent approver (it records the host's
  // local operator) and rejects a passing verdict without a detail or an
  // evidence reference, so the form asks for exactly one thing: the detail.
  test("manual sign-off requires a detail and forwards it", () => {
    const approvals: Array<{ stepId: string; input: { detail?: string; passed?: boolean; attempts?: number } }> = []
    const { root, dispose } = mount({ onApprove: (stepId, input) => approvals.push({ stepId, input }) })
    try {
      // The succeeded step still needs a verdict, so it stays visible.
      button(root, "签收")!.click()
      const inputs = [...root.querySelectorAll("input")]
      expect(inputs).toHaveLength(1)
      const confirm = button(root, "确认签收")!
      expect((confirm as HTMLButtonElement).disabled).toBe(true)

      inputs[0]!.value = "人工复核通过"
      inputs[0]!.dispatchEvent(new Event("input", { bubbles: true }))
      expect((confirm as HTMLButtonElement).disabled).toBe(false)
      confirm.click()

      expect(approvals).toEqual([{ stepId: "build", input: { detail: "人工复核通过", passed: true, attempts: 1 } }])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a human verdict can reject, and an unverified success is not progress", () => {
    const approvals: Array<{ stepId: string; input: { detail?: string; passed?: boolean; attempts?: number } }> = []
    const { root, dispose } = mount({ onApprove: (stepId, input) => approvals.push({ stepId, input }) })
    try {
      // The step succeeded but still lacks the verdict it requires: no progress.
      expect(root.textContent).toContain("0/2")
      expect(root.textContent).toContain("0%")

      button(root, "签收")!.click()
      // A rejection needs no evidence: the server only demands one for a pass.
      button(root, "驳回")!.click()

      expect(approvals).toEqual([{ stepId: "build", input: { passed: false, attempts: 1 } }])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a running step shows how long it ran and whether its owner is gone", () => {
    const orphaned: AgentTaskPlan = {
      ...plan(),
      counts: { queued: 0, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
      steps: [
        plan().steps[0]!,
        { ...plan().steps[1]!, resumeBlocked: false, status: "running", claimedAt: Date.now() - 120_000, ownerPid: 4242, ownerAlive: false },
      ],
    }
    const { root, dispose } = mount({}, orphaned)
    try {
      expect(root.textContent).toContain("已运行 2 分钟")
      expect(root.textContent).toContain("执行进程已失联")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("an expired confirmation is visible and can be given again (M7-1)", () => {
    const calls: string[] = []
    const expired: AgentTaskPlan = {
      ...plan(),
      steps: [
        plan().steps[0]!,
        { ...plan().steps[1]!, resumeBlocked: false, confirmationExpired: true, effectOutcome: "unknown" },
      ],
    }
    const { root, dispose } = mount({ onForce: (stepId) => calls.push(`force:${stepId}`) }, expired)
    try {
      // The step can neither run nor be confirmed again unless the card offers it.
      expect(root.textContent).toContain("确认已过期")
      expect(root.textContent).toContain("上一次的确认已过期且未被使用")
      button(root, "确认恢复")!.click()
      expect(calls).toEqual(["force:deploy"])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a failed side-effect step says its outcome is uncertain (M7-4)", () => {
    const uncertain: AgentTaskPlan = {
      ...plan(),
      steps: [
        plan().steps[0]!,
        { ...plan().steps[1]!, resumeBlocked: true, attempts: 1, lastError: "部署超时", effectOutcome: "unknown" },
      ],
    }
    const { root, dispose } = mount({}, uncertain)
    try {
      expect(root.textContent).toContain("上次执行结果不确定")
      expect(root.textContent).toContain("部署超时")
    } finally {
      dispose()
      root.remove()
    }
  })
})
