export type ErrorPresentation = "hidden" | "recovering" | "partial" | "fatal"
export type ErrorAction = "none" | "retry" | "continue" | "switch-model" | "login" | "check-settings" | "check-result"
export type ErrorReason =
  | "aborted"
  | "recovering"
  | "tool_unknown"
  | "minute_limit"
  | "daily_limit"
  | "concurrency_limit"
  | "quota"
  | "permission"
  | "auth_key"
  | "auth_login"
  | "content"
  | "context"
  | "busy"
  | "invalid_request"
  | "business"
  | "local_interruption"
  | "stream_incomplete"
  | "empty_response"
  | "connection_reset"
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
const AUTH_KEY_PATTERN =
  /invalid[_\s-]?(?:api[_\s-]?)?key|invalid token|expired (?:api )?token|incorrect api key|api key (?:is )?(?:invalid|not valid|missing|revoked)|authentication failed|invalid authentication|api\s*key\s*无效|密钥无效/i
const LOGIN_PATTERN = /登录.*失效|登录已失效|unauthorized|authentication failed|invalid token|expired (?:api )?token/i
const QUOTA_PATTERN =
  /insufficient[_\s-]?quota|quota (?:exceeded|exhausted)|billing|credit balance|usage limit|freeusagelimit|account_rate_limit|额度不足|余额不足|token\s*额度不足/i
const DAILY_PATTERN = /超出每日限制|每日.*上限|今日.*上限|daily.*limit|per day/i
const CONCURRENCY_PATTERN = /并发.*(?:上限|限制|超限)|concurrency limit|too many concurrent/i
const MINUTE_PATTERN =
  /超出分钟限制|超出每分钟请求限制|每分钟调用次数超限|rpm\s*超限|tpm\s*超限|请求频率过高|rate[_ -]?limit|too[_ -]?many[_ -]?requests|requests per minute|tokens per minute/i
const PERMISSION_PATTERN =
  /无权限|没有权限|权限不足|暂无.*权限|access denied|not allowed|not permitted|forbidden|model[\s\S]{0,60}?(?:access|permission)/i
const CONTENT_PATTERN = /内容安全|安全策略|content[_ -]?(?:filter|policy)|safety|refusal/i
const CONTEXT_PATTERN = /上下文.*(?:超限|超出|限制)|context.*(?:length|window|limit)|maximum context/i
const BUSY_PATTERN = /system cpu overloaded|overloaded|服务繁忙|at capacity|server is busy/i
const CONNECTION_PATTERN = /ECONNRESET|socket hang up|connection (?:reset|lost|refused)|network error|fetch failed|连接中断/i
const EMPTY_PATTERN = /empty response body|response body (?:is|was) empty|the response body (?:is|was) empty/i
const STREAM_END_PATTERN = /response stream ended without a finish reason/i
const FAILED_PROCESS_PATTERN = /failed to process successful response/i
const TECHNICAL_PATTERN =
  /traceback|stack trace|authorization|bearer\s|api[_-]?key\s*[:=]|sk-[a-z0-9]{8,}|https?:\/\/|file:\/\/|localhost|127\.0\.0\.1|\bat\s+\w+.*:\d+:\d+|internal|debug-only/i
const CHINESE_PATTERN = /[\u4e00-\u9fff]/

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
  data?: {
    message?: unknown
    statusCode?: unknown
    responseBody?: unknown
    responseHeaders?: Record<string, string>
    metadata?: Record<string, unknown>
  }
}

type BusinessReason =
  | "minute_limit"
  | "daily_limit"
  | "concurrency_limit"
  | "quota"
  | "permission"
  | "auth_key"
  | "auth_login"
  | "content"
  | "context"
  | "busy"
  | "invalid_request"
  | "business"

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

function errorMessage(error: ErrorLike | null | undefined) {
  const message = error?.data?.message ?? error?.message
  return typeof message === "string" ? message : ""
}

function safeText(value: unknown) {
  if (typeof value !== "string") return ""
  const text = value.replace(/\s+/g, " ").trim()
  if (!text || text.length > 240) return ""
  if (/^[{[]/.test(text)) return ""
  if (TECHNICAL_PATTERN.test(text)) return ""
  if (text.includes("```")) return ""
  return text
}

function parseBody(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== "string") return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    return undefined
  }
  return undefined
}

