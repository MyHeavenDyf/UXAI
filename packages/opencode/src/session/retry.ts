import type { NamedError } from "@opencode-ai/core/util/error"
import { Cause, Clock, Duration, Effect, Schedule } from "effect"
import { MessageV2 } from "./message-v2"
import { SessionRecovery } from "./recovery"
import { RECOVERY_STATUS_DELAY_MS } from "@opencode-ai/core/recovery"
import { ErrorBusiness, parseMetadataRetryAt, parseRetryAfterAt } from "@opencode-ai/core/error-business"
import { ModelStatusClassify } from "@/model-status/classify"
import { iife } from "@/util/iife"
import { isRecord } from "@/util/record"

export type Err = ReturnType<NamedError["toObject"]>

export const GO_UPSELL_MESSAGE = "Free usage exceeded, subscribe to Go"
export const GO_UPSELL_URL = "https://opencode.ai/go"
export type RetryReason = "free_tier_limit" | "account_rate_limit" | (string & {})

export type Retryable = {
  message: string
  action?: {
    reason: RetryReason
    provider: string
    title: string
    message: string
    label: string
    link?: string
  }
}

export const RETRY_INITIAL_DELAY = 500
export const SECOND_RETRY_DELAY = 1_500
export const RETRY_BACKOFF_FACTOR = 2
export const RETRY_JITTER_FACTOR = 0.2
export const MAX_CUMULATIVE_BACKOFF_MS = 10_000
export { RECOVERY_STATUS_DELAY_MS }
export const RETRY_MAX_DELAY_NO_HEADERS = MAX_CUMULATIVE_BACKOFF_MS
export const RETRY_MAX_DELAY = 2_147_483_647 // max 32-bit signed integer for setTimeout
export const RETRY_MAX_RETRIES = 2
/** Stream-incomplete retries are bounded separately; they recover once and then stop. */
export const STREAM_INCOMPLETE_MAX_RETRIES = 1
/** 空成功响应的恢复次数与流不完整共享总预算，但单独限制为额外一次。 */
export const EMPTY_RESPONSE_MAX_RETRIES = 1
/** 手动前台高峰期重试：累计退避上限 60 秒，只给一次额外发送机会。 */
export const MANUAL_PEAK_MAX_CUMULATIVE_BACKOFF_MS = 60_000
export const MANUAL_PEAK_MIN_DELAY_MS = 8_000
export const MANUAL_PEAK_MAX_DELAY_MS = 12_000
export const MANUAL_PEAK_JITTER_MAX_MS = 2_000

const RETRYABLE_MESSAGE_PATTERNS = [
  /rate increased too quickly|rate limit|rate-limit|rate_limit|too many requests/i,
  /overloaded|system cpu overloaded|service unavailable|service_unavailable|service-unavailable|temporarily unavailable|temporarily at capacity/i,
  /terminated|fetch failed|failed to fetch|network[-_\s]error|upstream connect|connection error|connection refused|connection lost|socket connection was closed|socket hang up|reset before headers|getaddrinfo|enotfound|eai_again|econnrefused|econnreset|etimedout/i,
  /^timeout$|\b(?:request|response|connection|network|stream|read) (?:timeout|timed out|time out)\b/i,
  /try your request again|retry your request|resource exhausted|resource_exhausted/i,
  /\btry again (?:later|in\b)|\b(?:currently|temporarily) at capacity\b/i,
]

function cap(ms: number) {
  return Math.min(ms, RETRY_MAX_DELAY)
}

function scheduledDelay(attempt: number, random: number) {
  const base = attempt <= 1 ? RETRY_INITIAL_DELAY : SECOND_RETRY_DELAY
  return Math.ceil(base + base * RETRY_JITTER_FACTOR * random)
}

type RetryError = {
  data?: { responseHeaders?: Record<string, string>; metadata?: Record<string, unknown> }
  responseHeaders?: Record<string, string>
  metadata?: Record<string, unknown>
}

function serverWaitMs(error: RetryError | undefined) {
  if (!error) return undefined
  const now = Date.now()
  const meta = error.data?.metadata ?? error.metadata
  const recorded = parseMetadataRetryAt(meta, now)
  if (recorded.retryAt !== undefined) return cap(Math.max(0, recorded.retryAt - now))
  const headers = error.data?.responseHeaders ?? error.responseHeaders
  const at = parseRetryAfterAt(headers, now)
  if (at !== undefined && at >= now) return cap(at - now)
  return undefined
}

