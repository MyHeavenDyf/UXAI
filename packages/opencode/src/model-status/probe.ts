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
  | {
      kind: "healthy"
      latencyMs: number
      /** Ids advertised by `/models`; undefined when the list could not be parsed. */
      modelIds?: Set<string>
    }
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

/** Upper bound for a `/models` response we are willing to read and parse. */
const MAX_LIST_BYTES = 5 * 1024 * 1024

/**
 * Ids advertised by a `/models` response. Returns undefined when the payload
 * shape is unknown: an unreadable list proves nothing, so it must never be
 * treated as "this model does not exist".
 */
export function extractModelIds(payload: unknown): Set<string> | undefined {
  if (payload === null || typeof payload !== "object") return undefined
  const source = payload as { data?: unknown; models?: unknown }
  const items = Array.isArray(payload) ? payload : Array.isArray(source.data) ? source.data : Array.isArray(source.models) ? source.models : undefined
  if (!items) return undefined
  const ids = new Set<string>()
  for (const item of items) {
    const id = typeof item === "string" ? item : typeof (item as { id?: unknown })?.id === "string" ? (item as { id: string }).id : undefined
    if (id) ids.add(id)
  }
  // 非空列表但一个 id 都认不出来（条目用了别的字段名）：形状未知，不能当成"列表为空"。
  if (items.length > 0 && ids.size === 0) return undefined
  return ids
}

/**
 * Tolerant id match: providers may advertise the same model with a different
 * case or behind a `vendor/` prefix. `model.api.id` is the id a real call
 * sends, `model.id` is only the local key.
 */
export function isModelListed(ids: Set<string>, ...candidates: (string | undefined)[]): boolean {
  const listed = [...ids].map((id) => id.toLowerCase())
  const full = new Set(listed)
  const tails = new Set(listed.map((id) => id.slice(id.lastIndexOf("/") + 1)))
  return candidates.some((candidate) => {
    if (!candidate) return false
    const value = candidate.toLowerCase()
    return full.has(value) || tails.has(value.slice(value.lastIndexOf("/") + 1))
  })
}

async function readModelIds(response: Response): Promise<Set<string> | undefined> {
  const declared = Number(response.headers.get("content-length") ?? "")
  if (Number.isFinite(declared) && declared > MAX_LIST_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const text = await response.text().catch(() => undefined)
  if (text === undefined || text.length > MAX_LIST_BYTES) return undefined
  try {
    return extractModelIds(JSON.parse(text))
  } catch {
    return undefined
  }
}

/**
 * Perform one lightweight probe. Never sends an inference request and never
 * consumes tokens: it is a `GET /models` call with an explicit timeout.
 */
export async function probe(request: ProbeRequest, options: ProbeOptions): Promise<ProbeOutcome> {
  const fetchImpl = request.fetchImpl ?? (fetch as unknown as FetchLike)
  const now = options.now ?? Date.now
  // 延迟用单调时钟测量：系统时间跳变不能把延迟算成负数（schema 要求非负整数）。
  const startedAt = performance.now()
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt))
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  const init: RequestInit & { dispatcher?: unknown } = { method: "GET", headers: request.headers, signal }
  if (request.dispatcher) init.dispatcher = request.dispatcher
  try {
    const response = await fetchImpl(request.url, init)
    const latencyMs = elapsed()
    if (response.ok) {
      // 端点可达 ≠ 模型可用：把列表里的 id 一起带出去，由调用方按模型判定。
      return { kind: "healthy", latencyMs, modelIds: await readModelIds(response) }
    }
    const body = await response.text().catch(() => "")
    // 404 / 405 / 403 mean "this provider does not expose a model list we can
    // trust" — that is not a provider failure, so we stop probing it.
    if (response.status === 404 || response.status === 405 || response.status === 403) {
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
    // 先脱敏再截断（Redact.text 内部按脱敏后的文本截断），避免把跨边界的 token 前缀漏出去。
    return { kind: "failure", classification, latencyMs, errorMessage: Redact.text(body) }
  } catch (error) {
    if (options.signal?.aborted) return { kind: "unsupported", reason: "probe aborted" }
    const extracted = ModelStatusClassify.extract(error)
    const classification = ModelStatusClassify.classify(extracted, now())
    if (classification.kind === "ignore") return { kind: "unsupported", reason: "probe aborted" }
    return { kind: "failure", classification, latencyMs: elapsed(), errorMessage: Redact.text(extracted.message) }
  }
}

export * as ModelStatusProbe from "./probe"
