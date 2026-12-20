import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { RuntimeAgentInstance, RuntimeTrace } from "../../utils/runtime-composition"
import type { AgentTaskPlan } from "../../context/agent-task"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-timeline-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-timeline\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { AgentTimeline, planTimelineEvents } = await import("./agent-timeline")

const trace: RuntimeTrace = {
  sessionID: "ses_a",
  dshSessionID: "dsh:a",
  fromSeq: 0,
  limit: 500,
  events: [
    { type: "turn/start", seq: 4, time: 1, data: { turn: 1 } },
    { type: "tool/call", seq: 5, time: 2, data: { callId: "call-1", name: "bash" } },
    { type: "tool/result", seq: 6, time: 3, data: { message: { toolCallId: "call-1", content: [] } } },
    { type: "step/start", seq: 7, time: 4, data: { turn: 1, step: 1 } },
  ],
  messages: [],
  trace: { turns: [], toolCalls: [] },
  nextFromSeq: 7,
  hasMore: true,
}

const mount = (props: Partial<Parameters<typeof AgentTimeline>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(AgentTimeline, props), root)
  return { root, dispose }
}

const plan: AgentTaskPlan = {
  planId: "plan-1",
  title: "Release",
  acceptance: "pending",
  milestones: [{ name: "milestone-a", at: 10 }],
  counts: { queued: 0, running: 1, succeeded: 0, failed: 0, cancelled: 0 },
  steps: [
    {
      stepId: "build",
      taskId: "task:build",
      spec: { id: "build", title: "build" },
      status: "running",
      blocked: false,
      attempts: 1,
      maxAttempts: 1,
      verificationRequired: false,
      checkpoints: [{ at: 20, note: "checkpoint-a" }],
      claimedAt: 30,
      resumeBlocked: false,
    },
  ],
}

