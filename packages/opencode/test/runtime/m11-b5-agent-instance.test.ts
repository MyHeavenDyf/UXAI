import { describe, expect, test } from "bun:test"
import {
  agentInstanceEnrichment,
  agentInstanceFacts,
  agentInstanceFamily,
  agentInstancePlanFlags,
  agentInstanceStatus,
  buildAgentInstance,
} from "../../src/runtime/agent-instance"

const mapping = (overrides: Partial<{ dshSessionID: string; octoSessionID: string; parentDSHSessionID: string }> = {}) => ({
  dshSessionID: "ses_c1",
  octoSessionID: "octo_c1",
  directory: "/ws",
  agent: "octo_make",
  title: "Child",
  parentDSHSessionID: "ses_root",
  agentPreset: "worker",
  provider: "p",
  model: "m",
  createdAt: 100,
  updatedAt: 200,
  ...overrides,
})

describe("M11-B-5 / M10-E agent instance facts", () => {
  test("header fields win, a subagent origin carries the parent, an ordinary fork does not", () => {
    const facts = agentInstanceFacts({
      headers: [
        { id: "ses_root", createdAt: 1, isSeeded: false },
        {
          header: {
            id: "ses_c1",
            parentSession: "ses_root",
            origin: "subagent",
            delegationDepth: 1,
            agentPreset: "header_preset",
            isSeeded: true,
            cwd: "/ws",
            createdAt: 2,
          },
          revision: 4,
        },
        // A historical ordinary fork keeps parentSession but has no subagent origin.
        { header: { id: "ses_fork", parentSession: "ses_root", isSeeded: true, createdAt: 3 } },
      ],
      summaries: [{ sessionId: "ses_c1", agentAvailable: true, running: false, updatedAt: 20 }],
      mappings: [mapping()],
    })
    const child = facts.find((fact) => fact.dshSessionID === "ses_c1")!
    expect(child).toMatchObject({
      productSessionID: "octo_c1",
      parentDSHSessionID: "ses_root",
      preset: "header_preset",
      agent: "octo_make",
      title: "Child",
      cwd: "/ws",
      origin: "subagent",
      delegationDepth: 1,
      isSeeded: true,
      provider: "p",
      model: "m",
      live: true,
      running: false,
      createdAt: 2,
      updatedAt: 20,
    })
    expect(facts.find((fact) => fact.dshSessionID === "ses_fork")?.parentDSHSessionID).toBeUndefined()
  })

  test("a child without a header parent falls back to the summary's parentSessionId", () => {
    const facts = agentInstanceFacts({
      headers: [{ id: "ses_c1", origin: "subagent", createdAt: 2 }],
      summaries: [{ sessionId: "ses_c1", parentSessionId: "ses_root", agentAvailable: false, updatedAt: 20 }],
      mappings: [],
    })
    expect(facts.find((fact) => fact.dshSessionID === "ses_c1")).toMatchObject({
      parentDSHSessionID: "ses_root",
      origin: "subagent",
      live: false,
    })
  })

  test("reads the session summary's durable goal without the live projection", () => {
    const facts = agentInstanceFacts({
      headers: [{ id: "ses_goal", createdAt: 1 }],
      summaries: [
        {
          sessionId: "ses_goal",
          updatedAt: 20,
          goal: {
            goal: { id: "goal-1", objective: "Ship the workbench", phase: "active", revision: 2, maxGoalRounds: 4 },
            roundsStarted: 1,
            createdAt: 2,
            updatedAt: 20,
          },
        },
      ],
      mappings: [],
    })
    expect(facts.find((fact) => fact.dshSessionID === "ses_goal")).toMatchObject({
      goal: { objective: "Ship the workbench", phase: "active" },
    })
  })

  test("reads a goal nested in the session list projections", () => {
    const facts = agentInstanceFacts({
      headers: [{ id: "ses_goal", createdAt: 1 }],
      summaries: [
        {
          sessionId: "ses_goal",
          updatedAt: 20,
          projections: {
            values: {
              goal: {
                goal: { id: "goal-2", objective: "Verify global Goal overview", phase: "blocked", revision: 2 },
                roundsStarted: 1,
              },
            },
          },
        },
      ],
      mappings: [],
    })
    expect(facts.find((fact) => fact.dshSessionID === "ses_goal")).toMatchObject({
      goal: { objective: "Verify global Goal overview", phase: "blocked" },
    })
  })
})

