import { createEffect, createMemo, For, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import emptyPng from "../insight/icons/empty.png"
import editBadgeStarPng from "./edit_badge_star.png"
import { isStudioCustomSizeValid, layerSeparationAspectRatioLabel, layerSeparationResolutionLabel, type StudioLayerSeparationAspectRatio, type StudioLayerSeparationResolution } from "./studio-shared"
import type { StudioAspectRatio } from "./types"
import type { StudioMentionPreview } from "./studio-mentions"

export function StudioReferencePreview(props: { value?: StudioMentionPreview | null }) {
  return <Show when={props.value}>{(value) => (
    <div class="studio-composer-ref-preview" style={{ left: `${value().left}px`, top: `${value().top}px` }}>
      <img src={value().src} alt={value().name} />
      <span class="studio-composer-ref-preview-name">{value().name}</span>
    </div>
  )}</Show>
}

export function StudioMentionMenu<T>(props: {
  assets: T[]
  name: (asset: T) => string
  source: (asset: T) => string | undefined
  onSelect: (asset: T, index: number) => void
  onClose: () => void
}) {
  return (
    <div
      class="studio-menu studio-at-menu"
      style={{ width: "200px", height: props.assets.length > 0 ? "120px" : "150px" }}
      onClick={props.onClose}
    >
      <div class="studio-material-title">可能@的内容</div>
      <ScrollView class="studio-at-menu-list">
        <Show
          when={props.assets.length > 0}
          fallback={
            <div class="studio-at-menu-empty">
              <img class="studio-at-menu-empty-img" src={emptyPng} alt="" />
              <span class="studio-at-menu-empty-text">你还没有添加图片</span>
            </div>
          }
        >
          <For each={props.assets}>
            {(asset, index) => (
              <div
                class="studio-at-menu-item"
                onMouseDown={(event) => {
                  event.preventDefault()
                  props.onSelect(asset, index())
                  props.onClose()
                }}
              >
                <img class="studio-at-menu-thumb" src={props.source(asset)} alt="" />
                <span class="studio-at-menu-name">{props.name(asset).replace(/\.[^.]+$/, "")}</span>
              </div>
            )}
          </For>
        </Show>
      </ScrollView>
    </div>
  )
}

export function StudioReferenceImages<T>(props: {
  assets: T[]
  name: (asset: T) => string
  source: (asset: T) => string | undefined
  placeholder?: (asset: T) => string | undefined
  assetId?: (asset: T) => string
  canAdd: boolean
  disabled?: boolean
  uploadUnavailable?: boolean
  editBadge?: boolean
  onDoodleEdit?: (asset: T) => void
  onPick: () => void
  onRemove: (asset: T) => void
}) {
  const [state, setState] = createStore({ expanded: false, hoverReady: false, stackHovered: false, badgeAsset: undefined as T | undefined, badgeLeft: 0, badgeBottom: 0, badgeArrow: 0 })
  // 徽标弹出框打开期间保持图片展开：否则鼠标从图片移向弹出框时会离开 stack，图片立刻收回，
  // 弹出框仍停在原来那张缩略图的上方，和收回后的图片位置对不上
  const expanded = () => state.expanded || state.badgeAsset !== undefined
  let frame: number | undefined
  let badgeHideTimeout: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (badgeHideTimeout !== undefined) clearTimeout(badgeHideTimeout)
  })
  // 徽标弹出框：悬停在徽标/图标上显示，移开后延迟收起；从徽标移入弹框本体不收起
  const cancelBadgePopoverHide = () => {
    if (badgeHideTimeout === undefined) return
    clearTimeout(badgeHideTimeout)
    badgeHideTimeout = undefined
  }
  const showBadgePopover = (asset: T, element: HTMLElement) => {
    cancelBadgePopoverHide()
    // 悬停徽标时确保图片处于展开排布，再按展开后的缩略图位置定位弹出框
    setState("expanded", true)
    // 箭头对准参考图缩略图（而非左上角徽标）的顶边中点。
    const anchor = element.closest<HTMLElement>(".studio-composer-ref-item")?.querySelector<HTMLElement>(".studio-composer-ref-btn") ?? element
    const rect = anchor.getBoundingClientRect()
    const center = rect.left + rect.width / 2
    // 弹框尽量以参考图缩略图为中心，仅在视口边缘时夹紧。
    const left = Math.max(8, Math.min(center - 227 / 2, window.innerWidth - 227))
    // 弹出框被视口夹紧时箭头跟着偏移，并限制在圆角内。
    const arrow = Math.max(10, Math.min(center - left, 217))
    setState({
      badgeAsset: asset,
      badgeLeft: left,
      badgeBottom: window.innerHeight - rect.top + 8,
      badgeArrow: arrow,
    })
  }
  const scheduleHideBadgePopover = () => {
    if (state.badgeAsset === undefined) return
    cancelBadgePopoverHide()
    badgeHideTimeout = setTimeout(() => {
      badgeHideTimeout = undefined
      setState({ badgeAsset: undefined, expanded: state.stackHovered })
    }, 150)
  }
  createEffect(() => {
    // 徽标消失（切换风格模型）或对应图片被删除时，同步收起弹出框。
    // 上游会以「同 id 新对象」的方式重建 assets 数组（草稿恢复/推荐态同步），引用相等不可靠，优先按 id 判断。
    const current = state.badgeAsset
    if (current === undefined) return
    const key = props.assetId?.(current)
    const stillPresent = key === undefined ? props.assets.includes(current) : props.assets.some((asset) => props.assetId?.(asset) === key)
    if (!props.editBadge || !stillPresent) setState({ badgeAsset: undefined, expanded: state.stackHovered })
  })
  createEffect((previousCount = 0) => {
    const count = props.assets.length
    if (!count) {
      if (frame !== undefined) cancelAnimationFrame(frame)
      setState({ expanded: false, hoverReady: false })
      return count
    }
    if (previousCount) return count
    setState({ expanded: false, hoverReady: false })
    // A newly uploaded stack stays collapsed until the pointer actually moves.
    frame = requestAnimationFrame(() => {
      frame = undefined
      setState("hoverReady", true)
    })
    return count
  }, 0)

  return (
    <div class="studio-composer-ref-slot" classList={{ filled: props.assets.length > 0 }}>
      <Show
        when={props.assets.length}
        fallback={
          <button
            type="button"
            onClick={props.onPick}
            disabled={props.disabled}
            class="studio-composer-ref-btn"
            classList={{ disabled: props.uploadUnavailable }}
            title="上传参考图"
            aria-label="上传参考图"
          />
        }
      >
        <div
          class="studio-composer-ref-stack"
          classList={{ expanded: expanded() }}
          onPointerEnter={() => {
            if (state.hoverReady) setState("stackHovered", true)
          }}
          onPointerMove={(event) => {
            if (state.hoverReady) setState("stackHovered", true)
            if (!state.hoverReady || (!event.movementX && !event.movementY) || state.expanded) return
            setState("expanded", true)
          }}
          onPointerLeave={() => setState({ expanded: false, stackHovered: false })}
        >
          <For each={props.assets}>
            {(asset, index) => (
              <div
                class="studio-composer-ref-item"
                style={{
                  "--ref-index": String(index()),
                  "--ref-rotate": `${[-7.8, 4.1, -3.6][index()] ?? 0}deg`,
                }}
              >
                <div class="studio-composer-ref-btn" title={props.name(asset)}>
                  <Show when={props.placeholder?.(asset)} fallback={<img src={props.source(asset)} alt={props.name(asset)} class="studio-composer-ref-image" />}>
                    {(label) => <span class="studio-composer-ref-placeholder" title={`${props.name(asset)}（${label()}）`}>{label()}</span>}
                  </Show>
                </div>
                <Show when={props.editBadge}>
                  <span
                    class="studio-composer-ref-edit-badge"
                    aria-hidden="true"
                    onMouseEnter={(event) => showBadgePopover(asset, event.currentTarget)}
                    onMouseLeave={scheduleHideBadgePopover}
                  >
                    <img src={editBadgeStarPng} class="studio-composer-ref-edit-badge-icon" alt="" />
                  </span>
                </Show>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    props.onRemove(asset)
                  }}
                  disabled={props.disabled}
                  class="studio-composer-ref-remove"
                  aria-label={`删除参考图 ${props.name(asset)}`}
                  title="删除参考图"
                >
                  <img src="/studio/studio-img-delete-icon.svg" class="studio-composer-ref-remove-icon" alt="" />
                </button>
              </div>
            )}
          </For>
          <Show when={expanded() && props.canAdd}>
            <button
              type="button"
              onClick={props.onPick}
              disabled={props.disabled}
              class="studio-composer-ref-btn studio-composer-ref-add"
              title="继续上传参考图"
              aria-label="继续上传参考图"
            />
          </Show>
        </div>
        <Show when={props.canAdd && !expanded()}>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              props.onPick()
            }}
            disabled={props.disabled}
            class="studio-composer-ref-upload-float"
            aria-label="继续上传参考图"
            title="继续上传参考图"
          >
            <img src="/studio/studio_mask.svg" alt="" />
          </button>
        </Show>
        <Show when={props.editBadge && state.badgeAsset}>
          {(asset) => (
            <div
              class="studio-composer-ref-edit-popover"
              role="dialog"
              aria-label="涂鸦编辑"
              style={{ left: `${state.badgeLeft}px`, bottom: `${state.badgeBottom}px` }}
              onMouseEnter={cancelBadgePopoverHide}
              onMouseLeave={scheduleHideBadgePopover}
            >
              <span class="studio-composer-ref-edit-popover-arrow" style={{ left: `${state.badgeArrow}px` }} aria-hidden="true" />
              <img class="studio-composer-ref-edit-popover-image" src={props.source(asset())} alt={props.name(asset())} />
              <button
                type="button"
                class="studio-composer-ref-edit-popover-button"
                onClick={() => {
                  const current = asset()
                  cancelBadgePopoverHide()
                  setState("badgeAsset", undefined)
                  props.onDoodleEdit?.(current)
                }}
              >
                涂鸦编辑
              </button>
            </div>
          )}
        </Show>
      </Show>
    </div>
  )
}

