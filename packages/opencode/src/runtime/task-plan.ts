import { Database } from "@/storage/db"
import path from "node:path"
import { realpathSync } from "node:fs"
import { TaskRegistry, type RuntimeTask, type TaskStatus } from "./task-registry"
import { Evidence, isCommandTool } from "./evidence"
import { AgentTaskEvents } from "./agent-task-events"
import { RuntimeSessionMap } from "./session-map"
import { RuntimeInstances } from "./runtime-registry"
import { Dispatch } from "./dispatch"
import { isBoardWriteActive } from "./task-board-write"
import { ApproveConflict, approveShapeProblems, resultFilesOf } from "./approve-version"

export { withBoardWrite } from "./task-board-write"

/**
 * Run a check-then-write mutation atomically across processes sharing this
 * database (ninth review P1-08/P1-09). Nested calls reuse the transaction.
 */
/**
 * Events published only after the transaction they belong to commits (M2).
 *
 * Publishing from inside the transaction let a rolled-back mutation announce
 * itself to the product SSE stream; clients then refetched a state that never
 * changed. A failed transaction now drops its events.
 *
 * M10-A-4: the queue used to be swapped per `atomic()` call and flushed as
 * soon as *that* call returned, so the events of a nested `atomic()` — or of
 * any `atomic()` running inside a caller's transaction — reached the bus while
 * the outermost transaction could still roll back. `Database.effect` is the
 * storage layer's own post-commit hook: it runs after the outermost commit and
 * is dropped with the rollback, so no depth counter is kept here.
 */
function publishAfterCommit(input: Parameters<typeof AgentTaskEvents.publish>[0]) {
  Database.effect(() => AgentTaskEvents.publish(input))
}

function atomic<T>(run: () => T): T {
  // Drizzle's `NotPromise` conditional type cannot infer a generic sync return.
  return Database.transaction((() => run()) as never, { behavior: "immediate" }) as T
}

function assertLegacyWrite(planId: string) {
  if (isBoardWriteActive()) return
  const plan = requirePlan(planId)
  if (planPayload(plan).source === "board") {
    throw new Error(`plan "${planId}" is board-backed; write through the DSH task board adapter`)
  }
}

export type PlanStepSpec = {
  /** Unique within the plan; also the step's stable task id suffix. */
  id: string
  title: string
  prompt?: string
  /** OctoAgent agent (DSH agent preset) the step is delegated to. */
  agent?: string
  dependsOn?: string[]
  /**
   * A step whose execution changes the outside world. An interrupted
   * side-effect step is never re-run automatically: it is requeued but stays
   * blocked until a caller claims it with `force`.
   */
  sideEffect?: boolean
  /** Total attempts allowed, including the first one. Defaults to 1 (no repair). */
  maxAttempts?: number
  /**
   * Require an explicit verification verdict when the step completes (P0-09).
   * A step without it can succeed at execution but only counts as accepted
   * together with the rest of the plan when the runner supplies a verification.
   */
  verify?: boolean
}

export type Verification = {
  passed: boolean
  /** When this verdict was recorded. */
  at?: number
  /** Where the verdict came from; command/test verdicts need command + exitCode. */
  kind?: "command" | "test" | "manual" | "external"
  command?: string
  exitCode?: number
  /** Human/tool summary (one of detail/evidence is required for a pass). */
  detail?: string
  /** Path/URL/id of independent evidence. */
  evidence?: string
  /**
   * Trusted host-generated evidence id (D-099). For side-effect steps the bridge
   * requires this (or auto-binds the latest evidence for the step/fence).
   */
  evidenceId?: string
  /** Product user who signed off a manual verdict (never the model). */
  approver?: string
  /** Content versions of the step's result files at sign-off time. */
  files?: Record<string, string>
}

/** A passing verdict needs traceable evidence, not just a boolean (sixth review P0-04). */
export function verificationHasEvidence(verification: Verification): boolean {
  if (verification.kind === "command" || verification.kind === "test") {
    return Boolean(verification.command?.trim()) && verification.exitCode === 0
  }
  return Boolean(verification.detail?.trim()) || Boolean(verification.evidence?.trim())
}

function evidenceSummary(planId: string, stepId: string, fence: number | undefined) {
  if (fence === undefined) return []
  return Evidence.forStep(planId, stepId, fence).map((row) => ({
    evidenceId: row.evidenceId,
    kind: row.kind,
    ...(row.command === undefined ? {} : { command: row.command }),
    ...(row.exitCode === undefined ? {} : { exitCode: row.exitCode }),
    at: row.createdAt,
  }))
}

function attemptCheckpoints(checkpoints: unknown[] | undefined, fence: number | undefined) {
  if (fence === undefined) return []
  return (checkpoints ?? []).filter(
    (checkpoint) =>
      typeof checkpoint === "object" &&
      checkpoint !== null &&
      (checkpoint as { fence?: unknown }).fence === fence,
  )
}

export type PlanStep = {
  stepId: string
  taskId: string
  spec: PlanStepSpec
  /** DSH team task linked to this step (board-backed plans only). */
  dshTaskId?: string
  /** Last observed/known DSH team task revision. */
  dshRevision?: number
  /** Last DSH board status observed by a read-only merge (never persisted by the read). */
  boardStatus?: "pending" | "in_progress" | "completed" | "deleted"
  status: TaskStatus
  /** Derived: a queued step whose dependency failed or was cancelled. */
  blocked: boolean
  attempts: number
  maxAttempts: number
  /** True when the step declared that completion needs a verification verdict. */
  verificationRequired: boolean
  lastError?: string
  checkpoints: unknown[]
  result?: Record<string, unknown>
  verification?: Verification
  /** Prior acceptance verdicts, preserved when a new verdict replaces the current one. */
  verificationHistory?: Verification[]
  /** Per-attempt completion/failure outcomes; missing when no attempt has settled. */
  attemptHistory?: Array<{
    fence?: number
    outcome: "succeeded" | "failed"
    at: number
    error?: string
    evidence?: Array<{ evidenceId: string; kind: string; command?: string; exitCode?: number; at?: number }>
    checkpoints?: unknown[]
  }>
  /** True when a side-effect step was interrupted and must be confirmed before it runs again. */
  resumeBlocked: boolean
  /**
   * Step-level execution state for the product UI (M3): the task machine keeps
   * its five statuses, and this exposes the interruption states the task book
   * asks for on top of them.
   */
  state: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "recovering" | "queued_after_interruption" | "awaiting_confirmation"
  | "awaiting_disposition"
  /** When the current attempt was claimed (only while running). */
  claimedAt?: number
  /** Host process running the current attempt (only while running). */
  ownerPid?: number
  /** False when that process is gone: the row says "running" but nobody executes it. */
  ownerAlive?: boolean
  /** Product session that actually executes the step (may differ from the plan owner). */
  workerSessionID?: string
  /** Agent the executor runs as. */
  workerAgent?: string
  /** DSH runtime instance executing the attempt. */
  runtimeInstanceID?: string
  /** Last progress report of the executor (claim or checkpoint). */
  heartbeatAt?: number
  /** When the attempt's lease expires. */
  leaseExpiresAt?: number
  /** Current attempt's fencing token. */
  fence?: number
  /** How long the current attempt has been running. */
  elapsedMs?: number
  /** Whether the executing DSH child is still alive. */
  executorAlive?: boolean
  /** How the executor identity of the current attempt was resolved (M7-2). */
  executorSource?: "explicit" | "session" | "directory" | "none"
  /** True when the step's one-time confirmation expired without being used (M7-1). */
  confirmationExpired?: boolean
  /** When the step's pending one-time confirmation stops being usable (M7-1). */
  confirmationExpiresAt?: number
  /** What the host knows about the external effect of the last failed attempt (M7-4). */
  effectOutcome?: "not-started" | "unknown" | "applied"
}

export type PlanAcceptance = "pending" | "accepted" | "rejected" | "partial" | "cancelled"

/**
 * Lifecycle phase (M3 / B02). `pausing` and `resuming` mean the operator asked
 * for a change whose stop could not be confirmed: the plan keeps its running
 * attempts and nothing may be requeued or re-claimed until it settles.
 * `cancelling` is the same for a cancel (M8-04): the plan is not final until
 * the stop is confirmed.
 */
export type PlanPhase = "running" | "pausing" | "paused" | "resuming" | "cancelling" | "cancelled"

/** Phases in which a stop was asked for but not confirmed: nothing may be claimed. */
const STOPPING: readonly PlanPhase[] = ["pausing", "resuming", "cancelling"]

export type PlanStatus = {
  planId: string
  /** Creation time of the plan task. */
  createdAt: number
  /** Where this plan's step authority lives. Absent means legacy. */
  source?: "legacy" | "board"
  /** DSH task-board sync state for board-backed plans. */
  boardSyncState?: "pending" | "linked" | "failed"
  boardFailure?: string
  /** Read-only merge result: the board answered, was cold, or failed to read. */
  boardRead?: "live" | "cold" | "failed"
  /** A board read failure (or a rejected persisted Team record) surfaced by a read. */
  boardReadFailure?: string
  title?: string
  sessionID?: string
  /** Operator paused the plan; ready steps are not claimable until resume. */
  paused?: boolean
  /** Lifecycle phase; see `PlanPhase`. */
  phase: PlanPhase
  steps: PlanStep[]
  milestones: Array<{ name: string; data?: Record<string, unknown>; at: number }>
  counts: Record<TaskStatus, number>
  acceptance: PlanAcceptance
  /**
   * Newest write across the plan and its steps. A client that receives two
   * snapshots out of order can drop the one with the older revision.
   */
  revision: number
  /** Whether a restart already asked the owning session to continue this plan. */
  autoContinue?: "pending" | "submitted"
  /** Recovery generation; a new one opens every time work is requeued (B08). */
  recoveryEpoch: number
  /** Set while the plan waits out a transient provider condition (AT19). */
  waiting?: { reason: string; retryAt: number; count?: number }
  /** The plan cannot be continued automatically and needs the user (M8-07). */
  blocked?: { reason: string; at: number }
  /** Timestamped operator lifecycle events (pause/resume/cancel). */
  lifecycle?: Array<{ type: "paused" | "resumed" | "cancelled"; at: number }>
}

export type ClaimResult =
  | { ok: true; step: PlanStep; fence: number }
  | {
      ok: false
      reason:
        | "not-found"
        | "blocked"
        | "already-running"
        | "already-finished"
        | "resume-blocked"
        | "not-running"
        /** The product confirmation that released this step has expired (B01). */
        | "confirmation-expired"
    }

const PLAN_KIND = "plan"
/** How long a product confirmation stays usable (B01 / M1). */
const FORCE_GRANT_TTL_MS = 15 * 60_000
const STEP_KIND = "plan.step"

