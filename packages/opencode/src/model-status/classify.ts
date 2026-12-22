import { ModelStatusReason, type ReasonCode } from "./reason"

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

function extractCause(error: unknown, depth: number, seen: Set<object>): ErrorInput {
  if (!error || typeof error !== "object") return { message: String(error) }
  if (depth > 5 || seen.has(error)) return {}
  seen.add(error)
  const value = error as Record<string, any>
  const data = (value.data && typeof value.data === "object" ? value.data : undefined) as Record<string, any> | undefined
  const rawCause =
    value.cause && typeof value.cause === "object"
      ? value.cause
      : data?.cause && typeof data.cause === "object"
        ? data.cause
        : undefined
  const cause = rawCause ? extractCause(rawCause, depth + 1, seen) : undefined
  const aborted =
    value.name === "AbortError" ||
    (typeof DOMException !== "undefined" && value instanceof DOMException && value.name === "AbortError")
  return {
    name: typeof value.name === "string" ? value.name : undefined,
    message: typeof value.message === "string" ? value.message : typeof data?.message === "string" ? data.message : undefined,
    statusCode: typeof value.statusCode === "number" ? value.statusCode : typeof data?.statusCode === "number" ? data.statusCode : undefined,
    responseBody:
      typeof value.responseBody === "string" ? value.responseBody : typeof data?.responseBody === "string" ? data.responseBody : undefined,
    responseHeaders: (value.responseHeaders ?? data?.responseHeaders) as Record<string, string> | undefined,
    code: typeof value.code === "string" ? value.code : typeof cause?.code === "string" ? cause.code : undefined,
    aborted: aborted || ABORT_NAMES.has(String(value.name)),
    ...(cause ? { cause } : {}),
  }
}

function explicit(input: ErrorInput, now: number): Classification | undefined {
  if (input.aborted || (input.name !== undefined && ABORT_NAMES.has(input.name))) return { kind: "ignore" }

  const message = `${input.message ?? ""} ${input.responseBody ?? ""}`
  if (input.code && NETWORK_CODES.has(input.code)) return { kind: "network", reasonCode: "NETWORK_ERROR" }
  if (input.code && TIMEOUT_CODES.has(input.code)) return { kind: "timeout", reasonCode: "REQUEST_TIMEOUT" }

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
  return classification.kind === "network" || classification.kind === "ignore"
}

export type { ReasonCode }

export * as ModelStatusClassify from "./classify"
