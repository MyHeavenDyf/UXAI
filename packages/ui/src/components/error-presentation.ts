import {
  classifyBusinessSignal,
  extractErrorSignal,
  isDeterministicBusinessReason,
  isNetworkErrorCode,
  isTimeoutErrorCode,
  preferredBusinessText,
  type BusinessReason,
  type ErrorSignal,
} from "@opencode-ai/core/error-business"

export type ErrorPresentation = "hidden" | "recovering" | "partial" | "fatal"
export type ErrorAction = "none" | "retry" | "continue" | "switch-model" | "login" | "check-settings" | "check-result"
export type ErrorReason =
  | "aborted"
  | "recovering"
  | "tool_unknown"
  | BusinessReason
  | "local_interruption"
  | "stream_incomplete"
  | "empty_response"
  | "connection_reset"
  | "recovery_pending"
  | "recovery_unknown"
  | "protocol"
  | "unknown_response"
  | "unknown"

export type ErrorResolution = {
  level: ErrorPresentation
  reason: ErrorReason
  message: string
  action: ErrorAction
  retryAt?: number
}

const LOCAL_INTERRUPTION = /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/
const CONNECTION_PATTERN = /ECONNRESET|socket hang up|connection (?:reset|lost|refused)|network error|fetch failed|连接中断/i
const EMPTY_PATTERN = /empty response body|response body (?:is|was) empty|the response body (?:is|was) empty/i
const STREAM_END_PATTERN = /response stream ended without a finish reason/i
const FAILED_PROCESS_PATTERN = /failed to process successful response/i
const CHINESE_PATTERN = /[\u4e00-\u9fff]/

type PartLike = {
  type?: unknown
  text?: unknown
  metadata?: Record<string, unknown>
  state?: {
    status?: unknown
    raw?: unknown
    input?: unknown
    metadata?: Record<string, unknown>
  }
}

type ErrorLike = {
  name?: unknown
  code?: unknown
  type?: unknown
  message?: unknown
  detail?: unknown
  responseBody?: unknown
  responseHeaders?: Record<string, string>
  metadata?: Record<string, unknown>
  cause?: unknown
  data?: {
    code?: unknown
    type?: unknown
    message?: unknown
    detail?: unknown
    error?: unknown
    statusCode?: unknown
    responseBody?: unknown
    responseHeaders?: Record<string, string>
    metadata?: Record<string, unknown>
    cause?: unknown
  }
}

function toolState(part: PartLike) {
  return part.state && typeof part.state === "object" ? part.state : undefined
}

function isInterruptedPlaceholder(part: unknown) {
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

function recoveryStatus(parts: readonly unknown[]) {
  let status: "complete" | "pending" | "unknown" | undefined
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

export function hasTextContent(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    return part?.type === "text" && typeof part.text === "string" && part.text.trim().length > 0
  })
}

export function hasCompletedTool(parts: readonly unknown[]) {
  return parts.some((value) => {
    const part = value as PartLike
    if (part?.type !== "tool") return false
    return toolState(part)?.status === "completed"
  })
}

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

function genericPartialMessage(parts: readonly unknown[]) {
  if (hasTextContent(parts)) return "回复可能未完成，已保留生成内容。"
  if (hasCompletedTool(parts)) return "回复可能未完成，已保留完成的任务步骤。"
  if (hasReusableContent(parts)) return "本次请求未完成，可继续生成。"
  return "模型响应中断，请重试。"
}

