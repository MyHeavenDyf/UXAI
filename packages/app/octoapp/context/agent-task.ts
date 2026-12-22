import type { AgentTaskClient } from "@/utils/agent-task-client"

/**
 * Product Task API client + derived state for the Agent Task Center.
 *
 * The server owns the plan state machine; the UI only reads `/agent-tasks` and
 * sends explicit operator actions (continue/cancel/confirm/sign-off). Nothing
 * here may fabricate a claim/fence or complete a step: that stays with the DSH
 * tool chain.
 */
export type AgentTaskStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled"
export type AgentTaskAcceptance = "pending" | "accepted" | "rejected" | "partial" | "cancelled"

export type AgentTaskVerification = {
  passed: boolean
  at?: number
  kind?: "command" | "test" | "manual" | "external"
  command?: string
  exitCode?: number
  detail?: string
  evidence?: string
  /** Trusted host evidence id (D-099); side-effect completions carry one. */
  evidenceId?: string
  approver?: string
  /** Content versions of the step's result files at sign-off time. */
  files?: Record<string, string>
}

export type AgentTaskStep = {
  stepId: string
  taskId: string
  spec: {
    id: string
    title: string
    agent?: string
    dependsOn?: string[]
    sideEffect?: boolean
    maxAttempts?: number
    verify?: boolean
  }
  status: AgentTaskStatus
  blocked: boolean
  attempts: number
  maxAttempts: number
  verificationRequired: boolean
  lastError?: string
  checkpoints: unknown[]
  result?: Record<string, unknown>
  verification?: AgentTaskVerification
  verificationHistory?: AgentTaskVerification[]
  attemptHistory?: Array<{
    fence?: number
    outcome: "succeeded" | "failed"
    at: number
    error?: string
    evidence?: Array<{ evidenceId: string; kind: string; command?: string; exitCode?: number; at?: number }>
    checkpoints?: unknown[]
  }>
  resumeBlocked: boolean
  /**
   * Step-level execution state (M3): the interruption states the server derives
   * on top of the task machine's five statuses.
   */
  state?:
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "recovering"
    | "queued_after_interruption"
    | "awaiting_confirmation"
    /** The step failed with an unknown external effect and waits for an operator (M8-05). */
    | "awaiting_disposition"
  /** When the current attempt was claimed (only while running). */
  claimedAt?: number
  /** Host process running the current attempt (only while running). */
  ownerPid?: number
  /** False when that process is gone: the step reads "running" but nothing executes it. */
  ownerAlive?: boolean
  /** Product session that actually executes the step (may differ from the plan owner). */
  workerSessionID?: string
  /** Agent the executor really runs as (as opposed to `spec.agent`, the plan's intent). */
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
  /** True when the step's one-time confirmation expired without being used (M7-1). */
  confirmationExpired?: boolean
  /** When the step's pending one-time confirmation stops being usable (M7-1). */
  confirmationExpiresAt?: number
  /** What the host knows about the external effect of the last failed attempt (M7-4). */
  effectOutcome?: "not-started" | "unknown" | "applied"
}

export type AgentTaskMilestone = { name: string; data?: Record<string, unknown>; at: number }

export type AgentTaskPlan = {
  planId: string
  createdAt?: number
  title?: string
  sessionID?: string
  paused?: boolean
  steps: AgentTaskStep[]
  milestones: AgentTaskMilestone[]
  counts: Record<AgentTaskStatus, number>
  acceptance: AgentTaskAcceptance
  /** Newest write across plan and steps; drop a snapshot older than the one on screen. */
  revision?: number
  /** Whether a restart already asked the owning session to continue this plan. */
  autoContinue?: "pending" | "submitted"
  /**
   * The plan is waiting for a transient condition (rate limit, network) and
   * will be retried at `retryAt` (M9-23): the operator has to see why nothing
   * moves instead of reading the plan as stalled.
   */
  waiting?: { reason: string; retryAt: number; count?: number }
  /** Lifecycle phase; `pausing`/`resuming` mean the stop could not be confirmed (B02). */
  phase?: "running" | "pausing" | "paused" | "resuming" | "cancelling" | "cancelled"
  /** The plan cannot be continued automatically and needs the user (M8-07). */
  blocked?: { reason: string; at: number }
  lifecycle?: Array<{ type: "paused" | "resumed" | "cancelled"; at: number }>
  /** Recovery generation; a new one opens every time work is requeued (B08). */
  recoveryEpoch?: number
}

