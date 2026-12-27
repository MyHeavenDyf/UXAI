// 恢复决策的纯判断层：不读取时间、不写消息、不发请求，只回答“这次失败能不能自动重试”。
// 手动与 Auto 的执行机制不同，但提交状态、取消状态和类别预算必须共享同一套语义。
import { ModelStatusClassify } from "@/model-status/classify"
import { ProviderError } from "@/provider/error"
import { ErrorBusiness } from "@opencode-ai/core/error-business"
export type ManualRecoveryDecision = {
  retry: boolean
  /** 需要写入 StreamIncomplete 诊断观测时返回恢复结果。 */
  observation?: string
}

/**
 * 手动请求的重试判断。
 *
 * - 已取消：不重试；流不完整时保留观测，其他取消由 halt 走普通终态。
 * - 已提交正文/工具/步骤：任何类别都不重试，避免整轮重放。
 * - 流不完整：受类别上限约束；其他错误：受 SessionRetry 总尝试上限约束。
 */
export function manualRecoveryDecision(input: {
  aborted: boolean
  committed: boolean
  streamIncomplete: boolean
  streamIncompleteRetries: number
  maxStreamIncompleteRetries: number
}): ManualRecoveryDecision {
  if (input.aborted)
    return input.streamIncomplete ? { retry: false, observation: "cancelled" } : { retry: false }
  if (input.committed) return { retry: false, observation: "blocked_progress" }
  if (!input.streamIncomplete) {
    // 已经进入过流不完整恢复后，切换到普通错误不再开启新一轮恢复预算。
    if (input.streamIncompleteRetries > 0) return { retry: false, observation: "exhausted" }
    return { retry: true }
  }
  if (input.streamIncompleteRetries >= input.maxStreamIncompleteRetries)
    return { retry: false, observation: "exhausted" }
  return { retry: true, observation: "retry" }
}

export * as SessionRecovery from "./recovery"


const LOCAL_INTERRUPTION_MESSAGE = /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/

function isLocalInterruptionMessage(error: unknown) {
  if (!error || typeof error !== "object") return false
  const value = error as { message?: unknown; data?: { message?: unknown } }
  const message = typeof value.data?.message === "string" ? value.data.message : typeof value.message === "string" ? value.message : ""
  return LOCAL_INTERRUPTION_MESSAGE.test(message)
}

type PartLike = {
  type?: unknown
  text?: unknown
  synthetic?: unknown
  ignored?: unknown
  metadata?: Record<string, unknown>
  state?: {
    status?: unknown
    raw?: unknown
    input?: unknown
    output?: unknown
    error?: unknown
    metadata?: Record<string, unknown>
    time?: { compacted?: unknown }
  }
}

/** 这些错误允许在“已有安全内容”时把 assistant 历史带入下一次模型请求。 */
export function isRecoverableAssistantError(error: unknown) {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : ""
  return (
    name === "StreamIncompleteError" ||
    name === "LocalInterruptionError" ||
    name === "APIError" ||
    name === "UnknownError"
  )
}

/** 权限、额度、内容安全、协议/客户端确定性错误：保留成果但禁止直接继续。 */
export function isDeterministicAssistantError(error: unknown) {
  if (!error || typeof error !== "object") return false
  if (isLegacyLocalInterruption(error) || isLocalInterruptionMessage(error)) return false
  const value = error as {
    name?: unknown
    message?: unknown
    responseBody?: unknown
    data?: { message?: unknown; statusCode?: unknown; metadata?: Record<string, unknown>; responseBody?: unknown }
  }
  const name = typeof value.name === "string" ? value.name : ""
  if (name === "LocalInterruptionError" || name === "MessageAbortedError") return false
  if (
    name === "ProviderAuthError" ||
    name === "ContentFilterError" ||
    name === "ContextOverflowError" ||
    name === "StructuredOutputError"
  )
    return true
  const data = value.data
  const business = ErrorBusiness.classifyBusinessError(error)
  // Explicit business evidence wins; an unrecognized Chinese display fallback
  // must not hide an existing technical classification (timeout/network/etc.).
  if (business && business.source !== "fallback") {
    if (ErrorBusiness.isDeterministicBusinessReason(business.reason)) return true
    if (ErrorBusiness.isTemporaryBusinessReason(business.reason)) return false
  }
  const extracted = ModelStatusClassify.extract(error)
  const classification = ModelStatusClassify.classify(extracted)
  if (
    classification.kind === "definitive" ||
    classification.kind === "client_stream" ||
    classification.kind === "sdk_error"
  )
    return true
  const signal = business?.signal ?? ErrorBusiness.extractErrorSignal(error)
  const category =
    (typeof data?.metadata?.failureCategory === "string" ? data.metadata.failureCategory : undefined) ??
    signal.failureCategory
  if (category === "client_stream" || category === "sdk_error" || category === "upstream_business_error") return true
  if (category === "empty_response" || category === "connection_reset" || category === "timeout") return false
  const status = typeof data?.statusCode === "number" ? data.statusCode : undefined
  if (status === 400 || status === 401 || status === 402 || status === 403) return true
  // Only an otherwise unknown technical failure keeps the conservative Chinese fallback.
  return business?.source === "fallback" && classification.kind === "unknown"
}

