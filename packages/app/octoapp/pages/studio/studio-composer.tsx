import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX, type Resource } from "solid-js"
import IconHost from "@/pages/_shell/icons/IconHost.svg"
import emptyPng from "../insight/icons/empty.png"
import audioNewPng from "./audio_new.png"
import questionmarkCirclePng from "./questionmark_circle.png"
import audioSpeakerPng from "./audio_speaker.png"
import { usePlatform } from "@/context/platform"
import { tracker } from "@/utils/tracker"
import { STUDIO_ASPECT_RATIOS, STUDIO_CAPABILITIES, STUDIO_STYLE_MODELS, capabilityLabel, isSeedreamStyleModel, styleModelLabel } from "./data"
import { getDefaultDimensions, getStudioImageAreaLimits, getStudioImageDimensionRange, isStudioCustomSizeValid, STUDIO_VIDEO_ASPECT_RATIOS, STUDIO_VIDEO_INPUT_MODES, STUDIO_VIDEO_MODES, SUPPORTED_STUDIO_CAPABILITIES, workspaceModeForCapability, type StudioVideoDuration, type StudioVideoFrameSlot, type StudioVideoInputMode, type StudioVideoMode, type StudioVideoQualityMode } from "./studio-shared"
import { MaterialMenu, type MaterialWordBook } from "./MaterialMenu"
import { StudioStyleTemplateMenu, type StudioStyleTemplateListInput, type StudioStyleTemplateListItem, type StudioStyleTemplateListResult } from "./studio-style-template-menu"
import {
  STUDIO_STYLE_TEMPLATE_DESCRIPTION_FIELDS,
  splitStyleTemplatePlayDescription,
  type StudioStyleDescriptionFieldId,
  type StudioTemplateStyleDescription,
} from "./studio-style-template-utils"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { showFloatingNotice } from "@/components/floating-notice"
import { createVoiceInput, VoiceInputButton, VoiceWave } from "../make/components/voice-input"
import type { StudioAsset, StudioAspectRatio, StudioCapability, StudioGenerationStatus } from "./types"
import { composerText, composerHTML, createRecommendationInput, stripComposerMentions } from "./studio-recommendation-input"
import { StudioVideoRiskContent } from "./studio-video-risk-dialog"

const STUDIO_VIDEO_GUIDE_URL = "https://www.volcengine.com/docs/82379/2222480?lang=zh"
const STUDIO_IMAGE_DRAG_TYPE = "application/x-octo-studio-image"
const STUDIO_AUDIO_PRESETS = [
  { tag: "背景音乐", label: "轻快的电子音乐", text: "背景播放轻快的电子音乐" },
  { tag: "环境音", label: "只有雨声", text: "只有雨声，无背景音乐" },
  { tag: "旁白", label: "平静男声", text: "用平静的男声中文旁白" },
  { tag: "音效", label: "ASMR 细节声", text: "清晰的磨砂玻璃刮擦声、绒布揉搓声" },
]
type StudioExtractStyleTemplate = Extract<StudioStyleTemplateListItem, { template_type: "extract_style" }>

export type StudioComposerMenu = "capability" | "style" | "settings" | "material" | "style-template" | null
export type StudioComposerInputField = "prompt" | "recipeMain" | "recipeExtra"
export type StudioComposerInputApi = {
  serialize: (field?: StudioComposerInputField) => string
  serializeText: (field?: StudioComposerInputField) => string
  serializeMentionImages: () => Record<string, string>
  restore: (html: string, field?: StudioComposerInputField) => void
  stripMentions: () => void
}

export function StudioIntro(): JSX.Element {
  return (
    <div class="studio-intro">
      <img src={IconHost} width={80} height={80} alt="" style={{ "flex-shrink": "0" }} />
      <div class="studio-intro-copy">
        <div class="studio-intro-title">Octo Studio</div>
        <div class="studio-intro-subtitle">一键创意落地，让视觉生产力触手可及</div>
      </div>
    </div>
  )
}

