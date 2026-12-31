import type { RuntimeAgentInstance, RuntimeJob, RuntimeTeamTask } from "@/utils/runtime-composition"

/** `useLanguage().t` widened to plain strings: status keys are built from runtime values. */
export type Translate = (key: string, params?: Record<string, string | number | boolean>) => string

export type JobEntry = { job: RuntimeJob; sessionID: string }

export type DeliverableStatus = "added" | "deleted" | "modified"

export type FileEntry = { file: string; source: string; sessionID: string; status?: DeliverableStatus }

export type JobStopState = { status: "requested" | "confirmed" | "natural" | "unknown" | "error"; reason?: string }

export type JobOutput = { text: string; error?: string; loading?: boolean; next?: number; omitted?: number; total?: number }

export type ReadFailures = { team?: string; jobs?: string; files?: string }

export type SectionKey = "team" | "members" | "jobs" | "deliverables"

export type MemberReference = { sessionID: string; name: string; path: string }

/** Status colours shared by every row's leading dot. */
export type Tone = "running" | "waiting" | "blocked" | "done" | "failed" | "idle"

export const taskTone = (task: RuntimeTeamTask): Tone => {
  if (task.status === "completed") return "done"
  if (task.status === "in_progress") return "running"
  return task.ready ? "waiting" : "blocked"
}

export const memberTone = (instance: RuntimeAgentInstance): Tone => {
  if (instance.running === true) return "running"
  if (instance.status === "waiting" || instance.status === "queued") return "waiting"
  if (instance.status === "failed") return "failed"
  return instance.status === "idle" ? "idle" : "done"
}

export const jobTone = (status: RuntimeJob["status"]): Tone => {
  if (status === "running" || status === "stopping") return "running"
  if (status === "completed") return "done"
  return status === "killed" ? "idle" : "failed"
}

export const deliverableTone = (status: DeliverableStatus | undefined): Tone => {
  if (status === "added") return "done"
  return status === "deleted" ? "failed" : "idle"
}
