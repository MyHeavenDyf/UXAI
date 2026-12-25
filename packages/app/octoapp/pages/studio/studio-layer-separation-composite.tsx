import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type { StudioGenerationLayer, StudioGenerationResult } from "./types"
import { originalMediaSrc, resolveStudioMediaUrl } from "./studio-media"
import { isStudioLayerHidden } from "./studio-layer-visibility"

type CompositeSize = { width: number; height: number }

export type StudioLayerSeparationCompositeLayer = {
  src: string
  zIndex: number
  left: number
  top: number
  width: number
  height: number
  name?: string
  description?: string
}

export type StudioLayerSeparationCompositeModel = {
  baseSrc?: string
  width: number
  height: number
  layers: StudioLayerSeparationCompositeLayer[]
}

function mediaSrc(value: string | undefined, sdkUrl: string, directory: string) {
  if (!value) return undefined
  return resolveStudioMediaUrl({ value, sdkUrl, directory }) ?? value
}

function box(value: unknown): [number, number, number, number] | undefined {
  if (!Array.isArray(value) || value.length < 4) return
  const coordinates = value.slice(0, 4).map(Number)
  if (!coordinates.every((item) => Number.isFinite(item))) return
  return [coordinates[0], coordinates[1], coordinates[2], coordinates[3]]
}

function boxSize(value?: [number, number, number, number]) {
  if (!value) return
  const width = value[2] - value[0]
  const height = value[3] - value[1]
  if (!(width > 0) || !(height > 0)) return
  return { width, height }
}

function parseSize(value?: string): CompositeSize | undefined {
  if (!value) return
  const match = value.trim().match(/^(\d+)\s*[x×]\s*(\d+)$/i)
  if (!match) return
  const width = Number(match[1])
  const height = Number(match[2])
  if (!(width > 0) || !(height > 0)) return
  return { width, height }
}

function normalizedSize(value?: { width: number; height: number }) {
  if (!value || !(value.width > 0) || !(value.height > 0)) return
  return value
}

// 图层坐标里的 absolute 是底图像素坐标，normalized 是 0~1000 的相对坐标；
// 两者同时存在时可以反推出底图尺寸，用于没有返回底图宽高时确定画布比例。
function sizeFromLayerBoxes(layers: StudioGenerationLayer[]): CompositeSize | undefined {
  const sizes = layers.flatMap((layer) => {
    const absolute = boxSize(box(layer.boundingBox?.absolute))
    const normalized = box(layer.boundingBox?.normalized)
    if (!absolute || !normalized) return []
    const normalizedBox = box(normalized)
    if (!normalizedBox) return []
    const normalizedWidth = (normalizedBox[2] - normalizedBox[0]) / 1000
    const normalizedHeight = (normalizedBox[3] - normalizedBox[1]) / 1000
    if (!(normalizedWidth > 0) || !(normalizedHeight > 0)) return []
    return [{ width: absolute.width / normalizedWidth, height: absolute.height / normalizedHeight }]
  })
  if (sizes.length === 0) return
  const width = Math.round(sizes.reduce((total, item) => total + item.width, 0) / sizes.length)
  const height = Math.round(sizes.reduce((total, item) => total + item.height, 0) / sizes.length)
  if (!(width > 0) || !(height > 0)) return
  return { width, height }
}

function percent(value: number) {
  return Number(value.toFixed(4))
}

