import type { Message, Part } from "@opencode-ai/sdk/v2/client"
import type { StudioAspectRatio, StudioCapability, StudioGenerationLayer, StudioGenerationResult, StudioImage, StudioInputImage } from "./types"
import { getDefaultDimensions, hasStudioGenerationOutput, isPromptExpansionGeneration, STUDIO_VIDEO_RESOLUTION_KEY, studioGenerationLabel, studioGenerationTitle, type StudioPendingResult, type StudioVideoQualityMode } from "./studio-shared"
import { expansionPreviewParts, previewMetadata, promptMetadata } from "./studio-prompt-state"

const SKIP_PART_TYPES = new Set(["patch", "step-start", "step-finish"])

export type StudioTurnData = {
  id: string
  userText: string
  hideUserBubble?: boolean
  assistantText: string
  previewParts?: Extract<Part, { type: "text" | "reasoning" }>[]
  editCapability?: StudioCapability
  editorEntryID?: string
  recommendation?: { kind: "guide" | "result"; status: string; tags?: string[]; assistantMessageID?: string }
  toolTitle?: string
  toolError?: string
  toolName?: string
  toolRunning?: boolean
  inputImages?: StudioInputImage[]
  mentionImages?: Record<string, string>
  // 这一条是涂鸦编辑发送的：气泡里的主体物显示为与涂鸦编辑弹框输入框里相同的标记（缩略图 + 框选图标 + 序号）
  doodleEdit?: boolean
  result?: StudioGenerationResult
  createdAt: number
  isLatest: boolean
}

type StudioTurnFallback = StudioGenerationResult & {
  mentionImages?: Record<string, string>
  hideUserBubble?: boolean
  inputImages?: StudioInputImage[]
}

function sortMessages(messages: Message[]) {
  return [...messages].sort((left, right) => {
    if (left.time.created !== right.time.created) return left.time.created - right.time.created
    return left.id.localeCompare(right.id)
  })
}

function isTextPart(part: Part): part is Extract<Part, { type: "text" }> {
  return part.type === "text"
}

function isToolPart(part: Part): part is Extract<Part, { type: "tool" }> {
  return part.type === "tool"
}

function isRenderableImageUrl(url: string) {
  if (!url) return false
  if (url.includes("visual.volcengineapi.com?Action=CVProcess&Version=2022-08-31")) return false
  if (isRenderableVideoUrl(url)) return false
  return /^https?:\/\/\S+|^data:image\/[a-z0-9.+-]+;base64,\S+$/i.test(url)
    || isLocalMediaUrl(url) && /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(url)
}

function isLocalMediaUrl(url: string) {
  return /^(?:file:\/\/|\/|[a-z]:[\\/]|\.octo[\\/])/i.test(url)
}

