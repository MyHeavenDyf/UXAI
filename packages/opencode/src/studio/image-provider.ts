export type StudioCapability =
  | "image.generate"
  | "video.generate"
  | "image.upscale"
  | "image.cutout"
  | "image.inpaint"
  | "image.outpaint"
  | "image.fusion"
  | "image.layer-separation"

// 请求档位优先，合法结果档位兜底。
// 旧 provider 只落在 std/pro 两档，按产品口径归一化：std→480P、pro→720P，
// 让历史老数据也能被 480P/720P 的分辨率筛选命中。
const LEGACY_VIDEO_QUALITY: Record<string, "480" | "720"> = { std: "480", pro: "720" }

function legacyVideoQuality(value: unknown) {
  return typeof value === "string" ? LEGACY_VIDEO_QUALITY[value] : undefined
}

export function resolveStudioVideoQualityMode(input: unknown, fallback?: unknown) {
  const extra = input && typeof input === "object" && "extra" in input ? input.extra : undefined
  const resolution = extra && typeof extra === "object" && "resolution" in extra ? extra.resolution : undefined
  if (resolution === "480p") return "480"
  if (resolution === "720p") return "720"
  if (resolution === "1080p") return "1080"
  if (resolution === "4k") return "4k"
  const mode = extra && typeof extra === "object" && "mode" in extra ? extra.mode : undefined
  if (legacyVideoQuality(mode)) return legacyVideoQuality(mode)
  if (legacyVideoQuality(fallback)) return legacyVideoQuality(fallback)
  if (fallback === "480" || fallback === "720" || fallback === "1080" || fallback === "4k") return fallback
}

export type ImageGenerateInput = {
  promptPolicy?: "direct"
  capability: StudioCapability
  prompt: string
  aspectRatio?: string
  count?: number
  styleModel?: string
  referenceImages?: string[]
  sourceImage?: string
  extra?: Record<string, unknown>
}

export type ImageGenerationLayer = {
  image: string
  zIndex: number
  size?: string
  outputFormat?: string
  // 图层在底图上的位置 [左, 上, 右, 下]：absolute 是底图像素坐标，normalized 是 0~1000 的归一化坐标
  boundingBox?: { absolute?: number[]; normalized?: number[] }
  name?: string
  description?: string
}

export type ImageGenerateOutput = {
  provider: "jimeng" | "internel"
  model: string
  capability?: StudioCapability
  toolAction?: "generate_image" | "generate_video" | "super_resolution" | "cutout" | "inpainting" | "outpainting"
  taskId?: string
  duration?: string
  images: { kind?: "image" | "video"; url: string; thumbnailUrl?: string; width?: number; height?: number; duration?: number }[]
  layers?: ImageGenerationLayer[]
  request?: unknown
  statusCode?: number
  rawBody?: string
  raw: unknown
}

export type ImageGenerationStatus = "queued" | "running" | "succeeded" | "failed"

export type ImageGenerationTask = {
  provider: "internel"
  model: string
  capability: StudioCapability
  toolAction: NonNullable<ImageGenerateOutput["toolAction"]>
  taskId: string
  input?: ImageGenerateInput
  request: unknown
}

export type ImageGenerationQuery = ImageGenerateOutput & {
  status: ImageGenerationStatus
  rawStatus: number | string
  progress: number
  order?: number
  error?: string
}

export type ImageGenerationProvider = {
  generate: (input: ImageGenerateInput) => Promise<ImageGenerateOutput>
  edit: (input: ImageGenerateInput) => Promise<ImageGenerateOutput>
}

// The wire request preserves the submitted slots even in records whose task input
// was polluted by history enrichment. An explicit empty array means no references.
export function generationImageReferences(input: Pick<ImageGenerateInput, "referenceImages">, task?: Pick<ImageGenerationTask, "input" | "request">) {
  const request = task?.request
  const args = request && typeof request === "object" && "args" in request ? request.args : undefined
  if (args && typeof args === "object" && "ref_img_list" in args && Array.isArray(args.ref_img_list))
    return args.ref_img_list.map((item: unknown, index) => {
      const image = item && typeof item === "object" && "image_base64" in item ? item.image_base64 : undefined
      if (typeof image === "string" && /^https?:\/\//i.test(image)) return image
      return task?.input?.referenceImages?.[index] ?? input.referenceImages?.[index] ?? (typeof image === "string" ? image : "")
    })
  return task?.input?.referenceImages?.length ? task.input.referenceImages : input.referenceImages
}
