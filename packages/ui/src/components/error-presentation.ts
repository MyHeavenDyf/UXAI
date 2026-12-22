export type ErrorPresentation = "hidden" | "recovering" | "partial" | "fatal"

const LOCAL_INTERRUPTION = /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/
const AUTH_PATTERN = /invalid[_\s-]?(?:api[_\s-]?)?key|invalid token|expired (?:api )?token|incorrect api key|api key (?:is )?(?:invalid|not valid|missing|revoked)|authentication failed|invalid authentication/i
const QUOTA_PATTERN = /insufficient[_\s-]?quota|quota (?:exceeded|exhausted)|billing|credit balance|usage limit|freeusagelimit|account_rate_limit|额度不足|余额不足/i
const CONTENT_PATTERN = /content[_ -]?(?:filter|policy)|safety|refusal|内容安全|安全策略/i
const BUSY_PATTERN = /system cpu overloaded|overloaded|at capacity|server is busy|too many concurrent|服务繁忙/i
const CONNECTION_PATTERN = /ECONNRESET|socket hang up|connection (?:reset|lost|refused)|network error|fetch failed|连接中断/i
const EMPTY_PATTERN = /empty response body|response body (?:is|was) empty|the response body (?:is|was) empty/i
const STREAM_END_PATTERN = /response stream ended without a finish reason/i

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
    metadata?: Record<string, unknown>
  }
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

function errorText(error: ErrorLike | null | undefined) {
  const message = error?.data?.message ?? error?.message
  return typeof message === "string" ? message : ""
}

export function isDeterministicError(error: ErrorLike | null | undefined) {
  if (!error) return false
  const name = typeof error.name === "string" ? error.name : ""
  if (
    name === "ProviderAuthError" ||
    name === "ContentFilterError" ||
    name === "ContextOverflowError" ||
    name === "StructuredOutputError"
  )
    return true
  if (name !== "APIError" && name !== "UnknownError") return false
  const status = typeof error.data?.statusCode === "number" ? error.data.statusCode : undefined
  if (status === 400 || status === 401 || status === 402 || status === 403) return true
  const category = typeof error.data?.metadata?.failureCategory === "string" ? error.data.metadata.failureCategory : undefined
  if (category === "client_stream" || category === "sdk_error" || category === "upstream_business_error") return true
  const text = `${errorText(error)} ${typeof error.data?.responseBody === "string" ? error.data.responseBody : ""}`
  return AUTH_PATTERN.test(text) || QUOTA_PATTERN.test(text) || CONTENT_PATTERN.test(text) || /invalid prompt/i.test(text)
}

/** 面向主界面的用户文案；原始英文错误仍保留在消息数据、详情和诊断日志中。 */
export function friendlyErrorMessage(error: ErrorLike | null | undefined, hasContent = false) {
  if (!error) return ""
  const name = typeof error.name === "string" ? error.name : ""
  if (name === "MessageAbortedError") return "已停止"
  if (name === "ProviderAuthError") return "登录已失效，请重新登录"
  if (name === "ContextOverflowError") return "上下文已超出当前模型限制，请压缩上下文或切换模型"
  if (name === "ContentFilterError") return "内容被模型安全策略拒绝，请调整请求内容"
  if (name === "StructuredOutputError") return "模型返回格式异常，请重试或切换模型"

  const text = `${errorText(error)} ${typeof error.data?.responseBody === "string" ? error.data.responseBody : ""}`
  const status = typeof error.data?.statusCode === "number" ? error.data.statusCode : undefined
  const category = typeof error.data?.metadata?.failureCategory === "string" ? error.data.metadata.failureCategory : undefined
  if (status === 401 || (name === "APIError" && AUTH_PATTERN.test(text))) return "登录已失效，请重新登录"
  if (status === 402 || QUOTA_PATTERN.test(text)) return "当前模型额度不足，请切换模型或检查账户"
  if (status === 403) return "当前模型权限已被拒绝，请检查账户或切换模型"
  if (status === 400 || /invalid prompt/i.test(text)) return "请求内容无法被模型接受，请调整请求内容"
  if (status === 429) return "当前模型请求较多，请稍后重试"
  if (category === "empty_response" || EMPTY_PATTERN.test(text)) return "未收到有效回复，请重试"
  if (category === "connection_reset" || CONNECTION_PATTERN.test(text)) return "连接中断，请重试"
  if (category === "client_stream" || category === "sdk_error") return "模型响应处理失败，请重试或切换模型"
  if (STREAM_END_PATTERN.test(text)) return hasContent ? "回复可能未完成，已保留生成内容。" : "模型响应中断，请重试"
  if (/Failed to process successful response/i.test(text)) return "模型响应异常，请重试或切换模型"
  if (BUSY_PATTERN.test(text)) return "当前模型服务繁忙，请稍后重试"
  if (CONTENT_PATTERN.test(text)) return "内容被模型安全策略拒绝，请调整请求内容"
  if (/Tool execution (?:was )?interrupted|Tool execution aborted|resultUnknown/i.test(text))
    return "无法确认操作是否完成，请先检查执行结果"
  if (/[\u4e00-\u9fff]/.test(text)) return text
  if (status === 500 || status === 502 || status === 503 || status === 504) return "当前模型服务繁忙，请稍后重试"
  return "生成失败，请重试或切换模型"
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
  if (hasUnconfirmedTool(parts) || isDeterministicError(error)) return "fatal"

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
