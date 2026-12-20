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

const mountInstances = (props: Partial<Parameters<typeof AgentTopology>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(AgentTopology, props), root)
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

    expect(nodes.map((node) => node.key)).toEqual(["owner", "session:ses_child", "step:review"])
    expect(nodes[0]).toMatchObject({ sessionID: "ses_owner", running: false, status: "waiting" })
    expect(nodes[0]?.steps.map((entry) => entry.stepId)).toEqual(["plan"])
    expect(nodes[1]).toMatchObject({ sessionID: "ses_child", agent: "octo_code", running: true, status: "running" })
    expect(nodes[1]?.steps.map((entry) => entry.stepId)).toEqual(["build", "test"])
    expect(nodes[2]).toMatchObject({ agent: "octo_review", running: false, status: "waiting" })
  })

  test("does not merge same-agent steps when no worker session was reported", () => {
    const nodes = buildAgentTopology(
      plan([
        step({ stepId: "a", title: "a", status: "running", workerAgent: "octo_code" }),
        step({ stepId: "b", title: "b", status: "queued", workerAgent: "octo_code" }),
      ]),
    )
    expect(nodes.map((node) => node.key)).toEqual(["owner", "step:a", "step:b"])
    expect(nodes[1]).toMatchObject({ agent: "octo_code", status: "running" })
    expect(nodes[2]).toMatchObject({ agent: "octo_code", status: "waiting" })
  })

  test("keeps the owner visible when every step runs in a delegated session", () => {
    const nodes = buildAgentTopology(
      plan([
        step({
          stepId: "delegate",
          title: "委派",
          status: "running",
          workerSessionID: "ses_child",
          workerAgent: "octo_code",
        }),
      ]),
    )
    expect(nodes.map((node) => node.key)).toEqual(["owner", "session:ses_child"])
    expect(nodes[0]).toMatchObject({ key: "owner", sessionID: "ses_owner", steps: [], status: "idle" })
  })

  test("shows the real DSH instance hierarchy, including no-step children", () => {
    const nodes = buildAgentTopology(plan([]), {
      rootID: "dsh:root",
      requestedID: "dsh:root",
      instances: [
        { instanceID: "dsh:root", productSessionID: "ses_owner", preset: "octo-passthrough", status: "idle", live: true },
        {
          instanceID: "dsh:a",
          productSessionID: "ses_a",
          parentInstanceID: "dsh:root",
          preset: "octo_make",
          agent: "octo_make",
          status: "succeeded",
        },
        {
          instanceID: "dsh:b",
          productSessionID: "ses_b",
          parentInstanceID: "dsh:root",
          preset: "octo_make",
          agent: "octo_make",
          status: "succeeded",
        },
        {
          instanceID: "dsh:g",
          productSessionID: "ses_g",
          preset: "octo_make",
          parentInstanceID: "dsh:a",
          status: "succeeded",
        },
      ],
    })
    expect(nodes.map((node) => node.key)).toEqual([
      "owner",
      "instance:dsh:a",
      "instance:dsh:g",
      "instance:dsh:b",
    ])
    expect(nodes[0]).toMatchObject({ key: "owner", steps: [], status: "idle" })
    expect(nodes[1]).toMatchObject({
      key: "instance:dsh:a",
      parentKey: "owner",
      agent: "octo_make",
      status: "succeeded",
      steps: [],
    })
    expect(nodes[2]).toMatchObject({
      key: "instance:dsh:g",
      parentKey: "instance:dsh:a",
      status: "succeeded",
    })
    expect(nodes[3]).toMatchObject({
      key: "instance:dsh:b",
      parentKey: "owner",
      agent: "octo_make",
    })
  })

  test("shows the real DSH instance hierarchy with no product plan", () => {
    const instances = {
      rootID: "dsh:root",
      requestedID: "dsh:root",
      instances: [
        { instanceID: "dsh:root", productSessionID: "ses_owner", preset: "octo-passthrough", status: "idle", live: true },
        {
          instanceID: "dsh:a",
          productSessionID: "ses_a",
          parentInstanceID: "dsh:root",
          preset: "octo_make",
          agent: "octo_make",
          status: "running",
        },
        {
          instanceID: "dsh:b",
          productSessionID: "ses_b",
          parentInstanceID: "dsh:root",
          preset: "octo_make",
          agent: "octo_make",
          status: "waiting_tool",
        },
        {
          instanceID: "dsh:g",
          productSessionID: "ses_g",
          parentInstanceID: "dsh:a",
          preset: "octo_make",
          status: "succeeded",
        },
      ],
    }
    const nodes = buildAgentTopology({ sessionID: "ses_owner", steps: [] }, instances)
    expect(nodes.map((node) => node.key)).toEqual(["owner", "instance:dsh:a", "instance:dsh:g", "instance:dsh:b"])
    expect(nodes[1]).toMatchObject({ key: "instance:dsh:a", parentKey: "owner", status: "running" })
    expect(nodes[2]).toMatchObject({ key: "instance:dsh:g", parentKey: "instance:dsh:a", status: "succeeded" })
    expect(nodes[3]).toMatchObject({ key: "instance:dsh:b", parentKey: "owner", status: "waiting" })

    const { root, dispose } = mountInstances({ sessionID: "ses_owner", instances })
    try {
      expect(root.textContent).toContain("Agent 拓扑")
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(4)
      expect(root.querySelector('[data-agent-topology-node="instance:dsh:g"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("merges a plan step with its real instance and keeps waiting/blocked/lost", () => {
    const nodes = buildAgentTopology(
      plan([
        step({
          stepId: "delegate",
          title: "委派",
          status: "running",
          workerSessionID: "ses_child",
          workerAgent: "octo_code",
        }),
      ]),
      {
        rootID: "dsh:root",
        requestedID: "dsh:root",
        instances: [
          { instanceID: "dsh:root", productSessionID: "ses_owner", status: "idle" },
          { instanceID: "dsh:child", productSessionID: "ses_child", agent: "octo_code", status: "waiting_tool" },
          { instanceID: "dsh:lost", productSessionID: "ses_lost", status: "lost" },
        ],
      },
    )
    const byKey = new Map(nodes.map((node) => [node.key, node]))
    expect(byKey.get("session:ses_child")).toMatchObject({
      status: "waiting",
      steps: [{ stepId: "delegate" }],
    })
    expect(byKey.get("instance:dsh:lost")?.status).toBe("lost")
  })

  test("maps terminal and unknown instance statuses without calling them idle", () => {
    const nodes = buildAgentTopology(plan([]), {
      rootID: "dsh:root",
      requestedID: "dsh:root",
      instances: [
        { instanceID: "dsh:root", productSessionID: "ses_owner", status: "idle" },
        { instanceID: "dsh:failed", status: "failed" },
        { instanceID: "dsh:cancelled", status: "cancelled" },
        { instanceID: "dsh:succeeded", status: "succeeded" },
        { instanceID: "dsh:unknown", status: "unknown" },
      ],
    })
    expect(nodes.map((node) => node.status)).toEqual(["idle", "failed", "cancelled", "succeeded", "unknown"])
  })

  test("waiting, blocked and lost nodes are never presented as idle", () => {
    const nodes = buildAgentTopology(
      plan([
        step({
          stepId: "wait",
          title: "等待确认",
          status: "running",
          state: "awaiting_confirmation",
          workerSessionID: "ses_wait",
        }),
        step({ stepId: "blocked", title: "阻塞", status: "queued", blocked: true, workerSessionID: "ses_blocked" }),
        step({ stepId: "lost", title: "失联", status: "running", ownerAlive: false, workerSessionID: "ses_lost" }),
        step({ stepId: "queued", title: "排队", status: "queued", workerSessionID: "ses_queued" }),
      ]),
    )
    const byKey = new Map(nodes.map((node) => [node.key, node]))
    expect(byKey.get("session:ses_wait")?.status).toBe("waiting")
    expect(byKey.get("session:ses_blocked")?.status).toBe("blocked")
    expect(byKey.get("session:ses_lost")?.status).toBe("lost")
    expect(byKey.get("session:ses_queued")?.status).toBe("waiting")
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

  test("renders waiting, blocked and lost instead of idle", () => {
    const { root, dispose } = mount(
      plan([
        step({
          stepId: "wait",
          title: "等待确认",
          status: "running",
          state: "awaiting_confirmation",
          workerSessionID: "ses_wait",
        }),
        step({ stepId: "blocked", title: "阻塞", status: "queued", blocked: true, workerSessionID: "ses_blocked" }),
        step({ stepId: "lost", title: "失联", status: "running", ownerAlive: false, workerSessionID: "ses_lost" }),
      ]),
    )
    try {
      expect(root.textContent).toContain("等待中")
      expect(root.textContent).toContain("已阻塞")
      expect(root.textContent).toContain("已失联")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders the real instance hierarchy and a Team projection failure", () => {
    const { root, dispose } = mount(plan([]), {
      instances: {
        rootID: "dsh:root",
        requestedID: "dsh:root",
        instances: [
          {
            instanceID: "dsh:root",
            productSessionID: "ses_owner",
            status: "idle",
            teamFailure: 'team task "task-2" revision is not contiguous',
          },
          {
            instanceID: "dsh:a",
            productSessionID: "ses_a",
            parentInstanceID: "dsh:root",
            agent: "octo_make",
            status: "succeeded",
          },
          {
            instanceID: "dsh:g",
            productSessionID: "ses_g",
            parentInstanceID: "dsh:a",
            agent: "octo_make",
            status: "succeeded",
          },
        ],
      },
    })
    try {
      expect(root.textContent).toContain('Team 状态读取失败：team task "task-2" revision is not contiguous')
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(3)
      expect(root.querySelector('[data-agent-topology-node="instance:dsh:g"]')).not.toBeNull()
      expect(root.textContent).toContain("已完成")
    } finally {
      dispose()
      root.remove()
    }
  })
})
