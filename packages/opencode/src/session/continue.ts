import type { MessageV2 } from "./message-v2"

const LOCAL_INTERRUPTION = /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/

function hasCommittedContent(parts: readonly MessageV2.Part[]) {
  return parts.some((part) => {
    if (part.type === "text") return part.text.trim().length > 0
    return part.type === "tool"
  })
}

function resumableError(error: NonNullable<MessageV2.Assistant["error"]>, parts: readonly MessageV2.Part[]) {
  if (error.name === "MessageAbortedError" || error.name === "LocalInterruptionError") return true
  if (error.name === "StreamIncompleteError") return hasCommittedContent(parts)
  // 部分响应可能以普通 API / Unknown 错误结束；只有已经留下可信内容时才提供继续，
  // 没有内容的失败应走重试而不是把“继续生成”伪装成成功路径。
  if (error.name === "APIError" || error.name === "UnknownError") return hasCommittedContent(parts)
  return false
}

/** The loop exits on a normal finish; only an unfinished or locally interrupted assistant can resume. */
export function resumable(messages: readonly MessageV2.WithParts[]) {
  const last = messages.at(-1)
  if (!last || last.info.role !== "assistant") return false
  const assistant = last.info
  if (assistant.finish && assistant.finish !== "tool-calls" && assistant.finish !== "unknown") return false
  if (!assistant.error) return true
  return resumableError(assistant.error, last.parts)
}

export * as SessionContinue from "./continue"
