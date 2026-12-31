import { parseStudioMentions } from "./studio-mentions"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { tracker } from "@/utils/tracker"
import { buildStudioDisplayPrompt, type StudioTurnData } from "./turns"
import { StudioResultCard } from "./studio-result-card"
import { getDefaultDimensions, isStudioEditResult, isVideoMedia, getImageOrientation, STUDIO_VIDEO_RESOLUTION, prepareStudioMediaDownload, saveStudioMediaDownload } from "./studio-shared"
import { capabilityLabel, styleModelLabel } from "./data"
import { StudioVideoPlayer } from "./studio-video-player"
import { StudioFullscreenImage } from "./studio-fullscreen-image"
import { StudioFileManager } from "./studio-file-manager"
import {
  StudioTemplateCreator,
  type StudioCanvasView,
  type StudioStyleDescriptionGenerateHandlers,
  type StudioStyleDescriptionGenerateInput,
  type StudioTemplatePublishInput,
  type StudioTemplateWorkspace,
  type StudioTemplateUserSearchInput,
  type StudioTemplateVisibleUser,
} from "./studio-template-creator"
import { FloatingNotice, showFloatingNotice } from "@/components/floating-notice"
import { useLanguage } from "@/context/language"
import type { StudioCapability, StudioGenerationLayer, StudioGenerationResult, StudioGenerationStatus, StudioImage } from "./types"
import { StudioMediaThumbnail } from "./studio-media-thumbnail"
import { originalMediaSrc, resolveStudioMediaUrl, resolveStudioMentionImages } from "./studio-media"
import { StudioDownloadIcon } from "./studio-download-icon"
import { StudioPromptExpansionReviewView } from "./studio-prompt-expansion-review-view"
import { StudioPromptExpansionPreview } from "./studio-prompt-expansion-preview"
import { StudioLayerSeparationComposite } from "./studio-layer-separation-composite"
import { studioTurnAnchorID } from "./studio-turn-anchor"
import aidAreaPng from "./aid_area.png"
import layerRtPng from "./layer_rt.png"
import downloadLayerPng from "./download_layer.png"
import enhanceEyesPng from "./enhance_eyes.png"
import eyeSlashPng from "./eye_slash.png"
import { isStudioLayerHidden, setStudioLayerHidden } from "./studio-layer-visibility"

const INPUT_IMAGE_PREVIEW_SIZE = 125
const INPUT_IMAGE_PREVIEW_GAP = 10
const LAYER_TOOLTIP_WIDTH = 196
const LAYER_TOOLTIP_GAP = 8
const LAYER_TOOLTIP_MARGIN = 8
const LAYER_SEPARATION_DESCRIPTION_PREFIX =
  "对输入图片进行精准的图层识别与分离，自动识别并独立拆分画面中的各类元素，包括"
const LAYER_SEPARATION_DESCRIPTION_SUFFIX =
  "。支持对指定文字图层及各元素的位置进行手动调整，在保留原图整体视觉风格、构图关系、光影效果、色彩及材质质感不变的基础上，实现各图层的独立编辑与灵活调整。"
const LAYER_SEPARATION_DESCRIPTION_TEMPLATE =
  `${LAYER_SEPARATION_DESCRIPTION_PREFIX}标题文字、辅助文案、主体对象、背景元素及装饰元素等${LAYER_SEPARATION_DESCRIPTION_SUFFIX}`

const RECOMMENDATION_SHORTCUTS = [
  {
    label: "未来科技，英雄战斗，电影质感",
    prompt: "赛博朋克都市废墟中的近身激战：身穿流线型外骨骼装甲的英雄，装甲缝隙透出幽蓝能量光，手持高频粒子刃与巨型机械敌人对峙，火花四溅，碎片飞散；背景是高耸的全息广告牌与倾泻的霓虹雨幕，远处无人机群掠过；低角度仰拍，广角镜头，浅景深，强烈的冷暖光对比，青橙色调，体积光穿透烟雾，动态模糊，超精细细节，8K，电影级构图，史诗感战斗瞬间",
  },
  {
    label: "中式建筑，水彩",
    prompt: "烟雨江南的徽派古村落：白墙黛瓦马头墙错落层叠，飞檐翘角隐于薄雾之中，青石板巷蜿蜒入深，小桥流水倒映斑驳墙影；水彩晕染技法，湿画法营造朦胧雾气，颜料自然流淌形成柔和边缘，留白表现天光与水面反光，淡墨勾勒建筑轮廓，赭石与花青色调淡雅交融，纸纹质感清晰可见，光影通透，意境悠远，清新雅致，高级灰调，细节丰富，艺术感强",
  },
  {
    label: "人物，油画质感的少女",
    prompt: "古典写实风格：一位十七八岁的少女侧身而坐，微微回眸，眼神清澈含羞；长发松松挽起，几缕碎发垂落颈侧，身着素色棉麻长裙，衣褶自然垂坠；柔和侧光从左侧窗棂透入，照亮面部轮廓与发丝边缘，背景为深褐色调的暗部空间，虚实过渡自然；厚涂笔触塑造肌肤与布料的体积感，面部细腻罩染呈现温润光泽，颜料堆叠可见肌理，画布纹理清晰，伦勃朗式明暗对比，暖棕与米白主色调，古典油画质感，笔触生动，细节精致，氛围静谧温柔",
  },
]

// 会话区用户消息气泡里的文字。引用的参考图（@名称）显示为「缩略图 + 名称」的标记，鼠标悬浮时放大预览；
// doodleEdit 为 true 时表示这条消息来自涂鸦编辑的发送，其中的主体物（@主体N）显示为与涂鸦编辑弹框输入框里
// 相同的标记：缩略图 + 框选工具的图标 + 序号
export function StudioUserBubbleText(props: { text: string; mentionImages: Record<string, string>; doodleEdit?: boolean }) {
  const [refPreview, setRefPreview] = createSignal<{ src: string; name: string; left: number; top: number } | null>(null)
  const segments = createMemo(() => parseStudioMentions(props.text, props.mentionImages))
  const handleMentionEnter = (e: MouseEvent, mention: string, src: string) => {
    const target = e.currentTarget as HTMLElement
    const img = target.querySelector("img")
    const rect = (img ?? target).getBoundingClientRect()
    const size = 140
    let left = rect.left + rect.width / 2 - size / 2
    let top = rect.top - size - 8
    left = Math.max(8, Math.min(left, window.innerWidth - size - 8))
    if (top < 8) top = 8
    setRefPreview({ src, name: mention, left, top })
  }
  return (
    <span>
      <For each={segments()}>
        {(seg) =>
          seg.mention !== undefined && props.doodleEdit
            ? <span
                class="studio-composer-at-chip studio-doodle-edit-region"
                aria-label={seg.mention}
                onMouseEnter={(e) => {
                  const src = props.mentionImages[seg.mention!]
                  if (src) handleMentionEnter(e, seg.mention!, src)
                }}
                onMouseLeave={() => setRefPreview(null)}
              >
                <Show when={props.mentionImages[seg.mention]}>
                  {(src) => <img src={src()} alt={seg.mention} />}
                </Show>
                <img src={aidAreaPng} alt="" class="studio-doodle-edit-region-icon" aria-hidden="true" />
                {/* 标记里显示序号（主体1、主体2… 中的数字） */}
                <span class="studio-composer-at-chip-name">{seg.mention.replace(/^主体/, "")}</span>
              </span>
            : seg.mention !== undefined
              ? <span
                class="studio-user-bubble-mention"
                onMouseEnter={(e) => {
                  const src = props.mentionImages[seg.mention!]
                  if (src) handleMentionEnter(e, seg.mention!, src)
                }}
                onMouseLeave={() => setRefPreview(null)}
              >
                <Show when={props.mentionImages[seg.mention]}>
                  {(src) => <img src={src()} alt={seg.mention} />}
                </Show>
                <span class="studio-user-bubble-mention-name">{seg.mention}</span>
              </span>
            : <span>{seg.text}</span>
        }
      </For>
      <Show when={refPreview()}>
        {(p) => (
          <Portal>
            <div class="studio-composer-ref-preview" style={{ left: `${p().left}px`, top: `${p().top}px` }}>
              <img src={p().src} alt={p().name} />
              <span class="studio-composer-ref-preview-name">{p().name}</span>
            </div>
          </Portal>
        )}
      </Show>
    </span>
  )
}