export function StudioComposer(props: {
  prompt: string
  capability: StudioCapability
  canGenerateVideo: boolean
  canUseSeedream: boolean
  canCreateStyleTemplate: boolean
  permissionStatus: "loading" | "ready" | "error"
  onRetryPermission: () => void
  styleModel: string
  maxReferenceImages: number
  aspectRatio: StudioAspectRatio
  count: 1 | 2 | 3 | 4
  customWidth: number
  customHeight: number
  isCustom: boolean
  assets: StudioAsset[]
  videoFrames: { first?: StudioAsset; last?: StudioAsset }
  videoDuration: StudioVideoDuration
  videoQualityMode: StudioVideoQualityMode
  videoMode: StudioVideoMode
  videoInputMode: StudioVideoInputMode
  videoGenerateAudio: boolean
  videoGenerateAudioNew?: boolean
  status: StudioGenerationStatus
  busy: boolean
  openMenu: StudioComposerMenu
  canSubmit: boolean
  selectedStyleTemplate?: StudioStyleTemplateListItem
  styleTemplateEditorOpen: boolean
  styleTemplateDescription?: StudioTemplateStyleDescription
  recipeMainPrompt: string
  recipeExtraPrompt: string
  wordBook?: Resource<MaterialWordBook[]>
  onPrompt: (value: string) => void
  onCapability: (value: StudioCapability) => void
  onStyleModel: (value: string) => void
  onAspectRatio: (value: StudioAspectRatio) => void
  onCount: (value: 1 | 2 | 3 | 4) => void
  onCustomWidth: (value: number) => void
  onCustomHeight: (value: number) => void
  onIsCustom: (value: boolean) => void
  onVideoDuration: (value: StudioVideoDuration) => void
  onVideoQualityMode: (value: StudioVideoQualityMode) => void
  onVideoMode: (value: StudioVideoMode) => void
  onVideoInputMode: (value: StudioVideoInputMode) => void
  onVideoGenerateAudio: (value: boolean) => void
  onOpenMenu: (value: StudioComposerMenu) => void
  onCreateTemplate?: () => void
  onListStyleTemplates?: (input: StudioStyleTemplateListInput) => Promise<StudioStyleTemplateListResult>
  onSelectStyleTemplate?: (item: StudioStyleTemplateListItem) => void
  onEditStyleTemplate?: (item: StudioStyleTemplateListItem) => void
  onRequestDeleteStyleTemplate?: (item: StudioStyleTemplateListItem) => void
  editingStyleTemplateIDs?: readonly number[]
  styleTemplateListRevision?: number
  onClearStyleTemplate?: () => void
  onStyleTemplateEditorOpen: (value: boolean) => void
  onStyleTemplateDescription: (field: StudioStyleDescriptionFieldId, value: string) => void
  onRestoreStyleTemplateDescription: (field: StudioStyleDescriptionFieldId) => void
  onRecipeMainPrompt: (value: string) => void
  onRecipeExtraPrompt: (value: string) => void
  onUnsupportedReferenceUpload?: () => void
  onReversePrompt?: () => void
  onRecommend?: () => void
  recommendationEnabled?: boolean
  recommendationExiting?: boolean
  actionsBlocked?: boolean
  onExitRecommendation?: () => void
  onRecoverRecommendation?: () => void
  onCancel?: () => void
  onSubmit: () => void
  onKeyDown: (event: KeyboardEvent) => void
  onPickFile: () => void
  onPickVideoFrame: (slot: StudioVideoFrameSlot) => void
  onPasteImage: (files: File[]) => void
  onDropFiles: (files: File[], slot?: StudioVideoFrameSlot) => void
  onDropImageUrl: (url: string, slot?: StudioVideoFrameSlot) => void
  onRemoveAsset: (id: string) => void
  onRemoveVideoFrame: (slot: StudioVideoFrameSlot) => void
  onSwapVideoFrames: () => void
  onToolClick?: () => void
  inputApi?: StudioComposerInputApi
  /** 当前 session 标识(路由 id):变化即切换会话,自动停止进行中的语音听写 */
  sessionKey?: string
}): JSX.Element {
  const platform = usePlatform()
  let inputRef!: HTMLDivElement
  let recommendationInput: ReturnType<typeof createRecommendationInput> | undefined
  let recipeMainRef!: HTMLSpanElement
  let recipeExtraRef!: HTMLSpanElement
  let pointerDownOpenMenu: typeof props.openMenu = null
  let referenceHoverFrame: number | undefined
  let dragDepth = 0
  let atTriggeredByTyping = false
  let pointerDownAtMenuOpen = false
  let activeMentionField: StudioComposerInputField = "prompt"
  const [composing, setComposing] = createSignal(false)
  const [dragActive, setDragActive] = createSignal(false)
  const [referenceExpanded, setReferenceExpanded] = createSignal(false)
  const [referenceHoverReady, setReferenceHoverReady] = createSignal(false)
  const [refPreview, setRefPreview] = createSignal<{ src: string; name: string; left: number; top: number } | null>(null)
  const referenceAssets = createMemo(() => props.assets.slice(0, props.maxReferenceImages))
  const referenceAsset = createMemo(() => referenceAssets()[0])
  const isImageGeneration = createMemo(() => props.capability === "image.generate")
  const isVideoGeneration = createMemo(() => props.capability === "video.generate")
  const isVideoFirstLastFrame = createMemo(() => isVideoGeneration() && props.videoInputMode === "first-last-frame")
  const isVideoMultiReference = createMemo(() => isVideoGeneration() && props.videoInputMode === "multi-reference")
  const isTemplateReferenceDisabled = createMemo(() => isImageGeneration() && props.selectedStyleTemplate?.reference_image_setting === "not_supported")
  const canAddReferenceAsset = createMemo(() => !isTemplateReferenceDisabled() && props.maxReferenceImages > 0 && referenceAssets().length < props.maxReferenceImages)
  const isSeedreamModel = createMemo(() => isSeedreamStyleModel(props.styleModel))
  const isEditingCapability = createMemo(() => Boolean(workspaceModeForCapability(props.capability)))
  const isRecipeTemplate = createMemo(() => isImageGeneration() && props.selectedStyleTemplate?.template_type === "preset_recipe")
  const selectedExtractStyleTemplate = createMemo(() => props.selectedStyleTemplate?.template_type === "extract_style" ? props.selectedStyleTemplate : undefined)
  const isTemplatePromptDisabled = createMemo(() => isImageGeneration() && props.selectedStyleTemplate?.prompt_setting === "not_supported")
  const showMentionEntry = createMemo(() => !props.recommendationEnabled && isImageGeneration() && isSeedreamModel())
  const mentionUnavailableReason = createMemo(() => {
    if (props.recommendationEnabled) return "AI推荐模式暂不支持 @ 引用"
    if (props.selectedStyleTemplate?.prompt_setting === "not_supported") return "该风格模板不支持输入提示词，无法添加 @ 引用"
    if (props.selectedStyleTemplate?.reference_image_setting === "not_supported") return "该风格模板不支持参考图，无法添加 @ 引用"
  })
  const canInsertMention = createMemo(() => showMentionEntry() && !mentionUnavailableReason())
  const recipeTemplateParts = createMemo(() => (
    props.selectedStyleTemplate?.template_type === "preset_recipe"
      ? splitStyleTemplatePlayDescription(props.selectedStyleTemplate.play_description ?? "")
      : undefined
  ))
  const isImeComposing = (event: KeyboardEvent) => event.isComposing || composing() || event.keyCode === 229
  const isBusy = createMemo(() => props.busy || props.status === "creating" || props.status === "queued" || props.status === "running" || props.status === "submitting")
  const toggleStyleTemplateEditor = () => {
    props.onOpenMenu(null)
    setMoreMenuOpen(false)
    props.onStyleTemplateEditorOpen(!props.styleTemplateEditorOpen)
  }
  onCleanup(() => {
    if (referenceHoverFrame !== undefined) cancelAnimationFrame(referenceHoverFrame)
    recommendationInput?.dispose()
  })
  createEffect((previousReferenceCount = 0) => {
    const referenceCount = referenceAssets().length
    if (!referenceCount) {
      setReferenceExpanded(false)
      setReferenceHoverReady(false)
      return referenceCount
    }
    if (previousReferenceCount) return referenceCount
    setReferenceExpanded(false)
    setReferenceHoverReady(false)
    referenceHoverFrame = requestAnimationFrame(() => {
      referenceHoverFrame = undefined
      setReferenceHoverReady(true)
    })
    return referenceCount
  }, 0)
  const resizeInput = () => {
    if (!inputRef) return
    inputRef.style.height = "auto"
    inputRef.style.height = `${Math.min(inputRef.scrollHeight, 180)}px`
  }
  const inputElement = (field: StudioComposerInputField) => {
    if (field === "recipeMain") return recipeMainRef
    if (field === "recipeExtra") return recipeExtraRef
    return inputRef
  }
  const activeInputFields = (): readonly StudioComposerInputField[] =>
    isTemplatePromptDisabled()
      ? []
      : isRecipeTemplate()
        ? ["recipeMain", "recipeExtra"]
        : ["prompt"]
  const voiceField = (): StudioComposerInputField | undefined => {
    if (isTemplatePromptDisabled() || isEditingCapability()) return undefined
    if (isRecipeTemplate() && !props.recommendationEnabled) return activeMentionField === "recipeExtra" ? "recipeExtra" : "recipeMain"
    return "prompt"
  }
  const voice = createVoiceInput({
    getTarget: () => {
      const field = voiceField()
      const element = field ? inputElement(field) : undefined
      if (!field || !element) return undefined
      return {
        insertText: (text: string) => {
          element.focus()
          document.execCommand("insertText", false, text)
          syncInputField(field)
        },
        focus: () => element.focus(),
      }
    },
    disabled: () => voiceField() === undefined,
  })
  createEffect(on(() => props.sessionKey, () => {
    voice.stop()
  }))
  const serializeMentionText = (element?: HTMLElement) => {
    if (!element) return ""
    let result = ""
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.textContent ?? ""
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const item = node as HTMLElement
      if (item.matches("[data-studio-recommendation-chip], [data-studio-recommendation-placeholder]")) return
      if (item.classList.contains("studio-composer-at-chip")) {
        result += `@${item.getAttribute("data-mention") ?? ""}`
        return
      }
      if (item.tagName === "BR") result += "\n"
      Array.from(item.childNodes).forEach(walk)
    }
    Array.from(element.childNodes).forEach(walk)
    return result.replace(/\u200B/g, "")
  }
  const syncInputField = (field: StudioComposerInputField) => {
    const element = inputElement(field)
    if (!element) return
    const text = composerText(element)
    if (text.trim() === "") element.innerHTML = ""
    if (field === "prompt") recommendationInput?.sync()
    if (field === "recipeMain") {
      props.onRecipeMainPrompt(text)
      return
    }
    if (field === "recipeExtra") {
      props.onRecipeExtraPrompt(text)
      return
    }
    props.onPrompt(text)
    resizeInput()
  }
  const attachMentionHover = (chip: HTMLElement, asset: StudioAsset) => {
    const img = chip.querySelector("img")
    if (!img) return
    const name = asset.name.replace(/\.[^.]+$/, "")
    chip.addEventListener("mouseenter", () => {
      const rect = img.getBoundingClientRect()
      const size = 140
      let left = rect.left + rect.width / 2 - size / 2
      let top = rect.top - size - 8
      left = Math.max(8, Math.min(left, window.innerWidth - size - 8))
      if (top < 8) top = 8
      setRefPreview({ src: asset.dataUrl, name, left, top })
    })
    chip.addEventListener("mouseleave", () => setRefPreview(null))
  }
  const insertMention = (asset: StudioAsset) => {
    if (!canInsertMention()) return
    const field = isRecipeTemplate()
      ? activeMentionField === "recipeExtra" ? "recipeExtra" : "recipeMain"
      : "prompt"
    const element = inputElement(field)
    if (!element) return
    element.focus()
    const sel = window.getSelection()
    if (!sel) return
    let range: Range
    if (sel.rangeCount && element.contains(sel.anchorNode)) {
      range = sel.getRangeAt(0)
      const node = range.startContainer
      if (node.nodeType === Node.TEXT_NODE && range.startOffset > 0 && (node.textContent ?? "")[range.startOffset - 1] === "@") {
        const offset = range.startOffset
        const text = node.textContent ?? ""
        node.textContent = text.slice(0, offset - 1) + text.slice(offset)
        range.setStart(node, offset - 1)
        range.collapse(true)
      }
      range.deleteContents()
    } else {
      range = document.createRange()
      range.selectNodeContents(element)
      range.collapse(false)
    }
    const name = asset.name.replace(/\.[^.]+$/, "")
    const chip = document.createElement("span")
    chip.className = "studio-composer-at-chip"
    chip.setAttribute("contenteditable", "false")
    chip.setAttribute("data-mention", name)
    const img = document.createElement("img")
    img.src = asset.dataUrl
    img.alt = asset.name
    chip.appendChild(img)
    const label = document.createElement("span")
    label.className = "studio-composer-at-chip-name"
    label.textContent = name
    chip.appendChild(label)
    attachMentionHover(chip, asset)
    range.insertNode(chip)
    const tail = document.createTextNode("\u200B")
    chip.after(tail)
    range.setStart(tail, 1)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
    syncInputField(field)
  }
  // 按一次退格直接删除光标前的 @ chip，避免先吃掉零宽空格再删 chip 的两次退格
  const deleteMentionBeforeCaret = (element?: HTMLElement) => {
    if (!element) return false
    const sel = window.getSelection()
    if (!sel || !sel.isCollapsed || !sel.rangeCount) return false
    const range = sel.getRangeAt(0)
    const node = range.startContainer
    if (node.nodeType !== Node.TEXT_NODE) return false
    const offset = range.startOffset
    const text = node.textContent ?? ""
    if (text[offset - 1] !== "\u200B") return false
    const chip = node.previousSibling as HTMLElement | null
    if (!chip || chip.nodeType !== Node.ELEMENT_NODE || !chip.classList.contains("studio-composer-at-chip")) return false
    const prevText = chip.previousSibling
    const nextText = node.nextSibling
    chip.remove()
    const before = text.slice(0, offset - 1)
    const after = text.slice(offset)
    const merged = before + after
    const caret = document.createRange()
    if (merged) {
      node.textContent = merged
      caret.setStart(node, before.length)
      caret.collapse(true)
      sel.removeAllRanges()
      sel.addRange(caret)
    } else {
      node.parentNode?.removeChild(node)
      sel.removeAllRanges()
      if (nextText) {
        caret.setStartBefore(nextText)
        caret.collapse(true)
        sel.addRange(caret)
      } else if (prevText) {
        caret.setStartAfter(prevText)
        caret.collapse(true)
        sel.addRange(caret)
      }
    }
    return true
  }
  const openMentionMenu = (triggeredByTyping = false) => {
    const reason = mentionUnavailableReason()
    if (reason) {
      setAtMenuOpen(false)
      props.onOpenMenu(null)
      showFloatingNotice("info", reason)
      return
    }
    atTriggeredByTyping = triggeredByTyping
    props.onOpenMenu(null)
    setVideoModeOpen(false)
    setAtMenuOpen(true)
  }
  const handleMentionKeyDown = (event: KeyboardEvent, field: StudioComposerInputField) => {
    activeMentionField = field
    if (event.key === "Enter" && isImeComposing(event)) return
    if (event.key === "Backspace" && !isImeComposing(event) && deleteMentionBeforeCaret(inputElement(field))) {
      event.preventDefault()
      syncInputField(field)
      return
    }
    if (event.key === "@" && !isImeComposing(event) && canInsertMention()) openMentionMenu(true)
    props.onKeyDown(event)
  }
  const [lastValidCustomLabel, setLastValidCustomLabel] = createSignal("")
  createEffect(on(() => props.styleModel, () => setLastValidCustomLabel("")))
  // 弹框打开时锁定 toolbar 自定义尺寸显示值，比例和张数实时同步
  const [committedCustomW, setCommittedCustomW] = createSignal(props.customWidth)
  const [committedCustomH, setCommittedCustomH] = createSignal(props.customHeight)
  const [committedIsCustom, setCommittedIsCustom] = createSignal(props.isCustom)
  const settingsOpen = createMemo(() => props.openMenu === "settings")
  createEffect(() => {
    if (!settingsOpen()) {
      // 弹框关闭，同步最新自定义尺寸到 toolbar
      setCommittedCustomW(props.customWidth)
      setCommittedCustomH(props.customHeight)
      setCommittedIsCustom(props.isCustom)
    }
  })
  const imageSettingsLabel = createMemo(() => {
    // 比例和张数实时同步（点击即生效），自定义尺寸在弹框打开时锁定避免打字过程中闪烁
    const aspectRatio = props.aspectRatio
    const customW = settingsOpen() ? committedCustomW() : props.customWidth
    const customH = settingsOpen() ? committedCustomH() : props.customHeight
    const isCustomState = settingsOpen() ? committedIsCustom() : props.isCustom
    const isCustom = isCustomState && customW > 0 && customH > 0
    let ratio: string
    if (isCustom) {
      const label = `${customW}×${customH}`
      const valid = isStudioCustomSizeValid(props.styleModel, customW, customH)
      if (valid) setLastValidCustomLabel(label)
      ratio = valid ? label : (lastValidCustomLabel() || aspectRatio)
    } else {
      ratio = aspectRatio
    }
    const isCustomValid = isCustom && ratio !== aspectRatio
    const iconStyle = () => {
      if (isCustomValid) return { "--icon-w": "12px", "--icon-h": "12px" }
      const item = aspectRatio
      switch (item) {
        case "1:1": return { "--icon-w": "10.5px", "--icon-h": "10.5px" }
        case "2:3": return { "--icon-w": "9.32px", "--icon-h": "12.82px" }
        case "3:2": return { "--icon-w": "12.82px", "--icon-h": "9.32px" }
        case "3:4": return { "--icon-w": "10.5px", "--icon-h": "11.68px" }
        case "4:3": return { "--icon-w": "11.68px", "--icon-h": "10.5px" }
        case "9:16": return { "--icon-w": "9.04px", "--icon-h": "14px" }
        case "16:9": return { "--icon-w": "14px", "--icon-h": "9.04px" }
        default: return { "--icon-w": "12px", "--icon-h": "12px" }
      }
    }
    return (
      <>
        <Show when={!isCustomValid}>
          <span
            class="studio-composer-icon-tool-ratio-icon"
            style={iconStyle()}
          />
        </Show>
        <span class="studio-composer-icon-tool-text">{ratio}</span>
        <span class="studio-composer-icon-tool-sep" />
        <span class="studio-composer-icon-tool-text">{props.count}</span>
      </>
    )
  })

  // Refs for measuring button positions — dropdowns are rendered outside
  // .studio-composer-toolbar-items (which has overflow:hidden) so they
  // need explicit left positioning to align with their buttons.
  let toolbarRef!: HTMLDivElement
  const buttonRefs = new Map<string, HTMLElement>()
  const anchorRefs = new Map<string, HTMLDivElement>()

  // Toolbar overflow detection
  const [toolbarOverflow, setToolbarOverflow] = createSignal<string[]>([])
  const [styleExpanded, setStyleExpanded] = createSignal(false)
  const [moreMenuOpen, setMoreMenuOpen] = createSignal(false)
  const [moreMenuTick, setMoreMenuTick] = createSignal(0)
  const [videoModeOpen, setVideoModeOpen] = createSignal(false)
  let videoModeBtnRef!: HTMLDivElement
  let videoModeAnchorRef!: HTMLDivElement
  const [videoInputModeOpen, setVideoInputModeOpen] = createSignal(false)
  let videoInputModeBtnRef!: HTMLDivElement
  let videoInputModeAnchorRef!: HTMLDivElement
  const [atMenuOpen, setAtMenuOpen] = createSignal(false)
  let atAnchorRef!: HTMLDivElement
  const [audioInfoOpen, setAudioInfoOpen] = createSignal(false)
  const [audioInfoTick, setAudioInfoTick] = createSignal(0)
  let audioInfoBtnRef!: HTMLSpanElement
  let audioInfoHoverTimeout: ReturnType<typeof setTimeout> | undefined
  const videoModeLabel = createMemo(() => STUDIO_VIDEO_MODES.find((item) => item.value === props.videoMode)?.label ?? "全能参考")
  const videoInputModeLabel = createMemo(() => STUDIO_VIDEO_INPUT_MODES.find((item) => item.value === props.videoInputMode)?.label ?? "首尾帧")
  const toggleVideoGenerateAudio = () => {
    const next = !props.videoGenerateAudio
    tracker.interaction({ module: "studio", name: "video-audio-toggle", extend: JSON.stringify({ enabled: next }) })
    props.onOpenMenu(null)
    setVideoModeOpen(false)
    setVideoInputModeOpen(false)
    setAtMenuOpen(false)
    props.onVideoGenerateAudio(next)
    if (next) return
    setAudioInfoOpen(false)
  }
  // 说明气泡：悬停在 ⓘ 图标上显示，移开后收起；从图标移入气泡本体不收起
  const showAudioInfo = () => {
    clearTimeout(audioInfoHoverTimeout)
    audioInfoHoverTimeout = undefined
    setAudioInfoOpen(true)
  }
  const scheduleHideAudioInfo = () => {
    if (!audioInfoOpen()) return
    clearTimeout(audioInfoHoverTimeout)
    audioInfoHoverTimeout = setTimeout(() => setAudioInfoOpen(false), 150)
  }
  const closeAudioInfo = () => {
    clearTimeout(audioInfoHoverTimeout)
    audioInfoHoverTimeout = undefined
    setAudioInfoOpen(false)
  }
  onCleanup(() => clearTimeout(audioInfoHoverTimeout))
  const audioInfoStyle = (): JSX.CSSProperties => {
    audioInfoTick()
    if (!audioInfoBtnRef) return {}
    const rect = audioInfoBtnRef.getBoundingClientRect()
    const bottom = `${window.innerHeight - rect.top + 8}px`
    if (toolbarOverflow().includes("videoAudio")) {
      return {
        position: "fixed",
        bottom,
        left: `${Math.max(8, Math.min(rect.left, window.innerWidth - 278))}px`,
      }
    }
    return {
      position: "fixed",
      bottom,
      right: `${Math.max(8, window.innerWidth - rect.right)}px`,
    }
  }
  const audioInfoArrowStyle = (): JSX.CSSProperties => {
    audioInfoTick()
    if (!audioInfoBtnRef) return {}
    const rect = audioInfoBtnRef.getBoundingClientRect()
    const center = rect.left + rect.width / 2
    if (toolbarOverflow().includes("videoAudio")) {
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - 278))
      return { left: `${Math.max(12, Math.min(center - left - 5, 246))}px` }
    }
    return { right: `${Math.max(12, Math.min(window.innerWidth - Math.max(8, window.innerWidth - rect.right) - center - 5, 246))}px` }
  }
  const insertAudioPreset = (text: string) => {
    tracker.interaction({ module: "studio", name: "video-audio-preset-insert" })
    const current = props.prompt.trim()
    props.onPrompt(current ? `${current.replace(/[，。,.]$/, "")}，${text}。` : `${text}。`)
  }
  const moreMenuStyle = (): JSX.CSSProperties => {
    // 窗口尺寸变化时重新计算位置，使菜单跟随更多按钮
    moreMenuTick()
    if (!moreButtonRef) return {}
    const rect = moreButtonRef.getBoundingClientRect()
    const menuWidth = 190
    const left = Math.max(0, Math.min(rect.left, window.innerWidth - menuWidth - 8))
    return { position: "fixed", bottom: `${window.innerHeight - rect.top + 4}px`, left: `${left}px` }
  }
  let toolbarItemsRef!: HTMLDivElement
  let moreButtonRef!: HTMLButtonElement
  const itemWidthCache = new Map<string, number>()

  const toolbarItemKeys = createMemo(() => {
    if (isImageGeneration()) return showMentionEntry()
      ? ["capability", "style", "settings", "at", "style-template", "reverse", "material"]
      : ["capability", "style", "settings", "style-template", "reverse", "material"]
    if (isVideoGeneration()) return ["capability", "videoMode", "videoInputMode", "settings", "videoAudio"]
    return ["capability"]
  })

  function checkToolbarOverflow() {
    if (!toolbarItemsRef) return
    // 录音时工具栏按钮被 voice-active 隐藏,隐藏元素测量值为 0 会污染宽度缓存,跳过
    if (voice.recording()) return
    const containerWidth = toolbarItemsRef.clientWidth
    // 无真实布局(隐藏/测试环境)时测量值不可信:style 按钮靠 scrollWidth 估算出非零宽,
    // 其余项为 0,会算出假溢出并误关已展开的弹框
    if (containerWidth <= 0) return
    const keys = toolbarItemKeys()
    const moreBtnWidth = 40 // 32px button + 8px gap

    // Cache item widths from DOM
    const items = toolbarItemsRef.querySelectorAll<HTMLElement>('[data-toolbar-item]')
    for (const item of items) {
      const key = item.dataset.toolbarItem
      if (key && item.offsetWidth > 0) itemWidthCache.set(key, item.offsetWidth)
    }

    // Measure style label natural width to decide if it can be fully shown
    const styleLabel = toolbarItemsRef.querySelector<HTMLElement>('[data-toolbar-item="style"] .studio-composer-tool-label')
    let styleNaturalWidth = 0
    let styleTruncatedWidth = 0
    // style 溢出到更多菜单时元素 display:none,scrollWidth=0 会把宽度缓存污染成 70 并引起溢出状态抖动,跳过测量沿用可见时的缓存
    if (styleLabel && !toolbarOverflow().includes("style")) {
      // natural button width = label content + padding(24) + caret(16) + gap(2)
      const naturalWidth = styleLabel.scrollWidth + 42
      styleNaturalWidth = Math.max(70, naturalWidth)
      styleTruncatedWidth = Math.max(70, Math.min(naturalWidth, 98))
      itemWidthCache.set("style", styleTruncatedWidth)
    }

    // Try fitting everything with the style label fully shown
    if (styleNaturalWidth > styleTruncatedWidth) {
      let totalExpanded = 0
      for (const key of keys) {
        const w = key === "style" ? styleNaturalWidth : (itemWidthCache.get(key) ?? 0)
        totalExpanded += w + 8 // item + gap
      }
      if (totalExpanded > 0) totalExpanded -= 8 // remove last gap
      if (totalExpanded <= containerWidth) {
        setStyleExpanded(true)
        if (toolbarOverflow().length > 0) setToolbarOverflow([])
        return
      }
    }

    // Width not enough — keep style label truncated (current style)
    setStyleExpanded(false)

    // Calculate total width of all items
    let totalWidth = 0
    for (const key of keys) {
      totalWidth += (itemWidthCache.get(key) ?? 0) + 8 // item + gap
    }
    if (totalWidth > 0) totalWidth -= 8 // remove last gap
    if (totalWidth <= containerWidth) {
      if (toolbarOverflow().length > 0) setToolbarOverflow([])
      return
    }

    // Hide items from the end until remaining + more button fits
    // capability(能力切换)始终保留;style/videoMode 等第二项在极窄宽度也允许溢出,
    // 否则 capability+第二项+更多按钮超出容器宽时,更多按钮(容器 overflow:hidden 的最后一个子元素)会被裁切
    const overflow: string[] = []
    let visibleWidth = totalWidth
    for (let i = keys.length - 1; i >= 1; i--) {
      const key = keys[i]
      const w = (itemWidthCache.get(key) ?? 0) + 8
      visibleWidth -= w
      overflow.push(key)
      if (visibleWidth + moreBtnWidth <= containerWidth) break
    }
    if (overflow.filter(k => (itemWidthCache.get(k) ?? 0) > 0).length < 1) {
      if (toolbarOverflow().length > 0) setToolbarOverflow([])
      return
    }
    // More button is shown — if the remaining slack can fit the full style label, expand it
    if (styleNaturalWidth > styleTruncatedWidth) {
      const visibleExpanded = visibleWidth - styleTruncatedWidth + styleNaturalWidth
      if (visibleExpanded + moreBtnWidth <= containerWidth) setStyleExpanded(true)
    }
    const current = toolbarOverflow()
    if (overflow.length !== current.length || !overflow.every((k, i) => k === current[i])) {
      setToolbarOverflow(overflow)
    }
  }

  onMount(() => {
    if (inputRef && props.prompt && !isTemplatePromptDisabled() && !isRecipeTemplate()) inputRef.innerText = props.prompt
    if (props.inputApi) {
      props.inputApi.serialize = (field = "prompt") => activeInputFields().includes(field) && inputElement(field) ? composerHTML(inputElement(field)!) : ""
      props.inputApi.serializeText = (field = "prompt") => activeInputFields().includes(field) ? serializeMentionText(inputElement(field)) : ""
      props.inputApi.serializeMentionImages = () => {
        const map: Record<string, string> = {}
        if (props.recommendationEnabled) return map
        for (const field of activeInputFields()) {
          const element = inputElement(field)
          if (!element) continue
          for (const chip of element.querySelectorAll<HTMLElement>(".studio-composer-at-chip")) {
            const name = chip.getAttribute("data-mention") ?? ""
            const img = chip.querySelector("img")
            if (name && img) map[name] = img.src
          }
        }
        return map
      }
      props.inputApi.restore = (html, field = "prompt") => {
        if (!activeInputFields().includes(field)) return
        const element = inputElement(field)
        if (!element) return
        element.innerHTML = html
        const byName = new Map(referenceAssets().map((a) => [a.name.replace(/\.[^.]+$/, ""), a]))
        for (const chip of element.querySelectorAll<HTMLElement>(".studio-composer-at-chip")) {
          const asset = byName.get(chip.getAttribute("data-mention") ?? "")
          if (asset) attachMentionHover(chip, asset)
        }
        syncInputField(field)
        queueMicrotask(resizeInput)
      }
      props.inputApi.stripMentions = () => {
        for (const field of activeInputFields()) {
          const element = inputElement(field)
          if (!element) continue
          if (stripComposerMentions(element)) syncInputField(field)
        }
      }
    }
    requestAnimationFrame(() => {
      checkToolbarOverflow()
      resizeInput()
    })
    const observer = new ResizeObserver(() => checkToolbarOverflow())
    if (toolbarItemsRef) observer.observe(toolbarItemsRef)
    onCleanup(() => observer.disconnect())
  })

  createEffect(() => {
    props.prompt
    queueMicrotask(resizeInput)
    props.styleModel
    props.customWidth
    props.customHeight
    props.isCustom
    props.aspectRatio
    props.count
    props.capability
    props.recommendationEnabled
    props.videoGenerateAudio
    props.videoGenerateAudioNew
    toolbarOverflow()
    requestAnimationFrame(() => checkToolbarOverflow())
  })

  createEffect(() => {
    const prompt = props.prompt
    if (!inputRef || isTemplatePromptDisabled() || isRecipeTemplate()) return
    if (prompt !== composerText(inputRef)) {
      if (prompt === "") inputRef.innerHTML = ""
      else inputRef.innerText = prompt
      queueMicrotask(resizeInput)
    }
    props.recommendationEnabled
    recommendationInput?.sync()
  })
  createEffect(() => {
    const assets = referenceAssets()
    const validNames = new Set(assets.map((a) => a.name.replace(/\.[^.]+$/, "")))
    for (const field of activeInputFields()) {
      const element = inputElement(field)
      if (!element) continue
      let changed = false
      for (const chip of element.querySelectorAll<HTMLElement>(".studio-composer-at-chip")) {
        if (validNames.has(chip.getAttribute("data-mention") ?? "")) continue
        const next = chip.nextSibling
        if (next && next.nodeType === Node.TEXT_NODE && (next.textContent ?? "")[0] === "\u200B") next.remove()
        chip.remove()
        changed = true
      }
      if (changed) syncInputField(field)
    }
  })

  createEffect(() => {
    if (canInsertMention()) return
    setAtMenuOpen(false)
    setRefPreview(null)
  })

  createEffect(() => {
    const value = props.recipeMainPrompt
    if (!recipeMainRef) return
    if (recipeMainRef.innerText.replace(/\u200B/g, "") !== value) recipeMainRef.innerText = value
  })

  createEffect(() => {
    const value = props.recipeExtraPrompt
    if (!recipeExtraRef) return
    if (recipeExtraRef.innerText.replace(/\u200B/g, "") !== value) recipeExtraRef.innerText = value
  })

  // Close more menu on outside click
  createEffect(() => {
    if (!moreMenuOpen()) return
    const handler = (e: MouseEvent) => {
      if (moreButtonRef?.contains(e.target as Node)) return
      if (moreMenuRef?.contains(e.target as Node)) return
      if ((e.target as HTMLElement)?.closest(".studio-composer-toolbar-more-menu")) return
      if ((e.target as HTMLElement)?.closest(".studio-composer-dropdown-anchor")) return
      if ((e.target as HTMLElement)?.closest(".studio-composer-audio-popover")) return
      setMoreMenuOpen(false)
    }
    document.addEventListener("pointerdown", handler)
    onCleanup(() => document.removeEventListener("pointerdown", handler))
  })

  // 更多菜单展开时，窗口尺寸变化重新定位以跟随更多按钮
  createEffect(() => {
    if (!moreMenuOpen()) return
    const onResize = () => requestAnimationFrame(() => setMoreMenuTick((v) => v + 1))
    window.addEventListener("resize", onResize)
    onCleanup(() => window.removeEventListener("resize", onResize))
  })

  // 说明气泡打开时窗口尺寸变化需重新定位
  createEffect(() => {
    if (!audioInfoOpen()) return
    const onResize = () => requestAnimationFrame(() => setAudioInfoTick((v) => v + 1))
    window.addEventListener("resize", onResize)
    onCleanup(() => window.removeEventListener("resize", onResize))
  })

  // 离开视频生成或关闭开关时收起说明气泡
  createEffect(() => {
    if (!isVideoGeneration() || !props.videoGenerateAudio) setAudioInfoOpen(false)
  })

  // Close more menu when a popup opens from toolbar (not from more menu)
  createEffect(() => {
    const menu = props.openMenu
    if (menu && !toolbarOverflow().includes(menu)) {
      setMoreMenuOpen(false)
    }
  })

  // 更多按钮不显示时（工具栏无溢出）自动收起更多菜单
  createEffect(() => {
    if (moreMenuOpen() && toolbarOverflow().length === 0) {
      setMoreMenuOpen(false)
    }
  })

  // 弹窗打开时，若对应按钮进入溢出区且更多菜单未展开 → 关闭弹窗
  createEffect(() => {
    const menu = props.openMenu
    if (!menu) return
    const overflow = toolbarOverflow()
    if (overflow.includes(menu) && !moreMenuOpen()) {
      props.onOpenMenu(null)
    }
  })

  let moreMenuRef!: HTMLDivElement

  // 弹框向上可用空间边界：最近的裁切祖先（overflow 非 visible），无则用视口顶部
  function dropdownBoundaryTop() {
    let el: HTMLElement | null = toolbarRef
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el)
      if (style.overflowX !== "visible" || style.overflowY !== "visible") return el.getBoundingClientRect().top
      el = el.parentElement
    }
    return 8
  }

  // 窗口高度不足时收窄弹框高度，避免顶部内容被裁切
  function clampDropdownHeight(popup: HTMLElement, anchorBottom: number) {
    const available = anchorBottom - dropdownBoundaryTop() - 16
    if (available < popup.offsetHeight) {
      popup.style.maxHeight = `${Math.max(120, available)}px`
      popup.style.minHeight = "0"
    } else {
      popup.style.maxHeight = ""
      popup.style.minHeight = ""
    }
  }

  function positionDropdown(menu: typeof props.openMenu) {
    if (!menu) return
    const overflow = toolbarOverflow()
    const anchor = anchorRefs.get(menu)
    if (!anchor || !toolbarRef) return

    if (overflow.includes(menu) && moreMenuRef) {
      // 默认在更多菜单右侧、底部对齐；窗口放不下时翻到左侧，仍放不下则收窄宽度
      const menuRect = moreMenuRef.getBoundingClientRect()
      const toolbarRect = toolbarRef.getBoundingClientRect()
      anchor.style.top = "auto"
      // .studio-menu has bottom:calc(100%+16px), so offset by -16 to align
      anchor.style.bottom = `${toolbarRect.bottom - menuRect.bottom - 16}px`
      const popup = anchor.firstElementChild as HTMLElement
      if (popup) {
        popup.style.maxWidth = ""
        popup.style.minWidth = ""
        const naturalWidth = popup.offsetWidth
        const rightSpace = window.innerWidth - menuRect.right - 8
        const leftSpace = menuRect.left - toolbarRect.left - 8
        if (naturalWidth > rightSpace && naturalWidth <= leftSpace) {
          // 右侧放不下：翻到更多菜单左侧
          anchor.style.left = `${menuRect.left - toolbarRect.left - naturalWidth - 1}px`
        } else if (naturalWidth > rightSpace) {
          // 两侧都放不下：收窄到较宽一侧并沿其对齐（宽度由 min/max 同值精确固定，锚点为 0 宽不能只靠 max-width）
          const space = Math.max(200, Math.max(rightSpace, leftSpace))
          popup.style.minWidth = `${space}px`
          popup.style.maxWidth = `${space}px`
          anchor.style.left = rightSpace >= leftSpace
            ? `${menuRect.right - toolbarRect.left + 1}px`
            : `${Math.max(0, menuRect.left - toolbarRect.left - space - 1)}px`
        } else {
          anchor.style.left = `${menuRect.right - toolbarRect.left + 1}px`
        }
        clampDropdownHeight(popup, menuRect.bottom)
      } else {
        anchor.style.left = `${menuRect.right - toolbarRect.left + 1}px`
      }
      return
    }

    const btn = buttonRefs.get(menu)
    if (!btn) return
    const btnRect = btn.getBoundingClientRect()
    const toolbarRect2 = toolbarRef.getBoundingClientRect()
    const popup = anchor.firstElementChild as HTMLElement
    if (window.innerWidth < 1024) {
      // 窄视口：弹窗与按钮居中对齐，空间不足时自动收窄避免被 overflow:hidden 裁切
      if (popup) {
        popup.style.maxWidth = ""
        popup.style.minWidth = ""
        const naturalWidth = popup.offsetWidth
        if (naturalWidth > 0) {
          const availableWidth = window.innerWidth - toolbarRect2.left - 16
          if (availableWidth < naturalWidth) {
            popup.style.minWidth = `${availableWidth}px`
            popup.style.maxWidth = `${availableWidth}px`
            anchor.style.left = "0px"
          } else {
            const btnCenter = btnRect.left - toolbarRect2.left + btnRect.width / 2
            let left = btnCenter - naturalWidth / 2
            const maxLeft = window.innerWidth - 8 - naturalWidth - toolbarRect2.left
            left = Math.max(0, Math.min(left, maxLeft))
            anchor.style.left = `${left}px`
          }
        } else {
          anchor.style.left = `${btnRect.left - toolbarRect2.left}px`
        }
      } else {
        anchor.style.left = `${btnRect.left - toolbarRect2.left}px`
      }
    } else {
      // 宽视口：保持原有左对齐行为，不约束弹窗宽度
      if (popup) {
        popup.style.maxWidth = ""
        popup.style.minWidth = ""
      }
      anchor.style.left = `${btnRect.left - toolbarRect2.left}px`
    }
    if (popup) clampDropdownHeight(popup, btnRect.top)
    anchor.style.top = ""
    anchor.style.bottom = ""
  }

  createEffect(() => {
    const menu = props.openMenu
    if (!menu) return
    // 工具栏溢出变化时重新定位：按钮在工具栏与更多菜单间切换时弹框需重新对齐
    toolbarOverflow()
    // Defer measurement to next microtask so the DOM has updated
    queueMicrotask(() => positionDropdown(menu))
    // 窗口尺寸变化时重新定位收窄，避免弹框内容被裁切
    const onResize = () => queueMicrotask(() => positionDropdown(menu))
    window.addEventListener("resize", onResize)
    // 弹框内容异步加载（如词书数据）撑大尺寸时重新定位，避免超出可视区被遮挡
    const observer = new ResizeObserver(() => queueMicrotask(() => positionDropdown(menu)))
    queueMicrotask(() => {
      const popup = anchorRefs.get(menu)?.firstElementChild
      if (popup) observer.observe(popup)
    })
    onCleanup(() => {
      window.removeEventListener("resize", onResize)
      observer.disconnect()
    })
  })

  // 视频模式弹框：打开时关闭其它弹框，并左对齐定位到按钮
  createEffect(() => {
    if (props.openMenu) setVideoModeOpen(false)
    if (props.openMenu) setVideoInputModeOpen(false)
    if (props.openMenu) setAtMenuOpen(false)
  })

  createEffect(() => {
    if (!videoModeOpen()) return
    queueMicrotask(() => {
      if (!videoModeAnchorRef || !toolbarRef) return
      const toolbarRect = toolbarRef.getBoundingClientRect()
      if (toolbarOverflow().includes("videoMode") && moreMenuRef) {
        // videoMode 溢出到更多菜单:弹框定位到更多菜单右侧
        const menuRect = moreMenuRef.getBoundingClientRect()
        videoModeAnchorRef.style.left = `${menuRect.right - toolbarRect.left + 1}px`
        videoModeAnchorRef.style.top = "auto"
        videoModeAnchorRef.style.bottom = `${toolbarRect.bottom - menuRect.bottom - 8}px`
        return
      }
      if (!videoModeBtnRef) return
      const btnRect = videoModeBtnRef.getBoundingClientRect()
      videoModeAnchorRef.style.left = `${btnRect.left - toolbarRect.left}px`
      videoModeAnchorRef.style.top = ""
      videoModeAnchorRef.style.bottom = ""
    })
  })

  createEffect(() => {
    if (!videoInputModeOpen()) return
    queueMicrotask(() => {
      if (!videoInputModeAnchorRef || !toolbarRef) return
      const toolbarRect = toolbarRef.getBoundingClientRect()
      if (toolbarOverflow().includes("videoInputMode") && moreMenuRef) {
        const menuRect = moreMenuRef.getBoundingClientRect()
        videoInputModeAnchorRef.style.left = `${menuRect.right - toolbarRect.left + 1}px`
        videoInputModeAnchorRef.style.top = "auto"
        videoInputModeAnchorRef.style.bottom = `${toolbarRect.bottom - menuRect.bottom - 8}px`
        return
      }
      if (!videoInputModeBtnRef) return
      const btnRect = videoInputModeBtnRef.getBoundingClientRect()
      videoInputModeAnchorRef.style.left = `${btnRect.left - toolbarRect.left}px`
      videoInputModeAnchorRef.style.top = ""
      videoInputModeAnchorRef.style.bottom = ""
    })
  })

  createEffect(() => {
    if (!atMenuOpen()) return
    if (!atTriggeredByTyping) {
      queueMicrotask(() => {
        if (!atAnchorRef || !toolbarRef) return
        const toolbarRect = toolbarRef.getBoundingClientRect()
        if (toolbarOverflow().includes("at") && moreMenuRef) {
          const menuRect = moreMenuRef.getBoundingClientRect()
          atAnchorRef.style.position = ""
          atAnchorRef.style.left = `${menuRect.right - toolbarRect.left + 1}px`
          atAnchorRef.style.top = "auto"
          atAnchorRef.style.bottom = `${toolbarRect.bottom - menuRect.bottom - 8}px`
          atAnchorRef.style.height = ""
          return
        }
        const btn = buttonRefs.get("at")
        if (!btn) return
        const btnRect = btn.getBoundingClientRect()
        atAnchorRef.style.position = ""
        atAnchorRef.style.left = `${btnRect.left - toolbarRect.left}px`
        atAnchorRef.style.top = ""
        atAnchorRef.style.bottom = ""
        atAnchorRef.style.height = ""
      })
      return
    }
    // 输入 @ 时，字符要等 keydown 默认动作执行后才插入 DOM，
    // 故推迟到下一帧布局完成后再测量 @ 的位置，否则拿不到 @ 的 rect 而回退到按钮位置。
    if (atAnchorRef) atAnchorRef.style.visibility = "hidden"
    requestAnimationFrame(() => {
      if (!atAnchorRef) return
      const positionAtButton = () => {
        if (!toolbarRef) return
        const btn = buttonRefs.get("at")
        if (!btn) return
        const btnRect = btn.getBoundingClientRect()
        const toolbarRect = toolbarRef.getBoundingClientRect()
        atAnchorRef.style.visibility = ""
        atAnchorRef.style.position = ""
        atAnchorRef.style.left = `${btnRect.left - toolbarRect.left}px`
        atAnchorRef.style.top = ""
        atAnchorRef.style.bottom = ""
        atAnchorRef.style.height = ""
      }
      const sel = window.getSelection()
      if (!sel || !sel.rangeCount) return positionAtButton()
      const range = sel.getRangeAt(0)
      const node = range.startContainer
      if (node.nodeType !== Node.TEXT_NODE || range.startOffset <= 0 || (node.textContent ?? "")[range.startOffset - 1] !== "@") return positionAtButton()
      const atRange = document.createRange()
      atRange.setStart(node, range.startOffset - 1)
      atRange.setEnd(node, range.startOffset)
      const atRect = atRange.getBoundingClientRect()
      const menuWidth = 200
      let left = atRect.right
      if (left + menuWidth > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - menuWidth)
      atAnchorRef.style.visibility = ""
      atAnchorRef.style.position = "fixed"
      atAnchorRef.style.left = `${left}px`
      atAnchorRef.style.bottom = `${window.innerHeight - atRect.top}px`
      atAnchorRef.style.top = ""
      atAnchorRef.style.height = "0"
    })
  })

  onMount(() => {
    // Re-measure on resize in case button widths change
    const observer = new ResizeObserver(() => {
      if (props.openMenu) positionDropdown(props.openMenu)
    })
    if (toolbarRef) observer.observe(toolbarRef)
    onCleanup(() => observer.disconnect())
  })

  // 窗口尺寸变化时重新定位弹窗（居中弹窗可能在窄窗口下溢出视口）
  createEffect(() => {
    const menu = props.openMenu
    if (!menu) return
    const onResize = () => positionDropdown(menu)
    window.addEventListener("resize", onResize)
    onCleanup(() => window.removeEventListener("resize", onResize))
  })

  function handlePaste(event: ClipboardEvent) {
    if (isImageGeneration() || isVideoGeneration()) {
      const files = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file))
      if (files.length) {
        event.preventDefault()
        props.onPasteImage(files)
        return
      }
    }
    event.preventDefault()
    const text = event.clipboardData?.getData("text/plain") ?? ""
    if (text) document.execCommand("insertText", false, text)
  }

  function handleTextOnlyPaste(event: ClipboardEvent) {
    event.preventDefault()
    const text = event.clipboardData?.getData("text/plain") ?? ""
    if (text) document.execCommand("insertText", false, text)
  }

  const canDropImages = () => isVideoGeneration() || (isImageGeneration() && !isTemplateReferenceDisabled())
  const isImageUrl = (value: string) => /^data:image\//i.test(value) || /^https?:\/\//i.test(value) || value.startsWith("/")
  const imageFiles = (dataTransfer: DataTransfer) => Array.from(dataTransfer.files).filter((file) => file.type.startsWith("image/"))
  const draggedImageUrl = (dataTransfer: DataTransfer) => {
    const custom = dataTransfer.getData(STUDIO_IMAGE_DRAG_TYPE)
    if (isImageUrl(custom)) return custom
    const uri = dataTransfer.getData("text/uri-list").split("\n").map((value) => value.trim()).find((value) => value && !value.startsWith("#"))
    if (uri && isImageUrl(uri)) return uri
    const text = dataTransfer.getData("text/plain").trim()
    if (isImageUrl(text)) return text
    const image = new DOMParser().parseFromString(dataTransfer.getData("text/html"), "text/html").querySelector("img")?.src
    if (image && isImageUrl(image)) return image
  }
  const acceptsImageDrop = (dataTransfer: DataTransfer) => imageFiles(dataTransfer).length > 0 || dataTransfer.types.includes(STUDIO_IMAGE_DRAG_TYPE) || dataTransfer.types.includes("text/uri-list") || dataTransfer.types.includes("text/html")
  const resetDragState = () => {
    dragDepth = 0
    setDragActive(false)
  }
  const handleDragEnter = (event: DragEvent) => {
    if (!canDropImages() || !acceptsImageDrop(event.dataTransfer!)) return
    dragDepth += 1
    setDragActive(true)
  }
  const handleDragOver = (event: DragEvent) => {
    if (!canDropImages() || !acceptsImageDrop(event.dataTransfer!)) return
    event.preventDefault()
    event.dataTransfer!.dropEffect = "copy"
    setDragActive(true)
  }
  const handleDragLeave = (event: DragEvent) => {
    if (!dragActive()) return
    dragDepth -= 1
    if (dragDepth > 0 || (event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) return
    resetDragState()
  }
  const handleDrop = (event: DragEvent, slot?: StudioVideoFrameSlot) => {
    const dataTransfer = event.dataTransfer
    if (!dataTransfer || !canDropImages()) return
    const files = imageFiles(dataTransfer)
    const url = files.length ? undefined : draggedImageUrl(dataTransfer)
    resetDragState()
    if (!files.length && !url) return
    event.preventDefault()
    if (files.length) {
      props.onDropFiles(files, slot)
      return
    }
    props.onDropImageUrl(url!, slot)
  }

  function referenceAssetRotation(index: number) {
    return [-7.8, 4.1, -3.6][index] ?? 0
  }

  function pickReferenceFile() {
    if (isTemplateReferenceDisabled()) {
      props.onUnsupportedReferenceUpload?.()
      return
    }
    tracker.interaction({ module: "studio", name: "reference-upload" })
    props.onPickFile()
  }

  const handleDocumentPointerDown = (event: PointerEvent) => {
    if (
      event.target instanceof Element
      && event.target.closest(".studio-menu, .studio-style-template-delete-overlay, .studio-composer-audio-cluster, .studio-composer-audio-popover")
    ) return
    if (props.openMenu) props.onOpenMenu(null)
    if (videoModeOpen()) setVideoModeOpen(false)
    if (videoInputModeOpen()) setVideoInputModeOpen(false)
    if (atMenuOpen()) setAtMenuOpen(false)
    if (audioInfoOpen()) closeAudioInfo()
  }

  document.addEventListener("pointerdown", handleDocumentPointerDown)
  onCleanup(() => document.removeEventListener("pointerdown", handleDocumentPointerDown))

  return (
    <div class="studio-composer-wrap relative shrink-0">
      <Show when={refPreview()}>
        {(p) => (
          <div class="studio-composer-ref-preview" style={{ left: `${p().left}px`, top: `${p().top}px` }}>
            <img src={p().src} alt={p().name} />
            <span class="studio-composer-ref-preview-name">{p().name}</span>
          </div>
        )}
      </Show>
      <Show when={selectedExtractStyleTemplate() && props.styleTemplateEditorOpen && props.styleTemplateDescription}>
        <StyleTemplatePresetEditor
          template={selectedExtractStyleTemplate()!}
          value={props.styleTemplateDescription!}
          onChange={props.onStyleTemplateDescription}
          onRestore={props.onRestoreStyleTemplateDescription}
          onClose={() => props.onStyleTemplateEditorOpen(false)}
        />
      </Show>
      <div
        class="studio-composer"
        classList={{ video: isVideoFirstLastFrame(), dragging: dragActive() }}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <Show when={isVideoFirstLastFrame()}>
          <div class="studio-composer-video-frames">
            <VideoFrameButton
              label="首帧"
              asset={props.videoFrames.first}
              onPick={() => props.onPickVideoFrame("first")}
              onRemove={() => props.onRemoveVideoFrame("first")}
              onDrop={(event) => handleDrop(event, "first")}
            />
            <button type="button" class="studio-composer-video-swap" onClick={() => { tracker.interaction({ module: "studio", name: "video-frame-swap" }); props.onSwapVideoFrames() }} aria-label="交换首尾帧" title="交换首尾帧">
              <img src="/studio/ic_public_switchover.svg" class="studio-composer-video-swap-icon" alt="" />
            </button>
            <VideoFrameButton
              label="尾帧"
              asset={props.videoFrames.last}
              onPick={() => props.onPickVideoFrame("last")}
              onRemove={() => props.onRemoveVideoFrame("last")}
              onDrop={(event) => handleDrop(event, "last")}
            />
          </div>
        </Show>
        <div class="studio-composer-input-row" classList={{ "with-reference": isImageGeneration() || isVideoMultiReference() }}>
          <Show when={isImageGeneration() || isVideoMultiReference()}>
            <div class="studio-composer-ref-slot" classList={{ filled: Boolean(referenceAsset()) }}>
              <Show
                when={referenceAsset()}
                fallback={
                  <button
                    type="button"
                    onClick={pickReferenceFile}
                    class="studio-composer-ref-btn"
                    classList={{ disabled: isTemplateReferenceDisabled() }}
                    title="上传参考图"
                  />
                }
              >
                <div
                  class="studio-composer-ref-stack"
                  classList={{ expanded: referenceExpanded() }}
                  onPointerMove={(event) => {
                    if (!referenceHoverReady() || (!event.movementX && !event.movementY) || referenceExpanded()) return
                    setReferenceExpanded(true)
                  }}
                  onPointerLeave={() => setReferenceExpanded(false)}
                >
                  <For each={referenceAssets()}>
                    {(asset, index) => (
                      <div
                        class="studio-composer-ref-item"
                        style={{
                          "--ref-index": String(index()),
                          "--ref-rotate": `${referenceAssetRotation(index())}deg`,
                        }}
                      >
                        <div class="studio-composer-ref-btn" title={asset.name}>
                          <img src={asset.dataUrl} alt={asset.name} class="studio-composer-ref-image" />
                        </div>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            tracker.interaction({ module: "studio", name: "reference-remove" })
                            props.onRemoveAsset(asset.id)
                          }}
                          class="studio-composer-ref-remove"
                          aria-label="删除参考图"
                          title="删除参考图"
                        >
                          <img src="/studio/studio-img-delete-icon.svg" class="studio-composer-ref-remove-icon" alt="" />
                        </button>
                      </div>
                    )}
                  </For>
                  <Show when={referenceExpanded() && canAddReferenceAsset()}>
                    <button
                      type="button"
                      onClick={pickReferenceFile}
                      class="studio-composer-ref-btn studio-composer-ref-add"
                      title="继续上传参考图"
                    />
                  </Show>
                </div>
                <Show when={referenceAssets().length > 0 && canAddReferenceAsset() && !referenceExpanded()}>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      pickReferenceFile()
                    }}
                    class="studio-composer-ref-upload-float"
                    aria-label="继续上传参考图"
                    title="继续上传参考图"
                  >
                    <img src="/studio/studio_mask.svg" alt="" />
                  </button>
                </Show>
              </Show>
            </div>
          </Show>
          <div class="studio-composer-input-wrap">
            <Show when={props.recommendationExiting}>
              <button type="button" class="studio-recommendation-recover" onClick={props.onRecoverRecommendation}>
                推荐状态待确认，点击重新同步
              </button>
            </Show>
            <Show
              when={!isTemplatePromptDisabled()}
              fallback={<div class="studio-composer-template-prompt-disabled">此图片模板不支持输入提示词</div>}
            >
              <Show
                when={isRecipeTemplate() && !props.recommendationEnabled}
                fallback={
                  <>
                    <div
                      ref={(element) => {
                        recommendationInput?.dispose()
                        inputRef = element
                        element.innerText = props.prompt
                        recommendationInput = createRecommendationInput(element, {
                          enabled: () => Boolean(props.recommendationEnabled),
                          exit: () => props.onExitRecommendation?.(),
                        })
                      }}
                      class="studio-composer-input"
                      contenteditable={!isEditingCapability()}
                      data-placeholder={isVideoGeneration() ? undefined : isEditingCapability() ? "请前往编辑区，在右侧进行编辑" : undefined}
                      onFocus={() => { activeMentionField = "prompt" }}
                      onInput={() => {
                        syncInputField("prompt")
                      }}
                      onKeyDown={(event) => handleMentionKeyDown(event, "prompt")}
                      onCompositionStart={() => setComposing(true)}
                      onCompositionEnd={() => {
                        setComposing(false)
                        syncInputField("prompt")
                      }}
                      onBlur={() => setComposing(false)}
                      onPaste={handlePaste}
                    />
                    <Show when={!props.recommendationEnabled && !isVideoGeneration() && !props.prompt}>
                      <div class="studio-composer-input-placeholder">
                        <Show when={!isEditingCapability() && props.capability === "image.generate" && !props.selectedStyleTemplate} fallback={isEditingCapability() ? "请前往编辑区，在右侧进行编辑" : "上传参考图、输入文字，描述你想生成的图片。"}>
                          上传参考图、输入文字或@主体，描述你想生成的图片，或使用<button type="button" class="studio-prompt-recommendation-button" disabled={props.busy} onClick={(event) => { event.stopPropagation(); props.onRecommend?.() }}>AI推荐</button>描述内容。
                        </Show>
                      </div>
                    </Show>
                  </>
                }
              >
                <div
                  class="studio-composer-recipe-input"
                  onMouseDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    event.preventDefault()
                    recipeMainRef?.focus()
                  }}
                >
                  <span
                    ref={recipeMainRef}
                    class="studio-composer-recipe-main"
                    contenteditable
                    tabIndex={0}
                    role="textbox"
                    aria-label="模板主体提示词"
                    data-placeholder={recipeTemplateParts()?.placeholder}
                    onFocus={() => { activeMentionField = "recipeMain" }}
                    onInput={(event) => {
                      const text = event.currentTarget.innerText.replace(/\u200B/g, "")
                      if (text.trim() === "") event.currentTarget.textContent = ""
                      props.onRecipeMainPrompt(text)
                    }}
                    onKeyDown={(event) => handleMentionKeyDown(event, "recipeMain")}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={(event) => {
                      setComposing(false)
                      props.onRecipeMainPrompt(event.currentTarget.innerText.replace(/\u200B/g, ""))
                    }}
                    onBlur={() => setComposing(false)}
                    onPaste={handleTextOnlyPaste}
                  />
                  <span
                    ref={recipeExtraRef}
                    class="studio-composer-recipe-extra"
                    contenteditable
                    tabIndex={0}
                    role="textbox"
                    aria-label="模板补充提示词"
                    data-placeholder="可选输入补充提示词"
                    onFocus={() => { activeMentionField = "recipeExtra" }}
                    onInput={(event) => {
                      const text = event.currentTarget.innerText.replace(/\u200B/g, "")
                      if (text.trim() === "") event.currentTarget.textContent = ""
                      props.onRecipeExtraPrompt(text)
                    }}
                    onKeyDown={(event) => handleMentionKeyDown(event, "recipeExtra")}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={(event) => {
                      setComposing(false)
                      props.onRecipeExtraPrompt(event.currentTarget.innerText.replace(/\u200B/g, ""))
                    }}
                    onBlur={() => setComposing(false)}
                    onPaste={handleTextOnlyPaste}
                  />
                </div>
              </Show>
            </Show>
            <Show when={isVideoGeneration() && !props.prompt}>
              <div class="studio-composer-video-placeholder" onClick={() => inputRef.focus()}>
                请描述你想生成的视频内容，或使用反推描述图片，也可查看
                <a
                  href={STUDIO_VIDEO_GUIDE_URL || undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="studio-composer-video-guide-link"
                  onClick={(event) => {
                    event.stopPropagation()
                    if (!STUDIO_VIDEO_GUIDE_URL) return
                    event.preventDefault()
                    tracker.interaction({ module: "studio", name: "video-guide-link" })
                    platform.openLink(STUDIO_VIDEO_GUIDE_URL)
                  }}
                >
                  使用指南
                </a>
                提升生成效果。
              </div>
            </Show>
          </div>
        </div>

        <div class="studio-composer-toolbar" ref={toolbarRef}>
          <div class="studio-composer-toolbar-items" ref={toolbarItemsRef!} classList={{ "voice-active": voice.recording() }}>
            <div class="relative studio-composer-toolbar-item" ref={(el) => buttonRefs.set("capability", el)} data-toolbar-item="capability">
              <ToolButton
                label={capabilityLabel(props.capability)}
                active={props.openMenu === "capability"}
                disabled={isBusy()}
                onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-capability-open" }); props.onOpenMenu(pointerDownOpenMenu === "capability" ? null : "capability") }}
              />
            </div>
            <Show when={isImageGeneration()}>
              <Show when={!toolbarOverflow().includes("style")}>
                <div class="relative studio-composer-toolbar-item studio-composer-toolbar-item--style" classList={{ "studio-composer-toolbar-item--expanded": styleExpanded() }} ref={(el) => buttonRefs.set("style", el)} data-toolbar-item="style">
                  <ToolButton
                    label={styleModelLabel(props.styleModel)}
                    active={props.openMenu === "style"}
                    disabled={isBusy()}
                    onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                    onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-style-open" }); props.onOpenMenu(pointerDownOpenMenu === "style" ? null : "style") }}
                  />
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("settings")}>
                <div class="relative studio-composer-toolbar-item studio-composer-toolbar-item--settings" ref={(el) => buttonRefs.set("settings", el)} data-toolbar-item="settings">
                  <IconTool
                    label="参数"
                    children={imageSettingsLabel()}
                    disabled={isBusy()}
                    onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                    onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-settings-open" }); props.onOpenMenu(pointerDownOpenMenu === "settings" ? null : "settings") }}
                  />
                </div>
              </Show>
              <Show when={showMentionEntry() && !toolbarOverflow().includes("at")}>
                <div class="relative studio-composer-toolbar-item" ref={(el) => buttonRefs.set("at", el)} data-toolbar-item="at">
                  <StudioToolbarTooltip label="引用参考">
                    <IconTool
                      label="引用参考"
                      title=""
                      class="studio-composer-icon-at"
                      disabled={isBusy()}
                      onPointerDown={() => { pointerDownOpenMenu = props.openMenu; pointerDownAtMenuOpen = atMenuOpen() }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "toolbar-at-open" })
                        if (pointerDownAtMenuOpen) { setAtMenuOpen(false); return }
                        openMentionMenu()
                      }}
                    />
                  </StudioToolbarTooltip>
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("style-template")}>
                <div class="relative studio-composer-toolbar-item" ref={(el) => buttonRefs.set("style-template", el)} data-toolbar-item="style-template">
                  <Show
                    when={props.selectedStyleTemplate}
                    fallback={
                      <ToolButton
                        label="风格模板"
                        active={props.openMenu === "style-template"}
                        disabled={isBusy() || props.recommendationEnabled}
                        onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                        onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-style-template-open" }); props.onOpenMenu(pointerDownOpenMenu === "style-template" ? null : "style-template") }}
                      />
                    }
                  >
                    <SelectedTemplateButton
                      title={props.selectedStyleTemplate?.title ?? ""}
                      active={props.openMenu === "style-template"}
                      disabled={isBusy() || props.recommendationEnabled}
                      editable={Boolean(selectedExtractStyleTemplate())}
                      editorOpen={props.styleTemplateEditorOpen}
                      onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "toolbar-style-template-open" })
                        props.onStyleTemplateEditorOpen(false)
                        props.onOpenMenu(pointerDownOpenMenu === "style-template" ? null : "style-template")
                      }}
                      onEdit={toggleStyleTemplateEditor}
                      onClear={props.onClearStyleTemplate}
                    />
                  </Show>
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("reverse")}>
                <div class="relative studio-composer-toolbar-item" data-toolbar-item="reverse">
                  <StudioToolbarTooltip label="图文反推">
                    <IconTool
                      label="图文反推"
                      title=""
                      class="studio-composer-icon-reverse"
                      disabled={isBusy()}
                      onClick={() => props.onReversePrompt?.()}
                    />
                  </StudioToolbarTooltip>
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("material")}>
                <div class="relative studio-composer-toolbar-item studio-composer-toolbar-item--material" ref={(el) => buttonRefs.set("material", el)} data-toolbar-item="material">
                  <StudioToolbarTooltip label="词书">
                    <IconTool
                      label="词书"
                      title=""
                      disabled={isBusy()}
                      onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                      onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-material-open" }); props.onOpenMenu(pointerDownOpenMenu === "material" ? null : "material") }}
                    />
                  </StudioToolbarTooltip>
                </div>
              </Show>
            </Show>
            <Show when={isVideoGeneration()}>
              <Show when={!toolbarOverflow().includes("videoMode")}>
                <div class="relative studio-composer-toolbar-item" ref={videoModeBtnRef!} data-toolbar-item="videoMode">
                  <ToolButton
                    label={videoModeLabel()}
                    active={videoModeOpen()}
                    disabled={isBusy()}
                    onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                    onClick={() => {
                      tracker.interaction({ module: "studio", name: "toolbar-video-mode-open" })
                      if (videoModeOpen()) { setVideoModeOpen(false); return }
                      props.onOpenMenu(null)
                      setVideoInputModeOpen(false)
                      setVideoModeOpen(true)
                    }}
                  />
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("videoInputMode")}>
                <div class="relative studio-composer-toolbar-item" ref={videoInputModeBtnRef!} data-toolbar-item="videoInputMode">
                  <ToolButton
                    label={videoInputModeLabel()}
                    active={videoInputModeOpen()}
                    disabled={isBusy()}
                    onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                    onClick={() => {
                      tracker.interaction({ module: "studio", name: "toolbar-video-input-mode-open" })
                      if (videoInputModeOpen()) { setVideoInputModeOpen(false); return }
                      props.onOpenMenu(null)
                      setVideoModeOpen(false)
                      setVideoInputModeOpen(true)
                    }}
                  />
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("settings")}>
                <div class="relative studio-composer-toolbar-item studio-composer-toolbar-item--settings" ref={(el) => buttonRefs.set("settings", el)} data-toolbar-item="settings">
                  <IconTool
                    label="参数"
                    children={imageSettingsLabel()}
                    disabled={isBusy()}
                    onPointerDown={() => { pointerDownOpenMenu = props.openMenu }}
                    onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-settings-open" }); props.onOpenMenu(pointerDownOpenMenu === "settings" ? null : "settings") }}
                  />
                </div>
              </Show>
              <Show when={!toolbarOverflow().includes("videoAudio")}>
                <div class="relative studio-composer-toolbar-item studio-composer-audio-cluster" data-toolbar-item="videoAudio">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={props.videoGenerateAudio ? "true" : "false"}
                    class="studio-composer-audio-toggle"
                    classList={{ active: props.videoGenerateAudio }}
                    disabled={isBusy()}
                    onClick={toggleVideoGenerateAudio}
                  >
                    <span class="studio-composer-audio-label">音频生成</span>
                    <span class="studio-composer-audio-track"><span class="studio-composer-audio-knob" /></span>
                    <Show when={props.videoGenerateAudioNew && !props.videoGenerateAudio}>
                      <img class="studio-composer-audio-badge" src={audioNewPng} alt="NEW" />
                    </Show>
                    <Show when={props.videoGenerateAudio}>
                      <span
                        ref={(el) => { audioInfoBtnRef = el }}
                        class="studio-composer-audio-info"
                        classList={{ active: audioInfoOpen() }}
                        aria-label="生成音频说明"
                        title="生成音频说明"
                        onMouseEnter={showAudioInfo}
                        onMouseLeave={scheduleHideAudioInfo}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <img src={questionmarkCirclePng} alt="" width="14" height="14" />
                      </span>
                    </Show>
                  </button>
                </div>
              </Show>
            </Show>
            <Show when={toolbarOverflow().length > 0}>
              <button
                type="button"
                ref={moreButtonRef!}
                class="studio-composer-toolbar-more"
                onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-more-open" }); setMoreMenuOpen((v) => !v) }}
                title="更多"
              />
            </Show>
            <VoiceWave input={voice} class="studio-composer-voice-wave" />
          </div>
          <Show when={moreMenuOpen()}>
            <div
              ref={moreMenuRef!}
              class="studio-composer-toolbar-more-menu"
              style={moreMenuStyle()}
              onClick={(e) => e.stopPropagation()}
            >
                <Show when={isImageGeneration()}>
                  <Show when={toolbarOverflow().includes("style")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: props.openMenu === "style" }}
                      onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-style-open" }); props.onOpenMenu("style") }}
                    >
                      <span>{styleModelLabel(props.styleModel)}</span>
                      <svg class="studio-composer-toolbar-more-item-arrow" viewBox="0 0 6 11" width="5.74" height="10.6"><path d="M0.5 0.5l5 5-5 5" fill="none" stroke="rgba(0,0,0,0.9)" stroke-width="1"/></svg>
                    </button>
                  </Show>
                  <Show when={toolbarOverflow().includes("settings")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: props.openMenu === "settings" }}
                      onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-settings-open" }); props.onOpenMenu("settings") }}
                    >
                      <img src="/studio/IconParameter.svg" alt="" class="studio-composer-toolbar-more-item-icon" />
                      <span>图片设置</span>
                    </button>
                  </Show>
                  <Show when={showMentionEntry() && toolbarOverflow().includes("at")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: atMenuOpen() }}
                      onPointerDown={() => { pointerDownAtMenuOpen = atMenuOpen() }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "toolbar-at-open" })
                        if (pointerDownAtMenuOpen) { setAtMenuOpen(false); return }
                        openMentionMenu()
                      }}
                    >
                      <span class="studio-composer-toolbar-more-item-icon studio-composer-at-glyph">{"@"}</span>
                      <span>引用参考</span>
                    </button>
                  </Show>
                  <Show when={toolbarOverflow().includes("style-template")}>
                    <Show
                      when={props.selectedStyleTemplate}
                      fallback={
                        <button
                          type="button"
                          class="studio-composer-toolbar-more-item"
                          disabled={isBusy() || props.recommendationEnabled}
                          classList={{ active: props.openMenu === "style-template" }}
                          onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-style-template-open" }); props.onOpenMenu("style-template") }}
                        >
                          <img class="studio-composer-toolbar-more-item-icon" src="/studio/studio-template-icon.svg" />
                          <span>风格模板</span>
                          <svg class="studio-composer-toolbar-more-item-arrow" viewBox="0 0 6 11" width="5.74" height="10.6"><path d="M0.5 0.5l5 5-5 5" fill="none" stroke="rgba(0,0,0,0.9)" stroke-width="1"/></svg>
                        </button>
                      }
                    >
                      <div class="studio-composer-toolbar-more-template-applied">
                        <SelectedTemplateButton
                          title={props.selectedStyleTemplate?.title ?? ""}
                          active={props.openMenu === "style-template"}
                          disabled={isBusy() || props.recommendationEnabled}
                          editable={Boolean(selectedExtractStyleTemplate())}
                          editorOpen={props.styleTemplateEditorOpen}
                          toolbarMore
                          onClick={() => {
                            tracker.interaction({ module: "studio", name: "toolbar-style-template-open" })
                            props.onStyleTemplateEditorOpen(false)
                            props.onOpenMenu("style-template")
                          }}
                          onEdit={toggleStyleTemplateEditor}
                          onClear={props.onClearStyleTemplate}
                        />
                      </div>
                    </Show>
                  </Show>
                  <Show when={toolbarOverflow().includes("reverse")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      onClick={() => props.onReversePrompt?.()}
                    >
                      <span class="studio-composer-toolbar-more-item-icon studio-composer-icon-reverse-icon" />
                      <span>图文反推</span>
                    </button>
                  </Show>
                  <Show when={toolbarOverflow().includes("material")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: props.openMenu === "material" }}
                      onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-material-open" }); props.onOpenMenu("material") }}
                    >
                      <img src="/studio/IconMaterial.svg" alt="" class="studio-composer-toolbar-more-item-icon" />
                      <span>词书</span>
                      <svg class="studio-composer-toolbar-more-item-arrow" viewBox="0 0 6 11" width="5.74" height="10.6"><path d="M0.5 0.5l5 5-5 5" fill="none" stroke="rgba(0,0,0,0.9)" stroke-width="1"/></svg>
                    </button>
                  </Show>
                </Show>
                <Show when={isVideoGeneration()}>
                  <Show when={toolbarOverflow().includes("videoMode")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: videoModeOpen() }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "toolbar-video-mode-open" })
                        if (videoModeOpen()) { setVideoModeOpen(false); return }
                        props.onOpenMenu(null)
                        setVideoInputModeOpen(false)
                        setVideoModeOpen(true)
                      }}
                    >
                      <span>{videoModeLabel()}</span>
                      <svg class="studio-composer-toolbar-more-item-arrow" viewBox="0 0 6 11" width="5.74" height="10.6"><path d="M0.5 0.5l5 5-5 5" fill="none" stroke="rgba(0,0,0,0.9)" stroke-width="1"/></svg>
                    </button>
                  </Show>
                  <Show when={toolbarOverflow().includes("videoInputMode")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: videoInputModeOpen() }}
                      onClick={() => {
                        tracker.interaction({ module: "studio", name: "toolbar-video-input-mode-open" })
                        if (videoInputModeOpen()) { setVideoInputModeOpen(false); return }
                        props.onOpenMenu(null)
                        setVideoModeOpen(false)
                        setVideoInputModeOpen(true)
                      }}
                    >
                      <img src={STUDIO_VIDEO_INPUT_MODES.find((item) => item.value === props.videoInputMode)?.icon} alt="" class="studio-composer-toolbar-more-item-icon" />
                      <span>{videoInputModeLabel()}</span>
                      <svg class="studio-composer-toolbar-more-item-arrow" viewBox="0 0 6 11" width="5.74" height="10.6"><path d="M0.5 0.5l5 5-5 5" fill="none" stroke="rgba(0,0,0,0.9)" stroke-width="1"/></svg>
                    </button>
                  </Show>
                  <Show when={toolbarOverflow().includes("settings")}>
                    <button
                      type="button"
                      class="studio-composer-toolbar-more-item"
                      classList={{ active: props.openMenu === "settings" }}
                      onClick={() => { tracker.interaction({ module: "studio", name: "toolbar-settings-open" }); props.onOpenMenu("settings") }}
                    >
                      <span>视频设置</span>
                    </button>
                  </Show>
                  <Show when={toolbarOverflow().includes("videoAudio")}>
                    <div class="studio-composer-toolbar-more-audio">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={props.videoGenerateAudio ? "true" : "false"}
                        class="studio-composer-audio-toggle"
                        classList={{ active: props.videoGenerateAudio }}
                        disabled={isBusy()}
                        onClick={toggleVideoGenerateAudio}
                      >
                        <span class="studio-composer-audio-label">音频生成</span>
                        <Show when={props.videoGenerateAudio}>
                          <span
                            ref={(el) => { audioInfoBtnRef = el }}
                            class="studio-composer-audio-info"
                            classList={{ active: audioInfoOpen() }}
                            aria-label="生成音频说明"
                            title="生成音频说明"
                            onMouseEnter={showAudioInfo}
                            onMouseLeave={scheduleHideAudioInfo}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <img src={questionmarkCirclePng} alt="" width="14" height="14" />
                          </span>
                        </Show>
                        <span class="studio-composer-audio-track"><span class="studio-composer-audio-knob" /></span>
                        <Show when={props.videoGenerateAudioNew && !props.videoGenerateAudio}>
                          <img class="studio-composer-audio-badge" src={audioNewPng} alt="NEW" />
                        </Show>
                      </button>
                    </div>
                  </Show>
                </Show>
              </div>
          </Show>
          <Show when={props.openMenu === "capability"}>
            <div class="studio-composer-dropdown-anchor" ref={(el) => anchorRefs.set("capability", el)}>
              <CapabilityMenu
                value={props.capability}
                canGenerateVideo={props.canGenerateVideo}
                onSelect={(value) => { tracker.interaction({ module: "studio", name: "capability-select", extend: JSON.stringify({ capability: value }) }); if (workspaceModeForCapability(value)) props.onToolClick?.(); props.onCapability(value); props.onOpenMenu(null) }}
              />
            </div>
          </Show>
          <Show when={isImageGeneration() && props.openMenu === "style"}>
            <div class="studio-composer-dropdown-anchor" ref={(el) => anchorRefs.set("style", el)}>
              <StyleMenu
                value={props.styleModel}
                canUseSeedream={props.canUseSeedream}
                permissionStatus={props.permissionStatus}
                onRetry={props.onRetryPermission}
                onSelect={(value) => { tracker.interaction({ module: "studio", name: "style-model-select", extend: JSON.stringify({ styleModel: value }) }); props.onStyleModel(value); props.onOpenMenu(null) }}
              />
            </div>
          </Show>
          <Show when={isImageGeneration() && props.openMenu === "settings"}>
            <div class="studio-composer-dropdown-anchor" ref={(el) => anchorRefs.set("settings", el)}>
              <ImageSettings
                aspectRatio={props.aspectRatio}
                count={props.count}
                styleModel={props.styleModel}
                customWidth={props.customWidth}
                customHeight={props.customHeight}
                isCustom={props.isCustom}
                onAspectRatio={props.onAspectRatio}
                onCount={props.onCount}
                onCustomWidth={props.onCustomWidth}
                onCustomHeight={props.onCustomHeight}
                onIsCustom={props.onIsCustom}
              />
            </div>
          </Show>
          <Show when={!props.recommendationEnabled && isImageGeneration() && props.openMenu === "style-template"}>
            <div class="studio-composer-dropdown-anchor" ref={(el) => anchorRefs.set("style-template", el)}>
              <StudioStyleTemplateMenu
                canCreateTemplate={props.canCreateStyleTemplate}
                onCreateTemplate={() => {
                  props.onOpenMenu(null)
                  props.onCreateTemplate?.()
                }}
                onListTemplates={props.onListStyleTemplates}
                listRevision={props.styleTemplateListRevision}
                editingTemplateIDs={props.editingStyleTemplateIDs}
                onSelectTemplate={(item) => {
                  props.onOpenMenu(null)
                  props.onSelectStyleTemplate?.(item)
                }}
                onEditTemplate={props.onEditStyleTemplate}
                onRequestDeleteTemplate={props.onRequestDeleteStyleTemplate}
              />
            </div>
          </Show>
          <Show when={isImageGeneration() && props.openMenu === "material" && props.wordBook}>
            <div class="studio-composer-dropdown-anchor" ref={(el) => anchorRefs.set("material", el)}>
              <MaterialMenu wordBook={props.wordBook!} onSelectTag={(tag) => props.onPrompt(props.prompt ? props.prompt + "，" + tag : tag)} />
            </div>
          </Show>
          <Show when={isVideoGeneration() && props.openMenu === "settings"}>
            <div class="studio-composer-dropdown-anchor" ref={(el) => anchorRefs.set("settings", el)}>
              <VideoSettings
                aspectRatio={props.aspectRatio}
                count={props.count}
                duration={props.videoDuration}
                qualityMode={props.videoQualityMode}
                onAspectRatio={props.onAspectRatio}
                onCount={props.onCount}
                onDuration={props.onVideoDuration}
                onQualityMode={props.onVideoQualityMode}
              />
            </div>
          </Show>
          <Show when={isVideoGeneration() && videoModeOpen()}>
            <div class="studio-composer-dropdown-anchor" ref={videoModeAnchorRef!}>
              <VideoModeMenu
                value={props.videoMode}
                modes={STUDIO_VIDEO_MODES}
                onSelect={(value) => { tracker.interaction({ module: "studio", name: "video-mode-select", extend: JSON.stringify({ mode: value }) }); props.onVideoMode(value); setVideoModeOpen(false) }}
              />
            </div>
          </Show>
          <Show when={isVideoGeneration() && videoInputModeOpen()}>
            <div class="studio-composer-dropdown-anchor" ref={videoInputModeAnchorRef!}>
              <VideoModeMenu
                value={props.videoInputMode}
                modes={STUDIO_VIDEO_INPUT_MODES}
                onSelect={(value) => { tracker.interaction({ module: "studio", name: "video-input-mode-select", extend: JSON.stringify({ mode: value }) }); props.onVideoInputMode(value); setVideoInputModeOpen(false) }}
              />
            </div>
          </Show>
          <Show when={isVideoGeneration() && props.videoGenerateAudio && audioInfoOpen()}>
            <div class="studio-composer-audio-popover" role="dialog" aria-label="生成音频说明" style={audioInfoStyle()} onMouseEnter={showAudioInfo} onMouseLeave={scheduleHideAudioInfo}>
              <div class="studio-composer-audio-popover-arrow" aria-hidden="true" style={audioInfoArrowStyle()} />
              <div class="studio-composer-audio-hint-row">
                <img class="studio-composer-audio-popover-icon" src={audioSpeakerPng} alt="" />
                <span class="studio-composer-audio-popover-text">音频已开启：把想要的声音直接写进描述里，会和画面同步生成</span>
              </div>
              <div class="studio-composer-audio-hint-chips">
                <For each={STUDIO_AUDIO_PRESETS}>
                  {(preset) => (
                    <button type="button" class="studio-composer-audio-chip" onClick={() => insertAudioPreset(preset.text)}>
                      <span class="studio-composer-audio-chip-tag">{preset.tag}</span>
                      <span>{preset.label}</span>
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <Show when={showMentionEntry() && canInsertMention() && atMenuOpen()}>
            <div class="studio-composer-dropdown-anchor" ref={atAnchorRef}>
              <div class="studio-menu studio-at-menu" style={{ width: "200px", height: referenceAssets().length > 0 ? "120px" : "150px" }} onClick={() => setAtMenuOpen(false)}>
                <div class="studio-material-title">可能@的内容</div>
                <ScrollView class="studio-at-menu-list">
                  <Show when={referenceAssets().length > 0} fallback={
                    <div class="studio-at-menu-empty">
                      <img class="studio-at-menu-empty-img" src={emptyPng} alt="" />
                      <span class="studio-at-menu-empty-text">你还没有添加图片</span>
                    </div>
                  }>
                    <For each={referenceAssets()}>
                      {(asset) => (
                        <div
                          class="studio-at-menu-item"
                          onMouseDown={(event) => {
                            event.preventDefault()
                            insertMention(asset)
                            setAtMenuOpen(false)
                          }}
                        >
                          <img class="studio-at-menu-thumb" src={asset.dataUrl} />
                          <span class="studio-at-menu-name">{asset.name.replace(/\.[^.]+$/, "")}</span>
                        </div>
                      )}
                    </For>
                  </Show>
                </ScrollView>
              </div>
            </div>
          </Show>
          <div class="flex items-center gap-1 flex-shrink-0 relative">
            <VoiceInputButton input={voice} disabled={voiceField() === undefined} />
            <Show when={!isBusy()}>
              <button
                type="button"
                onClick={props.onSubmit}
                disabled={!props.canSubmit || props.actionsBlocked}
                class="studio-composer-send"
                title={props.recommendationEnabled ? "图片提示词扩写" : "生成"}
                aria-label={props.recommendationEnabled ? "图片提示词扩写" : "生成"}
              />
            </Show>
            <Show when={isBusy() && props.onCancel}>
              <button
                type="button"
                onClick={props.onCancel}
                class="studio-composer-stop"
                title="停止"
              />
            </Show>
          </div>
        </div>
      </div>
      <div class="studio-composer-compliance">
        <span>遵守</span>
        <div class="studio-composer-compliance-guide">
          <button type="button" class="studio-composer-compliance-trigger" onClick={() => tracker.interaction({ module: "studio", name: "compliance-guide-open" })}>合规指引</button>
          <span>，</span>
          <div role="tooltip" class="studio-composer-compliance-tooltip">
            <StudioVideoRiskContent
              class="studio-composer-compliance-tooltip-content"
              isVideoGeneration={props.capability === "video.generate"}
            />
            <span class="studio-composer-compliance-tooltip-arrow" />
          </div>
        </div>
        <span>严禁上传内部敏感信息</span>
      </div>
    </div>
  )
}

