import { getAuthGeneration } from "@/utils/auth-generation"
import type { Model, Provider } from "@opencode-ai/sdk/v2/client"

type Modality = keyof Model["capabilities"]["input"]

type ApiModel = {
  id?: string
  name?: string
  family?: string
  isExternal?: boolean
  defaultDisabled?: boolean
  attachment?: boolean
  reasoning?: boolean
  temperature?: boolean
  tool_call?: boolean
  release_date?: string
  headers?: Record<string, string>
  capabilities?: Model["capabilities"]
  cost?: Model["cost"]
  status?: Model["status"]
  options?: Model["options"]
  variants?: Model["variants"]
  modalities?: {
    input?: Modality[]
    output?: Modality[]
  }
  limit?: {
    context?: number
    input?: number
    output?: number
  }
}

type ApiProvider = {
  id?: string
  name?: string
  sortOrder?: number
  api?: string
  npm?: string
  env?: string[]
  title_model?: string[]
  requires_api_key?: boolean
  reauth_after_ms?: number
  models?: Record<string, ApiModel> | ApiModel[]
}

export type ApiModels = Record<string, ApiProvider | null | undefined>
type ProviderLike = { id: string; name: string; models?: Record<string, Pick<Model, "id" | "variants">> }
const REMOVED_PROVIDER_IDS = new Set(["opencode", "bpit"])
let latestModelsApi: ApiModels | undefined
let publishedModelsSignature: string | undefined
let authRevision = 0
let inflightFetch: { key: string; promise: Promise<ApiModels> } | undefined
let inflightRefresh: { key: string; promise: Promise<ApiModels> } | undefined
const refreshModelsApiListeners = new Set<(models: ApiModels) => void | Promise<void>>()
const AUTH_HEADER_KEYS = new Set(["uiplustoken", "x-auth-token"])
type ModelsApiBridge = {
  pipelineRequest?: (
    url: string,
    method: string,
    uiplusToken: string,
    body?: unknown,
    headers?: Record<string, string>,
    timeoutMs?: number,
  ) => Promise<unknown>
}

export const MODELS_API_URL_STORAGE_KEY = "opencode.modelsApiUrl"

const DEFAULT_MODELS_API_URL = {
  beta: "",
  prod: "",
} as const

function localStorageValue(key: string) {
  if (typeof localStorage === "undefined") return ""
  return localStorage.getItem(key)?.trim() ?? ""
}

export function modelsApiToken() {
  return localStorageValue("uiplusToken")
}

export function modelsApiThirdToken() {
  if (typeof localStorage === "undefined") return ""
  try {
    const user = JSON.parse(localStorage.getItem("userInfo") ?? "") as unknown
    if (!isRecord(user) || typeof user.thirdToken !== "string") return ""
    return user.thirdToken.trim()
  } catch {
    return ""
  }
}

function w3User() {
  if (typeof localStorage === "undefined") return {}
  try {
    const user = JSON.parse(localStorage.getItem("userInfo") ?? "") as unknown
    return isRecord(user) ? user : {}
  } catch {
    return {}
  }
}

function w3Account() {
  const account = w3User().account
  return typeof account === "string" ? account.trim() : ""
}

function w3UserId() {
  const userId = w3User().userId
  return typeof userId === "string" ? userId.trim() : ""
}

function w3UserName() {
  const userName = w3User().nickName
  return typeof userName === "string" ? userName.trim() : ""
}

export function hasModelsApiToken() {
  return !!modelsApiToken()
}

function modelsApiChannel() {
  const channel = (import.meta.env as Record<string, string | undefined>).VITE_OCTO_CHANNEL
  return channel === "prod" ? "prod" : "beta"
}

function modelsApiBaseUrl() {
  const env = import.meta.env as unknown as Record<string, string | undefined>
  return (
    localStorageValue(MODELS_API_URL_STORAGE_KEY) ||
    env.VITE_OCTO_MODELS_API_URL ||
    DEFAULT_MODELS_API_URL[modelsApiChannel()]
  )
}

