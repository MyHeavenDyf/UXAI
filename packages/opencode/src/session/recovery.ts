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
  tool?: unknown
  callID?: unknown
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
    if (state?.status === "error") return true
    if (state?.status !== "completed") return false
    const taskStatus = taskRecoveryStatus(part)
    return taskStatus !== "pending" && taskStatus !== "unknown"
  })
}

/** 已完成工具（含子任务 partial 报告）是否可作为自动续写的安全上下文。 */
export function hasReusableToolResult(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    if (hasUnsafeToolForContinuation([part])) return false
    const state = toolState(part)
    return state?.status === "completed" || state?.status === "error"
  })
}

/** 子 Agent 业务状态：工具调用 completed 不等于子任务目标已完成。 */
export function taskRecoveryStatus(part: unknown): ContinuationStatus | undefined {
  const value = part as PartLike
  if (value?.type !== "tool" || value.tool !== "task") return undefined
  const state = toolState(value)
  if (!state) return undefined
  if (state.status === "error") return "unknown"
  if (state.status !== "completed") return undefined
  const taskStatus = state.metadata?.taskStatus
  if (taskStatus === "failed") return "unknown"
  if (taskStatus === "complete" || taskStatus === "pending" || taskStatus === "unknown") return taskStatus
  // 旧版本明确失败结果没有结构化 metadata，只用严格限定的旧 TaskTool 输出头识别；
  // 它比可能已经过期的 recoveryStatus 更能说明任务执行失败。
  if (
    typeof state.output === "string" &&
    /^task_id: \S+\n\n<task_result status="error">/.test(state.output.trimStart())
  ) {
    return "unknown"
  }
  const status = state.metadata?.recoveryStatus
  if (status === "complete" || status === "pending" || status === "unknown") return status
  return "complete"
}

/**
 * 同一逻辑子任务（优先按 childSessionID/task_id 关联）以最新一次工具结果为准；
 * 旧 partial/error 不能覆盖之后已经成功的报告。不同子任务仍各自保留状态。
 */
export function latestTaskStatus(parts: readonly unknown[]): ContinuationStatus | undefined {
  const latest = new Map<string, ContinuationStatus>()
  let anonymous = 0
  for (const value of parts) {
    const part = value as PartLike
    if (part?.type !== "tool" || part.tool !== "task") continue
    const state = toolState(part)
    if (!state) continue
    if (state.status !== "completed" && state.status !== "error") continue
    const status = taskRecoveryStatus(part)
    if (!status) continue
    const sessionId = state.metadata?.sessionId
    const identity =
      typeof sessionId === "string" && sessionId.length > 0
        ? `session:${sessionId}`
        : typeof part.callID === "string" && part.callID.length > 0
          ? `call:${part.callID}`
          : `anonymous:${anonymous++}`
    latest.set(identity, status)
  }
  const statuses = [...latest.values()]
  if (statuses.includes("unknown")) return "unknown"
  if (statuses.includes("pending")) return "pending"
  if (statuses.includes("complete")) return "complete"
  return undefined
}

/** 是否存在仍需后续处理的子任务结果（partial/unknown）。 */
export function hasUnfinishedTaskResult(parts: readonly unknown[]) {
  const status = latestTaskStatus(parts)
  return status === "pending" || status === "unknown"
}

/**
 * 综合正文恢复标记、子任务业务状态与未确认工具，得到对外可报告的状态。
 * 模型自己输出的 complete 标记不能覆盖未完成的子任务或未知副作用。
 */
export function effectiveRecoveryStatusFromParts(parts: readonly unknown[]): ContinuationStatus | undefined {
  const textStatus = recoveryStatusFromParts(parts)
  if (hasUnconfirmedTool(parts)) return "unknown"
  const taskStatus = latestTaskStatus(parts)
  if (taskStatus === "unknown") return "unknown"
  if (taskStatus === "pending") return textStatus === "unknown" ? "unknown" : "pending"
  return textStatus
}

