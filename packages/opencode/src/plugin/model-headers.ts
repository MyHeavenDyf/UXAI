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
// 最近一次请求携带的登录身份，供模型用量上报读取（account/userId/userName）。
let identity: { account?: string; userId?: string; userName?: string } | undefined

export function modelsApiIdentity() {
  return identity
}

export function modelsApiGeneration() {
  return generation
}

/** Read-only authorization snapshot. Never triggers a Models API request. */
export function modelsApiCatalogCached() {
  return cache && cache.expires > Date.now() ? cache.api : undefined
}

type ModelsApiConfig = { source: "http" | "local"; url?: string; token?: string; thirdToken?: string; account?: string }

function sameConfig(previous: ModelsApiConfig | undefined, next: ModelsApiConfig) {
  return (
    previous !== undefined &&
    previous.source === next.source &&
    previous.url === next.url &&
    previous.token === next.token &&
    previous.thirdToken === next.thirdToken &&
    previous.account === next.account
  )
}

function applyModelsApiConfig(next: ModelsApiConfig) {
  const previous = modelsApi
  // 完全相同的配置必须幂等：不推进代次、不清缓存，避免 Watchdog 误判断点在生成。
  if (sameConfig(previous, next)) {
    modelsApi = next
    return
  }
  const sameService = previous !== undefined && previous.source === next.source && previous.url === next.url
  const sameAccount = sameService && !!previous.account && previous.account === next.account
  // 同账号、同服务的正常 Token 续期不中断在途请求；账号、服务或其它凭证变化仍立即失效。
  const tokenRenewed = sameAccount && !!previous.token && !!next.token && previous.token !== next.token
  const onlyTokenChanged =
    tokenRenewed &&
    previous.thirdToken === next.thirdToken &&
    previous.account === next.account
  if (!onlyTokenChanged) {
    cache = undefined
    failureUntil = 0
    generation++
  }
  modelsApi = next
}

export function configureModelsApi(input: { source?: string; url?: string; token?: string; thirdToken?: string; account?: string }) {
  const source = input.source === "local" ? "local" : "http"
  if (source === "local") {
    applyModelsApiConfig({ source, token: input.token, thirdToken: input.thirdToken, account: input.account })
    return
  }
  if (!input.url) {
    applyModelsApiConfig({ source, token: input.token, thirdToken: input.thirdToken, account: input.account })
    return
  }
  try {
    const url = new URL(input.url)
    if (url.protocol !== "http:" && url.protocol !== "https:") return
    applyModelsApiConfig({
      source,
      url: url.toString(),
      token: input.token,
      thirdToken: input.thirdToken,
      account: input.account,
    })
  } catch {}
}

export function authGenerationFromHeaders(headers: Record<string, string | undefined>) {
  const value = headers["x-opencode-auth-generation"]?.trim()
  return value || undefined
}

export function abortGenerationFromHeaders(headers: Record<string, string | undefined>) {
  const value = headers["x-opencode-abort-generation"]?.trim()
  return value || undefined
}

export function requestAccount(headers: Record<string, string | undefined>) {
  const value = headers["x-opencode-w3-account"]?.trim()
  return value || undefined
}

function requestUserId(headers: Record<string, string | undefined>) {
  const value = headers["x-opencode-w3-user-id"]?.trim()
  return value || undefined
}