export function modelsApiUrl() {
  const baseURL = modelsApiBaseUrl()
  if (!baseURL) return
  const url = new URL(baseURL)
  if (url.pathname === "/") url.pathname = "/api.json"
  if (url.pathname.endsWith("/")) url.pathname = `${url.pathname}api.json`
  return url.toString()
}

export function modelsApiHeaders() {
  const token = modelsApiToken()
  const thirdToken = modelsApiThirdToken()
  const account = w3Account()
  const userId = w3UserId()
  const userName = w3UserName()
  const url = modelsApiUrl()
  const generation = getAuthGeneration()
  return {
    ...(url ? { "x-opencode-models-api-source": "http", "x-opencode-models-api-url": url } : {}),
    ...(token ? { uiplustoken: token } : {}),
    ...(thirdToken ? { "X-Auth-Token": thirdToken } : {}),
    ...(account ? { "x-opencode-w3-account": account } : {}),
    ...(userId ? { "x-opencode-w3-user-id": userId } : {}),
    // 昵称可能是中文，HTTP header 只能放 Latin-1，先 URL 编码，后端读取后解码
    ...(userName ? { "x-opencode-w3-user-name": encodeURIComponent(userName) } : {}),
    ...(generation > 0 ? { "x-opencode-auth-generation": String(generation) } : {}),
  }
}

function modelsApiBridge() {
  if (typeof window === "undefined") return undefined
  return (window as unknown as { api?: ModelsApiBridge }).api?.pipelineRequest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isApiModels(value: unknown): value is Record<string, ApiModel> | ApiModel[] {
  return isRecord(value) || Array.isArray(value)
}

function isApiProvider(value: unknown): value is ApiProvider {
  return isRecord(value) && isApiModels(value.models)
}

function parseJson(value: string) {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function apiContent(value: unknown) {
  if (!isRecord(value)) return value
  return value.content ?? value
}

function apiModels(value: unknown): ApiModels | undefined {
  const input = typeof value === "string" ? parseJson(value) : value
  if (!isRecord(input)) return
  if (!Object.keys(input).length) return {}

  const direct = Object.fromEntries(
    Object.entries(input).flatMap(([key, provider]) => {
      if (!isApiProvider(provider)) return []
      const id = typeof provider.id === "string" && provider.id ? provider.id : key
      if (REMOVED_PROVIDER_IDS.has(id)) return []
      return [[id, provider] as const]
    }),
  )
  if (Object.values(input).some(isApiProvider)) return direct

  const nested = ["content", "data", "provider", "providers", "result"].flatMap((key) => {
    const providers = apiModels(input[key])
    return providers ? [providers] : []
  })
  return nested.find((providers) => Object.keys(providers).length > 0) ?? nested[0]
}

function withThirdToken(headers: Record<string, string>, thirdToken: string) {
  return {
    ...Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== "x-auth-token")),
    ...(thirdToken ? { "X-Auth-Token": thirdToken } : {}),
  }
}

function withModelAuthHeaders(api: ApiModels, token: string, thirdToken: string): ApiModels {
  return Object.fromEntries(
    Object.entries(api).map(([providerID, provider]) => {
      if (!isApiProvider(provider)) return [providerID, provider]
      if (!provider.models) return [providerID, provider]
      return [
        providerID,
        {
          ...provider,
          models: Object.fromEntries(
            Object.entries(provider.models).map(([modelID, model]) => {
              if (!isRecord(model)) return [modelID, model]
              const item = model as ApiModel
              return [
                modelID,
                {
                  ...item,
                  headers: {
                    ...withThirdToken(item.headers ?? {}, thirdToken),
                    ...(token ? { uiplustoken: token } : {}),
                  },
                },
              ]
            }),
          ),
        },
      ]
    }),
  )
}

export function hasApiModels(api: ApiModels | undefined): api is ApiModels {
  return !!api && Object.keys(api).length > 0
}