/**
 * 子 Agent 最终结果状态：正文恢复标记只看最终 assistant 消息，工具与子任务风险
 * 则检查整个逻辑任务链（有界）。明确失败不能被模型 complete 标记覆盖。
 */
export function effectiveTaskRecoveryStatus(input: {
  finalParts: readonly unknown[]
  taskParts?: readonly unknown[]
  failed?: boolean
}): ContinuationStatus | undefined {
  const taskParts = input.taskParts ?? input.finalParts
  const textStatus = recoveryStatusFromParts(input.finalParts)
  if (hasUnconfirmedTool(taskParts)) return "unknown"
  const taskStatus = latestTaskStatus(taskParts)
  if (taskStatus === "unknown") return "unknown"
  if (taskStatus === "pending") return textStatus === "unknown" ? "unknown" : "pending"
  if (input.failed && textStatus !== "pending" && textStatus !== "unknown") return "unknown"
  return textStatus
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
const RECOVERY_STATUS_START = /<!--\s*octo-recovery-status/
const RECOVERY_MARKER_NAME = "octo-recovery-status"
const RECOVERY_MARKER_OPEN = "<!--"
const RECOVERY_MARKER_MAX = 256

function markerWhitespace(ch: string | undefined) {
  return ch === " " || ch === "\t"
}

/** 解析并移除续写响应中的内部状态标记；缺失或非法按 unknown。 */
export function parseContinuationStatus(value: string) {
  const lines = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")
  const output: string[] = []
  let status: ContinuationStatus = "unknown"
  let exact = false
  let markerCount = 0
  let markerSeen = false
  let trailing = false
  for (const rawLine of lines) {
    let line = rawLine
    let removed = false
    for (;;) {
      const match = RECOVERY_STATUS_START.exec(line)
      if (!match) break
      markerSeen = true
      markerCount += 1
      removed = true
      const start = match.index
      const end = line.indexOf("-->", start + match[0].length)
      if (end < 0) {
        // 未闭合的标记行：丢弃标记前缀及该行剩余内容，避免进入正文。
        line = line.slice(0, start)
        status = "unknown"
        exact = false
        trailing = false
        break
      }
      const raw = line.slice(start, end + 3)
      const parsed = raw.match(RECOVERY_STATUS_LINE)
      if (parsed) {
        status = parsed[1] as ContinuationStatus
        exact = true
      } else {
        status = "unknown"
        exact = false
      }
      const after = line.slice(end + 3)
      line = line.slice(0, start) + after
      trailing = after.trim().length > 0
    }
    if (removed) {
      // 与既有逐行移除语义保持一致：整行只有标记时连行一起移除。
      if (line.trim().length > 0) output.push(line)
      continue
    }
    if (markerSeen && line.trim().length > 0) trailing = true
    output.push(line)
  }
  const validMarker = markerCount === 1 && exact && !trailing
  return {
    text: output.join("\n").replace(/\s+$/, ""),
    status: validMarker ? status : "unknown",
    marker: markerSeen,
    validMarker,
  }
}

function markerStartAt(text: string, index: number) {
  if (!text.startsWith(RECOVERY_MARKER_OPEN, index)) return -1
  let cursor = index + RECOVERY_MARKER_OPEN.length
  while (cursor < text.length && markerWhitespace(text[cursor])) cursor += 1
  return text.startsWith(RECOVERY_MARKER_NAME, cursor) ? cursor + RECOVERY_MARKER_NAME.length : -1
}

function isMarkerStartPrefix(value: string) {
  if (!value) return false
  if (value.length < RECOVERY_MARKER_OPEN.length) return RECOVERY_MARKER_OPEN.startsWith(value)
  if (!value.startsWith(RECOVERY_MARKER_OPEN)) return false
  let cursor = RECOVERY_MARKER_OPEN.length
  while (cursor < value.length && markerWhitespace(value[cursor])) cursor += 1
  if (cursor === value.length) return true
  const rest = value.slice(cursor)
  return rest.length < RECOVERY_MARKER_NAME.length && RECOVERY_MARKER_NAME.startsWith(rest)
}

/** 返回缓冲区里第一个已确认是内部状态标记的起始位置。 */
export function recoveryMarkerStart(text: string) {
  let index = text.indexOf(RECOVERY_MARKER_OPEN)
  while (index >= 0) {
    if (markerStartAt(text, index) >= 0) return index
    index = text.indexOf(RECOVERY_MARKER_OPEN, index + RECOVERY_MARKER_OPEN.length)
  }
  return -1
}

/** 返回缓冲区末尾可能正在形成的内部标记前缀起始位置，供流式阶段暂存。 */
export function partialRecoveryMarkerStart(text: string) {
  const max = Math.min(text.length, RECOVERY_MARKER_MAX)
  for (let length = max; length > 0; length--) {
    if (isMarkerStartPrefix(text.slice(text.length - length))) return text.length - length
  }
  return -1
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

export type RecoveryMarkerEnd = {
  status: ContinuationStatus
  validMarker: boolean
  markerSeen: boolean
  markerCount: number
}

/**
 * 流式内部状态标记过滤器：按任意 SSE 分片识别 `<!-- octo-recovery-status: ... -->`。
 *
 * - 只保留可能是标记前缀的尾部，已确认属于正文的内容立即释放。
 * - 标记未闭合或无法确认时丢弃残片，正文照常保留。
 * - 普通 HTML 注释不匹配，随正文原样输出。
 */
export function createRecoveryMarkerFilter() {
  let pending = ""
  let markers: string[] = []
  let afterMarkerText = false
  let droppedMarker = false
  let markerSeen = false

  const visible = (text: string) => {
    if (!text) return ""
    if (markers.length > 0 && text.trim().length > 0) afterMarkerText = true
    return text
  }

  const push = (delta: string) => {
    pending += delta
    let result = ""
    for (;;) {
      if (!pending) break
      const start = recoveryMarkerStart(pending)
      if (start >= 0) {
        if (start > 0) {
          result += visible(pending.slice(0, start))
          pending = pending.slice(start)
        }
        markerSeen = true
        const newline = pending.indexOf("\n")
        const end = pending.indexOf("-->")
        if (end >= 0 && (newline < 0 || end < newline)) {
          markers.push(pending.slice(0, end + 3))
          pending = pending.slice(end + 3)
          afterMarkerText = false
          continue
        }
        if (newline >= 0) {
          // 内部标记应位于单行注释中；换行前仍未闭合按非法标记丢弃该行。
          pending = pending.slice(newline + 1)
          droppedMarker = true
          afterMarkerText = false
          continue
        }
        if (pending.length > RECOVERY_MARKER_MAX) {
          pending = pending.slice(RECOVERY_MARKER_MAX)
          droppedMarker = true
          afterMarkerText = false
          continue
        }
        break
      }
      const partial = partialRecoveryMarkerStart(pending)
      if (partial >= 0) {
        if (partial > 0) {
          result += visible(pending.slice(0, partial))
          pending = pending.slice(partial)
        }
        break
      }
      result += visible(pending)
      pending = ""
      break
    }
    return result
  }

  const end = (): RecoveryMarkerEnd => {
    if (pending) {
      if (recoveryMarkerStart(pending) >= 0 || (pending.startsWith(RECOVERY_MARKER_OPEN) && isMarkerStartPrefix(pending))) {
        markerSeen = true
        droppedMarker = true
      }
      pending = ""
    }
    const markerCount = markers.length
    let status: ContinuationStatus = "unknown"
    let validMarker = false
    if (markerCount === 1 && !droppedMarker && !afterMarkerText) {
      const match = markers[0]!.match(RECOVERY_STATUS_LINE)
      if (match) {
        status = match[1] as ContinuationStatus
        validMarker = true
      }
    }
    return { status, validMarker, markerSeen, markerCount }
  }

  const reset = () => {
    pending = ""
    markers = []
    afterMarkerText = false
    droppedMarker = false
    markerSeen = false
  }

  return { push, end, reset }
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
  if (prefix > 0) {
    const matched = original.slice(0, prefix)
    if (continuationPrefixSuspicious(matched)) return true
    // 短原文上共享大部分内容才按重写处理；长原文开头的相同标题/常用词不算重写。
    if (prefix * 2 >= original.length && hasEnoughOverlap(matched, original)) return true
  }
  return next.length >= original.length && next.includes(original)
}

/** 合并续写文本：去重叠、拒绝整篇重写/重复/空内容，返回需要追加的增量。 */
export function mergeContinuationText(original: string, next: string) {
  if (!next.trim()) return { ok: false as const, reason: "empty" as const }
  if (next.trim() === original.trim()) return { ok: false as const, reason: "repeat" as const }
  if (original.startsWith(next)) return { ok: false as const, reason: "repeat" as const }
  if (next.startsWith(original)) return { ok: false as const, reason: "rewrite" as const }
  const overlap = longestOverlap(original, next)
  if (overlap > 0) {
    const added = next.slice(overlap)
    if (!added.trim()) return { ok: false as const, reason: "repeat" as const }
    return { ok: true as const, text: original + added, added }
  }
  if (looksLikeRewrite(original, next)) return { ok: false as const, reason: "rewrite" as const }
  return { ok: true as const, text: original + next, added: next }
}

const CONTINUATION_PREFIX_SUSPICION_CHARS = 256
const CONTINUATION_PREFIX_SUSPICION_WORDS = 48

type ContinuationOverlapState = {
  next: Map<string, number>
  link: number
  len: number
  maxEnd: number
  secondMaxEnd: number
}

function addEndPosition(state: ContinuationOverlapState, position: number) {
  if (position < 0) return
  if (position > state.maxEnd) {
    if (state.maxEnd >= 0) state.secondMaxEnd = state.maxEnd
    state.maxEnd = position
    return
  }
  if (position !== state.maxEnd && position > state.secondMaxEnd) state.secondMaxEnd = position
}

function buildContinuationAutomaton(text: string) {
  const states: ContinuationOverlapState[] = [
    { next: new Map(), link: -1, len: 0, maxEnd: -1, secondMaxEnd: -1 },
  ]
  let last = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const current = states.length
    states.push({
      next: new Map(),
      link: 0,
      len: states[last].len + 1,
      maxEnd: -1,
      secondMaxEnd: -1,
    })
    addEndPosition(states[current], i)
    let cursor = last
    while (cursor >= 0 && !states[cursor].next.has(ch)) {
      states[cursor].next.set(ch, current)
      cursor = states[cursor].link
    }
    if (cursor < 0) {
      states[current].link = 0
    } else {
      const existing = states[cursor].next.get(ch)!
      if (states[cursor].len + 1 === states[existing].len) {
        states[current].link = existing
      } else {
        const clone = states.length
        states.push({
          next: new Map(states[existing].next),
          link: states[existing].link,
          len: states[cursor].len + 1,
          maxEnd: -1,
          secondMaxEnd: -1,
        })
        while (cursor >= 0 && states[cursor].next.get(ch) === existing) {
          states[cursor].next.set(ch, clone)
          cursor = states[cursor].link
        }
        states[existing].link = clone
        states[current].link = clone
      }
    }
    last = current
  }
  const order = states.map((_, index) => index).sort((left, right) => states[right].len - states[left].len)
  for (const index of order) {
    const state = states[index]
    if (state.link < 0) continue
    addEndPosition(states[state.link], state.maxEnd)
    addEndPosition(states[state.link], state.secondMaxEnd)
  }
  return states
}

export type ContinuationOverlapResult =
  | { status: "wait"; added: "" }
  | { status: "append"; added: string }
  | { status: "reject"; reason: string }

function continuationPrefixSuspicious(value: string) {
  if (!value) return false
  const cjk = /[\u4e00-\u9fff]/.test(value)
  if (cjk) return value.length >= CONTINUATION_PREFIX_SUSPICION_CHARS
  return wordCount(value) >= CONTINUATION_PREFIX_SUSPICION_WORDS || value.length >= CONTINUATION_PREFIX_SUSPICION_CHARS * 2
}

/**
 * 续写开头的增量重叠识别器。
 *
 * - WAIT：当前缓冲仍是原始正文某个后缀/开头的前缀，等待更多正文。
 * - APPEND：已确认新增正文，后续字符直接透传。
 * - REJECT：确认整篇重写或无法安全合并。
 *
 * 后缀自动机覆盖完整原文（不再只看 8192 尾部窗口），按字符增量匹配；另外对
 * 「从文章开头重写」做轻量前缀守护：先暂存与原文开头连续匹配的内容，确认重复
 * 整篇时跳过原文只追加新增部分，无法安全判断时进入 REJECT 保留原文。
 */
export function createContinuationOverlapMatcher(original: string) {
  const states = original ? buildContinuationAutomaton(original) : []
  let mode: "wait" | "append" | "reject" = original ? "wait" : "append"
  let state = 0
  let buffer = ""
  let rejectReason = "rewrite"
  let prefixActive = original.length > 0
  let prefixBuffer = ""

  const pushSam = (text: string): ContinuationOverlapResult => {
    if (mode === "append") return { status: "append", added: text }
    if (mode === "reject") return { status: "reject", reason: rejectReason }
    let added = ""
    for (let index = 0; index < text.length; index++) {
      const ch = text[index]
      buffer += ch
      const nextState = states[state]?.next.get(ch)
      if (nextState === undefined) {
        const overlap = longestOverlap(original, buffer)
        if (overlap === 0 && looksLikeRewrite(original, buffer)) {
          mode = "reject"
          rejectReason = "rewrite"
          buffer = ""
          return { status: "reject", reason: rejectReason }
        }
        const rest = buffer.slice(overlap)
        buffer = ""
        mode = "append"
        if (rest) added += rest
        if (index + 1 < text.length) added += text.slice(index + 1)
        return { status: "append", added }
      }
      state = nextState
      const node = states[state]
      if (node.maxEnd === original.length - 1 && node.secondMaxEnd < 0) {
        buffer = ""
        mode = "append"
        if (index + 1 < text.length) added += text.slice(index + 1)
        return { status: "append", added }
      }
    }
    return { status: "wait", added: "" }
  }

  const push = (text: string): ContinuationOverlapResult => {
    if (!text) {
      if (mode === "reject") return { status: "reject", reason: rejectReason }
      if (mode === "append") return { status: "append", added: "" }
      return { status: "wait", added: "" }
    }
    if (mode === "append") return { status: "append", added: text }
    if (mode === "reject") return { status: "reject", reason: rejectReason }
    if (!prefixActive) return pushSam(text)

    let index = 0
    while (index < text.length) {
      const ch = text[index]
      if (prefixBuffer.length < original.length && ch === original[prefixBuffer.length]) {
        prefixBuffer += ch
        index += 1
        if (prefixBuffer.length === original.length) {
          // 续写从开头完整重复了原文：跳过原文，只透传后续新增内容。
          prefixBuffer = ""
          prefixActive = false
          mode = "append"
          return { status: "append", added: text.slice(index) }
        }
        continue
      }
      const matched = prefixBuffer
      const rest = text.slice(index)
      prefixBuffer = ""
      prefixActive = false
      // 匹配到的开头同时也是原文后缀时，属于正常尾部重叠，交给后缀自动机精确去重。
      if (matched.length > 0 && original.endsWith(matched)) return pushSam(matched + rest)
      if (continuationPrefixSuspicious(matched)) {
        mode = "reject"
        rejectReason = "rewrite"
        return { status: "reject", reason: rejectReason }
      }
      // 短标题/常用词/标点的偶然相同不应误删正常新增正文。
      return pushSam(matched + rest)
    }
    return { status: "wait", added: "" }
  }

  const end = (): ContinuationOverlapResult => {
    if (mode === "reject") return { status: "reject", reason: rejectReason }
    if (mode === "append") return { status: "append", added: "" }
    // 仍处于 WAIT：只收到可能继续的重复前缀，保守丢弃并保留原始正文。
    prefixBuffer = ""
    buffer = ""
    return { status: "wait", added: "" }
  }

  return { push, end }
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
