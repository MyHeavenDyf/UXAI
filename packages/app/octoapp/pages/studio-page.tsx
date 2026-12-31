import { octoLog, octoWarn } from "@/utils/octo-log"
import { boardPrompt } from "@opencode-ai/core/studio-board-mention"
import { studioReferenceNames } from "@opencode-ai/core/studio-mentions"
import { buildStudioMentionHTML } from "./studio/studio-mentions"
import { adjustStudioImageForEdit as adjustImageForEdit, prepareStudioUpscaleImage, prepareStudioImageOperation, prepareStudioOutpaintImage, resizeStudioCompositeImage } from "./studio/studio-edit-image"
import "./studio/studio.css"
import "./studio/board/studio-board-entry.css"
import { clearStudioPermissionCache, ensureStudioPermission, onStudioLoginSuccess, studioPermissionState } from "./studio/studio-permission-store"
import type { Part, Session } from "@opencode-ai/sdk/v2/client"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { historicalStudioStyleModel, studioModelUnavailableMessage } from "@opencode-ai/core/studio/model-availability"
import { BoardSettings, newBoardCard, boardDraftReferences, emptyBoard, type BoardCard } from "@opencode-ai/core/studio-board"
import { StudioBoardRecent } from "./studio/board/studio-board-recent"
import { StudioBoardGallery } from "./studio/board/studio-board-gallery"
import { StudioSessionGallery } from "./studio/studio-session-gallery"
import { StudioCollection } from "./studio/studio-assets"
import {
  exitStudioBoard,
  rememberStudioHome,
  studioCollection,
  studioCollectionReturn,
  studioCollectionURL,
  studioHomeTab,
  studioNewBoard,
  startStudioBoard,
} from "./studio/studio-navigation"
import "./studio/studio-assets.css"
import { tracker } from "@/utils/tracker"
import { createSkillUsageTracker } from "@/utils/skill-usage-tracker"
import { batch, createEffect, createMemo, createResource, createSignal, lazy, on, onCleanup, onMount, Show, Suspense, untrack, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { createStore, produce, reconcile } from "solid-js/store"
import { persisted, Persist } from "@/utils/persist"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { InlineInput } from "@opencode-ai/ui/inline-input"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { showToast, toaster } from "@opencode-ai/ui/toast"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { decode64 } from "@/utils/base64"
import { DialogSettings } from "@/components/dialog-settings"
import { useAvailableUpdate } from "@/components/update-checker"
import { showFloatingNotice } from "@/components/floating-notice"
import { useProjectDir } from "@/hooks/use-project-dir"
import { sessionTitle } from "@/utils/session-title"
import { sessionErrorMessage } from "@/utils/session-delete"
import { navigateAfterStudioSessionDelete } from "./studio/studio-session-delete"
import { useSessionDelete } from "@/hooks/use-session-delete"
import { setStudioSessionGenerating } from "@/hooks/use-session-share-busy"
import { getMappingStore } from "@/hooks/use-session-groups"
import { consumePendingGroup, clearPendingGroup } from "@/context/pending-group"
import { MakeGroupsProvider, useMakeGroupsContext } from "@/context/make-groups"
import { useSessionPin, peekRecentPositionBeforePin, orderRecentIds, recentAnchor, reinsertRecent } from "@/hooks/use-session-pin"
import { SessionContextMenu } from "@/components/session-context-menu"
import { useSharedSessionImportDirectory } from "@/components/shared-session-import-context"
import { DialogCreateGroup } from "@/components/dialog-create-group"
import { DialogDeleteSession } from "@/components/dialog-delete-session"
import { authTokenFromCredentials } from "@/utils/server"
import { directoryHeader } from "@/utils/headers"
import { modelsApiHeaders } from "@/network/models-api"
import { useModels } from "@/context/models"
import { useServer } from "@/context/server"
import {
  STUDIO_ASPECT_RATIOS,
  capabilityLabel,
  isSeedreamStyleModel,
  referenceImageLimit,
  styleModelId,
  styleModelLabel,
  styleModelRequiresSeedreamPermission,
} from "./studio/data"
import type {
  StudioAsset,
  StudioAspectRatio,
  StudioCapability,
  StudioGenerationLayer,
  StudioGenerationResult,
  StudioGenerationStatus,
  StudioImage,
  StudioImageTool,
  StudioInputImage,
  StudioMode,
} from "./studio/types"
import {
  buildStudioConversationContext,
  buildStudioDisplayPrompt,
  buildStudioInputImages,
  buildStudioTurns,
  closestStudioAspectRatio,
  extractToolLayerSeparationOriginal,
  layerSeparationOriginalImage,
  parseToolMedia,
  studioPendingTurnDisplayID,
  type StudioTurnData,
} from "./studio/turns"
import { StudioSidebar } from "./studio/sidebar"
import { StudioHistoryGallery } from "./studio/studio-history-gallery"
import { StudioTurnAnchorNav } from "./studio/studio-turn-anchor-nav"
import { StudioComposer, StudioIntro, type StudioComposerInputApi, type StudioComposerMenu } from "./studio/studio-composer"
import { StudioConversation, StudioDetails, StudioEmptyState, StudioResultCanvas, StudioWorkspaceUpload } from "./studio/studio-conversation"
import { StudioCutoutEditor, StudioHDEditor } from "./studio/studio-editors-basic"
import { StudioInpaintEditor } from "./studio/studio-inpaint-editor"
import { studioInpaintPrompt, type StudioInpaintInput } from "./studio/studio-inpaint-canvas"
import { STUDIO_OUTPAINT_PROMPT } from "@opencode-ai/core/studio-outpaint"
import type { StudioOutpaintInput } from "./studio/studio-outpaint-stage"
import { StudioOutpaintEditor } from "./studio/studio-outpaint-editor"
import { StudioVideoRiskDialog } from "./studio/studio-video-risk-dialog"
import { StudioStyleTemplateDeleteDialog } from "./studio/studio-style-template-delete-dialog"
import { StudioDoodleEditDialog } from "./studio/studio-doodle-edit-dialog"
import { StudioLayerEditDialog } from "./studio/studio-layer-edit-dialog"
import { buildStudioLayerSeparationComposite } from "./studio/studio-layer-separation-composite"
import { getStudioLayerPosition } from "./studio/studio-layer-position"
import { isStudioLayerHidden } from "./studio/studio-layer-visibility"
import {
  renderStudioLayerSeparationComposite,
  studioLayerSeparationDownloadLabel,
} from "./studio/studio-layer-separation-export"
import { DOODLE_EDIT_STYLE_MODEL, doodleEditOutputSize, parseDoodleEditState, resolveDoodleEditStateImages, type DoodleEditState, type DoodleInitialImage, type DoodleLayer } from "./studio/studio-doodle-edit-model"
import type { StudioStyleTemplateListInput, StudioStyleTemplateListItem, StudioStyleTemplateListResult } from "./studio/studio-style-template-menu"
import {
  STUDIO_STYLE_TEMPLATE_DESCRIPTION_FIELDS,
  styleTemplateFinalPrompt,
  styleTemplatePromptPayload,
  styleTemplateTargetModel,
  type StudioStyleDescriptionFieldId,
  type StudioTemplateStyleDescription,
} from "./studio/studio-style-template-utils"
import type {
  StudioCanvasView,
  StudioStyleDescriptionGenerateHandlers,
  StudioStyleDescriptionGenerateInput,
  StudioStyleDescriptionStreamEvent,
  StudioTemplatePublishInput,
  StudioTemplateWorkspace,
  StudioTemplateUserSearchInput,
  StudioTemplateVisibleUser,
} from "./studio/studio-template-creator"
import { STUDIO_FILTER_STATE_KEY_PREFIX } from "./studio/studio-file-manager"
import type { MaterialWordBook } from "./studio/MaterialMenu"
import {
  createBlobUrlFromDataUrl,
  formatStudioGenerationError,
  hasVideoFrameAssets,
  isVideoMedia,
  isStudioGenerationFailure,
  isStudioCustomSizeValid,
  isStudioGenerationStatusRegression,
  isPromptExpansionGeneration,
  matchStudioLayerSeparationAspectRatio,
  studioGenerationDisplayPrompt,
  studioRegenerationExtra,
  studioGenerationModelUnavailableMessage,
  recordValue,
  STUDIO_GENERATION_CANCEL_TIMEOUT_MS,
  STUDIO_GENERATION_CREATE_TIMEOUT_MS,
  STUDIO_GENERATION_REBOOT_TIMEOUT_MS,
  STUDIO_GENERATION_REFRESH_TIMEOUT_MS,
  STUDIO_GENERATION_STATUS_INTERVAL_MS,
  hasStudioGenerationOutput,
  prepareStudioMediaDownload,
  stringValue,
  studioGenerationTitle,
  SUPPORTED_STUDIO_CAPABILITIES,
  saveStudioMediaDownload,
  uiplusUserAccount,
  workspaceModeForCapability,
  type StudioHDMode,
  type StudioInpaintMode,
  type StudioLayerSeparationAspectRatio,
  type StudioLayerSeparationResolution,
  type StudioPendingResult,
  type StudioVideoDuration,
  type StudioVideoFrameSlot,
  type StudioVideoInputMode,
  type StudioVideoMode,
  STUDIO_VIDEO_RESOLUTION,
  STUDIO_VIDEO_RESOLUTION_KEY,
  STUDIO_VIDEO_MODE,
  type StudioVideoQualityMode,
} from "./studio/studio-shared"
import { promptMetadata, recommendationActivity, recommendationMessagesCurrent } from "./studio/studio-prompt-state"
import { createRecommendationSettings, type RecommendationImageSettings } from "./studio/studio-recommendation-settings"
import { createRecommendationMode, createRecommendationSwitch, rememberStudioCapability, resetStudioConversationCapability, studioCapabilityAfterSend, studioCapabilityKey } from "./studio/studio-recommendation-mode"
import { createStudioDraftCapture, restoreStudioDraft } from "./studio/studio-draft-restore"
import { studioImageAcceptAttribute, studioImageCheckLimits, studioImageDataSizeError, studioImageExtensionError, studioImageFileError, studioImageDimensionError } from "./studio/studio-upload-validation"
import { createPromptRecommendation } from "./studio/studio-prompt-recommendation"
import { createExpansionReview, generateExpansion, type ExpansionReviews } from "./studio/studio-prompt-expansion-review"
import { createStudioSessionData, isStudioSnapshotCancelled } from "./studio/studio-session-data"
import { StudioSessionLoadState } from "./studio/studio-session-load-state"
import { StudioEmptyWorkspace } from "./studio/studio-empty-workspace"
import { createSessionThumbnailStore, extractStudioThumbnailMedia } from "./studio/session-thumbnail"
import { isStudioThumbnailUrl, originalMediaSrc, persistStudioMentionImages, resolveStudioMedia, resolveStudioMediaUrl } from "./studio/studio-media"
import { queueStudioImageThumbnail, queueStudioVideoThumbnail, stopStudioThumbnailQueue } from "./studio/studio-thumbnail-generation"
import { IconSettings, IconSettings1 } from "@/pages/_shell/icons"

const StudioBoard = lazy(() => import("./studio/board/studio-board"))

type StudioEditorCapability = "image.upscale" | "image.cutout" | "image.inpaint" | "image.outpaint"
type PendingScrollRequest = {
  id: number
  generationToken: number
  sessionID?: string
}

const STUDIO_PERMISSION_PRIORITY_WINDOW_MS = 1_000

const STUDIO_REGENERATE_DISPLAY_PROMPT = "再次生成"
const STUDIO_REGENERATE_ASSISTANT_TEXT = "好的，我会按当前结果的配置重新生成。"
const STUDIO_TEMPLATE_SAVE_ERROR = "保存失败，请检查网络"
const STUDIO_TEMPLATE_READ_ERROR = "读取失败，请检查网络"

function studioTemplateSaveErrorMessage(bodyText: string) {
  const parsed = (() => {
    try {
      return JSON.parse(bodyText) as unknown
    } catch {
      return undefined
    }
  })()
  const data = recordValue(parsed, "data")
  return [
    stringValue(parsed, "resp_msg"),
    stringValue(data, "resp_msg"),
    stringValue(data, "message"),
    stringValue(parsed, "message"),
  ].map((message) => message?.trim()).find(Boolean) ?? STUDIO_TEMPLATE_SAVE_ERROR
}

function studioTemplateReadErrorMessage(bodyText: string) {
  const parsed = (() => {
    try {
      return JSON.parse(bodyText) as unknown
    } catch {
      return undefined
    }
  })()
  const data = recordValue(parsed, "data")
  return [
    stringValue(parsed, "resp_msg"),
    stringValue(data, "resp_msg"),
    stringValue(data, "message"),
    stringValue(parsed, "message"),
  ].map((message) => message?.trim()).find(Boolean) ?? STUDIO_TEMPLATE_READ_ERROR
}

function sameStudioInputImages(left?: StudioInputImage[], right?: StudioInputImage[]) {
  if (left === right) return true
  if ((left?.length ?? 0) !== (right?.length ?? 0)) return false
  return left?.every((image, index) => image.id === right?.[index]?.id && image.url === right[index]?.url) ?? true
}

// 探测图片真实宽高，映射到最接近的 Studio 比例；用于编辑类结果保留源图比例
async function probeImageAspectRatio(url: string): Promise<StudioAspectRatio | undefined> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error("image load failed"))
      el.src = url
    })
    const w = img.naturalWidth
    const h = img.naturalHeight
    if (w && h) return closestStudioAspectRatio(w, h)
  } catch { /* noop */ }
  return undefined
}

type StudioPromptGenResponse = {
  resp_code?: number
  resp_msg?: string
  result?: {
    en?: string
    zh?: string
  }
}

function studioStyleDescriptionStreamEvent(data: string): StudioStyleDescriptionStreamEvent | undefined {
  try {
    const event = JSON.parse(data) as { type?: unknown; content?: unknown }
    if (typeof event.type !== "string") return undefined
    return {
      type: event.type,
      content: typeof event.content === "string" ? event.content : "",
    }
  } catch {
    return undefined
  }
}

function studioSseDataBlocks(buffer: string) {
  const parts = buffer.replace(/\r\n/g, "\n").split("\n\n")
  return {
    blocks: parts.slice(0, -1),
    rest: parts.at(-1) ?? "",
  }
}

function studioSseData(block: string) {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
  return data.trim() ? data : undefined
}

async function readStudioStyleDescriptionStream(body: ReadableStream<Uint8Array>, handlers: StudioStyleDescriptionGenerateHandlers) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  while (!handlers.signal?.aborted) {
    const result = await reader.read()
    if (result.done) break
    buffer += decoder.decode(result.value, { stream: true })
    const parsed = studioSseDataBlocks(buffer)
    buffer = parsed.rest
    await Promise.all(
      parsed.blocks
        .map(studioSseData)
        .filter((data): data is string => Boolean(data))
        .map(studioStyleDescriptionStreamEvent)
        .filter((event): event is StudioStyleDescriptionStreamEvent => Boolean(event))
        .map((event) => handlers.onEvent(event)),
    )
  }

  const rest = studioSseData(buffer + decoder.decode())
  const event = rest ? studioStyleDescriptionStreamEvent(rest) : undefined
  if (event && !handlers.signal?.aborted) handlers.onEvent(event)
}

type StudioGenerationOverrides = {
  capability?: StudioCapability
  prompt?: string
  displayPrompt?: string
  detailPrompt?: string
  detailTitle?: string
  refinedPrompt?: string
  effectivePrompt?: string
  sourceImage?: string
  referenceImages?: string[]
  mentionImages?: Record<string, string>
  extra?: Record<string, unknown>
  videoFrames?: { first?: string; last?: string }
  videoInputMode?: StudioVideoInputMode
  styleModel?: string
  aspectRatio?: StudioLayerSeparationAspectRatio
  width?: number
  height?: number
  count?: 1 | 2 | 3 | 4
  videoDuration?: StudioVideoDuration
  videoQualityMode?: StudioVideoQualityMode
  useRestoredInputs?: boolean
  inputPolicy?: "consume" | "preserve"
}

/** 外层：挂 "studio" namespace 的共享分组上下文（侧栏 + 会话区头部菜单共享
 *  groups/mapping/expandedGroups）。studio 的分组与会话都落在 config sessions
 *  目录（~/.config/octo/sessions），故用 dir 覆盖默认的项目目录解析。 */
export default function StudioPage() {
  const projectDir = useProjectDir({ mode: "config" })
  return (
    <MakeGroupsProvider namespace="studio" dir={() => projectDir() || undefined}>
      <StudioPageContent />
    </MakeGroupsProvider>
  )
}