type ModelsApiAuthSnapshot = {
  revision: number
  token: string
  thirdToken: string
  account: string
  url: string | undefined
}

function modelsApiAuthSnapshot(): ModelsApiAuthSnapshot {
  return {
    revision: authRevision,
    token: modelsApiToken(),
    thirdToken: modelsApiThirdToken(),
    account: w3Account(),
    url: modelsApiUrl(),
  }
}

function sameAuthSnapshot(a: ModelsApiAuthSnapshot, b: ModelsApiAuthSnapshot) {
  return (
    a.revision === b.revision &&
    a.token === b.token &&
    a.thirdToken === b.thirdToken &&
    a.account === b.account &&
    a.url === b.url
  )
}

export function modelsApiAuthRevision() {
  return authRevision
}

/**
 * Drops every remote model cache after logout / account switch. Local providers,
 * custom models and model visibility preferences are stored elsewhere and stay.
 */
export function invalidateModelsApiCache() {
  authRevision++
  inflightFetch = undefined
  inflightRefresh = undefined
  latestModelsApi = undefined
  publishedModelsSignature = undefined
}

async function fetchModelsApiWithSnapshot(snapshot: ModelsApiAuthSnapshot) {
  const headers: Record<string, string> = snapshot.token ? { uiplustoken: snapshot.token } : {}
  const bridge = modelsApiBridge()
  const url = snapshot.url
  if (!url) throw new Error("Models API URL is not configured")

  const data = bridge ? await bridge(url, "GET", snapshot.token, undefined, headers, 15_000) : await fetch(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  }).then((response) => {
    if (!response.ok) throw new Error(`Failed to fetch models api: ${response.status}`)
    return response.json() as Promise<unknown>
  })
  if (isRecord(data) && data.success === false) throw new Error("远端模型目录请求失败")
  const api = apiModels(apiContent(data))
  if (!api) throw new Error("远端模型目录格式无效")
  // Logout, account switch or token renewal happened while the request was in flight.
  if (!sameAuthSnapshot(snapshot, modelsApiAuthSnapshot())) {
    throw new Error("模型目录请求已过期")
  }
  return withModelAuthHeaders(api, snapshot.token, snapshot.thirdToken)
}

function authSnapshotKey(snapshot: ModelsApiAuthSnapshot) {
  return [
    snapshot.revision,
    snapshot.token,
    snapshot.thirdToken,
    snapshot.account,
    snapshot.url,
  ].join("\u0000")
}

export async function fetchModelsApi() {
  const snapshot = modelsApiAuthSnapshot()
  if (!snapshot.url) throw new Error("Models API URL is not configured")
  const key = authSnapshotKey(snapshot)
  if (inflightFetch?.key === key) return inflightFetch.promise
  const promise = fetchModelsApiWithSnapshot(snapshot).finally(() => {
    if (inflightFetch?.promise === promise) inflightFetch = undefined
  })
  inflightFetch = { key, promise }
  return promise
}

export function publishedModelsApi() {
  return latestModelsApi
}

export function registerModelsApiRefresh(listener: (models: ApiModels) => void | Promise<void>) {
  refreshModelsApiListeners.add(listener)
  return () => {
    refreshModelsApiListeners.delete(listener)
  }
}

function hashText(value: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

function withoutAuthHeaders(headers: Record<string, string> | undefined) {
  if (!headers) return headers
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !AUTH_HEADER_KEYS.has(key.toLowerCase())))
}

function authHeadersFingerprint(models: ApiModels) {
  const credentials = Object.entries(models).flatMap(([providerID, provider]) => {
    if (!isRecord(provider?.models)) return []
    return Object.entries(provider.models).flatMap(([modelID, model]) => {
      if (!isRecord(model) || !isRecord(model.headers)) return []
      return Object.entries(model.headers)
        .filter(([key]) => AUTH_HEADER_KEYS.has(key.toLowerCase()))
        .map(([key, value]) => [providerID, modelID, key.toLowerCase(), value] as const)
    })
  })
  // Do not keep plaintext credentials (uiplustoken / X-Auth-Token) in the signature.
  return hashText(JSON.stringify(credentials))
}

