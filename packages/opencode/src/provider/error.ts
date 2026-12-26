import { APICallError } from "ai"
import { ModelStatusClassify, type ErrorInput } from "@/model-status/classify"
import { Redact } from "@/model-status/redact"
import { parseRetryAfterAt } from "@opencode-ai/core/error-business"
import { STATUS_CODES } from "http"
import { iife } from "@/util/iife"
import type { ProviderID } from "./schema"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "provider" })

export const RESPONSE_PROCESSING_FAILED_EVENT = "provider.response_processing_failed"
export const RESPONSE_PROCESSING_FAILURE_MESSAGE = "Failed to process successful response"

export type ResponseFailureCategory =
  | "empty_response"
  | "connection_reset"
  | "client_stream"
  | "sdk_error"
  | "timeout"
  | "unknown"

export type ResponseFailure = {
  category: ResponseFailureCategory
  extracted: ErrorInput
  classification: ModelStatusClassify.Classification
}

export type CauseSummary = {
  name?: string
  message?: string
  code?: string
}

export type ResponseDiagnosticContext = {
  sessionID?: string
  messageID?: string
  requestID?: string
  fetchSeq?: number
  providerID?: string
  modelID?: string
  routingMode?: string
  attempt?: number
  statusCode?: number
  contentType?: string
  contentLength?: string
  bodyPresent?: boolean
  bodyUsed?: boolean
  bodyLocked?: boolean
  firstChunkReceived?: boolean
  receivedBytes?: number
  elapsedMs?: number
  recoveryDecision?: string
}

/**
 * Keep the upstream/provider text intact. For the AI SDK's generic wrapper
 * message, surface the real underlying cause text instead of inventing a
 * user-facing translation.
 */
export function responseFailureUserMessage(error: unknown, fallback?: string) {
  try {
    const extracted = ModelStatusClassify.extract(error)
    if (extracted.message && extracted.message !== RESPONSE_PROCESSING_FAILURE_MESSAGE) return extracted.message
    if (extracted.cause?.message) return extracted.cause.message
    return fallback ?? extracted.message ?? "Unknown error"
  } catch {
    return fallback ?? "Unknown error"
  }
}

export function isResponseFailureRecoverable(category: ResponseFailureCategory) {
  return category === "empty_response" || category === "connection_reset" || category === "timeout"
}

const FAILURE_CATEGORIES = new Set<ResponseFailureCategory>([
  "empty_response",
  "connection_reset",
  "client_stream",
  "sdk_error",
  "timeout",
  "unknown",
])

function metadataCategory(error: unknown): ResponseFailureCategory | undefined {
  if (!error || typeof error !== "object") return undefined
  try {
    const value = error as { data?: { metadata?: Record<string, unknown> }; metadata?: Record<string, unknown> }
    const metadata = value.data?.metadata ?? value.metadata
    const category = metadata?.failureCategory
    if (typeof category === "string" && FAILURE_CATEGORIES.has(category as ResponseFailureCategory)) {
      return category as ResponseFailureCategory
    }
  } catch {}
  return undefined
}

function firstCode(input: ErrorInput | undefined): string | undefined {
  if (!input) return undefined
  if (typeof input.code === "string" && input.code) return input.code
  return firstCode(input.cause)
}

export function causeSummary(error: unknown): CauseSummary | undefined {
  try {
    const cause = ModelStatusClassify.extract(error).cause
    if (!cause) return undefined
    const message = cause.message === undefined ? undefined : Redact.text(cause.message)
    const code = firstCode(cause)
    if (!cause.name && !message && !code) return undefined
    return {
      ...(cause.name ? { name: cause.name } : {}),
      ...(message ? { message } : {}),
      ...(code ? { code } : {}),
    }
  } catch {
    return undefined
  }
}

/**
 * Detect only response-body handling failures. Ordinary HTTP/provider errors keep
 * their existing classification, retry and user-facing message.
 */