/** Steps the model is currently executing, per product session (evidence binding). */
export type ActiveClaim = {
  planId: string
  stepId: string
  fence: number
  /** When the attempt was claimed; a tool call that started earlier cannot belong to it. */
  claimedAt: number
  /** Session that actually executes the step, when it differs from the plan owner. */
  workerSessionID?: string
  /** DSH turn/step the claim was made in, when the caller knew it (M2 correlation). */
  turn?: number
  step?: number
}

/**
 * Claims being executed, per session. A session may run several steps at once,
 * so the registry holds a set per session. A claim is registered under the plan
 * owner **and** under the worker session that executes it, so evidence binding
 * can ask the executing session instead of guessing from the owner (B05).
 */
const activeClaims = new Map<string, Map<string, ActiveClaim>>()
const claimKey = (planId: string, stepId: string) => `${planId}\0${stepId}`

function addClaim(sessionID: string, claim: ActiveClaim) {
  let claims = activeClaims.get(sessionID)
  if (!claims) activeClaims.set(sessionID, (claims = new Map()))
  claims.set(claimKey(claim.planId, claim.stepId), claim)
}

/** Release one claim; a completion from a superseded fence leaves the newer claim in place. */
function removeClaim(sessionID: string, planId: string, stepId: string, fence: number | undefined) {
  const claims = activeClaims.get(sessionID)
  const active = claims?.get(claimKey(planId, stepId))
  if (!claims || active?.fence !== fence) return
  claims.delete(claimKey(planId, stepId))
  if (claims.size === 0) activeClaims.delete(sessionID)
}

/** Drop every registration of one claim (owner and worker sessions). */
function dropClaim(planId: string, stepId: string, fence: number | undefined) {
  for (const sessionID of [...activeClaims.keys()]) removeClaim(sessionID, planId, stepId, fence)
}

/**
 * Drop the claims of one plan only. `interrupt` / `resume` / `cancel` used to
 * clear the whole session, which silently unbound the live claims of every
 * other plan running in the same session (B09).
 */
/**
 * Drop the in-memory claims of deleted sessions and plans (M9-13).
 *
 * A deleted session must not keep answering for a claim nobody can complete any
 * more: the evidence binding would otherwise attach a late tool result to it.
 */
export function forgetSessionClaims(sessionIDs: readonly string[], planIDs: readonly string[]) {
  for (const [sessionID, claims] of [...activeClaims.entries()]) {
    for (const claim of [...claims.values()]) {
      if (sessionIDs.includes(sessionID) || planIDs.includes(claim.planId)) claims.delete(claimKey(claim.planId, claim.stepId))
    }
    if (claims.size === 0) activeClaims.delete(sessionID)
  }
}

function dropPlanClaims(planId: string) {
  for (const [sessionID, claims] of [...activeClaims.entries()]) {
    for (const claim of [...claims.values()]) {
      if (claim.planId !== planId) continue
      claims.delete(claimKey(claim.planId, claim.stepId))
    }
    if (claims.size === 0) activeClaims.delete(sessionID)
  }
}

const stepTaskId = (planId: string, stepId: string) => `${planId}:${stepId}`

function planPayload(task: RuntimeTask) {
  return (task.payload ?? {}) as {
    milestones?: PlanStatus["milestones"]
    paused?: boolean
    /** Explicit lifecycle phase; a pause whose stop is unconfirmed stays `pausing`. */
    phase?: PlanPhase
    /** Transient provider wait (quota / network): the plan is not failed, just delayed. */
    waiting?: { reason: string; retryAt: number; count?: number }
    autoContinueState?: "pending" | "submitted"
    autoContinueEpoch?: number
    recoveryEpoch?: number
    blocked?: { reason: string; at: number }
    source?: "legacy" | "board"
    boardSyncState?: "pending" | "linked" | "failed"
    boardFailure?: string
    lifecycle?: Array<{ type: "paused" | "resumed" | "cancelled"; at: number }>
  }
}

/**
 * The payload of a plan whose work was just requeued (M9-07).
 *
 * Every requeue opens a new recovery generation and drops the auto-continue
 * marker of the previous one: the dispatch record of that generation is already
 * terminal, so without a new generation the plan would never be continued again.
 */
function requeuedPayload(payload: ReturnType<typeof planPayload>) {
  return {
    ...payload,
    recoveryEpoch: (typeof payload.recoveryEpoch === "number" ? payload.recoveryEpoch : 0) + 1,
    autoContinueState: undefined,
    autoContinueAt: undefined,
    autoContinueEpoch: undefined,
  }
}

function stepPayload(task: RuntimeTask) {
  return (task.payload ?? {}) as {
    planId?: string
    spec?: PlanStepSpec
    order?: number
    attempts?: number
    lastError?: string
    checkpoints?: unknown[]
    verification?: Verification
    verificationHistory?: Verification[]
    attemptHistory?: Array<{
    fence?: number
    outcome: "succeeded" | "failed"
    at: number
    error?: string
    evidence?: Array<{ evidenceId: string; kind: string; command?: string; exitCode?: number; at?: number }>
    checkpoints?: unknown[]
  }>
    resumeBlocked?: boolean
    /** Monotonic claim token (P0-09 attempt fencing). */
    fence?: number
    /** DSH team task linked to this step (board-backed plans only). */
    dshTaskId?: string
    /** Last observed/known DSH team task revision. */
    dshRevision?: number
    claimedAt?: number
    owner?: string
    /** Host process running the current attempt (ninth review P0-05); diagnostic only. */
    ownerPid?: number
    /** DSH runtime instance executing the attempt (M3 / B04). */
    runtimeInstanceID?: string
    /** Pid of the DSH child that executes the attempt. */
    executorPid?: number
    /** Last time the executor reported progress (claim or checkpoint). */
    heartbeatAt?: number
    /** When the attempt's lease runs out; renewed by every checkpoint. */
    leaseExpiresAt?: number
    /** Product session that actually executes the attempt (M5). */
    workerSessionID?: string
    /** How the executor identity was resolved: explicit, session, directory or none (M7-2). */
    executorSource?: "explicit" | "session" | "directory" | "none"
    /** What the host knows about the external effect of the last failed attempt (M7-4). */
    effectOutcome?: "not-started" | "unknown" | "applied"
    /** The step failed with an unknown external effect and waits for an operator (M8-05). */
    needsDisposition?: boolean
    /** The operator's decision on such a step (M8-05). */
    disposition?: { action: "completed" | "terminated" | "retry"; at: number; approver: string }
    /**
     * One-time authorization issued by the product when an interrupted
     * side-effect step is confirmed (B01 / M1). The next successful claim
     * consumes it; an expired or consumed grant authorizes nothing.
     */
    forceGrant?: { issuedAt: number; expiresAt: number; consumedAt?: number; /** Attempt it authorizes (M7-1). */ fence?: number; /** Set when it expired unused (M7-1). */ expiredAt?: number }
  }
}

/** A grant that was issued, never consumed and is no longer usable (M7-1). */
function grantExpired(grant: ReturnType<typeof stepPayload>["forceGrant"], now = Date.now()) {
  if (grant === undefined || grant.consumedAt !== undefined) return false
  return grant.expiresAt <= now || grant.expiredAt !== undefined
}

function validate(steps: PlanStepSpec[]) {
  if (steps.length === 0) throw new Error("a plan needs at least one step")
  const ids = new Set(steps.map((step) => step.id))
  if (ids.size !== steps.length) throw new Error("plan step ids must be unique")
  for (const step of steps) {
    // Sixth review P0-04: every step requires an independent verdict unless it
    // explicitly opts out, and a side-effect step may never opt out.
    if (step.sideEffect === true && step.verify === false) {
      throw new Error(`side-effect step "${step.id}" cannot disable verification`)
    }
    if (step.verify === undefined) step.verify = true
    for (const dependency of step.dependsOn ?? []) {
      if (!ids.has(dependency)) throw new Error(`step "${step.id}" depends on unknown step "${dependency}"`)
      if (dependency === step.id) throw new Error(`step "${step.id}" cannot depend on itself`)
    }
  }
  // Cycle detection: a plan with a dependency cycle can never become ready.
  const byId = new Map(steps.map((step) => [step.id, step]))
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const walk = (id: string) => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw new Error(`plan has a dependency cycle through "${id}"`)
    visiting.add(id)
    for (const dependency of byId.get(id)?.dependsOn ?? []) walk(dependency)
    visiting.delete(id)
    visited.add(id)
  }
  for (const step of steps) walk(step.id)
}

function toStep(task: RuntimeTask, statuses: Map<string, TaskStatus>): PlanStep {
  const payload = stepPayload(task)
  const spec = payload.spec ?? { id: task.id, title: task.title ?? task.id }
  const dependencies = spec.dependsOn ?? []
  const blocked =
    task.status === "queued" &&
    dependencies.some((dependency) => {
      const status = statuses.get(dependency)
      return status === "failed" || status === "cancelled"
    })
  return {
    stepId: spec.id,
    taskId: task.id,
    spec,
    ...(payload.dshTaskId === undefined ? {} : { dshTaskId: payload.dshTaskId }),
    ...(payload.dshRevision === undefined ? {} : { dshRevision: payload.dshRevision }),
    status: task.status,
    blocked,
    attempts: payload.attempts ?? 0,
    maxAttempts: spec.maxAttempts ?? 1,
    verificationRequired: spec.verify !== false,
    ...(payload.lastError === undefined ? {} : { lastError: payload.lastError }),
    checkpoints: payload.checkpoints ?? [],
    ...(task.result === undefined ? {} : { result: task.result }),
    ...(payload.verification === undefined ? {} : { verification: payload.verification }),
    ...(payload.verificationHistory?.length ? { verificationHistory: payload.verificationHistory } : {}),
    ...(payload.attemptHistory?.length ? { attemptHistory: payload.attemptHistory } : {}),
    resumeBlocked: payload.resumeBlocked === true,
    // M3: explicit interruption states on top of the task machine's statuses.
    state:
      payload.needsDisposition === true
        ? "awaiting_disposition"
        : payload.resumeBlocked === true
        ? "awaiting_confirmation"
        : task.status === "running" && (payload.attempts ?? 0) > 0
          ? "recovering"
          : task.status === "queued" && (payload.attempts ?? 0) > 0
            ? "queued_after_interruption"
            : (task.status as "queued" | "running" | "succeeded" | "failed" | "cancelled"),
    ...(task.status === "running" && payload.claimedAt !== undefined ? { claimedAt: payload.claimedAt } : {}),
    ...(task.status === "running" && payload.ownerPid !== undefined
      ? { ownerPid: payload.ownerPid, ownerAlive: processAlive(payload.ownerPid) }
      : {}),
    // Real execution state for the product UI (M5): who actually runs the
    // step, since when, and whether its executor is still alive. Never the
    // model's own progress estimate.
    ...(payload.workerSessionID === undefined ? {} : { workerSessionID: payload.workerSessionID }),
    ...(payload.owner === undefined ? {} : { workerAgent: payload.owner }),
    ...(payload.runtimeInstanceID === undefined ? {} : { runtimeInstanceID: payload.runtimeInstanceID }),
    ...(payload.heartbeatAt === undefined ? {} : { heartbeatAt: payload.heartbeatAt }),
    ...(payload.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: payload.leaseExpiresAt }),
    ...(payload.fence === undefined ? {} : { fence: payload.fence }),
    ...(task.status === "running" && payload.claimedAt !== undefined
      ? { elapsedMs: Math.max(0, Date.now() - payload.claimedAt) }
      : {}),
    // Only what this process can actually tell (M8-06): an executor it never
    // knew is not reported as alive or dead.
    ...(executorKnown(payload) ? { executorAlive: executorState(payload) === "alive" } : {}),
    ...(payload.executorSource === undefined ? {} : { executorSource: payload.executorSource }),
    ...(grantExpired(payload.forceGrant) ? { confirmationExpired: true } : {}),
    ...(payload.forceGrant !== undefined && payload.forceGrant.consumedAt === undefined && payload.forceGrant.expiresAt > Date.now()
      ? { confirmationExpiresAt: payload.forceGrant.expiresAt }
      : {}),
    ...(payload.effectOutcome === undefined ? {} : { effectOutcome: payload.effectOutcome }),
  }
}

