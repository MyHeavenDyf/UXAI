import { describe, expect, test } from "bun:test"
import {
  approveAgentTaskStep,
  cancelAgentTask,
  continueAgentTask,
  disposeAgentTaskStep,
  forceAgentTaskStep,
  pauseAgentTask,
  planNeedsOperator,
  type AgentTaskPlan,
  type AgentTaskStep,
} from "./agent-task"
import type { AgentTaskClient } from "@/utils/agent-task-client"

// 运行方式:
//   cd packages/app && /Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
//     test --conditions=browser --preload ./happydom.ts ./octoapp/context/agent-task.m10.test.ts --timeout 300000
//
// M10-D-7：`planOf` 透出 `ok` / `reason`（R-105）与 `needs-operator` 会话级聚合（R-102）。

const step = (input: Partial<AgentTaskStep> & { stepId: string }): AgentTaskStep =>
  ({
    taskId: `task:${input.stepId}`,
    spec: { id: input.stepId, title: input.stepId },
    status: "queued",
    blocked: false,
    attempts: 0,
    maxAttempts: 1,
    verificationRequired: false,
    checkpoints: [],
    resumeBlocked: false,
    ...input,
  }) as AgentTaskStep

const plan = (overrides: Partial<AgentTaskPlan> = {}): AgentTaskPlan => ({
  planId: "plan_1",
  title: "release",
  counts: { queued: 1, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  steps: [step({ stepId: "build" })],
  milestones: [],
  acceptance: "pending",
  ...overrides,
})

const answeringClient = (data: unknown) => ({ post: async () => ({ data }) }) as unknown as AgentTaskClient

describe("M10-D-7 planOf 透出 ok / reason（R-105）", () => {
  test("continue 把服务端的 ok:false 与 reason 透给调用方", async () => {
    const refused = await continueAgentTask(
      answeringClient({ ok: false, reason: "stop-unconfirmed", plan: plan() }),
      "plan_1",
      "key-1",
    )
    expect(refused.ok).toBe(false)
    expect(refused.reason).toBe("stop-unconfirmed")
    expect(refused.plan.planId).toBe("plan_1")
  })

  test("ok:true 的响应不带 reason，且计划照常返回", async () => {
    const accepted = await continueAgentTask(answeringClient({ ok: true, plan: plan() }), "plan_1")
    expect(accepted.ok).toBe(true)
    expect(accepted.reason).toBeUndefined()
    expect(accepted.plan.planId).toBe("plan_1")
  })

  test("pause / cancel / force / dispose / approve 同样透出 ok 与 reason", async () => {
    const client = answeringClient({ ok: false, reason: "stop-unconfirmed", plan: plan() })
    const answers = [
      await pauseAgentTask(client, "plan_1"),
      await cancelAgentTask(client, "plan_1"),
      await forceAgentTaskStep(client, "plan_1", "deploy"),
      await disposeAgentTaskStep(client, "plan_1", "deploy", { action: "terminated" }),
      await approveAgentTaskStep(client, "plan_1", "deploy", { approver: "operator" }),
    ]
    for (const answer of answers) {
      expect(answer.ok).toBe(false)
      expect(answer.reason).toBe("stop-unconfirmed")
      expect(answer.plan.planId).toBe("plan_1")
    }
  })

  test("没有 ok 字段的旧响应不会被当成拒绝（不制造假失败）", async () => {
    const legacy = await pauseAgentTask(answeringClient({ plan: plan() }), "plan_1")
    expect(legacy.ok).toBe(true)
    expect(legacy.reason).toBeUndefined()
    expect(legacy.plan.planId).toBe("plan_1")
  })
})

describe("M10-D-7 needs-operator 会话级聚合（R-102）", () => {
  test("处置 / 确认 / 签收 / blocked 各自进入聚合", () => {
    const value = planNeedsOperator(
      plan({
        blocked: { reason: "route-unknown", at: 1 },
        steps: [
          step({ stepId: "deploy", status: "failed", state: "awaiting_disposition" }),
          step({ stepId: "migrate", resumeBlocked: true }),
          step({ stepId: "audit", status: "succeeded", verificationRequired: true }),
          step({ stepId: "build", status: "running" }),
        ],
      }),
    )
    expect([...value.needs].sort()).toEqual(["blocked", "confirmation", "disposition", "signoff"])
    expect([...value.stepIds].sort()).toEqual(["audit", "deploy", "migrate"])
    expect(value.count).toBe(4)
  })

  test("没有待办时聚合为空", () => {
    const value = planNeedsOperator(plan({ steps: [step({ stepId: "build", status: "running" })] }))
    expect(value.needs).toEqual([])
    expect(value.stepIds).toEqual([])
    expect(value.count).toBe(0)
  })

  test("已签收的步骤不再需要操作员", () => {
    const value = planNeedsOperator(
      plan({
        steps: [
          step({
            stepId: "audit",
            status: "succeeded",
            verificationRequired: true,
            verification: { passed: true, approver: "operator" },
          }),
        ],
      }),
    )
    expect(value.count).toBe(0)
  })
})
