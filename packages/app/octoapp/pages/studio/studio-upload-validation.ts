export const STUDIO_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const

export const STUDIO_IMAGE_MAX_DIMENSION = 7500

// 官方图层拆分输入图限制：PNG/JPEG、单张不超过 30MB、总像素 [512×512, 6000×6000]、宽高比 [1/16, 16]
export const STUDIO_LAYER_SEPARATION_MAX_SIZE = 30 * 1024 * 1024
export const STUDIO_LAYER_SEPARATION_MIN_PIXELS = 512 * 512
export const STUDIO_LAYER_SEPARATION_MAX_PIXELS = 6000 * 6000
export const STUDIO_LAYER_SEPARATION_MIN_ASPECT_RATIO = 1 / 16
export const STUDIO_LAYER_SEPARATION_MAX_ASPECT_RATIO = 16

export type StudioImageFileCheckOptions = {
  /** 即梦工具不允许 webp，单张上限 15MB */
  jimeng?: boolean
  /** 图层拆分按官方限制校验格式、大小与总像素/宽高比 */
  layerSeparation?: boolean
}

export type StudioImageCheckLimits = {
  allowed: readonly string[]
  maxSize: number
  maxSizeLabel: string
  formatError: string
}

export function studioImageCheckLimits(options: StudioImageFileCheckOptions = {}): StudioImageCheckLimits {
  if (options.layerSeparation) {
    return {
      allowed: ["png", "jpg", "jpeg"],
      maxSize: STUDIO_LAYER_SEPARATION_MAX_SIZE,
      maxSizeLabel: "30MB",
      formatError: "上传失败：仅支持 .png、.jpg、.jpeg 格式文件。",
    }
  }
  if (options.jimeng) {
    return {
      allowed: ["png", "jpg", "jpeg"],
      maxSize: 15 * 1024 * 1024,
      maxSizeLabel: "15MB",
      formatError: "上传失败：仅支持 .png、.jpg、.jpeg 格式文件。",
    }
  }
  return {
    allowed: STUDIO_IMAGE_EXTENSIONS,
    maxSize: 8 * 1024 * 1024,
    maxSizeLabel: "8MB",
    formatError: "上传失败：仅支持 .png、.jpg、.jpeg、.webp 格式文件。",
  }
}

export function studioImageAcceptAttribute(options: StudioImageFileCheckOptions = {}) {
  return studioImageCheckLimits(options).allowed.map((ext) => `.${ext}`).join(",")
}

export function studioImageFileError(file: File, options: StudioImageFileCheckOptions = {}) {
  const limits = studioImageCheckLimits(options)
  const ext = file.name.split(".").pop()?.toLowerCase()
  if (!ext || !limits.allowed.includes(ext)) return limits.formatError
  if (file.size > limits.maxSize) return `上传失败：图片文件大小不能超过 ${limits.maxSizeLabel}。`
  return undefined
}

export function studioImageDataSizeError(byteSize: number, options: StudioImageFileCheckOptions = {}) {
  const limits = studioImageCheckLimits(options)
  if (byteSize > limits.maxSize) return `上传失败：图片文件大小不能超过 ${limits.maxSizeLabel}。`
  return undefined
}

export function studioImageExtensionError(mime: string, options: StudioImageFileCheckOptions = {}) {
  const limits = studioImageCheckLimits(options)
  const ext = studioImageExtension(mime)
  if (!limits.allowed.includes(ext)) return limits.formatError
  return undefined
}

export function studioImageExtension(mime: string) {
  return mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : ""
}

export function studioImageDimensionError(width: number, height: number, options: StudioImageFileCheckOptions = {}) {
  if (options.layerSeparation) {
    const pixels = width * height
    const pixelsInvalid = pixels < STUDIO_LAYER_SEPARATION_MIN_PIXELS || pixels > STUDIO_LAYER_SEPARATION_MAX_PIXELS
    const aspectRatio = width / height
    const aspectInvalid = aspectRatio < STUDIO_LAYER_SEPARATION_MIN_ASPECT_RATIO || aspectRatio > STUDIO_LAYER_SEPARATION_MAX_ASPECT_RATIO
    if (pixelsInvalid || aspectInvalid) {
      return "上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。"
    }
    return undefined
  }
  if (width > STUDIO_IMAGE_MAX_DIMENSION || height > STUDIO_IMAGE_MAX_DIMENSION) {
    return `上传失败：图片最大尺寸不能超过 ${STUDIO_IMAGE_MAX_DIMENSION}px。`
  }
  return undefined
}
