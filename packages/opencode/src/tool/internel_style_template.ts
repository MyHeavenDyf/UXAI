const METHOD = "POST"
const DEFAULT_TIMEOUT_MS = 120_000
const STYLE_TEMPLATE_SAVE_FALLBACK = "保存失败，请检查网络"
const STYLE_TEMPLATE_READ_FALLBACK = "读取失败，请检查网络"

type ImportMetaWithEnv = ImportMeta & {
  env?: {
    OCTO_CHANNEL?: string
  }
}
type InternalStyleTemplateEndpointPreset = {
  styleDescriptionGenUrl: string
  styleTemplatePublishUrl: string
  styleTemplateListUrl: string
  styleTemplateDetailUrl: string
  styleTemplateUserSearchUrl: string
}

const LOCAL_STYLE_TEMPLATE_ENDPOINTS = {
  styleDescriptionGenUrl: "http://localhost:3000/style_description_gen",
  styleTemplatePublishUrl: "http://localhost:3000/image_template",
  styleTemplateListUrl: "http://localhost:3000/image_template",
  styleTemplateDetailUrl: "http://localhost:3000/image_template",
  styleTemplateUserSearchUrl: "http://localhost:3000/users/search",
} satisfies InternalStyleTemplateEndpointPreset

const BETA_STYLE_TEMPLATE_ENDPOINTS = {
  styleDescriptionGenUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/image_template/style_description",
  styleTemplatePublishUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/image_template",
  styleTemplateListUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/image_template",
  styleTemplateDetailUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/image_template",
  styleTemplateUserSearchUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/userServer/users/search",
} satisfies InternalStyleTemplateEndpointPreset

const PROD_STYLE_TEMPLATE_ENDPOINTS = {
  styleDescriptionGenUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/image_template/style_description",
  styleTemplatePublishUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/image_template",
  styleTemplateListUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/image_template",
  styleTemplateDetailUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/image_template",
  styleTemplateUserSearchUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/userServer/users/search",
} satisfies InternalStyleTemplateEndpointPreset

const DEFAULT_USER_IDX = ""

export type StudioStyleDimensionId =
  | "tonal"
  | "composition"
  | "volume"
  | "surface"
  | "color"
  | "linework"
  | "shape_structure"
  | "role_design"
  | "lettering"
  | "post_processing"

export type StyleDescriptionGenRequest = {
  style_keywords: string
  style_images: Array<{ url: string }>
  style_dimensions: StudioStyleDimensionId[]
}

export type StyleDescriptionGenStreamEvent = {
  type: string
  content?: string
}

export type StyleTemplateBusinessResponse = {
  resp_code?: number
  resp_msg?: string
  result?: unknown
}

type TemplateUploadImage = {
  url: string
}

type StyleTemplatePublishBaseRequest = {
  allowed_user_ids: string | null
  creator_user_id: string
  example_images: ReadonlyArray<TemplateUploadImage>
  permission_type: "all_users" | "specified_users"
  prompt_setting: "required" | "optional" | "not_supported"
  reference_image_count: 0 | 1 | 2 | 3
  reference_image_setting: "fixed" | "optional" | "not_supported"
  template_type: "extract_style" | "preset_recipe"
  title: string
  usage_instructions: string
}

type StyleTemplateDescription = {
  overview: string
} & Partial<Record<StudioStyleDimensionId, string>>

export type StyleTemplatePublishRequest =
  | (StyleTemplatePublishBaseRequest & {
    template_type: "extract_style"
    style_description: StyleTemplateDescription
    style_images: ReadonlyArray<TemplateUploadImage>
    style_keywords: string
  })
  | (StyleTemplatePublishBaseRequest & {
    template_type: "preset_recipe"
    fixed_reference_images: ReadonlyArray<TemplateUploadImage>
    play_description: string
  })

export type StyleTemplateUpdatePayload = StyleTemplatePublishRequest & {
  idx: number
}

export type StyleTemplateUpdateRequest = {
  user_id: string
  template: StyleTemplateUpdatePayload
}

export type StyleTemplateDeleteRequest = {
  template_id: number
  user_id: string
}