function bodyCandidates(value: unknown) {
  const body = parseBody(value)
  if (!body) {
    const text = safeText(value)
    return text ? [text] : []
  }
  const list: string[] = []
  const add = (input: unknown) => {
    if (typeof input === "string") list.push(input)
  }
  add(body.message)
  add(body.detail)
  if (typeof body.error === "string") add(body.error)
  if (body.error && typeof body.error === "object") {
    const error = body.error as Record<string, unknown>
    add(error.message)
    add(error.detail)
    add(error.code)
  }
  if (body.data && typeof body.data === "object") {
    const data = body.data as Record<string, unknown>
    add(data.message)
    add(data.detail)
  }
  return list
}

function businessCandidates(error: ErrorLike | null | undefined) {
  const values = [error?.data?.message, error?.message, ...bodyCandidates(error?.data?.responseBody)]
  return values.map(safeText).filter(Boolean)
}

function businessText(error: ErrorLike | null | undefined) {
  return businessCandidates(error).join(" ")
}

function preferredBusinessMessage(error: ErrorLike | null | undefined) {
  return businessCandidates(error).find((text) => CHINESE_PATTERN.test(text)) ?? ""
}

function retryAt(error: ErrorLike | null | undefined) {
  const meta = error?.data?.metadata
  if (typeof meta?.retryAt === "number") return meta.retryAt
  const headers = error?.data?.responseHeaders
  if (!headers) return undefined
  const read = (name: string) => {
    const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name)
    return entry?.[1]
  }
  const ms = read("retry-after-ms")
  if (ms) {
    const parsed = Number.parseFloat(ms)
    if (!Number.isNaN(parsed)) return Date.now() + Math.max(0, parsed)
  }
  const after = read("retry-after")
  if (!after) return undefined
  const seconds = Number.parseFloat(after)
  if (!Number.isNaN(seconds)) return Date.now() + Math.max(0, seconds) * 1000
  const date = Date.parse(after)
  if (!Number.isNaN(date) && date > Date.now()) return date
  return undefined
}

function classifyBusiness(error: ErrorLike | null | undefined): BusinessReason | null {
  if (!error) return null
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "ProviderAuthError") return "auth_login"
  if (name === "ContextOverflowError") return "context"
  if (name === "ContentFilterError") return "content"
  if (name === "StructuredOutputError") return "invalid_request"
  const text = businessText(error)
  const status = typeof error.data?.statusCode === "number" ? error.data.statusCode : undefined
  if (status === 401) return AUTH_KEY_PATTERN.test(text) ? "auth_key" : "auth_login"
  if (status === 402) return "quota"
  if (status === 403) return "permission"
  if (status === 400) return CONTENT_PATTERN.test(text) ? "content" : "invalid_request"
  if (AUTH_KEY_PATTERN.test(text)) return "auth_key"
  if (LOGIN_PATTERN.test(text)) return "auth_login"
  if (PERMISSION_PATTERN.test(text)) return "permission"
  if (DAILY_PATTERN.test(text)) return "daily_limit"
  if (QUOTA_PATTERN.test(text)) return "quota"
  if (CONCURRENCY_PATTERN.test(text)) return "concurrency_limit"
  if (MINUTE_PATTERN.test(text)) return "minute_limit"
  if (BUSY_PATTERN.test(text)) return "busy"
  if (CONTEXT_PATTERN.test(text)) return "context"
  if (CONTENT_PATTERN.test(text)) return "content"
  if (status === 429) return "minute_limit"
  if (status === 502 || status === 503 || status === 504) return "busy"
  const preferred = preferredBusinessMessage(error)
  if (preferred && !TECHNICAL_PATTERN.test(preferred)) return "business"
  return null
}

function genericPartialMessage(parts: readonly unknown[]) {
  if (hasTextContent(parts)) return "回复可能未完成，已保留生成内容。"
  if (hasCompletedTool(parts)) return "回复可能未完成，已保留完成的任务步骤。"
  if (hasReusableContent(parts)) return "本次请求未完成，可继续生成。"
  return "模型响应中断，请重试。"
}

