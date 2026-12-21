import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { JSX } from "solid-js"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"
import { SubmitReceipts } from "../../context/submit-receipt"

mock.module("@opencode-ai/ui/popover", () => ({
  Popover: (props: { trigger?: JSX.Element; children?: JSX.Element }): JSX.Element => [props.trigger, props.children],
}))
mock.module("./agent-topology", () => ({ optionalRuntimeComposition: () => undefined }))

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "global-task-center-dom-test",
  setup(build) {
    build.onLoad({ filter: /global-task-center\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { GlobalTaskCenterView, filterTaskPlans, summarizeTaskCenter, summarizeGoals } = await import(
  "./global-task-center"
)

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

const planA: AgentTaskPlan = {
  planId: "a",
  title: "Release",
  sessionID: "ses_owner",
  acceptance: "pending",
  milestones: [],
  counts: { queued: 1, running: 0, succeeded: 0, failed: 1, cancelled: 0 },
  steps: [
    step({ stepId: "a1", title: "blocked step", blocked: true }),
    step({ stepId: "a2", title: "disposition step", status: "failed", state: "awaiting_disposition" }),
  ],
  revision: 3,
}
const planB: AgentTaskPlan = {
  planId: "b",
  title: "Docs",
  sessionID: "ses_owner",
  acceptance: "accepted",
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 2, failed: 0, cancelled: 0 },
  steps: [],
  revision: 2,
}
const planC: AgentTaskPlan = {
  planId: "c",
  title: "Fix",
  sessionID: "ses_owner",
  acceptance: "rejected",
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 0, failed: 2, cancelled: 0 },
  steps: [],
  revision: 1,
}
const plans = [planA, planB, planC]

const mount = (props: Partial<Parameters<typeof GlobalTaskCenterView>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(GlobalTaskCenterView, { plans, ...props }), root)
  return { root, dispose }
}

