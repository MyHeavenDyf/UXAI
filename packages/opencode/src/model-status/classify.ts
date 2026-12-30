import { ModelStatusReason, type ReasonCode } from "./reason"
import { ErrorBusiness } from "@opencode-ai/core/error-business"

export interface ErrorInput {
  statusCode?: number
  message?: string
  responseBody?: string
  responseHeaders?: Record<string, string>
  /** Node/undici style error code, e.g. ECONNREFUSED. */
  code?: string
  name?: string
  aborted?: boolean
  cause?: ErrorInput
}

export type Classification =
  | { kind: "ignore" }
  | { kind: "network"; reasonCode: "NETWORK_ERROR" }
  | { kind: "stream_incomplete"; reasonCode: "STREAM_INCOMPLETE" }
  | { kind: "empty_response"; reasonCode: "PROVIDER_ERROR_TRANSIENT" }
  | { kind: "client_stream"; reasonCode: "STATUS_UNKNOWN" }
  | { kind: "sdk_error"; reasonCode: "STATUS_UNKNOWN" }
  | { kind: "timeout"; reasonCode: "REQUEST_TIMEOUT" }
  | {
      kind: "definitive"
      reasonCode: ModelStatusReason.DefinitiveAccountReason | ModelStatusReason.DefinitiveModelReason
      scope: "account" | "model"
    }
  | { kind: "rate_limited"; reasonCode: "PROVIDER_RATE_LIMITED"; retryAfterMs?: number }
  | { kind: "busy"; reasonCode: "PROVIDER_BUSY" }
  | { kind: "transient"; reasonCode: "PROVIDER_ERROR_TRANSIENT" }
  | { kind: "unknown"; reasonCode: "STATUS_UNKNOWN" }