function isRenderableVideoUrl(url: string) {
  if (!url) return false
  if (/^data:video\/[a-z0-9.+-]+;base64,\S+$/i.test(url)) return true
  if (!/^https?:\/\/\S+/i.test(url) && !isLocalMediaUrl(url)) return false
  return /\.(mp4|mov|webm)$/i.test(url.split(/[?#]/)[0] ?? "")
}

function isRenderableVideoAttachmentUrl(url: string) {
  return /^https?:\/\/\S+/i.test(url) || /^data:video\/[a-z0-9.+-]+;base64,\S+$/i.test(url) || isRenderableVideoUrl(url)
}

function mediaKindForAttachment(url: string, mime?: string): "image" | "video" {
  if (mime?.startsWith("video/")) return "video"
  if (mime?.startsWith("image/")) return "image"
  return isRenderableVideoUrl(url) ? "video" : "image"
}

function isRenderableAttachment(item: { url: string; kind: "image" | "video"; mime?: string }) {
  if (item.kind === "image") return isRenderableImageUrl(item.url)
  if (item.mime?.startsWith("video/")) return isRenderableVideoAttachmentUrl(item.url)
  return isRenderableVideoUrl(item.url)
}

function collectDirectVideoUrls(value: unknown): string[] {
  if (!value) return []
  if (typeof value === "string") {
    const normalized = value.replaceAll("\\/", "/").trim().replace(/[,.，。]+$/, "")
    return /^https?:\/\/\S+$/i.test(normalized) || /^data:video\/[a-z0-9.+-]+;base64,\S+$/i.test(normalized) || isRenderableVideoUrl(normalized)
      ? [normalized]
      : []
  }
  if (Array.isArray(value)) return Array.from(new Set(value.flatMap((item) => collectDirectVideoUrls(item))))
  return []
}

function collectImageUrls(value: unknown): string[] {
  if (!value) return []
  if (typeof value === "string") {
    const normalized = value.replaceAll("\\/", "/")
    const parsed = (() => {
      try {
        return JSON.parse(normalized) as unknown
      } catch {
        return undefined
      }
    })()
    const direct = /^(https?:\/\/\S+|data:image\/[a-z0-9.+-]+;base64,\S+)$/i.test(normalized) ? [normalized] : []
    const embedded = [
      ...(normalized.match(/https?:\/\/[^\s"'<>\\)]+/g) ?? []),
      ...(normalized.match(/data:image\/[a-z0-9.+-]+;base64,[^\s"'<>\\)]+/gi) ?? []),
    ]
    return Array.from(new Set([...direct, ...embedded, ...collectImageUrls(parsed)])).map((url) =>
      url.replace(/[,.，。]+$/, ""),
    )
  }
  if (Array.isArray(value)) return Array.from(new Set(value.flatMap((item) => collectImageUrls(item))))
  if (typeof value !== "object") return []
  return Array.from(new Set(Object.values(value as Record<string, unknown>).flatMap((item) => collectImageUrls(item))))
}

function collectVideoUrls(value: unknown): string[] {
  if (!value) return []
  if (typeof value === "string") {
    const normalized = value.replaceAll("\\/", "/")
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
  return Array.from(new Set(Object.values(value as Record<string, unknown>).flatMap((item) => collectVideoUrls(item))))
}

export function parseToolImages(output: string) {
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>
    const direct = [
      ...(Array.isArray(parsed.images) ? parsed.images : []),
      parsed.primaryImage,
      parsed.primary_image,
    ]
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .filter(isRenderableImageUrl)
    if (direct.length > 0) return Array.from(new Set(direct))
    const response = parsed.response
    if (response && typeof response === "object" && !Array.isArray(response)) {
      const record = response as Record<string, unknown>
      const nested = [
        ...(Array.isArray(record.images) ? record.images : []),
        record.primaryImage,
        record.primary_image,
      ]
        .filter((item): item is string => typeof item === "string" && item.length > 0)
        .filter(isRenderableImageUrl)
      if (nested.length > 0) return Array.from(new Set(nested))
    }
    return collectImageUrls(parsed).filter(isRenderableImageUrl)
  } catch {
    return collectImageUrls(output).filter(isRenderableImageUrl)
  }
}

export function parseToolVideos(output: string) {
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>
    const direct = [
      ...collectDirectVideoUrls(parsed.videos),
      ...collectDirectVideoUrls(parsed.primaryVideo),
      ...collectDirectVideoUrls(parsed.primary_video),
    ]
    if (direct.length > 0) return Array.from(new Set(direct))
    const response = parsed.response
    if (response && typeof response === "object" && !Array.isArray(response)) {
      const record = response as Record<string, unknown>
      const nested = [
        ...collectDirectVideoUrls(record.videos),
        ...collectDirectVideoUrls(record.primaryVideo),
        ...collectDirectVideoUrls(record.primary_video),
      ]
      if (nested.length > 0) return Array.from(new Set(nested))
    }
    return collectVideoUrls(parsed).filter(isRenderableVideoUrl)
  } catch {
    return collectVideoUrls(output).filter(isRenderableVideoUrl)
  }
}

function parseToolOutput(output?: string) {
  if (!output) return {}
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

// 图层分离首图展示上传的原图（与「我的资产」一致），会话缩略图也使用这张图。
export function layerSeparationOriginalImage(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined
  const record = input as Record<string, unknown>
  const candidates = [
    Array.isArray(record.referenceImages) ? record.referenceImages[0] : undefined,
    record.sourceImage,
  ]
  return candidates.find(
    (item): item is string =>
      typeof item === "string" &&
      item.trim().length > 0 &&
      // 数据地址体积大，不能作为会话缩略图持久化；只接受文件路径或可访问的图片地址
      !/^(data|blob):/i.test(item.trim()),
  )
}

export function extractToolLayerSeparationOriginal(part: Extract<Part, { type: "tool" }>) {
  const input = toolInput(part)
  const outputCapability =
    part.state.status === "completed" ? stringField(parseToolOutput(part.state.output), "capability") : undefined
  const capability = outputCapability ?? stringField(input, "capability")
  if (capability !== "image.layer-separation") return undefined
  return layerSeparationOriginalImage(input)
}

// 解析工具输出里的图层分离素材（图层顺序按 zIndex 从小到大）
export function parseToolLayers(output?: string): StudioGenerationLayer[] {
  const parsed = parseToolOutput(output)
  if (!Array.isArray(parsed.layers)) return []
  const coordinates = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is number => typeof item === "number" && Number.isFinite(item)) : undefined
  return parsed.layers
    .flatMap((item): StudioGenerationLayer[] => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return []
      const record = item as Record<string, unknown>
      const image = stringField(record, "image")
      const zIndex = numberField(record, "zIndex") ?? numberField(record, "z_index")
      if (!image || zIndex === undefined) return []
      const box = recordField(record, "boundingBox") ?? recordField(record, "bounding_box")
      return [{
        image,
        zIndex,
        size: stringField(record, "size"),
        outputFormat: stringField(record, "outputFormat") ?? stringField(record, "output_format"),
        boundingBox: box
          ? { absolute: coordinates(box.absolute), normalized: coordinates(box.normalized) }
          : undefined,
        name: stringField(record, "name"),
        description: stringField(record, "description"),
      }]
    })
    .filter((layer) => layer.zIndex > 0)
    .sort((left, right) => left.zIndex - right.zIndex)
}

export function parseToolMedia(output?: string): StudioImage[] {
  const parsed = parseToolOutput(output)
  if (!Array.isArray(parsed.media)) return []
  return parsed.media.flatMap((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return []
    const record = item as Record<string, unknown>
    const url = stringField(record, "url") ?? stringField(record, "remoteUrl")
    if (!url) return []
    const kind = stringField(record, "kind") === "video" ? "video" as const : "image" as const
    const thumbnailStatus = stringField(record, "thumbnailStatus")
    return [{
      id: stringField(record, "id") ?? `studio_media_${index}`,
      kind,
      url,
      remoteUrl: stringField(record, "remoteUrl") ?? url,
      thumbnailUrl: stringField(record, "thumbnailUrl"),
      thumbnailStatus:
        thumbnailStatus === "pending" || thumbnailStatus === "ready" || thumbnailStatus === "failed"
          ? thumbnailStatus
          : undefined,
      width: numberField(record, "width"),
      height: numberField(record, "height"),
      duration: numberField(record, "duration"),
    }]
  })
}

const VALID_VIDEO_QUALITY_MODES = new Set<string>(["480", "720", "1080", "4k"])

function resolveVideoQualityMode(output: Record<string, unknown> | undefined, extra: Record<string, unknown> | undefined): StudioVideoQualityMode | undefined {
  const fromOutput = stringField(output, "videoQualityMode")
  if (fromOutput && VALID_VIDEO_QUALITY_MODES.has(fromOutput)) return fromOutput as StudioVideoQualityMode
  const fromExtra = STUDIO_VIDEO_RESOLUTION_KEY[stringField(extra, "resolution") ?? ""]
  return fromExtra
}

function stringField(record: Record<string, unknown> | undefined, key: string) {
  const value = record?.[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function optionalStringField(record: Record<string, unknown> | undefined, key: string) {
  const value = record?.[key]
  return typeof value === "string" ? value : undefined
}

function numberField(record: Record<string, unknown> | undefined, key: string) {
  const value = record?.[key]
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function recordField(record: Record<string, unknown> | undefined, key: string) {
  const value = record?.[key]
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function stringArrayField(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

function stringRecordField(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  return entries.length ? Object.fromEntries(entries) : undefined
}

function inputImageRef(value: unknown) {
  if (typeof value !== "string") return
  const trimmed = value.trim()
  if (!trimmed || /^data:video\//i.test(trimmed)) return
  return trimmed
}

export function studioPendingTurnDisplayID(
  turn: Pick<StudioTurnData, "id" | "result">,
  pending: Pick<StudioPendingResult, "id" | "displayTurnID">,
) {
  if (!pending.displayTurnID) return turn.id
  if (turn.id === pending.id || turn.id === `studio_${pending.id}` || turn.result?.id === pending.id)
    return pending.displayTurnID
  return turn.id
}

export function buildStudioInputImages(input: {
  capability: StudioCapability
  referenceImages?: unknown
  sourceImage?: unknown
  extra?: Record<string, unknown>
}) {
  const referenceImages = stringArrayField(input.referenceImages)
    .map(inputImageRef)
    .filter((item): item is string => Boolean(item))
  const images = (() => {
    if (input.capability === "image.generate" || input.capability === "image.layer-separation" || input.capability === "image.fusion") return referenceImages
    if (input.capability === "video.generate") {
      return [
        inputImageRef(input.extra?.firstFrame),
        inputImageRef(input.extra?.lastFrame),
        ...referenceImages,
      ].filter((item): item is string => Boolean(item))
    }
    return [inputImageRef(input.sourceImage)].filter((item): item is string => Boolean(item))
  })()
  return Array.from(new Set(images)).map((url, index) => ({
    id: `studio_input_img_${index}`,
    url,
  }))
}

function studioProgress(part?: Extract<Part, { type: "tool" }>) {
  const state = part?.state as Record<string, unknown> | undefined
  const studio = recordField(recordField(state, "metadata"), "studio")
  const status = stringField(studio, "status")
  return {
    generationID: stringField(studio, "generationID"),
    status:
      status === "creating" ||
      status === "queued" ||
      status === "running" ||
      status === "succeeded" ||
      status === "create_failed" ||
      status === "failed" ||
      status === "abnormal"
        ? status
        : "running",
    rawStatus: studio?.rawStatus as number | string | undefined,
    taskId: stringField(studio, "taskId"),
    progress: numberField(studio, "progress") ?? 0,
    order: numberField(studio, "order"),
  } as const
}

function normalizeCapability(value?: string): StudioCapability {
  if (
    value === "image.generate" ||
    value === "video.generate" ||
    value === "image.layer-separation" ||
    value === "image.upscale" ||
    value === "image.cutout" ||
    value === "image.inpaint" ||
    value === "image.outpaint" ||
    value === "image.fusion"
  ) return value
  return "image.generate"
}

function normalizeAspectRatio(value?: string): StudioAspectRatio {
  if (
    value === "1:1" ||
    value === "2:3" ||
    value === "3:4" ||
    value === "9:16" ||
    value === "3:2" ||
    value === "4:3" ||
    value === "16:9" ||
    value === "21:9"
  ) return value
  return "3:4"
}

const STUDIO_ASPECT_RATIO_CANDIDATES: { key: StudioAspectRatio; value: number }[] = [
  { key: "1:1", value: 1 },
  { key: "4:3", value: 4 / 3 },
  { key: "3:2", value: 3 / 2 },
  { key: "16:9", value: 16 / 9 },
  { key: "21:9", value: 21 / 9 },
  { key: "3:4", value: 3 / 4 },
  { key: "2:3", value: 2 / 3 },
  { key: "9:16", value: 9 / 16 },
]

export function closestStudioAspectRatio(w: number, h: number): StudioAspectRatio {
  const ratio = w / h
  let best = STUDIO_ASPECT_RATIO_CANDIDATES[0]
  let bestDist = Math.abs(ratio - best.value)
  for (let i = 1; i < STUDIO_ASPECT_RATIO_CANDIDATES.length; i++) {
    const dist = Math.abs(ratio - STUDIO_ASPECT_RATIO_CANDIDATES[i].value)
    if (dist < bestDist) {
      best = STUDIO_ASPECT_RATIO_CANDIDATES[i]
      bestDist = dist
    }
  }
  return best.key
}

function toolInput(part?: Extract<Part, { type: "tool" }>) {
  const state = part?.state as Record<string, unknown> | undefined
  const input = state?.input
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : undefined
}

function toolRequest(part?: Extract<Part, { type: "tool" }>) {
  const state = part?.state as Record<string, unknown> | undefined
  const metadata = recordField(state, "metadata")
  const request = recordField(metadata, "request")
  return request
}

function isStudioEditorCapability(value: unknown): value is StudioCapability {
  return (
    value === "image.upscale" ||
    value === "image.cutout" ||
    value === "image.inpaint" ||
    value === "image.outpaint"
  )
}

function editorEntry(tools: Extract<Part, { type: "tool" }>[]) {
  return tools
    .filter((part) => part.tool === "studio_editor_entry")
    .map((part) => {
      const state = part.state as Record<string, unknown>
      const metadata = recordField(recordField(state, "metadata"), "studio")
      const input = recordField(state, "input")
      const capability = metadata?.capability ?? input?.capability
      const entryID = stringField(metadata, "entryID") ?? stringField(input, "entryID")
      if (!isStudioEditorCapability(capability) || !entryID) return
      return { capability, entryID }
    })
    .find((item): item is { capability: StudioCapability; entryID: string } => Boolean(item))
}

export function parseToolAttachments(part: Extract<Part, { type: "tool" }>) {
  const state = part.state as Record<string, unknown>
  const attachments = Array.isArray(state.attachments) ? state.attachments : []
  const content = Array.isArray(state.content) ? state.content : []
  return [...attachments, ...content]
    .flatMap((item) => {
      if (!item || typeof item !== "object") return []
      const record = item as Record<string, unknown>
      const url =
        typeof record.url === "string"
          ? record.url
          : typeof record.uri === "string"
            ? record.uri
            : undefined
      const mime = typeof record.mime === "string" ? record.mime : undefined
      return url ? [{ url, kind: mediaKindForAttachment(url, mime), mime }] : []
    })
    .filter(isRenderableAttachment)
}

function extractUserDemand(text: string) {
  const marker = "用户需求："
  const index = text.lastIndexOf(marker)
  const content = index === -1 ? text : text.slice(index + marker.length)
  const stopIndex = [
    "\n能力：",
    "\n风格模型：",
    "\n画幅比例：",
    "\n生成数量：",
    "\n当前选中的生图工具：",
    "\n工具参数JSON：",
    "\n调用生图工具",
    "\n输出时先简短说明",
  ]
    .map((item) => content.indexOf(item))
    .filter((item) => item >= 0)
    .sort((left, right) => left - right)[0]
  return content
    .slice(0, stopIndex ?? content.length)
    .split("\n")
    .filter((line) => !line.startsWith("工具参数JSON：") && !line.startsWith("调用生图工具"))
    .join("\n")
    .trim()
}

function buildResult(input: {
  messageID: string
  userText: string
  hideUserBubble?: boolean
  assistantText: string
  tools: Extract<Part, { type: "tool" }>[]
  createdAt: number
}): StudioTurnData {
  const completed = [...input.tools]
    .reverse()
    .find((part): part is Extract<Part, { type: "tool" }> & { state: Extract<Extract<Part, { type: "tool" }>["state"], { status: "completed" }> } =>
      part.state.status === "completed" && (parseToolMedia(part.state.output).length > 0 || parseToolAttachments(part).length > 0 || parseToolImages(part.state.output).length > 0 || parseToolVideos(part.state.output).length > 0 || parseToolLayers(part.state.output).length > 0),
    )
  const running = [...input.tools]
    .reverse()
    .find((part): part is Extract<Part, { type: "tool" }> & { state: Extract<Extract<Part, { type: "tool" }>["state"], { status: "running" }> } =>
      part.state.status === "running",
    )
  const errored = [...input.tools]
    .reverse()
    .find((part): part is Extract<Part, { type: "tool" }> & { state: Extract<Extract<Part, { type: "tool" }>["state"], { status: "error" }> } =>
      part.state.status === "error",
    )
  const structuredMedia = completed ? parseToolMedia(completed.state.output) : []
  const media = structuredMedia.length > 0
    ? structuredMedia
    : completed
      ? [
          ...parseToolAttachments(completed),
          ...parseToolVideos(completed.state.output).map((url) => ({ kind: "video" as const, url })),
          ...parseToolImages(completed.state.output).map((url) => ({ kind: "image" as const, url })),
        ].filter((item, index, list) => list.findIndex((entry) => entry.url === item.url) === index)
      : []
  const output = parseToolOutput(completed?.state.output)
  const layers = parseToolLayers(completed?.state.output)
  const hasResultMedia = media.length > 0 || layers.length > 0
  const activeTool = completed ?? running ?? errored
  const inputRecord = toolInput(activeTool)
  const requestRecord = toolRequest(activeTool)
  const capability = normalizeCapability(stringField(output, "capability") ?? stringField(inputRecord, "capability"))
  const isEdit = isStudioEditorCapability(capability)
  // For edit results (inpaint/outpaint/cutout/upscale), the tool output/input typically
  // does not carry an aspectRatio. Derive it from the actual output pixel dimensions so the
  // file-manager ratio filter works correctly instead of defaulting to "3:4".
  const rawAspectRatio = stringField(output, "aspectRatio") ?? stringField(inputRecord, "aspectRatio")
  const aspectRatio: StudioAspectRatio = (() => {
    if (rawAspectRatio) return normalizeAspectRatio(rawAspectRatio)
    if (!isEdit) return normalizeAspectRatio(undefined)
    const outW = numberField(output, "width") ?? numberField(recordField(output, "response"), "width")
    const outH = numberField(output, "height") ?? numberField(recordField(output, "response"), "height")
    if (outW && outH) return closestStudioAspectRatio(outW, outH)
    return "1:1" // neutral fallback for edits (most preserve the input aspect ratio)
  })()
  const extra = recordField(inputRecord, "extra")
  const mentionImages = stringRecordField(extra?.mentionImages)
  const size = recordField(inputRecord, "target_size")
  const width = size ? numberField(size, "width") : numberField(inputRecord, "width") ?? numberField(extra, "width")
  const height = size ? numberField(size, "height") : numberField(inputRecord, "height") ?? numberField(extra, "height")
  const isCustom = Boolean(inputRecord?.isCustom) || Boolean(extra?.isCustom) || Boolean(width && height)
  const model = stringField(output, "model") ?? stringField(inputRecord, "styleModel") ?? activeTool?.tool ?? "image-generation-tool"
  const prompt = stringField(inputRecord, "effectivePrompt") ??
    stringField(inputRecord, "refinedPrompt") ??
    stringField(inputRecord, "prompt") ??
    extractUserDemand(input.userText)
  const displayPrompt = stringField(inputRecord, "displayPrompt")
  const persistedDetailPrompt = optionalStringField(inputRecord, "detailPrompt")
  const detailPrompt = persistedDetailPrompt !== undefined
    ? persistedDetailPrompt
    : displayPrompt
      ? undefined
      : extractUserDemand(input.userText)
  const detailTitle = stringField(inputRecord, "detailTitle")
  const completedGenerationID = studioProgress(completed).generationID
  const progress = studioProgress(running)
  const failure = studioProgress(errored)
  const failureStatus = failure.status === "create_failed"
    ? "create_failed"
    : failure.status === "abnormal"
      ? "abnormal"
      : "failed"
  const inputImages = buildStudioInputImages({
    capability,
    referenceImages: inputRecord?.referenceImages,
    sourceImage: inputRecord?.sourceImage,
    extra: recordField(inputRecord, "extra"),
  })
  return {
    id: `studio_${completed?.id ?? input.messageID}`,
    userText: displayPrompt || extractUserDemand(input.userText),
    hideUserBubble: input.hideUserBubble || isPromptExpansionGeneration(extra),
    assistantText: input.assistantText,
    inputImages,
    mentionImages,
    doodleEdit: extra?.doodleEdit === true,
    toolTitle: hasResultMedia
      ? studioGenerationTitle(capability, "succeeded")
      : running
        ? studioGenerationTitle(capability, "running")
        : completed
          ? studioGenerationTitle(capability, "succeeded")
          : errored
            ? studioGenerationTitle(capability, failureStatus)
            : undefined,
    toolError: errored?.state.error,
    toolName: activeTool?.tool ?? input.tools[0]?.tool,
    toolRunning: Boolean(running),
    result: hasResultMedia
      ? {
          id: completedGenerationID ?? `studio_${completed?.id ?? input.messageID}`,
          status: "succeeded",
          capability,
          prompt,
          displayPrompt,
          detailPrompt,
          detailTitle,
          provider: resolveProvider(completed?.tool),
          toolAction: stringField(output, "toolAction") as StudioGenerationResult["toolAction"],
          taskType: stringField(output, "taskType") ?? stringField(output, "task_type") ?? stringField(inputRecord, "task_type") ?? stringField(inputRecord, "taskType"),
          taskId: stringField(output, "taskId"),
          model,
          styleModel: stringField(inputRecord, "styleModel"),
          aspectRatio,
          width,
          height,
          isCustom: isCustom || undefined,
          videoMode: (stringField(output, "videoMode") ?? stringField(extra, "videoMode")) as StudioGenerationResult["videoMode"],
          duration: (stringField(output, "duration") ?? stringField(extra, "duration")) as StudioGenerationResult["duration"],
          videoQualityMode: resolveVideoQualityMode(output, extra),
          images: media.map((item, index) => ({
            id: "id" in item && typeof item.id === "string" ? item.id : `studio_img_${completed?.id ?? input.messageID}_${index}`,
            kind: item.kind,
            url: item.url,
            remoteUrl: "remoteUrl" in item && typeof item.remoteUrl === "string" ? item.remoteUrl : item.url,
            thumbnailUrl: "thumbnailUrl" in item && typeof item.thumbnailUrl === "string" ? item.thumbnailUrl : undefined,
            thumbnailStatus: "thumbnailStatus" in item ? item.thumbnailStatus : undefined,
            width: "width" in item && typeof item.width === "number" ? item.width : numberField(output, "width") ?? numberField(recordField(output, "response"), "width") ?? width ?? getDefaultDimensions(stringField(inputRecord, "styleModel"), aspectRatio)?.width,
            height: "height" in item && typeof item.height === "number" ? item.height : numberField(output, "height") ?? numberField(recordField(output, "response"), "height") ?? height ?? getDefaultDimensions(stringField(inputRecord, "styleModel"), aspectRatio)?.height,
            duration: "duration" in item && typeof item.duration === "number" ? item.duration : undefined,
          })),
          ...(layers.length ? { layers } : {}),
          progress: numberField(output, "progress") ?? 100,
          order: numberField(output, "order"),
          rawStatus: output.rawStatus as number | string | undefined,
          request: inputRecord || requestRecord
            ? {
                ...(inputRecord ? { input: inputRecord } : {}),
                ...(requestRecord ? { task: { request: requestRecord } } : {}),
              }
            : undefined,
          response: recordField(output, "response"),
          createdAt: input.createdAt,
          updatedAt: completed?.state.time.end,
          completedAt: completed?.state.time.end,
        }
      : running && progress.generationID
        ? {
            id: progress.generationID,
            status: progress.status,
            capability,
            prompt,
            displayPrompt,
            detailPrompt,
            detailTitle,
            provider: resolveProvider(running.tool),
            model: running.tool,
            aspectRatio,
            images: [],
            progress: progress.progress,
            order: progress.order,
            rawStatus: progress.rawStatus,
            request: inputRecord ? { input: inputRecord } : undefined,
            createdAt: input.createdAt,
          }
        : errored
          ? {
              id: failure.generationID ?? `studio_${errored.id}`,
              status: failureStatus,
              capability,
              prompt,
              displayPrompt,
              detailPrompt,
              detailTitle,
              provider: resolveProvider(errored.tool),
              taskId: failure.taskId,
              model,
              aspectRatio,
              images: [],
              progress: failure.progress,
              order: failure.order,
              rawStatus: failure.rawStatus,
              error: errored.state.error,
              request: inputRecord ? { input: inputRecord } : undefined,
              createdAt: input.createdAt,
              updatedAt: errored.state.time.end,
              completedAt: errored.state.time.end,
            }
        : undefined,
    createdAt: input.createdAt,
    isLatest: false,
  }
}

export function buildStudioTurns(input: { messages: Message[]; parts: Record<string, Part[]>; fallback?: StudioTurnFallback; currentSessionID?: string }): StudioTurnData[] {
  const firstAssistant = input.messages.reduce((index, message) => {
    if (message.role === "assistant" && !index.has(message.parentID)) index.set(message.parentID, message)
    return index
  }, new Map<string, Extract<Message, { role: "assistant" }>>())
  const messages = sortMessages(input.messages).filter((message) => {
    if (message.role !== "user") return true
    const assistant = firstAssistant.get(message.id)
    return !(assistant && (input.parts[assistant.id] ?? []).some((part) => {
      const metadata = promptMetadata(part)
      return metadata?.kind === "guide" && metadata.visible === false
    }))
  })
  const assistantForUser = new Map<string, Extract<Message, { role: "assistant" }>>()
  // Reverse traversal preserves the first matching assistant *after* each user.
  messages.reduceRight((next, message) => {
    if (message.role === "assistant") next.set(message.parentID, message)
    if (message.role === "user") {
      const assistant = next.get(message.id)
      if (assistant) assistantForUser.set(message.id, assistant)
    }
    return next
  }, new Map<string, Extract<Message, { role: "assistant" }>>())
  const turns = messages
    .filter((message) => message.role === "user")
    .map((user) => {
    const assistant = assistantForUser.get(user.id)
    const userTextParts = (input.parts[user.id] ?? []).filter(isTextPart)
    const userText =
      userTextParts.map((part) => part.text)
        .join("\n")
        .trim() || ""
    const hideUserBubble = !userTextParts.length || userTextParts.some((part) =>
      isPromptExpansionGeneration({ promptExpansionSource: part.metadata?.studioPromptExpansionSource }))
    const assistantParts = assistant ? input.parts[assistant.id] ?? [] : []
    const assistantText = assistantParts
      .filter(isTextPart)
      .filter((part) => !previewMetadata(part))
      .map((part) => part.text)
      .join("\n")
      .trim()
    const tools = assistantParts.filter(isToolPart)
    const recommendationPart = assistantParts.find((part) => promptMetadata(part) !== undefined)
    const recommendation = promptMetadata(recommendationPart)
    if (recommendation) {
      return {
        id: user.id, userText, hideUserBubble, assistantText, createdAt: user.time.created, isLatest: false,
        previewParts: recommendation.kind === "result" && recommendation.status === "running" && recommendationPart
          ? expansionPreviewParts(assistantParts, recommendationPart.id) : undefined,
        recommendation: { kind: recommendation.kind, status: recommendation.status,
          tags: recommendation.kind === "result" ? recommendation.tags : undefined, assistantMessageID: assistant?.id },
        inputImages: (input.parts[user.id] ?? []).flatMap((part) => part.type === "file" && part.mime.startsWith("image/") ? [{ id: part.id, url: part.url }] : []),
      } satisfies StudioTurnData
    }
    const entry = editorEntry(tools)
    if (entry) {
      return {
        id: `studio_editor_${entry.entryID}`,
        hideUserBubble,
        userText,
        assistantText,
        editCapability: entry.capability,
        editorEntryID: entry.entryID,
        createdAt: user.time.created,
        isLatest: false,
      } satisfies StudioTurnData
    }

    return buildResult({
      messageID: user.id,
      hideUserBubble,
      userText,
      assistantText,
      tools,
      createdAt: user.time.created,
    })
  })

  if (turns.length > 0) {
    turns[turns.length - 1] = { ...turns[turns.length - 1], isLatest: true }
    return turns
  }

  if (!input.fallback) return []

  // Reject fallback that belongs to a different session to avoid task ghosting.
  // Also covers the blank new-conversation page (no current session): a pending
  // generation scoped to a previously viewed session must not render there.
  if (input.fallback.sessionID && input.fallback.sessionID !== input.currentSessionID) return []

  const fallbackGenerating = input.fallback.status === "creating" || input.fallback.status === "queued" || input.fallback.status === "running"
  // 已保存的请求里携带的附加信息（请求的 input.extra）
  const fallbackExtra = recordField(recordField(recordField({ request: input.fallback.request }, "request"), "input"), "extra")
  return [
    {
      id: `studio_${input.fallback.id}`,
      userText: input.fallback.displayPrompt || extractUserDemand(input.fallback.prompt),
      hideUserBubble: input.fallback.hideUserBubble,
      assistantText: "",
      toolTitle: `${studioGenerationLabel(input.fallback.capability)}${
        fallbackGenerating
          ? "中"
          : input.fallback.status === "create_failed"
            ? "创建失败"
            : input.fallback.status === "failed"
              ? "失败"
              : "完成"
      }`,
      toolName: input.fallback.provider,
      toolRunning: fallbackGenerating,
      inputImages: input.fallback.inputImages,
      mentionImages: input.fallback.mentionImages ?? stringRecordField(fallbackExtra?.mentionImages),
      // 涂鸦编辑发送的消息：已保存的请求里带有标记；生成过程中请求还没有保存，这时按主体物名称的形式判断
      // （主体物的名称都是「主体N」，会话输入框里 @ 引用的名称由用户命名，不会恰好都是这种形式）
      doodleEdit: fallbackExtra?.doodleEdit === true || (fallbackGenerating && Object.keys(input.fallback.mentionImages ?? {}).some((name) => /^主体\d+$/.test(name))),
      result: input.fallback,
      createdAt: input.fallback.createdAt,
      isLatest: true,
    } satisfies StudioTurnData,
  ]
}

function resolveProvider(toolName?: string) {
  const name = toolName?.toLowerCase() ?? ""
  if (name.includes("jimeng")) return "jimeng"
  if (name.includes("internel")) return "internel"
  return "mock"
}

export function latestStudioTurn(input: { messages: Message[]; parts: Record<string, Part[]>; fallback?: StudioTurnFallback }) {
  const turns = buildStudioTurns(input)
  return turns[turns.length - 1]
}

export function buildStudioTurnSummary(turn: StudioTurnData) {
  return turn.result?.prompt || turn.userText
}

export function buildStudioConversationContext(input: {
  messages: Message[]
  parts: Record<string, Part[]>
  fallback?: StudioTurnFallback
}) {
  const turns = buildStudioTurns(input)
  const lastSuccessful = [...turns].reverse().find((turn) => hasStudioGenerationOutput(turn.result))
  if (!lastSuccessful) return ""
  return buildStudioTurnSummary(lastSuccessful)
}

export function buildStudioDisplayPrompt(text: string) {
  return extractUserDemand(text).split("\n")[0]?.trim() || "新建对话"
}