export function responseProcessingFailure(error: unknown): ResponseFailure | undefined {
  try {
    const known = metadataCategory(error)
    const extracted = ModelStatusClassify.extract(error)
    const classification = ModelStatusClassify.classify(extracted)
    if (classification.kind === "stream_incomplete") return undefined
    const wrapper = extracted.message === RESPONSE_PROCESSING_FAILURE_MESSAGE
    const direct =
      classification.kind === "empty_response" ||
      classification.kind === "client_stream" ||
      classification.kind === "sdk_error"
    if (!known && !wrapper && !direct) return undefined
    const category: ResponseFailureCategory =
      known ??
      (classification.kind === "empty_response"
        ? "empty_response"
        : classification.kind === "client_stream"
          ? "client_stream"
          : classification.kind === "sdk_error"
            ? "sdk_error"
            : classification.kind === "network" && ModelStatusClassify.isConnectionReset(extracted)
              ? "connection_reset"
              : classification.kind === "timeout"
                ? "timeout"
                : "unknown")
    return { category, extracted, classification }
  } catch {
    return undefined
  }
}

export function isResponseProcessingFailure(error: unknown) {
  return responseProcessingFailure(error) !== undefined
}

export function responseFailureCategory(error: unknown) {
  return responseProcessingFailure(error)?.category
}

function failureMetadata(error: unknown, failure: ResponseFailure): Record<string, string> {
  const metadata: Record<string, string> = {}
  const cause = causeSummary(error)
  if (cause?.name) metadata.causeName = cause.name
  if (cause?.message) metadata.causeMessage = cause.message
  if (cause?.code) metadata.causeCode = cause.code
  if (failure.extracted.name) metadata.errorName = failure.extracted.name
  const errorMessage = Redact.text(failure.extracted.message)
  if (errorMessage) metadata.errorMessage = errorMessage
  metadata.failureCategory = failure.category
  return metadata
}

export function responseFailureMetadata(error: unknown): Record<string, string> | undefined {
  const failure = responseProcessingFailure(error)
  if (!failure) return undefined
  return failureMetadata(error, failure)
}

function causeMetadata(error: unknown): Record<string, string> | undefined {
  const cause = causeSummary(error)
  if (!cause) return undefined
  const metadata: Record<string, string> = {}
  if (cause.name) metadata.causeName = cause.name
  if (cause.message) metadata.causeMessage = cause.message
  if (cause.code) metadata.causeCode = cause.code
  return metadata
}

/** Build a bounded, redacted diagnostic payload without reading the response body. */
export function responseProcessingDiagnostic(
  error: unknown,
  context: ResponseDiagnosticContext = {},
): Record<string, unknown> | undefined {
  try {
    const failure = responseProcessingFailure(error)
    if (!failure) return undefined
    const extracted = failure.extracted
    const cause = causeSummary(error)
    const headers = extracted.responseHeaders
    const header = (name: string) => {
      if (!headers) return undefined
      return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]
    }
    const payload: Record<string, unknown> = {}
    const add = (key: string, value: unknown) => {
      if (value !== undefined && value !== null && value !== "") payload[key] = value
    }
    add("sessionID", context.sessionID)
    add("messageID", context.messageID)
    add("requestID", context.requestID)
    add("fetchSeq", context.fetchSeq)
    add("providerID", context.providerID)
    add("modelID", context.modelID)
    add("routingMode", context.routingMode)
    add("attempt", context.attempt)
    add("statusCode", context.statusCode ?? extracted.statusCode)
    add("contentType", context.contentType ?? header("content-type"))
    add("contentLength", context.contentLength ?? header("content-length"))
    add(
      "bodyPresent",
      context.bodyPresent ?? (extracted.responseBody !== undefined ? true : undefined),
    )
    add("bodyUsed", context.bodyUsed)
    add("bodyLocked", context.bodyLocked)
    add("firstChunkReceived", context.firstChunkReceived)
    add("receivedBytes", context.receivedBytes)
    add("elapsedMs", context.elapsedMs)
    add("errorName", extracted.name)
    add("errorMessage", Redact.text(extracted.message))
    add("causeName", cause?.name)
    add("causeMessage", cause?.message)
    add("causeCode", cause?.code)
    add("failureCategory", failure.category)
    add("recoveryDecision", context.recoveryDecision)
    return payload
  } catch {
    return undefined
  }
}

const loggedFailures = new WeakSet<object>()