function stepTasks(planId: string) {
  return TaskRegistry.list()
    .filter((task) => task.kind === STEP_KIND && stepPayload(task).planId === planId)
    .sort((a, b) => (stepPayload(a).order ?? 0) - (stepPayload(b).order ?? 0) || a.id.localeCompare(b.id))
}

function stepsOf(tasks: RuntimeTask[]) {
  // Statuses first: `blocked` has to see every dependency, including one that
  // is declared later in the step order.
  const statuses = new Map(tasks.map((task) => [stepPayload(task).spec?.id ?? task.id, task.status]))
  return new Map(tasks.map((task) => [stepPayload(task).spec?.id ?? task.id, toStep(task, statuses)]))
}

function loadSteps(planId: string) {
  return stepsOf(stepTasks(planId))
}

/**
 * Requeue the steps whose attempt was cut short. A side-effect step is requeued
 * but stays confirmation-gated, so an interrupted external action is never
 * repeated silently.
 *
 * `only` maps a step to the fence that was judged lost: a step that was claimed
 * again since then has another fence and is left alone (M8 B-03).
 */
function requeueRunning(planId: string, only?: ReadonlyMap<string, number | undefined>) {
  const requeued: string[] = []
  const blocked: string[] = []
  for (const step of loadSteps(planId).values()) {
    if (step.status !== "running") continue
    const task = TaskRegistry.get(step.taskId)!
    const payload = stepPayload(task)
    if (only !== undefined && (!only.has(step.stepId) || only.get(step.stepId) !== payload.fence)) continue
    const sideEffect = step.spec.sideEffect === true
    TaskRegistry.update(task.id, {
      status: "queued",
      payload: { ...payload, ...(sideEffect ? { resumeBlocked: true } : {}) },
    })
    if (sideEffect) blocked.push(step.stepId)
    else requeued.push(step.stepId)
  }
  return { requeued, blocked }
}

function requirePlan(planId: string) {
  const plan = TaskRegistry.get(planId)
  if (!plan || plan.kind !== PLAN_KIND) throw new Error(`unknown plan "${planId}"`)
  return plan
}

function requireStep(planId: string, stepId: string) {
  const task = TaskRegistry.get(stepTaskId(planId, stepId))
  if (!task || task.kind !== STEP_KIND) throw new Error(`unknown step "${stepId}" in plan "${planId}"`)
  return task
}

/**
 * M12.1-2-1: every precondition of confirming an interrupted step, without any
 * write. The board adapter checks this before it sends a remote release; a
 * refusal must never move the board task.
 */
export function forceEligibility(planId: string, stepId: string) {
  requirePlan(planId)
  const task = requireStep(planId, stepId)
  const payload = stepPayload(task)
  if (payload.resumeBlocked !== true && !grantExpired(payload.forceGrant)) {
    throw new Error(`step "${stepId}" is not waiting for side-effect confirmation`)
  }
  if (payload.needsDisposition === true) {
    throw new Error(`step "${stepId}" failed with an unknown external effect: it needs an operator disposition`)
  }
  return { taskId: task.id, fence: payload.fence }
}

/**
 * Durable multi-step plan (phase 7).
 *
 * DSH's `jobs` are in-process and its `goal` lives inside one session, so a
 * long-running plan cannot rely on them across restarts. This module keeps the
 * whole plan — steps, dependencies, checkpoints, milestones, verification and
 * acceptance — in the cross-process task registry, and enforces the two rules
 * that make resumption safe:
 *
 * - a step is claimed with a compare-and-set, so it never runs twice;
 * - an interrupted side-effect step is requeued but stays blocked until a
 *   caller explicitly forces it.
 */