describe("global task center", () => {
  test("summarizes real Agent Instance goals and loads the overview on demand", () => {
    expect(
      summarizeGoals([
        { goal: { objective: "Ship", phase: "active" } },
        { goal: { objective: "Ship", phase: "active" } },
        { goal: { objective: "Docs", phase: "complete" } },
        {},
      ]),
    ).toEqual([
      { objective: "Docs", phase: "complete", instances: 1 },
      { objective: "Ship", phase: "active", instances: 2 },
    ])
    const onLoadGoals = mock(() => {})
    const { root, dispose } = mount({
      onLoadGoals,
      goals: [
        { objective: "Docs", phase: "complete", instances: 1 },
        { objective: "Ship", phase: "active", instances: 2 },
      ],
    })
    try {
      const goalToggle = root.querySelector("[data-global-task-goals-toggle]") as HTMLButtonElement | null
      expect(goalToggle).not.toBeNull()
      goalToggle?.click()
      expect(onLoadGoals).toHaveBeenCalled()
      expect(root.querySelectorAll("[data-global-task-goal]")).toHaveLength(2)
      expect(root.querySelector("[data-global-task-goals]")?.textContent ?? "").toContain("Ship")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("filters by search/acceptance and sorts by failures or pending work", () => {
    expect(filterTaskPlans(plans, "rel", "all", "newest").map((plan) => plan.planId)).toEqual(["a"])
    expect(filterTaskPlans(plans, "", "accepted", "newest").map((plan) => plan.planId)).toEqual(["b"])
    expect(filterTaskPlans(plans, "", "all", "failed").map((plan) => plan.planId)).toEqual(["c", "a", "b"])
    expect(filterTaskPlans(plans, "", "all", "pending").map((plan) => plan.planId)[0]).toBe("a")
    expect(filterTaskPlans(plans, "", "all", "newest").map((plan) => plan.planId)).toEqual(["a", "b", "c"])
    expect(filterTaskPlans(plans, "", "all", "newest", "active").map((plan) => plan.planId)).toEqual(["a"])
    expect(filterTaskPlans(plans, "", "all", "newest", "history").map((plan) => plan.planId)).toEqual(["b", "c"])
    expect(summarizeTaskCenter(plans)).toEqual({
      total: 3,
      pendingAcceptance: 1,
      failedSteps: 3,
      blockedSteps: 1,
      awaitingDispositionSteps: 1,
    })
  })

  test("renders real plan rows and failure/pending aggregation", () => {
    const { root, dispose } = mount({})
    try {
      expect(root.querySelector("[data-global-task-summary]")?.textContent).toContain("3")
      expect(root.querySelector("[data-global-task-summary]")?.textContent).toContain("1")
      expect(root.querySelectorAll("[data-global-task]")).toHaveLength(3)
      expect(root.querySelector("[data-global-task-scope]")).not.toBeNull()
      expect(root.querySelector('[data-global-task="a"]')?.textContent).toContain("Release")
      expect(root.querySelector('[data-global-task="a"] [data-global-task-count="failed"]')?.textContent).toContain("1")
      expect(root.querySelector('[data-global-task="a"] [data-global-task-blocked]')?.textContent).toContain("1")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows loading, error and empty states", () => {
    const loading = mount({ loading: true })
    try {
      expect(loading.root.querySelector("[data-global-task-loading]")).not.toBeNull()
      expect(loading.root.querySelector("[data-global-task]")).toBeNull()
    } finally {
      loading.dispose()
      loading.root.remove()
    }
    const error = mount({ error: "boom" })
    try {
      expect(error.root.querySelector("[data-global-task-error]")?.textContent).toContain("boom")
    } finally {
      error.dispose()
      error.root.remove()
    }
    const empty = mount({ plans: [] })
    try {
      expect(empty.root.querySelector("[data-global-task-empty]")).not.toBeNull()
    } finally {
      empty.dispose()
      empty.root.remove()
    }
  })

  test("selects plans and runs one batch pause action", async () => {
    const onPause = mock(async () => {})
    const onRefresh = mock(() => {})
    const { root, dispose } = mount({ onPause, onRefresh })
    try {
      const checkbox = root.querySelector(
        '[data-global-task="a"] [data-global-task-select]',
      ) as HTMLInputElement | null
      expect(checkbox).not.toBeNull()
      if (checkbox) {
        checkbox.checked = true
        checkbox.dispatchEvent(new Event("change", { bubbles: true }))
      }
      const pause = root.querySelector("[data-global-task-pause]") as HTMLButtonElement | null
      expect(pause).not.toBeNull()
      expect(pause?.disabled).toBe(false)
      pause?.click()
      const accept = root.querySelector("[data-global-task-confirm-accept]") as HTMLButtonElement | null
      expect(accept).not.toBeNull()
      accept?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(onPause).toHaveBeenCalledWith(["a"])
      expect(onRefresh).toHaveBeenCalled()
      expect((root.querySelector("[data-global-task-pause]") as HTMLButtonElement).disabled).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("aggregates needs-operator submit receipts", () => {
    SubmitReceipts.reset()
    let retried = 0
    SubmitReceipts.start("ses_owner", "msg-1", () => {
      retried += 1
    })
    SubmitReceipts.needsOperator("ses_owner", "msg-1", "automatic reconciliation gave up")
    const { root, dispose } = mount({})
    try {
      expect(root.querySelector("[data-global-task-center-needs-operator]")?.textContent).toContain("1")
      expect(root.querySelector('[data-global-task-needs-operator="msg-1"]')).not.toBeNull()
      ;(root.querySelector("[data-global-task-needs-operator-retry]") as HTMLButtonElement | null)?.click()
      expect(retried).toBe(1)
      ;(root.querySelector("[data-global-task-needs-operator-clear]") as HTMLButtonElement | null)?.click()
      // M12-0-5: discarding an unconfirmed receipt takes a second, explicit click.
      expect(root.querySelector('[data-global-task-needs-operator="msg-1"]')).not.toBeNull()
      ;(root.querySelector("[data-global-task-needs-operator-confirm]") as HTMLButtonElement | null)?.click()
      expect(root.querySelector('[data-global-task-needs-operator="msg-1"]')).toBeNull()
    } finally {
      dispose()
      root.remove()
      SubmitReceipts.reset()
    }
  })

  test("excludes hidden plans from a batch action and reports per-item results", async () => {
    const onPause = mock(async (planIds: string[]) =>
      planIds.map((planId) => (planId === "a" ? { planId, ok: true } : { planId, ok: false, error: "boom" })),
    )
    const onRefresh = mock(() => {})
    const { root, dispose } = mount({ onPause, onRefresh })
    try {
      const check = (planId: string) => {
        const box = root.querySelector(`[data-global-task="${planId}"] [data-global-task-select]`) as HTMLInputElement | null
        if (box) {
          box.checked = true
          box.dispatchEvent(new Event("change", { bubbles: true }))
        }
      }
      check("a")
      check("b")
      const search = root.querySelector("[data-global-task-search]") as HTMLInputElement | null
      if (search) {
        search.value = "Docs"
        search.dispatchEvent(new Event("input", { bubbles: true }))
      }
      expect(root.querySelector('[data-global-task="a"]')).toBeNull()
      const pause = root.querySelector("[data-global-task-pause]") as HTMLButtonElement | null
      pause?.click()
      const accept = root.querySelector("[data-global-task-confirm-accept]") as HTMLButtonElement | null
      accept?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      // Only the visible plan was submitted; the hidden one was dropped.
      expect(onPause).toHaveBeenCalledWith(["b"])
      const result = root.querySelector('[data-global-task-result="b"]')
      expect(result?.getAttribute("data-ok")).toBe("false")
      expect(result?.textContent).toContain("boom")
      expect((root.querySelector("[data-global-task-pause]") as HTMLButtonElement).disabled).toBe(false)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("disposes an awaiting-disposition plan step from the task center", async () => {
    const onDispose = mock(async () => {})
    const onRefresh = mock(() => {})
    const { root, dispose } = mount({ onDispose, onRefresh })
    try {
      const detail = root.querySelector(
        '[data-global-task-disposition="a:a2"] [data-global-task-disposition-detail]',
      ) as HTMLTextAreaElement | null
      expect(detail).not.toBeNull()
      if (detail) {
        detail.value = "effect confirmed"
        detail.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const completed = root.querySelector(
        '[data-global-task-disposition="a:a2"] [data-global-task-disposition-completed]',
      ) as HTMLButtonElement | null
      completed?.click()
      expect(await (async () => {
        for (let attempt = 0; attempt < 20 && onDispose.mock.calls.length === 0; attempt += 1) await Bun.sleep(5)
        return onDispose.mock.calls.length > 0
      })()).toBe(true)
      expect(onDispose).toHaveBeenCalledWith("a", "a2", { action: "completed", detail: "effect confirmed" })
      expect(await (async () => {
        for (let attempt = 0; attempt < 20 && onRefresh.mock.calls.length === 0; attempt += 1) await Bun.sleep(5)
        return onRefresh.mock.calls.length > 0
      })()).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })
})
