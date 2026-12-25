import type { AgentRuntime } from "./adapter"
import { createRuntimeTeamTask, getRuntimeTeamTasks, updateRuntimeTeamTask } from "./session-view"
import {
  boardCreateRequest,
  boardDependencyUpdate,
  boardLinkOf,
  boardUpdateRequest,
  toBoardStatus,
  withBoardLink,
} from "./task-board"
import {
  TaskPlan,
  forceEligibility,
  lostRunningSteps,
  recoverInterruptedPlans,
  withBoardWrite,
  type ClaimResult,
  type PlanStatus,
  type PlanStep,
  type PlanStepSpec,
} from "./task-plan"
import { TaskRegistry } from "./task-registry"
import { ControlPlaneError, RuntimeTeamTaskConflict, type RuntimeTeamTask, type RuntimeTeamTasks } from "./control"
import { Database } from "@/storage/db"
import { legacyRecoveryEligible } from "./engine"

type CreateTaskInput = Parameters<AgentRuntime["control"]["createTeamTask"]>[1]
type UpdateTaskInput = Parameters<AgentRuntime["control"]["updateTeamTask"]>[1]

/**
 * The DSH side of the board adapter. The default implementation calls the
 * existing host bridge; tests can inject a stub without a live runtime.
 */
export type PlanBoardPort = {
  createTask: (
    sessionID: string,
    input: CreateTaskInput,
  ) => Promise<{ live: true; task: RuntimeTeamTask } | undefined>
  updateTask: (sessionID: string, input: UpdateTaskInput) => Promise<{ live: true; task: RuntimeTeamTask } | undefined>
  /** Read the board for host recovery; absent in tests that only exercise writes. */
  readTasks?: (sessionID: string) => Promise<RuntimeTeamTasks | undefined>
}

const defaultPort: PlanBoardPort = {
  createTask: (sessionID, input) => createRuntimeTeamTask(sessionID, input),
  updateTask: (sessionID, input) => updateRuntimeTeamTask(sessionID, input),
  readTasks: (sessionID) => getRuntimeTeamTasks(sessionID, { ensureLive: true }),
}

export function isBoardPlan(planId: string): boolean {
  return TaskRegistry.get(planId)?.payload?.source === "board"
}

function updatePlan(planId: string, patch: Record<string, unknown>) {
  const plan = TaskRegistry.get(planId)
  if (!plan) return
  TaskRegistry.update(planId, { payload: { ...(plan.payload ?? {}), ...patch } })
}

function linkStep(taskId: string, task: RuntimeTeamTask) {
  const current = TaskRegistry.get(taskId)
  if (!current) return
  TaskRegistry.update(taskId, {
    payload: withBoardLink(current.payload, { dshTaskId: task.id, dshRevision: task.revision }),
  })
}

function stepOf(status: PlanStatus, stepId: string): PlanStep {
  const step = status.steps.find((candidate) => candidate.stepId === stepId)
  if (!step) throw new Error(`unknown step "${stepId}" in plan "${status.planId}"`)
  return step
}

function linkOf(step: PlanStep) {
  const link = boardLinkOf(TaskRegistry.get(step.taskId)?.payload)
  if (!link) throw new Error(`step "${step.stepId}" has no DSH task link`)
  return link
}

function sessionOf(status: PlanStatus): string {
  if (status.sessionID === undefined) throw new Error(`plan "${status.planId}" has no session`)
  return status.sessionID
}

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** M12-2-3: board writes that did not land are persisted and replayed by the sweep. */
export type PendingBoardOp = {
  stepId: string
  action: "claim" | "complete" | "release" | "delete"
  /** Failed replay attempts; M12.1-2-5 escalates after the cap. */
  attempts?: number
  escalated?: boolean
}

const MAX_PENDING_ATTEMPTS = 5
let recoveryScanBefore: number | undefined

function pendingOpsOf(planId: string): PendingBoardOp[] {
  const payload = TaskRegistry.get(planId)?.payload as { boardPending?: unknown } | undefined
  if (!Array.isArray(payload?.boardPending)) return []
  return payload.boardPending.filter(
    (item): item is PendingBoardOp =>
      item !== null &&
      typeof item === "object" &&
      typeof (item as PendingBoardOp).stepId === "string" &&
      typeof (item as PendingBoardOp).action === "string",
  )
}