export function StudioConversation(props: {
  result?: StudioGenerationResult
  turns: StudioTurnData[]
  sdkUrl: string
  directory: string
  busy: boolean
  actionBusy: boolean
  cancellingGenerationIDs: ReadonlySet<string>
  rebootingGenerationIDs: ReadonlySet<string>
  refreshingGenerationIDs: ReadonlySet<string>
  onCancelGeneration: (generationID: string) => void
  expansionText: (turn: StudioTurnData) => string
  expansionEditable: (turn: StudioTurnData) => boolean
  expansionCanGenerate: boolean
  recommendationCanExpand: boolean
  onRecommendationShortcut: (prompt: string) => void
  onExpansionInput: (turn: StudioTurnData, text: string) => void
  onExpansionChoose: (turn: StudioTurnData, choice: "confirmed" | "ignored") => void
  onEditGeneration: (result: StudioGenerationResult) => void
  onRebootGeneration: (result: StudioGenerationResult) => void
  onRefreshGeneration: (generationID: string) => void
  onSelectImage: (input: { resultID: string; imageID: string }) => void
  onOpenLayerSeparationDetails?: (result: StudioGenerationResult) => void
  onOpenEditor: (capability: StudioCapability) => void
  onUseInputImage: (url: string) => void
}): JSX.Element {
  const [inputImagePreview, setInputImagePreview] = createSignal<{
    src: string
    left: number
    top: number
  }>()

  return (
    <>
      <div class="studio-conversation">
        <For each={props.turns}>
          {(turn, index) => (
            <div class="studio-conversation-turn" data-studio-turn-id={studioTurnAnchorID(turn)} classList={{ separated: index() > 0 }}>
              <Show when={!turn.hideUserBubble && turn.inputImages?.length}>
                <div class="studio-user-input-images">
                  <For each={turn.inputImages}>
                    {(image) => (
                      <Show when={studioInputImageSrc({
                        url: image.url,
                        sdkUrl: props.sdkUrl,
                        directory: props.directory,
                      })}>
                        {(src) => (
                          <button
                            type="button"
                            class="studio-user-input-image-button"
                            onMouseEnter={(event) => setInputImagePreview({
                              src: src(),
                              ...inputImagePreviewPosition(event.currentTarget.getBoundingClientRect()),
                            })}
                            onMouseLeave={() => setInputImagePreview(undefined)}
                            onFocus={(event) => setInputImagePreview({
                              src: src(),
                              ...inputImagePreviewPosition(event.currentTarget.getBoundingClientRect()),
                            })}
                            onBlur={(event) => {
                              if (event.currentTarget.matches(":hover")) return
                              setInputImagePreview(undefined)
                            }}
                            onClick={(event) => {
                              tracker.interaction({ module: "studio", name: "use-input-image" })
                              props.onUseInputImage(src())
                              event.currentTarget.blur()
                            }}
                          >
                            <img
                              class="studio-user-input-image"
                              src={src()}
                              alt=""
                              onDragStart={(event) => {
                                event.dataTransfer?.setData("application/x-octo-studio-image", src())
                                if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy"
                              }}
                            />
                          </button>
                        )}
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={!turn.hideUserBubble && turn.recommendation?.kind !== "guide"}><div class="studio-user-bubble">
                {/* 引用的图片以文件路径保存在生成记录里时（例如涂鸦编辑里主体物的缩略图），换成可以访问的地址后显示 */}
                <StudioUserBubbleText
                  text={
                    turn.userText ||
                    (turn.result?.capability === "image.layer-separation" ||
                    props.result?.capability === "image.layer-separation"
                      ? "将图层分离"
                      : props.result?.prompt?.split("\n")[0] || "Octo Studio")
                  }
                  mentionImages={resolveStudioMentionImages({ images: turn.mentionImages ?? {}, sdkUrl: props.sdkUrl, directory: props.directory })}
                  doodleEdit={turn.doodleEdit}
                />
              </div></Show>
              <Show when={turn.recommendation?.kind === "result"}>
                <Show when={turn.recommendation?.status === "running" || turn.recommendation?.status === "cancelling"}>
                  <Show when={turn.recommendation?.status === "running" && turn.previewParts?.some((part) => part.text.trim())} fallback={
                    <div class="studio-prompt-expansion" role="status">
                      {turn.recommendation?.status === "cancelling" ? "正在取消扩写…" : "正在丰富提示词…"}
                    </div>
                  }>
                    <StudioPromptExpansionPreview parts={turn.previewParts} status={turn.recommendation?.status ?? ""} />
                  </Show>
                </Show>
                <Show when={turn.recommendation?.status === "completed"}>
                  <StudioPromptExpansionReviewView
                    turn={turn}
                    text={props.expansionText(turn)}
                    editable={props.expansionEditable(turn)}
                    busy={props.actionBusy}
                    canGenerate={props.expansionCanGenerate}
                    onInput={(text) => props.onExpansionInput(turn, text)}
                    onChoose={(choice) => props.onExpansionChoose(turn, choice)}
                  />
                </Show>
              </Show>
              <Show when={turn.editCapability} fallback={
                <Show when={!(turn.recommendation?.kind === "result" &&
                  ["running", "cancelling", "completed"].includes(turn.recommendation.status))}>
                  <Show when={sanitizeStudioAssistantText(turn.assistantText)}>
                    {(assistantText) => <div class="studio-assistant-copy">{assistantText()}</div>}
                  </Show>
                </Show>
              }>
                {(editCapability) => (
                  <button
                    type="button"
                    class="studio-assistant-editor-link"
                    disabled={props.busy}
                    onClick={() => {
                      tracker.interaction({ module: "studio", name: "open-editor", extend: JSON.stringify({ capability: editCapability() }) })
                      props.onOpenEditor(editCapability())
                    }}
                  >
                    点击前往编辑区
                    <img src="/studio/stutdio_arrow_right.png" alt="" class="studio-editor-link-arrow" />
                  </button>
                )}
              </Show>
              <Show when={turn.recommendation?.kind === "guide"}>
                <div class="studio-recommendation-shortcuts">
                  <For each={RECOMMENDATION_SHORTCUTS}>
                    {(shortcut) => (
                      <button
                        type="button"
                        class="studio-recommendation-shortcut"
                        disabled={!props.recommendationCanExpand}
                        onClick={() => props.onRecommendationShortcut(shortcut.prompt)}
                      >
                        <span>{shortcut.label}</span>
                        <svg viewBox="0 0 6 11" width="14" height="14" aria-hidden="true">
                          <path d="M0.5 0.5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1" />
                        </svg>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={!turn.editCapability && !turn.recommendation}>
                <StudioResultCard
                  turn={turn}
                  fallbackCapability={props.result?.capability}
                  sdkUrl={props.sdkUrl}
                  directory={props.directory}
                  busy={props.busy && turn.isLatest}
                  actionBusy={props.actionBusy}
                  cancelling={Boolean(turn.result && props.cancellingGenerationIDs.has(turn.result.id))}
                  rebooting={Boolean(turn.result && props.rebootingGenerationIDs.has(turn.result.id))}
                  refreshing={Boolean(turn.result && props.refreshingGenerationIDs.has(turn.result.id))}
                  onCancelGeneration={props.onCancelGeneration}
                  onEditGeneration={props.onEditGeneration}
                  onRebootGeneration={props.onRebootGeneration}
                  onRefreshGeneration={props.onRefreshGeneration}
                  onSelectImage={props.onSelectImage}
                  onOpenLayerSeparationDetails={props.onOpenLayerSeparationDetails}
                />
              </Show>
            </div>
          )}
        </For>
      </div>
      <Portal>
        <Show when={inputImagePreview()}>
          {(preview) => (
            <img
              class="studio-user-input-image-preview"
              src={preview().src}
              alt=""
              style={{
                left: `${preview().left}px`,
                top: `${preview().top}px`,
              }}
            />
          )}
        </Show>
      </Portal>
    </>
  )
}

function inputImagePreviewPosition(rect: DOMRect) {
  const margin = 8
  const leftCandidate = rect.left + rect.width / 2 - INPUT_IMAGE_PREVIEW_SIZE / 2
  const right = window.innerWidth - margin - INPUT_IMAGE_PREVIEW_SIZE
  const left = Math.min(Math.max(margin, leftCandidate), Math.max(margin, right))
  const above = rect.top - INPUT_IMAGE_PREVIEW_GAP - INPUT_IMAGE_PREVIEW_SIZE
  if (above >= margin) return { left, top: above }
  const below = rect.bottom + INPUT_IMAGE_PREVIEW_GAP
  const bottom = window.innerHeight - margin - INPUT_IMAGE_PREVIEW_SIZE
  return {
    left,
    top: Math.min(Math.max(margin, below), Math.max(margin, bottom)),
  }
}

function studioInputImageSrc(input: { url: string; sdkUrl: string; directory: string }) {
  return resolveStudioMediaUrl({ ...input, value: input.url })
}

function sanitizeStudioAssistantText(text?: string) {
  return text
    ?.split("\n")
    .filter((line) => !line.includes("当前选中的生图工具") && !line.includes("内部模型"))
    .join("\n")
    .trim()
}

export function StudioOriginalMedia(props: { image: StudioImage; class?: string; controls?: boolean; onClick?: (e: MouseEvent) => void }): JSX.Element {
  return (
    <Show when={isVideoMedia(props.image)} fallback={
      <img src={originalMediaSrc(props.image)} class={props.class} alt="" onClick={props.onClick} />
    }>
      <video
        src={originalMediaSrc(props.image)}
        class={props.class}
        controls={props.controls}
        muted={!props.controls}
        playsinline
        preload="metadata"
      />
    </Show>
  )
}

export function StudioResultCanvas(props: {
  videoPlayerMount: () => HTMLElement
  fullscreenMount?: () => HTMLElement
  status: StudioGenerationStatus
  image?: StudioImage
  result?: StudioGenerationResult
  imageLabel: string
  selectedImageId?: string
  sdkUrl?: string
  directory?: string
  tabImages?: StudioImage[]
  tabLabels?: Record<string, string>
  onDownload: () => void
  downloadNotice?: () => string | null
  onSelectImage?: (id: string) => void
  onDeleteImage?: (id: string) => void
  onCloseTab?: (id: string) => void
  // 是否显示「涂鸦编辑」（与上传图片上的编辑角标条件相同：当前模型是 Seedream 5.0 Pro），以及点击它时的处理
  doodleEdit?: boolean
  onDoodleEdit: () => void
  onUpscale: () => void
  onCutout: () => void
  onInpaint: () => void
  onOutpaint: () => void
  onOpenLayerSeparationDetails?: (result: StudioGenerationResult) => void
  onLayerSeparationEdit?: (result: StudioGenerationResult) => void
  onRegenerate: () => void
  onGenerateVideo: () => void
  showVideoGeneration: boolean
  regenerateDisabled: boolean
  actionDisabled: boolean
  showFileManagerTab?: boolean
  onFileManagerClick?: () => void
  showFileManager?: boolean
  fileManagerDetailView?: boolean
  onFileManagerBack?: () => void
  onFileManagerSelectMedia?: (item: { id: string; turnID: string; width?: number; height?: number; aspectRatio?: string }) => void
  hideFileManagerFilter?: boolean
  turns?: StudioTurnData[]
  canGenerateVideo?: boolean
  fileManagerGenPending?: boolean
  canvasView: StudioCanvasView
  templateCreatorTabOpen: boolean
  templateWorkspaces: readonly StudioTemplateWorkspace[]
  activeTemplateWorkspaceKey?: string
  onGenerateStyleDescription?: (
    input: StudioStyleDescriptionGenerateInput,
    handlers: StudioStyleDescriptionGenerateHandlers,
  ) => Promise<void>
  onPublishTemplate?: (input: StudioTemplatePublishInput) => Promise<void>
  onSaveTemplate?: (templateID: number, input: StudioTemplatePublishInput) => Promise<void>
  onSearchTemplateUsers?: (input: StudioTemplateUserSearchInput) => Promise<StudioTemplateVisibleUser[]>
  onTemplateCreatorClick: (key: string) => void
  onTemplateCreatorClose: (key: string) => void
  children?: JSX.Element
}): JSX.Element {
  const language = useLanguage()
  const [fullscreenImage, setFullscreenImage] = createSignal<StudioImage | null>(null)
  const isVideoResult = createMemo(() => props.result?.capability === "video.generate" || isVideoMedia(props.image))
  // 文件管理详情页生成中时隐藏图片和 canvas stage，展示 loading fallback
  const fileManagerLoading = createMemo(() =>
    props.fileManagerDetailView && props.fileManagerGenPending,
  )
  const layerSeparationComposite = createMemo(() => {
    const result = props.result
    if (fileManagerLoading()) return undefined
    if (!result || result.capability !== "image.layer-separation" || result.status !== "succeeded") return undefined
    if (isVideoMedia(props.image)) return undefined
    if ((result.layers?.length ?? 0) === 0) return undefined
    return result
  })
  const layerSeparationEditable = createMemo(() => Boolean(layerSeparationComposite()))
  function openLayerSeparationEditor() {
    const result = props.result
    if (!result || !layerSeparationEditable()) return
    tracker.interaction({ module: "studio", name: "canvas-layer-edit-open", extend: JSON.stringify({ resultID: result.id }) })
    if (props.onLayerSeparationEdit) {
      props.onLayerSeparationEdit(result)
      return
    }
    props.onOpenLayerSeparationDetails?.(result)
  }
  const showImage = createMemo(() => {
    if (fileManagerLoading()) return undefined
    if (props.status === "creating" || props.status === "running" || props.status === "queued" || props.status === "submitting") return undefined
    return props.image
  })
  const shouldShowCanvas = createMemo(() => {
    if (props.canvasView === "template-creator") return true
    // 生成中时优先展示 loading fallback（"生成中..."），而非空 canvas 或文件管理
    if (props.status === "creating" || props.status === "running" || props.status === "queued" || props.status === "submitting") return false
    return !!showImage() || !!layerSeparationComposite() || (props.showFileManager === true && !fileManagerLoading()) || props.templateCreatorTabOpen
  })
  const [canvasStageRef, setCanvasStageRef] = createSignal<HTMLDivElement | null>(null)
  const [floatingActionsRef, setFloatingActionsRef] = createSignal<HTMLDivElement | null>(null)
  const [compactActions, setCompactActions] = createSignal(false)
  // 操作栏里的按钮全部展开时需要的宽度：展开状态下测量（收起后测不到）。按钮会随功能增减
  // （例如「涂鸦编辑」只在 Seedream 5.0 Pro 下显示），所以按实际测量结果判断是否收起，不写固定的宽度
  let expandedActionsWidth: number | undefined
  // 按钮增减时（例如切换模型后「涂鸦编辑」出现或消失、切换到图层分离结果后出现「图层编辑」）重新测量：
  // 先展开，再由下面的测量决定是否收起
  createEffect(
    on(() => [props.doodleEdit, layerSeparationEditable()], () => {
      expandedActionsWidth = undefined
      setCompactActions(false)
    }),
  )
  const [editToolsOpen, setEditToolsOpen] = createSignal(false)
  const [noticePos, setNoticePos] = createSignal<{ top: number; left: number } | null>(null)

  createEffect(() => {
    const message = props.downloadNotice?.()
    if (!message) {
      setNoticePos(null)
      return
    }
    const stage = canvasStageRef()
    const mountEl = props.videoPlayerMount()
    if (!stage || !mountEl) return
    const stageRect = stage.getBoundingClientRect()
    const mountRect = mountEl.getBoundingClientRect()
    setNoticePos({
      top: stageRect.top - mountRect.top + 20,
      left: stageRect.left - mountRect.left + stageRect.width / 2,
    })
  })

  createEffect(() => {
    const stage = canvasStageRef()
    const actions = floatingActionsRef()
    if (!stage || !actions) return
    const ro = new ResizeObserver(() => {
      // 展开状态下量出操作栏里的内容需要的宽度：操作栏本身占满画布层的宽度，所以要把各个按钮的自然宽度
      // 逐个加起来，再加上按钮之间的间距
      if (!compactActions()) {
        const children = Array.from(actions.children) as HTMLElement[]
        const gap = Number.parseFloat(getComputedStyle(actions).columnGap) || 0
        const width = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0) + gap * Math.max(0, children.length - 1)
        expandedActionsWidth = width > 0 ? width : undefined
      }
      // 画布层的 clientWidth 含左右各 16px 的内边距，操作栏自身左右各 6px 的内边距。
      // 按钮全部展开时需要的宽度放不下，就收进「AI修图」下拉菜单
      setCompactActions(stage.clientWidth < (expandedActionsWidth ?? 620) + 44)
    })
    ro.observe(stage)
    ro.observe(actions)
    onCleanup(() => ro.disconnect())
  })

  return (
    <>
      <Show when={shouldShowCanvas()} fallback={
        <div class="h-full flex flex-col items-center justify-center text-center">
          <Show when={props.status === "creating" || props.status === "queued" || props.status === "running" || props.status === "submitting"} fallback={
            <Show when={(props.status === "failed" || props.status === "create_failed") && props.result?.error} fallback={<StudioEmptyState />}>
              <div class="max-w-[520px] rounded-[16px] border border-[rgba(180,35,24,0.16)] bg-[rgba(255,244,242,0.92)] px-5 py-4 text-left shadow-sm">
                <div class="text-[16px] font-semibold text-[#b42318]">
                  {props.status === "create_failed" ? "创建失败" : "生成失败"}
                </div>
                <div class="mt-2 text-[12px] leading-[18px] whitespace-pre-wrap break-all text-[#7a271a]">
                  {props.result?.error}
                </div>
              </div>
            </Show>
          }>
            <StudioEmptyState />
          </Show>
        </div>
      }>
        {(() => {
          function tabLabelFor(tabImage: StudioImage, index: number): string {
            const stored = props.tabLabels?.[tabImage.id]
            if (stored) return stored
            const prompt = props.result?.prompt ?? ""
            const firstLine = prompt.split("\n")[0].trim()
            const cleaned = firstLine
              .replace(/[\\/:*?\"<>|，。！？、；：""''（）【】《》!?;:()\[\]{}@#$%^&+=~`]/g, " ")
              .replace(/\s+/g, "-")
              .replace(/^-+|-+$/g, "")
            const prefix = cleaned.length > 20 ? cleaned.slice(0, 20).replace(/-+$/, "") : (cleaned || "image")
            const total = props.result?.images.length ?? 1
            return total > 1 ? `${prefix}-${index + 1}` : prefix
          }
          return (
          <>
            <div class="studio-canvas-header">
              <Show when={props.showFileManagerTab}>
                <span
                  class="studio-canvas-tab studio-canvas-tab-locked"
                  classList={{ active: props.canvasView === "file-manager" }}
                  onClick={() => {
                    tracker.interaction({ module: "studio", name: "canvas-file-manager-open" })
                    props.onFileManagerClick?.()
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ "margin-right": "4px", "flex-shrink": "0" }} aria-hidden="true">
                    <path d="M13.6 4.80021C13.5022 4.19132 13.2245 3.68465 12.7667 3.28021C12.3089 2.87576 11.7645 2.67354 11.1333 2.67354L5.95334 2.67354C5.84667 2.48243 5.69112 2.3291 5.48667 2.21354C5.28667 2.10243 5.07334 2.04688 4.84667 2.04688L2.89334 2.04688C2.4889 2.04688 2.11556 2.1491 1.77334 2.35354C1.43556 2.55354 1.16667 2.82465 0.966673 3.16688C0.771118 3.5091 0.67334 3.88243 0.67334 4.28687L0.67334 11.7135C0.67334 12.118 0.771118 12.4935 0.966673 12.8402C1.16667 13.1869 1.43556 13.458 1.77334 13.6535C2.11556 13.8535 2.4889 13.9535 2.89334 13.9535L13.1067 13.9535C13.5111 13.9535 13.8844 13.8535 14.2267 13.6535C14.5645 13.458 14.8333 13.1869 15.0333 12.8402C15.2289 12.4935 15.3267 12.118 15.3267 11.7135L15.3267 6.97354C15.3267 6.45354 15.1645 5.99132 14.84 5.58688C14.5156 5.17799 14.1022 4.91576 13.6 4.80021ZM7.37334 4.75354C7.34223 4.75354 7.31112 4.74687 7.28001 4.73354C7.2489 4.72465 7.22001 4.7091 7.19334 4.68688C7.16667 4.66465 7.14223 4.63799 7.12001 4.60687L6.56001 3.68021L11.1333 3.68021C11.4756 3.68021 11.7778 3.77799 12.04 3.97354C12.3022 4.17354 12.4756 4.43354 12.56 4.75354L7.37334 4.75354ZM14.32 11.7135C14.32 12.0558 14.2 12.3491 13.96 12.5935C13.72 12.838 13.4289 12.9602 13.0867 12.9602L2.89334 12.9602C2.55556 12.9602 2.26667 12.838 2.02667 12.5935C1.78667 12.3491 1.66667 12.0558 1.66667 11.7135L1.66667 4.28687C1.66667 3.94465 1.78667 3.65354 2.02667 3.41354C2.26667 3.17354 2.55556 3.05354 2.89334 3.05354L4.84667 3.05354C4.90001 3.05354 4.95112 3.06687 5.00001 3.09354C5.0489 3.12021 5.08445 3.15576 5.10667 3.20021L6.27334 5.12021C6.38001 5.31132 6.53334 5.46243 6.73334 5.57354C6.93778 5.6891 7.15112 5.74688 7.37334 5.74688L13.1067 5.74688C13.4445 5.74688 13.7333 5.86688 13.9733 6.10688C14.2133 6.34688 14.3333 6.63576 14.3333 6.97354L14.32 11.7135Z" fill="currentColor" fill-rule="nonzero" />
                  </svg>
                  <span class="studio-canvas-label-text">文件管理</span>
                </span>
                <Show when={props.templateCreatorTabOpen || (props.tabImages && props.tabImages.length > 0) || (props.canvasView === "canvas" && props.onSelectImage && props.result?.images && props.result.images.length > 0)}>
                  <span class="studio-canvas-tab-divider" />
                </Show>
              </Show>
              <For each={props.templateWorkspaces}>
                {(workspace) => {
                  const label = () => workspace.mode === "edit" ? `编辑模板-${workspace.templateTitle}` : "创建模板"
                  return (
                    <span
                      class="studio-canvas-tab"
                      classList={{
                        active: props.canvasView === "template-creator" && props.activeTemplateWorkspaceKey === workspace.key,
                      }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "template-tab-switch", extend: JSON.stringify({ key: workspace.key, mode: workspace.mode }) })
                        props.onTemplateCreatorClick(workspace.key)
                      }}
                      title={label()}
                    >
                      <span class="studio-canvas-label-text">{label()}</span>
                      <span
                        class="studio-canvas-tab-close"
                        onClick={(event) => {
                          event.stopPropagation()
                          tracker.interaction({ module: "studio", name: "template-tab-close", extend: JSON.stringify({ key: workspace.key, mode: workspace.mode }) })
                          props.onTemplateCreatorClose(workspace.key)
                        }}
                        aria-label={`关闭${label()}`}
                        title={`关闭${label()}`}
                      />
                    </span>
                  )
                }}
              </For>
              <For each={(props.tabImages && props.tabImages.length > 0) ? props.tabImages : (props.canvasView === "canvas" && props.onSelectImage && props.result?.images ? [props.result.images[0]] : [])}>
                {(tabImage, index) => {
                  const tabSource = (props.tabImages && props.tabImages.length > 0) ? props.tabImages : (props.canvasView === "canvas" ? [props.result!.images[0]] : [])
                  const [isTabTruncated, setIsTabTruncated] = createSignal(false)
                  let tabLabelRef!: HTMLSpanElement
                  let tabResizeObserver: ResizeObserver | undefined
                  const checkTabTruncation = () => {
                    if (tabLabelRef) setIsTabTruncated(tabLabelRef.scrollWidth > tabLabelRef.clientWidth)
                  }
                  createEffect(() => {
                    void tabLabelFor(tabImage, index())
                    queueMicrotask(() => checkTabTruncation())
                  })
                  onCleanup(() => tabResizeObserver?.disconnect())
                  const [showTabTooltip, setShowTabTooltip] = createSignal(false)
                  let tabTooltipTimeout: ReturnType<typeof setTimeout> | undefined
                  let tabTooltipRef!: HTMLDivElement
                  const [tabTooltipStyle, setTabTooltipStyle] = createSignal<JSX.CSSProperties>({})
                  const updateTabTooltipPos = () => {
                    if (!tabLabelRef) return
                    const rect = tabLabelRef.getBoundingClientRect()
                    const spaceBelow = window.innerHeight - rect.bottom
                    const style: JSX.CSSProperties = { left: `${rect.left}px` }
                    if (spaceBelow >= 130 || spaceBelow >= rect.top) {
                      style.top = `${rect.bottom + 4}px`
                    } else {
                      style.bottom = `${window.innerHeight - rect.top + 4}px`
                    }
                    setTabTooltipStyle(style)
                  }
                  const enterTabTrigger = () => {
                    if (!isTabTruncated()) return
                    clearTimeout(tabTooltipTimeout)
                    updateTabTooltipPos()
                    setShowTabTooltip(true)
                  }
                  const leaveTabTrigger = () => {
                    tabTooltipTimeout = setTimeout(() => setShowTabTooltip(false), 150)
                  }
                  const enterTabTooltip = () => clearTimeout(tabTooltipTimeout)
                  const leaveTabTooltip = () => setShowTabTooltip(false)
                  return (
                    <span
                      class="studio-canvas-tab"
                      classList={{ active: props.canvasView === "canvas" && ((props.tabImages && props.tabImages.length > 0)
                        ? (props.result?.images.some((img) => img.id === tabImage.id) ?? false)
                        : tabImage.id === (props.selectedImageId ?? tabSource[0]?.id))
                      }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "canvas-tab-select", extend: JSON.stringify({ id: tabImage.id }) })
                        props.onSelectImage!(tabImage.id)
                      }}
                    >
                      <span
                        ref={(el) => { tabLabelRef = el; tabResizeObserver?.disconnect(); tabResizeObserver = new ResizeObserver(() => checkTabTruncation()); tabResizeObserver.observe(el); queueMicrotask(() => checkTabTruncation()) }}
                        class="studio-canvas-label-text"
                        onMouseEnter={enterTabTrigger}
                        onMouseLeave={leaveTabTrigger}
                      >{tabLabelFor(tabImage, index())}</span>
                      <Show when={(props.tabImages && props.tabImages.length > 0) ? Boolean(props.onCloseTab) : Boolean(props.onDeleteImage)}>
                        <span class="studio-canvas-tab-close" onClick={(e) => { e.stopPropagation(); tracker.interaction({ module: "studio", name: "canvas-tab-close", extend: JSON.stringify({ id: tabImage.id }) }); (props.tabImages && props.tabImages.length > 0 ? props.onCloseTab! : props.onDeleteImage!)(tabImage.id); }} />
                      </Show>
                      <Show when={showTabTooltip()}>
                        <Portal>
                          <div
                            ref={tabTooltipRef!}
                            style={{ ...tabTooltipStyle(), "max-width": "300px" }}
                            onMouseEnter={enterTabTooltip}
                            onMouseLeave={leaveTabTooltip}
                            class="studio-custom-tooltip fixed z-[1000]"
                          >
                            {tabLabelFor(tabImage, index())}
                          </div>
                        </Portal>
                      </Show>
                    </span>
                  )
                }}
              </For>
            </div>
            <div class="studio-canvas-body">
              <Show when={props.canvasView === "template-creator"} fallback={
                <>
              <div style={{ display: props.showFileManager && !props.fileManagerDetailView ? "contents" : "none" }}>
                <StudioFileManager
                  hideFilter={props.hideFileManagerFilter}
                  turns={props.turns}
                  canGenerateVideo={props.canGenerateVideo}
                  onSelectMedia={props.onFileManagerSelectMedia}
                />
              </div>
              <Show when={!props.showFileManager || (props.showFileManager && props.fileManagerDetailView) || props.status === "creating" || props.status === "running" || props.status === "queued" || props.status === "submitting"}>
                <div style="display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;container-type:inline-size;">
                <Show when={props.showFileManager && props.fileManagerDetailView}>
                  <div class="studio-file-manager-back-bar">
                    <button
                      type="button"
                      class="studio-file-manager-back-btn"
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "file-manager-back" })
                        props.onFileManagerBack?.()
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ "flex-shrink": "0" }}>
                        <path d="M10 3L5 8L10 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                      <span>返回</span>
                    </button>
                  </div>
                </Show>
              <div ref={setCanvasStageRef} class="studio-canvas-stage" classList={{ "has-back-bar": props.showFileManager && props.fileManagerDetailView }}>
                <div class="studio-canvas-image-wrapper">
                  <Show when={layerSeparationComposite()} fallback={
                    <Show when={showImage()} fallback={
                      <Show when={props.status === "creating" || props.status === "running" || props.status === "queued" || props.status === "submitting"}>
                        <StudioEmptyState />
                      </Show>
                    }>
                      {(img) => (
                        <Show
                          when={isVideoMedia(img())}
                          fallback={<StudioOriginalMedia image={img()} class={`studio-canvas-image ${getImageOrientation(img())}`} onClick={() => { tracker.interaction({ module: "studio", name: "canvas-fullscreen-open" }); setFullscreenImage(img()) }} />}
                        >
                          <StudioVideoPlayer
                            src={img().remoteUrl ?? img().url}
                            mount={props.videoPlayerMount}
                          />
                        </Show>
                      )}
                    </Show>
                  }>
                    {(result) => (
                      <StudioLayerSeparationComposite
                        result={result()}
                        sdkUrl={props.sdkUrl}
                        directory={props.directory}
                        layerDraggable
                        allowLayerOverflow
                        onClick={() => {
                          tracker.interaction({ module: "studio", name: "canvas-fullscreen-open" })
                          if (props.image) setFullscreenImage(props.image)
                        }}
                      />
                    )}
                  </Show>
                </div>
                <div ref={setFloatingActionsRef} class="studio-canvas-floating-actions">
                  <button
                    type="button"
                    onClick={props.onRegenerate}
                    disabled={props.regenerateDisabled}
                    class="studio-canvas-regenerate-action disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    再次生成
                  </button>
                  <Show when={props.result?.capability === "image.generate" && props.showVideoGeneration}>
                    <span class="studio-canvas-action-divider" />
                    <button
                      type="button"
                      onClick={props.onGenerateVideo}
                      disabled={props.actionDisabled || !props.image}
                      class="studio-canvas-video-action disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      视频生成
                    </button>
                  </Show>
                  <Show when={!isVideoResult()}>
                    <span class="studio-canvas-action-divider" />
                    <Show when={!compactActions()} fallback={
                      <DropdownMenu gutter={4} placement="bottom" open={editToolsOpen()} onOpenChange={setEditToolsOpen}>
                        <DropdownMenu.Trigger class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" disabled={props.actionDisabled}>
                          <span>AI修图</span>
                          <svg width="10" height="6" viewBox="0 0 10 6" fill="none" style={{ "margin-left": "4px", transform: editToolsOpen() ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.15s ease" }}>
                            <path d="M1 1L5 5L9 1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                          </svg>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content>
                            <Show when={props.doodleEdit}>
                              <DropdownMenu.Item onSelect={() => { tracker.interaction({ module: "studio", name: "canvas-doodle-edit-open" }); props.onDoodleEdit() }} disabled={props.actionDisabled}>
                                <span class="studio-canvas-icon-action-icon studio-canvas-icon-doodle" />
                                <DropdownMenu.ItemLabel>涂鸦编辑</DropdownMenu.ItemLabel>
                              </DropdownMenu.Item>
                            </Show>
                            <Show when={layerSeparationEditable()}>
                              <DropdownMenu.Item onSelect={openLayerSeparationEditor} disabled={props.actionDisabled}>
                                <span class="studio-canvas-icon-action-icon studio-canvas-icon-layer" />
                                <DropdownMenu.ItemLabel>图层编辑</DropdownMenu.ItemLabel>
                              </DropdownMenu.Item>
                            </Show>
                            <DropdownMenu.Item onSelect={() => { tracker.interaction({ module: "studio", name: "canvas-upscale-open" }); props.onUpscale() }} disabled={props.actionDisabled}>
                              <span class="studio-canvas-icon-action-icon studio-canvas-icon-upscale" />
                              <DropdownMenu.ItemLabel>变清晰</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item onSelect={() => { tracker.interaction({ module: "studio", name: "canvas-cutout-open" }); props.onCutout() }} disabled={props.actionDisabled}>
                              <span class="studio-canvas-icon-action-icon studio-canvas-icon-cutout" />
                              <DropdownMenu.ItemLabel>抠图</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item onSelect={() => { tracker.interaction({ module: "studio", name: "canvas-inpaint-open" }); props.onInpaint() }} disabled={props.actionDisabled}>
                              <span class="studio-canvas-icon-action-icon studio-canvas-icon-inpaint" />
                              <DropdownMenu.ItemLabel>智能重绘</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item onSelect={() => { tracker.interaction({ module: "studio", name: "canvas-outpaint-open" }); props.onOutpaint() }} disabled={props.actionDisabled}>
                              <span class="studio-canvas-icon-action-icon studio-canvas-icon-outpaint" />
                              <DropdownMenu.ItemLabel>扩图</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu>
                    }>
                      <div class="studio-canvas-action-group">
                        <Show when={props.doodleEdit}>
                          <button type="button" onClick={() => { tracker.interaction({ module: "studio", name: "canvas-doodle-edit-open" }); props.onDoodleEdit() }} disabled={props.actionDisabled}
                            class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" title="涂鸦编辑">
                            <span class="studio-canvas-icon-action-icon studio-canvas-icon-doodle" />
                            <span>涂鸦编辑</span>
                          </button>
                        </Show>
                        <Show when={layerSeparationEditable()}>
                          <button type="button" onClick={openLayerSeparationEditor} disabled={props.actionDisabled}
                            class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" title="图层编辑">
                            <span class="studio-canvas-icon-action-icon studio-canvas-icon-layer" />
                            <span>图层编辑</span>
                          </button>
                        </Show>
                        <button type="button" onClick={() => { tracker.interaction({ module: "studio", name: "canvas-upscale-open" }); props.onUpscale() }} disabled={props.actionDisabled}
                          class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" title={language.t("studio.action.upscale")}>
                          <span class="studio-canvas-icon-action-icon studio-canvas-icon-upscale" />
                          <span>{language.t("studio.action.upscale")}</span>
                        </button>
                        <button type="button" onClick={() => { tracker.interaction({ module: "studio", name: "canvas-cutout-open" }); props.onCutout() }} disabled={props.actionDisabled}
                          class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" title={language.t("studio.action.cutout")}>
                          <span class="studio-canvas-icon-action-icon studio-canvas-icon-cutout" />
                          <span>{language.t("studio.action.cutout")}</span>
                        </button>
                        <button type="button" onClick={() => { tracker.interaction({ module: "studio", name: "canvas-inpaint-open" }); props.onInpaint() }} disabled={props.actionDisabled}
                          class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" title={language.t("studio.action.inpaint")}>
                          <span class="studio-canvas-icon-action-icon studio-canvas-icon-inpaint" />
                          <span>{language.t("studio.action.inpaint")}</span>
                        </button>
                        <button type="button" onClick={() => { tracker.interaction({ module: "studio", name: "canvas-outpaint-open" }); props.onOutpaint() }} disabled={props.actionDisabled}
                          class="studio-canvas-icon-action disabled:opacity-45 disabled:cursor-not-allowed" title={language.t("studio.action.outpaint")}>
                          <span class="studio-canvas-icon-action-icon studio-canvas-icon-outpaint" />
                          <span>{language.t("studio.action.outpaint")}</span>
                        </button>
                      </div>
                    </Show>
                    <span class="studio-canvas-action-divider" />
                  </Show>
                  <button type="button" onClick={props.onDownload} class="studio-canvas-download-action">
                    <StudioDownloadIcon />
                    <span>{language.t("studio.action.download")}</span>
                  </button>
                </div>
              </div>
              </div>
              {props.children}
              </Show>
                </>
              }>
                <For each={props.templateWorkspaces}>
                  {(workspace) => (
                    <div
                      class="studio-template-workspace-panel"
                      classList={{ active: props.activeTemplateWorkspaceKey === workspace.key }}
                    >
                      <Show
                        when={workspace.mode === "create" || !workspace.loading}
                        fallback={<div class="studio-template-creator-state">模板加载中...</div>}
                      >
                        <Show
                          when={workspace.mode === "create" || !workspace.error}
                          fallback={
                            <div class="studio-template-creator-state error">
                              <span>{workspace.mode === "edit" ? workspace.error : "模板加载失败"}</span>
                              <button type="button" onClick={() => { tracker.interaction({ module: "studio", name: "template-tab-close", extend: JSON.stringify({ key: workspace.key, mode: workspace.mode }) }); props.onTemplateCreatorClose(workspace.key) }}>取消</button>
                            </div>
                          }
                        >
                          <StudioTemplateCreator
                            mode={workspace.mode}
                            templateID={workspace.mode === "edit" ? workspace.templateID : undefined}
                            initialValue={workspace.mode === "edit" ? workspace.initialValue : undefined}
                            onGenerateStyleDescription={props.onGenerateStyleDescription}
                            onPublishTemplate={props.onPublishTemplate}
                            onSaveTemplate={props.onSaveTemplate}
                            onSearchUsers={props.onSearchTemplateUsers}
                            onCancel={() => props.onTemplateCreatorClose(workspace.key)}
                          />
                        </Show>
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </>
          )
        })()}
      </Show>
      {fullscreenImage() && (
        <StudioFullscreenImage
          src={originalMediaSrc(fullscreenImage()!)}
          mount={props.fullscreenMount}
          onClose={() => { tracker.interaction({ module: "studio", name: "canvas-fullscreen-close" }); setFullscreenImage(null) }}
        >
          <Show when={layerSeparationComposite()} fallback={<img src={originalMediaSrc(fullscreenImage()!)} class="studio-fullscreen-image" alt="" />}>
            {(result) => (
              <div class="studio-fullscreen-layer-separation">
                <StudioLayerSeparationComposite
                  result={result()}
                  sdkUrl={props.sdkUrl}
                  directory={props.directory}
                />
              </div>
            )}
          </Show>
        </StudioFullscreenImage>
      )}
      <Show when={props.downloadNotice?.() && noticePos()}>
        <Portal mount={props.videoPlayerMount()}>
          <div
            class="studio-canvas-stage-notice"
            style={{ top: `${noticePos()!.top}px`, left: `${noticePos()!.left}px` }}
          >
            <FloatingNotice type="success" message={props.downloadNotice?.()!} />
          </div>
        </Portal>
      </Show>
    </>
  )
}

