import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { RuntimeTokenUsage, SessionStats } from "../../utils/runtime-composition"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-usage-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-usage\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { AgentUsage, groupUsage, summarizePlans, usageCost, formatCost } = await import("./agent-usage")

const usage: RuntimeTokenUsage = {
  uncachedInputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 40,
}

const stats: SessionStats = {
  turns: 2,
  steps: 3,
  llmMs: 1500,
  toolMs: 500,
  ttftMs: 400,
  ttftSteps: 2,
  decodeMs: 0,
  decodeTokens: 100,
}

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
  acceptance: "accepted",
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 2, failed: 1, cancelled: 0 },
  steps: [
    step({ stepId: "build", title: "build", attempts: 2, verification: { passed: true } }),
    step({ stepId: "review", title: "review", attempts: 1, verification: { passed: false } }),
  ],
}

const mount = (props: Partial<Parameters<typeof AgentUsage>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(AgentUsage, props), root)
  return { root, dispose }
}

describe("agent usage", () => {
  test("renders real token usage and timing; missing reasoning/cost stay unknown", () => {
    const { root, dispose } = mount({ usage, stats })
    try {
      expect(root.querySelector("[data-agent-usage-input]")?.textContent).toContain("10")
      expect(root.querySelector("[data-agent-usage-output]")?.textContent).toContain("20")
      expect(root.querySelector("[data-agent-usage-cache-read]")?.textContent).toContain("30")
      expect(root.querySelector("[data-agent-usage-cache-write]")?.textContent).toContain("40")
      expect(root.querySelector("[data-agent-usage-turns]")?.textContent).toContain("2")
      expect(root.querySelector("[data-agent-usage-steps]")?.textContent).toContain("3")
      expect(root.querySelector("[data-agent-usage-llm]")?.textContent).toContain("1.5 s")
      expect(root.querySelector("[data-agent-usage-tools]")?.textContent).toContain("500 ms")
      expect(root.querySelector("[data-agent-usage-ttft]")?.textContent).toContain("200 ms")
      expect(root.querySelector("[data-agent-usage-decode]")?.textContent).toContain("100")
      expect(root.querySelector("[data-agent-usage-reasoning]")?.textContent).toContain("未知")
      expect(root.querySelector("[data-agent-usage-cost]")?.textContent).toContain("未知")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("prices usage from model cost and leaves it unknown without pricing", () => {
    expect(usageCost(usage, { input: 1, output: 2, cache: { read: 3, write: 4 } })).toBeCloseTo(0.0003, 9)
    expect(usageCost(usage, undefined)).toBeUndefined()
    expect(formatCost(0.0003)).toBe("$0.000300")
    const { root, dispose } = mount({ usage, stats, cost: 0.0003 })
    try {
      expect(root.querySelector("[data-agent-usage-cost]")?.textContent).toContain("$0.000300")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("aggregates family usage by Goal and Agent; a missing member makes totals unknown", () => {
    const family = [
      {
        instance: { id: "dsh:a", productSessionID: "ses_a", status: "running", goal: { objective: "ship" } },
        usage,
        stats,
        reasoningTokens: 10,
        cost: 0.001,
      },
      {
        instance: { id: "dsh:b", productSessionID: "ses_b", status: "idle", goal: { objective: "ship" } },
        usage: { uncachedInputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 },
        stats,
        reasoningTokens: 20,
        cost: 0.002,
      },
    ]
    const grouped = groupUsage(family)
    expect(grouped.byGoal).toHaveLength(1)
    expect(grouped.byGoal[0]).toMatchObject({
      key: "ship",
      totals: {
        agents: 2,
        input: 15,
        output: 26,
        usageComplete: true,
        reasoning: 30,
        reasoningComplete: true,
        cost: 0.003,
        costComplete: true,
        statsComplete: true,
      },
    })
    expect(grouped.byAgent).toHaveLength(2)
    expect(groupUsage([family[0]!, { ...family[1]!, usage: null }]).byGoal[0]?.totals.usageComplete).toBe(false)
    expect(
      groupUsage([family[0]!, { ...family[1]!, reasoningTokens: undefined }]).byGoal[0]?.totals.reasoningComplete,
    ).toBe(false)

    const { root, dispose } = mount({ family })
    try {
      expect(root.querySelector('[data-agent-usage-goal="ship"]')).not.toBeNull()
      expect(root.querySelector("[data-agent-usage-goal-tokens]")?.textContent).toContain("15")
      expect(root.querySelector("[data-agent-usage-goal-tokens]")?.textContent).toContain("30")
      expect(root.querySelector("[data-agent-usage-goal-cost]")?.textContent).toContain("$0.003000")
      expect(root.querySelectorAll("[data-agent-usage-agent]")).toHaveLength(2)
      expect(root.querySelector("[data-agent-usage-agent-timing]")?.textContent).toContain("耗时")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("summarizes task counts, retries, acceptance and verification from plans", () => {
    const summary = summarizePlans([plan])
    expect(summary).toMatchObject({
      plans: 1,
      succeeded: 2,
      failed: 1,
      retries: 1,
      accepted: 1,
      decided: 1,
      passRate: 1,
      verified: 2,
      verifiedPassed: 1,
    })
    const { root, dispose } = mount({ plans: [plan] })
    try {
      expect(root.querySelector("[data-agent-usage-tasks]")).not.toBeNull()
      expect(root.querySelector("[data-agent-usage-task-success]")?.textContent).toContain("2")
      expect(root.querySelector("[data-agent-usage-task-failed]")?.textContent).toContain("1")
      expect(root.querySelector("[data-agent-usage-task-retries]")?.textContent).toContain("1")
      expect(root.querySelector("[data-agent-usage-task-pass-rate]")?.textContent).toContain("100%")
      expect(root.querySelector("[data-agent-usage-task-verified]")?.textContent).toContain("1/2")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("derives startup/run/wait from real instance wall time and session stats", () => {
    const { root, dispose } = mount({
      stats,
      startedAt: 1000,
      finishedAt: 5000,
      firstEventAt: 1500,
    })
    try {
      expect(root.querySelector("[data-agent-usage-startup]")?.textContent).toContain("500 ms")
      expect(root.querySelector("[data-agent-usage-run]")?.textContent).toContain("2.0 s")
      expect(root.querySelector("[data-agent-usage-wait]")?.textContent).toContain("1.5 s")
      expect(root.querySelector("[data-agent-usage-wall]")?.textContent).toContain("4.0 s")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows loading, error and empty states without inventing usage", () => {
    const loading = mount({ loading: true })
    try {
      expect(loading.root.querySelector("[data-agent-usage-loading]")).not.toBeNull()
      expect(loading.root.querySelector("[data-agent-usage-input]")).toBeNull()
    } finally {
      loading.dispose()
      loading.root.remove()
    }

    const error = mount({ error: "boom" })
    try {
      expect(error.root.querySelector("[data-agent-usage-error]")?.textContent).toContain("boom")
      expect(error.root.querySelector("[data-agent-usage-input]")).toBeNull()
    } finally {
      error.dispose()
      error.root.remove()
    }

    const empty = mount({})
    try {
      expect(empty.root.querySelector("[data-agent-usage-empty]")).not.toBeNull()
      expect(empty.root.querySelector("[data-agent-usage-input]")).toBeNull()
    } finally {
      empty.dispose()
      empty.root.remove()
    }
  })

  test("shows provider-reported reasoning tokens when present", () => {
    const { root, dispose } = mount({ reasoningTokens: 42, stats })
    try {
      expect(root.querySelector("[data-agent-usage-reasoning]")?.textContent).toContain("42")
    } finally {
      dispose()
      root.remove()
    }
  })
})
