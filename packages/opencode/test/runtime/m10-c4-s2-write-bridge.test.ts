import { afterEach, describe, expect, test } from "bun:test"
import { apply } from "../../../octo-runtime/index.js"

/**
 * M11-B-3 (C-4 S2): the write half of the native task-board bridge.
 *
 * DSH is the single source of truth for tasks; the control plane forwards
 * creates/updates/enable to `ctx.agentTeams` and refuses a cold session rather
 * than pretending a write was accepted. CAS conflicts keep DSH's code so the
 * product can re-read and retry (or hand off to the operator).
 */
const TOKEN = "m10-c4-s2-token"
const ROOT = "ses_c4_root"
const TASK = {
  id: "task-1",
  revision: 2,
  subject: "write bridge",
  description: "write",
  status: "pending",
  blockedBy: [],
  writeScopes: [],
  ready: true,
  writeScopeWarnings: [],
}
const rootAgent = { id: ROOT, session: { id: ROOT } }
const GOAL = {
  id: "goal-1",
  revision: 1,
  objective: "ship",
  phase: "active",
  maxGoalRounds: 8,
  roundsStarted: 0,
  createdAt: 1,
  updatedAt: 1,
  activation: "armed",
}

function composition(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const state: {
    hooks?: { cancel: (reason?: string) => void; done: Promise<unknown> }
  } = {}
  const base: Record<string, unknown> = {
    agents: { get: (id: string) => (id === ROOT ? rootAgent : undefined) },
    agentTeams: {
      isEnabled: () => true,
      createTask: async (...args: unknown[]) => {
        calls.push({ method: "createTask", args })
        return TASK
      },
      updateTask: async (...args: unknown[]) => {
        calls.push({ method: "updateTask", args })
        return { ...TASK, revision: 3, status: "completed" }
      },
      setEnabled: async (...args: unknown[]) => {
        calls.push({ method: "setEnabled", args })
      },
    },
    goals: {
      create: async (...args: unknown[]) => {
        calls.push({ method: "goal.create", args })
        return GOAL
      },
      edit: async (...args: unknown[]) => {
        calls.push({ method: "goal.edit", args })
        return GOAL
      },
      pause: async (...args: unknown[]) => {
        calls.push({ method: "goal.pause", args })
        return { ...GOAL, phase: "paused" }
      },
      resume: async (...args: unknown[]) => {
        calls.push({ method: "goal.resume", args })
        return GOAL
      },
      complete: async (...args: unknown[]) => {
        calls.push({ method: "goal.complete", args })
        return { ...GOAL, phase: "complete" }
      },
      block: async (...args: unknown[]) => {
        calls.push({ method: "goal.block", args })
        return { ...GOAL, phase: "blocked" }
      },
      clear: async (...args: unknown[]) => {
        calls.push({ method: "goal.clear", args })
        return { id: GOAL.id, revision: GOAL.revision + 1 }
      },
    },
    jobs: {
      start: (spec: {
        run: (job: { id: string; append: (text: string) => void; updateProgress: (line: string) => void }) => {
          cancel: (reason?: string) => void
          done: Promise<unknown>
        }
      }) => {
        calls.push({ method: "jobs.start", args: [spec] })
        state.hooks = spec.run({ id: "dispatch-1", append() {}, updateProgress() {} })
        return "dispatch-1"
      },
      list: (...args: unknown[]) => {
        calls.push({ method: "jobs.list", args })
        return []
      },
      readAt: (...args: unknown[]) => {
        calls.push({ method: "jobs.readAt", args })
        return { chunks: [], next: 0, lossy: false, job: { id: "bash-1", status: "running" } }
      },
      kill: (...args: unknown[]) => {
        calls.push({ method: "jobs.kill", args })
        return "requested"
      },
    },
  }
  return { services: { ...base, ...overrides }, calls, state }
}

const open: Array<{ close: () => void }> = []
afterEach(() => {
  for (const entry of open.splice(0)) entry.close()
})