function setPendingOps(planId: string, ops: PendingBoardOp[]) {
  updatePlan(planId, { boardPending: ops })
}

function activePendingOps(planId: string) {
  return pendingOpsOf(planId).filter((op) => op.escalated !== true)
}

function addPendingOp(planId: string, op: PendingBoardOp) {
  const ops = pendingOpsOf(planId)
  if (ops.some((item) => item.stepId === op.stepId && item.action === op.action)) return
  setPendingOps(planId, [...ops, op])
}

function removePendingOp(planId: string, stepId: string, action: PendingBoardOp["action"]) {
  setPendingOps(
    planId,
    pendingOpsOf(planId).filter((item) => !(item.stepId === stepId && item.action === action)),
  )
}

/**
 * Replay the durable board operations left behind by a failed write. Idempotent:
 * a board task already in the target state is treated as done. Returns how many
 * operations were applied and how many remain.
 */
export async function replayBoardPendingOps(planId: string, port: PlanBoardPort = defaultPort) {
  const ops = activePendingOps(planId)
  if (ops.length === 0) return { replayed: 0, remaining: 0 }
  const status = TaskPlan.status(planId)
  const sessionID = status.sessionID
  if (sessionID === undefined || port.readTasks === undefined) return { replayed: 0, remaining: ops.length }
  let board: RuntimeTeamTasks | undefined
  try {
    board = await port.readTasks(sessionID)
  } catch {
    return { replayed: 0, remaining: ops.length }
  }
  if (board === undefined || board.live !== true) return { replayed: 0, remaining: ops.length }
  const tasks = new Map((board.tasks ?? []).map((task) => [task.id, task]))
  const remaining: PendingBoardOp[] = []
  let replayed = 0
  const satisfiedBy = (op: PendingBoardOp, task: RuntimeTeamTask | undefined) =>
    op.action === "complete"
      ? task?.status === "completed"
      : op.action === "release"
        ? task?.status === "pending"
        : op.action === "delete"
          ? task === undefined || task.status === "deleted"
          : false
  const failed = (op: PendingBoardOp, task: RuntimeTeamTask | undefined) => {
    // M12.1-2-3: a board revision that moved is only acceptable when the task
    // still is what this operation targets. A new execution must not receive an
    // old operation; it escalates to an operator instead.
    const attempts = (op.attempts ?? 0) + 1
    const escalated =
      attempts >= MAX_PENDING_ATTEMPTS ||
      (task?.status === "in_progress" && (op.action === "complete" || op.action === "release"))
    return escalated ? { ...op, attempts, escalated: true } : { ...op, attempts }
  }
  for (const op of ops) {
    const step = status.steps.find((candidate) => candidate.stepId === op.stepId)
    const link = step === undefined ? undefined : boardLinkOf(TaskRegistry.get(step.taskId)?.payload)
    if (step === undefined || link === undefined) {
      remaining.push(op)
      continue
    }
    const task = tasks.get(link.dshTaskId)
    if (satisfiedBy(op, task)) {
      // M12.1-2-3: the authoritative revision has to be persisted before the
      // record is cleared; otherwise the next claim writes with a stale CAS.
      if (task !== undefined) linkStep(step.taskId, task)
      removePendingOp(planId, op.stepId, op.action)
      replayed += 1
      continue
    }
    try {
      const result = await port.updateTask(
        sessionID,
        boardUpdateRequest(
          { ...step, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision },
          op.action,
          link.dshRevision,
        ),
      )
      if (result === undefined) throw new Error(`DSH task board is not live for plan "${planId}"`)
      linkStep(step.taskId, result.task)
      removePendingOp(planId, op.stepId, op.action)
      replayed += 1
    } catch (cause) {
      if (cause instanceof RuntimeTeamTaskConflict && cause.current !== undefined) {
        linkStep(step.taskId, cause.current)
        if (satisfiedBy(op, cause.current)) {
          removePendingOp(planId, op.stepId, op.action)
          replayed += 1
          continue
        }
        remaining.push(failed(op, cause.current))
        continue
      }
      if (op.action === "delete" && cause instanceof ControlPlaneError && cause.code === "TEAM_TASK_HAS_DEPENDENTS") {
        try {
          const released = await port.updateTask(sessionID, {
            taskId: link.dshTaskId,
            expectedRevision: link.dshRevision,
            action: "release",
          })
          if (released !== undefined) {
            linkStep(step.taskId, released.task)
            removePendingOp(planId, op.stepId, op.action)
            replayed += 1
            continue
          }
        } catch {
          // fall through: the operation stays pending
        }
      }
      remaining.push(failed(op, task))
    }
  }
  const kept = [...pendingOpsOf(planId).filter((op) => op.escalated === true), ...remaining]
  setPendingOps(planId, kept)
  const active = kept.filter((op) => op.escalated !== true)
  if (kept.length === 0) updatePlan(planId, { boardSyncState: "linked", boardFailure: undefined })
  else if (active.length === 0) {
    updatePlan(planId, {
      boardSyncState: "failed",
      boardFailure: "pending board operations need an operator (retry cap reached)",
    })
  } else {
    updatePlan(planId, { boardSyncState: "failed", boardFailure: "pending board operations could not be replayed" })
  }
  return { replayed, remaining: active.length }
}

