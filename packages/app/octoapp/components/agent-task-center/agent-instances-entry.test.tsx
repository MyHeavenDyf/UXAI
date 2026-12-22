import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, type JSX } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan } from "../../context/agent-task"
import type { RuntimeAgentInstances, RuntimeTrace } from "../../utils/runtime-composition"
import { openWorkbenchStep } from "./workbench-link"

// Bun's default JSX transform is React's; compile the two Solid views used by
// the titlebar entry exactly like the other task-center DOM tests.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-instances-entry-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-(?:instances-entry|topology|inspector|timeline|dag|deliverables|usage)\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

// The real popover is a Kobalte portal; its trigger/panel composition is what
// this test verifies. Mount the trigger and panel directly so the view can be
// rendered in happy-dom without the UI package's JSX transform.
mock.module("@opencode-ai/ui/popover", () => ({
  Popover: (props: { trigger?: JSX.Element; children?: JSX.Element }): JSX.Element => [props.trigger, props.children],
}))

const { AgentInstancesEntry, AgentInstancesEntryView, workbenchReaders } = await import("./agent-instances-entry")

const instances: RuntimeAgentInstances = {
  rootID: "dsh:root",
  requestedID: "dsh:root",
  instances: [
    {
      id: "dsh:root",
      productSessionID: "ses_owner",
      preset: "octo-passthrough",
      status: "idle",
      live: true,
      cwd: "/tmp/workspace",
      delegationDepth: 0,
    },
    {
      id: "dsh:a",
      productSessionID: "ses_a",
      parentInstanceID: "dsh:root",
      preset: "octo_make",
      agent: "octo_make",
      status: "running",
    },
    {
      id: "dsh:b",
      productSessionID: "ses_b",
      parentInstanceID: "dsh:root",
      preset: "octo_make",
      agent: "octo_make",
      status: "waiting_tool",
    },
    {
      id: "dsh:g",
      productSessionID: "ses_g",
      parentInstanceID: "dsh:a",
      preset: "octo_make",
      status: "succeeded",
    },
  ],
}

const trace: RuntimeTrace = {
  sessionID: "ses_a",
  dshSessionID: "dsh:a",
  fromSeq: 0,
  limit: 500,
  events: [
    { type: "turn/start", seq: 4, time: 1, data: { turn: 1 } },
    { type: "tool/call", seq: 5, time: 2, data: { callId: "call-1", name: "bash" } },
  ],
  messages: [{ id: "message-1", role: "assistant", seq: 1, time: 1, text: "done" }],
  trace: {
    turns: [
      {
        turn: 1,
        steps: [
          {
            turn: 1,
            step: 1,
            assistantSeqs: [1],
            attempts: [{ seq: 1, usage: { outputTokens: 3 } }],
            toolCallIds: ["call-1"],
          },
        ],
      },
    ],
    toolCalls: [{ callId: "call-1", name: "bash", arguments: "ls", output: "ok" }],
  },
  nextFromSeq: 7,
  hasMore: true,
}

const plan: AgentTaskPlan = {
  planId: "plan-1",
  title: "Release",
  sessionID: "ses_owner",
  acceptance: "pending",
  milestones: [],
  counts: { queued: 0, running: 1, succeeded: 0, failed: 0, cancelled: 0 },
  steps: [
    {
      stepId: "build",
      taskId: "task:build",
      spec: { id: "build", title: "build" },
      status: "running",
      blocked: false,
      attempts: 2,
      maxAttempts: 3,
      verificationRequired: true,
      checkpoints: [{ at: 1 }],
      verification: { passed: true, kind: "manual", detail: "verified", evidence: "ev-1", approver: "alice" },
      result: { files: ["dist/app.zip"] },
      resumeBlocked: false,
      workerSessionID: "ses_a",
    },
  ],
}

const waitFor = async (check: () => boolean, timeout = 2000) => {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await Bun.sleep(10)
  return check()
}

const mount = (input: { count: number; instances?: RuntimeAgentInstances }) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(
    () =>
      createComponent(AgentInstancesEntryView, {
        count: input.count,
        label: "Agents",
        title: "Agent topology",
        sessionID: "ses_owner",
        instances: input.instances,
      }),
    root,
  )
  return { root, dispose }
}

