import { boardTemplateContent } from "@opencode-ai/core/studio-board-template"
import { effectiveStyleTemplate, styleTemplatePromptPayload, templateFixedImages, StudioGenerationRestorationInput } from "@opencode-ai/core/studio-style-template"
import { InternalCreateRejectedError, InternalCreateUnknownError, InternalRebootRejectedError } from "@/tool/internel_image_generate"
import { StudioBoardOperationTable } from "./studio-board.sql"
import { boardRebootBaseline, boardRebootFailedAgain } from "./studio-board-reboot"
import { BoardSubmission } from "@opencode-ai/core/studio-board"
import {
  attachBoardGeneration,
  previousBoardSubmission,
  validateBoardSubmission,
  boardRebootOperation,
  boardPendingReboots,
  finishBoardReboot,
  BoardError,
} from "./studio-board-service"
import { executeJimengImageGenerate, summarizeJimengOutput } from "@/tool/jimeng_image_generate"
import { historicalStudioModelUnavailableMessage, studioModelUnavailableMessage } from "@opencode-ai/core/studio/model-availability"
import {
  cancelInternalGeneration,
  createInternalGeneration,
  decomposeImageLayers,
  generatePromptFromImage,
  layerDecompositionMaxAttempts,
  queryInternalGeneration,
  rebootInternalGeneration,
  summarizeInternalOutput,
  type ImageLayer,
  type PromptGenResponse,
} from "@/tool/internel_image_generate"
import {
  deleteInternalStyleTemplate,
  generateStyleDescriptionStream,
  getInternalStyleTemplate,
  listInternalStyleTemplates,
  publishInternalStyleTemplate,
  searchInternalStyleTemplateUsers,
  updateInternalStyleTemplate,
  type StyleDescriptionGenRequest,
  type StyleDescriptionGenStreamEvent,
  type StyleTemplateDetailRequest,
  type StyleTemplateDeleteRequest,
  type StyleTemplateListRequest,
  type StyleTemplateListItem,
  type StyleTemplateListResult,
  type StyleTemplatePublishRequest,
  type StyleTemplateUpdatePayload,
  type StyleTemplateUpdateRequest,
  type StyleTemplateUserSearchItem,
  type StyleTemplateUserSearchRequest,
} from "@/tool/internel_style_template"
import z from "zod"
import * as Database from "@/storage/db"
import { and, eq, inArray, lte, or } from "@/storage/db"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { ModelID, ProviderID } from "@/provider/schema"
import { Provider } from "@/provider/provider"
import { Config } from "@/config/config"
import { LLM } from "@/session/llm"
import { Agent } from "@/agent/agent"
import { SyncEvent } from "@/sync"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { registerDisposer } from "@/effect/instance-registry"
import { makeRuntime } from "@/effect/run-service"
import { Effect, Stream } from "effect"
import { assertCanGenerate, withStudioSubmission } from "./prompt-recommendation-state"
import type { ImageGenerationQuery, ImageGenerationTask, ImageGenerateOutput, StudioCapability } from "./image-provider"
import { generationImageReferences, resolveStudioVideoQualityMode } from "./image-provider"
import { StudioGenerationTable, type StudioGenerationStatus } from "./studio-generation.sql"
import {
  enqueueStudioMediaThumbnails,
  prepareStudioThumbnailMedia,
} from "./studio-media-thumbnail"
import { generationHistorySnapshot, materializeStudioGeneration, studioCustomSizeFields, studioFallbackDetailPrompt } from "./studio-history-service"
import { boardMentionImages } from "@opencode-ai/core/studio-board-mention"

type StudioProvider = "jimeng" | "internel"
const STUDIO_GENERATION_POLL_TIMEOUT_MS = 60 * 60_000
const STUDIO_GENERATION_ABNORMAL_MESSAGE = "生成耗时较长，状态异常，请刷新状态"
const STUDIO_CREATION_LEASE_MS = 45_000
const STUDIO_CREATION_UNKNOWN_MESSAGE = "上游受理结果未知，未取得任务编号。为避免重复生成，已暂停重试，请核对上游任务后处理。"
type StudioPersistedTurn = {
  assistantInfo: MessageV2.Assistant
  toolPart: MessageV2.ToolPart & { state: MessageV2.ToolStateRunning }
}
type StudioAnyPersistedTurn = {
  assistantInfo: MessageV2.Assistant
  toolPart: MessageV2.ToolPart
}

type StudioGenerationRecord = typeof StudioGenerationTable.$inferSelect
export type StudioPromptRefineResult = {
  assistantText: string
  refinedPrompt: string
  effectivePrompt: string
  fallback?: boolean
  raw?: unknown
}
type StudioPromptRefineModelCandidate = {
  providerID: ProviderID
  modelID: ModelID
  source: "small" | "session" | "connected" | "default"
}

type StudioGenerationPromptInput = StudioGenerationRequest & {
  refinedPrompt?: string
  effectivePrompt?: string
  displayPrompt?: string
  detailPrompt?: string
  detailTitle?: string
  initialSessionTitle?: string
  shouldSetSessionTitle?: boolean
  promptRefineFallback?: boolean
}

export type StudioGenerationRequest = {
  sessionID?: string
  board?: BoardSubmission
  capability: StudioCapability
  prompt: string
  displayPrompt?: string
  detailPrompt?: string
  detailTitle?: string
  initialSessionTitle?: string
  shouldSetSessionTitle?: boolean
  refinedPrompt?: string
  effectivePrompt?: string
  promptRefineModels?: Array<{
    providerID: string
    modelID: string
  }>
  styleModel?: string
  aspectRatio?: string
  count?: number
  imageTool?: StudioProvider
  referenceImages?: string[]
  sourceImage?: string
  extra?: Record<string, unknown>
}

export type StudioEditorCapability = "image.upscale" | "image.cutout" | "image.inpaint" | "image.outpaint"

export type StudioEditorEntryRequest = {
  sessionID: string
  capability: StudioEditorCapability
  entryID: string
}

export type StudioEditorEntryResult = {
  entryID: string
  userMessageID: string
  assistantMessageID: string
}

export type StudioPromptGenRequest = {
  base64img: string
}

export type StudioStyleDescriptionGenRequest = StyleDescriptionGenRequest
export type StudioStyleDescriptionGenStreamEvent = StyleDescriptionGenStreamEvent
export type StudioTemplatePublishRequest = StyleTemplatePublishRequest
export type StudioTemplateUpdatePayload = StyleTemplateUpdatePayload
export type StudioTemplateUpdateRequest = StyleTemplateUpdateRequest
export type StudioTemplateDeleteRequest = StyleTemplateDeleteRequest
export type StudioTemplateListRequest = StyleTemplateListRequest
export type StudioTemplateDetailRequest = StyleTemplateDetailRequest
export type StudioTemplateListItem = StyleTemplateListItem
export type StudioTemplateListResult = StyleTemplateListResult
export type StudioTemplateUserSearchItem = StyleTemplateUserSearchItem
export type StudioTemplateUserSearchRequest = StyleTemplateUserSearchRequest

export type StudioGenerationResult = {
  id: string
  status: StudioGenerationStatus
  capability: StudioCapability
  prompt: string
  displayPrompt?: string
  detailPrompt?: string
  detailTitle?: string
  provider: StudioProvider
  toolAction?: "generate_image" | "generate_video" | "super_resolution" | "cutout" | "inpainting" | "outpainting"
  taskType?: string
  task_type?: string
  taskId?: string
  model: string
  styleModel?: string
  aspectRatio: string
  isCustom?: boolean
  width?: number
  height?: number
  videoMode?: "text" | "first_last_frame"
  duration?: string
  videoQualityMode?: "480" | "720" | "1080" | "4k"
  images: {
    id: string
    kind?: "image" | "video"
    url: string
    thumbnailUrl?: string
    thumbnailStatus?: "pending" | "ready" | "failed"
    remoteUrl?: string
    width?: number
    height?: number
    duration?: number
  }[]
  // 图层分离任务拆分出的素材图层（底图在 images 里，其余图层按 zIndex 排列）
  layers?: ImageLayer[]
  request?: unknown
  restorationInput?: StudioGenerationRestorationInput
  restorationError?: string
  response?: unknown
  rawBody?: string
  // 生成任务持久化的参考图 URL（含视频首尾帧），编辑能力不返回，用于资产库置入预填。
  referenceImageUrls?: string[]
  error?: string
  createdAt: number
  progress: number
  order?: number
  rawStatus?: number | string
  updatedAt: number
  completedAt?: number
}

export async function createPromptGen(input: StudioPromptGenRequest): Promise<PromptGenResponse> {
  const result = await generatePromptFromImage(input)
  if (result.resp_code !== 200) {
    throw new Error(result.resp_msg?.trim() || "提示词生成失败")
  }
  if (!result.result?.zh?.trim()) {
    throw new Error("提示词生成结果为空")
  }
  return result
}

// 涂鸦编辑的主体识别：把一张图拆成底图和各个图层，每个图层是图里的一个主体
export async function decomposeLayers(input: { image: string; resolution?: string }): Promise<{ image: string; layers: ImageLayer[] }> {
  const result = await decomposeImageLayers(input)
  if (result.layers.length === 0) throw new Error("未识别到主体")
  return result
}

export async function createStyleDescriptionGenStream(
  input: StudioStyleDescriptionGenRequest,
  handlers: {
    onEvent: (event: StudioStyleDescriptionGenStreamEvent) => void | Promise<void>
    signal?: AbortSignal
  },
) {
  await generateStyleDescriptionStream(input, handlers)
}

export async function publishTemplate(input: StudioTemplatePublishRequest): Promise<unknown> {
  return publishInternalStyleTemplate(input)
}

export async function updateTemplate(input: StudioTemplateUpdateRequest): Promise<unknown> {
  return updateInternalStyleTemplate(input)
}

export async function deleteTemplate(input: StudioTemplateDeleteRequest): Promise<unknown> {
  return deleteInternalStyleTemplate(input)
}

export async function listTemplates(input: StudioTemplateListRequest): Promise<StudioTemplateListResult> {
  return listInternalStyleTemplates(input)
}

export async function getTemplateDetail(input: StudioTemplateDetailRequest): Promise<StudioTemplateListItem> {
  return getInternalStyleTemplate(input)
}

export async function searchTemplateUsers(
  input: StudioTemplateUserSearchRequest,
): Promise<StudioTemplateUserSearchItem[]> {
  return searchInternalStyleTemplateUsers(input)
}

export type StudioGenerationAccepted = Pick<
  StudioGenerationResult,
  | "id"
  | "status"
  | "capability"
  | "prompt"
  | "displayPrompt"
  | "detailPrompt"
  | "detailTitle"
  | "provider"
  | "model"
  | "styleModel"
  | "aspectRatio"
  | "isCustom"
  | "width"
  | "height"
  | "taskId"
  | "images"
  | "referenceImageUrls"
  | "progress"
  | "order"
  | "rawStatus"
  | "error"
  | "createdAt"
  | "updatedAt"
  | "completedAt"
> & {
  sessionID: string
}

function resolveProvider(input: StudioGenerationRequest): StudioProvider {
  if (input.capability !== "image.generate") return "internel"
  if (input.imageTool) return input.imageTool
  if (input.extra?.imageTool === "internel") return "internel"
  return "jimeng"
}

function toolActionForCapability(capability: StudioCapability) {
  if (capability === "video.generate") return "generate_video"
  if (capability === "image.upscale") return "super_resolution"
  if (capability === "image.cutout") return "cutout"
  if (capability === "image.inpaint") return "inpainting"
  if (capability === "image.outpaint") return "outpainting"
  return "generate_image"
}

function isVideoKind(kind?: string) {
  return kind === "video"
}

function videoMode(input: StudioGenerationRequest) {
  const value = input.extra?.videoMode
  if (value === "text" || value === "first_last_frame") return value
  return (input.referenceImages?.length ?? 0) > 0 ? "first_last_frame" : "text"
}

function videoDuration(input: StudioGenerationRequest) {
  const value = input.extra?.duration
  if (typeof value !== "string") return "5"
  const n = Number(value)
  return Number.isInteger(n) && n >= 4 && n <= 15 ? value : "5"
}

function videoQualityMode(input: StudioGenerationRequest): "480" | "720" | "1080" | "4k" {
  return resolveStudioVideoQualityMode(input) ?? "480"
}

function isEditorGenerationCapability(capability: StudioCapability) {
  return (
    capability === "image.upscale" ||
    capability === "image.cutout" ||
    capability === "image.inpaint" ||
    capability === "image.outpaint"
  )
}

// 历史置入预填用的参考图 URL 列表，顺序为首帧、尾帧、其余参考图（去重）。
// 编辑能力（变清晰/抠图/重绘/扩图）的输入是操作源图而非参考图，置入走只读路径，不返回。
// 优先取 task.input（URL 瘦身方案落库的三方 URL 版），回退 input（创建时的原始值）。
// 首尾帧模式下 referenceImages 本身已含首尾帧，与会话视图 buildStudioInputImages 同口径去重。
function generationReferenceImageUrls(
  capability: StudioCapability,
  data: ReturnType<typeof generationRequest>,
): { referenceImageUrls?: string[] } {
  if (isEditorGenerationCapability(capability)) return {}
  const source = data.task?.input ?? data.input
  const urls = [
    ...(capability === "video.generate" ? [source.extra?.firstFrame, source.extra?.lastFrame] : []),
    ...((capability === "image.generate" ? generationImageReferences(data.input, data.task) : source.referenceImages) ?? []),
  ].filter((url): url is string => typeof url === "string" && !/^(data|blob):/i.test(url.trim()))
  return urls.length ? { referenceImageUrls: Array.from(new Set(urls)) } : {}
}

function studioToolTitle(capability: StudioCapability) {
  if (capability === "video.generate") return "视频生成"
  if (capability === "image.layer-separation") return "图层分离"
  return "图片生成"
}

function buildAssistantText(input: StudioGenerationRequest) {
  if (input.capability === "image.layer-separation") return "好的，我将为您进行图层分离。"
  if (input.capability === "video.generate") {
    return [`我将为您创作${input.prompt}。`, input.aspectRatio ? `画幅比例设为 ${input.aspectRatio}` : undefined, "。"]
      .filter((item): item is string => Boolean(item))
      .join("")
  }
  if (input.capability === "image.upscale") return "好的，我将提升当前图片的清晰度和细节。"
  if (input.capability === "image.cutout") return "好的，我将对当前图片进行抠图，移除背景并保留主体。"
  if (input.capability === "image.inpaint") return `好的，我将根据涂抹区域${input.prompt}。`
  if (input.capability === "image.outpaint") return `好的，我将${input.prompt}。`
  return [
    `我将为您创作${input.prompt}。`,
    input.styleModel ? `采用“${input.styleModel}”风格` : undefined,
    input.aspectRatio ? `画幅比例设为 ${input.aspectRatio}` : undefined,
    input.sourceImage ? "并在上一轮图片基础上继续编辑。" : "。",
  ]
    .filter((item): item is string => Boolean(item))
    .join("")
}

function buildSubmittingAssistantText(input: StudioGenerationRequest) {
  if (input.displayPrompt?.trim() === "再次生成") return "好的，我会按当前结果的配置重新生成。"
  if (input.capability === "image.upscale") return "好的，我将提升当前图片的清晰度和细节。"
  if (input.capability === "image.cutout") return "好的，我将对当前图片进行抠图。"
  if (input.capability === "image.inpaint") return "好的，我将根据涂抹区域局部重绘当前图片。"
  if (input.capability === "image.outpaint") return "好的，我将扩展当前图片。"
  if (input.capability === "image.layer-separation") return "好的，我将为您进行图层分离。"
  if (input.capability === "video.generate") return "好的，我将为您生成一段视频。"
  if (input.sourceImage) return "好的，我会基于当前画面继续创作。"
  return "好的，我将为您生成图片。"
}

function submittingPromptRefine(input: StudioGenerationRequest): StudioPromptRefineResult {
  if (input.board || shouldPassthroughReferenceImagePrompt(input)) return promptPassthroughRefine(input)
  const prompt = input.effectivePrompt?.trim() || input.refinedPrompt?.trim() || buildEffectivePrompt(input)
  return {
    assistantText: buildSubmittingAssistantText(input),
    refinedPrompt: prompt,
    effectivePrompt: prompt,
  }
}