/**
 * Create a board-backed plan. The product plan/steps remain the overlay/cache;
 * the DSH task board is the step authority. Tasks are created in dependency
 * order and dependencies are linked after every task exists.
 */
export async function createBoardPlan(
  input: { title: string; sessionID?: string; steps: PlanStepSpec[] },
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const created = TaskPlan.create(input)
  const sessionID = input.sessionID ?? created.sessionID
  if (sessionID === undefined) throw new Error("a board-backed plan needs a session")
  updatePlan(created.planId, { source: "board", boardSyncState: "pending" })
  const linked: Array<{ step: PlanStep; task: RuntimeTeamTask }> = []
  try {
    const byStep = new Map<string, string>()
    const pending = [...created.steps]
    while (pending.length > 0) {
      const ready = pending.filter((step) =>
        (step.spec.dependsOn ?? []).every((dependency) => byStep.has(dependency)),
      )
      if (ready.length === 0) throw new Error(`plan "${created.planId}" has a dependency cycle`)
      for (const step of ready) {
        const result = await port.createTask(sessionID, boardCreateRequest(step))
        if (!result) throw new Error(`DSH task board is not live for plan "${created.planId}"`)
        byStep.set(step.stepId, result.task.id)
        linkStep(step.taskId, result.task)
        linked.push({ step, task: result.task })
        pending.splice(pending.indexOf(step), 1)
      }
    }
    for (const { step, task } of linked) {
      const update = boardDependencyUpdate(step, byStep)
      if (!update) continue
      const result = await port.updateTask(sessionID, {
        ...boardUpdateRequest({ ...step, dshTaskId: task.id, dshRevision: task.revision }, "set_dependencies", task.revision),
        ...update,
      })
      if (!result) throw new Error(`DSH task board is not live for plan "${created.planId}"`)
      linkStep(step.taskId, result.task)
    }
    updatePlan(created.planId, { boardSyncState: "linked", boardFailure: undefined })
    return TaskPlan.status(created.planId)
  } catch (error) {
    // M12-2-3: never leave DSH tasks orphaned when its product plan failed to
    // materialize; remove what was created, newest first.
    for (const { step, task } of [...linked].reverse()) {
      const current = boardLinkOf(TaskRegistry.get(step.taskId)?.payload)
      try {
        await port.updateTask(sessionID, {
          taskId: current?.dshTaskId ?? task.id,
          expectedRevision: current?.dshRevision ?? task.revision,
          action: "delete",
        })
      } catch {
        // Best effort: the plan is already marked failed for an operator.
      }
    }
    updatePlan(created.planId, { boardSyncState: "failed", boardFailure: failureMessage(error) })
    throw error
  }
}

