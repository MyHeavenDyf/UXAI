import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { tracker } from "@/utils/tracker"
import { capabilityIconClass, capabilityLabel } from "./data"
import {
  studioResultCardStatus,
  studioGenerationProgress,
  studioGenerationQueueLabel,
  studioGenerationFailureMessage,
} from "./studio-shared"
import type { StudioCapability, StudioGenerationResult, StudioGenerationStatus } from "./types"
import type { StudioTurnData } from "./turns"
import { originalMediaSrc, resolveStudioMediaUrl } from "./studio-media"
import { StudioMediaThumbnail } from "./studio-media-thumbnail"
import { StudioLayerSeparationComposite } from "./studio-layer-separation-composite"

const PORTRAIT_RATIOS: readonly string[] = ["2:3", "3:4", "9:16"]
const LANDSCAPE_RATIOS: readonly string[] = ["16:9", "3:2", "4:3", "21:9"]
const LAYER_SEPARATION_MAX_HEIGHT = 218
const LAYER_SEPARATION_LAYER_HEIGHT = 75
const LAYER_SEPARATION_LAYER_GAP = 6

export function studioLayerSeparationVisibleCount(total: number, height?: number) {
  if (total <= 0) return 0
  const available = height !== undefined && Number.isFinite(height) && height > 0
    ? height
    : LAYER_SEPARATION_MAX_HEIGHT
  // 第三项只需露出顶部一截，底部由 20px 渐隐蒙版和剩余数量提示截断
  const count = Math.ceil(available / (LAYER_SEPARATION_LAYER_HEIGHT + LAYER_SEPARATION_LAYER_GAP))
  return Math.max(1, Math.min(total, count))
}

type StudioResultCardProps = {
  turn: StudioTurnData
  fallbackCapability?: StudioCapability
  sdkUrl?: string
  directory?: string
  busy: boolean
  actionBusy: boolean
  cancelling: boolean
  rebooting: boolean
  refreshing: boolean
  onCancelGeneration: (generationID: string) => void
  onEditGeneration: (result: StudioGenerationResult) => void
  onRebootGeneration: (result: StudioGenerationResult) => void
  onRefreshGeneration: (generationID: string) => void
  onSelectImage: (input: { resultID: string; imageID: string }) => void
  onOpenLayerSeparationDetails?: (result: StudioGenerationResult) => void
}