export function delay(attempt: number, error?: RetryError, random = Math.random()) {
  const server = serverWaitMs(error)
  if (server !== undefined) return server
  return cap(Math.min(scheduledDelay(attempt, random), RETRY_MAX_DELAY_NO_HEADERS))
}

export function retryable(error: Err, provider: string) {
  // context overflow and cancellation errors should not be retried
  if (MessageV2.ContextOverflowError.isInstance(error)) return undefined
  if (MessageV2.AbortedError.isInstance(error)) return undefined
  if (MessageV2.StreamIncompleteError.isInstance(error)) return { message: error.data.message }
  if (MessageV2.APIError.isInstance(error)) {
    const classification = ModelStatusClassify.classify(ModelStatusClassify.extract(error))
    if (
      classification.kind === "definitive" ||
      classification.kind === "ignore" ||
      classification.kind === "client_stream" ||
      classification.kind === "sdk_error"
    )
      return undefined
    if (SessionRecovery.maxExtraRetries(error) <= 0) return undefined
    if (error.data.responseBody?.includes("FreeUsageLimitError")) {
      return {
        message: GO_UPSELL_MESSAGE,
        action: {
          reason: "free_tier_limit",
          provider,
          title: "Free limit reached",
          message: "Subscribe to OpenCode Go for reliable access to the best open-source models for $10/month.",
          label: "subscribe",
          link: GO_UPSELL_URL,
        },
      }
    }
    if (error.data.responseBody?.includes("GoUsageLimitError")) {
      const body = parseJSON(error.data.responseBody)
      const workspace = str(body?.metadata?.workspace)
      const limitName = str(body?.metadata?.limitName)
      const retryAfter = num(error.data.responseHeaders?.["retry-after"])
      const resetIn = iife(() => {
        if (retryAfter === undefined) return ""
        const seconds = Math.max(0, Math.ceil(retryAfter))
        const days = Math.floor(seconds / 86_400)
        const hours = Math.floor((seconds % 86_400) / 3_600)
        const minutes = Math.ceil((seconds % 3_600) / 60)
        const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`

        if (days > 0) return hours > 0 ? `${unit(days, "day")} ${unit(hours, "hour")}` : unit(days, "day")
        if (hours > 0) return minutes > 0 ? `${unit(hours, "hour")} ${unit(minutes, "minute")}` : unit(hours, "hour")
        return minutes > 0 ? unit(minutes, "minute") : "less than a minute"
      })

      const message = `${limitName ? `${limitName} usage limit` : "Usage limit"} reached. It will reset in ${resetIn}. To continue using this model now, enable usage from your available balance`

      const link = `https://opencode.ai/workspace/${workspace}/go`
      return {
        message: `${message} - ${link}`,
        action: {
          reason: "account_rate_limit",
          provider,
          title: "Go limit reached",
          message,
          label: "open settings",
          link,
        },
      }
    }
    return { message: error.data.message.includes("Overloaded") ? "Provider is overloaded" : error.data.message }
  }

  const message = isRecord(error.data) ? error.data.message : undefined
  if (typeof message !== "string") return undefined
  const lower = message.toLowerCase()
  if (lower.includes("too_many_requests")) return { message: "Too Many Requests" }
  if (lower.includes("exhausted") || lower.includes("unavailable")) return { message: "Provider is overloaded" }
  if (matchesRetryableMessage(message)) return { message }
  return undefined
}

function matchesRetryableMessage(value: unknown) {
  return typeof value === "string" && RETRYABLE_MESSAGE_PATTERNS.some((pattern) => pattern.test(value))
}

function str(value: unknown) {
  if (value === undefined || value === null) return ""
  return String(value)
}

function num(value: unknown) {
  const parsed = Number.parseFloat(str(value))
  if (Number.isNaN(parsed)) return undefined
  return parsed
}

function parseJSON(value: unknown) {
  return iife(() => {
    try {
      if (typeof value !== "string") return undefined
      return JSON.parse(value)
    } catch {
      return undefined
    }
  })
}

function manualPeakKind(error: Err): "server" | "busy" | "timeout" | undefined {
  const classification = ModelStatusClassify.classify(ModelStatusClassify.extract(error))
  const business = ErrorBusiness.classifyBusinessError(error)
  const server = serverWaitMs(error)
  const rateLimited =
    classification.kind === "rate_limited" ||
    business?.reason === "rate_limit" ||
    business?.reason === "minute_limit" ||
    business?.reason === "hourly_limit"
  const busy =
    classification.kind === "busy" ||
    business?.reason === "busy" ||
    business?.reason === "concurrency_limit"
  const timeout = classification.kind === "timeout"
  if (server !== undefined && (rateLimited || busy || timeout)) return "server"
  if (timeout) return "timeout"
  if (busy) return "busy"
  return undefined
}

export function policy(opts: {
  provider: string
  disabled?: boolean
  manualInteractive?: boolean
  random?: () => number
  parse: (error: unknown) => Err
  canRetry?: (input: { error: unknown; parsed: Err; attempt: number }) => boolean
  set: (input: { attempt: number; message: string; action?: Retryable["action"]; next: number }) => Effect.Effect<void>
}) {
  let waitedMs = 0
  let manualRetries = 0
  let manualPeakUsed = false
  const random = opts.random ?? Math.random
  const manual = opts.manualInteractive === true
  return Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<unknown>) => {
      if (opts.disabled) return Cause.done(meta.attempt)
      const error = opts.parse(meta.input)
      const retry = retryable(error, opts.provider)
      if (!retry) return Cause.done(meta.attempt)
      if (opts.canRetry && !opts.canRetry({ error: meta.input, parsed: error, attempt: meta.attempt }))
        return Cause.done(meta.attempt)
      if (manual && manualPeakUsed) return Cause.done(meta.attempt)
      const limit = Math.min(RETRY_MAX_RETRIES, SessionRecovery.maxExtraRetries(error))
      if (meta.attempt > limit) return Cause.done(meta.attempt)
      const peak = manual && manualRetries === 0 && meta.attempt === 1 ? manualPeakKind(error) : undefined
      let wait: number
      if (peak === "server") {
        const server = serverWaitMs(error)
        if (server === undefined || server > MANUAL_PEAK_MAX_CUMULATIVE_BACKOFF_MS) return Cause.done(meta.attempt)
        const remaining = MANUAL_PEAK_MAX_CUMULATIVE_BACKOFF_MS - waitedMs - server
        if (remaining < 0) return Cause.done(meta.attempt)
        const jitter = remaining > 0 ? Math.floor(Math.min(MANUAL_PEAK_JITTER_MAX_MS, remaining) * random()) : 0
        wait = server + jitter
        if (waitedMs + wait > MANUAL_PEAK_MAX_CUMULATIVE_BACKOFF_MS) return Cause.done(meta.attempt)
      } else if (peak === "busy" || peak === "timeout") {
        wait = MANUAL_PEAK_MIN_DELAY_MS + Math.floor(random() * (MANUAL_PEAK_MAX_DELAY_MS - MANUAL_PEAK_MIN_DELAY_MS))
        if (waitedMs + wait > MANUAL_PEAK_MAX_CUMULATIVE_BACKOFF_MS) return Cause.done(meta.attempt)
      } else {
        wait = delay(meta.attempt, MessageV2.APIError.isInstance(error) ? error : undefined, random())
        if (waitedMs + wait > MAX_CUMULATIVE_BACKOFF_MS) return Cause.done(meta.attempt)
      }
      waitedMs += wait
      if (manual) manualRetries += 1
      if (peak) manualPeakUsed = true
      return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        yield* opts.set({
          attempt: meta.attempt,
          message: retry.message,
          action: retry.action,
          next: now + wait,
        })
        return [meta.attempt, Duration.millis(wait)] as [number, Duration.Duration]
      })
    }),
  )
}

/** 自动续写等待：服务端要求超过 60 秒则不自动等待；无服务端时间时错开 8～12 秒。 */
export function continuationDelay(error: Err, random = Math.random) {
  const server = serverWaitMs(error)
  if (server !== undefined) {
    if (server > MANUAL_PEAK_MAX_CUMULATIVE_BACKOFF_MS) return undefined
    return server
  }
  return MANUAL_PEAK_MIN_DELAY_MS + Math.floor(random() * (MANUAL_PEAK_MAX_DELAY_MS - MANUAL_PEAK_MIN_DELAY_MS))
}

export * as SessionRetry from "./retry"
