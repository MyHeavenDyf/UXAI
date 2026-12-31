import { afterEach, describe, expect, test } from "bun:test"
import { apply } from "../../../octo-runtime/index.js"

/**
 * M10-C-4 S1: the read-only bridge to DSH's native multi-agent surfaces
 * (task board, goal, jobs, subagent tree).
 *
 * The rules under test:
 *
 * - liveness is one rule for all four routes — a session the child does not
 *   hold an Agent for (cold) answers `{ live: false }` and nothing else, so an
 *   empty task list / `goal: null` / `capacity: 0` can never be read as data;
 * - a service this composition does not mount answers `NOT_MOUNTED` (501);
 * - a native read that fails answers with a classified code, never an
 *   unclassified 500;
 * - the task board is read from the `agentTeam` projection of the **root**
 *   session (a child session's own log holds no `team/task` event), with
 *   `agentTeams.listTasks` as the fallback when no projection is registered.
 *
 * The DSH composition is stubbed at the plugin boundary: this exercises the
 * real control-plane code, and the real-DSH behaviour is covered by
 * `service.integration.test.ts` (M10-C-4 S1) and `m10-experimental-runtime-gate.test.ts`.
 */

const TOKEN = "m10-c4-s1-token"
const ROOT = "ses_c4_root"
const CHILD = "ses_c4_child"

const TASK = {
  id: "task-1",
  revision: 3,
  subject: "bridge the board",
  description: "read only",
  status: "pending",
  blockedBy: [],
  writeScopes: ["packages/**"],
  ready: true,
  writeScopeWarnings: [],
}

const GOAL = {
  id: "goal-1",
  revision: 2,
  objective: "ship the read-only bridge",
  phase: "active",
  maxGoalRounds: 8,
  roundsStarted: 1,
  createdAt: 1,
  updatedAt: 2,
  activation: "disarmed",
}

const JOB = {
  id: "bash-1",
  kind: "bash",
  label: "probe",
  owner: ROOT,
  status: "running",
  startedAt: 1,
  output: { total: 0, earliest: 0 },
}

const rootAgent = { id: ROOT, session: { id: ROOT } }
const childAgent = { id: CHILD, session: { id: CHILD } }

type Calls = {
  jobsList: string[]
  jobsGet: string[]
  jobsWait: string[]
  projection: string[]
  listTasks: number
  goalGet: number
}

