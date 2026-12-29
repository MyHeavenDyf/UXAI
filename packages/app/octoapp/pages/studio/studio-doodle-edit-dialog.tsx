import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { Popover as Kobalte } from "@kobalte/core/popover"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { tracker } from "@/utils/tracker"
import { FloatingNotice } from "@/components/floating-notice"
import { IconTool, ImageSettings } from "./studio-composer"
import { StudioImageSettingsLabel } from "./studio-composer-parts"
import { STUDIO_ASPECT_RATIOS } from "./data"
import { getStudioDoodleResolutionForSize, getStudioDoodleResolutionSize, isStudioCustomSizeValid } from "./studio-shared"
import locationNorthUpRightPng from "./location_north_up_right.png"
import aiAreaPng from "./AI_area.png"
import aiHelpWritePng from "./AI_help_write.png"
import aidAreaPng from "./aid_area.png"
import aicAreaPng from "./aic_area.png"
import eraserLinePng from "./eraser_line.png"
import titleCharacterPng from "./title_character.png"
import squarePng from "./square.png"
import uploadPng from "./upload.png"
import undoPng from "./undo.png"
import redoPng from "./redo.png"
import {
  clampBounds,
  commitHistory,
  createRect,
  createStroke,
  createText,
  createElementId,
  DOODLE_DEFAULTS,
  DOODLE_EDIT_STATE_VERSION,
  DOODLE_EDIT_STYLE_MODEL,
  DOODLE_ZOOM,
  initialDoodleImageElements,
  upgradeDoodleEditState,
  type DoodleEditState,
  type DoodleInitialImage,
  type DoodleSnapshot,
  type DoodleLayer,
  elementBounds,
  eraseAt,
  fitUploadedImage,
  HANDLE_CURSORS,
  handlePosition,
  hitElement,
  hitHandle,
  hitRegionCorner,
  hitText,
  IMAGE_CONTAINER,
  imageDisplayBounds,
  isFinishedDraft,
  isMarqueeRegion,
  layerAtPoint,
  isResizable,
  interactiveEditPrompt,
  moveElements,
  moveRegion,
  normalizeRect,
  redoHistory,
  referenceStageScale,
  regionAtPoint,
  REGION_LIMIT,
  createRegion,
  resizeBounds,
  resizeElement,
  resizeHandles,
  resizeRegion,
  sealErases,
  selectionBounds,
  undoHistory,
  type Bounds,
  type DoodleElement,
  type DoodleRegion,
  type DoodleSendRequest,
  type DoodleText,
  type DoodleTool,
  type RegionCorner,
  type ResizeHandle,
} from "./studio-doodle-edit-model"
import type { StudioAsset, StudioAspectRatio } from "./types"

// 画布的逻辑尺寸：绘制和坐标计算都按这个尺寸进行。窗口变窄或变矮时画布按比例缩小显示（见 fitCanvas），
// 逻辑尺寸不变
const CANVAS = { width: 768, height: 500 }

// 设备是否不支持鼠标悬浮（触屏）：触屏上无法悬浮在标签上，所以主体物标签右上角的删除图标始终显示
const NO_HOVER = typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches

// 画笔粗细的档位（px）：笔触和橡皮擦的粗细面板里，滑块在这几档之间切换，默认使用第二档。
// 每档相差 3px，最粗的一档是 36px
const BRUSH_SIZES: readonly number[] = [3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36]

// 画笔可选的颜色；默认使用第一种。白色色块需要描边才能看清
const BRUSH_COLORS: readonly string[] = ["#ff1919", "#ffaf19", "#73ff19", "#197fff", "#191919", "#7f7f7f", "#ffffff"]

// 框选的主体物在画布上和输入框里的标记颜色
const REGION_COLOR = "#0a59f7"
// 主体物在输入框里的标记（样式与会话输入框里 @ 参考图的标记一致）所用的类名，以及标记上删除图标的地址
const REGION_CHIP_CLASS = "studio-doodle-edit-region"
const REGION_DELETE_ICON = "/studio/studio-img-delete-icon.svg"
// 画布上每个框选范围的标签（蓝色区块，42×24）：放在框的上方，与框的左边对齐，标签底部与框的顶边相距 4px（gap），
// 只在鼠标悬浮在框选范围里时显示。标签里左边是框选工具的图标（14×14），右边是序号，两者间距 4px；图标和序号一起
// 在标签里居中（序号按一位数字、宽约 7px 计算）；四角是 4px 圆角（radius）。
// 删除图标（12×12，与输入框里标记上的删除图标相同）压在标签的右上角上（位置同输入框里的标记：removeX、removeY）。
// 最多 6 个主体物，序号只有一位数字，所以标签的宽度是固定的
const REGION_LABEL = {
  height: 24,
  width: 42,
  icon: 14,
  iconX: 8,
  iconY: 5,
  textX: 29.5,
  textY: 12.5,
  remove: 12,
  removeX: 34,
  removeY: -4,
  gap: 4,
  radius: 4,
}

// 发送时可选的生成分辨率；默认使用第一种
const DOODLE_RESOLUTIONS: readonly string[] = ["1K", "1.5K", "2K"]

// 宽高比最接近的预设比例（分辨率下拉与宽高双向同步时使用）
function closestDoodleAspectRatio(width: number, height: number, fallback: StudioAspectRatio = "1:1"): StudioAspectRatio {
  if (!(width > 0) || !(height > 0)) return fallback
  const ratio = width / height
  return STUDIO_ASPECT_RATIOS.reduce((best, item) => {
    const [w, h] = item.split(":").map(Number)
    const [bestW, bestH] = best.split(":").map(Number)
    return Math.abs(w! / h! - ratio) < Math.abs(bestW! / bestH! - ratio) ? item : best
  })
}

// 输入框只有一行时的排列：输入框在左，分辨率下拉和发送按钮在右。右侧的控件占它实际需要的宽度（与样式里
// grid 的第二列 auto 对应），输入框占剩下的宽度，文字只在输入框里换行，不会排到控件下面。
// 控件的宽度只在用户修改图片设置或分辨率时变化，输入文字的过程中保持不变
const PROMPT_CONTROLS_GAP = 8

// 把 SVG 图形用作鼠标指针：x、y 是指针热点在图形中的坐标，浏览器不支持自定义指针时使用 fallback
function svgCursor(svg: string, x: number, y: number, fallback: string) {
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`
}

// 笔触、橡皮擦在画布上的鼠标指针（与参考编辑器一致）：白色圆圈加一圈深色细描边，圆圈的直径等于笔迹在屏幕上的宽度，
// 热点在圆心。直径限制在 3~100px 之间：太小看不清；浏览器对指针图片的大小有限制，不能太大。
// 指针图片是正方形，圆圈居中，四周留出投影的位置
export function strokeCursor(size: number) {
  const diameter = Math.min(100, Math.max(3, Math.round(size)))
  const radius = diameter / 2
  const side = diameter + 28
  const center = side / 2
  const circle = (r: number, fill: string, stroke: string) => `<circle cx="${center}" cy="${center}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`
  return svgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}" fill="none"><g filter="url(#cursorShadow)">${circle(radius + 0.5, "white", "white")}${circle(radius, "white", "none")}${circle(Math.max(0, radius - 0.5), "none", "#0b0b0f")}</g><defs><filter id="cursorShadow" x="0" y="0" width="${side}" height="${side}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="2" stdDeviation="3" flood-opacity="0.1"/></filter></defs></svg>`,
    center,
    center,
    "crosshair",
  )
}

// 不随粗细变化的工具指针（与参考编辑器一致）：选择工具是白底、深色描边的箭头，文字工具是文本指针，矩形工具是十字指针
const TOOL_CURSORS: Partial<Record<"" | DoodleTool, string>> = {
  select: svgCursor(
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.2 2.2L13.1 8.3L8.9 8.9L6.6 13.2Z" fill="white" stroke="#3f3f51" stroke-width="1.33" stroke-linejoin="round"/></svg>',
    3,
    2,
    "default",
  ),
  text: "text",
  rect: "crosshair",
}

// 某个工具在画布上的鼠标指针：笔触和橡皮擦显示与笔迹在屏幕上的宽度等大的圆圈（传入的粗细是屏幕上的宽度），
// 其余工具使用各自的指针；尚未选择工具时是默认箭头
export function toolCursor(tool: "" | DoodleTool, brushSize: number, eraserSize: number) {
  if (tool === "brush") return strokeCursor(brushSize)
  if (tool === "eraser") return strokeCursor(eraserSize)
  return TOOL_CURSORS[tool] ?? "default"
}

// 图片在图片容器（最大 588×500）内保持原始宽高比显示，不拉伸、不放大：
// 图片超出容器时取较小的缩放比例，让长边适配容器，宽、高都不超出容器；
// 图片本身小于容器的最大宽高时按原始尺寸显示（不放大）
export function fitImageSize(imageWidth: number, imageHeight: number) {
  const scale = Math.min(1, IMAGE_CONTAINER.width / imageWidth, IMAGE_CONTAINER.height / imageHeight)
  return { width: imageWidth * scale, height: imageHeight * scale }
}

// 正在进行的一次指针操作。内容坐标指 100% 缩放时相对图片容器左上角的坐标
type Gesture =
  | { kind: "image"; pointerId: number; clientX: number; clientY: number; offsetX: number; offsetY: number }
  | { kind: "move"; pointerId: number; clientX: number; clientY: number; ids: string[]; snapshot: DoodleElement[] }
  | { kind: "marquee"; pointerId: number; x: number; y: number }
  | { kind: "region-move"; pointerId: number; clientX: number; clientY: number; id: string; origin: DoodleRegion }
  | { kind: "region-resize"; pointerId: number; id: string; corner: RegionCorner; origin: DoodleRegion }
  | { kind: "draw"; pointerId: number; x: number; y: number }
  | { kind: "erase"; pointerId: number; snapshot: DoodleElement[] }
  | { kind: "resize"; pointerId: number; id: string; handle: ResizeHandle; origin: Bounds; snapshot: DoodleElement[] }

type Point = { x: number; y: number }

// 沿着一串交替为 x、y 的坐标连线
function tracePath(context: CanvasRenderingContext2D, points: number[]) {
  context.beginPath()
  for (let index = 0; index < points.length; index += 2) {
    if (index === 0) context.moveTo(points[0], points[1])
    else context.lineTo(points[index], points[index + 1])
  }
  // 只有一个点时补一段极短的线，让圆头线帽画出一个圆点
  if (points.length === 2) context.lineTo(points[0] + 0.01, points[1])
}

// 用给定的颜色和粗细沿着一串坐标画一条圆头线
function strokePath(context: CanvasRenderingContext2D, color: string, size: number, points: number[]) {
  context.lineCap = "round"
  context.lineJoin = "round"
  context.strokeStyle = color
  context.lineWidth = size
  tracePath(context, points)
  context.stroke()
}

// 导航栏图标的悬浮提示：传入 tip 时，鼠标悬浮会在图标右侧显示带左侧三角的提示
function StudioDoodleEditNavTip(props: { tip?: string; children: JSX.Element }) {
  return props.tip ? (
    <Tooltip placement="right" gutter={-3} arrow openDelay={0} value={props.tip} contentClass="studio-doodle-edit-nav-tooltip">
      {props.children}
    </Tooltip>
  ) : (
    props.children
  )
}

// 导航栏图标项：图标放在 36×36 的外框内；传入 tip 时带悬浮提示；
// 传入 onClick 时可以点击（工具点击后保持选中，选中样式与悬浮样式一致；不可用时置灰）
function StudioDoodleEditNavItem(props: { icon: string; tip?: string; active?: boolean; disabled?: boolean; onClick?: () => void }) {
  const icon = <img src={props.icon} class="studio-doodle-edit-nav-icon" alt="" />
  if (!props.onClick) return <div class="studio-doodle-edit-nav-item">{icon}</div>
  return (
    <StudioDoodleEditNavTip tip={props.tip}>
      <button
        type="button"
        class="studio-doodle-edit-nav-item"
        classList={{ active: props.active }}
        aria-pressed={props.active}
        disabled={props.disabled}
        onClick={props.onClick}
      >
        {icon}
      </button>
    </StudioDoodleEditNavTip>
  )
}

// 输入框里发送按钮左侧的分辨率下拉：点击触发器展开/收起选项列表，点击选项后收起；
// 点击下拉外部（例如画布）时收起。选项列表向上展开并右对齐于触发器——输入框位于弹框底部，
// 向下展开会超出弹框、被弹框的 overflow: hidden 裁掉；展开时按 Esc 只收起下拉，不触发弹框的退出提示
function StudioDoodleEditResolutionSelect(props: { value: string; onChange: (value: string) => void }) {
  let rootRef!: HTMLDivElement
  const [open, setOpen] = createSignal(false)
  const closeOnOutsidePointer = (event: PointerEvent) => {
    if (!rootRef?.contains(event.target as Node)) setOpen(false)
  }
  onMount(() => document.addEventListener("pointerdown", closeOnOutsidePointer))
  onCleanup(() => document.removeEventListener("pointerdown", closeOnOutsidePointer))
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open()) return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
  }
  return (
    <div ref={rootRef} class="studio-doodle-edit-resolution" classList={{ open: open() }} onKeyDown={handleKeyDown}>
      <button
        type="button"
        class="studio-doodle-edit-resolution-trigger"
        aria-label="分辨率"
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => setOpen((value) => !value)}
      >
        <span class="studio-doodle-edit-resolution-value">{props.value}</span>
        <span class="studio-doodle-edit-resolution-arrow" aria-hidden="true" />
      </button>
      <Show when={open()}>
        <div class="studio-doodle-edit-resolution-menu" role="listbox" aria-label="分辨率">
          <For each={DOODLE_RESOLUTIONS}>
            {(option) => (
              <button
                type="button"
                role="option"
                aria-selected={option === props.value}
                class="studio-doodle-edit-resolution-option"
                classList={{ active: option === props.value }}
                onClick={() => {
                  tracker.interaction({ module: "studio", name: "doodle-edit-resolution", extend: JSON.stringify({ resolution: option }) })
                  props.onChange(option)
                  setOpen(false)
                }}
              >
                {option}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

// 输入框里分辨率下拉左侧的「图片设置」：按钮和弹框的内容都与会话区的图片设置相同——按钮上显示当前的比例和数量
// （StudioImageSettingsLabel），弹框里是选择比例、图片数量、尺寸（ImageSettings）。
// 点击按钮展开/收起，点击弹框外部（例如画布）时收起。弹框向上展开（输入框位于弹框底部，向下展开会超出弹框、
// 被弹框的 overflow: hidden 裁掉），宽度随窗口自适应：以输入框这一行为基准，窗口够宽时是 532px（与会话区相同），
// 变窄时不超过这一行可用的宽度。展开时按 Esc 只收起弹框，不触发弹框的退出提示
function StudioDoodleEditImageSettings(props: {
  aspectRatio: StudioAspectRatio
  count: 1 | 2 | 3 | 4
  resolution: string
  width: number
  height: number
  isCustom: boolean
  onChange: (value: {
    aspectRatio: StudioAspectRatio
    count: 1 | 2 | 3 | 4
    resolution: string
    width: number
    height: number
    isCustom: boolean
  }) => void
}) {
  const current = () => ({
    aspectRatio: props.aspectRatio,
    count: props.count,
    resolution: props.resolution,
    width: props.width,
    height: props.height,
    isCustom: props.isCustom,
  })
  let rootRef!: HTMLDivElement
  let popoverRef!: HTMLDivElement
  const [open, setOpen] = createSignal(false)
  const closeOnOutsidePointer = (event: PointerEvent) => {
    // 按钮和弹框以外的位置都算外部
    const target = event.target as Node
    if (!rootRef?.contains(target) && !popoverRef?.contains(target)) setOpen(false)
  }
  onMount(() => document.addEventListener("pointerdown", closeOnOutsidePointer))
  onCleanup(() => document.removeEventListener("pointerdown", closeOnOutsidePointer))
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open()) return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
  }
  return (
    <>
    <div ref={rootRef} class="studio-doodle-edit-image-settings" classList={{ open: open() }} onKeyDown={handleKeyDown}>
      <IconTool
        label="图片设置"
        class="studio-composer-icon-settings"
        onClick={() => setOpen((value) => !value)}
      >
        <StudioImageSettingsLabel
          aspectRatio={props.aspectRatio}
          count={props.count}
          styleModel={DOODLE_EDIT_STYLE_MODEL}
          customWidth={props.width}
          customHeight={props.height}
          isCustom={props.isCustom}
          open={open()}
        />
      </IconTool>
    </div>
    <Show when={open()}>
      {/* 弹框直接放在输入框这一行里（不是按钮的子元素），这样才能以整行为基准定位、按整行的宽度自适应 */}
      <div ref={popoverRef} class="studio-doodle-edit-image-settings-popover" onKeyDown={handleKeyDown}>
          <ImageSettings
            aspectRatio={props.aspectRatio}
            count={props.count}
            styleModel={DOODLE_EDIT_STYLE_MODEL}
            customWidth={props.width}
            customHeight={props.height}
            isCustom={props.isCustom}
            // 预设比例的宽高按当前分辨率档位取值（Seedream 5.0 Pro 交互编辑的分辨率映射表）
            presetDimensions={(ratio) => getStudioDoodleResolutionSize(props.resolution, ratio)}
            // 在图片设置里修改宽高时，匹配到分辨率映射表里的尺寸就反向同步分辨率和比例
            matchPresetSize={(width, height) => {
              const matched = getStudioDoodleResolutionForSize(width, height)
              if (!matched || !STUDIO_ASPECT_RATIOS.includes(matched.aspectRatio as StudioAspectRatio)) return undefined
              return { aspectRatio: matched.aspectRatio as StudioAspectRatio, resolution: matched.resolution }
            }}
            onResolution={(value) => props.onChange({ ...current(), resolution: value })}
            onAspectRatio={(value) => props.onChange({ ...current(), aspectRatio: value })}
            onCount={(value) => props.onChange({ ...current(), count: value })}
            onCustomWidth={(value) => props.onChange({ ...current(), width: value })}
            onCustomHeight={(value) => props.onChange({ ...current(), height: value })}
            onLiveCustomSize={(width, height) => props.onChange({ ...current(), width, height })}
            onIsCustom={(value) => props.onChange({ ...current(), isCustom: value })}
          />
      </div>
    </Show>
    </>
  )
}