function businessMessage(
  reason: BusinessReason,
  error: ErrorLike | null | undefined,
  parts: readonly unknown[],
) {
  const hasContent = hasReusableContent(parts)
  const at = retryAt(error)
  if (reason === "minute_limit") {
    if (at && at > Date.now()) {
      const seconds = Math.max(1, Math.ceil((at - Date.now()) / 1000))
      return `已超出每分钟请求限制，预计 ${seconds} 秒后可继续。`
    }
    return hasContent ? "已超出每分钟请求限制，请稍后继续。" : "已超出每分钟请求限制，请稍后重试。"
  }
  if (reason === "daily_limit") return "已达到今日使用上限，请切换模型或稍后再试。"
  if (reason === "concurrency_limit") return "当前并发请求已达上限，请稍后重试。"
  if (reason === "quota") return "当前模型额度不足，请切换模型或检查账户。"
  if (reason === "permission") return "当前账号暂无该模型的使用权限，请切换模型。"
  if (reason === "auth_key") return "模型密钥无效，请检查配置。"
  if (reason === "auth_login") return "登录已失效，请重新登录。"
  if (reason === "content") return "内容被模型安全策略拒绝，请调整请求内容。"
  if (reason === "context") return "上下文已超出当前模型限制，请压缩上下文或切换模型。"
  if (reason === "busy") return "当前模型服务繁忙，请稍后重试。"
  if (reason === "invalid_request") {
    if (error?.name === "StructuredOutputError") return "模型返回格式异常，请重试或切换模型。"
    return "请求内容无法被模型接受，请调整请求内容。"
  }
  return preferredBusinessMessage(error) || "请求未能完成，请稍后重试。"
}

function actionFor(reason: ErrorReason, hasContent: boolean): ErrorAction {
  if (reason === "tool_unknown") return "check-result"
  if (reason === "auth_login") return "login"
  if (reason === "auth_key") return "check-settings"
  if (reason === "quota" || reason === "daily_limit" || reason === "permission") return "switch-model"
  if (reason === "minute_limit" || reason === "concurrency_limit" || reason === "busy") {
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
  if (reason === "business") return hasContent ? "continue" : "none"
  return "none"
}

function resolveBusiness(
  error: ErrorLike,
  reason: BusinessReason,
  parts: readonly unknown[],
): ErrorResolution {
  const hasContent = hasReusableContent(parts)
  const level: ErrorPresentation =
    reason === "minute_limit" || reason === "concurrency_limit"
      ? "partial"
      : reason === "busy" || reason === "business"
        ? hasContent
          ? "partial"
          : "fatal"
        : "fatal"
  return {
    level,
    reason,
    message: businessMessage(reason, error, parts),
    action: actionFor(reason, hasContent),
    retryAt: retryAt(error),
  }
}

export function resolveErrorPresentation(input: {
  error?: ErrorLike | null
  parts?: readonly unknown[]
  active?: boolean
  statusType?: string
}): ErrorResolution {
  const error = input.error
  if (!error) return { level: "hidden", reason: "unknown", message: "", action: "none" }
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "MessageAbortedError") {
    return { level: "hidden", reason: "aborted", message: "已停止", action: "none" }
  }
  if (input.active || input.statusType === "retry") {
    return { level: "recovering", reason: "recovering", message: "正在恢复…", action: "none" }
  }

  const parts = input.parts ?? []
  if (hasUnconfirmedTool(parts)) {
    return {
      level: "fatal",
      reason: "tool_unknown",
      message: "无法确认操作是否完成，请先检查执行结果。",
      action: "check-result",
    }
  }

  if (isLocalInterruption(error)) {
    const text = safeText(errorMessage(error))
    return {
      level: "partial",
      reason: "local_interruption",
      message: text && CHINESE_PATTERN.test(text) ? text : "本次请求未完成，可继续生成。",
      action: "continue",
    }
  }

  const business = classifyBusiness(error)
  if (business) return resolveBusiness(error, business, parts)

  const hasContent = hasReusableContent(parts)
  if (name === "StreamIncompleteError") {
    return {
      level: "partial",
      reason: "stream_incomplete",
      message: genericPartialMessage(parts),
      action: actionFor("stream_incomplete", hasContent),
    }
  }

  if (name === "APIError" || name === "UnknownError") {
    const category = typeof error.data?.metadata?.failureCategory === "string"
      ? error.data.metadata.failureCategory
      : undefined
    const text = businessText(error)
    const status = typeof error.data?.statusCode === "number" ? error.data.statusCode : undefined
    if (category === "client_stream" || category === "sdk_error" || category === "upstream_business_error") {
      return {
        level: "fatal",
        reason: "protocol",
        message: "模型响应处理失败，请重试或切换模型。",
        action: "none",
      }
    }
    if (category === "empty_response" || EMPTY_PATTERN.test(text)) {
      return {
        level: hasContent ? "partial" : "fatal",
        reason: "empty_response",
        message: hasContent ? genericPartialMessage(parts) : "未收到有效回复，请重试。",
        action: actionFor("empty_response", hasContent),
      }
    }
    if (category === "connection_reset" || CONNECTION_PATTERN.test(text)) {
      return {
        level: hasContent ? "partial" : "fatal",
        reason: "connection_reset",
        message: hasContent ? genericPartialMessage(parts) : "连接中断，请重试。",
        action: actionFor("connection_reset", hasContent),
      }
    }
    if (STREAM_END_PATTERN.test(text)) {
      return {
        level: "partial",
        reason: "stream_incomplete",
        message: genericPartialMessage(parts),
        action: actionFor("stream_incomplete", hasContent),
      }
    }
    if (FAILED_PROCESS_PATTERN.test(text) || category === "unknown") {
      return {
        level: hasContent ? "partial" : "fatal",
        reason: "unknown_response",
        message: hasContent ? genericPartialMessage(parts) : "模型响应异常，请重试或切换模型。",
        action: actionFor("unknown_response", hasContent),
      }
    }
    if (status === 500) {
      return {
        level: hasContent ? "partial" : "fatal",
        reason: "busy",
        message: "当前模型服务繁忙，请稍后重试。",
        action: actionFor("busy", hasContent),
      }
    }
    if (hasContent) {
      return {
        level: "partial",
        reason: "unknown",
        message: genericPartialMessage(parts),
        action: "continue",
      }
    }
    return {
      level: "fatal",
      reason: "unknown",
      message: "生成失败，请重试或切换模型。",
      action: "retry",
    }
  }

  return {
    level: "fatal",
    reason: "unknown",
    message: "生成失败，请重试或切换模型。",
    action: "none",
  }
}

