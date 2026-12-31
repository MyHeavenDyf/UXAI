import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type { StudioGenerationLayer, StudioGenerationResult } from "./types"
import { originalMediaSrc, resolveStudioMediaUrl } from "./studio-media"
import { isStudioLayerHidden } from "./studio-layer-visibility"
import { getStudioLayerPosition, setStudioLayerPosition, STUDIO_LAYER_MIN_SIZE_PERCENT, type StudioLayerPosition } from "./studio-layer-position"
import { HANDLE_CURSORS, type ResizeHandle } from "./studio-doodle-edit-model"

type CompositeSize = { width: number; height: number }

// 图层缩放手柄：四个角和四条边的中点（与涂鸦编辑里上传图片的手柄相同）
const LAYER_RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "ne", "se", "sw", "n", "e", "s", "w"]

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
  // 选中的图层四角显示缩放手柄，拖动手柄按原比例放大缩小（对角固定）
  layerResizable?: boolean
  // 自定义图层位置读写（图层编辑弹框使用草稿位置，关闭弹框时再提交到全局位置）
  getLayerPosition?: (zIndex: number) => StudioLayerPosition | undefined
  onLayerPositionChange?: (zIndex: number, position: StudioLayerPosition) => void
  // 图层开始/结束一次有效的拖动或缩放（用于弹框记录撤销、重做历史）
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
  const layerPosition = (layer: StudioLayerSeparationCompositeLayer): StudioLayerPosition => {
    if (props.ignoreLayerPositions) return { left: layer.left, top: layer.top }
    if (props.getLayerPosition) return props.getLayerPosition(layer.zIndex) ?? { left: layer.left, top: layer.top }
    return getStudioLayerPosition(props.result.id, layer.zIndex) ?? { left: layer.left, top: layer.top }
  }
  // 图层当前显示的大小：没有调整过时就是分离出时的大小
  const layerSize = (layer: StudioLayerSeparationCompositeLayer) => {
    const position = layerPosition(layer)
    return { width: position.width ?? layer.width, height: position.height ?? layer.height }
  }
  const updateLayerPosition = (layer: StudioLayerSeparationCompositeLayer, position: StudioLayerPosition) => {
    if (props.onLayerPositionChange) props.onLayerPositionChange(layer.zIndex, position)
    else setStudioLayerPosition(props.result.id, layer.zIndex, position)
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
    const size = layerSize(layer)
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
        : { left: clampPercent(left, size.width), top: clampPercent(top, size.height) }
      // 拖动只改变位置，大小（可能已被缩放过）保持不变
      updateLayerPosition(layer, { ...startPosition, ...position })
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
  // 拖动缩放手柄后的显示范围，规则与涂鸦编辑里上传图片的缩放相同：拖动四个角时对角固定不动并保持宽高比
  // （取横向、纵向中变化幅度大的那个），拖动四条边时只拉伸该方向、对边不动
  const resizeLayerBounds = (
    origin: { left: number; top: number; width: number; height: number },
    handle: ResizeHandle,
    x: number,
    y: number,
  ) => {
    const minSize = STUDIO_LAYER_MIN_SIZE_PERCENT
    const clamp = props.allowLayerOverflow
    const left = origin.left
    const top = origin.top
    const right = left + origin.width
    const bottom = top + origin.height
    if (handle === "nw" || handle === "ne" || handle === "sw" || handle === "se") {
      const anchorX = handle === "nw" || handle === "sw" ? right : left
      const anchorY = handle === "nw" || handle === "ne" ? bottom : top
      // 四角缩放按同一个比例缩放宽高，避免极端宽高比时分别取最小值导致变形
      const minRatio = Math.max(minSize / origin.width, minSize / origin.height)
      const dx = anchorX === right ? anchorX - x : x - anchorX
      const dy = anchorY === bottom ? anchorY - y : y - anchorY
      const desired = Math.max(dx / origin.width, dy / origin.height)
      const maxRatio = clamp
        ? Infinity
        : Math.min(
            ((anchorX === right ? right : 100 - left) / origin.width),
            ((anchorY === bottom ? bottom : 100 - top) / origin.height),
          )
      const ratio = Math.max(minRatio, Math.min(desired, Math.max(maxRatio, minRatio)))
      const width = origin.width * ratio
      const height = origin.height * ratio
      return {
        left: anchorX === right ? right - width : left,
        top: anchorY === bottom ? bottom - height : top,
        width,
        height,
      }
    }
    if (handle === "n") {
      const minTop = clamp ? -Infinity : 0
      const nextTop = Math.min(Math.max(y, minTop), bottom - minSize)
      return { left, top: nextTop, width: origin.width, height: bottom - nextTop }
    }
    if (handle === "s") {
      const maxBottom = clamp ? Infinity : 100
      const nextBottom = Math.max(Math.min(y, maxBottom), top + minSize)
      return { left, top, width: origin.width, height: nextBottom - top }
    }
    if (handle === "w") {
      const minLeft = clamp ? -Infinity : 0
      const nextLeft = Math.max(Math.min(x, right - minSize), minLeft)
      return { left: nextLeft, top, width: right - nextLeft, height: origin.height }
    }
    const maxRight = clamp ? Infinity : 100
    const nextRight = Math.max(Math.min(x, maxRight), left + minSize)
    return { left, top, width: nextRight - left, height: origin.height }
  }
  const startLayerResize = (event: PointerEvent, layer: StudioLayerSeparationCompositeLayer, handle: ResizeHandle) => {
    if (!props.layerResizable || event.button !== 0) return
    const rect = compositeRef?.getBoundingClientRect()
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return
    // 手柄在图层外层：不触发图层本身的拖动，也不让外层取消选中
    event.stopPropagation()
    event.preventDefault()
    const target = event.currentTarget as HTMLElement
    const pointerID = event.pointerId
    const start = { ...layerPosition(layer), ...layerSize(layer) }
    let moved = false
    suppressClick = false
    target.setPointerCapture?.(pointerID)
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerID) return
      const x = ((moveEvent.clientX - rect.left) / rect.width) * 100
      const y = ((moveEvent.clientY - rect.top) / rect.height) * 100
      const next = resizeLayerBounds(start, handle, x, y)
      if (!moved && next.width === start.width && next.height === start.height && next.left === start.left && next.top === start.top) return
      if (!moved) {
        moved = true
        props.onLayerDragStart?.(layer.zIndex)
      }
      updateLayerPosition(layer, {
        left: percent(next.left),
        top: percent(next.top),
        width: percent(next.width),
        height: percent(next.height),
      })
    }
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerID) return
      if (moved) props.onLayerDragEnd?.(layer.zIndex)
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
              <>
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
                    width: `${layerSize(layer).width}%`,
                    height: `${layerSize(layer).height}%`,
                  }}
                  onPointerDown={(event) => startLayerDrag(event, layer)}
                  onClick={(event) => {
                    if (!suppressClick) return
                    suppressClick = false
                    event.preventDefault()
                    event.stopPropagation()
                  }}
                />
                {/* 选中图层的虚线框：与涂鸦编辑里选中元素的一致（1px、#c3c3da、6px 实线 4px 间隔），贴着图层范围 */}
                <Show when={props.selectedLayerZIndex === layer.zIndex}>
                  <svg class="studio-layer-separation-composite-selection" aria-hidden="true">
                    <rect
                      x={`${layerPosition(layer).left}%`}
                      y={`${layerPosition(layer).top}%`}
                      width={`${layerSize(layer).width}%`}
                      height={`${layerSize(layer).height}%`}
                    />
                  </svg>
                </Show>
                {/* 选中图层的八个缩放手柄（四个角和四条边的中点），样式与涂鸦编辑里上传图片的手柄一致 */}
                <Show when={props.layerResizable && props.selectedLayerZIndex === layer.zIndex}>
                  <For each={LAYER_RESIZE_HANDLES}>
                    {(handle) => (
                      <div
                        class={`studio-layer-separation-composite-handle studio-layer-separation-composite-handle--${handle}`}
                        data-layer-handle={handle}
                        style={{
                          left: `${handle === "ne" || handle === "se" || handle === "e" ? layerPosition(layer).left + layerSize(layer).width : handle === "n" || handle === "s" ? layerPosition(layer).left + layerSize(layer).width / 2 : layerPosition(layer).left}%`,
                          top: `${handle === "se" || handle === "sw" || handle === "s" ? layerPosition(layer).top + layerSize(layer).height : handle === "e" || handle === "w" ? layerPosition(layer).top + layerSize(layer).height / 2 : layerPosition(layer).top}%`,
                          cursor: HANDLE_CURSORS[handle],
                        }}
                        onPointerDown={(event) => startLayerResize(event, layer, handle)}
                      />
                    )}
                  </For>
                </Show>
              </>
            </Show>
          )}
        </For>
        {props.children}
      </div>
    </div>
  )
}
