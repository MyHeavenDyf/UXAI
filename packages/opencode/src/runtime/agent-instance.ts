/**
 * M11-B-5 / M10-E (E-1 / E-2): the product-side Agent Instance read model.
 *
 * Every identity fact comes from DSH (session headers, list summaries, the
 * `subagentCatalog` / `subagentTiming` / `agentTeam` / `goal` projections) or
 * from the product's own session mapping and runtime-instance registry. A
 * missing value stays absent — it is never filled with a default, and a cold
 * session is not shown as idle.
 *
 * The instance id is derived from the durable DSH session id, so the same
 * instance keeps its identity across a runtime restart (E-4). Product-specific
 * display data is an overlay and does not change the id.
 */

/** States the instance model can report; only a subset is derivable today. */
export type AgentInstanceStatus =
  | "starting"
  | "running"
  | "waiting_tool"
  | "waiting_agent"
  | "waiting_approval"
  | "queued"
  | "blocked"
  | "recovering"
  | "failed"
  | "lost"
  | "succeeded"
  | "cancelled"
  | "idle"
  | "unknown"

/** DSH's `subagentTiming` wire view, kept field by field. */
export type AgentInstanceTiming = {
  settledMs?: number
  active?: { since: number; through: number }
  lastTurnCompleted?: boolean
  lastTurnEndedAt?: number
}

/** One direct child from DSH's `subagentCatalog` projection. */
export type AgentInstanceCatalogEntry = {
  id: string
  createdAt?: number
  mode?: "one-shot" | "continuable" | "external" | "unknown" | string
  label?: string
  name?: string
}

/** The instance's own DSH goal projection (a goal is per session). */
export type AgentInstanceGoal = {
  objective?: string
  phase?: string
}

/** One task the instance owns on DSH's native task board. */
export type AgentInstanceTask = {
  id: string
  subject: string
  status: "pending" | "in_progress" | "completed" | "deleted" | string
  revision?: number
}

/** DSH's own turn/end kind, as the event bridge saw it. */
export type AgentInstanceTurnEnd = {
  turn?: number
  kind?: string
  at?: number
}

/** Raw facts collected for one DSH session before the tree is assembled. */
export type AgentInstanceFacts = {
  dshSessionID: string
  productSessionID?: string
  parentDSHSessionID?: string
  preset?: string
  agent?: string
  title?: string
  cwd?: string
  origin?: string
  delegationDepth?: number
  isSeeded?: boolean
  provider?: string
  model?: string
  runtimeInstanceID?: string
  currentTurn?: number
  currentStep?: number
  live?: boolean
  running?: boolean
  queued?: boolean
  openToolCalls?: Array<{ callId: string; name: string }>
  pendingApprovals?: number
  lastTurnEnd?: AgentInstanceTurnEnd
  createdAt?: number
  updatedAt?: number
  timing?: AgentInstanceTiming
  catalog?: AgentInstanceCatalogEntry
  goal?: AgentInstanceGoal
  currentTask?: AgentInstanceTask
  /** The native Team projection's persisted-state failure, when DSH reports one. */
  teamFailure?: string
  /**
   * The product plan step this instance is executing was a running attempt
   * whose owner process is gone. This is product execution evidence, not a
   * DSH lifecycle field; it lets E-1 report `lost` for a lost plan worker.
   */
  planLost?: boolean
  /**
   * The product plan step this instance is executing is waiting for recovery
   * (a running retry or an interrupted queued step). This is product execution
   * evidence; DSH live/terminal evidence still takes precedence.
   */
  planRecovering?: boolean
}

export type RuntimeAgentInstance = {
  id: string
  dshSessionID: string
  productSessionID?: string
  parentInstanceID?: string
  parentDSHSessionID?: string
  preset?: string
  agent?: string
  title?: string
  cwd?: string
  origin?: string
  delegationDepth?: number
  isSeeded?: boolean
  provider?: string
  model?: string
  runtimeInstanceID?: string
  currentStep?: { turn: number; step: number }
  startedAt?: number
  finishedAt?: number
  heartbeatAt?: number
  updatedAt?: number
  live?: boolean
  running?: boolean
  queued?: boolean
  status: AgentInstanceStatus
  timing?: AgentInstanceTiming
  catalog?: AgentInstanceCatalogEntry
  goal?: AgentInstanceGoal
  currentTask?: AgentInstanceTask
  teamFailure?: string
}