function canonicalBusinessMessage(reason: BusinessReason, hasContent: boolean) {
  switch (reason) {
    case "minute_limit":
      return hasContent ? "已超出每分钟请求限制，请稍后继续。" : "已超出每分钟请求限制，请稍后重试。"
    case "hourly_limit":
      return hasContent ? "已达到每小时请求上限，请稍后继续。" : "已达到每小时请求上限，请稍后重试。"
    case "daily_limit":
      return "已达到今日使用上限，请切换模型或稍后再试。"
    case "monthly_limit":
      return "已达到每月调用上限，请稍后重试或切换模型。"
    case "concurrency_limit":
      return "当前并发请求已达上限，请稍后重试。"
    case "rate_limit":
      return hasContent
        ? "当前请求受到频率限制，请稍后继续。"
        : "当前请求受到频率限制，请稍后重试。"
    case "quota":
      return "当前模型额度不足，请切换模型或检查账户。"
    case "permission":
      return "当前账号暂无该模型的使用权限，请切换模型。"
    case "model_unavailable":
      return "当前模型未开通，请切换模型或检查权限。"
    case "model_maintenance":
      return "当前模型正在维护，请稍后重试或切换模型。"
    case "model_retired":
      return "当前模型已下架，请切换模型。"
    case "account_frozen":
      return "当前账号已被冻结，请检查账户状态。"
    case "auth_key":
      return "模型密钥无效，请检查配置。"
    case "auth_failed":
      return "模型服务认证失败，请检查模型配置或联系管理员。"
    case "auth_login":
      return "登录已失效，请重新登录。"
    case "access_denied":
      return "访问被拒绝，请检查权限或联系管理员。"
    case "timeout":
      return "请求超时，请稍后重试。"
    case "content":
      return "内容被模型安全策略拒绝，请调整请求内容。"
    case "context":
      return "上下文已超出当前模型限制，请压缩上下文或切换模型。"
    case "attachment":
      return "附件大小超过限制，请调整后重试。"
    case "capability":
      return "当前模型不支持当前输入，请调整输入或切换模型。"
    case "invalid_request":
      return "请求内容无法被模型接受，请调整请求内容。"
    case "busy":
      return "当前模型服务繁忙，请稍后重试。"
    case "business":
      return "请求未能完成，请稍后重试。"
  }
  return "请求未能完成，请稍后重试。"
}

const GENERIC_UPSTREAM_TEXT =
  /^(?:APIError|UnknownError|Unknown error|Error|API error|Failed to process successful response)$/i
const CODE_LIKE_TEXT = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i

function displayableUpstreamText(text: string) {
  const value = text.trim()
  if (!value) return ""
  if (GENERIC_UPSTREAM_TEXT.test(value) || CODE_LIKE_TEXT.test(value)) return ""
  return value
}

function businessMessage(
  reason: BusinessReason,
  text: string,
  signal: ErrorSignal,
  hasContent: boolean,
  matchedText?: string,
) {
  if (reason === "business") {
    return preferredBusinessText(signal) || (CHINESE_PATTERN.test(text) ? text : "") ||
      canonicalBusinessMessage(reason, hasContent)
  }
  const canonical = canonicalBusinessMessage(reason, hasContent)
  const raw = displayableUpstreamText(matchedText ?? text)
  if (!raw) return canonical
  if (raw.includes(canonical)) return raw
  if (CHINESE_PATTERN.test(raw)) {
    // Text that directly evidenced the reason only needs the action hint.
    // Code/status reasons still need the full concrete reason when the raw
    // wording is too generic (e.g. "调用失败" + insufficient_quota).
    if (matchedText === undefined) {
      if (canonical.includes(raw)) return canonical
      return `${raw.replace(/[。.!！?？]+$/, "")}\n${canonical}`
    }
    const hint = canonical.includes("，") ? canonical.slice(canonical.indexOf("，") + 1) : canonical
    const hintCore = hint.replace(/[。.!！?？]+$/, "")
    if (!hintCore || raw.includes(hintCore)) return raw
    return `${raw.replace(/[。.!！?？]+$/, "")}，${hint}`
  }
  // Keep non-Chinese upstream wording (e.g. "Too Many Requests", "Gateway Timeout")
  // alongside the verified business reason instead of silently dropping it.
  return `${raw}\n${canonical}`
}

function actionFor(reason: ErrorReason, hasContent: boolean): ErrorAction {
  if (reason === "tool_unknown") return "check-result"
  if (reason === "auth_login") return "login"
  if (reason === "auth_failed") return "check-settings"
  if (reason === "auth_key") return "check-settings"
  if (reason === "access_denied") return "none"
  if (
    reason === "quota" ||
    reason === "daily_limit" ||
    reason === "monthly_limit" ||
    reason === "permission" ||
    reason === "model_unavailable" ||
    reason === "model_retired" ||
    reason === "model_maintenance"
  ) {
    return "switch-model"
  }
  if (
    reason === "minute_limit" ||
    reason === "hourly_limit" ||
    reason === "rate_limit" ||
    reason === "concurrency_limit" ||
    reason === "busy" ||
    reason === "timeout"
  ) {
    return hasContent ? "continue" : "retry"
  }
  if (
    reason === "stream_incomplete" ||
    reason === "empty_response" ||
    reason === "connection_reset" ||
    reason === "unknown_response" ||
    reason === "unknown"
  ) {
    return hasContent ? "continue" : "retry"
  }
  if (reason === "local_interruption") return "continue"
  return "none"
}

