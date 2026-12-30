import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import type {
  ImageGenerateInput,
  ImageGenerationQuery,
  ImageGenerationTask,
  ImageGenerateOutput,
  StudioCapability,
} from "@/studio/image-provider"
import { Instance } from "@/project/instance"
import * as Log from "@opencode-ai/core/util/log"
import { historicalStudioModelUnavailableMessage, studioModelUnavailableMessage } from "@opencode-ai/core/studio/model-availability"
import { getStudioDoodleResolutionSize } from "@opencode-ai/core/studio-image-size"

const METHOD = "POST"
const DEFAULT_USER_IDX = ""
const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_QUERY_TIMEOUT_MS = 30_000
const DEFAULT_CANCEL_TIMEOUT_MS = 15_000
const DEFAULT_REBOOT_TIMEOUT_MS = 30_000

type JsonRecord = Record<string, unknown>
type ImportMetaWithEnv = ImportMeta & {
  env?: {
    OCTO_CHANNEL?: string
  }
}
type InternalImageEndpointPreset = {
  createTaskUrl: string
  queryTaskBaseUrl: string
  cancelTaskUrl: string
  getPromptTagUrl: string
  checkPermissionUrl: string
  getHistoryUrl: string
  rebootTaskUrl: string
  promptGenUrl: string
  layerDecomposeCreateTaskUrl: string
}
type InternalTaskType = "txt2img" | "img2img"
type InternalToolAction = "generate_image" | "generate_video" | "super_resolution" | "cutout" | "inpainting" | "outpainting"
type StudioAspectRatio = "1:1" | "2:3" | "3:4" | "9:16" | "3:2" | "4:3" | "16:9" | "21:9"
type InternalStyleConfig = {
  taskType: string
  tagName: string
  target: string
  targetSize: {
    width: number
    height: number
  }
  targetSizes?: Partial<Record<StudioAspectRatio, {
    width: number
    height: number
  }>>
  loras: Array<{
    name: string
    weight: number | string
  }>
  mode: string
}

const log = Log.create({ service: "studio.permission" })

function permissionUIDHash(value: string) {
  return Array.from(value)
    .reduce((hash, character) => Math.imul(hash ^ character.charCodeAt(0), 16_777_619) >>> 0, 2_166_136_261)
    .toString(16)
}

/*
  beta 为测试接口，prod 为生产；桌面端 dev 默认也走测试接口（没有内置本地 mock 服务）。
  LOCAL 端点仅保留给显式 local 渠道；本地 mock 可用 IMAGE_*_URL 环境变量覆盖各端点。
*/
const LOCAL_IMAGE_ENDPOINTS = {
  createTaskUrl: "http://localhost:3000/create_task",
  queryTaskBaseUrl: "http://localhost:3000/query_task",
  cancelTaskUrl: "http://localhost:3000/cancel_task",
  getPromptTagUrl: "http://localhost:3000/get_prompt_tags",
  checkPermissionUrl: "http://localhost:3000/check_permissions",
  getHistoryUrl: "http://localhost:3000/get_history",
  rebootTaskUrl: "http://localhost:3000/reboot_task",
  promptGenUrl: "http://localhost:3000/prompt_gen",
  layerDecomposeCreateTaskUrl: "http://localhost:3000/layer_dec_create_task",
} satisfies InternalImageEndpointPreset

const BETA_IMAGE_ENDPOINTS = {
  createTaskUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/aiImageGeneration/create_task",
  queryTaskBaseUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/aiImageGeneration/query_task",
  cancelTaskUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/aiImageGeneration/cancle_task",
  getPromptTagUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/aiImageGeneration/get_prompt_tags",
  checkPermissionUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/auth/auth/check_permissions",
  getHistoryUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/aiImageGeneration/get_history",
  rebootTaskUrl: "https://octoai-api-test.ucd.huawei.com/octoai-web-api/test/aiImageGeneration/reboot_task",
  promptGenUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/prompt_gen",
  // 图层拆分在另一个网关上（与 prompt_gen 相同的网关）创建任务，查询仍走主网关
  layerDecomposeCreateTaskUrl: "https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/create_task",
} satisfies InternalImageEndpointPreset

const PROD_IMAGE_ENDPOINTS = {
  createTaskUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/aiImageGeneration/create_task",
  queryTaskBaseUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/aiImageGeneration/query_task",
  cancelTaskUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/aiImageGeneration/cancle_task",
  getPromptTagUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/aiImageGeneration/get_prompt_tags",
  checkPermissionUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/auth/auth/check_permissions",
  getHistoryUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/aiImageGeneration/get_history",
  rebootTaskUrl: "https://octoai-api.ucd.huawei.com/octoai-web-api/prod/aiImageGeneration/reboot_task",
  promptGenUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/prompt_gen",
  layerDecomposeCreateTaskUrl: "https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/create_task",
} satisfies InternalImageEndpointPreset

function octoChannel() {
  const channel = (import.meta as ImportMetaWithEnv).env?.OCTO_CHANNEL ?? process.env.OCTO_CHANNEL ?? "prod"
  // Desktop dev has no local mock server; keep dev on the test environment,
  // matching the renderer's models API (dev -> beta). Explicit IMAGE_*_URL
  // env vars still override every endpoint for local mock work.
  if (channel === "prod") return "prod"
  if (channel === "local") return "local"
  return "beta"
}

function internalImageEndpoints() {
  const channel = octoChannel()
  if (channel === "prod") return PROD_IMAGE_ENDPOINTS
  if (channel === "beta") return BETA_IMAGE_ENDPOINTS
  return LOCAL_IMAGE_ENDPOINTS
}

const DEFAULT_CREATE_TASK_URL = internalImageEndpoints().createTaskUrl
const DEFAULT_QUERY_TASK_BASE_URL = internalImageEndpoints().queryTaskBaseUrl
const DEFAULT_CANCEL_TASK_URL = internalImageEndpoints().cancelTaskUrl
const DEFAULT_GET_PROMPT_TAG_URL = internalImageEndpoints().getPromptTagUrl
const DEFAULT_CHECK_PERMISSION_URL = internalImageEndpoints().checkPermissionUrl
const DEFAULT_GET_HISTORY = internalImageEndpoints().getHistoryUrl
const DEFAULT_REBOOT_TASK = internalImageEndpoints().rebootTaskUrl
const DEFAULT_PROMPT_GEN = internalImageEndpoints().promptGenUrl
const DEFAULT_LAYER_DECOMPOSE_CREATE_TASK_URL = internalImageEndpoints().layerDecomposeCreateTaskUrl

type CreateTaskResponse = {
  resp_code?: number
  resp_msg?: string
  task_id?: string | number
  taskId?: string | number
  id?: string | number
  data?: {
    task_id?: string | number
    taskId?: string | number
    id?: string | number
    [key: string]: unknown
  }
  result?: {
    task_id?: string | number
    taskId?: string | number
    id?: string | number
    [key: string]: unknown
  }
  [key: string]: unknown
}

export function createTaskFailureMessage(response?: CreateTaskResponse) {
  if (response?.resp_code === 5004) return "最多支持同时进行3个生成任务"
  if (response?.resp_code === 5009 && response.resp_msg?.trim()) return response.resp_msg.trim()
  return "任务创建失败，请检查网络或稍后再试"
}

function parseCreateTaskResponse(text: string) {
  try {
    return JSON.parse(text) as CreateTaskResponse
  } catch {
    console.error("[studio.internel] create_task returned non-JSON response", text)
    throw new InternalCreateUnknownError("上游响应不完整，受理结果未知，请勿重复提交")
  }
}

type HistoryTaskResponse = {
  resp_code?: number
  resp_msg?: string
  result?: Array<{
    task_id?: string | number
    task_type?: string
    args?: JsonRecord
    [key: string]: unknown
  }>
  [key: string]: unknown
}

