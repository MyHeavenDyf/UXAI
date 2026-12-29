import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type { StudioGenerationLayer, StudioGenerationResult } from "./types"
import { originalMediaSrc, resolveStudioMediaUrl } from "./studio-media"
import { isStudioLayerHidden } from "./studio-layer-visibility"
import { getStudioLayerPosition, setStudioLayerPosition } from "./studio-layer-position"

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
  // 结果卡缩略图始终展示完整复位原图，不跟随详情里的图层显示/隐藏状态
  ignoreLayerVisibility?: boolean
  // 结果卡缩略图始终展示复位原图位置，不跟随画布中的图层拖动
  ignoreLayerPositions?: boolean
  layerDraggable?: boolean
  // 允许图层拖出合成图容器（超出部分由容器裁切）；主画布默认限制在画布内
  allowLayerOverflow?: boolean
  // 当前选中的图层（用于展示选中态）；选中非文本元素时由外层置灰文字编辑设置
  selectedLayerZIndex?: number | null
  // 自定义图层位置读写（图层编辑弹框使用草稿位置，关闭弹框时再提交到全局位置）
  getLayerPosition?: (zIndex: number) => { left: number; top: number } | undefined
  onLayerPositionChange?: (zIndex: number, position: { left: number; top: number }) => void
  // 图层开始/结束一次有效拖动（用于弹框记录撤销、重做历史）
  onLayerDragStart?: (zIndex: number) => void
  onLayerDragEnd?: (zIndex: number) => void
  onClick?: (event: MouseEvent) => void
  children?: JSX.Element
}): JSX.Element {
  let compositeRef: HTMLDivElement | undefined
  let suppressClick = false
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
  const layerPosition = (layer: StudioLayerSeparationCompositeLayer) => {
    if (props.ignoreLayerPositions) return { left: layer.left, top: layer.top }
    if (props.getLayerPosition) return props.getLayerPosition(layer.zIndex) ?? { left: layer.left, top: layer.top }
    return getStudioLayerPosition(props.result.id, layer.zIndex) ?? { left: layer.left, top: layer.top }
  }
  const clampPercent = (value: number, size: number) => Number(Math.min(Math.max(value, 0), Math.max(0, 100 - size)).toFixed(4))
  const startLayerDrag = (event: PointerEvent, layer: StudioLayerSeparationCompositeLayer) => {
    if (!props.layerDraggable || event.button !== 0) return
    const rect = compositeRef?.getBoundingClientRect()
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return
    const target = event.currentTarget as HTMLImageElement
    const pointerID = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    const startPosition = layerPosition(layer)
    // startPosition 可能是响应式 store 的代理对象，拖动中会被更新；必须快照起始坐标，避免每次移动叠加整段位移造成滑动
    const startLeft = startPosition.left
    const startTop = startPosition.top
    let moved = false
    suppressClick = false
    target.setPointerCapture?.(pointerID)
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerID) return
      const dx = moveEvent.clientX - startX
      const dy = moveEvent.clientY - startY
      if (!moved && Math.hypot(dx, dy) < 3) return
      if (!moved) {
        moved = true
        props.onLayerDragStart?.(layer.zIndex)
      }
      const left = startLeft + (dx / rect.width) * 100
      const top = startTop + (dy / rect.height) * 100
      const position = props.allowLayerOverflow
        ? { left: percent(left), top: percent(top) }
        : { left: clampPercent(left, layer.width), top: clampPercent(top, layer.height) }
      if (props.onLayerPositionChange) props.onLayerPositionChange(layer.zIndex, position)
      else setStudioLayerPosition(props.result.id, layer.zIndex, position)
    }
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerID) return
      if (moved) {
        suppressClick = true
        props.onLayerDragEnd?.(layer.zIndex)
      }
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", end)
      target.removeEventListener("pointercancel", end)
      target.removeEventListener("lostpointercapture", end)
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", end)
    target.addEventListener("pointercancel", end)
    target.addEventListener("lostpointercapture", end)
  }

  return (
    <div class={`studio-layer-separation-composite-fit${props.class ? ` ${props.class}` : ""}`}>
      <div
        ref={compositeRef}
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
            <Show when={props.ignoreLayerVisibility || !isStudioLayerHidden(props.result.id, layer.zIndex)}>
              <img
                class={`studio-layer-separation-composite-layer${props.layerDraggable ? " studio-layer-separation-composite-layer--draggable" : ""}${props.selectedLayerZIndex === layer.zIndex ? " is-selected" : ""}`}
                data-layer-z-index={layer.zIndex}
                src={layer.src}
                alt={layer.name ?? ""}
                title={layer.description ?? layer.name ?? ""}
                loading="lazy"
                decoding="async"
                draggable={false}
                style={{
                  left: `${layerPosition(layer).left}%`,
                  top: `${layerPosition(layer).top}%`,
                  width: `${layer.width}%`,
                  height: `${layer.height}%`,
                }}
                onPointerDown={(event) => startLayerDrag(event, layer)}
                onClick={(event) => {
                  if (!suppressClick) return
                  suppressClick = false
                  event.preventDefault()
                  event.stopPropagation()
                }}
              />
            </Show>
          )}
        </For>
        {props.children}
      </div>
    </div>
  )
}