function ToolButton(props: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; onPointerDown?: () => void }): JSX.Element {
  return (
    <button type="button" onPointerDown={props.onPointerDown} onClick={props.onClick} disabled={props.disabled} class="studio-composer-tool-btn" data-active={props.active ? "" : undefined}>
      <span class="studio-composer-tool-label">{props.label}</span>
      <span class="studio-composer-tool-caret" />
    </button>
  )
}

function SelectedTemplateButton(props: {
  title: string
  active?: boolean
  disabled?: boolean
  editable?: boolean
  editorOpen?: boolean
  toolbarMore?: boolean
  onClick: () => void
  onPointerDown?: () => void
  onEdit?: () => void
  onClear?: () => void
}): JSX.Element {
  const displayTitle = () => Array.from(props.title).length > 6
    ? `${Array.from(props.title).slice(0, 6).join("")}...`
    : props.title

  return (
    <div
      role="button"
      tabIndex={props.disabled ? undefined : 0}
      onPointerDown={props.onPointerDown}
      onClick={() => { if (!props.disabled) props.onClick() }}
      onKeyDown={(event) => {
        if (props.disabled || event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        props.onClick()
      }}
      class="studio-composer-template-applied"
      classList={{ active: props.active, disabled: props.disabled }}
      aria-disabled={props.disabled ? "true" : undefined}
    >
      <Show when={props.toolbarMore}>
        <img alt="" class="studio-composer-toolbar-more-item-icon studio-composer-template-applied-placeholder" src="/studio/studio-template-icon.svg" />
      </Show>
      <span class="studio-composer-template-applied-label">{displayTitle()}</span>
      <div class="studio-composer-template-applied-actions">
        <Show when={props.editable}>
          <StudioTemplateActionTooltip label="编辑模板">
            <button
              type="button"
              class="studio-composer-template-applied-icon"
              classList={{ active: props.editorOpen }}
              disabled={props.disabled}
              aria-label="编辑模板"
              onClick={(event) => {
                event.stopPropagation()
                props.onEdit?.()
              }}
            />
          </StudioTemplateActionTooltip>
        </Show>
        <StudioTemplateActionTooltip label="移除模板">
          <button
            type="button"
            class="studio-composer-template-applied-clear"
            disabled={props.disabled}
            aria-label="移除模板"
            onClick={(event) => {
              event.stopPropagation()
              props.onClear?.()
            }}
          />
        </StudioTemplateActionTooltip>
      </div>
    </div>
  )
}

function StudioTemplateActionTooltip(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <Tooltip
      placement="top"
      gutter={6}
      arrow
      value={props.label}
      class="studio-composer-template-applied-tooltip-trigger"
      contentClass="studio-composer-template-applied-tooltip"
    >
      {props.children}
    </Tooltip>
  )
}