export type StyleTemplateListRequest = {
  user_id: string
  only_public: 0 | 1
  page: number
  page_size: 20
}

export type StyleTemplateDetailRequest = {
  template_id: string | number
  user_id: string
}

export type StyleTemplateListItem = StyleTemplatePublishRequest & {
  idx: number
}

export type StyleTemplateListResult = {
  data: StyleTemplateListItem[]
  total: number
}

export type StyleTemplateUserSearchRequest = {
  query: string
  size: 3
}

export type StyleTemplateUserSearchItem = {
  user_id: string
  person_notes_cn?: string
  account: string
  dept1?: string
}

type StyleTemplateUserSearchBusinessResponse = {
  code?: number
  data?: unknown
  message?: string
}

function octoChannel() {
  const channel = (import.meta as ImportMetaWithEnv).env?.OCTO_CHANNEL ?? process.env.OCTO_CHANNEL ?? "prod"
  if (channel === "prod") return "prod"
  if (channel === "local") return "local"
  return "beta"
}

function internalStyleTemplateEndpoints() {
  const channel = octoChannel()
  if (channel === "prod") return PROD_STYLE_TEMPLATE_ENDPOINTS
  if (channel === "beta") return BETA_STYLE_TEMPLATE_ENDPOINTS
  return LOCAL_STYLE_TEMPLATE_ENDPOINTS
}

const DEFAULT_STYLE_DESCRIPTION_GEN = internalStyleTemplateEndpoints().styleDescriptionGenUrl
const DEFAULT_STYLE_TEMPLATE_PUBLISH = internalStyleTemplateEndpoints().styleTemplatePublishUrl
const DEFAULT_STYLE_TEMPLATE_LIST = internalStyleTemplateEndpoints().styleTemplateListUrl
const DEFAULT_STYLE_TEMPLATE_DETAIL = internalStyleTemplateEndpoints().styleTemplateDetailUrl
const DEFAULT_STYLE_TEMPLATE_USER_SEARCH = internalStyleTemplateEndpoints().styleTemplateUserSearchUrl

function env(name: string) {
  return process.env[name]
}

function normalizeTemplateUserID(value: string) {
  if (value.slice(1, 3) !== "wx") return value
  return `${value.slice(0, 1)}WX${value.slice(3)}`
}

function internalStyleTemplateHeaders(input: { accept?: string } = {}) {
  return {
    "content-type": "application/json",
    accept: input.accept ?? "application/json",
    ...(env("IMAGE_API_TOKEN") ? { authorization: `Bearer ${env("IMAGE_API_TOKEN")}` } : {}),
    ...(env("IMAGE_API_COOKIE") ? { cookie: env("IMAGE_API_COOKIE") } : {}),
    ...(env("IMAGE_API_CLIENT_ID") ? { "x-client-id": env("IMAGE_API_CLIENT_ID") } : {}),
    ...(env("IMAGE_API_CLIENT_SECRET") ? { "x-client-secret": env("IMAGE_API_CLIENT_SECRET") } : {}),
  }
}

function describeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  const code = error && typeof error === "object" && "code" in error
    ? (error as { code?: unknown }).code
    : undefined
  const path = error && typeof error === "object" && "path" in error
    ? (error as { path?: unknown }).path
    : undefined
  const cause = error && typeof error === "object" && "cause" in error
    ? (error as { cause?: unknown }).cause
    : undefined
  return [
    message,
    code ? `code=${String(code)}` : undefined,
    path ? `path=${String(path)}` : undefined,
    cause ? `cause=${cause instanceof Error ? cause.message : String(cause)}` : undefined,
  ]
    .filter((item): item is string => Boolean(item))
    .join("; ")
}

function parseJson(text: string) {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`style_template returned non-JSON response:\n${text}`)
  }
}

function parseBusinessResponse(text: string, action: string, fallbackMessage?: string): StyleTemplateBusinessResponse {
  const json = (() => {
    try {
      return JSON.parse(text) as StyleTemplateBusinessResponse
    } catch {
      if (fallbackMessage) throw new Error(fallbackMessage)
      return parseJson(text) as StyleTemplateBusinessResponse
    }
  })()
  if (json.resp_code === 200) return json
  if (fallbackMessage) throw new Error(json.resp_msg?.trim() || fallbackMessage)
  throw new Error(
    [
      `${action} returned business failure.`,
      `resp_code=${json.resp_code ?? ""}`,
      `resp_msg=${json.resp_msg ?? ""}`,
      `body=${JSON.stringify(json, null, 2)}`,
    ].join("\n"),
  )
}