function studioAspectRatioIcon(aspectRatio: StudioAspectRatio): [number, number] {
  switch (aspectRatio) {
    case "1:1":
      return [10.5, 10.5]
    case "2:3":
      return [9.32, 12.82]
    case "3:2":
      return [12.82, 9.32]
    case "3:4":
      return [10.5, 11.68]
    case "4:3":
      return [11.68, 10.5]
    case "9:16":
      return [9.04, 14]
    case "16:9":
      return [14, 9.04]
    default:
      return [12, 12]
  }
}

export function StudioImageSettingsLabel(props: {
  aspectRatio: StudioAspectRatio
  count: 1 | 2 | 3 | 4
  styleModel: string
  customWidth: number
  customHeight: number
  isCustom: boolean
  open: boolean
}) {
  const [state, setState] = createStore({
    width: props.customWidth,
    height: props.customHeight,
    isCustom: props.isCustom,
    lastValid: "",
  })
  createEffect(
    on(
      () => props.styleModel,
      () => setState("lastValid", ""),
    ),
  )
  createEffect(() => {
    // Keep the committed size visible while the settings panel edits local inputs.
    if (props.open) return
    setState({ width: props.customWidth, height: props.customHeight, isCustom: props.isCustom })
  })
  const ratio = createMemo(() => {
    const width = props.open ? state.width : props.customWidth
    const height = props.open ? state.height : props.customHeight
    if (!(props.open ? state.isCustom : props.isCustom) || width <= 0 || height <= 0) return props.aspectRatio
    if (!isStudioCustomSizeValid(props.styleModel, width, height)) return state.lastValid || props.aspectRatio
    setState("lastValid", `${width}×${height}`)
    return `${width}×${height}`
  })
  const icon = () => studioAspectRatioIcon(props.aspectRatio)
  return (
    <>
      <Show when={ratio() === props.aspectRatio}>
        <span
          class="studio-composer-icon-tool-ratio-icon"
          style={{ "--icon-w": `${icon()[0]}px`, "--icon-h": `${icon()[1]}px` }}
        />
      </Show>
      <span class="studio-composer-icon-tool-text">{ratio()}</span>
      <span class="studio-composer-icon-tool-sep" />
      <span class="studio-composer-icon-tool-text">{props.count}</span>
    </>
  )
}

