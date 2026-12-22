import type { NamedError } from "@opencode-ai/core/util/error"
import { Cause, Clock, Duration, Effect, Schedule } from "effect"
import { MessageV2 } from "./message-v2"
import { SessionRecovery } from "./recovery"
import { RECOVERY_STATUS_DELAY_MS } from "@opencode-ai/core/recovery"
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

function readHeader(headers: Record<string, string> | undefined, name: string) {
  if (!headers) return undefined
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]
}

export function delay(
  attempt: number,
  error?: {
    data?: { responseHeaders?: Record<string, string>; metadata?: Record<string, unknown> }
    responseHeaders?: Record<string, string>
    metadata?: Record<string, unknown>
  },
  random = Math.random(),
) {
  if (error) {
    const meta = error.data?.metadata ?? error.metadata
    const recorded = meta?.retryAt
    if (typeof recorded === "number" && Number.isFinite(recorded)) {
      return cap(Math.max(0, recorded - Date.now()))
    }
    if (typeof recorded === "string" && recorded.trim()) {
      const parsed = Number.parseFloat(recorded)
      if (Number.isFinite(parsed)) return cap(Math.max(0, parsed - Date.now()))
      const date = Date.parse(recorded)
      if (Number.isFinite(date)) return cap(Math.max(0, date - Date.now()))
    }
    const headers = error.data?.responseHeaders ?? error.responseHeaders
    if (headers) {
      const retryAfterMs = readHeader(headers, "retry-after-ms")
      if (retryAfterMs) {
        const parsedMs = Number.parseFloat(retryAfterMs)
        if (!Number.isNaN(parsedMs)) return cap(parsedMs)
      }

      const retryAfter = readHeader(headers, "retry-after")
      if (retryAfter) {
        const parsedSeconds = Number.parseFloat(retryAfter)
        if (!Number.isNaN(parsedSeconds)) return cap(Math.ceil(parsedSeconds * 1000))
        const parsed = Date.parse(retryAfter) - Date.now()
        if (!Number.isNaN(parsed) && parsed > 0) return cap(Math.ceil(parsed))
      }
    }
  }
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

export function policy(opts: {
  provider: string
  disabled?: boolean
  parse: (error: unknown) => Err
  canRetry?: (input: { error: unknown; parsed: Err; attempt: number }) => boolean
  set: (input: { attempt: number; message: string; action?: Retryable["action"]; next: number }) => Effect.Effect<void>
}) {
  let waitedMs = 0
  return Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<unknown>) => {
      if (opts.disabled) return Cause.done(meta.attempt)
      const error = opts.parse(meta.input)
      const retry = retryable(error, opts.provider)
      if (!retry) return Cause.done(meta.attempt)
      if (opts.canRetry && !opts.canRetry({ error: meta.input, parsed: error, attempt: meta.attempt }))
        return Cause.done(meta.attempt)
      const limit = Math.min(RETRY_MAX_RETRIES, SessionRecovery.maxExtraRetries(error))
      if (meta.attempt > limit) return Cause.done(meta.attempt)
      const wait = delay(meta.attempt, MessageV2.APIError.isInstance(error) ? error : undefined)
      if (waitedMs + wait > MAX_CUMULATIVE_BACKOFF_MS) return Cause.done(meta.attempt)
      waitedMs += wait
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

export * as SessionRetry from "./retry"