function resultSummary(input: { provider: StudioProvider; raw: unknown; rawBody?: string }) {
  return input.provider === "internel"
    ? summarizeInternalOutput(input.raw, input.rawBody)
    : summarizeJimengOutput(input.raw, input.rawBody)
}

function toolName(provider: StudioProvider) {
  return provider === "internel" ? "internel_image_generate" : "jimeng_image_generate"
}

function editorCapabilityLabel(capability: StudioEditorCapability) {
  if (capability === "image.upscale") return "变清晰"
  if (capability === "image.cutout") return "抠图"
  if (capability === "image.inpaint") return "智能重绘"
  return "扩图"
}

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefined)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, stripUndefined(item)]),
  )
}

function studioContext(input: StudioGenerationRequest) {
  const value = input.extra?.studioContext
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function buildEffectivePrompt(input: StudioGenerationRequest) {
  if (input.capability === "image.layer-separation") return input.prompt
  const context = studioContext(input)
  if (!context) return input.prompt
  return `延续上一轮画面：${context}。${input.prompt}`
}

function generationPrompt(input: StudioGenerationRequest) {
  const effectivePrompt = (input as StudioGenerationPromptInput).effectivePrompt
  return typeof effectivePrompt === "string" && effectivePrompt.trim().length > 0
    ? effectivePrompt.trim()
    : buildEffectivePrompt(input)
}

function fallbackDetailTitle(input: StudioGenerationRequest) {
  const title = (input.detailPrompt ?? input.prompt)
    .split("\n")[0]
    .replace(/[\\/:*?\"<>|，。！？、；：""''（）【】《》!?;:()\[\]{}@#$%^&+=~`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16)
    .trim()
  if (title) return title
  if (input.capability === "image.layer-separation") return "图层分离"
  return input.capability === "video.generate" ? "视频创作" : "图片创作"
}

function resolveDetailTitle(input: StudioGenerationRequest) {
  return input.detailTitle?.trim() || fallbackDetailTitle(input)
}

function displayInput(input: StudioGenerationRequest, task?: ImageGenerationTask) {
  if (!task?.input) return input
  return {
    ...input,
    ...task.input,
    prompt: input.prompt,
  }
}

function shouldRefineWithLLM(input: StudioGenerationRequest) {
  if (input.capability !== "image.generate" && input.capability !== "video.generate") return false
  return input.extra?.skipPromptRefine !== true
}

function shouldPassthroughReferenceImagePrompt(input: StudioGenerationRequest) {
  if (input.capability === "image.layer-separation") return true
  if (input.capability === "image.generate") return (input.referenceImages?.length ?? 0) > 0
  if (input.capability !== "video.generate") return false
  return Boolean(input.extra?.firstFrame || input.extra?.lastFrame || (input.referenceImages?.length ?? 0) > 0)
}

function shouldPassthroughEditorPrompt(input: StudioGenerationRequest) {
  return isEditorGenerationCapability(input.capability)
}

function previousEffectivePrompt(previous?: StudioGenerationRecord) {
  const previousRequest = previous ? (generationRequest(previous).input as StudioGenerationPromptInput) : undefined
  return (
    previousRequest?.effectivePrompt?.trim() ||
    previousRequest?.refinedPrompt?.trim() ||
    previousRequest?.prompt?.trim()
  )
}

function buildEffectivePromptFromPrevious(input: StudioGenerationRequest, previous?: StudioGenerationRecord) {
  const previousPrompt = previousEffectivePrompt(previous)
  if (!previousPrompt) return buildEffectivePrompt(input)
  return `延续上一轮画面：${previousPrompt}。${input.prompt}`
}

function promptPassthroughRefine(input: StudioGenerationRequest): StudioPromptRefineResult {
  const prompt = input.effectivePrompt?.trim() || input.prompt.trim()
  return {
    assistantText: buildSubmittingAssistantText(input),
    refinedPrompt: prompt,
    effectivePrompt: prompt,
    fallback: true,
  }
}

function promptRefineFallback(
  input: StudioGenerationRequest,
  previous?: StudioGenerationRecord,
): StudioPromptRefineResult {
  const regenerateText = input.displayPrompt?.trim() === "再次生成"
  const restoredPrompt = input.effectivePrompt?.trim() || input.refinedPrompt?.trim()
  const effectivePrompt =
    restoredPrompt || (regenerateText ? input.prompt : buildEffectivePromptFromPrevious(input, previous))
  return {
    assistantText: regenerateText
      ? "好的，我会按当前结果的配置重新生成。"
      : shouldRefineWithLLM(input)
        ? input.capability === "video.generate"
          ? "好的，我会根据你的描述创作视频。"
          : input.sourceImage
            ? "好的，我会基于当前画面继续创作。"
            : "好的，我会根据你的描述创作画面。"
        : buildSubmittingAssistantText(input),
    refinedPrompt: effectivePrompt,
    effectivePrompt,
    fallback: true,
  }
}

function isStudioPromptConnectedProvider(provider: Provider.Info, disabledProviders: Set<string>) {
  if (provider.id !== "w3" && disabledProviders.has(provider.id)) return false
  return (
    provider.id === "w3" ||
    Boolean(provider.key) ||
    provider.source === "env" ||
    provider.source === "api" ||
    Boolean((provider.options as Record<string, unknown>)?.apiKey)
  )
}

function studioPromptRefineModelKey(input: { providerID: string; modelID: string }) {
  return `${input.providerID}:${input.modelID}`
}

function studioPromptRefineEnabledModels(input: StudioGenerationRequest) {
  if (!input.promptRefineModels) return
  return new Set(input.promptRefineModels.map(studioPromptRefineModelKey))
}

function isStudioPromptRefineModelEnabled(providerID: string, modelID: string, enabledModels?: Set<string>) {
  if (!enabledModels) return true
  return enabledModels.has(studioPromptRefineModelKey({ providerID, modelID }))
}

function firstStudioPromptConnectedModel(
  providers: Record<string, Provider.Info>,
  disabledProviders: Set<string>,
  enabledModels?: Set<string>,
) {
  const defaults = Provider.defaultModelIDs(providers)
  for (const provider of Object.values(providers).filter((item) =>
    isStudioPromptConnectedProvider(item, disabledProviders),
  )) {
    const configured = defaults[provider.id]
    if (
      configured &&
      provider.models[configured] &&
      isStudioPromptRefineModelEnabled(provider.id, provider.models[configured].id, enabledModels)
    ) {
      return {
        providerID: ProviderID.make(provider.id),
        modelID: provider.models[configured].id,
      }
    }

    const model = Object.values(provider.models)
      .sort((left, right) => left.id.localeCompare(right.id))
      .find((item) => isStudioPromptRefineModelEnabled(provider.id, item.id, enabledModels))
    if (!model) continue
    return {
      providerID: ProviderID.make(provider.id),
      modelID: model.id,
    }
  }
}

function sessionPromptRefineModel(
  session: typeof SessionTable.$inferSelect,
  enabledModels?: Set<string>,
): StudioPromptRefineModelCandidate | undefined {
  if (!session.model) return
  if (!isStudioPromptRefineModelEnabled(session.model.providerID, session.model.id, enabledModels)) return
  return {
    providerID: ProviderID.make(session.model.providerID),
    modelID: ModelID.make(session.model.id),
    source: "session",
  }
}

const selectStudioSmallModel = Effect.fn("Studio.selectSmallModel")(function* (
  provider: Provider.Interface,
  session: typeof SessionTable.$inferSelect,
  providers: Record<string, Provider.Info>,
  disabledProviders: Set<string>,
  enabledModels?: Set<string>,
) {
  const providerIDs = [
    ...(session.model ? [session.model.providerID] : []),
    ...Object.values(providers)
      .filter((item) => isStudioPromptConnectedProvider(item, disabledProviders))
      .map((item) => item.id),
  ].filter((item, index, items) => items.indexOf(item) === index)
  const seen = new Set<string>()
  for (const providerID of providerIDs) {
    const candidate = yield* provider.getSmallModel(ProviderID.make(providerID)).pipe(Effect.option)
    if (candidate._tag !== "Some") continue
    const model = candidate.value
    if (!model) continue
    const key = studioPromptRefineModelKey({ providerID: model.providerID, modelID: model.id })
    if (seen.has(key)) continue
    seen.add(key)
    const selectedProvider = providers[model.providerID]
    if (!selectedProvider || !isStudioPromptConnectedProvider(selectedProvider, disabledProviders)) continue
    if (!isStudioPromptRefineModelEnabled(model.providerID, model.id, enabledModels)) continue
    return {
      providerID: model.providerID,
      modelID: model.id,
      source: "small" as const,
    }
  }
})

const selectStudioTextModel = Effect.fn("Studio.selectTextModel")(function* (
  provider: Provider.Interface,
  session: typeof SessionTable.$inferSelect,
  disabledProviders: Set<string>,
  enabledModels?: Set<string>,
) {
  const providers = yield* provider.list()
  const smallModel = yield* selectStudioSmallModel(provider, session, providers, disabledProviders, enabledModels)
  if (smallModel) return smallModel

  const sessionModel = sessionPromptRefineModel(session, enabledModels)
  if (sessionModel) {
    const resolved = yield* provider.getModel(sessionModel.providerID, sessionModel.modelID).pipe(Effect.option)
    if (resolved._tag === "Some") return sessionModel
  }

  const connectedModel = firstStudioPromptConnectedModel(providers, disabledProviders, enabledModels)
  if (connectedModel) {
    const resolved = yield* provider.getModel(connectedModel.providerID, connectedModel.modelID).pipe(Effect.option)
    if (resolved._tag === "Some") {
      return {
        ...connectedModel,
        source: "connected",
      }
    }
  }

  if (enabledModels) {
    return yield* Effect.fail(new Error("No Studio text model is enabled."))
  }

  return {
    ...(yield* provider.defaultModel()),
    source: "default",
  }
})

function imageUrls(result: unknown) {
  if (!result || typeof result !== "object") return []
  const images = (result as { images?: unknown }).images
  if (!Array.isArray(images)) return []
  return images
    .map((image) => {
      if (!image || typeof image !== "object") return
      const record = image as { remoteUrl?: unknown; url?: unknown }
      return typeof record.remoteUrl === "string"
        ? record.remoteUrl
        : typeof record.url === "string"
          ? record.url
          : undefined
    })
    .filter((item): item is string => Boolean(item))
}

function lastSuccessfulGeneration(sessionID: SessionID) {
  return Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(and(eq(StudioGenerationTable.session_id, sessionID), eq(StudioGenerationTable.status, "succeeded")))
      .all(),
  ).sort((left, right) => (right.completed_at ?? right.time_updated) - (left.completed_at ?? left.time_updated))[0]
}

function promptRefineInput(input: StudioGenerationRequest, previous?: StudioGenerationRecord) {
  const previousRequest = previous ? (generationRequest(previous).input as StudioGenerationPromptInput) : undefined
  const previousPrompt = previousEffectivePrompt(previous)
  return {
    capability: input.capability,
    userPrompt: input.prompt,
    hasReferenceImages: (input.referenceImages?.length ?? 0) > 0,
    ...(input.capability === "video.generate"
      ? {
          video: {
            mode: videoMode(input),
            duration: videoDuration(input),
            qualityMode: videoQualityMode(input),
            hasFirstFrame: Boolean(input.extra?.firstFrame) || (input.referenceImages?.length ?? 0) > 0,
            hasLastFrame: Boolean(input.extra?.lastFrame),
          },
        }
      : {}),
    previousTurn:
      previous && previousRequest
        ? {
            capability: previous.capability,
            userText: previousRequest.prompt,
            refinedPrompt: previousPrompt,
            imageUrls: imageUrls(previous.result),
          }
        : undefined,
  }
}

const promptRefineSchema = z.object({
  assistantText: z.string().min(1),
  refinedPrompt: z.string().min(1),
})

function parsePromptRefineText(text: string) {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]
  const objectStart = trimmed.indexOf("{")
  const objectEnd = trimmed.lastIndexOf("}")
  const candidates = [
    trimmed,
    fenced,
    objectStart >= 0 && objectEnd > objectStart ? trimmed.slice(objectStart, objectEnd + 1) : undefined,
  ].filter((item): item is string => Boolean(item))
  for (const item of candidates) {
    try {
      const parsed = promptRefineSchema.safeParse(JSON.parse(item))
      if (parsed.success) return parsed.data
    } catch {
      continue
    }
  }
}

function completePromptRefineResult(parsed: z.infer<typeof promptRefineSchema>): StudioPromptRefineResult {
  return {
    ...parsed,
    effectivePrompt: parsed.refinedPrompt,
  }
}

export function isMeaninglessStudioPromptRefineText(value?: string) {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return true
  if (["null", "undefined", "none", "n/a", "na"].includes(normalized)) return true
  return /^[\s.。…·、,，;；:：!！?？~～_\-]+$/.test(normalized)
}

function studioPromptRefineInvalidFields(result: StudioPromptRefineResult) {
  return [
    ...(isMeaninglessStudioPromptRefineText(result.refinedPrompt) ? ["refinedPrompt"] : []),
    ...(isMeaninglessStudioPromptRefineText(result.assistantText) ? ["assistantText"] : []),
  ]
}

export function normalizeStudioPromptRefineResult(
  input: StudioGenerationRequest,
  result: StudioPromptRefineResult,
): StudioPromptRefineResult {
  if (isMeaninglessStudioPromptRefineText(result.refinedPrompt)) {
    const prompt = input.prompt.trim()
    return {
      assistantText: buildSubmittingAssistantText(input),
      refinedPrompt: prompt,
      effectivePrompt: prompt,
      fallback: true,
      raw: result.raw,
    }
  }
  return {
    ...result,
    assistantText: isMeaninglessStudioPromptRefineText(result.assistantText)
      ? buildSubmittingAssistantText(input)
      : result.assistantText.trim(),
    refinedPrompt: result.refinedPrompt.trim(),
    effectivePrompt: result.refinedPrompt.trim(),
  }
}

function promptRefineTextPreview(text: string) {
  return text.trim().replace(/\s+/g, " ").slice(0, 500)
}

const PROMPT_REFINE_TIMEOUT_MS = 70_000

function isAbortError(error: unknown) {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && /abort|cancel|interrupt/i.test(error.message))
  )
}

const studioPromptProviderRuntime = makeRuntime(Provider.Service, Provider.defaultLayer)
const studioPromptConfigRuntime = makeRuntime(Config.Service, Config.defaultLayer)
const studioPromptLLMRuntime = makeRuntime(LLM.Service, LLM.defaultLayer)
const studioPromptAgentRuntime = makeRuntime(Agent.Service, Agent.defaultLayer)

const STUDIO_PROMPT_REFINE_AGENT_PROMPT =
  "You are a Studio prompt refinement assistant. Follow the task instructions exactly."
const STUDIO_DETAIL_TITLE_AGENT_PROMPT =
  "You are a Studio title refinement assistant. Follow the task instructions exactly."

class StudioPromptRefineParsed {
  constructor(readonly result: StudioPromptRefineResult) {}
}

function studioPromptRefineAgent(agent: Agent.Info | undefined): Agent.Info {
  return {
    ...(agent ?? {
      name: "octo_studio",
      description: "Studio prompt refine assistant.",
      mode: "primary" as const,
      native: false,
      permission: [],
      options: {},
    }),
    prompt: STUDIO_PROMPT_REFINE_AGENT_PROMPT,
    options: {},
    temperature: 0.4,
    topP: undefined,
    skills: undefined,
    mcp: undefined,
  }
}

async function getStudioPromptRefineAgent() {
  const agent = await studioPromptAgentRuntime.runPromise((service) => service.get("octo_studio"))
  return studioPromptRefineAgent(agent)
}

function studioDetailTitleAgent(agent: Agent.Info | undefined): Agent.Info {
  return {
    ...studioPromptRefineAgent(agent),
    prompt: STUDIO_DETAIL_TITLE_AGENT_PROMPT,
    temperature: 0.2,
  }
}

async function getStudioDetailTitleAgent() {
  const agent = await studioPromptAgentRuntime.runPromise((service) => service.get("octo_studio"))
  return studioDetailTitleAgent(agent)
}