/** CAS-claim one step on the board, then record the product claim/fence. */
export async function claimBoardStep(
  planId: string,
  stepId: string,
  options: Parameters<typeof TaskPlan.claim>[2] = {},
  port: PlanBoardPort = defaultPort,
): Promise<ClaimResult> {
  const status = TaskPlan.status(planId)
  if (status.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const step = stepOf(status, stepId)
  const link = linkOf(step)
  const sessionID = sessionOf(status)
  const stepWithLink = { ...step, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }
  const result = await port.updateTask(
    sessionID,
    boardUpdateRequest(stepWithLink, "claim", link.dshRevision),
  )
  if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
  linkStep(step.taskId, result.task)
  try {
    const claimed = withBoardWrite(() => TaskPlan.claim(planId, stepId, options))
    if (!claimed.ok) {
      // The board accepted the claim but the product refused it. Undo the
      // board side instead of leaving a claimed task with no product claim.
      try {
        const released = await port.updateTask(sessionID, {
          taskId: result.task.id,
          expectedRevision: result.task.revision,
          action: "release",
        })
        if (!released) throw new Error(`DSH task board is not live for plan "${planId}"`)
        linkStep(step.taskId, released.task)
      } catch (error) {
        updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(error) })
      }
    }
    return claimed
  } catch (error) {
    try {
      const released = await port.updateTask(sessionID, {
        taskId: result.task.id,
        expectedRevision: result.task.revision,
        action: "release",
      })
      if (!released) throw new Error(`DSH task board is not live for plan "${planId}"`)
      linkStep(step.taskId, released.task)
    } catch (releaseError) {
      updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(releaseError) })
    }
    throw error
  }
}

/** Complete the product step, then CAS-complete the board task. */
export async function completeBoardStep(
  planId: string,
  stepId: string,
  input: Parameters<typeof TaskPlan.complete>[2],
  options: Parameters<typeof TaskPlan.complete>[3] = {},
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const step = stepOf(before, stepId)
  const link = linkOf(step)
  const sessionID = sessionOf(before)
  // M12.1-2-2: the local state change and its durable board operation commit
  // or roll back together; a crash before the remote call replays the record.
  const completed = Database.transaction(() => {
    const after = withBoardWrite(() => TaskPlan.complete(planId, stepId, input, options))
    addPendingOp(planId, { stepId, action: "complete" })
    return stepOf(after, stepId)
  })
  try {
    const result = await port.updateTask(
      sessionID,
      boardUpdateRequest({ ...completed, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }, "complete", link.dshRevision),
    )
    if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
    linkStep(completed.taskId, result.task)
    removePendingOp(planId, stepId, "complete")
    return TaskPlan.status(planId)
  } catch (cause) {
    updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
    throw cause
  }
}

/** Fail the product step, then release/delete the board task to match. */
export async function failBoardStep(
  planId: string,
  stepId: string,
  error: string,
  verification?: Parameters<typeof TaskPlan.fail>[3],
  fence?: number,
  options: Parameters<typeof TaskPlan.fail>[5] = {},
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const step = stepOf(before, stepId)
  const link = linkOf(step)
  const sessionID = sessionOf(before)
  const { failed, action } = Database.transaction(() => {
    const after = withBoardWrite(() => TaskPlan.fail(planId, stepId, error, verification, fence, options))
    const failed = stepOf(after, stepId)
    const action: "delete" | "release" = toBoardStatus(failed) === "deleted" ? "delete" : "release"
    addPendingOp(planId, { stepId, action })
    return { failed, action }
  })
  try {
    const result = await port.updateTask(
      sessionID,
      boardUpdateRequest({ ...failed, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }, action, link.dshRevision),
    )
    if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
    linkStep(failed.taskId, result.task)
    removePendingOp(planId, stepId, action)
    return TaskPlan.status(planId)
  } catch (cause) {
    // DSH refuses to delete a task that still blocks another task. A terminal
    // product failure must still keep its dependents blocked, so fall back to
    // releasing the task to pending instead of forcing a delete.
    if (
      action === "delete" &&
      cause instanceof ControlPlaneError &&
      cause.code === "TEAM_TASK_HAS_DEPENDENTS"
    ) {
      try {
        const released = await port.updateTask(sessionID, {
          taskId: link.dshTaskId,
          expectedRevision: link.dshRevision,
          action: "release",
        })
        if (!released) throw new Error(`DSH task board is not live for plan "${planId}"`)
        linkStep(failed.taskId, released.task)
        removePendingOp(planId, stepId, action)
        return TaskPlan.status(planId)
      } catch (releaseCause) {
        updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(releaseCause) })
        throw releaseCause
      }
    }
    updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
    throw cause
  }
}

/**
 * Finalize a board-backed cancellation: the product plan becomes cancelled,
 * then every queued/running board task is deleted. Dependents are deleted
 * before their dependencies because DSH refuses to delete a task that still
 * blocks another task.
 */