// app 端对昵称做了 URL 编码（HTTP header 不能直接放中文），这里解码还原。
function requestUserName(headers: Record<string, string | undefined>) {
  const value = headers["x-opencode-w3-user-name"]?.trim()
  if (!value) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function configureModelsApiHeaders(headers: Record<string, string | undefined>) {
  const account = requestAccount(headers)
  const userId = requestUserId(headers)
  const userName = requestUserName(headers)
  identity = account || userId || userName ? { account, userId, userName } : undefined
  if (!headers["x-opencode-models-api-source"] && !headers["x-opencode-models-api-url"]) return
  configureModelsApi({
    source: headers["x-opencode-models-api-source"],
    url: headers["x-opencode-models-api-url"],
    token: headers.uiplustoken,
    thirdToken: headers["x-auth-token"],
    account,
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

function parseModelsApiCatalog(value: unknown): Record<string, unknown> | undefined {
  const input = parseJson(value)
  if (!isRecord(input)) return undefined
  if (
    "error" in input &&
    !["content", "data", "provider", "providers", "result"].some((key) => key in input)
  )
    return undefined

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

  const wrappers = ["content", "data", "provider", "providers", "result"]
  const hasWrapper = wrappers.some((key) => key in input)
  if ("error" in input) return undefined
  if ("code" in input) {
    const code = input.code
    if (String(code) !== "0" && String(code) !== "200") return undefined
  }
  // 只有空对象或明确识别出的包装结构才代表合法空目录；
  // 未知对象（例如 {code:500,message:"unavailable"} 或 data:{unexpected:true}）视为异常响应。
  if (!hasWrapper && Object.keys(input).length > 0) return undefined

  for (const key of wrappers) {
    if (!(key in input)) continue
    const nested = parseModelsApiCatalog(input[key])
    if (nested === undefined) return undefined
    if (Object.keys(nested).length > 0) return nested
  }
  return {}
}

export type ModelsApiParseResult =
  | { kind: "valid"; catalog: Record<string, unknown> }
  | { kind: "explicit_empty"; catalog: Record<string, unknown> }
  | { kind: "invalid" }

export function parseModelsApiResult(value: unknown): ModelsApiParseResult {
  const catalog = parseModelsApiCatalog(value)
  if (catalog === undefined) return { kind: "invalid" }
  if (Object.keys(catalog).length > 0) return { kind: "valid", catalog }
  return { kind: "explicit_empty", catalog }
}

export function parseModelsApi(value: unknown): Record<string, unknown> {
  const result = parseModelsApiResult(value)
  return result.kind === "invalid" ? {} : result.catalog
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
      const api = response.ok ? parseModelsApiCatalog(await response.json()) : undefined
      if (requestGeneration !== generation) {
        log.debug("models-api:stale-generation", { generation: requestGeneration })
        return undefined
      }
      if (!response.ok) {
        failureUntil = Date.now() + failureBackoff()
        log.warn("models-api:http-error", { status: response.status, failureBackoffMs: failureBackoff() })
        return undefined
      }
      if (api === undefined) {
        failureUntil = Date.now() + failureBackoff()
        log.warn("models-api:invalid-response", {
          durationMs: Date.now() - startedAt,
          failureBackoffMs: failureBackoff(),
        })
        return undefined
      }
      cache = { api, expires: Date.now() + CACHE_DURATION }
      failureUntil = 0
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

function modelRequestBodyFields(isExternal?: boolean) {
  return {
    isExternal: isExternal ?? false,
    ...(modelsApi?.account ? { w3Account: modelsApi.account } : {}),
  }
}

export function modelRequestBody(body: unknown, isExternal?: boolean) {
  if (!isRecord(body)) return body
  return { ...body, ...modelRequestBodyFields(isExternal) }
}

/** Fields injected into the model request body; cheap enough to log without parsing the body. */
export function modelRequestBodyMetadata(isExternal?: boolean) {
  return modelRequestBodyFields(isExternal)
}

/**
 * Injects the same top-level fields as `modelRequestBody` into an already serialized JSON
 * request body without a full `JSON.parse` + `JSON.stringify` round trip: long sessions send
 * multi-MB bodies and the round trip runs on the main thread for every fetch.
 *
 * Trade-off: the fast path is a string splice, so it only applies to a plain JSON object that
 * does not already mention the injected keys. Anything else (non-object body, body that already
 * carries `isExternal` / `w3Account`) falls back to the parse round trip so the "injected fields
 * override existing ones" semantics stay identical. A non-string body is returned untouched and
 * an unparsable body never throws out of here — callers keep their try/catch tolerance.
 */
export function modelRequestBodyString(body: string, isExternal?: boolean) {
  if (typeof body !== "string") return body
  const start = body.search(/\S/)
  const close = body.lastIndexOf("}")
  if (start === -1 || body[start] !== "{" || close <= start) return body
  if (body.includes('"isExternal"') || body.includes('"w3Account"')) {
    return JSON.stringify(modelRequestBody(JSON.parse(body), isExternal))
  }
  const head = body.slice(0, close)
  const fields = JSON.stringify(modelRequestBodyFields(isExternal)).slice(1, -1)
  return head + (head.trimEnd().endsWith("{") ? "" : ",") + fields + body.slice(close)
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