export function StudioWorkspaceUpload(props: { onUpload: (files: File[]) => void; accept?: string }): JSX.Element {
  let inputRef!: HTMLInputElement

  return (
    <div
      class="studio-workspace-upload"
      onClick={() => inputRef.click()}
      onDragOver={(event) => {
        event.preventDefault()
        event.currentTarget.classList.add("dragging")
      }}
      onDragLeave={(event) => {
        event.currentTarget.classList.remove("dragging")
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.currentTarget.classList.remove("dragging")
        props.onUpload(Array.from(event.dataTransfer?.files ?? []))
      }}
    >
      <div class="studio-workspace-upload-target">
        <span class="studio-workspace-upload-plus" />
        <span class="studio-workspace-upload-title">上传图片</span>
        <span class="studio-workspace-upload-copy">本地上传/拖拽图片上传</span>
      </div>
      <input
        ref={inputRef!}
        type="file"
        accept={props.accept ?? ".png,.jpg,.jpeg,.webp"}
        class="hidden"
        onChange={(event) => {
          if (event.currentTarget.files?.length) props.onUpload(Array.from(event.currentTarget.files))
          event.currentTarget.value = ""
        }}
      />
    </div>
  )
}

function InfoRow(props: { label: string; value: string }): JSX.Element {
  return (
    <div class="studio-detail-row">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  )
}

