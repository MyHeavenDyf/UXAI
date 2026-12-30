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
  | {
      kind: "unsupported"
      reason: string
      /** True only when the endpoint is known not to expose a model list (404 / 405). */
      terminal: boolean
    }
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
 * Id match against a `/models` listing.
 *
 * - 完整 ID 相等（大小写不敏感）才算命中。
 * - 只有当**恰好一侧**带 `vendor/` 前缀时才按尾段匹配（网关只在一边加前缀）。
 * - 两侧都带前缀且不同 → 绝不匹配：`vendor-a/model-x` 与 `vendor-b/model-x`
 *   是两个模型，尾段相同不能证明存在。
 */
export function isModelListed(ids: Set<string>, ...candidates: (string | undefined)[]): boolean {
  const listed = [...ids].map((id) => id.toLowerCase())
  const full = new Set(listed)
  const bare = new Set<string>()
  const prefixedTails = new Set<string>()
  for (const id of listed) {
    const index = id.lastIndexOf("/")
    if (index === -1) bare.add(id)
    else prefixedTails.add(id.slice(index + 1))
  }
  return candidates.some((candidate) => {
    if (!candidate) return false
    const value = candidate.toLowerCase()
    if (full.has(value)) return true
    const index = value.lastIndexOf("/")
    // 候选带前缀：只有列表里存在"无前缀的同尾段 id"才算命中。
    if (index !== -1) return bare.has(value.slice(index + 1))
    // 候选不带前缀：只有列表里存在"带前缀的同尾段 id"才算命中。
    return prefixedTails.has(value)
  })
}

/**
 * Read a `/models` body without ever buffering more than MAX_LIST_BYTES:
 * chunked responses have no trustworthy Content-Length, so the cap has to be
 * enforced while streaming.
 */
async function readModelIds(response: Response): Promise<Set<string> | undefined> {
  const declared = Number(response.headers.get("content-length") ?? "")
  if (Number.isFinite(declared) && declared > MAX_LIST_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const body = response.body
  if (!body) return undefined
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > MAX_LIST_BYTES) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return undefined
  } finally {
    reader.releaseLock?.()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return extractModelIds(JSON.parse(new TextDecoder().decode(bytes)))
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
    // 404 / 405 说明这个 provider 根本没有模型列表接口：停止探测，且可以长期缓存。
    if (response.status === 404 || response.status === 405) {
      return { kind: "unsupported", reason: `models endpoint returned ${response.status}`, terminal: true }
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
    if (response.status === 403 && classification.kind !== "definitive") {
      // 403 更常见的是「key 没有 models 列表权限」而不是鉴权失败：不能标红，
      // 也不能当成永久不支持（否则配置修好后不再重探）。
      return { kind: "unsupported", reason: "models endpoint returned 403", terminal: false }
    }
    // 先脱敏再截断（Redact.text 内部按脱敏后的文本截断），避免把跨边界的 token 前缀漏出去。
    return { kind: "failure", classification, latencyMs, errorMessage: Redact.text(body) }
  } catch (error) {
    // 取消 / 超时不是「接口不支持」：绝不能缓存为不可探测。
    if (options.signal?.aborted) return { kind: "unsupported", reason: "probe aborted", terminal: false }
    const extracted = ModelStatusClassify.extract(error)
    const classification = ModelStatusClassify.classify(extracted, now())
    if (classification.kind === "ignore") return { kind: "unsupported", reason: "probe aborted", terminal: false }
    return { kind: "failure", classification, latencyMs: elapsed(), errorMessage: Redact.text(extracted.message) }
  }
}

export * as ModelStatusProbe from "./probe"