export function isDeterministicError(error: ErrorLike | null | undefined) {
  if (!error) return false
  const business = classifyBusiness(error)
  if (business) {
    return (
      business === "auth_key" ||
      business === "auth_login" ||
      business === "quota" ||
      business === "daily_limit" ||
      business === "permission" ||
      business === "content" ||
      business === "context" ||
      business === "invalid_request"
    )
  }
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "ProviderAuthError" || name === "ContentFilterError" || name === "ContextOverflowError") return true
  if (name === "StructuredOutputError") return true
  const category = typeof error.data?.metadata?.failureCategory === "string" ? error.data.metadata.failureCategory : undefined
  return category === "client_stream" || category === "sdk_error" || category === "upstream_business_error"
}

export function classifyErrorPresentation(input: {
  error?: ErrorLike | null
  parts?: readonly unknown[]
  active?: boolean
  statusType?: string
  canContinue?: boolean
}): ErrorPresentation {
  const result = resolveErrorPresentation(input)
  if (input.canContinue === false && result.level === "partial" && result.action === "continue") return "fatal"
  return result.level
}

/** 面向主界面的用户文案；原始错误仍保留在消息数据、详情和诊断日志中。 */
export function friendlyErrorMessage(error: ErrorLike | null | undefined, hasContent = false) {
  return resolveErrorPresentation({
    error,
    parts: hasContent ? [{ type: "text", text: "content" }] : [],
  }).message
}

/** 恢复状态文案：同模型重试、Auto 换模、分钟限流等待分别使用不同提示。 */
export function recoveryStatusMessage(message: string | undefined) {
  const text = message ?? ""
  if (/每分钟|分钟限制|rpm|tpm|请求频率|rate limit|too many requests/i.test(text)) {
    return "已达到每分钟请求限制，正在等待恢复…"
  }
  if (/其他可用模型|当前模型繁忙|切换模型/i.test(text)) {
    return "当前模型繁忙，正在尝试其他可用模型…"
  }
  return "模型响应较慢，正在重试…"
}
