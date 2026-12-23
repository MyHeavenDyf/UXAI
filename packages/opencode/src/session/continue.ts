import type { MessageV2 } from "./message-v2"
import { SessionRecovery } from "./recovery"

/** The loop exits on a normal finish; only an unfinished or locally interrupted assistant can resume. */
export function resumable(messages: readonly MessageV2.WithParts[]) {
  const last = messages.at(-1)
  if (!last || last.info.role !== "assistant") return false
  const assistant = last.info
  if (assistant.finish && assistant.finish !== "tool-calls" && assistant.finish !== "unknown") return false
  // 工具步骤会把一轮拆成多条 assistant 消息；续生成必须看到本轮所有已确认成果，
  // 同时检查整轮工具状态，不能只检查最后一条而丢掉前一步的正文或工具结果。
  let userIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.info.role === "user") {
      userIndex = i
      break
    }
  }
  const parts = messages
    .slice(userIndex + 1)
    .filter((message) => message.info.role === "assistant")
    .flatMap((message) => message.parts)
  if (SessionRecovery.hasUnconfirmedTool(parts)) return false
  if (!assistant.error) return true
  return SessionRecovery.canContinueAssistant(assistant.error, parts)
}

export * as SessionContinue from "./continue"