// 笔触、橡皮擦、文字、矩形工具的调节面板：每次点击工具图标都会选中该工具，并在画布底部左右居中显示面板，
// 底边与缩放控件对齐；点击别处、按 Esc 或切换到其他工具时收起。面板右侧是颜色选择，各面板共用同一个选中的颜色。
// 传入 size 时，面板左侧是粗细滑块和当前粗细（笔触、橡皮擦），鼠标悬浮在滑块上或滑块获得键盘焦点时在滑块上方显示提示；
// 不传 size 时，面板只有颜色选择（文字工具）
function StudioDoodleEditToolPopover(props: {
  icon: string
  tip: string
  // 面板的名称：笔触粗细、橡皮擦粗细 或 文字颜色
  label: string
  size?: number
  onSize?: (size: number) => void
  color: string
  onColor: (color: string) => void
  menu: boolean
  onMenu: (open: boolean) => void
  anchorRef: () => HTMLElement | undefined
  current: boolean
  onSelect: () => void
}) {
  const hasSize = () => props.size !== undefined
  const index = () => Math.max(0, BRUSH_SIZES.indexOf(props.size ?? DOODLE_DEFAULTS.brushSize))
  // 工具图标正在被点击。面板组件默认的行为是图标再次被点击时收起面板，这里忽略那一次收起，
  // 让图标每次被点击时面板都保持打开
  let clicked = false
  onMount(() => {
    // 点击事件的所有处理函数执行完之后再清除标记
    const reset = () => {
      clicked = false
    }
    window.addEventListener("click", reset)
    onCleanup(() => window.removeEventListener("click", reset))
  })
  const handleMenu = (open: boolean) => {
    if (!open && clicked) return
    props.onMenu(open)
  }
  return (
    <Kobalte anchorRef={props.anchorRef} placement="top" gutter={0} open={props.menu} onOpenChange={handleMenu}>
      <StudioDoodleEditNavTip tip={props.tip}>
        <Kobalte.Trigger
          // 在按钮自身的点击处理之前记录“图标正在被点击”（捕获阶段的监听先于普通监听执行）
          ref={(el: HTMLElement) => el.addEventListener("click", () => (clicked = true), true)}
          class="studio-doodle-edit-nav-item"
          classList={{ active: props.current }}
          aria-pressed={props.current}
          onClick={props.onSelect}
        >
          <img src={props.icon} class="studio-doodle-edit-nav-icon" alt="" />
        </Kobalte.Trigger>
      </StudioDoodleEditNavTip>
      <Kobalte.Portal>
        <Kobalte.Content
          class="studio-doodle-edit-brush-popover"
          aria-label={props.label}
          // 打开面板时不把焦点自动移到滑块上：否则滑块会立刻显示聚焦边框和提示，提示应只在鼠标悬浮时出现
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <div
            class="studio-doodle-edit-brush-panel"
            classList={{ "studio-doodle-edit-brush-panel-color-only": !hasSize() }}
            style={{
              "--brush-progress": `${(100 * index()) / (BRUSH_SIZES.length - 1)}%`,
              "--brush-ratio": index() / (BRUSH_SIZES.length - 1),
            } as JSX.CSSProperties}
          >
            <Show when={hasSize()}>
              <div class="studio-doodle-edit-brush-tooltip">
                {props.label} {props.size}px
              </div>
            </Show>
            <div class="studio-doodle-edit-brush-control">
              <Show when={hasSize()}>
                <input
                  class="studio-doodle-edit-brush-range"
                  type="range"
                  min="0"
                  max={BRUSH_SIZES.length - 1}
                  step="1"
                  aria-label="粗细"
                  value={index()}
                  onInput={(event) => props.onSize?.(BRUSH_SIZES[Number(event.currentTarget.value)] ?? props.size ?? DOODLE_DEFAULTS.brushSize)}
                />
                <span class="studio-doodle-edit-brush-value">{props.size}</span>
                <span class="studio-doodle-edit-brush-divider" aria-hidden="true" />
              </Show>
              {/* 颜色选择：7 个 24×24 的选项，每个选项里用 14×14 的圆圈显示颜色；点击后新画的笔画、新建的文字和矩形使用该颜色。
                  选中的颜色外面套一圈同色的大圆圈，大圆圈与颜色圆圈之间是白色 */}
              <div class="studio-doodle-edit-brush-colors" role="radiogroup" aria-label="画笔颜色">
                <For each={BRUSH_COLORS}>
                  {(color) => (
                    <button
                      type="button"
                      class="studio-doodle-edit-brush-color"
                      classList={{
                        "studio-doodle-edit-brush-color-light": color === "#ffffff",
                        "studio-doodle-edit-brush-color-selected": props.color === color,
                      }}
                      role="radio"
                      aria-checked={props.color === color}
                      aria-label={color}
                      onClick={() => props.onColor(color)}
                    >
                      <span class="studio-doodle-edit-brush-swatch" style={{ background: color, color }} />
                    </button>
                  )}
                </For>
              </div>
            </div>
          </div>
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}

export function StudioDoodleEditDialog(props: {
  image: StudioAsset
  onClose: () => void
  // 点击发送：把编辑后的图片、提示词、分辨率和框选的主体物交给页面去发送。不传时发送按钮不可用
  onSend?: (request: DoodleSendRequest) => void
  // 主体识别：把图片拆成一个个主体（图层），之后点选时按识别出的主体范围框选。不传时点选按固定大小框选
  onRecognize?: (input: { image: string; resolution: string }) => Promise<DoodleLayer[]>
  // 重新编辑：用发送前保存的状态打开弹框（画布上的涂鸦、框选的主体物、输入框里的内容、分辨率和图片设置）。
  // 不传时打开的是一个空的弹框
  restore?: DoodleEditState
  // 打开时预先放进画布的图片元素（图层分离拆分出的图层）：与上传到涂鸦编辑的图片一样可以拖动、缩放、擦除和删除。
  // 位置和大小是相对原图显示范围的百分比（0~100）
  initialImages?: DoodleInitialImage[]
  // 当前会话的任务正在生成中：不能发送，任务结束或取消后恢复
  busy?: boolean
  // 弹框标题：图层编辑复用本弹框时传入「图层编辑」，默认沿用涂鸦编辑
  title?: string
  // 隐藏左侧工具栏（图层编辑复用时不显示涂鸦工具栏）
  hideNav?: boolean
  // 隐藏底部提示词输入行（图层编辑复用时不显示涂鸦输入与发送区域）
  hidePromptRow?: boolean
  // 隐藏输入行后显示的底部区域（图层编辑用于放置自己的新内容）
  footer?: JSX.Element
}): JSX.Element {
  const dialogTitle = () => props.title ?? "涂鸦编辑"
  let closeRef!: HTMLButtonElement
  // 调节面板的定位基准：画布底部正中、距底边 16px（与缩放控件的底边对齐），面板在这里向上展开并左右居中
  let panelAnchorRef!: HTMLElement
  let canvasRef!: HTMLCanvasElement
  let fileInputRef!: HTMLInputElement
  // 退出提示
  let confirmRef!: HTMLElement
  // 框选数量达到上限时的浮动提示
  let toastRef!: HTMLDivElement
  // 正在编辑的文字的输入框
  let textAreaRef: HTMLTextAreaElement | undefined
  // 输入框（要修改的内容，富文本）、即时提示的计时器，以及是否已经发送过（避免重复发送）
  let promptRef: HTMLDivElement | undefined
  // 输入框所在的行（输入框和右侧的控件都在它里面）：计算单行时输入框的宽度要用到它的宽度
  let promptRowRef: HTMLDivElement | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  // 输入框里输入法的状态（见输入框的 compositionstart、compositionend）：输入结束后稍等片刻再清除
  let composing = false
  let compositionEndTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(compositionEndTimer))
  // 输入框本次获得焦点后是否已经上报过「输入内容」的埋点：每次获得焦点后只上报第一次输入
  let promptInputTracked = false
  let sent = false
  // 进入文字编辑前的元素列表：撤销这次文字编辑时回到这个状态（与参考编辑器一致）
  let textOrigin: DoodleElement[] | undefined
  // 已加载的参考图，以及已加载的上传图片（按数据地址缓存）
  let loadedImage: HTMLImageElement | undefined
  // 已加载的框选工具图标（白色），画在画布上框选范围标签里序号的左边
  let regionIcon: HTMLImageElement | undefined
  // 已加载的删除图标，画在画布上框选范围标签的右上角
  let deleteIcon: HTMLImageElement | undefined
  const uploadedImages = new Map<string, HTMLImageElement>()
  // 当前这一次指针操作；gesture 为空表示没有进行中的操作
  let gesture: Gesture | undefined
  // 绘制被橡皮擦擦过的笔画用的离屏画布
  const strokeLayer = document.createElement("canvas")
  // 底图：参考图和已完成的元素。只有它们变化时才重新绘制，画笔移动时直接复制，不必每次重画参考图
  const baseLayer = document.createElement("canvas")
  let baseDirty = true
  // 原图和所有内容的整体偏移（屏幕像素）以及缩放比例
  const [picture, setPicture] = createStore({ x: 0, y: 0, zoom: DOODLE_ZOOM.default as number })
  // 画布最近一次确定的显示宽度（逻辑单位）；还没有确定过时是 undefined
  let fittedWidth: number | undefined
  // 画布显示时的缩放比例：显示宽度 ÷ 逻辑宽度。画布上叠加的元素（图片容器、文字输入框）按它缩放
  const [viewScale, setViewScale] = createSignal(1)
  // 画布的显示高度：左侧导航栏是否需要缩小、缩放控件放在左下角还是右下角，由它决定
  const [viewHeight, setViewHeight] = createSignal(CANVAS.height)
  // 已加载的参考图的尺寸：图片背景（小方格）按它在画布上实际占据的空间显示
  const [imageSize, setImageSize] = createSignal<{ width: number; height: number } | null>(null)
  // 画布上的元素、撤销/重做记录，以及当前使用的工具和选中的元素（元素的坐标都是内容坐标）
  const [editor, setEditor] = createStore({
    tool: "" as "" | DoodleTool,
    elements: [] as DoodleElement[],
    // 画布上还没加载完的图片元素（打开弹框时预先放入的图层、重新编辑恢复的图片）的数量：
    // 加载完成前导出的图片会缺少它们，发送要等它们加载完
    loadingImages: 0,
    past: [] as DoodleSnapshot[],
    future: [] as DoodleSnapshot[],
    selected: [] as string[],
    // 正在拖拽的框选范围
    marquee: null as Bounds | null,
    // 正在绘制的笔画或矩形
    draft: null as DoodleElement | null,
    // 正在编辑文字的文本框 id
    editingTextId: null as string | null,
    // 画笔粗细（px）、橡皮擦粗细（px）和当前选中的颜色（笔触、文字、矩形共用），以及各工具图标的调节面板是否展开
    brushSize: DOODLE_DEFAULTS.brushSize as number,
    eraserSize: DOODLE_DEFAULTS.eraserSize as number,
    activeColor: BRUSH_COLORS[0] as string,
    brushMenu: false,
    eraserMenu: false,
    textMenu: false,
    rectMenu: false,
    // 发送时使用的生成分辨率（1K、1.5K、2K），由输入框里发送按钮左侧的下拉选择
    resolution: DOODLE_RESOLUTIONS[0],
    // 图片设置（分辨率下拉左侧的弹框，内容与会话区的图片设置相同）：选择的比例、是否为自定义尺寸、
    // 自定义的宽和高（参考图加载后默认取它的尺寸）、生成图片的数量
    imageAspectRatio: "1:1" as StudioAspectRatio,
    imageIsCustom: false,
    imageWidth: 0,
    imageHeight: 0,
    imageCount: 1 as 1 | 2 | 3 | 4,
    // 关闭弹框时的退出提示是否打开
    confirmClose: false,
    // 矩形框选框出的主体物（最多 REGION_LIMIT 个，按框选的顺序排列）；鼠标悬浮在哪个主体物的框选范围里
    // （画布上：标签的右上角出现删除图标）
    regions: [] as DoodleRegion[],
    hoveredRegion: null as string | null,
    // 主体识别的结果（识别出的各个主体），以及识别的进度
    layers: [] as DoodleLayer[],
    recognition: "idle" as "idle" | "running" | "done" | "failed",
    // 输入框里要修改的内容
    prompt: "",
    // 给用户的即时提示（例如还没有输入要修改的内容），片刻后自动消失
    notice: null as string | null,
    // 输入框是否按单行排列（输入框在左、分辨率下拉和发送按钮在右）；超过一行后输入框占满整行，控件排到输入框的下方
    promptSingle: true,
    // 输入框当前的内容行数（1~3），决定输入框的高度
    promptRows: 1,
    // 显示在弹框上面的浮动提示（框选数量已达上限）：与上传图片的提示是同一种样式，片刻后自动消失
    toast: null as { message: string; key: number } | null,
    // 浮动提示的位置：窗口高度较小、弹框上方放不下时改到弹框内部（画布容器的顶部居中），
    // toastTop 是这时它与外层容器顶边的距离（像素）
    toastInside: false,
    toastTop: 0,
    // 指针是否停在图片容器范围内：工具的鼠标指针只在容器内生效，移出容器后恢复默认箭头
    inContainer: false,
    // 画布上的鼠标样式：停在缩放手柄上时显示对应的缩放箭头
    cursor: "default",
  })

  const editingText = () => editor.elements.find((element): element is DoodleText => element.id === editor.editingTextId && element.type === "text")

  // 当前恰好选中一个可缩放的元素（矩形或上传的图片）时返回它，用于显示缩放手柄
  const resizableSelection = () => {
    if (editor.selected.length !== 1) return
    const element = editor.elements.find((item) => item.id === editor.selected[0])
    return element && isResizable(element) ? element : undefined
  }

  // 内容坐标 → 画布坐标：以容器中心为基准缩放，再叠加整体偏移
  function toCanvas(point: Point) {
    const scale = picture.zoom / 100
    return {
      x: (point.x - IMAGE_CONTAINER.width / 2) * scale + IMAGE_CONTAINER.width / 2 + picture.x,
      y: (point.y - IMAGE_CONTAINER.height / 2) * scale + IMAGE_CONTAINER.height / 2 + picture.y,
    }
  }

  // 画布坐标（相对画布左上角）→ 内容坐标
  function toContent(point: Point) {
    const scale = picture.zoom / 100
    return {
      x: (point.x - picture.x - IMAGE_CONTAINER.width / 2) / scale + IMAGE_CONTAINER.width / 2,
      y: (point.y - picture.y - IMAGE_CONTAINER.height / 2) / scale + IMAGE_CONTAINER.height / 2,
    }
  }

  // 内容坐标下的范围换算成画布坐标下的范围
  function toCanvasBounds(bounds: Bounds): Bounds {
    const start = toCanvas(bounds)
    return { x: start.x, y: start.y, width: bounds.width * (picture.zoom / 100), height: bounds.height * (picture.zoom / 100) }
  }

  onMount(() => {
    closeRef.focus()
    // 键盘快捷键（与参考编辑器一致）：Esc 关闭弹框；Ctrl/Cmd + Z 撤销，Ctrl/Cmd + Shift + Z 重做。
    // 监听在 window 上：点击画布后焦点会离开弹框，这时按键也能生效；画布上文字编辑框里的按键由它自己处理
    // （文字的撤销只撤销文字）。下方输入框不在此列：框选的主体物就在输入框里，它的撤销、重做与画布内容是同一份记录
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === "Escape") {
        // 正在拖动时按 Esc 不关闭弹框（与参考编辑器一致，拖动继续）
        if (gesture) return
        event.preventDefault()
        // 退出提示打开时，Esc 只取消提示
        if (editor.confirmClose) setEditor("confirmClose", false)
        else requestClose()
        return
      }
      if (editor.confirmClose) return
      const target = event.target
      const editable =
        target instanceof HTMLElement &&
        (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable || target === promptRef || Boolean(promptRef?.contains(target)))
      // 删除键：删除画布上选中的元素（矩形、文字、上传的图片等）。焦点在输入框、文字编辑框或输入法里时由它们自己处理
      if (event.key === "Backspace" || event.key === "Delete") {
        if (editable || gesture) return
        if (deleteSelected()) event.preventDefault()
        return
      }
      if (editable && target !== promptRef) return
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return
      event.preventDefault()
      // 撤销、重做时收起打开的调节面板
      setEditor({ brushMenu: false, eraserMenu: false, textMenu: false, rectMenu: false })
      if (event.shiftKey) redo()
      else undo()
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
    // 框选范围标签里的图标：加载完成后，画布上已经有主体物时重画画布（没有主体物时用不到它）
    const icon = new Image()
    icon.onload = () => {
      regionIcon = icon
      if (editor.regions.length > 0) draw()
    }
    icon.src = aicAreaPng
    const remove = new Image()
    remove.onload = () => {
      deleteIcon = remove
      if (editor.hoveredRegion) draw()
    }
    remove.src = REGION_DELETE_ICON
    fitCanvas()
    // 窗口大小变化时重新计算画布的显示大小；输入框里的内容换行、弹框变高变矮时也要重新计算
    window.addEventListener("resize", fitCanvas)
    onCleanup(() => window.removeEventListener("resize", fitCanvas))
    const promptRow = canvasRef.closest(".studio-doodle-edit-dialog")?.querySelector(".studio-doodle-edit-prompt-row")
    if (promptRow && typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(fitCanvas)
      observer.observe(promptRow)
      onCleanup(() => observer.disconnect())
    }
    const source = new Image()
    source.onload = () => {
      loadedImage = source
      setImageSize({ width: source.width, height: source.height })
      // 参考图加载完成后底图需要重新绘制，画布上才会显示出图片
      baseDirty = true
      draw()
      // 重新编辑：恢复成发送前的状态
      if (props.restore) return restoreEditState(props.restore)
      // 图片设置默认值：如果原图尺寸正好是分辨率映射表里的某个尺寸，就选中对应的分辨率和比例；
      // 否则原图的尺寸符合模型的自定义尺寸范围时选中「自定义」并填入它的尺寸；
      // 不符合时（例如上传的图片过大）选中与它的宽高比最接近的预设比例和当前分辨率对应的尺寸
      const closest = closestDoodleAspectRatio(source.naturalWidth, source.naturalHeight)
      const matched = getStudioDoodleResolutionForSize(source.naturalWidth, source.naturalHeight)
      if (matched && STUDIO_ASPECT_RATIOS.includes(matched.aspectRatio as StudioAspectRatio)) {
        setEditor({
          resolution: matched.resolution,
          imageAspectRatio: matched.aspectRatio as StudioAspectRatio,
          imageIsCustom: false,
          imageWidth: source.naturalWidth,
          imageHeight: source.naturalHeight,
        })
      } else if (isStudioCustomSizeValid(DOODLE_EDIT_STYLE_MODEL, source.naturalWidth, source.naturalHeight)) {
        setEditor({
          imageAspectRatio: closest,
          imageIsCustom: true,
          imageWidth: source.naturalWidth,
          imageHeight: source.naturalHeight,
        })
      } else {
        const defaults = getStudioDoodleResolutionSize(editor.resolution, closest) ?? { width: source.naturalWidth, height: source.naturalHeight }
        setEditor({
          imageAspectRatio: closest,
          imageIsCustom: false,
          imageWidth: defaults.width,
          imageHeight: defaults.height,
        })
      }
      // 打开时预先放进画布的图片（图层分离的各个图层）：与上传的图片一样作为图片元素显示
      if (props.initialImages?.length) {
        const elements = initialDoodleImageElements(
          props.initialImages,
          source.naturalWidth || source.width,
          source.naturalHeight || source.height,
        )
        if (elements.length > 0) {
          loadImageElements(elements)
          setEditor({ elements })
        }
      }
    }
    source.src = props.image.dataUrl
  })

  // 上传到画布上的图片（包括打开时预先放入的图层）要重新加载后才能绘制（绘制时用的图片缓存只在上传时填充）：加载完成后重画画布。
  // 加载中的图片数量记在 editor.loadingImages 里：全部加载完成（成功或失败）之前不能发送
  function loadImageElements(elements: readonly DoodleElement[]) {
    const pending = elements.filter((element) => element.type === "image" && !uploadedImages.has(element.src))
    if (pending.length === 0) return
    setEditor("loadingImages", (count) => count + pending.length)
    const loaded = () => setEditor("loadingImages", (count) => count - 1)
    pending.forEach((element) => {
      if (element.type !== "image") return
      const image = new Image()
      image.onload = () => {
        uploadedImages.set(element.src, image)
        loaded()
        baseDirty = true
        draw()
      }
      image.onerror = () => {
        console.warn("[StudioDoodleEditDialog] image element failed to load", element.src.slice(0, 64))
        loaded()
      }
      image.src = element.src
    })
  }

  // 恢复输入框里的内容：文字原样填入，@主体N 换成对应主体物的标记。标记带着这个主体物的 id，
  // 之后标记的同步逻辑按 id 认出它们，所以不会重复插入
  function restorePrompt(text: string, regions: DoodleRegion[]) {
    const element = promptRef
    if (!element) return
    for (const part of text.split(/(@主体\d+)/)) {
      const index = /^@主体(\d+)$/.exec(part)
      const region = index ? regions[Number(index[1]) - 1] : undefined
      if (region) element.append(createRegionChip(region), document.createTextNode("\u200B"))
      // 文字里的换行用 <br> 显示，与输入时按 Shift + 回车插入的相同（输入框不会把文字里的换行符显示成换行）
      else if (part) {
        const lines = part.split("\n")
        lines.forEach((line, position) => {
          element.append(document.createTextNode(line))
          if (position < lines.length - 1) element.append(document.createElement("br"))
        })
      }
    }
    // 标记是直接放进输入框的（没有经过添加标记时的同步），所以这里按内容设置输入框的高度
    fitPromptHeight()
  }

  // 重新编辑：把弹框恢复成发送前的状态。参考图加载完成后调用（主体物的缩略图要从它上面截取）。
  // 先按保存的内容填好输入框，再更新状态；撤销记录从空开始，恢复的内容就是起始状态
  function restoreEditState(saved: DoodleEditState) {
    // 导出画布只生成一次：各个主体物的缩略图都从它上面截取
    const source = exportCanvas()
    // 旧版本的记录按当时的图片显示比例保存坐标，先换算到当前「小图不放大」的显示范围
    const state = upgradeDoodleEditState(saved, loadedImage?.width ?? source.width, loadedImage?.height ?? source.height)
    const regions = state.regions.map((region) => ({ ...region, id: createElementId(), thumb: regionImage(region, 96, source) }))
    restorePrompt(state.prompt, regions)
    // 图片在画布上的位置和缩放
    setPicture({ x: state.x, y: state.y, zoom: state.zoom })
    const resolution = DOODLE_RESOLUTIONS.includes(state.resolution) ? state.resolution : DOODLE_RESOLUTIONS[0]
    const aspectRatio = STUDIO_ASPECT_RATIOS.includes(state.aspectRatio as StudioAspectRatio) ? (state.aspectRatio as StudioAspectRatio) : "1:1"
    const preset = !state.isCustom ? getStudioDoodleResolutionSize(resolution, aspectRatio) : undefined
    setEditor({
      elements: state.elements,
      regions,
      resolution,
      imageAspectRatio: aspectRatio,
      imageCount: state.count,
      imageIsCustom: state.isCustom,
      imageWidth: preset?.width ?? state.width,
      imageHeight: preset?.height ?? state.height,
    })
    // 上传到画布上的图片要重新加载后才能绘制（绘制时用的图片缓存只在上传时填充）：加载完成后重画画布
    loadImageElements(state.elements)
  }

  // 参考图和已完成的元素画在底图上：它们变化时（拖动、缩放、增删元素、文字编辑状态变化）先重新绘制底图，再刷新画布
  createEffect(
    on([() => picture.x, () => picture.y, () => picture.zoom, () => editor.elements, () => editor.editingTextId], () => {
      baseDirty = true
      draw()
    }),
  )
  // 草稿和框选范围是对象：给它们设置新值时，状态库会把新值的各个属性合并到原来的对象上，对象本身保持不变。
  // 所以判断它们是否变化时，跟踪的是内部会变化的属性
  function draftShape() {
    const draft = editor.draft
    if (!draft) return
    return draft.type === "stroke" ? draft.points : [draft.x, draft.y, draft.width, draft.height]
  }

  function marqueeShape() {
    const bounds = editor.marquee
    return bounds && [bounds.x, bounds.y, bounds.width, bounds.height]
  }

  // 正在绘制的笔画、框选范围和选中状态变化后立即刷新画布：这一步只是复制底图再画正在绘制的内容，开销很小，
  // 所以直接跟随鼠标移动绘制，笔画在拖动的过程中实时出现。
  // 切换工具也要刷新：选中框只在选择工具下显示，切换工具时选中状态可能保留，选中框要随之出现或消失。
  // 框选的主体物和它的悬浮状态变化后同样立即刷新
  createEffect(on([draftShape, marqueeShape, () => editor.selected, () => editor.tool, () => editor.regions, () => editor.hoveredRegion], draw))

  // 让后面的绘制只在图片容器范围内显示：超出容器的部分被裁掉
  function clipToContainer(context: CanvasRenderingContext2D) {
    const left = (CANVAS.width - IMAGE_CONTAINER.width) / 2
    const top = (CANVAS.height - IMAGE_CONTAINER.height) / 2
    context.beginPath()
    context.rect(left, top, IMAGE_CONTAINER.width, IMAGE_CONTAINER.height)
    context.clip()
  }

  // 让后面的绘制只在原图（图片容器）的显示范围内显示：超出图片的部分被裁掉（在内容坐标下使用）
  function clipToImage(context: CanvasRenderingContext2D) {
    const area = imageArea()
    context.beginPath()
    context.rect(area.x, area.y, area.width, area.height)
    context.clip()
  }

  // 参考图和所有元素一起缩放：以容器中心为基准，并整体应用拖动产生的偏移
  function scaleToContent(context: CanvasRenderingContext2D) {
    const left = (CANVAS.width - IMAGE_CONTAINER.width) / 2
    const top = (CANVAS.height - IMAGE_CONTAINER.height) / 2
    const scale = picture.zoom / 100
    context.translate(left + IMAGE_CONTAINER.width / 2 + picture.x, top + IMAGE_CONTAINER.height / 2 + picture.y)
    context.scale(scale, scale)
    context.translate(-IMAGE_CONTAINER.width / 2, -IMAGE_CONTAINER.height / 2)
  }

  // 画布的显示大小随窗口变化：宽度不超过弹框的内容区，高度不超过窗口里的可用高度（窗口高度减去弹框的头部、
  // 输入框、间距和上下的留白），取两者中能放下的较大者，保持 768×500 的比例，最大不超过逻辑尺寸。
  // 确定显示大小后按设备像素比分配画布的像素并重画；逻辑坐标不变，绘制时整体缩放（见 draw）
  function fitCanvas() {
    const canvas = canvasRef
    const dialog = canvas?.closest(".studio-doodle-edit-dialog") as HTMLElement | null
    if (!canvas || !dialog) return
    // 弹框里除画布以外的部分的高度（头部、输入框、间距、内边距）
    const restHeight = canvas.style.width ? dialog.offsetHeight - canvas.offsetHeight : 136
    const availableWidth = dialog.clientWidth ? dialog.clientWidth - 32 : CANVAS.width
    const availableHeight = window.innerHeight - 48 - 32 - restHeight
    const width = Math.max(
      320,
      Math.min(CANVAS.width, availableWidth, (availableHeight > 0 ? availableHeight : CANVAS.height) * (CANVAS.width / CANVAS.height)),
    )
    const height = (width * CANVAS.height) / CANVAS.width
    const ratio = window.devicePixelRatio || 1
    const pixels = Math.round(width * ratio)
    // 显示大小和设备像素比都没有变化时，画布保持原样：重新设置画布的像素尺寸会清空画布上已经画好的内容
    if (fittedWidth !== undefined && fittedWidth === width && canvas.width === pixels) return
    // 弹框打开后第一次确定大小：由随后的绘制负责画图，这里不重复绘制
    const first = fittedWidth === undefined
    fittedWidth = width
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    canvas.width = pixels
    canvas.height = Math.round(height * ratio)
    setViewScale(width / CANVAS.width)
    setViewHeight(height)
    if (!first) {
      baseDirty = true
      draw()
    }
  }

  // 底图：参考图和已完成的元素，按当前的位置和缩放画在与画布同样大小的离屏画布上
  function drawBase() {
    const base = baseLayer.getContext("2d")
    if (!base) return
    if (baseLayer.width !== canvasRef.width || baseLayer.height !== canvasRef.height) {
      baseLayer.width = canvasRef.width
      baseLayer.height = canvasRef.height
    }
    // 画布的像素数 ÷ 逻辑尺寸：每个逻辑像素对应的设备像素数（包含设备像素比和显示时的缩放）
    base.setTransform(canvasRef.width / CANVAS.width, 0, 0, canvasRef.width / CANVAS.width, 0, 0)
    base.clearRect(0, 0, CANVAS.width, CANVAS.height)
    base.save()
    clipToContainer(base)
    scaleToContent(base)
    if (loadedImage) {
      const painted = fitImageSize(loadedImage.width, loadedImage.height)
      base.drawImage(loadedImage, (IMAGE_CONTAINER.width - painted.width) / 2, (IMAGE_CONTAINER.height - painted.height) / 2, painted.width, painted.height)
    }
    clipToImage(base)
    editor.elements.forEach((element) => drawElement(base, element))
    base.restore()
  }

  // 刷新画布：复制底图，再画正在绘制的内容，最后画选中框。后续涂鸦交互都基于这块画布。
  // 绘制使用逻辑坐标（768×500），通过变换整体缩放到画布的显示大小
  function draw() {
    const context = canvasRef?.getContext("2d")
    if (!context) return
    if (baseDirty) {
      drawBase()
      baseDirty = false
    }
    context.setTransform(canvasRef.width / CANVAS.width, 0, 0, canvasRef.width / CANVAS.width, 0, 0)
    context.clearRect(0, 0, CANVAS.width, CANVAS.height)
    context.drawImage(baseLayer, 0, 0, CANVAS.width, CANVAS.height)
    if (editor.draft) {
      context.save()
      clipToContainer(context)
      scaleToContent(context)
      clipToImage(context)
      drawElement(context, editor.draft)
      context.restore()
    }
    // 选中框和手柄按画布坐标绘制，大小不随缩放变化；框选的主体物同理
    context.save()
    context.translate((CANVAS.width - IMAGE_CONTAINER.width) / 2, (CANVAS.height - IMAGE_CONTAINER.height) / 2)
    drawSelection(context)
    drawRegions(context)
    context.restore()
  }

  // 画板在参考编辑器的画布里显示的比例。矩形和文字的最小尺寸、矩形的圆角、上传图片的初始大小按画板像素计，
  // 乘以它之后，这些内容在屏幕上的大小与参考编辑器里看到的一致。
  // 笔触和橡皮擦的粗细不按它换算：粗细档位上的数值就是笔迹实际的像素数
  function artboardScale() {
    return loadedImage ? referenceStageScale(loadedImage.width, loadedImage.height) : 1
  }

  function drawElement(context: CanvasRenderingContext2D, element: DoodleElement) {
    if (element.type === "stroke") {
      // 没有被橡皮擦擦过的笔画直接画在目标画布上
      if (!element.erases.length) return strokePath(context, element.color, element.size, element.points)
      // 被擦过的笔画先画在离屏画布上，擦除只作用于这一笔，不会擦到参考图和其他笔画。
      // 离屏画布按屏幕像素精度分配（设备像素比 × 缩放比例），保证高分屏和放大后仍然清晰；
      // 只在所需尺寸变化时重新分配，因为重新分配会清空画布并占用新的内存
      const scale = picture.zoom / 100
      const ratio = Math.max(1, (canvasRef.width / Math.max(1, canvasRef.clientWidth)) * scale)
      const layerWidth = Math.ceil(IMAGE_CONTAINER.width * ratio)
      const layerHeight = Math.ceil(IMAGE_CONTAINER.height * ratio)
      if (strokeLayer.width !== layerWidth || strokeLayer.height !== layerHeight) {
        strokeLayer.width = layerWidth
        strokeLayer.height = layerHeight
      }
      const layer = strokeLayer.getContext("2d")
      if (!layer) return
      layer.setTransform(ratio, 0, 0, ratio, 0, 0)
      layer.clearRect(0, 0, IMAGE_CONTAINER.width, IMAGE_CONTAINER.height)
      layer.globalCompositeOperation = "source-over"
      strokePath(layer, element.color, element.size, element.points)
      layer.globalCompositeOperation = "destination-out"
      for (const erase of element.erases) {
        layer.lineWidth = erase.size
        tracePath(layer, erase.points)
        layer.stroke()
      }
      context.drawImage(strokeLayer, 0, 0, IMAGE_CONTAINER.width, IMAGE_CONTAINER.height)
    } else if (element.type === "rect") {
      const scale = artboardScale()
      context.strokeStyle = element.color
      // 矩形的线条与矩形框选的框线一样粗：1 个像素（按内容坐标计，不随图片大小变化）
      context.lineWidth = 1
      context.beginPath()
      context.roundRect(element.x, element.y, element.width, element.height, DOODLE_DEFAULTS.rectCornerRadius * scale)
      context.stroke()
    } else if (element.type === "text") {
      // 正在编辑的文字由输入框显示，画布上不再重复绘制
      if (element.id === editor.editingTextId) return
      context.fillStyle = element.color
      context.font = `${element.fontSize}px sans-serif`
      context.textBaseline = "middle"
      const lineHeight = element.fontSize * DOODLE_DEFAULTS.textLineHeight
      element.text.split("\n").forEach((line, index) => context.fillText(line, element.x, element.y + lineHeight * (index + 0.5)))
    } else {
      const image = uploadedImages.get(element.src)
      if (image) context.drawImage(image, element.x, element.y, element.width, element.height)
    }
  }

  // 用虚线框出正在拖拽的框选范围和已选中的元素；只选中一个可缩放的元素时，在它可以显示的手柄位置画出手柄。
  // 正在编辑文字时什么都不画（与参考编辑器一致）：文字由输入框显示，四周没有边框
  function drawSelection(context: CanvasRenderingContext2D) {
    if (editingText()) return
    // 框选范围用画布坐标保存；选中元素的范围是内容坐标，需要换算。选中框和手柄只在选择工具下显示（与参考编辑器一致）
    const selection = editor.tool === "" || editor.tool === "select" ? selectionBounds(editor.elements, editor.selected) : undefined
    const frame = editor.marquee ? normalizeRect(editor.marquee.x, editor.marquee.y, editor.marquee.x + editor.marquee.width, editor.marquee.y + editor.marquee.height) : selection && toCanvasBounds(selection)
    if (!frame) return
    context.strokeStyle = "#c3c3da"
    context.lineWidth = 1
    context.setLineDash([6, 4])
    context.strokeRect(Math.round(frame.x) + 0.5, Math.round(frame.y) + 0.5, Math.round(frame.width), Math.round(frame.height))
    context.setLineDash([])
    const resizable = resizableSelection()
    if (!resizable) return
    for (const handle of resizeHandles(resizable)) {
      const [handleX, handleY] = handlePosition(frame, handle)
      context.fillStyle = "#ffffff"
      context.strokeStyle = "#387bff"
      context.lineWidth = 1
      context.fillRect(Math.round(handleX) - 4, Math.round(handleY) - 4, 8, 8)
      context.strokeRect(Math.round(handleX) - 3.5, Math.round(handleY) - 3.5, 7, 7)
    }
  }

  // 指针相对图片容器左上角的位置（画布的逻辑坐标）。画布可能按窗口缩小显示，所以先按显示比例把鼠标位置换算回逻辑坐标
  function pointerPoint(event: MouseEvent) {
    const rect = canvasRef.getBoundingClientRect()
    const scale = rect.width / CANVAS.width || 1
    return {
      x: (event.clientX - rect.left) / scale - (CANVAS.width - IMAGE_CONTAINER.width) / 2,
      y: (event.clientY - rect.top) / scale - (CANVAS.height - IMAGE_CONTAINER.height) / 2,
    }
  }

  // 指针从按下到现在在屏幕上的位移，换算成画布的逻辑坐标（画布可能按窗口缩小显示）：拖动图片、元素、主体物时用，
  // 这样无论画布以多大的比例显示，被拖动的对象都跟住指针
  function dragDelta(event: PointerEvent, start: { clientX: number; clientY: number }) {
    return { x: (event.clientX - start.clientX) / viewScale(), y: (event.clientY - start.clientY) / viewScale() }
  }

  // 原图（图片容器）在内容坐标中的实际显示范围：最大 588×500，小图按原图尺寸居中显示（见 imageDisplayBounds）
  function imageArea() {
    return loadedImage ? imageDisplayBounds(loadedImage.width, loadedImage.height) : { x: 0, y: 0, width: IMAGE_CONTAINER.width, height: IMAGE_CONTAINER.height }
  }

  // 原图在画布（相对图片容器左上角）中的显示范围：随图片的缩放和拖动变化
  function imageCanvasArea() {
    return toCanvasBounds(imageArea())
  }

  // 把点限制在原图显示范围内（内容坐标）
  function clampToImageArea(point: Point) {
    const area = imageArea()
    return {
      x: Math.max(area.x, Math.min(area.x + area.width, point.x)),
      y: Math.max(area.y, Math.min(area.y + area.height, point.y)),
    }
  }

  // 可以操作的显示范围：原图在画布上的显示范围，同时限制在图片容器（588×500）内
  function canvasArea() {
    const image = imageCanvasArea()
    const left = Math.max(0, image.x)
    const top = Math.max(0, image.y)
    const right = Math.min(IMAGE_CONTAINER.width, image.x + image.width)
    const bottom = Math.min(IMAGE_CONTAINER.height, image.y + image.height)
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  }

  // 把位置限制在原图显示范围内：拖出图片的笔画、矩形、框选都贴着图片的边缘（画布坐标）
  function clampToContainer(point: Point) {
    const area = canvasArea()
    return {
      x: Math.max(area.x, Math.min(area.x + area.width, point.x)),
      y: Math.max(area.y, Math.min(area.y + area.height, point.y)),
    }
  }

  // 内容坐标下的某一点是否落在原图上
  function isOnImage(point: Point) {
    if (!loadedImage) return false
    const area = imageArea()
    return point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height
  }

  // 画布坐标下的某一点是否在原图（图片容器）的显示范围内
  function inContainer(point: Point) {
    const area = canvasArea()
    return point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height
  }

  // 双击文字进入编辑（与参考编辑器一致：文字在任何工具下都会响应双击）
  function handleDoubleClick(event: MouseEvent) {
    const content = toContent(pointerPoint(event))
    const hit = hitElement(editor.elements, content.x, content.y)
    if (hit?.type !== "text") return
    // 进入编辑前记下原来的元素列表，并把文字换成一个副本：之后输入的内容只改这个副本，撤销历史里保存的仍是原来的文字
    textOrigin = [...editor.elements]
    setEditor({ elements: editor.elements.map((item) => (item.id === hit.id ? { ...item } : item)), editingTextId: hit.id, selected: [hit.id] })
  }

  function handlePointerDown(event: PointerEvent) {
    // 正在编辑文字时先结束编辑（与参考编辑器一致），再处理这次按下
    if (editor.editingTextId) commitText(textAreaRef?.value ?? "")
    // 按下画布时收起打开的调节面板（与参考编辑器一致）
    setEditor({ brushMenu: false, eraserMenu: false, textMenu: false, rectMenu: false })
    const point = pointerPoint(event)
    // 只响应图片容器内的按下；点在容器外的灰色区域时，选择工具取消选中（与参考编辑器一致）
    if (!inContainer(point)) {
      if (editor.tool === "" || editor.tool === "select") setEditor("selected", [])
      return
    }
    const content = clampToImageArea(toContent(point))
    // 按在已有的文字上：文字在任何工具下都会响应（与参考编辑器一致）——选中这段文字并切换到选择工具，
    // 不新建文字，也不开始绘制或擦除
    if (editor.tool !== "" && editor.tool !== "select") {
      const text = hitText(editor.elements, content.x, content.y)
      if (text) {
        chooseTool("select")
        setEditor("selected", [text.id])
        return
      }
    }
    const hit = hitElement(editor.elements, content.x, content.y)
    // 使用选择工具时，按住已选中元素的手柄拖动可以改变它的大小
    const resizable = editor.tool === "" || editor.tool === "select" ? resizableSelection() : undefined
    const handle = resizable ? hitHandle(toCanvasBounds(elementBounds(resizable)), point.x, point.y, resizeHandles(resizable)) : undefined
    if (resizable && handle) {
      gesture = { kind: "resize", pointerId: event.pointerId, id: resizable.id, handle, origin: elementBounds(resizable), snapshot: editor.elements }
    } else
      switch (editor.tool) {
        case "brush":
        case "rect":
          gesture = { kind: "draw", pointerId: event.pointerId, x: content.x, y: content.y }
          // 笔迹的粗细就是粗细档位上的数值（内容坐标下的像素，图片缩放为 100% 时也就是屏幕上的像素），不再按画板像素换算
          setEditor({ draft: editor.tool === "brush" ? createStroke(content.x, content.y, editor.brushSize, editor.activeColor) : createRect(content.x, content.y, editor.activeColor), selected: [] })
          break
        case "eraser":
          gesture = { kind: "erase", pointerId: event.pointerId, snapshot: editor.elements }
          setEditor("elements", eraseAt(editor.elements, content.x, content.y, editor.eraserSize))
          break
        case "text":
          // 文字工具点击画布总是新建一个文字并进入编辑（与参考编辑器一致：点到已有的文字上也是新建）
          startText(content)
          return
        case "rect-select": {
          // 按在某个主体物的标签（图标加序号的蓝色区块）或它右上角的删除图标上：点到删除图标就删除这个主体物，
          // 按在标签的其他位置不做任何操作。直接按按下的位置判断（不依赖鼠标的悬浮状态），触屏上点按也能删除
          const labeled = editor.regions.find((region) => inLabel(point, region) || inDeleteIcon(point, region))
          if (labeled) {
            if (inDeleteIcon(point, labeled)) removeRegion(labeled.id, "canvas")
            return
          }
          // 矩形框选：按住拖动框出主体物；只点一下则以点击的位置为中心选中一块（点选主体物）。松开后加入下方的输入框。
          // 按在已有的主体物上则是调整它：按住四角的小方块拖动改变大小，按住框内拖动改变位置
          const region = regionAtPointer(point)
          const corner = region ? hitRegionCorner(toCanvasBounds(region), point.x, point.y) : undefined
          if (region && corner) {
            gesture = { kind: "region-resize", pointerId: event.pointerId, id: region.id, corner, origin: region }
          } else if (region) {
            gesture = { kind: "region-move", pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, id: region.id, origin: region }
          } else {
            gesture = { kind: "marquee", pointerId: event.pointerId, x: point.x, y: point.y }
            setEditor({ marquee: { x: point.x, y: point.y, width: 0, height: 0 }, selected: [] })
          }
          break
        }
        default:
          // 选择工具：按下元素拖动该元素，按下原图拖动全部内容，按下空白处取消选中
          if (hit) {
            gesture = { kind: "move", pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, ids: [hit.id], snapshot: editor.elements }
            setEditor("selected", [hit.id])
          } else if (isOnImage(content)) {
            gesture = { kind: "image", pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, offsetX: picture.x, offsetY: picture.y }
            setEditor("selected", [])
          } else setEditor("selected", [])
      }
    if (gesture) canvasRef.setPointerCapture(event.pointerId)
  }

  // 一个主体物的框选范围在画布上的四条边（取整后的像素位置）
  function regionFrame(region: DoodleRegion) {
    const frame = toCanvasBounds(region)
    const left = Math.round(frame.x)
    const top = Math.round(frame.y)
    return { left, top, right: left + Math.round(frame.width), bottom: top + Math.round(frame.height) }
  }

  // 一个主体物的标签（蓝色区块）在画布上的位置：在框的上方、与框的左边对齐，距框的顶边 4px；
  // 框紧贴图片容器的顶边、上面放不下时，放在框内的左上角
  function regionLabelRect(region: DoodleRegion) {
    const { left, top } = regionFrame(region)
    const above = top >= REGION_LABEL.gap + REGION_LABEL.height
    return { x: left, y: above ? top - REGION_LABEL.gap - REGION_LABEL.height : top, width: REGION_LABEL.width, height: REGION_LABEL.height }
  }

  // 指针是否停在某个主体物的标签（图标加序号的蓝色区块）上：标签四周各放宽 2px，方便点中
  function inLabel(point: Point, region: DoodleRegion) {
    const label = regionLabelRect(region)
    return point.x >= label.x - 2 && point.x <= label.x + label.width + 2 && point.y >= label.y - 2 && point.y <= label.y + label.height + 2
  }

  // 指针是否停在某个主体物标签右上角的删除图标上（图标四周放宽 2px，方便点中）
  function inDeleteIcon(point: Point, region: DoodleRegion) {
    const label = regionLabelRect(region)
    return (
      point.x >= label.x + REGION_LABEL.removeX - 2 &&
      point.x <= label.x + REGION_LABEL.removeX + REGION_LABEL.remove + 2 &&
      point.y >= label.y + REGION_LABEL.removeY - 2 &&
      point.y <= label.y + REGION_LABEL.removeY + REGION_LABEL.remove + 2
    )
  }

  // 矩形框选工具下，指针所在的主体物（按它在画布上的框选范围判断；多个主体物重叠时取排在最后的那个）
  function regionAtPointer(point: Point) {
    if (editor.tool !== "rect-select") return
    return editor.regions
      .filter((region) => {
        const { left, top, right, bottom } = regionFrame(region)
        return point.x >= left && point.x <= right && point.y >= top && point.y <= bottom
      })
      .at(-1)
  }

  // 没有进行中的操作时，根据指针的位置切换画布的鼠标样式，并更新悬浮在标签上的主体物。
  // 矩形框选工具下，指针停在主体物的标签（图标加序号的蓝色区块）上时算悬浮：标签右上角的删除图标随之出现，
  // 停在删除图标上时鼠标样式是小手。指针在主体物的框内时不算悬浮（按住四角的小方块拖动改变大小，按住框内拖动改变位置）。
  // 其余情况停在缩放手柄上时用对应的调整大小箭头
  function handlePointerHover(event: PointerEvent) {
    const point = pointerPoint(event)
    const onLabel = editor.tool === "rect-select" ? editor.regions.find((region) => inLabel(point, region) || inDeleteIcon(point, region)) : undefined
    const deleting = onLabel && inDeleteIcon(point, onLabel) ? onLabel : undefined
    const region = regionAtPointer(point)
    const corner = region ? hitRegionCorner(toCanvasBounds(region), point.x, point.y) : undefined
    const resizable = editor.tool === "" || editor.tool === "select" ? resizableSelection() : undefined
    const handle = resizable ? hitHandle(toCanvasBounds(elementBounds(resizable)), point.x, point.y, resizeHandles(resizable)) : undefined
    setEditor("cursor", deleting ? "pointer" : region ? (corner ? HANDLE_CURSORS[corner] : "move") : onLabel ? "default" : handle ? HANDLE_CURSORS[handle] : "default")
    const hovered = onLabel?.id ?? null
    if (editor.hoveredRegion !== hovered) setEditor("hoveredRegion", hovered)
  }

  // 画布上的鼠标指针（与参考编辑器一致）：停在缩放手柄上时用对应的调整大小箭头；
  // 粗细（内容坐标下的像素）换算成笔迹在屏幕上的宽度：乘以图片的缩放比例和画布的显示比例。
  // 圆圈指针按这个宽度显示，所以它与画出来的笔迹一样大：图片缩放为 100%、画布完整显示时，
  // 粗细是 36px，笔迹和圆圈的直径就都是 36px；放大图片或画布缩小时，两者一起变化
  function strokeWidthOnScreen(size: number) {
    return size * (picture.zoom / 100) * viewScale()
  }

  // 指针移出图片容器、或正在编辑文字时用默认箭头；其余情况由当前工具决定
  function canvasCursor() {
    if (editor.cursor !== "default") return editor.cursor
    if (!editor.inContainer || editor.editingTextId) return "default"
    return toolCursor(editor.tool, strokeWidthOnScreen(editor.brushSize), strokeWidthOnScreen(editor.eraserSize))
  }

  function handlePointerMove(event: PointerEvent) {
    // 无论是否正在操作，都记录指针是否在图片容器内，用于决定鼠标指针
    const inside = inContainer(pointerPoint(event))
    if (inside !== editor.inContainer) setEditor("inContainer", inside)
    const current = gesture
    if (!current) return handlePointerHover(event)
    if (current.pointerId !== event.pointerId) return
    switch (current.kind) {
      case "image": {
        const delta = dragDelta(event, current)
        setPicture({ x: current.offsetX + delta.x, y: current.offsetY + delta.y })
        break
      }
      case "move": {
        // 元素按内容坐标保存：屏幕上的位移先换算成画布坐标，再除以图片的缩放比例；
        // 拖动时整组元素不能拖出原图（图片容器）的显示范围
        const delta = dragDelta(event, current)
        setEditor(
          "elements",
          moveElements(current.snapshot, current.ids, delta.x / (picture.zoom / 100), delta.y / (picture.zoom / 100), imageArea()),
        )
        break
      }
      case "marquee": {
        const point = clampToContainer(pointerPoint(event))
        setEditor("marquee", normalizeRect(current.x, current.y, point.x, point.y))
        break
      }
      case "region-move": {
        // 主体物的范围也按内容坐标保存，换算方式与拖动元素相同；不能拖出原图的显示范围
        const delta = dragDelta(event, current)
        updateRegion(current.id, moveRegion(current.origin, delta.x / (picture.zoom / 100), delta.y / (picture.zoom / 100), imageArea()))
        break
      }
      case "region-resize": {
        const point = clampToImageArea(toContent(pointerPoint(event)))
        updateRegion(current.id, resizeRegion(current.origin, current.corner, point.x, point.y, imageArea()))
        break
      }
      case "draw": {
        const draft = editor.draft
        if (!draft) return
        const point = clampToImageArea(toContent(pointerPoint(event)))
        setEditor("draft", draft.type === "stroke" ? { ...draft, points: [...draft.points, point.x, point.y] } : { ...draft, ...normalizeRect(current.x, current.y, point.x, point.y) })
        break
      }
      case "erase": {
        const point = clampToImageArea(toContent(pointerPoint(event)))
        setEditor("elements", eraseAt(editor.elements, point.x, point.y, editor.eraserSize))
        break
      }
      case "resize": {
        const point = clampToImageArea(toContent(pointerPoint(event)))
        const bounds = clampBounds(resizeBounds(current.origin, current.handle, point.x, point.y, artboardScale()), imageArea())
        // 文字拖动四个角时字号跟着等比变化（不小于最小尺寸）；拖动左右两条边只改变宽度
        const origin = current.snapshot.find((element) => element.id === current.id)
        const fontScale =
          origin?.type === "text" && current.handle !== "w" && current.handle !== "e"
            ? Math.max((DOODLE_DEFAULTS.minSize * artboardScale()) / origin.fontSize, bounds.height / current.origin.height)
            : 1
        setEditor("elements", current.snapshot.map((element) => (element.id === current.id ? resizeElement(element, bounds, fontScale) : element)))
        break
      }
    }
  }

  // 指针松开或拖动被取消后，浏览器会释放指针捕获并触发该事件，以此结束这次操作
  function handleLostPointerCapture() {
    const current = gesture
    gesture = undefined
    if (!current || current.kind === "image") return
    if (current.kind === "marquee") {
      const bounds = editor.marquee
      setEditor("marquee", null)
      // 框出的范围足够大：按框选处理；只是点了一下：按点选处理——点到了识别出的主体时就选中这个主体，
      // 否则以按下时的位置为中心选中一块
      const frame = bounds ? normalizeRect(bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height) : undefined
      const pressed = clampToImageArea(toContent(clampToContainer({ x: current.x, y: current.y })))
      const start = frame ? toContent(frame) : undefined
      const scale = picture.zoom / 100
      if (frame && start && isMarqueeRegion(frame)) {
        addRegion({ x: start.x, y: start.y, width: frame.width / scale, height: frame.height / scale })
        return
      }
      // 主体识别给出的范围是相对图片本身的：按参考图在容器里的显示范围换算。参考图还没有加载完成时不会有识别结果
      const image = loadedImage ? imageDisplayBounds(loadedImage.width, loadedImage.height) : undefined
      const hit = image ? layerAtPoint(editor.layers, pressed.x, pressed.y, image) : undefined
      addRegion(hit ? hit.bounds : regionAtPoint(pressed.x, pressed.y, imageArea()), hit?.layer)
      return
    }
    if (current.kind === "draw") {
      const draft = editor.draft
      setEditor("draft", null)
      // 无效的草稿（只点了一下、矩形太小）不保留，也不进入撤销历史
      if (!draft || !isFinishedDraft(draft, artboardScale())) return
      setEditor({ elements: [...editor.elements, draft], ...commitHistory(editor, snapshot()) })
      return
    }
    // 调整主体物的位置或大小：确实有变化才记入撤销历史，并更新它在输入框里的缩略图（来自导出的图片）。
    // 主体物的范围在拖动过程中已经实时更新，所以撤销记录里保存的是这次操作开始时的范围
    if (current.kind === "region-move" || current.kind === "region-resize") {
      const origin = current.origin
      const region = editor.regions.find((item) => item.id === current.id)
      // 悬浮状态保持不变：松开鼠标时指针仍在框上，下一次移动鼠标时重新判断
      if (region && (region.x !== origin.x || region.y !== origin.y || region.width !== origin.width || region.height !== origin.height)) {
        setEditor({
          regions: editor.regions.map((item) => (item.id === region.id ? { ...item, thumb: regionImage(region, 96) } : item)),
          ...commitHistory(editor, { elements: editor.elements, regions: editor.regions.map((item) => (item.id === region.id ? origin : item)) }),
        })
      }
      return
    }
    // 橡皮擦：封存这次的擦除轨迹
    if (current.kind === "erase") setEditor("elements", sealErases(editor.elements))
    // 内容有变化才记录到撤销历史（编辑前的元素是按下时记下的，主体物在这次操作里不会变）
    if (editor.elements !== current.snapshot) setEditor(commitHistory(editor, { elements: current.snapshot, regions: editor.regions }))
  }

  // ===== 矩形框选的主体物 =====

  // 显示一条即时提示，片刻后自动消失
  function showNotice(message: string) {
    clearTimeout(noticeTimer)
    setEditor("notice", message)
    noticeTimer = setTimeout(() => setEditor("notice", null), 2000)
  }

  // 显示一条浮动提示（与上传图片的提示相同样式）：片刻后自动消失。
  // 每次都整条替换提示记录（不用 setEditor 合并到原有的记录上）：提示条随之重新创建，再次提示时重新播放出现动画
  function showToast(message: string) {
    clearTimeout(toastTimer)
    setEditor(produce((state) => {
      state.toast = { message, key: Date.now() }
    }))
    toastTimer = setTimeout(() => setEditor("toast", null), 3000)
  }

  // 浮动提示的位置：窗口高度足够时显示在弹框的正上方（与弹框顶边的距离是 40px）；窗口高度较小、弹框上方放不下时
  // 改到弹框内部，显示在画布容器的顶部居中。提示条渲染完成后才能量到它的高度，所以等这一次渲染结束再测量
  createEffect(
    on(() => editor.toast, (toast) => {
      if (!toast) return
      queueMicrotask(() => {
        const dialog = closeRef?.closest(".studio-doodle-edit-dialog")
        const shell = dialog?.parentElement
        const overlay = shell?.parentElement
        const stage = canvasRef?.closest(".studio-doodle-edit-stage")
        const element = toastRef
        if (!dialog || !shell || !overlay || !stage || !element || !editor.toast) return
        // 弹框顶边到遮罩顶边的距离放不下提示条（它与弹框顶边相距 40px，上面再留 8px）时，认为高度不够
        const inside = dialog.getBoundingClientRect().top - overlay.getBoundingClientRect().top < 40 + element.offsetHeight + 8
        setEditor({
          toastInside: inside,
          toastTop: inside ? stage.getBoundingClientRect().top - shell.getBoundingClientRect().top + 12 : 0,
        })
      })
    }),
  )

  // 加入一个框选的主体物：按框选的顺序排进输入框，并记入撤销历史；数量达到上限时不再加入并提示。
  // recognized 是主体识别给出的主体（点选时点到了它）：缩略图用它的透明底图片，并记下它的名称；
  // 手动框选的没有，缩略图从编辑后的图片上截取
  function addRegion(bounds: Bounds, recognized?: DoodleLayer) {
    if (editor.regions.length >= REGION_LIMIT) {
      showToast("框选数量已到上限，请删除后继续框选")
      return
    }
    setEditor({
      regions: [...editor.regions, createRegion(bounds, recognized?.image ?? regionImage(bounds, 96), recognized?.name)],
      ...commitHistory(editor, snapshot()),
    })
  }

  // 主体识别：把原图交给页面去识别。切到矩形框选工具时自动开始，只识别一次；
  // 识别期间显示提示；识别失败时不提示（只是收起提示，之后仍可以手动框选），没有识别到主体时提示后同样可以手动框选
  function recognize() {
    if (!props.onRecognize || editor.recognition !== "idle") return
    clearTimeout(noticeTimer)
    setEditor({ recognition: "running", notice: "主体识别中…" })
    props.onRecognize({ image: props.image.dataUrl, resolution: editor.resolution }).then(
      (layers) => setEditor({ recognition: "done", layers, notice: layers.length > 0 ? null : "未检测到主体" }),
      () => setEditor({ recognition: "failed", notice: null }),
    )
  }

  createEffect(
    on(() => editor.tool, (tool) => {
      if (tool === "rect-select") void recognize()
    }),
  )

  // 删除一个框选的主体物（记入撤销历史）：其余的序号按顺序自动更新。
  // source 是删除的方式：chip 点输入框里标记上的删除按钮，canvas 点画布上的删除图标（埋点用）
  function removeRegion(id: string, source: "chip" | "canvas") {
    tracker.interaction({ module: "studio", name: "doodle-edit-region-remove", extend: JSON.stringify({ source, regions: editor.regions.length - 1 }) })
    setEditor({ regions: editor.regions.filter((region) => region.id !== id), ...commitHistory(editor, snapshot()) })
    if (editor.hoveredRegion === id) setEditor("hoveredRegion", null)
  }

  // 拖动调整一个主体物的位置或大小时更新它的框选范围。每个鼠标移动事件都会调用，
  // 所以只更新范围和重画画布；输入框里的缩略图在松开鼠标后再更新（见 handleLostPointerCapture）
  function updateRegion(id: string, bounds: Bounds) {
    setEditor("regions", editor.regions.map((region) => (region.id === id ? { ...region, ...bounds } : region)))
  }

  // 主体物在输入框里的名称：按框选的顺序是「主体1」「主体2」…
  const regionName = (index: number) => `主体${index + 1}`

  // 输入框里的内容转成文字：输入的文字原样保留，主体物的标记写成 @主体N（与会话输入框里 @ 参考图的写法一致）
  function promptText() {
    let result = ""
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.textContent ?? ""
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const item = node as HTMLElement
      if (item.classList.contains(REGION_CHIP_CLASS)) result += `@${item.dataset.regionName ?? ""}`
      else if (item.tagName === "BR") result += "\n"
      else Array.from(item.childNodes).forEach(walk)
    }
    if (promptRef) Array.from(promptRef.childNodes).forEach(walk)
    return result.replace(/\u200B/g, "")
  }

  // 浏览器在 contenteditable 里删除内容后，会在行首或行尾留下占位的换行（<br>）。
  // 行首的占位会空出一行；行尾单独的占位在后面追加主体物标记时会变成真正的换行，输入框看起来多了一行。
  // 去掉这些占位换行；用户按 Shift+Enter 换行时行尾会有两个连续的 <br>，不能去掉
  function clearPromptPlaceholders(element: HTMLElement, beforeInsert = false) {
    let cleared = false
    const meaningful = (node: Node | null, direction: "nextSibling" | "previousSibling") => {
      let current = node
      while (current && current.nodeType === Node.TEXT_NODE && !(current.textContent ?? "").replace(/\u200B/g, "")) current = current[direction]
      return current
    }
    const isBreak = (node: Node | null): node is HTMLElement => node?.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR"
    const first = meaningful(element.firstChild, "nextSibling")
    if (isBreak(first)) {
      first!.remove()
      cleared = true
    }
    // 插入标记前，行尾的 <br> 是浏览器留下的占位（用户换行时后面还会多一个占位的 <br>，只去掉最后这一个）
    const last = meaningful(element.lastChild, "previousSibling")
    if (isBreak(last) && (beforeInsert || !isBreak(meaningful(last!.previousSibling, "previousSibling")))) {
      last!.remove()
      cleared = true
    }
    return cleared
  }

  // 输入框的内容变化时同步状态。用退格删掉了某个主体物的标记时，这个主体物也一并删除（记入撤销历史，可以撤销）。
  // 每次获得焦点后第一次输入内容时上报埋点（不逐个按键上报，避免每输入一个字就发一次请求）
  function syncPrompt() {
    const element = promptRef
    if (element) clearPromptPlaceholders(element)
    const remaining = editor.regions.filter((region) => element?.querySelector(`.${REGION_CHIP_CLASS}[data-region-id="${region.id}"]`))
    if (element && remaining.length !== editor.regions.length) {
      tracker.interaction({ module: "studio", name: "doodle-edit-region-remove", extend: JSON.stringify({ source: "backspace", regions: remaining.length }) })
      setEditor({ regions: remaining, ...commitHistory(editor, snapshot()) })
    }
    if (!promptInputTracked) {
      promptInputTracked = true
      tracker.interaction({ module: "studio", name: "doodle-edit-prompt-input" })
    }
    fitPromptHeight()
    setEditor("prompt", promptText())
  }

  // 单行排列时输入框的宽度：由 CSS 网格布局决定（右侧控件占实际需要的宽度，见 .studio-doodle-edit-prompt-row.single）。
  // 暂时把行切到单行排列量出控件的宽度，再算输入框剩下的宽度；量完立即还原，不会显示出来
  function singlePromptWidth(row: HTMLDivElement | null, fallback: number) {
    const controls = row?.querySelector<HTMLElement>(".studio-doodle-edit-prompt-controls")
    if (!row || !controls) return fallback
    const wasSingle = row.classList.contains("single")
    row.classList.add("single")
    const width = row.clientWidth - controls.getBoundingClientRect().width - PROMPT_CONTROLS_GAP
    if (!wasSingle) row.classList.remove("single")
    return Math.max(0, width)
  }

  // 输入框高度跟随内容行数（contenteditable 不支持 field-sizing）：高度 = 内容行数 × 行高，
  // 最多 3 行（超出由 max-height 限制并滚动，滚动条隐藏）；每次变化后回到顶部，
  // 始终完整显示前 3 行（浏览器会把光标所在行自动滚进视野，输入时必然触发）。
  // 行容器在单行时上下各多 12px、超过 1 行后多出的高度由输入框自身承载。
  // 是否超过一行，按「单行排列时输入框的宽度」来量：单行排列时右侧要放分辨率下拉和发送按钮，输入框比多行时窄。
  // 在这个宽度下放得下才是单行；放不下就按多行排列（输入框占满整行，控件在下方）。多行时输入框更宽，文字可能又排得成一行，
  // 但只要在单行排列的宽度下放不下，就保持多行。这样输入到换行的边界时，排列不会在单行和多行之间来回跳动
  function fitPromptHeight() {
    const element = promptRef
    if (!element) return
    // 行高从样式读取（与 CSS 里的 --prompt-line-height 一致）
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 32
    const rowWidth = promptRowRef?.clientWidth ?? element.clientWidth
    // 先不限高，按给定的宽度测出内容需要几行（向上取整，避免半行被裁）。测量是同步完成的，改过的宽度不会显示出来
    const measure = (width: number) => {
      element.style.width = `${width}px`
      return Math.ceil(element.scrollHeight / lineHeight)
    }
    element.style.height = "auto"
    // 单行排列时输入框的宽度：行的宽度减去右侧控件占的宽度和两者之间的间距
    const single = measure(singlePromptWidth(promptRowRef ?? null, rowWidth)) <= 1
    // 多行排列时输入框占满整行，行数按整行的宽度计算
    const rows = single ? 1 : Math.min(3, Math.max(1, measure(rowWidth)))
    element.style.width = ""
    element.style.height = `${rows * lineHeight}px`
    element.scrollTop = 0
    if (editor.promptSingle !== single) setEditor("promptSingle", single)
    if (editor.promptRows !== rows) setEditor("promptRows", rows)
  }

  // 主体物在输入框里的标记：缩略图 + 框选工具的图标 + 序号（各项之间间距 4px），不能被编辑；
  // 鼠标悬浮时画布上对应的框加粗，右上角出现删除图标
  function createRegionChip(region: DoodleRegion) {
    const chip = document.createElement("span")
    chip.className = `studio-composer-at-chip ${REGION_CHIP_CLASS}`
    chip.setAttribute("contenteditable", "false")
    chip.dataset.regionId = region.id
    const image = document.createElement("img")
    image.src = region.thumb
    image.alt = ""
    image.draggable = false
    chip.appendChild(image)
    const icon = document.createElement("img")
    icon.src = aidAreaPng
    icon.alt = ""
    icon.draggable = false
    icon.className = "studio-doodle-edit-region-icon"
    chip.appendChild(icon)
    const label = document.createElement("span")
    label.className = "studio-composer-at-chip-name"
    chip.appendChild(label)
    const remove = document.createElement("button")
    remove.type = "button"
    remove.className = "studio-doodle-edit-region-remove"
    remove.title = "删除"
    remove.innerHTML = `<img src="${REGION_DELETE_ICON}" class="studio-doodle-edit-region-remove-icon" alt="" />`
    // 标记在可编辑区域里：点击删除图标时不能让光标落进输入框或改动里面的内容
    remove.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      removeRegion(region.id, "chip")
    })
    chip.appendChild(remove)
    return chip
  }

  // 让输入框里的主体物标记与框选列表保持一致：新框选的在内容末尾加上标记，光标跟到标记后面（接着输入的文字排在它后面）；
  // 序号按框选的顺序更新；被删除的（包括在输入框里用退格删掉的）移除标记。
  // 输入框里的文字由浏览器管理，所以标记直接操作 DOM，不交给组件渲染
  createEffect(
    on(() => editor.regions, (regions) => {
      const element = promptRef
      if (!element) return
      let cleared = clearPromptPlaceholders(element)
      const count = element.childElementCount
      const chips = new Map(Array.from(element.querySelectorAll<HTMLElement>(`.${REGION_CHIP_CLASS}`)).map((chip) => [chip.dataset.regionId ?? "", chip]))
      for (const [id, chip] of chips) {
        if (regions.some((region) => region.id === id)) continue
        chip.remove()
        chips.delete(id)
      }
      regions.forEach((region, index) => {
        const name = regionName(index)
        const chip = chips.get(region.id) ?? createRegionChip(region)
        chip.dataset.regionName = name
        chip.setAttribute("aria-label", name)
        // 鼠标悬浮在标记上时显示主体的名称（主体识别给出的）
        chip.title = region.name ?? ""
        chip.querySelector(".studio-composer-at-chip-name")!.textContent = String(index + 1)
        chip.querySelector("button")!.setAttribute("aria-label", `删除${name}`)
        // 主体物的位置或大小被调整后缩略图会跟着变化
        const image = chip.querySelector("img")!
        if (image.getAttribute("src") !== region.thumb) image.src = region.thumb
        if (chip.isConnected) return
        element.focus()
        if (clearPromptPlaceholders(element, true)) cleared = true
        const range = document.createRange()
        range.selectNodeContents(element)
        range.collapse(false)
        range.insertNode(chip)
        const tail = document.createTextNode("\u200B")
        chip.after(tail)
        const selection = window.getSelection()
        if (!selection) return
        selection.removeAllRanges()
        const after = document.createRange()
        after.setStartAfter(tail)
        after.collapse(true)
        selection.addRange(after)
      })
      // 标记增减后内容的行数可能变化，输入框的高度跟着调整（拖动调整主体物时范围不断变化，
      // 但标记没有增减，这时不必重新计算高度，保证拖动流畅）
      if (cleared || element.childElementCount !== count) fitPromptHeight()
      setEditor("prompt", promptText())
    }),
  )

  // 原图保持宽高比显示在图片容器的中央。这里算出导出画布上「图片容器左上角」的位置和每个内容像素对应的导出画布像素数
  function imageTransform() {
    if (!loadedImage) {
      const fallback = baseLayer.width / CANVAS.width
      return { left: ((CANVAS.width - IMAGE_CONTAINER.width) / 2) * fallback, top: ((CANVAS.height - IMAGE_CONTAINER.height) / 2) * fallback, scale: fallback }
    }
    const painted = fitImageSize(loadedImage.width, loadedImage.height)
    const scale = loadedImage.naturalWidth / painted.width
    return { left: ((painted.width - IMAGE_CONTAINER.width) / 2) * scale, top: ((painted.height - IMAGE_CONTAINER.height) / 2) * scale, scale }
  }

  // 导出画布：参考图保持原始终分辨率，上面画着全部涂鸦内容；原图之外的部分不导出。
  // 导出成 JPEG 时透明处会是黑色，所以先铺一层白色；原图是 PNG 时保持透明
  function exportCanvas() {
    if (!loadedImage) return baseLayer
    const output = document.createElement("canvas")
    output.width = loadedImage.naturalWidth
    output.height = loadedImage.naturalHeight
    const context = output.getContext("2d")
    if (!context) return output
    if (!exportsPng()) {
      context.fillStyle = "#ffffff"
      context.fillRect(0, 0, output.width, output.height)
    }
    context.drawImage(loadedImage, 0, 0, output.width, output.height)
    const transform = imageTransform()
    context.save()
    context.translate(transform.left, transform.top)
    context.scale(transform.scale, transform.scale)
    context.beginPath()
    const area = imageArea()
    context.rect(area.x, area.y, area.width, area.height)
    context.clip()
    editor.elements.forEach((element) => drawElement(context, element))
    context.restore()
    return output
  }

  const exportsPng = () => props.image.mime === "image/png"

  // 发给后端的参考图：在涂鸦后的导出画布上把框选的主体物用蓝色框线画出来（只画框线，不画序号标签、角点和删除图标）。
  // 框选范围是内容坐标，按导出画布的像素换算并限制在原图之内；返回新的画布，不修改传入的 source，
  // 这样主体物的缩略图仍从没有框线的 source 上截取
  function withRegionBoxes(source: HTMLCanvasElement) {
    if (editor.regions.length === 0) return source
    const output = document.createElement("canvas")
    output.width = source.width
    output.height = source.height
    const outputContext = output.getContext("2d")
    if (!outputContext) return source
    outputContext.drawImage(source, 0, 0)
    outputContext.strokeStyle = REGION_COLOR
    outputContext.lineWidth = Math.max(2, Math.round(Math.min(source.width, source.height) * 0.004))
    for (const region of editor.regions) {
      const { left, top, width, height } = regionPixels(region, source)
      if (width <= 0 || height <= 0) continue
      // 框线完整画在框选范围之内，贴着图片边缘时不会被裁掉一半
      const inset = Math.min(outputContext.lineWidth / 2, width / 2, height / 2)
      outputContext.strokeRect(left + inset, top + inset, width - inset * 2, height - inset * 2)
    }
    return output
  }

  // 一块主体物在导出画布上的范围（像素），限制在原图之内。
  // source 是导出画布：生成它要在原图的分辨率上重新绘制整张图，连续截取多个主体物时由调用方生成一次后传入
  function regionPixels(bounds: Bounds, source: HTMLCanvasElement = exportCanvas()) {
    const transform = imageTransform()
    const left = Math.max(0, transform.left + bounds.x * transform.scale)
    const top = Math.max(0, transform.top + bounds.y * transform.scale)
    const right = Math.min(source.width, transform.left + (bounds.x + bounds.width) * transform.scale)
    const bottom = Math.min(source.height, transform.top + (bounds.y + bounds.height) * transform.scale)
    return { source, left, top, width: right - left, height: bottom - top }
  }

  // 截取一块主体物的图片（来自导出画布，所以包含涂鸦内容），最长边不超过 maxSide。source 是导出画布，见 regionPixels
  function regionImage(bounds: Bounds, maxSide: number, source: HTMLCanvasElement = exportCanvas()) {
    const { left, top, width, height } = regionPixels(bounds, source)
    if (width < 1 || height < 1) return ""
    const ratio = Math.min(1, maxSide / Math.max(width, height))
    const crop = document.createElement("canvas")
    crop.width = Math.max(1, Math.round(width * ratio))
    crop.height = Math.max(1, Math.round(height * ratio))
    crop.getContext("2d")?.drawImage(source, left, top, width, height, 0, 0, crop.width, crop.height)
    return crop.toDataURL("image/png")
  }

  // 切换分辨率：按当前宽高比（选了自定义尺寸时取宽高比最接近的预设比例）把图片设置的宽高同步为
  // 对应分辨率 + 宽高比的尺寸，并切回预设比例
  function selectResolution(value: string) {
    const aspectRatio = editor.imageIsCustom
      ? closestDoodleAspectRatio(editor.imageWidth, editor.imageHeight, editor.imageAspectRatio)
      : editor.imageAspectRatio
    const size = getStudioDoodleResolutionSize(value, aspectRatio)
    setEditor({
      resolution: value,
      ...(size
        ? { imageAspectRatio: aspectRatio, imageIsCustom: false, imageWidth: size.width, imageHeight: size.height }
        : {}),
    })
  }

  // 发送：把编辑后的整张图片、要修改的内容（其中的主体物写成 @主体N）、生成分辨率和框选的主体物交给页面去发送，然后关闭弹框
  // trigger 是发送的方式：button 是点击发送按钮，enter 是在输入框里按回车（埋点用）
  function send(trigger: "button" | "enter") {
    if (props.busy || sent) return
    // 画布上的图片（图层分离拆出的图层）还没加载完：现在导出的图片会缺少它们，提示稍后再发送
    if (editor.loadingImages > 0) {
      showNotice("图片加载中，请稍后再发送")
      return
    }
    // 正在输入文字时点击发送：先结束文字编辑，这样正在输入的文字也会出现在导出的图片里
    if (editor.editingTextId) commitText(textAreaRef?.value ?? "")
    const prompt = promptText().trim()
    // 除了主体物的标记之外没有输入要修改的内容：提示用户输入，不发送
    if (!prompt.replace(/@主体\d+/g, "").trim()) {
      showNotice("请输入需要修改的内容")
      promptRef?.focus()
      return
    }
    if (!props.onSend) return
    sent = true
    // 输出图片的像素宽高：选了预设比例时取当前分辨率与比例对应的尺寸（与图片设置里显示的宽高一致），
    // 选了自定义尺寸时取填写的宽高
    const presetSize = !editor.imageIsCustom ? getStudioDoodleResolutionSize(editor.resolution, editor.imageAspectRatio) : undefined
    const outputSize = presetSize ?? { width: editor.imageWidth, height: editor.imageHeight }
    // 导出画布只生成一次：下面截取各个主体物的图片时都从没有框线的它上面截取，发给后端的参考图则另外画上框选框
    const source = exportCanvas()
    const referenceImage = withRegionBoxes(source)
    tracker.interaction({ module: "studio", name: "doodle-edit-send", extend: JSON.stringify({ trigger, regions: editor.regions.length }) })
    // 每块主体物：序号从 1 开始，名称是「主体N」；位置是相对整张图片的比例
    const regions = editor.regions.map((region, index) => {
      const pixels = regionPixels(region, source)
      const x = Math.max(0, Math.min(1, pixels.left / source.width))
      const y = Math.max(0, Math.min(1, pixels.top / source.height))
      return {
        index: index + 1,
        name: regionName(index),
        x,
        y,
        width: Math.max(0, Math.min(1, (pixels.left + pixels.width) / source.width) - x),
        height: Math.max(0, Math.min(1, (pixels.top + pixels.height) / source.height) - y),
        image: regionImage(region, 512, source),
      }
    })
    props.onSend({
      prompt,
      editPrompt: interactiveEditPrompt(prompt, regions),
      resolution: editor.resolution,
      count: editor.imageCount,
      aspectRatio: editor.imageAspectRatio,
      isCustom: editor.imageIsCustom,
      width: outputSize.width,
      height: outputSize.height,
      image: referenceImage.toDataURL(exportsPng() ? "image/png" : "image/jpeg", 0.92),
      // 发送前的完整状态：页面把它随生成记录保存，点击「重新编辑」时用它恢复弹框
      state: {
        version: DOODLE_EDIT_STATE_VERSION,
        image: props.image.dataUrl,
        elements: editor.elements,
        regions: editor.regions.map(({ x, y, width, height, name }) => ({ x, y, width, height, ...(name ? { name } : {}) })),
        prompt,
        resolution: editor.resolution,
        aspectRatio: editor.imageAspectRatio,
        count: editor.imageCount,
        isCustom: editor.imageIsCustom,
        width: outputSize.width,
        height: outputSize.height,
        // 图片在画布上的位置和缩放
        x: picture.x,
        y: picture.y,
        zoom: picture.zoom,
      },
      regions,
    })
    props.onClose()
  }

  // 画出框选的主体物：蓝色细线框，四个角上各有一个小方块，框的上方是它的标签（框选工具的图标 + 序号），标签始终显示。
  // 鼠标悬浮在标签（图标加序号的蓝色区块）上时，标签的右上角出现删除图标；框的线条不变（始终是细线）
  function drawRegions(context: CanvasRenderingContext2D) {
    editor.regions.forEach((region, index) => {
      const { left, top, right, bottom } = regionFrame(region)
      // 删除图标压在标签的右上角，鼠标悬浮时出现；触屏上没有悬浮，始终显示
      const hovered = region.id === editor.hoveredRegion || NO_HOVER
      context.strokeStyle = REGION_COLOR
      context.lineWidth = 1
      context.setLineDash([])
      context.strokeRect(left + 0.5, top + 0.5, right - left, bottom - top)
      // 四个角上的小方块：6×6，白色填充、蓝色描边，中心落在框的角上
      context.lineWidth = 1
      for (const [x, y] of [
        [left, top],
        [right, top],
        [left, bottom],
        [right, bottom],
      ]) {
        context.fillStyle = "#ffffff"
        context.fillRect(x - 3, y - 3, 6, 6)
        context.strokeRect(x - 2.5, y - 2.5, 5, 5)
      }
      // 标签在框的上方（与框左边对齐，距框的顶边 4px）；框紧贴图片容器的顶边、上面放不下时，标签画在框内的左上角。
      // 标签是蓝色的圆角底（圆角 4px），里面是白色的图标和白色的序号
      const label = regionLabelRect(region)
      context.fillStyle = REGION_COLOR
      context.beginPath()
      if (typeof context.roundRect === "function") context.roundRect(label.x, label.y, label.width, label.height, REGION_LABEL.radius)
      else context.rect(label.x, label.y, label.width, label.height)
      context.fill()
      if (regionIcon) context.drawImage(regionIcon, label.x + REGION_LABEL.iconX, label.y + REGION_LABEL.iconY, REGION_LABEL.icon, REGION_LABEL.icon)
      context.fillStyle = "#ffffff"
      context.font = "600 12px sans-serif"
      context.textAlign = "center"
      context.textBaseline = "middle"
      context.fillText(String(index + 1), label.x + REGION_LABEL.textX, label.y + REGION_LABEL.textY)
      // 删除图标压在标签的右上角，鼠标悬浮时出现
      if (hovered && deleteIcon) {
        context.drawImage(deleteIcon, label.x + REGION_LABEL.removeX, label.y + REGION_LABEL.removeY, REGION_LABEL.remove, REGION_LABEL.remove)
      }
    })
  }

  // 新建一个空文本框并进入编辑；新文字处于选中状态，结束编辑后仍然选中（与参考编辑器一致）。
  // 文本框不能超出原图（图片容器）的显示范围：点在靠近边缘的位置时，往左或往上移，让整个文本框留在图片里
  function startText(point: Point) {
    const area = imageArea()
    const x = Math.max(area.x, Math.min(area.x + Math.max(0, area.width - DOODLE_DEFAULTS.textBoxWidth), point.x))
    const y = Math.max(area.y, Math.min(area.y + Math.max(0, area.height - DOODLE_DEFAULTS.textBoxHeight), point.y))
    const element = createText(x, y, editor.activeColor)
    textOrigin = [...editor.elements]
    setEditor({ elements: [...editor.elements, element], editingTextId: element.id, selected: [element.id] })
  }

  // 按文字的字号测量内容的宽高
  function textSize(element: DoodleText, value: string) {
    const lines = value.split("\n")
    const context = canvasRef.getContext("2d")
    // 测量不到文字宽度时（没有画布环境）按每个字一个字号估算
    const width = context && (context.font = `${element.fontSize}px sans-serif`) ? Math.max(...lines.map((line) => context.measureText(line).width)) : value.length * element.fontSize
    return { width, height: lines.length * element.fontSize * DOODLE_DEFAULTS.textLineHeight }
  }

  // 文字的范围限制在原图（图片容器）的显示范围内：文字变宽或变高后不会超出图片
  function textBounds(element: DoodleText, value: string) {
    return clampBounds({ x: element.x, y: element.y, ...textSize(element, value) }, imageArea())
  }

  // 输入框里的内容同步到正在编辑的文字上：只更新文字的属性，元素本身保持不变，输入框不会被重建
  function syncText(value: string, id: string) {
    if (editor.editingTextId !== id) return
    const index = editor.elements.findIndex((item) => item.id === id)
    const element = editor.elements[index]
    if (index < 0 || element?.type !== "text" || element.text === value) return
    const origin = textOrigin
    textOrigin = undefined
    const bounds = textBounds(element, value)
    setEditor("elements", index, () => ({ text: value, width: bounds.width, height: bounds.height }))
    // 第一次修改时把进入编辑前的状态记入撤销历史（与参考编辑器一致），之后的修改不再记录
    if (origin) setEditor(commitHistory(editor, { elements: origin, regions: editor.regions }))
    // 文字变大或变小后，选中框要跟着走
    draw()
  }

  // 结束文字编辑：有内容时保留，内容为空时移除文本框。
  // 只提交仍在编辑的那个文字（编辑状态可能已被随后的操作替换）
  function commitText(value: string, id: string | null = editor.editingTextId) {
    if (!id || editor.editingTextId !== id) return
    const element = editor.elements.find((item): item is DoodleText => item.id === id && item.type === "text")
    const origin = textOrigin
    textOrigin = undefined
    setEditor("editingTextId", null)
    if (!element) return
    // 文字留在原来的层级（与参考编辑器一致），内容为空时移除
    setEditor({
      elements: value.trim() ? editor.elements.map((item) => (item.id === element.id ? { ...element, text: value, ...textBounds(element, value) } : item)) : editor.elements.filter((item) => item.id !== element.id),
    })
    // 有内容时文字保持选中；内容为空被移除时，它不再被选中
    if (!value.trim()) setEditor("selected", editor.selected.filter((selected) => selected !== element.id))
    // 输入过程中第一次修改已经记入撤销历史；这里只补记没有同步过、但内容确实变了的情况
    const original = origin?.find((item): item is DoodleText => item.id === element.id && item.type === "text")
    if (origin && (original ? original.text !== value : !!value.trim())) setEditor(commitHistory(editor, { elements: origin, regions: editor.regions }))
  }

  function chooseTool(tool: DoodleTool) {
    // 正在输入文字时点击了工具图标（与方舟一致，包括再次点击文字工具）：先结束文字编辑，输入的文字保留在画布上，输入框随之消失
    if (editor.editingTextId) commitText(textAreaRef?.value ?? "")
    // 粗细调节面板只在对应的工具被选中时保持展开，切换到其他工具时收起。
    // 切换到选择工具时保留当前选中的元素（与参考编辑器一致）；切换到文字、矩形工具时，如果选中的正是这类元素，
    // 也保留选中，这样打开颜色面板后选择的颜色会应用到已选中的文字或矩形上；切换到其他工具时取消选中
    const hasSelected = (type: "text" | "rect") => editor.elements.some((element) => element.type === type && editor.selected.includes(element.id))
    const keepSelection = tool === "select" || ((tool === "text" || tool === "rect") && hasSelected(tool))
    setEditor({
      tool,
      selected: keepSelection ? editor.selected : [],
      marquee: null,
      brushMenu: tool === "brush" && editor.brushMenu,
      eraserMenu: tool === "eraser" && editor.eraserMenu,
      textMenu: tool === "text" && editor.textMenu,
      rectMenu: tool === "rect" && editor.rectMenu,
    })
  }

  // 选中的某类元素（文字或矩形）使用的颜色；没有选中这类元素时显示当前选中的颜色
  function selectedColor(type: "text" | "rect") {
    const element = editor.elements.find((item) => item.type === type && editor.selected.includes(item.id))
    return element && element.type === type ? element.color : editor.activeColor
  }

  // 选择颜色：除了作为之后新建内容的颜色，也修改画布上已选中的同类元素（文字或矩形）的颜色，并记入撤销历史
  function applyColor(type: "text" | "rect", color: string) {
    const ids = editor.elements.filter((element) => element.type === type && editor.selected.includes(element.id)).map((element) => element.id)
    const previous = snapshot()
    const elements = editor.elements.map((element) => (ids.includes(element.id) && element.type === type && element.color !== color ? { ...element, color } : element))
    if (elements.every((element, index) => element === editor.elements[index])) {
      setEditor("activeColor", color)
      return
    }
    setEditor({ activeColor: color, elements, ...commitHistory(editor, previous) })
  }

  // 删除画布上选中的元素，并记入撤销历史；没有选中元素时返回 false
  function deleteSelected() {
    if (editor.editingTextId || editor.selected.length === 0) return false
    const ids = new Set(editor.selected)
    if (!editor.elements.some((element) => ids.has(element.id))) return false
    setEditor({
      elements: editor.elements.filter((element) => !ids.has(element.id)),
      selected: [],
      ...commitHistory(editor, snapshot()),
    })
    return true
  }

  // 撤销或重做之后，仍然存在的元素保持选中（与参考编辑器一致）
  // 当前画布上的内容（涂鸦的元素和框选的主体物），记入撤销记录时保存的是编辑前的这份内容
  function snapshot(): DoodleSnapshot {
    return { elements: editor.elements, regions: editor.regions }
  }

  function selectedAfter(elements: DoodleElement[]) {
    return editor.selected.filter((id) => elements.some((element) => element.id === id))
  }

  // 撤销、重做：在记录的画布内容（涂鸦的元素和框选的主体物）之间切换。
  // 撤销、重做之后，仍然存在的元素保持选中；输入框里的主体物标记随之增减
  function undo() {
    const result = undoHistory(editor, snapshot())
    if (result) setEditor({ ...result.history, ...result.snapshot, selected: selectedAfter(result.snapshot.elements) })
  }

  function redo() {
    const result = redoHistory(editor, snapshot())
    if (result) setEditor({ ...result.history, ...result.snapshot, selected: selectedAfter(result.snapshot.elements) })
  }

  // 上传图片：作为新元素完整显示在图片容器中央，可以和涂鸦内容一起缩放、拖动
  function handleFileChange(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ""
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const image = new Image()
      image.onload = () => {
        const { width, height, x, y } = fitUploadedImage(image.width, image.height, artboardScale(), imageArea())
        const element: DoodleElement = { id: createElementId(), type: "image", src: String(reader.result), x, y, width, height }
        uploadedImages.set(element.src, image)
        // 上传后切换到选择工具，并让图片处于选中状态：显示选中框和缩放手柄，可以直接拖动、缩放。
        // 选中框和手柄只在选择工具下显示；在笔触、矩形框选等工具下按在图片上是画一笔或开始框选，无法移动它
        setEditor({
          tool: "select",
          marquee: null,
          brushMenu: false,
          eraserMenu: false,
          textMenu: false,
          rectMenu: false,
          elements: [...editor.elements, element],
          ...commitHistory(editor, snapshot()),
          selected: [element.id],
        })
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  }

  // 关闭弹框：画布上有涂鸦内容或框选的主体物时先提示（与参考编辑器一致），都没有时直接关闭
  function requestClose() {
    // 收起打开的调节面板：提示弹出后它不应该还露在上面
    setEditor({ brushMenu: false, eraserMenu: false, textMenu: false, rectMenu: false })
    if (editor.elements.length === 0 && editor.regions.length === 0) {
      props.onClose()
      return
    }
    setEditor("confirmClose", true)
  }

  // 退出提示里的按键：Esc 取消；Tab 在按钮之间循环
  function handleConfirmKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setEditor("confirmClose", false)
      return
    }
    if (event.key !== "Tab") return
    const buttons = Array.from(confirmRef.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
    const first = buttons[0]
    const last = buttons.at(-1)
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
      return
    }
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  function handleKeyDown(event: KeyboardEvent) {
    // 正在拖动时按 Esc 不关闭弹框（与参考编辑器一致，拖动继续）
    if (event.key !== "Escape" || gesture) return
    event.preventDefault()
    event.stopPropagation()
    requestClose()
  }

  // 参考图在画布上实际占据的尺寸：不超过图片容器的最大宽高 588×500，小图按原图尺寸（见 fitImageSize）
  const paintedImage = () => {
    const size = imageSize()
    return size ? fitImageSize(size.width, size.height) : { width: 0, height: 0 }
  }

  // 叠加在画布上的元素按画布的显示比例缩放：图片容器左上角相对画布左上角的距离
  const containerLeft = () => ((CANVAS.width - IMAGE_CONTAINER.width) / 2) * viewScale()
  const containerTop = () => ((CANVAS.height - IMAGE_CONTAINER.height) / 2) * viewScale()
  // 文字输入框的裁剪范围：原图（图片容器）显示在画布上的范围，同时限制在图片容器内
  const textLayerBounds = () => {
    const container = { x: containerLeft(), y: containerTop(), width: IMAGE_CONTAINER.width * viewScale(), height: IMAGE_CONTAINER.height * viewScale() }
    const displayed = toCanvasBounds(imageArea())
    const image = {
      x: container.x + displayed.x * viewScale(),
      y: container.y + displayed.y * viewScale(),
      width: displayed.width * viewScale(),
      height: displayed.height * viewScale(),
    }
    const left = Math.max(container.x, image.x)
    const top = Math.max(container.y, image.y)
    const right = Math.min(container.x + container.width, image.x + image.width)
    const bottom = Math.min(container.y + container.height, image.y + image.height)
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  }
  // 左侧导航栏高 369、距画布上边和下边各 16：画布的高度放不下它时按比例缩小（最小缩到 0.6）
  const navScale = () => Math.max(0.6, Math.min(1, (viewHeight() - 32) / 369))
  // 缩放控件在画布的下边（高 44、距下边 16），导航栏在左上角：画布高度不足 445 时两者会在左侧重叠，这时把缩放控件移到右下角
  const zoomOnRight = () => viewHeight() < 445

  return (
    <div
      class="studio-doodle-edit-overlay"
      onClick={() => {
        tracker.interaction({ module: "studio", name: "doodle-edit-mask-close" })
        requestClose()
      }}
    >
      {/* 弹框和它的浮动提示放在同一个容器里：提示以弹框为基准，定位在弹框的上方 */}
      <div class="studio-doodle-edit-shell">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-doodle-edit-title"
        class="studio-doodle-edit-dialog"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <header class="studio-doodle-edit-header">
          <h2 id="studio-doodle-edit-title" class="studio-doodle-edit-title">{dialogTitle()}</h2>
          <button
            ref={closeRef}
            type="button"
            class="studio-doodle-edit-close"
            aria-label={`关闭${dialogTitle()}`}
            onClick={() => {
              tracker.interaction({ module: "studio", name: "doodle-edit-close" })
              requestClose()
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </button>
        </header>
        <div class="studio-doodle-edit-body">
          <div class="studio-doodle-edit-stage" classList={{ short: zoomOnRight() }}>
            {/* 参考图占据空间的小方格背景：大小与画布上绘制的参考图一致（最大 588×500，小图按原图尺寸），
                并按画布的显示比例缩放 */}
            <div
              class="studio-doodle-edit-image-container"
              aria-hidden="true"
              style={{ width: `${paintedImage().width * viewScale()}px`, height: `${paintedImage().height * viewScale()}px` }}
            />
            <canvas
              ref={canvasRef}
              class="studio-doodle-edit-canvas"
              aria-label="涂鸦画布"
              style={{ cursor: canvasCursor() }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setEditor({ cursor: "default", inContainer: false, hoveredRegion: null })}
              onLostPointerCapture={handleLostPointerCapture}
              onDblClick={handleDoubleClick}
            />
            {/* 笔触、橡皮擦、文字工具的调节面板以它为基准，在画布底部居中展开 */}
            <span ref={panelAnchorRef} class="studio-doodle-edit-panel-anchor" aria-hidden="true" />
            <Show when={editingText()}>
              {(element) => (
                // 输入框限制在原图（图片容器）显示范围内：超出图片的部分被裁掉，这一层本身不拦截画布上的点击。
                // 位置和大小按画布的显示比例缩放
                <div
                  class="studio-doodle-edit-text-layer"
                  style={{
                    left: `${textLayerBounds().left}px`,
                    top: `${textLayerBounds().top}px`,
                    width: `${textLayerBounds().width}px`,
                    height: `${textLayerBounds().height}px`,
                  }}
                >
                  <textarea
                    ref={(area) => {
                      textAreaRef = area
                      // 输入框里的内容由用户输入决定：创建时填入文字，之后每次输入再同步到元素上
                      area.value = element().text
                      // 点击画布后浏览器会把焦点移走，所以等这次点击处理完再聚焦（与参考编辑器一致）；
                      // 如果立刻聚焦，输入框会马上失去焦点，空白的文字会被移除
                      requestAnimationFrame(() => {
                        if (textAreaRef !== area || !area.isConnected) return
                        area.focus()
                        area.select()
                      })
                    }}
                    class="studio-doodle-edit-text-input"
                    aria-label="编辑文字"
                    // 输入框为空时显示提示文字（与参考编辑器一致）
                    placeholder="输入文字"
                    // 不自动换行（与参考编辑器一致）：长文字让输入框变宽
                    wrap="off"
                    style={{
                      left: `${containerLeft() + toCanvas(element()).x * viewScale() - textLayerBounds().left}px`,
                      top: `${containerTop() + toCanvas(element()).y * viewScale() - textLayerBounds().top}px`,
                      color: element().color,
                      // 文字的大小跟随缩放（图片的缩放和画布的显示比例）
                      "font-size": `${(element().fontSize * picture.zoom * viewScale()) / 100}px`,
                      "line-height": `${(element().fontSize * DOODLE_DEFAULTS.textLineHeight * picture.zoom * viewScale()) / 100}px`,
                    }}
                    onInput={(event) => syncText(event.currentTarget.value, element().id)}
                    onKeyDown={(event) => {
                      // 与参考编辑器一致：回车换行；Ctrl/Cmd + 回车结束编辑；Esc 结束编辑（与失去焦点时相同：内容为空时移除文本框，
                      // 不留下看不见的空文本框）；输入法输入过程中不处理
                      if (event.isComposing) return
                      if (event.key === "Escape") {
                        event.preventDefault()
                        event.stopPropagation()
                        commitText(event.currentTarget.value, element().id)
                        return
                      }
                      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return
                      event.preventDefault()
                      event.stopPropagation()
                      event.currentTarget.blur()
                    }}
                    onBlur={(event) => commitText(event.currentTarget.value, element().id)}
                  />
                </div>
              )}
            </Show>
            <input ref={fileInputRef} class="studio-doodle-edit-file-input" type="file" accept="image/*" aria-label="上传图片" onChange={handleFileChange} />
            <Show when={!props.hideNav}>
              <nav class="studio-doodle-edit-nav" aria-label="涂鸦编辑导航栏" style={{ transform: `scale(${navScale()})`, "transform-origin": "top left" }}>
                <StudioDoodleEditNavItem icon={locationNorthUpRightPng} active={editor.tool === "select"} onClick={() => chooseTool("select")} />
              <StudioDoodleEditNavItem icon={aiAreaPng} tip="矩形框选" active={editor.tool === "rect-select"} onClick={() => chooseTool("rect-select")} />
              {/* 笔触和橡皮擦的粗细面板：样式一致，都带颜色选择 */}
              <StudioDoodleEditToolPopover
                icon={aiHelpWritePng}
                tip="笔触"
                label="笔触粗细"
                size={editor.brushSize}
                onSize={(size) => setEditor("brushSize", size)}
                color={editor.activeColor}
                onColor={(color) => setEditor("activeColor", color)}
                menu={editor.brushMenu}
                onMenu={(open) => setEditor("brushMenu", open)}
                anchorRef={() => panelAnchorRef}
                current={editor.tool === "brush"}
                onSelect={() => chooseTool("brush")}
              />
              <StudioDoodleEditToolPopover
                icon={eraserLinePng}
                tip="橡皮擦"
                label="橡皮擦粗细"
                size={editor.eraserSize}
                onSize={(size) => setEditor("eraserSize", size)}
                color={editor.activeColor}
                onColor={(color) => setEditor("activeColor", color)}
                menu={editor.eraserMenu}
                onMenu={(open) => setEditor("eraserMenu", open)}
                anchorRef={() => panelAnchorRef}
                current={editor.tool === "eraser"}
                onSelect={() => chooseTool("eraser")}
              />
              {/* 文字工具：面板里只有颜色选择，没有粗细滑块 */}
              <StudioDoodleEditToolPopover
                icon={titleCharacterPng}
                tip="文字"
                label="文字颜色"
                color={selectedColor("text")}
                onColor={(color) => applyColor("text", color)}
                menu={editor.textMenu}
                onMenu={(open) => setEditor("textMenu", open)}
                anchorRef={() => panelAnchorRef}
                current={editor.tool === "text"}
                onSelect={() => chooseTool("text")}
              />
              {/* 矩形工具：与文字工具一样，面板里只有颜色选择 */}
              <StudioDoodleEditToolPopover
                icon={squarePng}
                tip="矩形"
                label="矩形颜色"
                color={selectedColor("rect")}
                onColor={(color) => applyColor("rect", color)}
                menu={editor.rectMenu}
                onMenu={(open) => setEditor("rectMenu", open)}
                anchorRef={() => panelAnchorRef}
                current={editor.tool === "rect"}
                onSelect={() => chooseTool("rect")}
              />
              <StudioDoodleEditNavItem icon={uploadPng} onClick={() => fileInputRef.click()} />
                <span class="studio-doodle-edit-nav-divider" aria-hidden="true" />
                <StudioDoodleEditNavItem icon={undoPng} disabled={editor.past.length === 0} onClick={undo} />
                <StudioDoodleEditNavItem icon={redoPng} disabled={editor.future.length === 0} onClick={redo} />
              </nav>
            </Show>
            <div class="studio-doodle-edit-zoom" role="group" aria-label="图片缩放">
              <button
                type="button"
                class="studio-doodle-edit-zoom-button"
                aria-label="缩小图片"
                disabled={picture.zoom <= DOODLE_ZOOM.min}
                onClick={() => setPicture("zoom", Math.max(DOODLE_ZOOM.min, picture.zoom - DOODLE_ZOOM.step))}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3.5 8h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                </svg>
              </button>
              <span class="studio-doodle-edit-zoom-divider" aria-hidden="true" />
              {/* 缩放百分比输入框：可以直接输入整数修改缩放比例，可输入的范围与加减按钮的缩放范围一致 */}
              <span class="studio-doodle-edit-zoom-field">
                <input
                  class="studio-doodle-edit-zoom-input"
                  type="number"
                  inputmode="numeric"
                  min={DOODLE_ZOOM.min}
                  step={DOODLE_ZOOM.step}
                  aria-label="缩放百分比"
                  value={picture.zoom}
                  onInput={(event) => {
                    const value = Number(event.currentTarget.value)
                    if (Number.isInteger(value) && value >= DOODLE_ZOOM.min) setPicture("zoom", value)
                  }}
                  onKeyDown={(event) => {
                    // 回车结束输入
                    if (event.key !== "Enter") return
                    event.preventDefault()
                    event.currentTarget.blur()
                  }}
                  onBlur={(event) => {
                    event.currentTarget.value = String(picture.zoom)
                  }}
                />
                <span class="studio-doodle-edit-zoom-unit" aria-hidden="true">%</span>
              </span>
              <span class="studio-doodle-edit-zoom-divider" aria-hidden="true" />
              <button
                type="button"
                class="studio-doodle-edit-zoom-button"
                aria-label="放大图片"
                onClick={() => setPicture("zoom", picture.zoom + DOODLE_ZOOM.step)}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3.5 8h9M8 3.5v9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                </svg>
              </button>
            </div>
          </div>
          {/* 画布下方的提示词输入框。单行时（行容器带 single）输入框在左，分辨率下拉和发送按钮在右、
              占实际需要的宽度，文字只在输入框里换行；超过一行后输入框占满整行，控件排在输入框的下方，行随内容加高 */}
          <Show when={!props.hidePromptRow}>
          <div ref={promptRowRef} class="studio-doodle-edit-prompt-row" classList={{ single: editor.promptSingle }}>
            {/* 输入框和它的占位提示：占位提示以这一层为基准定位，宽度不会超过输入框 */}
            <div class="studio-doodle-edit-prompt-field">
              {/* 输入框是和会话输入框一样的富文本：框选的主体物以「缩略图 + 序号」的标记形式排在文字当中（见 syncRegionChips） */}
              <div
                ref={promptRef}
                class="studio-doodle-edit-prompt"
                contenteditable
                role="textbox"
                aria-multiline="true"
                aria-label="提示词"
                // 获得焦点时上报埋点，并重新开始统计「本次获得焦点后的第一次输入」
                onFocus={() => {
                  promptInputTracked = false
                  tracker.interaction({ module: "studio", name: "doodle-edit-prompt-focus" })
                }}
                onInput={() => syncPrompt()}
                // 撤销、重做只走编辑器的记录（画布内容和主体物一起撤销、重做，快捷键由弹框统一处理）；
                // 不使用输入框自带的撤销：它不认识主体物标记，会把输入框里的内容弄乱
                onBeforeInput={(event) => {
                  if (event.inputType === "historyUndo" || event.inputType === "historyRedo") event.preventDefault()
                }}
                // 输入法的状态自己记一份：Safari 在输入法确认候选词的那一下回车之前就已经结束了输入过程（isComposing 为 false），
                // 只看 isComposing 会把确认候选词的回车当成发送。输入结束后稍等片刻再清除，这一下回车仍按输入过程中处理
                onCompositionStart={() => {
                  clearTimeout(compositionEndTimer)
                  composing = true
                }}
                onCompositionEnd={() => {
                  compositionEndTimer = setTimeout(() => (composing = false), 20)
                }}
                onKeyDown={(event) => {
                  // 回车发送（与点击发送按钮相同），不换行。输入法输入过程中按回车是在确认输入的内容，不处理。
                  // Shift + 回车换行。keyCode 为 229 的按键是输入法处理中的按键
                  if (event.isComposing || composing || event.keyCode === 229 || event.key !== "Enter") return
                  if (event.shiftKey) {
                    tracker.interaction({ module: "studio", name: "doodle-edit-prompt-line-break" })
                    return
                  }
                  event.preventDefault()
                  send("enter")
                }}
                // 只粘贴文字：图片等内容不进入输入框
                onPaste={(event) => {
                  const text = event.clipboardData?.getData("text/plain")
                  if (text === undefined) return
                  event.preventDefault()
                  if (text) tracker.interaction({ module: "studio", name: "doodle-edit-prompt-paste", extend: JSON.stringify({ length: text.length }) })
                  document.execCommand("insertText", false, text)
                }}
              />
              <Show when={!editor.prompt.trim()}>
                <div class="studio-doodle-edit-prompt-placeholder" aria-hidden="true">描述你想如何调整图片</div>
              </Show>
            </div>
            <div class="studio-doodle-edit-prompt-controls">
              <StudioDoodleEditImageSettings
                aspectRatio={editor.imageAspectRatio}
                count={editor.imageCount}
                resolution={editor.resolution}
                width={editor.imageWidth}
                height={editor.imageHeight}
                isCustom={editor.imageIsCustom}
                onChange={(value) => {
                  // 预设比例按当前分辨率对应的尺寸显示；自定义尺寸用输入的宽高
                  const preset = !value.isCustom ? getStudioDoodleResolutionSize(value.resolution, value.aspectRatio) : undefined
                  setEditor({
                    resolution: value.resolution,
                    imageAspectRatio: value.aspectRatio,
                    imageCount: value.count,
                    imageWidth: preset?.width ?? value.width,
                    imageHeight: preset?.height ?? value.height,
                    imageIsCustom: value.isCustom,
                  })
                }}
              />
              <StudioDoodleEditResolutionSelect value={editor.resolution} onChange={selectResolution} />
              <button
                type="button"
                class="studio-composer-send studio-doodle-edit-prompt-send"
                aria-label="发送"
                title={props.busy ? "当前任务生成中，请等待完成或取消后再发送" : editor.loadingImages > 0 ? "图片加载中，请稍后再发送" : "发送"}
                disabled={props.busy || editor.loadingImages > 0}
                onClick={() => send("button")}
              />
            </div>
            {/* 即时提示（例如框选数量已达上限）：显示在输入框上方居中的位置，片刻后自动消失 */}
            <Show when={editor.notice}>
              {(message) => <div class="studio-doodle-edit-notice" role="status">{message()}</div>}
            </Show>
          </div>
          </Show>
          <Show when={props.hidePromptRow}>
            <div class="studio-doodle-edit-footer">{props.footer}</div>
          </Show>
        </div>
      </section>
      {/* 框选数量达到上限时的提示：与上传图片的提示是同一种样式（白色圆角卡片的浮动提示）。窗口高度足够时显示在弹框的
          正上方，与弹框顶边的距离是 40px；高度较小、上方放不下时显示在弹框内部（见 showToast 下方的位置计算）。
          点击提示不算点击遮罩（不会触发关闭弹框） */}
      <Show when={editor.toast} keyed>
        {(toast) => (
          <div
            ref={toastRef}
            class="floating-notice-region studio-doodle-edit-toast"
            classList={{ "studio-doodle-edit-toast-inside": editor.toastInside }}
            style={editor.toastInside ? { top: `${editor.toastTop}px` } : undefined}
            onClick={(event) => event.stopPropagation()}
          >
            <FloatingNotice type="info" message={toast.message} />
          </div>
        )}
      </Show>
      </div>
      {/* 退出提示：画布上有涂鸦内容时，关闭弹框会先提示（与参考编辑器一致）。点击确认框外面的灰色区域与点击「取消」相同：
          只收起确认提示，留在弹框里（不让这次点击继续传到外层的遮罩上，否则会再次弹出确认提示） */}
      <Show when={editor.confirmClose}>
        <div
          class="studio-doodle-edit-confirm-overlay"
          onClick={(event) => {
            event.stopPropagation()
            setEditor("confirmClose", false)
          }}
        >
          <section
            ref={confirmRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="studio-doodle-edit-confirm-title"
            aria-describedby="studio-doodle-edit-confirm-content"
            class="studio-doodle-edit-confirm"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={handleConfirmKeyDown}
          >
            <header class="studio-doodle-edit-confirm-header">
              <span class="studio-doodle-edit-confirm-icon" aria-hidden="true">
                <span class="floating-notice-icon info">i</span>
              </span>
              <h2 id="studio-doodle-edit-confirm-title" class="studio-doodle-edit-confirm-title">确定退出吗？</h2>
              <button
                type="button"
                class="studio-doodle-edit-confirm-close"
                aria-label="关闭"
                onClick={() => setEditor("confirmClose", false)}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                </svg>
              </button>
            </header>
            <p id="studio-doodle-edit-confirm-content" class="studio-doodle-edit-confirm-content">关闭后，本次涂鸦编辑内容将不会保存。</p>
            <footer class="studio-doodle-edit-confirm-actions">
              <button
                type="button"
                class="studio-doodle-edit-confirm-button studio-doodle-edit-confirm-button-cancel"
                onClick={() => setEditor("confirmClose", false)}
              >
                取消
              </button>
              <button
                ref={(button) => queueMicrotask(() => button.focus())}
                type="button"
                class="studio-doodle-edit-confirm-button studio-doodle-edit-confirm-button-ok"
                onClick={() => {
                  setEditor("confirmClose", false)
                  props.onClose()
                }}
              >
                确定
              </button>
            </footer>
          </section>
        </div>
      </Show>
    </div>
  )
}