function readPromptRefineLLMStream(stream: Stream.Stream<LLM.Event, unknown>, startedAt: number) {
  return Effect.gen(function* () {
    let text = ""
    let abortReason: string | undefined
    let finishReason: string | undefined
    const result = yield* stream.pipe(
      Stream.runForEach((part) => {
        if (part.type === "error") return Effect.fail(part.error)
        if (part.type === "abort") {
          return Effect.sync(() => {
            abortReason = typeof part.reason === "string" ? part.reason : undefined
          })
        }
        if (part.type === "finish") {
          return Effect.sync(() => {
            finishReason = part.finishReason
          })
        }
        if (part.type !== "text-delta") return Effect.void
        return Effect.sync(() => {
          text += part.text
          return parsePromptRefineText(text)
        }).pipe(
          Effect.flatMap((parsed) =>
            parsed ? Effect.fail(new StudioPromptRefineParsed(completePromptRefineResult(parsed))) : Effect.void,
          ),
        )
      }),
      Effect.as(undefined as StudioPromptRefineResult | undefined),
      Effect.catchIf(
        (error) => error instanceof StudioPromptRefineParsed,
        (error) => Effect.succeed(error.result),
      ),
    )
    if (result) return result
    const parsed = parsePromptRefineText(text)
    if (parsed) return completePromptRefineResult(parsed)
    return yield* Effect.fail(
      new Error(
        `Studio prompt refine did not return valid JSON. timedOut=false elapsed=${Date.now() - startedAt} finishReason=${finishReason ?? "unknown"} abortReason=${abortReason ?? "unknown"} raw=${promptRefineTextPreview(text)}`,
      ),
    )
  })
}

function studioToolInput(request: StudioGenerationPromptInput, promptRefine: StudioPromptRefineResult) {
  return {
    capability: request.capability,
    prompt: request.prompt,
    displayPrompt: request.displayPrompt,
    detailPrompt: request.detailPrompt,
    detailTitle: request.detailTitle,
    styleModel: isEditorGenerationCapability(request.capability) ? undefined : request.styleModel,
    aspectRatio: isEditorGenerationCapability(request.capability) ? undefined : request.aspectRatio,
    count: isEditorGenerationCapability(request.capability) ? undefined : request.count,
    referenceImages: request.referenceImages,
    sourceImage: request.sourceImage,
    refinedPrompt: promptRefine.refinedPrompt,
    effectivePrompt: promptRefine.effectivePrompt,
    promptRefineFallback: promptRefine.fallback,
    extra: request.extra,
  }
}

const IMAGE_PROMPT_REFINE_SYSTEM = [
  "你是 Octo Studio 的图片提示词润色助手。",
  "你的任务是根据用户当前输入、最近一次成功生成结果和上下文，生成 assistantText 和 refinedPrompt。",
  "严格规则：",
  "- 只负责画面内容描述，不决定能力、模型、风格配置、工具、比例、数量。",
  "- 不要在 refinedPrompt 中写模型名称、画幅比例、生成数量、工具名称。",
  "- 用户气泡会显示用户原文，因此不要把用户输入改写成对话消息。",
  "- 如果用户当前输入是延续上一轮，请保留上一轮主体、构图、氛围、风格中仍相关的部分。",
  "- 如果用户当前输入明确是全新主题，请以当前输入为主。",
  "- assistantText 使用中文，简短、自然、友好，不要暴露内部参数。",
  "- assistantText 不超过 40 个中文字。",
  "- refinedPrompt 只描述要生成的画面内容。",
  "- refinedPrompt 不超过 300 个中文字。",
  "- 输出必须是单个 JSON object，不要 markdown，不要代码块，不要解释文字。",
  "- 只输出 JSON。",
].join("\n")

const VIDEO_PROMPT_REFINE_SYSTEM = [
  "你是 Octo Studio 的视频提示词润色助手。",
  "你的任务是根据用户当前输入、最近一次成功生成结果和上下文，生成 assistantText 和 refinedPrompt。",
  "严格规则：",
  "- 只负责视频内容、动作、镜头、节奏、氛围描述。",
  "- 不决定能力、模型、比例、数量、时长、质量模式、工具。",
  "- 不要在 refinedPrompt 中写模型名称、画幅比例、生成数量、视频时长、质量模式或工具名称。",
  "- 如果是文生视频，refinedPrompt 应描述主体、动作、镜头运动、场景、节奏和氛围。",
  "- 如果是图生视频或有参考图/首帧/尾帧，请保留图中主体与画面关系，只补充合理运动和镜头变化。",
  "- 如果用户当前输入是延续上一轮，请保留上一轮主体、动作、场景、风格中仍相关的部分。",
  "- 如果用户当前输入明确是全新主题，请以当前输入为主。",
  "- assistantText 使用中文，简短、自然、友好，不要暴露内部参数。",
  "- assistantText 不超过 40 个中文字。",
  "- refinedPrompt 只描述要生成的视频内容。",
  "- refinedPrompt 不超过 300 个中文字。",
  "- 输出必须是单个 JSON object，不要 markdown，不要代码块，不要解释文字。",
  "- 只输出 JSON。",
].join("\n")

function promptRefineSystem(input: StudioGenerationRequest) {
  if (input.capability === "video.generate") return VIDEO_PROMPT_REFINE_SYSTEM
  return IMAGE_PROMPT_REFINE_SYSTEM
}

async function refineStudioPrompt(
  input: StudioGenerationRequest,
  session: typeof SessionTable.$inferSelect,
  options?: { signal?: AbortSignal },
): Promise<StudioPromptRefineResult> {
  if (session.studio_mode === "board") return promptPassthroughRefine(input)
  if (shouldPassthroughEditorPrompt(input)) return promptPassthroughRefine(input)
  if (shouldPassthroughReferenceImagePrompt(input)) return promptPassthroughRefine(input)
  const sessionID = SessionID.zod.parse(session.id)
  const previous = lastSuccessfulGeneration(sessionID)
  if (!shouldRefineWithLLM(input)) return promptRefineFallback(input, previous)
  let timedOut = false
  const controller = new AbortController()
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort(new Error("Studio prompt refine timed out."))
  }, PROMPT_REFINE_TIMEOUT_MS)
  const abortSignal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
  try {
    const response = await studioPromptProviderRuntime.runPromise(
      (provider) =>
        Effect.gen(function* () {
          const config = yield* Effect.promise(() => studioPromptConfigRuntime.runPromise((service) => service.get()))
          const enabledModels = studioPromptRefineEnabledModels(input)
          const selected = yield* selectStudioTextModel(
            provider,
            session,
            new Set(config.disabled_providers ?? []),
            enabledModels,
          )
          const resolved = yield* provider.getModel(selected.providerID, selected.modelID)
          const agent = yield* Effect.promise(() => getStudioPromptRefineAgent())
          const system = [promptRefineSystem(input)]
          const userContent = JSON.stringify(promptRefineInput(input, previous), null, 2)
          const pluginMessage: MessageV2.User = {
            id: MessageID.ascending(),
            sessionID,
            role: "user",
            time: { created: Date.now() },
            agent: "octo_studio",
            model: {
              providerID: selected.providerID,
              modelID: selected.modelID,
            },
          }
          const streamInput: LLM.StreamInput = {
            user: pluginMessage,
            sessionID: session.id,
            model: resolved,
            agent,
            system,
            modelRequestKind: "auxiliary",
            messages: [
              {
                role: "user",
                content: userContent,
              },
            ],
            tools: {},
            toolChoice: "none",
            retries: 0,
          }
          console.log("[studio.service] prompt refine model", {
            sessionID: session.id,
            selectionSource: selected.source,
            selectedProviderID: selected.providerID,
            selectedModelID: selected.modelID,
            resolvedProviderID: resolved.providerID,
            resolvedModelID: resolved.id,
            apiID: resolved.api.id,
            apiNpm: resolved.api.npm,
            enabledModelCount: enabledModels?.size,
          })
          console.log("[studio.service] prompt refine llm stream", {
            sessionID: session.id,
            providerID: resolved.providerID,
            modelID: resolved.id,
            apiID: resolved.api.id,
            apiNpm: resolved.api.npm,
            agent: agent.name,
            messageRoles: streamInput.messages.map((item) => item.role),
            messageContentLengths: streamInput.messages.map((item) =>
              typeof item.content === "string" ? item.content.length : JSON.stringify(item.content).length,
            ),
          })
          return {
            result: yield* Effect.promise(() =>
              studioPromptLLMRuntime.runPromise(
                (llm) => readPromptRefineLLMStream(llm.stream(streamInput), Date.now()),
                { signal: abortSignal },
              ),
            ),
            providerID: resolved.providerID,
            modelID: resolved.id,
          }
        }),
      { signal: abortSignal },
    )
    const invalidFields = studioPromptRefineInvalidFields(response.result)
    if (invalidFields.length > 0) {
      console.warn("[studio.service] prompt refine meaningless output", {
        sessionID: session.id,
        capability: input.capability,
        providerID: response.providerID,
        modelID: response.modelID,
        invalidFields,
        assistantTextLength: response.result.assistantText.length,
        refinedPromptLength: response.result.refinedPrompt.length,
      })
    }
    return normalizeStudioPromptRefineResult(input, { ...response.result, raw: response.result })
  } catch (error) {
    if (options?.signal?.aborted || (isAbortError(error) && !timedOut)) throw error
    console.warn("[studio.service] prompt refine failed", {
      sessionID: session.id,
      capability: input.capability,
      error,
    })
    return promptRefineFallback(input, previous)
  } finally {
    clearTimeout(timeout)
  }
}

export const STUDIO_DETAIL_TITLE_SYSTEM = [
  "你是 Octo Studio 的标题精炼助手。",
  "根据最终生效的图片或视频提示词生成一个简短标题。",
  "只概括主体、核心画面或核心动作。",
  "标题中的主体、动作和场景必须能从提示词中找到依据，禁止臆造或复用无关内容。",
  "使用中文，必要的英文专有名词可以保留。",
  "建议 4 到 12 个中文字，最多 16 个字符。",
  "不要包含模型、工具、比例、数量、时长或质量参数。",
  "不要包含生成一张、帮我制作、画面描述等解释性文字。",
  "不要使用句号、引号或 Markdown。",
  "只输出一个仅包含 title 字段的 JSON 对象，不要输出示例、解释或其他字段。",
].join("\n")
const STUDIO_DETAIL_TITLE_TIMEOUT_MS = 100_000
const studioDetailTitleSchema = z.object({
  title: z.string().min(1).max(32),
})

class StudioDetailTitleParsed {
  constructor(readonly title: string) {}
}

export function studioDetailTitleInput(text: string) {
  const normalized = text.trim().replace(/\s+/g, " ")
  if (normalized.length <= 4_000) return normalized
  const middle = Math.floor(normalized.length / 2)
  return `${normalized.slice(0, 2_000)}\n…\n${normalized.slice(middle - 500, middle + 500)}\n…\n${normalized.slice(-1_000)}`
}

export function studioDetailTitleUserContent(text: string) {
  return JSON.stringify({
    sourcePrompt: studioDetailTitleInput(text),
    requirements: [
      "仅依据 sourcePrompt 提炼标题，不得添加其中不存在的主体、动作或场景",
      "输出一个仅包含 title 字段的 JSON 对象",
    ],
  })
}

export function studioDetailTitleText(
  input: Pick<StudioGenerationRequest, "prompt" | "detailPrompt">,
  promptRefine: Pick<StudioPromptRefineResult, "refinedPrompt" | "effectivePrompt">,
) {
  return (
    promptRefine.refinedPrompt.trim() ||
    promptRefine.effectivePrompt.trim() ||
    input.detailPrompt?.trim() ||
    input.prompt.trim()
  )
}

export function normalizeStudioDetailTitle(title?: string) {
  const normalized = title
    ?.replace(/<think>[\s\S]*?<\/think>\s*/gi, "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean)
    ?.replace(/^[#*_`"'“”‘’]+|[#*_`"'“”‘’]+$/g, "")
    .replace(/[\\/:*?<>|，。！？、；：；：!?;:（）【】《》()\[\]{}@#$%^&+=~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16)
    .trim()
  if (isMeaninglessStudioPromptRefineText(normalized)) return
  return normalized
}

function parseStudioDetailTitleText(text: string) {
  const trimmed = text.replace(/<think>[\s\S]*?<\/think>\s*/gi, "").trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]
  const objectStart = trimmed.indexOf("{")
  const objectEnd = trimmed.lastIndexOf("}")
  return [
    trimmed,
    fenced,
    objectStart >= 0 && objectEnd > objectStart ? trimmed.slice(objectStart, objectEnd + 1) : undefined,
  ]
    .filter((item): item is string => Boolean(item))
    .map((item) => {
      try {
        const parsed = studioDetailTitleSchema.safeParse(JSON.parse(item))
        return parsed.success ? normalizeStudioDetailTitle(parsed.data.title) : undefined
      } catch {
        return undefined
      }
    })
    .find((item): item is string => Boolean(item))
}

function readStudioDetailTitleStream(stream: Stream.Stream<LLM.Event, unknown>, startedAt: number) {
  return Effect.gen(function* () {
    let text = ""
    let abortReason: string | undefined
    let finishReason: string | undefined
    const result = yield* stream.pipe(
      Stream.runForEach((part) => {
        if (part.type === "error") return Effect.fail(part.error)
        if (part.type === "abort") {
          return Effect.sync(() => {
            abortReason = typeof part.reason === "string" ? part.reason : undefined
          })
        }
        if (part.type === "finish") {
          return Effect.sync(() => {
            finishReason = part.finishReason
          })
        }
        if (part.type !== "text-delta") return Effect.void
        return Effect.sync(() => {
          text += part.text
          return parseStudioDetailTitleText(text)
        }).pipe(Effect.flatMap((title) => (title ? Effect.fail(new StudioDetailTitleParsed(title)) : Effect.void)))
      }),
      Effect.as(undefined as string | undefined),
      Effect.catchIf(
        (error) => error instanceof StudioDetailTitleParsed,
        (error) => Effect.succeed(error.title),
      ),
    )
    if (result) return result
    const title = parseStudioDetailTitleText(text)
    if (title) return title
    return yield* Effect.fail(
      new Error(
        `Studio detail title did not return valid JSON. elapsed=${Date.now() - startedAt} finishReason=${finishReason ?? "unknown"} abortReason=${abortReason ?? "unknown"} raw=${promptRefineTextPreview(text)}`,
      ),
    )
  })
}

async function generateStudioDetailTitle(input: {
  request: StudioGenerationRequest
  session: typeof SessionTable.$inferSelect
  text: string
  signal?: AbortSignal
}) {
  const startedAt = Date.now()
  const titleInput = studioDetailTitleInput(input.text)
  let timedOut = false
  const controller = new AbortController()
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort(new Error("Studio detail title timed out after 100 seconds."))
  }, STUDIO_DETAIL_TITLE_TIMEOUT_MS)
  const abortSignal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal
  try {
    const title = await studioPromptProviderRuntime.runPromise(
      (provider) =>
        Effect.gen(function* () {
          const config = yield* Effect.promise(() => studioPromptConfigRuntime.runPromise((service) => service.get()))
          const enabledModels = studioPromptRefineEnabledModels(input.request)
          const selected = yield* selectStudioTextModel(
            provider,
            input.session,
            new Set(config.disabled_providers ?? []),
            enabledModels,
          )
          const resolved = yield* provider.getModel(selected.providerID, selected.modelID)
          const agent = yield* Effect.promise(() => getStudioDetailTitleAgent())
          const user: MessageV2.User = {
            id: MessageID.ascending(),
            sessionID: SessionID.zod.parse(input.session.id),
            role: "user",
            time: { created: Date.now() },
            agent: "octo_studio",
            model: {
              providerID: selected.providerID,
              modelID: selected.modelID,
            },
          }
          console.log("[studio.service] detail title model", {
            sessionID: input.session.id,
            selectionSource: selected.source,
            selectedProviderID: selected.providerID,
            selectedModelID: selected.modelID,
          })
          return yield* Effect.promise(() =>
            studioPromptLLMRuntime.runPromise(
              (llm) =>
                readStudioDetailTitleStream(
                  llm.stream({
                    user,
                    sessionID: input.session.id,
                    model: resolved,
                    agent,
                    modelRequestKind: "auxiliary",
                    system: [STUDIO_DETAIL_TITLE_SYSTEM],
                    messages: [{ role: "user", content: studioDetailTitleUserContent(input.text) }],
                    tools: {},
                    toolChoice: "none",
                    retries: 0,
                  }),
                  Date.now(),
                ),
              { signal: abortSignal },
            ),
          )
        }),
      { signal: abortSignal },
    )
    console.log("[studio.service] detail title completed", {
      sessionID: input.session.id,
      inputLength: titleInput.length,
      title,
    })
    return title
  } catch (error) {
    if (input.signal?.aborted) return
    console.warn("[studio.service] detail title failed", {
      sessionID: input.session.id,
      elapsed: Date.now() - startedAt,
      timedOut,
      error: timedOut ? controller.signal.reason : error,
    })
    return
  } finally {
    clearTimeout(timeout)
  }
}

export function promptExpansionMessageMetadata(extra: Record<string, unknown> | undefined) {
  const source = extra?.promptExpansionSource
  if (!source || typeof source !== "object" || Array.isArray(source)) return
  if (!("assistantMessageID" in source) || typeof source.assistantMessageID !== "string" || !source.assistantMessageID.trim()) return
  return { studioPromptExpansionSource: { assistantMessageID: source.assistantMessageID } }
}

function persistStudioSession(input: {
  generationID: string
  sessionID: SessionID
  request: StudioGenerationPromptInput
  provider: StudioProvider
  promptRefine: StudioPromptRefineResult
  createdAt: number
}): StudioPersistedTurn | undefined {
  const session = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get())
  if (!session) return

  const userID = MessageID.ascending()
  const assistantID = MessageID.ascending()
  const userTextPartID = PartID.ascending()
  const assistantTextPartID = PartID.ascending()
  const toolPartID = PartID.ascending()
  const assistantText = input.promptRefine.assistantText
  const displayPrompt = input.request.displayPrompt?.trim() || input.request.prompt
  const providerID = session.model ? ProviderID.make(session.model.providerID) : ProviderID.make("octo_studio")
  const modelID = session.model ? ModelID.make(session.model.id) : ModelID.make("octo_studio")
  const modelVariant = session.model?.variant
  const userInfo: MessageV2.User = {
    id: userID,
    sessionID: input.sessionID,
    role: "user",
    time: { created: input.createdAt },
    agent: session.agent ?? "octo_studio",
    model: {
      providerID,
      modelID,
      variant: modelVariant,
    },
  }
  const assistantInfo: MessageV2.Assistant = {
    id: assistantID,
    sessionID: input.sessionID,
    role: "assistant",
    time: { created: input.createdAt },
    parentID: userID,
    modelID,
    providerID,
    mode: "octo_studio",
    agent: "octo_studio",
    path: {
      cwd: session.directory,
      root: session.directory,
    },
    cost: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    finish: "tool-calls",
    variant: modelVariant,
  }
  const userTextPart: MessageV2.TextPart = {
    id: userTextPartID,
    sessionID: input.sessionID,
    messageID: userID,
    type: "text",
    text: displayPrompt,
    metadata: promptExpansionMessageMetadata(input.request.extra),
  }
  const assistantTextPart: MessageV2.TextPart = {
    id: assistantTextPartID,
    sessionID: input.sessionID,
    messageID: assistantID,
    type: "text",
    text: assistantText,
  }
  const toolPart: StudioPersistedTurn["toolPart"] = {
    id: toolPartID,
    sessionID: input.sessionID,
    messageID: assistantID,
    type: "tool",
    callID: `studio_${toolPartID}`,
    tool: toolName(input.provider),
    state: {
      status: "running",
      input: studioToolInput(input.request, input.promptRefine),
      title: studioToolTitle(input.request.capability),
      metadata: {
        studio: {
          generationID: input.generationID,
          status: "creating",
          progress: 0,
        },
      },
      time: { start: input.createdAt },
    },
  }

  SyncEvent.run(MessageV2.Event.Updated, { sessionID: input.sessionID, info: userInfo })
  SyncEvent.run(MessageV2.Event.Updated, { sessionID: input.sessionID, info: assistantInfo })
  SyncEvent.run(MessageV2.Event.PartUpdated, { sessionID: input.sessionID, part: userTextPart, time: input.createdAt })
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: input.sessionID,
    part: assistantTextPart,
    time: input.createdAt,
  })
  SyncEvent.run(MessageV2.Event.PartUpdated, { sessionID: input.sessionID, part: toolPart, time: input.createdAt })
  SyncEvent.run(Session.Event.Updated, { sessionID: input.sessionID, info: { time: { updated: input.createdAt } } })
  return {
    assistantInfo,
    toolPart,
  }
}