export type AgentTaskEvent = {
  planId: string
  type: "created" | "updated" | "continue" | "cancelled" | "force" | "approved" | "ping" | "agent-task.connected"
  sessionID?: string
  at: number
}

export type AgentTaskList = { items: AgentTaskPlan[]; cursor?: number }

const planPath = (planId: string) => `/agent-tasks/${encodeURIComponent(planId)}`

export async function listAgentTasks(
  client: AgentTaskClient,
  query: {
    sessionID?: string
    /** Session family; the server expands it to delegated children (M5 / B11). */
    sessionIDs?: string[]
    acceptance?: AgentTaskAcceptance
    limit?: number
    before?: number
  } = {},
): Promise<AgentTaskList> {
  const response = await client.get({
    url: "/agent-tasks",
    query: {
      ...(query.sessionID === undefined ? {} : { sessionID: query.sessionID }),
      ...(query.sessionIDs === undefined || query.sessionIDs.length === 0 ? {} : { sessionIDs: query.sessionIDs.join(",") }),
      ...(query.acceptance === undefined ? {} : { acceptance: query.acceptance }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.before === undefined ? {} : { before: query.before }),
    },
  })
  return response.data as AgentTaskList
}

export async function getAgentTask(client: AgentTaskClient, planId: string): Promise<AgentTaskPlan> {
  const response = await client.get({ url: planPath(planId) })
  return response.data as AgentTaskPlan
}

/**
 * The server's answer to an operator action (M10-D-7 / R-105).
 *
 * `ok: false` is not an error: the request was understood and the plan
 * snapshot behind it is authoritative — the server simply refused the
 * transition (`route-unknown`, `stop-unconfirmed`) and says why. The client
 * used to keep only `.plan`, so a refused action looked like a silent success.
 */
export type AgentTaskMutation = { ok: boolean; plan: AgentTaskPlan; reason?: string }

type PlanMutation = { ok?: boolean; plan: AgentTaskPlan; reason?: unknown }

/**
 * A response without an explicit `ok: false` is not a refusal: an older server
 * that answers with the bare plan must not turn every action into a notice.
 */
const planMutationOf = (data: unknown): AgentTaskMutation => {
  const body = (data ?? {}) as PlanMutation
  return {
    ok: body.ok !== false,
    plan: body.plan,
    ...(typeof body.reason === "string" && body.reason !== "" ? { reason: body.reason } : {}),
  }
}

