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
