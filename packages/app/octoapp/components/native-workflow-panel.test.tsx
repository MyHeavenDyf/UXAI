import { afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { RuntimeTrace } from "@/utils/runtime-composition"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-workflow-panel-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const workflowTrace = (events: RuntimeTrace["events"], toolCalls: RuntimeTrace["trace"]["toolCalls"] = []): RuntimeTrace => ({
  sessionID: "ses_1",
  dshSessionID: "dsh_1",
  fromSeq: 0,
  limit: 1000,
  events,
  messages: [],
  trace: { turns: [], toolCalls },
  nextFromSeq: 0,
  hasMore: false,
})

const liveTrace = workflowTrace(
  [
    { type: "tool-workflow/run-start", seq: 1, time: 1000, data: { runId: "run-1", name: "audit" } },
    {
      type: "tool-workflow/agent-start",
      seq: 2,
      time: 1100,
      data: { runId: "run-1", seq: 1, label: "Scan A", phase: "scan", childId: "child-1" },
    },
    { type: "tool-workflow/agent-end", seq: 3, time: 1200, data: { runId: "run-1", seq: 1, outcome: "completed" } },
    { type: "tool-workflow/run-end", seq: 4, time: 1300, data: { runId: "run-1", stopReason: "completed" } },
  ],
  [
    {
      callId: "call-1",
      name: "workflow",
      arguments: JSON.stringify({ meta: { name: "audit", description: "audit the tree" } }),
      callSeq: 0,
      resultSeq: 5,
      output:
        'workflow "audit" started in the background as job job_123. Its return value arrives with the completion notice; check on it with job_output, stop it with job_kill.',
    },
  ],
)

let traceResult: RuntimeTrace = liveTrace
let tracePages = new Map<number, RuntimeTrace>()
const traceCalls: Array<{ sessionID: string; limit: number; beforeSeq?: number }> = []
const eventsCalls: Array<{ sessionID: string; signal?: AbortSignal }> = []

const fakeComposition = {
  workflowTrace: async (sessionID: string, limit: number, beforeSeq?: number) => {
    traceCalls.push({ sessionID, limit, ...(beforeSeq === undefined ? {} : { beforeSeq }) })
    return beforeSeq === undefined ? traceResult : (tracePages.get(beforeSeq) ?? workflowTrace([]))
  },
  agentInstances: async () => ({
    requestedID: "dsh_1",
    instances: [{ id: "dsh:child-1", productSessionID: "child-1" }],
  }),
  events: (sessionID: string, _onEvent: (event?: string, data?: unknown) => void, signal?: AbortSignal) => {
    eventsCalls.push({ sessionID, signal })
    return new Promise<void>((resolve) => {
      signal?.addEventListener("abort", () => resolve(), { once: true })
    })
  },
}

if (process.env.OCTO_M15_WORKFLOW_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    useRuntimeComposition: () => fakeComposition,
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string, params?: Record<string, string | number>) =>
        params ? `${key}:${Object.values(params).join(",")}` : key,
    }),
  }))
  mock.module("@opencode-ai/ui/icon", () => ({
    // Imperative DOM: JSX inside a mock.module callback is compiled in React
    // mode and throws "React is not defined" (M16 environment note).
    Icon: () => {
      const span = document.createElement("span")
      span.setAttribute("data-test-icon", "")
      return span
    },
  }))
}

const { NativeWorkflowPanel } = await import("./native-workflow-panel")

afterEach(() => {
  traceResult = liveTrace
  tracePages = new Map()
  traceCalls.length = 0
  eventsCalls.length = 0
})