function styleTemplateMutationError(text: string) {
  try {
    const response = JSON.parse(text) as StyleTemplateBusinessResponse
    return new Error(response.resp_msg?.trim() || STYLE_TEMPLATE_SAVE_FALLBACK)
  } catch {
    return new Error(STYLE_TEMPLATE_SAVE_FALLBACK)
  }
}

function styleTemplateReadError(text: string) {
  try {
    const response = JSON.parse(text) as StyleTemplateBusinessResponse
    return new Error(response.resp_msg?.trim() || STYLE_TEMPLATE_READ_FALLBACK)
  } catch {
    return new Error(STYLE_TEMPLATE_READ_FALLBACK)
  }
}

function parseUserSearchBusinessResponse(text: string): StyleTemplateUserSearchBusinessResponse {
  const json = parseJson(text) as StyleTemplateUserSearchBusinessResponse
  if (json.code === 200) return json
  throw new Error(
    [
      "style_template_user_search returned business failure.",
      `code=${json.code ?? ""}`,
      `message=${json.message ?? ""}`,
      `body=${JSON.stringify(json, null, 2)}`,
    ].join("\n"),
  )
}

function parseStyleDescriptionStreamEvent(data: string): StyleDescriptionGenStreamEvent {
  const parsed = (() => {
    try {
      return JSON.parse(data) as unknown
    } catch {
      throw new Error(`style_description_gen returned non-JSON event:\n${data}`)
    }
  })()
  if (!parsed || typeof parsed !== "object" || !("type" in parsed) || typeof parsed.type !== "string") {
    throw new Error(`style_description_gen returned invalid event:\n${data}`)
  }
  return {
    type: parsed.type,
    content: "content" in parsed && typeof parsed.content === "string" ? parsed.content : "",
  }
}

function sseDataBlocks(buffer: string) {
  const normalized = buffer.replaceAll("\r\n", "\n")
  const parts = normalized.split("\n\n")
  return {
    blocks: parts.slice(0, -1),
    rest: parts.at(-1) ?? "",
  }
}

function sseData(block: string) {
  return block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
}

async function readStyleDescriptionEventStream(
  body: ReadableStream<Uint8Array>,
  handlers: {
    onEvent: (event: StyleDescriptionGenStreamEvent) => void | Promise<void>
    signal?: AbortSignal
  },
) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  while (!handlers.signal?.aborted) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    const blocks = sseDataBlocks(buffer)
    buffer = blocks.rest
    for (const block of blocks.blocks) {
      const data = sseData(block)
      if (data) await handlers.onEvent(parseStyleDescriptionStreamEvent(data))
    }
  }

  buffer += decoder.decode()
  const data = sseData(buffer)
  if (data && !handlers.signal?.aborted) await handlers.onEvent(parseStyleDescriptionStreamEvent(data))
}