export function logResponseProcessingFailure(error: unknown, context: ResponseDiagnosticContext = {}) {
  try {
    if (!responseProcessingFailure(error)) return
    if (error && typeof error === "object") {
      if (loggedFailures.has(error)) return
      loggedFailures.add(error)
    }
    const payload = responseProcessingDiagnostic(error, context)
    if (!payload) return
    log.error(RESPONSE_PROCESSING_FAILED_EVENT, payload)
  } catch {
    // Diagnostics must never replace the original error.
  }
}

/** One classification source for Provider, session errors and model status. */
export function isStreamIncomplete(error: unknown) {
  return ModelStatusClassify.classify(ModelStatusClassify.extract(error)).kind === "stream_incomplete"
}

/** Cancellation may be nested in a provider wrapper (e.g. 503 -> AbortError). */
export function isCancelled(error: unknown) {
  return ModelStatusClassify.classify(ModelStatusClassify.extract(error)).kind === "ignore"
}

// Adapted from overflow detection patterns in:
// https://github.com/badlogic/pi-mono/blob/main/packages/ai/src/utils/overflow.ts
const OVERFLOW_PATTERNS = [
  /prompt is too long/i, // Anthropic
  /input is too long for requested model/i, // Amazon Bedrock
  /exceeds the context window/i, // OpenAI (Completions + Responses API message text)
  /input token count.*exceeds the maximum/i, // Google (Gemini)
  /maximum prompt length is \d+/i, // xAI (Grok)
  /reduce the length of the messages/i, // Groq
  /maximum context length is \d+ tokens/i, // OpenRouter, DeepSeek, vLLM
  /maximum input length is \d+ tokens/i, // OpenAI-compatible gateways
  /exceeds the limit of \d+/i, // GitHub Copilot
  /exceeds the available context size/i, // llama.cpp server
  /greater than the context length/i, // LM Studio
  /context window exceeds limit/i, // MiniMax
  /exceeded model token limit/i, // Kimi For Coding, Moonshot
  /context[_ ]length[_ ]exceeded/i, // Generic fallback
  /request entity too large/i, // HTTP 413
  /context length is only \d+ tokens/i, // vLLM
  /input length.*exceeds.*context length/i, // vLLM
  /prompt too long; exceeded (?:max )?context length/i, // Ollama explicit overflow error
  /too large for model with \d+ maximum context length/i, // Mistral
  /model_context_window_exceeded/i, // z.ai non-standard finish_reason surfaced as error text
]

function isOpenAiErrorRetryable(e: APICallError) {
  const status = e.statusCode
  if (!status) return e.isRetryable
  // openai sometimes returns 404 for models that are actually available
  return status === 404 || e.isRetryable
}

// Providers not reliably handled in this function:
// - z.ai: can accept overflow silently (needs token-count/context-window checks)
function isOverflow(message: string) {
  if (OVERFLOW_PATTERNS.some((p) => p.test(message))) return true

  // Providers/status patterns handled outside of regex list:
  // - Cerebras: often returns "400 (no body)" / "413 (no body)"
  // - Mistral: often returns "400 (no body)" / "413 (no body)"
  return /^4(00|13)\s*(status code)?\s*\(no body\)/i.test(message)
}

function message(providerID: ProviderID, e: APICallError) {
  return iife(() => {
    const msg = e.message
    if (e.responseBody) {
      const body = json(e.responseBody)
      const errMsg =
        body?.data?.error?.message ??
        body?.error?.message ??
        body?.data?.message ??
        body?.message ??
        body?.data?.error?.detail ??
        body?.error?.detail ??
        body?.data?.error ??
        body?.error
      if (typeof errMsg === "string" && errMsg.trim()) return errMsg
      if (/^\s*<!doctype|^\s*<html/i.test(e.responseBody)) return e.responseBody
    }

    if (msg === "") {
      if (e.responseBody) return e.responseBody
      if (e.statusCode) {
        const err = STATUS_CODES[e.statusCode]
        if (err) return err
      }
      return "Unknown error"
    }

    if (!e.responseBody) return msg
    if (e.statusCode && msg === STATUS_CODES[e.statusCode]) return e.responseBody
    return msg
  }).trim()
}

