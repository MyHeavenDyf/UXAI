import type { MessageV2 } from "./message-v2"

const LOCAL_INTERRUPTION = /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/

function resumableError(error: NonNullable<MessageV2.Assistant["error"]>) {
  if (error.name === "MessageAbortedError" || error.name === "LocalInterruptionError") return true
  if (error.name !== "UnknownError") return false
  return "message" in error.data && typeof error.data.message === "string" && LOCAL_INTERRUPTION.test(error.data.message)
}

/** The loop exits on a normal finish; only an unfinished or locally interrupted assistant can resume. */
export function resumable(messages: readonly MessageV2.WithParts[]) {
  const last = messages.at(-1)
  if (!last || last.info.role !== "assistant") return false
  const assistant = last.info
  if (assistant.finish && assistant.finish !== "tool-calls" && assistant.finish !== "unknown") return false
  if (!assistant.error) return true
  return resumableError(assistant.error)
}

export * as SessionContinue from "./continue"