function modelsConfigSignature(models: ApiModels) {
  return JSON.stringify(Object.entries(models).map(([id, provider]) => {
    if (!isRecord(provider)) return [id, provider]
    const { reauth_after_ms: _, ...config } = provider
    if (!isRecord(config.models)) return [id, config]
    return [
      id,
      {
        ...config,
        models: Object.fromEntries(Object.entries(config.models).map(([modelID, model]) => [
          modelID,
          isRecord(model) && isRecord(model.headers)
            ? { ...model, headers: withoutAuthHeaders(model.headers) }
            : model,
        ])),
      },
    ]
  }))
}

function modelsSignature(models: ApiModels) {
  return `${modelsConfigSignature(models)}|${authHeadersFingerprint(models)}`
}

export async function publishModelsApi(models: ApiModels, expectedSnapshot = modelsApiAuthSnapshot()) {
  if (!sameAuthSnapshot(expectedSnapshot, modelsApiAuthSnapshot())) return false
  const signature = modelsSignature(models)
  if (signature !== publishedModelsSignature) {
    await Promise.all(Array.from(refreshModelsApiListeners, (listener) => listener(models)))
    // A failure above must leave the signature unset so the same catalog can retry.
    if (!sameAuthSnapshot(expectedSnapshot, modelsApiAuthSnapshot())) return false
    publishedModelsSignature = signature
  }
  latestModelsApi = models
  return true
}

/**
 * Singleflight for the whole refresh pipeline (fetch -> publish). Concurrent
 * callers under the same auth/url snapshot share one network request and one publish.
 */
export async function refreshModelsApi() {
  const snapshot = modelsApiAuthSnapshot()
  if (!snapshot.url) throw new Error("Models API URL is not configured")
  const key = authSnapshotKey(snapshot)
  if (inflightRefresh?.key === key) return inflightRefresh.promise
  const task = (async () => {
    const models = await fetchModelsApi()
    if (!await publishModelsApi(models, snapshot)) throw new Error("模型目录请求已过期")
    return models
  })()
  inflightRefresh = { key, promise: task }
  void task.finally(() => {
    // Only clear our own task; a logout/account switch may have already started a new one.
    if (inflightRefresh?.promise === task) inflightRefresh = undefined
  }).catch(() => {})
  return task
}

/**
 * Applies the latest same-account credentials to the already-published catalog
 * before the full catalog refresh completes. This keeps request headers fresh
 * even if the remote catalog request fails after a token renewal.
 */
export async function updateModelsApiAuth(token: string, thirdToken = modelsApiThirdToken()) {
  if (!latestModelsApi || !token) return false
  const next = withModelAuthHeaders(latestModelsApi, token, thirdToken)
  return publishModelsApi(next)
}

export async function refreshRemoteModels() {
  if (!modelsApiUrl()) return false
  await refreshModelsApi()
  return true
}

export const refreshModelsAfterLogin = refreshRemoteModels

export function modelsLocalListForProviders<TProvider extends ProviderLike & { models: Record<string, Model> }>(
  providers: TProvider[],
) {
  return providers.flatMap((provider) => Object.values(provider.models).map((model) => ({ ...model, provider })))
}

function capabilitiesFromModalities(modalities: Modality[]) {
  return {
    text: modalities.includes("text"),
    audio: modalities.includes("audio"),
    image: modalities.includes("image"),
    video: modalities.includes("video"),
    pdf: modalities.includes("pdf"),
  }
}

