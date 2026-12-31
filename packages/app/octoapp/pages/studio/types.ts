import type { StudioGenerationRestorationInput } from "@opencode-ai/core/studio-style-template"

export type StudioCapability =
  | "image.generate"
  | "video.generate"
  | "image.layer-separation"
  | "image.upscale"
  | "image.cutout"
  | "image.inpaint"
  | "image.outpaint"
  | "image.fusion"

export type StudioAspectRatio = "1:1" | "2:3" | "3:4" | "9:16" | "3:2" | "4:3" | "16:9" | "21:9"
export type StudioImageTool = "jimeng" | "internel"

export type StudioGenerationStatus =
  | "idle"
  | "submitting"
  | "creating"
  | "queued"
  | "running"
  | "succeeded"
  | "create_failed"
  | "failed"
  | "abnormal"

export type StudioImage = {
  id: string
  kind?: "image" | "video"
  url: string
  thumbnailUrl?: string
  thumbnailStatus?: "pending" | "ready" | "failed"
  width?: number
  height?: number
  duration?: number
  remoteUrl?: string
  localPath?: string
}

export type StudioInputImage = {
  id: string
  url: string
}

export type StudioGenerationRequest = {
  capability: StudioCapability
  prompt: string
  styleModel: string
  aspectRatio: StudioAspectRatio
  count: 1 | 2 | 3 | 4
  imageTool: StudioImageTool
  referenceImages: string[]
  sourceImage?: string
  width?: number
  height?: number
  extra?: Record<string, unknown>
}

export type StudioGenerationLayer = {
  image: string
  zIndex: number
  size?: string
  outputFormat?: string
  boundingBox?: { absolute?: number[]; normalized?: number[] }
  name?: string
  description?: string
}

export type StudioGenerationResult = {
  id: string
  sessionID?: string
  status: Exclude<StudioGenerationStatus, "idle" | "submitting">
  capability: StudioCapability
  prompt: string
  displayPrompt?: string
  detailPrompt?: string
  detailTitle?: string
  provider: "mock" | "jimeng" | "internel"
  toolAction?: "generate_image" | "generate_video" | "super_resolution" | "cutout" | "inpainting" | "outpainting"
  taskType?: string
  task_type?: string
  taskId?: string
  model: string
  styleModel?: string
  aspectRatio: StudioAspectRatio | "auto"
  width?: number
  height?: number
  isCustom?: boolean
  videoMode?: "text" | "first_last_frame"
  duration?: string
  videoQualityMode?: "480" | "720" | "1080" | "4k"
  images: StudioImage[]
  // 图层分离任务拆分出的素材图层（底图在 images 里，其余图层按 zIndex 排列）
  layers?: StudioGenerationLayer[]
  // 生成任务持久化的参考图 URL（含视频首尾帧），编辑能力不返回，用于资产库置入预填。
  referenceImageUrls?: string[]
  progress?: number
  order?: number
  rawStatus?: number | string
  createdAt: number
  updatedAt?: number
  completedAt?: number
  error?: string
  request?: unknown
  restorationInput?: StudioGenerationRestorationInput
  restorationError?: string
  response?: unknown
  rawBody?: string
}

export type StudioAsset = {
  id: string
  name: string
  mime: string
  dataUrl: string
  width?: number
  height?: number
}

export type StudioMode = "preview" | "hd" | "cutout" | "inpaint" | "outpaint"