describe("agent instances titlebar entry", () => {
  test("renders the trigger count and the no-plan instance tree", () => {
    const { root, dispose } = mount({ count: instances.instances.length, instances })
    try {
      const entry = root.querySelector("[data-agent-instances-entry]")
      expect(entry).not.toBeNull()
      expect(entry?.textContent).toContain("Agents")
      expect(entry?.textContent).toContain("4")
      expect(root.querySelector("[data-agent-instances-panel]")).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(4)
      expect(root.querySelector('[data-agent-topology-node="instance:dsh:g"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("stays hidden when the session has no instances", () => {
    const { root, dispose } = mount({ count: 0, instances: { requestedID: "dsh:root", instances: [] } })
    try {
      expect(root.querySelector("[data-agent-instances-entry]")).toBeNull()
      expect(root.textContent).toBe("")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("opens the Inspector from a topology node and renders the backend trace", async () => {
    const traceFor = mock(async (_sessionID: string, fromSeq?: number) =>
      fromSeq === undefined
        ? trace
        : {
            ...trace,
            events: [{ type: "assistant/message", seq: 8, time: 5, data: { turn: 1, step: 1 } }],
            nextFromSeq: 9,
            hasMore: false,
          },
    )
    const plansFor = mock(async () => ({ items: [plan] }))
    const usageFor = mock(async () => ({
      usage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40 },
      stats: { turns: 2, steps: 3, llmMs: 1500, toolMs: 500, ttftMs: 400, ttftSteps: 2, decodeMs: 0, decodeTokens: 100 },
    }))
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          plansFor,
          usageFor,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      expect(inspect).not.toBeNull()
      inspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      expect(root.querySelector("[data-agent-workbench-body]")).not.toBeNull()
      expect(traceFor).toHaveBeenCalledWith("ses_a")
      expect(await waitFor(() => root.querySelector('[data-agent-inspector-turn="1"]') !== null)).toBe(true)
      expect(root.querySelector('[data-agent-inspector-turn="1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-tool-call="call-1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-message="message-1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-attempt="1:1:1"]')).not.toBeNull()
      expect(plansFor).toHaveBeenCalledWith(["ses_owner", "ses_a"], "/tmp/workspace")
      expect(await waitFor(() => root.querySelector('[data-agent-inspector-plan-step="build"]') !== null)).toBe(true)
      const timelineTab = root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null
      expect(timelineTab).not.toBeNull()
      timelineTab?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-timeline]") !== null)).toBe(true)
      expect(root.querySelector('[data-agent-timeline-type="turn/start"]')).not.toBeNull()
      expect(root.querySelector("[data-agent-timeline-plan-event]")).not.toBeNull()
      const loadMore = root.querySelector("[data-agent-timeline-load-more]") as HTMLButtonElement | null
      expect(loadMore).not.toBeNull()
      loadMore?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-event="8"]') !== null)).toBe(true)
      expect(traceFor).toHaveBeenCalledWith("ses_a", 7, 500)
      const dagTab = root.querySelector('[data-agent-inspector-tab="dag"]') as HTMLButtonElement | null
      dagTab?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-dag-node="build"]') !== null)).toBe(true)
      const dagInspect = root.querySelector(
        '[data-agent-dag-node="build"] [data-agent-dag-inspect]',
      ) as HTMLButtonElement | null
      expect(dagInspect).not.toBeNull()
      dagInspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      expect(root.querySelector('[data-agent-inspector-tab="inspector"]')?.getAttribute("aria-selected")).toBe("true")
      const deliverablesTab = root.querySelector(
        '[data-agent-inspector-tab="deliverables"]',
      ) as HTMLButtonElement | null
      deliverablesTab?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-deliverable="build"]') !== null)).toBe(true)
      expect(root.querySelector("[data-agent-deliverable-result]")?.textContent).toContain("dist/app.zip")
      expect(root.querySelector("[data-agent-deliverable-approver]")?.textContent).toContain("alice")
      const usageTab = root.querySelector('[data-agent-inspector-tab="usage"]') as HTMLButtonElement | null
      usageTab?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-usage]") !== null)).toBe(true)
      expect(usageFor).toHaveBeenCalledWith("a")
      // M12-1-4: the Usage read starts when the Usage tab becomes visible.
      expect(await waitFor(() => (root.querySelector("[data-agent-usage-input]")?.textContent ?? "").includes("10"))).toBe(true)
      expect(root.querySelector("[data-agent-usage-reasoning]")?.textContent).toContain("未知")
      const inspectorTab = root.querySelector('[data-agent-inspector-tab="inspector"]') as HTMLButtonElement | null
      inspectorTab?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      expect(root.querySelector('[data-agent-inspector-turn="1"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("mounts in the titlebar without a SyncProvider", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntry, {
          sessionID: "ses_owner",
          instances,
          language: { t: (key: string) => key },
          onOpenSession: () => {},
        }),
      root,
    )
    try {
      expect(root.querySelector("[data-agent-instances-entry]")).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(4)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders the workbench inline when embedded", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntry, {
          sessionID: "ses_owner",
          instances,
          language: { t: (key: string) => key },
          onOpenSession: () => {},
          embedded: true,
        }),
      root,
    )
    try {
      expect(root.querySelector("[data-agent-instances-panel]")).not.toBeNull()
      expect(root.querySelector("[data-agent-instances-entry]")).toBeNull()
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(4)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("polls the timeline cursor while the timeline tab is visible", async () => {
    const traceFor = mock(async (_sessionID: string, fromSeq?: number) =>
      fromSeq === undefined
        ? trace
        : {
            ...trace,
            events: [{ type: "assistant/message", seq: 8, time: 5, data: { turn: 1, step: 1 } }],
            nextFromSeq: 9,
            hasMore: false,
          },
    )
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          timelinePollMs: 20,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      const timelineTab = root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null
      timelineTab?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-event="8"]') !== null)).toBe(true)
      expect(traceFor).toHaveBeenCalledWith("ses_a", 7, 500)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("an SSE trigger refreshes the timeline from its durable cursor", async () => {
    const traceFor = mock(async (_sessionID: string, fromSeq?: number) =>
      fromSeq === undefined
        ? trace
        : {
            ...trace,
            events: [{ type: "assistant/message", seq: 9, time: 5, data: { turn: 1, step: 1 } }],
            nextFromSeq: 10,
            hasMore: false,
          },
    )
    let trigger: (() => void) | undefined
    let streamSignal: AbortSignal | undefined
    const eventsFor = mock((_sessionID: string, onEvent: () => void, signal: AbortSignal) => {
      trigger = onEvent
      streamSignal = signal
      return new Promise<void>(() => {})
    })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          eventsFor,
          timelinePollMs: 100000,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      const timelineTab = root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null
      timelineTab?.click()
      expect(await waitFor(() => eventsFor.mock.calls.length > 0)).toBe(true)
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-event="5"]') !== null)).toBe(true)
      expect(eventsFor).toHaveBeenCalledWith("ses_a", expect.any(Function), expect.any(AbortSignal))
      expect(trigger).toBeDefined()
      trigger?.()
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-event="9"]') !== null)).toBe(true)
      expect(traceFor).toHaveBeenCalledWith("ses_a", 7, 500)
    } finally {
      dispose()
      root.remove()
      expect(streamSignal?.aborted).toBe(true)
    }
  })

  test("merges family traces when All agents is enabled", async () => {
    const traceFor = mock(async (sessionID: string, fromSeq?: number) => {
      if (fromSeq !== undefined) return { ...trace, sessionID, events: [], nextFromSeq: 7, hasMore: false }
      if (sessionID === "ses_b") {
        return {
          ...trace,
          sessionID,
          events: [{ type: "assistant/message", seq: 1, time: 5, data: { turn: 1, step: 1 } }],
          nextFromSeq: 2,
          hasMore: false,
        }
      }
      return { ...trace, sessionID }
    })
    const eventsFor = mock((_sessionID: string, _onEvent: () => void, _signal: AbortSignal) => new Promise<void>(() => {}))
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          eventsFor,
          timelinePollMs: 100000,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      const timelineTab = root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null
      timelineTab?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-timeline-merge-agents]") !== null)).toBe(true)
      const merge = root.querySelector("[data-agent-timeline-merge-agents]") as HTMLButtonElement | null
      merge?.click()
      expect(
        await waitFor(
          () => root.querySelector("[data-agent-timeline-merge-agents]")?.getAttribute("aria-pressed") === "true",
        ),
      ).toBe(true)
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-type="assistant/message"]') !== null)).toBe(true)
      expect(traceFor.mock.calls.some((call) => call[0] === "ses_b")).toBe(true)
      expect(await waitFor(() => eventsFor.mock.calls.some((call) => call[0] === "ses_b"))).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("keeps workbench scroll position per tab", async () => {
    const traceFor = mock(async () => trace)
    const plansFor = mock(async () => ({ items: [plan] }))
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          plansFor,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-workbench-body]") !== null)).toBe(true)
      const body = root.querySelector("[data-agent-workbench-body]") as HTMLDivElement
      const dagTab = root.querySelector('[data-agent-inspector-tab="dag"]') as HTMLButtonElement
      const inspectorTab = root.querySelector('[data-agent-inspector-tab="inspector"]') as HTMLButtonElement
      body.scrollTop = 120
      body.dispatchEvent(new Event("scroll"))
      dagTab.click()
      body.scrollTop = 0
      inspectorTab.click()
      expect(await waitFor(() => body.scrollTop === 120)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12-1-1 the formal entry forwards timeline cursor parameters and id lookups", async () => {
    const trace = mock(async () => trace)
    const agentTask = mock(async () => plan)
    const readers = workbenchReaders({
      trace,
      events: mock(async () => {}),
      agentTasks: mock(async () => ({ items: [plan] })),
      agentTask,
      usage: mock(async () => ({ usage: null })),
      projection: mock(async () => ({ unit: "sessionStats", value: {} })),
      approveTaskStep: mock(async () => ({ ok: true, plan })),
      fileContent: mock(async () => ({ type: "text", content: "" })),
    } as never)
    await readers.traceFor("ses_a", 7, 500)
    expect(trace).toHaveBeenCalledWith("ses_a", 7, 500)
    await readers.planFor("plan-1", "/tmp/workspace")
    expect(agentTask).toHaveBeenCalledWith("plan-1", "/tmp/workspace")
  })

  test("M12-1-3 merged timeline keeps per-source state and retries a failed source", async () => {
    let bDown = true
    const traceFor = mock(async (sessionID: string, fromSeq?: number) => {
      if (sessionID === "ses_b") {
        if (bDown) throw new Error("source down")
        return { ...trace, sessionID, events: [], nextFromSeq: 7, hasMore: false }
      }
      if (fromSeq !== undefined) {
        return { ...trace, events: [{ type: "assistant/message", seq: 8, time: 5, data: {} }], nextFromSeq: 9, hasMore: false }
      }
      return { ...trace, hasMore: true }
    })
    const eventsFor = mock(
      (_sessionID: string, _onEvent: () => void, _signal: AbortSignal) => new Promise<void>(() => {}),
    )
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          eventsFor,
          timelinePollMs: 100000,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-inspector]") !== null)).toBe(true)
      const timelineTab = root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null
      timelineTab?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-timeline-merge-agents]") !== null)).toBe(true)
      ;(root.querySelector("[data-agent-timeline-merge-agents]") as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-timeline-source-error]") === null)).toBe(true)
      expect(await waitFor(() => root.querySelector("[data-agent-timeline-synced]") !== null)).toBe(true)
      expect(root.querySelector("[data-agent-timeline-synced]")?.textContent).toContain("3/4")
      const failed = root.querySelector('[data-agent-timeline-source-error="dsh:b"]')
      expect(failed).not.toBeNull()
      expect(failed?.textContent).toContain("source down")
      bDown = false
      ;(root.querySelector('[data-agent-timeline-source-retry="dsh:b"]') as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-source-error="dsh:b"]') === null)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("opens the DAG and selects a step when a plan card requests it", async () => {
    const plansFor = mock(async () => ({ items: [plan] }))
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          plansFor,
        }),
      root,
    )
    try {
      openWorkbenchStep("plan-1", "build")
      expect(await waitFor(() => root.querySelector('[data-agent-dag-node="build"]') !== null)).toBe(true)
      expect(root.querySelector('[data-agent-dag-node="build"]')?.getAttribute("data-agent-dag-selected")).toBe("true")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12.1-1-1 an idle timeline cursor is not a stall and later events still arrive", async () => {
    let fresh = false
    let polls = 0
    const traceFor = mock(async (sessionID: string, fromSeq?: number) => {
      if (fromSeq === undefined) return { ...trace, sessionID, events: [], nextFromSeq: 5, hasMore: false }
      polls += 1
      return fresh
        ? {
            ...trace,
            sessionID,
            events: [{ type: "assistant/message", seq: 5, time: 3, data: { turn: 1, step: 1 } }],
            nextFromSeq: 6,
            hasMore: false,
          }
        : { ...trace, sessionID, events: [], nextFromSeq: fromSeq, hasMore: false }
    })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          timelinePollMs: 20,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-inspector-tab="timeline"]') !== null)).toBe(true)
      ;(root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => polls >= 2)).toBe(true)
      expect(root.querySelector("[data-agent-timeline-stalled]")).toBeNull()
      fresh = true
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-event="5"]') !== null)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12.1-1-2 a caught-up merged source still reads new events incrementally", async () => {
    const callbacks = new Map<string, () => void>()
    const calls: Array<{ sessionID: string; fromSeq: number | undefined }> = []
    let fresh = false
    const traceFor = mock(async (sessionID: string, fromSeq?: number) => {
      calls.push({ sessionID, fromSeq })
      if (fromSeq === undefined) {
        return {
          ...trace,
          sessionID,
          events: [{ type: "turn/start", seq: 1, time: 1, data: {} }],
          nextFromSeq: 2,
          hasMore: false,
        }
      }
      if (sessionID === "ses_a" && fresh) {
        return {
          ...trace,
          sessionID,
          events: [{ type: "assistant/message", seq: 2, time: 9, data: { turn: 1, step: 1 } }],
          nextFromSeq: 3,
          hasMore: false,
        }
      }
      return { ...trace, sessionID, events: [], nextFromSeq: fromSeq, hasMore: false }
    })
    const eventsFor = mock(async (sessionID: string, onEvent: () => void) => {
      callbacks.set(sessionID, onEvent)
    })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          traceFor,
          eventsFor,
          timelinePollMs: 100000,
        }),
      root,
    )
    try {
      const inspect = root.querySelector(
        '[data-agent-topology-node="instance:dsh:a"] [data-agent-topology-inspect]',
      ) as HTMLButtonElement | null
      inspect?.click()
      expect(await waitFor(() => root.querySelector('[data-agent-inspector-tab="timeline"]') !== null)).toBe(true)
      ;(root.querySelector('[data-agent-inspector-tab="timeline"]') as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-timeline-merge-agents]") !== null)).toBe(true)
      ;(root.querySelector("[data-agent-timeline-merge-agents]") as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-timeline-synced]") !== null)).toBe(true)
      expect(await waitFor(() => callbacks.size >= 4)).toBe(true)
      const before = calls.filter((call) => call.sessionID === "ses_b" && call.fromSeq !== undefined).length
      fresh = true
      callbacks.get("ses_a")?.()
      expect(await waitFor(() => root.querySelector('[data-agent-timeline-event="2"]') !== null)).toBe(true)
      expect(calls.some((call) => call.sessionID === "ses_a" && call.fromSeq === 2)).toBe(true)
      expect(calls.filter((call) => call.sessionID === "ses_b" && call.fromSeq !== undefined).length).toBe(before)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12.1-0-1 sign-off uses the plan shown in the panel, including an id-only plan", async () => {
    const outside: AgentTaskPlan = {
      ...plan,
      planId: "plan-outside",
      title: "Outside",
      steps: [
        {
          stepId: "build",
          taskId: "task:outside:build",
          spec: { id: "build", title: "build" },
          status: "succeeded",
          blocked: false,
          attempts: 3,
          maxAttempts: 3,
          verificationRequired: true,
          checkpoints: [],
          result: { files: ["out.html"] },
          resumeBlocked: false,
        },
      ],
    }
    const approveFor = mock(async () => {})
    const fileFor = mock(async () => ({ type: "text" as const, content: "v1" }))
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntryView, {
          count: instances.instances.length,
          label: "Agents",
          title: "Agent topology",
          sessionID: "ses_owner",
          instances,
          plansFor: mock(async () => ({ items: [] })),
          planFor: mock(async () => outside),
          approveFor,
          fileFor,
        }),
      root,
    )
    try {
      openWorkbenchStep("plan-outside", "build")
      expect(await waitFor(() => root.querySelector('[data-agent-inspector-tab="deliverables"]') !== null)).toBe(true)
      ;(root.querySelector('[data-agent-inspector-tab="deliverables"]') as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => root.querySelector("[data-agent-deliverable-sign-off]") !== null)).toBe(true)
      ;(root.querySelector("[data-agent-deliverable-sign-off]") as HTMLButtonElement | null)?.click()
      const detail = root.querySelector("[data-agent-deliverable-sign-off-detail]") as HTMLTextAreaElement | null
      detail!.value = "looks good"
      detail!.dispatchEvent(new Event("input", { bubbles: true }))
      ;(root.querySelector("[data-agent-deliverable-sign-off-confirm]") as HTMLButtonElement | null)?.click()
      expect(await waitFor(() => approveFor.mock.calls.length > 0)).toBe(true)
      const args = approveFor.mock.calls[0] as unknown as [string, string, boolean, string, Record<string, string>?, string?, number?]
      expect(args[0]).toBe("plan-outside")
      expect(args[4]?.["out.html"]).toBeTruthy()
      expect(args[6]).toBe(3)
    } finally {
      dispose()
      root.remove()
    }
  })
})
