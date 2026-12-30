/**
 * Shared, pure business-error classification used by the server recovery layer
 * and the UI presentation layer. It never reads the clock on its own: callers
 * pass the receipt time so Retry-After delta values resolve to one fixed
 * absolute recovery time.
 */
export type BusinessReason =
  | "minute_limit"
  | "hourly_limit"
  | "daily_limit"
  | "monthly_limit"
  | "rate_limit"
  | "concurrency_limit"
  | "quota"
  | "permission"
  | "model_unavailable"
  | "model_maintenance"
  | "model_retired"
  | "account_frozen"
  | "auth_key"
  | "auth_failed"
  | "auth_login"
  | "access_denied"
  | "timeout"
  | "content"
  | "context"
  | "attachment"
  | "capability"
  | "invalid_request"
  | "busy"
  | "business"

export type ErrorSignal = {
  name?: string
  statusCode?: number
  failureCategory?: string
  codes: string[]
  texts: string[]
  retryAt?: number
  retryAfterMs?: number
}

export type BusinessClassification = {
  reason: BusinessReason
  /** Safe, user-readable text from the error (may be empty for canonical-only reasons). */
  text: string
  /** The exact upstream text that evidenced the reason, when classification came from text. */
  matchedText?: string
  /** Which evidence decided the reason; HTTP status alone is intentionally weak. */
  source: "code" | "text" | "status" | "fallback"
  signal: ErrorSignal
}

type RetryHeaders = Record<string, string> | undefined

const MAX_TEXT_LENGTH = 200
const MAX_PARSE_LENGTH = 64_000
const MAX_DEPTH = 5
const MAX_NODES = 60

function header(headers: RetryHeaders, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name)
  return entry?.[1]
}

const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
])

const TIMEOUT_ERROR_CODES = new Set(["ETIMEDOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"])

export function isNetworkErrorCode(code: string) {
  return NETWORK_ERROR_CODES.has(code)
}

export function isTimeoutErrorCode(code: string) {
  return TIMEOUT_ERROR_CODES.has(code)
}