/** 历史版本用 UnknownError 包装的本地中断文案，保留兼容读取。 */
export function isLegacyLocalInterruption(error: unknown) {
  if (!error || typeof error !== "object") return false
  const value = error as { name?: unknown; data?: { message?: unknown } }
  if (value.name !== "UnknownError") return false
  return typeof value.data?.message === "string" && LOCAL_INTERRUPTION_MESSAGE.test(value.data.message)
}

function toolState(part: PartLike) {
  return part.state && typeof part.state === "object" ? part.state : undefined
}

/**
 * 流在工具参数形成前中断、随后被 cleanup 标记为 error 的占位记录。
 * 新记录通过 interruptedStage="input" 明确标识；旧会话缺失该字段时，才用
 * 无 resultUnknown、无输出且 input 为空的窄签名兜底。providerExecuted 永不视为占位。
 */
export function isInterruptedPlaceholder(part: unknown) {
  const value = part as PartLike
  if (value?.type !== "tool") return false
  if (value.metadata?.providerExecuted === true) return false
  const state = toolState(value)
  if (state?.status !== "error" || state.metadata?.interrupted !== true) return false
  if (state.metadata?.resultUnknown === true) return false
  if (state.metadata?.output !== undefined && state.metadata?.output !== null) return false
  const stage = state.metadata?.interruptedStage
  if (typeof stage === "string") return stage === "input"
  const input = state.input
  if (input === undefined || input === null) return true
  return typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 0
}

/** running 或清理后标记 resultUnknown 的工具，不能自动重新执行。 */
export function hasUnconfirmedTool(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    const state = toolState(part)
    if (!state) return true
    if (state.status === "pending" || state.status === "running") return true
    if (state.status !== "error") return false
    if (state.metadata?.resultUnknown === true) return true
    if (state.metadata?.interrupted !== true) return false
    if (isInterruptedPlaceholder(part)) return false
    return state.metadata?.output === undefined || state.metadata?.output === null
  })
}

/**
 * 自动续写只复用已确认完成或明确失败的工具结果。
 * pending/running、resultUnknown、被中断的调用、结果已压缩、残缺参数以及 provider 私有执行状态一律拒绝。
 */
export function hasUnsafeToolForContinuation(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    if (part.metadata?.providerExecuted === true) return true
    const state = toolState(part)
    if (!state) return true
    if (state.status === "pending" || state.status === "running") return true
    if (state.status === "completed") {
      if (state.time?.compacted !== undefined) return true
      return typeof state.output !== "string"
    }
    if (state.status === "error") {
      if (state.metadata?.resultUnknown === true) return true
      if (state.metadata?.interrupted === true) return true
      return typeof state.error !== "string" || state.error.length === 0
    }
    return true
  })
}

/** 当前 assistant message 是否已有足以支持安全总结的已确认工具结果。 */
export function hasConfirmedToolResult(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    if (hasUnsafeToolForContinuation([part])) return false
    const state = toolState(part)
    return state?.status === "completed" || state?.status === "error"
  })
}