export function createEditorEntry(input: StudioEditorEntryRequest): Promise<StudioEditorEntryResult> {
  return withStudioSubmission(input.sessionID, () => createEditorEntryImpl(input))
}

async function createEditorEntryImpl(input: StudioEditorEntryRequest): Promise<StudioEditorEntryResult> {
  const sessionID = SessionID.zod.parse(input.sessionID)
  const session = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get())
  if (!session) throw new Error(`Studio session not found: ${sessionID}`)
  if (session.directory !== Instance.directory)
    throw new Error(`Studio session does not belong to the current directory: ${sessionID}`)
  if (session.agent !== "octo_studio") throw new Error(`Session is not a Studio session: ${sessionID}`)

  assertCanGenerate(input.sessionID)

  const callID = `studio_editor_entry_${input.entryID}`
  const existing = Database.use((db) =>
    db.select().from(PartTable).where(eq(PartTable.session_id, sessionID)).all(),
  ).find((row) => {
    const part = { ...row.data, id: row.id, messageID: row.message_id, sessionID: row.session_id } as MessageV2.Part
    return part.type === "tool" && part.callID === callID
  })
  if (existing) {
    const assistant = Database.use((db) =>
      db.select().from(MessageTable).where(eq(MessageTable.id, existing.message_id)).get(),
    )
    const assistantInfo = assistant
      ? ({ ...assistant.data, id: assistant.id, sessionID: assistant.session_id } as MessageV2.Info)
      : undefined
    const parentID = assistantInfo?.role === "assistant" ? assistantInfo.parentID : undefined
    if (parentID) {
      return {
        entryID: input.entryID,
        userMessageID: parentID,
        assistantMessageID: existing.message_id,
      }
    }
  }

  const createdAt = Date.now()
  const userID = MessageID.ascending()
  const assistantID = MessageID.ascending()
  const providerID = session.model ? ProviderID.make(session.model.providerID) : ProviderID.make("octo_studio")
  const modelID = session.model ? ModelID.make(session.model.id) : ModelID.make("octo_studio")
  const userInfo: MessageV2.User = {
    id: userID,
    sessionID,
    role: "user",
    time: { created: createdAt },
    agent: "octo_studio",
    model: {
      providerID,
      modelID,
      variant: session.model?.variant,
    },
  }
  const assistantInfo: MessageV2.Assistant = {
    id: assistantID,
    sessionID,
    role: "assistant",
    time: { created: createdAt, completed: createdAt },
    parentID: userID,
    modelID,
    providerID,
    mode: "octo_studio",
    agent: "octo_studio",
    path: {
      cwd: session.directory,
      root: session.directory,
    },
    cost: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    finish: "tool-calls",
    variant: session.model?.variant,
  }
  const userTextPart: MessageV2.TextPart = {
    id: PartID.ascending(),
    sessionID,
    messageID: userID,
    type: "text",
    text: editorCapabilityLabel(input.capability),
  }
  const assistantTextPart: MessageV2.TextPart = {
    id: PartID.ascending(),
    sessionID,
    messageID: assistantID,
    type: "text",
    text: "点击前往编辑区",
  }
  const toolPart: MessageV2.ToolPart = {
    id: PartID.ascending(),
    sessionID,
    messageID: assistantID,
    type: "tool",
    callID,
    tool: "studio_editor_entry",
    state: {
      status: "completed",
      input: {
        capability: input.capability,
        entryID: input.entryID,
      },
      output: JSON.stringify({
        type: "editor_entry",
        capability: input.capability,
        entryID: input.entryID,
      }),
      title: `进入${editorCapabilityLabel(input.capability)}编辑区`,
      metadata: {
        studio: {
          type: "editor_entry",
          capability: input.capability,
          entryID: input.entryID,
        },
      },
      time: {
        start: createdAt,
        end: createdAt,
      },
    },
  }

  SyncEvent.run(MessageV2.Event.Updated, { sessionID, info: userInfo })
  SyncEvent.run(MessageV2.Event.Updated, { sessionID, info: assistantInfo })
  SyncEvent.run(MessageV2.Event.PartUpdated, { sessionID, part: userTextPart, time: createdAt })
  SyncEvent.run(MessageV2.Event.PartUpdated, { sessionID, part: assistantTextPart, time: createdAt })
  SyncEvent.run(MessageV2.Event.PartUpdated, { sessionID, part: toolPart, time: createdAt })
  SyncEvent.run(Session.Event.Updated, { sessionID, info: { time: { updated: createdAt } } })
  return {
    entryID: input.entryID,
    userMessageID: userID,
    assistantMessageID: assistantID,
  }
}

function completeStudioSession(input: {
  sessionID: SessionID
  turn: StudioPersistedTurn
  result: StudioGenerationResult & { completedAt: number }
}) {
  const assistantInfo: MessageV2.Assistant = {
    ...input.turn.assistantInfo,
    time: {
      ...input.turn.assistantInfo.time,
      completed: input.result.completedAt,
    },
  }
  const toolPart: MessageV2.ToolPart = {
    ...input.turn.toolPart,
    state: {
      status: "completed",
      title: studioToolTitle(input.result.capability),
      input: input.turn.toolPart.state.input,
      output: JSON.stringify(
        {
          ok: true,
          provider: input.result.provider,
          capability: input.result.capability,
          toolAction: input.result.toolAction ?? toolActionForCapability(input.result.capability),
          taskId: input.result.taskId,
          model: input.result.model,
          aspectRatio: input.result.aspectRatio,
          videoMode: input.result.videoMode,
          duration: input.result.duration,
          videoQualityMode: input.result.videoQualityMode,
          width: input.result.images[0]?.width,
          height: input.result.images[0]?.height,
          imageCount: input.result.images.length,
          media: input.result.images,
          layers: input.result.layers,
          images: input.result.images
            .filter((image) => !isVideoKind(image.kind))
            .map((image) => image.remoteUrl ?? image.url),
          videos: input.result.images
            .filter((image) => isVideoKind(image.kind))
            .map((image) => image.remoteUrl ?? image.url),
          primaryImage:
            input.result.images.find((image) => !isVideoKind(image.kind))?.remoteUrl ??
            input.result.images.find((image) => !isVideoKind(image.kind))?.url ??
            null,
          primaryVideo:
            input.result.images.find((image) => isVideoKind(image.kind))?.remoteUrl ??
            input.result.images.find((image) => isVideoKind(image.kind))?.url ??
            null,
          progress: input.result.progress,
          order: input.result.order,
          rawStatus: input.result.rawStatus,
          response: input.result.response,
        },
        null,
        2,
      ),
      metadata: stripUndefined({
        request: input.result.request,
        response: input.result.response,
        statusCode: 200,
        studio: {
          generationID: input.result.id,
          status: "succeeded",
          rawStatus: input.result.rawStatus,
          progress: 100,
        },
      }) as Record<string, unknown>,
      time: {
        start: input.turn.toolPart.state.time.start,
        end: input.result.completedAt,
      },
      attachments: input.result.images.map((image, index) => ({
        id: PartID.ascending(),
        sessionID: input.sessionID,
        messageID: input.turn.toolPart.messageID,
        type: "file" as const,
        mime: isVideoKind(image.kind) ? "video/mp4" : "image/png",
        filename: `${input.result.prompt.slice(0, 24).replace(/[\\/:*?"<>|]/g, "-") || (isVideoKind(image.kind) ? "studio-video" : "studio-image")}-${index + 1}.${isVideoKind(image.kind) ? "mp4" : "png"}`,
        url: image.remoteUrl ?? image.url,
      })),
    },
  }
  SyncEvent.run(MessageV2.Event.Updated, { sessionID: input.sessionID, info: assistantInfo })
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: input.sessionID,
    part: toolPart,
    time: input.result.completedAt,
  })
  SyncEvent.run(Session.Event.Updated, {
    sessionID: input.sessionID,
    info: { time: { updated: input.result.completedAt } },
  })
}

function failStudioSession(input: {
  sessionID: SessionID
  turn: StudioPersistedTurn
  error: unknown
  rawStatus?: number | string
  taskId?: string
  studioStatus?: Extract<StudioGenerationStatus, "create_failed" | "failed" | "abnormal">
}) {
  const completedAt = Date.now()
  const message = input.error instanceof Error ? input.error.message : String(input.error)
  const assistantInfo: MessageV2.Assistant = {
    ...input.turn.assistantInfo,
    time: {
      ...input.turn.assistantInfo.time,
      completed: completedAt,
    },
    finish: "error",
  }
  const toolPart: MessageV2.ToolPart = {
    ...input.turn.toolPart,
    state: {
      status: "error",
      input: input.turn.toolPart.state.input,
      error: message,
      metadata: {
        ...input.turn.toolPart.state.metadata,
        statusCode: 500,
        studio: {
          ...((input.turn.toolPart.state.metadata?.studio as Record<string, unknown> | undefined) ?? {}),
          status: input.studioStatus ?? "failed",
          ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
          ...(input.rawStatus === undefined ? {} : { rawStatus: input.rawStatus }),
        },
      },
      time: {
        start: input.turn.toolPart.state.time.start,
        end: completedAt,
      },
    },
  }
  SyncEvent.run(MessageV2.Event.Updated, { sessionID: input.sessionID, info: assistantInfo })
  SyncEvent.run(MessageV2.Event.PartUpdated, { sessionID: input.sessionID, part: toolPart, time: completedAt })
  SyncEvent.run(Session.Event.Updated, { sessionID: input.sessionID, info: { time: { updated: completedAt } } })
}

function prepareStudioSessionRestore(input: {
  record: StudioGenerationRecord
  task: ImageGenerationTask
  query?: ImageGenerationQuery
  updatedAt?: number
}) {
  const updatedAt = input.updatedAt ?? Date.now()
  const turn = loadAnyPersistedTurn(input.record)
  const state = turn.toolPart.state
  const metadata = state.status === "pending" ? undefined : state.metadata
  const studioMetadata = metadata?.studio
  const assistantInfo = stripUndefined({
    ...turn.assistantInfo,
    finish: "tool-calls",
    error: undefined,
    time: {
      ...turn.assistantInfo.time,
      completed: undefined,
    },
  }) as MessageV2.Assistant
  const toolPart = stripUndefined({
    ...turn.toolPart,
    state: {
      status: "running",
      input: state.input,
      title: studioToolTitle(input.record.capability),
      metadata: {
        ...metadata,
        statusCode: undefined,
        studio: {
          ...(studioMetadata && typeof studioMetadata === "object" && !Array.isArray(studioMetadata)
            ? (studioMetadata as Record<string, unknown>)
            : {}),
          generationID: input.record.id,
          status: input.query?.status === "queued" ? "queued" : "running",
          rawStatus: input.query?.rawStatus,
          progress: input.query?.progress ?? 0,
          order: input.query?.order,
          taskId: input.task.taskId,
        },
      },
      time: {
        start: "time" in state ? state.time.start : updatedAt,
      },
    },
  }) as MessageV2.ToolPart
  return { sessionID: input.record.session_id, assistantInfo, toolPart, updatedAt }
}

function applyStudioSessionUpdate(input: {
  sessionID: SessionID
  assistantInfo: MessageV2.Assistant
  toolPart: MessageV2.ToolPart
  updatedAt: number
}) {
  SyncEvent.run(MessageV2.Event.Updated, { sessionID: input.sessionID, info: input.assistantInfo })
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: input.sessionID,
    part: input.toolPart,
    time: input.updatedAt,
  })
  SyncEvent.run(Session.Event.Updated, { sessionID: input.sessionID, info: { time: { updated: input.updatedAt } } })
}

function restoreStudioSession(input: {
  record: StudioGenerationRecord
  task: ImageGenerationTask
  query?: ImageGenerationQuery
}) {
  applyStudioSessionUpdate(prepareStudioSessionRestore(input))
}

function failGenerationCreation(input: {
  id: string
  sessionID: SessionID
  turn: StudioPersistedTurn
  error: unknown
}) {
  const completedAt = Date.now()
  const message = input.error instanceof Error ? input.error.message : String(input.error)
  Database.use((db) =>
    db
      .update(StudioGenerationTable)
      .set({
        status: "create_failed",
        error: message,
        last_poll_error: null,
        completed_at: completedAt,
        next_poll_at: Number.MAX_SAFE_INTEGER,
        time_updated: completedAt,
      })
      .where(eq(StudioGenerationTable.id, input.id))
      .run(),
  )
  failStudioSession({
    sessionID: input.sessionID,
    turn: input.turn,
    error: message,
    studioStatus: "create_failed",
  })
}