export function StudioResultCard(props: StudioResultCardProps) {
  const [materialsNode, setMaterialsNode] = createSignal<HTMLDivElement | null>(null)
  const [materialsHeight, setMaterialsHeight] = createSignal(0)
  const capability = () => props.turn.result?.capability ?? props.fallbackCapability ?? "image.generate"
  const capabilityIconClassValue = () => capabilityIconClass(capability())
  const status = (): StudioGenerationStatus => studioResultCardStatus({
    result: props.turn.result,
    toolError: props.turn.toolError,
    busy: props.busy,
    toolRunning: Boolean(props.turn.toolRunning),
  })
  const generating = () => status() === "creating" || status() === "queued" || status() === "running"
  const layerSeparation = () => capability() === "image.layer-separation"
  const cancellable = () => generating() && props.turn.result?.id.startsWith("studio_gen")
  const editable = () =>
    Boolean(props.turn.result) &&
    !generating() &&
    (capability() === "image.generate" || capability() === "video.generate")
  const rebootable = () =>
    status() === "failed" &&
    props.turn.result?.provider === "internel" &&
    Boolean(props.turn.result?.taskId) &&
    Boolean(props.turn.result?.id.startsWith("studio_gen"))
  const refreshable = () =>
    status() === "abnormal" &&
    props.turn.result?.provider === "internel" &&
    Boolean(props.turn.result?.taskId) &&
    Boolean(props.turn.result?.id.startsWith("studio_gen"))
  const progress = () => {
    if (status() === "succeeded") return 100
    return studioGenerationProgress(props.turn.result?.progress)
  }
  const mediaLabel = () => capabilityLabel(capability())
  const createdAt = () => {
    if (!props.turn.createdAt) return ""
    return new Date(props.turn.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
  }
  const mediaSrc = (value?: string) => {
    if (!value) return undefined
    return resolveStudioMediaUrl({
      value,
      sdkUrl: props.sdkUrl ?? "",
      directory: props.directory ?? "",
    }) ?? value
  }
  const layerSeparationLayers = createMemo(() => {
    if (!layerSeparation() || status() !== "succeeded") return []
    return (props.turn.result?.layers ?? [])
      .filter((layer) => Boolean(layer.image) && layer.zIndex > 0)
      .slice()
      .sort((left, right) => left.zIndex - right.zIndex)
  })
  const layerSeparationMainImage = () => props.turn.result?.images?.[0]
  const layerSeparationBaseLayerSrc = () => {
    const layer = (props.turn.result?.layers ?? [])
      .filter((item) => item.zIndex === 0 && Boolean(item.image))
      .sort((left, right) => left.zIndex - right.zIndex)[0]
    return layer ? mediaSrc(layer.image) : undefined
  }
  const layerSeparationMainSrc = () => {
    if (!layerSeparation()) return undefined
    if (status() === "succeeded") {
      const image = layerSeparationMainImage()
      if (image) return mediaSrc(originalMediaSrc(image))
      // 拆分成功后只展示输出底图/结果图，不能回退到上传原图
      return layerSeparationBaseLayerSrc()
    }
    const input = props.turn.inputImages?.[0]?.url
    if (input) return mediaSrc(input)
    const image = layerSeparationMainImage()
    return image ? mediaSrc(originalMediaSrc(image)) : undefined
  }
  const showLayerSeparationResult = () =>
    layerSeparation() &&
    (generating() || status() === "succeeded") &&
    (Boolean(layerSeparationMainSrc()) || layerSeparationLayers().length > 0)
  const showLayerSeparationMaterials = () =>
    layerSeparation() && status() === "succeeded" && layerSeparationLayers().length > 0
  const showLayerSeparationEmptyLayers = () =>
    layerSeparation() &&
    status() === "succeeded" &&
    layerSeparationLayers().length === 0 &&
    Boolean(layerSeparationMainSrc())
  const visibleLayerSeparationCount = createMemo(() =>
    studioLayerSeparationVisibleCount(layerSeparationLayers().length, materialsHeight()),
  )
  const visibleLayerSeparationLayers = createMemo(() =>
    layerSeparationLayers().slice(0, visibleLayerSeparationCount()),
  )
  const remainingLayerSeparationCount = createMemo(() =>
    Math.max(0, layerSeparationLayers().length - visibleLayerSeparationCount()),
  )
  function openLayerSeparationDetails() {
    const result = props.turn.result
    if (!result || status() !== "succeeded") return
    const image = layerSeparationMainImage()
    if (image) {
      tracker.interaction({ module: "studio", name: "result-select-image", extend: JSON.stringify({ resultID: result.id, imageID: image.id }) })
    }
    if (props.onOpenLayerSeparationDetails) {
      props.onOpenLayerSeparationDetails(result)
      return
    }
    if (image) props.onSelectImage({ resultID: result.id, imageID: image.id })
  }
  createEffect(() => {
    if (!showLayerSeparationMaterials()) {
      setMaterialsHeight(0)
      return
    }
    const node = materialsNode()
    if (!node) return
    const update = () => {
      const height = node.clientHeight || node.getBoundingClientRect().height
      if (height > 0) setMaterialsHeight(height)
    }
    update()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(update)
    observer.observe(node)
    onCleanup(() => observer.disconnect())
  })
  const is1x1 = () => {
    const img = props.turn.result?.images?.[0]
    if (img?.width && img?.height) return img.width === img.height
    return props.turn.result?.aspectRatio === "1:1"
  }
  const isPortrait = () => {
    const img = props.turn.result?.images?.[0]
    if (img?.width && img?.height) return img.height > img.width
    return PORTRAIT_RATIOS.includes(props.turn.result?.aspectRatio ?? "1:1")
  }
  const isLandscape = () => {
    const img = props.turn.result?.images?.[0]
    if (img?.width && img?.height) return img.width > img.height
    return LANDSCAPE_RATIOS.includes(props.turn.result?.aspectRatio ?? "1:1")
  }
  const isSinglePortrait = () => isPortrait() && (props.turn.result?.images.length ?? 0) === 1
  const isSingleLandscape = () => isLandscape() && (props.turn.result?.images.length ?? 0) === 1
  const isMultiPortrait = () => isPortrait() && (props.turn.result?.images.length ?? 0) > 1
  const isMultiLandscape = () => isLandscape() && (props.turn.result?.images.length ?? 0) > 1
  const isSingle1x1 = () => is1x1() && (props.turn.result?.images.length ?? 0) === 1
  const isMulti1x1 = () => is1x1() && (props.turn.result?.images.length ?? 0) > 1
  const statusLabel = () => {
    if (status() === "creating") return "创建中"
    if (status() === "queued") return "排队中"
    if (status() === "running") return "生成中"
    if (status() === "succeeded") return "生成完成"
    if (status() === "create_failed") return "创建失败"
    if (status() === "abnormal") return "状态异常"
    return "生成失败"
  }

  return (
    <div
      class="studio-result-card"
      classList={{
        generating: generating(),
        queued: status() === "queued",
        complete: status() === "succeeded",
        failed: status() === "failed" || status() === "create_failed",
        abnormal: status() === "abnormal",
      }}
    >
      <div class="studio-result-progress-header">
        <div class="studio-result-progress-left">
          <div class="studio-result-progress-title">
            <span class={`studio-result-progress-icon ${capabilityIconClassValue()}`} />
            <span>{mediaLabel()}</span>
          </div>
          <span class="studio-result-progress-status" classList={{ invisible: !statusLabel() }}>{statusLabel()}</span>
          <Show when={status() === "queued"}>
            <span class="studio-result-queue-count">{studioGenerationQueueLabel(props.turn.result?.order)}</span>
          </Show>
          <Show when={status() === "running"}>
            <>
              <div
                class="studio-result-progress-track"
                role="progressbar"
                aria-label={`${mediaLabel()}${statusLabel()}`}
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={progress()}
              >
                <div class="studio-result-progress-fill" style={{ width: `${progress()}%` }} />
              </div>
              <span class="studio-result-progress-percent">{progress()}%</span>
            </>
          </Show>
        </div>
        <div class="studio-result-progress-actions">
          <Show when={generating() && cancellable()}>
            <button
              type="button"
              class="studio-result-action studio-result-cancel"
              disabled={props.cancelling}
              onClick={() => props.turn.result && props.onCancelGeneration(props.turn.result.id)}
            >
              {props.cancelling ? "取消中..." : "取消生成"}
            </button>
          </Show>
          <Show when={editable() && props.turn.result}>
            {(result) => (
              <button
                type="button"
                class="studio-result-action studio-result-edit"
                disabled={props.actionBusy || props.rebooting}
                onClick={() => props.onEditGeneration(result())}
              >
                重新编辑
              </button>
            )}
          </Show>
          <Show when={rebootable()}>
            <button
              type="button"
              class="studio-result-action studio-result-reboot"
              disabled={props.actionBusy || props.rebooting}
              onClick={() => {
                if (!props.turn.result) return
                tracker.interaction({ module: "studio", name: "reboot-generation", extend: JSON.stringify({ generationID: props.turn.result.id }) })
                props.onRebootGeneration(props.turn.result)
              }}
            >
              {props.rebooting ? "重新生成中..." : "重新生成"}
            </button>
          </Show>
          <Show when={refreshable()}>
            <button
              type="button"
              class="studio-result-action studio-result-refresh"
              disabled={props.actionBusy || props.refreshing}
              onClick={() => {
                if (!props.turn.result) return
                tracker.interaction({ module: "studio", name: "refresh-generation", extend: JSON.stringify({ generationID: props.turn.result.id }) })
                props.onRefreshGeneration(props.turn.result.id)
              }}
            >
              {props.refreshing ? "刷新中..." : "刷新状态"}
            </button>
          </Show>
        </div>
      </div>
      <Show when={createdAt()}>
        <div class="studio-result-meta">创建时间：{createdAt()}</div>
      </Show>
      <div class="studio-result-progress-preview">
        <Show when={status() === "failed" || status() === "create_failed" || status() === "abnormal"}>
          <div class="studio-result-error-box">
            <img class="studio-result-error-icon" src="/studio/studio-result-error.svg" />
            <div class="studio-result-error">
              {status() === "abnormal"
                ? (!props.turn.result?.taskId && props.turn.result?.error) || "生成耗时较长，状态异常，请刷新状态"
                : studioGenerationFailureMessage(props.turn.result, props.turn.toolError)}
            </div>
          </div>
        </Show>
        <Show when={showLayerSeparationResult()}>
          <div
            class="studio-layer-separation-result"
            classList={{
              "is-generating": generating(),
              "is-complete": status() === "succeeded",
              "has-materials": showLayerSeparationMaterials(),
            }}
          >
            <Show when={layerSeparationMainSrc()}>
              {(src) => (
                <button
                  type="button"
                  class="studio-result-thumb studio-layer-separation-thumb"
                  classList={{
                    "is-generating": generating(),
                    "is-complete": status() === "succeeded",
                  }}
                  disabled={status() !== "succeeded"}
                  onClick={openLayerSeparationDetails}
                >
                  <Show
                    when={generating()}
                    fallback={
                      <Show
                        when={status() === "succeeded" && props.turn.result}
                        fallback={<img class="studio-result-thumb-media" src={src()} alt="" loading="lazy" decoding="async" />}
                      >
                        {(result) => (
                          <StudioLayerSeparationComposite
                            result={result()}
                            sdkUrl={props.sdkUrl}
                            directory={props.directory}
                            ignoreLayerVisibility
                            ignoreLayerPositions
                            onClick={(event) => {
                              event.stopPropagation()
                              openLayerSeparationDetails()
                            }}
                          />
                        )}
                      </Show>
                    }
                  >
                    <div class="studio-layer-separation-preview">
                      <img class="studio-layer-separation-base-image" src={src()} alt="" loading="lazy" decoding="async" />
                      <div class="studio-layer-separation-blur-region" aria-hidden="true">
                        <img class="studio-layer-separation-blurred-image" src={src()} alt="" loading="lazy" decoding="async" />
                      </div>
                    </div>
                  </Show>
                </button>
              )}
            </Show>
            <Show when={showLayerSeparationMaterials()}>
              <div class="studio-layer-separation-materials" ref={setMaterialsNode}>
                <div class="studio-layer-separation-materials-list">
                  <For each={visibleLayerSeparationLayers()}>
                    {(layer) => (
                      <div class="studio-layer-separation-layer-canvas">
                        <img src={mediaSrc(layer.image)} alt={layer.name ?? ""} loading="lazy" decoding="async" />
                      </div>
                    )}
                  </For>
                </div>
                <Show when={remainingLayerSeparationCount() > 0}>
                  <button
                    type="button"
                    class="studio-layer-separation-fade"
                    aria-label="展开图层分离详情"
                    onClick={openLayerSeparationDetails}
                  />
                  <div class="studio-layer-separation-more">
                    <span class="studio-layer-separation-more-icon" aria-hidden="true" />
                    <span>+{remainingLayerSeparationCount()}</span>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
        <Show when={showLayerSeparationEmptyLayers()}>
          <div class="studio-layer-separation-empty">未识别到可拆分主体</div>
        </Show>
        <Show when={status() === "succeeded" && !layerSeparation() && props.turn.result?.images.length}>
          <div class="studio-result-grid" classList={{ "single-portrait": isSinglePortrait(), "single-landscape": isSingleLandscape(), "multi-portrait": isMultiPortrait(), "multi-landscape": isMultiLandscape(), "single-1x1": isSingle1x1(), "multi-1x1": isMulti1x1() }}>
            <For each={props.turn.result?.images ?? []}>
              {(image, mediaIndex) => (
                <button
                  type="button"
                  onClick={() => {
                    if (!props.turn.result) return
                    tracker.interaction({ module: "studio", name: "result-select-image", extend: JSON.stringify({ resultID: props.turn.result.id, imageID: image.id }) })
                    props.onSelectImage({ resultID: props.turn.result.id, imageID: image.id })
                  }}
                  class="studio-result-thumb"
                >
                  <StudioMediaThumbnail
                    image={image}
                    duration={props.turn.result?.duration}
                    durationBadge="result"
                    generationID={props.turn.result?.id}
                    mediaIndex={mediaIndex()}
                    class="studio-result-thumb-media"
                  />
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}
