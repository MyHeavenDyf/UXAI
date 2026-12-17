import { describe, expect, test } from "bun:test"
import {
  disposeAgentTaskStep,
  planIsUnsettled,
  stepNeedsConfirmation,
  watchAgentTask,
  type AgentTaskPlan,
  type AgentTaskStep,
} from "./agent-task"
import type { AgentTaskClient } from "@/utils/agent-task-client"

const step = (input: Partial<AgentTaskStep> & { stepId: string }): AgentTaskStep =>
  ({
    taskId: `task:${input.stepId}`,
    spec: { id: input.stepId, title: input.stepId, verify: true },
    status: "queued",
    blocked: false,
    attempts: 0,
    maxAttempts: 1,
    verificationRequired: true,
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

const recordingClient = () => {
  const calls: Array<{ method: string; options: Record<string, unknown> }> = []
  const client = {
    get: async (options: Record<string, unknown>) => {
      calls.push({ method: "get", options })
      return { data: { items: [] } }
    },
    post: async (options: Record<string, unknown>) => {
      calls.push({ method: "post", options })
      return { data: { ok: true, plan: plan() } }
    },
    sse: { get: async (options: Record<string, unknown>) => ({ stream: (async function* () {})() }) },
  } as unknown as AgentTaskClient
  return { client, calls }
}

describe("M9-04 / M9-18 dispose entry", () => {
  test("a step awaiting an operator disposition is not routed to force", () => {
    // The server rejects `force` for these steps ("needs an operator
    // disposition"), so the UI must never offer 确认恢复 for them.
    const disposition = step({ stepId: "deploy", status: "failed", resumeBlocked: true, state: "awaiting_disposition" })
    expect(stepNeedsConfirmation(disposition)).toBe(false)
    // The states force actually accepts stay untouched.
    expect(stepNeedsConfirmation(step({ stepId: "a", resumeBlocked: true, state: "awaiting_confirmation" }))).toBe(true)
    expect(stepNeedsConfirmation(step({ stepId: "b", confirmationExpired: true }))).toBe(true)
    expect(stepNeedsConfirmation(step({ stepId: "c" }))).toBe(false)
  })

  test("disposeAgentTaskStep posts the three operator decisions to the dispose route", async () => {
    const { client, calls } = recordingClient()
    await disposeAgentTaskStep(client, "plan_1", "deploy", { action: "completed", detail: "已在生产环境生效" })
    expect(calls[0]).toMatchObject({
      method: "post",
      options: {
        url: "/agent-tasks/plan_1/steps/deploy/dispose",
        body: { action: "completed", detail: "已在生产环境生效" },
      },
    })

    await disposeAgentTaskStep(client, "plan_1", "deploy", { action: "terminated" })
    expect(calls[1]?.options).toMatchObject({ url: "/agent-tasks/plan_1/steps/deploy/dispose", body: { action: "terminated" } })

    await disposeAgentTaskStep(client, "plan_1", "deploy", { action: "retry" })
    expect(calls[2]?.options).toMatchObject({ url: "/agent-tasks/plan_1/steps/deploy/dispose", body: { action: "retry" } })
    // No `detail` key at all when the operator gave none.
    expect(Object.keys((calls[2]?.options as { body: Record<string, unknown> }).body)).toEqual(["action"])
  })
})

describe("M9-22 watch backoff", () => {
  test("the backoff only restarts once the stream is really established", async () => {
    // `client.sse.get` resolves before the fetch happens (the stream is a lazy
    // async generator), so a connection that fails on the first read must keep
    // its attempt counter: resetting it there turned an unreachable server into
    // a fixed-cadence reconnect storm.
    const attempts: number[] = []
    const client = {
      sse: {
        get: async () => ({
          stream: (async function* () {
            throw new Error("connect refused")
          })(),
        }),
      },
    } as unknown as AgentTaskClient

    const errors: unknown[] = []
    const stop = watchAgentTask(
      client,
      "plan_1",
      () => undefined,
      (error) => errors.push(error),
      { delayMs: (attempt) => (attempts.push(attempt), 5) },
    )
    await new Promise((resolve) => setTimeout(resolve, 120))
    stop()
    expect(errors.length).toBeGreaterThanOrEqual(3)
    // Every reconnect is one attempt further out: no reset while the stream
    // never produced a single read.
    expect(attempts.slice(0, 4)).toEqual([1, 2, 3, 4])
  })

  test("an established stream resets the backoff", async () => {
    const attempts: number[] = []
    let connects = 0
    const client = {
      sse: {
        get: async () => {
          connects += 1
          return {
            stream: (async function* () {
              // First connection delivers one event (established), the second
              // one dies on the first read.
              if (connects === 1) {
                yield { planId: "plan_1", type: "updated", at: 1 }
                return
              }
              throw new Error("dropped")
            })(),
          }
        },
      },
    } as unknown as AgentTaskClient

    const seen: unknown[] = []
    const stop = watchAgentTask(
      client,
      "plan_1",
      (event) => seen.push(event),
      () => undefined,
      { delayMs: (attempt) => (attempts.push(attempt), 5) },
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    stop()
    expect(seen.length).toBeGreaterThanOrEqual(1)
    // The stream that delivered an event counts as connected: the next
    // reconnect starts from attempt 1 again.
    expect(attempts[0]).toBe(1)
  })
})

describe("M9-22 planIsUnsettled", () => {
  test("mirrors the server's outstanding rule instead of counting every queued step", () => {
    // Server: outstanding = running || (queued && !blocked); a step waiting for
    // an operator decision (resume-blocked / needs disposition) also keeps the
    // plan open.
    expect(planIsUnsettled(plan({ steps: [step({ stepId: "a", status: "running" })] }))).toBe(true)
    expect(planIsUnsettled(plan({ steps: [step({ stepId: "a", status: "queued" })] }))).toBe(true)
    // A permanently blocked branch can never run again: it does not keep the
    // plan unsettled.
    expect(
      planIsUnsettled(
        plan({
          acceptance: "rejected",
          counts: { queued: 1, running: 0, succeeded: 0, failed: 1, cancelled: 0 },
          steps: [step({ stepId: "a", status: "queued", blocked: true })],
        }),
      ),
    ).toBe(false)
    // Waiting for the operator keeps it open even though nothing can run.
    expect(
      planIsUnsettled(
        plan({
          acceptance: "pending",
          counts: { queued: 0, running: 0, succeeded: 0, failed: 1, cancelled: 0 },
          steps: [step({ stepId: "a", status: "failed", resumeBlocked: true })],
        }),
      ),
    ).toBe(true)
    expect(
      planIsUnsettled(
        plan({
          acceptance: "pending",
          counts: { queued: 0, running: 0, succeeded: 0, failed: 1, cancelled: 0 },
          steps: [step({ stepId: "a", status: "failed", resumeBlocked: true, state: "awaiting_disposition" })],
        }),
      ),
    ).toBe(true)
  })
})