export function buildStudioLayerSeparationComposite(input: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
}): StudioLayerSeparationCompositeModel {
  const sdkUrl = input.sdkUrl ?? ""
  const directory = input.directory ?? ""
  const result = input.result
  const allLayers = (result.layers ?? []).filter((layer) => Boolean(layer.image))
  // 底图优先取 z_index 0 的图层，其次取结果里的第一张图（后端已把底图放进 images）
  const baseLayer = allLayers
    .filter((layer) => layer.zIndex === 0)
    .slice()
    .sort((left, right) => left.zIndex - right.zIndex)[0]
  const baseImage = result.images?.[0]
  const baseRaw = baseLayer?.image ?? (baseImage ? originalMediaSrc(baseImage) : undefined)
  const baseSrc = mediaSrc(baseRaw, sdkUrl, directory)

  const parsedLayers = allLayers
    .filter((layer) => layer.zIndex > 0)
    .slice()
    .sort((left, right) => left.zIndex - right.zIndex)
  const size =
    sizeFromLayerBoxes(allLayers) ??
    normalizedSize(parseSize(baseLayer?.size)) ??
    normalizedSize({ width: baseImage?.width ?? 0, height: baseImage?.height ?? 0 }) ??
    normalizedSize({ width: result.width ?? 0, height: result.height ?? 0 }) ??
    { width: 1, height: 1 }

  const layers = parsedLayers.flatMap((layer): StudioLayerSeparationCompositeLayer[] => {
    const normalized = box(layer.boundingBox?.normalized)
    const normalizedDimensions = boxSize(normalized)
    const absolute = box(layer.boundingBox?.absolute)
    const absoluteDimensions = boxSize(absolute)
    let left: number
    let top: number
    let width: number
    let height: number
    if (normalized && normalizedDimensions) {
      left = (normalized[0] / 1000) * 100
      top = (normalized[1] / 1000) * 100
      width = (normalizedDimensions.width / 1000) * 100
      height = (normalizedDimensions.height / 1000) * 100
    } else if (absolute && absoluteDimensions) {
      left = (absolute[0] / size.width) * 100
      top = (absolute[1] / size.height) * 100
      width = (absoluteDimensions.width / size.width) * 100
      height = (absoluteDimensions.height / size.height) * 100
    } else {
      // 没有坐标的图层无法按原图位置还原，素材列表和详情里仍会单独展示
      return []
    }
    const src = mediaSrc(layer.image, sdkUrl, directory)
    if (!src || !(width > 0) || !(height > 0)) return []
    return [{
      src,
      zIndex: layer.zIndex,
      left: percent(left),
      top: percent(top),
      width: percent(width),
      height: percent(height),
      name: layer.name,
      description: layer.description,
    }]
  })

  return { baseSrc, ...size, layers }
}

function ratio(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 1
  return value
}

export function StudioLayerSeparationComposite(props: {
  result: StudioGenerationResult
  sdkUrl?: string
  directory?: string
  class?: string
  onClick?: (event: MouseEvent) => void
}): JSX.Element {
  const [naturalSize, setNaturalSize] = createSignal<{ src: string; width: number; height: number }>()
  const model = createMemo(() =>
    buildStudioLayerSeparationComposite({
      result: props.result,
      sdkUrl: props.sdkUrl,
      directory: props.directory,
    }),
  )
  const displaySize = createMemo(() => {
    const current = model()
    const natural = naturalSize()
    if (natural && current.baseSrc && natural.src === current.baseSrc) return natural
    return { width: current.width, height: current.height }
  })
  const widthRatio = () => ratio(displaySize().width / displaySize().height)
  const heightRatio = () => ratio(displaySize().height / displaySize().width)

  return (
    <div class={`studio-layer-separation-composite-fit${props.class ? ` ${props.class}` : ""}`}>
      <div
        class="studio-layer-separation-composite"
        style={{
          "--studio-layer-composite-width-ratio": String(widthRatio()),
          "--studio-layer-composite-height-ratio": String(heightRatio()),
        }}
        onClick={props.onClick}
      >
        <Show when={model().baseSrc}>
          {(src) => (
            <img
              class="studio-layer-separation-composite-base"
              src={src()}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onLoad={(event) => {
                const image = event.currentTarget
                if (!(image.naturalWidth > 0) || !(image.naturalHeight > 0)) return
                setNaturalSize({ src: src(), width: image.naturalWidth, height: image.naturalHeight })
              }}
            />
          )}
        </Show>
        <For each={model().layers}>
          {(layer) => (
            <Show when={!isStudioLayerHidden(props.result.id, layer.zIndex)}>
              <img
                class="studio-layer-separation-composite-layer"
                src={layer.src}
                alt={layer.name ?? ""}
                title={layer.description ?? layer.name ?? ""}
                loading="lazy"
                decoding="async"
                draggable={false}
                style={{
                  left: `${layer.left}%`,
                  top: `${layer.top}%`,
                  width: `${layer.width}%`,
                  height: `${layer.height}%`,
                }}
              />
            </Show>
          )}
        </For>
      </div>
    </div>
  )
}