export async function generateStyleDescriptionStream(
  input: StyleDescriptionGenRequest,
  handlers: {
    onEvent: (event: StyleDescriptionGenStreamEvent) => void | Promise<void>
    signal?: AbortSignal
  },
) {
  const url = env("IMAGE_STYLE_DESCRIPTION_GEN_URL") ?? DEFAULT_STYLE_DESCRIPTION_GEN
  if (!url || url === "xx") throw new Error("style_description_gen url is not configured.")

  const controller = new AbortController()
  const signal = handlers.signal ? AbortSignal.any([controller.signal, handlers.signal]) : controller.signal
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: METHOD,
    headers: internalStyleTemplateHeaders({ accept: "text/event-stream" }),
    body: JSON.stringify(input),
    signal,
  }).catch((error) => {
    if (signal.aborted) throw error
    throw new Error(
      [
        "style_description_gen network failed.",
        `url=${url}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      [
        "style_description_gen failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  if (!response.body) throw new Error("style_description_gen returned empty stream.")

  await readStyleDescriptionEventStream(response.body, { ...handlers, signal })
}

export async function publishInternalStyleTemplate(input: StyleTemplatePublishRequest): Promise<unknown> {
  const url = env("IMAGE_STYLE_TEMPLATE_PUBLISH_URL") ?? DEFAULT_STYLE_TEMPLATE_PUBLISH
  if (!url || url === "xx") throw new Error(STYLE_TEMPLATE_SAVE_FALLBACK)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: METHOD,
    headers: internalStyleTemplateHeaders(),
    body: JSON.stringify({
      ...input,
      creator_user_id: normalizeTemplateUserID(input.creator_user_id || env("IMAGE_USER_IDX") || DEFAULT_USER_IDX),
    }),
    signal: controller.signal,
  }).catch(() => {
    throw new Error(STYLE_TEMPLATE_SAVE_FALLBACK)
  }).finally(() => clearTimeout(timeout))

  const text = await response.text().catch(() => "")
  if (!response.ok) throw styleTemplateMutationError(text)
  if (!text.trim()) throw new Error(STYLE_TEMPLATE_SAVE_FALLBACK)
  return parseBusinessResponse(text, "style_template_publish", STYLE_TEMPLATE_SAVE_FALLBACK)
}

function styleTemplateMutationUrl(templateID: number, userID: string) {
  const endpoint = env("IMAGE_STYLE_TEMPLATE_PUBLISH_URL") ?? DEFAULT_STYLE_TEMPLATE_PUBLISH
  if (!endpoint || endpoint === "xx") throw new Error(STYLE_TEMPLATE_SAVE_FALLBACK)
  const url = new URL(`${endpoint.replace(/\/$/, "")}/${encodeURIComponent(templateID)}`)
  url.searchParams.set("user_id", normalizeTemplateUserID(userID || env("IMAGE_USER_IDX") || DEFAULT_USER_IDX))
  return url
}

export async function updateInternalStyleTemplate(input: StyleTemplateUpdateRequest): Promise<unknown> {
  const url = styleTemplateMutationUrl(input.template.idx, input.user_id)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: "PUT",
    headers: internalStyleTemplateHeaders(),
    body: JSON.stringify({
      ...input.template,
      creator_user_id: normalizeTemplateUserID(input.template.creator_user_id),
    }),
    signal: controller.signal,
  }).catch(() => {
    throw new Error(STYLE_TEMPLATE_SAVE_FALLBACK)
  }).finally(() => clearTimeout(timeout))

  const text = await response.text().catch(() => "")
  if (!response.ok) throw styleTemplateMutationError(text)
  if (!text.trim()) return {}
  return parseBusinessResponse(text, "style_template_update", STYLE_TEMPLATE_SAVE_FALLBACK)
}

export async function deleteInternalStyleTemplate(input: StyleTemplateDeleteRequest): Promise<unknown> {
  const url = styleTemplateMutationUrl(input.template_id, input.user_id)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: "DELETE",
    headers: internalStyleTemplateHeaders(),
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "style_template_delete network failed.",
        `url=${url.href}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))

  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "style_template_delete failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  if (!text.trim()) return {}
  return parseBusinessResponse(text, "style_template_delete")
}

function styleTemplateListUrl(input: StyleTemplateListRequest) {
  const endpoint = env("IMAGE_STYLE_TEMPLATE_LIST_URL") ?? DEFAULT_STYLE_TEMPLATE_LIST
  if (!endpoint || endpoint === "xx") throw new Error("style_template_list url is not configured.")
  const url = new URL(endpoint)
  url.searchParams.set("user_id", input.user_id || env("IMAGE_USER_IDX") || DEFAULT_USER_IDX)
  url.searchParams.set("only_public", String(input.only_public))
  url.searchParams.set("page", String(input.page))
  url.searchParams.set("page_size", String(input.page_size))
  return url
}

function styleTemplateDetailUrl(input: StyleTemplateDetailRequest) {
  const endpoint = env("IMAGE_STYLE_TEMPLATE_DETAIL_URL") ?? DEFAULT_STYLE_TEMPLATE_DETAIL
  if (!endpoint || endpoint === "xx") throw new Error("style_template_detail url is not configured.")
  const url = new URL(`${endpoint.replace(/\/$/, "")}/${encodeURIComponent(input.template_id)}`)
  url.searchParams.set("user_id", normalizeTemplateUserID(input.user_id || env("IMAGE_USER_IDX") || DEFAULT_USER_IDX))
  return url
}

function styleTemplateUserSearchUrl() {
  const endpoint = env("IMAGE_STYLE_TEMPLATE_USER_SEARCH_URL") ?? DEFAULT_STYLE_TEMPLATE_USER_SEARCH
  if (!endpoint || endpoint === "xx") throw new Error("style_template_user_search url is not configured.")
  return endpoint
}

function parseStyleTemplateListResult(response: StyleTemplateBusinessResponse): StyleTemplateListResult {
  const result = response.result
  if (!result || typeof result !== "object") throw new Error("style_template_list returned invalid result.")
  const data = "data" in result && Array.isArray(result.data) ? result.data : undefined
  const total = "total" in result && typeof result.total === "number" ? result.total : undefined
  if (!data || total === undefined) throw new Error(`style_template_list returned invalid result:\n${JSON.stringify(result, null, 2)}`)
  return {
    data: data as StyleTemplateListItem[],
    total,
  }
}

function parseStyleTemplateDetailResult(response: StyleTemplateBusinessResponse): StyleTemplateListItem {
  const result = response.result
  if (!result || typeof result !== "object" || !("idx" in result)) throw new Error(response.resp_msg?.trim() || STYLE_TEMPLATE_READ_FALLBACK)
  return result as StyleTemplateListItem
}

function parseStyleTemplateUserSearchResult(response: StyleTemplateUserSearchBusinessResponse): StyleTemplateUserSearchItem[] {
  if (!Array.isArray(response.data)) throw new Error(`style_template_user_search returned invalid result:\n${JSON.stringify(response, null, 2)}`)
  return response.data.filter((item): item is StyleTemplateUserSearchItem =>
    Boolean(
      item &&
        typeof item === "object" &&
        "user_id" in item &&
        typeof item.user_id === "string" &&
        item.user_id.trim() &&
        "account" in item &&
        typeof item.account === "string" &&
        item.account.trim(),
    )
  )
}

export async function listInternalStyleTemplates(input: StyleTemplateListRequest): Promise<StyleTemplateListResult> {
  const url = styleTemplateListUrl(input)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: "GET",
    headers: internalStyleTemplateHeaders(),
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "style_template_list network failed.",
        `url=${url.href}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))

  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "style_template_list failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  if (!text.trim()) throw new Error("style_template_list returned empty response.")
  return parseStyleTemplateListResult(parseBusinessResponse(text, "style_template_list"))
}

export async function getInternalStyleTemplate(input: StyleTemplateDetailRequest): Promise<StyleTemplateListItem> {
  const url = styleTemplateDetailUrl(input)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: "GET",
    headers: internalStyleTemplateHeaders(),
    signal: controller.signal,
  }).catch(() => {
    throw new Error(STYLE_TEMPLATE_READ_FALLBACK)
  }).finally(() => clearTimeout(timeout))

  const text = await response.text().catch(() => "")
  if (!response.ok) throw styleTemplateReadError(text)
  if (!text.trim()) throw new Error(STYLE_TEMPLATE_READ_FALLBACK)
  return parseStyleTemplateDetailResult(parseBusinessResponse(text, "style_template_detail", STYLE_TEMPLATE_READ_FALLBACK))
}

export async function searchInternalStyleTemplateUsers(input: StyleTemplateUserSearchRequest): Promise<StyleTemplateUserSearchItem[]> {
  const query = input.query.trim()
  if (!query) return []
  const url = styleTemplateUserSearchUrl()

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: METHOD,
    headers: internalStyleTemplateHeaders(),
    body: JSON.stringify({
      query,
      size: input.size,
    }),
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "style_template_user_search network failed.",
        `url=${url}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))

  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "style_template_user_search failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  if (!text.trim()) throw new Error("style_template_user_search returned empty response.")
  return parseStyleTemplateUserSearchResult(parseUserSearchBusinessResponse(text))
}