export async function continueAgentTask(
  client: AgentTaskClient,
  planId: string,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<AgentTaskMutation> {
  const response = await client.post({
    url: `${planPath(planId)}/continue`,
    body: idempotencyKey === undefined ? {} : { idempotencyKey },
    ...(signal === undefined ? {} : { signal }),
  })
  return planMutationOf(response.data)
}

export async function pauseAgentTask(client: AgentTaskClient, planId: string, signal?: AbortSignal): Promise<AgentTaskMutation> {
  const response = await client.post({ url: `${planPath(planId)}/pause`, body: {}, ...(signal === undefined ? {} : { signal }) })
  return planMutationOf(response.data)
}

export async function cancelAgentTask(client: AgentTaskClient, planId: string, signal?: AbortSignal): Promise<AgentTaskMutation> {
  const response = await client.post({ url: `${planPath(planId)}/cancel`, body: {}, ...(signal === undefined ? {} : { signal }) })
  return planMutationOf(response.data)
}

export async function forceAgentTaskStep(
  client: AgentTaskClient,
  planId: string,
  stepId: string,
  signal?: AbortSignal,
): Promise<AgentTaskMutation> {
  const response = await client.post({
    url: `${planPath(planId)}/steps/${encodeURIComponent(stepId)}/force`,
    body: {},
    ...(signal === undefined ? {} : { signal }),
  })
  return planMutationOf(response.data)
}

/**
 * The operator's decision on a step that failed with an unknown external
 * effect (M8-05 / M9-18). `force` is rejected for those steps by the server:
 * replaying them is a disposition, not a confirmation.
 */
export async function disposeAgentTaskStep(
  client: AgentTaskClient,
  planId: string,
  stepId: string,
  input: { action: "completed" | "terminated" | "retry"; detail?: string },
  signal?: AbortSignal,
): Promise<AgentTaskMutation> {
  const response = await client.post({
    url: `${planPath(planId)}/steps/${encodeURIComponent(stepId)}/dispose`,
    body: { action: input.action, ...(input.detail === undefined ? {} : { detail: input.detail }) },
    ...(signal === undefined ? {} : { signal }),
  })
  return planMutationOf(response.data)
}

export async function approveAgentTaskStep(
  client: AgentTaskClient,
  planId: string,
  stepId: string,
  input: { approver: string; detail?: string; evidence?: string; passed?: boolean; attempts?: number },
  signal?: AbortSignal,
): Promise<AgentTaskMutation> {
  const response = await client.post({
    url: `${planPath(planId)}/steps/${encodeURIComponent(stepId)}/approve`,
    body: {
      passed: input.passed ?? true,
      kind: "manual",
      ...(input.detail === undefined ? {} : { detail: input.detail }),
      ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      ...(input.attempts === undefined ? {} : { attempts: input.attempts }),
      approver: input.approver,
    },
    ...(signal === undefined ? {} : { signal }),
  })
  return planMutationOf(response.data)
}

/**
 * Stream one plan's status events. The generator reconnects with a short delay
 * that backs off while the server stays unreachable (M8 UX-07: a fixed 1s
 * reconnect turned an unreachable server into a request storm); the returned
 * function stops the stream.
 */
export function watchAgentTask(
  client: AgentTaskClient,
  planId: string,
  onEvent: (event: AgentTaskEvent) => void,
  onError?: (error: unknown) => void,
  options?: { delayMs?: (attempt: number) => number },
): () => void {
  const abort = new AbortController()
  let active = true
  let attempt = 0
  void (async () => {
    while (active && !abort.signal.aborted) {
      try {
        const events = await client.sse.get({
          url: `${planPath(planId)}/events`,
          signal: abort.signal,
          onSseError: (error) => {
            if (!abort.signal.aborted) onError?.(error)
          },
        })
        // A restart/reconnect may have happened while we were offline; refresh
        // the snapshot even when the server has no new event to replay.
        onEvent({ planId, type: "updated", at: Date.now() })
        const iterator = events.stream[Symbol.asyncIterator]()
        // M9-22: `sse.get` resolves before the fetch happens — the stream is a
        // lazy async generator — so a connection that dies on its first read
        // must keep its attempt counter. Only a read that actually came back
        // proves the connection is up and restarts the backoff.
        let established = false
        while (active && !abort.signal.aborted) {
          const next = await iterator.next()
          if (!established) {
            established = true
            attempt = 0
          }
          if (next.done) break
          if (!active) return
          onEvent(next.value as AgentTaskEvent)
        }
      } catch (error) {
        if (!abort.signal.aborted) onError?.(error)
      }
      if (!active || abort.signal.aborted) return
      attempt += 1
      // Exponential backoff with jitter; a server that comes back is picked up
      // within ~30s at the latest.
      const delay =
        options?.delayMs?.(attempt) ??
        Math.min(30_000, 1_000 * 2 ** Math.min(attempt - 1, 5)) * (0.5 + Math.random())
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  })()
  return () => {
    active = false
    abort.abort()
  }
}

export function planProgress(plan: AgentTaskPlan) {
  const total = plan.steps.length
  const done = plan.steps.filter((step) => step.status === "succeeded" && stepVerified(step)).length
  return { total, done, percent: total === 0 ? 0 : Math.round((done / total) * 100) }
}

/** A step counts as done only with the verdict it requires, so 100% never contradicts the acceptance chip. */
export function stepVerified(step: AgentTaskStep) {
  return !step.verificationRequired || step.verification?.passed === true
}

/**
 * A plan that has not settled: something can still run or is waiting for an
 * operator. Mirrors the server's `outstanding` (running, or queued and not
 * blocked) plus the steps only an operator can move (resume-blocked /
 * awaiting disposition). A permanently blocked branch never keeps a plan
 * unsettled, and `awaiting_disposition` always does (M9-22).
 */
export function planIsUnsettled(plan: AgentTaskPlan) {
  return plan.steps.some(
    (step) =>
      step.status === "running" ||
      (step.status === "queued" && !step.blocked) ||
      step.resumeBlocked ||
      step.state === "awaiting_disposition",
  )
}

/** A running step whose owning process is gone: the store says "running", nobody executes it. */
export function stepOrphaned(step: AgentTaskStep) {
  return step.status === "running" && step.ownerAlive === false
}

/** How long the current attempt has been running, in milliseconds. */
export function stepElapsed(step: AgentTaskStep, now = Date.now()) {
  if (step.status !== "running" || step.claimedAt === undefined) return undefined
  return Math.max(0, now - step.claimedAt)
}

export function formatElapsed(ms: number) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return { value: seconds, unit: "second" as const }
  if (seconds < 3600) return { value: Math.floor(seconds / 60), unit: "minute" as const }
  return { value: Math.floor(seconds / 3600), unit: "hour" as const }
}

/** A plan needs operator attention while anything can still run or is waiting for confirmation. */
export function planIsActive(plan: AgentTaskPlan) {
  if (plan.acceptance !== "pending" && plan.acceptance !== "partial") return false
  return (
    plan.counts.running > 0 ||
    plan.steps.some((step) => step.resumeBlocked) ||
    plan.counts.queued > plan.steps.filter((step) => step.blocked).length
  )
}

/** A succeeded step whose verification still needs a human sign-off. */
export function needsSignOff(step: AgentTaskStep) {
  return step.status === "succeeded" && step.verificationRequired && step.verification?.passed !== true
}

/** Why a plan needs a human: each kind is a different operator decision. */
export type OperatorNeed = "blocked" | "disposition" | "confirmation" | "signoff"

/**
 * Everything only an operator can move, in one place (M10-D-7 / R-102).
 *
 * Before this the three step-level waits (disposition, confirmation, sign-off)
 * and the plan-level `blocked` each had their own scattered marker, so nothing
 * could answer "does this plan need me?" — a plan that had given up on its own
 * looked exactly like one that was still working.
 *
 * `count` is the number of items waiting for the operator: the steps plus the
 * blocked plan itself.
 */
export function planNeedsOperator(plan: AgentTaskPlan) {
  const needs = new Set<OperatorNeed>()
  const stepIds: string[] = []
  if (plan.blocked) needs.add("blocked")
  for (const step of plan.steps) {
    let waiting = false
    if (step.state === "awaiting_disposition") {
      needs.add("disposition")
      waiting = true
    } else if (stepNeedsConfirmation(step)) {
      needs.add("confirmation")
      waiting = true
    }
    if (needsSignOff(step)) {
      needs.add("signoff")
      waiting = true
    }
    if (waiting) stepIds.push(step.stepId)
  }
  return { needs: [...needs], stepIds, count: stepIds.length + (plan.blocked ? 1 : 0) }
}

export const acceptanceText: Record<AgentTaskAcceptance, string> = {
  pending: "进行中",
  accepted: "已验收",
  rejected: "未通过",
  partial: "部分完成",
  cancelled: "已取消",
}

export const stepStatusText: Record<AgentTaskStatus, string> = {
  queued: "等待",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "取消",
}

/**
 * Text for the interruption states the server derives (M3). A step without a
 * `state` (an older server) falls back to `stepStatusText`.
 */
export function stepStateText(step: AgentTaskStep) {
  if (step.confirmationExpired === true) return "确认已过期"
  if (step.resumeBlocked || step.state === "awaiting_confirmation") return "等待确认"
  if (step.state === "recovering") return "恢复中重试"
  if (step.state === "queued_after_interruption") return "中断后等待"
  return stepStatusText[step.status]
}

/**
 * A step the operator has to confirm before it may run again: gated by an
 * interrupted/failed side effect, or released by a confirmation that expired
 * unused (M7-1 / M7-4).
 */
export function stepNeedsConfirmation(step: AgentTaskStep) {
  // M9-04: a step awaiting an operator disposition is not "waiting for a
  // confirmation" — the server rejects `force` for it, so routing it to 确认恢复
  // can only produce a 400.
  if (step.state === "awaiting_disposition") return false
  return step.resumeBlocked || step.state === "awaiting_confirmation" || step.confirmationExpired === true
}

export function latestMilestones(plan: AgentTaskPlan, limit = 3) {
  return plan.milestones.slice(-limit).reverse()
}
