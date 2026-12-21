import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"
import type { RuntimeAgentInstance } from "../../utils/runtime-composition"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-dag-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-dag\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { AgentDag } = await import("./agent-dag")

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

const plan: AgentTaskPlan = {
  planId: "plan-1",
  title: "Release",
  sessionID: "ses_owner",
  acceptance: "pending",
  milestones: [],
  counts: { queued: 1, running: 1, succeeded: 0, failed: 1, cancelled: 0 },
  steps: [
    step({
      stepId: "build",
      title: "build",
      status: "running",
      workerSessionID: "ses_a",
      workerAgent: "octo_make",
    }),
    step({
      stepId: "review",
      title: "review",
      status: "failed",
      blocked: true,
      lastError: "needs review",
      workerSessionID: "ses_b",
      workerAgent: "octo_review",
      spec: { id: "review", title: "review", dependsOn: ["build"] },
    }),
    step({
      stepId: "deploy",
      title: "deploy",
      spec: { id: "deploy", title: "deploy", dependsOn: ["review"] },
    }),
    step({
      stepId: "publish",
      title: "publish",
      spec: { id: "publish", title: "publish", dependsOn: ["deploy"] },
    }),
    step({ stepId: "docs", title: "docs" }),
  ],
}

const instances: RuntimeAgentInstance[] = [
  { id: "dsh:a", productSessionID: "ses_a", status: "running" },
  { id: "dsh:b", productSessionID: "ses_b", status: "waiting_approval" },
]

const mount = (props: Partial<Parameters<typeof AgentDag>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(
    () => createComponent(AgentDag, { plans: [plan], instance: instances[0], instances, ...props }),
    root,
  )
  return { root, dispose }
}