export const TaskPlan = {
  create(input: { title: string; sessionID?: string; steps: PlanStepSpec[] }): PlanStatus {
    return atomic(() => {
    validate(input.steps)
    const plan = TaskRegistry.create({
      kind: PLAN_KIND,
      title: input.title,
      ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
      payload: { milestones: [] },
    })
    for (const [order, spec] of input.steps.entries()) {
      TaskRegistry.create({
        id: stepTaskId(plan.id, spec.id),
        kind: STEP_KIND,
        title: spec.title,
        ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
        payload: { planId: plan.id, spec, order, attempts: 0, checkpoints: [] },
      })
    }
    publishAfterCommit({ planId: plan.id, type: "created", ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }) })
    return TaskPlan.status(plan.id)
    })
  },

  /**
   * Product list for the Agent Task Center: plans filtered by session,
   * workspace and derived acceptance, newest first. `cursor` is the created-at
   * of the last returned plan (pass it back as `before`).
   */
  /**
   * Product list for the Agent Task Center.
   *
   * `sessionIDs` is the session family (the session plus its delegated
   * children): the client asks for exactly those owners instead of scanning the
   * newest N plans of the workspace and guessing which belong to it (M5 / B11).
   */
  list(
    input: {
      sessionID?: string
      sessionIDs?: string[]
      directory?: string
      acceptance?: PlanAcceptance
      limit?: number
      before?: number
    } = {},
  ) {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
    // The caller passes product session ids; plans created by the model tools
    // before B06 stored the raw DSH id, so both forms resolve to the same owner.
    // A session family is expanded here, on the server: a delegated child
    // session's plan must be found even when the client could not enumerate
    // the whole subtree (M5 / B11).
    const wanted = new Set([...(input.sessionID === undefined ? [] : [input.sessionID]), ...(input.sessionIDs ?? [])])
    for (const id of [...wanted]) {
      const mapping = RuntimeSessionMap.resolve(id)
      if (mapping) wanted.add(mapping.octoSessionID)
      if (mapping) wanted.add(mapping.dshSessionID)
    }
    if (wanted.size > 0) {
      for (const mapping of RuntimeSessionMap.list()) {
        if (wanted.has(mapping.octoSessionID) || wanted.has(mapping.dshSessionID)) continue
        // A descendant of any wanted session belongs to the family.
        if (RuntimeSessionMap.ancestry(mapping.dshSessionID).some((ancestor) => wanted.has(ancestor))) {
          wanted.add(mapping.octoSessionID)
          wanted.add(mapping.dshSessionID)
        }
      }
    }
    const rows = TaskRegistry.list()
      .filter((task) => task.kind === PLAN_KIND)
      .filter((task) => {
        if (wanted.size === 0) return true
        if (task.sessionID === undefined) return false
        if (wanted.has(task.sessionID)) return true
        const mapping = RuntimeSessionMap.resolve(task.sessionID)
        return mapping !== undefined && (wanted.has(mapping.octoSessionID) || wanted.has(mapping.dshSessionID))
      })
      .filter((task) => input.before === undefined || task.createdAt < input.before)
      .filter((task) => {
        if (input.directory === undefined) return true
        if (!task.sessionID) return false
        const mapping = RuntimeSessionMap.resolve(task.sessionID)
        // M10-A-8: one workspace is one directory as the filesystem sees it.
        return mapping !== undefined && realDirectory(mapping.directory) === realDirectory(input.directory)
      })
      .map((task) => ({ task, status: TaskPlan.status(task.id) }))
      .filter((row) => input.acceptance === undefined || row.status.acceptance === input.acceptance)
    const page = rows.slice(0, limit)
    return {
      items: page.map((row) => row.status),
      ...(rows.length > limit && page.length > 0 ? { cursor: page[page.length - 1]!.task.createdAt } : {}),
    }
  },

  status(planId: string): PlanStatus {
    const plan = requirePlan(planId)
    const tasks = stepTasks(planId)
    const steps = [...stepsOf(tasks).values()]
    const counts: Record<TaskStatus, number> = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 }
    for (const step of steps) counts[step.status] += 1

    // A queued step whose dependency failed can never run: it does not keep the
    // plan pending. A step awaiting an operator decision (resume-blocked) does.
    const outstanding = steps.some((step) => step.status === "running" || (step.status === "queued" && !step.blocked))
    // P0-09: `accepted` requires every step to have succeeded **and** every
    // step that declared verification to carry a passing verdict.
    const verificationMet = steps.every(
      (step) => !step.verificationRequired || step.verification?.passed === true,
    )
    const acceptance: PlanAcceptance =
      plan.status === "cancelled"
        ? "cancelled"
        : steps.length === 0
          ? "pending"
          : counts.cancelled === steps.length
            ? "cancelled"
            : outstanding
              ? "pending"
              : counts.succeeded === steps.length && verificationMet
                ? "accepted"
                : counts.succeeded > 0
                  ? "partial"
                  : "rejected"

    const payload = planPayload(plan)
    const phase: PlanPhase = payload.phase ?? (payload.paused === true ? "paused" : "running")
    return {
      planId,
      createdAt: plan.createdAt,
      ...(payload.source === undefined ? {} : { source: payload.source }),
      ...(payload.boardSyncState === undefined ? {} : { boardSyncState: payload.boardSyncState }),
      ...(payload.boardFailure === undefined ? {} : { boardFailure: payload.boardFailure }),
      phase,
      ...(payload.paused === true ? { paused: true } : {}),
      ...(plan.title === undefined ? {} : { title: plan.title }),
      ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }),
      steps,
      milestones: planPayload(plan).milestones ?? [],
      counts,
      acceptance,
      revision: tasks.reduce((newest, task) => Math.max(newest, task.updatedAt), plan.updatedAt),
      ...(payload.autoContinueState === undefined ? {} : { autoContinue: payload.autoContinueState }),
      recoveryEpoch: typeof payload.recoveryEpoch === "number" ? payload.recoveryEpoch : 0,
      ...(payload.waiting === undefined ? {} : { waiting: payload.waiting }),
      ...(payload.blocked === undefined ? {} : { blocked: payload.blocked }),
      ...(payload.lifecycle?.length ? { lifecycle: payload.lifecycle } : {}),
    }
  },

  /**
   * Queued steps whose dependencies all succeeded. A step that was interrupted
   * while performing a side effect is only ready when `force` is set.
   */
  ready(planId: string, options: { force?: boolean } = {}) {
    const status = TaskPlan.status(planId)
    if (status.paused === true || STOPPING.includes(status.phase)) return []
    const map = loadSteps(planId)
    return [...map.values()].filter(
      (step) =>
        step.status === "queued" &&
        !step.blocked &&
        // An expired confirmation authorizes nothing, so the step is not offered
        // to the model at all — it would only collect `confirmation-expired`
        // refusals until the operator confirms again (M7-1).
        step.confirmationExpired !== true &&
        (options.force === true || !step.resumeBlocked) &&
        (step.spec.dependsOn ?? []).every((dependency) => map.get(dependency)?.status === "succeeded"),
    )
  },

  claim(
    planId: string,
    stepId: string,
    options: {
      force?: boolean
      owner?: string
      workerSessionID?: string
      turn?: number
      step?: number
      /** DSH runtime instance that will execute the step (M3 / B04). */
      runtimeInstanceID?: string
      /** Pid of the DSH child that executes the step; the host pid is diagnostic only. */
      executorPid?: number
    } = {},
  ): ClaimResult {
    return atomic(() => {
    assertLegacyWrite(planId)
    const plan = requirePlan(planId)
    const planState = planPayload(plan)
    // Nothing may be claimed while a stop is unconfirmed (M8-04).
    if (planState.paused === true || (planState.phase !== undefined && STOPPING.includes(planState.phase))) {
      return { ok: false, reason: "blocked" }
    }
    const task = requireStep(planId, stepId)
    const map = loadSteps(planId)
    const step = map.get(stepId)!
    if (step.blocked) return { ok: false, reason: "blocked" }
    if ((step.spec.dependsOn ?? []).some((dependency) => map.get(dependency)?.status !== "succeeded")) {
      return { ok: false, reason: "blocked" }
    }
    // A finished step is finished, whatever else it still waits for: a failed
    // side-effect step that needs an operator disposition is reported through
    // its `state`, not as a claimable one (M8-05).
    if (task.status === "succeeded" || task.status === "cancelled" || task.status === "failed") {
      return { ok: false, reason: "already-finished" }
    }
    if (step.resumeBlocked && options.force !== true) return { ok: false, reason: "resume-blocked" }
    // A step released by a product confirmation carries a one-time grant: it
    // must still be valid, and claiming consumes it (B01 / M1).
    const grantPayload = stepPayload(task)
    const pendingGrant = grantPayload.forceGrant
    if (pendingGrant !== undefined && pendingGrant.consumedAt === undefined) {
      const authorizedFence = (typeof grantPayload.fence === "number" ? grantPayload.fence : 0) + 1
      // M7-1: an expired — or superseded — confirmation authorizes nothing, and
      // the step goes back to `awaiting_confirmation` in the same transaction.
      // Leaving it "released" locked the operator out for good: `forceStep`
      // refuses a step that no longer waits for a confirmation.
      if (pendingGrant.expiresAt <= Date.now() || (pendingGrant.fence !== undefined && pendingGrant.fence !== authorizedFence)) {
        TaskRegistry.update(task.id, {
          payload: { ...grantPayload, resumeBlocked: true, forceGrant: { ...pendingGrant, expiredAt: Date.now() } },
        })
        publishAfterCommit({ planId, type: "updated", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
        return { ok: false, reason: "confirmation-expired" }
      }
    }
    if (task.status === "running") return { ok: false, reason: "already-running" }
    if (!TaskRegistry.claim(task.id, "queued", "running")) {
      const current = TaskRegistry.get(task.id)
      return { ok: false, reason: current?.status === "running" ? "already-running" : "already-finished" }
    }
    const payload = stepPayload(task)
    // The executor is the DSH child that really runs this attempt, not the host:
    // a claim taken from the product API must still be reclaimable when that
    // child dies (B04). Resolution order (M7-2): explicit → the session's own
    // runtime → the workspace directory (legacy rows and unbound sessions).
    const sessionInstance = [options.workerSessionID, task.sessionID]
      .map((sessionID) => (sessionID === undefined ? undefined : RuntimeSessionMap.resolve(sessionID)?.dshSessionID))
      .map((dshSessionID) => (dshSessionID === undefined ? undefined : RuntimeInstances.forSession(dshSessionID)))
      .find((instance) => instance !== undefined)
    const explicit = options.runtimeInstanceID !== undefined || options.executorPid !== undefined
    const instance = explicit ? undefined : (sessionInstance ?? RuntimeInstances.forDirectory(planOwner(planId).directory ?? ""))
    const executor = {
      instanceID: options.runtimeInstanceID ?? instance?.instanceID,
      pid: options.executorPid ?? instance?.pid,
    }
    const executorSource = explicit ? "explicit" : sessionInstance ? "session" : instance ? "directory" : "none"
    // P0-09 attempt fencing: every successful claim gets a new fence. A runner
    // that lost its lease (crashed, was resumed elsewhere) can no longer mark
    // the step succeeded/failed, so a stale completion cannot overwrite a newer
    // attempt.
    const fence = (typeof payload.fence === "number" ? payload.fence : 0) + 1
    TaskRegistry.update(task.id, {
      payload: {
        ...payload,
        resumeBlocked: false,
        // Consume the confirmation: it authorized exactly this attempt.
        ...(payload.forceGrant === undefined
          ? {}
          : { forceGrant: { ...payload.forceGrant, consumedAt: Date.now() } }),
        fence,
        claimedAt: Date.now(),
        heartbeatAt: Date.now(),
        leaseExpiresAt: Date.now() + CLAIM_LEASE_MS,
        ...(executor.instanceID === undefined ? {} : { runtimeInstanceID: executor.instanceID }),
        ...(executor.pid === undefined ? {} : { executorPid: executor.pid }),
        executorSource,
        ...(options.workerSessionID === undefined ? {} : { workerSessionID: options.workerSessionID }),
        // Which host process is running this attempt: diagnostic only — the
        // host stays alive when the DSH child that executes the step is killed.
        ownerPid: process.pid,
        ...(options.owner === undefined ? {} : { owner: options.owner }),
      },
    })
    const claim: ActiveClaim = {
      planId,
      stepId,
      fence,
      claimedAt: Date.now(),
      ...(options.workerSessionID === undefined ? {} : { workerSessionID: options.workerSessionID }),
      ...(options.turn === undefined ? {} : { turn: options.turn }),
      ...(options.step === undefined ? {} : { step: options.step }),
    }
    if (task.sessionID) addClaim(task.sessionID, claim)
    // The session that actually executes the step must be able to bind its own
    // tool evidence, even when the plan belongs to a parent session (B05).
    if (options.workerSessionID !== undefined && options.workerSessionID !== task.sessionID) {
      addClaim(options.workerSessionID, claim)
    }
    publishAfterCommit({ planId, type: "updated", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
    // The plan is being worked on again: any transient wait is over.
    TaskPlan.clearWaiting(planId)
    // …and so is a block: a step was claimed, so the route is known again.
    if (planState.blocked !== undefined) {
      TaskRegistry.update(planId, { payload: { ...planState, blocked: undefined } })
    }
    return { ok: true, step: loadSteps(planId).get(stepId)!, fence }
    })
  },

  complete(
    planId: string,
    stepId: string,
    input: { result?: Record<string, unknown>; verification?: Verification; fence?: number },
    options: { requireEvidence?: boolean } = {},
  ): PlanStatus {
    return atomic(() => {
    assertLegacyWrite(planId)
    const task = requireStep(planId, stepId)
    const payload = stepPayload(task)
    // P1-05 (fifth review): once a step was claimed the fence is mandatory, so a
    // caller cannot quietly bypass attempt fencing by omitting it.
    if (payload.fence !== undefined && input.fence === undefined) {
      throw new Error(`step "${stepId}" requires the fence returned by octo_plan_claim (current ${payload.fence})`)
    }
    // A completion from an older claim is rejected instead of overwriting the
    // current attempt (fencing token, P0-09).
    if (input.fence !== undefined && payload.fence !== undefined && input.fence !== payload.fence) {
      throw new Error(`stale step attempt: fence ${input.fence} but the current claim is ${payload.fence}`)
    }
    if (task.status === "succeeded") {
      // A retried completion (same claim) is idempotent.
      if (input.fence === undefined || input.fence === payload.fence) return TaskPlan.status(planId)
      throw new Error(`stale step attempt: step "${stepId}" already succeeded under another claim`)
    }
    if (task.status !== "running") throw new Error(`step "${stepId}" is not running`)
    const spec = payload.spec ?? { id: stepId, title: stepId }
    let verification = input.verification
    // D-099 / B15: on the model-facing path a passing verdict must reference
    // execution evidence recorded by the host (never model-authored) — for
    // every step that needs verification, not only side-effect ones: a model
    // self-report is a note, not a fact. The bridge and the hosted plan tools
    // always run with `requireEvidence`; direct host calls are trusted and may
    // omit it.
    if (options.requireEvidence === true && verification?.passed === true && spec.verify !== false) {
      const claimsCommandVerdict =
        verification.kind === "command" || verification.kind === "test" || Boolean(verification.command?.trim())
      const rows = Evidence.forStep(planId, stepId, payload.fence)
      // Without an explicit id, pick the evidence that can actually support the
      // verdict: the newest row may be a control tool or a failed attempt.
      const evidence = verification.evidenceId
        ? Evidence.get(verification.evidenceId)
        : claimsCommandVerdict
          ? rows.find((row) => row.kind === "command")
          : rows[0]
      if (!evidence || evidence.planId !== planId || evidence.stepId !== stepId) {
        throw new Error(`step "${stepId}" requires trusted execution evidence recorded by the host`)
      }
      if (payload.fence !== undefined && evidence.fence !== payload.fence) {
        throw new Error(`stale evidence for step "${stepId}": evidence fence ${evidence.fence}, claim ${payload.fence}`)
      }
      // A model verdict may not be a sign-off, and it may not invent a verdict
      // kind that escapes the evidence rule: on this path only a command/test
      // verdict backed by host evidence counts. Everything else — manual,
      // external, or an unknown kind — is the product operator's (`approveStep`)
      // or a host artifact check, never the model's (B15 / M2).
      const claimsCommand = claimsCommandVerdict
      if (!claimsCommand) {
        throw new Error(
          `step "${stepId}" needs a command verdict with host evidence, or a product sign-off (kind "${verification.kind ?? "unset"}" is not accepted from the model)`,
        )
      }
      if (claimsCommand) {
        // Command verification needs a real exit code recorded by the host; a
        // general tool result is not a command that ran (M2).
        if (evidence.kind !== "command" || evidence.exitCode !== 0) {
          throw new Error(`step "${stepId}" claims command evidence, but the host recorded no successful command`)
        }
        // M12-2-2: the evidence must come from the command executor itself —
        // any tool accepting a `command` argument could otherwise self-certify.
        if (!isCommandTool(evidence.tool)) {
          throw new Error(`step "${stepId}" claims command evidence, but the host recorded it from tool "${evidence.tool}"`)
        }
      } else if (evidence.exitCode !== undefined && evidence.exitCode !== 0) {
        throw new Error(`trusted evidence for step "${stepId}" exited ${evidence.exitCode}`)
      }
      const normalized = (command: string) => command.trim().replace(/\s+/g, " ")
      if (
        verification.command?.trim() &&
        evidence.command &&
        normalized(verification.command) !== normalized(evidence.command)
      ) {
        throw new Error(`evidence command does not match the claimed command for step "${stepId}"`)
      }
      verification = {
        ...verification,
        ...(verification.kind === undefined ? { kind: "command" as const } : {}),
        ...(verification.command === undefined && evidence.command ? { command: evidence.command } : {}),
        ...(verification.exitCode === undefined && evidence.exitCode !== undefined ? { exitCode: evidence.exitCode } : {}),
        evidenceId: evidence.evidenceId,
        ...(verification.evidence === undefined ? { evidence: evidence.evidenceId } : {}),
      }
    }
    if (verification !== undefined) verification = { ...verification, at: verification.at ?? Date.now() }
    // P0-09: a step that declared `verify` cannot be completed without a
    // verdict — execution success alone is not acceptance.
    if (spec.verify !== false && verification === undefined) {
      throw new Error(`step "${stepId}" requires a verification verdict`)
    }
    if (verification && verification.passed === true && !verificationHasEvidence(verification)) {
      throw new Error(
        `verification for step "${stepId}" needs evidence: a command + exitCode 0, a detail, or an evidence reference`,
      )
    }
    if (verification && verification.passed !== true) {
      return TaskPlan.fail(
        planId,
        stepId,
        `verification failed${verification.detail ? `: ${verification.detail}` : ""}`,
        verification,
        input.fence,
      )
    }
    TaskRegistry.update(task.id, {
      status: "succeeded",
      result: input.result ?? {},
      payload: {
        ...payload,
        ...(verification ? { verification } : {}),
        attemptHistory: [
          ...(payload.attemptHistory ?? []),
          {
            ...(payload.fence === undefined ? {} : { fence: payload.fence }),
            outcome: "succeeded",
            at: Date.now(),
            evidence: evidenceSummary(planId, stepId, payload.fence),
            checkpoints: attemptCheckpoints(payload.checkpoints, payload.fence),
          },
        ],
      },
    })
    dropClaim(planId, stepId, payload.fence)
    publishAfterCommit({ planId, type: "updated", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  /**
   * The step the model is executing in this session, used to bind tool
   * evidence. Tool results carry no step id, so when a session runs several
   * steps at once the evidence cannot be attributed: none is recorded rather
   * than crediting one step with another step's result (ninth review P1-10).
   */
  activeClaim(sessionID: string) {
    const claims = [...(activeClaims.get(sessionID)?.values() ?? [])]
    return claims.length === 1 ? claims[0] : undefined
  },

  /**
   * Every claim this session is executing right now. Evidence binding uses it
   * at tool-call start; a caller that cannot tell which attempt a call belongs
   * to must record no evidence instead of guessing (B05).
   */
  claimsForSession(sessionID: string): ActiveClaim[] {
    return [...(activeClaims.get(sessionID)?.values() ?? [])]
  },

  /**
   * Record a failure; a step without external side effects is requeued for
   * repair while attempts remain.
   *
   * M7-4: a side-effect step may already have changed the outside world, so a
   * failure never re-arms it automatically — it goes back to
   * `awaiting_confirmation` until the product confirms it again. Only a host
   * that can prove the operation never started (`effectOutcome: "not-started"`)
   * may retry; the model cannot assert that, so the tool and bridge paths never
   * pass it.
   */
  fail(
    planId: string,
    stepId: string,
    error: string,
    verification?: Verification,
    fence?: number,
    options: { effectOutcome?: "not-started" | "unknown" | "applied" } = {},
  ): PlanStatus {
    return atomic(() => {
    assertLegacyWrite(planId)
    const task = requireStep(planId, stepId)
    // P1-01 (sixth review): a late fail must not overwrite a succeeded/cancelled
    // step, and an unclaimed step has no fence to fail against.
    if (task.status !== "running") throw new Error(`step "${stepId}" is not running`)
    const payload = stepPayload(task)
    if (payload.fence === undefined) throw new Error(`step "${stepId}" has no claim to fail`)
    if (fence === undefined) {
      throw new Error(`step "${stepId}" requires the fence returned by octo_plan_claim (current ${payload.fence})`)
    }
    if (fence !== payload.fence) {
      throw new Error(`stale step attempt: fence ${fence} but the current claim is ${payload.fence}`)
    }
    const spec = payload.spec ?? { id: stepId, title: stepId }
    const attempts = (payload.attempts ?? 0) + 1
    const maxAttempts = spec.maxAttempts ?? 1
    const repairable = attempts < maxAttempts
    const sideEffect = spec.sideEffect === true
    const effectOutcome = options.effectOutcome ?? (sideEffect ? "unknown" : undefined)
    // An external action that may already have happened is never re-armed
    // automatically (M7-4). With attempts left the step goes back to `queued`
    // and stays gated; with none left it fails, but the unknown effect still
    // needs an operator decision before anything may run again (M8-05).
    const unresolved = sideEffect && effectOutcome !== "not-started"
    const needsDisposition = unresolved && !repairable
    TaskRegistry.update(task.id, {
      status: repairable ? "queued" : "failed",
      error: repairable ? undefined : error,
      payload: {
        ...payload,
        attempts,
        lastError: error,
        ...(verification ? { verification } : {}),
        ...(effectOutcome === undefined ? {} : { effectOutcome }),
        attemptHistory: [
          ...(payload.attemptHistory ?? []),
          {
            ...(payload.fence === undefined ? {} : { fence: payload.fence }),
            outcome: "failed",
            at: Date.now(),
            error,
            evidence: evidenceSummary(planId, stepId, payload.fence),
            checkpoints: attemptCheckpoints(payload.checkpoints, payload.fence),
          },
        ],
        ...(unresolved ? { resumeBlocked: true } : {}),
        ...(needsDisposition ? { needsDisposition: true } : {}),
      },
    })
    // M9-07: a step that goes back for repair is work that has to be continued
    // again, so the plan opens a new recovery generation.
    if (repairable) {
      TaskRegistry.update(planId, { payload: requeuedPayload(planPayload(requirePlan(planId))) })
    }
    dropClaim(planId, stepId, payload.fence)
    publishAfterCommit({ planId, type: "updated", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  /**
   * Persist progress of a running step so a resumed run can continue from it.
   *
   * B09: progress belongs to one attempt. A checkpoint from a superseded
   * attempt must not land in the current one, so the fence is mandatory once
   * the step was claimed and a stale fence is refused.
   */
  checkpoint(planId: string, stepId: string, data: unknown, fence?: number) {
    return atomic(() => {
    const task = requireStep(planId, stepId)
    // Progress belongs to a live attempt; a finished or cancelled step is history.
    if (task.status !== "running") throw new Error(`step "${stepId}" is not running`)
    const payload = stepPayload(task)
    if (payload.fence !== undefined) {
      if (fence === undefined) {
        throw new Error(`step "${stepId}" requires the fence returned by octo_plan_claim (current ${payload.fence})`)
      }
      if (fence !== payload.fence) {
        throw new Error(`stale step attempt: fence ${fence} but the current claim is ${payload.fence}`)
      }
    }
    const checkpoints = [
      ...(payload.checkpoints ?? []),
      { at: Date.now(), ...(payload.fence === undefined ? {} : { fence: payload.fence }), data },
    ].slice(-50)
    // A checkpoint is the executor's heartbeat: it renews the lease, so an
    // attempt that keeps reporting progress is never reclaimed for age (B04).
    TaskRegistry.update(task.id, {
      payload: { ...payload, checkpoints, heartbeatAt: Date.now(), leaseExpiresAt: Date.now() + CLAIM_LEASE_MS },
    })
    return checkpoints
    })
  },

  milestone(planId: string, name: string, data?: Record<string, unknown>) {
    return atomic(() => {
    const plan = requirePlan(planId)
    const payload = planPayload(plan)
    const milestones = [...(payload.milestones ?? []), { name, ...(data ? { data } : {}), at: Date.now() }]
    TaskRegistry.update(planId, { payload: { ...payload, milestones } })
    publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
    return milestones
    })
  },

  /**
   * Requeue steps that were running when the process died. Side-effect steps
   * are requeued but stay blocked until a caller forces them, so an
   * interrupted external action is never repeated silently.
   */
  /** Pause new claims; the caller aborts the in-flight turn separately. */
  pause(planId: string) {
    return atomic(() => {
    const plan = requirePlan(planId)
    // Nothing may be dispatched for a plan the operator paused (M3).
    Dispatch.cancelPlan(planId)
    // Pausing stops new claims; the running attempts stay until their stop is
    // confirmed (B02), so the plan enters `pausing`, not `paused`.
    const payload = planPayload(plan)
    TaskRegistry.update(planId, {
      payload: {
        ...payload,
        paused: true,
        phase: "pausing",
        lifecycle: [...(payload.lifecycle ?? []), { type: "paused", at: Date.now() }],
      },
    })
    publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  /**
   * Settle the attempts a pause cut short: the plan keeps its `paused` flag,
   * but a step nobody executes any more must not stay "running", or the product
   * UI shows a paused plan with live steps. Call it after the turn was aborted;
   * a late completion from the aborted attempt is fenced out like on resume.
   */
  interrupt(planId: string) {
    return atomic(() => {
    assertLegacyWrite(planId)
    // The caller confirmed the turn really stopped: the plan is now paused.
    TaskPlan.clearWaiting(planId)
    dropPlanClaims(planId)
    const { requeued, blocked } = requeueRunning(planId)
    // Read the plan after `clearWaiting`: writing a payload read before it would
    // resurrect the transient wait it just dropped.
    const plan = requirePlan(planId)
    const base = { ...planPayload(plan), phase: "paused" as const }
    // M9-07: requeued work opens a new recovery generation, so the marker of the
    // generation that already auto-continued cannot suppress the next one.
    TaskRegistry.update(planId, {
      payload: requeued.length > 0 || blocked.length > 0 ? requeuedPayload(base) : base,
    })
    if (requeued.length > 0 || blocked.length > 0) {
      publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
    }
    return { requeued, blocked, status: TaskPlan.status(planId) }
    })
  },

  /**
   * Requeue the attempts a confirmed stop left behind.
   *
   * B-03: while a pause or a continue could not confirm that the turn stopped,
   * the plan sits in `pausing` / `resuming` and nobody knows whether its
   * attempts still run. Requeueing them would let a step be claimed twice, so a
   * resume is refused unless the caller confirmed the stop. A plan without a
   * running attempt has nothing to requeue and is always safe to resume.
   */
  resume(planId: string, options: { stopConfirmed?: boolean } = {}) {
    return atomic(() => {
    assertLegacyWrite(planId)
    const plan = requirePlan(planId)
    const current = planPayload(plan).phase
    if (current === "cancelling") {
      throw Object.assign(new Error(`plan "${planId}" is cancelling: a cancelled plan cannot be resumed`), {
        code: "plan-cancelling",
      })
    }
    // M9-08: a cancelled plan is final. Resuming it used to flip it back to
    // running and send the session another continue prompt.
    if (current === "cancelled" || plan.status === "cancelled") {
      throw Object.assign(new Error(`plan "${planId}" is cancelled: a cancelled plan cannot be resumed`), {
        code: "plan-cancelled",
      })
    }
    const unconfirmed = current === "pausing" || current === "resuming"
    const running = [...loadSteps(planId).values()].some((step) => step.status === "running")
    if (unconfirmed && running && options.stopConfirmed !== true) {
      throw Object.assign(new Error(`plan "${planId}" is ${current}: the stop is not confirmed`), {
        code: "stop-unconfirmed",
      })
    }
    dropPlanClaims(planId)
    const { requeued, blocked } = requeueRunning(planId)
    const resumePayload = planPayload(plan)
    const base = {
      ...resumePayload,
      paused: false,
      phase: "running" as const,
      lifecycle: [...(resumePayload.lifecycle ?? []), { type: "resumed" as const, at: Date.now() }],
    }
    // M9-07: an operator continue that requeues work opens a new recovery
    // generation; the dispatch record of the previous one is already terminal.
    TaskRegistry.update(planId, {
      payload: requeued.length > 0 || blocked.length > 0 ? requeuedPayload(base) : base,
    })
    publishAfterCommit({ planId, type: "continue", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
    return { requeued, blocked, status: TaskPlan.status(planId) }
    })
  },

  /**
   * Record that the plan is waiting for a transient provider condition (AT19):
   * a quota or network failure must not fail the step or drop the goal. The
   * plan keeps its checkpoint and is continued again after `retryAt`.
   */
  markWaiting(planId: string, reason: string, retryAt: number) {
    return atomic(() => {
    const plan = requirePlan(planId)
    const payload = planPayload(plan)
    const count = (payload.waiting?.count ?? 0) + 1
    // A plan that keeps hitting transient failures must not be retried
    // forever: after the cap the wait is dropped and the plan is left to the
    // ordinary failure path (its steps and checkpoints stay intact).
    if (count > TRANSIENT_MAX_WAITS) {
      const { waiting: _waiting, ...rest } = payload
      TaskRegistry.update(planId, { payload: rest })
      publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
      return TaskPlan.status(planId)
    }
    // A new wait opens a new generation: the previous auto-continue action for
    // this plan already settled, and a second transient failure in the same
    // generation would otherwise never be continued again.
    const epoch = (typeof payload.recoveryEpoch === "number" ? payload.recoveryEpoch : 0) + 1
    TaskRegistry.update(planId, {
      payload: {
        ...payload,
        waiting: { reason, retryAt, count },
        recoveryEpoch: epoch,
        autoContinueState: undefined,
        autoContinueAt: undefined,
        autoContinueEpoch: undefined,
      },
    })
    // The sweep must not steal the plan while it waits: extend the lease of
    // every step still held by an executor until after the retry moment.
    for (const stepTask of stepTasks(planId)) {
      if (stepTask.status !== "running") continue
      const held = stepPayload(stepTask)
      TaskRegistry.update(stepTask.id, {
        payload: {
          ...held,
          // Never shorten a lease that already runs longer, and leave
          // `heartbeatAt` alone: it means "the executor reported progress",
          // and writing it here would hide a silent executor.
          leaseExpiresAt: Math.max(held.leaseExpiresAt ?? 0, retryAt + CLAIM_LEASE_MS),
        },
      })
    }
    publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  /** Plans whose transient wait has run out and may be continued again. */
  waitingPlans(now = Date.now()) {
    return TaskRegistry.list()
      .filter((task) => task.kind === PLAN_KIND)
      .map((task) => ({ task, payload: planPayload(task) }))
      // Cheapest first: only plans that actually wait are worth a status read
      // (`TaskPlan.status` scans the task table).
      .filter((entry) => entry.payload.waiting !== undefined && entry.payload.waiting.retryAt <= now)
      // A paused, cancelled or already accepted plan is never continued.
      .filter((entry) => entry.payload.paused !== true && entry.task.status !== "cancelled")
      .filter((entry) => TaskPlan.status(entry.task.id).acceptance === "pending")
      .map((entry) => entry.task.id)
  },

  /** Drop a plan's transient wait (the plan is being worked on again, or left). */
  clearWaiting(planId: string) {
    const plan = TaskRegistry.get(planId)
    if (!plan || plan.kind !== PLAN_KIND) return
    const payload = planPayload(plan)
    if (payload.waiting === undefined) return
    const { waiting: _waiting, ...rest } = payload
    TaskRegistry.update(planId, { payload: rest })
  },

  /**
   * Record that the plan cannot be continued automatically and needs the user
   * (M8-07): a session whose route was never recorded must not be run on a
   * default model. Claiming a step or opening a new auto-continue clears it.
   */
  markBlocked(planId: string, reason: string) {
    return atomic(() => {
      const plan = requirePlan(planId)
      const payload = planPayload(plan)
      if (payload.blocked?.reason === reason) return TaskPlan.status(planId)
      TaskRegistry.update(planId, { payload: { ...payload, blocked: { reason, at: Date.now() } } })
      publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
      return TaskPlan.status(planId)
    })
  },

  /**
   * Record that an operator transition could not be confirmed (B02): the plan
   * stays in `pausing` / `resuming` and keeps its running attempts, so nothing
   * is requeued or re-claimed while nobody knows whether the turn stopped.
   */
  setPhase(planId: string, phase: PlanPhase) {
    return atomic(() => {
    const plan = requirePlan(planId)
    TaskRegistry.update(planId, { payload: { ...planPayload(plan), phase } })
    return TaskPlan.status(planId)
    })
  },

  /**
   * Confirm an interrupted side-effect step (product operator only).
   *
   * B01 / M1: the confirmation is a one-time authorization, not a permanent
   * unblock. It is bound to this step, expires, and the next successful claim
   * consumes it atomically — a replayed confirmation cannot authorize a second
   * attempt.
   */
  forceStep(planId: string, stepId: string, options: { ttlMs?: number } = {}) {
    return atomic(() => {
    // M12-2-4: a board-backed plan may only confirm through the board adapter.
    assertLegacyWrite(planId)
    forceEligibility(planId, stepId)
    const task = requireStep(planId, stepId)
    const payload = stepPayload(task)
    const now = Date.now()
    TaskRegistry.update(task.id, {
      payload: {
        ...payload,
        resumeBlocked: false,
        // Bound to the attempt it authorizes: the next claim's fence. A grant
        // that outlives its attempt authorizes nothing.
        forceGrant: {
          issuedAt: now,
          expiresAt: now + (options.ttlMs ?? FORCE_GRANT_TTL_MS),
          fence: (typeof payload.fence === "number" ? payload.fence : 0) + 1,
        },
      },
    })
    publishAfterCommit({ planId, type: "force", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  /** Human sign-off of a succeeded step's verification (never the model). */
  approveStep(
    planId: string,
    stepId: string,
    verification: Verification,
    approver: string,
    options: { attempts?: number } = {},
  ) {
    return atomic(() => {
    requirePlan(planId)
    const task = requireStep(planId, stepId)
    if (task.status !== "succeeded") throw new Error(`step "${stepId}" is not succeeded`)
    if (!approver.trim()) throw new Error(`step "${stepId}" needs a product user id for manual sign-off`)
    const payload = stepPayload(task)
    // M12.1-0-2/0-3: the server owns the expected file set (derived from the
    // step's own result) and the attempt round; the client's map is a claim.
    const expected = resultFilesOf(task.result)
    const problems = approveShapeProblems({
      expected,
      files: verification.files,
      passed: verification.passed === true,
      attempts: options.attempts,
      currentAttempts: payload.attempts ?? 0,
    })
    if (problems.length > 0) throw new ApproveConflict(problems.join("; "))
    const verdict: Verification = {
      ...verification,
      ...(expected.length > 0 && verification.files !== undefined
        ? { files: Object.fromEntries(Object.entries(verification.files).filter(([file]) => expected.includes(file))) }
        : {}),
      kind: verification.kind ?? "manual",
      approver: approver.trim(),
      at: Date.now(),
    }
    if (verdict.passed === true && !verificationHasEvidence(verdict)) {
      throw new Error(`verification for step "${stepId}" needs a detail or an evidence reference`)
    }
    const verificationHistory =
      payload.verification === undefined
        ? payload.verificationHistory
        : [...(payload.verificationHistory ?? []), payload.verification]
    TaskRegistry.update(task.id, { payload: { ...payload, verification: verdict, verificationHistory } })
    publishAfterCommit({ planId, type: "approved", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  cancel(planId: string) {
    return atomic(() => {
    assertLegacyWrite(planId)
    const plan = requirePlan(planId)
    // A cancelled plan never continues on its own (M3).
    Dispatch.cancelPlan(planId)
    dropPlanClaims(planId)
    for (const step of loadSteps(planId).values()) {
      if (step.status === "queued" || step.status === "running") {
        TaskRegistry.update(step.taskId, { status: "cancelled" })
      }
    }
    // M9-08: a cancelled plan is final; the pause flag must not survive it, or
    // the product would offer "continue" on a plan nobody may resume.
    const { paused: _paused, ...rest } = planPayload(plan)
    TaskRegistry.update(planId, {
      status: "cancelled",
      payload: {
        ...rest,
        phase: "cancelled",
        lifecycle: [...(rest.lifecycle ?? []), { type: "cancelled", at: Date.now() }],
      },
    })
    publishAfterCommit({ planId, type: "cancelled", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
    return TaskPlan.status(planId)
    })
  },

  /**
   * A cancel was asked for (M8-04). Nothing is final yet: the plan stops
   * dispatching and refuses new claims, but its attempts stay exactly as they
   * are until the caller confirms that the turn really stopped.
   */
  beginCancel(planId: string) {
    return atomic(() => {
      const plan = requirePlan(planId)
      // A cancelled plan never continues on its own (M3).
      Dispatch.cancelPlan(planId)
      if (plan.status === "cancelled") return TaskPlan.status(planId)
      TaskRegistry.update(planId, { payload: { ...planPayload(plan), paused: true, phase: "cancelling" } })
      publishAfterCommit({ planId, type: "updated", ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }) })
      return TaskPlan.status(planId)
    })
  },

  /**
   * The operator's decision on a side-effect step that failed with an unknown
   * external effect (M8-05). Nothing here replays anything by itself: a retry
   * is one more attempt under a one-time, time-limited, fence-bound
   * authorization, and it is the only way such a step runs again.
   */
  disposeStep(
    planId: string,
    stepId: string,
    input: { action: "completed" | "terminated" | "retry"; approver: string; detail?: string; ttlMs?: number },
  ) {
    return atomic(() => {
      assertLegacyWrite(planId)
      requirePlan(planId)
      const task = requireStep(planId, stepId)
      const payload = stepPayload(task)
      if (payload.needsDisposition !== true) throw new Error(`step "${stepId}" is not waiting for an operator disposition`)
      const approver = input.approver.trim()
      if (approver.length === 0) throw new Error(`step "${stepId}" needs a product user id for a disposition`)
      const now = Date.now()
      const disposition = { action: input.action, at: now, approver }
      if (input.action === "completed") {
        // The operator attests that the external effect already happened.
        const verdict: Verification = {
          passed: true,
          kind: "external",
          approver,
          ...(input.detail === undefined ? {} : { detail: input.detail }),
        }
        if (!verificationHasEvidence(verdict)) {
          throw new Error(`step "${stepId}" needs a detail or an evidence reference to be attested as completed`)
        }
        TaskRegistry.update(task.id, {
          status: "succeeded",
          result: task.result ?? {},
          payload: {
            ...payload,
            resumeBlocked: false,
            needsDisposition: false,
            effectOutcome: "applied",
            verification: verdict,
            disposition,
          },
        })
      } else if (input.action === "terminated") {
        TaskRegistry.update(task.id, { payload: { ...payload, resumeBlocked: false, needsDisposition: false, disposition } })
      } else {
        TaskRegistry.update(task.id, {
          status: "queued",
          error: null,
          payload: {
            ...payload,
            resumeBlocked: false,
            needsDisposition: false,
            disposition,
            // Bound to the attempt it authorizes: the next claim's fence.
            forceGrant: {
              issuedAt: now,
              expiresAt: now + (input.ttlMs ?? FORCE_GRANT_TTL_MS),
              fence: (typeof payload.fence === "number" ? payload.fence : 0) + 1,
            },
          },
        })
      }
      dropClaim(planId, stepId, payload.fence)
      publishAfterCommit({ planId, type: "updated", ...(task.sessionID === undefined ? {} : { sessionID: task.sessionID }) })
      return TaskPlan.status(planId)
    })
  },

  /**
   * Drive the plan to a settled state: ready steps are claimed and executed
   * with at most `concurrency` in flight. Independent branches keep running
   * when another branch fails; only steps that depend on a failure are blocked.
   */
  async run(
    planId: string,
    executor: (step: PlanStep) => Promise<{ result?: Record<string, unknown>; verification?: Verification }>,
    options: { concurrency?: number; signal?: AbortSignal; force?: boolean } = {},
  ) {
    const concurrency = Math.max(1, options.concurrency ?? 1)
    for (;;) {
      if (options.signal?.aborted) break
      if (TaskPlan.status(planId).paused === true) break
      const inFlight = [...loadSteps(planId).values()].filter((step) => step.status === "running").length
      const ready = TaskPlan.ready(planId, { force: options.force }).slice(0, Math.max(0, concurrency - inFlight))
      if (ready.length === 0) {
        if (inFlight === 0) break
        await new Promise((resolve) => setTimeout(resolve, 25))
        continue
      }
      await Promise.all(
        ready.map(async (step) => {
          const claimed = TaskPlan.claim(planId, step.stepId, { force: options.force })
          if (!claimed.ok) return
          try {
            const outcome = await executor(claimed.step)
            if (outcome.verification?.passed === false) {
              TaskPlan.complete(planId, step.stepId, { ...outcome, fence: claimed.fence })
            } else {
              // M12-2-2: this host-side runner used to fabricate a
              // `tool: "internal-runner"` command row to satisfy its own
              // verification. It is not a command executor, so it records no
              // host evidence and completes as a trusted direct host call.
              TaskPlan.complete(planId, step.stepId, {
                ...outcome,
                verification: outcome.verification ?? { passed: true, detail: "internal runner completed" },
                fence: claimed.fence,
              })
            }
          } catch (error) {
            TaskPlan.fail(
              planId,
              step.stepId,
              error instanceof Error ? error.message : String(error),
              undefined,
              claimed.fence,
            )
          }
        }),
      )
    }
    return TaskPlan.status(planId)
  },
}

/** Plans with queued steps but nothing running (a plan that stalled or never started). */
export function stalledPlans() {
  return TaskRegistry.list()
    .filter((task) => task.kind === PLAN_KIND)
    .map((task) => TaskPlan.status(task.id))
    .filter(
      (status) =>
        status.paused !== true &&
        status.steps.some((step) => step.status === "queued") &&
        !status.steps.some((step) => step.status === "running"),
    )
}

/**
 * Auto-continue state machine (P1-06).
 *
 * A plan is marked `pending` before the submit and `submitted` only after the
 * runtime returned a receipt; a failed submit clears the marker so the next
 * restart retries instead of losing the plan forever.
 */
const AUTO_CONTINUE_STALE_MS = 5 * 60_000

/**
 * The plan's recovery generation (B08).
 *
 * A `submitted` marker used to suppress auto-continue forever, so a plan that
 * was interrupted again after its first continuation never continued again.
 * Every recovery that requeues work opens a new generation: the marker of an
 * older generation no longer suppresses anything, while the same generation
 * stays deduplicated.
 */
export function planRecoveryEpoch(planId: string) {
  const plan = TaskRegistry.get(planId)
  const payload = (plan?.payload ?? {}) as Record<string, unknown>
  return typeof payload.recoveryEpoch === "number" ? payload.recoveryEpoch : 0
}

/** Open a new recovery generation for a plan that was just recovered. */
export function bumpRecoveryEpoch(planId: string) {
  return atomic(() => {
    const plan = TaskRegistry.get(planId)
    if (!plan || plan.kind !== PLAN_KIND) return 0
    const payload = (plan.payload ?? {}) as Record<string, unknown>
    const epoch = (typeof payload.recoveryEpoch === "number" ? payload.recoveryEpoch : 0) + 1
    TaskRegistry.update(planId, { payload: { ...payload, recoveryEpoch: epoch } })
    return epoch
  })
}

/**
 * Why a generation may or may not open a new auto-continue prompt (M8-03).
 *
 * - `opened`: the marker is now pending for this generation;
 * - `submitted`: this generation already asked the session to continue;
 * - `in-flight`: a prompt of this generation was opened and is not resolved
 *   yet. It may already be queued, so the caller must neither treat it as
 *   "nothing to do" nor submit a second prompt.
 */
export type AutoContinueGate = "opened" | "submitted" | "in-flight"

export function beginAutoContinue(planId: string): AutoContinueGate {
  return atomic(() => {
  const plan = TaskRegistry.get(planId)
  if (!plan || plan.kind !== PLAN_KIND) return "submitted"
  const payload = (plan.payload ?? {}) as Record<string, unknown>
  const epoch = typeof payload.recoveryEpoch === "number" ? payload.recoveryEpoch : 0
  // Only a marker of the *current* generation suppresses this one.
  if (payload.autoContinueEpoch === epoch) {
    if (payload.autoContinueState === "submitted") return "submitted"
    if (payload.autoContinueState === "pending" && typeof payload.autoContinueAt === "number") {
      if (Date.now() - payload.autoContinueAt < AUTO_CONTINUE_STALE_MS) return "in-flight"
    }
  }
  TaskRegistry.update(planId, {
    payload: {
      ...payload,
      autoContinueState: "pending",
      autoContinueAt: Date.now(),
      autoContinueEpoch: epoch,
      // The plan is being continued again: any block is over.
      blocked: undefined,
    },
  })
  return "opened"
  })
}

/**
 * Mark the auto-continue prompt as submitted. The epoch is the one the attempt
 * started with: a `markWaiting` that lands while the submit is in flight opens
 * a new generation, and re-reading it here would mark the *new* generation as
 * already submitted and stop it from ever being continued.
 */
export function commitAutoContinue(planId: string, startedEpoch: number) {
  return atomic(() => {
  const plan = TaskRegistry.get(planId)
  if (!plan || plan.kind !== PLAN_KIND) return
  const payload = (plan.payload ?? {}) as Record<string, unknown>
  const epoch = startedEpoch
  TaskRegistry.update(planId, {
    payload: { ...payload, autoContinueState: "submitted", autoContinuedAt: Date.now(), autoContinueEpoch: epoch },
  })
  })
}

export function clearAutoContinue(planId: string) {
  return atomic(() => {
  const plan = TaskRegistry.get(planId)
  if (!plan || plan.kind !== PLAN_KIND) return
  const payload = (plan.payload ?? {}) as Record<string, unknown>
  TaskRegistry.update(planId, {
    payload: { ...payload, autoContinueState: undefined, autoContinueAt: undefined, autoContinueEpoch: undefined },
  })
  })
}

/** Whether a process on this host is still running; other users' processes count as alive. */
function processAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * A plan has a running step that a live process still owns. Such a plan is not
 * interrupted: resuming it would requeue work another runtime (another model in
 * the same workspace, or another process sharing the database) is executing
 * right now (ninth review P0-05). Steps claimed before owners were recorded
 * are treated as unowned.
 */
/**
 * Lease of one attempt (M3 / B04).
 *
 * A claim used to be reclaimed purely on its age, and liveness was read from
 * the *host* pid — which stays alive when the DSH child that really executes
 * the step is killed, and lets an actively checkpointing step be reclaimed
 * after six hours. Liveness is now the executor process plus a heartbeat the
 * executor renews; the host pid is diagnostic only.
 */
export const CLAIM_LEASE_MS = 180_000

/** How many consecutive transient waits a plan may accumulate (AT19). */
const TRANSIENT_MAX_WAITS = 5
/** Rows written before leases existed fall back to the old age-based rule. */
const LEGACY_CLAIM_LEASE_MS = 6 * 60 * 60 * 1000

function attemptExpired(payload: ReturnType<typeof stepPayload>, now: number) {
  if (typeof payload.leaseExpiresAt === "number") return payload.leaseExpiresAt <= now
  return typeof payload.claimedAt === "number" && now - payload.claimedAt > LEGACY_CLAIM_LEASE_MS
}

/** Whether this process can say anything about an attempt's executor. */
function executorKnown(payload: ReturnType<typeof stepPayload>) {
  if (typeof payload.runtimeInstanceID !== "string") return false
  return RuntimeInstances.isStopped(payload.runtimeInstanceID) || RuntimeInstances.get(payload.runtimeInstanceID) !== undefined
}

/**
 * What this process knows about the executor of an attempt (M8-06).
 *
 * - `gone`: this process stopped the instance, or its child is no longer alive;
 * - `alive`: the instance is registered here and its child is alive;
 * - `unknown`: the instance was never known here (another host, a restart) or
 *   was never recorded. A pid alone proves nothing — it may have been reused —
 *   so the attempt's lease decides.
 */
function executorState(payload: ReturnType<typeof stepPayload>): "alive" | "gone" | "unknown" {
  const instanceID = payload.runtimeInstanceID
  if (typeof instanceID !== "string") return "unknown"
  if (RuntimeInstances.isStopped(instanceID)) return "gone"
  const instance = RuntimeInstances.get(instanceID)
  if (!instance) return "unknown"
  return typeof instance.pid === "number" && processAlive(instance.pid) ? "alive" : "gone"
}

/** Running steps of a plan whose attempt is lost: executor gone, or lease expired. */
function lostAttempts(planId: string, instanceID?: string) {
  const now = Date.now()
  // step id → the fence that was judged lost, so a requeue only touches the
  // attempt it judged (M8 B-03).
  const lost = new Map<string, number | undefined>()
  for (const task of TaskRegistry.list()) {
    if (task.kind !== STEP_KIND || task.status !== "running") continue
    const payload = stepPayload(task)
    if (payload.planId !== planId) continue
    // M7-2: a runtime exit may only recover the attempts it really executed.
    // An attempt that cannot be attributed to it stays with the global sweep.
    if (instanceID !== undefined && payload.runtimeInstanceID !== instanceID) continue
    if (executorState(payload) === "gone" || attemptExpired(payload, now)) lost.set(task.id.slice(planId.length + 1), payload.fence)
  }
  return lost
}

/**
 * Startup recovery (review §3.3): every plan whose steps were running when
 * their owning process died is resumed — safe steps are requeued, side-effect
 * steps stay blocked until a caller forces them. Plans with a step still owned
 * by a live process are left alone. Returns what was touched so the caller can
 * log it and, if enabled, ask the owning session to continue. The caller runs
 * this once per process.
 */
export function recoverInterruptedPlans(
  options: { instanceID?: string; planIds?: ReadonlySet<string>; skip?: (planId: string) => boolean } = {},
) {
  const resumed: Array<{ planId: string; requeued: string[]; blocked: string[] }> = []
  const plans = TaskRegistry.list().filter((task) => task.kind === PLAN_KIND)
  for (const plan of plans) {
    // M12.1-3-1: a workspace the operator stopped must not be revived by a sweep.
    if (options.skip?.(plan.id) === true) continue
    // Board-backed plans are owned by DSH's task board. Requeueing them here
    // would be a second writer and would leave the board task in_progress;
    // host recovery for board plans must release the board task first (see
    // M11-B-3 Phase 3). Until then, skipping is safer than bypassing the board.
    if (options.planIds !== undefined) {
      if (!options.planIds.has(plan.id)) continue
    } else if (planPayload(plan).source === "board") continue
    const status = TaskPlan.status(plan.id)
    if (status.paused === true) continue
    if (!status.steps.some((step) => step.status === "running")) continue
    // Only the attempts that are really lost are requeued: a live sibling in
    // the same plan keeps running (B04). The judgement and the requeue share
    // one transaction, so an attempt claimed again in between is never
    // requeued (M8 B-03).
    const result = atomic(() => {
      const lost = lostAttempts(plan.id, options.instanceID)
      if (lost.size === 0) return { requeued: [], blocked: [] }
      return requeueRunning(plan.id, lost)
    })
    if (result.requeued.length === 0 && result.blocked.length === 0) continue
    // A recovery is a new generation: the plan may be continued again even if
    // an earlier generation already settled its marker (B08).
    bumpRecoveryEpoch(plan.id)
    resumed.push({ planId: plan.id, requeued: result.requeued, blocked: result.blocked })
  }
  return { plans: plans.length, resumed }
}

/**
 * The running attempts recovery would requeue, without writing anything.
 * The board adapter uses this to release the DSH task first; the product
 * requeue only happens after the board accepted the release.
 */
export function lostRunningSteps(planId: string, instanceID?: string) {
  const status = TaskPlan.status(planId)
  const requeued: string[] = []
  const blocked: string[] = []
  if (status.paused === true) return { requeued, blocked }
  const lost = lostAttempts(planId, instanceID)
  if (lost.size === 0) return { requeued, blocked }
  for (const step of status.steps) {
    if (step.status !== "running") continue
    if (!lost.has(step.stepId)) continue
    if (step.spec.sideEffect === true) blocked.push(step.stepId)
    else requeued.push(step.stepId)
  }
  return { requeued, blocked }
}

/**
 * The plan's owning session, resolved through the runtime session map.
 *
 * Plans created before the identity unification (eleventh review B06) stored the
 * raw DSH session id, plans created since store the product id. Both resolve
 * here, so no data rewrite is needed and an unmapped id never guesses a
 * directory.
 */
export function planOwner(planId: string) {
  const sessionID = TaskPlan.status(planId).sessionID
  if (sessionID === undefined) return { raw: undefined, octo: undefined, dsh: undefined, directory: undefined }
  const mapping = RuntimeSessionMap.resolve(sessionID)
  if (!mapping) return { raw: sessionID, octo: undefined, dsh: undefined, directory: undefined }
  return { raw: sessionID, octo: mapping.octoSessionID, dsh: mapping.dshSessionID, directory: mapping.directory }
}

/** Whether a plan's owning session belongs to the workspace of one runtime. */
export function planBelongsToDirectory(planId: string, directory: string) {
  const owner = planOwner(planId)
  if (owner.directory === undefined) return false
  return realDirectory(owner.directory) === realDirectory(directory)
}

/** A directory as the filesystem sees it; macOS resolves `/var` to `/private/var`. */
function realDirectory(directory: string) {
  try {
    return realpathSync(directory)
  } catch {
    return path.resolve(directory)
  }
}

/**
 * Whether the product API of one workspace may manage a plan (M9-17).
 *
 * - a plan without a session belongs to no workspace and stays product-managed;
 * - a plan whose session maps to another workspace is refused;
 * - a plan that names a session nobody can resolve is refused too (fail closed):
 *   the two HTTP backends used to answer differently for `/var` and
 *   `/private/var`, and both used to wave unknown ownership through.
 */
export function planIsManagedFrom(plan: { sessionID?: string }, directory: string) {
  if (plan.sessionID === undefined) return true
  const mapping = RuntimeSessionMap.resolve(plan.sessionID)
  if (!mapping) return false
  return realDirectory(mapping.directory) === realDirectory(directory)
}

/** The DSH session a plan's auto-continue prompt must be sent to. */
export function planDshSessionID(planId: string) {
  return planOwner(planId).dsh
}

export type PlanActor = {
  /** Product session id of the caller, when it has one. */
  octoSessionID?: string
  /** DSH session id of the caller, when it has one. */
  dshSessionID?: string
  /** Workspace the caller runs in. */
  directory?: string
}

export type PlanAccess = { ok: true; owner: ReturnType<typeof planOwner> } | { ok: false; reason: string }

/**
 * Who may touch a plan (eleventh review B03 / D-114).
 *
 * - the owning session may do everything;
 * - a session delegated by the owner (its DSH parent chain reaches the owner)
 *   may work on steps, but never resume or cancel the plan;
 * - anything else — unknown sessions, other workspaces, unmapped ids — is
 *   refused instead of guessed.
 *
 * The caller must be authenticated by the host (tool bridge / product API); a
 * session id supplied by the model alone is never enough.
 */
export function authorizePlanAccess(
  planId: string,
  actor: PlanActor,
  options: { ownerOnly?: boolean } = {},
): PlanAccess {
  let owner: ReturnType<typeof planOwner>
  try {
    owner = planOwner(planId)
  } catch {
    return { ok: false, reason: `plan ${planId} does not exist` }
  }
  if (actor.octoSessionID === undefined && actor.dshSessionID === undefined) {
    return { ok: false, reason: "caller has no session identity" }
  }
  if (owner.octo === undefined) {
    // A plan without a resolvable owner is managed from the product API only.
    return { ok: false, reason: `plan ${planId} has no resolvable owning session` }
  }
  if (actor.octoSessionID !== undefined && actor.octoSessionID === owner.octo) return { ok: true, owner }
  if (options.ownerOnly) return { ok: false, reason: `plan ${planId} can only be changed by the session that owns it` }
  if (actor.dshSessionID !== undefined && owner.dsh !== undefined) {
    const delegated = RuntimeSessionMap.ancestry(actor.dshSessionID).includes(owner.dsh)
    if (delegated) {
      // M10-A-8: `planIsManagedFrom` compares real paths; a delegated child
      // whose workspace is spelled through a symlink (macOS `/var` vs
      // `/private/var`) must not be refused as "another workspace" here.
      if (
        actor.directory !== undefined &&
        owner.directory !== undefined &&
        realDirectory(actor.directory) !== realDirectory(owner.directory)
      ) {
        return { ok: false, reason: `plan ${planId} belongs to another workspace` }
      }
      return { ok: true, owner }
    }
  }
  return { ok: false, reason: `session is not the owner of plan ${planId} and was not delegated by it` }
}

export * as RuntimeTaskPlan from "./task-plan"