function json(input: unknown) {
  if (typeof input === "string") {
    try {
      const result = JSON.parse(input)
      if (result && typeof result === "object") return result
      return undefined
    } catch {
      return undefined
    }
  }
  if (typeof input === "object" && input !== null) {
    return input
  }
  return undefined
}

export type ParsedStreamError =
  | {
      type: "context_overflow"
      message: string
      responseBody: string
    }
  | {
      type: "api_error"
      message: string
      isRetryable: boolean
      responseBody: string
    }

export function parseStreamError(input: unknown): ParsedStreamError | undefined {
  const raw = json(input)
  const body = typeof raw?.message === "string" ? (json(raw.message) ?? raw) : raw
  if (!body) return

  const responseBody = JSON.stringify(body)
  if (body.type !== "error") return
  const streamError = body?.data?.error && typeof body.data.error === "object" ? body.data.error : body?.error
  const upstream =
    (typeof streamError?.message === "string" && streamError.message.length > 0 && streamError.message) ||
    (typeof body?.data?.error === "string" && body.data.error.length > 0 && body.data.error) ||
    (typeof body?.message === "string" && body.message.length > 0 && body.message) ||
    undefined

  if (typeof streamError?.message === "string" && isOverflow(streamError.message)) {
    return {
      type: "context_overflow",
      message: streamError.message,
      responseBody,
    }
  }

  switch (streamError?.code) {
    case "context_length_exceeded":
      return {
        type: "context_overflow",
        message: upstream ?? "Input exceeds context window of this model",
        responseBody,
      }
    case "insufficient_quota":
      return {
        type: "api_error",
        message: upstream ?? "Quota exceeded. Check your plan and billing details.",
        isRetryable: false,
        responseBody,
      }
    case "usage_not_included":
      return {
        type: "api_error",
        message: upstream ?? "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.",
        isRetryable: false,
        responseBody,
      }
    case "invalid_prompt":
      return {
        type: "api_error",
        message: upstream ?? "Invalid prompt.",
        isRetryable: false,
        responseBody,
      }
    case "server_is_overloaded":
    case "server_error":
      return {
        type: "api_error",
        message: upstream ?? "Server error.",
        isRetryable: true,
        responseBody,
      }
  }
}

export type ParsedAPICallError =
  | {
      type: "context_overflow"
      message: string
      responseBody?: string
    }
  | {
      type: "api_error"
      message: string
      statusCode?: number
      isRetryable: boolean
      responseHeaders?: Record<string, string>
      responseBody?: string
      metadata?: Record<string, string>
    }

export function parseAPICallError(input: { providerID: ProviderID; error: APICallError }): ParsedAPICallError {
  const m = message(input.providerID, input.error)
  const body = json(input.error.responseBody)
  if (isOverflow(m) || input.error.statusCode === 413 || body?.error?.code === "context_length_exceeded") {
    return {
      type: "context_overflow",
      message: m,
      responseBody: input.error.responseBody,
    }
  }

  const retryAt = parseRetryAfterAt(input.error.responseHeaders)
  const failure = responseProcessingFailure(input.error)
  if (failure) {
    const metadata = {
      ...(input.error.url ? { url: Redact.url(input.error.url) } : {}),
      ...failureMetadata(input.error, failure),
      ...(retryAt !== undefined ? { retryAt: String(retryAt) } : {}),
    }
    return {
      type: "api_error",
      message: responseFailureUserMessage(input.error, m),
      statusCode: input.error.statusCode,
      isRetryable: isResponseFailureRecoverable(failure.category),
      responseHeaders: input.error.responseHeaders,
      responseBody: input.error.responseBody,
      metadata,
    }
  }

  const cause = causeMetadata(input.error)
  const metadata = {
    ...(input.error.url ? { url: Redact.url(input.error.url) } : {}),
    ...(cause ?? {}),
    ...(retryAt !== undefined ? { retryAt: String(retryAt) } : {}),
  }
  return {
    type: "api_error",
    message: m,
    statusCode: input.error.statusCode,
    isRetryable: input.providerID.startsWith("openai") ? isOpenAiErrorRetryable(input.error) : input.error.isRetryable,
    responseHeaders: input.error.responseHeaders,
    responseBody: input.error.responseBody,
    metadata: Object.keys(metadata).length ? metadata : undefined,
  }
}

export * as ProviderError from "./error"