export function StudioEmptyState(props: { label?: string } = {}): JSX.Element {
  const language = useLanguage()
  return (
    <>
      <div class="studio-empty-state-dots">
        <span class="studio-empty-dot" style={{ width: "12px", height: "12px", top: "80px", left: "44px", background: "#65a2e5", animation: "studio-float-1 2s ease-in-out infinite" }} />
        <span class="studio-empty-dot" style={{ width: "12px", height: "12px", top: "44px", left: "80px", background: "#c3e78b", animation: "studio-float-2 2s ease-in-out infinite 0.35s" }} />
        <span class="studio-empty-dot" style={{ width: "16px", height: "16px", top: "80px", left: "80px", background: "#7bd5a4", animation: "studio-float-3 2s ease-in-out infinite 0.7s" }} />
        <span class="studio-empty-dot" style={{ width: "12px", height: "12px", top: "116px", left: "80px", background: "#7f78f1", animation: "studio-float-4 2s ease-in-out infinite 1.05s" }} />
        <span class="studio-empty-dot" style={{ width: "20px", height: "20px", top: "80px", left: "116px", background: "#5c77f4", animation: "studio-float-5 2s ease-in-out infinite 1.4s" }} />
      </div>
      <div class="text-[14px] font-bold pl-[20px]">{props.label ?? language.t("studio.generating")}</div>
    </>
  )
}