const NETWORK_CODES = new Set([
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

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"])

/** A reset is eligible for bounded Auto recovery; DNS/offline and certificate failures are not. */
export function isConnectionReset(input: ErrorInput) {
  if (input.code) return ["ECONNRESET", "UND_ERR_SOCKET", "ConnectionClosed"].includes(input.code)
  return /client network socket disconnected before secure TLS connection was established/i.test(input.message ?? "")
}

const NETWORK_MESSAGE =
  /fetch failed|failed to fetch|network[-_\s]?error|getaddrinfo|econnrefused|econnreset|enotfound|eai_again|socket hang up|connection (?:refused|reset|lost)|offline|proxy/i

const TIMEOUT_MESSAGE = /timeout|timed out|time out/i

const STREAM_INCOMPLETE_MESSAGE = /Response stream ended without a finish reason\.?/i

const EMPTY_RESPONSE_NAMES = new Set(["AI_EmptyResponseBodyError", "EmptyResponseBodyError"])
const EMPTY_RESPONSE_MESSAGE = /^(?:empty response body|response body is empty|the response body is empty)\.?$/i
const CLIENT_STREAM_MESSAGE =
  /readable\s*stream.*(?:locked|already read|consumed)|stream is locked|cannot get a reader for a locked stream|body (?:is )?(?:unusable|already consumed|stream already read)|response body (?:is )?already used/i
const SDK_PIPE_MESSAGE = /pipeThrough/i

const QUOTA_MESSAGE = /insufficient[_\s-]?quota|quota (?:exceeded|exhausted)|billing|credit balance|usage limit|freeusagelimit|account_rate_limit/i

const BUSY_MESSAGE = /overloaded|at capacity|server is busy|too many concurrent/i

/**
 * 403 / 404 only prove "this model is gone / not allowed" when the provider
 * says so. A WAF block, a region block or a wrong baseURL returns the same
 * status for every model, so without evidence we must not pin a sticky red.
 */
const MODEL_MISSING_MESSAGE =
  /model[\s\S]{0,60}?(?:not found|does not exist|doesn't exist|no such|unknown model|invalid model|not exist)|no such model/i

/** 403 只有在服务商明确说是凭据问题时才是账号级鉴权失败（裸 "Unauthorized" 太常见，不算证据）。 */
const AUTH_MESSAGE =
  /invalid[_\s-]?(?:api[_\s-]?)?key|invalid token|expired (?:api )?key|incorrect api key|api key (?:is )?(?:invalid|not valid|missing|revoked)|authentication failed|invalid authentication/i

const MODEL_ACCESS_MESSAGE =
  /(?:no|not) (?:access|permission|permitted|allowed)[\s\S]{0,60}?model|model[\s\S]{0,60}?(?:access denied|not permitted|not allowed|permission denied|forbidden)/i

const ABORT_NAMES = new Set(["AbortError", "MessageAbortedError"])

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name)
  return entry?.[1]
}

/** Parse `Retry-After` (delta seconds or HTTP date) into milliseconds. */
export function retryAfterMs(headers: Record<string, string> | undefined, now = Date.now()): number | undefined {
  const ms = header(headers, "retry-after-ms")
  if (ms) {
    const parsed = Number.parseFloat(ms)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  const value = header(headers, "retry-after")
  if (!value) return undefined
  const seconds = Number.parseFloat(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.max(0, date - now)
  return undefined
}

/**
 * Normalize an arbitrary thrown value into the fields the classifier needs.
 * Handles AI SDK `APICallError`, the internal `MessageV2` named errors
 * (`{ name, data }`), plain `Error`s and fetch/undici failures.
 */
export function extract(error: unknown): ErrorInput {
  return extractCause(error, 0, new Set())
}

function read(value: Record<string, any>, key: string) {
  try {
    return value[key]
  } catch {
    return undefined
  }
}

function extractCause(error: unknown, depth: number, seen: Set<object>): ErrorInput {
  if (error === undefined || error === null) return {}
  if (typeof error === "string") return { message: error }
  if (typeof error !== "object") return { message: String(error) }
  if (depth > 3 || seen.has(error)) return {}
  seen.add(error)
  try {
    const value = error as Record<string, any>
    const data = (() => {
      const raw = read(value, "data")
      return raw && typeof raw === "object" ? (raw as Record<string, any>) : undefined
    })()
    const rawCause = read(value, "cause") ?? (data ? read(data, "cause") : undefined)
    const cause = rawCause !== undefined && rawCause !== null ? extractCause(rawCause, depth + 1, seen) : undefined
    const name = read(value, "name")
    const aborted =
      name === "AbortError" ||
      (typeof DOMException !== "undefined" && value instanceof DOMException && name === "AbortError")
    const message = read(value, "message")
    const statusCode = read(value, "statusCode")
    const responseBody = read(value, "responseBody")
    const code = read(value, "code")
    // Only inspect this node's own structured fields; deeper causes are handled
    // by the bounded recursive extract below and must not leak upward.
    const signal = ErrorBusiness.extractErrorSignal({
      code,
      type: read(value, "type"),
      message,
      detail: read(value, "detail"),
      responseBody,
      responseHeaders: read(value, "responseHeaders"),
      metadata: read(value, "metadata"),
      data: data ? { ...data, cause: undefined } : undefined,
    })
    const structuredCode = typeof code === "string" ? code : signal.codes[0]
    return {
      name: typeof name === "string" ? name : undefined,
      message:
        typeof message === "string"
          ? message
          : data && typeof read(data, "message") === "string"
            ? read(data, "message")
            : undefined,
      statusCode:
        typeof statusCode === "number"
          ? statusCode
          : data && typeof read(data, "statusCode") === "number"
            ? read(data, "statusCode")
            : undefined,
      responseBody:
        typeof responseBody === "string"
          ? responseBody
          : data && typeof read(data, "responseBody") === "string"
            ? read(data, "responseBody")
            : undefined,
      responseHeaders: (read(value, "responseHeaders") ??
        (data ? read(data, "responseHeaders") : undefined)) as Record<string, string> | undefined,
      code: typeof code === "string" ? code : typeof cause?.code === "string" ? cause.code : structuredCode,
      aborted: aborted || ABORT_NAMES.has(String(name)),
      ...(cause ? { cause } : {}),
    }
  } catch {
    return {}
  }
}

function explicit(input: ErrorInput, now: number): Classification | undefined {
  if (input.aborted || (input.name !== undefined && ABORT_NAMES.has(input.name))) return { kind: "ignore" }

  const message = `${input.message ?? ""} ${input.responseBody ?? ""}`
  const business = ErrorBusiness.classifyBusinessError(input, { receivedAt: now })
  // Status-only evidence stays with the conservative HTTP rules below. Explicit
  // business codes or trusted business text win over a generic status.
  if (business && (business.source === "code" || business.source === "text")) {
    switch (business.reason) {
      case "auth_key":
      case "auth_login":
      case "auth_failed":
        return { kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" }
      case "quota":
      case "daily_limit":
      case "monthly_limit":
        return { kind: "definitive", reasonCode: "QUOTA_EXHAUSTED", scope: "account" }
      case "permission":
      case "model_unavailable":
      case "account_frozen":
        return { kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" }
      case "model_retired":
        return { kind: "definitive", reasonCode: "MODEL_NOT_FOUND", scope: "model" }
      case "minute_limit":
      case "hourly_limit":
      case "rate_limit":
      case "concurrency_limit":
        return {
          kind: "rate_limited",
          reasonCode: "PROVIDER_RATE_LIMITED",
          retryAfterMs: business.signal.retryAfterMs ?? retryAfterMs(input.responseHeaders, now),
        }
      case "model_maintenance":
      case "busy":
        return { kind: "busy", reasonCode: "PROVIDER_BUSY" }
      case "timeout":
        return { kind: "timeout", reasonCode: "REQUEST_TIMEOUT" }
      case "access_denied":
        // Generic 403/file/tool permission denial: keep the conservative HTTP
        // fallback below instead of marking the model or account unavailable.
        break
      case "content":
      case "context":
      case "attachment":
      case "capability":
      case "invalid_request":
      case "business":
        return { kind: "unknown", reasonCode: "STATUS_UNKNOWN" }
    }
  }
  if (input.code && NETWORK_CODES.has(input.code)) return { kind: "network", reasonCode: "NETWORK_ERROR" }
  if (input.code && TIMEOUT_CODES.has(input.code)) return { kind: "timeout", reasonCode: "REQUEST_TIMEOUT" }
  if ((input.name && EMPTY_RESPONSE_NAMES.has(input.name)) || EMPTY_RESPONSE_MESSAGE.test(input.message ?? "")) {
    return { kind: "empty_response", reasonCode: "PROVIDER_ERROR_TRANSIENT" }
  }

  switch (input.statusCode) {
    case 401:
      return { kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" }
    case 403:
      if (AUTH_MESSAGE.test(message)) return { kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" }
      if (MODEL_ACCESS_MESSAGE.test(message)) {
        return { kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" }
      }
      break
    case 404:
      if (MODEL_MISSING_MESSAGE.test(message)) {
        return { kind: "definitive", reasonCode: "MODEL_NOT_FOUND", scope: "model" }
      }
      break
    case 402:
      return { kind: "definitive", reasonCode: "QUOTA_EXHAUSTED", scope: "account" }
    case 204:
      return { kind: "empty_response", reasonCode: "PROVIDER_ERROR_TRANSIENT" }
    case 408:
    case 504:
      return { kind: "timeout", reasonCode: "REQUEST_TIMEOUT" }
    case 429:
      if (QUOTA_MESSAGE.test(message)) return { kind: "definitive", reasonCode: "QUOTA_EXHAUSTED", scope: "account" }
      return {
        kind: "rate_limited",
        reasonCode: "PROVIDER_RATE_LIMITED",
        retryAfterMs: retryAfterMs(input.responseHeaders, now),
      }
  }

  if (input.statusCode !== undefined && input.statusCode >= 500 && BUSY_MESSAGE.test(message))
    return { kind: "busy", reasonCode: "PROVIDER_BUSY" }
  if (CLIENT_STREAM_MESSAGE.test(message)) return { kind: "client_stream", reasonCode: "STATUS_UNKNOWN" }
  if (SDK_PIPE_MESSAGE.test(message)) return { kind: "sdk_error", reasonCode: "STATUS_UNKNOWN" }
  if (AUTH_MESSAGE.test(message)) return { kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" }
  if (MODEL_ACCESS_MESSAGE.test(message)) return { kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" }
  if (QUOTA_MESSAGE.test(message)) return { kind: "definitive", reasonCode: "QUOTA_EXHAUSTED", scope: "account" }
  if (BUSY_MESSAGE.test(message)) return { kind: "busy", reasonCode: "PROVIDER_BUSY" }
  if (TIMEOUT_MESSAGE.test(message)) return { kind: "timeout", reasonCode: "REQUEST_TIMEOUT" }
  if (isConnectionReset(input) || NETWORK_MESSAGE.test(message)) return { kind: "network", reasonCode: "NETWORK_ERROR" }
  if (input.cause) return explicit(input.cause, now)
  return undefined
}

function hasStreamIncomplete(input: ErrorInput): boolean {
  if (STREAM_INCOMPLETE_MESSAGE.test(`${input.message ?? ""} ${input.responseBody ?? ""}`)) return true
  return input.cause ? hasStreamIncomplete(input.cause) : false
}

function hasTransientStatus(input: ErrorInput): boolean {
  if (input.statusCode === 403 || input.statusCode === 404 || (input.statusCode !== undefined && input.statusCode >= 500))
    return true
  return input.cause ? hasTransientStatus(input.cause) : false
}

/**
 * Classify a failure. The classification drives both the health dimension
 * (does it count towards consecutive failures, is it definitive) and the
 * reason shown to the user.
 */
export function classify(input: ErrorInput, now = Date.now()): Classification {
  const resolved = explicit(input, now)
  if (resolved) return resolved
  if (hasStreamIncomplete(input)) return { kind: "stream_incomplete", reasonCode: "STREAM_INCOMPLETE" }
  if (hasTransientStatus(input)) return { kind: "transient", reasonCode: "PROVIDER_ERROR_TRANSIENT" }
  return { kind: "unknown", reasonCode: "STATUS_UNKNOWN" }
}

/** Reason codes that must never be treated as a provider failure. */
export function isLocalFailure(classification: Classification): boolean {
  return (
    classification.kind === "network" ||
    classification.kind === "ignore" ||
    classification.kind === "client_stream" ||
    classification.kind === "sdk_error"
  )
}

export type { ReasonCode }

export * as ModelStatusClassify from "./classify"
