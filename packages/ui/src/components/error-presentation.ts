export type ErrorPresentation = "hidden" | "recovering" | "partial" | "fatal"

const LOCAL_INTERRUPTION = /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/

type PartLike = {
  type?: unknown
  text?: unknown
  state?: {
    status?: unknown
    raw?: unknown
    metadata?: Record<string, unknown>
  }
}

type ErrorLike = {
  name?: unknown
  message?: unknown
  data?: { message?: unknown }
}

function toolState(part: PartLike) {
  return part.state && typeof part.state === "object" ? part.state : undefined
}

export function hasUnconfirmedTool(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    const state = toolState(part)
    if (!state) return true
    if (state.status === "running") return true
    return state.status === "error" && state.metadata?.resultUnknown === true
  })
}

export function hasReusableContent(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type === "text") return typeof part.text === "string" && part.text.trim().length > 0
    if (part?.type !== "tool") return false
    const state = toolState(part)
    if (!state) return false
    if (state.status === "completed") return true
    return state.status === "error" && state.metadata?.resultUnknown !== true
  })
}

/** 只读取本轮最后一条 assistant 的终态错误；最新成功不应再回退显示历史错误。 */
export function latestAssistantError(messages: readonly unknown[]): ErrorLike | null {
  const last = messages.at(-1) as { error?: ErrorLike } | undefined
  const error = last?.error
  if (!error || error.name === "MessageAbortedError") return null
  return error
}

export function isLocalInterruption(error: ErrorLike | null | undefined) {
  if (!error) return false
  if (error.name === "LocalInterruptionError") return true
  return (
    error.name === "UnknownError" &&
    typeof error.data?.message === "string" &&
    LOCAL_INTERRUPTION.test(error.data.message)
  )
}

export function classifyErrorPresentation(input: {
  error?: ErrorLike | null
  parts?: readonly unknown[]
  active?: boolean
  statusType?: string
  canContinue?: boolean
}): ErrorPresentation {
  const error = input.error
  if (!error) return "hidden"
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "MessageAbortedError") return "hidden"
  if (input.active || input.statusType === "retry") return "recovering"

  const parts = input.parts ?? []
  if (hasUnconfirmedTool(parts)) return "fatal"

  const recoverableName =
    name === "StreamIncompleteError" ||
    name === "LocalInterruptionError" ||
    name === "APIError" ||
    name === "UnknownError"
  if (!recoverableName || !input.canContinue) return "fatal"
  if (hasReusableContent(parts)) return "partial"
  if (name === "LocalInterruptionError" || isLocalInterruption(error)) return "partial"
  return "fatal"
}
