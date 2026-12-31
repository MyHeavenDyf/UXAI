import type { RuntimeAgentInstance, RuntimeTeamTask } from "@/utils/runtime-composition"
import type { DeliverableStatus, Translate } from "./types"

const OUTPUT_LIMIT = 50_000

/** Keep the newest output tail and count what was dropped from the front. */
export const mergeOutputTail = (text: string, omitted: number, chunk: string) => {
  const combined = text + chunk
  if (combined.length <= OUTPUT_LIMIT) return { text: combined, omitted }
  const cut = combined.length - OUTPUT_LIMIT
  return { text: combined.slice(cut), omitted: omitted + cut }
}

/** `dsh:ad46382f-ce4a-…` → `dsh:ad46382f`; the full id stays in the tooltip. */
export const shortInstanceID = (id: string) => `dsh:${(id.startsWith("dsh:") ? id.slice(4) : id).slice(0, 8)}`

/**
 * The member's display name. A member without a title, agent or preset used to
 * fall through to its raw `dsh:<uuid>` id; the product session title and a
 * short id keep the row readable.
 */
export const memberLabel = (instance: RuntimeAgentInstance, sessionTitle?: string) =>
  instance.title ?? instance.agent ?? instance.preset ?? sessionTitle ?? shortInstanceID(instance.id)

export const baseName = (file: string) => file.split(/[/\\]/).pop() ?? file

const MEMBER_STATUSES = new Set([
  "running",
  "waiting",
  "idle",
  "queued",
  "completed",
  "failed",
  "stopping",
  // C11: the host's own instance statuses. Anything outside this set is still
  // shown exactly as the runtime reported it.
  "waiting_approval",
  "waiting_agent",
  "waiting_tool",
  "blocked",
  "cancelled",
  "succeeded",
  "recovering",
  "starting",
  "lost",
  "unknown",
])

/** A status the dictionary does not know is shown as the runtime reported it. */
export const memberStatusText = (t: Translate, status: string) =>
  MEMBER_STATUSES.has(status) ? t(`native.team.memberStatus.${status}`) : status

export const taskStatusText = (t: Translate, task: RuntimeTeamTask) =>
  t(task.status === "pending" && !task.ready ? "native.team.status.blocked" : `native.team.status.${task.status}`)

export const jobStatusText = (t: Translate, status: string) => t(`native.jobs.status.${status}`)

export const deliverableStatusText = (t: Translate, status: DeliverableStatus) => t(`native.deliverables.status.${status}`)

/** Dependency ids resolved to the subjects the board shows; an unknown id stays as it is. */
export const dependencyLabels = (task: RuntimeTeamTask, tasks: RuntimeTeamTask[]) =>
  task.blockedBy.map((id) => tasks.find((candidate) => candidate.id === id)?.subject ?? id)
