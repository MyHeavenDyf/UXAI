import { BoardSettings, type BoardCard } from "@opencode-ai/core/studio-board"
import { defaultStudioStyleModel, findStudioStyleModel } from "@opencode-ai/core/studio/model-availability"
import { isStudioCustomSizeValid } from "@opencode-ai/core/studio-image-size"

// Separate keys keep image and video preferences independent, including across canvases.
export function createBoardSettings(scope: { url: string; directory: string; userIdx?: string }) {
  const key = (kind: BoardCard["kind"]) => `studio.board.settings:${JSON.stringify([scope.url, scope.directory, scope.userIdx ?? "", kind])}`
  return {
    read(kind: BoardCard["kind"], seedream: boolean) {
      const defaults = BoardSettings.parse({ styleModel: defaultStudioStyleModel(seedream), ...(kind === "video" ? { videoInputMode: "first-last-frame" } : {}) })
      try {
        const saved = BoardSettings.partial().safeParse(JSON.parse(localStorage.getItem(key(kind)) ?? "{}"))
        if (!saved.success) return defaults
        const settings = BoardSettings.parse({ ...defaults, ...saved.data })
        if (kind === "video") return { ...defaults, aspectRatio: settings.aspectRatio, count: settings.count, duration: settings.duration, quality: settings.quality, generateAudio: settings.generateAudio, videoInputMode: settings.videoInputMode }
        const model = findStudioStyleModel(settings.styleModel)
        const styleModel = model && (!model.requiresSeedreamPermission || seedream) ? model.id : defaults.styleModel
        const isCustom = settings.isCustom && isStudioCustomSizeValid(styleModel, settings.width, settings.height)
        return { ...defaults, styleModel, aspectRatio: settings.aspectRatio, count: settings.count, isCustom, width: isCustom ? settings.width : undefined, height: isCustom ? settings.height : undefined }
      } catch {
        return defaults
      }
    },
    write(kind: BoardCard["kind"], settings: BoardSettings) {
      // Storage restrictions must not turn an accepted generation into a submission error.
      try {
        localStorage.setItem(key(kind), JSON.stringify(kind === "image"
          ? { styleModel: settings.styleModel, aspectRatio: settings.aspectRatio, count: settings.count, isCustom: settings.isCustom, width: settings.width, height: settings.height }
          : { aspectRatio: settings.aspectRatio, count: settings.count, duration: settings.duration, quality: settings.quality, generateAudio: settings.generateAudio, videoInputMode: settings.videoInputMode }))
      } catch {}
    },
  }
}