/** 自动续写允许回放的 part 类型；逐项判断语义，不简单放开所有 part。 */
export function isContinuationPartSafe(value: unknown) {
  const part = value as PartLike
  if (!part || typeof part !== "object") return false
  if (part.type === "text") return !part.synthetic && !part.ignored
  if (part.type === "reasoning") return !hasProviderPrivateReasoning([part])
  if (part.type === "step-start" || part.type === "step-finish" || part.type === "patch") return true
  if (part.type === "tool") return !hasUnsafeToolForContinuation([part])
  return false
}

/** 只有正文或已确认结果的工具算作“可复用成果”，不把 pending/running 当成成果。 */
export function hasReusableContent(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type === "text") return typeof part.text === "string" && part.text.trim().length > 0
    if (part?.type !== "tool") return false
    if (isInterruptedPlaceholder(part)) return false
    const state = toolState(part)
    if (!state) return false
    if (state.status === "completed") return true
    if (state.status !== "error") return false
    if (state.metadata?.resultUnknown === true) return false
    if (state.metadata?.interrupted !== true) return true
    if (isInterruptedPlaceholder(part)) return false
    return state.metadata?.output !== undefined && state.metadata?.output !== null
  })
}

/** 只要存在有效正文/推理或任意工具历史，就允许安全上下文回放；工具风险另由 hasUnconfirmedTool 判断。 */
export function hasReplayableContent(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type === "text" || part?.type === "reasoning") return typeof part.text === "string" && part.text.length > 0
    if (part?.type !== "tool") return false
    return !isInterruptedPlaceholder(part)
  })
}

/** pending 且参数尚未形成完整 JSON 的工具调用不能送回模型，避免执行残缺参数。 */
export function isIncompletePendingTool(part: unknown) {
  const value = part as PartLike
  if (value?.type !== "tool") return false
  if (value.metadata?.providerExecuted === true) return false
  const state = toolState(value)
  if (state?.status !== "pending") return false
  if (typeof state.raw !== "string") return true
  try {
    JSON.parse(state.raw)
    return false
  } catch {
    return true
  }
}

/** 单个逻辑请求允许的额外恢复次数；所有错误类别共享总上限（外层再限制 2 次）。 */
export function maxExtraRetries(error: unknown) {
  if (isDeterministicAssistantError(error)) return 0
  const business = ErrorBusiness.classifyBusinessError(error)
  if (business) {
    if (business.reason === "minute_limit" || business.reason === "hourly_limit" || business.reason === "rate_limit" || business.reason === "concurrency_limit")
      return 2
    if (business.reason === "model_maintenance") return 0
  }
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : ""
  if (name === "StreamIncompleteError") return 1

  const responseFailure = ProviderError.responseProcessingFailure(error)
  if (responseFailure) {
    if (responseFailure.category === "empty_response") return 1
    if (responseFailure.category === "connection_reset") return 2
    if (responseFailure.category === "timeout") return 1
    return 0
  }

  const extracted = ModelStatusClassify.extract(error)
  const classification = ModelStatusClassify.classify(extracted)
  if (classification.kind === "rate_limited") return 2
  if (classification.kind === "timeout") return 1
  if (classification.kind === "network") return 2
  if (classification.kind === "empty_response" || classification.kind === "stream_incomplete") return 1
  if (classification.kind === "busy")
    return /system cpu overloaded/i.test(extracted.message ?? "") ? 2 : 1

  const status = extracted.statusCode
  const message = `${extracted.message ?? ""} ${extracted.responseBody ?? ""}`
  if (status === 429) return 2
  if (status === 502 || status === 503 || status === 504 || status === 524) return 2
  if (status === 500) {
    if (/system cpu overloaded/i.test(message)) return 2
    if (/overloaded|temporarily unavailable|temporarily at capacity/i.test(message)) return 1
    return 0
  }
  if (status === 408) return 1
  if (/socket hang up|connection reset|ECONNRESET|reset before headers/i.test(message)) return 2
  // SDK 明确标记可重试、且未被上面的确定性规则排除的本地/响应异常，沿用通用预算。
  const data =
    error && typeof error === "object" && "data" in error
      ? (error as { data?: { isRetryable?: unknown; metadata?: Record<string, unknown> } }).data
      : undefined
  if (data?.isRetryable === true && !data.metadata?.failureCategory) return 2
  return 0
}