function StyleTemplatePresetEditor(props: {
  template: StudioExtractStyleTemplate
  value: StudioTemplateStyleDescription
  onChange: (field: StudioStyleDescriptionFieldId, value: string) => void
  onRestore: (field: StudioStyleDescriptionFieldId) => void
  onClose: () => void
}): JSX.Element {
  let editorRef!: HTMLDivElement
  const originalDescription = createMemo(() => props.template.style_description as Record<string, string | undefined>)
  const fields = createMemo(() =>
    STUDIO_STYLE_TEMPLATE_DESCRIPTION_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(originalDescription(), field.id)),
  )

  onMount(() => {
    const composer = editorRef.parentElement
    if (!composer) return
    const center = composer.closest(".studio-center")
    const visibleArea = center?.querySelector<HTMLElement>(".studio-center-scroll")
      ?? composer.closest<HTMLElement>(".studio-empty-workspace")
      ?? composer.closest<HTMLElement>(".studio-page")

    const updateSize = () => {
      const composerRect = composer.getBoundingClientRect()
      const visibleAreaRect = visibleArea?.getBoundingClientRect()
      const viewportLeft = window.visualViewport?.offsetLeft ?? 0
      const viewportRight = viewportLeft + (window.visualViewport?.width ?? window.innerWidth)
      const visibleLeft = Math.max(viewportLeft, visibleAreaRect?.left ?? 0)
      const visibleRight = Math.min(viewportRight, visibleAreaRect?.right ?? window.innerWidth)
      const editorCenter = composerRect.left + composerRect.width / 2
      const availableWidth = Math.max(0, 2 * Math.min(editorCenter - visibleLeft - 24, visibleRight - editorCenter - 24))
      const visibleTop = Math.max(0, window.visualViewport?.offsetTop ?? 0, visibleAreaRect?.top ?? 0)
      const availableHeight = Math.max(0, composerRect.top - visibleTop - 24)
      editorRef.style.width = `${Math.min(556, availableWidth)}px`
      editorRef.style.height = `${Math.min(590, availableHeight)}px`
    }

    const observer = new ResizeObserver(updateSize)
    observer.observe(composer)
    if (visibleArea) observer.observe(visibleArea)
    window.addEventListener("resize", updateSize)
    window.visualViewport?.addEventListener("resize", updateSize)
    updateSize()

    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener("resize", updateSize)
      window.visualViewport?.removeEventListener("resize", updateSize)
    })
  })

  return (
    <div ref={editorRef} class="studio-composer-template-preset-editor">
      <div class="studio-composer-template-preset-editor-head">
        <div>
          <div class="studio-composer-template-preset-editor-title">预设调整</div>
          <div class="studio-composer-template-preset-editor-tip">提醒：此处对提示词进行的修改不会影响原始图片模板提示词</div>
        </div>
        <button
          type="button"
          class="studio-composer-template-preset-editor-close"
          aria-label="关闭预设调整"
          title="关闭预设调整"
          onClick={() => { tracker.interaction({ module: "studio", name: "template-preset-editor-close" }); props.onClose() }}
        />
      </div>
      <div class="studio-composer-template-preset-editor-summary">
        <Show
          when={props.template.example_images?.[0]?.url}
          fallback={<div class="studio-composer-template-preset-editor-cover placeholder" />}
        >
          {(src) => <img src={src()} alt="" class="studio-composer-template-preset-editor-cover" />}
        </Show>
        <div class="studio-composer-template-preset-editor-meta">
          <div class="studio-composer-template-preset-editor-name">{props.template.title}</div>
          <div class="studio-composer-template-preset-editor-usage">{props.template.usage_instructions}</div>
        </div>
      </div>
      <ScrollView class="studio-composer-template-preset-editor-fields">
        <div class="studio-composer-template-preset-editor-fields-inner">
          <For each={fields()}>
            {(field) => {
              const currentValue = () => (props.value as Record<string, string | undefined>)[field.id] ?? ""
              const originalValue = () => originalDescription()[field.id] ?? ""
              const changed = () => currentValue() !== originalValue()
              return (
                <div class="studio-composer-template-preset-editor-field">
                  <div class="studio-composer-template-preset-editor-field-head">
                    <div class="studio-composer-template-preset-editor-field-label">{field.label}</div>
                    <button
                      type="button"
                      class="studio-composer-template-preset-editor-restore"
                      disabled={!changed()}
                      onClick={() => { tracker.interaction({ module: "studio", name: "template-preset-restore", extend: JSON.stringify({ field: field.id }) }); props.onRestore(field.id) }}
                    >
                      <span class="studio-composer-template-preset-editor-restore-icon" aria-hidden="true" />
                      <span>还原</span>
                    </button>
                  </div>
                  <textarea
                    class="studio-composer-template-preset-editor-textarea"
                    value={currentValue()}
                    onInput={(event) => props.onChange(field.id, event.currentTarget.value)}
                  />
                </div>
              )
            }}
          </For>
        </div>
      </ScrollView>
    </div>
  )
}

