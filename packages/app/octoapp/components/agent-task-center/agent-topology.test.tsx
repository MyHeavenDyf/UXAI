import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// Bun's default JSX transform is React's; compile this one view with Solid's
// transform, exactly like the other task-center DOM tests.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-topology-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-topology\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { AgentTopology, buildAgentTopology } = await import("./agent-topology")

const step = (input: Partial<AgentTaskStep> & { stepId: string; title: string }): AgentTaskStep => ({
  taskId: `task:${input.stepId}`,
  spec: { id: input.stepId, title: input.title },
  status: "queued",
  blocked: false,
  attempts: 0,
  maxAttempts: 1,
  verificationRequired: true,
  checkpoints: [],
  resumeBlocked: false,
  ...input,
})

const plan = (steps: AgentTaskStep[]): AgentTaskPlan => ({
  planId: "plan_1",
  title: "发布计划",
  sessionID: "ses_owner",
  counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  acceptance: "pending",
  milestones: [],
  steps,
})

const mount = (input: AgentTaskPlan, props: Partial<Parameters<typeof AgentTopology>[0]> = {}) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(AgentTopology, { plan: input, ...props }), root)
  return { root, dispose }
}

describe("agent topology", () => {
  test("groups steps by the executor the server reports", () => {
    const nodes = buildAgentTopology(
      plan([
        step({ stepId: "plan", title: "规划" }),
        step({ stepId: "build", title: "构建", status: "running", workerSessionID: "ses_child", workerAgent: "octo_code" }),
        step({ stepId: "test", title: "测试", status: "succeeded", workerSessionID: "ses_child", workerAgent: "octo_code" }),
        step({ stepId: "review", title: "评审", workerAgent: "octo_review" }),
      ]),
    )

    expect(nodes.map((node) => node.key)).toEqual(["owner", "session:ses_child", "agent:octo_review"])
    expect(nodes[0]).toMatchObject({ sessionID: "ses_owner", running: false })
    expect(nodes[0]?.steps.map((entry) => entry.stepId)).toEqual(["plan"])
    expect(nodes[1]).toMatchObject({ sessionID: "ses_child", agent: "octo_code", running: true })
    expect(nodes[1]?.steps.map((entry) => entry.stepId)).toEqual(["build", "test"])
    expect(nodes[2]).toMatchObject({ agent: "octo_review", running: false })
  })

  test("a step that runs in the owner session stays with the owner", () => {
    const nodes = buildAgentTopology(plan([step({ stepId: "a", title: "a", workerSessionID: "ses_owner", workerAgent: "octo_make" })]))

    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ key: "owner", sessionID: "ses_owner", agent: "octo_make" })
  })

  test("opens a session the store knows and never fakes a link for one it does not", () => {
    const opened: string[] = []
    const { root, dispose } = mount(
      plan([
        step({ stepId: "plan", title: "规划" }),
        step({ stepId: "build", title: "构建", status: "running", workerSessionID: "ses_child", workerAgent: "octo_code" }),
        step({ stepId: "audit", title: "审计", workerSessionID: "ses_unknown" }),
      ]),
      {
        sessionTitle: (sessionID) => (sessionID === "ses_owner" ? "主会话" : sessionID === "ses_child" ? "子会话" : undefined),
        onOpenSession: (sessionID) => opened.push(sessionID),
      },
    )
    try {
      expect(root.textContent).toContain("Agent 拓扑")
      expect(root.textContent).toContain("主会话")
      expect(root.textContent).toContain("子会话")
      expect(root.textContent).toContain("octo_code")
      expect(root.textContent).toContain("运行中")

      const links = [...root.querySelectorAll("[data-agent-topology-open]")] as HTMLButtonElement[]
      // Only the two sessions the store knows are links; the unknown one is text.
      expect(links).toHaveLength(2)
      links[1]!.click()
      expect(opened).toEqual(["ses_child"])
      expect(root.textContent).toContain("ses_unknown")
    } finally {
      dispose()
      root.remove()
    }
  })
})