export async function cancelBoardPlan(
  planId: string,
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const sessionID = sessionOf(before)
  const cancellable = before.steps.filter((step) => step.status === "queued" || step.status === "running")
  const cancelled = Database.transaction(() => {
    const next = withBoardWrite(() => TaskPlan.cancel(planId))
    for (const step of cancellable) addPendingOp(planId, { stepId: step.stepId, action: "delete" })
    return next
  })
  const order: PlanStep[] = []
  const visiting = new Set<string>()
  const visit = (step: PlanStep) => {
    if (visiting.has(step.stepId)) return
    visiting.add(step.stepId)
    for (const other of cancellable) {
      if ((other.spec.dependsOn ?? []).includes(step.stepId)) visit(other)
    }
    order.push(step)
  }
  for (const step of cancellable) visit(step)
  for (const step of order) {
    const current = cancelled.steps.find((candidate) => candidate.stepId === step.stepId)
    if (!current) continue
    const link = boardLinkOf(TaskRegistry.get(current.taskId)?.payload)
    if (!link) {
      removePendingOp(planId, current.stepId, "delete")
      updatePlan(planId, {
        boardSyncState: "failed",
        boardFailure: `step "${current.stepId}" has no DSH task link`,
      })
      continue
    }
    addPendingOp(planId, { stepId: current.stepId, action: "delete" })
    try {
      const result = await port.updateTask(
        sessionID,
        boardUpdateRequest({ ...current, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }, "delete", link.dshRevision),
      )
      if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
      linkStep(current.taskId, result.task)
      removePendingOp(planId, current.stepId, "delete")
    } catch (cause) {
      // A dependent that was already terminal can still hold a blockedBy edge.
      // Release instead of deleting so cancellation does not leave a hard
      // failure; the plan is already cancelled in the overlay.
      if (cause instanceof ControlPlaneError && cause.code === "TEAM_TASK_HAS_DEPENDENTS") {
        try {
          const released = await port.updateTask(sessionID, {
            taskId: link.dshTaskId,
            expectedRevision: link.dshRevision,
            action: "release",
          })
          if (released) {
            linkStep(current.taskId, released.task)
            removePendingOp(planId, current.stepId, "delete")
          }
          continue
        } catch (releaseCause) {
          updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(releaseCause) })
          throw releaseCause
        }
      }
      updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
      throw cause
    }
  }
  return TaskPlan.status(planId)
}

/**
 * Settle a pause: the product requeues the aborted attempts, then the board
 * releases the same running tasks back to pending.
 */
export async function interruptBoardPlan(
  planId: string,
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const sessionID = sessionOf(before)
  const result = Database.transaction(() => {
    const next = withBoardWrite(() => TaskPlan.interrupt(planId))
    for (const stepId of [...next.requeued, ...next.blocked]) {
      addPendingOp(planId, { stepId, action: "release" })
    }
    return next
  })
  for (const stepId of [...result.requeued, ...result.blocked]) {
    const current = result.status.steps.find((step) => step.stepId === stepId)
    if (!current) continue
    const link = linkOf(current)
    try {
      const released = await port.updateTask(sessionID, {
        taskId: link.dshTaskId,
        expectedRevision: link.dshRevision,
        action: "release",
      })
      if (!released) throw new Error(`DSH task board is not live for plan "${planId}"`)
      linkStep(current.taskId, released.task)
      removePendingOp(planId, current.stepId, "release")
    } catch (cause) {
      updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
      throw cause
    }
  }
  return TaskPlan.status(planId)
}

/** Continue a paused plan: requeue the product attempts and release the board tasks. */
export async function resumeBoardPlan(
  planId: string,
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const sessionID = sessionOf(before)
  const resumed = Database.transaction(() => {
    const next = withBoardWrite(() => TaskPlan.resume(planId, { stopConfirmed: true }))
    for (const stepId of [...next.requeued, ...next.blocked]) {
      addPendingOp(planId, { stepId, action: "release" })
    }
    return next
  })
  for (const stepId of [...resumed.requeued, ...resumed.blocked]) {
    const current = resumed.status.steps.find((candidate) => candidate.stepId === stepId)
    if (!current) continue
    const link = linkOf(current)
    try {
      const released = await port.updateTask(sessionID, {
        taskId: link.dshTaskId,
        expectedRevision: link.dshRevision,
        action: "release",
      })
      if (!released) throw new Error(`DSH task board is not live for plan "${planId}"`)
      linkStep(current.taskId, released.task)
      removePendingOp(planId, current.stepId, "release")
    } catch (cause) {
      updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
      throw cause
    }
  }
  return TaskPlan.status(planId)
}