function generationRequest(record: StudioGenerationRecord) {
  const data = record.request as {
    input?: StudioGenerationRequest
    task?: ImageGenerationTask
    creation?: { phase: "preparing" | "dispatching" }
    layerSeparationAttempts?: number
  }
  if (!data.input) throw new Error(`Studio generation ${record.id} has no request input.`)
  return { ...data, input: data.input }
}

function internalGenerationTask(record: StudioGenerationRecord): ImageGenerationTask {
  if (record.provider !== "internel")
    throw new Error(`Studio generation provider cannot be queried: ${record.provider}`)
  if (!record.provider_task_id) throw new Error(`Studio generation has no provider task id: ${record.id}`)
  const data = generationRequest(record)
  if (data.task?.taskId && data.task.taskId !== record.provider_task_id) {
    console.warn("[studio.service] provider task id mismatch", {
      id: record.id,
      persistedTaskId: data.task.taskId,
      providerTaskId: record.provider_task_id,
    })
  }
  return {
    provider: "internel",
    model: data.task?.model ?? data.input.styleModel ?? "internel",
    capability: data.task?.capability ?? data.input.capability,
    toolAction: data.task?.toolAction ?? toolActionForCapability(data.input.capability),
    taskId: record.provider_task_id,
    input: data.task?.input ?? data.input,
    request: data.task?.request ?? {},
  }
}

function loadAnyPersistedTurn(record: StudioGenerationRecord): StudioAnyPersistedTurn {
  const assistant = Database.use((db) =>
    db
      .select({ data: MessageTable.data })
      .from(MessageTable)
      .where(eq(MessageTable.id, record.assistant_message_id))
      .get(),
  )
  const part = Database.use((db) =>
    db.select({ data: PartTable.data }).from(PartTable).where(eq(PartTable.id, record.tool_part_id)).get(),
  )
  if (!assistant || !part) throw new Error(`Studio generation ${record.id} session turn is missing.`)
  const assistantInfo = {
    ...assistant.data,
    id: record.assistant_message_id,
    sessionID: record.session_id,
  } as MessageV2.Assistant
  const toolPart = {
    ...part.data,
    id: record.tool_part_id,
    sessionID: record.session_id,
    messageID: record.assistant_message_id,
  } as MessageV2.ToolPart
  return {
    assistantInfo,
    toolPart,
  }
}

function loadPersistedTurn(record: StudioGenerationRecord): StudioPersistedTurn {
  const turn = loadAnyPersistedTurn(record)
  if (turn.toolPart.state.status !== "running")
    throw new Error(`Studio generation ${record.id} tool part is not running.`)
  return {
    assistantInfo: turn.assistantInfo,
    toolPart: turn.toolPart as MessageV2.ToolPart & { state: MessageV2.ToolStateRunning },
  }
}

function assistantTextPart(record: StudioGenerationRecord) {
  return Database.use((db) =>
    db
      .select()
      .from(PartTable)
      .where(and(eq(PartTable.session_id, record.session_id), eq(PartTable.message_id, record.assistant_message_id)))
      .all(),
  ).find((part) => part.data.type === "text")
}

function updateSubmittingTurn(input: {
  record: StudioGenerationRecord
  request: StudioGenerationPromptInput
  promptRefine: StudioPromptRefineResult
}) {
  const updatedAt = Date.now()
  const turn = loadPersistedTurn(input.record)
  const textPart = assistantTextPart(input.record)
  if (textPart) {
    SyncEvent.run(MessageV2.Event.PartUpdated, {
      sessionID: input.record.session_id,
      part: {
        ...textPart.data,
        id: textPart.id,
        sessionID: textPart.session_id,
        messageID: textPart.message_id,
        text: input.promptRefine.assistantText,
      } as MessageV2.TextPart,
      time: updatedAt,
    })
  }
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: input.record.session_id,
    part: {
      ...turn.toolPart,
      state: {
        ...turn.toolPart.state,
        input: studioToolInput(input.request, input.promptRefine),
      },
    },
    time: updatedAt,
  })
}

function markGenerationCancelled(input: {
  record: StudioGenerationRecord
  status: Extract<StudioGenerationStatus, "create_failed" | "failed">
}) {
  const completedAt = Date.now()
  const claimed = Database.transaction(
    (db) => {
      const current = db
        .select({ status: StudioGenerationTable.status, raw_status: StudioGenerationTable.raw_status })
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, input.record.id))
        .get()
      if (!current) return "missing" as const
      if (current.status === "failed" && current.raw_status === "4") return "cancelled" as const
      if (current.status === "create_failed" && current.raw_status === "4" && input.status === "create_failed")
        return "cancelled" as const
      if (
        current.status !== "creating" &&
        current.status !== "queued" &&
        current.status !== "running" &&
        !(current.status === "create_failed" && current.raw_status === "4" && input.status === "failed")
      )
        return "terminal" as const
      const updateTurn = current.status === "creating" || current.status === "queued" || current.status === "running"
      db.update(StudioGenerationTable)
        .set({
          status: input.status,
          raw_status: "4",
          error: "用户取消生成",
          last_poll_error: null,
          queue_order: null,
          next_poll_at: Number.MAX_SAFE_INTEGER,
          completed_at: completedAt,
          time_updated: completedAt,
        })
        .where(eq(StudioGenerationTable.id, input.record.id))
        .run()
      return updateTurn ? ("claimed" as const) : ("claimed_without_turn" as const)
    },
    { behavior: "immediate" },
  )
  if (claimed === "claimed") {
    failStudioSession({
      sessionID: input.record.session_id,
      turn: loadPersistedTurn(input.record),
      error: "用户取消生成",
      rawStatus: 4,
      taskId: input.record.provider_task_id ?? undefined,
      studioStatus: input.status,
    })
  }
  return claimed
}

function videoSnapshotFields(record: StudioGenerationRecord): Pick<StudioGenerationResult, "videoMode" | "videoQualityMode"> {
  const input = generationRequest(record).input
  return {
    videoMode: videoMode(input),
    videoQualityMode: resolveStudioVideoQualityMode(input, record.result?.videoQualityMode),
  }
}

function generationSnapshot(record: StudioGenerationRecord): StudioGenerationAccepted {
  const data = generationRequest(record)
  const result = record.result as StudioGenerationResult | undefined
  return {
    id: record.id,
    // 生成任务的持久化参考图（三方 URL 版优先，含视频首尾帧），供资产库置入预填。
    // 编辑能力（变清晰/抠图/重绘/扩图）的输入是操作源图而非参考图，置入走只读路径，不返回。
    ...generationReferenceImageUrls(record.capability, data),
    sessionID: record.session_id,
    status: record.status,
    capability: record.capability,
    prompt: generationPrompt(data.input),
    displayPrompt: data.input.displayPrompt,
    // 与会话视图（turns.ts）同口径：detailPrompt 缺失且无 displayPrompt 时回退到用户提示词，
    // 智能重绘/扩图在「我的资产」详情才有与会话一致的提示文案。
    detailPrompt: studioFallbackDetailPrompt(data.input),
    detailTitle: data.input.detailTitle,
    provider: record.provider,
    model: result?.model ?? data.task?.model ?? data.input.styleModel ?? "internel",
    // 详情面板优先展示 styleModel，与生成时选择的风格模型保持一致；
    // 编辑类能力与工具输入同口径，不携带 styleModel。
    styleModel: isEditorGenerationCapability(record.capability) ? undefined : data.input.styleModel,
    aspectRatio: result?.aspectRatio ?? data.input.aspectRatio ?? "3:4",
    // 自定义尺寸信息不进 result 列（老行没有），从 request.input 按会话视图同口径推导，
    // 让「我的资产」详情的比例（自定义）与分辨率（自定义像素）和会话一致；
    // 新行的 result 已带同值字段，覆盖后仍一致。
    ...studioCustomSizeFields(data.input),
    taskId: result?.taskId ?? data.task?.taskId ?? record.provider_task_id ?? undefined,
    images: result?.images ?? [],
    progress: record.progress,
    order: record.queue_order ?? undefined,
    rawStatus: record.raw_status ?? undefined,
    ...(record.status === "create_failed" || record.status === "failed" || record.status === "abnormal"
      ? record.error
        ? { error: record.error }
        : {}
      : {}),
    createdAt: record.time_created,
    updatedAt: record.time_updated,
    ...(record.completed_at ? { completedAt: record.completed_at } : {}),
  }
}

function updateStudioGenerationProgress(record: StudioGenerationRecord, query: ImageGenerationQuery) {
  const updatedAt = Date.now()
  const updated = Database.use((db) =>
    db
      .update(StudioGenerationTable)
      .set({
        status: query.status,
        raw_status: String(query.rawStatus),
        progress: query.progress,
        queue_order: query.order,
        last_poll_error: null,
        poll_attempts: record.poll_attempts + 1,
        next_poll_at: updatedAt + (query.status === "queued" ? 4000 : 2500),
        time_updated: updatedAt,
      })
      .where(and(eq(StudioGenerationTable.id, record.id), inArray(StudioGenerationTable.status, ["queued", "running"])))
      .returning({ id: StudioGenerationTable.id })
      .get(),
  )
  if (!updated) return false
  const current = Database.use((db) =>
    db
      .select({ status: StudioGenerationTable.status })
      .from(StudioGenerationTable)
      .where(eq(StudioGenerationTable.id, record.id))
      .get(),
  )
  if (!current || (current.status !== "queued" && current.status !== "running")) return false
  const turn = loadPersistedTurn(record)
  const toolPart: MessageV2.ToolPart = {
    ...turn.toolPart,
    state: {
      ...turn.toolPart.state,
      metadata: {
        ...turn.toolPart.state.metadata,
        studio: {
          generationID: record.id,
          status: query.status,
          rawStatus: query.rawStatus,
          progress: query.progress,
          order: query.order,
        },
      },
    },
  }
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: record.session_id,
    part: toolPart,
    time: updatedAt,
  })
  return true
}

function buildGenerationResult(record: StudioGenerationRecord, output: ImageGenerationQuery | ImageGenerateOutput) {
  const input = generationRequest(record).input
  const completedAt = Date.now()
  return stripUndefined({
    id: record.id,
    status: "succeeded",
    capability: input.capability,
    prompt: generationPrompt(input),
    displayPrompt: input.displayPrompt,
    provider: output.provider,
    toolAction: output.toolAction ?? toolActionForCapability(input.capability),
    taskId: output.taskId,
    model: output.model,
    aspectRatio: input.aspectRatio ?? "3:4",
    // 持久化自定义尺寸信息：历史物化（行内 is_custom/width/height）与会话删除后的
    // 历史快照回退都读 result，缺失会让「我的资产」详情退回默认比例档。
    ...studioCustomSizeFields(input),
    ...(input.capability === "video.generate"
      ? {
          videoMode: videoMode(input),
          duration: videoDuration(input),
          videoQualityMode: videoQualityMode(input),
        }
      : {}),
    images: prepareStudioThumbnailMedia(output.images.map((image, index) => ({
      id: `studio_img_${record.id}_${index}`,
      ...(image.kind ? { kind: image.kind } : {}),
      url: image.url,
      ...(image.thumbnailUrl ? { thumbnailUrl: image.thumbnailUrl } : {}),
      remoteUrl: image.url,
      ...(image.width !== undefined ? { width: image.width } : {}),
      ...(image.height !== undefined ? { height: image.height } : {}),
      ...(image.duration !== undefined ? { duration: image.duration } : {}),
    }))),
    ...(output.layers?.length ? { layers: output.layers } : {}),
    request: stripUndefined(output.request),
    response: stripUndefined(resultSummary({ provider: record.provider, raw: output.raw, rawBody: output.rawBody })),
    progress: 100,
    rawStatus: "rawStatus" in output ? output.rawStatus : 2,
    createdAt: record.time_created,
    updatedAt: completedAt,
    completedAt,
  }) as StudioGenerationResult & { completedAt: number }
}

async function failGeneration(record: StudioGenerationRecord, error: unknown, rawStatus?: number | string) {
  const message = error instanceof Error ? error.message : String(error)
  const completedAt = Date.now()
  const claimed = Database.transaction(
    (db) => {
      const current = db
        .select({ status: StudioGenerationTable.status })
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, record.id))
        .get()
      if (!current || (current.status !== "queued" && current.status !== "running")) return false
      db.update(StudioGenerationTable)
        .set({
          status: "failed",
          ...(rawStatus === undefined ? {} : { raw_status: String(rawStatus) }),
          error: message,
          last_poll_error: null,
          completed_at: completedAt,
          next_poll_at: Number.MAX_SAFE_INTEGER,
          time_updated: completedAt,
        })
        .where(eq(StudioGenerationTable.id, record.id))
        .run()
      return true
    },
    { behavior: "immediate" },
  )
  if (!claimed) return
  failStudioSession({
    sessionID: record.session_id,
    turn: loadPersistedTurn(record),
    error,
    rawStatus,
    taskId: record.provider_task_id ?? undefined,
  })
}

async function completeGeneration(record: StudioGenerationRecord, output: ImageGenerationQuery | ImageGenerateOutput) {
  // 图层分离的产物在 layers 中，个别响应只有图层没有底图，也应按成功完成而不是一直等待或失败
  if (output.images.length === 0 && !output.layers?.length) {
    throw new Error(
      [
        `${record.provider} image generation returned no image URLs.`,
        `request=${JSON.stringify(output.request)}`,
        `response=${JSON.stringify(resultSummary({ provider: record.provider, raw: output.raw, rawBody: output.rawBody }))}`,
      ].join("\n"),
    )
  }
  const result = buildGenerationResult(record, output)
  const claimed = Database.transaction(
    (db) => {
      const current = db
        .select({ status: StudioGenerationTable.status })
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, record.id))
        .get()
      if (!current || (current.status !== "queued" && current.status !== "running")) return false
      db.update(StudioGenerationTable)
        .set({
          status: "succeeded",
          raw_status: String(result.rawStatus ?? 2),
          progress: 100,
          queue_order: null,
          error: null,
          last_poll_error: null,
          result: result as unknown as Record<string, unknown>,
          completed_at: result.completedAt,
          next_poll_at: Number.MAX_SAFE_INTEGER,
          time_updated: result.completedAt,
        })
        .where(eq(StudioGenerationTable.id, record.id))
        .run()
      return true
    },
    { behavior: "immediate" },
  )
  if (!claimed) return
  completeStudioSession({ sessionID: record.session_id, turn: loadPersistedTurn(record), result })
  // 历史物化是非关键副作用：失败只记日志（backfill 会在下次列表时自愈），
  // 不能让它跳过后续的服务端缩略图生成。
  try {
    materializeStudioGeneration(record.directory, record.id)
  } catch (error) {
    console.error("[studio.service] history materialization failed", { id: record.id, error })
  }
  enqueueStudioMediaThumbnails(record.id)
}

function studioGenerationPollExpired(record: StudioGenerationRecord, now = Date.now()) {
  return record.poll_started_at !== null && now - record.poll_started_at >= STUDIO_GENERATION_POLL_TIMEOUT_MS
}

async function markGenerationAbnormal(record: StudioGenerationRecord) {
  const updatedAt = Date.now()
  const claimed = Database.use((db) =>
    db
      .update(StudioGenerationTable)
      .set({
        status: "abnormal",
        error: null,
        last_poll_error: null,
        completed_at: null,
        next_poll_at: Number.MAX_SAFE_INTEGER,
        time_updated: updatedAt,
      })
      .where(and(eq(StudioGenerationTable.id, record.id), inArray(StudioGenerationTable.status, ["queued", "running"])))
      .returning({ id: StudioGenerationTable.id })
      .get(),
  )
  if (!claimed) return
  console.warn("[studio.worker] generation polling became abnormal", {
    id: record.id,
    taskId: record.provider_task_id,
    pollStartedAt: record.poll_started_at,
    elapsedMs: record.poll_started_at ? updatedAt - record.poll_started_at : undefined,
    progress: record.progress,
    rawStatus: record.raw_status,
    pollAttempts: record.poll_attempts,
    lastPollError: record.last_poll_error,
  })
  failStudioSession({
    sessionID: record.session_id,
    turn: loadPersistedTurn(record),
    error: STUDIO_GENERATION_ABNORMAL_MESSAGE,
    rawStatus: record.raw_status ?? undefined,
    taskId: record.provider_task_id ?? undefined,
    studioStatus: "abnormal",
  })
}