/** The stable instance id of one DSH session. */
export function agentInstanceID(dshSessionID: string) {
  return `dsh:${dshSessionID}`
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/** DSH goal projections wrap the goal under `goal`; direct test inputs may not. */
function goalRecordOf(value: unknown): Record<string, unknown> {
  const record = asRecord(value)
  return record.goal !== undefined ? asRecord(record.goal) : record
}

function stringOf(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function numberOf(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function booleanOf(value: unknown) {
  return typeof value === "boolean" ? value : undefined
}

/**
 * The session header of a persistence entry.
 *
 * 0.2.2/0.3 list `SessionPersistenceSnapshot` (`{ header, revision, … }`), so
 * the header sits one level down; the flat shape is still accepted for older
 * stubs (M11-0-10).
 */
function headerOf(entry: unknown) {
  const record = asRecord(entry)
  const header = asRecord(record.header)
  return Object.keys(header).length > 0 ? header : record
}

function timingOf(value: unknown): AgentInstanceTiming | undefined {
  const record = asRecord(value)
  if (Object.keys(record).length === 0) return undefined
  const active = asRecord(record.active)
  const timing: AgentInstanceTiming = {}
  if (typeof record.settledMs === "number") timing.settledMs = record.settledMs
  if (typeof record.lastTurnCompleted === "boolean") timing.lastTurnCompleted = record.lastTurnCompleted
  if (typeof record.lastTurnEndedAt === "number") timing.lastTurnEndedAt = record.lastTurnEndedAt
  if (typeof active.since === "number" && typeof active.through === "number") {
    timing.active = { since: active.since, through: active.through }
  }
  return Object.keys(timing).length > 0 ? timing : undefined
}

function catalogEntryOf(value: unknown): AgentInstanceCatalogEntry | undefined {
  const record = asRecord(value)
  const id = stringOf(record.id)
  if (id === undefined) return undefined
  const createdAt = numberOf(record.createdAt)
  const mode = stringOf(record.mode)
  const label = stringOf(record.label)
  const name = stringOf(record.name)
  return {
    id,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(mode === undefined ? {} : { mode }),
    ...(label === undefined ? {} : { label }),
    ...(name === undefined ? {} : { name }),
  }
}

/** Normalize the projection units that describe one instance. */
export function agentInstanceEnrichment(values: Record<string, unknown> | undefined) {
  const data = asRecord(values)
  const timing = timingOf(data.subagentTiming)
  const catalog = Array.isArray(data.subagentCatalog)
    ? data.subagentCatalog.map(catalogEntryOf).filter((entry): entry is AgentInstanceCatalogEntry => entry !== undefined)
    : []
  const goalRecord = goalRecordOf(data.goal)
  const objective = stringOf(goalRecord.objective)
  const phase = stringOf(goalRecord.phase)
  const goal =
    objective === undefined && phase === undefined
      ? undefined
      : {
          ...(objective === undefined ? {} : { objective }),
          ...(phase === undefined ? {} : { phase }),
        }
  const team = asRecord(data.agentTeam)
  const teamFailure = stringOf(team.failure)
  const tasks = Array.isArray(team.tasks)
    ? team.tasks
        .map((value) => {
          const record = asRecord(value)
          const id = stringOf(record.id)
          const subject = stringOf(record.subject)
          const status = stringOf(record.status)
          if (id === undefined || subject === undefined || status === undefined) return undefined
          return {
            id,
            subject,
            status,
            ...(numberOf(record.revision) === undefined ? {} : { revision: numberOf(record.revision)! }),
            ownerId: stringOf(record.ownerId),
          }
        })
        .filter((task): task is NonNullable<typeof task> => task !== undefined)
    : []
  return { timing, catalog, goal, tasks, ...(teamFailure === undefined ? {} : { teamFailure }) }
}

export type AgentInstanceTaskWithOwner = AgentInstanceTask & { ownerId?: string }

/**
 * Assemble one fact per session from the three DSH/product sources.
 *
 * `parentSession` in a header is an agent-delegation edge only when the header
 * says `origin: "subagent"` (ordinary forks may keep a historical parent); the
 * product mapping's `parentDSHSessionID` is the fallback for a mapped child
 * whose header has no origin yet.
 */
export function agentInstanceFacts(input: {
  headers: readonly unknown[]
  summaries: readonly unknown[]
  mappings: readonly {
    dshSessionID: string
    octoSessionID: string
    directory?: string
    agent?: string
    title?: string
    parentDSHSessionID?: string
    origin?: string
    agentPreset?: string
    provider?: string
    model?: string
    createdAt?: number
    updatedAt?: number
  }[]
}): AgentInstanceFacts[] {
  const headers = new Map<string, Record<string, unknown>>()
  for (const entry of input.headers) {
    const header = headerOf(entry)
    const id = stringOf(header.id) ?? stringOf(asRecord(entry).sessionId) ?? stringOf(asRecord(entry).id)
    if (id !== undefined) headers.set(id, header)
  }
  const summaries = new Map<string, Record<string, unknown>>()
  for (const entry of input.summaries) {
    const summary = asRecord(entry)
    const id = stringOf(summary.sessionId) ?? stringOf(summary.id)
    if (id !== undefined) summaries.set(id, summary)
  }
  const mappings = new Map(input.mappings.map((mapping) => [mapping.dshSessionID, mapping]))
  const ids = new Set([...headers.keys(), ...summaries.keys(), ...mappings.keys()])

  return [...ids]
    .map((id) => {
      const header = headers.get(id)
      const summary = summaries.get(id)
      const mapping = mappings.get(id)
      const summaryGoal = asRecord(summary?.goal)
      const projectedGoal = asRecord(asRecord(asRecord(summary?.projections).values).goal)
      const goalRecord = goalRecordOf(Object.keys(summaryGoal).length > 0 ? summaryGoal : projectedGoal)
      const goalObjective = stringOf(goalRecord.objective)
      const goalPhase = stringOf(goalRecord.phase)
      const goal =
        goalObjective === undefined && goalPhase === undefined
          ? undefined
          : {
              ...(goalObjective === undefined ? {} : { objective: goalObjective }),
              ...(goalPhase === undefined ? {} : { phase: goalPhase }),
            }
      const origin = stringOf(header?.origin) ?? stringOf(summary?.origin) ?? mapping?.origin
      const headerParent = stringOf(header?.parentSession)
      const summaryParent = stringOf(summary?.parentSessionId)
      const parent =
        origin === "subagent"
          ? headerParent ?? summaryParent ?? mapping?.parentDSHSessionID
          : origin === undefined
            ? mapping?.parentDSHSessionID
            : undefined
      const preset = stringOf(header?.agentPreset) ?? mapping?.agentPreset
      const cwd = stringOf(header?.cwd) ?? mapping?.directory ?? stringOf(summary?.cwd)
      const createdAt = numberOf(header?.createdAt) ?? mapping?.createdAt
      const updatedAt = numberOf(summary?.updatedAt) ?? mapping?.updatedAt
      const delegationDepth = numberOf(header?.delegationDepth)
      const isSeeded = booleanOf(header?.isSeeded)
      const live = booleanOf(summary?.agentAvailable)
      const running = booleanOf(summary?.running)
      return {
        dshSessionID: id,
        ...(mapping?.octoSessionID === undefined ? {} : { productSessionID: mapping.octoSessionID }),
        ...(parent === undefined ? {} : { parentDSHSessionID: parent }),
        ...(preset === undefined ? {} : { preset }),
        ...(mapping?.agent === undefined ? {} : { agent: mapping.agent }),
        ...(mapping?.title === undefined ? {} : { title: mapping.title }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(origin === undefined ? {} : { origin }),
        ...(delegationDepth === undefined ? {} : { delegationDepth }),
        ...(isSeeded === undefined ? {} : { isSeeded }),
        ...(mapping?.provider === undefined ? {} : { provider: mapping.provider }),
        ...(mapping?.model === undefined ? {} : { model: mapping.model }),
        ...(live === undefined ? {} : { live }),
        ...(running === undefined ? {} : { running }),
        ...(goal === undefined ? {} : { goal }),
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
      }
    })
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.dshSessionID.localeCompare(b.dshSessionID))
}

/**
 * The instance family of one requested session: its root and every descendant
 * whose parent edge reaches that root. A cycle in bad data cannot loop forever.
 */
export function agentInstanceFamily(facts: readonly AgentInstanceFacts[], requested: string) {
  const byID = new Map(facts.map((fact) => [fact.dshSessionID, fact]))
  if (!byID.has(requested)) return { rootID: undefined, ids: [] as string[] }
  let root = requested
  const seen = new Set<string>([requested])
  for (;;) {
    const parent = byID.get(root)?.parentDSHSessionID
    if (parent === undefined || !byID.has(parent) || seen.has(parent)) break
    seen.add(parent)
    root = parent
  }
  const children = new Map<string, string[]>()
  for (const fact of facts) {
    if (fact.parentDSHSessionID === undefined) continue
    const list = children.get(fact.parentDSHSessionID) ?? []
    list.push(fact.dshSessionID)
    children.set(fact.parentDSHSessionID, list)
  }
  const ids: string[] = []
  const queue = [root]
  const visited = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    ids.push(id)
    for (const child of children.get(id) ?? []) queue.push(child)
  }
  return { rootID: root, ids }
}

/**
 * The status the evidence proves (M11-B-5 / E-1).
 *
 * - waiting_approval / waiting_agent / waiting_tool come from the live tool
 *   calls and approval ids the event bridge holds for the session;
 * - running comes from DSH's summary or an active timing window, queued from
 *   its current queue;
 * - blocked / failed / cancelled / succeeded come from DSH's own turn/end kind
 *   (and a blocked goal), never from a guess about what an error might mean;
 * - idle is reserved for a live session with nothing outstanding; a cold
 *   instance is unknown unless its durable turn/end proves otherwise.
 */
export function agentInstanceStatus(fact: AgentInstanceFacts): AgentInstanceStatus {
  if (fact.planLost === true) return "lost"
  const active = fact.live === true || fact.running === true || fact.timing?.active !== undefined
  if (active) {
    if ((fact.pendingApprovals ?? 0) > 0) return "waiting_approval"
    const open = fact.openToolCalls ?? []
    if (open.some((call) => call.name === "wait_agent" || call.name === "subagent" || call.name === "subagent_fork")) {
      return "waiting_agent"
    }
    if (open.length > 0) return "waiting_tool"
    if (fact.running === true || fact.timing?.active !== undefined) return "running"
    if (fact.queued === true) return "queued"
    if (fact.planRecovering === true) return "recovering"
    if (isStartingSubagent(fact)) return "starting"
  }
  const kind = fact.lastTurnEnd?.kind
  if (kind === "blocked" || fact.goal?.phase === "blocked") return "blocked"
  if (kind === "error" || kind === "interrupted") return "failed"
  if (kind === "aborted") return "cancelled"
  if (kind === "completed" && fact.origin === "subagent") return "succeeded"
  if (active) return "idle"
  if (fact.planRecovering === true) return "recovering"
  return "unknown"
}

/**
 * A live, non-seeded subagent with no turn evidence is still in its startup
 * window: DSH has created/listed the session, but it has not started or ended
 * a turn. Roots, seeded children and children with any turn/timing evidence
 * stay idle/terminal instead. The parent's catalog entry is required as
 * evidence that DSH knows this child; a cold session never becomes starting.
 */
function isStartingSubagent(fact: AgentInstanceFacts) {
  return (
    fact.live === true &&
    fact.origin === "subagent" &&
    fact.isSeeded !== true &&
    fact.createdAt !== undefined &&
    fact.catalog !== undefined &&
    fact.running !== true &&
    fact.queued !== true &&
    fact.currentTurn === undefined &&
    fact.currentStep === undefined &&
    fact.lastTurnEnd === undefined &&
    fact.timing?.active === undefined &&
    fact.timing?.lastTurnEndedAt === undefined
  )
}

/**
 * Product-plan evidence for E-1 `lost`: a running step whose owner process is
 * gone can no longer be executed by that worker. Only the step's actual worker
 * session is marked; the plan owner is not lost just because a delegated
 * worker died. A step without an explicit worker executes in the plan owner
 * session, so the owner is the worker in that case.
 */
export function agentInstancePlanFlags(
  plans: readonly {
    sessionID?: string
    steps: readonly {
      workerSessionID?: string
      status: string
      state: string
      ownerAlive?: boolean
    }[]
  }[],
  productSessionIDs: Iterable<string>,
): Map<string, { planLost?: true; planRecovering?: true }> {
  const wanted = new Set(productSessionIDs)
  const flags = new Map<string, { planLost?: true; planRecovering?: true }>()
  for (const plan of plans) {
    for (const step of plan.steps) {
      const worker = step.workerSessionID ?? plan.sessionID
      if (worker === undefined || !wanted.has(worker)) continue
      const current = flags.get(worker) ?? {}
      if (step.status === "running" && step.ownerAlive === false) {
        flags.set(worker, { ...current, planLost: true })
        continue
      }
      if (step.state === "recovering" || step.state === "queued_after_interruption") {
        flags.set(worker, { ...current, planRecovering: true })
      }
    }
  }
  return flags
}

/** One product-facing instance built from the facts above. */
export function buildAgentInstance(fact: AgentInstanceFacts): RuntimeAgentInstance {
  const status = agentInstanceStatus(fact)
  const finishedAt =
    fact.lastTurnEnd?.at ??
    (fact.timing?.active === undefined ? fact.timing?.lastTurnEndedAt : undefined)
  return {
    id: agentInstanceID(fact.dshSessionID),
    dshSessionID: fact.dshSessionID,
    ...(fact.productSessionID === undefined ? {} : { productSessionID: fact.productSessionID }),
    ...(fact.parentDSHSessionID === undefined
      ? {}
      : {
          parentInstanceID: agentInstanceID(fact.parentDSHSessionID),
          parentDSHSessionID: fact.parentDSHSessionID,
        }),
    ...(fact.preset === undefined ? {} : { preset: fact.preset }),
    ...(fact.agent === undefined ? {} : { agent: fact.agent }),
    ...(fact.title === undefined ? {} : { title: fact.title }),
    ...(fact.cwd === undefined ? {} : { cwd: fact.cwd }),
    ...(fact.origin === undefined ? {} : { origin: fact.origin }),
    ...(fact.delegationDepth === undefined ? {} : { delegationDepth: fact.delegationDepth }),
    ...(fact.isSeeded === undefined ? {} : { isSeeded: fact.isSeeded }),
    ...(fact.provider === undefined ? {} : { provider: fact.provider }),
    ...(fact.model === undefined ? {} : { model: fact.model }),
    ...(fact.runtimeInstanceID === undefined ? {} : { runtimeInstanceID: fact.runtimeInstanceID }),
    ...(fact.currentTurn === undefined && fact.currentStep === undefined
      ? {}
      : { currentStep: { turn: fact.currentTurn ?? 0, step: fact.currentStep ?? 0 } }),
    ...(fact.createdAt === undefined ? {} : { startedAt: fact.createdAt }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(fact.timing?.active === undefined ? {} : { heartbeatAt: fact.timing.active.through }),
    ...(fact.updatedAt === undefined ? {} : { updatedAt: fact.updatedAt }),
    ...(fact.live === undefined ? {} : { live: fact.live }),
    ...(fact.running === undefined ? {} : { running: fact.running }),
    ...(fact.queued === undefined ? {} : { queued: fact.queued }),
    status,
    ...(fact.timing === undefined ? {} : { timing: fact.timing }),
    ...(fact.catalog === undefined ? {} : { catalog: fact.catalog }),
    ...(fact.goal === undefined ? {} : { goal: fact.goal }),
    ...(fact.currentTask === undefined ? {} : { currentTask: fact.currentTask }),
    ...(fact.teamFailure === undefined ? {} : { teamFailure: fact.teamFailure }),
  }
}

export * as RuntimeAgentInstance from "./agent-instance"