export function StudioLayerSeparationSettingsLabel(props: {
  aspectRatio: StudioLayerSeparationAspectRatio
  resolution: StudioLayerSeparationResolution
}) {
  const smartRatioTip = "根据上传图片尺寸，智能匹配最佳比例"
  const smartResolutionTip = "输出尺寸将根据上传图片和所选分辨率自动调整"
  const ratioLabel = () => layerSeparationAspectRatioLabel(props.aspectRatio)
  const resolutionLabel = () => layerSeparationResolutionLabel(props.resolution)
  const ratioIcon = () => (props.aspectRatio === "auto" ? undefined : studioAspectRatioIcon(props.aspectRatio))
  return (
    <>
      <Show
        when={props.aspectRatio === "auto"}
        fallback={
          <span
            class="studio-composer-icon-tool-ratio-icon"
            style={{ "--icon-w": `${ratioIcon()?.[0]}px`, "--icon-h": `${ratioIcon()?.[1]}px` }}
          />
        }
      >
        <span class="studio-composer-icon-tool-ratio-icon custom">
          <span class="studio-composer-icon-tool-ratio-icon-l" />
        </span>
      </Show>
      <Show
        when={props.aspectRatio === "auto"}
        fallback={<span class="studio-composer-icon-tool-text">{ratioLabel()}</span>}
      >
        <Tooltip placement="top" gutter={6} arrow openDelay={0} value={smartRatioTip} contentClass="studio-style-tooltip">
          <span class="studio-composer-icon-tool-text">{ratioLabel()}</span>
        </Tooltip>
      </Show>
      <span class="studio-composer-icon-tool-sep" />
      <Show
        when={props.resolution === "auto"}
        fallback={<span class="studio-composer-icon-tool-text">{resolutionLabel()}</span>}
      >
        <Tooltip placement="top" gutter={6} arrow openDelay={0} value={smartResolutionTip} contentClass="studio-style-tooltip">
          <span class="studio-composer-icon-tool-text">{resolutionLabel()}</span>
        </Tooltip>
      </Show>
    </>
  )
}
