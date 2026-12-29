import { EventEmitter } from "node:events"

export type AgentTaskEventType = "created" | "updated" | "continue" | "cancelled" | "force" | "approved"

export type AgentTaskEvent = {
  planId: string
  type: AgentTaskEventType
  sessionID?: string
  at: number
}

/**
 * In-process status bus for long-running task plans.
 *
 * The Product Task API's SSE endpoint streams these events; a client that
 * reconnects gets the current `GET /agent-tasks/:planId` snapshot first, so the
 * bus only has to carry changes, not durable history (the plan's steps and
 * checkpoints are already persisted in the task registry).
 */
class AgentTaskEmitter extends EventEmitter<{ event: [AgentTaskEvent] }> {
  constructor() {
    super()
    this.setMaxListeners(0)
  }
}

const emitter = new AgentTaskEmitter()

export const AgentTaskEvents = {
  publish(input: Omit<AgentTaskEvent, "at"> & { at?: number }) {
    const event: AgentTaskEvent = { ...input, at: input.at ?? Date.now() }
    emitter.emit("event", event)
    return event
  },

  /** Subscribe to one plan's changes; returns the unsubscribe function. */
  forPlan(planId: string, listener: (event: AgentTaskEvent) => void) {
    const handler = (event: AgentTaskEvent) => {
      if (event.planId === planId) listener(event)
    }
    emitter.on("event", handler)
    return () => emitter.off("event", handler)
  },

  /** Subscribe to every plan (task center list). */
  all(listener: (event: AgentTaskEvent) => void) {
    emitter.on("event", listener)
    return () => emitter.off("event", listener)
  },
}

/**
 * M16-T3: whether one raw runtime event carries a native task-board journal
 * append. DSH's team journal writes a `team/task` event into the root
 * session's durable log on every board mutation (public surface ①: the
 * `session.event` notifications), so the board read can react to those instead
 * of a timer.
 */
export function isTeamTaskEvent(event: { type: string; eventType?: string }): boolean {
  return event.type === "raw" && event.eventType === "team/task"
}

/**
 * M16-T3: re-read trigger for board plans, driven by native `team/task`
 * journal events. Returns the unsubscribe function, or `undefined` when no
 * live runtime serves the directory (the caller's interval stays the
 * backstop). The service import is lazy so this leaf module stays loadable
 * from the routes without a cycle.
 */
export async function onTeamTaskEvents(directory: string, listener: () => void): Promise<(() => void) | undefined> {
  const { getRuntime } = await import("./service")
  const runtime = await getRuntime(directory).catch(() => undefined)
  if (runtime === undefined) return undefined
  return runtime.onAnyEvent((event) => {
    if (event.type === "raw" && isTeamTaskEvent(event)) listener()
  })
}