async function start(services: Record<string, unknown> = composition().services) {
  const disposers: Array<() => void> = []
  const ctx = {
    on() {},
    inject() {}, // This control-plane composition has no optional systemPrompt service.
    effect(fn: () => () => void) {
      disposers.push(fn())
    },
    get: (name: string) => services[name],
    sessions: { get: (id: string) => (id === ROOT ? { id: ROOT } : undefined) },
    sessionPersistence: services.sessionPersistence ?? {},
    sessionController: services.sessionController,
  }
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    apply(ctx as never, { token: TOKEN, port: 0 })
    open.push({ close: () => disposers.forEach((fn) => fn()) })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const line = written.find((entry) => entry.startsWith("[octo-runtime] control-plane "))
      if (line) return (JSON.parse(line.slice("[octo-runtime] control-plane ".length)) as { url: string }).url
      await Bun.sleep(20)
    }
  } finally {
    process.stderr.write = original
  }
  throw new Error("the control plane never started listening")
}

async function post(url: string, route: string, body: unknown) {
  const response = await fetch(url + route, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

async function get(url: string, route: string) {
  const response = await fetch(url + route, {
    headers: { authorization: `Bearer ${TOKEN}` },
  })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

describe("M11-B-3: task-board writes go to DSH and never guess", () => {
  test("a cold session is refused with SESSION_NOT_LIVE and no native call", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    for (const [route, body] of [
      ["/session/team-tasks", { sessionId: "ses_cold", subject: "a", description: "b" }],
      ["/session/team-tasks/update", { sessionId: "ses_cold", taskId: "task-1", expectedRevision: 1, action: "claim" }],
      ["/session/team-tasks/enabled", { sessionId: "ses_cold", enabled: true }],
      ["/session/goal", { sessionId: "ses_cold", action: "create", objective: "x" }],
    ] as const) {
      const result = await post(url, route, body)
      expect(result.status).toBe(409)
      expect(result.body).toMatchObject({ error: { code: "SESSION_NOT_LIVE" } })
    }
    expect(calls).toEqual([])
  }, 30_000)

  test("create forwards the request and returns the DSH task", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const result = await post(url, "/session/team-tasks", {
      sessionId: ROOT,
      subject: "write bridge",
      description: "write",
      blockedBy: ["task-0"],
      writeScopes: ["packages/**"],
    })
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ live: true, task: TASK })
    expect(calls[0]?.method).toBe("createTask")
    expect(calls[0]?.args[0]).toBe(rootAgent)
    expect(calls[0]?.args[1]).toMatchObject({
      subject: "write bridge",
      description: "write",
      blockedBy: ["task-0"],
      writeScopes: ["packages/**"],
    })
  }, 30_000)

  test("update forwards expectedRevision and preserves a CAS conflict code", async () => {
    const { services } = composition({
      agentTeams: {
        isEnabled: () => true,
        createTask: async () => TASK,
        updateTask: async () => {
          throw Object.assign(new Error("stale revision"), { code: "TEAM_TASK_STALE_REVISION" })
        },
        setEnabled: async () => {},
      },
    })
    const url = await start(services)
    const result = await post(url, "/session/team-tasks/update", {
      sessionId: ROOT,
      taskId: "task-1",
      expectedRevision: 1,
      action: "claim",
    })
    expect(result.status).toBe(409)
    expect(result.body).toMatchObject({ error: { code: "TEAM_TASK_STALE_REVISION" } })
  }, 30_000)

  test("an unconfirmed Team task create surfaces the code and does not retry", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = []
    const { services } = composition({
      agentTeams: {
        isEnabled: () => true,
        createTask: async (...args: unknown[]) => {
          calls.push({ method: "createTask", args })
          throw Object.assign(
            new Error('task "task-9" revision 1 is visible, but persistence was not confirmed; read the task before retrying'),
            { code: "TEAM_TASK_PERSISTENCE_UNCONFIRMED" },
          )
        },
        updateTask: async () => TASK,
        setEnabled: async () => {},
      },
    })
    const url = await start(services)
    const result = await post(url, "/session/team-tasks", {
      sessionId: ROOT,
      subject: "unconfirmed",
      description: "durability unknown",
    })
    expect(result.status).toBe(409)
    expect(result.body).toMatchObject({
      error: {
        code: "TEAM_TASK_PERSISTENCE_UNCONFIRMED",
        message: expect.stringContaining('task "task-9" revision 1'),
      },
    })
    expect(calls.filter((call) => call.method === "createTask")).toHaveLength(1)
  }, 30_000)

  test("a timed-out Team task write is reported and not retried", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = []
    const { services } = composition({
      agentTeams: {
        isEnabled: () => true,
        createTask: async (...args: unknown[]) => {
          calls.push({ method: "createTask", args })
          throw Object.assign(new Error("write timed out after the task became visible"), { code: "ETIMEDOUT" })
        },
        updateTask: async () => TASK,
        setEnabled: async () => {},
      },
    })
    const url = await start(services)
    const result = await post(url, "/session/team-tasks", {
      sessionId: ROOT,
      subject: "timed out",
      description: "effective but unconfirmed",
    })
    expect(result.status).toBe(504)
    expect(result.body).toMatchObject({ error: { code: "ETIMEDOUT" } })
    expect(calls.filter((call) => call.method === "createTask")).toHaveLength(1)
  }, 30_000)

  test("a product write enables Agent Teams before its first native mutation", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = []
    const { services } = composition({
      agentTeams: {
        isEnabled: () => false,
        setEnabled: async (...args: unknown[]) => {
          calls.push({ method: "setEnabled", args })
        },
        createTask: async (...args: unknown[]) => {
          calls.push({ method: "createTask", args })
          return TASK
        },
        updateTask: async (...args: unknown[]) => {
          calls.push({ method: "updateTask", args })
          return TASK
        },
      },
    })
    const url = await start(services)
    const created = await post(url, "/session/team-tasks", {
      sessionId: ROOT,
      subject: "auto enable",
      description: "first write",
    })
    expect(created.status).toBe(200)
    expect(calls.map((call) => call.method)).toEqual(["setEnabled", "createTask"])
    expect(calls[0]?.args[0]).toBe(rootAgent)
    expect(calls[0]?.args[1]).toBe(true)

    calls.length = 0
    const updated = await post(url, "/session/team-tasks/update", {
      sessionId: ROOT,
      taskId: TASK.id,
      expectedRevision: TASK.revision,
      action: "claim",
    })
    expect(updated.status).toBe(200)
    expect(calls.map((call) => call.method)).toEqual(["setEnabled", "updateTask"])
  }, 30_000)

  test("setEnabled forwards the boolean and refuses an invalid body", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const enabled = await post(url, "/session/team-tasks/enabled", { sessionId: ROOT, enabled: true })
    expect(enabled.status).toBe(200)
    expect(enabled.body).toEqual({ live: true, enabled: true })
    expect(calls[0]?.method).toBe("setEnabled")
    expect(calls[0]?.args[1]).toBe(true)

    const invalid = await post(url, "/session/team-tasks/enabled", { sessionId: ROOT, enabled: "yes" })
    expect(invalid.status).toBe(400)
    expect(invalid.body).toMatchObject({ error: { code: "INVALID_REQUEST" } })
  }, 30_000)

  test("missing task service and missing inputs are explicit", async () => {
    const url = await start({ agents: { get: () => rootAgent } })
    const noService = await post(url, "/session/team-tasks", { sessionId: ROOT, subject: "a", description: "b" })
    expect(noService.status).toBe(501)
    expect(noService.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })

    const { services } = composition()
    const url2 = await start(services)
    const missing = await post(url2, "/session/team-tasks", { sessionId: ROOT })
    expect(missing.status).toBe(400)
    expect(missing.body).toMatchObject({ error: { code: "INVALID_REQUEST" } })
  }, 30_000)

  test("M13 goal writes preserve timeout, post-commit crash and stale CAS evidence", async () => {
    {
      const { services, calls } = composition()
      const goals = services.goals as Record<string, (...args: unknown[]) => unknown>
      goals.create = async (...args) => {
        calls.push({ method: "goal.create", args })
        throw Object.assign(new Error("goal write timed out after it may have persisted"), { code: "ETIMEDOUT" })
      }
      const url = await start(services)
      const timedOut = await post(url, "/session/goal", { sessionId: ROOT, action: "create", objective: "slow" })
      expect(timedOut.status).toBe(504)
      expect(timedOut.body).toMatchObject({ error: { code: "ETIMEDOUT" } })
      expect(calls.filter((call) => call.method === "goal.create")).toHaveLength(1)
    }

    {
      const { services, calls } = composition()
      const goals = services.goals as Record<string, (...args: unknown[]) => unknown>
      let persisted = false
      goals.create = async (...args) => {
        calls.push({ method: "goal.create", args })
        persisted = true
        throw new Error("process crashed after the external goal commit")
      }
      goals.get = () => (persisted ? GOAL : null)
      const url = await start(services)
      const crashed = await post(url, "/session/goal", { sessionId: ROOT, action: "create", objective: "crash" })
      expect(crashed.status).toBe(502)
      expect(crashed.body).toMatchObject({
        error: {
          code: "BRIDGE_READ_FAILED",
          message: expect.stringContaining("crashed after the external goal commit"),
        },
      })
      expect(calls.filter((call) => call.method === "goal.create")).toHaveLength(1)
      // The external effect is readable after the crash; no retry was issued.
      const read = await get(url, `/session/goal?sessionId=${ROOT}`)
      expect(read.status).toBe(200)
      expect(read.body).toMatchObject({ live: true, goal: { id: GOAL.id, objective: GOAL.objective } })
      expect(calls.filter((call) => call.method === "goal.create")).toHaveLength(1)
    }

    {
      const { services, calls } = composition()
      const goals = services.goals as Record<string, (...args: unknown[]) => unknown>
      goals.pause = async (...args) => {
        calls.push({ method: "goal.pause", args })
        throw Object.assign(new Error("stale goal ref"), { code: "GOAL_STALE_REVISION" })
      }
      const url = await start(services)
      const stale = await post(url, "/session/goal", {
        sessionId: ROOT,
        action: "pause",
        ref: { id: GOAL.id, revision: 1 },
      })
      expect(stale.status).toBe(409)
      expect(stale.body).toMatchObject({ error: { code: "GOAL_STALE_REVISION" } })
      expect(calls.filter((call) => call.method === "goal.pause")).toHaveLength(1)
    }
  }, 30_000)

  test("M13 a goal or Team write for a foreign session has no native execution", async () => {
    const { services, calls } = composition({
      agents: { get: (id: string) => (id === ROOT ? rootAgent : undefined) },
    })
    const url = await start(services)
    for (const [route, body] of [
      ["/session/goal", { sessionId: "ses_other_project", action: "create", objective: "foreign" }],
      ["/session/team-tasks", { sessionId: "ses_other_project", subject: "foreign", description: "foreign" }],
      ["/session/team-tasks/update", { sessionId: "ses_other_project", taskId: TASK.id, expectedRevision: TASK.revision, action: "claim" }],
    ] as const) {
      const result = await post(url, route, body)
      expect(result.status).toBe(409)
      expect(result.body).toMatchObject({ error: { code: "SESSION_NOT_LIVE" } })
    }
    expect(calls).toEqual([])
  }, 30_000)

  test("goal writes reach the native service and transitions require a ref", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const created = await post(url, "/session/goal", { sessionId: ROOT, action: "create", objective: "ship" })
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({ live: true, goal: { objective: "ship" } })
    expect(calls[0]?.method).toBe("goal.create")

    const paused = await post(url, "/session/goal", {
      sessionId: ROOT,
      action: "pause",
      ref: { id: GOAL.id, revision: GOAL.revision },
    })
    expect(paused.status).toBe(200)
    expect(calls[1]?.method).toBe("goal.pause")

    const invalid = await post(url, "/session/goal", { sessionId: ROOT, action: "pause" })
    expect(invalid.status).toBe(400)
    expect(invalid.body).toMatchObject({ error: { code: "INVALID_REQUEST" } })
  }, 30_000)
})