/** 服务端继续生成许可：必须存在可复用成果、没有执行未知/运行中的工具。 */
export function canContinueAssistant(error: unknown, parts: readonly unknown[]) {
  if (hasUnconfirmedTool(parts)) return false
  if (isDeterministicAssistantError(error)) return false
  if (isLocalInterruptionMessage(error)) return true
  const business = ErrorBusiness.classifyBusinessError(error)
  if (business && business.source !== "fallback") {
    if (business.reason === "model_maintenance") return false
    return ErrorBusiness.isTemporaryBusinessReason(business.reason) && hasReusableContent(parts)
  }
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : ""
  if (name === "MessageAbortedError" || name === "LocalInterruptionError") return true
  if (isLegacyLocalInterruption(error)) return true
  if (name === "APIError" || name === "StreamIncompleteError" || name === "UnknownError")
    return hasReusableContent(parts)
  return false
}

/** 自动续写只接受连接中断/超时/异常断流，不把业务错误包装成续写。 */
export function isContinuationFailure(error: unknown) {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : ""
  if (name === "StreamIncompleteError") return true
  const kind = ModelStatusClassify.classify(ModelStatusClassify.extract(error)).kind
  return kind === "timeout" || kind === "network" || kind === "stream_incomplete"
}

export type ContinuationStatus = "complete" | "pending" | "unknown"

const RECOVERY_STATUS_LINE = /^<!--\s*octo-recovery-status:\s*(complete|pending|unknown)\s*-->$/
const RECOVERY_STATUS_LIKE_LINE = /^<!--\s*octo-recovery-status:.*-->$/
const RECOVERY_MARKER_START = "<!-- octo-recovery-status:"
const RECOVERY_MARKER_PREFIX = "<!-- octo-recovery-status"

/** 解析并移除续写响应末尾的内部状态标记；缺失或非法按 unknown。 */
export function parseContinuationStatus(value: string) {
  const lines = value.replace(/\r\n/g, "\n").split("\n")
  const markerIndexes: number[] = []
  let status: ContinuationStatus = "unknown"
  let exact = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? ""
    if (!RECOVERY_STATUS_LIKE_LINE.test(line)) continue
    markerIndexes.push(i)
    const match = line.match(RECOVERY_STATUS_LINE)
    if (match) {
      status = match[1] as ContinuationStatus
      exact = true
      continue
    }
    status = "unknown"
    exact = false
  }
  const last = markerIndexes.at(-1)
  const trailing = last !== undefined && lines.slice(last + 1).some((line) => line.trim().length > 0)
  const validMarker = markerIndexes.length === 1 && exact && !trailing
  return {
    text: lines
      .filter((_, index) => !markerIndexes.includes(index))
      .join("\n")
      .replace(/\s+$/, ""),
    status: validMarker ? status : "unknown",
    marker: markerIndexes.length > 0,
    validMarker,
  }
}

/** 返回缓冲区里第一个已确认是内部状态标记的起始位置。 */
export function recoveryMarkerStart(text: string) {
  let index = text.indexOf("<!--")
  while (index >= 0) {
    const tail = text.slice(index)
    if (tail.startsWith(RECOVERY_MARKER_PREFIX) || /^<!--\s*octo-recovery-status/.test(tail)) return index
    index = text.indexOf("<!--", index + 4)
  }
  return -1
}

/** 返回缓冲区末尾可能正在形成的内部标记前缀起始位置，供流式阶段暂存。 */
export function partialRecoveryMarkerStart(text: string) {
  const index = text.lastIndexOf("<!--")
  if (index < 0) return -1
  return RECOVERY_MARKER_START.startsWith(text.slice(index)) ? index : -1
}

/** 流中断时丢弃末尾尚未闭合的状态标记，避免把内部标记写进正文。 */
export function stripPartialRecoveryMarkerSuffix(text: string) {
  const full = recoveryMarkerStart(text)
  if (full >= 0) {
    const tail = text.slice(full)
    return tail.includes("-->") ? text : text.slice(0, full)
  }
  const partial = partialRecoveryMarkerStart(text)
  return partial >= 0 ? text.slice(0, partial) : text
}

