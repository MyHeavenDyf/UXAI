import {
  buildStudioLayerSeparationComposite,
  type StudioLayerSeparationCompositeModel,
} from "./studio-layer-separation-composite"
import { getStudioLayerPosition } from "./studio-layer-position"
import { isStudioLayerHidden } from "./studio-layer-visibility"
import type { StudioGenerationResult } from "./types"

// 导出画布当前的图层分离结果：使用拖动后的位置，并跳过详情里隐藏的图层。
export function resolveStudioLayerSeparationExportModel(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
}): StudioLayerSeparationCompositeModel {
  const model = buildStudioLayerSeparationComposite(input)
  return {
    ...model,
    layers: model.layers.flatMap((layer) => {
      if (isStudioLayerHidden(input.result.id, layer.zIndex)) return []
      const position = getStudioLayerPosition(input.result.id, layer.zIndex)
      if (!position) return [layer]
      return [{ ...layer, left: position.left, top: position.top }]
    }),
  }
}

function loadExportImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = "anonymous"
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`Unable to load layer image: ${src}`))
    image.src = src
  })
}

export async function renderStudioLayerSeparationComposite(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
}): Promise<Blob | undefined> {
  const model = resolveStudioLayerSeparationExportModel(input)
  if (!model.baseSrc && model.layers.length === 0) return
  const base = model.baseSrc ? await loadExportImage(model.baseSrc) : undefined
  const width = Math.max(1, Math.round(base?.naturalWidth || model.width))
  const height = Math.max(1, Math.round(base?.naturalHeight || model.height))
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (!context) return
  context.fillStyle = "#ffffff"
  context.fillRect(0, 0, width, height)
  if (base) context.drawImage(base, 0, 0, width, height)
  for (const layer of model.layers) {
    const image = await loadExportImage(layer.src)
    context.drawImage(
      image,
      (layer.left / 100) * width,
      (layer.top / 100) * height,
      (layer.width / 100) * width,
      (layer.height / 100) * height,
    )
  }
  return new Promise<Blob | undefined>((resolve) => {
    canvas.toBlob((blob) => resolve(blob ?? undefined), "image/png")
  })
}

export function studioLayerSeparationDownloadLabel(label: string) {
  if (/\.[a-z0-9]{1,10}$/i.test(label)) return label.replace(/\.[a-z0-9]{1,10}$/i, ".png")
  return `${label}.png`
}