function isTemporaryReason(reason: BusinessReason) {
  return (
    reason === "minute_limit" ||
    reason === "hourly_limit" ||
    reason === "rate_limit" ||
    reason === "concurrency_limit" ||
    reason === "busy" ||
    reason === "timeout" ||
    reason === "model_maintenance"
  )
}

function resolveBusiness(
  reason: BusinessReason,
  text: string,
  signal: ErrorSignal,
  parts: readonly unknown[],
  matchedText?: string,
): ErrorResolution {
  const hasContent = hasReusableContent(parts)
  const level: ErrorPresentation = isTemporaryReason(reason) ? "partial" : "fatal"
  return {
    level,
    reason,
    message: businessMessage(reason, text, signal, hasContent, matchedText),
    action: actionFor(reason, hasContent),
    retryAt: signal.retryAt,
  }
}

type ResolveBase = { resolution: ErrorResolution; signal?: ErrorSignal }

function resolveErrorPresentationBase(input: {
  error?: ErrorLike | null
  parts?: readonly unknown[]
  active?: boolean
  statusType?: string
  /** 首次收到该错误的时间（毫秒）。用于把 Retry-After 秒数固定为绝对恢复时间。 */
  errorTime?: number
}): ResolveBase {
  const error = input.error
  if (!error) return { resolution: { level: "hidden", reason: "unknown", message: "", action: "none" } }
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "MessageAbortedError") {
    return { resolution: { level: "hidden", reason: "aborted", message: "已停止", action: "none" } }
  }
  if (input.active || input.statusType === "retry") {
    return { resolution: { level: "recovering", reason: "recovering", message: "正在恢复…", action: "none" } }
  }

  const parts = input.parts ?? []
  if (hasUnconfirmedTool(parts)) {
    return {
      resolution: {
        level: "fatal",
        reason: "tool_unknown",
        message: "无法确认操作是否完成，请先检查执行结果。",
        action: "check-result",
      },
    }
  }

  // Extract the provider signal once: classification, recovery state and the
  // safe upstream text all share it instead of re-parsing the response body.
  const signal = extractErrorSignal(error, { receivedAt: input.errorTime ?? 0 })
  const business = classifyBusinessSignal(signal)

  if (name === "ProviderAuthError") {
    if (business && business.source !== "fallback") {
      return {
        resolution: resolveBusiness(business.reason, business.text, signal, parts, business.matchedText),
        signal,
      }
    }
    return {
      resolution: resolveBusiness("auth_failed", signal.texts[0] ?? "", signal, parts),
      signal,
    }
  }
  if (name === "ContextOverflowError") {
    return { resolution: resolveBusiness("context", "", signal, parts), signal }
  }
  if (name === "ContentFilterError") {
    return { resolution: resolveBusiness("content", "", signal, parts), signal }
  }
  if (name === "StructuredOutputError") {
    return { resolution: resolveBusiness("invalid_request", "", signal, parts), signal }
  }

  if (business && business.source !== "fallback") {
    return {
      resolution: resolveBusiness(business.reason, business.text, signal, parts, business.matchedText),
      signal,
    }
  }

  const recovery = recoveryStatus(parts)
  if (recovery === "pending") {
    return {
      resolution: {
        level: "partial",
        reason: "recovery_pending",
        message: "已保留已完成的步骤，仍有操作尚未执行，请确认后继续。",
        action: "continue",
      },
      signal,
    }
  }
  if (recovery === "unknown") {
    return {
      resolution: {
        level: "partial",
        reason: "recovery_unknown",
        message: "已保留生成内容，可继续生成。",
        action: "continue",
      },
      signal,
    }
  }

  if (isLocalInterruption(error)) {
    const text = signal.texts.find((item) => CHINESE_PATTERN.test(item))
    return {
      resolution: {
        level: "partial",
        reason: "local_interruption",
        message: text || "本次请求未完成，可继续生成。",
        action: "continue",
      },
      signal,
    }
  }

  const text = signal.texts.join(" ")
  const hasContent = hasReusableContent(parts)
  const category =
    (typeof error.data?.metadata?.failureCategory === "string"
      ? error.data.metadata.failureCategory
      : undefined) ?? signal.failureCategory
  const status = typeof error.data?.statusCode === "number" ? error.data.statusCode : signal.statusCode
  const protocol = category === "client_stream" || category === "sdk_error" || category === "upstream_business_error"
  const empty = category === "empty_response" || EMPTY_PATTERN.test(text)
  const connection = category === "connection_reset" || signal.codes.some(isNetworkErrorCode) || CONNECTION_PATTERN.test(text)
  const streamIncomplete = name === "StreamIncompleteError" || STREAM_END_PATTERN.test(text)
  const timeout = category === "timeout" || signal.codes.some(isTimeoutErrorCode)
  const unknownResponse = category === "unknown" || FAILED_PROCESS_PATTERN.test(text)

  if (protocol) {
    return {
      resolution: {
        level: "fatal",
        reason: "protocol",
        message: "模型响应处理失败，请重试或切换模型。",
        action: "none",
      },
      signal,
    }
  }
  if (empty) {
    return {
      resolution: {
        level: hasContent ? "partial" : "fatal",
        reason: "empty_response",
        message: hasContent ? genericPartialMessage(parts) : "未收到有效回复，请重试。",
        action: actionFor("empty_response", hasContent),
      },
      signal,
    }
  }
  if (connection) {
    return {
      resolution: {
        level: hasContent ? "partial" : "fatal",
        reason: "connection_reset",
        message: hasContent ? "连接中断，已保留生成内容。" : "连接中断，请重试。",
        action: actionFor("connection_reset", hasContent),
      },
      signal,
    }
  }
  if (streamIncomplete) {
    return {
      resolution: {
        level: "partial",
        reason: "stream_incomplete",
        message: genericPartialMessage(parts),
        action: actionFor("stream_incomplete", hasContent),
      },
      signal,
    }
  }
  if (timeout) {
    return {
      resolution: {
        level: hasContent ? "partial" : "fatal",
        reason: "unknown_response",
        message: hasContent ? genericPartialMessage(parts) : "模型响应超时，请重试。",
        action: actionFor("unknown_response", hasContent),
      },
      signal,
    }
  }
  // A safe upstream business message is more specific than an unrecognized SDK
  // wrapper (failureCategory=unknown / Failed to process successful response) or
  // a generic 500 fallback. Known technical recovery above still wins.
  if (business) {
    return {
      resolution: resolveBusiness(business.reason, business.text, signal, parts, business.matchedText),
      signal,
    }
  }
  if (unknownResponse) {
    return {
      resolution: {
        level: hasContent ? "partial" : "fatal",
        reason: "unknown_response",
        message: hasContent ? genericPartialMessage(parts) : "模型响应异常，请重试或切换模型。",
        action: actionFor("unknown_response", hasContent),
      },
      signal,
    }
  }
  if (status === 500) {
    return {
      resolution: {
        level: hasContent ? "partial" : "fatal",
        reason: "busy",
        message: "当前模型服务繁忙，请稍后重试。",
        action: actionFor("busy", hasContent),
      },
      signal,
    }
  }
  if (name === "APIError" || name === "UnknownError") {
    if (hasContent) {
      return {
        resolution: {
          level: "partial",
          reason: "unknown",
          message: genericPartialMessage(parts),
          action: "continue",
        },
        signal,
      }
    }
    return {
      resolution: {
        level: "fatal",
        reason: "unknown",
        message: "生成失败，请重试或切换模型。",
        action: "retry",
      },
      signal,
    }
  }

  return {
    resolution: {
      level: "fatal",
      reason: "unknown",
      message: "生成失败，请重试或切换模型。",
      action: "none",
    },
    signal,
  }
}

