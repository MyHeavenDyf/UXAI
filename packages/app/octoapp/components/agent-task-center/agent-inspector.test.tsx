import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan } from "../../context/agent-task"
import type { RuntimeAgentInstance, RuntimeTrace } from "../../utils/runtime-composition"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-inspector-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-inspector\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { AgentInspector } = await import("./agent-inspector")

const instance: RuntimeAgentInstance = {
  id: "dsh:a",
  productSessionID: "ses_a",
  preset: "octo_make",
  agent: "octo_make",
  status: "waiting_tool",
  live: true,
  provider: "octo-m10",
  model: "m10-model",
  goal: { objective: "ship the inspector", phase: "active" },
  currentTask: { id: "task-1", subject: "build", status: "in_progress" },
  currentStep: { turn: 1, step: 1 },
}

const trace: RuntimeTrace = {
  sessionID: "ses_a",
  dshSessionID: "dsh:a",
  fromSeq: 0,
  limit: 500,
  events: [
    {
      type: "request/header",
      seq: 10,
      time: 10,
      data: { header: { config: { provider: "octo-m10", model: "model-a" } } },
    },
    {
      type: "request/header",
      seq: 11,
      time: 11,
      data: { header: { config: { provider: "octo-m10", model: "model-b" } } },
    },
  ],
  messages: [
    { id: "message-1", role: "user", seq: 1, time: 1, text: "probe" },
    {
      id: "tool-message-1",
      role: "tool",
      seq: 2,
      time: 2,
      text: "",
      tool: { callId: "call-1", name: "bash", arguments: "ls", output: "ok" },
    },
  ],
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
    toolCalls: [{ callId: "call-1", name: "bash", arguments: "ls", output: "ok", isError: false }],
  },
  nextFromSeq: 3,
  hasMore: false,
}

const plan: AgentTaskPlan = {
  planId: "plan-1",
  title: "Release",
  sessionID: "ses_owner",
  acceptance: "pending",
  phase: "running",
  recoveryEpoch: 2,
  autoContinue: "submitted",
  waiting: { reason: "rate-limit", retryAt: 123, count: 4 },
  blocked: { reason: "route-unknown", at: 456 },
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
      lastError: "retry",
      state: "recovering",
      resumeBlocked: true,
      effectOutcome: "unknown",
      checkpoints: [{ at: 1, note: "checkpoint" }],
      attemptHistory: [
        {
          fence: 1,
          outcome: "failed",
          at: 1,
          error: "retry",
          evidence: [{ evidenceId: "ev-attempt-1", kind: "tool" }],
          checkpoints: [{ at: 1, note: "attempt checkpoint" }],
        },
        { fence: 2, outcome: "succeeded", at: 2 },
      ],
      verification: { passed: true, kind: "manual", detail: "verified", evidence: "ev-1", evidenceId: "evidence-1" },
      workerSessionID: "ses_a",
    },
  ],
}

const mount = (props: Partial<Parameters<typeof AgentInspector>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(
    () => createComponent(AgentInspector, { instance, ...props }),
    root,
  )
  return { root, dispose }
}