export function modelsApiListForProviders<TProvider extends ProviderLike>(
  api: ApiModels | undefined,
  providers: TProvider[],
) {
  if (!api) return []
  const apiProviders = new Map(
    Object.entries(api).flatMap(([key, provider]) => {
      if (!isRecord(provider)) {
        return []
      }
      return [[typeof provider.id === "string" && provider.id ? provider.id : key, provider as ApiProvider] as const]
    }),
  )

  const result = Array.from(apiProviders).flatMap(([providerID, apiProvider]) => {
    const provider = providers.find((item) => item.id === providerID)
    if (!provider) return []

    return Object.entries(isApiModels(apiProvider.models) ? apiProvider.models : {}).flatMap(([modelKey, model]) => {
      if (!isRecord(model)) {
        return []
      }
      const item = model as ApiModel
      const id = typeof item.id === "string" && item.id ? item.id : modelKey
      const variants =
        item.variants === undefined
          ? (
              provider.models?.[id] ??
              provider.models?.[modelKey] ??
              Object.values(provider.models ?? {}).find((model) => model.id === id)
            )?.variants
          : item.variants
      return [
        {
          ...item,
          id,
          providerID: provider.id,
          api: { id, url: apiProvider.api?.trim() ?? "", npm: apiProvider.npm?.trim() ?? "" },
          name: typeof item.name === "string" && item.name ? item.name : modelKey,
          family: typeof item.family === "string" ? item.family : "",
          capabilities: {
            temperature: item.temperature ?? item.capabilities?.temperature ?? false,
            reasoning: item.reasoning ?? item.capabilities?.reasoning ?? false,
            attachment: item.attachment ?? item.capabilities?.attachment ?? false,
            toolcall: item.tool_call ?? item.capabilities?.toolcall ?? false,
            input: item.modalities?.input
              ? capabilitiesFromModalities(item.modalities.input)
              : (item.capabilities?.input ?? capabilitiesFromModalities(["text"])),
            output: item.modalities?.output
              ? capabilitiesFromModalities(item.modalities.output)
              : (item.capabilities?.output ?? capabilitiesFromModalities(["text"])),
            interleaved: item.capabilities?.interleaved ?? false,
          },
          cost: item.cost ?? { input: 0, output: 0, cache: { read: 0, write: 0 } },
          limit: {
            context: item.limit?.context ?? 0,
            input: item.limit?.input,
            output: item.limit?.output ?? 0,
          },
          status: item.status ?? "active",
          options: item.options ?? {},
          headers: item.headers ?? {},
          release_date: typeof item.release_date === "string" ? item.release_date : "",
          variants:
            variants === undefined
              ? undefined
              : Object.fromEntries(
                  Object.entries(variants)
                    .filter(([, variant]) => !variant.disabled)
                    .map(([name, { disabled: _, ...options }]) => [name, options]),
                ),
          provider,
        } satisfies Model & { provider: TProvider },
      ]
    })
  })
  return result
}

export function modelsApiProviders(api: ApiModels | undefined, providers: ProviderLike[] = []): Provider[] {
  if (!api) return []
  return Object.entries(api).flatMap(([key, item]) => {
    if (!isApiProvider(item)) return []
    const id = typeof item.id === "string" && item.id ? item.id : key
    if (REMOVED_PROVIDER_IDS.has(id)) return []
    const provider = {
      id,
      name: typeof item.name === "string" && item.name ? item.name : id,
      source: "remote" as const,
      env: Array.isArray(item.env) ? item.env.filter((value): value is string => typeof value === "string") : [],
      options: {
        ...(typeof item.sortOrder === "number" && Number.isFinite(item.sortOrder) ? { sortOrder: item.sortOrder } : {}),
        ...(item.api?.trim() ? { baseURL: item.api.trim() } : {}),
        ...(item.requires_api_key === true ? { requires_api_key: true, api_key_configured: false } : {}),
      },
      ...(Array.isArray(item.title_model)
        ? {
            title_model: item.title_model
              .filter((value): value is string => typeof value === "string")
              .map((value) => value.trim())
              .filter(Boolean),
          }
        : {}),
      models: {},
    }
    return [
      {
        ...provider,
        models: Object.fromEntries(
          modelsApiListForProviders(api, [{
            ...provider,
            models: providers.find((existing) => existing.id === id)?.models ?? {},
          }]).map((model) => [model.id, { ...model, provider }]),
        ),
      },
    ]
  })
}