export function isDeterministicError(error: ErrorLike | null | undefined) {
  if (!error) return false
  const signal = extractErrorSignal(error, { receivedAt: 0 })
  const business = classifyBusinessSignal(signal)
  if (business && business.source !== "fallback") return isDeterministicBusinessReason(business.reason)
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "ProviderAuthError" || name === "ContentFilterError" || name === "ContextOverflowError") return true
  if (name === "StructuredOutputError") return true
  const category =
    (typeof error.data?.metadata?.failureCategory === "string"
      ? error.data.metadata.failureCategory
      : undefined) ?? signal.failureCategory
  if (category === "client_stream" || category === "sdk_error" || category === "upstream_business_error") return true
  if (category === "connection_reset" || category === "empty_response" || category === "timeout") return false
  if (signal.codes.some(isNetworkErrorCode) || signal.codes.some(isTimeoutErrorCode)) return false
  if (business) return isDeterministicBusinessReason(business.reason)
  return false
}

const BASE_ONLY_REASONS = new Set<ErrorReason>([
  "aborted",
  "recovering",
  "tool_unknown",
  "protocol",
  "empty_response",
  "connection_reset",
  "stream_incomplete",
  "unknown_response",
])

function mergeMessages(raw: string, message: string) {
  if (!message) return raw
  if (message.includes(raw)) return message
  if (raw.includes(message)) return raw
  return `${raw}\n${message}`
}

