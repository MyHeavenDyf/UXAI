import { ModelStatusClassify, type Classification } from "./classify"
import { Redact } from "./redact"

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/**
 * SDKs whose `/models` endpoint we are willing to call as a connectivity +
 * authentication probe. Everything else is left unprobed (status unknown) —
 * we never guess an endpoint we have not verified.
 */
export const PROBEABLE_NPM: ReadonlySet<string> = new Set([
  "@ai-sdk/openai-compatible",
  "@ai-sdk/openai",
  "@openrouter/ai-sdk-provider",
  "@ai-sdk/xai",
  "@ai-sdk/mistral",
  "@ai-sdk/groq",
  "@ai-sdk/deepinfra",
  "@ai-sdk/cerebras",
  "@ai-sdk/togetherai",
  "@ai-sdk/perplexity",
  "@ai-sdk/alibaba",
  "venice-ai-sdk-provider",
])

/**
 * A probe request resolved by `Provider.probeEndpoint`, i.e. exactly the
 * endpoint / headers / fetch / dispatcher a real model call would use.
 */
export interface ProbeRequest {
  url: string
  headers: Record<string, string>
  fetchImpl?: FetchLike
  dispatcher?: unknown
}

export type ProbeOutcome =
  | { kind: "healthy"; latencyMs: number }
  | { kind: "unsupported"; reason: string }
  | { kind: "failure"; classification: Classification; latencyMs?: number; errorMessage?: string }

export interface ProbeOptions {
  timeoutMs: number
  /** Caller-owned cancellation (instance disposal, manual abort). */
  signal?: AbortSignal
  now?: () => number
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {}
  headers.forEach((value, key) => {
    record[key] = value
  })
  return record
}

/**
 * Perform one lightweight probe. Never sends an inference request and never
 * consumes tokens: it is a `GET /models` call with an explicit timeout.
 */
export async function probe(request: ProbeRequest, options: ProbeOptions): Promise<ProbeOutcome> {
  const fetchImpl = request.fetchImpl ?? (fetch as unknown as FetchLike)
  const now = options.now ?? Date.now
  const started = now()
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  const init: RequestInit & { dispatcher?: unknown } = { method: "GET", headers: request.headers, signal }
  if (request.dispatcher) init.dispatcher = request.dispatcher
  try {
    const response = await fetchImpl(request.url, init)
    const latencyMs = now() - started
    if (response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return { kind: "healthy", latencyMs }
    }
    const body = await response.text().catch(() => "")
    // 404 / 405 / 403 mean "this provider does not expose a model list we can
    // trust" — that is not a provider failure, so we stop probing it.
    if (response.status === 404 || response.status === 405 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      return { kind: "unsupported", reason: `models endpoint returned ${response.status}` }
    }
    const classification = ModelStatusClassify.classify(
      {
        statusCode: response.status,
        message: response.statusText,
        responseBody: body,
        responseHeaders: headersToRecord(response.headers),
      },
      now(),
    )
    return { kind: "failure", classification, latencyMs, errorMessage: Redact.text(body.slice(0, 500)) }
  } catch (error) {
    if (options.signal?.aborted) return { kind: "unsupported", reason: "probe aborted" }
    const extracted = ModelStatusClassify.extract(error)
    const classification = ModelStatusClassify.classify(extracted, now())
    if (classification.kind === "ignore") return { kind: "unsupported", reason: "probe aborted" }
    return { kind: "failure", classification, latencyMs: now() - started, errorMessage: Redact.text(extracted.message) }
  }
}

export * as ModelStatusProbe from "./probe"