describe("agent plan DAG", () => {
  test("renders step nodes, dependsOn edges, blocked evidence and dependents", () => {
    const { root, dispose } = mount({})
    try {
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(5)
      expect(root.querySelectorAll("[data-agent-dag-layer]")).toHaveLength(4)
      expect(root.querySelector("[data-agent-dag-layers]")).not.toBeNull()
      expect(root.querySelector('[data-agent-dag-layer="1"]')?.textContent ?? "").toContain("build")
      expect(root.querySelector('[data-agent-dag-layer="1"]')?.textContent ?? "").toContain("docs")
      expect(root.querySelector('[data-agent-dag-edge="build:review"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-dag-edge="review:deploy"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-dag-node="review"] [data-agent-dag-depends-on]')?.textContent).toContain(
        "build",
      )
      expect(root.querySelector('[data-agent-dag-node="build"] [data-agent-dag-blocks]')?.textContent).toContain(
        "review",
      )
      expect(root.querySelector('[data-agent-dag-node="review"] [data-agent-dag-blocked]')).not.toBeNull()
      expect(root.querySelector('[data-agent-dag-node="review"] [data-agent-dag-last-error]')?.textContent).toContain(
        "needs review",
      )
      expect(root.querySelector('[data-agent-dag-node="review"] [data-agent-dag-impact]')?.textContent).toContain(
        "deploy",
      )
      expect(root.querySelector('[data-agent-dag-node="review"] [data-agent-dag-impact]')?.textContent).toContain(
        "publish",
      )
      expect(root.querySelector('[data-agent-dag-node="deploy"]')?.getAttribute("data-agent-dag-impacted")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="publish"]')?.getAttribute("data-agent-dag-impacted")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="build"]')?.getAttribute("data-agent-dag-impacted")).toBeNull()
      expect(root.querySelector('[data-agent-dag-node="docs"]')?.getAttribute("data-agent-dag-impacted")).toBeNull()
      expect(root.querySelector("[data-agent-dag-critical-path]")?.textContent).toContain("4")
      expect(root.querySelector('[data-agent-dag-node="build"]')?.getAttribute("data-agent-dag-critical")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="review"]')?.getAttribute("data-agent-dag-critical")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="deploy"]')?.getAttribute("data-agent-dag-critical")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="publish"]')?.getAttribute("data-agent-dag-critical")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="docs"]')?.getAttribute("data-agent-dag-critical")).toBeNull()
      const listToggle = root.querySelector('[data-agent-dag-view="list"]') as HTMLButtonElement | null
      expect(listToggle).not.toBeNull()
      listToggle?.click()
      expect(root.querySelectorAll("[data-agent-dag-layer]")).toHaveLength(0)
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(5)
      const lanesToggle = root.querySelector('[data-agent-dag-view="lanes"]') as HTMLButtonElement | null
      expect(lanesToggle).not.toBeNull()
      lanesToggle?.click()
      expect(root.querySelector("[data-agent-dag-lanes]")).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-dag-lane]")).toHaveLength(3)
      expect(root.querySelector('[data-agent-dag-lane="octo_make"]')?.textContent ?? "").toContain("build")
      expect(root.querySelector('[data-agent-dag-lane="octo_review"]')?.textContent ?? "").toContain("review")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("click-through selects the step's real agent instance", () => {
    const onInspect = mock(() => {})
    const { root, dispose } = mount({ onInspect })
    try {
      const button = root.querySelector(
        '[data-agent-dag-node="review"] [data-agent-dag-inspect]',
      ) as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onInspect).toHaveBeenCalledWith(instances[1], "review")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("marks the selected plan step when the DAG is shown again", () => {
    const { root, dispose } = mount({ selectedStep: "review" })
    try {
      expect(root.querySelector('[data-agent-dag-node="review"]')?.getAttribute("data-agent-dag-selected")).toBe("true")
      expect(root.querySelector('[data-agent-dag-node="build"]')?.getAttribute("data-agent-dag-selected")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a blocked step whose dependency failed can inspect the failed dependency's agent", () => {
    const fallbackPlan: AgentTaskPlan = {
      ...plan,
      steps: [
        step({
          stepId: "research",
          title: "research",
          status: "failed",
          workerSessionID: "ses_b",
          workerAgent: "octo_review",
        }),
        step({
          stepId: "build",
          title: "build",
          status: "queued",
          blocked: true,
          spec: { id: "build", title: "build", dependsOn: ["research"] },
        }),
      ],
    }
    const onInspect = mock(() => {})
    const { root, dispose } = mount({
      plans: [fallbackPlan],
      instance: instances[1],
      onInspect,
    })
    try {
      const button = root.querySelector(
        '[data-agent-dag-node="build"] [data-agent-dag-inspect]',
      ) as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onInspect).toHaveBeenCalledWith(instances[1], "build")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12-0-1 an explicit plan id that is not loaded shows unavailable instead of another plan", () => {
    const other: AgentTaskPlan = { ...plan, planId: "plan-2", title: "Other" }
    const { root, dispose } = mount({ plans: [other, plan], planId: "missing" })
    try {
      expect(root.querySelector("[data-agent-dag-unavailable]")).not.toBeNull()
      expect(root.querySelector("[data-agent-dag-node]")).toBeNull()
      expect(root.textContent).not.toContain("Other")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("bounds large DAG rendering and lets the operator show more", () => {
    const largePlan: AgentTaskPlan = {
      ...plan,
      steps: Array.from({ length: 120 }, (_, index) =>
        step({
          stepId: `s${index}`,
          title: `s${index}`,
          spec: {
            id: `s${index}`,
            title: `s${index}`,
            ...(index === 0 ? {} : { dependsOn: [`s${index - 1}`] }),
          },
        }),
      ),
    }
    const { root, dispose } = mount({ plans: [largePlan] })
    try {
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(100)
      expect(root.querySelectorAll("[data-agent-dag-edge]")).toHaveLength(99)
      const more = root.querySelector("[data-agent-dag-show-more]") as HTMLButtonElement | null
      expect(more).not.toBeNull()
      more?.click()
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(120)
      expect(root.querySelectorAll("[data-agent-dag-edge]")).toHaveLength(119)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders a graphical DAG with SVG dependency edges", () => {
    const { root, dispose } = mount({})
    try {
      const graph = root.querySelector('[data-agent-dag-view="graph"]') as HTMLButtonElement | null
      expect(graph).not.toBeNull()
      graph?.click()
      expect(root.querySelector("[data-agent-dag-graph]")).not.toBeNull()
      expect(root.querySelector('[data-agent-dag-graph-edge="build:review"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-dag-graph-edge="review:deploy"]')).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(5)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("virtualizes the list view window over a large plan", async () => {
    const largePlan: AgentTaskPlan = {
      ...plan,
      steps: Array.from({ length: 1000 }, (_, index) => step({ stepId: `s${index}`, title: `s${index}` })),
    }
    const { root, dispose } = mount({ plans: [largePlan] })
    try {
      const list = root.querySelector('[data-agent-dag-view="list"]') as HTMLButtonElement | null
      list?.click()
      const viewport = root.querySelector("[data-agent-dag-virtual-list]") as HTMLElement | null
      expect(viewport).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(20)
      if (viewport) {
        viewport.scrollTop = 5000
        viewport.dispatchEvent(new Event("scroll", { bubbles: true }))
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(20)
        expect(root.querySelector("[data-agent-dag-node]")?.getAttribute("data-agent-dag-node")).not.toBe("s0")
      }
    } finally {
      dispose()
      root.remove()
    }
  })

  test("preserves the virtual window and selected step across plan updates", async () => {
    const largePlan: AgentTaskPlan = {
      ...plan,
      steps: Array.from({ length: 1000 }, (_, index) => step({ stepId: `s${index}`, title: `s${index}` })),
    }
    const [plans, setPlans] = createSignal<AgentTaskPlan[]>([largePlan])
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(AgentDag, { plans: plans(), selectedStep: "s60" }),
      root,
    )
    try {
      const list = root.querySelector('[data-agent-dag-view="list"]') as HTMLButtonElement | null
      list?.click()
      const viewport = root.querySelector("[data-agent-dag-virtual-list]") as HTMLElement | null
      expect(viewport).not.toBeNull()
      if (viewport) {
        viewport.scrollTop = 5000
        viewport.dispatchEvent(new Event("scroll", { bubbles: true }))
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(root.querySelector('[data-agent-dag-node="s60"]')?.getAttribute("data-agent-dag-selected")).toBe("true")
        setPlans([{ ...largePlan, steps: [...largePlan.steps, step({ stepId: "new", title: "new" })] }])
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(20)
        expect(viewport.scrollTop).toBe(5000)
        expect(root.querySelector('[data-agent-dag-node="s60"]')?.getAttribute("data-agent-dag-selected")).toBe("true")
      }
    } finally {
      dispose()
      root.remove()
    }
  })

  test("auto-selects the virtual list for plans over 500 steps", () => {
    const largePlan: AgentTaskPlan = {
      ...plan,
      steps: Array.from({ length: 1000 }, (_, index) => step({ stepId: `s${index}`, title: `s${index}` })),
    }
    const { root, dispose } = mount({ plans: [largePlan] })
    try {
      expect(root.querySelector("[data-agent-dag-large-plan]")).not.toBeNull()
      expect(root.querySelector("[data-agent-dag-virtual-list]")).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-dag-node]")).toHaveLength(20)
    } finally {
      dispose()
      root.remove()
    }
  })
})