function parseNumeric(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

function parseAbsoluteTimestamp(value: unknown): number | undefined {
  const numeric = parseNumeric(value)
  if (numeric !== undefined) {
    if (numeric <= 0) return undefined
    return numeric >= 1e9 && numeric < 1e11 ? numeric * 1000 : numeric
  }
  if (typeof value === "string" && value.trim()) {
    const date = Date.parse(value)
    if (Number.isFinite(date)) return date
  }
  return undefined
}

function parseRetryAfterValue(value: unknown, receivedAt: number): { retryAt: number; retryAfterMs?: number } | undefined {
  const numeric = parseNumeric(value)
  if (numeric !== undefined) {
    if (numeric < 0) return undefined
    if (numeric >= 1e12) return { retryAt: numeric, retryAfterMs: Math.max(0, numeric - receivedAt) }
    if (numeric >= 1e9) {
      const absolute = numeric * 1000
      return { retryAt: absolute, retryAfterMs: Math.max(0, absolute - receivedAt) }
    }
    const ms = numeric * 1000
    return { retryAt: receivedAt + ms, retryAfterMs: ms }
  }
  if (typeof value === "string" && value.trim()) {
    const date = Date.parse(value)
    if (Number.isFinite(date)) return { retryAt: date, retryAfterMs: Math.max(0, date - receivedAt) }
  }
  return undefined
}

/** Parse `Retry-After` (delta seconds, HTTP date) / `retry-after-ms` into relative milliseconds. */
export function parseRetryAfterMs(headers: RetryHeaders, now = Date.now()): number | undefined {
  const at = parseRetryAfterAt(headers, now)
  return at === undefined ? undefined : Math.max(0, at - now)
}

/** Resolve Retry-After into an absolute timestamp anchored at first receipt. */
export function parseRetryAfterAt(headers: RetryHeaders, receivedAt = Date.now()): number | undefined {
  const ms = parseNumeric(header(headers, "retry-after-ms"))
  if (ms !== undefined && ms >= 0) return receivedAt + ms
  const value = header(headers, "retry-after")
  if (!value) return undefined
  const seconds = parseNumeric(value)
  if (seconds !== undefined && seconds >= 0) return receivedAt + seconds * 1000
  const date = Date.parse(value)
  if (Number.isFinite(date)) return date
  return undefined
}

const SENSITIVE_KEY =
  /(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|token|api[_-]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key|session[_-]?id|x-auth-token|密码|密钥|令牌)/i
const COMPLEX_AUTH =
  /(?:proxy-)?authorization\s*[:=：]\s*(?:digest|negotiate|ntlm|aws4-hmac-sha256)\b|(?:proxy-)?authorization\s*[:=：][^,]*,\s*[a-z_][\w-]*\s*=/i
const AUTH_HEADER =
  /((?:proxy-)?authorization\s*[:=：]\s*)(?:(?:basic|bearer|token|digest)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi
const COOKIE_HEADER = /((?:set-)?cookie\s*[:=：]\s*)[^\r\n}]*/gi
const SECRET_ASSIGNMENT =
  /((?:"|')?(?:password|passwd|secret|token|api[_-]?key|x-api-key|x-auth-token|access[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key|session[_-]?id|密码|密钥|令牌)(?:"|')?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi
// Natural-language credential echoes such as "Incorrect API key provided: <value>".
const SECRET_PHRASE =
  /\b((?:(?:incorrect|invalid|expired|missing|revoked|wrong)\s+)?(?:api[\s_-]?key|access[\s_-]?token|refresh[\s_-]?token|auth[\s_-]?token|session[\s_-]?token|token|secret|credential(?:s)?|password)(?:\s+(?:provided|supplied|used|returned))?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi
const SECRET_PHRASE_VALUE =
  /\b((?:(?:api[\s_-]?key|access[\s_-]?token|refresh[\s_-]?token|auth[\s_-]?token|session[\s_-]?token|token|secret|credential(?:s)?|password)(?:\s+(?:provided|supplied|used|returned))?\s+(?:is|was|has been)\s+))(?:"[^"]*"|'[^']*'|[A-Za-z0-9_\-./+=]{8,})/gi
const BEARER_TOKEN = /(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi
const KNOWN_KEY = /\b(?:sk|pk|rk|ghp|gho|github_pat|xoxb|xoxp)[-_][A-Za-z0-9_-]{8,}\b/g
const STACK_TRACE = /(?:^|\s)(?:at\s+[\w.$<>]+\s*\(?[^)]*:\d+:\d+\)?|traceback\s*\(most recent call last\))/i
const INTERNAL_PATH = /(?:\/Users\/|\/home\/|\/var\/|\/private\/|\/tmp\/|[A-Za-z]:\\|file:\/\/|https?:\/\/|localhost|127\.0\.0\.1|node_modules\/)/i
const RAW_HTML = /<\s*(?:!doctype|html|head|body|script|style|div|span|p|br|table|pre|code)\b/i
const RAW_JSON = /^\s*[{[]/
const CODE_FENCE = /```/
const DEBUG_TEXT = /\b(?:debug[-_ ]?only|internal debug|stacktrace|stack trace|traceback)\b/i

/** Remove secrets/debug data while keeping normal Chinese business wording. */
export function sanitizeErrorText(value: unknown): string {
  if (typeof value !== "string") return ""
  let text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").replace(/\s+/g, " ").trim()
  if (!text || text.length > MAX_TEXT_LENGTH) return ""
  if (RAW_JSON.test(text) || RAW_HTML.test(text) || CODE_FENCE.test(text)) return ""
  if (STACK_TRACE.test(text) || INTERNAL_PATH.test(text) || DEBUG_TEXT.test(text) || COMPLEX_AUTH.test(text)) return ""
  if (/[{}]/.test(text)) {
    if (SENSITIVE_KEY.test(text)) text = text.replace(/\{[^{}]*\}/g, " ")
    if (/[{}]/.test(text)) return ""
  }
  text = text
    .replace(AUTH_HEADER, "$1***")
    .replace(COOKIE_HEADER, "$1***")
    .replace(BEARER_TOKEN, "$1***")
    .replace(KNOWN_KEY, "***")
    .replace(SECRET_ASSIGNMENT, "$1***")
    .replace(SECRET_PHRASE, "$1***")
    .replace(SECRET_PHRASE_VALUE, "$1***")
    .trim()
  if (!text || /^\*+$/.test(text)) return ""
  return text
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function read(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object") return undefined
  try {
    return (value as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return undefined
}

function parseObjectText(
  value: string,
  cache?: Map<string, Record<string, unknown> | undefined>,
): Record<string, unknown> | undefined {
  const trimmed = value.trim()
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined
  if (trimmed.length > MAX_PARSE_LENGTH) return undefined
  if (cache?.has(trimmed)) return cache.get(trimmed)
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const result = asRecord(parsed)
    cache?.set(trimmed, result)
    return result
  } catch {
    cache?.set(trimmed, undefined)
    return undefined
  }
}

export function parseMetadataRetryAt(
  meta: Record<string, unknown> | undefined,
  receivedAt = Date.now(),
): { retryAt?: number; retryAfterMs?: number } {
  if (!meta) return {}
  const rawAt = read(meta, "retryAt") ?? read(meta, "retry_at") ?? read(meta, "recoveryAt")
  if (rawAt !== undefined) {
    const absolute = parseAbsoluteTimestamp(rawAt)
    if (absolute !== undefined) return { retryAt: absolute }
  }
  const rawMs = read(meta, "retryAfterMs") ?? read(meta, "retry_after_ms")
  if (rawMs !== undefined) {
    const numeric = parseNumeric(rawMs)
    if (numeric !== undefined && numeric >= 0) return { retryAt: receivedAt + numeric, retryAfterMs: numeric }
  }
  const rawAfter = read(meta, "retryAfter") ?? read(meta, "retry_after")
  if (rawAfter !== undefined) {
    const parsed = parseRetryAfterValue(rawAfter, receivedAt)
    if (parsed) return parsed
  }
  return {}
}

export function extractErrorSignal(
  error: unknown,
  options: { receivedAt?: number; now?: number } = {},
): ErrorSignal {
  const receivedAt = options.receivedAt ?? options.now ?? Date.now()
  const codes: { value: string; score: number; seq: number }[] = []
  const texts: { value: string; score: number; seq: number }[] = []
  const seen = new Set<object>()
  const parsedBodies = new Map<string, Record<string, unknown> | undefined>()
  let nodes = 0
  let seq = 0
  let statusCode: number | undefined
  let name: string | undefined
  let failureCategory: string | undefined
  let metadataRetryAt: number | undefined
  let metadataRetryAfterMs: number | undefined
  let headerRetryAt: number | undefined
  let headerRetryAfterMs: number | undefined
  let headers: RetryHeaders

  const addCode = (value: unknown, score: number) => {
    const text = stringValue(value)
    if (!text) return
    const code = text.trim()
    if (!code || code.length > 120) return
    if (/^(?:error|api_error|unknown_error)$/i.test(code)) return
    codes.push({ value: code, score, seq: seq++ })
  }
  const addText = (value: unknown, score: number) => {
    const text = sanitizeErrorText(value)
    if (!text) return
    texts.push({ value: text, score, seq: seq++ })
  }
  const mergeHeaderRetry = (nextAt: number | undefined, nextMs: number | undefined) => {
    if (headerRetryAt === undefined && nextAt !== undefined) headerRetryAt = nextAt
    if (headerRetryAfterMs === undefined && nextMs !== undefined) headerRetryAfterMs = nextMs
  }
  const mergeMetadataRetry = (nextAt: number | undefined, nextMs: number | undefined) => {
    if (metadataRetryAt === undefined && nextAt !== undefined) metadataRetryAt = nextAt
    if (metadataRetryAfterMs === undefined && nextMs !== undefined) metadataRetryAfterMs = nextMs
  }
  const addHeaders = (value: unknown) => {
    const record = asRecord(value)
    if (!record) return
    const normalized: Record<string, string> = {}
    for (const [key, item] of Object.entries(record)) {
      if (typeof item === "string") normalized[key] = item
    }
    headers ??= normalized
    const at = parseRetryAfterAt(normalized, receivedAt)
    if (at !== undefined) mergeHeaderRetry(at, Math.max(0, at - receivedAt))
  }

  const processBody = (value: unknown, base: number, depth: number) => {
    if (typeof value === "string") {
      const parsed = parseObjectText(value, parsedBodies)
      if (parsed) {
        processBody(parsed, base, depth)
        return
      }
      addText(value, base + 8)
      return
    }
    const body = asRecord(value)
    if (!body) return
    addCode(read(body, "code"), base)
    addCode(read(body, "type"), base + 1)
    const error = read(body, "error")
    if (typeof error === "string") addText(error, base + 2)
    else if (error && typeof error === "object") {
      const inner = asRecord(error)
      if (inner) {
        addCode(read(inner, "code"), base)
        addCode(read(inner, "type"), base + 1)
        addText(read(inner, "message"), base)
        addText(read(inner, "detail"), base + 1)
        addText(read(inner, "error"), base + 2)
      }
    }
    addText(read(body, "message"), base + 2)
    addText(read(body, "detail"), base + 3)
    const data = asRecord(read(body, "data"))
    if (data) {
      addCode(read(data, "code"), base + 1)
      addCode(read(data, "type"), base + 2)
      addText(read(data, "message"), base + 1)
      addText(read(data, "detail"), base + 2)
      const dataError = read(data, "error")
      if (typeof dataError === "string") addText(dataError, base + 2)
      else if (dataError && typeof dataError === "object") {
        const inner = asRecord(dataError)
        if (inner) {
          addCode(read(inner, "code"), base + 1)
          addCode(read(inner, "type"), base + 2)
          addText(read(inner, "message"), base + 1)
          addText(read(inner, "detail"), base + 2)
          addText(read(inner, "error"), base + 3)
        }
      }
    }
  }

  const processMetadata = (value: unknown, base: number, depth: number) => {
    const meta = asRecord(value)
    if (!meta) return
    for (const key of ["code", "errorCode", "reasonCode", "causeCode"]) addCode(read(meta, key), base)
    if (failureCategory === undefined) {
      const category = read(meta, "failureCategory") ?? read(meta, "failure_category")
      if (typeof category === "string" && category.trim()) failureCategory = category.trim().toLowerCase()
    }
    const reason = read(meta, "reason")
    if (typeof reason === "string" && /^[a-z0-9_.\-\s]{2,80}$/i.test(reason)) addCode(reason, base + 1)
    for (const key of ["message", "reasonMessage", "errorMessage", "causeMessage", "detail", "error"]) {
      addText(read(meta, key), base + 1)
    }
    const times = parseMetadataRetryAt(meta, receivedAt)
    mergeMetadataRetry(times.retryAt, times.retryAfterMs)
    addHeaders(read(meta, "responseHeaders"))
  }

  const walk = (value: unknown, depth: number, base: number, context: "root" | "data" | "cause" | "nested") => {
    if (value === undefined || value === null) return
    if (typeof value === "string") {
      if (context === "cause") addText(value, base)
      return
    }
    if (typeof value !== "object") return
    if (depth > MAX_DEPTH || nodes >= MAX_NODES || seen.has(value)) return
    seen.add(value)
    nodes += 1
    try {
      const record = value as Record<string, unknown>
      if (name === undefined && typeof read(record, "name") === "string") name = String(read(record, "name"))
      if (statusCode === undefined) {
        const rawStatus = read(record, "statusCode") ?? read(record, "status")
        if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) statusCode = rawStatus
      }
      addHeaders(read(record, "responseHeaders"))
      addCode(read(record, "code"), base + 3)
      addCode(read(record, "type"), base + 4)
      addText(read(record, "message"), base + 9)
      addText(read(record, "detail"), base + 8)
      addText(read(record, "error"), base + 7)
      processBody(read(record, "responseBody"), base + 4, depth + 1)
      processMetadata(read(record, "metadata"), base + 2, depth + 1)

      const data = asRecord(read(record, "data"))
      if (data) {
        if (statusCode === undefined) {
          const rawStatus = read(data, "statusCode") ?? read(data, "status")
          if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) statusCode = rawStatus
        }
        addHeaders(read(data, "responseHeaders"))
        addCode(read(data, "code"), base + 1)
        addCode(read(data, "type"), base + 2)
        addText(read(data, "message"), base + 4)
        addText(read(data, "detail"), base + 5)
        addText(read(data, "error"), base + 3)
        processMetadata(read(data, "metadata"), base + 1, depth + 1)
        processBody(read(data, "responseBody"), base + 2, depth + 1)
        const nested = asRecord(read(data, "error"))
        if (nested) walk(nested, depth + 1, base + 1, "nested")
      }

      const nestedError = asRecord(read(record, "error"))
      if (nestedError) walk(nestedError, depth + 1, base + 1, "nested")
      const cause = read(record, "cause") ?? read(data, "cause")
      if (cause !== undefined && cause !== null) walk(cause, depth + 1, base - 1, "cause")
    } catch {
      // Ignore hostile getters; extraction must never replace the original error.
    }
  }

  walk(error, 0, 10, "root")

  if (headerRetryAt === undefined && headers) {
    const at = parseRetryAfterAt(headers, receivedAt)
    if (at !== undefined) mergeHeaderRetry(at, Math.max(0, at - receivedAt))
  }

  const retryAt = metadataRetryAt ?? headerRetryAt
  const retryAfterMs =
    metadataRetryAt !== undefined
      ? (metadataRetryAfterMs ?? Math.max(0, metadataRetryAt - receivedAt))
      : headerRetryAfterMs

  codes.sort((a, b) => a.score - b.score || a.seq - b.seq)
  texts.sort((a, b) => a.score - b.score || a.seq - b.seq)
  const uniqueCodes = [...new Set(codes.map((item) => item.value))]
  const uniqueTexts = [...new Set(texts.map((item) => item.value))]
  return {
    ...(name ? { name } : {}),
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(failureCategory ? { failureCategory } : {}),
    codes: uniqueCodes,
    texts: uniqueTexts,
    ...(retryAt !== undefined ? { retryAt } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  }
}

function normalizeCode(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s.\-/:]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

const STRONG_CODE_REASONS: Record<string, BusinessReason> = {
  context_length_exceeded: "context",
  context_overflow: "context",
  context_window_exceeded: "context",
  max_tokens_exceeded: "context",
  prompt_too_long: "context",
  insufficient_quota: "quota",
  quota_exceeded: "quota",
  quota_exhausted: "quota",
  billing_hard_limit_reached: "quota",
  insufficient_balance: "quota",
  credit_balance_too_low: "quota",
  daily_limit_exceeded: "daily_limit",
  daily_quota_exceeded: "daily_limit",
  daily_rate_limit: "daily_limit",
  monthly_limit_exceeded: "monthly_limit",
  monthly_quota_exceeded: "monthly_limit",
  hourly_limit_exceeded: "hourly_limit",
  hourly_quota_exceeded: "hourly_limit",
  rpm_exceeded: "minute_limit",
  tpm_exceeded: "minute_limit",
  requests_per_minute_exceeded: "minute_limit",
  tokens_per_minute_exceeded: "minute_limit",
  minute_limit_exceeded: "minute_limit",
  concurrency_limit_exceeded: "concurrency_limit",
  too_many_concurrent_requests: "concurrency_limit",
  concurrent_requests_limit: "concurrency_limit",
  model_access_denied: "permission",
  model_not_authorized: "permission",
  model_permission_denied: "permission",
  model_not_open: "model_unavailable",
  model_not_activated: "model_unavailable",
  model_not_enabled: "model_unavailable",
  service_not_available: "model_unavailable",
  tenant_not_subscribed: "model_unavailable",
  model_maintenance: "model_maintenance",
  model_under_maintenance: "model_maintenance",
  model_not_found: "model_retired",
  model_retired: "model_retired",
  model_disabled: "model_retired",
  account_frozen: "account_frozen",
  account_suspended: "account_frozen",
  invalid_api_key: "auth_key",
  invalid_token: "auth_key",
  octo_login_expired: "auth_login",
  octo_session_expired: "auth_login",
  content_filter: "content",
  content_policy_violation: "content",
  safety_block: "content",
  refusal: "content",
  unsupported_modality: "capability",
  image_input_not_supported: "capability",
  tools_not_supported: "capability",
  model_capability_unsupported: "capability",
  attachment_too_large: "attachment",
  file_too_large: "attachment",
}

const WEAK_CODE_REASONS: Record<string, BusinessReason> = {
  rate_limit: "rate_limit",
  rate_limited: "rate_limit",
  rate_limit_exceeded: "rate_limit",
  too_many_requests: "rate_limit",
  throttled: "rate_limit",
  invalid_request: "invalid_request",
  invalid_request_error: "invalid_request",
  invalid_prompt: "invalid_request",
  bad_request: "invalid_request",
  server_overloaded: "busy",
  service_unavailable: "busy",
  provider_busy: "busy",
  overloaded: "busy",
  authentication_error: "auth_failed",
  auth_failed: "auth_failed",
  login_expired: "auth_failed",
  unauthorized: "auth_failed",
  session_expired: "auth_failed",
  permission_denied: "access_denied",
  access_denied: "access_denied",
  model_unavailable: "model_unavailable",
  usage_not_included: "model_unavailable",
  insufficient_permissions: "access_denied",
  forbidden: "access_denied",
  quota: "quota",
}

const AUTH_KEY_PATTERN =
  /invalid[_\s-]?(?:api[_\s-]?)?key|invalid token|invalid[_\s-]?token|incorrect api key|api key (?:is )?(?:invalid|not valid|missing|revoked)|expired api key|api\s*key\s*无效|密钥无效/i
const AUTH_FAILED_PATTERN =
  /authentication failed|auth(?:entication)?[_\s-]?fail(?:ed|ure)?|invalid credentials?|认证失败|凭据.*(?:失效|无效|过期)|(?:token|session)\s+(?:has\s+)?expired|expired\s+(?:token|session)|(?:token|令牌|会话)[^，。；;]{0,12}(?:过期|失效|无效)/i
const LOGIN_PATTERN =
  /octo[\s_-]*agent[\s_-]*(?:的)?(?:登录|login|身份认证|authentication|会话|session)[\s_:-]{0,8}(?:已)?(?:失效|过期|无效|失败|expired|required|failed)|(?:登录|login|身份认证|authentication|会话|session)[\s_:-]{0,8}(?:已)?(?:失效|过期|无效|失败|expired|failed)[^。.;\n]{0,8}octo[\s_-]*agent|(?:请)?重新登录[\s_:-]{0,8}octo[\s_-]*agent|octo[\s_-]*agent[\s_:-]{0,8}(?:请)?重新登录/i
const DAILY_PATTERN = /今日.*(?:次数|调用|额度|上限|限制)|超出每日|每日.*(?:上限|限制|次数|额度)|每天.*(?:上限|限制|次数)|daily[\s\S]{0,24}?limit|per day/i
const MONTHLY_PATTERN = /每月.*(?:上限|限制|次数|额度)|月度.*(?:上限|限制)|monthly[\s\S]{0,24}?limit/i
const HOURLY_PATTERN = /每小时.*(?:上限|限制|次数|额度)|小时.*(?:上限|限制)|hourly[\s\S]{0,24}?limit/i
const MINUTE_PATTERN =
  /每分钟|分钟限制|超出分钟|rpm\s*超限|tpm\s*超限|requests per minute|tokens per minute|request[s]? per minute/i
const RATE_PATTERN = /每秒请求数|每秒.*(?:超限|限制)|当前请求受到频率限制|频率限制|rate[_ -]?limit|too[_ -]?many[_ -]?requests|throttl/i
const CONCURRENCY_PATTERN = /并发.*(?:上限|限制|超限|达到)|concurrency[\s\S]{0,24}?limit|too many concurrent/i
const PERMISSION_PATTERN =
  /(?:无|没有|缺少|暂无)[^，。；;]{0,16}?模型[^，。；;]{0,16}?(?:权限|授权)|(?:该|此|当前)?模型[^，。；;]{0,16}?(?:无权限|没有权限|缺少权限|暂无权限|权限不足|未授权)|(?:无|没有|缺少|暂无)权(?:使用|访问|调用)[^，。；;]{0,12}?模型|(?:no|not)\s+(?:access|permission|permitted|allowed)[\s\S]{0,60}?\bmodel\b|(?:do|does|did)(?:\s+not|n't)\s+have\s+(?:access|permission)[\s\S]{0,40}?\bmodel\b|permission\s+to\s+(?:access|use|call|invoke)[\s\S]{0,30}?\bmodel\b|\bmodel\b[\s\S]{0,60}?(?:access denied|not permitted|not allowed|permission denied|forbidden)/i
const ACCESS_DENIED_PATTERN =
  /permission denied|access denied|not allowed|not permitted|no permission|not authorized|forbidden|无权(?:访问|读取|使用|调用)?|(?:没有|无)[^，。；;]{0,16}?(?:权限|授权)|未授权|权限不足/i
const MODEL_UNAVAILABLE_PATTERN =
  /当前模型未开通|模型未开通|当前租户未开通|租户.*未开通|服务未开通|未开通此服务|未订阅|not subscribed|model[\s\S]{0,30}?(?:not available|not enabled|not activated|not open)/i
const MAINTENANCE_PATTERN = /正在维护|维护中|系统维护|服务维护|暂停服务|服务暂停|maintenance|under maintenance/i
const RETIRED_PATTERN = /模型.*(?:已下架|下线|已停用|不存在|找不到)|model[\s\S]{0,30}?(?:not found|does not exist|doesn't exist|retired|deprecated|no such)/i
const FROZEN_PATTERN = /账号.*(?:冻结|封禁|停用)|account[\s\S]{0,20}?(?:frozen|suspended|disabled)/i
const QUOTA_PATTERN =
  /insufficient[_\s-]?quota|quota (?:exceeded|exhausted)|billing|credit balance|余额不足|额度不足|欠费|token\s*额度不足|账户余额不足/i
const CONTENT_PATTERN = /内容安全|安全策略|content[_ -]?(?:filter|policy)|safety|refusal|违规内容/i
const CONTEXT_PATTERN =
  /上下文.*(?:超限|超出|限制|过长)|context.*(?:length|window|limit)|maximum context|prompt is too long|input is too long/i
const ATTACHMENT_PATTERN = /附件.*(?:过大|超限|超出|限制)|文件.*过大|file too large|attachment[\s\S]{0,20}?(?:too large|limit)/i
const CAPABILITY_PATTERN =
  /不支持.*(?:图片|图像|视频|音频|工具|函数|多模态)|模型不支持|unsupported (?:modality|image|tool)|does not support[\s\S]{0,20}?(?:image|tool|vision)/i
const BUSY_PATTERN = /system cpu overloaded|overloaded|服务繁忙|at capacity|server is busy|temporarily unavailable/i
const INVALID_PATTERN = /invalid (?:request|prompt|parameter|argument)|bad request|请求参数.*(?:错误|无效|不合法)|参数错误/i

const TEXT_PATTERNS: [BusinessReason, RegExp][] = [
  ["context", CONTEXT_PATTERN],
  ["attachment", ATTACHMENT_PATTERN],
  ["capability", CAPABILITY_PATTERN],
  ["content", CONTENT_PATTERN],
  ["auth_key", AUTH_KEY_PATTERN],
  ["auth_login", LOGIN_PATTERN],
  ["account_frozen", FROZEN_PATTERN],
  ["model_retired", RETIRED_PATTERN],
  ["model_maintenance", MAINTENANCE_PATTERN],
  ["model_unavailable", MODEL_UNAVAILABLE_PATTERN],
  ["permission", PERMISSION_PATTERN],
  ["monthly_limit", MONTHLY_PATTERN],
  ["daily_limit", DAILY_PATTERN],
  ["hourly_limit", HOURLY_PATTERN],
  ["minute_limit", MINUTE_PATTERN],
  ["concurrency_limit", CONCURRENCY_PATTERN],
  ["quota", QUOTA_PATTERN],
  ["busy", BUSY_PATTERN],
  ["rate_limit", RATE_PATTERN],
  ["invalid_request", INVALID_PATTERN],
  // Generic auth/access wording is evaluated last so a concrete model,
  // quota or maintenance reason in the same message wins.
  ["auth_failed", AUTH_FAILED_PATTERN],
  ["access_denied", ACCESS_DENIED_PATTERN],
]

function reasonFromTexts(texts: string[]): { reason: BusinessReason; text: string } | undefined {
  // Texts are already ordered inner/most-specific first. Do not let a generic
  // outer message win just because its category appears earlier in the table.
  for (const text of texts) {
    for (const [reason, pattern] of TEXT_PATTERNS) {
      if (pattern.test(text)) return { reason, text }
    }
  }
  return undefined
}

function reasonFromCode(code: string): { reason?: BusinessReason; strong: boolean } {
  const normalized = normalizeCode(code)
  const strong = STRONG_CODE_REASONS[normalized]
  if (strong) return { reason: strong, strong: true }
  const weak = WEAK_CODE_REASONS[normalized]
  if (weak) return { reason: weak, strong: false }
  return { strong: false }
}

function statusReason(signal: ErrorSignal, texts: string[]): BusinessReason | undefined {
  const status = signal.statusCode
  // 401 only proves this request was rejected. A bare status must never be
  // promoted to "OctoAgent login expired"; explicit credential/login evidence
  // is handled by the code and text patterns above.
  if (status === 401) return texts.some((text) => AUTH_KEY_PATTERN.test(text)) ? "auth_key" : "auth_failed"
  if (status === 402) return "quota"
  if (status === 403) return "access_denied"
  if (status === 404) return RETIRED_PATTERN.test(texts.join(" ")) ? "model_retired" : undefined
  if (status === 413) return "attachment"
  if (status === 429) return "rate_limit"
  if (status === 503) return MAINTENANCE_PATTERN.test(texts.join(" ")) ? "model_maintenance" : "busy"
  if (status === 502) return "busy"
  if (status === 504) return "timeout"
  if (status === 408) return "timeout"
  if (status === 400) return "invalid_request"
  return undefined
}

export function classifyBusinessSignal(signal: ErrorSignal): BusinessClassification | null {
  const codeReasons = signal.codes.map((code) => reasonFromCode(code))
  const strongCode = codeReasons.find((item) => item.strong && item.reason)?.reason
  const weakCode = codeReasons.find((item) => !item.strong && item.reason)?.reason
  const textMatch = reasonFromTexts(signal.texts)
  const textReason = textMatch?.reason
  const status = statusReason(signal, signal.texts)

  // Priority: explicit specific business code > explicit trusted business text >
  // generic structured code > HTTP status / technical signals > fallback.
  // Ambiguous auth/session codes stay weak so concrete model evidence (paused,
  // permission, quota) wins instead of being reported as an expired login.
  const reason = strongCode ?? textReason ?? weakCode ?? status
  const source: BusinessClassification["source"] = strongCode
    ? "code"
    : textReason
      ? "text"
      : weakCode
        ? "code"
        : status
          ? "status"
          : "fallback"
  if (!reason) {
    if (signal.texts.some((text) => /[\u4e00-\u9fff]/.test(text))) {
      return { reason: "business", text: signal.texts[0] ?? "", source: "fallback", signal }
    }
    return null
  }
  const matchedText = textMatch && textMatch.reason === reason ? textMatch.text : undefined
  return {
    reason,
    text: signal.texts[0] ?? "",
    ...(matchedText ? { matchedText } : {}),
    source,
    signal,
  }
}

export function classifyBusinessError(
  error: unknown,
  options: { receivedAt?: number; now?: number } = {},
): BusinessClassification | null {
  return classifyBusinessSignal(extractErrorSignal(error, options))
}

const DETERMINISTIC_REASONS = new Set<BusinessReason>([
  "daily_limit",
  "monthly_limit",
  "quota",
  "permission",
  "access_denied",
  "model_unavailable",
  "model_retired",
  "account_frozen",
  "auth_key",
  "auth_failed",
  "auth_login",
  "content",
  "context",
  "attachment",
  "capability",
  "invalid_request",
  "business",
])

export function isDeterministicBusinessReason(reason: BusinessReason) {
  return DETERMINISTIC_REASONS.has(reason)
}

export function isTemporaryBusinessReason(reason: BusinessReason) {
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

/** Chinese business text that is safe to show verbatim for otherwise unknown failures. */
export function preferredBusinessText(signal: ErrorSignal) {
  return signal.texts.find((text) => /[\u4e00-\u9fff]/.test(text)) ?? ""
}

export * as ErrorBusiness from "./error-business"