function IconTool(props: { label: string; title?: string; children?: JSX.Element; class?: string; disabled?: boolean; onClick?: () => void; onPointerDown?: () => void }): JSX.Element {
  const hasLabel = () => Boolean(props.children)
  const iconClass = () => {
    if (props.class) return props.class
    return props.label === "参数" ? "studio-composer-icon-settings" : "studio-composer-icon-material"
  }
  return (
    <button
      type="button"
      onPointerDown={props.onPointerDown}
      onClick={props.onClick}
      disabled={props.disabled}
      class={`studio-composer-icon-tool ${iconClass()}`}
      classList={{ "studio-composer-icon-tool--has-text": hasLabel() }}
      title={props.title ?? props.label}
      aria-label={props.label}
    >
      <Show when={hasLabel()} fallback={null}>
        <span class="studio-composer-icon-tool-label">{props.children}</span>
      </Show>
    </button>
  )
}

function StudioToolbarTooltip(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <Tooltip
      placement="top"
      gutter={6}
      value={props.label}
      contentStyle={{
        height: "30px",
        padding: "4px 8px",
        "box-sizing": "border-box",
        "max-width": "none",
        "white-space": "nowrap",
        background: "#191919",
        color: "#fff",
        border: "none",
        "font-size": "14px",
        "font-weight": "400",
        "line-height": "22px",
      }}
    >
      {props.children}
    </Tooltip>
  )
}

