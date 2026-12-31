import JSZip from "jszip"
import {
  buildStudioLayerSeparationComposite,
  type StudioLayerSeparationCompositeModel,
} from "./studio-layer-separation-composite"
import { getStudioLayerPosition } from "./studio-layer-position"
import { isStudioLayerHidden } from "./studio-layer-visibility"
import { originalMediaSrc, resolveStudioMediaUrl } from "./studio-media"
import { prepareStudioMediaDownload } from "./studio-shared"
import type { StudioGenerationResult } from "./types"

// 合成图上叠加的文字：left、top 是相对底图宽高的百分比，fontSize 是相对底图高度的百分比
export type StudioLayerSeparationExportText = {
  text: string
  color: string
  left: number
  top: number
  fontSize: number
  fontWeight?: number
  italic?: boolean
  underline?: boolean
  align?: "left" | "center" | "right"
  lineHeight?: number
  opacity?: number
}

type LayerPosition = { left: number; top: number; width?: number; height?: number }

// 导出画布当前的图层分离结果：使用拖动、缩放后的位置和大小，并跳过详情里隐藏的图层。
export function resolveStudioLayerSeparationExportModel(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
  // 图层编辑弹框使用草稿位置，主画布与历史详情使用全局位置
  getLayerPosition?: (zIndex: number) => LayerPosition | undefined
}): StudioLayerSeparationCompositeModel {
  const model = buildStudioLayerSeparationComposite(input)
  return {
    ...model,
    layers: model.layers.flatMap((layer) => {
      if (isStudioLayerHidden(input.result.id, layer.zIndex)) return []
      const position = input.getLayerPosition
        ? input.getLayerPosition(layer.zIndex)
        : getStudioLayerPosition(input.result.id, layer.zIndex)
      if (!position) return [layer]
      return [{
        ...layer,
        left: position.left,
        top: position.top,
        width: position.width ?? layer.width,
        height: position.height ?? layer.height,
      }]
    }),
  }
}

function loadExportImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    // 只有远程图片需要 CORS 许可；data:/blob: 同源资源不需要，避免部分浏览器对非 http(s) 源做额外校验
    if (!/^(data|blob):/i.test(src)) image.crossOrigin = "anonymous"
    // 图片加载可能因为网络或 CORS 长时间挂起，导出不能无限等待
    const timer = setTimeout(() => {
      image.onload = null
      image.onerror = null
      image.src = ""
      reject(new Error(`Timed out loading layer image: ${src}`))
    }, 30_000)
    image.onload = () => {
      clearTimeout(timer)
      resolve(image)
    }
    image.onerror = () => {
      clearTimeout(timer)
      reject(new Error(`Unable to load layer image (check network or CORS): ${src}`))
    }
    image.src = src
  })
}

export async function renderStudioLayerSeparationComposite(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
  getLayerPosition?: (zIndex: number) => LayerPosition | undefined
  texts?: readonly StudioLayerSeparationExportText[]
}): Promise<Blob | undefined> {
  const model = resolveStudioLayerSeparationExportModel(input)
  if (!model.baseSrc && model.layers.length === 0) return
  // 底图和各图层并发加载（限制并发数），缩短多图层合成图的导出等待时间
  const [base, layerImages] = await Promise.all([
    model.baseSrc ? loadExportImage(model.baseSrc) : undefined,
    mapWithConcurrency(model.layers, 3, (layer) => loadExportImage(layer.src)),
  ])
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
  for (const [index, layer] of model.layers.entries()) {
    context.drawImage(
      layerImages[index]!,
      (layer.left / 100) * width,
      (layer.top / 100) * height,
      (layer.width / 100) * width,
      (layer.height / 100) * height,
    )
  }
  for (const text of input.texts ?? []) {
    if (!text.text.trim()) continue
    const fontSize = Math.max(1, (text.fontSize / 100) * height)
    const lineHeight = fontSize * (text.lineHeight ?? 1.25)
    const fontWeight = text.fontWeight ?? 400
    const align = text.align ?? "left"
    context.save()
    context.globalAlpha = Math.min(1, Math.max(0, text.opacity ?? 1))
    context.fillStyle = text.color
    context.strokeStyle = text.color
    context.font = `${text.italic ? "italic " : ""}${fontWeight} ${fontSize}px sans-serif`
    context.textBaseline = "middle"
    const lines = text.text.split("\n")
    const widths = lines.map((line) => context.measureText(line).width)
    const boxWidth = Math.max(0, ...widths)
    lines.forEach((line, index) => {
      const lineWidth = widths[index] ?? 0
      const offset =
        align === "center" ? (boxWidth - lineWidth) / 2 : align === "right" ? boxWidth - lineWidth : 0
      const x = (text.left / 100) * width + offset
      const y = (text.top / 100) * height + lineHeight * (index + 0.5)
      context.fillText(line, x, y)
      if (!text.underline) return
      context.lineWidth = Math.max(1, fontSize * 0.06)
      context.beginPath()
      context.moveTo(x, y + fontSize * 0.42)
      context.lineTo(x + lineWidth, y + fontSize * 0.42)
      context.stroke()
    })
    context.restore()
  }
  return new Promise<Blob | undefined>((resolve) => {
    canvas.toBlob((blob) => resolve(blob ?? undefined), "image/png")
  })
}