describe("M15 native workflow panel", () => {
  const skip = process.env.OCTO_M15_WORKFLOW_UI_TEST ? test : test.skip

  skip("renders a durable run, its background job id, phase, agents and child session", async () => {
    const opened: string[] = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeWorkflowPanel, { sessionID: "ses_1", hasWorkflow: true, onOpenSession: (id) => opened.push(id) }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (root.querySelector("[data-native-workflow-count]")?.textContent?.includes("1")) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-workflow-panel]")).not.toBeNull()
      expect(root.querySelector("[data-native-workflow-count]")?.textContent).toContain("native.workflow.count:1")

      const toggle = root.querySelector("[data-native-workflow-toggle]") as HTMLButtonElement | null
      expect(toggle).not.toBeNull()
      toggle?.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector('[data-workflow-run="run-1"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const run = root.querySelector('[data-workflow-run="run-1"]')
      expect(run).not.toBeNull()
      expect(run?.textContent).toContain("audit")
      expect(run?.textContent).toContain("native.workflow.status.completed")
      expect(run?.textContent).toContain("native.workflow.background")
      expect(run?.textContent).toContain("native.workflow.job: job_123")
      expect(run?.textContent).toContain("scan")
      expect(run?.textContent).toContain("Scan A")
      expect(run?.textContent).toContain("native.workflow.agent.completed")
      expect(root.textContent).toContain("native.workflow.readonly")

      const open = root.querySelector("[data-workflow-open-session]") as HTMLButtonElement | null
      expect(open).not.toBeNull()
      open?.click()
      for (let attempt = 0; attempt < 80 && opened.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(opened).toEqual(["child-1"])
      expect(traceCalls).toEqual([{ sessionID: "ses_1", limit: 5000 }])
      expect(eventsCalls[0]?.signal?.aborted).toBe(false)
    } finally {
      dispose()
      root.remove()
    }
    expect(eventsCalls[0]?.signal?.aborted).toBe(true)
  })

  skip("does not render a panel when the session has no durable workflow events", async () => {
    traceResult = workflowTrace([])
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeWorkflowPanel, { sessionID: "ses_1" }), root)
    try {
      for (let attempt = 0; attempt < 80 && eventsCalls.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(root.querySelector("[data-native-workflow-panel]")).toBeNull()
      expect(root.textContent).not.toContain("audit")
      expect(traceCalls).toEqual([])
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("loads older workflow history and fills a tail-only terminal event", async () => {
    traceResult = {
      ...workflowTrace([
        { type: "tool-workflow/run-end", seq: 10, time: 2000, data: { runId: "run-tail", stopReason: "completed" } },
      ]),
      fromSeq: 10,
      hasMore: true,
    }
    tracePages.set(10, {
      ...workflowTrace([
        { type: "tool-workflow/run-start", seq: 9, time: 1000, data: { runId: "run-tail", name: "tail" } },
      ]),
      fromSeq: 0,
      hasMore: false,
    })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeWorkflowPanel, { sessionID: "ses_1", hasWorkflow: true }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-native-workflow-count]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const toggle = root.querySelector("[data-native-workflow-toggle]") as HTMLButtonElement | null
      toggle?.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector('[data-workflow-run="run-tail"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const run = root.querySelector('[data-workflow-run="run-tail"]')
      expect(run?.querySelector("[data-workflow-run-name]")?.textContent).toBe("run-tail")
      expect(run?.querySelector("[data-workflow-run-incomplete]")).not.toBeNull()
      const loadOlder = root.querySelector("[data-workflow-load-older]") as HTMLButtonElement | null
      expect(loadOlder).not.toBeNull()

      loadOlder!.click()
      for (let attempt = 0; attempt < 80 && traceCalls.length < 2; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      for (let attempt = 0; attempt < 80 && root.querySelector("[data-workflow-run-incomplete]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const merged = root.querySelector('[data-workflow-run="run-tail"]')
      expect(merged?.querySelector("[data-workflow-run-name]")?.textContent).toBe("tail")
      expect(merged?.querySelector("[data-workflow-run-incomplete]")).toBeNull()
      expect(root.querySelector("[data-workflow-incomplete]")).toBeNull()
      expect(traceCalls).toEqual([
        { sessionID: "ses_1", limit: 5000 },
        { sessionID: "ses_1", limit: 5000, beforeSeq: 10 },
      ])
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("shows the read-only hint while the session does not mount the workflow tool", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeWorkflowPanel, { sessionID: "ses_1", hasWorkflow: true, toolAvailable: false }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-workflow-unavailable]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      // C02: the hint is visible without expanding the panel.
      expect(root.querySelector("[data-workflow-unavailable]")?.textContent).toContain("native.workflow.unavailable")
    } finally {
      dispose()
      root.remove()
    }
  })
})