function restoreAbnormalGeneration(
  record: StudioGenerationRecord,
  task: ImageGenerationTask,
  query: ImageGenerationQuery,
) {
  if (query.status === "failed") throw new Error(`Cannot restore failed Studio generation: ${record.id}`)
  const updatedAt = Date.now()
  const session = prepareStudioSessionRestore({ record, task, query, updatedAt })
  const status = query.status === "succeeded" ? "running" : query.status
  const nextPollAt = query.status === "succeeded"
    ? updatedAt + 60_000
    : updatedAt + (query.status === "queued" ? 4000 : 2500)
  const claimed = Database.transaction(
    (db) => {
      const current = db
        .select({
          status: StudioGenerationTable.status,
          provider_task_id: StudioGenerationTable.provider_task_id,
        })
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, record.id))
        .get()
      if (!current) return "missing" as const
      if (current.status !== "abnormal" || current.provider_task_id !== task.taskId) return "changed" as const
      db.update(StudioGenerationTable)
        .set({
          status,
          raw_status: String(query.rawStatus),
          progress: query.progress,
          queue_order: query.order,
          error: null,
          last_poll_error: null,
          poll_started_at: updatedAt,
          poll_attempts: 0,
          completed_at: null,
          next_poll_at: nextPollAt,
          time_updated: updatedAt,
        })
        .where(eq(StudioGenerationTable.id, record.id))
        .run()
      return "claimed" as const
    },
    { behavior: "immediate" },
  )
  if (claimed === "missing") throw new Error(`Studio generation not found: ${record.id}`)
  if (claimed === "changed") return false
  try {
    applyStudioSessionUpdate(session)
  } catch (error) {
    const rollbackAt = Date.now()
    const rolledBack = Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          status: "abnormal",
          raw_status: record.raw_status,
          progress: record.progress,
          queue_order: record.queue_order,
          error: record.error,
          last_poll_error: record.last_poll_error,
          poll_started_at: record.poll_started_at,
          poll_attempts: record.poll_attempts,
          completed_at: record.completed_at,
          next_poll_at: Number.MAX_SAFE_INTEGER,
          time_updated: rollbackAt,
        })
        .where(
          and(
            eq(StudioGenerationTable.id, record.id),
            eq(StudioGenerationTable.provider_task_id, task.taskId),
            eq(StudioGenerationTable.time_updated, updatedAt),
            inArray(StudioGenerationTable.status, ["queued", "running"]),
          ),
        )
        .returning({ id: StudioGenerationTable.id })
        .get(),
    )
    if (!rolledBack) startStudioGenerationWorker()
    if (rolledBack) {
      try {
        updateErroredStudioSession({
          record,
          error: STUDIO_GENERATION_ABNORMAL_MESSAGE,
          status: "abnormal",
          rawStatus: record.raw_status ?? undefined,
          taskId: task.taskId,
        })
      } catch (restoreError) {
        console.error("[studio.service] abnormal session rollback failed", {
          id: record.id,
          taskId: task.taskId,
          error: restoreError instanceof Error ? restoreError.message : String(restoreError),
        })
      }
    }
    throw error
  }
  return true
}

function prepareErroredStudioSession(input: {
  record: StudioGenerationRecord
  error: string
  status: Extract<StudioGenerationStatus, "failed" | "abnormal">
  rawStatus?: number | string
  taskId: string
  updatedAt?: number
}) {
  const updatedAt = input.updatedAt ?? Date.now()
  const turn = loadAnyPersistedTurn(input.record)
  const state = turn.toolPart.state
  const metadata = state.status === "pending" ? undefined : state.metadata
  const studioMetadata = metadata?.studio
  return {
    sessionID: input.record.session_id,
    assistantInfo: {
      ...turn.assistantInfo,
      finish: "error",
      time: { ...turn.assistantInfo.time, completed: updatedAt },
    } as MessageV2.Assistant,
    toolPart: {
      ...turn.toolPart,
      state: {
        status: "error",
        input: state.input,
        error: input.error,
        metadata: {
          ...metadata,
          statusCode: 500,
          studio: {
            ...(studioMetadata && typeof studioMetadata === "object" && !Array.isArray(studioMetadata)
              ? (studioMetadata as Record<string, unknown>)
              : {}),
            generationID: input.record.id,
            status: input.status,
            taskId: input.taskId,
            ...(input.rawStatus === undefined ? {} : { rawStatus: input.rawStatus }),
          },
        },
        time: {
          start: "time" in state ? state.time.start : updatedAt,
          end: updatedAt,
        },
      },
    } as MessageV2.ToolPart,
    updatedAt,
  }
}

function updateErroredStudioSession(input: Parameters<typeof prepareErroredStudioSession>[0]) {
  applyStudioSessionUpdate(prepareErroredStudioSession(input))
}

function markAbnormalGenerationFailed(record: StudioGenerationRecord, query: ImageGenerationQuery) {
  const taskId = record.provider_task_id
  if (!taskId) return false
  const updatedAt = Date.now()
  const message = Number(query.rawStatus) === 4 ? "用户取消生成" : (query.error ?? "生成任务失败")
  const session = prepareErroredStudioSession({
    record,
    error: message,
    status: "failed",
    rawStatus: query.rawStatus,
    taskId,
    updatedAt,
  })
  const claimed = Database.use((db) =>
    db
      .update(StudioGenerationTable)
      .set({
        status: "failed",
        raw_status: String(query.rawStatus),
        error: message,
        last_poll_error: null,
        completed_at: updatedAt,
        next_poll_at: Number.MAX_SAFE_INTEGER,
        time_updated: updatedAt,
      })
      .where(
        and(
          eq(StudioGenerationTable.id, record.id),
          eq(StudioGenerationTable.status, "abnormal"),
          eq(StudioGenerationTable.provider_task_id, taskId),
        ),
      )
      .returning({ id: StudioGenerationTable.id })
      .get(),
  )
  if (!claimed) return false
  try {
    applyStudioSessionUpdate(session)
  } catch (error) {
    const rolledBack = Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          status: "abnormal",
          raw_status: record.raw_status,
          progress: record.progress,
          queue_order: record.queue_order,
          error: record.error,
          last_poll_error: record.last_poll_error,
          poll_started_at: record.poll_started_at,
          poll_attempts: record.poll_attempts,
          completed_at: record.completed_at,
          next_poll_at: Number.MAX_SAFE_INTEGER,
          time_updated: Date.now(),
        })
        .where(
          and(
            eq(StudioGenerationTable.id, record.id),
            eq(StudioGenerationTable.status, "failed"),
            eq(StudioGenerationTable.provider_task_id, taskId),
            eq(StudioGenerationTable.time_updated, updatedAt),
          ),
        )
        .returning({ id: StudioGenerationTable.id })
        .get(),
    )
    if (rolledBack) {
      try {
        updateErroredStudioSession({
          record,
          error: STUDIO_GENERATION_ABNORMAL_MESSAGE,
          status: "abnormal",
          rawStatus: record.raw_status ?? undefined,
          taskId,
        })
      } catch (restoreError) {
        console.error("[studio.service] failed session rollback failed", {
          id: record.id,
          taskId,
          error: restoreError instanceof Error ? restoreError.message : String(restoreError),
        })
      }
    }
    if (!rolledBack) {
      const latest = loadGenerationRecord(record.id)
      if (latest?.status === "queued" || latest?.status === "running") startStudioGenerationWorker()
    }
    throw error
  }
  return true
}

// 图层分离偶发成功但 output=null：整单重建任务重试，默认最多 3 次（含首次）
async function retryEmptyLayerSeparation(record: StudioGenerationRecord, data: ReturnType<typeof generationRequest>) {
  if (record.capability !== "image.layer-separation") return false
  const attempts = typeof data.layerSeparationAttempts === "number" ? data.layerSeparationAttempts : 0
  if (attempts + 1 >= layerDecompositionMaxAttempts()) return false
  const task = await createInternalGeneration(internalGenerationInput(data.input))
  const updatedAt = Date.now()
  const claimed = Database.use((db) =>
    db
      .update(StudioGenerationTable)
      .set({
        provider_task_id: task.taskId,
        raw_status: null,
        progress: 0,
        queue_order: null,
        error: null,
        last_poll_error: null,
        poll_started_at: updatedAt,
        poll_attempts: 0,
        next_poll_at: updatedAt,
        request: stripUndefined({
          input: data.input,
          task,
          layerSeparationAttempts: attempts + 1,
        }) as Record<string, unknown>,
        time_updated: updatedAt,
      })
      .where(and(eq(StudioGenerationTable.id, record.id), inArray(StudioGenerationTable.status, ["queued", "running"])))
      .returning({ id: StudioGenerationTable.id })
      .get(),
  )
  if (!claimed) return false
  console.warn("[studio.worker] layer separation returned empty output, retrying", {
    id: record.id,
    previousTaskId: record.provider_task_id,
    taskId: task.taskId,
    attempt: attempts + 2,
  })
  return true
}

async function processGeneration(record: StudioGenerationRecord) {
  try {
    if (studioGenerationPollExpired(record)) {
      await markGenerationAbnormal(record)
      return
    }
    const data = generationRequest(record)
    if (record.provider === "jimeng") {
      await completeGeneration(
        record,
        await executeJimengImageGenerate({
          capability: data.input.capability,
          prompt: generationPrompt(data.input),
          styleModel: data.input.styleModel,
          aspectRatio: data.input.aspectRatio,
          count: data.input.count,
          referenceImages: data.input.referenceImages,
          sourceImage: data.input.sourceImage,
          extra: data.input.extra,
        }),
      )
      return
    }

    const task = data.task
    if (!task) throw new Error(`Studio generation ${record.id} has no provider task id.`)
    if (!record.provider_task_id) {
      const providerStartedAt = Date.now()
      Database.use((db) =>
        db
          .update(StudioGenerationTable)
          .set({
            provider_task_id: task.taskId,
            request: stripUndefined({ input: data.input, task }) as Record<string, unknown>,
            status: "running",
            poll_started_at: providerStartedAt,
            time_updated: providerStartedAt,
          })
          .where(eq(StudioGenerationTable.id, record.id))
          .run(),
      )
    }
    const query = await queryInternalGeneration(task)
    if (query.status === "succeeded") {
      if (record.capability === "image.layer-separation" && query.images.length === 0 && !query.layers?.length) {
        if (await retryEmptyLayerSeparation(record, data)) return
        await failGeneration(record, new Error("图层分离结果为空，请重试"), query.rawStatus)
        return
      }
      await completeGeneration(record, query)
      return
    }
    if (query.status === "failed") {
      await failGeneration(
        record,
        Number(query.rawStatus) === 4 ? "用户取消生成" : (query.error ?? "生成任务失败"),
        query.rawStatus,
      )
      return
    }
    updateStudioGenerationProgress(record, query)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (studioGenerationPollExpired(record)) {
      await markGenerationAbnormal(record)
      return
    }
    if (
      (/network failed/i.test(message) || /(?:status=(408|409|425|429|500|502|503|504)|resp_code=\d+)/.test(message))
    ) {
      Database.use((db) =>
        db
          .update(StudioGenerationTable)
          .set({
            last_poll_error: message,
            poll_attempts: record.poll_attempts + 1,
            next_poll_at: Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(record.poll_attempts, 5)),
            time_updated: Date.now(),
          })
          .where(
            and(eq(StudioGenerationTable.id, record.id), inArray(StudioGenerationTable.status, ["queued", "running"])),
          )
          .run(),
      )
      return
    }
    await failGeneration(record, error)
  }
}

function internalGenerationInput(input: StudioGenerationRequest) {
  return {
    promptPolicy: input.board ? "direct" as const : undefined,
    capability: input.capability,
    prompt: generationPrompt(input),
    styleModel: isEditorGenerationCapability(input.capability) ? undefined : input.styleModel,
    aspectRatio: isEditorGenerationCapability(input.capability) ? undefined : input.aspectRatio,
    count: isEditorGenerationCapability(input.capability) ? undefined : input.count,
    referenceImages: input.referenceImages,
    sourceImage: input.sourceImage,
    extra: input.extra,
  }
}

async function createProviderTask(input: StudioGenerationPromptInput, provider: StudioProvider, id: string) {
  if (provider !== "internel") return
  return createInternalGeneration(
    internalGenerationInput(input),
    {
      onDispatch() {
        const record = loadGenerationRecord(id)
        if (!record || record.status !== "creating") throw new Error("任务已停止创建")
        const claimed = Database.use((db) =>
          db
            .update(StudioGenerationTable)
            .set({
              request: { ...record.request, creation: { phase: "dispatching" } },
              next_poll_at: Date.now() + STUDIO_CREATION_LEASE_MS,
              time_updated: Date.now(),
            })
            .where(and(eq(StudioGenerationTable.id, id), eq(StudioGenerationTable.status, "creating")))
            .returning({ id: StudioGenerationTable.id })
            .get(),
        )
        if (!claimed) throw new Error("任务已停止创建")
      },
      onAccepted(task) {
        const record = loadGenerationRecord(id)
        if (!record || (record.status !== "creating" && !(record.status === "abnormal" && !record.provider_task_id)))
          throw new Error("任务已停止创建")
        Database.use((db) =>
          db
            .update(StudioGenerationTable)
            .set({
              status: "creating",
              provider_task_id: task.taskId,
              request: { ...record.request, task },
              error: null,
              next_poll_at: Date.now() + STUDIO_CREATION_LEASE_MS,
              poll_started_at: Date.now(),
              time_updated: Date.now(),
            })
            .where(
              and(eq(StudioGenerationTable.id, id), inArray(StudioGenerationTable.status, ["creating", "abnormal"])),
            )
            .run(),
        )
        if (record.status === "abnormal") restoreStudioSession({ record, task })
      },
    },
  )
}

const workerTimers = new Map<string, ReturnType<typeof setInterval>>()
const activeGenerations = new Set<string>()
const activeGenerationControllers = new Map<string, AbortController>()
const activeGenerationTitleControllers = new Map<string, { controller: AbortController; directory: string }>()
const rebootingGenerations = new Set<string>()
const refreshingGenerations = new Map<string, Promise<StudioGenerationResult & { sessionID: string }>>()

export function hasActiveStudioGenerationCreations() {
  return activeGenerationControllers.size > 0
}

function loadGenerationRecord(id: string) {
  return Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(and(eq(StudioGenerationTable.id, id), eq(StudioGenerationTable.directory, Instance.directory)))
      .get(),
  )
}

function isGenerationCancelled(record?: Pick<StudioGenerationRecord, "status" | "raw_status">) {
  return Boolean(
    record && (record.status === "failed" || record.status === "create_failed") && record.raw_status === "4",
  )
}

function failGenerationCreationByID(id: string, error: unknown) {
  const record = loadGenerationRecord(id)
  if (!record || record.status !== "creating") return
  settleGenerationCreation(record, error)
}

// Never replay a create request after it may have crossed the provider boundary.
// Legacy rows have no phase marker, so their acceptance is conservatively unknown.
function settleGenerationCreation(record: StudioGenerationRecord, error?: unknown) {
  const taskId = record.provider_task_id ?? generationRequest(record).task?.taskId
  if (taskId) {
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          status: "running",
          provider_task_id: taskId,
          next_poll_at: Date.now(),
          poll_started_at: record.poll_started_at ?? Date.now(),
          time_updated: Date.now(),
        })
        .where(and(eq(StudioGenerationTable.id, record.id), eq(StudioGenerationTable.status, "creating")))
        .run(),
    )
    restoreStudioSession({ record, task: internalGenerationTask({ ...record, provider_task_id: taskId }) })
    return
  }
  const unknown =
    error instanceof InternalCreateUnknownError ||
    (!(error instanceof InternalCreateRejectedError) && generationRequest(record).creation?.phase !== "preparing")
  if (unknown) {
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          status: "abnormal",
          error: STUDIO_CREATION_UNKNOWN_MESSAGE,
          completed_at: null,
          next_poll_at: Number.MAX_SAFE_INTEGER,
          time_updated: Date.now(),
        })
        .where(and(eq(StudioGenerationTable.id, record.id), eq(StudioGenerationTable.status, "creating")))
        .run(),
    )
    failStudioSession({
      sessionID: record.session_id,
      turn: loadPersistedTurn(record),
      error: STUDIO_CREATION_UNKNOWN_MESSAGE,
      studioStatus: "abnormal",
    })
    return
  }
  failGenerationCreation({
    id: record.id,
    sessionID: record.session_id,
    turn: loadPersistedTurn(record),
    error: error ?? new Error("服务中断，任务尚未提交到上游，请重新提交"),
  })
}

