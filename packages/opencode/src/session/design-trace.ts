import { channel } from "node:diagnostics_channel"
import { skillTraceFields, traceKey, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"

// Only the desktop sidecar subscribes. Diagnostics never enter tool output, model context or session history.
const events = channel("octo.design-preview")

export const enabled = () => events.hasSubscribers

export function emit(event: DesignTraceEvent) {
  if (events.hasSubscribers) events.publish(event)
}

export function bind(context: {
  sessionID: string
  messageID?: string
  callID?: string
  assistantID?: string
  scope?: DesignTraceEvent["scope"]
}) {
  const ids = {
    session: traceKey(context.sessionID),
    turn: context.messageID ? traceKey(context.messageID) : undefined,
    call: context.callID ? traceKey(context.callID, context.assistantID) : undefined,
    scope: context.scope,
  }
  return (event: DesignTraceEvent) => emit({ ...ids, ...event })
}

export function inputKind(args: Record<string, unknown>) {
  if (args.file) return "file"
  if (args.task) return "task"
  if (args.input == null || (typeof args.input === "string" && !args.input.trim())) return "empty"
  const input = typeof args.input === "string" ? args.input.trim() : ""
  if (/^##[\w-]{8}##$/.test(input)) return "wrapped"
  if (/^[\w-]{8}$/.test(input)) return "bare"
  return "other"
}

export function agent(name: string): DesignTraceEvent["agent"] {
  if (name === "octo_make" || name === "octo_design" || name === "octo_code" || name === "octo_make_plan") return name
  return "other"
}

// Older resource-library prompts instruct the model to read a file instead of calling the skill tool.
export function resourceInstructions(file: unknown) {
  if (typeof file !== "string") return
  const name = /(?:^|[/\\])(octoAgentDesignResourceLibrary|resourceLibrary)[/\\]SKILL\.md$/i.exec(file)?.[1]
  return name ? skillTraceFields(name) : undefined
}

export * as DesignTrace from "./design-trace"