function commonPrefixLength(left: string, right: string) {
  const max = Math.min(left.length, right.length)
  let i = 0
  while (i < max && left[i] === right[i]) i += 1
  return i
}

function wordCount(value: string) {
  return value.trim().split(/\s+/).filter(Boolean).length
}

function hasEnoughOverlap(overlap: string, original: string) {
  if (!overlap) return false
  const cjk = /[\u4e00-\u9fff]/.test(overlap) || /[\u4e00-\u9fff]/.test(original)
  const code = /```|`/.test(overlap) || /```|`/.test(original)
  if (cjk || code) return overlap.length >= 12
  return wordCount(overlap) >= 8
}

/** 最长前缀-后缀重叠；O(n+m)，避免长文本退化为平方复杂度。 */
function longestOverlap(original: string, next: string) {
  if (!original || !next) return 0
  const pattern = next
  const pi = new Array<number>(pattern.length).fill(0)
  for (let i = 1, j = 0; i < pattern.length; i++) {
    while (j > 0 && pattern[i] !== pattern[j]) j = pi[j - 1]!
    if (pattern[i] === pattern[j]) j += 1
    pi[i] = j
  }
  let j = 0
  for (let i = 0; i < original.length; i++) {
    while (j > 0 && original[i] !== pattern[j]) j = pi[j - 1]!
    if (original[i] === pattern[j]) j += 1
    if (j === pattern.length) {
      if (i === original.length - 1) return j
      j = pi[j - 1]!
    }
  }
  return j
}

function looksLikeRewrite(original: string, next: string) {
  if (!original || !next) return false
  if (next.startsWith(original)) return true
  const prefix = commonPrefixLength(original, next)
  if (prefix > 0 && hasEnoughOverlap(original.slice(0, prefix), original)) return true
  return next.length >= original.length && next.includes(original)
}

/** 合并续写文本：去重叠、拒绝整篇重写/重复/空内容，返回需要追加的增量。 */
export function mergeContinuationText(original: string, next: string) {
  if (!next.trim()) return { ok: false as const, reason: "empty" as const }
  if (next.trim() === original.trim()) return { ok: false as const, reason: "repeat" as const }
  if (original.startsWith(next)) return { ok: false as const, reason: "repeat" as const }
  if (looksLikeRewrite(original, next)) return { ok: false as const, reason: "rewrite" as const }
  const overlap = longestOverlap(original, next)
  const overlapText = next.slice(0, overlap)
  const added = overlap > 0 && hasEnoughOverlap(overlapText, original) ? next.slice(overlap) : next
  if (!added.trim()) return { ok: false as const, reason: "repeat" as const }
  return { ok: true as const, text: original + added, added }
}

/** 未闭合代码块不适合自动续写。 */
export function hasOpenCodeFence(text: string) {
  let open = false
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) open = !open
  }
  return open
}

/** provider 私有 reasoning 签名/加密状态不能安全回放。 */
export function hasProviderPrivateReasoning(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "reasoning") return false
    const metadata = part.metadata
    if (!metadata || typeof metadata !== "object") return false
    return Object.keys(metadata).some((key) => key !== "leadingTextPartID")
  })
}

/** 同一原始用户消息是否已经派发过自动续写。 */
export function hasAutoContinueMarker(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "text") return false
    const recovery = part.metadata?.recovery
    return !!recovery && typeof recovery === "object" && (recovery as Record<string, unknown>).autoContinue === true
  })
}

/** 读取本次恢复写入 text part 的最终状态；父任务据此决定 partial。 */
export function recoveryStatusFromParts(parts: readonly unknown[]): ContinuationStatus | undefined {
  let status: ContinuationStatus | undefined
  for (const value of parts) {
    const part = value as PartLike
    if (part?.type !== "text") continue
    const recovery = part.metadata?.recovery
    if (!recovery || typeof recovery !== "object") continue
    const valueStatus = (recovery as Record<string, unknown>).status
    if (valueStatus === "complete" || valueStatus === "pending" || valueStatus === "unknown") status = valueStatus
  }
  return status
}

/** 工具结果被压缩移除时，自动续写无法依赖完整事实。 */
export function hasCompactedTool(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    const state = toolState(part)
    return state?.status === "completed" && state.time?.compacted !== undefined
  })
}