function VideoFrameButton(props: { label: string; asset?: StudioAsset; disabled?: boolean; onPick: () => void; onRemove: () => void; onDrop: (event: DragEvent) => void }): JSX.Element {
  return (
    <div class="studio-composer-video-frame-wrap">
      <button
        type="button"
        onClick={() => { tracker.interaction({ module: "studio", name: "video-frame-pick", extend: JSON.stringify({ label: props.label }) }); props.onPick() }}
        disabled={props.disabled}
        class="studio-composer-video-frame"
        classList={{ filled: Boolean(props.asset) }}
        title={props.asset ? `替换${props.label}` : `上传${props.label}`}
        onDrop={(event) => {
          event.stopPropagation()
          props.onDrop(event)
        }}
      >
        <Show when={props.asset} fallback={
          <>
            <img src="/studio/studio_public_plus.svg" class="studio-composer-video-plus" alt="" />
            <span class="studio-composer-video-label">{props.label}</span>
          </>
        }>
          {(asset) => <img src={asset().dataUrl} alt={asset().name} class="studio-composer-video-image" />}
        </Show>
      </button>
      <Show when={props.asset}>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            tracker.interaction({ module: "studio", name: "video-frame-remove", extend: JSON.stringify({ label: props.label }) })
            props.onRemove()
          }}
          disabled={props.disabled}
          class="studio-composer-video-remove"
          aria-label={`删除${props.label}`}
          title={`删除${props.label}`}
        >
          <img src="/studio/studio-img-delete-icon.svg" class="studio-composer-video-remove-icon" alt="" />
        </button>
      </Show>
    </div>
  )
}