/**
 * Operator disposition for a failed side-effect step. `completed` attests the
 * external effect happened, so the board task is completed; `terminated` and
 * `retry` keep the board task pending (the overlay carries the decision).
 */
export async function disposeBoardStep(
  planId: string,
  stepId: string,
  input: Parameters<typeof TaskPlan.disposeStep>[2],
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const sessionID = sessionOf(before)
  const step = stepOf(before, stepId)
  const link = linkOf(step)
  const disposed = Database.transaction(() => {
    const after = withBoardWrite(() => TaskPlan.disposeStep(planId, stepId, input))
    if (input.action !== "completed") return undefined
    addPendingOp(planId, { stepId, action: "complete" })
    return stepOf(after, stepId)
  })
  if (disposed === undefined) return TaskPlan.status(planId)
  try {
    const result = await port.updateTask(
      sessionID,
      boardUpdateRequest({ ...disposed, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }, "complete", link.dshRevision),
    )
    if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
    linkStep(disposed.taskId, result.task)
    removePendingOp(planId, stepId, "complete")
    return TaskPlan.status(planId)
  } catch (cause) {
    // DSH only completes an in-progress task. A failed side-effect task is
    // pending so it can keep its dependents blocked; claim it first, then
    // complete it as the operator's attestation.
    if (cause instanceof ControlPlaneError && cause.code === "TEAM_TASK_INVALID_TRANSITION") {
      try {
        const claimed = await port.updateTask(sessionID, {
          taskId: link.dshTaskId,
          expectedRevision: link.dshRevision,
          action: "claim",
        })
        if (!claimed) throw new Error(`DSH task board is not live for plan "${planId}"`)
        linkStep(disposed.taskId, claimed.task)
        const completed = await port.updateTask(sessionID, {
          taskId: link.dshTaskId,
          expectedRevision: claimed.task.revision,
          action: "complete",
        })
        if (!completed) throw new Error(`DSH task board is not live for plan "${planId}"`)
        linkStep(disposed.taskId, completed.task)
        removePendingOp(planId, stepId, "complete")
        return TaskPlan.status(planId)
      } catch (claimCause) {
        updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(claimCause) })
        throw claimCause
      }
    }
    updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
    throw cause
  }
}

/**
 * M12-2-4: confirm an interrupted side-effect step on a board-backed plan. The
 * board task is released so the next claim can take it, then the product grant
 * is written under the board-write guard.
 */
export async function forceBoardStep(
  planId: string,
  stepId: string,
  options: { ttlMs?: number } = {},
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const before = TaskPlan.status(planId)
  if (before.source !== "board") throw new Error(`plan "${planId}" is not board-backed`)
  const step = stepOf(before, stepId)
  const link = linkOf(step)
  const sessionID = sessionOf(before)
  // M12.1-2-1: check the product's own preconditions before any remote write.
  // A step that is running, finished, or awaiting disposition must not move
  // the board task.
  forceEligibility(planId, stepId)
  try {
    const released = await port.updateTask(sessionID, {
      taskId: link.dshTaskId,
      expectedRevision: link.dshRevision,
      action: "release",
    })
    if (released === undefined) throw new Error(`DSH task board is not live for plan "${planId}"`)
    linkStep(step.taskId, released.task)
  } catch (cause) {
    if (!(cause instanceof ControlPlaneError && cause.code === "TEAM_TASK_INVALID_TRANSITION")) throw cause
    // A pending task cannot be released; confirm that from the authoritative
    // board instead of trusting the transition error alone (M12.1-2-1).
    const board = port.readTasks === undefined ? undefined : await port.readTasks(sessionID).catch(() => undefined)
    const current = board?.tasks?.find((task) => task.id === link.dshTaskId)
    if (board?.live !== true || current?.status !== "pending") throw cause
    linkStep(step.taskId, current)
  }
  try {
    return withBoardWrite(() => TaskPlan.forceStep(planId, stepId, options))
  } catch (cause) {
    // The remote release already happened. Keep the failure visible and
    // retryable (the next confirm sees a pending board task and re-checks the
    // local preconditions).
    updatePlan(planId, { boardSyncState: "failed", boardFailure: failureMessage(cause) })
    throw cause
  }
}