export function resolveErrorPresentation(input: {
  error?: ErrorLike | null
  parts?: readonly unknown[]
  active?: boolean
  statusType?: string
  /** 首次收到该错误的时间（毫秒）。用于把 Retry-After 秒数固定为绝对恢复时间。 */
  errorTime?: number
}): ErrorResolution {
  const { resolution, signal } = resolveErrorPresentationBase(input)
  if (!signal || BASE_ONLY_REASONS.has(resolution.reason)) return resolution
  const raw = signal.texts.map(displayableUpstreamText).find(Boolean)
  if (!raw) return resolution
  if (resolution.reason === "unknown" && resolution.level !== "partial") {
    return { ...resolution, message: raw }
  }
  return { ...resolution, message: mergeMessages(raw, resolution.message) }
}

export function classifyErrorPresentation(input: {
  error?: ErrorLike | null
  parts?: readonly unknown[]
  active?: boolean
  statusType?: string
  canContinue?: boolean
  errorTime?: number
}): ErrorPresentation {
  const result = resolveErrorPresentation(input)
  if (input.canContinue === false && result.level === "partial" && result.action === "continue") return "fatal"
  return result.level
}

/** 面向主界面的用户文案；原始错误仍保留在消息数据、详情和诊断日志中。 */
export function friendlyErrorMessage(error: ErrorLike | null | undefined, hasContent = false, errorTime?: number) {
  return resolveErrorPresentation({
    error,
    parts: hasContent ? [{ type: "text", text: "content" }] : [],
    errorTime,
  }).message
}

/** 正在补写状态：只认 busy + continuing，避免普通 busy 误显示恢复文案。 */
export function isRecoveryContinuing(status: { type?: string; recovery?: string } | undefined) {
  return status?.type === "busy" && status.recovery === "continuing"
}

/** 恢复状态文案：同模型重试、Auto 换模、限流等待分别使用不同提示。 */
export function recoveryStatusMessage(message: string | undefined) {
  const text = message ?? ""
  if (/连接中断，正在恢复生成/.test(text)) return text
  if (/每小时|小时限制|hourly/i.test(text)) return "已达到每小时请求限制，正在等待恢复…"
  if (/每分钟|分钟限制|rpm|tpm|tokens per minute|requests per minute/i.test(text)) {
    return "已达到每分钟请求限制，正在等待恢复…"
  }
  if (/每日|今日|daily/i.test(text)) return "已达到今日使用上限，正在等待恢复…"
  if (/其他可用模型|当前模型繁忙|切换模型/i.test(text)) {
    return "当前模型繁忙，正在尝试其他可用模型…"
  }
  if (/rate limit|too many requests|频率限制/i.test(text)) return "当前请求受到频率限制，正在等待恢复…"
  return "模型响应较慢，正在重试…"
}