describe("M11-B-5 / M10-E agent instance family and status", () => {
  const facts = agentInstanceFacts({
    headers: [
      { id: "ses_root", createdAt: 1, isSeeded: false },
      { id: "ses_c1", parentSession: "ses_root", origin: "subagent", agentPreset: "worker", createdAt: 2 },
      { id: "ses_c2", parentSession: "ses_root", origin: "subagent", agentPreset: "worker", createdAt: 3 },
      { id: "ses_other", createdAt: 4, isSeeded: false },
    ],
    summaries: [
      { sessionId: "ses_root", agentAvailable: true, running: false, updatedAt: 10 },
      { sessionId: "ses_c1", agentAvailable: true, running: true, updatedAt: 20 },
      { sessionId: "ses_c2", agentAvailable: true, running: false, updatedAt: 30 },
      { sessionId: "ses_other", agentAvailable: false, running: false, updatedAt: 40 },
    ],
    mappings: [],
  })

  test("the family is the root plus descendants; same-preset siblings stay separate", () => {
    const family = agentInstanceFamily(facts, "ses_c2")
    expect(family.rootID).toBe("ses_root")
    expect(family.ids.sort()).toEqual(["ses_c1", "ses_c2", "ses_root"])
    expect(agentInstanceFamily(facts, "ses_missing")).toEqual({ rootID: undefined, ids: [] })

    const instances = facts
      .filter((fact) => family.ids.includes(fact.dshSessionID))
      .map((fact) => buildAgentInstance(fact))
    expect(new Set(instances.map((instance) => instance.id)).size).toBe(instances.length)
    expect(instances.filter((instance) => instance.preset === "worker").map((instance) => instance.id)).toEqual([
      "dsh:ses_c1",
      "dsh:ses_c2",
    ])
  })

  test("status only reports what the sources prove; a cold session is never idle", () => {
    const instances = facts.map((fact) => buildAgentInstance(fact))
    const byID = new Map(instances.map((instance) => [instance.dshSessionID, instance]))
    expect(byID.get("ses_root")?.status).toBe("idle")
    expect(byID.get("ses_c1")?.status).toBe("running")
    expect(byID.get("ses_c2")?.status).toBe("idle")
    expect(byID.get("ses_other")?.status).toBe("unknown")

    const queued = buildAgentInstance({ dshSessionID: "ses_q", live: true, running: false, queued: true })
    expect(queued.status).toBe("queued")
    const missing = buildAgentInstance({ dshSessionID: "ses_unknown" })
    expect(missing).toMatchObject({ id: "dsh:ses_unknown", status: "unknown" })
    expect(missing.live).toBeUndefined()
    expect(missing.startedAt).toBeUndefined()
  })

  test("a live non-seeded subagent without turn evidence is starting; roots/seeded stay idle", () => {
    const starting = buildAgentInstance({
      dshSessionID: "ses_starting",
      live: true,
      origin: "subagent",
      isSeeded: false,
      createdAt: 1,
      catalog: { id: "ses_starting" },
    })
    expect(starting.status).toBe("starting")
    expect(buildAgentInstance({ dshSessionID: "ses_root_start", live: true, createdAt: 1 }).status).toBe("idle")
    expect(
      buildAgentInstance({
        dshSessionID: "ses_seeded_start",
        live: true,
        origin: "subagent",
        isSeeded: true,
        createdAt: 1,
        catalog: { id: "ses_seeded_start" },
      })
        .status,
    ).toBe("idle")
    expect(
      buildAgentInstance({
        dshSessionID: "ses_turn_start",
        live: true,
        origin: "subagent",
        createdAt: 1,
        currentTurn: 1,
        catalog: { id: "ses_turn_start" },
      })
        .status,
    ).toBe("idle")
    expect(
      buildAgentInstance({
        dshSessionID: "ses_running_start",
        live: true,
        origin: "subagent",
        createdAt: 1,
        running: true,
        catalog: { id: "ses_running_start" },
      })
        .status,
    ).toBe("running")
    expect(
      buildAgentInstance({ dshSessionID: "ses_cold_start", origin: "subagent", createdAt: 1 }).status,
    ).toBe("unknown")
  })

  test("plan worker flags cover lost and recovering without mislabeling the owner", () => {
    const flags = agentInstancePlanFlags(
      [
        {
          sessionID: "octo_owner",
          steps: [{ workerSessionID: "octo_worker", status: "running", state: "recovering", ownerAlive: false }],
        },
        {
          sessionID: "octo_owner_2",
          steps: [{ status: "running", state: "recovering", ownerAlive: false }],
        },
        {
          sessionID: "octo_owner_3",
          steps: [{ workerSessionID: "octo_worker_3", status: "queued", state: "queued", ownerAlive: false }],
        },
        {
          sessionID: "octo_owner_4",
          steps: [{ workerSessionID: "octo_worker_4", status: "running", state: "running", ownerAlive: true }],
        },
        {
          sessionID: "octo_owner_5",
          steps: [{ workerSessionID: "octo_worker_5", status: "running", state: "recovering" }],
        },
        {
          sessionID: "octo_owner_6",
          steps: [{ workerSessionID: "octo_worker_6", status: "queued", state: "queued_after_interruption" }],
        },
      ],
      [
        "octo_owner",
        "octo_worker",
        "octo_owner_2",
        "octo_owner_3",
        "octo_worker_3",
        "octo_owner_4",
        "octo_worker_4",
        "octo_owner_5",
        "octo_worker_5",
        "octo_owner_6",
        "octo_worker_6",
      ],
    )
    expect([...flags.keys()].sort()).toEqual(["octo_owner_2", "octo_worker", "octo_worker_5", "octo_worker_6"])
    expect(flags.get("octo_worker")).toEqual({ planLost: true })
    expect(flags.get("octo_owner_2")).toEqual({ planLost: true })
    expect(flags.get("octo_worker_5")).toEqual({ planRecovering: true })
    expect(flags.get("octo_worker_6")).toEqual({ planRecovering: true })
    expect(flags.get("octo_owner_5")).toBeUndefined()
    expect(agentInstanceStatus({ dshSessionID: "ses_lost", live: true, running: true, planLost: true })).toBe("lost")
    expect(agentInstanceStatus({ dshSessionID: "ses_rec", planRecovering: true })).toBe("recovering")
    expect(agentInstanceStatus({ dshSessionID: "ses_rec_live", live: true, running: true, planRecovering: true })).toBe(
      "running",
    )
    expect(agentInstanceStatus({ dshSessionID: "ses_rec_idle", live: true, running: false, planRecovering: true })).toBe(
      "recovering",
    )
    expect(agentInstanceStatus({ dshSessionID: "ses_ok", live: true, running: true })).toBe("running")
  })
})

