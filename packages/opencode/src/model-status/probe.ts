import { ModelStatusClassify, type Classification } from "./classify"
import { ModelKey } from "./key"
import { Redact } from "./redact"

export interface ProviderSummaryModel {
  id: string
  api: { id: string; url: string; npm: string }
  headers?: Record<string, string>
}

export interface ProviderSummary {
  id: string
  source: string
  key?: string
  options: Record<string, unknown>
  models: Record<string, ProviderSummaryModel>
}

export interface ProbeTarget {
  providerID: string
  providerInstanceId: string
  url: string
  headers: Record<string, string>
  npm: string
  capabilities: {
    providerStatusApi: boolean
    modelListApi: boolean
    lightweightHealthCheck: boolean
  }
}

/**
 * SDKs whose `/models` endpoint we are willing to call as a connectivity +
 * authentication probe. Everything else is left unprobed (status unknown) —
 * we never guess an endpoint we have not verified. See DECISIONS D-10.
 */
const PROBEABLE_NPM = new Set([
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

function substitute(input: string, env: Record<string, string | undefined>): string {
  return input.replace(/\$\{([^}]+)\}/g, (item, key: string) => env[key] ?? item)
}

/**
 * Resolve the probe endpoint for a provider instance, mirroring
 * `Provider.resolveSDK`: `remoteApi ?? options.baseURL ?? model.api.url`,
 * `${ENV}` substitution, `options.apiKey ?? provider.key`.
 *
 * Returns `undefined` when the provider cannot be probed safely.
 */
export function buildTarget(
  summary: ProviderSummary,
  env: Record<string, string | undefined> = process.env,
  remoteApi?: string,
): ProbeTarget | undefined {
  const model = Object.values(summary.models)[0]
  if (!model) return undefined
  const options = summary.options ?? {}
  const npm = typeof options["npm"] === "string" ? (options["npm"] as string) : model.api.npm
  if (!PROBEABLE_NPM.has(npm)) return undefined

  const configured = typeof options["baseURL"] === "string" && options["baseURL"] !== "" ? (options["baseURL"] as string) : undefined
  const base = remoteApi ?? configured ?? model.api.url
  if (!base) return undefined
  const resolved = substitute(base, env).replace(/\/+$/, "")
  if (!resolved.startsWith("http")) return undefined

  const apiKey = typeof options["apiKey"] === "string" && options["apiKey"] !== "" ? (options["apiKey"] as string) : summary.key
  if (options["requires_api_key"] === true && !apiKey) return undefined

  const headers: Record<string, string> = {}
  const configuredHeaders = options["headers"]
  if (configuredHeaders && typeof configuredHeaders === "object") {
    for (const [key, value] of Object.entries(configuredHeaders as Record<string, unknown>)) {
      if (typeof value === "string") headers[key] = value
    }
  }
  if (apiKey && !Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
    headers["Authorization"] = `Bearer ${apiKey}`
  }

  return {
    providerID: summary.id,
    providerInstanceId: ModelKey.providerInstanceId(summary.id),
    url: `${resolved}/models`,
    headers,
    npm,
    capabilities: { providerStatusApi: false, modelListApi: true, lightweightHealthCheck: false },
  }
}

export type ProbeOutcome =
  | { kind: "healthy"; latencyMs: number }
  | { kind: "unsupported"; reason: string }
  | { kind: "failure"; classification: Classification; latencyMs?: number; errorMessage?: string }

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface ProbeOptions {
  timeoutMs: number
  fetchImpl?: FetchLike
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
export async function probe(target: ProbeTarget, options: ProbeOptions): Promise<ProbeOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const started = now()
  try {
    const response = await fetchImpl(target.url, {
      method: "GET",
      headers: target.headers,
      signal: AbortSignal.timeout(options.timeoutMs),
    })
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
    const extracted = ModelStatusClassify.extract(error)
    const classification = ModelStatusClassify.classify(extracted, now())
    if (classification.kind === "ignore") return { kind: "unsupported", reason: "probe aborted" }
    return { kind: "failure", classification, latencyMs: now() - started, errorMessage: Redact.text(extracted.message) }
  }
}

export * as ModelStatusProbe from "./probe"