function StudioPageContent() {
  const params = useParams<{ id?: string; dir?: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const language = useLanguage()
  const layout = useLayout()
  const server = useServer()
  const models = useModels()
  const dialog = useDialog()
  const availableUpdate = useAvailableUpdate()
  const removeSession = useSessionDelete()
  const [settingsActive, setSettingsActive] = createSignal(false)
  let studioPageRef!: HTMLDivElement

  onMount(() => { tracker.page({ module: "studio", name: "studio-page" }) })
  onCleanup(() => {
    toaster.clear()
    // 离开 studio 页面时清除所有 session 的筛选状态
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(STUDIO_FILTER_STATE_KEY_PREFIX)) localStorage.removeItem(key)
    }
  })

  const projectDir = useProjectDir({ mode: "config" })
  createEffect(() => {
    void params.id
    const current = server.current
    const directory = projectDir()
    if (!current || !directory) return
    onCleanup(() => stopStudioThumbnailQueue({ sdkUrl: current.http.url, directory }))
  })
  const studioPermissionStatus = () => studioPermissionState.status === "idle" ? "loading" : studioPermissionState.status
  const [studioColdStartReleased, setStudioColdStartReleased] = createSignal(false)
  const [syncStore, setSyncStore] = globalSync.child(projectDir(), { bootstrap: false })
  useSharedSessionImportDirectory("studio", projectDir, () => syncStore.status === "complete")
  if (syncStore.limit < 100) setSyncStore("limit", 100)
  onMount(() => {
    const timer = setTimeout(() => setStudioColdStartReleased(true), STUDIO_PERMISSION_PRIORITY_WINDOW_MS)
    onCleanup(() => clearTimeout(timer))
  })
  createEffect(() => {
    if (studioPermissionStatus() === "loading") return
    setStudioColdStartReleased(true)
  })
  createEffect(() => {
    const directory = projectDir()
    if (!directory || !studioColdStartReleased()) return
    globalSync.child(directory, { bootstrap: true })
  })
  // 与左侧 StudioSidebar 共享同一 "studio" namespace 分组单例 store（经
  // MakeGroupsProvider）：分组右键「新建对话」写入的 pendingGroup 在
  // createStudioSession 中消费，头部三点菜单的移动/移出分组也走这里。
  const groupsCtx = useMakeGroupsContext()

  const isValidStudioSession = (sessionId: string | undefined): boolean => {
    if (!sessionId) return false
    // Fast path: check global sync store.
    const session = syncStore.session.find(s => s.id === sessionId)
    if (session?.agent === "octo_studio") return true
    // Fallback: if messages have already been loaded for this session (the user
    // is actively viewing it), treat it as valid even if the sync store hasn't
    // caught up yet.  Otherwise runGeneration/openInpaint would create a new
    // session when the user clicks generate in an existing one.
    if (dataStore.message[sessionId]) return true
    return false
  }
  const activeStudioSession = createMemo(() => {
    if (!params.id) return
    return syncStore.session.find((session) => session.id === params.id && session.agent === "octo_studio")
  })
  const collection = createMemo(() => !params.id ? studioCollection(location.search) : undefined)
  const historyOpen = createMemo(() => !params.id && (new URLSearchParams(location.search).has("history") || !!collection()))
  const boardFromAssets = () => new URLSearchParams(location.search).get("from") === "assets" || collection() === "board"
  const [historyRefreshKey, setHistoryRefreshKey] = createSignal(0)
  const openStudioHistory = (mode?: "conversation" | "board") => {
    setHistoryRefreshKey((value) => value + 1)
    navigate(mode ? studioCollectionURL(`/${routeSlug()}/studio`, mode, location) : `/${routeSlug()}/studio?history=1`)
  }

  const slug = createMemo(() => base64Encode(projectDir()))
  const routeSlug = createMemo(() => params.dir && decode64(params.dir) ? params.dir : slug())

  createEffect(
    on(
      () => ({ dir: params.dir, id: params.id }),
      ({ dir, id }) => {
        if (dir && id) {
          const decoded = decode64(dir)
          if (decoded) layout.lastSessionPerTab.setStudio(decoded, id)
        }
      },
    ),
  )

  // 进入 studio 页面且没有指定 session 时，恢复上一次选中的 session
  createEffect(() => {
    if (params.id) return
    if (new URLSearchParams(location.search).has("hint")) return
    if (new URLSearchParams(location.search).has("history") || studioCollection(location.search)) return
    // 重置为默认生图模式，避免持久化的编辑 capability 导致
    // hasStudioConversation 误判为 true，从而不显示 studio-empty-workspace
    if (workspaceModeForCapability(capability())) setCapability("image.generate")
    const decoded = decode64(params.dir)
    if (!decoded) return
    const lastId = layout.lastSessionPerTab.studio(decoded)
    if (!lastId || !isValidStudioSession(lastId)) return
    navigate(`/${routeSlug()}/studio/${lastId}`, { replace: true })
  })

  const [prompt, setPrompt] = createSignal("")
  const setStudioPrompt = (value: string) => setPrompt(value.trim() === "" ? "" : value)
  const [imageSettingStore, setImageSettingStore, , imageSettingStoreReady] = persisted(
    Persist.global("studio.image.settings"),
    createStore({
      capability: "image.generate" as StudioCapability,
      styleModel: "qwen",
      layerSeparationResolution: "auto" as StudioLayerSeparationResolution,
    }),
  )
  const [imageSettingStoreSanitized, setImageSettingStoreSanitized] = createSignal(false)
  const [imageSessionStore, setImageSessionStore, , imageSessionStoreReady] = persisted(
    Persist.sessionGlobal("studio.image.session"),
    createStore({
      aspectRatio: "3:4" as StudioAspectRatio,
      count: 4 as 1 | 2 | 3 | 4,
      customWidth: 0,
      customHeight: 0,
      isCustom: false,
    }),
  )
  const recommendationScope = () => JSON.stringify([server.current?.http.url, projectDir(), uiplusUserAccount()])
  const recommendationKeyFor = (sessionID?: string) => studioCapabilityKey(recommendationScope(), sessionID)
  const recommendationKey = () => recommendationKeyFor(params.id)
  const [lastImageSettings, setLastImageSettings, , lastImageSettingsReady] = persisted(
    Persist.global("studio.image.last-settings.v1"),
    createStore<{ entries: Record<string, RecommendationImageSettings> }>({ entries: {} }),
  )
  const imageSettingsReady = () => imageSettingStoreReady() && imageSessionStoreReady() && lastImageSettingsReady()
  const [recommendationModes, setRecommendationModes] = persisted(
    Persist.sessionGlobal("studio.recommendation.modes"),
    createStore<{ entries: Record<string, StudioCapability>; settings: Record<string, RecommendationImageSettings> }>({ entries: {}, settings: {} }),
  )
  const recommendationSwitch = createRecommendationSwitch()
  const recommendationEnabled = () => recommendationSwitch.enabled(recommendationKey())
  const recommendationActive = () => recommendationMode.active()
  const capability = () => recommendationMode.capability()
  const setCapability = (v: StudioCapability) => recommendationMode.select(v)
  const aspectRatio = () => recommendationSettings.current().aspectRatio
  const setAspectRatio = (v: StudioAspectRatio) => recommendationSettings.set("aspectRatio", v)
  const count = () => recommendationSettings.current().count
  const setCount = (v: 1 | 2 | 3 | 4) => recommendationSettings.set("count", v)
  const styleModel = () => {
    if (
      (!imageSettingStoreSanitized() || studioPermissionStatus() === "loading") &&
      styleModelRequiresSeedreamPermission(imageSettingStore.styleModel)
    ) return "qwen"
    return imageSettingStore.styleModel
  }
  const setStyleModel = (v: string) => setImageSettingStore("styleModel", v)
  createEffect(() => {
    if (!imageSettingStoreReady() || studioPermissionStatus() === "loading") return
    batch(() => {
      // Re-entering Studio with cached permission should preserve the selected model.
      if (
        !(studioPermissionState.status === "ready" && studioPermissionState.seedream) &&
        styleModelRequiresSeedreamPermission(imageSettingStore.styleModel)
      ) setStyleModel("qwen")
      setImageSettingStoreSanitized(true)
    })
  })
  const customWidth = () => recommendationSettings.current().customWidth
  const setCustomWidth = (v: number) => recommendationSettings.set("customWidth", v)
  const customHeight = () => recommendationSettings.current().customHeight
  const setCustomHeight = (v: number) => recommendationSettings.set("customHeight", v)
  const isCustomStore = () => recommendationSettings.current().isCustom
  const setIsCustomStore = (v: boolean) => recommendationSettings.set("isCustom", v)
  const layerSeparationResolution = () => imageSettingStore.layerSeparationResolution
  const setLayerSeparationResolution = (v: StudioLayerSeparationResolution) => setImageSettingStore("layerSeparationResolution", v)
  const maxReferenceImages = () => referenceImageLimit(styleModel())
  const [imageTool, setImageTool] = createSignal<StudioImageTool>("internel")
  const [assets, writeAssets] = createSignal<StudioAsset[]>([])
  const setAssets = (value: StudioAsset[] | ((current: StudioAsset[]) => StudioAsset[])) => writeAssets((current) => {
    const next = typeof value === "function" ? value(current) : value
    if (next === current) return current
    return studioReferenceNames(next, current.filter((item) => next.some((asset) => asset.id === item.id && asset.name === item.name)))
  })
  const [videoFrames, setVideoFrames] = createStore<{ first?: StudioAsset; last?: StudioAsset }>({})
  let reversePromptRunning = false
  let reversePromptController: AbortController | undefined
  const [videoSettingStore, setVideoSettingStore, , videoSettingStoreReady] = persisted(
    Persist.global("studio.video.settings"),
    createStore({
      videoDuration: "5" as StudioVideoDuration,
      videoQualityMode: "480" as StudioVideoQualityMode,
      videoMode: "all-reference" as StudioVideoMode,
      videoInputMode: "first-last-frame" as StudioVideoInputMode,
    }),
  )
  const videoDuration = () => videoSettingStore.videoDuration
  const setVideoDuration = (v: StudioVideoDuration) => setVideoSettingStore("videoDuration", v)
  const videoQualityMode = () => videoSettingStore.videoQualityMode
  const setVideoQualityMode = (v: StudioVideoQualityMode) => setVideoSettingStore("videoQualityMode", v)
  const videoMode = () => videoSettingStore.videoMode
  const setVideoMode = (v: StudioVideoMode) => setVideoSettingStore("videoMode", v)
  const videoInputMode = () => videoSettingStore.videoInputMode
  const setVideoInputMode = (v: StudioVideoInputMode) => {
    if (v === videoSettingStore.videoInputMode) return
    setVideoSettingStore("videoInputMode", v)
    if (v === "multi-reference") clearVideoFrames()
  }
  const isVideoFirstLastFrameInput = () => capability() === "video.generate" && videoInputMode() === "first-last-frame"
  const isVideoMultiReferenceInput = () => capability() === "video.generate" && videoInputMode() === "multi-reference"
  const [videoAudioSettingStore, setVideoAudioSettingStore, , videoAudioSettingStoreReady] = persisted(
    Persist.global("studio.video.audio"),
    createStore({ enabled: false, seen: false }),
  )
  const videoGenerateAudio = () => videoAudioSettingStore.enabled
  const setVideoGenerateAudio = (value: boolean) => setVideoAudioSettingStore({ enabled: value, seen: true })
  createEffect(() => {
    if (capability() === "video.generate" && videoQualityMode() === "4k" && count() !== 1) setCount(1)
  })
  const [status, setStatus] = createSignal<StudioGenerationStatus>("idle")
  const [pendingResult, setPendingResult] = createSignal<StudioPendingResult>()
  const [cancellingGenerationIDs, setCancellingGenerationIDs] = createSignal<ReadonlySet<string>>(new Set())
  const [rebootingGenerationIDs, setRebootingGenerationIDs] = createSignal<ReadonlySet<string>>(new Set())
  const [refreshingGenerationIDs, setRefreshingGenerationIDs] = createSignal<ReadonlySet<string>>(new Set())
  const [selectedResultId, setSelectedResultId] = createSignal<string>()
  const [selectedImageId, setSelectedImageId] = createSignal<string>()
  const [deletedImageIds, setDeletedImageIds] = createSignal<Set<string>>(new Set())
  const processedAutoAddResults = new Set<string>()
  const [studioViewPref, setStudioViewPref] = persisted(
    Persist.global("studio.view.preference"),
    createStore({ mode: "canvas" as "canvas" | "file-manager" }),
  )
  const [showStudioCanvas, setShowStudioCanvas] = createSignal(true)
  const [showStudioDetails, setShowStudioDetails] = createSignal(false)
  const [canvasView, setCanvasView] = createSignal<StudioCanvasView>("file-manager")
  const homeDirectory = () => decode64(params.dir) || projectDir()
  const homeTab = () => params.id ? "conversation" : studioHomeTab(homeDirectory(), location.search)
  const [boardEntry, setBoardEntry] = createStore({
    tab: homeTab(),
    open: false,
    editorID: 1,
    initialCard: undefined as BoardCard | undefined,
  })
  function selectHomeTab(tab: "conversation" | "board") {
    setBoardEntry("tab", tab)
    rememberStudioHome(homeDirectory(), tab, layout.lastSessionPerTab.setStudio)
  }
  let pendingBoardSessionID: string | undefined
  const boardSessionIDs = new Set<string>()
  const boardDeletionListeners = new Set<(session: Session) => void>()
  const notifyBoardDeleted = (session: Session) => {
    if (session.directory !== projectDir()) return
    boardDeletionListeners.forEach((listener) => listener(session))
  }
  const loadBoardSessions = async (cursor?: string) => {
    const response = await globalSDK.createClient({ directory: projectDir() }).experimental.session.list({
      directory: projectDir(), agent: "octo_studio", studio_mode: "board", roots: true, order: "updated", limit: 30, cursor,
    }, { throwOnError: true })
    const sessions = response.data ?? []
    sessions.forEach((session) => boardSessionIDs.add(session.id))
    return { sessions, nextCursor: response.response.headers.get("x-next-cursor") ?? undefined }
  }
  createEffect(
    on(
      () => [
        routeSlug(), params.id, server.current?.http.url, projectDir(),
        // A second blank board must remount even though both routes have no session ID.
        studioNewBoard(location.search) ? location.search : "",
      ],
      (scope, previous) => {
        if (params.id && params.id === pendingBoardSessionID && scope[0] === previous?.[0] && scope[2] === previous?.[2] && scope[3] === previous?.[3]) {
          pendingBoardSessionID = undefined
          return
        }
        setBoardEntry({
          tab: homeTab(),
          open: studioNewBoard(location.search) && !params.id,
          initialCard: undefined,
        })
        setBoardEntry("editorID", (id) => id + 1)
      },
      { defer: true },
    ),
  )
  const [templateWorkspaces, setTemplateWorkspaces] = createSignal<StudioTemplateWorkspace[]>([])
  const [activeTemplateWorkspaceKey, setActiveTemplateWorkspaceKey] = createSignal<string>()
  const templateCreatorTabOpen = () => templateWorkspaces().length > 0
  const editingStyleTemplateIDs = () => templateWorkspaces().flatMap((workspace) => workspace.mode === "edit" ? [workspace.templateID] : [])
  const [pendingDeleteTemplate, setPendingDeleteTemplate] = createSignal<StudioStyleTemplateListItem>()
  const [templateDeleting, setTemplateDeleting] = createSignal(false)
  const [styleTemplateListRevision, setStyleTemplateListRevision] = createSignal(0)
  const templateEditorRequestSeq = new Map<number, number>()
  const showFileManager = () => canvasView() === "file-manager"
  function setShowFileManager(value: boolean | ((current: boolean) => boolean)) {
    const next = typeof value === "function" ? value(showFileManager()) : value
    setCanvasView(next ? "file-manager" : "canvas")
  }
  const [fileManagerDetailView, setFileManagerDetailView] = createSignal(false)
  // 记录上一次 session id，切换 session 时重置视图偏好
  let lastStudioSessionId: string | undefined
  // 记录文件管理详情页当前查看的 resultId / imageId，从 canvas 切回时恢复
  let fileManagerDetailResultId: string | undefined
  let fileManagerDetailImageId: string | undefined
  const [fileManagerGenPending, setFileManagerGenPending] = createSignal(false)
  const [canvasTabImages, setCanvasTabImages] = createSignal<StudioImage[]>([])
  const [canvasTabLabels, setCanvasTabLabels] = createSignal<Record<string, string>>({})
  const [workspaceImage, setWorkspaceImage] = createSignal<StudioImage>()
  const [workspaceUploadRequested, setWorkspaceUploadRequested] = createSignal(false)
  const [pendingEditorEntries, setPendingEditorEntries] = createSignal<StudioTurnData[]>([])
  const [openMenu, setOpenMenu] = createSignal<StudioComposerMenu>(null)
  const [storedStyleTemplate, setStoredStyleTemplate] = createSignal<StudioStyleTemplateListItem>()
  const [styleTemplateOwner, setStyleTemplateOwner] = createSignal<string>()
  const selectedStyleTemplate = () => recommendationMode.hideTemplate(styleTemplateOwner()) ? undefined : storedStyleTemplate()
  const setSelectedStyleTemplate = (value: StudioStyleTemplateListItem | undefined) => batch(() => {
    setStyleTemplateOwner(recommendationKey())
    setStoredStyleTemplate(value)
  })
  const [styleTemplateEditorOpen, setStyleTemplateEditorOpen] = createSignal(false)
  const [styleTemplateDescriptionDraft, setStyleTemplateDescriptionDraft] = createSignal<StudioTemplateStyleDescription>()
  const [recipeMainPrompt, setRecipeMainPrompt] = createSignal("")
  const [recipeExtraPrompt, setRecipeExtraPrompt] = createSignal("")
  const canGenerateVideo = () => studioPermissionState.video
  const canUseSeedream = () => studioPermissionState.seedream
  const canCreateStyleTemplate = () => studioPermissionState.createStyleTemplate
  const [videoRiskDialogOpen, setVideoRiskDialogOpen] = createSignal(false)
  const [doodleEditAsset, setDoodleEditAsset] = createSignal<StudioAsset>()
  // 图层分离结果打开涂鸦编辑时，提前放进画布的图层（与上传的图片元素操作一致）
  const [doodleEditInitialImages, setDoodleEditInitialImages] = createSignal<DoodleInitialImage[]>()
  const [layerEditState, setLayerEditState] = createSignal<{ image?: StudioAsset; result?: StudioGenerationResult }>()
  // 点击「重新编辑」重新打开涂鸦编辑弹框时，用它恢复成发送前的状态；从其他入口打开时为空
  const [doodleEditRestore, setDoodleEditRestore] = createSignal<DoodleEditState>()
  const [videoRiskConfirmedSessionID, setVideoRiskConfirmedSessionID] = createSignal<string>()
  onCleanup(() => reversePromptController?.abort())
  const [draftVideoRiskConfirmed, setDraftVideoRiskConfirmed] = createSignal(false)
  const [wordBook] = createResource(
    () => {
      const current = server.current
      const directory = projectDir()
      if (!studioColdStartReleased() || !current || !directory) return
      return { current, directory }
    },
    async ({ current, directory }) => {
      const headers: Record<string, string> = {
        accept: "application/json",
        ...directoryHeader(directory),
      }
      if (current.http.password) {
        headers.Authorization = `Basic ${authTokenFromCredentials({
          username: current.http.username,
          password: current.http.password,
        })}`
      }
      const response = await fetch(new URL("/studio/prompt-tags", current.http.url), {
        method: "GET",
        headers,
      })
      if (!response.ok) throw new Error(`get_prompt_tags failed: ${response.status}`)
      const json = await response.json() as unknown
      if (Array.isArray(json)) return json as MaterialWordBook[]
      const record = json as Record<string, unknown>
      const data = record.data ?? record.result ?? record.tags
      if (Array.isArray(data)) return data as MaterialWordBook[]
      throw new Error("Unexpected get_prompt_tags response shape")
    },
  )
  const loadPermission = () => {
    const current = server.current
    if (!current) return
    void ensureStudioPermission(current.http, uiplusUserAccount())
  }
  onCleanup(onStudioLoginSuccess(loadPermission))
  createEffect(() => {
    const current = server.current
    if (!current) return
    untrack(loadPermission)
  })
  const retryPermission = () => {
    clearStudioPermissionCache()
    loadPermission()
  }
  createEffect(() => {
    if (studioPermissionStatus() === "loading") return
    if (canUseSeedream() || !styleModelRequiresSeedreamPermission(styleModel())) return
    setStyleModel("qwen")
  })
  const [mode, setMode] = createSignal<StudioMode>("preview")
  const [sending, setSending] = createSignal(false)
  let generationToken = 0
  let createGenerationController: AbortController | undefined
  const terminatedGenerationIDs = new Set<string>()
  let seedreamAtSnapshot: { assets: StudioAsset[]; html: string } | undefined
  let savedVideoAspectRatio: StudioAspectRatio | undefined
  let savedVideoCount: 1 | 2 | 3 | 4 | undefined
  const seedreamInputApi: StudioComposerInputApi = { serialize: () => "", snapshot: () => ({ prompt: "", recipeMain: "", recipeExtra: "", mentionImages: {} }), restore: () => {}, stripMentions: () => {} }
  const [studioLeftCollapsedStore, setStudioLeftCollapsedStore] = persisted(
    Persist.global("studio.left.collapsed"),
    createStore({ collapsed: false }),
  )
  const [studioLeftCollapsed, setStudioLeftCollapsed] = createSignal(studioLeftCollapsedStore.collapsed)
  const [studioLeftStore, setStudioLeftStore] = persisted(
    Persist.global("studio.left.width"),
    createStore({ width: 220 }),
  )
  const [studioLeftWidth, setStudioLeftWidth] = createSignal(studioLeftStore.width)
  const toggleStudioLeft = () => {
    const next = !studioLeftCollapsed()
    setStudioLeftCollapsed(next)
    setStudioLeftCollapsedStore("collapsed", next)
  }
  const [studioCenterStore, setStudioCenterStore] = persisted(
    Persist.global("studio.center.width"),
    createStore({ width: 468 }),
  )
  const [studioCenterWidth, setStudioCenterWidth] = createSignal(studioCenterStore.width)
  const { dataStore, loadSessionMessages, sessionStatus, snapshotReady, hasLoadedSnapshot, loadState: sessionLoadState, retrySessionMessages } = createStudioSessionData({
    sessionID: () => params.id,
    scope: recommendationScope,
    globalSDK,
  })

  createEffect(
    on(
      () => [boardEntry.editorID, params.id, dataStore.session.find((session) => session.id === params.id)?.studio_mode],
      ([, , mode]) => {
        if (mode === "board") {
          if (params.id) boardSessionIDs.add(params.id)
          setBoardEntry({ tab: "board", open: true })
        }
      },
    ),
  )

  function retrySessionLoad() {
    void retrySessionMessages().catch((error) => {
      if (!isStudioSnapshotCancelled(error)) console.error("[StudioPage] session retry failed", error)
    })
  }
  let pendingRecommendationSessionID: string | undefined
  const recommendation = createPromptRecommendation({
    sessionID: () => params.id,
    scope: recommendationScope,
    snapshotReady,
    messagesCurrent: (recommendation) => recommendationMessagesCurrent(recommendation, dataStore.part),
    activity: () => recommendationActivity(params.id, params.id ? dataStore.message[params.id] ?? [] : [], dataStore.part),
    revision: () => (params.id ? dataStore.message[params.id] ?? [] : []).flatMap((message) =>
      (dataStore.part[message.id] ?? []).flatMap((part) => part.type === "text" &&
        (part.metadata?.studioPromptRecommendation || part.metadata?.studioPromptExpansion)
        ? [`${part.id}:${promptMetadata(part)?.revision ?? 0}`] : [])).join("|"),
    request: async (path, body, timeoutMs) => {
      const current = server.current
      if (!current) throw new Error("No active server")
      return fetch(new URL(path, current.http.url), {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", ...directoryHeader(projectDir()), ...modelsApiHeaders(),
          ...(current.http.password ? { Authorization: `Basic ${authTokenFromCredentials({ username: current.http.username, password: current.http.password })}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs ?? 35_000),
      })
    },
    uploadImage: async (sessionID, image) => {
      const header = atob(image.base64.slice(0, 24))
      const mime = header.startsWith("\x89PNG\r\n\x1a\n")
        ? "image/png"
        : header.startsWith("\xff\xd8\xff")
          ? "image/jpeg"
          : header.startsWith("RIFF") && header.slice(8, 12) === "WEBP"
            ? "image/webp"
            : image.mime
      return persistStudioImage({ sessionID, role: "prompt-expansion", dataUrl: `data:${mime};base64,${image.base64}` })
    },
    reload: (sessionID) => loadSessionMessages(sessionID, { reason: "recommendation" }),
    navigate: (id, preserveDraft) => {
      if (params.id === id) return
      // 空白页（分组右键「新建对话」入口）点击 AI 推荐时服务端会新建会话：
      // 同样消费 pendingGroup，让会话落入对应分组而不是「最近」。
      if (!params.id) assignSessionToPendingGroup(id)
      if (preserveDraft) pendingRecommendationSessionID = id
      navigate(`/${routeSlug()}/studio/${id}`)
    },
    notice: (message) => showFloatingNotice("info", message),
    mode: recommendationSwitch,
  })
  const recommendationMode = createRecommendationMode({
    key: recommendationKey,
    enabled: recommendationEnabled,
    session: () => Boolean(params.id),
    busy: () => isActionBusy(),
    ready: () => recommendation.ready() && !recommendation.exiting() && !recommendation.needsRecovery(),
    entries: () => recommendationModes.entries,
    save: (key, value) => {
      if (params.id) setRecommendationModes("entries", key, value)
    },
    global: () => imageSettingStore.capability,
    setGlobal: (value) => setImageSettingStore("capability", value),
  })
  const rememberCapability = (value: StudioCapability, sessionID?: string) => rememberStudioCapability({
    scope: recommendationScope(),
    sessionID,
    capability: value,
    save: (key, capability) => setRecommendationModes("entries", key, capability),
    setGlobal: (capability) => setImageSettingStore("capability", capability),
  })
  const recommendationSettings = createRecommendationSettings({
    key: recommendationKey,
    enabled: () => Boolean(params.id && capability() === "image.generate" &&
      (recommendationModes.entries[recommendationKey()] || recommendationEnabled())),
    entries: () => recommendationModes.settings,
    ready: imageSettingsReady,
    imageActive: () => capability() === "image.generate",
    lastImage: () => lastImageSettings.entries[recommendationScope()],
    saveImage: (value) => setLastImageSettings("entries", recommendationScope(), value),
    global: () => imageSessionStore,
    setGlobal: (value) => setImageSessionStore(value),
    fallback: () => imageSettingStore.capability === "video.generate"
      ? { aspectRatio: "3:4", count: 4, customWidth: 0, customHeight: 0, isCustom: false }
      : { ...imageSessionStore },
    save: (key, value) => setRecommendationModes("settings", key, value),
  })
  const [draftAction, setDraftAction] = createStore({ revision: 0 })
  const captureDraft = createStudioDraftCapture(() => ({
    key: recommendationKey(),
    revision: draftAction.revision,
    prompt: prompt(),
    assets: assets(),
    capability: capability(),
    model: styleModel(),
    recipe: [recipeMainPrompt(), recipeExtraPrompt()],
    settings: [aspectRatio(), count(), customWidth(), customHeight(), isCustomStore(), videoDuration(), videoQualityMode()],
  }), () => videoFrames)
  const assetVisit = createMemo(() => ({ key: recommendationKey(), capability: capability(), active: recommendationActive() }))
  function captureAssetInput() {
    const visit = assetVisit()
    return () => assetVisit() === visit
  }
  createEffect(() => {
    if (!recommendationActive()) return
    if (openMenu() === "style-template") setOpenMenu(null)
    setStyleTemplateEditorOpen(false)
  })
  createEffect(() => {
    const directory = projectDir()
    const trackSkillUsage = createSkillUsageTracker({
      module: "studio",
      scope: JSON.stringify([globalSDK.url, directory]),
      sessionIDs: () => params.id ? [params.id] : [],
      message: (sessionID, messageID) => dataStore.message[sessionID]?.find((message) => message.id === messageID),
      report: (event) => tracker.interaction(event),
    })
    onCleanup(globalSDK.event.on(directory, trackSkillUsage))
  })
  const studioThumbnails = createSessionThumbnailStore({
    dir: () => projectDir(),
    globalSDK,
    ensureBoardThumbnail: async (cover) => {
      const current = server.current
      if (!current || !cover.media || !cover.generationID || cover.mediaIndex === undefined) return
      const source = resolveStudioMediaUrl({
        value: cover.media.remoteUrl ?? cover.media.url,
        sdkUrl: current.http.url,
        directory: projectDir(),
      })
      if (!source) return
      return (cover.media.kind === "video" ? queueStudioVideoThumbnail : queueStudioImageThumbnail)({
        sdkUrl: current.http.url,
        username: current.http.username,
        password: current.http.password,
        directory: projectDir(),
        generationID: cover.generationID,
        mediaIndex: cover.mediaIndex,
        source,
      })
    },
  })

  const ensuredThumbnailSessions = new Set<string>()
  createEffect(() => {
    const sessionID = params.id
    const current = server.current
    const directory = projectDir()
    if (!sessionID || !current || !directory || ensuredThumbnailSessions.has(sessionID)) return
    const headers: Record<string, string> = {
      accept: "application/json",
      ...directoryHeader(directory),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const ensure = () => {
      if (controller.signal.aborted || ensuredThumbnailSessions.has(sessionID)) return
      void fetch(new URL(`/studio/sessions/${encodeURIComponent(sessionID)}/thumbnails/ensure`, current.http.url), {
        method: "POST",
        headers,
        signal: controller.signal,
      }).then((response) => {
        if (response.ok) {
          ensuredThumbnailSessions.add(sessionID)
          return
        }
        throw new Error(`Studio thumbnail ensure failed with status ${response.status}.`)
      }).catch(() => {
        if (controller.signal.aborted) return
        attempts += 1
        retryTimer = setTimeout(ensure, Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5)))
      })
    }
    ensure()
    onCleanup(() => {
      controller.abort()
      if (retryTimer) clearTimeout(retryTimer)
    })
  })

  // Reactive effect: auto-update thumbnail whenever pendingResult transitions to succeeded.
  createEffect(() => {
    const result = pendingResult()
    if (!result || result.status !== "succeeded") return
    const sid = result.sessionID ?? params.id
    if (!sid || !hasStudioGenerationOutput(result)) return
    setResultSessionThumbnail(sid, result, result.inputImages?.[0]?.url)
  })
  // Global listener: update thumbnails when any session's generation completes,
  // regardless of which session is active. This covers the case where the user
  // switches sessions while a generation is in progress.
  const thumbnailUnsub = globalSDK.event.listen((event) => {
    const payload = event.details
    if (payload.type !== "message.part.updated") return
    const part = payload.properties.part as Part & { sessionID?: string }
    if (part.type !== "tool") return
    if (part.state.status !== "completed") return
    const state = part.state
    const sessionID = part.sessionID
    if (!sessionID) return
    if (boardSessionIDs.has(sessionID) || studioThumbnails.isBoardSession(sessionID)) {
      void studioThumbnails.refreshBoardThumbnail(sessionID)
      return
    }
    const generationAt = state.time.start
    const layerSeparationOriginal = extractToolLayerSeparationOriginal(part)
    if (layerSeparationOriginal) {
      studioThumbnails.setThumbnail(sessionID, layerSeparationOriginal, "image", generationAt)
      return
    }
    const media = parseToolMedia(state.output)
    if (media.length > 0) {
      setSessionThumbnail(sessionID, media, generationAt)
      return
    }
    const legacy = extractStudioThumbnailMedia(part)
    if (!legacy) return
    studioThumbnails.setThumbnail(sessionID, legacy.url, legacy.kind, generationAt)
  })
  onCleanup(thumbnailUnsub)

  let fileInputRef!: HTMLInputElement
  let videoFrameInputRef!: HTMLInputElement
  let pendingVideoFrameSlot: StudioVideoFrameSlot = "first"
  let conversationScrollRef!: HTMLDivElement
  const [conversationContentEl, setConversationContentEl] = createSignal<HTMLElement | null>(null)
  let scrollFrame = 0
  let nextPendingScrollRequest = 0
  const [pendingScrollRequest, setPendingScrollRequest] = createSignal<PendingScrollRequest>()
  const [conversationViewportVersion, setConversationViewportVersion] = createSignal(0)
  // 用户是否贴近底部：贴近时新内容自动跟随滚动，向上查看历史时不再强制回到底部
  const [stickToBottom, setStickToBottom] = createSignal(true)
  const [conversationNavigation, setConversationNavigation] = createStore({ browsing: false, navigating: false })
  createEffect(on(() => params.id, () => setConversationNavigation({ browsing: false, navigating: false })))
  const resumeConversationScroll = () => setConversationNavigation("navigating", false)
  const handleConversationWheel = (event: WheelEvent) => {
    resumeConversationScroll()
    if (event.deltaY >= 0 || event.ctrlKey) return
    if (!conversationScrollRef || conversationScrollRef.scrollHeight <= conversationScrollRef.clientHeight) return
    const target = event.target instanceof Element ? event.target : undefined
    if (target?.closest("[data-scrollable], textarea")) return
    cancelAnimationFrame(scrollFrame)
    setPendingScrollRequest(undefined)
    setConversationNavigation("browsing", true)
    setStickToBottom(false)
  }
  const STUDIO_SCROLL_BOTTOM_THRESHOLD = 200
  const handleConversationScroll = () => {
    const el = conversationScrollRef
    if (!el || conversationNavigation.navigating) return
    // 手动浏览后必须回到实际底部才恢复跟随，不能被贴底阈值重新拉回。
    const threshold = conversationNavigation.browsing ? 2 : STUDIO_SCROLL_BOTTOM_THRESHOLD
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - threshold
    setStickToBottom(atBottom)
    if (atBottom) setConversationNavigation("browsing", false)
  }
  // 内容尺寸变化（新消息渲染、输入图解码完成等）时贴近底部则跟随置底。
  // 弥补单次 rAF 无法覆盖异步内容增高（displayTurnStore 延迟同步、图片布局延迟）的时序缺口。
  // 用 signal + createEffect 以响应 studio-center 在 hasStudioConversation 切换后才挂载的场景。
  createEffect(() => {
    const el = conversationContentEl()
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (!conversationScrollRef || !stickToBottom()) return
      cancelAnimationFrame(scrollFrame)
      scrollFrame = requestAnimationFrame(() => {
        if (!stickToBottom() || conversationNavigation.browsing) return
        conversationScrollRef.scrollTo({ top: conversationScrollRef.scrollHeight })
      })
    })
    ro.observe(el)
    onCleanup(() => ro.disconnect())
  })
  const [downloadNotice, setDownloadNotice] = createSignal<string | null>(null)
  let downloadNoticeTimer: number | undefined
  onCleanup(() => { if (downloadNoticeTimer !== undefined) window.clearTimeout(downloadNoticeTimer) })
  function showDownloadNotice(message: string) {
    setDownloadNotice(message)
    if (downloadNoticeTimer !== undefined) window.clearTimeout(downloadNoticeTimer)
    downloadNoticeTimer = window.setTimeout(() => setDownloadNotice(null), 3000)
  }
  let pendingEditorSessionID: string | undefined
  let pendingGenerationSessionID: string | undefined
  let pendingGenerationCapability: StudioCapability | undefined
  let pendingVideoFirstFrame: StudioAsset | undefined
  const blobUrlCache = new Map<string, string>()

  function replaceVideoFrames(frames: { first?: StudioAsset; last?: StudioAsset }) {
    setVideoFrames(reconcile(frames))
  }

  function clearVideoFrames() {
    replaceVideoFrames({})
  }

  function displayUrl(url: string) {
    if (!url.startsWith("data:image/") && !url.startsWith("data:video/")) return url
    const cached = blobUrlCache.get(url)
    if (cached) return cached
    const next = createBlobUrlFromDataUrl(url)
    blobUrlCache.set(url, next)
    return next
  }

  /** Show the original image until a generated thumbnail is ready to replace it. */
  function pickThumbnailMedia(images: StudioImage[]) {
    const ready = images.filter((image) => image.thumbnailStatus === "ready" && image.thumbnailUrl)
    return ready.find((image) => !isVideoMedia(image)) ?? ready[0] ?? images.find((image) => !isVideoMedia(image)) ?? images[0]
  }

  function setSessionThumbnail(sessionID: string, images: StudioImage[], generationAt?: number) {
    const media = pickThumbnailMedia(images)
    if (!media) return
    const value = media.thumbnailStatus === "ready" && media.thumbnailUrl
      ? media.thumbnailUrl
      : originalMediaSrc(media)
    studioThumbnails.setThumbnail(sessionID, value, isVideoMedia(media) ? "video" : "image", generationAt)
  }

  // 图层分离会话的缩略图使用上传的原图（与「我的资产」口径一致），没有原图时回退到结果图片。
  function setResultSessionThumbnail(
    sessionID: string,
    result: Pick<StudioGenerationResult, "capability" | "request" | "images" | "createdAt" | "referenceImageUrls">,
    fallbackOriginal?: string,
  ) {
    if (result.capability === "image.layer-separation") {
      const reference = result.referenceImageUrls?.[0]
      const candidates = [
        layerSeparationOriginalImage(recordValue(result.request, "input")),
        reference && !/^(data|blob):/i.test(reference.trim()) ? reference : undefined,
        fallbackOriginal && !/^(data|blob):/i.test(fallbackOriginal.trim()) ? fallbackOriginal : undefined,
      ]
      const original = candidates.find((item): item is string => Boolean(item))
      if (original) {
        studioThumbnails.setThumbnail(sessionID, original, "image", result.createdAt)
        return
      }
    }
    setSessionThumbnail(sessionID, result.images, result.createdAt)
  }

  // 只有当前 pending 与返回的 generation 是同一任务时，才用它提交时的内存输入图兜底，
  // 避免刷新/轮询到另一条记录时把旧任务的输入图当成缩略图。
  function pendingInputOriginal(result: Pick<StudioGenerationResult, "id">) {
    const pending = pendingResult()
    if (pending?.id !== result.id) return undefined
    return pending.inputImages?.[0]?.url
  }

  function normalizeImage(image: StudioImage): StudioImage {
    const resolved = resolveStudioMedia({ image, sdkUrl: globalSDK.url, directory: projectDir() })
    const thumbnailUrl = resolved.thumbnailStatus === "ready" && isStudioThumbnailUrl(resolved.thumbnailUrl)
      ? resolved.thumbnailUrl
      : undefined
    return {
      ...resolved,
      kind: image.kind ?? (isVideoMedia(image) ? "video" : "image"),
      url: displayUrl(resolved.url),
      thumbnailUrl: thumbnailUrl ? displayUrl(thumbnailUrl) : undefined,
    }
  }

  function readWorkspaceImage(file: File) {
    return new Promise<StudioImage>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = (event) => {
        const dataUrl = event.target?.result
        if (typeof dataUrl !== "string") {
          reject(new Error("Unable to read image file."))
          return
        }
        const image = new Image()
        image.onload = () => resolve({
          id: crypto.randomUUID(),
          url: displayUrl(dataUrl),
          thumbnailUrl: displayUrl(dataUrl),
          thumbnailStatus: "ready",
          remoteUrl: dataUrl,
          width: image.naturalWidth,
          height: image.naturalHeight,
        })
        image.onerror = () => resolve({
          id: crypto.randomUUID(),
          url: displayUrl(dataUrl),
          thumbnailUrl: displayUrl(dataUrl),
          thumbnailStatus: "ready",
          remoteUrl: dataUrl,
        })
        image.src = dataUrl
      }
      reader.onerror = () => reject(reader.error ?? new Error("Unable to read image file."))
      reader.readAsDataURL(file)
    })
  }

  function normalizeResultValue(value?: StudioGenerationResult): StudioGenerationResult | undefined {
    if (!value) return
    return {
      ...value,
      images: value.images.map(normalizeImage),
    }
  }

  createEffect(() => {
    const active = new Set<string>()
    const addActive = (url?: string) => {
      if (url?.startsWith("data:image/") || url?.startsWith("data:video/")) active.add(url)
    }
    for (const turn of turns()) {
      for (const image of turn.result?.images ?? []) {
        addActive(image.url)
        addActive(image.thumbnailUrl)
        addActive(image.remoteUrl)
      }
      for (const layer of turn.result?.layers ?? []) addActive(layer.image)
    }
    for (const image of pendingResult()?.images ?? []) {
      addActive(image.url)
      addActive(image.thumbnailUrl)
      addActive(image.remoteUrl)
    }
    for (const layer of pendingResult()?.layers ?? []) addActive(layer.image)
    const uploaded = workspaceImage()
    addActive(uploaded?.url)
    addActive(uploaded?.thumbnailUrl)
    addActive(uploaded?.remoteUrl)
    addActive(videoFrames.first?.dataUrl)
    addActive(videoFrames.last?.dataUrl)
    for (const [source, objectUrl] of blobUrlCache) {
      if (active.has(source)) continue
      URL.revokeObjectURL(objectUrl)
      blobUrlCache.delete(source)
    }
  })

  onCleanup(() => {
    cancelAnimationFrame(scrollFrame)
    for (const objectUrl of blobUrlCache.values()) {
      URL.revokeObjectURL(objectUrl)
    }
    blobUrlCache.clear()
  })

  const [resizingLeft, setResizingLeft] = createSignal(false)
  const [resizingCenter, setResizingCenter] = createSignal(false)
  const [resizeState, setResizeState] = createStore({ startX: 0, startWidth: 0 })

  // 持久化宽度异步水合后回填到 live signal(桌面端 store 水合晚于 createSignal 初始化)
  createEffect(on(() => studioLeftStore.width, (width) => {
    if (!resizingLeft()) setStudioLeftWidth(width)
  }))
  createEffect(on(() => studioCenterStore.width, (width) => {
    if (!resizingCenter()) setStudioCenterWidth(width)
  }))

  function onPagePointerMove(e: PointerEvent) {
    if (resizingLeft()) {
      const delta = e.clientX - resizeState.startX
      setStudioLeftWidth(Math.max(200, Math.min(360, resizeState.startWidth + delta)))
    }
    if (resizingCenter()) {
      const delta = e.clientX - resizeState.startX
      const pageWidth = studioPageRef?.clientWidth ?? window.innerWidth
      const leftW = studioLeftCollapsed() ? 68 : studioLeftWidth()
      const minCanvas = 800
      // 左增右剪，左减右增：center 最大 = min(700, 页面宽度 - 左侧面板 - canvas 最小宽度)
      const maxCenter = Math.min(700, pageWidth - leftW - minCanvas)
      setStudioCenterWidth(Math.min(maxCenter, Math.max(360, resizeState.startWidth + delta)))
    }
  }

  function onPagePointerUp() {
    if (resizingLeft()) {
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      setResizingLeft(false)
      setStudioLeftStore("width", studioLeftWidth())
    }
    if (resizingCenter()) {
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      setResizingCenter(false)
      setStudioCenterStore("width", studioCenterWidth())
    }
  }

  function handleStudioLeftResize(event: PointerEvent) {
    event.preventDefault()
    setResizeState({ startX: event.clientX, startWidth: studioLeftWidth() })
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    setResizingLeft(true)
  }

  // 窗口宽度（响应式追踪）
  const [windowWidth, setWindowWidth] = createSignal(window.innerWidth)

  // 折叠图标：窗口 ≥1456px 且 <1920px 时显示
  const [showToggleDrawer, setShowToggleDrawer] = createSignal(false)

  // 窗口 <1228px 时隐藏 studio-workspace，studio-center 始终可见
  const [showStudioWorkspace, setShowStudioWorkspace] = createSignal(true)
  createEffect(() => {
    const mql = window.matchMedia("(min-width: 1228px)")
    const update = () => setShowStudioWorkspace(mql.matches)
    update()
    mql.addEventListener("change", update)
    onCleanup(() => mql.removeEventListener("change", update))
  })

  // 窗口 <1228px 时 workspace 以抽屉形式悬浮
  const [studioWorkspaceOverlayOpen, setStudioWorkspaceOverlayOpen] = createSignal(false)

  // studio-center 样式：<1228px 铺满右侧，>=1228px 保持固定宽度
  const studioCenterStyle = createMemo(() => {
    if (!showStudioWorkspace()) {
      const leftW = studioLeftCollapsed() ? 68 : studioLeftWidth()
      const width = windowWidth() - leftW
      return { width: `${width}px`, flex: `0 0 ${width}px` }
    }
    return { width: `${studioCenterWidth()}px`, flex: `0 0 ${studioCenterWidth()}px` }
  })

  // studio-canvas 实际宽度（studio-center 始终可见）
  const canvasWidth = createMemo(() => {
    const leftW = studioLeftCollapsed() ? 68 : studioLeftWidth()
    const centerW = studioCenterWidth()
    return windowWidth() - leftW - centerW
  })

  // studio-canvas 实测宽度（ResizeObserver）：用于按宽度自动展开/收起详情面板
  const [studioCanvasEl, setStudioCanvasEl] = createSignal<HTMLElement | null>(null)
  const [studioCanvasWidth, setStudioCanvasWidth] = createSignal(0)
  createEffect(() => {
    const el = studioCanvasEl()
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      setStudioCanvasWidth(entries[0]?.contentRect.width ?? 0)
    })
    ro.observe(el)
    onCleanup(() => ro.disconnect())
  })
  // studio-details 默认隐藏，仅由用户手动 toggle 展开/收起

  // 窗口 <1456px 时左侧栏以遮罩层形式展示
  const [studioLeftOverlayOpen, setStudioLeftOverlayOpen] = createSignal(false)
  const [isOverlayMode, setIsOverlayMode] = createSignal(false)
  createEffect(() => {
    const mql = window.matchMedia("(max-width: 1455px)")
    const update = () => {
      setIsOverlayMode(mql.matches)
      if (!mql.matches) setStudioLeftOverlayOpen(false)
    }
    update()
    mql.addEventListener("change", update)
    onCleanup(() => mql.removeEventListener("change", update))
  })

  // 窗口 <1456px 时左侧栏强制收缩；≥1456px 时跟随用户持久化的折叠偏好(响应式,支持异步水合)
  createEffect(() => {
    const mql = window.matchMedia("(max-width: 1455px)")
    const update = () => {
      if (mql.matches) setStudioLeftCollapsed(true)
      else setStudioLeftCollapsed(studioLeftCollapsedStore.collapsed)
    }
    update()
    mql.addEventListener("change", update)
    onCleanup(() => mql.removeEventListener("change", update))
  })

  // 自适应布局：
  //   ≥1920px:         left=296, center=(w-296)*29%, 限幅[360,700]
  //   1228px-1919px:   left=296, center=(w-296)*31%, 限幅[360,700]
  createEffect(() => {
    const mqlWide = window.matchMedia("(min-width: 1920px)")
    const mqlMedium = window.matchMedia("(min-width: 1456px) and (max-width: 1919px)")
    const mqlCenter31 = window.matchMedia("(min-width: 1228px) and (max-width: 1919px)")

    const calcCenterWidth = () => {
      setWindowWidth(window.innerWidth)
      if (mqlWide.matches) {
        const target = Math.round((window.innerWidth - 296) * 0.29)
        setStudioCenterWidth(Math.min(700, Math.max(360, target)))
      } else if (mqlCenter31.matches) {
        const target = Math.round((window.innerWidth - 296) * 0.31)
        setStudioCenterWidth(Math.min(700, Math.max(360, target)))
      }
    }

    const onMediaChange = () => {
      setShowToggleDrawer(mqlMedium.matches)
      if (mqlWide.matches || mqlMedium.matches) {
        if (!studioLeftCollapsed()) setStudioLeftWidth(296)
      }
      setWindowWidth(window.innerWidth)
      calcCenterWidth()
    }

    setShowToggleDrawer(mqlMedium.matches)
    setWindowWidth(window.innerWidth)
    mqlWide.addEventListener("change", onMediaChange)
    mqlMedium.addEventListener("change", onMediaChange)
    mqlCenter31.addEventListener("change", onMediaChange)
    window.addEventListener("resize", calcCenterWidth)
    onCleanup(() => {
      mqlWide.removeEventListener("change", onMediaChange)
      mqlMedium.removeEventListener("change", onMediaChange)
      mqlCenter31.removeEventListener("change", onMediaChange)
      window.removeEventListener("resize", calcCenterWidth)
    })
  })

  const centerResizeLeft = createMemo(() => {
    if (studioLeftCollapsed()) return 68
    return studioLeftWidth()
  })

  function handleStudioCenterResize(event: PointerEvent) {
    event.preventDefault()
    setResizeState({ startX: event.clientX, startWidth: studioCenterWidth() })
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    setResizingCenter(true)
  }

  const isBusy = createMemo(() =>
    sending() ||
    sessionStatus().type === "busy" ||
    pendingResult()?.status === "creating" ||
    pendingResult()?.status === "queued" ||
    pendingResult()?.status === "running"
  )
  let sharedBusySessionID: string | undefined
  createEffect(() => {
    const sessionID = pendingResult()?.sessionID ?? params.id
    const busy = isBusy()
    if (sharedBusySessionID && (!busy || sharedBusySessionID !== sessionID)) {
      setStudioSessionGenerating(sharedBusySessionID, false)
    }
    if (sessionID && busy) setStudioSessionGenerating(sessionID, true)
    sharedBusySessionID = busy ? sessionID : undefined
  })
  onCleanup(() => {
    if (sharedBusySessionID) setStudioSessionGenerating(sharedBusySessionID, false)
  })
  const isActionBusy = createMemo(() =>
    recommendation.busy() || isBusy() || rebootingGenerationIDs().size > 0 || refreshingGenerationIDs().size > 0
  )
  const turns = createMemo(() =>
    buildStudioTurns({
      messages: params.id ? dataStore.message[params.id] ?? [] : [],
      parts: dataStore.part,
      fallback: pendingResult(),
      currentSessionID: params.id,
    }),
  )
  const displayTurns = createMemo(() =>
    (() => {
      const pending = pendingResult()
      const pendingTurnID = pending ? `studio_${pending.id}` : undefined
      const next = turns().map((turn) => {
        const normalized = turn.result ? { ...turn, result: normalizeResultValue(turn.result) } : turn
        if (!pending || normalized.id !== pendingTurnID && normalized.result?.id !== pending.id) return normalized
        const assistantText = pending.displayPrompt === STUDIO_REGENERATE_DISPLAY_PROMPT
          ? STUDIO_REGENERATE_ASSISTANT_TEXT
          : buildStudioThinkingText({
              capability: pending.capability,
              sourceImage: pending.sourceImage,
            })
        return {
          ...normalized,
          userText: pending.displayPrompt || normalized.userText,
          hideUserBubble: pending.hideUserBubble ?? normalized.hideUserBubble,
          assistantText: pending.displayPrompt ? assistantText : normalized.assistantText || assistantText,
          toolError: undefined,
          toolTitle: studioGenerationTitle(pending.capability, isStudioGenerationFailure(pending.status) || pending.status === "abnormal" ? pending.status : pending.status === "succeeded" ? "succeeded" : "running"),
          toolName: `内部 · ${pending.status === "create_failed" ? "创建失败" : pending.status === "failed" ? "失败" : pending.status === "abnormal" ? "状态异常" : pending.status === "succeeded" ? "完成" : "生成中"}`,
          toolRunning: pending.status === "creating" || pending.status === "queued" || pending.status === "running",
          inputImages: pending.inputImages ?? normalized.inputImages,
          mentionImages: pending.mentionImages ?? normalized.mentionImages,
          result: normalizeResultValue(pending),
        }
      })
      const mergeEditorEntries = (items: StudioTurnData[]) => {
        const persisted = new Set(items.map((turn) => turn.editorEntryID).filter((id): id is string => Boolean(id)))
        return [
          ...items,
          ...pendingEditorEntries().filter((turn) => !persisted.has(turn.editorEntryID!)),
        ]
          .sort((left, right) => left.createdAt - right.createdAt)
          .map((turn, index, all) => {
            const next = { ...turn, isLatest: index === all.length - 1 }
            if (!pending) return next
            const id = studioPendingTurnDisplayID(next, pending)
            return id === next.id ? next : { ...next, id }
          })
      }
      if (!pending) return mergeEditorEntries(next)
      const pendingUserText = pending.displayPrompt || pending.prompt
      const pendingAssistantText = pending.displayPrompt === STUDIO_REGENERATE_DISPLAY_PROMPT
        ? STUDIO_REGENERATE_ASSISTANT_TEXT
        : buildStudioThinkingText({
            capability: pending.capability,
            sourceImage: pending.sourceImage,
          })
      const latest = next.at(-1)
      const pendingVisible = next.some((turn) => matchesPendingTurn(turn, pending))
      if (latest?.userText === pendingUserText && !latest.result?.images.length && latest.toolRunning) {
        if (isStudioGenerationFailure(pending.status) || pending.status === "abnormal") {
          return mergeEditorEntries([
            ...next.slice(0, -1),
            {
              ...latest,
              userText: pendingUserText,
              hideUserBubble: pending.hideUserBubble ?? latest.hideUserBubble,
              assistantText: pendingAssistantText,
              toolError: undefined,
              toolTitle: studioGenerationTitle(pending.capability, pending.status),
              toolName: pending.status === "create_failed" ? "内部 · 创建失败" : pending.status === "abnormal" ? "内部 · 状态异常" : "内部 · 失败",
              toolRunning: false,
              inputImages: pending.inputImages ?? latest.inputImages,
              mentionImages: pending.mentionImages ?? latest.mentionImages,
              result: normalizeResultValue(pending),
            },
          ])
        }
        if (pending.status !== "succeeded" || pending.images.length === 0) return mergeEditorEntries(next)
        return mergeEditorEntries([
          ...next.slice(0, -1),
          {
            ...latest,
            userText: pendingUserText,
            hideUserBubble: pending.hideUserBubble ?? latest.hideUserBubble,
            assistantText: pending.displayPrompt ? pendingAssistantText : latest.assistantText || pendingAssistantText,
            toolError: undefined,
            toolTitle: studioGenerationTitle(pending.capability, "succeeded"),
            toolName: "内部 · 完成",
            toolRunning: false,
            inputImages: pending.inputImages ?? latest.inputImages,
            mentionImages: pending.mentionImages ?? latest.mentionImages,
            result: normalizeResultValue(pending),
          },
        ])
      }
      if (pendingVisible) return mergeEditorEntries(next)
      if (!sending() && !isStudioGenerationFailure(pending.status) && pending.status !== "abnormal" && next.length > 0 && !pending.displayPrompt) return mergeEditorEntries(next)
      return mergeEditorEntries([
        ...next,
        {
          id: pending.id,
          userText: pendingUserText,
          hideUserBubble: pending.hideUserBubble,
          assistantText: pendingAssistantText,
          toolError: undefined,
          toolTitle: studioGenerationTitle(pending.capability, isStudioGenerationFailure(pending.status) || pending.status === "abnormal" ? pending.status : "running"),
          toolName: `内部 · ${pending.status === "create_failed" ? "创建失败" : pending.status === "failed" ? "失败" : pending.status === "abnormal" ? "状态异常" : "生成中"}`,
          toolRunning: pending.status === "creating" || pending.status === "queued" || pending.status === "running",
          inputImages: pending.inputImages,
          mentionImages: pending.mentionImages,
          result: normalizeResultValue(pending),
          createdAt: pending.createdAt,
          isLatest: true,
        } satisfies StudioTurnData,
      ])
    })(),
  )
  const [displayTurnStore, setDisplayTurnStore] = createStore<Record<string, StudioTurnData>>({})
  createEffect(on(displayTurns, (next) => {
    const ids = new Set(next.map((turn) => turn.id))
    batch(() => {
      next.forEach((turn) => {
        const previous = displayTurnStore[turn.id]
        setDisplayTurnStore(turn.id, reconcile(previous && sameStudioInputImages(previous.inputImages, turn.inputImages) ? { ...turn, inputImages: previous.inputImages } : turn))
      })
      setDisplayTurnStore(produce((turns) => {
        Object.keys(turns)
          .filter((id) => !ids.has(id))
          .forEach((id) => delete turns[id])
      }))
    })
  }))
  const stableDisplayTurns = createMemo(() =>
    displayTurns()
      .map((turn) => displayTurnStore[turn.id])
      .filter((turn): turn is StudioTurnData => Boolean(turn)),
  )
  createEffect(() => {
    const persisted = new Set(turns().map((turn) => turn.editorEntryID).filter((id): id is string => Boolean(id)))
    if (persisted.size === 0) return
    setPendingEditorEntries((entries) => entries.filter((entry) => !persisted.has(entry.editorEntryID!)))
  })
  const studioTurn = createMemo(() => turns().at(-1))
  const latestCompletedTurn = createMemo(() => [...turns()].reverse().find((turn) => hasStudioGenerationOutput(turn.result)))
  const defaultResult = createMemo(() => {
    const pending = pendingResult()
    if (
      pending &&
      !selectedResultId() &&
      (sending() || pending.status === "creating" || pending.status === "queued" || pending.status === "running")
    ) return pending

    const turn = studioTurn()
    // 跳过无产物的失败结果（包括用户取消生成），canvas 不应显示红色报错
    if (turn?.result && !hasStudioGenerationOutput(turn.result) &&
        (turn.result.status === "failed" || turn.result.status === "create_failed" || turn.result.status === "abnormal")) {
      return latestCompletedTurn()?.result ?? pending
    }
    return turn?.result ?? latestCompletedTurn()?.result ?? pending
  })
  function isSamePendingTurn(turn: StudioTurnData | undefined, pending: StudioPendingResult) {
    return Boolean(turn && (turn.id === pending.id || turn.id === `studio_${pending.id}` || turn.result?.id === pending.id))
  }
  function matchesPendingTurn(turn: StudioTurnData | undefined, pending: StudioPendingResult) {
    if (isSamePendingTurn(turn, pending)) return true
    // 服务端 turn 尚未带回本次 generation ID 时才按内容兜底；历史中相同 prompt 的任务不能被误认作当前任务。
    if (!turn || turn.createdAt < pending.createdAt) return false
    if (!pending.displayPrompt) return turn?.result?.prompt === pending.prompt
    if (pending.displayPrompt !== STUDIO_REGENERATE_DISPLAY_PROMPT) {
      return Boolean(
        turn?.result &&
          (turn.userText === pending.displayPrompt || turn.result.displayPrompt === pending.displayPrompt) &&
          turn.result.prompt === pending.prompt &&
          turn.result.capability === pending.capability,
      )
    }
    return Boolean(
      turn?.result &&
        (turn.userText === STUDIO_REGENERATE_DISPLAY_PROMPT || turn.result.displayPrompt === STUDIO_REGENERATE_DISPLAY_PROMPT) &&
        turn.result.prompt === pending.prompt &&
        turn.result.capability === pending.capability,
    )
  }
  createEffect(() => {
    const request = pendingScrollRequest()
    const pending = pendingResult()
    conversationViewportVersion()

    if (!request || !pending || !conversationScrollRef) return
    if (request.sessionID && request.sessionID !== params.id) return
    if (!stableDisplayTurns().some((turn) => isSamePendingTurn(turn, pending))) return

    const frame = requestAnimationFrame(() => {
      if (pendingScrollRequest()?.id !== request.id) return
      conversationScrollRef.scrollTo({ top: conversationScrollRef.scrollHeight })
      setStickToBottom(true)
      setPendingScrollRequest(undefined)
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })
  const selectedResult = createMemo(() => {
    const id = selectedResultId()
    if (!id) return
    return displayTurns()
      .map((turn) => turn.result)
      .find((item): item is StudioGenerationResult => item?.id === id)
  })
  const result = createMemo(() => normalizeResultValue(selectedResult() ?? defaultResult()))
  const canvasResult = createMemo((): StudioGenerationResult | undefined => {
    const r = result()
    const deleted = deletedImageIds()
    if (!r || deleted.size === 0) return r
    const filtered = r.images.filter((img) => !deleted.has(img.id))
    const r2 = filtered.length === r.images.length ? r : { ...r, images: filtered }
    return hasStudioGenerationOutput(r2) ? r2 : undefined
  })
  // Keep showFileManager in sync with the persisted preference.
  // When the current session has no data, hide canvas/file-manager and show StudioIntro.
  // When switching sessions, default to the latest image tab (canvas).
  createEffect(() => {
    if (templateCreatorTabOpen()) {
      setShowStudioCanvas(true)
      return
    }
    // 生成中时保持不变，避免文件管理覆盖 canvas 的 loading 状态
    if (isBusy()) return
    // 切换 session 时重置为默认显示图片/视频 tab
    if (params.id !== lastStudioSessionId) {
      lastStudioSessionId = params.id
      setStudioViewPref("mode", "canvas")
    }
    const hasImages = displayTurns().some((t) => hasStudioGenerationOutput(t.result))
    const hasData = displayTurns().length > 0 || pendingResult() || sending()
    if (!hasData || !hasImages) {
      // 无数据或无图片 → 显示 StudioIntro，隐藏 canvas 和文件管理
      setShowStudioCanvas(false)
      setShowFileManager(false)
      return
    }
    // 有数据且有图片 → 显示 canvas 区域，默认图片 tab
    setShowStudioCanvas(true)
    setShowFileManager(studioViewPref.mode === "file-manager")
  })

  const effectiveStatus = createMemo<StudioGenerationStatus>(() => {
    // isBusy 最优先，确保正在生成时显示 loading，而非被旧 result 的缓存图片掩盖
    // 但用户手动点击缩略图打开 canvas 时，显示已选图片而非 loading
    if (isBusy() && !(showStudioCanvas() && hasStudioGenerationOutput(canvasResult()))) return "running"
    if (hasStudioGenerationOutput(canvasResult())) return "succeeded"
    if (status() === "create_failed" || result()?.status === "create_failed") return "create_failed"
    if (status() === "failed" || result()?.status === "failed") return "failed"
    if (status() === "abnormal" || result()?.status === "abnormal") return "abnormal"
    if (result()?.status === "creating") return "creating"
    if (result()?.status === "queued") return "queued"
    if (result()?.status === "running") return "running"
    if (studioTurn()?.toolError) return "failed"
    if (studioTurn()?.assistantText && params.id) return "failed"
    if (status() === "succeeded") return "succeeded"
    return status()
  })

  const selectedImage = createMemo(() => {
    const images = canvasResult()?.images ?? []
    return images.find((item) => item.id === selectedImageId()) ?? images[0]
  })
  const workspaceEditImage = createMemo(() => workspaceImage() ?? (workspaceUploadRequested() ? undefined : selectedImage()))

  createEffect(() => {
    const r = canvasResult()
    if (!r) return
    if (canvasTabTitle(r)) {
      const selected = r.images.findIndex((image) => image.id === selectedImageId())
      const labelIndex = selected !== -1 ? selected : 0
      setCanvasTabLabels((prev) => Object.fromEntries(
        Object.entries(prev).map(([id, label]) => {
          const index = r.images.findIndex((image) => image.id === id)
          return index === -1 ? [id, label] : [id, canvasTabLabel(r, labelIndex)]
        }),
      ))
    }
    const first = r.images[0]?.id
    if (!first || r.images.some((image) => image.id === selectedImageId())) return
    setSelectedImageId(first)
    // Session 切换或首次加载时自动显示 canvas，同时将首图加入真实 tab
    if (selectedResultId() === undefined) {
      // 同一结果只自动添加一次，避免用户关闭 tab 后被重新添加
      if (processedAutoAddResults.has(r.id)) return
      processedAutoAddResults.add(r.id)
      setShowStudioCanvas(true)
      if (canvasTabImages().length === 0) {
        // 无 tabs：创建第一个 tab
        setCanvasTabImages([r.images[0]])
        setCanvasTabLabels({ [r.images[0].id]: canvasTabLabel(r) })
      } else {
        // 已有 tabs：追加，与 selectStudioImage 逻辑一致
        setCanvasTabImages((prev) => {
          if (prev.some((i) => i.id === r.images[0].id)) return prev
          return [...prev, r.images[0]]
        })
        setCanvasTabLabels((prev) => {
          if (prev[r.images[0].id]) return prev
          return { ...prev, [r.images[0].id]: canvasTabLabel(r) }
        })
      }
    }
  })

  function extractKeywords(text: string, maxLen: number = 20): string {
    if (!text) return "image"
    const firstLine = text.split("\n")[0].trim()
    const cleaned = firstLine
      .replace(/[\\/:*?\"<>|，。！？、；：""''（）【】《》!?;:()\[\]{}@#$%^&+=~`]/g, " ")
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "")
    const prefix = cleaned.length > maxLen ? cleaned.slice(0, maxLen).replace(/-+$/, "") : (cleaned || "image")
    return prefix
  }

  function canvasTabLabel(result: StudioGenerationResult, imageIndex = 0) {
    const title = canvasTabTitle(result)
    return result.images.length > 1 ? `${title}-${imageIndex + 1}` : title
  }

  function canvasTabTitle(result: StudioGenerationResult) {
    if (result.capability === "image.upscale" || result.capability === "image.cutout") return capabilityLabel(result.capability)
    if (result.capability === "image.inpaint" || result.toolAction === "inpainting") return "智能重绘"
    if (result.capability === "image.outpaint" || result.toolAction === "outpainting") return "扩图"
    if (result.toolAction === "super_resolution") return "变清晰"
    if (result.toolAction === "cutout") return "抠图"
    return result.detailTitle ?? extractKeywords(result.prompt)
  }

  const templateCreateWorkspaceKey = "template:create"
  const templateEditWorkspaceKey = (templateID: number) => `template:edit:${templateID}`

  function activateTemplateWorkspace(key: string) {
    if (!templateWorkspaces().some((workspace) => workspace.key === key)) return
    batch(() => {
      setOpenMenu(null)
      setActiveTemplateWorkspaceKey(key)
      setCanvasView("template-creator")
      setShowStudioCanvas(true)
      setMode("preview")
      if (!showStudioWorkspace()) setStudioWorkspaceOverlayOpen(true)
    })
  }

  function openTemplateCreator() {
    if (!templateWorkspaces().some((workspace) => workspace.key === templateCreateWorkspaceKey)) {
      setTemplateWorkspaces((workspaces) => [...workspaces, { key: templateCreateWorkspaceKey, mode: "create" }])
    }
    activateTemplateWorkspace(templateCreateWorkspaceKey)
  }

  async function openTemplateEditor(item: StudioStyleTemplateListItem) {
    const key = templateEditWorkspaceKey(item.idx)
    if (templateWorkspaces().some((workspace) => workspace.key === key)) {
      activateTemplateWorkspace(key)
      return
    }
    const seq = (templateEditorRequestSeq.get(item.idx) ?? 0) + 1
    templateEditorRequestSeq.set(item.idx, seq)
    try {
      const template = await getStudioStyleTemplate(item.idx)
      if (seq !== templateEditorRequestSeq.get(item.idx)) return
      setTemplateWorkspaces((workspaces) => [...workspaces, {
        key,
        mode: "edit",
        templateID: item.idx,
        templateTitle: template.title || item.title,
        initialValue: template,
        loading: false,
      }])
      activateTemplateWorkspace(key)
    } catch (error) {
      if (seq !== templateEditorRequestSeq.get(item.idx)) return
      showFloatingNotice("error", error instanceof Error ? error.message : STUDIO_TEMPLATE_READ_ERROR)
    }
  }

  function closeTemplateCreator(key: string) {
    const workspaces = templateWorkspaces()
    const closingIndex = workspaces.findIndex((workspace) => workspace.key === key)
    if (closingIndex < 0) return
    const closingWorkspace = workspaces[closingIndex]
    if (closingWorkspace.mode === "edit") {
      templateEditorRequestSeq.set(closingWorkspace.templateID, (templateEditorRequestSeq.get(closingWorkspace.templateID) ?? 0) + 1)
    }
    const remaining = workspaces.filter((workspace) => workspace.key !== key)
    setTemplateWorkspaces(remaining)
    if (activeTemplateWorkspaceKey() !== key) return
    const nextWorkspace = remaining[Math.min(closingIndex, remaining.length - 1)]
    if (nextWorkspace) {
      setActiveTemplateWorkspaceKey(nextWorkspace.key)
      return
    }
    setActiveTemplateWorkspaceKey(undefined)
    if (canvasView() !== "template-creator") return
    batch(() => {
      if (canvasTabImages().length > 0) {
        setCanvasView("canvas")
        setShowStudioCanvas(true)
        setStudioViewPref("mode", "canvas")
        return
      }
      if (displayTurns().length > 0 || pendingResult() || sending() || isEditingWorkspaceMode()) {
        setCanvasView("file-manager")
        setShowStudioCanvas(true)
        setStudioViewPref("mode", "file-manager")
        return
      }
      setCanvasView("canvas")
      setShowStudioCanvas(false)
    })
  }

  function selectStudioImage(input: { resultID: string; imageID: string }) {
    batch(() => {
      setSelectedResultId(input.resultID)
      const r = displayTurns().map((t) => t.result).find((item) => item?.id === input.resultID)
      if (!r) return
      if (!showStudioWorkspace()) setStudioWorkspaceOverlayOpen(true)
      // 该 result 是否已有 tab
      const hasTab = canvasTabImages().some((tabImg) => r.images.some((img) => img.id === tabImg.id))
      if (hasTab) {
        // 已有 tab → 只切选中，不新增
        setSelectedImageId(input.imageID)
        setShowStudioCanvas(true)
        const imageIndex = r.images.findIndex((img) => img.id === input.imageID)
        const tabImg = canvasTabImages().find((tabImg) => r.images.some((img) => img.id === tabImg.id))
        if (tabImg && imageIndex !== -1) {
          setCanvasTabLabels((prev) => ({
            ...prev,
            [tabImg.id]: canvasTabLabel(r, imageIndex),
          }))
        }
        setDeletedImageIds(new Set<string>())
        setWorkspaceImage(undefined)
        setWorkspaceUploadRequested(false)
        setShowFileManager(false)
        setStudioViewPref("mode", "canvas")
        setMode("preview")
        return
      }
      // 还没有 tab → 用第一张图创建 1 个 tab，展示点击的图片
      const first = r.images[0]
      if (first) {
        const imageIndex = r.images.findIndex((img) => img.id === input.imageID)
        setSelectedImageId(input.imageID)
        setShowStudioCanvas(true)
        setCanvasTabImages((prev) => [...prev, first])
        setCanvasTabLabels((prev) => ({ ...prev, [first.id]: canvasTabLabel(r, imageIndex) }))
        setDeletedImageIds(new Set<string>())
        setWorkspaceImage(undefined)
        setWorkspaceUploadRequested(false)
        setShowFileManager(false)
        setStudioViewPref("mode", "canvas")
        setMode("preview")
      }
    })
  }

  function openLayerSeparationDetails(generation: StudioGenerationResult) {
    const firstImage = generation.images[0]
    batch(() => {
      if (!showStudioWorkspace()) setStudioWorkspaceOverlayOpen(true)
      if (firstImage) {
        selectStudioImage({ resultID: generation.id, imageID: firstImage.id })
      } else {
        setSelectedResultId(generation.id)
        setSelectedImageId(undefined)
        setShowStudioCanvas(true)
        setShowFileManager(false)
        setStudioViewPref("mode", "canvas")
        setMode("preview")
      }
      setShowStudioDetails(true)
    })
  }

  function canShowStudioDetails() {
    return hasStudioGenerationOutput(canvasResult())
  }

  function selectFileManagerMedia(input: { resultID: string; imageID: string }) {
    fileManagerDetailResultId = input.resultID
    fileManagerDetailImageId = input.imageID
    batch(() => {
      setShowStudioCanvas(true)
      setShowFileManager(true)
      setFileManagerDetailView(true)
      setSelectedResultId(input.resultID)
      setSelectedImageId(input.imageID)
      setDeletedImageIds(new Set<string>())
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(false)
      setMode("preview")
    })
  }

  function backFromFileManagerDetail() {
    setFileManagerGenPending(false)
    setFileManagerDetailView(false)
  }

  function selectCanvasTab(id: string) {
    const turn = displayTurns()
      .map((t) => t.result)
      .find((r) => r?.images.some((img) => img.id === id))
    batch(() => {
      if (turn) setSelectedResultId(turn.id)
      setSelectedImageId(id)
      setDeletedImageIds(new Set<string>())
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(false)
      setShowFileManager(false)
      setStudioViewPref("mode", "canvas")
      setMode("preview")
    })
  }

  function closeCanvasTab(id: string) {
    let nextId: string | undefined
    setCanvasTabImages((prev) => {
      const idx = prev.findIndex((img) => img.id === id)
      if (idx === -1) return prev
      const rest = prev.filter((img) => img.id !== id)
      nextId = rest[idx]?.id ?? rest[idx - 1]?.id
      return rest
    })
    setCanvasTabLabels((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    batch(() => {
      if (nextId !== undefined) {
        setSelectedImageId(nextId)
        const turn = displayTurns()
          .map((t) => t.result)
          .find((r) => r?.images.some((img) => img.id === nextId))
        if (turn) setSelectedResultId(turn.id)
      } else {
        // 最后一个 tab：切换到文件管理，清除选中避免 fallback 重新创建 tab
        setSelectedResultId(undefined)
        setSelectedImageId(undefined)
        setShowStudioCanvas(true)
        setShowFileManager(true)
        setFileManagerDetailView(false)
        setStudioViewPref("mode", "file-manager")
      }
    })
  }

  createEffect(() => {
    const pending = pendingResult()
    if (!pending) return
    const turn = studioTurn()
    if (!matchesPendingTurn(turn, pending)) return
    if (isStudioGenerationFailure(pending.status) && turn?.toolRunning) return
    if (pending.status === "succeeded" && hasStudioGenerationOutput(pending) && turn?.toolRunning) return
    if (turn?.result?.status === "creating" || turn?.result?.status === "queued" || turn?.result?.status === "running") {
      const next = turn.result
      if (isStudioGenerationStatusRegression(pending.status, next.status)) return
      setPendingResult((current) => {
        if (!current || current.status === next.status && current.progress === next.progress && current.order === next.order) return current
        return { ...current, ...next, displayPrompt: current.displayPrompt ?? next.displayPrompt, detailPrompt: current.detailPrompt ?? next.detailPrompt, sourceImage: current.sourceImage, inputImages: current.inputImages }
      })
      setStatus(next.status)
      return
    }
    if (!turn?.result && !turn?.toolError) return
    // Save thumbnail before clearing pendingResult — 图层分离使用上传原图，其余使用结果图片
    const source = hasStudioGenerationOutput(pending) ? pending : turn?.result ?? pending
    const sid = pending.sessionID ?? params.id
    if (sid && hasStudioGenerationOutput(source)) {
      octoLog("[Thumbnail] Sync-effect setThumbnail for session", sid)
      setResultSessionThumbnail(sid, source, pending.inputImages?.[0]?.url ?? turn?.inputImages?.[0]?.url)
    }
    setPendingResult(undefined)
    setStatus(turn.result?.status ?? (turn.toolError ? "failed" : "succeeded"))
  })

  createEffect(() => {
    const pending = pendingResult()
    if (!pending || sending()) return
    if (sessionStatus().type !== "idle") return
    const turn = studioTurn()
    if (!matchesPendingTurn(turn, pending)) return
    const result = turn?.result
    if (result && hasStudioGenerationOutput(result)) {
      const sid = pending.sessionID ?? params.id
      if (sid) {
        octoLog("[Thumbnail] Sync-effect-2 setThumbnail for session", sid)
        setResultSessionThumbnail(sid, result, pending.inputImages?.[0]?.url ?? turn?.inputImages?.[0]?.url)
      }
      setPendingResult(undefined)
      setStatus("succeeded")
      return
    }
    if (turn?.result?.status === "creating" || turn?.result?.status === "queued" || turn?.result?.status === "running") {
      const next = turn.result
      if (isStudioGenerationStatusRegression(pending.status, next.status)) return
      setPendingResult((current) => {
        if (!current || current.status === next.status && current.progress === next.progress && current.order === next.order) return current
        return { ...current, ...next, displayPrompt: current.displayPrompt ?? next.displayPrompt, detailPrompt: current.detailPrompt ?? next.detailPrompt, sourceImage: current.sourceImage, inputImages: current.inputImages }
      })
      setStatus(next.status)
      return
    }
    if (pending.status === "succeeded" && hasStudioGenerationOutput(pending) && turn?.toolRunning) {
      setStatus("succeeded")
      return
    }
    if (isStudioGenerationFailure(pending.status) && turn?.toolRunning) {
      setStatus(pending.status)
      return
    }
    if (!turn?.toolError && !turn?.assistantText) return
    setPendingResult(undefined)
    setStatus(turn?.result?.status ?? "failed")
  })

  createEffect(
    on(
      () => params.id,
      (id) => {
        // 从分组「新建对话」的空白页直接点开已有会话 = 放弃归组意图；发送消息 /
        // AI 推荐等创建流程在导航到新会话前已消费 pendingGroup，此清理不会误伤。
        if (id) clearPendingGroup(groupsCtx?.namespace ?? "studio")
        setOpenMenu(null)
        setTemplateWorkspaces([])
        setActiveTemplateWorkspaceKey(undefined)
        setPendingDeleteTemplate(undefined)
        const preserveRecommendationDraft = Boolean(id && id === pendingRecommendationSessionID)
        pendingRecommendationSessionID = undefined
        const preserveEditorEntry = Boolean(id && id === pendingEditorSessionID)
        const preserveGenerationCapability = Boolean(id && id === pendingGenerationSessionID)
        const scrollRequest = pendingScrollRequest()
        if (preserveEditorEntry) pendingEditorSessionID = undefined
        if (preserveGenerationCapability) {
          const submittedCapability = pendingGenerationCapability
          pendingGenerationSessionID = undefined
          pendingGenerationCapability = undefined
          if (id) {
            const nextCapability = submittedCapability ?? capability()
            rememberCapability(nextCapability, id)
          }
        }
        if (!preserveGenerationCapability) {
          pendingGenerationCapability = undefined
        }
        if (!preserveGenerationCapability && scrollRequest?.sessionID && scrollRequest.sessionID !== id) {
          setPendingScrollRequest(undefined)
        }
        if (preserveGenerationCapability && draftVideoRiskConfirmed()) {
          setVideoRiskConfirmedSessionID(id)
          setDraftVideoRiskConfirmed(false)
        }
        if (!preserveGenerationCapability) {
          setVideoRiskConfirmedSessionID(undefined)
          setDraftVideoRiskConfirmed(false)
        }
        setVideoRiskDialogOpen(false)
        if (!id && !sending() && !pendingResult()) {
          setStatus("idle")
          setPendingResult(undefined)
        }
        // Clear pendingResult when switching to an unrelated session, even
        // when sending() is still true (the pending result is scoped to the
        // previous session and should not ghost into the new one).
        if (id && !preserveGenerationCapability && pendingResult()?.sessionID !== id) {
          setStatus("idle")
          setPendingResult(undefined)
        }
        if (!preserveEditorEntry) {
          setPendingEditorEntries([])
          // 仅重置编辑类 capability（inpaint/outpaint/upscale/cutout）为默认生图模式，
          // 保留 video.generate / image.generate，避免切换 session 时丢失视频生成模式
          if (!preserveGenerationCapability && workspaceModeForCapability(capability())) setCapability("image.generate")
        }
        setCanvasTabImages([])
        setCanvasTabLabels({})
        processedAutoAddResults.clear()
        setDeletedImageIds(new Set<string>())
        setSelectedImageId(undefined)
        setSelectedResultId(undefined)
        // 无图片数据时直接显示文件管理，避免展示空 canvas / 生成中 loading
        // 但如果 session 完全没有数据，显示 StudioIntro
        const sessionTurns = id ? buildStudioTurns({
          messages: dataStore.message[id] ?? [],
          parts: dataStore.part,
          currentSessionID: id,
        }) : []
        const hasImages = sessionTurns.some((t) => hasStudioGenerationOutput(t.result))
        const hasData = sessionTurns.length > 0 || pendingResult() || sending()
        if (!hasData || !hasImages) {
          // 无数据或无图片 → 显示 StudioIntro
          setShowStudioCanvas(false)
          setShowFileManager(false)
        } else {
          // 有数据且有图片 → 默认图片 tab
          setShowStudioCanvas(true)
          setShowFileManager(studioViewPref.mode === "file-manager")
        }
        setFileManagerDetailView(false)
        setWorkspaceImage(undefined)
        setWorkspaceUploadRequested(preserveEditorEntry)
        setMode(preserveEditorEntry ? mode() : "preview")
        seedreamAtSnapshot = undefined
        if (!preserveRecommendationDraft) {
          setAssets([])
          setPrompt("")
        }
        clearVideoFrames()
      },
      { defer: true },
    ),
  )

  const selectedCapabilityNeedsImage = createMemo(() =>
    capability() === "image.upscale" || capability() === "image.cutout" || capability() === "image.inpaint" || capability() === "image.outpaint",
  )
  function resultRequiresSeedreamPermission(item?: StudioGenerationResult) {
    return Boolean(
      (item?.capability === "image.generate" || item?.capability === "image.layer-separation") &&
      styleModelRequiresSeedreamPermission(historicalStudioStyleModel(item) ?? ""),
    )
  }
  function checkGenerationModelAvailable(item: StudioGenerationResult) {
    const message = studioGenerationModelUnavailableMessage(item)
    if (!message) return true
    showFloatingNotice("info", message)
    return false
  }
  function resultRegenerateDisabled(item?: StudioGenerationResult) {
    // Retired tasks remain clickable so their action can explain why the model is unavailable.
    if (item && studioGenerationModelUnavailableMessage(item))
      return recommendationMode.taskBlocked()
    return recommendationMode.taskBlocked() || Boolean(item?.capability === "video.generate" && !canGenerateVideo()) || Boolean(resultRequiresSeedreamPermission(item) && !canUseSeedream())
  }
  const hasVideoFrames = createMemo(() => hasVideoFrameAssets(videoFrames))
  const hasInvalidVideoFrames = createMemo(() => Boolean(videoFrames.last && !videoFrames.first))
  const referenceImageCheckOptions = () => ({
    jimeng: imageTool() === "jimeng",
    layerSeparation: capability() === "image.layer-separation",
  })
  // 文件选择器的 accept 只跟随当前模式允许的格式，避免图层分离/即梦时仍默认列出 webp
  const referenceImageAccept = createMemo(() => studioImageAcceptAttribute(referenceImageCheckOptions()))
  const effectiveMaxReferenceImages = createMemo(() => {
    if (recommendationActive()) return 3
    if (isVideoMultiReferenceInput()) return 4
    if (capability() === "image.layer-separation") return 1
    const template = selectedStyleTemplate()
    if (!template || capability() !== "image.generate") return maxReferenceImages()
    if (template.reference_image_setting === "not_supported") return 0
    return Math.min(maxReferenceImages(), template.reference_image_count)
  })
  const templateUserPrompt = createMemo(() => {
    const template = selectedStyleTemplate()
    if (!template) return prompt().trim()
    if (template.prompt_setting === "not_supported") return ""
    if (template.template_type === "preset_recipe") return `${recipeMainPrompt()}${recipeExtraPrompt()}`.trim()
    return prompt().trim()
  })
  const styleTemplateSubmitError = createMemo(() => {
    const template = selectedStyleTemplate()
    if (!template || capability() !== "image.generate") return
    if (template.prompt_setting === "required" && !templateUserPrompt()) return "请输入提示词。"
    if (template.reference_image_setting === "fixed" && assets().length !== template.reference_image_count) return `请上传 ${template.reference_image_count} 张参考图。`
    if (template.reference_image_setting === "optional" && assets().length > template.reference_image_count) return `最多上传 ${template.reference_image_count} 张参考图。`
  })
  function updateStyleTemplateDescriptionDraft(field: StudioStyleDescriptionFieldId, value: string) {
    setStyleTemplateDescriptionDraft((current) => ({
      overview: current?.overview ?? "",
      ...(current ?? {}),
      [field]: value,
    }))
  }
  function restoreStyleTemplateDescriptionDraft(field: StudioStyleDescriptionFieldId) {
    const template = selectedStyleTemplate()
    if (template?.template_type !== "extract_style") return
    setStyleTemplateDescriptionDraft((current) => ({
      overview: current?.overview ?? template.style_description.overview ?? "",
      ...(current ?? {}),
      [field]: (template.style_description as Record<string, string | undefined>)[field] ?? "",
    }))
  }
  const canSubmit = createMemo(() => recommendation.ready() && !recommendation.exiting() && !isActionBusy() && (recommendationActive()
    ? !recommendation.busy() && prompt().trim().length > 0 && [...prompt().trim()].length <= 2000 && assets().length <= 3
    : !recommendation.needsRecovery() && SUPPORTED_STUDIO_CAPABILITIES.has(capability()) &&
    !isActionBusy() &&
    !selectedCapabilityNeedsImage() &&
    (studioPermissionStatus() !== "loading" || (capability() === "image.generate" && !styleModelRequiresSeedreamPermission(styleModel()))) &&
    (capability() !== "video.generate" || canGenerateVideo()) &&
    (capability() !== "image.generate" || canUseSeedream() || !styleModelRequiresSeedreamPermission(styleModel())) &&
    (
      capability() === "image.layer-separation"
        ? assets().length > 0 || prompt().trim().length > 0
        : capability() === "video.generate"
        ? !hasInvalidVideoFrames() && (isVideoMultiReferenceInput()
          ? prompt().trim().length > 0 || assets().length > 0
          : prompt().trim().length > 0 || hasVideoFrames())
        : selectedStyleTemplate() && capability() === "image.generate"
          ? !styleTemplateSubmitError()
          : prompt().trim().length > 0
    )),
  )
  const isEditingWorkspaceMode = createMemo(() => mode() !== "preview")
  const currentTitle = createMemo(() =>
    sessionTitle(activeStudioSession()?.title) ??
    (result()?.detailTitle ?? (result()?.prompt
      ? buildStudioDisplayPrompt(result()!.prompt)
      : studioTurn()?.userText || "Octo Studio")),
  )
  const [headerTitle, setHeaderTitle] = createStore({
    draft: "",
    editing: false,
    menuOpen: false,
    saving: false,
  })
  let headerTitleRef: HTMLInputElement | undefined
  const [isHeaderTruncated, setIsHeaderTruncated] = createSignal(false)
  let headerSpanRef!: HTMLSpanElement
  let headerResizeObserver: ResizeObserver | undefined
  const checkHeaderTruncation = () => {
    if (headerSpanRef) setIsHeaderTruncated(headerSpanRef.scrollWidth > headerSpanRef.clientWidth)
  }
  onCleanup(() => headerResizeObserver?.disconnect())
  createEffect(() => {
    const _title = currentTitle()
    void _title
    queueMicrotask(() => checkHeaderTruncation())
  })
  const [showHeaderTooltip, setShowHeaderTooltip] = createSignal(false)
  let headerTooltipTimeout: ReturnType<typeof setTimeout> | undefined
  let headerTooltipRef!: HTMLDivElement
  const [headerTooltipStyle, setHeaderTooltipStyle] = createSignal<JSX.CSSProperties>({})
  const updateHeaderTooltipPos = () => {
    if (!headerSpanRef) return
    const rect = headerSpanRef.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const style: JSX.CSSProperties = { left: `${rect.left}px` }
    if (spaceBelow >= 130 || spaceBelow >= rect.top) {
      style.top = `${rect.bottom + 4}px`
    } else {
      style.bottom = `${window.innerHeight - rect.top + 4}px`
    }
    setHeaderTooltipStyle(style)
  }
  const enterHeaderTrigger = () => {
    if (!isHeaderTruncated()) return
    clearTimeout(headerTooltipTimeout)
    updateHeaderTooltipPos()
    setShowHeaderTooltip(true)
  }
  const leaveHeaderTrigger = () => {
    headerTooltipTimeout = setTimeout(() => setShowHeaderTooltip(false), 150)
  }
  const enterHeaderTooltip = () => clearTimeout(headerTooltipTimeout)
  const leaveHeaderTooltip = () => setShowHeaderTooltip(false)

  // 菜单打开时关闭浮层侧边栏、清除 overflow 避免裁剪 Portal 内容
  createEffect(() => {
    if (headerTitle.menuOpen) {
      setStudioLeftOverlayOpen(false)
      studioPageRef.style.overflow = "visible"
    } else {
      studioPageRef.style.overflow = ""
    }
  })

  const openHeaderTitleEditor = () => {
    const session = activeStudioSession()
    // session 可能不在 syncStore 中，用 currentTitle() 兜底
    const draft = session
      ? (sessionTitle(session.title) ?? "")
      : currentTitle()
    setHeaderTitle({ editing: true, draft })
    requestAnimationFrame(() => {
      headerTitleRef?.focus()
      headerTitleRef?.select()
    })
  }

  const closeHeaderTitleEditor = () => {
    if (headerTitle.saving) return
    setHeaderTitle({ editing: false, draft: "" })
  }

  const saveHeaderTitleEditor = async () => {
    const session = activeStudioSession()
    const sessionId = session?.id ?? params.id
    if (!sessionId || headerTitle.saving) return

    const next = headerTitle.draft.trim()
    const oldTitle = session
      ? (sessionTitle(session.title) ?? "")
      : currentTitle()
    if (!next || next === oldTitle) {
      setHeaderTitle({ editing: false, draft: "" })
      return
    }

    setHeaderTitle("saving", true)
    await globalSDK.createClient({ directory: projectDir() }).session
      .update({ sessionID: sessionId, title: next })
      .then(() => {
        setSyncStore(
          produce((draft) => {
            const index = draft.session.findIndex((item) => item.id === sessionId)
            if (index !== -1) draft.session[index].title = next
          }),
        )
        tracker.interaction({ module: "studio", name: "rename-session" })
        setHeaderTitle({ editing: false, draft: "" })
      })
      .catch((err) => {
        showToast({
          title: language.t("common.requestFailed"),
          description: sessionErrorMessage(err, language.t("common.requestFailed")),
        })
      })
      .finally(() => setHeaderTitle("saving", false))
  }

  const deleteHeaderSession = async (session: Session) => {
    tracker.interaction({ module: "studio", name: "delete-session" })
    const directory = projectDir()
    const client = globalSDK.createClient({ directory })

    const ok = await removeSession(client, session.id)
    if (!ok) return false
    setSyncStore("deleted", session.id, true)

    studioThumbnails.removeThumbnail(session.id)

    setSyncStore(
      produce((draft) => {
        const index = draft.session.findIndex((item) => item.id === session.id)
        if (index !== -1) draft.session.splice(index, 1)
      }),
    )
    await navigateAfterStudioSessionDelete({
      session,
      client,
      activeID: () => projectDir() === directory ? params.id : undefined,
      deleted: (id) => !!syncStore.deleted?.[id],
      fallback: () => syncStore.session,
      onError: (error) => showToast({ title: "加载对话失败", description: sessionErrorMessage(error, "加载对话失败") }),
      openSession: (next) => {
        clearPendingGroup("studio")
        navigate(`/${routeSlug()}/studio/${next.id}`)
      },
      openEmpty: () => {
        const decoded = decode64(params.dir)
        if (decoded) layout.lastSessionPerTab.setStudio(decoded, "")
        clearPendingGroup("studio")
        startNewStudioConversation()
      },
    })
    return true
  }

  // ── 会话区顶部三点菜单（与 design 页/左侧栏 session 右键菜单一致）──
  const [menuPos, setMenuPos] = createSignal({ x: 0, y: 0 })
  const [menuTriggerEl, setMenuTriggerEl] = createSignal<HTMLElement | undefined>(undefined)
  // syncStore 冷启动引导延迟（深链/刷新/新建会话后）时当前会话可能尚未同步进来，
  // 用本页直连 session.get 的记录兜底，否则菜单会静默不渲染。
  const menuSession = () => activeStudioSession() ?? dataStore.session.find((s) => s.id === params.id)
  const menuHasMessages = () => {
    const s = menuSession()
    return !!s && s.time.updated > s.time.created
  }

  function closeMenu() {
    setHeaderTitle("menuOpen", false)
    setMenuTriggerEl(undefined)
  }

  // menuOpen 为 true 但会话数据仍缺失时立即复位：按钮不会卡在高亮态，
  // 也避免数据到达后菜单未经点击自行弹出。
  createEffect(() => {
    if (headerTitle.menuOpen && !menuSession()) closeMenu()
  })

  // 切换会话（如分享链接打开新对话）时关闭三点菜单：原触发按钮随头部重建/移除，
  // menuOpen 若保持 true，菜单会按已脱离 DOM 的旧按钮定位而落到屏幕左上角。
  createEffect(on(() => params.id, () => closeMenu()))

  const { togglePin: togglePinSession } = useSessionPin()

  /** 置顶/取消置顶当前会话，逻辑与 design 页 togglePinCurrent 一致（update + reorder） */
  async function togglePinCurrent(session: Session) {
    const newPinned = !session.pinned
    const isGrouped = (id: string) => !!groupsCtx?.mapping[id]
    const recentIds = () => orderRecentIds(syncStore.session.filter((s) => s.agent === "octo_studio"), isGrouped)
    // Remember where it sits in "最近" so unpin can drop it back: sort_order
    // alone can't pin the slot because sessions sharing sort_order 0 are then
    // ordered by the activity time that pin/unpin itself bumps.
    const anchor = recentAnchor(recentIds(), session.id)
    const remembered = peekRecentPositionBeforePin(session.id)
    const restore = remembered?.order ?? 0
    setSyncStore(produce((draft) => {
      const index = draft.session.findIndex((item) => item.id === session.id)
      if (index !== -1) {
        draft.session[index].pinned = newPinned
        draft.session[index].sort_order = newPinned ? -1 : restore
      }
    }))
    try {
      await togglePinSession(
        session.id,
        newPinned,
        projectDir(),
        newPinned
          ? { rememberRecentOrder: Number(session.sort_order), rememberNextId: anchor.nextId, rememberAtEnd: anchor.atEnd }
          : { restoreRecentOrder: restore },
      )
    } catch (err) {
      setSyncStore(produce((draft) => {
        const index = draft.session.findIndex((item) => item.id === session.id)
        if (index !== -1) {
          draft.session[index].pinned = session.pinned
          draft.session[index].sort_order = session.sort_order
        }
      }))
      throw err
    }
    // Cosmetic follow-up: a failure here must not revert an unpin that already
    // succeeded server-side.
    if (!newPinned) {
      try {
        const ids = reinsertRecent(recentIds(), session.id, remembered ?? { atEnd: false })
        if (ids) await globalSDK.createClient({ directory: projectDir() }).session.reorder({ ids, directory: projectDir() })
      } catch (err) {
        console.error("[studio] restore unpinned session position failed", { id: session.id, error: String(err) })
      }
    }
  }

  function handleMenuRename() {
    closeMenu()
    tracker.interaction({ module: "studio", name: "header-rename-trigger" })
    openHeaderTitleEditor()
  }

  function handleMenuTogglePin(session: Session) {
    closeMenu()
    tracker.interaction({ module: "studio", name: session.pinned ? "unpin-session" : "pin-session" })
    void togglePinCurrent(session)
  }

  function handleMenuDelete(session: Session) {
    closeMenu()
    dialog.show(() => (
      <DialogDeleteSession
        name={sessionTitle(session.title) ?? language.t("command.session.new")}
        onDelete={() => deleteHeaderSession(session)}
      />
    ))
  }

  function handleMenuMoveToGroup(session: Session, groupId: string) {
    closeMenu()
    tracker.interaction({ module: "studio", name: "move-session-to-group" })
    if (session.pinned) void togglePinCurrent(session)
    void groupsCtx?.moveSessionToGroup(session.id, groupId)
    groupsCtx?.expandGroup(groupId)
  }

  function handleMenuRemoveFromGroup(session: Session) {
    closeMenu()
    tracker.interaction({ module: "studio", name: "remove-session-from-group" })
    void groupsCtx?.removeSessionFromGroup(session.id)
  }

  function handleMenuCreateGroupForSession(session: Session) {
    closeMenu()
    if (session.pinned) void togglePinCurrent(session)
    dialog.show(() => (
      <DialogCreateGroup
        existingNames={groupsCtx?.groups.map((g) => g.name) ?? []}
        onCreate={async (name) => {
          tracker.interaction({ module: "studio", name: "create-group-for-session" })
          const id = await groupsCtx?.addGroup(name)
          if (id) {
            await groupsCtx?.moveSessionToGroup(session.id, id)
            groupsCtx?.expandGroup(id)
          }
        }}
      />
    ))
  }

  const currentImageLabel = createMemo(() => {
    const image = selectedImage()
    if (!image) return "studio-image.png"
    const video = isVideoMedia(image)
    const ext = video ? "mp4" : "png"
    const images = canvasResult()?.images ?? []
    const index = image ? images.findIndex((item) => item.id === image.id) + 1 : 1
    const stored = canvasTabLabels()[image.id]
    if (stored) return `${stored}-${Math.max(index, 1)}.${ext}`
    const prompt = result()?.prompt ?? ""
    const firstLine = prompt.split("\n")[0].trim()
    const cleaned = firstLine
      .replace(/[\\/:*?\"<>|，。！？、；：""''（）【】《》!?;:()\[\]{}@#$%^&+=~`]/g, " ")
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "")
    const prefix = cleaned.length > 20 ? cleaned.slice(0, 20).replace(/-+$/, "") : (cleaned || "image")
    return `${prefix}-${Math.max(index, 1)}.${ext}`
  })

  async function downloadCurrentImage() {
    const image = selectedImage()
    if (!image) return
    const source = image.remoteUrl ?? image.url
    const fallbackMime = isVideoMedia(image) ? "video/mp4" : "image/png"
    const layerResult = canvasResult()
    const useLayerComposite = Boolean(
      layerResult &&
      layerResult.capability === "image.layer-separation" &&
      layerResult.status === "succeeded" &&
      !isVideoMedia(image) &&
      (layerResult.layers?.length ?? 0) > 0,
    )
    const [prepared, compositeBlob] = await Promise.all([
      prepareStudioMediaDownload({ source, fallbackMime }),
      useLayerComposite && layerResult
        ? renderStudioLayerSeparationComposite({
            result: layerResult,
            sdkUrl: globalSDK.url,
            directory: projectDir(),
          }).catch((error) => {
            octoWarn("[studio] layer separation composite export failed", error)
            return undefined
          })
        : undefined,
    ])
    const label = compositeBlob ? studioLayerSeparationDownloadLabel(prepared.label) : prepared.label
    tracker.interaction({
      module: "studio",
      name: "download",
      extend: JSON.stringify({ name: label, url: source }),
    })
    const result = await saveStudioMediaDownload({ source, label, blob: compositeBlob ?? prepared.blob })
    if (result.saved) showDownloadNotice(language.t("studio.download.success"))
    else if (result.fallback) showDownloadNotice(language.t("studio.download.fallback"))
  }

  createEffect(
    on(
      () => `${params.id ?? ""}:${displayTurns().map((turn) => turn.id).join("|")}:${pendingResult()?.id ?? ""}`,
      (next, prev) => {
        if (!params.id || !conversationScrollRef) return
        const sessionChanged = prev == null || next.slice(0, next.indexOf(":")) !== prev.slice(0, prev.indexOf(":"))
        // 生成中/排队中不自动滚动，保留用户滚动条位置；完成后贴近底部时才跟随
        if (!sessionChanged && isBusy()) return
        if (!sessionChanged && !stickToBottom()) return
        cancelAnimationFrame(scrollFrame)
        scrollFrame = requestAnimationFrame(() => {
          if (!sessionChanged && (!stickToBottom() || conversationNavigation.browsing)) return
          conversationScrollRef.scrollTo({ top: conversationScrollRef.scrollHeight })
        })
      },
      { defer: true },
    ),
  )

  // 生成完成（busy→idle）：滚动到底部展示新结果。
  // 独立监听 isBusy 以覆盖内容变更先于 session 状态置 idle 到达的时序。
  // 锚点浏览历史时保留定位；其他场景沿用生成完成后置底的行为。
  createEffect(
    on(
      isBusy,
      (busy, prev) => {
        if (!params.id || !conversationScrollRef) return
        if (!(prev && !busy)) return
        if (conversationNavigation.browsing) return
        cancelAnimationFrame(scrollFrame)
        scrollFrame = requestAnimationFrame(() => {
          if (conversationNavigation.browsing) return
          conversationScrollRef.scrollTo({ top: conversationScrollRef.scrollHeight })
        })
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      capability,
      (value) => {
        const nextMode = workspaceModeForCapability(value)
        if (!nextMode) {
          batch(() => {
            setWorkspaceImage(undefined)
            setWorkspaceUploadRequested(false)
            setMode("preview")
          })
          return
        }
        // 若已在编辑模式（由 openHD/openCutout/openInpaint/openOutpaint 触发），
        // 不覆盖 workspaceUploadRequested，避免编辑区变成上传界面而非复用原图。
        if (isEditingWorkspaceMode()) return
        batch(() => {
          setWorkspaceImage(undefined)
          setWorkspaceUploadRequested(true)
          setMode(nextMode)
        })
      },
      { defer: true },
    ),
  )

  function readStudioAsset(file: File) {
    return new Promise<StudioAsset>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = (event) => {
        const dataUrl = event.target?.result
        if (typeof dataUrl !== "string") {
          reject(new Error("Unable to read image file."))
          return
        }
        resolve({
          id: crypto.randomUUID(),
          name: file.name,
          mime: file.type || "application/octet-stream",
          dataUrl,
        })
      }
      reader.onerror = () => reject(reader.error ?? new Error("Unable to read image file."))
      reader.readAsDataURL(file)
    })
  }

  function readBlobAsDataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result !== "string") {
          reject(new Error("Unable to read image data."))
          return
        }
        resolve(reader.result)
      }
      reader.onerror = () => reject(reader.error ?? new Error("Unable to read image data."))
      reader.readAsDataURL(blob)
    })
  }

  function resolveStudioImageFetchUrl(url: string) {
    return resolveStudioMediaUrl({ value: url, sdkUrl: globalSDK.url, directory: projectDir() }) ?? url
  }

  async function resolveImageUrlDataUrl(url: string) {
    if (url.startsWith("data:image/")) return url
    const response = await fetch(resolveStudioImageFetchUrl(url))
    if (!response.ok) throw new Error(`Unable to load selected image. status=${response.status}`)
    const blob = await response.blob()
    if (!blob.type.startsWith("image/")) throw new Error(`Selected media is not an image. content-type=${blob.type || "unknown"}`)
    return readBlobAsDataUrl(blob)
  }

  async function resolveImageDataUrl(image: StudioImage) {
    return resolveImageUrlDataUrl(image.remoteUrl ?? image.url)
  }

  function dataUrlByteSize(dataUrl: string) {
    const content = dataUrl.match(/^data:[^;,]+;base64,(.*)$/)?.[1]
    if (!content) return new Blob([dataUrl]).size
    const padding = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0
    return Math.floor(content.length * 3 / 4) - padding
  }

  function mimeFromDataUrl(dataUrl: string) {
    return dataUrl.match(/^data:([^;,]+);base64,/)?.[1] ?? "image/png"
  }

  async function inputImageAssetFromUrl(url: string) {
    const dataUrl = await resolveImageUrlDataUrl(url)
    const mime = mimeFromDataUrl(dataUrl)
    return {
      id: crypto.randomUUID(),
      name: imageUrlFilename(url) ?? `reference-image.${studioImageExtension(mime)}`,
      mime,
      dataUrl,
    }
  }

  function layerSeparationAssetError(asset: Pick<StudioAsset, "mime" | "dataUrl" | "width" | "height">) {
    const options = { layerSeparation: true }
    return studioImageExtensionError(mimeFromDataUrl(asset.dataUrl), options)
      ?? studioImageDataSizeError(dataUrlByteSize(asset.dataUrl), options)
      ?? (asset.width != null && asset.height != null
        ? studioImageDimensionError(asset.width, asset.height, options)
        : undefined)
  }

  function imageUrlFilename(url: string): string | undefined {
    if (url.startsWith("data:")) return
    try {
      const parsed = new URL(url)
      const pathParam = parsed.searchParams.get("path")
      const segments = (pathParam ?? parsed.pathname).split(/[/\\]/).filter(Boolean)
      const filename = segments.pop()
      return filename && /\.[a-zA-Z0-9]+$/.test(filename) ? filename : undefined
    } catch {
      return
    }
  }

  async function validateVideoFrameAsset(asset: StudioAsset) {
    if (!asset.mime.startsWith("image/")) throw new Error("请上传图片文件。")
    if (dataUrlByteSize(asset.dataUrl) > 10 * 1024 * 1024) throw new Error("图片不能超过 10MB。")
    await new Promise<void>((resolve, reject) => {
      const image = new Image()
      image.onload = () => {
        const minSide = Math.min(image.naturalWidth, image.naturalHeight)
        const maxSide = Math.max(image.naturalWidth, image.naturalHeight)
        if (minSide < 300) {
          reject(new Error("图片最小边不能小于 300px。"))
          return
        }
        if (maxSide / minSide > 2.5) {
          reject(new Error("图片长短边比例不能超过 2.5。"))
          return
        }
        resolve()
      }
      image.onerror = () => reject(new Error("无法读取图片尺寸。"))
      image.src = asset.dataUrl
    })
  }

  async function validateVideoFrame(file: File) {
    if (!file.type.startsWith("image/")) throw new Error("请上传图片文件。")
    if (file.size > 10 * 1024 * 1024) throw new Error("图片不能超过 10MB。")
    const asset = await readStudioAsset(file)
    await validateVideoFrameAsset(asset)
    return asset
  }

  const ALLOWED_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const

  function readStudioAssetDimensions(asset: StudioAsset) {
    return new Promise<{ width: number; height: number }>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
      img.onerror = () => reject(new Error("无法读取图片尺寸。"))
      img.src = asset.dataUrl
    })
  }

  function selectStyleModel(value: string, options?: { preserveStyleTemplate?: boolean }) {
    if (isActionBusy()) return
    const currentTemplate = selectedStyleTemplate()
    const nextStyleModelID = styleModelId(value)
    const shouldClearStyleTemplate = Boolean(
      currentTemplate &&
        !options?.preserveStyleTemplate &&
        value !== styleModel() &&
        !isSeedreamStyleModel(value) &&
        nextStyleModelID !== "qwen",
    )
    // 规则变化时清空不兼容尺寸，Lite/Pro 间保留仍然有效的自定义尺寸。
    const prevIsSeedream = styleModelRequiresSeedreamPermission(styleModel())
    const nextIsSeedream = styleModelRequiresSeedreamPermission(value)
    const resetCustomSize = prevIsSeedream !== nextIsSeedream || (
      isCustomStore() &&
      isSeedreamStyleModel(styleModel()) &&
      isSeedreamStyleModel(value) &&
      !isStudioCustomSizeValid(value, customWidth(), customHeight())
    )
    if (resetCustomSize) {
      setIsCustomStore(false)
      setCustomWidth(0)
      setCustomHeight(0)
    }
    if (!resetCustomSize && isCustomStore() && styleModelId(styleModel()) !== "qwen" && nextStyleModelID === "qwen") {
      setCustomWidth(Math.min(customWidth(), 1664))
      setCustomHeight(Math.min(customHeight(), 1664))
    }
    if (recommendationActive()) {
      setStyleModel(value)
      return
    }
    if (currentTemplate) seedreamAtSnapshot = undefined
    if (currentTemplate && prevIsSeedream && !nextIsSeedream) seedreamInputApi.stripMentions()
    if (prevIsSeedream && !nextIsSeedream && !currentTemplate) {
      const hasMentions = Object.keys(seedreamInputApi.snapshot().mentionImages).length > 0
      if (!hasMentions) seedreamAtSnapshot = undefined
      if (hasMentions) {
        seedreamAtSnapshot = { assets: assets(), html: seedreamInputApi.serialize() }
        setPrompt("")
      }
    }
    setStyleModel(value)
    if (shouldClearStyleTemplate) {
      setSelectedStyleTemplate(undefined)
      setStyleTemplateEditorOpen(false)
      setStyleTemplateDescriptionDraft(undefined)
      setPrompt("")
      setRecipeMainPrompt("")
      setRecipeExtraPrompt("")
    }
    const template = shouldClearStyleTemplate ? undefined : currentTemplate
    if (!template && !prevIsSeedream && nextIsSeedream && seedreamAtSnapshot) {
      const snap = seedreamAtSnapshot
      seedreamAtSnapshot = undefined
      setAssets(snap.assets.slice(0, referenceImageLimit(value)))
      seedreamInputApi.restore(snap.html)
      return
    }
    setAssets((items) => shouldClearStyleTemplate ? [] : items.slice(0, template && template.reference_image_setting !== "not_supported" ? Math.min(referenceImageLimit(value), template.reference_image_count) : template ? 0 : referenceImageLimit(value)))
  }

  function applyStyleTemplate(template: StudioStyleTemplateListItem) {
    if (recommendationActive() || recommendationMode.taskBlocked()) return
    const targetModel = styleTemplateTargetModel(canUseSeedream(), styleModel())
    if (!targetModel) {
      showFloatingNotice("info", "当前模型已下架不可用，请选择其他模型。")
      return
    }
    expansionReview.dismiss()
    seedreamAtSnapshot = undefined
    batch(() => {
      setSelectedStyleTemplate(template)
      setStyleTemplateEditorOpen(false)
      setStyleTemplateDescriptionDraft(styleTemplateDescriptionFromTemplate(template))
      setCapability("image.generate")
      setRecipeMainPrompt("")
      setRecipeExtraPrompt("")
      if (template.template_type === "preset_recipe" || template.prompt_setting === "not_supported") setPrompt("")
      if (styleModel() !== targetModel) selectStyleModel(targetModel, { preserveStyleTemplate: true })
      setAssets((items) => items.slice(0, template.reference_image_setting === "not_supported" ? 0 : Math.min(referenceImageLimit(targetModel), template.reference_image_count)))
    })
  }

  function clearStyleTemplate() {
    batch(() => {
      setSelectedStyleTemplate(undefined)
      setStyleTemplateEditorOpen(false)
      setStyleTemplateDescriptionDraft(undefined)
      setRecipeMainPrompt("")
      setRecipeExtraPrompt("")
    })
  }

  function templateReferenceUploadDisabled() {
    return capability() === "image.generate" && selectedStyleTemplate()?.reference_image_setting === "not_supported"
  }

  function showUnsupportedTemplateReferenceNotice() {
    showFloatingNotice("info", "该风格模板不支持上传参考图")
  }

  function pickReferenceFile() {
    if (templateReferenceUploadDisabled()) {
      showUnsupportedTemplateReferenceNotice()
      return
    }
    fileInputRef.click()
  }

  async function addReferenceAsset(asset: StudioAsset) {
    if (recommendationActive()) {
      appendRecommendationAssets([asset])
      return
    }
    const canRestore = captureAssetInput()
    if (templateReferenceUploadDisabled()) {
      showUnsupportedTemplateReferenceNotice()
      return
    }
    const limit = effectiveMaxReferenceImages()
    if (limit !== 1 && assets().length >= limit) {
      showFloatingNotice("info", `上传失败：最多上传 ${limit} 张参考图。`)
      return
    }
    const isJimeng = imageTool() === "jimeng"
    const checkOptions = { jimeng: isJimeng, layerSeparation: capability() === "image.layer-separation" }
    const extensionError = studioImageExtensionError(asset.mime, checkOptions)
    if (extensionError) {
      showFloatingNotice("info", extensionError)
      return
    }
    const sizeError = studioImageDataSizeError(dataUrlByteSize(asset.dataUrl), checkOptions)
    if (sizeError) {
      showFloatingNotice("info", sizeError)
      return
    }
    const dimensions = await readStudioAssetDimensions(asset)
    if (!canRestore()) return
    const dimensionError = studioImageDimensionError(dimensions.width, dimensions.height, checkOptions)
    if (dimensionError) {
      showFloatingNotice("info", dimensionError)
      return
    }
    tracker.interaction({ module: "studio", name: "add-attachment", extend: JSON.stringify({ count: 1 }) })
    const sizedAsset = { ...asset, width: dimensions.width, height: dimensions.height }
    setAssets((current) => limit === 1 ? [sizedAsset] : [...current, sizedAsset].slice(0, limit))
  }

  function nextVideoFrameSlot() {
    if (!videoFrames.first) return "first"
    if (!videoFrames.last) return "last"
    return "last"
  }

  async function addVideoFrameAsset(asset: StudioAsset, slot: StudioVideoFrameSlot = nextVideoFrameSlot()) {
    const canRestore = captureAssetInput()
    await validateVideoFrameAsset(asset)
    if (!canRestore()) return
    setVideoFrames(slot, asset)
  }

  function useConversationInputImage(url: string) {
    if (capability() !== "image.generate" && capability() !== "video.generate" && capability() !== "image.layer-separation") return
    const canRestore = captureAssetInput()
    inputImageAssetFromUrl(url)
      .then((asset) => {
        if (!canRestore()) return
        return isVideoFirstLastFrameInput() ? addVideoFrameAsset(asset) : addReferenceAsset(asset)
      })
      .catch((error) => {
        showFloatingNotice("error", `上传失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  function appendRecommendationAssets(items: StudioAsset[]) {
    const images = [...assets(), ...items]
    const error = images.length > 3 ? "最多上传 3 张参考图。"
      : images.some((asset) => !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(asset.dataUrl)) ? "参考图需要是本地 PNG、JPEG 或 WebP 图片。"
      : images.some((asset) => dataUrlByteSize(asset.dataUrl) > 8 * 1024 * 1024) ? "单张参考图不能超过 8MB。"
      : images.reduce((size, asset) => size + dataUrlByteSize(asset.dataUrl), 0) > 20 * 1024 * 1024 ? "参考图总大小不能超过 20MiB。"
      : undefined
    if (error) {
      showFloatingNotice("info", error)
      return
    }
    setAssets(images)
  }

  function addAssets(files: File[]) {
    const canRestore = captureAssetInput()
    if (recommendationActive()) {
      const images = files.filter((file) => file.type.startsWith("image/"))
      if (!images.length) return
      const sizeError = images.map((file) => studioImageFileError(file)).find(Boolean)
      if (images.length + assets().length > 3 || sizeError) {
        showFloatingNotice("info", "最多上传 3 张参考图，单张不能超过 8MB。")
        return
      }
      void Promise.all(images.map(readStudioAsset)).then((items) => {
        if (canRestore()) appendRecommendationAssets(items)
      }).catch(() => showFloatingNotice("info", "参考图读取失败，请重新上传。"))
      return
    }
    if (templateReferenceUploadDisabled()) {
      showUnsupportedTemplateReferenceNotice()
      return
    }
    const checkOptions = { jimeng: imageTool() === "jimeng", layerSeparation: capability() === "image.layer-separation" }
    const imageFiles = files.filter((item) => item.type.startsWith("image/"))
    if (!imageFiles.length) {
      const fileError = files.map((file) => studioImageFileError(file, checkOptions)).find(Boolean)
      if (fileError) showFloatingNotice("info", fileError)
      return
    }
    const limit = effectiveMaxReferenceImages()
    if (imageFiles.length + assets().length > limit) {
      showFloatingNotice("info", `上传失败：最多上传 ${limit} 张参考图。`)
      return
    }
    const fileError = imageFiles.map((file) => studioImageFileError(file, checkOptions)).find(Boolean)
    if (fileError) {
      showFloatingNotice("info", fileError)
      return
    }
    tracker.interaction({ module: "studio", name: "add-attachment", extend: JSON.stringify({ count: imageFiles.length }) })
    Promise.all(imageFiles.map((file) => readStudioAsset(file).then((asset) => readStudioAssetDimensions(asset).then((dimensions) => ({ asset, dimensions })))))
      .then((items) => {
        if (!canRestore()) return
        const dimensionError = items.map((item) => studioImageDimensionError(item.dimensions.width, item.dimensions.height, checkOptions)).find(Boolean)
        if (dimensionError) {
          showFloatingNotice("info", dimensionError)
          return
        }
        const sizedAssets = items.map((item) => ({ ...item.asset, width: item.dimensions.width, height: item.dimensions.height }))
        setAssets((current) => limit === 1 ? [sizedAssets[0]] : [...current, ...sizedAssets].slice(0, limit))
      })
      .catch((error) => {
        showFloatingNotice("error", `上传失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  function addVideoFrame(slot: StudioVideoFrameSlot, files: File[]) {
    const canRestore = captureAssetInput()
    const file = files.find((item) => item.type.startsWith("image/"))
    if (!file) return
    validateVideoFrame(file)
      .then((asset) => { if (canRestore()) setVideoFrames(slot, asset) })
      .catch((error) => {
        showFloatingNotice("error", `上传失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  function handleFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    if (input.files?.length) addAssets(Array.from(input.files))
    input.value = ""
  }

  function handleVideoFrameFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    if (input.files?.length) addVideoFrame(pendingVideoFrameSlot, Array.from(input.files))
    input.value = ""
  }

  function handlePasteReferenceImage(files: File[]) {
    if (isVideoFirstLastFrameInput()) {
      addVideoFrame(videoFrames.first ? "last" : "first", files)
      return
    }
    addAssets(files.filter((file) => file.type.startsWith("image/")))
  }

  function handleDropFiles(files: File[], slot?: StudioVideoFrameSlot) {
    if (isVideoFirstLastFrameInput()) {
      addVideoFrame(slot ?? nextVideoFrameSlot(), files)
      return
    }
    addAssets(files)
  }

  function handleDropImageUrl(url: string, slot?: StudioVideoFrameSlot) {
    if (capability() !== "image.generate" && capability() !== "video.generate" && capability() !== "image.layer-separation") return
    const canRestore = captureAssetInput()
    inputImageAssetFromUrl(url)
      .then((asset) => {
        if (!canRestore()) return
        return isVideoFirstLastFrameInput() ? addVideoFrameAsset(asset, slot) : addReferenceAsset(asset)
      })
      .catch((error) => {
        showFloatingNotice("error", `上传失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  function uploadWorkspaceImage(files: File[]) {
    const isLayerSeparation = capability() === "image.layer-separation"
    // 图层分离需要校验所选文件的格式，不能只从已通过 MIME 过滤的图片里挑第一个
    const file = isLayerSeparation ? files[0] : files.find((item) => item.type.startsWith("image/"))
    if (!file) return
    tracker.interaction({ module: "studio", name: "workspace-upload", extend: JSON.stringify({ capability: capability() }) })
    const isJimeng = imageTool() === "jimeng"
    const isGenerate = capability() === "image.generate"
    const limits = isLayerSeparation ? studioImageCheckLimits({ jimeng: isJimeng, layerSeparation: true }) : undefined
    const allowedExts = limits?.allowed ?? (isJimeng ? ["png", "jpg", "jpeg"] : (ALLOWED_IMAGE_EXTENSIONS as readonly string[]))
    const ext = file.name.split(".").pop()?.toLowerCase()
    if (!ext || !allowedExts.includes(ext)) {
      showFloatingNotice("info", limits?.formatError ?? `上传失败：${isJimeng ? "仅支持 .png、.jpg、.jpeg 格式文件。" : "仅支持 .png、.jpg、.jpeg、.webp 格式文件。"}`)
      return
    }
    const isStrictEdit = capability() === "image.outpaint" || capability() === "image.inpaint" || capability() === "image.cutout"
    let maxSize: number
    let maxSizeLabel: string
    if (limits) {
      maxSize = limits.maxSize
      maxSizeLabel = limits.maxSizeLabel
    } else if (isStrictEdit) {
      maxSize = 8 * 1024 * 1024
      maxSizeLabel = "8MB"
    } else if (isGenerate) {
      maxSize = isJimeng ? 15 * 1024 * 1024 : 8 * 1024 * 1024
      maxSizeLabel = isJimeng ? "15MB" : "8MB"
    } else {
      maxSize = 20 * 1024 * 1024
      maxSizeLabel = "20MB"
    }
    if (file.size > maxSize) {
      showFloatingNotice("info", `上传失败：图片文件大小不能超过 ${maxSizeLabel}。`)
      return
    }
    readWorkspaceImage(file)
      .then((image) => {
        if (isLayerSeparation) {
          if (image.width == null || image.height == null) {
            showFloatingNotice("info", "上传失败：无法读取图片尺寸。")
            return
          }
          const dimensionError = studioImageDimensionError(image.width, image.height, { layerSeparation: true })
          if (dimensionError) {
            showFloatingNotice("info", dimensionError)
            return
          }
        } else if (image.width != null && image.height != null) {
          if (image.width > 7500 || image.height > 7500) {
            showFloatingNotice("info", "上传失败：图片最大尺寸不能超过 7500px。")
            return
          }
          const minSide = capability() === "image.cutout" ? 50 : isStrictEdit ? 300 : 0
          if (minSide > 0 && Math.min(image.width, image.height) < minSide) {
            showFloatingNotice("info", `上传失败：图片最小边不能小于 ${minSide}px。`)
            return
          }
        }
        batch(() => {
          setWorkspaceImage(image)
          setWorkspaceUploadRequested(false)
          setSelectedResultId(undefined)
          setSelectedImageId(undefined)
        })
      })
      .catch((error) => {
        showFloatingNotice("error", `上传失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  function deleteWorkspaceImage() {
    // 从文件管理详情页进入编辑器的，关闭时恢复文件管理详情视图
    if (fileManagerDetailView()) {
      batch(() => {
        setWorkspaceImage(undefined)
        setWorkspaceUploadRequested(false)
        setMode("preview")
      })
      return
    }
    batch(() => {
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(true)
      setSelectedResultId(undefined)
      setSelectedImageId(undefined)
    })
  }

  function openEditorEntry(value: StudioCapability) {
    if (recommendationMode.taskBlocked()) return
    const nextMode = workspaceModeForCapability(value)
    if (!nextMode) return
    expansionReview.dismiss()
    batch(() => {
      setCapability(value)
      setPrompt("")
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(true)
      setSelectedResultId(undefined)
      setSelectedImageId(undefined)
      setMode(nextMode)
      if (!showStudioWorkspace()) setStudioWorkspaceOverlayOpen(true)
    })
  }

  async function createStudioEditorEntry(input: {
    sessionID: string
    capability: StudioEditorCapability
    entryID: string
  }) {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
      ...modelsApiHeaders(),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/studio/editor-entries", current.http.url), {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    })
    const bodyText = await response.text()
    if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
  }

  function createEditorEntry(value: StudioCapability) {
    if (recommendationMode.taskBlocked()) return
    const nextMode = workspaceModeForCapability(value)
    if (!nextMode) return
    expansionReview.dismiss()
    const capability = value as StudioEditorCapability
    const label = capabilityLabel(value)
    const entryID = crypto.randomUUID()
    batch(() => {
      setPendingEditorEntries((entries) => [...entries, {
        id: `studio_editor_pending_${entryID}`,
        userText: label,
        assistantText: "点击前往编辑区",
        editCapability: capability,
        editorEntryID: entryID,
        createdAt: Date.now(),
        isLatest: true,
      }])
      setPrompt("")
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(true)
      setSelectedResultId(undefined)
      setSelectedImageId(undefined)
      setMode(nextMode)
    })
    void (async () => {
      try {
        const existingSession = isValidStudioSession(params.id)
        const sessionID = existingSession ? params.id! : await createStudioSession(label)
        if (!sessionID) throw new Error("Unable to create Studio session.")
        if (!existingSession) {
          pendingEditorSessionID = sessionID
          navigate(`/${routeSlug()}/studio/${sessionID}`)
        }
        await createStudioEditorEntry({ sessionID, capability, entryID })
        void loadSessionMessages(sessionID, { reason: "mutation" })
          .catch((error) => { if (!isStudioSnapshotCancelled(error)) console.error("[StudioPage] editor entry reload failed", error) })
      } catch (error) {
        setPendingEditorEntries((entries) => entries.filter((entry) => entry.editorEntryID !== entryID))
        showFloatingNotice("error", `入口消息保存失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })()
  }

  function applyStudioCapability(value: StudioCapability) {
    if (recommendationMode.taskBlocked()) return
    const imageSettings = { ...recommendationSettings.image() }
    return batch(() => {
      const prevCapability = capability()
      const prevSeedreamImage = prevCapability === "image.generate" && styleModelRequiresSeedreamPermission(styleModel())
      const nextSeedreamImage = value === "image.generate" && styleModelRequiresSeedreamPermission(styleModel())
      const currentStyleTemplate = selectedStyleTemplate()
      if (currentStyleTemplate) seedreamAtSnapshot = undefined
      if (value !== "image.generate" && currentStyleTemplate) clearStyleTemplate()
      if (prevSeedreamImage && !nextSeedreamImage && !currentStyleTemplate) {
        seedreamAtSnapshot = { assets: assets(), html: seedreamInputApi.serialize() }
      }
      if (prevCapability === "video.generate" && value !== "video.generate") {
        savedVideoAspectRatio = aspectRatio()
        savedVideoCount = count()
      }
      setCapability(value)
      if (value === "video.generate") {
        setAspectRatio(savedVideoAspectRatio ?? "1:1")
        setCount(savedVideoCount ?? 1)
      }
      if (prevCapability !== "image.generate" && value === "image.generate") {
        setAspectRatio(imageSettings.aspectRatio)
        setCount(imageSettings.count)
        setCustomWidth(imageSettings.customWidth)
        setCustomHeight(imageSettings.customHeight)
        setIsCustomStore(imageSettings.isCustom)
      }
      if (value !== "video.generate") clearVideoFrames()
      if (value === "image.layer-separation") {
        const kept = assets().slice(0, 1)
        const error = kept.map((item) => layerSeparationAssetError(item)).find(Boolean)
        if (kept.length && error) {
          setAssets([])
          showFloatingNotice("info", error)
        } else {
          setAssets(kept)
        }
        setPrompt("")
        // 切换到图层分离时清空自定义尺寸，避免带入其它模式
        setIsCustomStore(false)
        setCustomWidth(0)
        setCustomHeight(0)
      } else if (value !== "image.generate") {
        setAssets([])
        setPrompt("")
        // 切换到非图片生成模式时清空自定义尺寸，避免带入视频/编辑模式
        setIsCustomStore(false)
        setCustomWidth(0)
        setCustomHeight(0)
      }
      if (workspaceModeForCapability(value)) {
        createEditorEntry(value)
        return
      }
      if (nextSeedreamImage && !recommendationActive() && seedreamAtSnapshot && prevCapability !== "image.generate") {
        const snap = seedreamAtSnapshot
        seedreamAtSnapshot = undefined
        setAssets(snap.assets.slice(0, referenceImageLimit(styleModel())))
        seedreamInputApi.restore(snap.html)
      }
      batch(() => {
        setWorkspaceImage(undefined)
        setWorkspaceUploadRequested(false)
        setMode("preview")
      })
    })
  }

  function selectStudioCapability(value: StudioCapability) {
    if (recommendationMode.taskBlocked()) return
    if (value !== "video.generate") {
      pendingVideoFirstFrame = undefined
      applyStudioCapability(value)
      return
    }
    if (!canGenerateVideo()) return
    pendingVideoFirstFrame = undefined
    if (params.id ? videoRiskConfirmedSessionID() === params.id : draftVideoRiskConfirmed()) {
      applyStudioCapability(value)
      return
    }
    setVideoRiskDialogOpen(true)
  }

  function cancelVideoRiskDialog() {
    pendingVideoFirstFrame = undefined
    setVideoRiskDialogOpen(false)
  }

  function applyPendingVideoFirstFrame() {
    const asset = pendingVideoFirstFrame
    if (!asset) return
    if (isVideoFirstLastFrameInput()) setVideoFrames("first", asset)
    else addReferenceAsset(asset).catch((error) => showFloatingNotice("error", `上传失败：${error instanceof Error ? error.message : String(error)}`))
  }

  function confirmVideoRiskDialog() {
    if (recommendationMode.taskBlocked() || !videoRiskDialogOpen()) return
    if (params.id) setVideoRiskConfirmedSessionID(params.id)
    if (!params.id) setDraftVideoRiskConfirmed(true)
    setVideoRiskDialogOpen(false)
    applyStudioCapability("video.generate")
    applyPendingVideoFirstFrame()
    pendingVideoFirstFrame = undefined
  }

  function generateVideoFromSelectedImage() {
    const image = selectedImage()
    if (!image || isVideoMedia(image) || !canGenerateVideo() || recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    const canRestoreReview = expansionReview.capture()
    const canRestoreInput = captureDraft()
    tracker.interaction({
      module: "studio",
      name: "video-generate",
      extend: JSON.stringify({
        aspectRatio: aspectRatio(),
        duration: videoDuration(),
        quality: videoQualityMode(),
        mode: videoFrames.first ? "first_last_frame" : "text",
      }),
    })
    void resolveImageDataUrl(image)
      .then((dataUrl) => {
        if (!canRestore() || !canRestoreReview() || !canRestoreInput()) return
        pendingVideoFirstFrame = {
          id: crypto.randomUUID(),
          name: currentImageLabel(),
          mime: "image/png",
          dataUrl,
        }
        if (!(params.id ? videoRiskConfirmedSessionID() === params.id : draftVideoRiskConfirmed())) {
          setVideoRiskDialogOpen(true)
          return
        }
        applyStudioCapability("video.generate")
        applyPendingVideoFirstFrame()
        pendingVideoFirstFrame = undefined
      })
      .catch((error) => {
        if (!canRestore() || !canRestoreReview()) return
        pendingVideoFirstFrame = undefined
        showFloatingNotice("error", `图片处理失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  /** 新建对话（顶部按钮 / 分组右键菜单 / hint 空白页进入）共用的生成态与草稿复位。 */
  function resetStudioConversationState() {
    setBoardEntry({ tab: "conversation", open: false })
    expansionReview.dismiss()
    pendingVideoFirstFrame = undefined
    seedreamAtSnapshot = undefined
    pendingEditorSessionID = undefined
    pendingGenerationSessionID = undefined
    pendingGenerationCapability = undefined
    pendingRecommendationSessionID = undefined
    generationToken++
    setPendingScrollRequest(undefined)
    setVideoRiskDialogOpen(false)
    setVideoRiskConfirmedSessionID(undefined)
    setDraftVideoRiskConfirmed(false)
    setStatus("idle")
    setPendingResult(undefined)
    setSending(false)
    setPendingEditorEntries([])
    setMode("preview")
    setImageSettingStore("capability", resetStudioConversationCapability(capability()))
    setSelectedStyleTemplate(undefined)
    setStyleTemplateEditorOpen(false)
    setStyleTemplateDescriptionDraft(undefined)
    setRecipeMainPrompt("")
    setRecipeExtraPrompt("")
    setPrompt("")
    setAssets([])
    clearVideoFrames()
  }

  function startNewStudioConversation() {
    tracker.interaction({ module: "studio", name: "new-session" })
    resetStudioConversationState()
    navigate(`/${routeSlug()}/studio?hint=${Date.now()}`)
  }

  function startNewStudioBoard(groupID?: string) {
    setStudioLeftOverlayOpen(false)
    startStudioBoard({
      base: `/${routeSlug()}/studio`,
      directory: projectDir(),
      current: location,
      groupID,
      navigate,
    })
  }

  /** 分组右键「新建对话」：把之后创建的新会话自动归入对应分组（与 design 页
   * 行为一致）。发送消息（createStudioSession）与空白页点击 AI 推荐（推荐
   * 初始化新建的会话）都经过这里；非分组入口的新会话没有 pendingGroup，
   * 正常留在「最近」列表。 */
  function assignSessionToPendingGroup(sessionID: string) {
    const dir = projectDir()
    if (!dir) return
    const pendingGroupId = consumePendingGroup(groupsCtx?.namespace ?? "studio", dir, groupsCtx?.groups ?? [])
    if (!pendingGroupId) return
    const ns = groupsCtx?.namespace ?? "studio"
    const { setMapping } = getMappingStore(ns)
    setMapping(produce((draft) => { draft[sessionID] = { groupId: pendingGroupId, position: 0 } }))
    const groupClient = globalSDK.createClient({ directory: dir })
    void groupClient.sessionGroup.mapSession({ sessionId: sessionID, groupId: pendingGroupId })
    groupsCtx?.expandGroup(pendingGroupId)
  }

  async function createStudioSession(
    title?: string,
    studioMode: "conversation" | "board" = "conversation",
    creationID?: string,
  ) {
    const dir = projectDir()
    if (!dir) return
    const result = await globalSDK.client.session.create({
      directory: dir,
      agent: "octo_studio",
      title: title ? buildStudioDisplayPrompt(title) : undefined,
      studio_mode: studioMode,
      studio_creation_id: creationID,
    })
    const session = result.data as Session | undefined
    if (!session) return
    assignSessionToPendingGroup(session.id)
    return session.id
  }

  function buildStudioThinkingText(input: { capability: StudioCapability; sourceImage?: string }) {
    if (input.capability === "image.upscale") return "好的，我将提升当前图片的清晰度和细节。"
    if (input.capability === "image.cutout") return "好的，我将对当前图片进行抠图。"
    if (input.capability === "image.inpaint") return "好的，我将根据涂抹区域局部重绘当前图片。"
    if (input.capability === "image.outpaint") return "好的，我将扩展当前图片。"
    if (input.capability === "image.layer-separation") return "好的，我将为您进行图层分离。"
    if (input.capability === "video.generate") return "好的，我将为您生成一段视频。"
    if (input.sourceImage) return "好的，我会基于当前画面继续创作。"
    if (input.capability === "image.generate") return "好的，我将为您生成图片。"
    return `好的，我将为您生成${capabilityLabel(input.capability)}。`
  }

  function stringArrayValue(value: unknown) {
    if (!Array.isArray(value)) return []
    return value.filter((item): item is string => typeof item === "string" && item.length > 0)
  }

  function stringRecordValue(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0,
      ),
    )
  }

  function countValue(value: unknown) {
    return value === 1 || value === 2 || value === 3 || value === 4 ? value : undefined
  }

  function aspectRatioValue(value: unknown) {
    return STUDIO_ASPECT_RATIOS.includes(value as StudioAspectRatio) ? value as StudioAspectRatio : undefined
  }

  function videoDurationValue(value: unknown) {
    if (typeof value !== "string") return undefined
    const n = Number(value)
    if (!Number.isInteger(n) || n < 0 || n > 15) return undefined
    return value as StudioVideoDuration
  }

  function videoResolutionValue(value: unknown) {
    if (typeof value !== "string") return undefined
    return STUDIO_VIDEO_RESOLUTION_KEY[value]
  }

  function videoInputModeValue(value: unknown) {
    return value === "multi-reference" || value === "first-last-frame" ? value : undefined
  }

  function dataUrlFromBase64(value?: string) {
    if (!value) return
    return value.startsWith("data:image/") ? value : `data:image/png;base64,${value}`
  }

  function inputRecord(result: StudioGenerationResult) {
    const value = recordValue(result.request, "input")
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    return value as Record<string, unknown>
  }

  function inputExtraRecord(result: StudioGenerationResult) {
    const value = recordValue(inputRecord(result), "extra")
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    return value as Record<string, unknown>
  }

  function templateUsageRecord(result: StudioGenerationResult) {
    const value = recordValue(inputExtraRecord(result), "template")
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    return value as Record<string, unknown>
  }

  function templateUsageID(result: StudioGenerationResult) {
    const value = recordValue(templateUsageRecord(result), "id")
    if (typeof value === "string" && value.trim()) return value.trim()
    if (typeof value === "number") return String(value)
  }

  function templateUsagePromptRecord(result: StudioGenerationResult) {
    const value = recordValue(templateUsageRecord(result), "prompt")
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    return value as Record<string, unknown>
  }

  function styleTemplateDescriptionFromTemplate(template: StudioStyleTemplateListItem, promptRecord?: Record<string, unknown>) {
    if (template.template_type !== "extract_style") return undefined
    const originalDescription = template.style_description as Record<string, string | undefined>
    return {
      overview: stringValue(promptRecord, "overview") ?? originalDescription.overview ?? "",
      ...Object.fromEntries(
        STUDIO_STYLE_TEMPLATE_DESCRIPTION_FIELDS
          .filter((field) => field.id !== "overview" && Object.prototype.hasOwnProperty.call(originalDescription, field.id))
          .map((field) => [
            field.id,
            stringValue(promptRecord, field.id) ?? originalDescription[field.id] ?? "",
          ]),
      ),
    } as StudioTemplateStyleDescription
  }

  function taskRequestRecord(result: StudioGenerationResult) {
    const value = recordValue(recordValue(result.request, "task"), "request")
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    return value as Record<string, unknown>
  }

  function restoredVideoFrames(result: StudioGenerationResult) {
    const input = inputRecord(result)
    const extra = inputExtraRecord(result)
    if (videoInputModeValue(recordValue(extra, "videoInputMode")) === "multi-reference") return {}
    const referenceImages = stringArrayValue(recordValue(input, "referenceImages"))
    const args = recordValue(taskRequestRecord(result), "args")
    const restoredFirstFrame =
      stringValue(extra, "firstFrame") ??
      referenceImages[0] ??
      dataUrlFromBase64(stringValue(args, "image"))
    return {
      first: restoredFirstFrame,
      last:
        stringValue(extra, "lastFrame") ??
        (restoredFirstFrame ? referenceImages[1] : undefined) ??
        dataUrlFromBase64(stringValue(args, "image_tail")),
    }
  }

  function restoreGenerationInput(result: StudioGenerationResult): StudioGenerationOverrides {
    const input = inputRecord(result)
    const extra = inputExtraRecord(result)
    const nextAspectRatio = aspectRatioValue(recordValue(input, "aspectRatio")) ?? result.aspectRatio
    const nextCount = countValue(recordValue(input, "count")) ?? (result.images.length >= 1 && result.images.length <= 4 ? result.images.length as 1 | 2 | 3 | 4 : undefined)
    if (result.capability === "video.generate") {
      const refinedPrompt = stringValue(input, "refinedPrompt")
      const originalPrompt = stringValue(input, "prompt")
      const effectivePrompt = stringValue(input, "effectivePrompt") ?? refinedPrompt ?? result.prompt
      return {
        capability: result.capability,
        prompt: effectivePrompt ?? refinedPrompt ?? originalPrompt ?? result.prompt,
        displayPrompt: STUDIO_REGENERATE_DISPLAY_PROMPT,
        detailPrompt: result.detailPrompt,
        detailTitle: result.detailTitle,
        refinedPrompt,
        effectivePrompt,
        referenceImages: stringArrayValue(recordValue(input, "referenceImages")),
        extra: studioRegenerationExtra(extra),
        videoFrames: restoredVideoFrames(result),
        videoInputMode: videoInputModeValue(recordValue(extra, "videoInputMode")),
        aspectRatio: nextAspectRatio,
        count: nextCount,
        width: result.width,
        height: result.height,
        videoDuration: videoDurationValue(recordValue(extra, "duration")) ?? result.duration,
        videoQualityMode: videoResolutionValue(recordValue(extra, "resolution")) ?? result.videoQualityMode,
        useRestoredInputs: true,
      }
    }
    if (result.capability === "image.layer-separation") {
      const refinedPrompt = stringValue(input, "refinedPrompt")
      const originalPrompt = stringValue(input, "prompt")
      const effectivePrompt = stringValue(input, "effectivePrompt") ?? refinedPrompt ?? result.prompt
      return {
        capability: result.capability,
        prompt: effectivePrompt ?? refinedPrompt ?? originalPrompt ?? result.prompt,
        displayPrompt: STUDIO_REGENERATE_DISPLAY_PROMPT,
        detailPrompt: result.detailPrompt,
        detailTitle: result.detailTitle,
        refinedPrompt,
        effectivePrompt,
        referenceImages: stringArrayValue(recordValue(input, "referenceImages")),
        extra: studioRegenerationExtra(extra),
        styleModel: styleModelId(historicalStudioStyleModel(result)),
        aspectRatio: nextAspectRatio,
        count: 1,
        width: result.width,
        height: result.height,
        useRestoredInputs: true,
      }
    }
    if (result.capability === "image.generate") {
      const refinedPrompt = stringValue(input, "refinedPrompt")
      const originalPrompt = stringValue(input, "prompt")
      const effectivePrompt = stringValue(input, "effectivePrompt") ?? refinedPrompt ?? (result.displayPrompt && result.prompt === result.displayPrompt ? undefined : result.prompt)
      return {
        capability: result.capability,
        prompt: effectivePrompt ?? refinedPrompt ?? originalPrompt ?? result.prompt,
        displayPrompt: STUDIO_REGENERATE_DISPLAY_PROMPT,
        detailPrompt: result.detailPrompt,
        detailTitle: result.detailTitle,
        refinedPrompt,
        effectivePrompt,
        referenceImages: stringArrayValue(recordValue(input, "referenceImages")),
        mentionImages: stringRecordValue(recordValue(extra, "mentionImages")),
        extra: studioRegenerationExtra(extra),
        styleModel: styleModelId(historicalStudioStyleModel(result)),
        aspectRatio: nextAspectRatio,
        count: nextCount,
        width: result.width,
        height: result.height,
        useRestoredInputs: true,
      }
    }
    const refinedPrompt = stringValue(input, "refinedPrompt")
    const originalPrompt = stringValue(input, "prompt")
    const effectivePrompt = stringValue(input, "effectivePrompt") ?? refinedPrompt ?? result.prompt
    return {
      capability: result.capability,
      prompt: effectivePrompt ?? refinedPrompt ?? originalPrompt ?? result.prompt,
      displayPrompt: STUDIO_REGENERATE_DISPLAY_PROMPT,
      detailPrompt: result.detailPrompt,
      detailTitle: result.detailTitle,
      refinedPrompt,
      effectivePrompt,
      sourceImage: stringValue(input, "sourceImage"),
      extra: studioRegenerationExtra(extra),
      aspectRatio: nextAspectRatio,
      count: nextCount,
      width: result.width,
      height: result.height,
      useRestoredInputs: true,
    }
  }

  function restoreGenerationEditDraft(result: StudioGenerationResult) {
    const input = inputRecord(result)
    const extra = inputExtraRecord(result)
    const nextAspectRatio =
      aspectRatioValue(recordValue(input, "aspectRatio")) ??
      (result.aspectRatio === "auto" ? "3:4" : result.aspectRatio)
    const nextCount = countValue(recordValue(input, "count")) ?? (result.images.length >= 1 && result.images.length <= 4 ? result.images.length as 1 | 2 | 3 | 4 : undefined)
    return {
      capability: result.capability,
      prompt: result.detailPrompt !== undefined
        ? result.detailPrompt
        : stringValue(input, "prompt") ?? result.displayPrompt ?? result.prompt,
      mentionImages: stringRecordValue(recordValue(extra, "mentionImages")),
      styleModel: styleModelId(historicalStudioStyleModel(result)),
      aspectRatio: nextAspectRatio,
      count: nextCount,
      width: result.width,
      height: result.height,
      referenceImages: stringArrayValue(recordValue(input, "referenceImages")),
      referenceImageNames: stringArrayValue(recordValue(extra, "referenceImageNames")),
      videoFrames: restoredVideoFrames(result),
      videoInputMode: videoInputModeValue(recordValue(extra, "videoInputMode")),
      videoDuration: videoDurationValue(recordValue(extra, "duration")) ?? result.duration,
      videoQualityMode: videoResolutionValue(recordValue(extra, "resolution")) ?? result.videoQualityMode,
    }
  }

  function canEditGenerationDraft(draft: ReturnType<typeof restoreGenerationEditDraft>) {
    if (draft.capability === "video.generate" && !canGenerateVideo()) {
      showFloatingNotice("info", "暂无视频生成权限：当前账号无法重新编辑该视频生成任务。")
      return false
    }
    if (
      draft.capability === "image.generate" &&
      draft.styleModel &&
      styleModelRequiresSeedreamPermission(draft.styleModel) &&
      !canUseSeedream()
    ) {
      showFloatingNotice("info", "暂无模型使用权限：当前账号无法重新编辑该图片生成任务。")
      return false
    }
    return true
  }

  function showEditDraftSyncedToast() {
    showFloatingNotice("info", "已经同步参数到左侧输入区")
  }

  // 点击「重新编辑」：这条记录是涂鸦编辑发送的，用保存的状态重新打开涂鸦编辑弹框。
  // 保存状态里的原图和上传到画布上的图片可能存成了文件，先读成数据地址（弹框要在这张图上绘制并导出）
  async function reopenDoodleEdit(result: StudioGenerationResult) {
    const state = parseDoodleEditState(recordValue(inputExtraRecord(result), "doodleEditState"))
    if (!state) {
      showFloatingNotice("info", "这条记录没有保存涂鸦编辑的内容，无法重新编辑。")
      return
    }
    const restored = await resolveDoodleEditStateImages(state, resolveImageUrlDataUrl).catch((error: unknown) => {
      showFloatingNotice("error", sessionErrorMessage(error, "无法恢复涂鸦编辑的内容"))
      return undefined
    })
    if (!restored) return
    setDoodleEditInitialImages(undefined)
    setDoodleEditRestore(restored)
    setDoodleEditAsset({ id: crypto.randomUUID(), name: "doodle-edit", mime: restored.image.slice(5, restored.image.indexOf(";")), dataUrl: restored.image })
  }

  async function studioAssetFromImageUrl(url: string, name: string): Promise<StudioAsset> {
    const dataUrl = await resolveImageUrlDataUrl(url)
    const asset = {
      id: crypto.randomUUID(),
      name,
      mime: "image/png",
      dataUrl,
    }
    const dimensions = await readStudioAssetDimensions(asset).catch(() => undefined)
    return dimensions ? { ...asset, ...dimensions } : asset
  }

  async function restoredImageAssets(referenceImages: string[], names: string[], limit: number) {
    return (await Promise.all(referenceImages.slice(0, limit).map((referenceImage, index) =>
      studioAssetFromImageUrl(referenceImage, names[index] ?? `reference-${index + 1}.png`).catch((error) => {
        console.warn("[StudioPage] restore edit draft reference image failed", error)
        return undefined
      })
    ))).filter((asset): asset is StudioAsset => Boolean(asset))
  }

  async function restoredVideoFrameAssets(frames: { first?: string; last?: string }) {
    const first = frames.first
      ? await studioAssetFromImageUrl(frames.first, "first-frame.png").catch((error) => {
          console.warn("[StudioPage] restore edit draft first frame failed", error)
          return undefined
        })
      : undefined
    const last = frames.last
      ? await studioAssetFromImageUrl(frames.last, "last-frame.png").catch((error) => {
          console.warn("[StudioPage] restore edit draft last frame failed", error)
          return undefined
        })
      : undefined
    return { first, last }
  }

  function templateReferenceRestoreLimit(template: StudioStyleTemplateListItem, targetModel: string) {
    if (template.reference_image_setting === "not_supported") return 0
    return Math.min(referenceImageLimit(targetModel), template.reference_image_count)
  }

  function templateFixedReferenceImageUrls(template: StudioStyleTemplateListItem) {
    if (template.template_type !== "preset_recipe") return []
    return (template.fixed_reference_images ?? []).map((item) => item.url).filter((url): url is string => Boolean(url))
  }

  function templateRestorableUserReferences(template: StudioStyleTemplateListItem, draft: ReturnType<typeof restoreGenerationEditDraft>) {
    const fixedCount = templateFixedReferenceImageUrls(template).length
    if (!fixedCount) {
      return {
        images: draft.referenceImages,
        names: draft.referenceImageNames,
      }
    }
    const userReferenceCount = Math.max(0, draft.referenceImages.length - fixedCount)
    return {
      images: draft.referenceImages.slice(0, userReferenceCount),
      names: draft.referenceImageNames.slice(0, userReferenceCount),
    }
  }

  async function editTemplateGenerationDraft(
    result: StudioGenerationResult,
    draft: ReturnType<typeof restoreGenerationEditDraft>,
    templateID: string,
  ) {
    if (recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    const canRestoreDraft = captureDraft()
    const canRestoreReview = expansionReview.capture()
    const template = await getStudioStyleTemplate(templateID).catch((error) => {
      console.warn("[StudioPage] restore template generation draft failed", error)
      showFloatingNotice("info", "模板不存在或已不可用，无法重新编辑该模板任务。")
      return undefined
    })
    if (!template || !canRestore() || !canRestoreReview() || !canRestoreDraft()) return

    const targetModel = styleTemplateTargetModel(canUseSeedream(), draft.styleModel ?? styleModel())
    if (!targetModel) {
      showFloatingNotice("info", "当前模型已下架不可用，请选择其他模型。")
      return
    }
    const templatePrompt = templateUsagePromptRecord(result)
    const restorableReferences = templateRestorableUserReferences(template, draft)
    const restoredAssets = await restoredImageAssets(
      restorableReferences.images,
      restorableReferences.names,
      templateReferenceRestoreLimit(template, targetModel),
    )
    if (!canRestore() || !canRestoreReview() || !canRestoreDraft()) return

    expansionReview.dismiss()
    const canRestoreMentions = expansionReview.capture()
    batch(() => {
      setOpenMenu(null)
      setMode("preview")
      setStudioWorkspaceOverlayOpen(false)
      setCapability("image.generate")
      setSelectedStyleTemplate(template)
      setStyleTemplateEditorOpen(false)
      setStyleTemplateDescriptionDraft(styleTemplateDescriptionFromTemplate(template, templatePrompt))
      setStyleModel(targetModel)
      setAspectRatio(draft.aspectRatio)
      if (draft.count) setCount(draft.count)
      if (draft.width) setCustomWidth(draft.width)
      if (draft.height) setCustomHeight(draft.height)
      setIsCustomStore(Boolean(draft.width && draft.height))
      clearVideoFrames()
      setAssets(restoredAssets)
      if (template.prompt_setting === "not_supported") {
        setPrompt("")
        setRecipeMainPrompt("")
        setRecipeExtraPrompt("")
      } else if (template.template_type === "preset_recipe") {
        setPrompt("")
        setRecipeMainPrompt(stringValue(templatePrompt, "mainPrompt") ?? "")
        setRecipeExtraPrompt(stringValue(templatePrompt, "extraPrompt") ?? "")
      } else {
        setPrompt(stringValue(templatePrompt, "custom") ?? "")
        setRecipeMainPrompt("")
        setRecipeExtraPrompt("")
      }
    })
    const canRestoreInput = captureDraft()
    if (template.prompt_setting !== "not_supported" && Object.keys(draft.mentionImages).length) {
      queueMicrotask(() => {
        if (!canRestore() || !canRestoreMentions() || !canRestoreInput()) return
        if (template.template_type === "preset_recipe") {
          seedreamInputApi.restore(
            buildStudioMentionHTML(stringValue(templatePrompt, "mainPrompt") ?? "", draft.mentionImages),
            "recipeMain",
          )
          seedreamInputApi.restore(
            buildStudioMentionHTML(stringValue(templatePrompt, "extraPrompt") ?? "", draft.mentionImages),
            "recipeExtra",
          )
          return
        }
        seedreamInputApi.restore(
          buildStudioMentionHTML(stringValue(templatePrompt, "custom") ?? "", draft.mentionImages),
          "prompt",
        )
      })
    }
    tracker.interaction({
      module: "studio",
      name: "edit-generation-template-draft",
      extend: JSON.stringify({
        templateID,
        templateType: template.template_type,
        aspectRatio: result.aspectRatio,
        count: result.images.length,
        hasReferenceImage: draft.referenceImages.length > 0,
      }),
    })
    showEditDraftSyncedToast()
  }

  async function editGenerationDraft(result: StudioGenerationResult) {
    if (!checkGenerationModelAvailable(result)) return
    if (recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    if (result.capability !== "image.generate" && result.capability !== "video.generate") return
    const draft = restoreGenerationEditDraft(result)
    // 涂鸦编辑发送的记录：重新打开涂鸦编辑弹框，恢复成发送前的状态（不恢复到左侧输入区）
    if (result.capability === "image.generate" && recordValue(inputExtraRecord(result), "doodleEdit") === true) {
      if (!canEditGenerationDraft(draft) || !canRestore()) return
      await reopenDoodleEdit(result)
      return
    }
    if (!canEditGenerationDraft(draft)) return
    setDraftAction("revision", (value) => value + 1)
    const canExitAndRestore = captureDraft()
    if (draft.capability === "image.generate") {
      const exited = await recommendation.exitForDraftRestore().then(() => true, (error: unknown) => {
        showFloatingNotice("info", error instanceof Error ? error.message : "退出推荐尚未确认，请重试。")
        return false
      })
      if (!exited || !canRestore() || !canExitAndRestore()) return
    }
    const templateID = result.capability === "image.generate" ? templateUsageID(result) : undefined
    if (templateID) {
      await editTemplateGenerationDraft(result, draft, templateID)
      return
    }
    expansionReview.dismiss()
    const canRestoreReview = expansionReview.capture()
    const canRestoreInput = captureDraft()
    const restored = await restoreStudioDraft({
      prepare: async () => {
        if (draft.capability === "image.generate") return {
          capability: "image.generate" as const,
          assets: await restoredImageAssets(draft.referenceImages, draft.referenceImageNames, referenceImageLimit(draft.styleModel ?? styleModel())),
        }
        return {
          capability: "video.generate" as const,
          frames: await restoredVideoFrameAssets(draft.videoFrames),
          inputMode: draft.videoInputMode === "multi-reference" ? "multi-reference" as const : "first-last-frame" as const,
          assets: draft.videoInputMode === "multi-reference" ? await restoredImageAssets(draft.referenceImages, [], 4) : [],
        }
      },
      valid: () => canRestore() && canRestoreReview() && canRestoreInput(),
      apply: (prepared) => {
        setOpenMenu(null)
        setMode("preview")
        setStudioWorkspaceOverlayOpen(false)
        clearStyleTemplate()
        setCapability(prepared.capability)
        setPrompt(draft.prompt)
        setAspectRatio(draft.aspectRatio)
        if (draft.count) setCount(draft.count)
        setCustomWidth(draft.width ?? 0)
        setCustomHeight(draft.height ?? 0)
        setIsCustomStore(Boolean(draft.width && draft.height))
        if (prepared.capability === "image.generate") {
          if (draft.styleModel) setStyleModel(draft.styleModel)
          clearVideoFrames()
          setAssets(prepared.assets)
          return
        }
        setAssets([])
        if (draft.videoDuration) setVideoDuration(draft.videoDuration)
        if (draft.videoQualityMode) setVideoQualityMode(draft.videoQualityMode)
        if (prepared.inputMode === "multi-reference") {
          setVideoInputMode("multi-reference")
          setAssets(prepared.assets)
          return
        }
        setVideoInputMode("first-last-frame")
        replaceVideoFrames(prepared.frames)
      },
      afterApply: () => {
        if (draft.capability === "image.generate" && Object.keys(draft.mentionImages).length)
          seedreamInputApi.restore(buildStudioMentionHTML(draft.prompt, draft.mentionImages))
      },
    })
    if (!restored) return
    tracker.interaction({
      module: "studio",
      name: "edit-generation-draft",
      extend: JSON.stringify({
        capability: result.capability,
        aspectRatio: result.aspectRatio,
        count: result.images.length,
        hasReferenceImage: draft.referenceImages.length > 0 || Boolean(draft.videoFrames.first || draft.videoFrames.last),
      }),
    })
    showEditDraftSyncedToast()
  }

  async function createStudioGeneration(input: {
    sessionID: string
    text: string
    displayPrompt?: string
    detailPrompt?: string
    detailTitle?: string
    initialSessionTitle?: string
    shouldSetSessionTitle?: boolean
    capability: StudioCapability
    styleModel?: string
    aspectRatio?: StudioLayerSeparationAspectRatio
    width?: number
    height?: number
    count?: 1 | 2 | 3 | 4
    referenceImages?: string[]
    sourceImage?: string
    refinedPrompt?: string
    effectivePrompt?: string
    extra?: Record<string, unknown>
  }, signal?: AbortSignal) {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
      ...modelsApiHeaders(),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const controller = new AbortController()
    const abortSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    const timeout = setTimeout(() => controller.abort(), STUDIO_GENERATION_CREATE_TIMEOUT_MS)
    const response = await fetch(new URL("/studio/generations", current.http.url), {
      method: "POST",
      headers,
      signal: abortSignal,
      body: JSON.stringify({
        sessionID: input.sessionID,
        capability: input.capability,
        prompt: input.text,
        displayPrompt: input.displayPrompt,
        detailPrompt: input.detailPrompt,
        detailTitle: input.detailTitle,
        initialSessionTitle: input.initialSessionTitle,
        shouldSetSessionTitle: input.shouldSetSessionTitle,
        refinedPrompt: input.refinedPrompt,
        effectivePrompt: input.effectivePrompt,
        promptRefineModels: models
          .list()
          .filter((model) =>
            models.visible({
              providerID: model.provider.id,
              modelID: model.id,
            }),
          )
          .map((model) => ({
            providerID: model.provider.id,
            modelID: model.id,
          })),
        styleModel: input.capability === "image.generate" || input.capability === "image.layer-separation"
          ? input.styleModel ?? (input.capability === "image.layer-separation" ? DOODLE_EDIT_STYLE_MODEL : styleModel())
          : undefined,
        aspectRatio: (input.width && input.height)
          ? undefined
          : input.capability === "image.layer-separation"
            ? input.aspectRatio ?? "auto"
            : input.capability === "image.generate" || input.capability === "video.generate"
              ? input.aspectRatio ?? aspectRatio()
              : input.aspectRatio,
        count: input.capability === "image.layer-separation"
          ? 1
          : input.capability === "image.generate" || input.capability === "video.generate" ? input.count ?? count() : undefined,
        isCustom: Boolean(input.width && input.height),
        ...(input.width && input.height ? { target_size: { width: input.width, height: input.height } } : {}),
        imageTool: input.capability === "image.layer-separation" ? "internel" : imageTool(),
        referenceImages: input.referenceImages ?? [],
        sourceImage: input.sourceImage,
        extra: {
          ...input.extra,
          userIdx: uiplusUserAccount(),
        },
      }),
    }).finally(() => clearTimeout(timeout))
    const bodyText = await response.text()
    if (!response.ok) {
      throw new Error(formatStudioGenerationError(response, bodyText))
    }
    return JSON.parse(bodyText) as StudioGenerationResult
  }

  async function generatePromptFromReferenceImage(base64img: string, signal?: AbortSignal) {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/studio/prompt-gen", current.http.url), {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({ base64img }),
    })
    const bodyText = await response.text()
    if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
    const result = JSON.parse(bodyText) as StudioPromptGenResponse
    if (result.resp_code !== 200) throw new Error(result.resp_msg?.trim() || "提示词生成失败")
    const zh = result.result?.zh?.trim()
    if (!zh) throw new Error("提示词生成结果为空")
    return zh
  }

  // 涂鸦编辑的主体识别：让后端把图片拆成一个个主体（图层），返回各个主体和它们在图上的位置（归一化坐标 0~1000）
  async function recognizeDoodleSubjects(input: { image: string; resolution: string }): Promise<DoodleLayer[]> {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/studio/layer-decompose", current.http.url), {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    })
    const bodyText = await response.text()
    if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
    const result = JSON.parse(bodyText) as { layers?: { image?: string; name?: string; description?: string; boundingBox?: { normalized?: number[] } }[] }
    return (result.layers ?? []).flatMap((layer) => {
      const normalized = layer.boundingBox?.normalized
      // 没有图片或位置不完整的图层不能用
      if (!layer.image || !normalized || normalized.length !== 4) return []
      return [{ image: layer.image, name: layer.name, description: layer.description, bbox: normalized as DoodleLayer["bbox"] }]
    })
  }

  async function generateStyleDescription(
    input: StudioStyleDescriptionGenerateInput,
    handlers: StudioStyleDescriptionGenerateHandlers,
  ) {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/studio/style-description-gen", current.http.url), {
      method: "POST",
      headers,
      signal: handlers.signal,
      body: JSON.stringify(input),
    })
    if (!response.ok) throw new Error(formatStudioGenerationError(response, await response.text()))
    if (!response.body) throw new Error("风格描述生成结果为空")
    await readStudioStyleDescriptionStream(response.body, handlers)
  }

  async function publishStudioTemplate(input: StudioTemplatePublishInput) {
    const current = server.current
    if (!current) throw new Error(STUDIO_TEMPLATE_SAVE_ERROR)
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/studio/template-publish", current.http.url), {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...input,
        creator_user_id: input.creator_user_id || uiplusUserAccount(),
      }),
    }).catch(() => {
      throw new Error(STUDIO_TEMPLATE_SAVE_ERROR)
    })
    const bodyText = await response.text().catch(() => "")
    if (!response.ok) throw new Error(studioTemplateSaveErrorMessage(bodyText))
    showFloatingNotice("success", "图片模板创建成功")
    closeTemplateCreator(templateCreateWorkspaceKey)
  }

  async function saveStudioStyleTemplate(templateID: number, input: StudioTemplatePublishInput) {
    const current = server.current
    if (!current) throw new Error(STUDIO_TEMPLATE_SAVE_ERROR)
    const userID = uiplusUserAccount() ?? ""
    const url = new URL(`/studio/template-update/${encodeURIComponent(templateID)}`, current.http.url)
    url.searchParams.set("user_id", userID)
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        ...input,
        idx: templateID,
        creator_user_id: input.creator_user_id || userID,
      }),
    }).catch(() => {
      throw new Error(STUDIO_TEMPLATE_SAVE_ERROR)
    })
    const bodyText = await response.text().catch(() => "")
    if (!response.ok) throw new Error(studioTemplateSaveErrorMessage(bodyText))
    showFloatingNotice("success", "模板保存成功")
    setStyleTemplateListRevision((value) => value + 1)
    closeTemplateCreator(templateEditWorkspaceKey(templateID))
  }

  function cancelStyleTemplateDelete() {
    if (templateDeleting()) return
    setPendingDeleteTemplate(undefined)
  }

  function requestStyleTemplateDelete(template: StudioStyleTemplateListItem) {
    if (editingStyleTemplateIDs().includes(template.idx)) return
    setPendingDeleteTemplate(template)
  }

  async function confirmStyleTemplateDelete() {
    const template = pendingDeleteTemplate()
    const current = server.current
    if (!template || templateDeleting()) return
    if (editingStyleTemplateIDs().includes(template.idx)) {
      setPendingDeleteTemplate(undefined)
      return
    }
    if (!current) {
      showFloatingNotice("error", "No active server.")
      return
    }
    const url = new URL(`/studio/template-delete/${encodeURIComponent(template.idx)}`, current.http.url)
    url.searchParams.set("user_id", uiplusUserAccount() ?? "")
    const headers: Record<string, string> = {
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    setTemplateDeleting(true)
    try {
      const response = await fetch(url, { method: "DELETE", headers })
      const bodyText = await response.text()
      if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
      if (bodyText.trim()) JSON.parse(bodyText) as unknown
      batch(() => {
        setPendingDeleteTemplate(undefined)
        setStyleTemplateListRevision((value) => value + 1)
        if (selectedStyleTemplate()?.idx === template.idx) clearStyleTemplate()
      })
      showFloatingNotice("success", "模板删除成功")
    } catch (error) {
      showFloatingNotice("error", error instanceof Error ? error.message : String(error))
    } finally {
      setTemplateDeleting(false)
    }
  }

  async function listStudioStyleTemplates(input: StudioStyleTemplateListInput): Promise<StudioStyleTemplateListResult> {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const url = new URL("/studio/template-list", current.http.url)
    url.searchParams.set("user_id", uiplusUserAccount() ?? "")
    url.searchParams.set("only_public", String(input.only_public))
    url.searchParams.set("page", String(input.page))
    url.searchParams.set("page_size", String(input.page_size))
    const headers: Record<string, string> = {
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(url, {
      method: "GET",
      headers,
    })
    const bodyText = await response.text()
    if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
    return JSON.parse(bodyText) as StudioStyleTemplateListResult
  }

  async function getStudioStyleTemplate(templateID: string | number): Promise<StudioStyleTemplateListItem> {
    const current = server.current
    if (!current) throw new Error(STUDIO_TEMPLATE_READ_ERROR)
    const url = new URL(`/studio/template-detail/${encodeURIComponent(templateID)}`, current.http.url)
    url.searchParams.set("user_id", uiplusUserAccount() ?? "")
    const headers: Record<string, string> = {
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(url, {
      method: "GET",
      headers,
    }).catch(() => {
      throw new Error(STUDIO_TEMPLATE_READ_ERROR)
    })
    const bodyText = await response.text().catch(() => "")
    if (!response.ok) throw new Error(studioTemplateReadErrorMessage(bodyText))
    const template = (() => {
      try {
        return JSON.parse(bodyText) as StudioStyleTemplateListItem
      } catch {
        return undefined
      }
    })()
    if (!template) throw new Error(STUDIO_TEMPLATE_READ_ERROR)
    return template
  }

  async function searchStudioTemplateUsers(input: StudioTemplateUserSearchInput): Promise<StudioTemplateVisibleUser[]> {
    if (!input.query.trim()) return []
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/studio/template-user-search", current.http.url), {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: input.query.trim(),
        size: input.size,
      }),
    })
    const bodyText = await response.text()
    if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
    return JSON.parse(bodyText) as StudioTemplateVisibleUser[]
  }

  async function handleReversePrompt() {
    const asset = assets()[0]
    if (!asset) {
      showFloatingNotice("info", "请先上传参考图")
      return
    }
    if (reversePromptRunning) return

    tracker.interaction({ module: "studio", name: "reverse-prompt-click" })
    reversePromptRunning = true
    const controller = new AbortController()
    reversePromptController = controller
    const dismissNotice = showFloatingNotice({
      type: "info",
      message: "提示词正在生成中",
      icon: "loading",
      duration: 0,
      action: {
        label: "取消",
        onClick: () => {
          reversePromptController?.abort()
          reversePromptRunning = false
          dismissNotice()
        },
      },
    })

    try {
      const zh = await generatePromptFromReferenceImage(asset.dataUrl, controller.signal)
      if (controller.signal.aborted || !reversePromptRunning) return
      setPrompt(zh)
      dismissNotice()
      showFloatingNotice("success", "反推结果已置入画板")
    } catch (error) {
      if (controller.signal.aborted || !reversePromptRunning) return
      dismissNotice()
      showFloatingNotice("error", error instanceof Error ? error.message : String(error))
    } finally {
      if (reversePromptController === controller) reversePromptController = undefined
      if (!controller.signal.aborted) reversePromptRunning = false
    }
  }

  function studioImageDataUrlPayload(value: string) {
    const match = value.match(/^data:([^;,]+);base64,(.*)$/)
    return {
      mime: match?.[1] ?? "image/png",
      content: match?.[2] ?? value,
    }
  }

  function studioImageExtension(mime: string) {
    if (mime === "image/jpeg") return "jpg"
    if (mime === "image/webp") return "webp"
    return "png"
  }

  async function persistStudioImage(input: {
    sessionID: string
    role: string
    dataUrl: string
  }) {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const payload = studioImageDataUrlPayload(input.dataUrl)
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL("/artifact/upload", current.http.url), {
      method: "POST",
      headers,
      body: JSON.stringify({
        sessionId: input.sessionID,
        filename: `${input.role}-${crypto.randomUUID()}.${studioImageExtension(payload.mime)}`,
        content: payload.content,
      }),
    })
    if (!response.ok) throw new Error(`Failed to persist Studio image: ${response.statusText}`)
    return response.json() as Promise<{ path: string }>
  }

  // 涂鸦编辑保存的状态里的图片（原图、上传到画布上的图片）存成文件，其余内容原样保留。
  // 没有保存状态或者数据不完整时（读不出原图）不返回
  async function persistDoodleEditState(value: unknown, persist: (value: string | undefined, role: string) => Promise<string | undefined>) {
    const state = parseDoodleEditState(value)
    if (!state) return
    return {
      ...state,
      image: await persist(state.image, "doodle-source"),
      elements: await Promise.all(
        state.elements.map(async (element) =>
          element.type === "image" ? { ...element, src: (await persist(element.src, "doodle-upload")) ?? element.src } : element,
        ),
      ),
    }
  }

  async function persistStudioGenerationMedia(input: {
    sessionID: string
    referenceImages: string[]
    sourceImage?: string
    extra?: Record<string, unknown>
  }) {
    const persisted = new Map<string, string>()
    const persist = async (value: string | undefined, role: string) => {
      if (!value?.startsWith("data:image/")) return value
      const existing = persisted.get(value)
      if (existing) return existing
      const uploaded = await persistStudioImage({
        sessionID: input.sessionID,
        role,
        dataUrl: value,
      })
      persisted.set(value, uploaded.path)
      return uploaded.path
    }
    const referenceImages = await Promise.all(
      input.referenceImages.map((item, index) => persist(item, `reference-${index + 1}`)),
    )
    const firstFrame = typeof input.extra?.firstFrame === "string"
      ? await persist(input.extra.firstFrame, "first-frame")
      : input.extra?.firstFrame
    const lastFrame = typeof input.extra?.lastFrame === "string"
      ? await persist(input.extra.lastFrame, "last-frame")
      : input.extra?.lastFrame
    const compositeImage = typeof input.extra?.compositeImage === "string"
      ? await persist(input.extra.compositeImage, "inpaint-composite")
      : input.extra?.compositeImage
    // 涂鸦编辑保存的状态：其中的原图和上传到画布上的图片也存成文件，其余内容（涂鸦、主体物的范围、输入框内容等）原样保存
    const doodleEditState = await persistDoodleEditState(input.extra?.doodleEditState, persist)
    // 涂鸦编辑里主体物的缩略图（extra.mentionImages，@主体N 对应的图片）：发送前存成文件，记录里只保留文件路径。
    // 生成记录会随后续对话一并发给大模型，不能带着大段的图片数据；气泡里的标记按文件路径显示图片
    const mentionImages =
      input.extra?.doodleEdit === true ? await persistStudioMentionImages(stringRecordValue(input.extra.mentionImages), persist) : undefined
    return {
      referenceImages: referenceImages.filter((item): item is string => Boolean(item)),
      sourceImage: await persist(input.sourceImage, "source"),
      extra: {
        ...(input.extra ?? {}),
        ...(typeof firstFrame === "string" ? { firstFrame } : {}),
        ...(typeof lastFrame === "string" ? { lastFrame } : {}),
        ...(typeof compositeImage === "string" ? { compositeImage } : {}),
        ...(doodleEditState ? { doodleEditState } : {}),
        ...(mentionImages ? { mentionImages } : {}),
      },
    }
  }

  async function getStudioGeneration(id: string, signal?: AbortSignal) {
    const current = server.current
    if (!current) throw new Error("No active server.")
    const headers: Record<string, string> = {
      ...directoryHeader(projectDir()),
    }
    if (current.http.password) {
      headers.Authorization = `Basic ${authTokenFromCredentials({
        username: current.http.username,
        password: current.http.password,
      })}`
    }
    const response = await fetch(new URL(`/studio/generations/${encodeURIComponent(id)}`, current.http.url), {
      headers,
      signal,
    })
    const bodyText = await response.text()
    if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
    return JSON.parse(bodyText) as StudioGenerationResult
  }

  async function cancelStudioGeneration(id: string) {
    if (cancellingGenerationIDs().has(id)) return
    tracker.interaction({ module: "studio", name: "stop-generation" })
    const current = server.current
    if (!current) {
      console.error("[StudioPage] cancel generation failed", new Error("No active server."))
      return
    }
    // 立即阻止轮询并更新 UI，让停止/发送按钮同步切换，不等 API 返回
    terminatedGenerationIDs.add(id)
    generationToken++
    const fallback = pendingResult()
    if (fallback?.id === id) {
      setPendingResult(undefined)
      setStatus("idle")
    }
    setCancellingGenerationIDs((ids) => new Set([...ids, id]))
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...directoryHeader(projectDir()),
      }
      if (current.http.password) {
        headers.Authorization = `Basic ${authTokenFromCredentials({
          username: current.http.username,
          password: current.http.password,
        })}`
      }
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), STUDIO_GENERATION_CANCEL_TIMEOUT_MS)
      const response = await fetch(
        new URL(`/studio/generations/${encodeURIComponent(id)}/cancel`, current.http.url),
        { method: "POST", headers, signal: controller.signal },
      ).finally(() => clearTimeout(timeout))
      const bodyText = await response.text()
      if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
      const generation = JSON.parse(bodyText) as StudioGenerationResult
      // API 成功 — UI 已在上面立即更新
      const sessionID = generation.sessionID ?? params.id
      if (sessionID) {
        void loadSessionMessages(sessionID, { reason: "mutation" }).catch((error) => {
          if (isStudioSnapshotCancelled(error)) return
          console.error("[StudioPage] cancelled session load failed", error)
        })
      }
    } catch (error) {
      console.error("[StudioPage] cancel generation failed", error)
      // API 失败 — 回滚状态，允许轮询重新接管
      terminatedGenerationIDs.delete(id)
      if (fallback?.id === id) {
        setPendingResult(fallback)
        setStatus(fallback.status)
      }
    } finally {
      setCancellingGenerationIDs((ids) => new Set([...ids].filter((generationID) => generationID !== id)))
    }
  }

  async function rebootStudioGeneration(result: StudioGenerationResult) {
    if (!checkGenerationModelAvailable(result)) return
    const id = result.id
    if (rebootingGenerationIDs().has(id) || recommendationMode.taskBlocked()) return
    const current = server.current
    if (!current) {
      showFloatingNotice("error", "重新生成失败：No active server.")
      return
    }
    expansionReview.dismiss()
    setRebootingGenerationIDs((ids) => new Set([...ids, id]))
    setStudioWorkspaceOverlayOpen(false)
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...directoryHeader(projectDir()),
      }
      if (current.http.password) {
        headers.Authorization = `Basic ${authTokenFromCredentials({
          username: current.http.username,
          password: current.http.password,
        })}`
      }
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), STUDIO_GENERATION_REBOOT_TIMEOUT_MS)
      const response = await fetch(
        new URL(`/studio/generations/${encodeURIComponent(id)}/reboot`, current.http.url),
        { method: "POST", headers, signal: controller.signal },
      ).finally(() => clearTimeout(timeout))
      const bodyText = await response.text()
      if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
      const generation = JSON.parse(bodyText) as StudioGenerationResult
      terminatedGenerationIDs.delete(id)
      setPendingResult((current) => ({
        ...generation,
        sessionID: current?.sessionID ?? generation.sessionID ?? params.id,
        displayPrompt: current?.id === generation.id ? current.displayPrompt ?? generation.displayPrompt : generation.displayPrompt,
        sourceImage: current?.id === generation.id ? current.sourceImage : undefined,
        inputImages: current?.id === generation.id ? current.inputImages : undefined,
        mentionImages: current?.id === generation.id ? current.mentionImages : undefined,
        displayTurnID: current?.id === generation.id ? current.displayTurnID : undefined,
        // Preserve custom size fields from current state — API response may not include them
        ...(current?.isCustom ? { isCustom: current.isCustom } : {}),
        ...(current?.width ? { width: current.width } : {}),
        ...(current?.height ? { height: current.height } : {}),
      }))
      setStatus(generation.status)
      const sessionID = generation.sessionID ?? params.id
      if (sessionID) {
        void loadSessionMessages(sessionID, { reason: "mutation" }).catch((error) => {
          if (isStudioSnapshotCancelled(error)) return
          console.error("[StudioPage] rebooted session load failed", error)
        })
      }
    } catch (error) {
      showFloatingNotice("error", `重新生成失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setRebootingGenerationIDs((ids) => new Set([...ids].filter((generationID) => generationID !== id)))
    }
  }

  function applyRefreshedStudioGeneration(generation: StudioGenerationResult) {
    setPendingResult((existing) => ({
      ...generation,
      sessionID: existing?.sessionID ?? generation.sessionID ?? params.id,
      displayPrompt: existing?.id === generation.id
        ? existing.displayPrompt ?? generation.displayPrompt
        : generation.displayPrompt,
      sourceImage: existing?.id === generation.id ? existing.sourceImage : undefined,
      inputImages: existing?.id === generation.id ? existing.inputImages : undefined,
      mentionImages: existing?.id === generation.id ? existing.mentionImages : undefined,
      displayTurnID: existing?.id === generation.id ? existing.displayTurnID : undefined,
      ...(existing?.isCustom ? { isCustom: existing.isCustom } : {}),
      ...(existing?.width ? { width: existing.width } : {}),
      ...(existing?.height ? { height: existing.height } : {}),
    }))
    setStatus(generation.status)
    const sessionID = generation.sessionID ?? params.id
    if (!sessionID) return
    void loadSessionMessages(sessionID, { reason: "mutation" }).catch((error) => {
      if (isStudioSnapshotCancelled(error)) return
      console.error("[StudioPage] refreshed session load failed", error)
    })
    if (
      generation.status === "succeeded" &&
      (hasStudioGenerationOutput(generation) || generation.capability === "image.layer-separation")
    ) {
      setResultSessionThumbnail(sessionID, generation, pendingInputOriginal(generation))
    }
  }

  async function refreshStudioGeneration(id: string) {
    if (refreshingGenerationIDs().has(id) || recommendationMode.taskBlocked()) return
    const current = server.current
    if (!current) {
      showFloatingNotice("error", "任务状态查询失败，请稍后重试")
      return
    }
    setRefreshingGenerationIDs((ids) => new Set([...ids, id]))
    setStudioWorkspaceOverlayOpen(false)
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...directoryHeader(projectDir()),
      }
      if (current.http.password) {
        headers.Authorization = `Basic ${authTokenFromCredentials({
          username: current.http.username,
          password: current.http.password,
        })}`
      }
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), STUDIO_GENERATION_REFRESH_TIMEOUT_MS)
      const response = await fetch(
        new URL(`/studio/generations/${encodeURIComponent(id)}/refresh`, current.http.url),
        { method: "POST", headers, signal: controller.signal },
      ).finally(() => clearTimeout(timeout))
      const bodyText = await response.text()
      if (!response.ok) throw new Error(formatStudioGenerationError(response, bodyText))
      applyRefreshedStudioGeneration(JSON.parse(bodyText) as StudioGenerationResult)
    } catch (error) {
      console.error("[StudioPage] refresh generation failed", error)
      try {
        const generation = await getStudioGeneration(id)
        applyRefreshedStudioGeneration(generation)
        if (generation.status !== "abnormal") return
      } catch (reconcileError) {
        console.error("[StudioPage] refresh generation reconciliation failed", reconcileError)
      }
      showFloatingNotice("error", "任务状态查询失败，请稍后重试")
    } finally {
      setRefreshingGenerationIDs((ids) => new Set([...ids].filter((generationID) => generationID !== id)))
    }
  }

  function isStudioGenerationID(id: string) {
    return id.startsWith("studio_gen")
  }

  async function runGeneration(overrides?: StudioGenerationOverrides) {
    const consumesInput = overrides?.inputPolicy ? overrides.inputPolicy === "consume" : !overrides?.useRestoredInputs
    const nextCapability = overrides?.capability ?? capability()
    const nextStyleModel = nextCapability === "image.layer-separation"
      ? DOODLE_EDIT_STYLE_MODEL
      : overrides?.styleModel ?? styleModel()
    const unavailableModelMessage =
      (nextCapability === "image.generate" || nextCapability === "image.layer-separation") &&
      studioModelUnavailableMessage(nextStyleModel)
    if (unavailableModelMessage) {
      showFloatingNotice("info", unavailableModelMessage)
      return
    }
    const nextAspectRatio = nextCapability === "image.layer-separation"
      ? overrides?.aspectRatio ?? matchStudioLayerSeparationAspectRatio(assets()[0]?.width, assets()[0]?.height)
      : overrides?.aspectRatio ?? aspectRatio()
    const nextWidth = overrides?.width ?? customWidth()
    const nextHeight = overrides?.height ?? customHeight()
    const nextIsCustom = nextCapability === "image.layer-separation"
      ? false
      : overrides ? Boolean(overrides.width && overrides.height) : isCustomStore() && nextWidth > 0 && nextHeight > 0
    if (nextCapability === "image.generate" && nextIsCustom && !isStudioCustomSizeValid(nextStyleModel, nextWidth, nextHeight)) {
      showFloatingNotice("info", "当前自定义尺寸不符合所选模型要求，请调整后重试。")
      return
    }
    const nextVideoDuration = overrides?.videoDuration ?? videoDuration()
    const nextVideoQualityMode = overrides?.videoQualityMode ?? videoQualityMode()
    const nextCount = nextCapability === "image.layer-separation"
      ? 1
      : nextCapability === "video.generate" && nextVideoQualityMode === "4k" ? 1 : overrides?.count ?? count()
    const nextVideoInputMode = overrides?.videoInputMode ?? (overrides?.useRestoredInputs ? "first-last-frame" : videoInputMode())
    const restoredVideoFrames = overrides?.videoFrames
    const nextVideoFrames = nextCapability === "video.generate" && nextVideoInputMode === "multi-reference"
      ? {}
      : restoredVideoFrames
        ? restoredVideoFrames
        : overrides?.useRestoredInputs
          ? {}
          : {
              first: videoFrames.first?.dataUrl,
              last: videoFrames.last?.dataUrl,
            }
    const nextVideoReferenceImages = nextVideoInputMode === "multi-reference"
      ? (overrides?.referenceImages ?? (overrides?.useRestoredInputs ? [] : assets().map((item) => item.dataUrl)))
      : [nextVideoFrames.first, nextVideoFrames.first ? nextVideoFrames.last : undefined].filter((item): item is string => Boolean(item))
    // 多图参考无图时回退为文生视频，不算非法输入
    const nextHasInvalidVideoFrames = nextCapability === "video.generate" && nextVideoInputMode !== "multi-reference" &&
      Boolean(nextVideoFrames.last && !nextVideoFrames.first)
    const nextHasVideoFrames = nextCapability === "video.generate" &&
      (nextVideoInputMode === "multi-reference" ? nextVideoReferenceImages.length > 0 : Boolean(nextVideoFrames.first))
    const snapshot = overrides?.prompt ? undefined : seedreamInputApi.snapshot()
    const actualUserPrompt = (overrides?.prompt ?? snapshot?.prompt ?? "").trim()
    const mentionImages = overrides?.mentionImages ?? snapshot?.mentionImages ?? {}
    const text = actualUserPrompt || (
      nextCapability === "image.upscale"
        ? "将当前图片变清晰，提升分辨率和细节"
        : nextCapability === "image.cutout"
          ? "对当前图片进行抠图，移除背景并保留主体"
          : nextCapability === "image.inpaint"
            ? "重绘所选区域"
          : nextCapability === "image.outpaint"
            ? "保留主体和画面风格，扩展更大尺寸和更多环境内容"
            : nextCapability === "video.generate" && nextHasVideoFrames
              ? nextVideoInputMode === "multi-reference" ? "根据参考图生成自然连贯的视频" : "根据首尾帧生成自然连贯的视频"
            : ""
    )
    const referenceImages = overrides?.referenceImages ?? (
      nextCapability === "image.generate" || nextCapability === "image.layer-separation"
        ? overrides?.useRestoredInputs
          ? []
          : assets().map((item) => item.dataUrl)
        : nextCapability === "video.generate"
          ? nextVideoReferenceImages
          : []
    )
    if ((!text && !(nextCapability === "image.layer-separation" && referenceImages.length > 0)) ||
      recommendationMode.taskBlocked() || nextHasInvalidVideoFrames) return
    expansionReview.dismiss()
    const detailPrompt = overrides?.detailPrompt ?? (
      nextCapability === "image.generate" || nextCapability === "video.generate"
        ? actualUserPrompt
        : undefined
    )
    const displayPrompt = studioGenerationDisplayPrompt({
      capability: nextCapability,
      prompt: actualUserPrompt,
      displayPrompt: overrides?.displayPrompt,
    })
    const detailTitle = overrides?.detailTitle ??
      buildStudioDisplayPrompt(detailPrompt || text || (nextCapability === "image.layer-separation" ? "图层分离" : ""))
    const currentToken = ++generationToken
    const existingSession = isValidStudioSession(params.id)
    const previousPrompt = prompt()
    const previousAssets = assets()
    const submittedVideoFrames = { first: videoFrames.first, last: videoFrames.last }
    const videoFramesStillMatchSubmission = () =>
      videoFrames.first?.id === submittedVideoFrames.first?.id &&
      videoFrames.last?.id === submittedVideoFrames.last?.id
    if (boardEntry.tab === "board" && !hasStudioConversation() &&
      (nextCapability === "image.generate" || nextCapability === "video.generate")) {
      const entryScope = `${server.current?.http.url}:${projectDir()}:${params.id ?? ""}`
      setSending(true)
      setOpenMenu(null)
      const card = newBoardCard(crypto.randomUUID(), nextCapability === "video.generate" ? "video" : "image")
      card.draft.prompt = text
      card.draft.settings = BoardSettings.parse({
        styleModel: styleModelId(nextStyleModel) ?? nextStyleModel,
        aspectRatio: nextAspectRatio === "auto" ? "1:1" : nextAspectRatio,
        count: nextCount,
        isCustom: nextIsCustom,
        width: nextIsCustom ? nextWidth : undefined,
        height: nextIsCustom ? nextHeight : undefined,
        videoMode: nextHasVideoFrames ? "first_last_frame" : "text",
        videoInputMode: nextVideoInputMode,
        duration: nextVideoDuration,
        quality: nextVideoQualityMode,
        generateAudio: videoGenerateAudio(),
      })
      await Promise.all(referenceImages.map(async (image, index) => ({
        id: overrides?.useRestoredInputs ? crypto.randomUUID() : assets()[index]?.id ?? crypto.randomUUID(),
        name: overrides?.useRestoredInputs
          ? stringArrayValue(recordValue(overrides.extra, "referenceImageNames"))[index] ?? `reference-${index + 1}.png`
          : assets()[index]?.name ?? `reference-${index + 1}.png`,
        url: await resolveImageUrlDataUrl(image),
        role: nextCapability === "video.generate" && nextVideoInputMode === "first-last-frame"
          ? index === 0 ? "firstFrame" as const : "lastFrame" as const
          : "reference" as const,
      }))).then((references) => {
        if (currentToken !== generationToken || boardEntry.tab !== "board" || boardEntry.open ||
          entryScope !== `${server.current?.http.url}:${projectDir()}:${params.id ?? ""}`) return
        card.draft.assets = references
        if (card.kind === "image") Object.assign(card.draft, boardPrompt(card.draft,
          boardDraftReferences({ ...emptyBoard(), cards: [card] }, card.id, () => undefined), true))
        setBoardEntry({ initialCard: card, open: true })
      }).catch((error: unknown) => showFloatingNotice("error", sessionErrorMessage(error, "无法打开画布")))
        .finally(() => { if (currentToken === generationToken) setSending(false) })
      return
    }
    tracker.interaction({
      module: "studio",
      name: "send-message",
      extend: JSON.stringify({
        mode: "conversation",
        capability: nextCapability,
        aspectRatio: nextAspectRatio,
        count: nextCount,
        styleModel: nextStyleModel,
        hasReferenceImage: referenceImages.length > 0,
        ...(nextCapability === "video.generate" ? { generateAudio: videoGenerateAudio() } : {}),
      }),
    })
    const studioContext = overrides?.useRestoredInputs
      ? ""
      : params.id
        ? buildStudioConversationContext({
            messages: dataStore.message[params.id] ?? [],
            parts: dataStore.part,
          })
        : ""
    const generationExtra = {
      ...(nextCapability === "image.layer-separation"
        ? {
          imageTool: "internel",
          resolution: layerSeparationResolution(),
          mode: layerSeparationResolution(),
          skipPromptRefine: true,
        }
        : {}),
      ...(overrides?.extra ?? {}),
      ...(studioContext ? { studioContext } : {}),
      ...(Object.keys(mentionImages).length ? { mentionImages } : {}),
      ...(nextCapability === "image.generate" && referenceImages.length && !overrides?.referenceImages
        ? { referenceImageNames: assets().map((a) => a.name) }
        : {}),
      ...(nextCapability === "video.generate"
        ? {
          videoMode: nextHasVideoFrames ? "first_last_frame" : "text",
          duration: nextVideoDuration,
          mode: STUDIO_VIDEO_MODE[nextVideoQualityMode],
          resolution: STUDIO_VIDEO_RESOLUTION[nextVideoQualityMode],
          ...(nextVideoInputMode === "multi-reference" ? { videoInputMode: "multi-reference" as const } : {}),
          ...(videoGenerateAudio() ? { generateAudio: true } : {}),
          firstFrame: nextVideoFrames.first,
          lastFrame: nextVideoFrames.first ? nextVideoFrames.last : undefined,
        }
        : {}),
    }
    const pendingInputImages = buildStudioInputImages({
      capability: nextCapability,
      referenceImages,
      sourceImage: overrides?.sourceImage,
      extra: generationExtra,
    })
    setOpenMenu(null)
    setMode("preview")
    setSending(true)
    setStatus("submitting")
    setStudioWorkspaceOverlayOpen(false)
    if (!overrides?.useRestoredInputs && !fileManagerDetailView()) setSelectedResultId(undefined)
    if (fileManagerDetailView()) setFileManagerGenPending(true)
    const pendingID = `studio_pending_${Date.now()}`
    setPendingResult({
      id: pendingID,
      displayTurnID: pendingID,
      status: "creating",
      capability: nextCapability,
      prompt: overrides?.effectivePrompt ?? overrides?.refinedPrompt ?? text,
      displayPrompt,
      detailPrompt,
      detailTitle,
      provider: "internel",
      model: nextStyleModel,
      styleModel: nextCapability === "image.generate" || nextCapability === "image.layer-separation" ? nextStyleModel : undefined,
      aspectRatio: nextIsCustom ? ("1:1" as StudioAspectRatio) : nextAspectRatio,
      width: nextIsCustom ? nextWidth : undefined,
      height: nextIsCustom ? nextHeight : undefined,
      isCustom: nextIsCustom || undefined,
      images: [],
      progress: 0,
      createdAt: Date.now(),
      sourceImage: overrides?.sourceImage,
      inputImages: pendingInputImages,
      mentionImages,
      hideUserBubble: isPromptExpansionGeneration(generationExtra),
      ...(nextCapability === "video.generate"
        ? {
            videoMode: nextHasVideoFrames ? "first_last_frame" : "text",
            duration: nextVideoDuration,
            videoQualityMode: nextVideoQualityMode,
          }
        : {}),
    })
    setPendingScrollRequest({
      id: ++nextPendingScrollRequest,
      generationToken: currentToken,
      sessionID: existingSession ? params.id : undefined,
    })
    setConversationNavigation({ browsing: false, navigating: false })
    setStickToBottom(true)
    if (consumesInput) {
      seedreamAtSnapshot = undefined
      setPrompt("")
      setAssets([])
    }
    try {
      const sessionID = existingSession ? params.id! : await createStudioSession(text || detailTitle)
      if (!sessionID) throw new Error("Unable to create Studio session.")
      if (currentToken !== generationToken) return
      // Always attach sessionID to pendingResult so it can be scoped to the correct session.
      setPendingResult((item) => item ? { ...item, sessionID } : item)
      setPendingScrollRequest((request) =>
        request?.generationToken === currentToken ? { ...request, sessionID } : request,
      )
      if (!existingSession) {
        const sessionCapability = studioCapabilityAfterSend(nextCapability)
        pendingGenerationSessionID = sessionID
        pendingGenerationCapability = sessionCapability
        rememberCapability(sessionCapability, sessionID)
        navigate(`/${routeSlug()}/studio/${sessionID}`)
      }
      createGenerationController?.abort()
      const controller = new AbortController()
      createGenerationController = controller
      const persistedMedia = await persistStudioGenerationMedia({
        sessionID,
        referenceImages,
        sourceImage: overrides?.sourceImage,
        extra: generationExtra,
      })
      if (currentToken !== generationToken) return
      // 只更新持久化后的 sourceImage，inputImages 保留提交时的内存地址：
      // 生成中预览直接展示 inputImages，换成文件地址会让图片重新加载而闪烁
      setPendingResult((item) => item ? {
        ...item,
        sourceImage: persistedMedia.sourceImage ?? item.sourceImage,
      } : item)
      const generation = await createStudioGeneration({
        sessionID,
        text,
        displayPrompt,
        detailPrompt,
        detailTitle,
        initialSessionTitle: existingSession ? undefined : detailTitle,
        shouldSetSessionTitle: existingSession ? undefined : true,
        capability: nextCapability,
        refinedPrompt: overrides?.refinedPrompt,
        effectivePrompt: overrides?.effectivePrompt,
        styleModel: nextStyleModel,
        aspectRatio: nextIsCustom ? undefined : nextAspectRatio,
        width: nextIsCustom ? nextWidth : undefined,
        height: nextIsCustom ? nextHeight : undefined,
        count: nextCount,
        referenceImages: persistedMedia.referenceImages,
        sourceImage: persistedMedia.sourceImage,
        extra: {
          ...persistedMedia.extra,
          ...(nextIsCustom ? { width: nextWidth, height: nextHeight } : {}),
        },
      }, controller.signal)
      if (currentToken !== generationToken) return
      if (consumesInput && nextCapability === "video.generate" && videoFramesStillMatchSubmission()) clearVideoFrames()
      setPendingResult((current) => ({
        ...generation,
        // Preserve sessionID from current — generation response may not include it
        sessionID: current?.sessionID ?? (generation as StudioGenerationResult).sessionID,
        displayPrompt: current?.displayPrompt ?? generation.displayPrompt,
        detailPrompt: current?.detailPrompt ?? generation.detailPrompt,
        detailTitle: generation.detailTitle ?? current?.detailTitle,
        styleModel: generation.styleModel ?? current?.styleModel,
        sourceImage: current?.sourceImage ?? overrides?.sourceImage,
        inputImages: current?.inputImages ?? pendingInputImages,
        mentionImages: current?.mentionImages ?? mentionImages,
        hideUserBubble: current?.hideUserBubble,
        displayTurnID: current?.displayTurnID,
        // Preserve custom size fields from current state — API response may not include them
        ...(current?.isCustom ? { isCustom: current.isCustom } : {}),
        ...(current?.width ? { width: current.width } : {}),
        ...(current?.height ? { height: current.height } : {}),
      }))
      setStatus(generation.status)
      // Update thumbnail immediately if generation already succeeded (fast path,
      // e.g. mock/cached results — polling loop won't fire for non-queued status)
      if (generation.status === "succeeded" && sessionID) {
        void loadSessionMessages(sessionID, { reason: "mutation" }).catch((error) => {
          if (isStudioSnapshotCancelled(error)) return
          console.error("[StudioPage] generated session load failed", error)
        })
        if (hasStudioGenerationOutput(generation) || generation.capability === "image.layer-separation") {
          octoLog("[Thumbnail] Fast-path setThumbnail for session", sessionID)
          setResultSessionThumbnail(sessionID, generation, pendingInputOriginal(generation))
        }
      }
    } catch (error) {
      if (currentToken !== generationToken) return
      console.error("[StudioPage] studio prompt failed", error)
      if (consumesInput) {
        setPrompt(previousPrompt)
        setAssets(previousAssets)
      }
      setStatus("create_failed")
      setPendingResult((item) => item ? {
        ...item,
        status: "create_failed",
        error: error instanceof Error ? error.message : String(error),
      } : item)
    } finally {
      if (createGenerationController?.signal.aborted || currentToken === generationToken) createGenerationController = undefined
      if (currentToken === generationToken) setSending(false)
    }
  }

  function runStyleTemplateGeneration(template: StudioStyleTemplateListItem) {
    const targetModel = styleTemplateTargetModel(canUseSeedream(), styleModel())
    if (!targetModel) {
      showFloatingNotice("info", "当前模型已下架不可用，请选择其他模型。")
      return
    }
    const error = styleTemplateSubmitError()
    if (error) {
      showFloatingNotice("info", error)
      return
    }
    const snapshot = seedreamInputApi.snapshot()
    const templateInput = {
      custom: (snapshot.prompt || prompt()).trim(),
      extraPrompt: (snapshot.recipeExtra || recipeExtraPrompt()).trim(),
      mainPrompt: (snapshot.recipeMain || recipeMainPrompt()).trim(),
    }
    const mentionImages = snapshot.mentionImages
    const effectiveTemplate = template.template_type === "extract_style"
      ? { ...template, style_description: styleTemplateDescriptionDraft() ?? template.style_description }
      : template
    const finalPrompt = styleTemplateFinalPrompt(effectiveTemplate, templateInput).trim()
    if (!finalPrompt) return
    const displayPrompt = template.template_type === "preset_recipe"
      ? `${templateInput.mainPrompt}${templateInput.extraPrompt}`.trim() || template.title
      : templateInput.custom || template.title
    const templateReferenceImages = templateFixedReferenceImageUrls(template)
    const referenceImages = templateReferenceImages.length
      ? [...assets().map((item) => item.dataUrl), ...templateReferenceImages]
      : undefined
    void runGeneration({
      capability: "image.generate",
      prompt: finalPrompt,
      displayPrompt,
      detailPrompt: displayPrompt,
      detailTitle: buildStudioDisplayPrompt(displayPrompt),
      refinedPrompt: finalPrompt,
      effectivePrompt: finalPrompt,
      styleModel: targetModel,
      mentionImages,
      ...(referenceImages ? { referenceImages } : {}),
      extra: {
        skipPromptRefine: true,
        ...(referenceImages ? {
          referenceImageNames: [
            ...assets().map((item) => item.name),
            ...templateReferenceImages.map((_, index) => `template-fixed-reference-${index + 1}.png`),
          ],
        } : {}),
        template: {
          id: template.idx,
          prompt: styleTemplatePromptPayload(effectiveTemplate, templateInput),
        },
      },
    })
    if (template.template_type === "preset_recipe") {
      setRecipeMainPrompt("")
      setRecipeExtraPrompt("")
    }
  }

  // 文件管理详情页触发生成后：
  // - 成功：退出文件管理视图 + 创建 tab 并选中（与点击 studio-result-thumb 逻辑完全一致）
  // - 失败/取消：回到文件管理网格视图
  createEffect(() => {
    if (!fileManagerGenPending()) return
    if (!isBusy()) {
      setFileManagerGenPending(false)
      // pendingResult 可能已被 sync effect 清空，优先用它，其次查 displayTurns 最新项
      const pending = pendingResult()
      const latestTurn = displayTurns().at(-1)
      const successResult =
        (pending?.status === "succeeded" && hasStudioGenerationOutput(pending)) ? pending
        : (latestTurn?.result?.status === "succeeded" && hasStudioGenerationOutput(latestTurn.result)) ? latestTurn.result
        : null

      if (successResult) {
        const firstImage = successResult.images[0]
        if (firstImage) {
          batch(() => {
            setFileManagerDetailView(false)
            selectStudioImage({ resultID: successResult.id, imageID: firstImage.id })
          })
        } else {
          batch(() => {
            setFileManagerDetailView(false)
            openLayerSeparationDetails(successResult)
          })
        }
      } else {
        // 失败或取消：回到文件管理网格
        backFromFileManagerDetail()
      }
    }
  })

  const pollingGenerationID = createMemo(() => {
    const active = pendingResult() ?? studioTurn()?.result
    if (!active || active.status !== "creating" && active.status !== "queued" && active.status !== "running") return
    if (!isStudioGenerationID(active.id)) return
    return active.id
  })

  createEffect(
    on(
      pollingGenerationID,
      (id) => {
        if (!id) return

        let stopped = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const controller = new AbortController()

        const schedule = () => {
          if (stopped) return
          timer = setTimeout(run, STUDIO_GENERATION_STATUS_INTERVAL_MS)
        }

        const run = async () => {
          if (stopped) return

          try {
            const generation = await getStudioGeneration(id, controller.signal)
            if (stopped) return
            // 用户主动取消后不再更新 pendingResult，防止任务"重新出现"
            if (terminatedGenerationIDs.has(id)) {
              stopped = true
              return
            }
            const current = pendingResult()
            if (current && current.id === id && isStudioGenerationStatusRegression(current.status, generation.status)) return

            setPendingResult((current) => {
              if (current && current.id !== id) return current
              if (
                current &&
                current.status === generation.status &&
                current.progress === generation.progress &&
                current.order === generation.order &&
                current.error === generation.error &&
                current.images.length === generation.images.length
              ) return current
              return {
                ...generation,
                // Preserve sessionID from current when generation doesn't include it
                sessionID: current?.sessionID ?? (generation as StudioGenerationResult).sessionID,
                displayPrompt: current?.displayPrompt ?? generation.displayPrompt,
                detailPrompt: current?.detailPrompt ?? generation.detailPrompt,
                detailTitle: generation.detailTitle ?? current?.detailTitle,
                styleModel: generation.styleModel ?? current?.styleModel,
                sourceImage: current?.sourceImage,
                inputImages: current?.inputImages,
                mentionImages: current?.mentionImages,
                displayTurnID: current?.displayTurnID,
                // Preserve custom size fields from current state — API response may not include them
                ...(current?.isCustom ? { isCustom: current.isCustom } : {}),
                ...(current?.width ? { width: current.width } : {}),
                ...(current?.height ? { height: current.height } : {}),
              }
            })
            setStatus(generation.status)

            if (
              generation.status === "succeeded" ||
              generation.status === "create_failed" ||
              generation.status === "failed" ||
              generation.status === "abnormal"
            ) {
              const sessionID = generation.sessionID ?? pendingResult()?.sessionID ?? params.id
              if (generation.status === "succeeded" && sessionID) {
                void loadSessionMessages(sessionID, { reason: "mutation" }).catch((error) => {
                  if (isStudioSnapshotCancelled(error)) return
                  console.error("[StudioPage] generated session load failed", error)
                })
                // Update session thumbnail when generation succeeds
                if (hasStudioGenerationOutput(generation) || generation.capability === "image.layer-separation") {
                  octoLog("[Thumbnail] Polling setThumbnail for session", sessionID)
                  setResultSessionThumbnail(sessionID, generation, pendingInputOriginal(generation))
                } else {
                  octoLog("[Thumbnail] Polling succeeded but no images for session", sessionID, "generation.images:", generation.images)
                }
              }
              return
            }

            schedule()
          } catch (error) {
            if (stopped) return
            if (error instanceof DOMException && error.name === "AbortError") return

            console.error("[StudioPage] generation status load failed", error)
            schedule()
          }
        }

        void run()

        onCleanup(() => {
          stopped = true
          controller.abort()
          if (timer) clearTimeout(timer)
        })
      },
    ),
  )

  function handleCancelGeneration() {
    const pollingId = pollingGenerationID()
    if (pollingId) {
      void cancelStudioGeneration(pollingId)
      return
    }
    // Still in submitting phase — abort via token
    createGenerationController?.abort()
    createGenerationController = undefined
    generationToken++
    setPendingResult(undefined)
    setStatus("idle")
    setSending(false)
  }

  const canExpandRecommendationShortcut = () => recommendation.ready() && !recommendation.exiting() && !isActionBusy()

  function handleRecommendationShortcut(prompt: string) {
    if (!canExpandRecommendationShortcut()) return
    expansionReview.dismiss()
    setOpenMenu(null)
    void recommendation.expandShortcut({
      prompt,
      images: [],
      availableModels: models.list().filter((model) => models.visible({ providerID: model.provider.id, modelID: model.id })).slice(0, 100)
        .map((model) => ({ providerID: model.provider.id, modelID: model.id })),
    })
  }

  function handleSubmit() {
    if (recommendation.needsRecovery() && !recommendationActive()) { recoverRecommendation(); return }
    if (!canSubmit()) return
    if (recommendationActive()) {
      const submittedPrompt = prompt()
      const submittedAssets = [...assets()]
      const submittedSession = params.id
      const images = submittedAssets.map((image) => {
        const matched = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image.dataUrl)
        return matched ? { mime: matched[1], base64: matched[2] } : undefined
      })
      if (submittedAssets.some((asset) => dataUrlByteSize(asset.dataUrl) > 8 * 1024 * 1024)) { showFloatingNotice("info", "单张参考图不能超过 8MB。"); return }
      if (submittedAssets.reduce((size, asset) => size + dataUrlByteSize(asset.dataUrl), 0) > 20 * 1024 * 1024) { showFloatingNotice("info", "参考图总大小不能超过 20MiB。"); return }
      if (images.some((image) => !image)) { showFloatingNotice("info", "参考图需要是本地 PNG、JPEG 或 WebP 图片。"); return }
      expansionReview.dismiss()
      setOpenMenu(null)
      void recommendation.expand({
        prompt: submittedPrompt,
        images: images.filter((image): image is { mime: string; base64: string } => Boolean(image)),
        availableModels: models.list().filter((model) => models.visible({ providerID: model.provider.id, modelID: model.id })).slice(0, 100)
          .map((model) => ({ providerID: model.provider.id, modelID: model.id })),
      }, (acceptedSession) => {
        if (params.id !== (submittedSession ?? acceptedSession) || prompt() !== submittedPrompt ||
          assets().map((asset) => asset.id).join() !== submittedAssets.map((asset) => asset.id).join()) return
        setStudioPrompt("")
        setAssets([])
      })
      return
    }
    if (!SUPPORTED_STUDIO_CAPABILITIES.has(capability())) return
    if (capability() === "image.layer-separation") {
      if (!assets().length) {
        showFloatingNotice("info", "请先上传图片")
        return
      }
      const image = assets()[0]!
      const imageError = layerSeparationAssetError(image)
      if (imageError) {
        showFloatingNotice("info", imageError)
        return
      }
      // 发送图层分离时保持图层分离模式，不切换到图片生成
      setCapability(studioCapabilityAfterSend("image.layer-separation"))
      void runGeneration({
        capability: "image.layer-separation",
        styleModel: DOODLE_EDIT_STYLE_MODEL,
        prompt: prompt(),
        referenceImages: [image.dataUrl],
        aspectRatio: matchStudioLayerSeparationAspectRatio(image.width, image.height),
        count: 1,
        extra: {
          imageTool: "internel",
          resolution: layerSeparationResolution(),
          mode: layerSeparationResolution(),
          skipPromptRefine: true,
        },
      })
      return
    }
    const template = selectedStyleTemplate()
    if (template && capability() === "image.generate") {
      runStyleTemplateGeneration(template)
      return
    }
    if (capability() === "image.upscale") {
      setMode("hd")
      return
    }
    if (capability() === "image.inpaint") {
      setMode("inpaint")
      return
    }
    if (capability() === "image.cutout") {
      setMode("cutout")
      return
    }
    if (capability() === "image.outpaint") {
      const image = workspaceEditImage()
      if (!image) return
      void runGeneration({
        capability: capability(),
        sourceImage: image.remoteUrl ?? image.url,
      })
      return
    }
    void runGeneration()
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.shiftKey) return
    event.preventDefault()
    if (!canSubmit()) return
    handleSubmit()
  }

  function openOutpaint() {
    if (!selectedImage() || isVideoMedia(selectedImage())) return
    if (recommendationMode.taskBlocked()) return
    batch(() => {
      setCapability("image.outpaint")
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(false)
      setMode("outpaint")
    })
  }

  function openHD() {
    if (!selectedImage() || isVideoMedia(selectedImage()) || isActionBusy()) return
    if (recommendationMode.taskBlocked()) return
    batch(() => {
      setCapability("image.upscale")
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(false)
      setMode("hd")
    })
  }

  function openCutout() {
    if (!selectedImage() || isVideoMedia(selectedImage()) || isActionBusy()) return
    if (recommendationMode.taskBlocked()) return
    batch(() => {
      setCapability("image.cutout")
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(false)
      setMode("cutout")
    })
  }

  // 打开涂鸦编辑弹框。有两个入口，打开后的弹框和操作完全相同：会话区上传图片上的编辑角标（直接传入上传的图片），
  // 以及图片详情里「变清晰」左侧的「涂鸦编辑」
  function openDoodleEdit(asset: StudioAsset) {
    setDoodleEditInitialImages(undefined)
    setDoodleEditAsset(asset)
  }

  function openLayerSeparationLayerEdit(_layer: StudioGenerationLayer) {
    if (recommendationMode.taskBlocked()) return
    const current = canvasResult() ?? result()
    if (!current) return
    setLayerEditState({ result: current })
  }

  function openLayerSeparationResultEdit(result: StudioGenerationResult) {
    if (recommendationMode.taskBlocked()) return
    setLayerEditState({ result })
  }

  // 图层分离结果：把预览区里显示的各素材图层（隐藏的除外，位置取预览区拖动后的位置）读成图片，
  // 在涂鸦编辑里作为上传的图片元素放进画布
  async function layerSeparationDoodleImages(current: StudioGenerationResult | undefined) {
    if (!current || current.capability !== "image.layer-separation" || current.status !== "succeeded") return
    if ((current.layers?.length ?? 0) === 0) return
    const model = buildStudioLayerSeparationComposite({
      result: current,
      sdkUrl: globalSDK.url,
      directory: projectDir(),
    })
    const layers = model.layers.filter((layer) => !isStudioLayerHidden(current.id, layer.zIndex))
    const images = await Promise.all(
      layers.map(async (layer): Promise<DoodleInitialImage | undefined> => {
        const position = getStudioLayerPosition(current.id, layer.zIndex) ?? { left: layer.left, top: layer.top }
        const src = await resolveImageUrlDataUrl(layer.src).catch((error: unknown) => {
          console.warn("[StudioPage] load layer separation layer failed", error)
          return undefined
        })
        if (!src) return
        return {
          src,
          left: position.left,
          top: position.top,
          // 在图层编辑里缩放过的图层按缩放后的大小放进涂鸦编辑
          width: position.width ?? layer.width,
          height: position.height ?? layer.height,
          ...(layer.name ? { name: layer.name } : {}),
        }
      }),
    )
    const loaded = images.filter((item): item is DoodleInitialImage => Boolean(item))
    // 有图层读取失败（地址失效或网络错误）：这些图层不会进入涂鸦编辑，提示用户
    const failed = layers.length - loaded.length
    if (failed > 0) showFloatingNotice("info", `有 ${failed} 个图层加载失败，未放入涂鸦编辑`)
    return loaded
  }

  // 图片详情里的入口：详情里显示的是生成结果的图片地址，弹框要在这张图上绘制并导出，所以先把图片读成数据，
  // 再按与上传图片相同的方式打开弹框。图层分离的结果还会把拆分出的图层作为上传图片放进画布
  async function openDoodleEditFromResult() {
    const image = selectedImage()
    if (!image || isVideoMedia(image) || recommendationMode.taskBlocked()) return
    const [dataUrl, initialImages] = await Promise.all([
      resolveImageDataUrl(image).catch((error: unknown) => {
        showFloatingNotice("error", sessionErrorMessage(error, "无法打开涂鸦编辑"))
        return undefined
      }),
      layerSeparationDoodleImages(canvasResult()),
    ])
    if (!dataUrl) return
    batch(() => {
      setDoodleEditInitialImages(initialImages && initialImages.length > 0 ? initialImages : undefined)
      setDoodleEditAsset({ id: image.id, name: image.id, mime: dataUrl.slice(5, dataUrl.indexOf(";")), dataUrl })
    })
  }

  function openInpaint() {
    if (!selectedImage() || isVideoMedia(selectedImage()) || isActionBusy()) return
    if (recommendationMode.taskBlocked()) return
    batch(() => {
      setCapability("image.inpaint")
      setWorkspaceImage(undefined)
      setWorkspaceUploadRequested(false)
      setMode("inpaint")
    })
  }

  async function submitOutpaint(input: StudioOutpaintInput) {
    const image = workspaceEditImage()
    if (!image || recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    const canRestoreInput = captureDraft()
    const prepared = await prepareStudioOutpaintImage(image.remoteUrl ?? image.url, input.extra).catch((error: unknown) => {
      showFloatingNotice("error", error instanceof Error ? error.message : "图片处理失败，请重试")
      return undefined
    })
    if (!prepared) return

    if (!canRestore() || !canRestoreInput()) return
    tracker.interaction({
      module: "studio",
      name: "outpaint",
      extend: JSON.stringify({
        aspectRatio: aspectRatio(),
        hasCustomPrompt: !!input.prompt,
        hasSourceImage: !!image,
        isUploadedImage: !!workspaceImage(),
      }),
    })
    void runGeneration({
      inputPolicy: "preserve",
      capability: "image.outpaint",
      sourceImage: prepared.sourceImage,
      aspectRatio: prepared.aspectRatio,
      prompt: input.prompt || STUDIO_OUTPAINT_PROMPT,
      extra: { ...input.extra, ...prepared.metrics },
    })
  }

  function submitInpaint(input: StudioInpaintInput) {
    if (recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    const canRestoreInput = captureDraft()

    async function doSubmit() {
      const prepared = workspaceImage()
        ? { sourceImage: input.sourceImage, aspectRatio: await probeImageAspectRatio(input.sourceImage) }
        : await prepareStudioImageOperation(input.sourceImage, "image.inpaint")
      const compositeData = prepared.sourceImage === input.sourceImage
        ? input.compositeImage
        : await resizeStudioCompositeImage(input.compositeImage, prepared.sourceImage)

      tracker.interaction({
        module: "studio",
        name: "inpaint",
        extend: JSON.stringify({
          mode: input.mode,
          brushSize: input.brushSize,
          hasCustomPrompt: !!input.prompt,
          hasDrawing: input.hasDrawing,
          isUploadedImage: !!workspaceImage(),
        }),
      })
      // 智能重绘保留源图比例，探测实际宽高以避免结果被默认为 3:4
      if (!canRestore() || !canRestoreInput()) return
      void runGeneration({
        inputPolicy: "preserve",
        capability: "image.inpaint",
        sourceImage: prepared.sourceImage,
        aspectRatio: prepared.aspectRatio,
        prompt: studioInpaintPrompt(input),
        extra: {
          generateMode: input.mode,
          compositeImage: compositeData,
          hasDrawing: input.hasDrawing,
        },
      })
    }

    void doSubmit().catch((error: unknown) => {
      showFloatingNotice("error", error instanceof Error ? error.message : "图片处理失败，请重试")
    })
  }

  async function submitHD(input: { mode: StudioHDMode }) {
    const image = workspaceEditImage()
    if (!image || recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    const canRestoreInput = captureDraft()
    const sourceUrl = image.remoteUrl ?? image.url
    const prepared = workspaceImage()
      ? { sourceImage: sourceUrl, aspectRatio: await probeImageAspectRatio(sourceUrl) }
      : await prepareStudioUpscaleImage(sourceUrl).catch((error: unknown) => {
          showFloatingNotice("error", error instanceof Error ? error.message : "图片处理失败，请重试")
          return undefined
        })
    if (!prepared) return

    tracker.interaction({ module: "studio", name: "upscale", extend: JSON.stringify({ mode: input.mode, hasSourceImage: !!image, isUploadedImage: !!workspaceImage() }) })
    // 变清晰保留源图比例，探测实际宽高以避免结果被默认为 3:4
    if (!canRestore() || !canRestoreInput()) return
    void runGeneration({
      inputPolicy: "preserve",
      capability: "image.upscale",
      sourceImage: prepared.sourceImage,
      aspectRatio: prepared.aspectRatio,
      prompt: "将当前图片变清晰，提升分辨率和细节",
      extra: {
        mode: input.mode,
      },
    })
  }

  async function submitCutout() {
    const image = workspaceEditImage()
    if (!image || recommendationMode.taskBlocked()) return
    const canRestore = recommendationMode.capture()
    const canRestoreInput = captureDraft()
    const sourceUrl = image.remoteUrl ?? image.url
    const prepared = workspaceImage()
      ? { sourceImage: sourceUrl, aspectRatio: await probeImageAspectRatio(sourceUrl) }
      : await prepareStudioImageOperation(sourceUrl, "image.cutout").catch((error: unknown) => {
          showFloatingNotice("error", error instanceof Error ? error.message : "图片处理失败，请重试")
          return undefined
        })
    if (!prepared) return

    tracker.interaction({ module: "studio", name: "cutout", extend: JSON.stringify({ hasSourceImage: !!image, isUploadedImage: !!workspaceImage() }) })
    // 抠图保留源图比例，探测实际宽高以避免结果被默认为 3:4
    if (!canRestore() || !canRestoreInput()) return
    void runGeneration({
      inputPolicy: "preserve",
      capability: "image.cutout",
      sourceImage: prepared.sourceImage,
      aspectRatio: prepared.aspectRatio,
      prompt: "对当前图片进行抠图，移除背景并保留主体",
    })
  }

  function regenerateCurrentResult() {
    const current = canvasResult() ?? result()
    if (!current) return
    if (!checkGenerationModelAvailable(current)) return
    if (resultRegenerateDisabled(current)) return
    tracker.interaction({
      module: "studio",
      name: "regenerate",
      extend: JSON.stringify({
        capability: current.capability,
        aspectRatio: current.aspectRatio,
        count: current.images.length,
        hasReferenceImage: current.images.length > 0,
      }),
    })
    void runGeneration(restoreGenerationInput(current))
  }

  const reviewPersistence = persisted(
    Persist.sessionGlobal("studio.prompt-expansion.reviews.v1"),
    createStore<{ entries: ExpansionReviews }>({ entries: {} }),
  )
  const expansionReview = createExpansionReview({
    key: recommendationKey,
    ready: () => {
      const state = recommendation.state()?.state?.recommendation
      return reviewPersistence[3]() && hasLoadedSnapshot() &&
        recommendation.ready() && !recommendation.needsRecovery() && !recommendation.busy() &&
        (!state || recommendationMessagesCurrent(state, dataStore.part))
    },
    turns: () => buildStudioTurns({
      messages: params.id ? dataStore.message[params.id] ?? [] : [],
      parts: dataStore.part,
      currentSessionID: params.id,
    }),
    resultID: () => recommendation.state()?.state?.recommendation?.assistantMessageID,
    entries: () => reviewPersistence[0].entries,
    save: (key, id, value) => reviewPersistence[1]("entries", key, (entries) => ({ ...entries, [id]: value })),
  })
  const canGenerateExpansion = () =>
    recommendation.ready() && !recommendation.needsRecovery() &&
    !recommendationMode.taskBlocked() && imageSettingsReady() &&
    (studioPermissionStatus() !== "loading" || !styleModelRequiresSeedreamPermission(styleModel())) &&
    (canUseSeedream() || !styleModelRequiresSeedreamPermission(styleModel()))

  const generateFromExpansion = (turn: StudioTurnData, choice: "confirmed" | "ignored") => generateExpansion({
    turn,
    choice,
    ready: canGenerateExpansion(),
    review: expansionReview,
    styleModel: styleModel(),
    settings: recommendationSettings.image(),
    notify: (message) => showFloatingNotice("info", message),
    generate: (request) => runGeneration({ ...request, detailTitle: buildStudioDisplayPrompt(request.prompt) }),
  })

  function exitRecommendation() {
    setDraftAction("revision", (value) => value + 1)
    void recommendation.exit().catch(() => showFloatingNotice("info", "退出推荐尚未确认，请重新同步。"))
  }

  function recoverRecommendation() {
    void recommendation.recover().catch(() => showFloatingNotice("info", "推荐状态同步失败，请重试。"))
  }

  function initializeRecommendation() {
    if (!recommendation.ready() || recommendation.busy()) return
    if (recommendation.needsRecovery()) {
      recoverRecommendation()
      return
    }
    if (recommendationEnabled()) return
    setDraftAction("revision", (value) => value + 1)
    expansionReview.dismiss()
    void recommendation.initialize()
  }

  const hasStudioConversation = createMemo(() => {
    // 切换 session 数据未加载时保持对话布局，避免闪现空状态
    if (params.id && !hasLoadedSnapshot()) return true
    return turns().length > 0 ||
      pendingEditorEntries().length > 0 ||
      Boolean(pendingResult()) ||
      sending() ||
      templateCreatorTabOpen() ||
      isEditingWorkspaceMode() ||
      Boolean(workspaceModeForCapability(capability()))
  })

  // 切换能力可能需要等待任务结束，画布首页先隐藏对话中保留的图层分离模式。
  const needsBoardFallback = () => boardEntry.tab === "board" && capability() === "image.layer-separation"
  createEffect(() => {
    if (!needsBoardFallback() || boardEntry.open || historyOpen() || hasStudioConversation() || recommendationMode.taskBlocked()) return
    untrack(() => applyStudioCapability("image.generate"))
  })

  const [hintVisible, setHintVisible] = createSignal(false)

  createEffect(() => {
    if (params.id || prompt().trim() || !new URLSearchParams(location.search).has("hint")) {
      setHintVisible(false)
      return
    }
    setHintVisible(true)
    const timer = setTimeout(() => setHintVisible(false), 3000)
    onCleanup(() => clearTimeout(timer))
  })

  // 分组右键「新建对话」经 GroupedSidebar.handleNewSessionInGroup 直接 navigate
  // 到 `?hint=` 空白页，不经过 startNewStudioConversation 的复位：上个会话处于
  // 创建/生成中时，残留的 pendingResult/sending 会把空白页继续渲染成旧会话
  // （表现为没有跳转到新建对话页）。这里对进入 hint 空白页统一补一次复位。
  createEffect(
    on(
      () => [params.id, new URLSearchParams(location.search).get("hint")] as const,
      ([id, hinted]) => {
        if (id || hinted === null) return
        resetStudioConversationState()
        if (studioNewBoard(location.search)) {
          setBoardEntry({ tab: "board", open: true })
          return
        }
        if (!historyOpen()) selectHomeTab(homeTab())
      },
    ),
  )

  return (
    <div
      ref={studioPageRef!}
      class="studio-page"
      style={{ position: "relative" }}
      onPointerMove={onPagePointerMove}
      onPointerUp={onPagePointerUp}
    >
      <div style={{ display: boardEntry.open ? "none" : "contents" }}>
      <aside
        class="studio-left"
        classList={{ collapsed: studioLeftCollapsed() }}
        style={{
          width: studioLeftCollapsed() ? "68px" : `${studioLeftWidth()}px`,
          "flex-basis": studioLeftCollapsed() ? "68px" : `${studioLeftWidth()}px`,
          "min-width": studioLeftCollapsed() ? "68px" : undefined,
          "--sidebar-width": `${studioLeftWidth()}px`,
          transition: resizingLeft() ? "none" : "width 200ms ease, flex-basis 200ms ease",
        }}
      >
        <Show
          when={!studioLeftCollapsed()}
          fallback={
            <div
              class="h-full flex flex-col items-center"
              style={{
                background: "linear-gradient(166deg, #ffffff 0%, #fdfeff 48%, #e9f5ff 99%)",
                padding: "12px 10px 24px 10px",
                cursor: "pointer",
              }}
              onClick={() => {
                tracker.interaction({ module: "studio", name: "left-sidebar-toggle" })
                if (isOverlayMode()) {
                  setStudioLeftOverlayOpen(true)
                } else {
                  toggleStudioLeft()
                }
              }}
            >
              <div class="flex flex-col items-center shrink-0" style={{ gap: "8px" }}>
                <button
                  type="button"
                  class="flex items-center justify-center rounded-lg transition-colors hover:bg-[rgba(25,25,25,0.06)]"
                  style={{ width: "36px", height: "36px" }}
                  onClick={(e) => { e.stopPropagation(); startNewStudioConversation(); }}
                >
                  <Icon name="plus" size="normal" />
                </button>
                <div style={{ width: "48px", height: "1px", background: "rgba(0,0,0,0.1)" }} />
              </div>
              <img
                src="/studio/IconStudio1.svg"
                alt="Octo Studio"
                style={{ width: "20px", height: "20px", "margin-top": "16px", "flex-shrink": "0" }}
              />
              <div class="flex-1" />
              <button
                type="button"
                title="设置"
                class="relative flex items-center justify-center rounded-[4px] transition-colors shrink-0"
                style={{
                  width: "36px",
                  height: "36px",
                  background: settingsActive() ? "rgba(10, 89, 247, 0.08)" : "transparent",
                  color: settingsActive() ? "#0A59F7" : "rgba(0,0,0,0.9)",
                  "font-weight": settingsActive() ? "500" : "400",
                }}
                onMouseEnter={(e) => { if (!settingsActive()) e.currentTarget.style.background = "var(--surface-base-hover)" }}
                onMouseLeave={(e) => { if (!settingsActive()) e.currentTarget.style.background = "transparent" }}
                onClick={(e) => { e.stopPropagation(); tracker.interaction({ module: "studio", name: "settings-open" }); setSettingsActive(true); dialog.show(() => <DialogSettings />, () => setSettingsActive(false)) }}
              >
                <Show when={settingsActive()} fallback={<IconSettings size={20} />}>
                  <IconSettings1 size={20} />
                </Show>
                <Show when={availableUpdate.update()}>
                  <span
                    aria-hidden="true"
                    class="absolute rounded-full pointer-events-none"
                    style={{ top: "5px", right: "5px", width: "6px", height: "6px", background: "#2070F3", "box-shadow": "0 0 0 1px #FFFFFF" }}
                  />
                </Show>
                <Show when={settingsActive()}>
                  <span
                    class="absolute right-0 top-1/2 rounded-l-[3px]"
                    style={{
                      height: "20px",
                      width: "3px",
                      background: "var(--text-interactive-base)",
                      transform: "translateY(-50%)",
                    }}
                  />
                </Show>
              </button>
            </div>
          }
        >
          <StudioSidebar
            directory={projectDir()}
            onSessionDeleted={notifyBoardDeleted}
            routeSlug={routeSlug()}
            historyActive={historyOpen() && !collection()}
            onOpenHistory={openStudioHistory}
            onOpenAll={openStudioHistory}
            onNewBoard={startNewStudioBoard}
            onNewConversation={startNewStudioConversation}
            toggleDrawer={showToggleDrawer() ? toggleStudioLeft : undefined}
            thumbnails={studioThumbnails.thumbnails}
            thumbnailsLoading={studioThumbnails.loading()}
            onLoadThumbnails={(sessions) => studioThumbnails.loadThumbnails(sessions)}
          />
        </Show>
      </aside>
      <div
        class="absolute top-0 bottom-0 cursor-col-resize z-10"
        classList={{ hidden: studioLeftCollapsed() }}
        style={{ left: `${studioLeftWidth()}px`, width: "8px" }}
        onPointerDown={handleStudioLeftResize}
      />

      <Show when={!historyOpen() && hasStudioConversation()} fallback={
        <Show when={historyOpen()} fallback={
        <main class="studio-empty-workspace">
          <div class="studio-empty-stack" classList={{ "studio-board-home": boardEntry.tab === "board" }}>
            <StudioSessionLoadState
              state={sessionLoadState}
              hasContent={hasLoadedSnapshot()}
              onRetry={retrySessionLoad}
            />
            <StudioEmptyWorkspace
              status={syncStore.status}
              permissionStatus={studioPermissionStatus()}
              settingsReady={imageSettingsReady() && imageSettingStoreSanitized() && videoSettingStoreReady() && videoAudioSettingStoreReady()}
            >
              <StudioIntro />
              <div class="studio-entry-tabs" role="tablist" aria-label="创作方式" onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
                event.preventDefault()
                const tab = event.key === "Home" ? "conversation" : event.key === "End" ? "board" : boardEntry.tab === "conversation" ? "board" : "conversation"
                selectHomeTab(tab)
                event.currentTarget.querySelector<HTMLButtonElement>(`[aria-selected="true"]`)?.focus()
              }}>
                <button type="button" id="studio-conversation-tab" role="tab" aria-selected={boardEntry.tab === "conversation"} aria-controls="studio-conversation-entry" tabIndex={boardEntry.tab === "conversation" ? 0 : -1} onClick={() => selectHomeTab("conversation")}>
                  <span class="studio-entry-tab-icon studio-entry-tab-conversation" aria-hidden="true" />对话
                </button>
                <button type="button" id="studio-board-tab" role="tab" aria-selected={boardEntry.tab === "board"} aria-controls="studio-board-entry" tabIndex={boardEntry.tab === "board" ? 0 : -1} onClick={() => selectHomeTab("board")}>
                  <span class="studio-entry-tab-icon studio-entry-tab-canvas" aria-hidden="true" />画布
                </button>
              </div>
              <div id={boardEntry.tab === "board" ? "studio-board-entry" : "studio-conversation-entry"} role="tabpanel" aria-labelledby={boardEntry.tab === "board" ? "studio-board-tab" : "studio-conversation-tab"} class="relative w-full">

                <StudioComposer
                  entryMode={boardEntry.tab}
                  prompt={prompt()}
                  capability={needsBoardFallback() ? "image.generate" : capability()}
                  canGenerateVideo={canGenerateVideo()}
                  canUseSeedream={canUseSeedream()}
                  canCreateStyleTemplate={canCreateStyleTemplate()}
                  permissionStatus={imageSettingStoreSanitized() ? studioPermissionStatus() : "loading"}
                  onRetryPermission={retryPermission}
                  styleModel={styleModel()}
                  maxReferenceImages={effectiveMaxReferenceImages()}
                  aspectRatio={aspectRatio()}
                  count={count()}
                  layerSeparationResolution={layerSeparationResolution()}
                  customWidth={customWidth()}
                  customHeight={customHeight()}
                  isCustom={isCustomStore()}
                  assets={assets()}
                  videoFrames={videoFrames}
                  videoDuration={videoDuration()}
                  videoQualityMode={videoQualityMode()}
                  videoMode={videoMode()}
                  videoInputMode={videoInputMode()}
                  videoGenerateAudio={videoGenerateAudio()}
                  videoGenerateAudioNew={!videoAudioSettingStore.seen}
                  status={effectiveStatus()}
                  busy={isBusy() || recommendation.busy()}
                  onRecommend={initializeRecommendation}
                  recommendationEnabled={boardEntry.tab !== "board" && recommendationActive()}
                  recommendationExiting={recommendation.exiting() || recommendation.needsRecovery()}
                  onExitRecommendation={exitRecommendation}
                  onRecoverRecommendation={recoverRecommendation}
                  actionsBlocked={recommendationMode.taskBlocked()}
                  openMenu={openMenu()}
                  canSubmit={!needsBoardFallback() && canSubmit() && (boardEntry.tab !== "board" || !!prompt().trim())}
                  selectedStyleTemplate={boardEntry.tab === "board" ? undefined : selectedStyleTemplate()}
                  styleTemplateEditorOpen={styleTemplateEditorOpen()}
                  styleTemplateDescription={styleTemplateDescriptionDraft()}
                  recipeMainPrompt={recipeMainPrompt()}
                  recipeExtraPrompt={recipeExtraPrompt()}
                  wordBook={wordBook}
                  onPrompt={setStudioPrompt}
                  inputApi={seedreamInputApi}
                  sessionKey={params.id}
                  onCapability={selectStudioCapability}
                  onStyleModel={selectStyleModel}
                  onAspectRatio={setAspectRatio}
                  onCount={setCount}
                  onLayerSeparationResolution={setLayerSeparationResolution}
                  onCustomWidth={setCustomWidth}
                  onCustomHeight={setCustomHeight}
                  onIsCustom={setIsCustomStore}
                  onVideoDuration={setVideoDuration}
                  onVideoQualityMode={setVideoQualityMode}
                  onVideoMode={setVideoMode}
                  onVideoInputMode={setVideoInputMode}
                  onVideoGenerateAudio={setVideoGenerateAudio}
                  onOpenMenu={setOpenMenu}
                  onCreateTemplate={openTemplateCreator}
                  onListStyleTemplates={listStudioStyleTemplates}
                  onSelectStyleTemplate={applyStyleTemplate}
                  onEditStyleTemplate={(item) => void openTemplateEditor(item)}
                  onRequestDeleteStyleTemplate={requestStyleTemplateDelete}
                  editingStyleTemplateIDs={editingStyleTemplateIDs()}
                  styleTemplateListRevision={styleTemplateListRevision()}
                  onClearStyleTemplate={clearStyleTemplate}
                  onStyleTemplateEditorOpen={setStyleTemplateEditorOpen}
                  onStyleTemplateDescription={updateStyleTemplateDescriptionDraft}
                  onRestoreStyleTemplateDescription={restoreStyleTemplateDescriptionDraft}
                  onRecipeMainPrompt={setRecipeMainPrompt}
                  onRecipeExtraPrompt={setRecipeExtraPrompt}
                  onUnsupportedReferenceUpload={showUnsupportedTemplateReferenceNotice}
                  onCancel={() => recommendation.busy() ? void recommendation.cancel().catch(() => showFloatingNotice("error", "取消失败，请重试。")) : handleCancelGeneration()}
                  onSubmit={handleSubmit}
                  onKeyDown={handleKeyDown}
                  onPickFile={pickReferenceFile}
                  onPickVideoFrame={(slot) => {
                    pendingVideoFrameSlot = slot
                    videoFrameInputRef.click()
                  }}
                  onPasteImage={handlePasteReferenceImage}
                  onDropFiles={handleDropFiles}
                  onDropImageUrl={handleDropImageUrl}
                  onRemoveAsset={(id) => setAssets((items) => items.filter((item) => item.id !== id))}
                  onDoodleEdit={openDoodleEdit}
                  onRemoveVideoFrame={(slot) => setVideoFrames(slot, undefined)}
                  onSwapVideoFrames={() => replaceVideoFrames({ first: videoFrames.last, last: videoFrames.first })}
                  onReversePrompt={() => void handleReversePrompt()}
                />
                <Show when={boardEntry.tab === "board"}>
                  <StudioBoardRecent
                    scope={`${server.current?.http.url}:${projectDir()}`}
                    active={!boardEntry.open}
                    subscribeDeleted={(listener) => {
                      boardDeletionListeners.add(listener)
                      const unsubscribe = globalSDK.event.on(projectDir(), (event) => {
                        if (event.type === "session.deleted") listener(event.properties.info)
                      })
                      return () => {
                        boardDeletionListeners.delete(listener)
                        unsubscribe()
                      }
                    }}
                    load={async () => {
                      const response = await globalSDK.createClient({ directory: projectDir() }).experimental.session.list({
                        directory: projectDir(), agent: "octo_studio", studio_mode: "board", roots: true, order: "updated", limit: 3,
                      }, { throwOnError: true })
                      return response.data ?? []
                    }}
                    loadThumbnails={(sessions) => void studioThumbnails.loadThumbnails(sessions)}
                    thumbnails={studioThumbnails.thumbnails}
                    mediaURL={(value) => resolveStudioMediaUrl({ value, sdkUrl: globalSDK.url, directory: projectDir() })}
                    onNew={() => startNewStudioBoard()}
                    onOpen={(id) => navigate(`/${routeSlug()}/studio/${id}`)}
                    onMore={() => openStudioHistory("board")}
                  />
                </Show>
              </div>
            </StudioEmptyWorkspace>
        </div>
        </main>
        }>
          <main class="studio-history-workspace">
            <Show when={collection()} fallback={
              <StudioHistoryGallery
                directory={projectDir()} globalSDK={globalSDK} refreshKey={historyRefreshKey()}
                fullscreenMount={() => studioPageRef}
                onOpenSession={(sessionID) => {
                  if (syncStore.status === "complete" && !isValidStudioSession(sessionID)) {
                    showToast({ title: language.t("studio.history.sessionDeleted") })
                    return
                  }
                  navigate(`/${routeSlug()}/studio/${sessionID}`)
                }}
              />
            }>
              <StudioCollection mode={collection()!} onBack={() => navigate(studioCollectionReturn(`/${routeSlug()}/studio`, location.search))} onNew={() => startNewStudioBoard()}>
                <Show when={collection() === "board"} fallback={
                  <StudioSessionGallery
                    scope={`${globalSDK.url}:${projectDir()}`} refreshKey={historyRefreshKey()}
                    load={async (cursor) => {
                      const response = await globalSDK.createClient({ directory: projectDir() }).experimental.session.list({ directory: projectDir(), agent: "octo_studio", studio_mode: "conversation", roots: true, order: "updated", limit: 30, cursor }, { throwOnError: true })
                      return { sessions: response.data ?? [], nextCursor: response.response.headers.get("x-next-cursor") ?? undefined }
                    }}
                    loadThumbnails={(sessions) => void studioThumbnails.loadThumbnails(sessions)} thumbnails={studioThumbnails.thumbnails}
                    mediaURL={(value) => resolveStudioMediaUrl({ value, sdkUrl: globalSDK.url, directory: projectDir() })}
                    onOpen={(id) => navigate(`/${routeSlug()}/studio/${id}`)}
                  />
                }>
                  <StudioBoardGallery
                    scope={`${server.current?.http.url}:${projectDir()}`} refreshKey={historyRefreshKey()}
                    load={loadBoardSessions} loadThumbnails={(sessions) => void studioThumbnails.loadThumbnails(sessions)}
                    thumbnails={studioThumbnails.thumbnails}
                    mediaURL={(value) => resolveStudioMediaUrl({ value, sdkUrl: globalSDK.url, directory: projectDir() })}
                    onNew={() => startNewStudioBoard()}
                    onOpen={(id) => navigate(`/${routeSlug()}/studio/${id}?from=assets&returnTo=${encodeURIComponent(location.pathname + location.search)}`)}
                  />
                </Show>
              </StudioCollection>
            </Show>
          </main>
        </Show>
      }>
          <section class="studio-center" style={studioCenterStyle()}>
          <div class="studio-center-header">
            <div class="flex-1 min-w-0">
            <Show
              when={headerTitle.editing}
              fallback={
                <>
                  <div
                    ref={(el) => { headerSpanRef = el; headerResizeObserver?.disconnect(); headerResizeObserver = new ResizeObserver(() => checkHeaderTruncation()); headerResizeObserver.observe(el); queueMicrotask(() => checkHeaderTruncation()) }}
                    class="studio-center-title"
                    onMouseEnter={enterHeaderTrigger}
                    onMouseLeave={leaveHeaderTrigger}
                  >{currentTitle()}</div>
                  <Show when={showHeaderTooltip()}>
                    <Portal>
                      <div
                        ref={headerTooltipRef!}
                        style={headerTooltipStyle()}
                        onMouseEnter={enterHeaderTooltip}
                        onMouseLeave={leaveHeaderTooltip}
                        class="studio-custom-tooltip fixed z-[1000]"
                      >
                        {currentTitle()}
                      </div>
                    </Portal>
                  </Show>
                </>
              }
            >
              <InlineInput
                ref={(el) => {
                  headerTitleRef = el
                }}
                value={headerTitle.draft}
                disabled={headerTitle.saving}
                class="studio-center-title studio-center-title-input"
                onInput={(event) => setHeaderTitle("draft", event.currentTarget.value)}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === "Enter") {
                    event.preventDefault()
                    void saveHeaderTitleEditor()
                    return
                  }
                  if (event.key === "Escape") {
                    event.preventDefault()
                    closeHeaderTitleEditor()
                  }
                }}
                onBlur={() => void saveHeaderTitleEditor()}
              />
            </Show>
            </div>
            <div class="flex items-center gap-1 relative" style={{ "z-index": "60" }}>
              <Show when={params.id && (showStudioWorkspace() || !studioWorkspaceOverlayOpen())}>
                <button
                  type="button"
                  class="studio-center-action size-7 rounded-md flex items-center justify-center transition-colors hover:bg-surface-base-active"
                  classList={{ "bg-surface-base-active": headerTitle.menuOpen }}
                  aria-label={language.t("common.moreOptions")}
                  aria-expanded={headerTitle.menuOpen}
                  onClick={(e) => {
                    if (!headerTitle.menuOpen) tracker.interaction({ module: "studio", name: "header-more-menu-open" })
                    setMenuTriggerEl(e.currentTarget as HTMLElement)
                    setMenuPos({ x: e.clientX, y: e.clientY })
                    setHeaderTitle("menuOpen", !headerTitle.menuOpen)
                  }}
                >
                  <Icon name="ellipsis" class="size-4" />
                </button>
                <SessionContextMenu
                  show={headerTitle.menuOpen && !!menuSession()}
                  x={menuPos().x}
                  y={menuPos().y}
                  triggerEl={menuTriggerEl}
                  session={menuSession() ?? null}
                  hasMessages={menuHasMessages()}
                  groups={groupsCtx?.groups}
                  sessionGroupMapping={groupsCtx?.mapping}
                  trackerModule="studio"
                  onClose={closeMenu}
                  onRename={handleMenuRename}
                  onTogglePin={handleMenuTogglePin}
                  onDelete={handleMenuDelete}
                  onMoveToGroup={handleMenuMoveToGroup}
                  onRemoveFromGroup={handleMenuRemoveFromGroup}
                  onCreateGroupForSession={handleMenuCreateGroupForSession}
                />
            </Show>
            <Show when={!showStudioWorkspace()}>
              <button
                type="button"
                class="flex items-center justify-center rounded-md transition-colors hover:bg-[rgba(25,25,25,0.06)] shrink-0"
                style={{ width: "20px", height: "20px" }}
                onClick={(e) => { e.stopPropagation(); tracker.interaction({ module: "studio", name: "workspace-panel-toggle" }); setStudioWorkspaceOverlayOpen((v) => !v); }}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="15" viewBox="0 0 12 15" fill="none" class="shrink-0">
                  <rect x="0.5" y="0.5" width="11" height="14" rx="2" stroke="#000000" />
                  <line x1="2.67" y1="0.5" x2="2.67" y2="14.5" stroke="#000000" />
                </svg>
              </button>
            </Show>
            </div>
          </div>

          <div class="studio-conversation-scroll-region">
          <ScrollView
            viewportRef={(el) => {
              conversationScrollRef = el
              setConversationViewportVersion((value) => value + 1)
              requestAnimationFrame(() => {
                el.scrollTo({ top: el.scrollHeight })
              })
            }}
            onScroll={handleConversationScroll}
            onWheel={handleConversationWheel}
            onPointerDown={resumeConversationScroll}
            onKeyDown={resumeConversationScroll}
            onTouchStart={resumeConversationScroll}
            class="studio-center-scroll"
          >
            <div ref={setConversationContentEl}>
            <StudioSessionLoadState
              state={sessionLoadState}
              hasContent={Boolean(displayTurns().length > 0 || pendingResult() || sending() || isBusy())}
              onRetry={retrySessionLoad}
            />
            <Show when={displayTurns().length > 0 || pendingResult() || sending() || isBusy()} fallback={params.id && sessionLoadState.phase !== "ready" ? null : <StudioIntro />}>
              <StudioConversation
                result={result()}
                turns={stableDisplayTurns()}
                sdkUrl={globalSDK.url}
                directory={projectDir()}
                busy={effectiveStatus() === "creating" || effectiveStatus() === "queued" || effectiveStatus() === "running" || effectiveStatus() === "submitting"}
                expansionText={expansionReview.text}
                expansionEditable={expansionReview.editable}
                expansionCanGenerate={canGenerateExpansion()}
                recommendationCanExpand={canExpandRecommendationShortcut()}
                onRecommendationShortcut={handleRecommendationShortcut}
                onExpansionInput={expansionReview.update}
                onExpansionChoose={(turn, choice) => void generateFromExpansion(turn, choice)}
                actionBusy={recommendationMode.taskBlocked()}
                cancellingGenerationIDs={cancellingGenerationIDs()}
                rebootingGenerationIDs={rebootingGenerationIDs()}
                refreshingGenerationIDs={refreshingGenerationIDs()}
                onCancelGeneration={(generationID) => void cancelStudioGeneration(generationID)}
                onEditGeneration={(generation) => void editGenerationDraft(generation)}
                onRebootGeneration={(generation) => void rebootStudioGeneration(generation)}
                onRefreshGeneration={(generationID) => void refreshStudioGeneration(generationID)}
                onSelectImage={selectStudioImage}
                onOpenLayerSeparationDetails={openLayerSeparationDetails}
                onOpenEditor={openEditorEntry}
                onUseInputImage={useConversationInputImage}
              />
            </Show>
            </div>
          </ScrollView>
          <StudioTurnAnchorNav
            turns={stableDisplayTurns()}
            sessionID={params.id}
            following={!conversationNavigation.browsing}
            viewport={() => {
              conversationViewportVersion()
              return conversationScrollRef
            }}
            content={() => conversationContentEl() ?? undefined}
            onNavigate={() => {
              cancelAnimationFrame(scrollFrame)
              setPendingScrollRequest(undefined)
              setConversationNavigation({ browsing: true, navigating: true })
              setStickToBottom(false)
            }}
          />
          </div>

          <StudioComposer
            prompt={prompt()}
            capability={capability()}
            canGenerateVideo={canGenerateVideo()}
            canUseSeedream={canUseSeedream()}
            canCreateStyleTemplate={canCreateStyleTemplate()}
            permissionStatus={imageSettingStoreSanitized() ? studioPermissionStatus() : "loading"}
            onRetryPermission={retryPermission}
            styleModel={styleModel()}
            maxReferenceImages={effectiveMaxReferenceImages()}
            aspectRatio={aspectRatio()}
            count={count()}
            layerSeparationResolution={layerSeparationResolution()}
            customWidth={customWidth()}
            customHeight={customHeight()}
            isCustom={isCustomStore()}
            assets={assets()}
            videoFrames={videoFrames}
            videoDuration={videoDuration()}
            videoQualityMode={videoQualityMode()}
            videoMode={videoMode()}
            videoInputMode={videoInputMode()}
            videoGenerateAudio={videoGenerateAudio()}
            videoGenerateAudioNew={!videoAudioSettingStore.seen}
            status={effectiveStatus()}
            busy={isBusy() || recommendation.busy()}
            onRecommend={initializeRecommendation}
            recommendationEnabled={recommendationActive()}
            recommendationExiting={recommendation.exiting() || recommendation.needsRecovery()}
            onExitRecommendation={exitRecommendation}
            onRecoverRecommendation={recoverRecommendation}
            actionsBlocked={recommendationMode.taskBlocked()}
            openMenu={openMenu()}
            canSubmit={canSubmit()}
            selectedStyleTemplate={selectedStyleTemplate()}
            styleTemplateEditorOpen={styleTemplateEditorOpen()}
            styleTemplateDescription={styleTemplateDescriptionDraft()}
            recipeMainPrompt={recipeMainPrompt()}
            recipeExtraPrompt={recipeExtraPrompt()}
            wordBook={wordBook}
            onPrompt={setStudioPrompt}
            inputApi={seedreamInputApi}
            sessionKey={params.id}
            onCapability={selectStudioCapability}
            onStyleModel={selectStyleModel}
            onAspectRatio={setAspectRatio}
            onCount={setCount}
            onLayerSeparationResolution={setLayerSeparationResolution}
            onCustomWidth={setCustomWidth}
            onCustomHeight={setCustomHeight}
            onIsCustom={setIsCustomStore}
            onVideoDuration={setVideoDuration}
            onVideoQualityMode={setVideoQualityMode}
            onVideoMode={setVideoMode}
            onVideoInputMode={setVideoInputMode}
            onVideoGenerateAudio={setVideoGenerateAudio}
            onOpenMenu={setOpenMenu}
            onCreateTemplate={openTemplateCreator}
            onListStyleTemplates={listStudioStyleTemplates}
            onSelectStyleTemplate={applyStyleTemplate}
            onEditStyleTemplate={(item) => void openTemplateEditor(item)}
            onRequestDeleteStyleTemplate={requestStyleTemplateDelete}
            editingStyleTemplateIDs={editingStyleTemplateIDs()}
            styleTemplateListRevision={styleTemplateListRevision()}
            onClearStyleTemplate={clearStyleTemplate}
            onStyleTemplateEditorOpen={setStyleTemplateEditorOpen}
            onStyleTemplateDescription={updateStyleTemplateDescriptionDraft}
            onRestoreStyleTemplateDescription={restoreStyleTemplateDescriptionDraft}
            onRecipeMainPrompt={setRecipeMainPrompt}
            onRecipeExtraPrompt={setRecipeExtraPrompt}
            onUnsupportedReferenceUpload={showUnsupportedTemplateReferenceNotice}
            onCancel={() => recommendation.busy() ? void recommendation.cancel().catch(() => showFloatingNotice("error", "取消失败，请重试。")) : handleCancelGeneration()}
            onSubmit={handleSubmit}
            onKeyDown={handleKeyDown}
            onPickFile={pickReferenceFile}
            onPickVideoFrame={(slot) => {
              pendingVideoFrameSlot = slot
              videoFrameInputRef.click()
            }}
            onPasteImage={handlePasteReferenceImage}
            onDropFiles={handleDropFiles}
            onDropImageUrl={handleDropImageUrl}
            onRemoveAsset={(id) => setAssets((items) => items.filter((item) => item.id !== id))}
            onDoodleEdit={openDoodleEdit}
            onRemoveVideoFrame={(slot) => setVideoFrames(slot, undefined)}
            onSwapVideoFrames={() => replaceVideoFrames({ first: videoFrames.last, last: videoFrames.first })}
            onToolClick={() => { if (!showStudioWorkspace()) setStudioWorkspaceOverlayOpen(true) }}
            onReversePrompt={() => void handleReversePrompt()}
          />
        </section>
        <div
          class="absolute top-0 bottom-0 cursor-col-resize z-10"
          classList={{ hidden: !showStudioWorkspace() }}
          style={{ left: `${centerResizeLeft() + studioCenterWidth()}px`, width: "8px" }}
          onPointerDown={handleStudioCenterResize}
        />

      <Show when={!showStudioWorkspace() && studioWorkspaceOverlayOpen()}>
        <div
          class="absolute inset-0"
          style={{ "z-index": "39" }}
          onClick={(e) => {
            const hit = document.elementsFromPoint(e.clientX, e.clientY)
              .find(el => (el as HTMLElement).closest(".studio-assistant-editor-link"))
            if (hit) {
              const btn = (hit as HTMLElement).closest(".studio-assistant-editor-link") as HTMLElement | null
              btn?.click()
              return
            }
            tracker.interaction({ module: "studio", name: "workspace-overlay-close" })
            setStudioWorkspaceOverlayOpen(false)
          }}
        />
      </Show>
      <Show when={showStudioWorkspace() || studioWorkspaceOverlayOpen()}>
      <main
        class="studio-workspace"
        classList={{ "studio-workspace-overlay": !showStudioWorkspace() && studioWorkspaceOverlayOpen() }}
      >
        <Show when={isEditingWorkspaceMode() || showStudioCanvas() || isBusy() || templateCreatorTabOpen()} fallback={
          params.id && !hasLoadedSnapshot() ? null : (
            <div class="studio-empty-workspace">
              <StudioIntro />
            </div>
          )
        }>
        <section ref={setStudioCanvasEl} class="studio-canvas">
          <Show when={isEditingWorkspaceMode() || showStudioCanvas() || canvasTabImages().length > 0 || templateCreatorTabOpen()}>
          <Show when={isEditingWorkspaceMode()} fallback={
            <Show when={!boardEntry.open}>
            <StudioResultCanvas
              videoPlayerMount={() => studioPageRef}
              fullscreenMount={() => studioPageRef}
              status={effectiveStatus()}
              image={selectedImage()}
              result={canvasResult()}
              imageLabel={currentImageLabel()}
              selectedImageId={selectedImageId()}
              sdkUrl={globalSDK.url}
              directory={projectDir()}
              tabImages={canvasTabImages()}
              tabLabels={canvasTabLabels()}
              onDownload={() => void downloadCurrentImage()}
              downloadNotice={downloadNotice}
              onSelectImage={selectCanvasTab}
              onDeleteImage={(id) => {
                batch(() => {
                  // fallback 模式（无 tabs）：切换到文件管理
                  setShowFileManager(true)
                  setFileManagerDetailView(false)
                  setStudioViewPref("mode", "file-manager")
                  const allIds = result()?.images.map((img) => img.id) ?? []
                  setDeletedImageIds(new Set(allIds))
                  setSelectedImageId(undefined)
                  setSelectedResultId(undefined)
                })
              }}
              onCloseTab={closeCanvasTab}
              // 「涂鸦编辑」的显示条件与上传图片上的编辑角标相同：当前模型是 Seedream 5.0 Pro
              doodleEdit={styleModelId(styleModel()) === DOODLE_EDIT_STYLE_MODEL}
              onDoodleEdit={() => void openDoodleEditFromResult()}
              onOpenLayerSeparationDetails={openLayerSeparationDetails}
              onLayerSeparationEdit={openLayerSeparationResultEdit}
              onUpscale={openHD}
              onCutout={openCutout}
              onInpaint={openInpaint}
              onOutpaint={openOutpaint}
              onRegenerate={regenerateCurrentResult}
              onGenerateVideo={generateVideoFromSelectedImage}
              showVideoGeneration={canGenerateVideo()}
              regenerateDisabled={resultRegenerateDisabled(result())}
              actionDisabled={recommendationMode.taskBlocked()}
              showFileManagerTab={true}
              onFileManagerClick={() => {
                if (fileManagerDetailView()) {
                  if (showFileManager()) {
                    // 当前在详情页 → 返回网格视图
                    backFromFileManagerDetail()
                  } else {
                    // 从 canvas 切回来 → 恢复之前的详情视图及选中项
                    if (fileManagerDetailResultId && fileManagerDetailImageId) {
                      setSelectedResultId(fileManagerDetailResultId)
                      setSelectedImageId(fileManagerDetailImageId)
                    }
                    setShowFileManager(true)
                    setStudioViewPref("mode", "file-manager")
                  }
                } else if (canvasTabImages().length === 0) {
                  // 无图片 tab 时也允许从创建模板等一级视图切回文件管理
                  setShowFileManager(true)
                  setStudioViewPref("mode", "file-manager")
                } else {
                  setShowFileManager((v) => {
                    const next = !v
                    setStudioViewPref("mode", next ? "file-manager" : "canvas")
                    return next
                  })
                }
              }}
              showFileManager={showFileManager()}
              fileManagerDetailView={fileManagerDetailView()}
              onFileManagerBack={backFromFileManagerDetail}
              onFileManagerSelectMedia={(item: { id: string; turnID: string }) => {
                const turn = displayTurns().find((t) => t.result?.id === item.turnID || t.id === item.turnID)
                if (turn?.result) {
                  selectFileManagerMedia({ resultID: turn.result.id, imageID: item.id })
                }
              }}
              hideFileManagerFilter={studioLeftOverlayOpen() || fileManagerDetailView()}
              turns={displayTurns()}
              canGenerateVideo={canGenerateVideo()}
              fileManagerGenPending={fileManagerGenPending()}
              canvasView={canvasView()}
              templateCreatorTabOpen={templateCreatorTabOpen()}
              templateWorkspaces={templateWorkspaces()}
              activeTemplateWorkspaceKey={activeTemplateWorkspaceKey()}
              onGenerateStyleDescription={generateStyleDescription}
              onPublishTemplate={publishStudioTemplate}
              onSaveTemplate={saveStudioStyleTemplate}
              onSearchTemplateUsers={searchStudioTemplateUsers}
              onTemplateCreatorClick={activateTemplateWorkspace}
              onTemplateCreatorClose={closeTemplateCreator}
            >
              <Show when={canvasView() === "canvas" && showStudioCanvas() && canShowStudioDetails() && (canvasWidth() >= 700 || studioCanvasWidth() >= 700)}>
                <div class="studio-details-wrapper" classList={{ expanded: showStudioDetails() }}>
                  <button
                    class="studio-details-toggle"
                    onClick={() => { tracker.interaction({ module: "studio", name: "details-toggle", extend: JSON.stringify({ expanded: !showStudioDetails() }) }); setShowStudioDetails((v) => !v) }}
                    aria-label={showStudioDetails() ? "收起详情" : "展开详情"}
                  />
                  <Show when={showStudioDetails()}>
                    <aside
                      class="studio-details"
                      classList={{ "studio-details--layer-separation": result()?.capability === "image.layer-separation" }}
                    >
                      <StudioDetails
                        result={result()!}
                        image={selectedImage()}
                        selectedImageId={selectedImageId()}
                        imageLabel={currentImageLabel()}
                        sdkUrl={globalSDK.url}
                        directory={projectDir()}
                        regenerateDisabled={resultRegenerateDisabled(result())}
                        showVideoGeneration={canGenerateVideo()}
                        onSelectImage={(id) => {
                          const r = result()
                          batch(() => {
                            setShowStudioCanvas(true)
                            setShowFileManager(false)
                            setStudioViewPref("mode", "canvas")
                            if (r && canvasTabImages().some((tabImg) => r.images.some((img) => img.id === tabImg.id))) {
                              // 已有 tab → 只切选中
                              setSelectedImageId(id)
                              const imageIndex = r.images.findIndex((img) => img.id === id)
                              const tabImg = canvasTabImages().find((tabImg) => r.images.some((img) => img.id === tabImg.id))
                              if (tabImg && imageIndex !== -1) {
                                setCanvasTabLabels((prev) => ({
                                  ...prev,
                                  [tabImg.id]: canvasTabLabel(r, imageIndex),
                                }))
                              }
                              setDeletedImageIds(new Set<string>())
                              setWorkspaceImage(undefined)
                              setWorkspaceUploadRequested(false)
                              setMode("preview")
                              return
                            }
                            // 还没有 tab → 用第一张图创建 1 个 tab，展示点击的图片
                            const first = r?.images[0]
                            if (first) {
                              const imageIndex = r.images.findIndex((img) => img.id === id)
                              setSelectedImageId(id)
                              setCanvasTabImages((prev) => [...prev, first])
                              setCanvasTabLabels((prev) => ({ ...prev, [first.id]: canvasTabLabel(r, imageIndex) }))
                              setDeletedImageIds(new Set<string>())
                              setWorkspaceImage(undefined)
                              setWorkspaceUploadRequested(false)
                              setMode("preview")
                            }
                          })
                        }}
                        onRegenerate={regenerateCurrentResult}
                        onGenerateVideo={generateVideoFromSelectedImage}
                        onUpscale={openHD}
                        onCutout={openCutout}
                        onInpaint={openInpaint}
                        onOutpaint={openOutpaint}
                        onLayerEdit={openLayerSeparationLayerEdit}
                      />
                    </aside>
                  </Show>
                </div>
              </Show>
            </StudioResultCanvas>
            </Show>
          }>
            <Show when={!workspaceEditImage()}>
              <StudioWorkspaceUpload onUpload={uploadWorkspaceImage} accept={referenceImageAccept()} />
            </Show>
            <Show when={mode() === "hd" && workspaceEditImage()}>
              {(image) => (
                <StudioHDEditor
                  image={image()}
                  onClose={deleteWorkspaceImage}
                  onDelete={deleteWorkspaceImage}
                  onSubmit={submitHD}
                />
              )}
            </Show>
            <Show when={mode() === "cutout" && workspaceEditImage()}>
              {(image) => (
                <StudioCutoutEditor
                  image={image()}
                  busy={isActionBusy()}
                  onClose={deleteWorkspaceImage}
                  onDelete={deleteWorkspaceImage}
                  onSubmit={submitCutout}
                />
              )}
            </Show>
            <Show when={mode() === "outpaint" && workspaceEditImage()}>
              {(image) => (
                <StudioOutpaintEditor
                  busy={recommendationMode.taskBlocked()}
                  image={image()}
                  aspectRatio={aspectRatio()}
                  onAspectRatio={setAspectRatio}
                  onClose={deleteWorkspaceImage}
                  onDelete={deleteWorkspaceImage}
                  onSubmit={submitOutpaint}
                />
              )}
            </Show>
            <Show when={mode() === "inpaint" && workspaceEditImage()}>
              {(image) => (
                <StudioInpaintEditor
                  image={image()}
                  busy={isActionBusy()}
                  onClose={deleteWorkspaceImage}
                  onDelete={deleteWorkspaceImage}
                  onSubmit={submitInpaint}
                />
              )}
            </Show>
          </Show>
          </Show>
          <Show when={isBusy() && !isEditingWorkspaceMode() && !showStudioCanvas() && canvasTabImages().length === 0}>
            <div class="flex-1 flex flex-col items-center justify-center text-center">
              <StudioEmptyState />
            </div>
          </Show>
        </section>
        </Show>
        </main>
        </Show>
      </Show>
      <input ref={fileInputRef!} type="file" accept={referenceImageAccept()} multiple={effectiveMaxReferenceImages() !== 1} class="hidden" onChange={handleFileChange} />
      <input ref={videoFrameInputRef!} type="file" accept=".png,.jpg,.jpeg" class="hidden" onChange={handleVideoFrameFileChange} />
      <Show when={videoRiskDialogOpen()}>
        <StudioVideoRiskDialog onCancel={cancelVideoRiskDialog} onConfirm={confirmVideoRiskDialog} />
      </Show>
      <Show when={pendingDeleteTemplate()}>
        {(template) => (
          <StudioStyleTemplateDeleteDialog
            templateTitle={template().title}
            deleting={templateDeleting()}
            onCancel={cancelStyleTemplateDelete}
            onConfirm={() => void confirmStyleTemplateDelete()}
          />
        )}
      </Show>
      <Show when={layerEditState()}>
        {(state) => (
          <StudioLayerEditDialog
            image={state().image}
            result={state().result}
            sdkUrl={globalSDK.url}
            directory={projectDir()}
            busy={isBusy()}
            onClose={() => setLayerEditState(undefined)}
          />
        )}
      </Show>
      <Show when={doodleEditAsset()}>
        {(asset) => (
          <StudioDoodleEditDialog
            image={asset()}
            // 图层分离的图层作为上传的图片元素预先放入画布
            initialImages={doodleEditInitialImages()}
            // 重新编辑时用它恢复成发送前的状态
            restore={doodleEditRestore()}
            // 当前会话的任务正在生成中：不能发送，任务结束或取消后恢复
            busy={isBusy()}
            onClose={() => {
              setDoodleEditAsset(undefined)
              setDoodleEditRestore(undefined)
              setDoodleEditInitialImages(undefined)
            }}
            // 主体识别：切到矩形框选工具时，让后端把图片拆成一个个主体
            onRecognize={recognizeDoodleSubjects}
            onSend={(request) => {
              // 涂鸦编辑里点击发送：关闭弹框，把编辑后的图片（带涂鸦标记）和用坐标指定主体的提示词作为一次交互编辑发送
              setDoodleEditAsset(undefined)
              setDoodleEditInitialImages(undefined)
              void runGeneration({
                capability: "image.generate",
                // 涂鸦编辑固定使用 Seedream 5.0 Pro：记录按它保存，不随会话输入区当前选择的模型变化
                styleModel: DOODLE_EDIT_STYLE_MODEL,
                // 会话里显示的是用户输入的内容（其中的主体物显示为标记）；发给模型的是用坐标指定主体的提示词。
                // prompt 是后端实际传给模型的执行提示词，必须用带坐标的 editPrompt；detailPrompt 保留用户可读的原文。
                prompt: request.editPrompt,
                displayPrompt: request.prompt,
                detailPrompt: request.prompt,
                detailTitle: buildStudioDisplayPrompt(request.prompt),
                effectivePrompt: request.editPrompt,
                // 图片设置（与会话区的图片设置相同）：生成图片的数量、选择的比例；自定义尺寸的宽高只在选了「自定义」时传递。
                // 预设比例下不传宽高：这里按「传入了宽高」判断是否为自定义尺寸，传了这次生成就会被记成自定义尺寸、不再保存所选的比例；
                // 输出尺寸由后端按分辨率档位（extra.resolution）和比例查分辨率映射表得到
                count: request.count,
                aspectRatio: request.aspectRatio as StudioAspectRatio,
                ...(doodleEditOutputSize(request) ?? {}),
                // 主体物的名称（主体1、主体2…）和对应的图片：生成过程中和完成后，会话里的气泡都用它显示标记
                mentionImages: Object.fromEntries(request.regions.map((region) => [region.name, region.image]).filter(([, image]) => Boolean(image))),
                // 交互编辑只接受一张图：主体物的位置已经写在提示词里
                referenceImages: [request.image],
                extra: {
                  imageTool: "internel",
                  // 标记这是一次涂鸦编辑的交互编辑：后端据此决定任务类型
                  doodleEdit: true,
                  resolution: request.resolution,
                  // 提示词里用坐标指定主体的标记不能被改写
                  skipPromptRefine: true,
                  // 框选的主体物：序号和相对整张图片的位置
                  doodleRegions: request.regions.map(({ index, x, y, width, height }) => ({ index, x, y, width, height })),
                  // 发送前的完整状态：点击「重新编辑」时用它重新打开涂鸦编辑弹框（其中的图片在保存时存成文件）
                  doodleEditState: request.state as unknown,
                },
              })
            }}
          />
        )}
      </Show>
      <Show when={isOverlayMode() && studioLeftOverlayOpen()}>
        <div
          style={{
            position: "absolute",
            inset: "0",
            "z-index": "100",
          }}
          onClick={() => { tracker.interaction({ module: "studio", name: "left-overlay-close" }); setStudioLeftOverlayOpen(false) }}
        />
        <aside
          style={{
            position: "absolute",
            top: "0",
            left: "0",
            bottom: "0",
            width: "220px",
            "--sidebar-width": "220px",
            "z-index": "101",
            background: "linear-gradient(166deg, #ffffff 0%, #fdfeff 48%, #e9f5ff 99%)",
            "border-right": "1px solid var(--border-weak-base)",
            "box-shadow": "4px 0 24px rgba(0, 0, 0, 0.12)",
            overflow: "hidden",
          }}
        >
          <StudioSidebar
            directory={projectDir()}
            onSessionDeleted={notifyBoardDeleted}
            routeSlug={routeSlug()}
            historyActive={historyOpen() && !collection()}
            onOpenHistory={() => {
              setStudioLeftOverlayOpen(false)
              openStudioHistory()
            }}
            onOpenAll={(mode) => { setStudioLeftOverlayOpen(false); openStudioHistory(mode) }}
            onNewBoard={startNewStudioBoard}
            onNewConversation={() => {
              setStudioLeftOverlayOpen(false)
              startNewStudioConversation()
            }}
            thumbnails={studioThumbnails.thumbnails}
            thumbnailsLoading={studioThumbnails.loading()}
            onLoadThumbnails={(sessions) => studioThumbnails.loadThumbnails(sessions)}
          />
        </aside>
      </Show>
      </div>
      <Show when={boardEntry.open ? boardEntry.editorID : undefined} keyed>
        {(_editorID) => (
          <Suspense
            fallback={
              <div
                style={{
                  position: "absolute",
                  inset: "0",
                  background: "#f7f8fb",
                  color: "#85899c",
                  display: "grid",
                  "place-items": "center",
                }}
              >
                正在准备画布…
              </div>
            }
          >
            <StudioBoard
              audioBadge={{
                get show() { return !videoAudioSettingStore.seen },
                dismiss: () => setVideoAudioSettingStore("seen", true),
              }}
              onListStyleTemplates={listStudioStyleTemplates}
              styleTemplateListRevision={styleTemplateListRevision()}
              directory={projectDir()}
              http={server.current?.http ?? { url: "" }}
              sessionID={params.id}
              initialCard={boardEntry.initialCard}
              userIdx={uiplusUserAccount()}
              demo={!params.id && import.meta.env.VITE_STUDIO_BOARD_DEMO === "true"}
              title={
                sessionTitle(
                  activeStudioSession()?.title ?? dataStore.session.find((session) => session.id === params.id)?.title,
                ) ?? "未命名画布"
              }
              thumbnails={studioThumbnails.thumbnails}
              loadSessions={loadBoardSessions}
              loadThumbnails={(sessions) => void studioThumbnails.loadThumbnails(sessions)}
              onBoardThumbnail={(id, cover) => {
                boardSessionIDs.add(id)
                studioThumbnails.setBoardThumbnail(id, cover)
              }}
              onRenameSession={async (id, title) => {
                await globalSDK
                  .createClient({ directory: projectDir() })
                  .session.update({ sessionID: id, title }, { throwOnError: true })
                setSyncStore("session", (session) => session.id === id, "title", title)
                window.dispatchEvent(new CustomEvent("octo:session-renamed", { detail: { sessionID: id, title } }))
              }}
              onSelectSession={async (id) => {
                if (!id) return startNewStudioBoard()
                boardSessionIDs.add(id)
                navigate(`/${routeSlug()}/studio/${id}${boardFromAssets() ? `?from=assets&returnTo=${encodeURIComponent(collection() ? location.pathname + location.search : new URLSearchParams(location.search).get("returnTo") ?? location.pathname + location.search)}` : ""}`)
              }}
              createSession={(creationID) => createStudioSession("未命名画布", "board", creationID)}
              onSessionCreated={(id) => {
                boardSessionIDs.add(id)
                setBoardEntry("initialCard", undefined)
                pendingBoardSessionID = id
                navigate(`/${routeSlug()}/studio/${id}${boardFromAssets() ? `?from=assets&returnTo=${encodeURIComponent(collection() ? location.pathname + location.search : new URLSearchParams(location.search).get("returnTo") ?? location.pathname + location.search)}` : ""}`, { replace: true })
              }}
              onRetryPermission={retryPermission}
              onBusy={(id, busy) => setStudioSessionGenerating(id, busy, "board")}
              onExit={() => {
                const fromAssets = boardFromAssets()
                const target = exitStudioBoard({
                  base: `/${routeSlug()}/studio`,
                  directory: homeDirectory(),
                  search: location.search,
                  sessionID: params.id,
                  setStudio: layout.lastSessionPerTab.setStudio,
                })
                setBoardEntry({ tab: "board", open: false, initialCard: undefined })
                if (target) navigate(target)
                if (fromAssets) return
                requestAnimationFrame(() => studioPageRef.querySelector<HTMLButtonElement>("#studio-board-tab")?.focus())
              }}
            />
          </Suspense>
        )}
      </Show>
    </div>
  )
}
