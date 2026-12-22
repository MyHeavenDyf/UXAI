import type { Hooks, PluginInput } from "@opencode-ai/plugin"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "models-api" })

const CACHE_DURATION = 60_000
const REQUEST_TIMEOUT = 10_000
const FAILURE_BACKOFF = 15_000

function requestTimeout() {
  const configured = Number(process.env.OPENCODE_MODELS_API_TIMEOUT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : REQUEST_TIMEOUT
}

function failureBackoff() {
  const configured = Number(process.env.OPENCODE_MODELS_API_FAILURE_BACKOFF_MS)
  return Number.isFinite(configured) && configured >= 0 ? configured : FAILURE_BACKOFF
}

export function redactModelsApiUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.username) url.username = "***"
    if (url.password) url.password = "***"
    if (url.search) url.search = "?***"
    url.hash = ""
    return url.toString()
  } catch {
    return "<invalid-url>"
  }
}
const REMOVED_PROVIDER_IDS = new Set(["opencode", "bpit"])
let modelsApi: { source: "http" | "local"; url?: string; token?: string; thirdToken?: string; account?: string } | undefined
let cache: { api: Record<string, unknown>; expires: number } | undefined
let loading: { generation: number; promise: Promise<Record<string, unknown> | undefined> } | undefined
// 配置代次：配置变化后，旧请求的响应不得写入 cache 或覆盖新 Provider 数据。
let generation = 0
let failureUntil = 0

export function modelsApiGeneration() {
  return generation
}

/** Read-only authorization snapshot. Never triggers a Models API request. */
export function modelsApiCatalogCached() {
  return cache && cache.expires > Date.now() ? cache.api : undefined
}

export function configureModelsApi(input: { source?: string; url?: string; token?: string; thirdToken?: string; account?: string }) {
  // [octo:diag] 目录配置入口:确认 models-api URL 是否到达 sidecar(用户机
  // 供应商缺失排查——目录不进来=内网供应商全部消失)。
  // 双通道:console.log→stdout(桌面捕获进日志;stderr 不被捕获),Log→日志文件
  console.log("[octo:diag] models-api configured", JSON.stringify({ source: input.source, url: input.url, hasToken: !!input.token, t: Date.now() }))
  const source = input.source === "local" ? "local" : "http"
  if (source === "local") {
    cache = undefined
    failureUntil = 0
    generation++
    modelsApi = { source, token: input.token, thirdToken: input.thirdToken, account: input.account }
    return
  }
  if (!input.url) {
    cache = undefined
    failureUntil = 0
    generation++
    modelsApi = { source, token: input.token, thirdToken: input.thirdToken, account: input.account }
    return
  }
  try {
    const url = new URL(input.url)
    if (url.protocol !== "http:" && url.protocol !== "https:") return
    const next = { source, url: url.toString(), token: input.token, thirdToken: input.thirdToken, account: input.account } as const
    if (
      modelsApi?.source !== next.source ||
      modelsApi.url !== next.url ||
      modelsApi.token !== next.token ||
      modelsApi.thirdToken !== next.thirdToken ||
      modelsApi.account !== next.account
    ) {
      cache = undefined
      failureUntil = 0
      generation++
    }
    modelsApi = next
  } catch {}
}

