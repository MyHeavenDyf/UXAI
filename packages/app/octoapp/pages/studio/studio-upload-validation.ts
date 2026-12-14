export const STUDIO_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const

export type StudioImageFileCheckOptions = {
  /** 即梦工具不允许 webp，单张上限 15MB */
  jimeng?: boolean
}

export const STUDIO_IMAGE_MAX_DIMENSION = 7500

export function studioImageFileError(file: File, options: StudioImageFileCheckOptions = {}) {
  const allowed = options.jimeng ? ["png", "jpg", "jpeg"] : (STUDIO_IMAGE_EXTENSIONS as readonly string[])
  const ext = file.name.split(".").pop()?.toLowerCase()
  if (!ext || !allowed.includes(ext)) {
    return `上传失败：${options.jimeng ? "仅支持 .png、.jpg、.jpeg 格式文件。" : "仅支持 .png、.jpg、.jpeg、.webp 格式文件。"}`
  }
  const maxSize = (options.jimeng ? 15 : 8) * 1024 * 1024
  if (file.size > maxSize) {
    return `上传失败：图片文件大小不能超过 ${options.jimeng ? "15MB" : "8MB"}。`
  }
  return undefined
}

export function studioImageDataSizeError(byteSize: number, options: StudioImageFileCheckOptions = {}) {
  const maxSize = (options.jimeng ? 15 : 8) * 1024 * 1024
  if (byteSize > maxSize) {
    return `上传失败：图片文件大小不能超过 ${options.jimeng ? "15MB" : "8MB"}。`
  }
  return undefined
}

export function studioImageExtensionError(mime: string, options: StudioImageFileCheckOptions = {}) {
  const allowed = options.jimeng ? ["png", "jpg", "jpeg"] : (STUDIO_IMAGE_EXTENSIONS as readonly string[])
  const ext = studioImageExtension(mime)
  if (!allowed.includes(ext)) {
    return `上传失败：${options.jimeng ? "仅支持 .png、.jpg、.jpeg 格式文件。" : "仅支持 .png、.jpg、.jpeg、.webp 格式文件。"}`
  }
  return undefined
}

export function studioImageExtension(mime: string) {
  return mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : ""
}

export function studioImageDimensionError(width: number, height: number) {
  if (width > STUDIO_IMAGE_MAX_DIMENSION || height > STUDIO_IMAGE_MAX_DIMENSION) {
    return `上传失败：图片最大尺寸不能超过 ${STUDIO_IMAGE_MAX_DIMENSION}px。`
  }
  return undefined
}