function recoverGenerationCreation(id: string) {
  const record = loadGenerationRecord(id)
  if (!record || record.status !== "creating" || activeGenerationControllers.has(id)) return record
  if (!creationLeaseExpired(record)) return record
  return Database.transaction(
    () => {
      const current = loadGenerationRecord(id)
      if (!current || current.status !== "creating" || !creationLeaseExpired(current)) return current
      settleGenerationCreation(current)
      return loadGenerationRecord(id)
    },
    { behavior: "immediate" },
  )
}

function creationLeaseExpired(record: StudioGenerationRecord) {
  return (
    (record.next_poll_at === Number.MAX_SAFE_INTEGER
      ? record.time_updated + STUDIO_CREATION_LEASE_MS
      : record.next_poll_at) <= Date.now()
  )
}

function shouldGenerateStudioDetailTitle(input: StudioGenerationPromptInput) {
  if (input.capability !== "image.generate" && input.capability !== "video.generate") return false
  return input.displayPrompt?.trim() !== "再次生成"
}

function persistStudioDetailTitle(id: string, title: string) {
  const record = loadGenerationRecord(id)
  if (!record || isGenerationCancelled(record)) return
  const data = generationRequest(record)
  const request = {
    ...data.input,
    detailTitle: title,
  }
  Database.use((db) =>
    db
      .update(StudioGenerationTable)
      .set({
        request: stripUndefined({ input: request, task: data.task }) as Record<string, unknown>,
        time_updated: Date.now(),
      })
      .where(eq(StudioGenerationTable.id, id))
      .run(),
  )
  const turn = loadAnyPersistedTurn(record)
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: record.session_id,
    part: {
      ...turn.toolPart,
      state: {
        ...turn.toolPart.state,
        input: {
          ...turn.toolPart.state.input,
          detailTitle: title,
        },
      },
    } as MessageV2.ToolPart,
    time: Date.now(),
  })
  if (!request.shouldSetSessionTitle) return
  const session = Database.use((db) =>
    db.select().from(SessionTable).where(eq(SessionTable.id, record.session_id)).get(),
  )
  if (!session || (session.title && session.title !== request.initialSessionTitle)) return
  SyncEvent.run(Session.Event.Updated, {
    sessionID: record.session_id,
    info: { title },
  })
}

async function runStudioDetailTitleTask(input: {
  id: string
  request: StudioGenerationPromptInput
  session: typeof SessionTable.$inferSelect
  text: string
}) {
  const controller = new AbortController()
  activeGenerationTitleControllers.set(input.id, { controller, directory: Instance.directory })
  try {
    const title = await generateStudioDetailTitle({
      request: input.request,
      session: input.session,
      text: input.text,
      signal: controller.signal,
    })
    if (!title || controller.signal.aborted || isGenerationCancelled(loadGenerationRecord(input.id))) return
    persistStudioDetailTitle(input.id, title)
  } finally {
    activeGenerationTitleControllers.delete(input.id)
  }
}

async function runGenerationCreatePipeline(id: string) {
  const record = loadGenerationRecord(id)
  if (!record || isGenerationCancelled(record)) return
  const session = Database.use((db) =>
    db.select().from(SessionTable).where(eq(SessionTable.id, record.session_id)).get(),
  )
  if (!session) throw new Error(`Studio session not found: ${record.session_id}`)
  const input = generationRequest(record).input
  const controller = new AbortController()
  activeGenerationControllers.set(id, controller)
  const heartbeat = setInterval(Instance.bind(() => {
    void Promise.resolve().then(() => Database.use((db) => db.update(StudioGenerationTable).set({
      next_poll_at: Date.now() + STUDIO_CREATION_LEASE_MS,
    }).where(and(eq(StudioGenerationTable.id, id), eq(StudioGenerationTable.status, "creating"))).run()))
      .catch((error) => console.warn("[studio.service] creation lease renewal failed", { id, error }))
  }), STUDIO_CREATION_LEASE_MS / 3)
  try {
    const promptRefine = await refineStudioPrompt(input, session, { signal: controller.signal })
    if (isGenerationCancelled(loadGenerationRecord(id))) return
    const generationInput: StudioGenerationPromptInput = {
      ...input,
      displayPrompt: input.displayPrompt,
      refinedPrompt: promptRefine.refinedPrompt,
      effectivePrompt: promptRefine.effectivePrompt,
      promptRefineFallback: promptRefine.fallback,
    }
    const current = loadGenerationRecord(id)
    if (!current || isGenerationCancelled(current)) return
    updateSubmittingTurn({ record: current, request: generationInput, promptRefine })
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          request: stripUndefined({ input: generationInput, creation: { phase: "preparing" } }) as Record<string, unknown>,
          time_updated: Date.now(),
        })
        .where(and(eq(StudioGenerationTable.id, id), inArray(StudioGenerationTable.status, ["creating", "queued", "running"])))
        .run(),
    )
    if (isGenerationCancelled(loadGenerationRecord(id))) return
    const created = await createProviderTask(generationInput, record.provider, id).then(
      (task) => ({ task }) as const,
      (error) => ({ error }) as const,
    )
    if ("error" in created) {
      if (isGenerationCancelled(loadGenerationRecord(id))) return
      failGenerationCreationByID(id, created.error)
      return
    }
    if (isGenerationCancelled(loadGenerationRecord(id))) {
      if (created.task?.taskId && record.provider === "internel") {
        await cancelInternalGeneration(created.task.taskId).catch((error) => {
          console.error("[studio.service] cancel provider task after pre-provider cancellation failed", error)
        })
        const cancelled = loadGenerationRecord(id)
        if (cancelled) markGenerationCancelled({ record: cancelled, status: "failed" })
      }
      return
    }
    const task = created.task
    const persistedInput = task?.input
      ? { ...displayInput(generationInput, task), aspectRatio: task.input.aspectRatio ?? generationInput.aspectRatio }
      : generationInput
    const providerStartedAt = Date.now()
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          provider_task_id: task?.taskId,
          status: task ? "running" : "queued",
          request: stripUndefined({ input: persistedInput, task }) as Record<string, unknown>,
          poll_started_at: task ? providerStartedAt : null,
          next_poll_at: providerStartedAt,
          time_updated: providerStartedAt,
        })
        .where(and(eq(StudioGenerationTable.id, id), inArray(StudioGenerationTable.status, ["creating", "queued", "running"])))
        .run(),
    )
    startStudioGenerationWorker()
    if (shouldGenerateStudioDetailTitle(persistedInput)) {
      const runTitle = Instance.bind(() =>
        runStudioDetailTitleTask({
          id,
          request: persistedInput,
          session,
          text: studioDetailTitleText(input, promptRefine),
        }).catch((error) => {
          if (!isAbortError(error)) console.warn("[studio.service] detail title task failed", { id, error })
        }),
      )
      void runTitle()
    }
  } catch (error) {
    if (isGenerationCancelled(loadGenerationRecord(id))) return
    failGenerationCreationByID(id, error)
  } finally {
    clearInterval(heartbeat)
    activeGenerationControllers.delete(id)
  }
}

async function tickStudioGenerationWorker(directory: string) {
  const now = Date.now()
  const interrupted = Database.use((db) => db.select({ id: StudioGenerationTable.id }).from(StudioGenerationTable).where(and(
    eq(StudioGenerationTable.directory, directory),
    eq(StudioGenerationTable.status, "creating"),
    or(lte(StudioGenerationTable.next_poll_at, now), and(
      eq(StudioGenerationTable.next_poll_at, Number.MAX_SAFE_INTEGER),
      lte(StudioGenerationTable.time_updated, now - STUDIO_CREATION_LEASE_MS),
    )),
  )).all())
  await Promise.all(interrupted.map(async (record) => {
    await Promise.resolve().then(() => recoverGenerationCreation(record.id))
      .catch((error) => console.warn("[studio.worker] creation recovery failed", { id: record.id, error }))
  }))
  const records = Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.directory, directory),
          inArray(StudioGenerationTable.status, ["queued", "running"]),
          lte(StudioGenerationTable.next_poll_at, now),
        ),
      )
      .limit(4)
      .all(),
  )
  await Promise.all(
    records
      .filter((record) => !activeGenerations.has(record.id))
      .map(async (record) => {
        const claimed = Database.transaction(
          (db) => {
            const current = db
              .select({
                next_poll_at: StudioGenerationTable.next_poll_at,
                status: StudioGenerationTable.status,
              })
              .from(StudioGenerationTable)
              .where(eq(StudioGenerationTable.id, record.id))
              .get()
            if (!current || (current.status !== "queued" && current.status !== "running") || current.next_poll_at > now)
              return false
            db.update(StudioGenerationTable)
              .set({ next_poll_at: now + 60_000, time_updated: now })
              .where(
                and(
                  eq(StudioGenerationTable.id, record.id),
                  inArray(StudioGenerationTable.status, ["queued", "running"]),
                ),
              )
              .run()
            return true
          },
          { behavior: "immediate" },
        )
        if (!claimed) return
        activeGenerations.add(record.id)
        await processGeneration(record).finally(() => activeGenerations.delete(record.id))
      }),
  )
}

export function startStudioGenerationWorker() {
  const directory = Instance.directory
  if (workerTimers.has(directory)) return
  const tick = Instance.bind(() =>
    tickStudioGenerationWorker(directory).catch((error) => {
      console.error("[studio.worker] tick failed", error)
    }),
  )
  workerTimers.set(directory, setInterval(tick, 1000))
  void tick()
}

registerDisposer(async (directory) => {
  const timer = workerTimers.get(directory)
  if (timer) {
    clearInterval(timer)
    workerTimers.delete(directory)
  }
  Array.from(activeGenerationTitleControllers.entries())
    .filter(([, item]) => item.directory === directory)
    .forEach(([id, item]) => {
      item.controller.abort(new Error("Studio instance disposed."))
      activeGenerationTitleControllers.delete(id)
    })
})

export function createGeneration(input: StudioGenerationRequest): Promise<StudioGenerationAccepted> {
  return withStudioSubmission(input.sessionID ?? "", () => createGenerationImpl(input), input.board?.cardID)
}

async function createGenerationImpl(request: StudioGenerationRequest): Promise<StudioGenerationAccepted> {
  const snapshot = request.board?.snapshot
  const input: StudioGenerationRequest = snapshot
    ? {
        ...request,
        imageTool: "internel",
        prompt: snapshot.prompt.trim(),
        ...(snapshot.styleTemplate ? {
          displayPrompt: (snapshot.styleTemplate.definition.template_type === "extract_style" ? snapshot.styleTemplate.input.custom : `${snapshot.styleTemplate.input.mainPrompt}${snapshot.styleTemplate.input.extraPrompt}`).trim() || snapshot.styleTemplate.definition.title,
          detailPrompt: (snapshot.styleTemplate.definition.template_type === "extract_style" ? snapshot.styleTemplate.input.custom : `${snapshot.styleTemplate.input.mainPrompt}${snapshot.styleTemplate.input.extraPrompt}`).trim() || snapshot.styleTemplate.definition.title,
        } : {}),
        sourceImage: snapshot.operation?.sourceImage,
        refinedPrompt: undefined,
        effectivePrompt: undefined,
        styleModel: snapshot.settings.styleModel,
        aspectRatio: snapshot.settings.aspectRatio,
        count: snapshot.settings.count,
        referenceImages: [...snapshot.references.filter((ref) => ref.role === "reference").map((ref) => ref.image), ...(snapshot.styleTemplate ? templateFixedImages(snapshot.styleTemplate.definition) : [])],
        extra: {
          userIdx: request.extra?.userIdx,
          skipPromptRefine: true,
          ...(snapshot.styleTemplate ? {
            template: { id: snapshot.styleTemplate.definition.idx, prompt: styleTemplatePromptPayload(effectiveStyleTemplate(snapshot.styleTemplate), boardTemplateContent(snapshot.styleTemplate, snapshot.references, true).submissionInput) },
            referenceImageNames: [...snapshot.references.map((ref) => ref.title), ...templateFixedImages(snapshot.styleTemplate.definition).map((_, index) => `template-fixed-reference-${index + 1}.png`)],
          } : {}),
          ...(request.capability === "image.generate" && snapshot.references.length ? {
            mentionImages: boardMentionImages(snapshot.prompt, snapshot.references),
            ...(!snapshot.styleTemplate ? { referenceImageNames: snapshot.references.filter((reference) => reference.role === "reference").map((reference) => reference.title) } : {}),
          } : {}),
          ...(snapshot.operation?.capability === "image.outpaint" ? {
            left: snapshot.operation.left,
            right: snapshot.operation.right,
            top: snapshot.operation.top,
            bottom: snapshot.operation.bottom,
          } : {}),
          ...(snapshot.operation?.capability === "image.upscale" ? { mode: snapshot.operation.mode } : {}),
          ...(snapshot.operation?.capability === "image.inpaint" ? {
            generateMode: snapshot.operation.generateMode,
            compositeImage: snapshot.operation.compositeImage,
            hasDrawing: snapshot.operation.hasDrawing,
          } : {}),
          width: snapshot.settings.isCustom ? snapshot.settings.width : undefined,
          height: snapshot.settings.isCustom ? snapshot.settings.height : undefined,
          ...(request.capability === "video.generate" ? {
            videoMode: snapshot.settings.videoMode,
            videoInputMode: snapshot.settings.videoInputMode,
            generateAudio: snapshot.settings.generateAudio,
            duration: snapshot.settings.duration,
            mode: snapshot.settings.quality === "480" ? "std" : "pro",
            resolution: snapshot.settings.quality === "4k" ? "4k" : `${snapshot.settings.quality}p`,
            firstFrame: snapshot.references.find((ref) => ref.role === "firstFrame")?.image,
            lastFrame: snapshot.references.find((ref) => ref.role === "lastFrame")?.image,
          } : {}),
        },
      }
    : request
  const sessionID = SessionID.zod.parse(input.sessionID)
  const session = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get())
  if (!session) throw new Error(`Studio session not found: ${sessionID}`)
  if (session.directory !== Instance.directory)
    throw new Error(`Studio session does not belong to the current directory: ${sessionID}`)
  if (session.studio_mode === "board" && !input.board) throw new Error("画布任务必须携带卡片提交快照")
  if (input.board) {
    const prior = previousBoardSubmission(sessionID, input.board)
    if (prior) {
      return generationSnapshot(recoverGenerationCreation(prior)!)
    }
    const submission = validateBoardSubmission(sessionID, input.board)
    if (input.capability !== (submission.card.operation?.capability ?? (submission.card.kind === "image" ? "image.generate" : "video.generate")))
      throw new Error("卡片类型与生成能力不一致")
    if (input.prompt.trim() !== submission.input.snapshot.prompt.trim()) throw new Error("提示词与提交快照不一致")
  }
  const unavailableModelMessage =
    (input.capability === "image.generate" || input.capability === "image.layer-separation") &&
    studioModelUnavailableMessage(input.styleModel ?? "qwen")
  if (unavailableModelMessage) throw new Error(unavailableModelMessage)
  const createdAt = Date.now()
  const id = Identifier.create("studio_gen", "ascending")
  assertCanGenerate(sessionID)
  const provider = resolveProvider(input)
  const promptRefine = submittingPromptRefine(input)
  const generationInput: StudioGenerationPromptInput = {
    ...input,
    displayPrompt: input.displayPrompt,
    detailTitle: resolveDetailTitle(input),
    refinedPrompt: promptRefine.refinedPrompt,
    effectivePrompt: promptRefine.effectivePrompt,
    promptRefineFallback: promptRefine.fallback,
  }
  Database.transaction(() => {
    const turn = persistStudioSession({
      generationID: id,
      sessionID,
      request: generationInput,
      provider,
      promptRefine,
      createdAt,
    })
    if (!turn) throw new Error(`Unable to create Studio session turn: ${sessionID}`)
    Database.use((db) =>
      db
        .insert(StudioGenerationTable)
        .values({
          id,
          session_id: sessionID,
          directory: session.directory,
          assistant_message_id: turn.assistantInfo.id,
          tool_part_id: turn.toolPart.id,
          provider,
          capability: input.capability,
          status: "creating",
          progress: 0,
          request: stripUndefined({ input: generationInput, creation: { phase: "preparing" } }) as Record<string, unknown>,
          next_poll_at: createdAt + STUDIO_CREATION_LEASE_MS,
          time_created: createdAt,
          time_updated: createdAt,
        })
        .run(),
    )
    if (input.board) attachBoardGeneration(sessionID, input.board, id)
  })
  const run = Instance.bind(() =>
    runGenerationCreatePipeline(id).catch((error) => failGenerationCreationByID(id, error)),
  )
  void run()
  startStudioGenerationWorker()
  const record = loadGenerationRecord(id)
  if (!record) throw new Error(`Unable to load Studio generation: ${id}`)
  return generationSnapshot(record)
}