export function configureModelsApiHeaders(headers: Record<string, string | undefined>) {
  if (!headers["x-opencode-models-api-source"] && !headers["x-opencode-models-api-url"]) return
  configureModelsApi({
    source: headers["x-opencode-models-api-source"],
    url: headers["x-opencode-models-api-url"],
    token: headers.uiplustoken,
    thirdToken: headers["x-auth-token"],
    account: headers["x-opencode-w3-account"],
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function readHeaders(value: unknown) {
  if (!isRecord(value)) return
  const headers = value.headers
  if (!isRecord(headers)) return
  return Object.fromEntries(
    Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
}

function withThirdToken(headers: Record<string, string> | undefined, thirdToken: string | undefined) {
  return {
    ...Object.fromEntries(Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() !== "x-auth-token")),
    ...(thirdToken ? { "X-Auth-Token": thirdToken } : {}),
  }
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function normalizeModels(value: unknown) {
  const entries = Array.isArray(value)
    ? value.flatMap((model) => (isRecord(model) && typeof model.id === "string" ? [[model.id, model] as const] : []))
    : isRecord(value)
      ? Object.entries(value)
      : []

  return Object.fromEntries(
    entries.flatMap(([key, model]) => {
      if (!isRecord(model)) return []
      const id = typeof model.id === "string" && model.id ? model.id : key
      const limit = isRecord(model.limit) ? model.limit : {}
      return [
        [
          id,
          {
            ...model,
            id,
            name: typeof model.name === "string" && model.name ? model.name : id,
            release_date: typeof model.release_date === "string" ? model.release_date : "",
            attachment: model.attachment === true,
            reasoning: model.reasoning === true,
            temperature: model.temperature === true,
            tool_call: model.tool_call !== false,
            limit: {
              ...limit,
              context: typeof limit.context === "number" ? limit.context : 0,
              output: typeof limit.output === "number" ? limit.output : 0,
            },
          },
        ] as const,
      ]
    }),
  )
}

export function parseModelsApi(value: unknown): Record<string, unknown> {
  const input = parseJson(value)
  if (!isRecord(input)) return {}

  const direct = Object.fromEntries(
    Object.entries(input).flatMap(([key, provider]) => {
      if (!isRecord(provider) || (!isRecord(provider.models) && !Array.isArray(provider.models))) return []
      const id = typeof provider.id === "string" && provider.id ? provider.id : key
      if (REMOVED_PROVIDER_IDS.has(id)) return []
      return [
        [
          id,
          {
            ...provider,
            id,
            sortOrder:
              typeof provider.sortOrder === "number" && Number.isFinite(provider.sortOrder)
                ? provider.sortOrder
                : undefined,
            name: typeof provider.name === "string" && provider.name ? provider.name : id,
            env: Array.isArray(provider.env)
              ? provider.env.filter((item): item is string => typeof item === "string")
              : [],
            models: normalizeModels(provider.models),
          },
        ] as const,
      ]
    }),
  )
  if (Object.keys(direct).length > 0) return direct

  return (
    ["content", "data", "provider", "providers", "result"]
      .map((key) => parseModelsApi(input[key]))
      .find((providers) => Object.keys(providers).length > 0) ?? {}
  )
}

async function loadApi() {
  if (!modelsApi || modelsApi.source !== "http" || !modelsApi.url) return
  if (cache && cache.expires > Date.now()) {
    log.debug("models-api:cache-hit", { remainingMs: cache.expires - Date.now() })
    return cache.api
  }
  if (failureUntil > Date.now()) {
    log.debug("models-api:failure-backoff", { remainingMs: failureUntil - Date.now() })
    return
  }
  const requestGeneration = generation
  if (loading && loading.generation === requestGeneration) {
    log.debug("models-api:inflight", { generation: requestGeneration })
    return loading.promise
  }

  const startedAt = Date.now()
  const timeoutMs = requestTimeout()
  log.debug("models-api:request", {
    url: redactModelsApiUrl(modelsApi.url),
    timeoutMs,
    generation: requestGeneration,
  })
  const promise = fetch(modelsApi.url, {
    headers: modelsApi.token ? { uiplustoken: modelsApi.token } : {},
    signal: AbortSignal.timeout(timeoutMs),
  })
    .then(async (response) => {
      const api = response.ok ? parseModelsApi(await response.json()) : undefined
      if (requestGeneration !== generation) {
        log.debug("models-api:stale-generation", { generation: requestGeneration })
        return undefined
      }
      if (!response.ok) {
        failureUntil = Date.now() + failureBackoff()
        log.warn("models-api:http-error", { status: response.status, failureBackoffMs: failureBackoff() })
        return undefined
      }
      if (api) {
        cache = { api, expires: Date.now() + CACHE_DURATION }
        failureUntil = 0
      }
      return api
    })
    .catch((error) => {
      if (requestGeneration === generation) failureUntil = Date.now() + failureBackoff()
      log.warn("models-api:request-failed", { durationMs: Date.now() - startedAt, error: String(error) })
      return undefined
    })
    .finally(() => {
      if (loading?.promise === promise) loading = undefined
    })
  loading = { generation: requestGeneration, promise }
  const api = await promise
  if (requestGeneration !== generation) return undefined
  if (api) {
    log.debug("models-api:loaded", {
      durationMs: Date.now() - startedAt,
      providers: Object.keys(api).length,
      generation: requestGeneration,
    })
  } else {
    log.warn("models-api:no-data", { durationMs: Date.now() - startedAt })
  }
  return api
}

export function modelsApiCatalog() {
  return loadApi()
}

function readProviderUrl(api: Record<string, unknown> | undefined, providerID: string) {
  const provider = api?.[providerID]
  if (!isRecord(provider)) return
  if (typeof provider.api !== "string") return
  return provider.api.trim() || undefined
}

export async function modelsApiProviderUrl(providerID: string) {
  return readProviderUrl(await loadApi(), providerID)
}

// 首条消息链路不等待远程 Models API：仅使用已就绪的缓存，未命中时触发后台刷新，
// 本次解析退回 model.api.url 等本地配置。
export function modelsApiProviderUrlCached(providerID: string) {
  if (!cache) {
    void loadApi()
    return
  }
  return readProviderUrl(cache.api, providerID)
}

function findApiModel(api: Record<string, unknown>, providerID: string, modelID: string, apiID: string) {
  const provider = api[providerID]
  if (!isRecord(provider) || !isRecord(provider.models)) return
  const direct = provider.models[modelID] ?? provider.models[apiID]
  if (direct) return direct
  return Object.values(provider.models).find((model) => isRecord(model) && model.id === apiID)
}

export function modelRequestBody(body: unknown, isExternal?: boolean) {
  if (!isRecord(body)) return body
  return {
    ...body,
    isExternal: isExternal ?? false,
    ...(modelsApi?.account ? { w3Account: modelsApi.account } : {}),
  }
}

export async function ModelHeadersPlugin(_input: PluginInput): Promise<Hooks> {
  return {
    "chat.headers": async (input, output) => {
      const api = await loadApi()
      if (modelsApi?.thirdToken && input.model.headers) {
        Object.keys(input.model.headers)
          .filter((key) => key.toLowerCase() === "x-auth-token")
          .forEach((key) => delete input.model.headers[key])
      }
      Object.assign(
        output.headers,
        withThirdToken(
          api ? readHeaders(findApiModel(api, input.model.providerID, input.model.id, input.model.api.id)) : undefined,
          modelsApi?.thirdToken,
        ),
        modelsApi?.token ? { uiplustoken: modelsApi.token } : {},
      )
    },
  }
}