export function StudioDetails(props: {
  result: StudioGenerationResult
  image?: StudioImage
  selectedImageId?: string
  imageLabel: string
  regenerateDisabled: boolean
  showVideoGeneration: boolean
  sdkUrl?: string
  directory?: string
  hideCover?: boolean
  onSelectImage: (id: string) => void
  onRegenerate: () => void
  onGenerateVideo: () => void
  onUpscale: () => void
  onCutout: () => void
  onInpaint: () => void
  onOutpaint: () => void
  onLayerEdit?: (layer: StudioGenerationLayer) => void
}): JSX.Element {
  const language = useLanguage()
  const isEditResult = createMemo(() => isStudioEditResult(props.result))
  const isVideoResult = createMemo(() => props.result.capability === "video.generate" || isVideoMedia(props.image))
  const isLayerSeparation = createMemo(() => props.result.capability === "image.layer-separation")
  const mediaSrc = (value?: string) => {
    if (!value) return undefined
    return resolveStudioMediaUrl({
      value,
      sdkUrl: props.sdkUrl ?? "",
      directory: props.directory ?? "",
    }) ?? value
  }
  const layerDetails = createMemo(() => {
    if (!isLayerSeparation() || props.result.status !== "succeeded") return []
    return (props.result.layers ?? [])
      .filter((layer) => Boolean(layer.image) && layer.zIndex > 0)
      .slice()
      .sort((left, right) => left.zIndex - right.zIndex)
  })
  const layerPrompt = (layer: StudioGenerationLayer) => {
    const description = typeof layer.description === "string" ? layer.description.trim() : ""
    if (description) return description
    const name = typeof layer.name === "string" ? layer.name.trim() : ""
    return name || "-"
  }
  const [layerTooltip, setLayerTooltip] = createSignal<{
    description: string
    size: string
    bbox: string
    left: number
    anchorY: number
  } | null>(null)
  const [layerTooltipLayout, setLayerTooltipLayout] = createSignal<{ top: number; arrowTop: number } | null>(null)
  let layerTooltipRef: HTMLDivElement | undefined
  const [layerActionTooltip, setLayerActionTooltip] = createSignal<{
    text: string
    left: number
    arrowLeft: number
    top: number
  } | null>(null)
  const showLayerActionTooltip = (event: Event, text: string) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    // 图标在右侧详情面板里，靠近窗口右边缘：提示框不换行，按文字长度估算宽度后夹在窗口内，
    // 避免被右边缘挤到换行、变高后盖住图标导致提示闪烁；提示框被左移后小三角形仍对准图标中心
    const center = rect.left + rect.width / 2
    const halfWidth = (text.length * 12 + 20) / 2
    const left = Math.min(Math.max(center, halfWidth + 8), Math.max(halfWidth + 8, window.innerWidth - halfWidth - 8))
    // 提示框以 left 为中心定位（translateX(-50%)）：小三角形相对提示框左边缘的位置 = 图标中心 - 提示框左边缘
    setLayerActionTooltip({
      text,
      left,
      arrowLeft: Math.min(Math.max(center - left + halfWidth, 6), halfWidth * 2 - 6),
      top: Math.max(4, rect.top - 38),
    })
  }
  const hideLayerActionTooltip = () => setLayerActionTooltip(null)
  const layerSize = (layer: StudioGenerationLayer) => {
    const size = typeof layer.size === "string" ? layer.size.trim().replace(/[xX×]/g, "*") : ""
    return size || "-"
  }
  const layerBoundingBox = (layer: StudioGenerationLayer) => {
    const box = layer.boundingBox?.absolute ?? layer.boundingBox?.normalized
    return box?.length ? `[${box.join(",")}]` : "-"
  }
  const layerHidden = (layer: StudioGenerationLayer) => isStudioLayerHidden(props.result.id, layer.zIndex)
  const toggleLayerVisibility = (layer: StudioGenerationLayer) => {
    setStudioLayerHidden(props.result.id, layer.zIndex, !layerHidden(layer))
  }
  const downloadLayer = async (layer: StudioGenerationLayer) => {
    const source = mediaSrc(layer.image)
    if (!source) return
    try {
      const prepared = await prepareStudioMediaDownload({ source, fallbackMime: "image/png" })
      tracker.interaction({
        module: "studio",
        name: "layer-download",
        extend: JSON.stringify({ name: prepared.label, url: source }),
      })
      const result = await saveStudioMediaDownload({ source, ...prepared })
      if (result.saved) showFloatingNotice("success", language.t("studio.download.success"))
      else if (result.fallback) showFloatingNotice("error", language.t("studio.download.fallback"))
    } catch (error) {
      console.error("[studio] layer download failed", error)
      showFloatingNotice("error", language.t("common.requestFailed"))
    }
  }
  const showLayerTooltip = (item: HTMLElement, layer: StudioGenerationLayer) => {
    const rect = item.getBoundingClientRect()
    setLayerTooltipLayout(null)
    setLayerTooltip({
      description: layerPrompt(layer),
      size: layerSize(layer),
      bbox: layerBoundingBox(layer),
      left: Math.max(LAYER_TOOLTIP_MARGIN, rect.left - LAYER_TOOLTIP_GAP - LAYER_TOOLTIP_WIDTH),
      anchorY: rect.top + rect.height / 2,
    })
  }
  createEffect(() => {
    const tooltip = layerTooltip()
    if (!tooltip) return
    const height = layerTooltipRef?.offsetHeight ?? 0
    const maxTop = Math.max(LAYER_TOOLTIP_MARGIN, window.innerHeight - LAYER_TOOLTIP_MARGIN - height)
    const top = Math.min(Math.max(LAYER_TOOLTIP_MARGIN, tooltip.anchorY - height / 2), maxTop)
    const arrowTop = Math.min(Math.max(tooltip.anchorY - top, 10), Math.max(10, height - 10))
    setLayerTooltipLayout({ top, arrowTop })
  })
  const editorTitle = createMemo(() => {
    if (props.result.capability === "image.upscale") return capabilityLabel(props.result.capability)
    if (props.result.capability === "image.cutout") return capabilityLabel(props.result.capability)
    if (props.result.capability === "image.inpaint" || props.result.toolAction === "inpainting") return "智能重绘"
    if (props.result.capability === "image.outpaint" || props.result.toolAction === "outpainting") return "扩图"
    if (props.result.toolAction === "super_resolution") return "变清晰"
    if (props.result.toolAction === "cutout") return "抠图"
    return capabilityLabel(props.result.capability)
  })
  const detailTitle = createMemo(() => isEditResult()
    ? editorTitle()
    : props.result.detailTitle ?? buildStudioDisplayPrompt(props.result.prompt))
  const detailCopy = createMemo(() => {
    if (!isEditResult()) return props.result.prompt
    if (props.result.capability === "image.inpaint" || props.result.capability === "image.outpaint" || props.result.toolAction === "inpainting" || props.result.toolAction === "outpainting") {
      return props.result.detailPrompt?.trim() || "-"
    }
    return "-"
  })
  const layerCategories = createMemo(() =>
    Array.from(new Set(
      layerDetails()
        .map((layer) => layer.name?.trim())
        .filter((name): name is string => Boolean(name)),
    )),
  )
  const detailSectionTitle = createMemo(() => isLayerSeparation() ? "创意描述" : detailTitle())
  const detailSectionCopy = createMemo(() => {
    if (!isLayerSeparation()) return detailCopy()
    const categories = layerCategories()
    if (categories.length === 0) return LAYER_SEPARATION_DESCRIPTION_TEMPLATE
    return `${LAYER_SEPARATION_DESCRIPTION_PREFIX}（${categories.join("、")}等）${LAYER_SEPARATION_DESCRIPTION_SUFFIX}`
  })
  const resolution = createMemo(() => {
    if (props.image?.width && props.image.height) return `${props.image.width} x ${props.image.height}`
    // 「我的资产」详情的媒体行可能没有像素尺寸（provider 不返回），自定义尺寸时
    // 生成级 width/height 承载用户选择的尺寸，优先于按比例档推导的默认分辨率，
    // 保证与会话详情一致。
    if (props.result.width && props.result.height) return `${props.result.width} x ${props.result.height}`
    const dimensions = getDefaultDimensions(props.result.styleModel ?? props.result.model, props.result.aspectRatio)
    return dimensions ? `${dimensions.width} x ${dimensions.height}` : "-"
  })
  const modelLabel = createMemo(() => styleModelLabel(props.result.styleModel || props.result.model))
  return (
    <>
    <ScrollView class={`studio-detail-panel${isLayerSeparation() ? " studio-detail-panel--layer-separation" : ""}`}>
      <Show when={!props.hideCover && !isLayerSeparation()}>
        <div class="studio-detail-cover">
          <For each={props.result.images}>
            {(image, mediaIndex) => (
              <button
                type="button"
                onClick={() => {
                  tracker.interaction({ module: "studio", name: "canvas-detail-select", extend: JSON.stringify({ imageID: image.id }) })
                  props.onSelectImage(image.id)
                }}
                class="studio-detail-preview-button"
                classList={{ active: image.id === (props.selectedImageId ?? props.result.images[0]?.id) }}
              >
                <StudioMediaThumbnail
                  image={image}
                  class="studio-detail-preview-image"
                  duration={props.result.duration}
                  generationID={props.result.id}
                  mediaIndex={mediaIndex()}
                />
              </button>
            )}
          </For>
        </div>
      </Show>
      <section class="studio-detail-section" classList={{ "studio-detail-section--no-divider": props.hideCover || isLayerSeparation() }}>
        <div
          class="studio-detail-title"
          classList={{ "studio-detail-title--layer-separation": isLayerSeparation() }}
        >{detailSectionTitle()}</div>
        <p
          class="studio-detail-copy"
          classList={{ "studio-detail-copy--layer-separation": isLayerSeparation() }}
        >
          {detailSectionCopy()}
        </p>
      </section>
      <Show when={layerDetails().length > 0}>
        <section class="studio-detail-section studio-layer-details-section">
          <div class="studio-layer-details-title">图层分离（{layerDetails().length}）</div>
          <div class="studio-layer-details-list">
            <For each={layerDetails()}>
              {(layer) => (
                <div
                  class="studio-layer-details-item"
                  classList={{ "studio-layer-details-item--hidden": layerHidden(layer) }}
                  onMouseEnter={(event) => showLayerTooltip(event.currentTarget, layer)}
                  onMouseLeave={() => {
                    setLayerTooltip(null)
                    hideLayerActionTooltip()
                  }}
                >
                  <div class="studio-layer-details-canvas">
                    <img src={mediaSrc(layer.image)} alt={layer.name ?? ""} loading="lazy" decoding="async" />
                  </div>
                  <div class="studio-layer-details-prompt">{layerPrompt(layer)}</div>
                  <div class="studio-layer-details-actions">
                    <button
                      type="button"
                      class="studio-layer-details-action studio-layer-details-action--edit"
                      aria-label="图层编辑"
                      onMouseEnter={(event) => showLayerActionTooltip(event, "图层编辑")}
                      onMouseLeave={hideLayerActionTooltip}
                      onFocus={(event) => showLayerActionTooltip(event, "图层编辑")}
                      onBlur={hideLayerActionTooltip}
                      onClick={() => props.onLayerEdit?.(layer)}
                    >
                      <img src={layerRtPng} alt="" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      class="studio-layer-details-action studio-layer-details-action--download"
                      aria-label="下载图层"
                      onMouseEnter={(event) => showLayerActionTooltip(event, "下载图层")}
                      onMouseLeave={hideLayerActionTooltip}
                      onFocus={(event) => showLayerActionTooltip(event, "下载图层")}
                      onBlur={hideLayerActionTooltip}
                      onClick={() => void downloadLayer(layer)}
                    >
                      <img src={downloadLayerPng} alt="" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      class="studio-layer-details-action studio-layer-details-action--visibility"
                      aria-label={layerHidden(layer) ? "显示图层" : "隐藏图层"}
                      onMouseEnter={(event) => showLayerActionTooltip(event, layerHidden(layer) ? "显示图层" : "隐藏图层")}
                      onMouseLeave={hideLayerActionTooltip}
                      onFocus={(event) => showLayerActionTooltip(event, layerHidden(layer) ? "显示图层" : "隐藏图层")}
                      onBlur={hideLayerActionTooltip}
                      onClick={() => toggleLayerVisibility(layer)}
                    >
                      <img src={layerHidden(layer) ? eyeSlashPng : enhanceEyesPng} alt="" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </For>
          </div>
        </section>
      </Show>
      <Show when={!isLayerSeparation()}>
        <section class="studio-detail-section">
          <div class="studio-detail-section-title">生成信息</div>
          <InfoRow label="模型" value={modelLabel()} />
          <Show when={!isEditResult()}>
            <InfoRow label="比例" value={props.result.isCustom ? "自定义" : props.result.aspectRatio} />
          </Show>
          <Show when={isVideoResult()}>
            <InfoRow label="类型" value={props.result.videoMode === "first_last_frame" ? "首尾帧生成" : "文生视频"} />
            <InfoRow label="时长" value={props.result.duration ? `${props.result.duration}秒` : "-"} />
          </Show>
          <Show when={!isVideoResult() && !isEditResult()}>
            <InfoRow label="分辨率" value={resolution()} />
          </Show>
          <InfoRow label="数量" value={`${props.result.images.length}`} />
          <Show when={isVideoResult()}>
            <InfoRow label="分辨率" value={(props.result.videoQualityMode && STUDIO_VIDEO_RESOLUTION[props.result.videoQualityMode]?.toUpperCase()) || "-"} />
          </Show>
          <InfoRow label="当前" value={`${Math.max(props.result.images.findIndex((item) => item.id === (props.selectedImageId ?? props.result.images[0]?.id)) + 1, 1)}/${props.result.images.length}`} />
        </section>
        <section class="studio-detail-section">
          <Show when={!isEditResult()}>
            <div class="studio-detail-section-title">提示词</div>
            <p class="studio-detail-prompt">{(props.result.detailPrompt ?? props.result.displayPrompt ?? props.result.prompt)?.trim().split("\n")[0] || "-"}</p>
          </Show>
        </section>
      </Show>
    </ScrollView>
    <Portal>
      <Show when={layerTooltip()}>
        {(tooltip) => (
          <div
            ref={(el) => {
              layerTooltipRef = el
            }}
            class="studio-layer-details-tooltip"
            role="tooltip"
            style={{
              left: `${tooltip().left}px`,
              top: `${(layerTooltipLayout() ?? { top: tooltip().anchorY, arrowTop: 0 }).top}px`,
            }}
          >
            <div class="studio-layer-details-tooltip-title">图层信息</div>
            <div class="studio-layer-details-tooltip-content">
              <div class="studio-layer-details-tooltip-row">
                <span class="studio-layer-details-tooltip-label">描述</span>
                <span class="studio-layer-details-tooltip-value">{tooltip().description}</span>
              </div>
              <div class="studio-layer-details-tooltip-row">
                <span class="studio-layer-details-tooltip-label">尺寸</span>
                <span class="studio-layer-details-tooltip-value">{tooltip().size}</span>
              </div>
              <div class="studio-layer-details-tooltip-row">
                <span class="studio-layer-details-tooltip-label">bbox</span>
                <span class="studio-layer-details-tooltip-value">{tooltip().bbox}</span>
              </div>
            </div>
            <span
              class="studio-layer-details-tooltip-arrow"
              style={{ top: `${(layerTooltipLayout() ?? { top: tooltip().anchorY, arrowTop: 0 }).arrowTop}px` }}
            />
          </div>
        )}
      </Show>
      <Show when={layerActionTooltip()}>
        {(tooltip) => (
          <div
            class="studio-custom-tooltip studio-layer-action-tooltip fixed z-[1000]"
            role="tooltip"
            style={{
              left: `${tooltip().left}px`,
              top: `${tooltip().top}px`,
              transform: "translateX(-50%)",
            }}
          >
            {tooltip().text}
            <span class="studio-layer-action-tooltip-arrow" aria-hidden="true" style={{ left: `${tooltip().arrowLeft}px` }} />
          </div>
        )}
      </Show>
    </Portal>
    </>
  )
}