describe("M11-B-3: background jobs read/kill through ctx.jobs", () => {
  test("read forwards the job id, offset and caller; a cold session is live:false", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const read = await get(url, `/session/jobs/read?sessionId=${ROOT}&jobId=bash-1&from=5`)
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ live: true, read: { text: "", next: 0, truncated: false } })
    expect(calls[0]).toMatchObject({ method: "jobs.readAt", args: ["bash-1", 5, ROOT] })

    const cold = await get(url, `/session/jobs/read?sessionId=ses_cold&jobId=bash-1`)
    expect(cold.status).toBe(200)
    expect(cold.body).toEqual({ live: false })
    expect(calls).toHaveLength(1)
  }, 30_000)

  test("kill requires a live session and forwards the caller and reason", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const killed = await post(url, "/session/jobs/kill", { sessionId: ROOT, jobId: "bash-1" })
    expect(killed.status).toBe(200)
    expect(killed.body).toEqual({ live: true, outcome: "requested" })
    expect(calls[0]).toMatchObject({
      method: "jobs.kill",
      args: ["bash-1", ROOT, "cancelled by the user"],
    })

    const cold = await post(url, "/session/jobs/kill", { sessionId: "ses_cold", jobId: "bash-1" })
    expect(cold.status).toBe(409)
    expect(cold.body).toMatchObject({ error: { code: "SESSION_NOT_LIVE" } })
    expect(calls).toHaveLength(1)
  }, 30_000)

  test("missing job id and a foreign job are explicit", async () => {
    const { services } = composition()
    const url = await start(services)
    const missing = await post(url, "/session/jobs/kill", { sessionId: ROOT })
    expect(missing.status).toBe(400)
    expect(missing.body).toMatchObject({ error: { code: "INVALID_REQUEST" } })

    const { services: foreignServices } = composition({
      jobs: {
        kill: () => {
          throw Object.assign(new Error("foreign job"), { code: "JOB_FOREIGN_SESSION" })
        },
      },
    })
    const url2 = await start(foreignServices)
    const foreign = await post(url2, "/session/jobs/kill", { sessionId: ROOT, jobId: "bash-1" })
    expect(foreign.status).toBe(404)
    expect(foreign.body).toMatchObject({ error: { code: "JOB_FOREIGN_SESSION" } })
  }, 30_000)

  test("a missing job registry is NOT_MOUNTED for read and kill", async () => {
    const url = await start({ agents: { get: () => rootAgent } })
    const read = await get(url, `/session/jobs/read?sessionId=${ROOT}&jobId=bash-1`)
    expect(read.status).toBe(501)
    expect(read.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
    const kill = await post(url, "/session/jobs/kill", { sessionId: ROOT, jobId: "bash-1" })
    expect(kill.status).toBe(501)
    expect(kill.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
  }, 30_000)

  test("start creates a native prompt job and settles when the prompt is accepted", async () => {
    const promptCalls: unknown[] = []
    const { services, calls, state } = composition({
      sessionController: {
        prompt: async (request: unknown) => {
          promptCalls.push({ request })
          return { accepted: true }
        },
      },
    })
    const url = await start(services)
    const started = await post(url, "/session/jobs/start", {
      sessionId: ROOT,
      kind: "dispatch",
      label: "continue plan",
      prompt: "continue",
      requestId: "req-1",
    })
    expect(started.status).toBe(200)
    expect(started.body).toEqual({ live: true, jobId: "dispatch-1" })
    expect(calls[0]).toMatchObject({
      method: "jobs.start",
      args: [{ kind: "dispatch", label: "continue plan", owner: ROOT }],
    })
    expect(await state.hooks?.done).toEqual({ status: "completed", detail: "accepted" })
    expect(promptCalls).toHaveLength(1)
    expect(promptCalls[0]).toMatchObject({
      request: {
        sessionId: ROOT,
        requestId: "req-1",
        mode: "queue",
        content: [{ type: "text", text: "continue" }],
      },
    })

    const cold = await post(url, "/session/jobs/start", { sessionId: "ses_cold", prompt: "continue" })
    expect(cold.status).toBe(409)
    expect(cold.body).toMatchObject({ error: { code: "SESSION_NOT_LIVE" } })
  }, 30_000)

  test("a prompt job marks an existing message as reused", async () => {
    const { services, state } = composition({
      sessionController: {
        prompt: async () => ({ accepted: true }),
      },
      sessionPersistence: {
        open: async () => ({
          read: async () => ({
            events: [
              {
                type: "agent/inbox/spliced",
                data: { inserted: [{ id: "msg_a6", source: { rpcId: "req-a6" } }] },
              },
            ],
          }),
          close: async () => {},
        }),
      },
    })
    const url = await start(services)
    const started = await post(url, "/session/jobs/start", {
      sessionId: ROOT,
      prompt: "continue",
      requestId: "req-a6",
    })
    expect(started.status).toBe(200)
    expect(await state.hooks?.done).toEqual({ status: "completed", detail: "accepted:msg_a6:reused" })
  }, 30_000)

  test("a prompt job exposes a newly admitted message id in its detail", async () => {
    let admitted = false
    const { services, state } = composition({
      sessionController: {
        prompt: async () => {
          admitted = true
          return { accepted: true }
        },
      },
      sessionPersistence: {
        open: async () => ({
          read: async () => ({
            events: admitted
              ? [{ type: "user/message", data: { id: "msg_new", source: { rpcId: "req-new" } } }]
              : [],
          }),
          close: async () => {},
        }),
      },
    })
    const url = await start(services)
    const started = await post(url, "/session/jobs/start", {
      sessionId: ROOT,
      prompt: "continue",
      requestId: "req-new",
    })
    expect(started.status).toBe(200)
    expect(await state.hooks?.done).toEqual({ status: "completed", detail: "accepted:msg_new" })
  }, 30_000)

  test("a host-owned job settles through complete; unknown jobs are explicit", async () => {
    const { services, calls, state } = composition()
    const url = await start(services)
    const started = await post(url, "/session/jobs/start", { sessionId: ROOT, label: "host dispatch" })
    expect(started.status).toBe(200)
    expect(started.body).toEqual({ live: true, jobId: "dispatch-1" })
    expect(calls[0]).toMatchObject({
      method: "jobs.start",
      args: [{ kind: "dispatch", label: "host dispatch", owner: ROOT }],
    })
    const completed = await post(url, "/session/jobs/complete", {
      sessionId: ROOT,
      jobId: "dispatch-1",
      status: "completed",
      result: "ok",
    })
    expect(completed.status).toBe(200)
    expect(completed.body).toEqual({ live: true, jobId: "dispatch-1", status: "completed" })
    expect(await state.hooks?.done).toEqual({ status: "completed", result: "ok" })

    const again = await post(url, "/session/jobs/complete", { sessionId: ROOT, jobId: "dispatch-1" })
    expect(again.status).toBe(404)
    expect(again.body).toMatchObject({ error: { code: "JOB_NOT_FOUND" } })
    const cold = await post(url, "/session/jobs/complete", { sessionId: "ses_cold", jobId: "dispatch-1" })
    expect(cold.status).toBe(409)
    expect(cold.body).toMatchObject({ error: { code: "SESSION_NOT_LIVE" } })
  }, 30_000)

  test("a missing job registry is NOT_MOUNTED for start and complete", async () => {
    const url = await start({ agents: { get: () => rootAgent } })
    const startResult = await post(url, "/session/jobs/start", { sessionId: ROOT, prompt: "x" })
    expect(startResult.status).toBe(501)
    expect(startResult.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
    const complete = await post(url, "/session/jobs/complete", { sessionId: ROOT, jobId: "dispatch-1" })
    expect(complete.status).toBe(501)
    expect(complete.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
  }, 30_000)
})