function composition(overrides: Record<string, unknown> = {}) {
  const calls: Calls = { jobsList: [], jobsGet: [], jobsWait: [], projection: [], listTasks: 0, goalGet: 0 }
  const base: Record<string, unknown> = {
    agents: {
      get: (id: string) => (id === ROOT ? rootAgent : id === CHILD ? childAgent : undefined),
    },
    subagents: {
      rootOf: () => rootAgent,
      capacityOf: () => ({ running: 2, limit: 8 }),
    },
    agentTeams: {
      isEnabled: () => true,
      listTasks: () => {
        calls.listTasks += 1
        return [TASK]
      },
    },
    goals: {
      get: () => {
        calls.goalGet += 1
        return GOAL
      },
    },
    jobs: {
      list: (caller?: string) => {
        calls.jobsList.push(String(caller))
        return [JOB]
      },
      get: (jobId: string, caller?: string) => {
        calls.jobsGet.push(`${jobId}:${String(caller)}`)
        return JOB
      },
      wait: async (jobId: string, timeoutMs: number, caller?: string) => {
        calls.jobsWait.push(`${jobId}:${timeoutMs}:${String(caller)}`)
        return JOB
      },
    },
    sessionProjections: {
      snapshot: (session: { id: string }, keys?: readonly string[]) => {
        calls.projection.push(`${session.id}:${(keys ?? []).join(",")}`)
        return { values: session.id === ROOT ? { agentTeam: { enabled: true, tasks: [TASK] } } : {}, asOfSeq: 7 }
      },
    },
  }
  return { services: { ...base, ...overrides }, calls }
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
    sessionController: {},
    sessions: {
      get: (id: string) => (id === ROOT ? { id: ROOT } : id === CHILD ? { id: CHILD } : undefined),
    },
    sessionPersistence: {},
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

async function read(url: string, route: string, sessionId?: string) {
  const query = sessionId === undefined ? "" : `?sessionId=${encodeURIComponent(sessionId)}`
  const response = await fetch(url + route + query, { headers: { authorization: `Bearer ${TOKEN}` } })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

const ROUTES = ["/session/team-tasks", "/session/goal", "/session/jobs", "/session/subagent-tree"] as const

describe("M10-C-4 S1: a cold session is not an empty board", () => {
  for (const route of ROUTES) {
    test(`${route} answers live:false and fabricates nothing`, async () => {
      const { services, calls } = composition()
      const url = await start(services)
      const { status, body } = await read(url, route, "ses_c4_cold")
      expect(status).toBe(200)
      // No `tasks: []`, no `goal: null`, no `jobs: []`, no `capacity: 0`.
      expect(body).toEqual({ live: false })
      // A cold session must not touch a native surface either.
      expect(calls.jobsList).toEqual([])
      expect(calls.projection).toEqual([])
      expect(calls.listTasks).toBe(0)
      expect(calls.goalGet).toBe(0)
    }, 30_000)
  }

  test("a missing sessionId is refused before any native read", async () => {
    const url = await start()
    for (const route of ROUTES) {
      const { status, body } = await read(url, route)
      expect(status).toBe(400)
      expect(body).toMatchObject({ error: { code: "INVALID_REQUEST" } })
    }
  }, 30_000)
})

describe("M10-C-4 S1: a service this composition does not mount", () => {
  test("every route answers NOT_MOUNTED when nothing is mounted", async () => {
    const url = await start({})
    for (const route of ROUTES) {
      const { status, body } = await read(url, route, ROOT)
      expect(status).toBe(501)
      expect(body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
    }
  }, 30_000)

  const owners: Array<[string, string]> = [
    ["/session/team-tasks", "agentTeams"],
    ["/session/goal", "goals"],
    ["/session/jobs", "jobs"],
    ["/session/subagent-tree", "subagents"],
  ]
  for (const [route, service] of owners) {
    test(`${route} answers NOT_MOUNTED without ${service}`, async () => {
      const { services } = composition({ [service]: undefined })
      const url = await start(services)
      const { status, body } = await read(url, route, ROOT)
      expect(status).toBe(501)
      expect(body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
    }, 30_000)
  }

  test("a composition without an agent registry cannot prove liveness", async () => {
    const { services } = composition({ agents: undefined })
    const url = await start(services)
    for (const route of ROUTES) {
      const { status, body } = await read(url, route, ROOT)
      expect(status).toBe(501)
      expect(body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
    }
  }, 30_000)
})

describe("M10-C-4 S1: a live session answers the real shapes", () => {
  test("the task board comes from the root session's agentTeam projection", async () => {
    const { services, calls } = composition()
    const url = await start(services)

    const root = await read(url, "/session/team-tasks", ROOT)
    expect(root.status).toBe(200)
    expect(root.body).toEqual({ live: true, source: "projection", enabled: true, tasks: [TASK] })
    expect(calls.projection).toEqual([`${ROOT}:agentTeam`])
    expect(calls.listTasks).toBe(0)

    // A child session holds no `team/task` event: the board lives in the Lead
    // session, so the read resolves the root first instead of answering empty.
    const child = await read(url, "/session/team-tasks", CHILD)
    expect(child.status).toBe(200)
    expect(child.body).toEqual({ live: true, source: "projection", enabled: true, tasks: [TASK] })
    expect(calls.projection).toEqual([`${ROOT}:agentTeam`, `${ROOT}:agentTeam`])
  }, 30_000)

  test("a projection failure is surfaced, never read as an empty board", async () => {
    const { services } = composition({
      sessionProjections: {
        snapshot: () => ({
          values: { agentTeam: { enabled: true, tasks: [TASK], failure: "team task \"task-2\" revision is not contiguous" } },
        }),
      },
    })
    const url = await start(services)
    const { status, body } = await read(url, "/session/team-tasks", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({
      live: true,
      source: "projection",
      enabled: true,
      tasks: [TASK],
      failure: 'team task "task-2" revision is not contiguous',
    })
  }, 30_000)

  test("the service path answers when no agentTeam projection is registered", async () => {
    const { services, calls } = composition({
      sessionProjections: { snapshot: () => ({ values: {} }) },
      agentTeams: {
        isEnabled: () => false,
        listTasks: () => {
          calls.listTasks += 1
          return []
        },
      },
    })
    const url = await start(services)
    const { status, body } = await read(url, "/session/team-tasks", ROOT)
    expect(status).toBe(200)
    // An empty board of a live session: `live: true` with an empty list.
    expect(body).toEqual({ live: true, source: "service", enabled: false, tasks: [] })
    expect(calls.listTasks).toBe(1)
  }, 30_000)

  test("a composition without a projection registry falls back to the service", async () => {
    const { services } = composition({ sessionProjections: undefined })
    const url = await start(services)
    const { status, body } = await read(url, "/session/team-tasks", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({ live: true, source: "service", enabled: true, tasks: [TASK] })
  }, 30_000)

  test("the goal is read for the session's own agent", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const { status, body } = await read(url, "/session/goal", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({ live: true, goal: GOAL })
    expect(calls.goalGet).toBe(1)
  }, 30_000)

  test("a live session without a goal answers null, not a missing session", async () => {
    const { services } = composition({ goals: { get: () => undefined } })
    const url = await start(services)
    const { status, body } = await read(url, "/session/goal", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({ live: true, goal: null })
  }, 30_000)

  test("jobs are listed for the session id itself", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const { status, body } = await read(url, "/session/jobs", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({ live: true, jobs: [JOB] })
    expect(calls.jobsList).toEqual([ROOT])
  }, 30_000)

  test("one job and its settlement are read for the session id; a cold session is live:false", async () => {
    const { services, calls } = composition()
    const url = await start(services)
    const got = await read(url, `/session/jobs/get?sessionId=${ROOT}&jobId=bash-1`)
    expect(got.status).toBe(200)
    expect(got.body).toEqual({ live: true, job: JOB })
    const waited = await read(url, `/session/jobs/wait?sessionId=${ROOT}&jobId=bash-1&timeoutMs=50`)
    expect(waited.status).toBe(200)
    expect(waited.body).toEqual({ live: true, job: JOB })
    expect(calls.jobsGet).toEqual([`bash-1:${ROOT}`])
    expect(calls.jobsWait).toEqual([`bash-1:50:${ROOT}`])

    const cold = await read(url, `/session/jobs/get?sessionId=ses_cold&jobId=bash-1`)
    expect(cold.status).toBe(200)
    expect(cold.body).toEqual({ live: false })
    const coldWait = await read(url, `/session/jobs/wait?sessionId=ses_cold&jobId=bash-1`)
    expect(coldWait.status).toBe(200)
    expect(coldWait.body).toEqual({ live: false })
    expect(calls.jobsGet).toHaveLength(1)
    expect(calls.jobsWait).toHaveLength(1)
  }, 30_000)

  test("jobs get/wait refuse a missing registry and an invalid wait bound", async () => {
    const { services } = composition({ jobs: undefined })
    const url = await start(services)
    const got = await read(url, `/session/jobs/get?sessionId=${ROOT}&jobId=bash-1`)
    expect(got.status).toBe(501)
    expect(got.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
    const waited = await read(url, `/session/jobs/wait?sessionId=${ROOT}&jobId=bash-1`)
    expect(waited.status).toBe(501)
    expect(waited.body).toMatchObject({ error: { code: "NOT_MOUNTED" } })

    const { services: live } = composition()
    const url2 = await start(live)
    const invalid = await read(url2, `/session/jobs/wait?sessionId=${ROOT}&jobId=bash-1&timeoutMs=0`)
    expect(invalid.status).toBe(400)
    expect(invalid.body).toMatchObject({ error: { code: "INVALID_REQUEST" } })
  }, 30_000)

  test("the subagent tree names the root and reports the tree capacity", async () => {
    const url = await start()
    const root = await read(url, "/session/subagent-tree", ROOT)
    expect(root.status).toBe(200)
    expect(root.body).toEqual({
      live: true,
      root: { sessionId: ROOT, isSelf: true },
      capacity: { running: 2, limit: 8 },
    })

    const child = await read(url, "/session/subagent-tree", CHILD)
    expect(child.body).toEqual({
      live: true,
      root: { sessionId: ROOT, isSelf: false },
      capacity: { running: 2, limit: 8 },
    })
  }, 30_000)

  test("a capacity the runtime cannot report stays null, never 0", async () => {
    // DSH 0.2.2's SubagentRuntime has no `capacityOf`.
    const { services } = composition({ subagents: { rootOf: () => rootAgent } })
    const url = await start(services)
    const { status, body } = await read(url, "/session/subagent-tree", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({ live: true, root: { sessionId: ROOT, isSelf: true }, capacity: null })
  }, 30_000)
})

describe("M10-C-4 S1: a failing native read stays classified", () => {
  test("an unclassified native failure answers BRIDGE_READ_FAILED", async () => {
    const { services } = composition({
      goals: {
        get: () => {
          throw new Error("the goal projection exploded")
        },
      },
    })
    const url = await start(services)
    const { status, body } = await read(url, "/session/goal", ROOT)
    expect(status).toBe(502)
    expect(body).toMatchObject({ error: { code: "BRIDGE_READ_FAILED", message: "the goal projection exploded" } })
  }, 30_000)

  test("a classified native failure keeps its own code", async () => {
    const { services } = composition({
      subagents: {
        rootOf: () => {
          throw Object.assign(new Error("agent has no active runtime owner"), { code: "UNAUTHORIZED" })
        },
      },
    })
    const url = await start(services)
    const { status, body } = await read(url, "/session/subagent-tree", ROOT)
    expect(status).toBe(500)
    expect(body).toMatchObject({ error: { code: "UNAUTHORIZED" } })
  }, 30_000)

  test("a tree that needs a subagent provider this composition lacks is NOT_MOUNTED", async () => {
    const { services } = composition({
      subagents: {
        rootOf: () => {
          throw Object.assign(new Error("continuable subagents require the agents service"), {
            code: "CONTINUATION_UNAVAILABLE",
          })
        },
      },
    })
    const url = await start(services)
    const { status, body } = await read(url, "/session/subagent-tree", ROOT)
    expect(status).toBe(501)
    expect(body).toMatchObject({ error: { code: "NOT_MOUNTED" } })
  }, 30_000)

  test("a projection read that throws falls back to the service path", async () => {
    const { services, calls } = composition({
      sessionProjections: {
        snapshot: () => {
          throw new Error("the wire view rejected this state")
        },
      },
    })
    const url = await start(services)
    const { status, body } = await read(url, "/session/team-tasks", ROOT)
    expect(status).toBe(200)
    expect(body).toEqual({ live: true, source: "service", enabled: true, tasks: [TASK] })
    expect(calls.listTasks).toBe(1)
  }, 30_000)
})