type QueryTaskResponse = {
  resp_code?: number
  resp_msg?: string
  code?: number
  msg?: string
  message?: string
  status?: string | number
  task_status?: string | number
  state?: string | number
  progress?: number
  data?: JsonRecord
  result?: JsonRecord & {
    task_id?: string
    task_type?: string
    status?: number
    order?: number
    progress?: number
    error_message?: unknown
    results?: string[]
    results_clean_bg?: string[]
    results_v2?: Array<{
      timestamp?: {
        start?: number
        end?: number
        duration?: number
        pool_name?: string
      }
      status?: number
      progress?: number
      output?: {
        image?: string
        clean_bg?: string
      }
      execution_id?: string
    }>
    estimated_completion_time?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

export type CancelTaskResponse = {
  resp_code?: number
  resp_msg?: string
  result?: boolean
}

export type RebootTaskResponse = CreateTaskResponse
export type RebootInternalGenerationResult = {
  taskId: string
}
export type PromptGenResponse = {
  resp_code?: number
  resp_msg?: string
  result?: {
    en?: string
    zh?: string
  }
  [key: string]: unknown
}

export function isCancelTaskSuccess(response: CancelTaskResponse) {
  return response.resp_code === 200 && response.result === true
}

const Parameters = Schema.Struct({
  capability: Schema.optional(Schema.Literals([
    "image.generate",
    "video.generate",
    "image.upscale",
    "image.cutout",
    "image.inpaint",
    "image.outpaint",
    "image.fusion",
    "image.layer-separation",
  ])),
  prompt: Schema.String,
  styleModel: Schema.optional(Schema.String),
  aspectRatio: Schema.optional(Schema.String),
  count: Schema.optional(Schema.Number),
  referenceImages: Schema.optional(Schema.Array(Schema.String)),
  sourceImage: Schema.optional(Schema.String),
  extra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

type Metadata = {
  request?: unknown
  response?: unknown
  statusCode?: number
  rawBody?: string
}

type InternalRequestContext = {
  userIdx: string
  styleConfig: InternalStyleConfig
  targetSize: {
    width: number
    height: number
  }
  taskType: string
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

function parseJson(text: string): JsonRecord {
  try {
    return JSON.parse(text) as JsonRecord
  } catch {
    throw new Error(`Internal image API returned non-JSON response:\n${text}`)
  }
}

function isSupportedImageInput(value: string) {
  return /^(https?:\/\/\S+|data:image\/[a-z0-9.+-]+;base64,\S+)$/i.test(value)
}

export async function fetchPromptTags(): Promise<unknown> {
  const url = env("IMAGE_GET_PROMPT_TAG_URL") ?? DEFAULT_GET_PROMPT_TAG_URL
  const response = await fetch(url, {
    method: "GET",
    headers: {
      accept: "application/json, text/plain, */*",
      ...internalImageHeaders({ contentType: false }),
    },
  }).catch((error) => {
    throw new Error(
      [
        "get_prompt_tags network failed.",
        `url=${url}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "get_prompt_tags failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  return parseJson(text)
}

export type StudioPermissionTiming = {
  vendorDurationMs: number
  totalDurationMs: number
}

export function studioPermissionServerTiming(timing: StudioPermissionTiming | undefined, handlerDurationMs: number) {
  return [
    timing ? `vendor;dur=${timing.vendorDurationMs}` : undefined,
    `handler;dur=${Math.round(handlerDurationMs)}`,
  ].filter((item): item is string => item !== undefined).join(", ")
}

export async function checkStudioPermission(
  userIdx?: string,
  onTiming?: (timing: StudioPermissionTiming) => void,
): Promise<unknown> {
  const url = env("IMAGE_CHECK_PERMISSION_URL") ?? DEFAULT_CHECK_PERMISSION_URL
  if (!url) {
    log.warn("permission check skipped", { reason: "permission URL is not configured" })
    return { skipped: true }
  }
  const uid = userIdx ?? env("IMAGE_USER_IDX") ?? DEFAULT_USER_IDX
  const requestID = crypto.randomUUID()
  const routeStartedAt = performance.now()
  const timing: { vendorDurationMs: number } = { vendorDurationMs: 0 }
  log.info("route_enter", { requestID, uidHash: permissionUIDHash(uid) })

  try {
    const vendorStartedAt = performance.now()
    log.info("vendor_start", { requestID })
    try {
      const response = await fetch(url, {
        method: METHOD,
        headers: internalImageHeaders(),
        body: JSON.stringify({
          checkPermList: ["view:keling_entry", "view:jimeng_entry", "octoai:image_template"],
          uid,
        }),
      }).catch((error) => {
        throw new Error(
          [
            "check_permission network failed.",
            `url=${url}`,
            `error=${describeError(error)}`,
          ].join("\n"),
        )
      })
      const text = await response.text()
      if (!response.ok) {
        throw new Error(
          [
            "check_permission failed.",
            `status=${response.status}`,
            `statusText=${response.statusText}`,
            `body=${text}`,
          ].join("\n"),
        )
      }
      return parseJson(text)
    } finally {
      timing.vendorDurationMs = Math.round(performance.now() - vendorStartedAt)
      log.info("vendor_end", {
        requestID,
        vendorDurationMs: timing.vendorDurationMs,
      })
    }
  } finally {
    const totalDurationMs = Math.round(performance.now() - routeStartedAt)
    onTiming?.({
      vendorDurationMs: timing.vendorDurationMs,
      totalDurationMs,
    })
    log.info("route_end", {
      requestID,
      totalDurationMs,
    })
  }
}

export async function generatePromptFromImage(input: { base64img: string }): Promise<PromptGenResponse> {
  const url = env("IMAGE_PROMPT_GEN_URL") ?? DEFAULT_PROMPT_GEN
  if (!url) throw new Error("prompt_gen url is not configured.")
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const response = await fetch(url, {
    method: METHOD,
    headers: internalImageHeaders(),
    body: JSON.stringify({ base64img: input.base64img }),
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "prompt_gen network failed.",
        `url=${url}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => {
    clearTimeout(timeout)
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "prompt_gen failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  return parseJson(text) as PromptGenResponse
}

export function resolveReferenceImages(input: Pick<ImageGenerateInput, "referenceImages" | "sourceImage">) {
  return [...(input.referenceImages ?? []), ...(input.sourceImage ? [input.sourceImage] : [])].filter(
    (item, index, list): item is string => !!item && isSupportedImageInput(item) && list.indexOf(item) === index,
  )
}

function collectImageUrls(value: unknown): string[] {
  if (!value) return []

  if (typeof value === "string") {
    const normalized = value.replaceAll("\\/", "/").trim()
    const parsed = (() => {
      try {
        return JSON.parse(normalized) as unknown
      } catch {
        return undefined
      }
    })()

    const direct = /^(https?:\/\/\S+|data:image\/[a-z0-9.+-]+;base64,\S+)$/i.test(normalized)
      ? [normalized]
      : []
    const embedded = [
      ...(normalized.match(/https?:\/\/[^\s"'<>\\)]+/g) ?? []),
      ...(normalized.match(/data:image\/[a-z0-9.+-]+;base64,[^\s"'<>\\)]+/gi) ?? []),
    ]

    return Array.from(new Set([...direct, ...embedded, ...collectImageUrls(parsed)])).map((url) =>
      url.replace(/[,.，。]+$/, ""),
    )
  }

  if (Array.isArray(value)) {
    return Array.from(new Set(value.flatMap((item) => collectImageUrls(item))))
  }

  if (typeof value !== "object") return []

  const record = value as JsonRecord
  const direct = [
    "ImageUrls",
    "image_urls",
    "imageUrls",
    "images",
    "result_urls",
    "urls",
    "primaryImage",
    "primary_image",
  ].flatMap((key) => collectImageUrls(record[key]))
  const nested = [
    record.result,
    record.data,
    record.output,
    record.result && typeof record.result === "object" ? (record.result as JsonRecord).result : undefined,
    record.result && typeof record.result === "object" ? (record.result as JsonRecord).data : undefined,
    record.data && typeof record.data === "object" ? (record.data as JsonRecord).result : undefined,
    record.data && typeof record.data === "object" ? (record.data as JsonRecord).data : undefined,
  ].flatMap((item) => collectImageUrls(item))

  return Array.from(new Set([...direct, ...nested]))
}

function collectBase64Images(value: unknown): string[] {
  const seen = new Set<string>()

  const walk = (item: unknown) => {
    if (typeof item === "string") {
      const normalized = item.replaceAll("\\/", "/").trim()
      if (normalized.startsWith("data:image/")) {
        seen.add(normalized)
        return
      }
      if (normalized.length >= 100 && /^[A-Za-z0-9+/=]+$/.test(normalized)) {
        seen.add(normalized)
        return
      }
      try {
        walk(JSON.parse(normalized))
      } catch {
        return
      }
      return
    }

    if (!item || typeof item !== "object") return

    if (Array.isArray(item)) {
      item.forEach(walk)
      return
    }

    const record = item as JsonRecord
    for (const key of ["binary_data_base64", "binaryDataBase64"]) {
      const field = record[key]
      if (typeof field === "string" && field.length > 0) seen.add(field)
      if (Array.isArray(field)) {
        field.forEach((entry) => {
          if (typeof entry === "string" && entry.length > 0) seen.add(entry)
        })
      }
    }

    Object.values(record).forEach(walk)
  }

  walk(value)
  return [...seen]
}

function base64ToDataUrl(value: string) {
  if (value.startsWith("data:")) return value
  return `data:image/png;base64,${value}`
}

function dataUrlToBase64(value: string) {
  return value.split(",")[1] ?? value
}

function isRemoteImageUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\/\S+$/i.test(value)
}

function remoteImageUrl(value: unknown) {
  return isRemoteImageUrl(value) ? value : undefined
}

function imageUrlFromRefImage(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return remoteImageUrl((value as JsonRecord).image_base64)
}

function imageUrlFromVideoListImage(value: unknown) {
  if (typeof value === "string") return remoteImageUrl(value)
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return remoteImageUrl((value as JsonRecord).image) ?? imageUrlFromRefImage(value)
}

function isRenderableImageUrl(url: string) {
  if (!url) return false
  return /^https?:\/\/\S+|^data:image\/[a-z0-9.+-]+;base64,\S+$/i.test(url)
}

function isRenderableVideoUrl(url: string) {
  if (!url) return false
  if (/^data:video\/[a-z0-9.+-]+;base64,\S+$/i.test(url)) return true
  if (!/^https?:\/\/\S+/i.test(url)) return false
  return /\.(mp4|mov|webm)$/i.test(url.split(/[?#]/)[0] ?? "")
}

function collectDirectVideoUrls(value: unknown): string[] {
  if (!value) return []
  if (typeof value === "string") {
    const normalized = value.replaceAll("\\/", "/").trim().replace(/[,.，。]+$/, "")
    return /^https?:\/\/\S+$/i.test(normalized) || /^data:video\/[a-z0-9.+-]+;base64,\S+$/i.test(normalized)
      ? [normalized]
      : []
  }
  if (Array.isArray(value)) return Array.from(new Set(value.flatMap((item) => collectDirectVideoUrls(item))))
  return []
}

function collectVideoUrls(value: unknown): string[] {
  if (!value) return []
  if (typeof value === "string") {
    const normalized = value.replaceAll("\\/", "/").trim()
    const parsed = (() => {
      try {
        return JSON.parse(normalized) as unknown
      } catch {
        return undefined
      }
    })()
    const direct = isRenderableVideoUrl(normalized) ? [normalized] : []
    const embedded = [
      ...(normalized.match(/https?:\/\/[^\s"'<>\\)]+/g) ?? []),
      ...(normalized.match(/data:video\/[a-z0-9.+-]+;base64,[^\s"'<>\\)]+/gi) ?? []),
    ].filter(isRenderableVideoUrl)
    return Array.from(new Set([...direct, ...embedded, ...collectVideoUrls(parsed)])).map((url) =>
      url.replace(/[,.，。]+$/, ""),
    )
  }
  if (Array.isArray(value)) return Array.from(new Set(value.flatMap((item) => collectVideoUrls(item))))
  if (typeof value !== "object") return []

  const record = value as JsonRecord
  const direct = [
    "videos",
    "video",
    "video_url",
    "videoUrl",
    "result_video",
    "result_videos",
    "results",
    "urls",
    "primaryVideo",
    "primary_video",
  ].flatMap((key) => collectDirectVideoUrls(record[key]))
  const nested = [
    record.result,
    record.data,
    record.output,
    record.result && typeof record.result === "object" ? (record.result as JsonRecord).result : undefined,
    record.result && typeof record.result === "object" ? (record.result as JsonRecord).data : undefined,
    record.data && typeof record.data === "object" ? (record.data as JsonRecord).result : undefined,
    record.data && typeof record.data === "object" ? (record.data as JsonRecord).data : undefined,
  ].flatMap((item) => collectVideoUrls(item))

  return Array.from(new Set([...direct, ...nested]))
}

export function extractInternalImages(response: QueryTaskResponse) {
  const directResults = Array.isArray(response.result?.results)
    ? response.result.results.filter((item): item is string => typeof item === "string" && item.length > 0)
    : []
  const cleanBgResults = Array.isArray(response.result?.results_clean_bg)
    ? response.result.results_clean_bg.filter((item): item is string => typeof item === "string" && item.length > 0)
    : []
  const versionedResults = Array.isArray(response.result?.results_v2)
    ? response.result.results_v2
        .map((item) => item.output?.clean_bg ?? item.output?.image)
        .filter((item): item is string => typeof item === "string" && item.length > 0)
    : []
  const imageUrls = [...directResults, ...cleanBgResults, ...versionedResults, ...collectImageUrls(response)].filter(isRenderableImageUrl)
  const binaryImages = collectBase64Images(response).map(base64ToDataUrl).filter(isRenderableImageUrl)
  return Array.from(new Set([...imageUrls, ...binaryImages]))
}

export function extractInternalVideos(response: QueryTaskResponse) {
  const versionedResults = Array.isArray(response.result?.results_v2)
    ? response.result.results_v2
        .flatMap((item) => collectVideoUrls(item.output))
    : []
  return Array.from(new Set([...versionedResults, ...collectVideoUrls(response)]))
}

export function summarizeInternalOutput(raw: unknown, bodyText = "") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { bodyBytes: bodyText.length }
  }

  const record = raw as JsonRecord
  const base64Images = collectBase64Images(raw)
  return {
    code: record.code,
    status: record.status,
    message: record.message,
    requestId: record.request_id,
    timeElapsed: record.time_elapsed,
    imageUrlCount: collectImageUrls(raw).length,
    videoUrlCount: collectVideoUrls(raw).length,
    binaryImageCount: base64Images.length,
    binaryImageBytes: base64Images.map((item) => item.length),
    bodyBytes: bodyText.length,
  }
}

function getTaskId(response: CreateTaskResponse, Failure: new (message: string) => Error = Error): string {
  const taskId =
    response.task_id ??
    response.taskId ??
    response.id ??
    response.data?.task_id ??
    response.data?.taskId ??
    response.data?.id ??
    response.result?.task_id ??
    response.result?.taskId ??
    response.result?.id

  if (taskId === undefined || taskId === null || taskId === "") {
    console.error("[studio.internel] create_task succeeded without task_id", response)
    throw new Failure(createTaskFailureMessage())
  }

  return String(taskId)
}

function rebootTaskFailureMessage(response?: RebootTaskResponse) {
  if (response?.resp_msg?.trim()) return response.resp_msg.trim()
  return "重新生成失败，请检查网络或稍后再试"
}

function asStatus(value: unknown): number | string | undefined {
  return typeof value === "number" || typeof value === "string" ? value : undefined
}

function getTaskStatus(response: QueryTaskResponse): number | string {
  return (
    asStatus(response.result?.status) ??
    asStatus(response.data?.status) ??
    asStatus(response.status) ??
    asStatus(response.task_status) ??
    asStatus(response.state) ??
    ""
  )
}

function getTaskProgress(response: QueryTaskResponse): number {
  const progress = response.result?.progress ?? response.data?.progress ?? response.progress ?? 0
  const value = Number(progress)
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

function getTaskOrder(response: QueryTaskResponse) {
  const value = Number(response.result?.order ?? response.data?.order)
  return Number.isFinite(value) && value >= 0 ? value : undefined
}

function businessCodeOk(response: Pick<QueryTaskResponse, "resp_code">) {
  return response.resp_code === undefined || response.resp_code === null || Number(response.resp_code) === 200
}

function statusValueKind(raw: number | string | undefined): "succeeded" | "failed" | "queued" | "running" | "unknown" {
  if (raw === undefined || raw === "") return "unknown"
  const text = String(raw).trim()
  if (!text) return "unknown"
  const numeric = Number(text)
  if (Number.isFinite(numeric)) {
    if (numeric === 2) return "succeeded"
    if (numeric === 6) return "queued"
    if (numeric === 0 || numeric === 1) return "running"
    return "failed"
  }
  const normalized = text.toLowerCase()
  if (["succeeded", "success", "completed", "complete", "done", "finished"].includes(normalized)) return "succeeded"
  if (["failed", "failure", "error", "cancelled", "canceled", "timeout"].includes(normalized)) return "failed"
  if (["queued", "pending"].includes(normalized)) return "queued"
  if (["running", "processing", "in_progress", "generating", "started"].includes(normalized)) return "running"
  return "failed"
}

function taskStatusKind(response: QueryTaskResponse) {
  return statusValueKind(getTaskStatus(response))
}

function queryResultsV2(response: QueryTaskResponse) {
  return [response.result, response.data]
    .filter(isRecord)
    .flatMap((container) => (Array.isArray(container.results_v2) ? container.results_v2 : []))
    .filter(isRecord)
}

// 主网关查询图层分离等异步任务时，进度可能先到 100、输出已写入 results_v2，但外层 status 尚未变成 2
// （甚至缺省）。只要业务码正常、未明确失败/排队，且已经有可渲染输出，就按完成处理，避免一直停在“生成中”。
function queryOutputReady(response: QueryTaskResponse) {
  const layerResult = extractImageLayers(response)
  if (layerResult.layers.length > 0 || layerResult.image) return true
  if (extractInternalImages(response).length > 0) return true
  return extractInternalVideos(response).length > 0
}

function isSuccessResponse(response: QueryTaskResponse): boolean {
  if (!businessCodeOk(response)) return false
  const kind = taskStatusKind(response)
  if (kind === "succeeded") return true
  if (kind === "failed" || kind === "queued") return false
  const progressReady = getTaskProgress(response) >= 100
  const resultReady = queryResultsV2(response).some((item) => statusValueKind(asStatus(item.status)) === "succeeded")
  if (!progressReady && !resultReady) return false
  return queryOutputReady(response)
}

function isFailureResponse(response: QueryTaskResponse): boolean {
  return taskStatusKind(response) === "failed"
}

export function queryTaskFailureMessage(response: QueryTaskResponse) {
  const message = response.result?.error_message
  if (typeof message === "string" && message.trim()) return message.trim()
  return "生成任务失败"
}

function normalizeTaskStatus(response: QueryTaskResponse): ImageGenerationQuery["status"] {
  if (isSuccessResponse(response)) return "succeeded"
  if (isFailureResponse(response)) return "failed"
  if (taskStatusKind(response) === "queued") return "queued"
  return "running"
}

export class InternalCreateRejectedError extends Error {}
export class InternalCreateUnknownError extends Error {}

async function createTask(
  createTaskUrl: string,
  createPayload: unknown,
  createTimeoutMs: number,
): Promise<CreateTaskResponse> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), createTimeoutMs)
  // Keep the timeout active until the body has also arrived. Headers alone do not
  // establish whether the upstream accepted a task.
  const result = await fetch(createTaskUrl, {
    method: METHOD,
    headers: internalImageHeaders(),
    body: JSON.stringify(createPayload),
    signal: controller.signal,
  })
    .then(async (response) => ({ response, text: await response.text() }))
    .catch((error) => {
      console.error("[studio.internel] create_task network failed", {
        url: createTaskUrl,
        error: describeError(error),
      })
      throw new InternalCreateUnknownError("上游受理结果未知，请核对任务状态，勿重复提交")
    })
    .finally(() => {
      clearTimeout(timeout)
    })
  const response = result.response
  const text = result.text
  if (!response.ok) {
    console.error("[studio.internel] create_task failed", {
      status: response.status,
      statusText: response.statusText,
      body: text,
    })
    const rejected = response.status >= 400 && response.status < 500 && ![408, 409, 425, 429].includes(response.status)
    throw new (rejected ? InternalCreateRejectedError : InternalCreateUnknownError)(
      rejected ? createTaskFailureMessage() : "上游受理结果未知，请核对任务状态，勿重复提交",
    )
  }
  const json = parseCreateTaskResponse(text)
  if (!json || typeof json !== "object")
    throw new InternalCreateUnknownError("上游响应不完整，受理结果未知，请勿重复提交")
  if (!businessCodeOk(json)) {
    console.error("[studio.internel] create_task returned business failure", {
      resp_code: json.resp_code,
      resp_msg: json.resp_msg,
    })
    throw new InternalCreateRejectedError(createTaskFailureMessage(json))
  }
  return json
}

async function queryTask(
  queryTaskBaseUrl: string,
  taskId: string,
): Promise<QueryTaskResponse> {
  const queryUrl = `${queryTaskBaseUrl}?task_id=${encodeURIComponent(taskId)}`
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    timeoutMsFor("IMAGE_QUERY_TIMEOUT_MS", DEFAULT_QUERY_TIMEOUT_MS),
  )
  const response = await fetch(queryUrl, {
    method: "GET",
    headers: {
      accept: "application/json, text/plain, */*",
      ...internalImageHeaders({ contentType: false }),
    },
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "query_task network failed.",
        `url=${queryUrl}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))
  const text = await response.text()

  if (!response.ok) {
    throw new Error(
      [
        "query_task failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }

  return parseJson(text) as QueryTaskResponse
}

async function getHistoryTasks(
  historyUrl: string,
  userIdx: string,
  timeoutMs: number,
) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  const response = await fetch(historyUrl, {
    method: METHOD,
    headers: internalImageHeaders(),
    body: JSON.stringify({
      user: { idx: userIdx },
      page_idx: 1,
      page_size: 10,
      task_media_type: "all",
    }),
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "get_history network failed.",
        `url=${historyUrl}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))
  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "get_history failed.",
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  const json = parseJson(text) as HistoryTaskResponse
  if (json.resp_code !== 200) {
    throw new Error(
      [
        "get_history returned business failure.",
        `resp_code=${json.resp_code ?? ""}`,
        `resp_msg=${json.resp_msg ?? ""}`,
        `body=${JSON.stringify(json, null, 2)}`,
      ].join("\n"),
    )
  }
  return Array.isArray(json.result) ? json.result : []
}

export async function cancelInternalGeneration(taskId: string): Promise<CancelTaskResponse> {
  const cancelUrl = new URL(env("IMAGE_CANCEL_TASK_URL") ?? DEFAULT_CANCEL_TASK_URL)
  cancelUrl.searchParams.set("task_id", taskId)
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    timeoutMsFor("IMAGE_CANCEL_TIMEOUT_MS", DEFAULT_CANCEL_TIMEOUT_MS),
  )
  const response = await fetch(cancelUrl, {
    method: "GET",
    headers: {
      accept: "application/json, text/plain, */*",
      ...internalImageHeaders({ contentType: false }),
    },
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "cancel_task network failed.",
        `taskId=${taskId}`,
        `url=${cancelUrl}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))
  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      [
        "cancel_task failed.",
        `taskId=${taskId}`,
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  const json = parseJson(text) as CancelTaskResponse
  if (!isCancelTaskSuccess(json)) {
    throw new Error(
      [
        "cancel_task returned business failure.",
        `taskId=${taskId}`,
        `resp_code=${json.resp_code ?? ""}`,
        `resp_msg=${json.resp_msg ?? ""}`,
        `result=${String(json.result)}`,
        `body=${JSON.stringify(json, null, 2)}`,
      ].join("\n"),
    )
  }
  return json
}

export class InternalRebootRejectedError extends Error {}

export async function rebootInternalGeneration(input: {
  taskId: string
  userIdx?: string
}): Promise<RebootInternalGenerationResult> {
  const rebootTaskUrl = env("IMAGE_REBOOT_TASK_URL") ?? DEFAULT_REBOOT_TASK
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    timeoutMsFor("IMAGE_REBOOT_TIMEOUT_MS", DEFAULT_REBOOT_TIMEOUT_MS),
  )
  const response = await fetch(rebootTaskUrl, {
    method: METHOD,
    headers: internalImageHeaders(),
    body: JSON.stringify({
      task_id: input.taskId,
      user: {
        idx: input.userIdx ?? env("IMAGE_USER_IDX") ?? DEFAULT_USER_IDX,
      },
    }),
    signal: controller.signal,
  }).catch((error) => {
    throw new Error(
      [
        "reboot_task network failed.",
        `taskId=${input.taskId}`,
        `url=${rebootTaskUrl}`,
        `error=${describeError(error)}`,
      ].join("\n"),
    )
  }).finally(() => clearTimeout(timeout))
  const text = await response.text()
  if (!response.ok) {
    const Failure = response.status >= 400 && response.status < 500 ? InternalRebootRejectedError : Error
    throw new Failure(
      [
        "reboot_task failed.",
        `taskId=${input.taskId}`,
        `status=${response.status}`,
        `statusText=${response.statusText}`,
        `body=${text}`,
      ].join("\n"),
    )
  }
  const json = parseJson(text) as RebootTaskResponse
  if (json.resp_code !== undefined && json.resp_code !== 200) {
    throw new InternalRebootRejectedError(
      [
        rebootTaskFailureMessage(json),
        `taskId=${input.taskId}`,
        `resp_code=${json.resp_code ?? ""}`,
        `resp_msg=${json.resp_msg ?? ""}`,
        `body=${JSON.stringify(json, null, 2)}`,
      ].join("\n"),
    )
  }
  return {
    taskId: getTaskId(json),
  }
}

function env(name: string) {
  return process.env[name]
}

function timeoutMsFor(name: string, fallback: number) {
  const value = Number(env(name))
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function internalImageHeaders(input: { contentType?: boolean } = {}) {
  return {
    ...(input.contentType === false ? {} : { "content-type": "application/json" }),
    ...(env("IMAGE_API_TOKEN") ? { authorization: `Bearer ${env("IMAGE_API_TOKEN")}` } : {}),
    ...(env("IMAGE_API_COOKIE") ? { cookie: env("IMAGE_API_COOKIE") } : {}),
    ...(env("IMAGE_API_CLIENT_ID") ? { "x-client-id": env("IMAGE_API_CLIENT_ID") } : {}),
    ...(env("IMAGE_API_CLIENT_SECRET") ? { "x-client-secret": env("IMAGE_API_CLIENT_SECRET") } : {}),
  }
}

function redactImagePayload(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.startsWith("data:image/")) return `<data-image bytes=${value.length}>`
    if (value.length > 200 && /^[A-Za-z0-9+/=]+$/.test(value)) return `<base64 bytes=${value.length}>`
    return value
  }
  if (Array.isArray(value)) return value.map(redactImagePayload)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as JsonRecord).map(([key, item]) => [
      key,
      /token|cookie|secret|authorization/i.test(key) ? "<redacted>" : redactImagePayload(item),
    ]),
  )
}

const defaultInternalStyleConfig = {
  taskType: "txt2img_qwen",
  tagName: "Qwen-Image",
  target: "flux1-dev",
  targetSize: { width: 1024, height: 1024 },
  loras: [],
  mode: "performance",
} satisfies InternalStyleConfig

const seedreamTargetSizes = {
  "1:1": { width: 2048, height: 2048 },
  "2:3": { width: 1664, height: 2496 },
  "3:4": { width: 1728, height: 2304 },
  "9:16": { width: 1600, height: 2848 },
  "3:2": { width: 2496, height: 1664 },
  "4:3": { width: 2304, height: 1728 },
  "16:9": { width: 2848, height: 1600 },
}

const internalStyleConfigs = [
  {
    aliases: ["Seedream 5.0 Lite", "seedream-5-lite"],
    config: {
      ...defaultInternalStyleConfig,
      taskType: "txt2img_jimeng",
      tagName: "Seedream 5.0 Lite",
      targetSizes: seedreamTargetSizes,
    },
  },
  {
    aliases: ["Seedream 5.0 Pro", "seedream-5-pro"],
    config: {
      ...defaultInternalStyleConfig,
      taskType: "txt2img_jimeng_v2",
      tagName: "Seedream 5.0 Pro",
      targetSize: { width: 2048, height: 2048 },
      targetSizes: seedreamTargetSizes,
    },
  },
  { aliases: ["千问", "qwen", "Qwen-Image"], config: defaultInternalStyleConfig },
  {
    aliases: ["BDIcon", "bd-icon", "DBID"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "BDIcon",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_BDicon", weight: 0.8 }],
      mode: "performance",
    },
  },
  {
    aliases: ["质感人像", "质感人物", "portrait"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "质感人像",
      target: "flux1-krea-dev-fp8",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_textured_portrait", weight: 0.8 }],
      mode: "performance",
    },
  },
  {
    aliases: ["开发者人物形象", "developer"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "开发者人物形象",
      target: "flux1-dev",
      targetSize: { width: 1280, height: 1280 },
      loras: [{ name: "F.1_hwc3dcharacter_latest", weight: "0.8" }],
      mode: "performance",
    },
  },
  {
    aliases: ["小艺agent", "xiaoyi"],
    config: {
      taskType: "txt2img_qwen",
      tagName: "小艺agent",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_xiaoyi_agent", weight: 0.85 }],
      mode: "performance",
    },
  },
  {
    aliases: ["智慧3D", "smart-3d"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "智慧3D",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_intelligent3d", weight: 1 }],
      mode: "hd",
    },
  },
  {
    aliases: ["抽象几何背景", "abstract"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "抽象几何背景",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_abstract_wallpaper", weight: 1 }],
      mode: "performance",
    },
  },
  {
    aliases: ["云宝", "yunbao"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "云宝",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "yunbao", weight: 1 }],
      mode: "performance",
    },
  },
  {
    aliases: ["H Design 3D", "HDesign", "hdesign"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "H Design 3D",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_hdesign_3d", weight: 1 }],
      mode: "hd",
    },
  },
  {
    aliases: ["鸿蒙插画", "hongmeng"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "鸿蒙插画",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_harmonyOSIllustration", weight: 1 }],
      mode: "performance",
    },
  },
  {
    aliases: ["H Design插画", "hdesign-illustration"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "H Design插画",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_hdesign", weight: 1 }],
      mode: "performance",
    },
  },
  {
    aliases: ["3D抽象元素", "3d-abstract"],
    config: {
      taskType: "txt2img_v2_performance",
      tagName: "3D抽象元素",
      target: "flux1-dev",
      targetSize: { width: 1024, height: 1024 },
      loras: [{ name: "F.1_hwcbanner", weight: 0.8 }],
      mode: "performance",
    },
  },
] satisfies Array<{ aliases: string[]; config: InternalStyleConfig }>

export function getInternalStyleConfig(styleModel?: string): InternalStyleConfig {
  return (
    internalStyleConfigs.find((item) => item.aliases.some((alias) => alias.toLowerCase() === styleModel?.trim().toLowerCase()))
      ?.config ?? defaultInternalStyleConfig
  )
}

function getStudioAspectRatio(input: ImageGenerateInput): StudioAspectRatio | undefined {
  const value = input.aspectRatio
  if (["1:1", "2:3", "3:4", "9:16", "3:2", "4:3", "16:9", "21:9"].includes(value ?? "")) return value as StudioAspectRatio
  return undefined
}

function getStudioCount(input: ImageGenerateInput) {
  const value = input.count
  if (value === 1 || value === 2 || value === 3 || value === 4) return value
  return 1
}

function roundToMultiple(value: number, multiple: number) {
  return Math.max(multiple, Math.round(value / multiple) * multiple)
}

export function getTargetSizeForAspectRatio(base: { width: number; height: number }, aspectRatio?: string) {
  const longSide = Math.max(base.width, base.height)
  if (aspectRatio === "1:1") return { width: longSide, height: longSide }
  if (aspectRatio === "2:3") return { width: roundToMultiple(longSide * 2 / 3, 64), height: longSide }
  if (aspectRatio === "3:4") return { width: roundToMultiple(longSide * 3 / 4, 64), height: longSide }
  if (aspectRatio === "9:16") return { width: roundToMultiple(longSide * 9 / 16, 64), height: longSide }
  if (aspectRatio === "3:2") return { width: longSide, height: roundToMultiple(longSide * 2 / 3, 64) }
  if (aspectRatio === "4:3") return { width: longSide, height: roundToMultiple(longSide * 3 / 4, 64) }
  if (aspectRatio === "16:9") return { width: longSide, height: roundToMultiple(longSide * 9 / 16, 64) }
  return base
}

export function getInternalTargetSize(styleModel?: string, aspectRatio?: StudioAspectRatio) {
  const config = getInternalStyleConfig(styleModel)
  const targetSize = aspectRatio ? config.targetSizes?.[aspectRatio] : undefined
  return targetSize ?? getTargetSizeForAspectRatio(config.targetSize, aspectRatio)
}

function buildPrompt(input: ImageGenerateInput) {
  if (input.promptPolicy === "direct") return input.prompt
  if (buildTemplateArgs(input)) return input.prompt
  const conversationContext =
    input.extra && typeof input.extra.conversationContext === "string" && input.extra.conversationContext.trim().length > 0
      ? input.extra.conversationContext.trim()
      : undefined

  return [
    input.prompt,
    conversationContext ? `上一轮生成摘要：\n${conversationContext}` : undefined,
  ]
    .filter((item): item is string => Boolean(item))
    .join("\n")
}

function buildTemplateArgs(input: ImageGenerateInput) {
  const template = input.extra?.template
  if (!template || typeof template !== "object" || Array.isArray(template)) return
  const record = template as JsonRecord
  if (typeof record.id !== "string" && typeof record.id !== "number") return
  if (!record.prompt || typeof record.prompt !== "object" || Array.isArray(record.prompt)) return
  return {
    id: record.id,
    prompt: record.prompt as JsonRecord,
  }
}

export function getTaskType(input: { generationMode: InternalTaskType; taskType?: string; styleModel?: string }) {
  const config = input.styleModel ? getInternalStyleConfig(input.styleModel) : undefined
  if (config?.taskType === "txt2img_jimeng_v2") return config.taskType
  const txt2img = env("IMAGE_TXT2IMG_TASK_TYPE") ?? "txt2img_qwen"
  return input.taskType ?? txt2img
}

function toolActionForCapability(capability: StudioCapability): InternalToolAction {
  if (capability === "video.generate") return "generate_video"
  if (capability === "image.upscale") return "super_resolution"
  if (capability === "image.cutout") return "cutout"
  if (capability === "image.inpaint") return "inpainting"
  if (capability === "image.outpaint") return "outpainting"
  return "generate_image"
}

function localImagePath(value: string) {
  const filePath = value.startsWith("file://") ? fileURLToPath(value) : path.isAbsolute(value) ? value : undefined
  if (!filePath) return undefined
  const resolved = path.resolve(filePath)
  const legacyArtifactRoot = path.resolve(Instance.directory, ".octo", "artifacts", "make")
  if (resolved === legacyArtifactRoot || resolved.startsWith(`${legacyArtifactRoot}${path.sep}`)) return resolved
  const octoRoot = path.resolve(Instance.directory, ".octo")
  const relative = resolved === octoRoot || !resolved.startsWith(`${octoRoot}${path.sep}`)
    ? []
    : path.relative(octoRoot, resolved).split(path.sep)
  if (relative.length >= 3 && relative[1] === "uploads") return resolved
  throw new Error(`Studio local image path is outside artifact storage: ${filePath}`)
}

function imageMimeFromPath(filePath: string) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg"
  if (ext === ".webp") return "image/webp"
  if (ext === ".gif") return "image/gif"
  if (ext === ".avif") return "image/avif"
  return undefined
}

async function readLocalImageDataUrl(value: string) {
  const filePath = localImagePath(value)
  if (!filePath) return undefined
  const file = await stat(filePath).catch(() => undefined)
  if (!file?.isFile()) throw new Error(`Studio image file does not exist: ${filePath}`)
  const mime = imageMimeFromPath(filePath)
  if (!mime) throw new Error(`Studio local file is not an image. path=${filePath}`)
  return `data:${mime};base64,${Buffer.from(await readFile(filePath)).toString("base64")}`
}

async function resolveImageInputDataUrl(value: string) {
  if (value.startsWith("data:image/")) {
    if (!dataUrlToBase64(value)) throw new Error("Studio image data URL is missing base64 content.")
    return value
  }
  const local = await readLocalImageDataUrl(value)
  if (local) return local
  const response = await fetch(value)
  if (!response.ok) throw new Error(`Failed to fetch Studio image. status=${response.status}`)
  const mime = response.headers.get("content-type") ?? "image/png"
  if (!mime.startsWith("image/")) throw new Error(`Studio source URL is not an image. content-type=${mime}`)
  return `data:${mime};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`
}

async function getSourceImageDataUrl(input: ImageGenerateInput) {
  const sourceImage = input.sourceImage ?? input.referenceImages?.[0]
  if (!sourceImage) throw new Error("This Studio action requires a source image.")
  return resolveImageInputDataUrl(sourceImage)
}

async function buildTextToImageRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const template = buildTemplateArgs(input)
  const refImgList = (await Promise.all(
    (input.referenceImages ?? []).map((item) =>
      input.promptPolicy === "direct"
        ? resolveImageInputDataUrl(item)
        : resolveImageInputDataUrl(item).catch(() => undefined),
    ),
  ))
    .filter((item): item is string => Boolean(item))
    .map((item) => ({
      ref_type: "kontext",
      image_base64: item,
    }))

  return {
    user: { idx: context.userIdx },
    task_type: context.taskType,
    args: {
      tag_name:
        input.extra && typeof input.extra.tagName === "string"
          ? input.extra.tagName
          : context.styleConfig.tagName,
      num_image: getStudioCount(input),
      target: input.extra && typeof input.extra.target === "string" ? input.extra.target : context.styleConfig.target,
      target_size: context.targetSize,
      loras: context.styleConfig.loras,
      mode: input.extra && typeof input.extra.mode === "string" ? input.extra.mode : context.styleConfig.mode,
      ref_img_list: refImgList,
      customer_prompt: input.prompt,
      prompt: buildPrompt(input),
      ...(template ? { template } : {}),
    },
  }
}

async function buildUpscaleRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const mode = input.extra?.mode
  return {
    user: { idx: context.userIdx },
    task_type: "magnify",
    args: {
      mode:
        mode === "restoration_8k" || mode === "restoration" || mode === "super_resolution"
          ? mode
          : "restoration",
      image_base64: await getSourceImageDataUrl(input),
    },
  }
}

async function buildCutoutRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  return {
    user: { idx: context.userIdx },
    task_type: "remove_bg",
    args: {
      num_image: 1,
      image_list: [
        {
          mode: "new",
          image_base64: await getSourceImageDataUrl(input),
        },
      ],
    },
  }
}

function extraNumber(input: ImageGenerateInput, key: string, fallback: number) {
  const value = input.extra?.[key]
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function extraString(input: ImageGenerateInput, key: string) {
  const value = input.extra?.[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function getVideoDuration(input: ImageGenerateInput) {
  const value = extraString(input, "duration")
  if (value === undefined) return "5"
  const n = Number(value)
  return Number.isInteger(n) && n >= 4 && n <= 15 ? value : "5"
}

function getVideoMode(input: ImageGenerateInput) {
  const value = extraString(input, "mode")
  return value === "pro" ? "pro" : "std"
}

function getVideoResolution(input: ImageGenerateInput) {
  const value = extraString(input, "resolution")
  if (value === "480p" || value === "720p" || value === "1080p" || value === "4k") return value
  return "480p"
}

function getVideoAspectRatio(input: ImageGenerateInput) {
  const aspectRatio = getStudioAspectRatio(input)
  if (aspectRatio === "1:1" || aspectRatio === "9:16" || aspectRatio === "16:9" || aspectRatio === "21:9" || aspectRatio === "4:3" || aspectRatio === "3:4") return aspectRatio
  return "16:9"
}

function getVideoInputMode(input: ImageGenerateInput) {
  return extraString(input, "videoInputMode") === "multi-reference" ? "multi-reference" : "first-last-frame"
}

async function getVideoReferenceImages(input: ImageGenerateInput) {
  return (await Promise.all(
    (input.referenceImages ?? []).map((item) => resolveImageInputDataUrl(item).catch(() => undefined)),
  )).filter((item): item is string => Boolean(item))
}

async function getVideoFrames(input: ImageGenerateInput) {
  const referenceImages = await getVideoReferenceImages(input)
  const firstFrame = extraString(input, "firstFrame")
  const lastFrame = extraString(input, "lastFrame")
  const resolvedFirstFrame = firstFrame ? await resolveImageInputDataUrl(firstFrame) : undefined
  const resolvedLastFrame = lastFrame ? await resolveImageInputDataUrl(lastFrame) : undefined
  return {
    firstFrame: resolvedFirstFrame ?? referenceImages[0] ?? referenceImages[1],
    lastFrame: resolvedLastFrame ?? (resolvedFirstFrame ? referenceImages[1] : undefined),
  }
}

async function buildVideoRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const baseArgs = {
    prompt: input.prompt,
    aspect_ratio: getVideoAspectRatio(input),
    duration: getVideoDuration(input),
    count: getStudioCount(input),
    mode: getVideoMode(input),
    resolution: getVideoResolution(input),
    generate_audio: input.extra?.generateAudio === true,
  }
  if (getVideoInputMode(input) === "multi-reference") {
    const images = await getVideoReferenceImages(input)
    if (images.length > 0) {
      return {
        user: { idx: context.userIdx },
        task_type: "multi-i2v_seedance",
        args: {
          tag_name: "图生视频",
          ...baseArgs,
          image_list: images.map((item) => ({ image: dataUrlToBase64(item) })),
        },
      }
    }
  }
  // 多图参考无图时回退为文生视频
  const frames = await getVideoFrames(input)
  if (extraString(input, "videoMode") === "first_last_frame" && !frames.firstFrame) {
    throw new Error("Image-to-video generation requires a first frame.")
  }
  if (!frames.firstFrame) {
    return {
      user: { idx: context.userIdx },
      task_type: "t2v_seedance",
      args: {
        tag_name: "文生视频",
        ...baseArgs,
      },
    }
  }
  return {
    user: { idx: context.userIdx },
    task_type: "i2v_seedance",
    args: {
      tag_name: "图生视频",
      ...baseArgs,
      image: dataUrlToBase64(frames.firstFrame),
      ...(frames.lastFrame ? { image_tail: dataUrlToBase64(frames.lastFrame) } : {}),
    },
  }
}

function buildInpaintRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const compositeImage = extraString(input, "compositeImage")
  if (!compositeImage) throw new Error("Inpaint requires a composite image base64.")
  const generateMode = extraString(input, "generateMode")
  return resolveImageInputDataUrl(compositeImage).then((resolvedCompositeImage) => ({
    user: { idx: context.userIdx },
    task_type: "inpainting",
    args: {
      prompt: input.prompt,
      has_drawing: input.extra?.hasDrawing === true,
      image_base64: dataUrlToBase64(resolvedCompositeImage),
      generate_mode: generateMode === "erase" ? "erase" : "qwen_image_edit",
      num_image: 1,
    },
  }))
}

async function buildOutpaintRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const distances = {
    left: extraNumber(input, "left", 0),
    right: extraNumber(input, "right", 0),
    top: extraNumber(input, "top", 0),
    bottom: extraNumber(input, "bottom", 0),
  }
  if (Object.values(distances).some((value) => value < 0)) throw new Error("Outpaint distances must be non-negative numbers.")
  if (Object.values(distances).every((value) => value === 0)) throw new Error("Outpaint requires at least one expanded direction.")
  return {
    user: { idx: context.userIdx },
    task_type: "outpainting",
    args: {
      prompt: input.prompt,
      image_base64: await getSourceImageDataUrl(input),
      ...distances,
      num_image: getStudioCount(input),
    },
  }
}

async function buildInternalRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const capability = input.capability
  // 涂鸦编辑：交互编辑（一张带涂鸦标记的图 + 用坐标指定主体的提示词）和主体识别（图层拆分，一张图）
  // 涂鸦编辑的交互编辑（一张带涂鸦标记的图 + 用坐标指定主体的提示词）：只按前端传入的标记（extra.doodleEdit）判断。
  // 不能按任务类型判断：它的任务类型与普通的 Seedream 5.0 Pro 生图相同
  if (input.extra?.doodleEdit === true) return buildInteractiveEditRequestBody(input, context)
  // 图层分离：任务类型也是 layer_dec_jimeng，但参数按前端选择动态构造（分辨率、尺寸、文案）
  if (capability === "image.layer-separation") return buildLayerSeparationRequestBody(input, context)
  // 主体识别（图层拆分）：单图、空 prompt，分辨率按传入档位，尺寸取图片本身
  if (context.taskType === LAYER_DECOMPOSITION_TASK_TYPE) {
    return buildLayerDecompositionRequestBody({ image: await getSourceImageDataUrl(input), resolution: input.extra?.resolution }, context)
  }
  if (capability === "video.generate") return buildVideoRequestBody(input, context)
  if (capability === "image.upscale") return buildUpscaleRequestBody(input, context)
  if (capability === "image.cutout") return buildCutoutRequestBody(input, context)
  if (capability === "image.inpaint") return buildInpaintRequestBody(input, context)
  if (capability === "image.outpaint") return buildOutpaintRequestBody(input, context)
  return buildTextToImageRequestBody(input, context)
}

function normalizePersistedInput(input: ImageGenerateInput) {
  return input
}

function compactInputWithHistory(input: ImageGenerateInput, historyArgs?: JsonRecord) {
  if (!historyArgs) return input
  if (input.capability === "image.generate") {
    const refImgList = Array.isArray(historyArgs.ref_img_list) ? historyArgs.ref_img_list : []
    return {
      ...input,
      // History can contain unrelated media. Only replace slots that were actually submitted.
      ...(input.referenceImages ? { referenceImages: input.referenceImages.map((image, index) =>
        imageUrlFromRefImage(refImgList[index]) ?? image,
      ) } : {}),
    }
  }
  if (input.capability === "image.layer-separation") {
    const image = remoteImageUrl(historyArgs.image)
    return {
      ...input,
      sourceImage: image ?? input.sourceImage,
      ...(input.referenceImages ? {
        referenceImages: input.referenceImages.map((item, index) => index === 0 ? image ?? item : item),
      } : {}),
    }
  }
  if (input.capability === "video.generate") {
    if (getVideoInputMode(input) === "multi-reference") {
      const imageList = Array.isArray(historyArgs.image_list) ? historyArgs.image_list : []
      const referenceImages = imageList
        .map((item: unknown) => imageUrlFromVideoListImage(item))
        .filter((item): item is string => Boolean(item))
      return {
        ...input,
        referenceImages: referenceImages.length > 0 ? referenceImages : input.referenceImages,
      }
    }
    const firstFrame = remoteImageUrl(historyArgs.image)
    const lastFrame = remoteImageUrl(historyArgs.image_tail)
    return {
      ...input,
      referenceImages: [firstFrame, lastFrame].filter((item): item is string => Boolean(item)).length > 0
        ? [firstFrame, lastFrame].filter((item): item is string => Boolean(item))
        : input.referenceImages,
      extra: {
        ...(input.extra ?? {}),
        ...(firstFrame ? { firstFrame } : {}),
        ...(lastFrame ? { lastFrame } : {}),
      },
    }
  }
  if (input.capability === "image.upscale") {
    return {
      ...input,
      sourceImage: remoteImageUrl(historyArgs.image_base64) ?? input.sourceImage,
    }
  }
  if (input.capability === "image.cutout") {
    const imageList = Array.isArray(historyArgs.image_list) ? historyArgs.image_list : []
    return {
      ...input,
      sourceImage: imageList.map(imageUrlFromRefImage).find((item): item is string => Boolean(item)) ?? input.sourceImage,
    }
  }
  if (input.capability === "image.inpaint") {
    const compositeImage = remoteImageUrl(historyArgs.image_base64)
    return {
      ...input,
      extra: {
        ...(input.extra ?? {}),
        ...(compositeImage ? { compositeImage } : {}),
      },
    }
  }
  if (input.capability === "image.outpaint") {
    return {
      ...input,
      sourceImage: remoteImageUrl(historyArgs.image_base64) ?? input.sourceImage,
    }
  }
  return input
}

function compactRequestWithHistory(requestBody: JsonRecord, capability: StudioCapability, historyArgs?: JsonRecord) {
  if (!historyArgs) return requestBody
  const next = structuredClone(requestBody) as JsonRecord
  const args = next.args
  if (!args || typeof args !== "object" || Array.isArray(args)) return next
  if (capability === "image.generate") {
    const refImgList = Array.isArray(historyArgs.ref_img_list) ? historyArgs.ref_img_list : []
    const current = Array.isArray((args as JsonRecord).ref_img_list) ? (args as JsonRecord).ref_img_list as unknown[] : []
    ;(args as JsonRecord).ref_img_list = current.map((item: unknown, index: number) => {
      const url = imageUrlFromRefImage(refImgList[index])
      if (!url || !item || typeof item !== "object" || Array.isArray(item)) return item
      return { ...(item as JsonRecord), image_base64: url }
    })
    return next
  }
  if (capability === "image.layer-separation") {
    const image = remoteImageUrl(historyArgs.image)
    if (image) (args as JsonRecord).image = image
    return next
  }
  if (capability === "video.generate") {
    if (Array.isArray((args as JsonRecord).image_list)) {
      const historyImageList = Array.isArray(historyArgs.image_list) ? historyArgs.image_list : []
      const current = (args as JsonRecord).image_list as unknown[]
      ;(args as JsonRecord).image_list = current.map((item: unknown, index: number) => {
        const url = imageUrlFromVideoListImage(historyImageList[index])
        if (!url || !item || typeof item !== "object" || Array.isArray(item)) return item
        return { ...(item as JsonRecord), image: url }
      })
      return next
    }
    const firstFrame = remoteImageUrl(historyArgs.image)
    const lastFrame = remoteImageUrl(historyArgs.image_tail)
    if (firstFrame) (args as JsonRecord).image = firstFrame
    if (lastFrame) (args as JsonRecord).image_tail = lastFrame
    return next
  }
  if (capability === "image.upscale" || capability === "image.inpaint" || capability === "image.outpaint") {
    const image = remoteImageUrl(historyArgs.image_base64)
    if (image) (args as JsonRecord).image_base64 = image
    return next
  }
  if (capability === "image.cutout") {
    const historyImageList = Array.isArray(historyArgs.image_list) ? historyArgs.image_list : []
    const current = Array.isArray((args as JsonRecord).image_list) ? (args as JsonRecord).image_list as unknown[] : []
    ;(args as JsonRecord).image_list = current.map((item: unknown, index: number) => {
      const url = imageUrlFromRefImage(historyImageList[index])
      if (!url || !item || typeof item !== "object" || Array.isArray(item)) return item
      return { ...(item as JsonRecord), image_base64: url }
    })
    return next
  }
  return next
}

function compactRequestWithInputMedia(requestBody: JsonRecord, input: ImageGenerateInput, capability: StudioCapability) {
  const next = structuredClone(requestBody) as JsonRecord
  const args = next.args
  if (!args || typeof args !== "object" || Array.isArray(args)) return next
  if (capability === "image.generate") {
    const current = Array.isArray((args as JsonRecord).ref_img_list) ? (args as JsonRecord).ref_img_list as unknown[] : []
    ;(args as JsonRecord).ref_img_list = current.map((item: unknown, index: number) => {
      const replacement = input.referenceImages?.[index]
      if (!replacement || replacement.startsWith("data:image/") || !item || typeof item !== "object" || Array.isArray(item)) return item
      return { ...(item as JsonRecord), image_base64: replacement }
    })
    return next
  }
  if (capability === "image.layer-separation") {
    const source = input.sourceImage ?? input.referenceImages?.[0]
    if (source && !source.startsWith("data:image/")) {
      ;(args as JsonRecord).image = source
    }
    return next
  }
  if (capability === "video.generate") {
    if (Array.isArray((args as JsonRecord).image_list)) {
      const current = (args as JsonRecord).image_list as unknown[]
      ;(args as JsonRecord).image_list = current.map((item: unknown, index: number) => {
        const replacement = input.referenceImages?.[index]
        if (!replacement || replacement.startsWith("data:image/") || !item || typeof item !== "object" || Array.isArray(item)) return item
        return { ...(item as JsonRecord), image: replacement }
      })
      return next
    }
    const firstFrame = typeof input.extra?.firstFrame === "string" ? input.extra.firstFrame : input.referenceImages?.[0]
    const lastFrame = typeof input.extra?.lastFrame === "string" ? input.extra.lastFrame : input.referenceImages?.[1]
    if (firstFrame && !firstFrame.startsWith("data:image/")) (args as JsonRecord).image = firstFrame
    if (lastFrame && !lastFrame.startsWith("data:image/")) (args as JsonRecord).image_tail = lastFrame
    return next
  }
  if (capability === "image.upscale" || capability === "image.outpaint") {
    if (input.sourceImage && !input.sourceImage.startsWith("data:image/")) {
      ;(args as JsonRecord).image_base64 = input.sourceImage
    }
    return next
  }
  if (capability === "image.cutout") {
    const current = Array.isArray((args as JsonRecord).image_list) ? (args as JsonRecord).image_list as unknown[] : []
    ;(args as JsonRecord).image_list = current.map((item: unknown, index: number) => {
      if (index !== 0 || !input.sourceImage || input.sourceImage.startsWith("data:image/") || !item || typeof item !== "object" || Array.isArray(item)) return item
      return { ...(item as JsonRecord), image_base64: input.sourceImage }
    })
    return next
  }
  if (capability === "image.inpaint") {
    const compositeImage = typeof input.extra?.compositeImage === "string" ? input.extra.compositeImage : undefined
    if (compositeImage && !compositeImage.startsWith("data:image/")) {
      ;(args as JsonRecord).image_base64 = compositeImage
    }
    return next
  }
  return next
}

// ===== 涂鸦编辑：主体识别（图层拆分）与交互编辑 =====

// 图层拆分的任务类型：把一张图拆成一张底图和若干图层，每个图层是图里的一个主体（带透明底的图片、位置、名称和描述），
// 用来识别涂鸦编辑里点选的主体物。只传一张图（image）
export const LAYER_DECOMPOSITION_TASK_TYPE = "layer_dec_jimeng"
// 涂鸦编辑发送时用的交互编辑任务类型：一张图（带涂鸦标记）加提示词，提示词里用 <bbox> 坐标指定要编辑的主体。
// 测试环境实测：网关没有专门的交互编辑任务类型，复用 Seedream 5.0 Pro 的生图任务 txt2img_jimeng_v2 即可。
// 网关以后提供专门的类型时，用环境变量 IMAGE_INTERACTIVE_EDIT_TASK_TYPE 配置，不必改代码
const DEFAULT_INTERACTIVE_EDIT_TASK_TYPE = "txt2img_jimeng_v2"
// 这两个任务的分辨率（请求里的 mode）
export const DOODLE_EDIT_RESOLUTIONS = ["1K", "1.5K", "2K"] as const
// 主体识别最长等待这么久：创建任务后要轮询，等图片拆分完成
const LAYER_DECOMPOSITION_TIMEOUT_MS = 180_000

export type ImageLayer = {
  image: string
  zIndex: number
  size?: string
  outputFormat?: string
  // 图层在底图上的位置 [左, 上, 右, 下]：absolute 是底图像素坐标，normalized 是 0~1000 的归一化坐标
  boundingBox?: { absolute?: number[]; normalized?: number[] }
  name?: string
  description?: string
}

// 交互编辑在网关上的任务类型
export function interactiveEditTaskType() {
  return env("IMAGE_INTERACTIVE_EDIT_TASK_TYPE")?.trim() || DEFAULT_INTERACTIVE_EDIT_TASK_TYPE
}

// 从 PNG、JPEG 图片的二进制数据里读出宽高（图层拆分的请求里要传图片的尺寸）；读不出来时不返回
export function imageSizeFromBytes(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG：8 字节的签名之后是 IHDR 块，宽、高各占 4 个字节
  if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  // JPEG：从文件头（FF D8）开始找 SOF 段（FF C0~FF CF，除去 C4、C8、CC），段里依次是长度、精度、高、宽
  if (view.byteLength >= 4 && view.getUint16(0) === 0xffd8) {
    let offset = 2
    while (offset + 9 <= view.byteLength) {
      if (view.getUint8(offset) !== 0xff) {
        offset++
        continue
      }
      const marker = view.getUint8(offset + 1)
      // 连续填充的 FF 跳过；没有长度字段的段（SOI、RST、TEM）直接越过
      if (marker === 0xff) {
        offset++
        continue
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      const length = view.getUint16(offset + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) }
      }
      offset += 2 + length
    }
  }
  return undefined
}

// 图片数据地址（或 base64）对应的图片尺寸；读不出来时按 1024×1024
function imageSize(image: string) {
  return imageSizeFromBytes(new Uint8Array(Buffer.from(dataUrlToBase64(image), "base64"))) ?? { width: 1024, height: 1024 }
}

// 涂鸦编辑的两个请求（图层拆分、交互编辑）在 args 里的参数：
// tag_name 固定是「即梦」，num_image 是生成图片的数量（图层拆分是 1；交互编辑取图片设置里的数量，默认 1），
// target_size 是输出图片的宽高（默认与传入图片的宽高相同；交互编辑在图片设置里修改过尺寸时取修改后的），
// mode 由调用方决定：图层拆分按网关要求传分辨率档位，交互编辑与普通 Seedream 5.0 Pro 生图相同传 styleConfig.mode；
// prompt 在图层拆分时为空、在交互编辑时是提示词。
// 图层拆分用 image 传不带数据地址前缀的 base64；交互编辑的图片已经放在 ref_img_list 里，不再传 image 字段
function doodleEditArgs(input: {
  image: string
  mode: string
  prompt: string
  count?: unknown
  size?: { width: unknown; height: unknown }
  includeImage?: boolean
}) {
  const custom =
    typeof input.size?.width === "number" && typeof input.size.height === "number" && input.size.width > 0 && input.size.height > 0
      ? { width: Math.round(input.size.width), height: Math.round(input.size.height) }
      : undefined
  return {
    tag_name: "即梦",
    num_image: input.count === 1 || input.count === 2 || input.count === 3 || input.count === 4 ? input.count : 1,
    target_size: custom ?? imageSize(input.image),
    mode: input.mode,
    ...(input.includeImage === false ? {} : { image: dataUrlToBase64(input.image) }),
    prompt: input.prompt,
  }
}

// 涂鸦编辑的两个请求（图层拆分、交互编辑）的请求体。参数必须放在 args 里（测试环境实测：放在请求里会返回 500，
// 而且 args 字段不能少）。环境变量 IMAGE_DOODLE_REQUEST_FIELDS 留作备用：top 把参数放到请求里（仍带一个空的 args），
// both 两处都放
function doodleEditRequest(userIdx: string, taskType: string, fields: Record<string, unknown>): JsonRecord {
  const body = { user: { idx: userIdx }, task_type: taskType }
  const placement = env("IMAGE_DOODLE_REQUEST_FIELDS")?.trim()
  if (placement === "top") return { ...body, args: {}, ...fields }
  if (placement === "both") return { ...body, args: fields, ...fields }
  return { ...body, args: fields }
}

function doodleEditResolution(value: unknown) {
  return typeof value === "string" && (DOODLE_EDIT_RESOLUTIONS as readonly string[]).includes(value) ? value : "1K"
}

// 图层分离的分辨率模式：智能（auto）、1K、1.5K、2K；缺省或非法值按智能
export const LAYER_SEPARATION_MODES = ["auto", "1K", "1.5K", "2K"] as const
export function layerSeparationMode(value: unknown) {
  return typeof value === "string" && (LAYER_SEPARATION_MODES as readonly string[]).includes(value) ? value : "auto"
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function objects(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : isRecord(value) ? [value] : []
}

const DEFAULT_LAYER_DECOMPOSITION_RETRY = 3

// 整单重试次数（含首次尝试），默认 3 次，可用 IMAGE_LAYER_DECOMPOSE_RETRY 覆盖
export function layerDecompositionMaxAttempts() {
  const value = Number(env("IMAGE_LAYER_DECOMPOSE_RETRY"))
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : DEFAULT_LAYER_DECOMPOSITION_RETRY
}

// 轮询时的网络错误与网关 5xx/限流错误可以继续等待，不立即将任务判失败
export function isRetryableLayerDecompositionPollError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return /network failed/i.test(message) || /(?:status=(?:408|409|425|429|5\d\d)\b|resp_code=\d+)/.test(message)
}

// 主体识别的图层拆分请求：单图，prompt 为空，分辨率按传入档位（默认 1K），尺寸取图片本身
export function buildLayerDecompositionRequestBody(input: { image: string; resolution?: unknown }, context: { userIdx: string }) {
  return doodleEditRequest(
    context.userIdx,
    LAYER_DECOMPOSITION_TASK_TYPE,
    doodleEditArgs({ image: input.image, mode: doodleEditResolution(input.resolution), prompt: "" }),
  )
}

// 图层分离的请求：任务类型为 layer_dec_jimeng，使用单图 image（不带 ref_img_list）、不做主体识别；
// prompt 透传前端文案，mode 透传前端分辨率（智能为 auto，其余为 1K/1.5K/2K）；
// 输出尺寸的换算与交互编辑一致：优先自定义宽高，其次分辨率档位 + 宽高比对应的官方尺寸，
// 再其次比例预设尺寸，最后与传入图片尺寸相同
export async function buildLayerSeparationRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const ratio = getStudioAspectRatio(input)
  const custom =
    typeof input.extra?.width === "number" && typeof input.extra?.height === "number" && input.extra.width > 0 && input.extra.height > 0
      ? { width: input.extra.width, height: input.extra.height }
      : undefined
  const resolutionSize = getStudioDoodleResolutionSize(
    typeof input.extra?.resolution === "string" ? input.extra.resolution : undefined,
    ratio,
  )
  const preset = ratio ? getInternalTargetSize("Seedream 5.0 Pro", ratio) : undefined
  const size = custom ?? resolutionSize ?? preset
  const image = await getSourceImageDataUrl(input)
  return doodleEditRequest(context.userIdx, LAYER_DECOMPOSITION_TASK_TYPE, doodleEditArgs({
    image,
    mode: layerSeparationMode(input.extra?.mode),
    prompt: input.prompt,
    count: 1,
    size,
  }))
}

// 交互编辑的请求：单图（带涂鸦标记）加提示词。生成图片的数量、选择的比例和尺寸来自涂鸦编辑弹框里的图片设置。
// 输出图片的尺寸（target_size）与普通 Seedream 5.0 Pro 生图相同，通过像素宽高传递：
// 优先使用图片设置里的宽高（包括分辨率下拉换算出的官方分辨率表尺寸），没有时按分辨率档位 + 宽高比换算，
// 再没有时取这个比例在 Seedream 5.0 Pro 下对应的预设尺寸，最后与传入图片的尺寸相同。
// mode 也与普通 Seedream 5.0 Pro 生图相同（取 styleConfig.mode，默认 performance），不再把 1K/1.5K/2K 放进 mode。
// ref_img_list（参考图列表）与会话区的生图请求格式相同：每一项的 ref_type 是 kontext，image_base64 是带数据地址前缀的图片。
// 这里放的是涂鸦编辑之后的原图，交互编辑请求只通过它传图，不再带 image 字段
async function buildInteractiveEditRequestBody(input: ImageGenerateInput, context: InternalRequestContext) {
  const ratio = getStudioAspectRatio(input)
  const custom =
    typeof input.extra?.width === "number" && typeof input.extra?.height === "number" && input.extra.width > 0 && input.extra.height > 0
      ? { width: input.extra.width, height: input.extra.height }
      : undefined
  const resolutionSize = getStudioDoodleResolutionSize(
    typeof input.extra?.resolution === "string" ? input.extra.resolution : undefined,
    ratio,
  )
  const preset = ratio ? getInternalTargetSize("Seedream 5.0 Pro", ratio) : undefined
  const size = custom ?? resolutionSize ?? preset
  const image = await getSourceImageDataUrl(input)
  const mode = input.extra && typeof input.extra.mode === "string" ? input.extra.mode : context.styleConfig.mode
  return doodleEditRequest(context.userIdx, interactiveEditTaskType(), {
    ...doodleEditArgs({ image, mode, prompt: input.prompt, count: input.count, size, includeImage: false }),
    ref_img_list: [{ ref_type: "kontext", image_base64: image }],
  })
}

// 从图层拆分任务的返回里取出底图和图层。底图的 z_index 是 0，其余是各个图层，按 z_index 从小到大排列。
// 结果可能在创建任务的响应里直接返回，也可能在查询任务的响应里；它的位置也不固定：可能在返回数据（或 result、data、
// results_v2 的每一项）的 output 字段里，也可能就是这些对象本身，所以都找一遍
export function extractImageLayers(response: unknown) {
  const containers = [response, objects((response as JsonRecord)?.result), objects((response as JsonRecord)?.data)].flatMap(objects)
  const outputs = containers
    .flatMap((container) => [container.output, ...objects(container.results_v2).map((item) => item.output), container])
    .filter(isRecord)
  const output = outputs.find((item) => Array.isArray(item.layers)) ?? outputs.find((item) => typeof item.image === "string") ?? outputs[0]
  if (!output) return { image: "", layers: [] as ImageLayer[] }
  // 网关可能直接返回 base64，也可能返回 data:image 地址或 http(s) 地址；统一成前端可渲染的图片地址
  const normalizedImage = (value: unknown) => {
    if (typeof value !== "string") return ""
    const trimmed = value.trim()
    if (!trimmed) return ""
    if (/^(https?:\/\/|data:image\/)/i.test(trimmed)) return trimmed
    const compact = trimmed.replace(/\s+/g, "")
    return compact.length >= 100 && /^[A-Za-z0-9+/=]+$/.test(compact) ? base64ToDataUrl(compact) : trimmed
  }
  const coordinates = (value: unknown) => (Array.isArray(value) ? value.map(Number) : undefined)
  const parsed = objects(output.layers).map((layer) => {
    const box = layer.bounding_box ?? layer.boundingBox
    return {
      image: normalizedImage(layer.image),
      zIndex: Number(layer.z_index ?? layer.zIndex ?? 0),
      size: typeof layer.size === "string" ? layer.size : undefined,
      outputFormat: typeof layer.output_format === "string"
        ? layer.output_format
        : typeof layer.outputFormat === "string" ? layer.outputFormat : undefined,
      boundingBox: isRecord(box) ? { absolute: coordinates(box.absolute), normalized: coordinates(box.normalized) } : undefined,
      name: typeof layer.name === "string" ? layer.name : undefined,
      description: typeof layer.description === "string" ? layer.description : undefined,
    }
  })
  const layers = parsed.filter((layer) => layer.zIndex > 0).sort((a, b) => a.zIndex - b.zIndex)
  // 底图优先取 z_index 为 0 的图层；个别响应只把底图放在 output.image 里
  const baseLayerImage = parsed.find((layer) => layer.zIndex === 0 && layer.image)?.image
  const image = baseLayerImage || normalizedImage(output.image) || ""
  return { image, layers }
}

// 主体识别：调用图层拆分接口，返回底图和各个图层。
// layer_dec_jimeng 偶发成功但 output=null，因此整单重试（默认 3 次，可用 IMAGE_LAYER_DECOMPOSE_RETRY 覆盖）。
export async function decomposeImageLayers(input: { image: string; resolution?: string }) {
  const requestBody = buildLayerDecompositionRequestBody(input, { userIdx: env("IMAGE_USER_IDX") ?? DEFAULT_USER_IDX })
  const createTaskUrl = env("IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL") ?? DEFAULT_LAYER_DECOMPOSE_CREATE_TASK_URL
  // 查询统一走主网关；nexo 查询接口在测试环境稳定 500
  const queryTaskBaseUrl = env("IMAGE_QUERY_TASK_BASE_URL") ?? DEFAULT_QUERY_TASK_BASE_URL
  const maxAttempts = layerDecompositionMaxAttempts()
  let lastResult: { image: string; layers: ImageLayer[] } = { image: "", layers: [] }
  let lastError: Error | undefined
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    lastError = undefined
    // 创建任务的接口会立即返回任务号（异步任务）；如果响应里直接带着结果，就直接使用
    const created = await createTask(createTaskUrl, requestBody, LAYER_DECOMPOSITION_TIMEOUT_MS)
    const direct = extractImageLayers(created)
    if (direct.layers.length > 0 || direct.image) return direct
    // 响应里没有带着结果时，按异步任务处理：用任务号轮询，直到任务成功或失败
    const taskId = getTaskId(created, InternalCreateUnknownError)
    const startedAt = Date.now()
    while (Date.now() - startedAt < LAYER_DECOMPOSITION_TIMEOUT_MS) {
      let response
      try {
        response = await queryTask(queryTaskBaseUrl, taskId)
      } catch (error) {
        if (!isRetryableLayerDecompositionPollError(error)) throw error
        await sleep(2500)
        continue
      }
      if (isSuccessResponse(response)) {
        const result = extractImageLayers(response)
        if (result.layers.length > 0 || result.image) return result
        // 成功但 output=null：记录空结果并进入下一轮整单重试
        lastResult = result
        lastError = undefined
        break
      }
      if (isFailureResponse(response)) {
        lastError = new Error(queryTaskFailureMessage(response))
        break
      }
      await sleep(2500)
    }
    if (Date.now() - startedAt >= LAYER_DECOMPOSITION_TIMEOUT_MS && !lastError) {
      lastError = new Error("主体识别超时，请重试")
    }
  }
  if (lastError) throw lastError
  return lastResult
}

export async function createInternalGeneration(
  input: ImageGenerateInput,
  lifecycle?: { onDispatch: () => void; onAccepted: (task: ImageGenerationTask) => void },
): Promise<ImageGenerationTask> {
  const capability = input.capability
  const unavailableModelMessage =
    (capability === "image.generate" || capability === "image.layer-separation") &&
    studioModelUnavailableMessage(input.styleModel ?? "qwen")
  if (unavailableModelMessage) throw new Error(unavailableModelMessage)
  const toolAction = toolActionForCapability(capability)
  const layerDecomposition = capability === "image.layer-separation"
  // 图层分离/拆分的创建走 nexo 网关的 layer_dec_jimeng 任务；查询仍走主网关
  const createTaskUrl = layerDecomposition
    ? env("IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL") ?? DEFAULT_LAYER_DECOMPOSE_CREATE_TASK_URL
    : env("IMAGE_CREATE_TASK_URL") ?? DEFAULT_CREATE_TASK_URL
  const historyUrl = env("IMAGE_GET_HISTORY_URL") ?? DEFAULT_GET_HISTORY
  const userIdx = input.extra && typeof input.extra.userIdx === "string" ? input.extra.userIdx : env("IMAGE_USER_IDX") ?? DEFAULT_USER_IDX
  const ignoredReferenceImages = resolveReferenceImages(input)
  const generationMode: InternalTaskType = "txt2img"
  const styleModel = input.styleModel
  const styleConfig = getInternalStyleConfig(styleModel)
  const configuredTargetSize = getInternalTargetSize(styleModel, getStudioAspectRatio(input))

  const targetSize = {
    width: Number(input.extra && typeof input.extra.width === "number" ? input.extra.width : configuredTargetSize.width),
    height: Number(input.extra && typeof input.extra.height === "number" ? input.extra.height : configuredTargetSize.height),
  }
  // 涂鸦编辑的交互编辑由前端标记（extra.doodleEdit），任务类型由这里决定，不受所选风格模型的影响；
  // 图层分离走图层拆分任务 layer_dec_jimeng
  const taskType =
    (input.extra?.doodleEdit === true ? interactiveEditTaskType() : undefined) ??
    (layerDecomposition || input.extra?.taskType === LAYER_DECOMPOSITION_TASK_TYPE
      ? LAYER_DECOMPOSITION_TASK_TYPE
      : undefined) ??
    getTaskType({
      generationMode,
      styleModel,
      taskType: input.extra && typeof input.extra.taskType === "string" ? input.extra.taskType : styleConfig.taskType,
    })

  const requestBody = await buildInternalRequestBody(input, {
    userIdx,
    styleConfig,
    targetSize,
    taskType,
  })
  // 涂鸦编辑请求里的 tag_name 按网关的要求固定是「即梦」，不是模型名：这时按实际选择的风格模型判断模型是否可用
  const unavailableTaskMessage = historicalStudioModelUnavailableMessage({
    capability,
    ...(input.extra?.doodleEdit === true || layerDecomposition ? { styleModel } : {}),
    request: requestBody,
  })
  if (unavailableTaskMessage) throw new Error(unavailableTaskMessage)
  const requestTaskType = typeof requestBody.task_type === "string" ? requestBody.task_type : taskType
  const debugRequest = {
    url: createTaskUrl,
    method: METHOD,
    ignoredReferenceImageCount: ignoredReferenceImages.length,
    body: requestBody,
  }

  const createTimeoutMs = timeoutMsFor(
    "IMAGE_CREATE_TIMEOUT_MS",
    Number(input.extra && typeof input.extra.createTimeoutMs === "number" ? input.extra.createTimeoutMs : DEFAULT_TIMEOUT_MS),
  )

  console.log("[studio.internel] request", JSON.stringify(redactImagePayload(debugRequest), null, 2))
  lifecycle?.onDispatch()
  const createJson = await createTask(createTaskUrl, requestBody, createTimeoutMs)
  const taskId = getTaskId(createJson, InternalCreateUnknownError)
  const persistedInput = normalizePersistedInput(input)
  // Persist the accepted task before optional history enrichment can delay us.
  lifecycle?.onAccepted({
    provider: "internel",
    model: requestTaskType,
    capability,
    toolAction,
    taskId,
    input: persistedInput,
    request: compactRequestWithInputMedia(requestBody, persistedInput, capability),
  })
  const historyArgs = await getHistoryTasks(historyUrl, userIdx, createTimeoutMs)
    .then((history) => history.find((item) => String(item.task_id ?? "") === String(taskId))?.args)
    .catch((error) => {
      console.warn("[studio.internel] get_history failed", error)
      return undefined
    })
  const compactedInput = compactInputWithHistory(persistedInput, historyArgs)
  const compactedRequest = compactRequestWithHistory(
    compactRequestWithInputMedia(requestBody, persistedInput, capability),
    capability,
    historyArgs,
  )
  return {
    provider: "internel",
    model: requestTaskType,
    capability,
    toolAction,
    taskId,
    input: compactedInput,
    request: compactedRequest,
  }
}

export async function queryInternalGeneration(task: ImageGenerationTask): Promise<ImageGenerationQuery> {
  const queryJson = await queryTask(env("IMAGE_QUERY_TASK_BASE_URL") ?? DEFAULT_QUERY_TASK_BASE_URL, task.taskId)
  if (!businessCodeOk(queryJson) && !isFailureResponse(queryJson)) {
    throw new Error(
      [
        "query_task returned retryable response.",
        `taskId=${task.taskId}`,
        `resp_code=${queryJson.resp_code}`,
        `resp_msg=${queryJson.resp_msg ?? ""}`,
      ].join("\n"),
    )
  }
  const status = normalizeTaskStatus(queryJson)
  const videos = status === "succeeded" && task.capability === "video.generate" ? extractInternalVideos(queryJson) : []
  const layerResult =
    status === "succeeded" && task.capability === "image.layer-separation" ? extractImageLayers(queryJson) : undefined
  const extractedImages = status === "succeeded"
    ? extractInternalImages(queryJson).filter((url) => task.capability !== "video.generate" || !isRenderableVideoUrl(url) && !videos.includes(url))
    : []
  // 图层分离只保留底图作为结果图片，拆分出的各个图层放在 layers 里单独返回
  const images = layerResult
    ? layerResult.image
      ? [layerResult.image]
      : extractedImages.slice(0, 1)
    : extractedImages
  return {
    provider: "internel",
    model: task.model,
    capability: task.capability,
    toolAction: task.toolAction,
    taskId: task.taskId,
    duration: task.input ? getVideoDuration(task.input) : undefined,
    status,
    rawStatus: getTaskStatus(queryJson),
    progress: getTaskProgress(queryJson),
    order: getTaskOrder(queryJson),
    error: status === "failed" ? queryTaskFailureMessage(queryJson) : undefined,
    images: [
      ...images.map((url) => ({ kind: "image" as const, url })),
      ...videos.map((url) => ({ kind: "video" as const, url })),
    ],
    ...(layerResult?.layers.length ? { layers: layerResult.layers } : {}),
    request: task.request,
    raw: queryJson,
  }
}

async function pollInternalGeneration(input: ImageGenerateInput, task: ImageGenerationTask) {
  const pollIntervalMs = Number(input.extra && typeof input.extra.pollIntervalMs === "number" ? input.extra.pollIntervalMs : 2000)
  const maxPollCount = Number(input.extra && typeof input.extra.maxPollCount === "number" ? input.extra.maxPollCount : 900)
  let lastQuery: ImageGenerationQuery | undefined

  for (let i = 1; i <= maxPollCount; i++) {
    let query: ImageGenerationQuery
    try {
      query = await queryInternalGeneration(task)
    } catch (error) {
      // 轮询遇到网络错误或网关 5xx 时继续等待，不立即把任务判失败
      if (!isRetryableLayerDecompositionPollError(error)) throw error
      if (i < maxPollCount) await sleep(pollIntervalMs)
      continue
    }
    lastQuery = query
    if (query.status === "succeeded") return query

    if (query.status === "failed") {
      console.error("[studio.internel] query_task returned failure", {
        taskId: task.taskId,
        status: query.rawStatus,
        progress: query.progress,
        response: query.raw,
      })
      throw new Error(query.error ?? "生成任务失败")
    }

    if (i < maxPollCount) {
      await sleep(pollIntervalMs)
    }
  }

  throw new Error(
    [
      "query_task timed out.",
      `taskId=${task.taskId}`,
      `lastResponse=${JSON.stringify(lastQuery?.raw, null, 2)}`,
    ].join("\n"),
  )
}

export async function executeInternelImageGenerate(input: ImageGenerateInput): Promise<ImageGenerateOutput> {
  const maxAttempts = input.capability === "image.layer-separation" ? layerDecompositionMaxAttempts() : 1
  let lastError: Error | undefined
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const task = await createInternalGeneration(input)
    const query = await pollInternalGeneration(input, task)
    // 图层分离成功但无底图（output=null）时整单重试
    if (input.capability === "image.layer-separation" && query.images.length === 0 && !(query.layers?.length)) {
      lastError = new Error("图层分离结果为空，请重试")
      continue
    }
    return query
  }
  throw lastError ?? new Error("图层分离结果为空，请重试")
}

export const InternelImageGenerateTool = Tool.define<
  typeof Parameters,
  Metadata,
  never
>("internel_image_generate", Effect.succeed({
  description: "Generate or edit images through the built-in internal image generation tool.",
  parameters: Parameters,
  execute: (params: {
    capability?: StudioCapability
    prompt: string
    styleModel?: string
    aspectRatio?: string
    count?: number
    referenceImages?: string[]
    sourceImage?: string
    extra?: Record<string, unknown>
  }) =>
    Effect.promise(async () => {
      const result = await executeInternelImageGenerate({
        capability: params.capability ?? "image.generate",
        prompt: params.prompt,
        styleModel: params.styleModel,
        aspectRatio: params.aspectRatio,
        count: params.count,
        referenceImages: params.referenceImages ? [...params.referenceImages] : undefined,
        sourceImage: params.sourceImage,
        extra: params.extra,
      })
      const attachments = result.images.map((image, index) => ({
        type: "file" as const,
        mime: "image/png",
        url: image.url,
        filename: `internel-${index + 1}.png`,
      }))
      const outputImages = attachments.map((item) => item.url)
      return {
        title: "Internal image generation",
        metadata: {
          request: {
            createTaskUrl: env("IMAGE_CREATE_TASK_URL") ?? DEFAULT_CREATE_TASK_URL,
            queryTaskBaseUrl: env("IMAGE_QUERY_TASK_BASE_URL") ?? DEFAULT_QUERY_TASK_BASE_URL,
            userIdx: params.extra && typeof params.extra.userIdx === "string" ? params.extra.userIdx : env("IMAGE_USER_IDX") ?? DEFAULT_USER_IDX,
            ignoredReferenceImageCount: resolveReferenceImages(params).length,
            body: redactImagePayload(result.request),
          },
          response: summarizeInternalOutput(result.raw),
          statusCode: 200,
        },
        output: JSON.stringify(
          {
            ok: true,
            provider: result.provider,
            capability: result.capability ?? params.capability ?? "image.generate",
            toolAction: result.toolAction,
            taskId: result.taskId,
            model: result.model,
            duration: result.duration,
            aspectRatio: params.aspectRatio,
            width: params.extra && typeof params.extra.width === "number" ? params.extra.width : undefined,
            height: params.extra && typeof params.extra.height === "number" ? params.extra.height : undefined,
            imageCount: result.images.length,
            images: outputImages,
            primaryImage: outputImages[0] ?? null,
            ...(result.layers?.length ? { layers: result.layers } : {}),
          },
          null,
          2,
        ),
        attachments,
      }
    }).pipe(Effect.orDie),
}))
