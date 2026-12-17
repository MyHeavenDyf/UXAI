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
  kind?: "command" | "test" | "manual" | "external"
  command?: string
  exitCode?: number
  detail?: string
  evidence?: string
  /** Trusted host evidence id (D-099); side-effect completions carry one. */
  evidenceId?: string
  approver?: string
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
  /** Lifecycle phase; `pausing`/`resuming` mean the stop could not be confirmed (B02). */
  phase?: "running" | "pausing" | "paused" | "resuming" | "cancelling" | "cancelled"
  /** The plan cannot be continued automatically and needs the user (M8-07). */
  blocked?: { reason: string; at: number }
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

type PlanMutation = { ok: boolean; plan: AgentTaskPlan }

const planOf = (data: unknown) => (data as PlanMutation).plan

export async function continueAgentTask(client: AgentTaskClient, planId: string, idempotencyKey?: string): Promise<AgentTaskPlan> {
  const response = await client.post({
    url: `${planPath(planId)}/continue`,
    body: idempotencyKey === undefined ? {} : { idempotencyKey },
  })
  return planOf(response.data)
}

export async function pauseAgentTask(client: AgentTaskClient, planId: string): Promise<AgentTaskPlan> {
  const response = await client.post({ url: `${planPath(planId)}/pause`, body: {} })
  return planOf(response.data)
}

export async function cancelAgentTask(client: AgentTaskClient, planId: string): Promise<AgentTaskPlan> {
  const response = await client.post({ url: `${planPath(planId)}/cancel`, body: {} })
  return planOf(response.data)
}

export async function forceAgentTaskStep(client: AgentTaskClient, planId: string, stepId: string): Promise<AgentTaskPlan> {
  const response = await client.post({
    url: `${planPath(planId)}/steps/${encodeURIComponent(stepId)}/force`,
    body: {},
  })
  return planOf(response.data)
}

export async function approveAgentTaskStep(
  client: AgentTaskClient,
  planId: string,
  stepId: string,
  input: { approver: string; detail?: string; evidence?: string; passed?: boolean },
): Promise<AgentTaskPlan> {
  const response = await client.post({
    url: `${planPath(planId)}/steps/${encodeURIComponent(stepId)}/approve`,
    body: {
      passed: input.passed ?? true,
      kind: "manual",
      ...(input.detail === undefined ? {} : { detail: input.detail }),
      ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      approver: input.approver,
    },
  })
  return planOf(response.data)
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
        attempt = 0
        // A restart/reconnect may have happened while we were offline; refresh
        // the snapshot even when the server has no new event to replay.
        onEvent({ planId, type: "updated", at: Date.now() })
        for await (const event of events.stream) {
          if (!active) return
          onEvent(event as AgentTaskEvent)
        }
      } catch (error) {
        if (!abort.signal.aborted) onError?.(error)
      }
      if (!active || abort.signal.aborted) return
      attempt += 1
      // Exponential backoff with jitter; a server that comes back is picked up
      // within ~30s at the latest.
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt - 1, 5)) * (0.5 + Math.random())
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

/** A plan that has not settled: something can still run or is waiting for an operator. */
export function planIsUnsettled(plan: AgentTaskPlan) {
  return plan.acceptance === "pending" || plan.steps.some((step) => step.status === "running" || step.status === "queued")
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
  if (seconds < 60) return `${seconds} 秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`
  return `${Math.floor(seconds / 3600)} 小时`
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
  return step.resumeBlocked || step.state === "awaiting_confirmation" || step.confirmationExpired === true
}

export function latestMilestones(plan: AgentTaskPlan, limit = 3) {
  return plan.milestones.slice(-limit).reverse()
}