function VideoModeMenu<T extends string>(props: { value: T; modes: { label: string; value: T; icon?: string }[]; onSelect: (value: T) => void }): JSX.Element {
  return (
    <div class="studio-menu" style={{ width: "140px", padding: "4px" }}>
      <For each={props.modes}>
        {(item) => {
          const active = () => item.value === props.value
          return (
            <button
              type="button"
              onClick={() => props.onSelect(item.value)}
              style={{
                width: "100%",
                height: "36px",
                display: "flex",
                "align-items": "center",
                padding: "0 12px",
                border: "0",
                "border-radius": "8px",
                background: active() ? "#f3f3f3" : "transparent",
                color: "#191919",
                "font-size": "14px",
                "line-height": "20px",
                "text-align": "left",
                cursor: "default",
                "white-space": "nowrap",
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "#f3f3f3" }}
              onMouseLeave={(e) => { e.currentTarget.style.background = active() ? "#f3f3f3" : "transparent" }}
            >
              <Show when={item.icon}>
                <img src={item.icon} alt="" style={{ width: "16px", height: "16px", "flex-shrink": "0", "margin-right": "8px", "object-fit": "contain" }} />
              </Show>
              {item.label}
            </button>
          )
        }}
      </For>
    </div>
  )
}

function CapabilityMenu(props: {
  value: StudioCapability
  canGenerateVideo: boolean
  onSelect: (value: StudioCapability) => void
}): JSX.Element {
  return (
    <div class="studio-menu w-[175px] p-1">
      <For each={STUDIO_CAPABILITIES
        .map((item, index) => ({ item, index }))
        .filter((entry) => entry.item.id !== "video.generate" || props.canGenerateVideo)}
      >
        {(entry) => (
          <>
            <button
              type="button"
              onClick={() => props.onSelect(entry.item.id)}
              disabled={!SUPPORTED_STUDIO_CAPABILITIES.has(entry.item.id)}
              class="studio-capability-option"
              classList={{
                active: entry.item.id === props.value,
                "opacity-45 cursor-not-allowed": !SUPPORTED_STUDIO_CAPABILITIES.has(entry.item.id),
              }}
              title={SUPPORTED_STUDIO_CAPABILITIES.has(entry.item.id) ? entry.item.description : "即将支持"}
            >
              <span class={`studio-capability-icon studio-capability-icon-${entry.index + 1}`} />
              <span class="studio-capability-label">{entry.item.label}</span>
            </button>
            <Show when={
              entry.item.id === (props.canGenerateVideo ? "video.generate" : "image.generate") ||
              entry.item.id === "image.outpaint"
            }>
              <div style={{ height: "1px", background: "rgba(0,0,0,0.1)", margin: "0 12px" }} />
            </Show>
          </>
        )}
      </For>
    </div>
  )
}

function StyleMenu(props: {
  value: string
  canUseSeedream: boolean
  permissionStatus: "loading" | "ready" | "error"
  onRetry: () => void
  onSelect: (value: string) => void
}): JSX.Element {
  return (
    <div class="studio-menu w-[456px] p-4">
      <div class="text-[13px] font-semibold mb-3">风格模型</div>
      <Show when={props.permissionStatus !== "loading"} fallback={<div class="studio-style-menu-loading">加载中...</div>}>
        <Show
          when={props.permissionStatus === "ready"}
          fallback={
            <div class="studio-style-menu-loading flex items-center justify-center gap-2">
              <span>模型权限加载失败</span>
              <button type="button" class="text-primary hover:underline" onClick={props.onRetry}>重试</button>
            </div>
          }
        >
          <div class="grid grid-cols-2 gap-x-4 gap-y-3">
            <For each={STUDIO_STYLE_MODELS.filter((item) => item.requiresSeedreamPermission !== true || props.canUseSeedream)}>
              {(item) => {
                const description = item.id === "seedream-5-pro" ? "设计、影视、高密度图文等场景效果全面提升" : undefined
                return (
                  <Tooltip
                    inactive={!description}
                    placement="bottom-start"
                    flip={false}
                    getAnchorRect={(anchor) => anchor?.querySelector(".studio-style-description")?.getBoundingClientRect()}
                    gutter={10}
                    openDelay={0}
                    arrow
                    value={description}
                    contentClass="studio-style-tooltip"
                  >
                    <button
                      type="button"
                      onClick={() => props.onSelect(item.id)}
                      title={item.label}
                      class="studio-style-option"
                      classList={{ active: item.id === props.value }}
                    >
                      <span class="studio-style-icon">
                        <Show when={item.icon}>
                          {(icon) => <img src={icon()} alt="" aria-hidden="true" />}
                        </Show>
                      </span>
                      <span class="studio-style-details">
                        <span class="studio-style-label">{item.label}</span>
                        <Show when={description}>
                          <span class="studio-style-description">{description}</span>
                        </Show>
                      </span>
                      <Show when={item.id === props.value}>
                        <span class="studio-style-check" />
                      </Show>
                    </button>
                  </Tooltip>
                )
              }}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  )
}

