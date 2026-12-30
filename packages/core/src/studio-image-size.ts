export function getModelResolutionKey(model: string) {
  if (model === "hdesign") return "hdesign"
  if (["seedream-5-pro", "seedream-5-lite"].includes(model)) return "2k"
  if (model.includes("2k")) return "2k"
  if (model.includes("3k")) return "3k"
  if (model.includes("4k")) return "4k"
  return "default"
}

// Seedream 5.0 Pro 交互编辑可选的三个分辨率，以及各分辨率下常见比例对应的输出宽高
// （与官方文档 https://docs.volcengine.com/docs/ark/seedream-5-0-pro?lang=zh#interactive_edit 的分辨率映射一致）
export const STUDIO_DOODLE_RESOLUTIONS = ["1K", "1.5K", "2K"] as const
export type StudioDoodleResolution = (typeof STUDIO_DOODLE_RESOLUTIONS)[number]

const STUDIO_DOODLE_RESOLUTION_SIZES: Record<StudioDoodleResolution, Record<string, readonly [number, number]>> = {
  "1K": {
    "1:1": [1024, 1024],
    "4:3": [1152, 864],
    "3:4": [864, 1152],
    "16:9": [1424, 800],
    "9:16": [800, 1424],
    "3:2": [1248, 832],
    "2:3": [832, 1248],
    "21:9": [1568, 672],
  },
  "1.5K": {
    "1:1": [1536, 1536],
    "4:3": [1792, 1344],
    "3:4": [1344, 1792],
    "16:9": [2048, 1152],
    "9:16": [1152, 2048],
    "3:2": [1872, 1248],
    "2:3": [1248, 1872],
    "21:9": [2352, 1008],
  },
  "2K": {
    "1:1": [2048, 2048],
    "4:3": [2368, 1776],
    "3:4": [1776, 2368],
    "16:9": [2816, 1584],
    "9:16": [1584, 2816],
    "3:2": [2496, 1664],
    "2:3": [1664, 2496],
    "21:9": [3136, 1344],
  },
}

export function isStudioDoodleResolution(value: string | undefined): value is StudioDoodleResolution {
  return value !== undefined && (STUDIO_DOODLE_RESOLUTIONS as readonly string[]).includes(value)
}

export function getStudioDoodleResolutionSize(resolution: string | undefined, aspectRatio: string | undefined) {
  if (!isStudioDoodleResolution(resolution) || !aspectRatio) return
  const size = STUDIO_DOODLE_RESOLUTION_SIZES[resolution][aspectRatio]
  return size ? { width: size[0], height: size[1] } : undefined
}

export function getStudioDoodleResolutionForSize(width: number, height: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return
  for (const resolution of STUDIO_DOODLE_RESOLUTIONS) {
    for (const [aspectRatio, [w, h]] of Object.entries(STUDIO_DOODLE_RESOLUTION_SIZES[resolution])) {
      if (w === width && h === height) return { resolution, aspectRatio }
    }
  }
  return
}

export function getStudioImageAreaLimits(model: string) {
  if (model === "seedream-5-pro")
    return { min: 1280 * 720, max: Math.floor(2048 * 2048 * 1.1025), label: "1280×720, 2048×2048×1.1025" }
  const key = getModelResolutionKey(model)
  if (key === "default" || key === "hdesign" || model === "qwen") return
  return { min: 2560 * 1440, max: Math.round(3072 * 3072 * 1.1025), label: "2560×1440, 3072×3072×1.1025" }
}

export function isStudioCustomSizeValid(model: string, width?: number, height?: number) {
  if (width === undefined || height === undefined || !Number.isSafeInteger(width) || !Number.isSafeInteger(height))
    return false
  if (width <= 0 || height <= 0) return false
  const limits = getStudioImageAreaLimits(model)
  if (limits)
    return (
      width * height >= limits.min && width * height <= limits.max && width / height >= 1 / 16 && width / height <= 16
    )
  const max = model === "qwen" ? 1664 : 2500
  return width >= 250 && width <= max && height >= 250 && height <= max
}