describe("agent timeline", () => {
  test("renders real events and filters by event type", async () => {
    const { root, dispose } = mount({ trace })
    try {
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(4)
      const select = root.querySelector("[data-agent-timeline-filter] select") as HTMLSelectElement | null
      expect(select).not.toBeNull()
      if (select) {
        select.value = "tool/call"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      }
      await Bun.sleep(10)
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(1)
      expect(root.querySelector('[data-agent-timeline-type="tool/call"]')).not.toBeNull()
      if (select) {
        select.value = "all"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      }
      const stepSelect = root.querySelector("[data-agent-timeline-step-filter]") as HTMLSelectElement | null
      expect(stepSelect).not.toBeNull()
      if (stepSelect) {
        stepSelect.value = "1:1"
        stepSelect.dispatchEvent(new Event("change", { bubbles: true }))
      }
      await Bun.sleep(10)
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(1)
      expect(root.querySelector('[data-agent-timeline-type="step/start"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("labels goal and subagent trace events while preserving the raw type", () => {
    const { root, dispose } = mount({
      trace: {
        ...trace,
        events: [
          { type: "goal/change", seq: 1, time: 1, data: { goal: "ship" } },
          { type: "subagent/descriptor", seq: 2, time: 2, data: { agentID: "child" } },
          { type: "agent/inbox/spliced", seq: 3, time: 3, data: { count: 1 } },
        ],
      },
    })
    try {
      const events = [...root.querySelectorAll("[data-agent-timeline-event]")]
      expect(events).toHaveLength(3)
      expect(events[0]?.textContent).toContain("Goal 变更")
      expect(events[1]?.textContent).toContain("Subagent 描述")
      expect(events[2]?.textContent).toContain("Agent 收件箱")
      expect(events[0]?.getAttribute("data-agent-timeline-type")).toBe("goal/change")
      expect(events[1]?.textContent).toContain("child")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows loading, error and empty states without synthesizing events", () => {
    const loading = mount({ loading: true })
    try {
      expect(loading.root.querySelector("[data-agent-timeline-loading]")).not.toBeNull()
      expect(loading.root.querySelector("[data-agent-timeline-event]")).toBeNull()
    } finally {
      loading.dispose()
      loading.root.remove()
    }

    const error = mount({ error: "boom" })
    try {
      expect(error.root.querySelector("[data-agent-timeline-error]")?.textContent).toContain("boom")
      expect(error.root.querySelector("[data-agent-timeline-event]")).toBeNull()
    } finally {
      error.dispose()
      error.root.remove()
    }

    const empty = mount({})
    try {
      expect(empty.root.querySelector("[data-agent-timeline-empty]")).not.toBeNull()
      expect(empty.root.querySelector("[data-agent-timeline-event]")).toBeNull()
    } finally {
      empty.dispose()
      empty.root.remove()
    }
  })

  test("loads more through the cursor callback", () => {
    const onLoadMore = mock(() => {})
    const { root, dispose } = mount({ trace, hasMore: true, onLoadMore })
    try {
      const button = root.querySelector("[data-agent-timeline-load-more]") as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onLoadMore).toHaveBeenCalledTimes(1)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders timestamped product plan events in time order", () => {
    const { root, dispose } = mount({ trace, planEvents: planTimelineEvents([plan]) })
    try {
      const events = root.querySelectorAll("[data-agent-timeline-plan-event]")
      expect(events).toHaveLength(3)
      expect(events[0]?.getAttribute("data-agent-timeline-plan-event-type")).toBe("plan.milestone")
      expect(events[1]?.getAttribute("data-agent-timeline-plan-event-type")).toBe("step.checkpoint")
      expect(events[2]?.getAttribute("data-agent-timeline-plan-event-type")).toBe("step.claim")
      expect(root.querySelector("[data-agent-timeline-plan-events]")?.textContent).toContain("Release")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("switches the timeline agent through an explicit selector", () => {
    const onSelectInstance = mock(() => {})
    const instances: RuntimeAgentInstance[] = [
      { id: "dsh:a", title: "Agent A", status: "running" },
      { id: "dsh:b", title: "Agent B", status: "idle" },
    ]
    const { root, dispose } = mount({ trace, instances, selectedInstanceID: "dsh:a", onSelectInstance })
    try {
      const selector = root.querySelector("[data-agent-timeline-agent]") as HTMLSelectElement | null
      expect(selector).not.toBeNull()
      if (selector) {
        selector.value = "dsh:b"
        selector.dispatchEvent(new Event("change", { bubbles: true }))
      }
      expect(onSelectInstance).toHaveBeenCalledWith(instances[1])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("offers merged family mode and labels the source agent", () => {
    const onToggleMergeAgents = mock(() => {})
    const instances: RuntimeAgentInstance[] = [
      { id: "dsh:a", title: "Agent A", status: "running" },
      { id: "dsh:b", title: "Agent B", status: "idle" },
    ]
    const mergedTrace: RuntimeTrace = {
      ...trace,
      events: [
        { type: "turn/start", seq: 1, time: 1, agentID: "dsh:a" },
        { type: "turn/start", seq: 2, time: 2, agentID: "dsh:b" },
      ],
    }
    const { root, dispose } = mount({
      trace: mergedTrace,
      instances,
      selectedInstanceID: "dsh:a",
      mergeAgents: true,
      onToggleMergeAgents,
    })
    try {
      expect(root.querySelector("[data-agent-timeline-merge-agents]")?.getAttribute("aria-pressed")).toBe("true")
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(2)
      expect(root.textContent ?? "").toContain("Agent A")
      expect(root.textContent ?? "").toContain("Agent B")
      const agentFilter = root.querySelector("[data-agent-timeline-agent-filter]") as HTMLSelectElement | null
      expect(agentFilter).not.toBeNull()
      if (agentFilter) {
        agentFilter.value = "dsh:b"
        agentFilter.dispatchEvent(new Event("change", { bubbles: true }))
      }
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(1)
      expect(root.querySelector("[data-agent-timeline-event]")?.textContent).toContain("Agent B")
      ;(root.querySelector("[data-agent-timeline-merge-agents]") as HTMLButtonElement | null)?.click()
      expect(onToggleMergeAgents).toHaveBeenCalledTimes(1)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders plan creation, attempts, evidence and verification in time order", () => {
    const richPlan: AgentTaskPlan = {
      ...plan,
      createdAt: 5,
      lifecycle: [
        { type: "paused", at: 35 },
        { type: "resumed", at: 38 },
      ],
      steps: [
        {
          ...plan.steps[0]!,
          attemptHistory: [
            { fence: 1, outcome: "failed", at: 40, error: "retry" },
            {
              fence: 2,
              outcome: "succeeded",
              at: 50,
              evidence: [{ evidenceId: "ev-1", kind: "command", exitCode: 0, at: 45 }],
            },
          ],
          verification: { passed: true, kind: "manual", detail: "verified", at: 60 },
        },
      ],
    }
    const events = planTimelineEvents([richPlan])
    expect(events.map((event) => event.type)).toEqual([
      "plan.created",
      "plan.milestone",
      "step.checkpoint",
      "step.claim",
      "plan.paused",
      "plan.resumed",
      "step.attempt",
      "step.evidence",
      "step.attempt",
      "step.verification",
    ])
  })

  test("adds Agent start and finish only from real instance timestamps", () => {
    const events = planTimelineEvents([plan], [
      { id: "dsh:a", status: "running", startedAt: 40, title: "worker" },
      { id: "dsh:b", status: "idle", startedAt: 41, finishedAt: 70, agent: "reviewer" },
    ])
    expect(events.filter((event) => event.agentID === "dsh:a").map((event) => event.type)).toEqual([
      "agent.started",
    ])
    expect(events.filter((event) => event.agentID === "dsh:b").map((event) => event.type)).toEqual([
      "agent.started",
      "agent.finished",
    ])
    const { root, dispose } = mount({ trace, planEvents: events, instances: [
      { id: "dsh:a", status: "running", startedAt: 40, title: "worker" },
      { id: "dsh:b", status: "idle", startedAt: 41, finishedAt: 70, agent: "reviewer" },
    ] })
    try {
      expect(root.querySelector('[data-agent-timeline-plan-event-type="agent.started"]')?.textContent).toContain("Agent 启动")
      expect(root.querySelector('[data-agent-timeline-plan-event-type="agent.finished"]')?.textContent).toContain("Agent 完成")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders a long trace session without dropping events", () => {
    const events = Array.from({ length: 2000 }, (_, index) => ({
      type: "step/start",
      seq: index,
      time: index,
      data: { turn: 1, step: index },
    }))
    const { root, dispose } = mount({ trace: { ...trace, events } })
    try {
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(2000)
      const select = root.querySelector("[data-agent-timeline-filter] select") as HTMLSelectElement | null
      expect(select).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })
})
