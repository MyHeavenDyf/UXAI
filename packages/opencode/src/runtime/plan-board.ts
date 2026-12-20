import type { AgentRuntime } from "./adapter"
import { createRuntimeTeamTask, updateRuntimeTeamTask } from "./session-view"
import {
  boardCreateRequest,
  boardDependencyUpdate,
  boardLinkOf,
  boardUpdateRequest,
  toBoardStatus,
  withBoardLink,
} from "./task-board"
import { TaskPlan, withBoardWrite, type ClaimResult, type PlanStatus, type PlanStep, type PlanStepSpec } from "./task-plan"
import { TaskRegistry } from "./task-registry"
import { ControlPlaneError, type RuntimeTeamTask } from "./control"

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
}

const defaultPort: PlanBoardPort = {
  createTask: (sessionID, input) => createRuntimeTeamTask(sessionID, input),
  updateTask: (sessionID, input) => updateRuntimeTeamTask(sessionID, input),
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
  try {
    const byStep = new Map<string, string>()
    const linked: Array<{ step: PlanStep; task: RuntimeTeamTask }> = []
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
  const after = withBoardWrite(() => TaskPlan.complete(planId, stepId, input, options))
  const completed = stepOf(after, stepId)
  try {
    const result = await port.updateTask(
      sessionID,
      boardUpdateRequest({ ...completed, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }, "complete", link.dshRevision),
    )
    if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
    linkStep(completed.taskId, result.task)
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
  const after = withBoardWrite(() => TaskPlan.fail(planId, stepId, error, verification, fence, options))
  const failed = stepOf(after, stepId)
  const action = toBoardStatus(failed) === "deleted" ? "delete" : "release"
  try {
    const result = await port.updateTask(
      sessionID,
      boardUpdateRequest({ ...failed, dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }, action, link.dshRevision),
    )
    if (!result) throw new Error(`DSH task board is not live for plan "${planId}"`)
    linkStep(failed.taskId, result.task)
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

export * as PlanBoard from "./plan-board"