export function studioLayerSeparationDownloadLabel(label: string) {
  if (/\.[a-z0-9]{1,10}$/i.test(label)) return label.replace(/\.[a-z0-9]{1,10}$/i, ".png")
  return `${label}.png`
}

function resolveExportSource(value: string | undefined, sdkUrl: string, directory: string) {
  if (!value) return undefined
  return resolveStudioMediaUrl({ value, sdkUrl, directory }) ?? value
}

export type StudioLayerSeparationLayerFile = {
  zIndex: number
  name: string
  source: string
}

// 「全部图层」压缩包里的每个图层文件：底图在前，其余图层按 zIndex 排序
export function resolveStudioLayerSeparationLayerFiles(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
}): StudioLayerSeparationLayerFile[] {
  const sdkUrl = input.sdkUrl ?? ""
  const directory = input.directory ?? ""
  const layers = (input.result.layers ?? [])
    .filter((layer) => Boolean(layer.image))
    .slice()
    .sort((left, right) => left.zIndex - right.zIndex)
  const files: StudioLayerSeparationLayerFile[] = []
  const baseLayer = layers.find((layer) => layer.zIndex === 0)
  const baseSource =
    resolveExportSource(baseLayer?.image, sdkUrl, directory) ??
    resolveExportSource(input.result.images?.[0] ? originalMediaSrc(input.result.images[0]) : undefined, sdkUrl, directory)
  if (baseSource) {
    files.push({
      zIndex: 0,
      name: baseLayer?.name?.trim() || "底图",
      source: baseSource,
    })
  }
  for (const layer of layers) {
    if (layer.zIndex <= 0) continue
    const source = resolveExportSource(layer.image, sdkUrl, directory)
    if (!source) continue
    files.push({
      zIndex: layer.zIndex,
      name: layer.name?.trim() || `图层${layer.zIndex}`,
      source,
    })
  }
  return files
}

function sanitizeZipEntryName(value: string, fallback: string) {
  const cleaned = value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\.+$/, "")
    .trim()
  return cleaned || fallback
}

function layerEntryExtension(blob: Blob, preparedLabel: string) {
  const fromLabel = preparedLabel.match(/\.[a-z0-9]{1,10}$/i)?.[0]
  if (fromLabel) return fromLabel
  const mime = blob.type.split(";", 1)[0]?.trim().toLowerCase()
  const extension = {
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/avif": ".avif",
    "image/gif": ".gif",
    "image/svg+xml": ".svg",
  }[mime ?? ""]
  return extension ?? ".png"
}

export function studioLayerSeparationArchiveFilename(result: StudioGenerationResult) {
  const baseLayer = (result.layers ?? []).find((layer) => layer.zIndex === 0)
  const raw =
    result.detailTitle?.trim() ||
    result.prompt?.trim() ||
    baseLayer?.name?.trim() ||
    "图层分离"
  const name = sanitizeZipEntryName(raw.split(/[\r\n]/)[0] ?? raw, "图层分离").slice(0, 60)
  return `${name || "图层分离"}.zip`
}

// 并发读取图层文件，但限制并发数，避免图层较多时同时发起大量请求
async function mapWithConcurrency<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length)
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        results[index] = await task(items[index]!)
      }
    }),
  )
  return results
}

// 「全部图层」打包成 zip：底图与各素材图层保持原文件格式；图片本身已压缩，使用 STORE 避免重复压缩拖慢导出
export async function createStudioLayerSeparationLayersZip(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
}): Promise<{ blob: Blob; filename: string; count: number; failed: string[] } | undefined> {
  const files = resolveStudioLayerSeparationLayerFiles(input)
  if (files.length === 0) return
  const prepared = await mapWithConcurrency(files, 3, (file) =>
    prepareStudioMediaDownload({ source: file.source, fallbackMime: "image/png" }),
  )
  const zip = new JSZip()
  const used = new Set<string>()
  const failed: string[] = []
  let count = 0
  for (const [index, file] of files.entries()) {
    const item = prepared[index]
    if (!item?.blob) {
      failed.push(file.name)
      continue
    }
    const extension = layerEntryExtension(item.blob, item.label)
    const base = sanitizeZipEntryName(file.name, `图层${file.zIndex}`)
    let entry = `${base}${extension}`
    let suffix = 1
    while (used.has(entry)) {
      entry = `${base}(${suffix})${extension}`
      suffix += 1
    }
    used.add(entry)
    zip.file(entry, await item.blob.arrayBuffer(), { compression: "STORE" })
    count += 1
  }
  if (count === 0) return
  const blob = await zip.generateAsync({ type: "blob", compression: "STORE" })
  return {
    blob,
    filename: studioLayerSeparationArchiveFilename(input.result),
    count,
    failed,
  }
}