/**
 * Host recovery for board-backed plans. The DSH board is the step authority,
 * so a lost attempt is only requeued after the board accepted the release.
 * A cold board is deferred instead of guessed; the next sweep retries it.
 */
export async function recoverInterruptedBoardPlans(
  options: {
    instanceID?: string
    port?: PlanBoardPort
    /** M12.1-2-4: skip plans whose workspace must not be touched (e.g. stopped). */
    skip?: (planId: string) => boolean
    budget?: number
  } = {},
) {
  const port = options.port ?? defaultPort
  const budget = Math.max(1, options.budget ?? 50)
  const candidates: PlanStatus[] = []
  let before = recoveryScanBefore
  let lastScanned: number | undefined
  let reachedBudget = false
  while (candidates.length < budget) {
    const page = TaskPlan.list({ limit: 200, ...(before === undefined ? {} : { before }) })
    if (page.items.length === 0) break
    for (const status of page.items) {
      lastScanned = status.createdAt
      if (options.skip?.(status.planId) === true) continue
      // A09: old board recovery never reaches a native family. Compensation is
      // for the legacy plan that owns the record, not for a parallel native
      // root or its tasks that happen to share the workspace.
      if (!legacyRecoveryEligible(status.sessionID)) continue
      if (status.source !== "board") continue
      if (activePendingOps(status.planId).length === 0 && !status.steps.some((step) => step.status === "running")) {
        continue
      }
      candidates.push(status)
      if (candidates.length >= budget) {
        reachedBudget = true
        break
      }
    }
    if (reachedBudget) break
    if (page.cursor === undefined) {
      before = undefined
      break
    }
    before = page.cursor
  }
  // M12.1-2-4: rotate through the whole table across sweeps instead of always
  // looking at the newest 200 plans.
  recoveryScanBefore = reachedBudget ? lastScanned : undefined
  const live: string[] = []
  const deferred: string[] = []
  const failed: Array<{ planId: string; error: string }> = []
  const readTasks = port.readTasks
  if (readTasks === undefined) {
    return { plans: candidates.length, resumed: [], deferred: candidates.map((status) => status.planId), failed }
  }
  for (const status of candidates) {
    const sessionID = status.sessionID
    if (sessionID === undefined) {
      deferred.push(status.planId)
      continue
    }
    let board: RuntimeTeamTasks | undefined
    try {
      board = await readTasks(sessionID)
    } catch (cause) {
      failed.push({ planId: status.planId, error: failureMessage(cause) })
      continue
    }
    if (board === undefined || board.live !== true) {
      deferred.push(status.planId)
      continue
    }
    // M12-2-3: replay board writes that failed before this sweep.
    if (activePendingOps(status.planId).length > 0) await replayBoardPendingOps(status.planId, port)
    const lost = lostRunningSteps(status.planId, options.instanceID)
    if (lost.requeued.length === 0 && lost.blocked.length === 0) continue
    const tasks = new Map((board.tasks ?? []).map((task) => [task.id, task]))
    let released = true
    for (const stepId of [...lost.requeued, ...lost.blocked]) {
      const step = status.steps.find((candidate) => candidate.stepId === stepId)
      if (step === undefined) continue
      const link = boardLinkOf(TaskRegistry.get(step.taskId)?.payload)
      if (link === undefined) {
        failed.push({ planId: status.planId, error: `step "${stepId}" has no DSH task link` })
        released = false
        break
      }
      const task = tasks.get(link.dshTaskId)
      if (task === undefined || task.status === "completed" || task.status === "deleted") {
        failed.push({ planId: status.planId, error: `board task "${link.dshTaskId}" is ${task?.status ?? "missing"}` })
        released = false
        break
      }
      if (task.status === "pending") continue
      try {
        const result = await port.updateTask(sessionID, {
          taskId: link.dshTaskId,
          expectedRevision: link.dshRevision,
          action: "release",
        })
        if (result === undefined) {
          failed.push({ planId: status.planId, error: `DSH task board is not live for plan "${status.planId}"` })
          released = false
          break
        }
        linkStep(step.taskId, result.task)
      } catch (cause) {
        failed.push({ planId: status.planId, error: failureMessage(cause) })
        released = false
        break
      }
    }
    if (released) live.push(status.planId)
  }
  if (live.length === 0) return { plans: candidates.length, resumed: [], deferred, failed }
  const recovered = withBoardWrite(() =>
    recoverInterruptedPlans({
      ...(options.instanceID === undefined ? {} : { instanceID: options.instanceID }),
      planIds: new Set(live),
    }),
  )
  return { plans: candidates.length, resumed: recovered.resumed, deferred, failed }
}