async function refreshGenerationOnce(id: string): Promise<StudioGenerationResult & { sessionID: string }> {
  const record = recoverGenerationCreation(id)
  if (!record) throw new Error(`Studio generation not found: ${id}`)
  const pending = generationRequest(record).input.board && boardPendingReboots(record.session_id).find((operation) => operation.generation_id === id)
  if (pending) {
    assertCanGenerate(record.session_id)
    return reconcileBoardReboot(record, pending.id)
  }
  if (record.status !== "abnormal") return getGeneration(id)
  if (!record.provider_task_id) return getGeneration(id)
  assertCanGenerate(record.session_id)
  const task = internalGenerationTask(record)
  const query = await queryInternalGeneration(task).catch((error) => {
    console.warn("[studio.service] refresh generation query failed", {
      id,
      taskId: task.taskId,
      error: error instanceof Error ? error.message : String(error),
    })
    throw new Error("任务状态查询失败，请稍后重试")
  })
  if (query.status === "queued" || query.status === "running") {
    if (restoreAbnormalGeneration(record, task, query)) startStudioGenerationWorker()
    return getGeneration(id)
  }
  if (query.status === "succeeded") {
    if (!restoreAbnormalGeneration(record, task, query)) return getGeneration(id)
    startStudioGenerationWorker()
    const latest = loadGenerationRecord(id)
    if (!latest) throw new Error(`Studio generation not found: ${id}`)
    await completeGeneration(latest, query)
    return getGeneration(id)
  }
  markAbnormalGenerationFailed(record, query)
  return getGeneration(id)
}

export function refreshGeneration(id: string): Promise<StudioGenerationResult & { sessionID: string }> {
  const key = `${Instance.directory}:${id}`
  const current = refreshingGenerations.get(key)
  if (current) return current
  const record = loadGenerationRecord(id)
  const operation = withStudioSubmission(
    record?.session_id ?? id,
    () => refreshGenerationOnce(id),
    record && generationRequest(record).input.board?.cardID,
  ).finally(() => refreshingGenerations.delete(key))
  refreshingGenerations.set(key, operation)
  return operation
}

export function rebootGeneration(
  id: string,
  operationID?: string,
): Promise<StudioGenerationResult & { sessionID: string }> {
  const record = loadGenerationRecord(id)
  return withStudioSubmission(
    record?.session_id ?? id,
    () => rebootGenerationImpl(id, operationID),
    record && generationRequest(record).input.board?.cardID,
  )
}

async function rebootGenerationImpl(
  id: string,
  operationID?: string,
): Promise<StudioGenerationResult & { sessionID: string }> {
  if (rebootingGenerations.has(id)) throw new Error("该任务正在重新生成")
  rebootingGenerations.add(id)
  try {
    const record = loadGenerationRecord(id)
    if (!record) throw new Error(`Studio generation not found: ${id}`)
    const data = generationRequest(record)
    const unavailableModelMessage = historicalStudioModelUnavailableMessage({ capability: record.capability, request: record.request })
    assertCanGenerate(record.session_id)
    if (data.input.board) {
      if (!operationID || !z.string().uuid().safeParse(operationID).success)
        throw new BoardError("画布重启需要有效的操作标识")
      const previous = Database.use((db) =>
        db.select().from(StudioBoardOperationTable).where(eq(StudioBoardOperationTable.id, operationID)).get(),
      )
      const canStart = record.status === "failed" && record.provider === "internel" && !!record.provider_task_id
      if (!previous && canStart && unavailableModelMessage) throw new BoardError(unavailableModelMessage)
      // Snapshot before sending; a failed preflight has not submitted a reboot and must not leave a lock.
      const baseline =
        !previous && canStart
          ? boardRebootBaseline(
              await queryInternalGeneration(internalGenerationTask(record)).catch(() => {
                throw new BoardError("重启前状态读取失败，请重试")
              }),
            )
          : undefined
      // Completed retries replay before the failed-only check, without another provider call.
      const operation = boardRebootOperation(
        record.session_id,
        id,
        record.provider_task_id ?? "",
        operationID,
        canStart,
        baseline,
      )
      if (operation === "replay") return getGeneration(id)
      if (operation === "pending") return reconcileBoardReboot(record, operationID)
    }
    if (record.status === "create_failed")
      throw new Error(`Studio generation was not created and cannot be rebooted: ${id}`)
    if (record.status !== "failed") throw new Error(`Only failed Studio generations can be rebooted: ${id}`)
    if (record.provider !== "internel")
      throw new Error(`Studio generation provider does not support reboot: ${record.provider}`)
    if (!record.provider_task_id)
      throw new Error(`Studio generation has no provider task id and cannot be rebooted: ${id}`)

    if (unavailableModelMessage) throw new Error(unavailableModelMessage)
    const reboot = await rebootInternalGeneration({
      taskId: record.provider_task_id,
      userIdx: data.input.extra && typeof data.input.extra.userIdx === "string" ? data.input.extra.userIdx : undefined,
    }).catch((error: unknown) => {
      if (data.input.board && operationID) {
        if (error instanceof InternalRebootRejectedError) {
          finishBoardReboot(operationID, error.message)
          throw new BoardError(error.message)
        }
        throw new BoardError("重启请求结果尚未确认，请刷新状态核对", 409)
      }
      throw error
    })
    const task: ImageGenerationTask = {
      provider: "internel",
      model: data.task?.model ?? data.input.styleModel ?? "internel",
      capability: data.task?.capability ?? data.input.capability,
      toolAction: data.task?.toolAction ?? toolActionForCapability(data.input.capability),
      taskId: reboot.taskId,
      input: data.task?.input ?? data.input,
      request: data.task?.request ?? {},
    }
    return restoreRebootedGeneration(record, task, operationID)
  } finally {
    rebootingGenerations.delete(id)
  }
}

async function reconcileBoardReboot(record: StudioGenerationRecord, operationID: string) {
  const task = internalGenerationTask(record)
  const query = await queryInternalGeneration(task).catch(() => {
    throw new BoardError("上游状态查询失败，请稍后刷新状态核对", 409)
  })
  if (query.status === "failed") {
    const operation = boardPendingReboots(record.session_id).find((item) => item.id === operationID)
    const baseline =
      operation?.execution_baseline ??
      (operation && record.completed_at ? { capturedAt: record.completed_at, executions: [] } : null)
    // An unchanged failed task cannot prove that a reboot with a lost response was rejected.
    if (!boardRebootFailedAgain(query, baseline)) throw new BoardError("上游尚未确认重启结果，请稍后刷新状态核对", 409)
    const updatedAt = Date.now()
    const error = Number(query.rawStatus) === 4 ? "用户取消生成" : (query.error ?? "生成任务失败")
    const session = prepareErroredStudioSession({
      record,
      error,
      status: "failed",
      rawStatus: query.rawStatus,
      taskId: task.taskId,
      updatedAt,
    })
    Database.transaction(
      (db) => {
        const pending = db
          .select()
          .from(StudioBoardOperationTable)
          .where(and(eq(StudioBoardOperationTable.id, operationID), eq(StudioBoardOperationTable.status, "pending")))
          .get()
        if (!pending) return
        const claimed = db
          .update(StudioGenerationTable)
          .set({
            status: "failed",
            error,
            raw_status: String(query.rawStatus),
            progress: query.progress,
            last_poll_error: null,
            queue_order: null,
            result: null,
            completed_at: updatedAt,
            next_poll_at: Number.MAX_SAFE_INTEGER,
            time_updated: updatedAt,
          })
          .where(
            and(
              eq(StudioGenerationTable.id, record.id),
              eq(StudioGenerationTable.directory, Instance.directory),
              eq(StudioGenerationTable.status, "failed"),
              eq(StudioGenerationTable.provider_task_id, task.taskId),
            ),
          )
          .returning({ id: StudioGenerationTable.id })
          .get()
        if (!claimed) throw new BoardError("任务状态已更新，请刷新状态核对", 409)
        applyStudioSessionUpdate(session)
        finishBoardReboot(operationID)
      },
      { behavior: "immediate" },
    )
    return getGeneration(record.id)
  }
  return restoreRebootedGeneration(record, task, operationID, query)
}

async function restoreRebootedGeneration(
  record: StudioGenerationRecord,
  task: ImageGenerationTask,
  operationID?: string,
  query?: ImageGenerationQuery,
) {
  const id = record.id
  const data = generationRequest(record)
  const updatedAt = Date.now()
  const claimed = Database.transaction(
    (db) => {
      const current = db
        .select({ status: StudioGenerationTable.status, provider_task_id: StudioGenerationTable.provider_task_id })
        .from(StudioGenerationTable)
        .where(and(eq(StudioGenerationTable.id, id), eq(StudioGenerationTable.directory, Instance.directory)))
        .get()
      if (!current) return "missing" as const
      if (current.status !== "failed") return "terminal" as const
      if (!current.provider_task_id) return "missing_task" as const
      if (current.provider_task_id !== record.provider_task_id) return "terminal" as const
      db.update(StudioGenerationTable)
        .set({
          provider_task_id: task.taskId,
          status: query?.status === "queued" ? "queued" : "running",
          progress: query?.progress ?? 0,
          queue_order: query?.order ?? null,
          raw_status: query ? String(query.rawStatus) : null,
          error: null,
          last_poll_error: null,
          result: null,
          request: stripUndefined({ input: data.input, task }) as Record<string, unknown>,
          poll_started_at: updatedAt,
          poll_attempts: 0,
          completed_at: null,
          next_poll_at: updatedAt,
          time_updated: updatedAt,
        })
        .where(eq(StudioGenerationTable.id, id))
        .run()
      if (data.input.board && operationID) finishBoardReboot(operationID)
      return "claimed" as const
    },
    { behavior: "immediate" },
  )
  if (claimed === "missing") throw new Error(`Studio generation not found: ${id}`)
  if (claimed === "missing_task")
    throw new Error(`Studio generation has no provider task id and cannot be rebooted: ${id}`)
  if (claimed === "terminal") return getGeneration(id)
  restoreStudioSession({ record, task, query })
  startStudioGenerationWorker()
  if (query?.status === "succeeded") await completeGeneration(loadGenerationRecord(id)!, query)
  return getGeneration(id)
}

export async function getGeneration(id: string): Promise<StudioGenerationResult & { sessionID: string }> {
  const record = recoverGenerationCreation(id)
  // 会话删除会级联清理 studio_generation 行:此时历史详情面板仍在请求 /studio/generations/:id,
  // 直接抛 not found 会让前端右栏一直停在 loading。改为回退到历史表里保留的快照,
  // 文案/媒体/模型等字段足以支撑详情面板渲染;只有进度/错误等运行时字段用占位值。
  if (!record) {
    const history = generationHistorySnapshot(Instance.directory, id)
    if (history) {
      const result: StudioGenerationResult & { sessionID: string } = {
        id: history.id,
        sessionID: history.sessionID,
        status: "succeeded",
        capability: (history.capability ?? "image.generate") as StudioGenerationResult["capability"],
        prompt: history.prompt ?? "",
        displayPrompt: history.displayPrompt,
        detailPrompt: history.detailPrompt,
        detailTitle: history.detailTitle,
        provider: (history.provider ?? "internel") as StudioGenerationResult["provider"],
        model: history.model ?? history.styleModel ?? "internel",
        styleModel: history.styleModel,
        aspectRatio: history.aspectRatio ?? "3:4",
        isCustom: history.isCustom,
        videoMode: history.videoMode === "text" || history.videoMode === "first_last_frame" ? history.videoMode : undefined,
        // 历史快照可能存有旧 provider 的 std/pro 档位，与响应 schema 的 480/720/1080/4k
        // 不兼容；与上面 videoSnapshotFields 同口径做白名单过滤，保证回退响应符合契约。
        videoQualityMode: resolveStudioVideoQualityMode(undefined, history.videoQualityMode),
        toolAction: history.toolAction as StudioGenerationResult["toolAction"],
        duration: history.duration,
        images: history.images.map((img) => ({
          id: img.id,
          kind: img.kind,
          url: img.url,
          remoteUrl: img.url,
          thumbnailUrl: img.thumbnailUrl,
          thumbnailStatus: (img.thumbnailStatus ?? undefined) as "pending" | "ready" | "failed" | undefined,
          width: img.width,
          height: img.height,
        })),
        progress: 100,
        createdAt: history.createdAt,
        updatedAt: history.createdAt,
        completedAt: history.createdAt,
      }
      return result
    }
    throw new Error(`Studio generation not found: ${id}`)
  }
  const snapshot = generationSnapshot(record)
  const data = generationRequest(record)
  const referenceImages = record.capability === "image.generate"
    ? generationImageReferences(data.input, data.task)
    : data.task?.input?.referenceImages?.length ? data.task.input.referenceImages : data.input.referenceImages
  const restoration = StudioGenerationRestorationInput.safeParse({
    ...data.input,
    ...(referenceImages !== undefined ? { referenceImages } : {}),
  })
  return {
    ...snapshot,
    ...(record.status === "succeeded" ? (record.result as StudioGenerationResult | undefined) : {}),
    // Invalid optional recovery metadata must not prevent reading the generation itself.
    ...(restoration.success
      ? { restorationInput: restoration.data }
      : { restorationError: "原任务生成输入不完整，无法恢复，请选择其他素材" }),
    // 旧视频记录把 provider 的 "std"/"pro" 模式写进了 videoQualityMode，与响应 schema 的
    // 480/720/1080/4k 不兼容，会让整个 GET 请求 400（历史详情面板因此一直 loading）。
    // 与资产筛选共用请求档位解析，缺失时仅使用合法结果档位，保证响应符合契约。
    ...(record.capability === "video.generate" ? videoSnapshotFields(record) : {}),
    sessionID: record.session_id,
    status: record.status,
    progress: record.progress,
    order: record.queue_order ?? undefined,
    rawStatus: record.raw_status ?? undefined,
    ...(record.status === "create_failed" || record.status === "failed" || record.status === "abnormal"
      ? record.error
        ? { error: record.error }
        : {}
      : {}),
    updatedAt: record.time_updated,
    completedAt: record.completed_at ?? undefined,
  }
}

export async function cancelGeneration(id: string): Promise<StudioGenerationResult & { sessionID: string }> {
  const record = recoverGenerationCreation(id)
  if (!record) throw new Error(`Studio generation not found: ${id}`)
  if (record.status === "failed" && record.raw_status === "4") return getGeneration(id)
  if (record.status === "create_failed" && record.raw_status === "4") return getGeneration(id)
  if (record.status === "succeeded")
    throw new Error(`Studio generation is already completed and cannot be cancelled: ${id}`)
  if (record.status === "abnormal")
    throw new Error(`Studio generation status must be refreshed before cancellation: ${id}`)
  if (record.status === "create_failed")
    throw new Error(`Studio generation creation has already failed and cannot be cancelled: ${id}`)
  if (record.status === "failed") throw new Error(`Studio generation has already failed and cannot be cancelled: ${id}`)
  if (record.status === "creating" && !record.provider_task_id && generationRequest(record).creation?.phase !== "preparing")
    throw new Error("上游受理结果尚未确认，暂不能取消或重新提交，请等待任务编号返回")
  activeGenerationControllers.get(id)?.abort(new Error("Studio generation cancelled."))
  activeGenerationTitleControllers.get(id)?.controller.abort(new Error("Studio generation cancelled."))
  if (!record.provider_task_id) {
    const claimed = markGenerationCancelled({ record, status: "create_failed" })
    if (claimed === "missing") throw new Error(`Studio generation not found: ${id}`)
    return getGeneration(id)
  }
  if (record.provider !== "internel")
    throw new Error(`Studio generation provider does not support cancellation: ${record.provider}`)

  await cancelInternalGeneration(record.provider_task_id)

  const claimed = markGenerationCancelled({ record, status: "failed" })
  if (claimed === "missing") throw new Error(`Studio generation not found: ${id}`)
  if (claimed === "terminal") return getGeneration(id)
  return getGeneration(id)
}