describe("M11-B-5 / M10-E agent instance enrichment", () => {
  test("timing, catalog, goal and task ownership keep their DSH fields", () => {
    const enriched = agentInstanceEnrichment({
      subagentTiming: { active: { since: 10, through: 20 }, settledMs: 5, lastTurnCompleted: true, lastTurnEndedAt: 30 },
      subagentCatalog: [{ id: "ses_child", createdAt: 1, mode: "continuable", label: "worker", name: "worker-1" }],
      goal: { objective: "ship", phase: "active" },
      agentTeam: { tasks: [{ id: "t1", subject: "do it", status: "in_progress", revision: 2, ownerId: "ses_child" }] },
    })
    expect(enriched.timing).toEqual({
      active: { since: 10, through: 20 },
      settledMs: 5,
      lastTurnCompleted: true,
      lastTurnEndedAt: 30,
    })
    expect(enriched.catalog).toEqual([
      { id: "ses_child", createdAt: 1, mode: "continuable", label: "worker", name: "worker-1" },
    ])
    expect(enriched.goal).toEqual({ objective: "ship", phase: "active" })
    expect(enriched.tasks).toEqual([
      { id: "t1", subject: "do it", status: "in_progress", revision: 2, ownerId: "ses_child" },
    ])

    const instance = buildAgentInstance({
      dshSessionID: "ses_c1",
      productSessionID: "octo_c1",
      parentDSHSessionID: "ses_root",
      live: true,
      running: false,
      createdAt: 2,
      updatedAt: 20,
      currentTurn: 3,
      currentStep: 4,
      timing: enriched.timing!,
      catalog: enriched.catalog[0],
      goal: enriched.goal,
      currentTask: { id: "t1", subject: "do it", status: "in_progress", revision: 2 },
    })
    expect(instance).toMatchObject({
      id: "dsh:ses_c1",
      parentInstanceID: "dsh:ses_root",
      currentStep: { turn: 3, step: 4 },
      startedAt: 2,
      heartbeatAt: 20,
      updatedAt: 20,
      status: "running",
    })
    expect(instance.catalog?.name).toBe("worker-1")
    expect(instance.goal?.objective).toBe("ship")
    expect(instance.currentTask?.id).toBe("t1")
  })

  test("unknown projection shapes do not become values", () => {
    expect(agentInstanceEnrichment({})).toEqual({ timing: undefined, catalog: [], goal: undefined, tasks: [] })
    expect(agentInstanceEnrichment({ subagentCatalog: [{ nope: true }], agentTeam: { tasks: [{ id: "x" }] } })).toEqual({
      timing: undefined,
      catalog: [],
      goal: undefined,
      tasks: [],
    })
  })

  test("surfaces a persisted Team projection failure without inventing tasks", () => {
    const failure = 'team task "task-2" revision is not contiguous'
    const enriched = agentInstanceEnrichment({ agentTeam: { failure, tasks: [] } })
    expect(enriched.teamFailure).toBe(failure)
    expect(enriched.tasks).toEqual([])

    const instance = buildAgentInstance({ dshSessionID: "ses_root", teamFailure: failure })
    expect(instance.teamFailure).toBe(failure)
  })
})