describe("agent inspector", () => {
  test("C22 shows the detailed stack only on demand, redacted and without a response body", async () => {
    globalThis.localStorage?.setItem(
      "octo:insight:error-beacons",
      JSON.stringify([
        {
          ts: 1,
          type: "uncaught",
          message: "boom with token=abcd1234",
          stack: "at a\nat b sk-live-abcdefgh12345",
          body: "secret response body",
        },
      ]),
    )
    const { root, dispose } = mount({ instance, plans: [plan] })
    try {
      expect(root.querySelector("[data-agent-inspector-stack]")).toBeNull()
      const toggle = root.querySelector("[data-agent-inspector-stack-toggle]") as HTMLButtonElement | null
      expect(toggle?.textContent).toContain("查看详细堆栈")
      toggle?.click()
      await Promise.resolve()
      const stack = root.querySelector("[data-agent-inspector-stack]")?.textContent ?? ""
      expect(stack).toContain("uncaught")
      expect(stack).toContain("token=***")
      expect(stack).toContain("sk-***")
      expect(stack).not.toContain("abcd1234")
      expect(stack).not.toContain("sk-live-abcdefgh12345")
      // A response body could carry message text, so it is never shown.
      expect(stack).not.toContain("secret response body")
      expect(toggle?.textContent).toContain("收起详细堆栈")
    } finally {
      dispose()
      root.remove()
      globalThis.localStorage?.removeItem("octo:insight:error-beacons")
    }
  })

  test("C22 shows a redacted failure reason and a copyable diagnostic id", () => {
    const { root, dispose } = mount({
      instance: {
        ...instance,
        teamFailure: "tool failed with api_key=abcd1234 and sk-live-abcdefgh12345",
      },
      plans: [plan],
    })
    try {
      const failure = root.querySelector("[data-agent-inspector-failure]")?.textContent ?? ""
      expect(failure).toContain("失败原因")
      expect(failure).toContain("api_key=***")
      expect(failure).toContain("sk-***")
      expect(failure).not.toContain("abcd1234")
      expect(failure).not.toContain("sk-live-abcdefgh12345")

      const diagnostic = root.querySelector("[data-agent-inspector-diagnostic]")?.textContent ?? ""
      expect(diagnostic).toContain("octo-diag/v1")
      expect(diagnostic).toContain(`instance=${instance.id}`)
      // The id carries ids and state only — never message text or credentials.
      expect(diagnostic).not.toContain("sk-live")
      expect(diagnostic).not.toContain("api_key")
      expect(diagnostic).not.toContain("tool failed")

      const copy = root.querySelector("[data-agent-inspector-copy-diagnostic]") as HTMLButtonElement | null
      expect(copy).not.toBeNull()
      copy?.click()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("C22 names the last step that really succeeded", () => {
    const { root, dispose } = mount({ plans: [plan] })
    try {
      const row = root.querySelector("[data-agent-inspector-last-succeeded]")
      expect(row?.textContent).toContain("最近成功步骤")
      expect(row?.textContent).toContain("build")
      expect(row?.textContent).toContain(new Date(2).toISOString())
    } finally {
      dispose()
      root.remove()
    }
  })

  test("renders backend turns, tool calls and messages", () => {
    const { root, dispose } = mount({ trace, plans: [plan] })
    try {
      expect(root.querySelector("[data-agent-inspector-instance]")).not.toBeNull()
      expect(root.querySelector("[data-agent-inspector-model]")?.textContent).toContain("octo-m10")
      expect(root.querySelector("[data-agent-inspector-goal]")?.textContent).toContain("ship the inspector")
      expect(root.querySelector("[data-agent-inspector-task]")?.textContent).toContain("build")
      expect(root.querySelector("[data-agent-inspector-current-step]")).not.toBeNull()
      expect(root.querySelector("[data-agent-inspector-waiting]")).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-turn="1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-attempt="1:1:1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-step="1:1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-tool-call="call-1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-message="message-1"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-inspector-plan-step="build"]')).not.toBeNull()
      expect(root.querySelector("[data-agent-inspector-phase]")?.textContent).toContain("running")
      expect(root.querySelector("[data-agent-inspector-recovery-epoch]")?.textContent).toContain("2")
      expect(root.querySelector("[data-agent-inspector-auto-continue]")?.textContent).toContain("submitted")
      expect(root.querySelector("[data-agent-inspector-plan-waiting]")?.textContent).toContain("rate-limit")
      expect(root.querySelector("[data-agent-inspector-plan-blocked]")?.textContent).toContain("route-unknown")
      expect(root.querySelector("[data-agent-inspector-step-state]")?.textContent).toContain("recovering")
      expect(root.querySelector("[data-agent-inspector-resume-blocked]")).not.toBeNull()
      expect(root.querySelector("[data-agent-inspector-effect-outcome]")?.textContent).toContain("unknown")
      expect(root.querySelector('[data-agent-inspector-model-request="10"]')?.textContent).toContain("model-a")
      expect(root.querySelector('[data-agent-inspector-model-request="11"]')?.textContent).toContain("model-b")
      expect(
        root
          .querySelector('[data-agent-inspector-model-request="10"]')
          ?.getAttribute("data-agent-inspector-model-switch"),
      ).toBeNull()
      expect(
        root
          .querySelector('[data-agent-inspector-model-request="11"]')
          ?.getAttribute("data-agent-inspector-model-switch"),
      ).toBe("true")
      expect(root.querySelector("[data-agent-inspector-attempts]")?.textContent).toContain("2/3")
      expect(root.querySelector("[data-agent-inspector-attempt-history]")?.textContent).toContain("retry")
      expect(root.querySelectorAll("[data-agent-inspector-attempt-history-item]")).toHaveLength(2)
      expect(root.querySelector("[data-agent-inspector-attempt-evidence]")?.textContent).toContain("ev-attempt-1")
      expect(root.querySelector("[data-agent-inspector-attempt-checkpoints]")?.textContent).toContain("1")
      expect(root.querySelector("[data-agent-inspector-checkpoints]")?.textContent).toContain("1")
      expect(root.querySelector("[data-agent-inspector-evidence]")?.textContent).toContain("ev-1")
      expect(root.textContent).toContain("bash")
      expect(root.textContent).toContain("ok")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows loading, error and empty states without inventing a trace", () => {
    const loading = mount({ loading: true })
    try {
      expect(loading.root.querySelector("[data-agent-inspector-loading]")).not.toBeNull()
      expect(loading.root.querySelector("[data-agent-inspector-turns]")).toBeNull()
    } finally {
      loading.dispose()
      loading.root.remove()
    }

    const error = mount({ error: "boom" })
    try {
      expect(error.root.querySelector("[data-agent-inspector-error]")?.textContent).toContain("boom")
      expect(error.root.querySelector("[data-agent-inspector-turns]")).toBeNull()
    } finally {
      error.dispose()
      error.root.remove()
    }

    const empty = mount({})
    try {
      expect(empty.root.querySelector("[data-agent-inspector-empty]")).not.toBeNull()
      expect(empty.root.querySelector("[data-agent-inspector-turns]")).toBeNull()
    } finally {
      empty.dispose()
      empty.root.remove()
    }
  })

  test("shows the requested model, the actual model and trace reasoning tokens", () => {
    const traceWithReasoning: RuntimeTrace = {
      ...trace,
      trace: {
        ...trace.trace,
        turns: [
          {
            ...trace.trace.turns[0],
            steps: [
              {
                ...trace.trace.turns[0].steps[0],
                attempts: [{ seq: 1, usage: { outputTokens: 3, reasoningTokens: 7 } }],
              },
            ],
          },
        ],
      },
    }
    const { root, dispose } = mount({
      trace: traceWithReasoning,
      requestedModel: { providerID: "req-provider", id: "req-model", variant: "high" },
    })
    try {
      expect(root.querySelector("[data-agent-inspector-requested-model]")?.textContent).toContain("req-provider")
      expect(root.querySelector("[data-agent-inspector-requested-model]")?.textContent).toContain("high")
      expect(root.querySelector("[data-agent-inspector-model]")?.textContent).toContain("m10-model")
      expect(root.querySelector("[data-agent-inspector-reasoning]")?.textContent).toContain("7")
    } finally {
      dispose()
      root.remove()
    }
  })
})