/**
 * Read-only merge of the product overlay with the DSH board. The board is the
 * authority for step status; the overlay keeps the detailed failure/blocked/
 * verification/attempt data. Nothing is written back, so a native board write
 * is visible without creating a second writer.
 */
export async function statusBoardPlan(
  planId: string,
  port: PlanBoardPort = defaultPort,
): Promise<PlanStatus> {
  const status = TaskPlan.status(planId)
  if (status.source !== "board") return status
  const readTasks = port.readTasks
  if (readTasks === undefined) {
    return { ...status, boardRead: "failed", boardReadFailure: "DSH task board read is not available" }
  }
  let board: RuntimeTeamTasks | undefined
  try {
    board = await readTasks(sessionOf(status))
  } catch (cause) {
    return { ...status, boardRead: "failed", boardReadFailure: failureMessage(cause) }
  }
  if (board === undefined || board.live !== true) return { ...status, boardRead: "cold" }
  const tasks = new Map((board.tasks ?? []).map((task) => [task.id, task]))
  const merged = status.steps.map((step) => {
    const task = step.dshTaskId === undefined ? undefined : tasks.get(step.dshTaskId)
    if (task === undefined) return step
    const next = { ...step, boardStatus: task.status }
    if (task.status === "in_progress" && next.status === "queued") {
      return { ...next, status: "running" as const, state: "running" as const }
    }
    if (task.status === "completed" && (next.status === "queued" || next.status === "running")) {
      return { ...next, status: "succeeded" as const, state: "succeeded" as const }
    }
    if (task.status === "pending" && next.status === "running") {
      return { ...next, status: "queued" as const, state: "queued" as const }
    }
    if (task.status === "deleted" && (next.status === "queued" || next.status === "running")) {
      return { ...next, status: "cancelled" as const, state: "cancelled" as const }
    }
    return next
  })
  const byId = new Map(merged.map((step) => [step.stepId, step]))
  const steps = merged.map((step) => ({
    ...step,
    blocked:
      step.status === "queued" &&
      (step.spec.dependsOn ?? []).some((dependency) => {
        const dependencyStatus = byId.get(dependency)?.status
        return dependencyStatus === "failed" || dependencyStatus === "cancelled"
      }),
  }))
  const counts = { ...status.counts }
  for (const key of Object.keys(counts)) counts[key as keyof typeof counts] = 0
  for (const step of steps) counts[step.status] += 1
  return {
    ...status,
    steps,
    counts,
    boardRead: "live",
    ...(board.failure === undefined ? {} : { boardReadFailure: board.failure }),
  }
}

/** Board-aware ready list: dependencies are evaluated on the merged view. */
export async function readyBoardPlan(planId: string, port: PlanBoardPort = defaultPort): Promise<PlanStep[]> {
  const status = await statusBoardPlan(planId, port)
  if (status.source !== "board") return TaskPlan.ready(planId)
  if (status.paused === true || ["pausing", "resuming", "cancelling"].includes(status.phase)) return []
  const byId = new Map(status.steps.map((step) => [step.stepId, step]))
  return status.steps.filter(
    (step) =>
      step.status === "queued" &&
      !step.blocked &&
      step.confirmationExpired !== true &&
      !step.resumeBlocked &&
      (step.spec.dependsOn ?? []).every((dependency) => byId.get(dependency)?.status === "succeeded"),
  )
}

/** A cheap change detector for a board-backed plan's read view. */
export function boardPlanSignature(status: PlanStatus): string {
  return `${status.boardRead ?? "unknown"}|${status.steps
    .map((step) => `${step.stepId}:${step.status}:${step.boardStatus ?? "-"}`)
    .join("|")}`
}

export * as PlanBoard from "./plan-board"
