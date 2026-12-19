import { afterEach, describe, expect, test } from "bun:test"
import {
  approveAgentTaskStep,
  continueAgentTask,
  forceAgentTaskStep,
  formatElapsed,
  latestMilestones,
  listAgentTasks,
  needsSignOff,
  planIsActive,
  planIsUnsettled,
  planProgress,
  stepElapsed,
  stepOrphaned,
  watchAgentTask,
  type AgentTaskPlan,
  type AgentTaskStep,
} from "./agent-task"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"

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

const recordingClient = (data: unknown = { items: [] }) => {
  const calls: Array<{ method: string; options: Record<string, unknown> }> = []
  const client = {
    get: async (options: Record<string, unknown>) => {
      calls.push({ method: "get", options })
      return { data }
    },
    post: async (options: Record<string, unknown>) => {
      calls.push({ method: "post", options })
      return { data: { ok: true, plan: plan() } }
    },
    sse: {
      get: async (options: Record<string, unknown>) => {
        calls.push({ method: "sse", options })
        return {
          stream: (async function* () {
            yield { planId: "plan_1", type: "updated", at: 1 }
          })(),
        }
      },
    },
  } as unknown as AgentTaskClient
  return { client, calls }
}

describe("agent task client", () => {
  test("lists plans with session/paging filters", async () => {
    const { client, calls } = recordingClient({ items: [plan()], cursor: 10 })
    const page = await listAgentTasks(client, { sessionID: "ses_1", limit: 2, before: 99 })
    expect(page.items[0]?.planId).toBe("plan_1")
    expect(page.cursor).toBe(10)
    expect(calls[0]?.options).toMatchObject({ url: "/agent-tasks", query: { sessionID: "ses_1", limit: 2, before: 99 } })
  })

  test("continue sends the idempotency key and returns the updated plan", async () => {
    const { client, calls } = recordingClient()
    const next = await continueAgentTask(client, "plan_1", "key-1")
    expect(next.plan.planId).toBe("plan_1")
    // M10-D-7: the answer carries the server's verdict, not only the snapshot.
    expect(next.ok).toBe(true)
    expect(calls[0]).toMatchObject({ method: "post", options: { url: "/agent-tasks/plan_1/continue", body: { idempotencyKey: "key-1" } } })
  })

  test("force and manual approval hit the step routes with the expected body", async () => {
    const { client, calls } = recordingClient()
    await forceAgentTaskStep(client, "plan_1", "deploy")
    expect(calls[0]?.options).toMatchObject({ url: "/agent-tasks/plan_1/steps/deploy/force" })

    await approveAgentTaskStep(client, "plan_1", "deploy", { approver: "user_42", detail: "QA verified" })
    expect(calls[1]?.options).toMatchObject({
      url: "/agent-tasks/plan_1/steps/deploy/approve",
      body: { passed: true, kind: "manual", approver: "user_42", detail: "QA verified" },
    })

    // A human verdict can reject the step too.
    await approveAgentTaskStep(client, "plan_1", "deploy", { approver: "user_42", passed: false })
    expect(calls[2]?.options).toMatchObject({
      url: "/agent-tasks/plan_1/steps/deploy/approve",
      body: { passed: false, kind: "manual", approver: "user_42" },
    })
  })

  test("watchAgentTask reconnects after a dropped stream and refreshes the snapshot", async () => {
    // First attempt fails like a dropped connection; the second one delivers
    // events. The watcher must report the error, reconnect, and emit the
    // synthetic `updated` that makes the caller re-read the plan snapshot — a
    // restart may have happened while the client was offline.
    const calls: Array<{ method: string }> = []
    let attempts = 0
    const client = {
      sse: {
        get: async () => {
          attempts += 1
          calls.push({ method: "sse" })
          if (attempts === 1) throw new Error("stream dropped")
          return {
            stream: (async function* () {
              yield { planId: "plan_1", type: "step.updated", at: 2 }
            })(),
          }
        },
      },
    } as unknown as AgentTaskClient

    const seen: Array<{ type: string }> = []
    const errors: unknown[] = []
    const stop = watchAgentTask(
      client,
      "plan_1",
      (event) => {
        seen.push(event as { type: string })
        if (seen.length >= 2) stop()
      },
      (error) => errors.push(error),
      // The production backoff carries jitter (500–1500ms on the first
      // attempt), which made this assertion race its own 1.3s wait; the
      // reconnect itself is what is under test here.
      { delayMs: () => 5 },
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
    stop()
    expect(errors).toHaveLength(1)
    expect(attempts).toBeGreaterThanOrEqual(2)
    // The synthetic refresh first, then the replayed event: no ghost ordering.
    expect(seen.map((event) => event.type)).toEqual(["updated", "step.updated"])
  })

  test("watchAgentTask streams events and stops on unsubscribe", async () => {
    const { client } = recordingClient()
    const seen: unknown[] = []
    let stopped = false
    const stop = watchAgentTask(
      client,
      "plan_1",
      (event) => {
        seen.push(event)
        if (!stopped) {
          stopped = true
          stop()
        }
      },
      () => undefined,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seen).toHaveLength(1)
  })
})

describe("agent task derived state", () => {
  test("progress counts succeeded steps that carry the verdict they require", () => {
    const status = plan({
      steps: [
        step({ stepId: "a", status: "succeeded", verification: { passed: true, detail: "ok" } }),
        step({ stepId: "b", status: "running" }),
        // Succeeded, but the verdict it requires is still missing: not done.
        step({ stepId: "c", status: "succeeded" }),
      ],
    })
    expect(planProgress(status)).toEqual({ total: 3, done: 1, percent: 33 })
  })

  test("a plan is unsettled while anything can still run or is queued", () => {
    expect(planIsUnsettled(plan())).toBe(true)
    expect(
      planIsUnsettled(
        plan({
          acceptance: "accepted",
          counts: { queued: 0, running: 0, succeeded: 1, failed: 0, cancelled: 0 },
          steps: [step({ stepId: "a", status: "succeeded", verification: { passed: true, detail: "ok" } })],
        }),
      ),
    ).toBe(false)
  })

  test("a running step whose owner is gone is reported as orphaned", () => {
    expect(stepOrphaned(step({ stepId: "a", status: "running", ownerPid: 1, ownerAlive: false }))).toBe(true)
    expect(stepOrphaned(step({ stepId: "b", status: "running", ownerPid: 1, ownerAlive: true }))).toBe(false)
    expect(stepOrphaned(step({ stepId: "c", status: "queued", ownerAlive: false }))).toBe(false)
    expect(stepElapsed(step({ stepId: "d", status: "running", claimedAt: 1_000 }), 61_000)).toBe(60_000)
    expect(formatElapsed(5_000)).toEqual({ value: 5, unit: "second" })
    expect(formatElapsed(60_000)).toEqual({ value: 1, unit: "minute" })
    expect(formatElapsed(3_600_000)).toEqual({ value: 1, unit: "hour" })
  })

  test("a plan is active while steps can still run or wait for confirmation", () => {
    expect(planIsActive(plan())).toBe(true)
    expect(
      planIsActive(
        plan({
          steps: [step({ stepId: "deploy", status: "queued", resumeBlocked: true })],
        }),
      ),
    ).toBe(true)
    expect(
      planIsActive(
        plan({
          acceptance: "accepted",
          counts: { queued: 0, running: 0, succeeded: 1, failed: 0, cancelled: 0 },
          steps: [step({ stepId: "a", status: "succeeded" })],
        }),
      ),
    ).toBe(false)
  })

  test("only a succeeded verified step without a passing verdict needs sign-off", () => {
    expect(needsSignOff(step({ stepId: "a", status: "succeeded" }))).toBe(true)
    expect(
      needsSignOff(step({ stepId: "b", status: "succeeded", verification: { passed: true, detail: "ok" } })),
    ).toBe(false)
    expect(needsSignOff(step({ stepId: "c", status: "running" }))).toBe(false)
  })

  test("latest milestones are newest first", () => {
    const status = plan({
      milestones: [
        { name: "one", at: 1 },
        { name: "two", at: 2 },
        { name: "three", at: 3 },
      ],
    })
    expect(latestMilestones(status, 2).map((item) => item.name)).toEqual(["three", "two"])
  })
})

describe("fetch-based task client", () => {
  const original = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = original
  })

  test("builds query strings, sends JSON bodies and basic auth", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } })
    }) as typeof fetch

    const client = createAgentTaskClient({ url: "http://127.0.0.1:4096/", username: "opencode", password: "pw", directory: "/tmp/ws" })
    await client.get({ url: "/agent-tasks", query: { sessionID: "ses_1", limit: 2 } })
    await client.post({ url: "/agent-tasks/p/continue", body: { idempotencyKey: "k" } })

    expect(calls[0]?.url).toBe("http://127.0.0.1:4096/agent-tasks?sessionID=ses_1&limit=2")
    expect(calls[0]?.init?.method).toBe("GET")
    expect(new Headers(calls[0]?.init?.headers).get("authorization")?.startsWith("Basic ")).toBe(true)
    expect(new Headers(calls[0]?.init?.headers).get("x-opencode-directory")).toBe("/tmp/ws")
    expect(calls[1]?.init?.method).toBe("POST")
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ idempotencyKey: "k" }))
    expect(new Headers(calls[1]?.init?.headers).get("content-type")).toBe("application/json")
  })

  test("throws on non-2xx and parses SSE data frames", async () => {
    globalThis.fetch = (async () =>
      new Response("nope", { status: 500 })) as unknown as typeof fetch
    const client = createAgentTaskClient({ url: "http://127.0.0.1:4096" })
    await expect(client.get({ url: "/agent-tasks" })).rejects.toThrow("500")

    const encoder = new TextEncoder()
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"planId":"p1","type":"updated","at":1}\n\n'))
            controller.enqueue(encoder.encode(": heartbeat\n\n"))
            controller.enqueue(encoder.encode('data: {"planId":"p1","type":"approved","at":2}\n\n'))
            controller.close()
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )) as unknown as typeof fetch

    const events: unknown[] = []
    const stream = await client.sse.get({ url: "/agent-tasks/p1/events" })
    for await (const event of stream.stream) events.push(event)
    expect(events).toEqual([
      { planId: "p1", type: "updated", at: 1 },
      { planId: "p1", type: "approved", at: 2 },
    ])
  })
})