describe("M11-B-5 / M10-E finishedAt evidence", () => {
  test("finishedAt comes from the last DSH turn end and is suppressed while a turn is active", () => {
    expect(
      buildAgentInstance({ dshSessionID: "ses_1", live: true, lastTurnEnd: { kind: "completed", at: 1234 } })
        .finishedAt,
    ).toBe(1234)
    expect(
      buildAgentInstance({
        dshSessionID: "ses_2",
        live: true,
        running: false,
        timing: { lastTurnCompleted: true, lastTurnEndedAt: 5678 },
      }).finishedAt,
    ).toBe(5678)
    expect(
      buildAgentInstance({
        dshSessionID: "ses_3",
        live: true,
        running: true,
        timing: { active: { since: 1, through: 2 }, lastTurnEndedAt: 5678 },
      }).finishedAt,
    ).toBeUndefined()
    expect(buildAgentInstance({ dshSessionID: "ses_4", live: false }).finishedAt).toBeUndefined()
  })
})

describe("M11-B-5 / M10-E agent instance status evidence", () => {
  test("waiting states come from open calls and pending approvals", () => {
    expect(
      agentInstanceStatus({
        dshSessionID: "ses_a",
        live: true,
        running: true,
        pendingApprovals: 1,
        openToolCalls: [{ callId: "c1", name: "bash" }],
      }),
    ).toBe("waiting_approval")
    expect(
      agentInstanceStatus({
        dshSessionID: "ses_b",
        live: true,
        running: true,
        openToolCalls: [{ callId: "c1", name: "wait_agent" }],
      }),
    ).toBe("waiting_agent")
    expect(
      agentInstanceStatus({
        dshSessionID: "ses_c",
        live: true,
        running: true,
        openToolCalls: [{ callId: "c1", name: "bash" }],
      }),
    ).toBe("waiting_tool")
    // A cold session never shows a live waiting state from stale evidence.
    expect(
      agentInstanceStatus({
        dshSessionID: "ses_d",
        live: false,
        running: false,
        openToolCalls: [{ callId: "c1", name: "bash" }],
      }),
    ).toBe("unknown")
  })

  test("DSH turn/end kinds and a blocked goal map to exact terminal states", () => {
    expect(agentInstanceStatus({ dshSessionID: "ses_1", live: true, lastTurnEnd: { kind: "completed" } })).toBe("idle")
    expect(
      agentInstanceStatus({
        dshSessionID: "ses_2",
        live: true,
        origin: "subagent",
        lastTurnEnd: { kind: "completed" },
      }),
    ).toBe("succeeded")
    expect(agentInstanceStatus({ dshSessionID: "ses_3", live: true, lastTurnEnd: { kind: "error" } })).toBe("failed")
    expect(agentInstanceStatus({ dshSessionID: "ses_4", live: true, lastTurnEnd: { kind: "interrupted" } })).toBe(
      "failed",
    )
    expect(agentInstanceStatus({ dshSessionID: "ses_5", live: true, lastTurnEnd: { kind: "aborted" } })).toBe(
      "cancelled",
    )
    expect(agentInstanceStatus({ dshSessionID: "ses_6", live: true, lastTurnEnd: { kind: "blocked" } })).toBe(
      "blocked",
    )
    expect(agentInstanceStatus({ dshSessionID: "ses_7", live: true, goal: { phase: "blocked" } })).toBe("blocked")
  })

  test("queued and idle require a live session; no evidence stays unknown", () => {
    expect(agentInstanceStatus({ dshSessionID: "ses_q", live: true, running: false, queued: true })).toBe("queued")
    expect(agentInstanceStatus({ dshSessionID: "ses_i", live: true, running: false })).toBe("idle")
    expect(agentInstanceStatus({ dshSessionID: "ses_u" })).toBe("unknown")
    expect(agentInstanceStatus({ dshSessionID: "ses_cold", live: false, running: false })).toBe("unknown")
  })
})
