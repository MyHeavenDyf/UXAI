import { Flag } from "@opencode-ai/core/flag/flag"
import type { PlanStep } from "./task-plan"

/**
 * M11-B-3 / C-4 S2 pure mapping between the product plan overlay and the DSH
 * agentTeams task board. This module does not write either side; it only
 * defines the vocabulary and the status/link mapping so the async adapter and
 * its tests share one implementation.
 */
export type BoardStatus = "pending" | "in_progress" | "completed" | "deleted"
export type BoardAction = "claim" | "release" | "complete" | "reopen" | "delete" | "edit" | "set_dependencies"
export type TaskBoardMode = "off" | "shadow" | "write"

/** The subset of a PlanStep the board mapping needs. */
export type BoardStep = Pick<
  PlanStep,
  "spec" | "status" | "blocked" | "resumeBlocked" | "attempts" | "maxAttempts" | "state" | "dshTaskId" | "dshRevision"
>

export type BoardLink = {
  dshTaskId: string
  dshRevision: number
}

/**
 * Default is `write` for the DSH runtime: task/goal writes go to the DSH task
 * board, with the product tables kept as overlay/read-model. The in-tree
 * runtime never uses the DSH task board. `off` remains an explicit legacy
 * escape hatch.
 */
export function taskBoardMode(input: { flag?: string; runtime?: "dsh" | "in-tree" } = {}): TaskBoardMode {
  const runtime = input.runtime ?? (Flag.OPENCODE_RUNTIME === "dsh" ? "dsh" : "in-tree")
  if (runtime !== "dsh") return "off"
  const raw = (input.flag ?? Flag.OPENCODE_RUNTIME_TASK_BOARD ?? "write").trim().toLowerCase()
  if (raw === "write") return "write"
  if (raw === "shadow") return "shadow"
  return "off"
}

/**
 * DSH has four task statuses; the product keeps failure/blocked/cancelled/
 * waiting in its overlay. A terminal failed step is provisionally mapped to
 * `deleted` so a native `team_task_*` call cannot claim it again; the real
 * DSH delete/reopen semantics still need a real-runtime check before this
 * mapping is frozen.
 */
export function toBoardStatus(step: BoardStep): BoardStatus {
  if (step.status === "succeeded") return "completed"
  if (step.status === "running") return "in_progress"
  if (step.status === "cancelled") return "deleted"
  if (step.status === "failed") {
    if (step.resumeBlocked || step.state === "awaiting_confirmation" || step.state === "awaiting_disposition") return "pending"
    return step.attempts >= step.maxAttempts ? "deleted" : "pending"
  }
  return "pending"
}

/** Subject/description for the board task created for one product step. */
export function boardCreateRequest(step: BoardStep): { subject: string; description: string } {
  return {
    subject: step.spec.title,
    description: step.spec.prompt ?? step.spec.title,
  }
}

/**
 * Dependencies are written after all board tasks exist, because DSH
 * `blockedBy` references DSH task ids, not product step ids.
 */
export function boardDependencyUpdate(
  step: BoardStep,
  taskIdByStep: ReadonlyMap<string, string>,
): { blockedBy: string[] } | undefined {
  const dependencies = step.spec.dependsOn ?? []
  if (dependencies.length === 0) return undefined
  const blockedBy = dependencies.map((dependency) => {
    const taskId = taskIdByStep.get(dependency)
    if (taskId === undefined) {
      throw new Error(`step "${step.spec.id}" depends on "${dependency}" with no DSH task link`)
    }
    return taskId
  })
  return { blockedBy }
}

/** CAS request for an existing board task. The caller must pass the last read revision. */
export function boardUpdateRequest(
  step: BoardStep,
  action: BoardAction,
  expectedRevision: number,
): { taskId: string; expectedRevision: number; action: BoardAction } {
  if (step.dshTaskId === undefined) {
    throw new Error(`step "${step.spec.id}" has no DSH task link`)
  }
  return { taskId: step.dshTaskId, expectedRevision, action }
}

/** Add/replace the board link on a product task payload without losing overlay data. */
export function withBoardLink(payload: Record<string, unknown> | undefined, link: BoardLink): Record<string, unknown> {
  return { ...(payload ?? {}), dshTaskId: link.dshTaskId, dshRevision: link.dshRevision }
}

/** Read the board link from a product task payload, or undefined when not linked yet. */
export function boardLinkOf(payload: Record<string, unknown> | undefined): BoardLink | undefined {
  const dshTaskId = payload?.dshTaskId
  const dshRevision = payload?.dshRevision
  if (typeof dshTaskId !== "string" || typeof dshRevision !== "number") return undefined
  return { dshTaskId, dshRevision }
}