function ImageSettings(props: {
  aspectRatio: StudioAspectRatio
  count: 1 | 2 | 3 | 4
  styleModel: string
  customWidth: number
  customHeight: number
  isCustom: boolean
  onAspectRatio: (value: StudioAspectRatio) => void
  onCount: (value: 1 | 2 | 3 | 4) => void
  onCustomWidth: (value: number) => void
  onCustomHeight: (value: number) => void
  onIsCustom: (value: boolean) => void
}): JSX.Element {
  const isCustom = () => props.isCustom
  const setIsCustom = (v: boolean) => props.onIsCustom(v)
  const defaultDims = () => getDefaultDimensions(props.styleModel, props.aspectRatio)!
  const [width, setWidth] = createSignal(isCustom() ? props.customWidth : defaultDims().width)
  const [height, setHeight] = createSignal(isCustom() ? props.customHeight : defaultDims().height)
  // 关闭弹框时将当前宽高同步到父组件，确保 toolbar text 更新
  onCleanup(() => {
    if (!isCustom()) return
    const w = width(), h = height()
    if (w <= 0 || h <= 0) return
    if (!isStudioCustomSizeValid(props.styleModel, w, h)) {
      props.onIsCustom(false)
      return
    }
    props.onCustomWidth(w)
    props.onCustomHeight(h)
  })
  createEffect(() => {
    if (isCustom()) return
    const dims = getDefaultDimensions(props.styleModel, props.aspectRatio)!
    setWidth(dims.width)
    setHeight(dims.height)
  })

  function tryMatchRatio(w: number, h: number) {
    if (!w || !h) return
    for (const r of STUDIO_ASPECT_RATIOS) {
      const dims = getDefaultDimensions(props.styleModel, r)!
      if (dims.width === w && dims.height === h) {
        setIsCustom(false)
        props.onIsCustom(false)
        if (r !== props.aspectRatio) props.onAspectRatio(r)
        return
      }
    }
    setIsCustom(true)
    props.onIsCustom(true)
  }

  const areaLimits = () => getStudioImageAreaLimits(props.styleModel)
  const isJimeng = () => areaLimits() !== undefined
  const jimengDimRange = (dim: number) => getStudioImageDimensionRange(props.styleModel, dim) ?? { min: 1, max: 0 }

  function computeJimengDimMin(): number {
    for (let w = Math.ceil(Math.sqrt(areaLimits()!.min / 16)); ; w++) {
      const range = jimengDimRange(w)
      if (range.min <= range.max) return w
    }
  }

  function computeJimengDimMax(): number {
    for (let w = Math.floor(Math.sqrt(areaLimits()!.max * 16)); ; w--) {
      const range = jimengDimRange(w)
      if (range.min <= range.max) return w
    }
  }

  const jimengDimMin = createMemo(() => isJimeng() ? computeJimengDimMin() : 0)
  const jimengDimMax = createMemo(() => isJimeng() ? computeJimengDimMax() : 0)

  const sizeWarnText = () => {
    if (props.styleModel === "qwen") return "请输入有效数值250px ~ 1664px"
    if (isJimeng()) {
      const w = debouncedW(), h = debouncedH()
      // 只输入一个：仅超出绝对范围时提示
      if (w > 0 && h === 0) {
        if (w < jimengDimMin() || w > jimengDimMax()) {
          return `请输入有效数值${jimengDimMin()}px ~ ${jimengDimMax()}px`
        }
        return ""
      }
      if (h > 0 && w === 0) {
        if (h < jimengDimMin() || h > jimengDimMax()) {
          return `请输入有效数值${jimengDimMin()}px ~ ${jimengDimMax()}px`
        }
        return ""
      }
      // 都输入了，检查是否不匹配
      if (w > 0 && h > 0) {
        if (!isStudioCustomSizeValid(props.styleModel, w, h)) {
          return `支持宽高乘积在 [${areaLimits()!.label}]，宽高比 1:16 ~ 16:1`
        }
        return ""
      }
      return ""
    }
    return "请输入有效数值250px ~ 2500px"
  }

  // 防抖取值：输入停止 600ms 后才更新用于校验的宽高
  const [debouncedW, setDebouncedW] = createSignal(width())
  const [debouncedH, setDebouncedH] = createSignal(height())
  let sizeDebounceTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    const w = width()
    const h = height()
    clearTimeout(sizeDebounceTimer)
    sizeDebounceTimer = setTimeout(() => {
      batch(() => {
        setDebouncedW(w)
        setDebouncedH(h)
      })
    }, 600)
  })
  onCleanup(() => clearTimeout(sizeDebounceTimer))

  const sizeLimit = () => props.styleModel === "qwen" ? { min: 250, max: 1664 } : { min: 250, max: 2500 }

  // 用防抖后的值做校验
  const needsWarn = createMemo(() => {
    if (!isCustom()) return false
    const w = debouncedW()
    const h = debouncedH()
    if (isJimeng()) {
      // 只输入一个：仅当超出绝对范围时提示
      if (w > 0 && h === 0) return w < jimengDimMin() || w > jimengDimMax()
      if (h > 0 && w === 0) return h < jimengDimMin() || h > jimengDimMax()
      if (w === 0 && h === 0) return false
      return !isStudioCustomSizeValid(props.styleModel, w, h)
    }
    // 非即梦模型：第一框不合法就提示，第二框空了也提示
    if (w === 0 && h === 0) return false
    const { min, max } = sizeLimit()
    if ((w > 0 && (w < min || w > max)) || (h > 0 && (h < min || h > max))) return true
    return false
  })

  function handleWidthInput(e: { currentTarget: HTMLInputElement }) {
    e.currentTarget.value = e.currentTarget.value.replace(/[^0-9]/g, "").replace(/^0+/, "")
    const val = parseInt(e.currentTarget.value) || 0
    const wasCustom = isCustom()
    setWidth(val)
    tryMatchRatio(val, height())
    // 从预设值切换到自定义时，清空另一个输入框的值
    if (!wasCustom && isCustom()) {
      setHeight(0)
    }
  }

  function handleHeightInput(e: { currentTarget: HTMLInputElement }) {
    e.currentTarget.value = e.currentTarget.value.replace(/[^0-9]/g, "").replace(/^0+/, "")
    const val = parseInt(e.currentTarget.value) || 0
    const wasCustom = isCustom()
    setHeight(val)
    tryMatchRatio(width(), val)
    // 从预设值切换到自定义时，清空另一个输入框的值
    if (!wasCustom && isCustom()) {
      setWidth(0)
    }
  }

  function handleSizeBlur(field: "w" | "h") {
    if (isJimeng()) {
      const w = width(), h = height()
      if (w === 0 || h === 0) return
      const rW = jimengDimRange(w)
      const rH = jimengDimRange(h)
      const wValid = rW.min <= rW.max
      const hValid = rH.min <= rH.max

      if (wValid && !hValid) {
        const clampedH = h < rW.min ? rW.min : rW.max
        setHeight(clampedH)
      } else if (!wValid && hValid) {
        const clampedW = w < rH.min ? rH.min : rH.max
        setWidth(clampedW)
      } else if (wValid && hValid) {
        if (field === "w") {
          if (w < rH.min || w > rH.max) {
            const clampedW = w < rH.min ? rH.min : rH.max
            setWidth(clampedW)
          }
        } else {
          if (h < rW.min || h > rW.max) {
            const clampedH = h < rW.min ? rW.min : rW.max
            setHeight(clampedH)
          }
        }
      }
      return
    }
    const { min, max } = sizeLimit()
    const w = width(), h = height()
    if (w === 0 || h === 0) return
    const wValid = w >= min && w <= max
    const hValid = h >= min && h <= max
    if (wValid && !hValid) {
      const clampedH = h < min ? min : max
      setHeight(clampedH)
    } else if (!wValid && hValid) {
      const clampedW = w < min ? min : max
      setWidth(clampedW)
    } else if (!wValid && !hValid) {
      // 都不合法，不处理
    }
    // 都合法，不处理
  }

  function clampJimengSize(field: "w" | "h") {
    let w = width(), h = height()
    if (!w || !h) return
    // Clamp area
    const area = w * h
    if (area < areaLimits()!.min) {
      const scale = Math.sqrt(areaLimits()!.min / area)
      w = Math.round(w * scale)
      h = Math.round(h * scale)
    } else if (area > areaLimits()!.max) {
      const scale = Math.sqrt(areaLimits()!.max / area)
      w = Math.round(w * scale)
      h = Math.round(h * scale)
    }
    // Clamp ratio
    const ratio = w / h
    if (ratio < 1 / 16) {
      w = Math.round(h / 16)
    } else if (ratio > 16) {
      h = Math.round(w / 16)
    }
    setWidth(w)
    setHeight(h)
    props.onCustomWidth(w)
    props.onCustomHeight(h)
  }

  function selectRatio(r: StudioAspectRatio) {
    tracker.interaction({ module: "studio", name: "image-aspect-ratio", extend: JSON.stringify({ ratio: r }) })
    setIsCustom(false)
    props.onIsCustom(false)
    props.onAspectRatio(r)
    props.onCustomWidth(0)
    props.onCustomHeight(0)
  }

  function selectCustom() {
    tracker.interaction({ module: "studio", name: "image-aspect-custom" })
    setIsCustom(true)
    setWidth(props.customWidth || 0)
    setHeight(props.customHeight || 0)
    props.onIsCustom(true)
  }

  // 弹框关闭或隐藏时，如果自定义尺寸为空，则重置为预设比例模式，
  // 确保下次打开弹框时默认选中上次选中的预设比例
  onCleanup(() => {
    if (isCustom()) {
      const w = width()
      const h = height()
      if (w === 0 || h === 0) {
        props.onIsCustom(false)
        props.onCustomWidth(0)
        props.onCustomHeight(0)
      }
    }
  })

  return (
    <div class="studio-menu studio-image-settings-menu">
      <div class="studio-image-settings-title">图片设置</div>
      <div class="studio-image-settings-label">选择比例</div>
      <div class="studio-image-settings-ratios">
        <For each={STUDIO_ASPECT_RATIOS}>
          {(item) => (
            <button
              type="button"
              onClick={() => selectRatio(item)}
              class="studio-image-settings-ratio"
              classList={{ active: !isCustom() && item === props.aspectRatio }}
              aria-pressed={!isCustom() && item === props.aspectRatio}
            >
              <span
                class="studio-image-settings-ratio-icon"
                style={{
                  "--icon-w": item === "1:1" ? "20px" : item === "2:3" ? "12px" : item === "3:4" ? "14px" : item === "9:16" ? "10px" : "20px",
                  "--icon-h": item === "1:1" ? "20px" : item === "3:2" ? "12px" : item === "4:3" ? "14px" : item === "16:9" ? "10px" : "20px",
                }}
              />
              <span class="studio-image-settings-ratio-text">{item}</span>
            </button>
          )}
        </For>
        <button
          type="button"
          class="studio-image-settings-ratio"
          classList={{ active: isCustom() || !STUDIO_ASPECT_RATIOS.includes(props.aspectRatio) }}
          aria-pressed={isCustom() || !STUDIO_ASPECT_RATIOS.includes(props.aspectRatio)}
          onClick={() => selectCustom()}
        >
          <span
            class="studio-image-settings-ratio-icon custom"
            style={{ "--icon-w": "20px", "--icon-h": "20px" }}
          >
            <span class="studio-image-settings-ratio-icon-l" />
          </span>
          <span class="studio-image-settings-ratio-text">自定义</span>
        </button>
      </div>
      <div class="studio-image-settings-label">图片数量</div>
      <div class="studio-image-settings-counts">
        <For each={[1, 2, 3, 4] as const}>
          {(item) => (
            <button
              type="button"
              onClick={() => { tracker.interaction({ module: "studio", name: "image-count", extend: JSON.stringify({ count: item }) }); props.onCount(item) }}
              class="studio-image-settings-count"
              classList={{ active: item === props.count }}
              aria-pressed={item === props.count}
            >
              {item}张
            </button>
          )}
        </For>
      </div>
      <div class="studio-image-settings-label" style={{ "margin-top": "16px" }}>
        尺寸
        <span class="studio-image-settings-size-warn" title={sizeWarnText()} style={{ visibility: needsWarn() ? "visible" : "hidden" }} />
        <span class="studio-image-settings-size-warn-text" style={{ visibility: needsWarn() ? "visible" : "hidden" }}>{sizeWarnText()}</span>
      </div>
      <div class="studio-image-settings-size">
        <div class="studio-image-settings-size-input">
          <span class="studio-image-settings-size-label">W</span>
          <input type="number" class="studio-image-settings-size-field" placeholder="宽" step="1" inputmode="numeric" value={width() || ""} onInput={handleWidthInput} onBlur={() => handleSizeBlur("w")} />
        </div>
        <div class="studio-image-settings-size-input">
          <span class="studio-image-settings-size-label">H</span>
          <input type="number" class="studio-image-settings-size-field" placeholder="高" step="1" inputmode="numeric" value={height() || ""} onInput={handleHeightInput} onBlur={() => handleSizeBlur("h")} />
        </div>
        <span class="studio-image-settings-size-unit">PX</span>
      </div>
    </div>
  )
}

function VideoSettings(props: {
  aspectRatio: StudioAspectRatio
  count: 1 | 2 | 3 | 4
  duration: StudioVideoDuration
  qualityMode: StudioVideoQualityMode
  onAspectRatio: (value: StudioAspectRatio) => void
  onCount: (value: 1 | 2 | 3 | 4) => void
  onDuration: (value: StudioVideoDuration) => void
  onQualityMode: (value: StudioVideoQualityMode) => void
}): JSX.Element {
  const ratioIconSize = {
    "21:9": { w: "20px", h: "8px" },
    "16:9": { w: "20px", h: "10px" },
    "4:3": { w: "20px", h: "14px" },
    "1:1": { w: "20px", h: "20px" },
    "3:4": { w: "14px", h: "20px" },
    "9:16": { w: "10px", h: "20px" },
  } as const
  return (
    <div class="studio-menu studio-image-settings-menu studio-video-settings-menu">
      <div class="studio-image-settings-title">视频设置</div>
      <div class="studio-image-settings-label">选择比例</div>
      <div class="studio-image-settings-ratios studio-video-settings-ratios">
        <For each={STUDIO_VIDEO_ASPECT_RATIOS}>
          {(item) => (
            <button
              type="button"
              onClick={() => { tracker.interaction({ module: "studio", name: "video-aspect-ratio", extend: JSON.stringify({ ratio: item }) }); props.onAspectRatio(item) }}
              class="studio-image-settings-ratio"
              classList={{ active: item === props.aspectRatio }}
              aria-pressed={item === props.aspectRatio}
            >
              <span
                class="studio-image-settings-ratio-icon"
                style={{
                  "--icon-w": ratioIconSize[item].w,
                  "--icon-h": ratioIconSize[item].h,
                }}
              />
              <span class="studio-image-settings-ratio-text">{item}</span>
            </button>
          )}
        </For>
      </div>
      <div class="studio-image-settings-label">视频时长</div>
      <div class="studio-video-duration-slider">
        <div class="studio-video-duration-track" style={{ "--value-frac": String(Math.max(0, Math.min(1, Number(props.duration) / 15))) } as JSX.CSSProperties}>
          <div class="studio-video-duration-rail" />
          <div class="studio-video-duration-fill" classList={{ "studio-video-duration-fill--muted": Number(props.duration) <= 4 }} />
          <div class="studio-video-duration-muted-zone">
            <Show when={Number(props.duration) <= 4}>
              <span class="studio-video-duration-muted-tip">时长需在4-15秒内</span>
            </Show>
          </div>
          <input
            type="range"
            min={0}
            max={15}
            step={1}
            value={Number(props.duration)}
            class="studio-video-duration-range"
            onInput={(e) => {
              const v = Number(e.currentTarget.value)
              const clamped = v < 4 ? 4 : v
              if (clamped !== v) e.currentTarget.value = String(clamped)
              props.onDuration(String(clamped) as StudioVideoDuration)
            }}
          />
          <div class="studio-video-duration-ticks">
            <For each={["0", "5", "10", "15"]}>
              {(tick) => {
                const pos = (Number(tick) / 15) * 100
                return (
                  <button
                    type="button"
                    disabled={tick === "0"}
                    class="studio-video-duration-tick"
                    classList={{ active: tick === props.duration }}
                    style={{ left: `${pos}%` }}
                    onClick={() => { tracker.interaction({ module: "studio", name: "video-duration", extend: JSON.stringify({ duration: tick }) }); props.onDuration(tick as StudioVideoDuration) }}
                  >
                    {tick}
                  </button>
                )
              }}
            </For>
          </div>
        </div>
        <div class="studio-video-duration-input-wrap">
          <input
            type="number"
            min={4}
            max={15}
            step={1}
            value={Number(props.duration)}
            class="studio-video-duration-input"
            onInput={(e) => {
              const n = Number(e.currentTarget.value)
              if (Number.isInteger(n) && n >= 4 && n <= 15) {
                props.onDuration(String(n) as StudioVideoDuration)
              }
            }}
            onChange={(e) => {
              const n = Number(e.currentTarget.value)
              const clamped = Number.isInteger(n) ? Math.max(4, Math.min(15, n)) : 4
              e.currentTarget.value = String(clamped)
              props.onDuration(String(clamped) as StudioVideoDuration)
            }}
          />
          <span class="studio-video-duration-input-suffix">S</span>
        </div>
      </div>
      <div class="studio-image-settings-label">视频数量</div>
      <div class="studio-image-settings-counts studio-video-settings-count">
        <For each={[1, 2, 3, 4] as const}>
          {(item) => (
            <button
              type="button"
              onClick={() => { tracker.interaction({ module: "studio", name: "video-count", extend: JSON.stringify({ count: item }) }); props.onCount(item) }}
              disabled={props.qualityMode === "4k" && item !== 1}
              class="studio-image-settings-count"
              classList={{ active: item === props.count }}
              aria-pressed={item === props.count}
            >
              {item}条
            </button>
          )}
        </For>
      </div>
      <div class="studio-image-settings-label">选择分辨率（质量越高等待时间越长）</div>
      <div class="studio-image-settings-counts studio-video-settings-quality">
        <For each={[
          { label: "480P", value: "480" },
          { label: "720P", value: "720" },
          { label: "1080P", value: "1080" },
          { label: "4K", value: "4k" },
        ] as const}>
          {(item) => (
            <button
              type="button"
              onClick={() => { tracker.interaction({ module: "studio", name: "video-quality", extend: JSON.stringify({ quality: item.value }) }); props.onQualityMode(item.value) }}
              class="studio-image-settings-count"
              classList={{ active: item.value === props.qualityMode }}
              aria-pressed={item.value === props.qualityMode}
            >
              {item.label}
            </button>
          )}
        </For>
      </div>
    </div>
  )
}
