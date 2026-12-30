import { boardTemplateContent, boardTemplateReferenceLimit, changeBoardTemplate } from "@opencode-ai/core/studio-board-template"
import { StudioTemplateDefinition, restoreStyleTemplateUsage, templateUsageMetadata, templateFixedImages, templateReferenceImageUrls } from "@opencode-ai/core/studio-style-template"
import { styleTemplateTargetModel } from "../studio-style-template-utils"
import { showFloatingNotice } from "@/components/floating-notice"
import type { StudioStyleTemplateListInput, StudioStyleTemplateListResult } from "../studio-style-template-menu"
import { Graph, Path, Point, Shape, type Edge, type Node } from "@antv/x6"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import {
  batch,
  createEffect,
  createMemo,
  createUniqueId,
  For,
  getOwner,
  onCleanup,
  onMount,
  runWithOwner,
  Show,
  untrack,
} from "solid-js"
import { selectBoardThumbnail, type BoardThumbnail } from "@opencode-ai/core/studio-board-thumbnail"
import { boardPrompt } from "@opencode-ai/core/studio-board-mention"
import { studioReferenceNames } from "@opencode-ai/core/studio-mentions"
import { boardEdit, undoBoardEdit, copyBoardCards, type BoardEdit } from "@opencode-ai/core/studio-board-edit"
import { createStore, reconcile as reconcileStore } from "solid-js/store"
import { render } from "solid-js/web"
import {
  type BoardDocument,
  type BoardSettings,
  type BoardReference,
  BoardDraft,
  BoardSnapshot,
  BOARD_MIN_ZOOM,
  BOARD_MAX_ZOOM,
  BOARD_UPSCALE_PROMPT,
  BOARD_CUTOUT_PROMPT,
  boardImageOperationName,
  boardFrameSourceCount,
  boardReferenceSlots,
  boardClearsLegacyReferences,
  changeBoardVideoInputMode,
  boardGenerationError,
  boardReferenceActive,
  boardEdgeRole,
  BOARD_VIDEO_REFERENCE_LIMIT,
  BOARD_CARD_LIMIT,
  BOARD_TITLE_LIMIT,
  boardCardMediaRef,
  boardImageUploadError,
  recoverBoardDraft,
  type BoardSubmission,
} from "@opencode-ai/core/studio-board"
import { studioPermissionState } from "../studio-permission-store"
import { studioModelUnavailableMessage } from "@opencode-ai/core/studio/model-availability"
import { createBoardOperations } from "./studio-board-operations"
import { createBoardSettings } from "./studio-board-settings"
import { isSeedreamStyleModel, referenceImageLimit, styleModelId } from "../data"
import { originalMediaSrc, resolveStudioMediaUrl } from "../studio-media"
import {
  batchSaveStudioMedia,
  isEditorGenerationCapability,
  prepareStudioMediaDownload,
  saveStudioMediaDownload,
  type StudioHDMode,
  type StudioInpaintMode,
} from "../studio-shared"
import {
  prepareStudioImageOperation,
  prepareStudioOutpaintImage,
  resizeStudioCompositeImage,
} from "../studio-edit-image"
import { STUDIO_OUTPAINT_PROMPT } from "@opencode-ai/core/studio-outpaint"
import { createStudioOutpaint, type StudioOutpaintInput } from "../studio-outpaint-stage"
import { createStudioInpaintDrawing, studioInpaintPrompt, type StudioInpaintInput } from "../studio-inpaint-canvas"
import { tracker } from "@/utils/tracker"
import { usePlatform } from "@/context/platform"
import type { StudioGenerationResult, StudioImage } from "../types"
import type { HistoryMedia } from "../studio-history-store"
import { authTokenFromCredentials } from "@/utils/server"
import { StudioFullscreenImage } from "../studio-fullscreen-image"
import { createStudioDialogFocus } from "../studio-dialog-focus"
import { StudioVideoPlayer } from "../studio-video-player"
import {
  boardResponse,
  boardImportRequest,
  boardImportResponse,
  boardBackup,
  readBoardBackup,
  createBoardRequest,
  BoardRequestError,
  boardErrorMessage,
  type BoardGenerationRequest,
  type BoardImportRequest,
} from "./studio-board-api"
import {
  boardBusy,
  boardFailed,
  boardRebootable,
  boardMedia,
  boardCover,
  boardDisplayedMedia,
  boardReferences,
  boardReferencesPending,
  boardConnectionError,
  boardConnectionRole,
  boardVideoInputReady,
  boardWheelZoom,
  boardDocumentJSON,
  boardDocumentSnapshot,
  boardNextCardPosition,
  BOARD_CARD_TITLE_LIMIT,
  boardCardSize,
  boardCanGenerate,
  normalizeBoardSettings,
  normalizeBoardDraft,
  emptyBoard,
  newBoardCard,
  type BoardCard,
  type BoardResults,
} from "./studio-board-state"
import { StudioBoardCardView } from "./studio-board-card"
import { StudioBoardMediaToolbar } from "./studio-board-media-toolbar"
import { StudioBoardVideo } from "./studio-board-video"
import { StudioBoardComposer } from "./studio-board-composer"
import { StudioBoardUpscale } from "./studio-board-upscale"
import { StudioBoardInpaint } from "./studio-board-inpaint"
import { StudioBoardOutpaint } from "./studio-board-outpaint"
import { StudioBoardResults } from "./studio-board-results"
import { StudioBoardHeader, type BoardSessionPage } from "./studio-board-header"
import { StudioBoardTools } from "./studio-board-tools"
import { StudioBoardIcon } from "./studio-board-icon"
import { boardAssetImageFile, prepareBoardImageUpload } from "./studio-board-upload"
import { studioImageDimensionError, studioImageFileError } from "../studio-upload-validation"
import type { ThumbnailMap } from "../session-thumbnail"
import "./studio-board.css"

const WIDTH = 300
const HEIGHT = 300
const LINK_OVERLAYS =
  ".studio-board-composer,.studio-board-tools,.studio-board-header,.studio-board-results,.studio-board-context,.studio-board-footer,.studio-board-assets-overlay,.studio-board-selection-tools"
const hosts = new Map<string, HTMLElement>()
const edgeStyle = {
  zIndex: 0,
  router: { name: "normal" },
  connector: { name: "studio-board-bezier" },
  attrs: {
    line: { stroke: "#C2C2C2", strokeWidth: 1.5, sourceMarker: null, targetMarker: null },
    wrap: { strokeWidth: 18 },
  },
}
Graph.registerConnector(
  "studio-board-bezier",
  (source, target, _route, options) => {
    const offset = Math.max(60, Math.abs(target.x - source.x) / 2)
    const path = new Path()
    path.appendSegment(Path.createSegment("M", source))
    path.appendSegment(
      Path.createSegment("C", source.x + offset, source.y, target.x - offset, target.y, target.x, target.y),
    )
    return options.raw ? path : path.serialize()
  },
  true,
)
Graph.registerConnectionPoint(
  "studio-board-card-border",
  (line, view, _magnet, _options, type) => {
    const box = view.cell.getBBox()
    // Titles live outside the node; edges terminate on the rounded media border.
    return new Point(type === "source" ? box.right : box.left, box.center.y)
  },
  true,
)
function cardTerminal(cell: string, port: string) {
  return { cell, port, connectionPoint: { name: "studio-board-card-border" } }
}
Shape.HTML.register({
  shape: "studio-board-card",
  width: WIDTH,
  height: HEIGHT,
  effect: [],
  html: (cell) => hosts.get(cell.id) ?? document.createElement("div"),
})

export default function StudioBoard(props: {
  directory: string
  http: { url: string; username?: string; password?: string }
  sessionID?: string
  userIdx?: string
  demo?: boolean
  audioBadge?: { show: boolean; dismiss: () => void }
  title?: string
  initialCard?: BoardCard
  thumbnails?: ThumbnailMap
  loadSessions?: (cursor?: string) => Promise<BoardSessionPage>
  loadThumbnails?: (sessions: BoardSessionPage["sessions"]) => void
  onRenameSession?: (id: string, title: string) => Promise<void>
  onSelectSession?: (id?: string) => void | Promise<void>
  onThumbnail?: (id: string, result: StudioGenerationResult) => void
  onBoardThumbnail?: (id: string, cover: BoardThumbnail) => void
  onCanvasCover?: (id: string, media?: StudioImage) => void
  createSession: (creationID: string) => Promise<string | undefined>
  onSessionCreated: (id: string) => void
  onExit: () => void
  onBusy?: (sessionID: string, busy: boolean) => void
  onListStyleTemplates?: (input: StudioStyleTemplateListInput) => Promise<StudioStyleTemplateListResult>
  styleTemplateListRevision?: number
  onRetryPermission: () => void
}) {
  const owner = getOwner()
  const zoomMenuID = createUniqueId()
  const modifier = usePlatform().os === "macos" || /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"
  const scope = { http: { ...props.http }, directory: props.directory }
  const recentSettings = createBoardSettings({ url: scope.http.url, directory: scope.directory, userIdx: props.userIdx })
  const [state, setState] = createStore({
    document: emptyBoard(),
    results: {} as BoardResults,
    selectedIDs: [] as string[],
    sessionID: props.sessionID,
    creationID: String(crypto.randomUUID()),
    recovery: "",
    savedDocumentJSON: boardDocumentJSON(emptyBoard()),
    revision: 0,
    ready: !!props.demo,
    initializing: false,
    loading: false,
    saving: false,
    exiting: false,
    saveError: "",
    error: "",
    notice: "",
    resultsCardID: "",
    resultsDisplayID: "",
    inspectGenerationID: "",
    fullscreenMedia: undefined as StudioImage | undefined,
    menuTab: "",
    zoom: 1,
    zoomMenu: false,
    toolMenu: false,
    tool: "select" as "select" | "pan",
    middlePan: false,
    spacePan: false,
    menu: undefined as
      | {
          x: number
          y: number
          point: { x: number; y: number }
          sourceID?: string
          previewID?: string
          side?: "left" | "right"
          role?: "reference" | "firstFrame" | "lastFrame"
        }
      | undefined,
    anchor: { left: 0, top: 0, width: 544 },
    resultsWidth: 640,
    resultsFitLocked: false,
    resultsFitSize: undefined as { width: number; height: number } | undefined,
    resultsOffset: undefined as { x: number; y: number } | undefined,
    resultsAnchor: { left: 16, top: 76 },
    mediaToolbarAnchor: { left: 0, top: 0 },
    video: undefined as { cardID: string; source: BoardReference } | undefined,
    upscaleCardID: "",
    cutoutCardID: "",
    inpaint: undefined as
      | { cardID: string; generationID: string; mediaID: string; image: string; url: string }
      | undefined,
    inpaintMode: "qwen_image_edit" as StudioInpaintMode,
    inpaintBrush: 40,
    inpaintPrompt: "",
    inpaintError: "",
    inpaintAnchor: { left: 0, top: 0, width: 488 },
    outpaint: undefined as { cardID: string; generationID: string; mediaID: string; url: string } | undefined,
    outpaintPrompt: "",
    outpaintError: "",
    outpaintAnchor: { left: 0, top: 0, width: 440 },
    upscaleMode: "restoration_8k" as StudioHDMode,
    derivedPreparing: false,
    uploadingImages: false,
    submissionErrors: {} as Record<string, string>,
    marquee: undefined as { x: number; y: number; width: number; height: number } | undefined,
    historyCovers: {} as Record<string, { generationID?: string; cover: NonNullable<BoardCard["cover"]> } | undefined>,
    suppressedFailureIDs: [] as string[],
    guides: {} as { x?: number; y?: number },
    draggingCard: false,
    layoutMenu: false,
    context: undefined as { x: number; y: number; point: { x: number; y: number }; blank: boolean } | undefined,
    selectedGroupID: "",
    dropGroupIDs: [] as string[],
    renameGroupID: "",
    groupTitle: "",
    mini: false,
    historyCount: 0,
    undoing: false,
    geometry: 0,
    size: { width: 1000, height: 800 },
    assetsOpen: false,
    assetsLoading: false,
    assetsLoadingMore: false,
    importing: false,
    pendingImport: undefined as BoardImportRequest | undefined,
    assetsError: "",
    assets: [] as HistoryMedia[],
    assetsCursor: undefined as string | undefined,
  })
  // Viewport changes are frequent; validate the unchanged card graph only once.
  const documentContent = createMemo(() =>
    boardDocumentSnapshot({ ...state.document, viewport: { x: 0, y: 0, zoom: 1 } }),
  )
  const documentJSON = createMemo(() =>
    JSON.stringify({ ...documentContent(), viewport: { ...state.document.viewport } }),
  )
  const panning = () => state.tool === "pan" || state.middlePan || state.spacePan
  const dirty = () => documentJSON() !== state.savedDocumentJSON
  const operations = createBoardOperations()
  const roots = new Map<string, () => void>()
  const cardSizes = new Map<string, { width: number; height: number }>()
  const tokens = new Map<string, number>()
  const reboots = new Map<string, string>()
  const pending = new Map<string, BoardGenerationRequest>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const selected = createMemo(() =>
    !state.selectedGroupID && state.selectedIDs.length === 1 ? state.document.cards.find((card) => card.id === state.selectedIDs[0]) : undefined,
  )
  const references = createMemo(() =>
    selected() ? boardReferences(state.document, selected()!.id, state.results) : [],
  )
  function referenceCapacityWarning(card: BoardCard) {
    const limit = card.kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardTemplateReferenceLimit(card.draft)
    if (boardReferenceSlots(state.document, card.id, boardReferences(state.document, card.id, state.results)).length > limit)
      return `当前模型最多支持 ${limit} 张参考图，请移除多余引用`
  }
  function referenceWarning(card: BoardCard) {
    const capacity = referenceCapacityWarning(card)
    if (capacity) return capacity
    if (boardReferencesPending(state.document, card, state.results)) return
    if (card.draft.styleTemplate) {
      const error = boardGenerationError(card.kind, { prompt: "", settings: card.draft.settings, references: boardReferences(state.document, card.id, state.results), styleTemplate: card.draft.styleTemplate })
      if (error) return error
    }
  }
  const showMentionEntry = () =>
    selected()?.kind === "image" && isSeedreamStyleModel(selected()!.draft.settings.styleModel) && selected()?.draft.styleTemplate?.definition.prompt_setting !== "not_supported" && selected()?.draft.styleTemplate?.definition.reference_image_setting !== "not_supported"
  const busy = () =>
    state.importing ||
    !!state.pendingImport ||
    state.uploadingImages ||
    state.derivedPreparing ||
    operations.busy() ||
    state.document.cards.some((card) => card.taskLinks.some((link) => boardBusy(state.results[link.generationID])))
  const awaitingRecovery = () =>
    state.initializing || state.loading || !state.ready || !!state.error || !!state.recovery
  const request = createBoardRequest(scope.http, scope.directory)
  const mediaURL = (value?: string) =>
    value?.startsWith("/studio/board-demo/")
      ? value
      : resolveStudioMediaUrl({ value, sdkUrl: scope.http.url, directory: scope.directory })
  const backupKey = (id = state.sessionID) => `studio.board.backup:${scope.http.url}:${scope.directory}:${id ?? "new"}`
  const current = (card: BoardCard) => state.results[card.currentGenerationID ?? ""]
  const historyCover = (card: BoardCard) => {
    const chosen = state.historyCovers[card.id]
    const shown = card.preview ?? card.cover
    return (
      !!chosen &&
      chosen.generationID === card.currentGenerationID &&
      chosen.cover.generationID === shown?.generationID &&
      chosen.cover.mediaID === shown?.mediaID &&
      !!boardDisplayedMedia(card, state.results)
    )
  }
  const locked = (card: BoardCard) =>
    !!operations.state[card.id] || card.taskLinks.some((link) => boardBusy(state.results[link.generationID]))
  const submissionError = (card: BoardCard) => {
    if (card.currentGenerationID || locked(card)) return
    return state.submissionErrors[card.id] ||
      (card.operation ? `${boardImageOperationName(card.operation.capability)}任务尚未提交，可重新提交` : undefined)
  }
  const showFailure = (card: BoardCard) =>
    !operations.state[card.id] &&
    (!!submissionError(card) ||
      (!state.suppressedFailureIDs.includes(card.currentGenerationID ?? "") && boardFailed(current(card)))) &&
    !historyCover(card)
  const editingBlocked = (card: BoardCard) =>
    state.exiting ||
    state.undoing ||
    awaitingRecovery() ||
    locked(card) ||
    state.derivedPreparing ||
    state.importing ||
    !!state.pendingImport
  // Only canvas generation uses card-level locking; keep busy() for board-wide operations.
  const generationBlocked = (card?: BoardCard) => !card || editingBlocked(card) || state.uploadingImages
  const inpaintDrawing = createStudioInpaintDrawing({
    source: () => state.inpaint?.url,
    key: () => state.inpaint && `${state.inpaint.generationID}:${state.inpaint.mediaID}`,
    brushSize: () => state.inpaintBrush,
    busy: () => generationBlocked(selected()),
  })
  createEffect(() => {
    const edit = state.video
    if (!edit) return
    const card = selected()
    const media =
      card && boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
    if (
      card?.id !== edit.cardID ||
      media?.generationID !== edit.source.generationID ||
      media?.mediaID !== edit.source.mediaID
    )
      setState("video", undefined)
  })
  const outpaintEditor = createStudioOutpaint({
    source: () => state.outpaint?.url,
    key: () => state.outpaint && `${state.outpaint.generationID}:${state.outpaint.mediaID}`,
    busy: () => generationBlocked(selected()) || !!state.saveError,
    stage: { width: 768, height: 768 },
  })
  createEffect(() => {
    const edit = state.outpaint
    if (!edit) return
    const card = selected()
    const media =
      card && boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
    if (card?.id !== edit.cardID || media?.generationID !== edit.generationID || media?.mediaID !== edit.mediaID)
      setState("outpaint", undefined)
  })
  createEffect(() => {
    const edit = state.inpaint
    if (!edit) return
    const card = selected()
    const media =
      card && boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
    if (card?.id !== edit.cardID || media?.generationID !== edit.generationID || media?.mediaID !== edit.mediaID)
      setState("inpaint", undefined)
  })
  let board!: HTMLDivElement
  let canvas!: HTMLDivElement
  let zoomTools!: HTMLDivElement
  let zoomTrigger!: HTMLButtonElement
  let uploadInput: HTMLInputElement | undefined
  let boardUploadInput!: HTMLInputElement
  let uploadRole: "reference" | "firstFrame" | "lastFrame" = "reference"
  let uploadCardID: string | undefined
  let composer: HTMLDivElement | undefined
  let assetsPanel: HTMLElement | undefined
  createStudioDialogFocus(
    () => assetsPanel,
    () => state.assetsOpen,
  )
  let dropdown: HTMLDivElement | undefined
  const menuButtons = new Map<string, HTMLElement>()
  let graph: Graph | undefined
  let disposed = false
  let fittingResults = false
  let frame = 0
  let groupsDirty = true
  let geometryDirty = true
  let wheelFrame = 0
  let wheelZoom: number | undefined
  let gesture: { zoom: number; scale: number; x: number; y: number } | undefined
  let wheelPoint = { x: 0, y: 0 }
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let saveChain = Promise.resolve()
  let initialBackup: ReturnType<typeof boardBackup.parse> | undefined
  let initialCard = props.initialCard && boardDocumentSnapshot({ ...emptyBoard(), cards: [props.initialCard] }).cards[0]
  let creating: Promise<string | undefined> | undefined
  let titleChange: Promise<void> | undefined
  let stopFlow = () => {}
  let temporaryEdge: Edge | undefined
  let selectionStart: { x: number; y: number; clientX: number; clientY: number; selectedIDs: string[] } | undefined
  const history: BoardEdit[] = []
  const portStates = new WeakMap<Node, string>()
  let clipboard: { document: ReturnType<typeof emptyBoard>; ids: string[]; groupIDs: string[]; count: number } | undefined
  let drag:
    | {
        before: BoardDocument
        origin: { x: number; y: number }
        positions: { id: string; x: number; y: number }[]
        id: string
        x: number
        y: number
        moved: boolean
      }
    | undefined
  let linking:
    | { id: string; side: "left" | "right"; port: string; x: number; y: number; moved: boolean; edge?: Edge }
    | undefined
  let groupResize: { id: string; handle: string; x: number; y: number; bounds: { x: number; y: number; width: number; height: number } } | undefined
  let suppressClick = false
  let uploadPoint: { x: number; y: number } | undefined
  let outpaintPositionID = ""
  createEffect(() => {
    const edit = state.outpaint
    if (outpaintPositionID && outpaintPositionID !== edit?.cardID) {
      const card = state.document.cards.find((card) => card.id === outpaintPositionID)
      const node = graph?.getCellById(outpaintPositionID)
      if (card && node?.isNode()) node.position(card.position.x, card.position.y)
      outpaintPositionID = ""
      updateAnchor()
    }
    if (!edit || !outpaintEditor.state.ready) return
    const card = state.document.cards.find((card) => card.id === edit.cardID)
    const node = graph?.getCellById(edit.cardID)
    if (!card || !node?.isNode()) return
    outpaintPositionID = card.id
    node.position(
      card.position.x + outpaintEditor.rect().x - outpaintEditor.image().x,
      card.position.y + outpaintEditor.rect().y - outpaintEditor.image().y,
    )
    updateAnchor()
  })

  function notify(message: string) {
    clearTimeout(noticeTimer)
    setState("notice", message)
    noticeTimer = setTimeout(() => setState("notice", ""), 1800)
  }
  async function downloadMedia(card: BoardCard) {
    const media = boardDisplayedMedia(card, state.results)
    if (!media) return
    const source = mediaURL(originalMediaSrc(media))
    if (!source) return
    const prepared = await prepareStudioMediaDownload({
      source,
      fallbackMime: card.kind === "video" ? "video/mp4" : "image/png",
    })
    tracker.interaction({
      module: "studio",
      name: "download",
      extend: JSON.stringify({ name: prepared.label, url: source }),
    })
    const result = await saveStudioMediaDownload({ source, ...prepared })
    if (disposed) return
    if (result.saved) notify("下载成功")
    if (result.fallback) notify("部分文件无法保存，已转交浏览器下载，请注意浏览器下载列表")
  }
  function toggleUpscale() {
    const card = selected()
    if (!card || card.kind !== "image" || editingBlocked(card) || !boardDisplayedMedia(card, state.results)) return
    setState("menuTab", "")
    setState("inpaint", undefined)
    setState("outpaint", undefined)
    setState("video", undefined)
    setState("upscaleCardID", state.upscaleCardID === card.id ? "" : card.id)
    setState("upscaleMode", "restoration_8k")
    updateAnchor()
  }
  function toggleInpaint() {
    const card = selected()
    if (!card || card.kind !== "image" || generationBlocked(card)) return
    if (state.inpaint?.cardID === card.id) {
      setState("inpaint", undefined)
      return
    }
    const item = boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
    const url = item && mediaURL(originalMediaSrc(item.media))
    if (!item || !url) return
    batch(() => {
      setState("outpaint", undefined)
      setState("video", undefined)
      setState("upscaleCardID", "")
      setState("menuTab", "")
      setState("inpaintMode", "qwen_image_edit")
      setState("inpaintBrush", 40)
      setState("inpaintPrompt", "")
      setState("inpaintError", "")
      setState("inpaint", {
        cardID: card.id,
        generationID: item.generationID,
        mediaID: item.mediaID,
        image: originalMediaSrc(item.media),
        url,
      })
    })
    updateAnchor()
  }
  function generateInpaint() {
    if (!state.inpaint || generationBlocked(selected()) || !inpaintDrawing.state.ready) return
    inpaintDrawing.finish()
    if (!inpaintDrawing.state.hasDrawing && !state.inpaintPrompt.trim()) return
    try {
      generateDerived("image.inpaint", {
        prompt: state.inpaintPrompt.trim(),
        mode: state.inpaintMode,
        brushSize: state.inpaintBrush,
        sourceImage: state.inpaint.image,
        compositeImage: inpaintDrawing.composite(),
        hasDrawing: inpaintDrawing.state.hasDrawing,
      })
    } catch (error) {
      setState("inpaintError", boardErrorMessage(error))
    }
  }
  function toggleOutpaint() {
    const card = selected()
    if (!card || card.kind !== "image" || generationBlocked(card)) return
    if (state.outpaint?.cardID === card.id) {
      setState("outpaint", undefined)
      return
    }
    const item = boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
    const url = item && mediaURL(originalMediaSrc(item.media))
    if (!item || !url) return
    batch(() => {
      setState("upscaleCardID", "")
      setState("inpaint", undefined)
      setState("menuTab", "")
      setState("video", undefined)
      setState("outpaintPrompt", "")
      setState("outpaintError", "")
      setState("outpaint", { cardID: card.id, generationID: item.generationID, mediaID: item.mediaID, url })
    })
    updateAnchor()
  }
  function generateOutpaint() {
    if (!state.outpaint || !outpaintEditor.canSubmit()) return
    outpaintEditor.finish()
    generateDerived("image.outpaint", undefined, outpaintEditor.input(state.outpaintPrompt))
  }
  function toggleVideo() {
    const card = selected()
    if (
      !card ||
      card.kind !== "image" ||
      props.demo ||
      generationBlocked(card) ||
      state.saveError ||
      studioPermissionState.status !== "ready" ||
      !studioPermissionState.video
    )
      return
    if (state.video?.cardID === card.id) {
      setState("video", undefined)
      return
    }
    const item = boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
    if (!item) return
    batch(() => {
      setState("menuTab", "")
      setState("upscaleCardID", "")
      setState("inpaint", undefined)
      setState("outpaint", undefined)
      setState("video", {
        cardID: card.id,
        source: {
          sourceID: card.id,
          generationID: item.generationID,
          mediaID: item.mediaID,
          title: card.title,
          image: originalMediaSrc(item.media),
          role: "firstFrame",
        },
      })
    })
    updateAnchor()
  }
  async function uploadVideoFiles(files: File[]) {
    const assets: BoardCard["draft"]["assets"] = []
    setState("derivedPreparing", true)
    await enqueueWrite(async () => {
      const sessionID = await ensureSession()
      if (disposed || !sessionID) throw new Error("无法创建画布会话")
      const results = await Promise.allSettled(
        files.map(async (file) => {
          const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () =>
              typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("读取图片失败"))
            reader.onerror = () => reject(new Error("读取图片失败"))
            reader.readAsDataURL(file)
          })
          const id = crypto.randomUUID()
          const uploaded = await request<{ path: string }>("/artifact/upload", "POST", {
            sessionId: sessionID,
            filename: `board-${id}.${file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : "png"}`,
            content: data.slice(data.indexOf(",") + 1),
          })
          if (!uploaded.path) throw new Error("上传失败，未返回素材路径")
          return { id, name: file.name, url: uploaded.path, role: "reference" as const }
        }),
      )
      assets.push(...results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])))
      const failure = results.find((result) => result.status === "rejected")
      if (failure) notify(boardErrorMessage(failure.reason))
    }).finally(() => {
      if (!disposed) setState("derivedPreparing", false)
    })
    return assets
  }
  function nextCardPosition(source: BoardCard) {
    const bounds = state.document.cards.map((card) => {
      const node = graph?.getCellById(card.id)
      return {
        id: card.id,
        ...(node?.isNode()
          ? node.getBBox()
          : {
              ...card.position,
              ...(cardSizes.get(card.id) ?? { width: WIDTH, height: HEIGHT }),
            }),
      }
    })
    return boardNextCardPosition(bounds.find((rect) => rect.id === source.id)!, bounds)
  }
  function focusCreatedCard(card: BoardCard) {
    select(card.id)
    const node = graph?.getCellById(card.id)
    if (!node?.isNode()) return
    const point = graph!.localToClient(node.getBBox().center)
    const bounds = board.getBoundingClientRect()
    if (
      point.x + (node.size().width * state.zoom) / 2 > bounds.right - 32 ||
      point.y + (node.size().height * state.zoom) / 2 > bounds.bottom - 32 ||
      point.x - (node.size().width * state.zoom) / 2 < bounds.left + 32 ||
      point.y - (node.size().height * state.zoom) / 2 < bounds.top + 32
    )
      graph!.centerCell(node)
  }
  function regenerate(source: BoardCard) {
    if (source.uploadedImage || source.mediaSource || generationBlocked(source) || state.saveError) return
    const item = boardMedia(source, state.results).find(
      (item) => item.media === boardDisplayedMedia(source, state.results),
    )
    const link = item && source.taskLinks.find((link) => link.generationID === item.generationID)
    if (!link) {
      notify("找不到原任务参数，请刷新后重试")
      return
    }
    const snapshot = BoardSnapshot.parse(link.snapshot)
    const error = boardGenerationError(source.kind, snapshot)
    if (error) {
      notify(error)
      return
    }
    const card = newBoardCard(crypto.randomUUID(), source.kind, nextCardPosition(source))
    card.operation = snapshot.operation
    card.regeneration = {
      sourceID: source.id,
      generationID: link.generationID,
      snapshot: BoardSnapshot.parse(snapshot),
    }
    card.draft = {
      prompt: snapshot.styleTemplate?.input.custom ?? snapshot.prompt,
      styleTemplate: snapshot.styleTemplate,
      settings: { ...snapshot.settings },
      assets: [],
      references: snapshot.references.map((reference) => ({ ...reference })),
    }
    if (!props.demo && !snapshot.operation && !boardCanGenerate(card, studioPermissionState)) {
      notify("请先加载模型权限或选择有权限的模型")
      return
    }
    const name = card.operation
      ? boardImageOperationName(card.operation.capability)
      : card.kind === "image"
        ? "图片"
        : "视频"
    card.title = `${name} ${String(
      state.document.cards.filter((item) =>
        card.operation
          ? item.operation?.capability === card.operation.capability
          : item.kind === card.kind && !item.operation,
      ).length + 1,
    ).padStart(2, "0")}`
    setState("document", "cards", (cards) => [...cards, card])
    mountCard(card)
    focusCreatedCard(card)
    void sendGeneration(card, snapshot)
  }
  function generateVideo(input: BoardCard, reference?: BoardReference) {
    const source = selected()
    if (
      !source ||
      state.video?.cardID !== source.id ||
      generationBlocked(source) ||
      state.saveError ||
      !boardCanGenerate(input, studioPermissionState)
    )
      return
    const card = newBoardCard(input.id, "video", nextCardPosition(source))
    card.title = `视频 ${String(state.document.cards.filter((card) => card.kind === "video").length + 1).padStart(2, "0")}`
    card.draft = {
      prompt: input.draft.prompt.trim(),
      settings: { ...input.draft.settings },
      assets: input.draft.assets.map((asset) => ({ ...asset })),
    }
    const edge = reference
      ? {
          id: crypto.randomUUID(),
          sourceID: reference.sourceID,
          targetID: card.id,
          role: reference.role,
          reference: { ...reference },
        }
      : undefined
    const document = {
      ...state.document,
      cards: [...state.document.cards, card],
      draftEdges: edge ? [...state.document.draftEdges, edge] : [...state.document.draftEdges],
    }
    const error = boardGenerationError("video", {
      ...card.draft,
      references: boardReferences(document, card.id, state.results),
    })
    if (error) {
      notify(error)
      return
    }
    batch(() => {
      setState("document", "cards", document.cards)
      setState("document", "draftEdges", document.draftEdges)
    })
    mountCard(card)
    if (edge)
      graph?.addEdge({
        ...edgeStyle,
        id: edge.id,
        source: cardTerminal(source.id, "output"),
        target: cardTerminal(card.id, edge.role),
      })
    focusCreatedCard(card)
    tracker.interaction({
      module: "studio",
      name: "video",
      extend: JSON.stringify({ inputMode: card.draft.settings.videoInputMode, hasSourceImage: !!reference }),
    })
    void generate(card.id)
  }
  async function submitDerived(card: BoardCard, retry = false) {
    if (!card.operation || disposed) return
    operations.start(card.id, "creating")
    setState("submissionErrors", card.id, "")
    const snapshot = BoardSnapshot.parse({ ...card.draft, references: [], operation: card.operation })
    await persistBoard(retry, true)
    if (disposed || !state.sessionID) return
    await submit({
      sessionID: state.sessionID,
      capability: card.operation.capability,
      prompt: snapshot.prompt,
      extra: { userIdx: props.userIdx },
      board: { cardID: card.id, submissionID: crypto.randomUUID(), revision: state.revision, snapshot },
    })
  }
  function retryDerived(card: BoardCard) {
    if (generationBlocked(card) || !card.operation || card.currentGenerationID) return
    operations.start(card.id, "creating")
    void enqueueWrite(() => submitDerived(card, true)).catch((error: unknown) => {
      operations.finish(card.id)
      setState("submissionErrors", card.id, boardErrorMessage(error))
      notify(boardErrorMessage(error))
    })
  }
  function generateDerived(
    capability: "image.upscale" | "image.cutout" | "image.inpaint" | "image.outpaint",
    input?: StudioInpaintInput,
    outpaint?: StudioOutpaintInput,
  ) {
    const source = selected()
    if (!source || source.kind !== "image" || generationBlocked(source) || state.saveError) return
    const item = boardMedia(source, state.results).find(
      (item) => item.media === boardDisplayedMedia(source, state.results),
    )
    const url = item && mediaURL(originalMediaSrc(item.media))
    if (!item || !url) return
    if (capability === "image.inpaint" && !input) return
    if (capability === "image.outpaint" && !outpaint) return
    const mode = state.upscaleMode
    const name = boardImageOperationName(capability)
    const sourceRef = {
      sourceID: source.id,
      generationID: item.generationID,
      mediaID: item.mediaID,
      title: source.title,
      image: originalMediaSrc(item.media),
      role: "reference" as const,
    }
    const matches = () => {
      const card = state.document.cards.find((card) => card.id === source.id)
      const displayed =
        card && boardMedia(card, state.results).find((item) => item.media === boardDisplayedMedia(card, state.results))
      return (
        !disposed &&
        !state.exiting &&
        (capability === "image.outpaint"
          ? state.outpaint?.cardID
          : capability === "image.inpaint"
            ? state.inpaint?.cardID
            : capability === "image.upscale"
              ? state.upscaleCardID
              : state.cutoutCardID) === source.id &&
        displayed?.generationID === sourceRef.generationID &&
        displayed.mediaID === sourceRef.mediaID
      )
    }
    batch(() => {
      if (capability === "image.cutout") {
        setState("video", undefined)
        setState("outpaint", undefined)
        setState("inpaint", undefined)
        setState("upscaleCardID", "")
        setState("cutoutCardID", source.id)
        setState("menuTab", "")
      }
      setState("derivedPreparing", true)
      setState("inpaintError", "")
      setState("outpaintError", "")
    })
    void enqueueWrite(async () => {
      const expanded = outpaint ? await prepareStudioOutpaintImage(url, outpaint.extra) : undefined
      const prepared = expanded ?? (await prepareStudioImageOperation(url, capability))
      const composite = input ? await resizeStudioCompositeImage(input.compositeImage, prepared.sourceImage) : undefined
      if (!matches()) return
      const sessionID = props.demo ? undefined : await ensureSession()
      if (!props.demo && !sessionID) throw new Error("无法创建画布会话")
      const uploads = props.demo
        ? []
        : await Promise.allSettled(
            [
              { data: prepared.sourceImage, name: `${capability.replace("image.", "")}-source.jpg` },
              ...(composite ? [{ data: composite, name: "inpaint-composite.png" }] : []),
            ].map((image) =>
              request<{ path: string }>("/artifact/upload", "POST", {
                sessionId: sessionID,
                filename: `${crypto.randomUUID()}-${image.name}`,
                content: image.data.slice(image.data.indexOf(",") + 1),
              }),
            ),
          )
      const failed = uploads.find((upload) => upload.status === "rejected")
      if (failed) throw failed.reason
      const uploaded = uploads.flatMap((upload) => (upload.status === "fulfilled" ? [upload.value] : []))
      if (!matches()) return
      if (!props.demo && (!uploaded[0]?.path || (composite && !uploaded[1]?.path)))
        throw new Error("上传失败，未返回素材路径")
      const card = newBoardCard(crypto.randomUUID(), "image", nextCardPosition(source))
      card.title = `${name} ${String(state.document.cards.filter((card) => card.operation?.capability === capability).length + 1).padStart(2, "0")}`
      card.operation = {
        ...(capability === "image.outpaint"
          ? {
              capability,
              ...expanded!.metrics,
              ratio: outpaint!.extra.ratio,
            }
          : capability === "image.inpaint"
            ? {
                capability,
                generateMode: input!.mode,
                brushSize: input!.brushSize,
                hasDrawing: input!.hasDrawing,
                compositeImage: uploaded[1]?.path ?? composite!,
              }
            : capability === "image.upscale"
              ? { capability, mode }
              : { capability }),
        source: sourceRef,
        sourceImage: uploaded[0]?.path ?? prepared.sourceImage,
      }
      card.draft.prompt = outpaint
        ? outpaint.prompt || STUDIO_OUTPAINT_PROMPT
        : input
          ? studioInpaintPrompt(input)
          : capability === "image.upscale"
            ? BOARD_UPSCALE_PROMPT
            : BOARD_CUTOUT_PROMPT
      card.draft.settings = { ...card.draft.settings, aspectRatio: prepared.aspectRatio, count: 1 }
      const edge = {
        id: crypto.randomUUID(),
        sourceID: source.id,
        targetID: card.id,
        role: "reference" as const,
        purpose: "derivation" as const,
      }
      batch(() => {
        setState("document", "cards", (cards) => [...cards, card])
        setState("document", "draftEdges", (edges) => [...edges, edge])
      })
      mountCard(card)
      graph?.addEdge({
        ...edgeStyle,
        id: edge.id,
        source: cardTerminal(source.id, "output"),
        target: cardTerminal(card.id, "reference"),
      })
      focusCreatedCard(card)
      tracker.interaction({
        module: "studio",
        name: capability.replace("image.", ""),
        extend: JSON.stringify({
          ...(capability === "image.upscale" ? { mode } : {}),
          ...(input
            ? {
                mode: input.mode,
                brushSize: input.brushSize,
                hasDrawing: input.hasDrawing,
                hasCustomPrompt: !!input.prompt,
              }
            : {}),
          ...(outpaint ? { aspectRatio: prepared.aspectRatio, hasCustomPrompt: !!outpaint.prompt } : {}),
          hasSourceImage: true,
          isUploadedImage: !!source.uploadedImage,
        }),
      })
      if (props.demo) {
        simulate(card.id, BoardSnapshot.parse({ ...card.draft, references: [], operation: card.operation }))
        return
      }
      await submitDerived(card).catch((error: unknown) => {
        operations.finish(card.id)
        setState("submissionErrors", card.id, boardErrorMessage(error))
        throw error
      })
    })
      .catch((error: unknown) => {
        if (!disposed) {
          if (capability === "image.inpaint") setState("inpaintError", boardErrorMessage(error))
          if (capability === "image.outpaint") setState("outpaintError", boardErrorMessage(error))
          notify(boardErrorMessage(error, `${name}提交失败，请重试`))
        }
      })
      .finally(() => {
        if (!disposed) {
          setState("derivedPreparing", false)
          setState("cutoutCardID", "")
        }
      })
  }
  function clearLegacyHistory(before: BoardDocument, after: BoardDocument) {
    if (!boardClearsLegacyReferences(before, after)) return false
    history.length = 0
    setState("historyCount", 0)
    showFloatingNotice("info", "已清理旧版异常引用，之前的操作记录已清空，无法撤销")
    return true
  }
  function remember(before: ReturnType<typeof emptyBoard>) {
    const edit = boardEdit(before, boardDocumentSnapshot(state.document))
    if (!edit.cards.length && !edit.edges && !edit.groups && !edit.cover) return
    if (clearLegacyHistory(before, state.document)) return
    history.push(edit)
    if (history.length > 30) history.shift()
    setState("historyCount", history.length)
  }
  function change(work: () => void) {
    if (state.undoing || awaitingRecovery() || state.importing || state.pendingImport) return
    const before = boardDocumentSnapshot(state.document)
    batch(work)
    remember(before)
    updateAnchor()
  }
  function selectionBounds() {
    state.geometry
    const group = graph?.getCellById(`group:${state.selectedGroupID}`)
    if (state.selectedGroupID && group?.isNode()) return group.getBBox()
    const boxes = state.selectedIDs.flatMap((id) => {
      const cell = graph?.getCellById(id)
      return cell?.isNode() ? [cell.getBBox()] : []
    })
    if (!boxes.length) return
    const x = Math.min(...boxes.map((box) => box.x))
    const y = Math.min(...boxes.map((box) => box.y))
    return {
      x,
      y,
      width: Math.max(...boxes.map((box) => box.right)) - x,
      height: Math.max(...boxes.map((box) => box.bottom)) - y,
    }
  }
  const selectionImages = createMemo(() => {
    const ids = new Set(state.selectedIDs)
    return state.document.cards
      .filter((card) =>
        ids.has(card.id) &&
        card.kind === "image" &&
        !locked(card) &&
        !showFailure(card) &&
        !!boardDisplayedMedia(card, state.results),
      )
      .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  })
  const showSelectionVideo = () => !props.demo && studioPermissionState.video
  const selectionAnchor = createMemo(() => {
    const box = selectionBounds()
    state.zoom
    state.document.viewport.x
    state.document.viewport.y
    state.document.viewport.zoom
    if (!box || !graph || !board) return { left: 0, top: 80 }
    const point = graph.localToClient(box.x + box.width / 2, box.y)
    const bounds = board.getBoundingClientRect()
    const margin = Math.min(bounds.width / 2, showSelectionVideo() ? 192 : 144)
    return {
      left: Math.max(margin, Math.min(bounds.width - margin, point.x - bounds.left)),
      top: Math.max(76, point.y - bounds.top - 52),
    }
  })
  const groupNameAnchor = createMemo(() => {
    state.geometry
    state.document.viewport.x
    state.document.viewport.y
    state.document.viewport.zoom
    const node = graph?.getCellById(`group:${state.renameGroupID}`)
    if (!node?.isNode() || !board || !graph) return { left: 0, top: 0 }
    const box = node.getBBox()
    const point = graph.localToClient(box.x + 22, box.y - 26)
    const bounds = board.getBoundingClientRect()
    return { left: point.x - bounds.left, top: point.y - bounds.top }
  })
  createEffect(() => {
    const id = state.renameGroupID
    const node = graph?.getCellById(`group:${id}`)
    if (!node?.isNode()) return
    node.attr("label/visibility", "hidden")
    onCleanup(() => node.attr("label/visibility", "visible"))
  })
  const minimapGeometry = createMemo(() => {
    state.geometry
    const cards = state.document.cards.map((card) => {
      const cell = graph?.getCellById(card.id)
      return cell?.isNode()
        ? { id: card.id, ...cell.position(), ...cell.size() }
        : { id: card.id, ...card.position, ...(cardSizes.get(card.id) ?? { width: WIDTH, height: HEIGHT }) }
    })
    return {
      cards,
      left: Math.min(...cards.map((card) => card.x)),
      top: Math.min(...cards.map((card) => card.y)),
      right: Math.max(...cards.map((card) => card.x + card.width)),
      bottom: Math.max(...cards.map((card) => card.y + card.height)),
    }
  })
  const [minimapNavigation, setMinimapNavigation] = createStore({
    suppressClick: false,
    bounds: undefined as { x: number; y: number; width: number; height: number } | undefined,
    drag: undefined as {
      pointer: number
      matrix: DOMMatrix
      clientX: number
      clientY: number
      x: number
      y: number
      zoom: number
    } | undefined,
  })
  const minimapBlocked = () =>
    !graph || !state.ready || awaitingRecovery() || state.exiting || state.undoing || state.importing ||
    !!state.pendingImport || !!state.fullscreenMedia || state.assetsOpen ||
    inpaintDrawing.state.drawing || outpaintEditor.state.dragging
  createEffect(() => {
    minimapGeometry()
    state.document.viewport.zoom
    state.size.width
    state.size.height
    state.mini
    setMinimapNavigation({ drag: undefined, bounds: undefined })
  })
  const minimap = createMemo(() => {
    const geometry = minimapGeometry()
    const viewport = state.document.viewport
    const view = {
      x: -viewport.x / viewport.zoom,
      y: -viewport.y / viewport.zoom,
      width: state.size.width / viewport.zoom,
      height: state.size.height / viewport.zoom,
    }
    const x = Math.min(geometry.left, view.x) - 20
    const y = Math.min(geometry.top, view.y) - 20
    return {
      cards: geometry.cards,
      view,
      x,
      y,
      width: Math.max(geometry.right, view.x + view.width) - x + 20,
      height: Math.max(geometry.bottom, view.y + view.height) - y + 20,
      // Retain the map range after release too, so the viewport never jumps on pointerup.
      ...minimapNavigation.bounds,
    }
  })
  const selectionRect = createMemo(() => {
    const box = selectionBounds()
    state.document.viewport.x
    state.document.viewport.y
    state.document.viewport.zoom
    state.zoom
    if (!box || !graph || !board) return { left: 0, top: 0, width: 0, height: 0 }
    const point = graph.localToClient(box.x, box.y)
    const bounds = board.getBoundingClientRect()
    return {
      left: point.x - bounds.left - 8,
      top: point.y - bounds.top - 8,
      width: box.width * state.document.viewport.zoom + 16,
      height: box.height * state.document.viewport.zoom + 16,
    }
  })
  const groupFrame = createMemo(() => {
    state.geometry
    state.document.viewport.x
    state.document.viewport.y
    const zoom = state.document.viewport.zoom
    const node = graph?.getCellById(`group:${state.selectedGroupID}`)
    if (!node?.isNode() || !graph || !board) return { left: 0, top: 0, width: 0, height: 0 }
    const box = node.getBBox()
    const point = graph.localToClient(box.x, box.y)
    const bounds = board.getBoundingClientRect()
    return { left: point.x - bounds.left, top: point.y - bounds.top, width: box.width * zoom, height: box.height * zoom }
  })
  function finishGroupResize(cancelled = false) {
    if (!groupResize || !graph) return
    const current = groupResize
    groupResize = undefined
    const node = graph.getCellById(`group:${current.id}`)
    if (!node?.isNode()) {
      updatePanning()
      return
    }
    if (cancelled || awaitingRecovery() || state.undoing || state.importing || state.pendingImport) {
      node.position(current.bounds.x, current.bounds.y)
      node.resize(current.bounds.width, current.bounds.height)
    }
    if (!cancelled && !awaitingRecovery() && !state.undoing && !state.importing && !state.pendingImport) {
      const box = node.getBBox()
      change(() => setState("document", "groups", (group) => group.id === current.id, "bounds", { x: box.x, y: box.y, width: box.width, height: box.height }))
    }
    updatePanning()
    updateAnchor()
  }
  function groupDropTarget(id: string) {
    if (!state.document.cards.some((card) => card.id === id)) return
    const box = graph?.getCellById(id)?.getBBox()
    if (!box) return
    const groups = state.document.groups
    // Existing membership survives partial overlap; entering requires the card center.
    const owner = groups.find((group) => group.cardIDs.includes(id) && group.bounds &&
      box.right > group.bounds.x && box.bottom > group.bounds.y &&
      box.x < group.bounds.x + group.bounds.width && box.y < group.bounds.y + group.bounds.height)
    return owner?.id ?? groups.flatMap((group) => {
      const bounds = group.bounds
      if (!bounds || box.center.x < bounds.x || box.center.y < bounds.y ||
        box.center.x > bounds.x + bounds.width || box.center.y > bounds.y + bounds.height) return []
      return [{ id: group.id, area: bounds.width * bounds.height }]
    }).sort((a, b) => a.area - b.area)[0]?.id
  }
  function previewGroupDrop(ids: string[]) {
    setState("dropGroupIDs", [...new Set(ids.flatMap((id) => {
      const target = groupDropTarget(id)
      return target && !state.document.groups.find((group) => group.id === target)?.cardIDs.includes(id) ? [target] : []
    }))])
  }
  function updateGroupMembership(ids: string[]) {
    const targets = new Map(ids.map((id) => [id, groupDropTarget(id)] as const))
    setState("document", "groups", (groups) => groups.map((group) => {
      const incoming = Array.from(targets).flatMap((entry) => entry[1] === group.id && !group.cardIDs.includes(entry[0]) ? [entry[0]] : [])
      const updated = {
        ...group,
        cardIDs: [...group.cardIDs.filter((id) => !targets.has(id) || targets.get(id) === group.id), ...incoming],
      }
      if (!group.bounds || !incoming.length) return updated
      // Grow once on admission, preserving manually reserved space and the ability to drag out.
      const boxes = incoming.flatMap((id) => {
        const box = graph?.getCellById(id)?.getBBox()
        return box ? [box] : []
      })
      const x = Math.min(group.bounds.x, ...boxes.map((box) => box.x - 18))
      const y = Math.min(group.bounds.y, ...boxes.map((box) => box.y - 18))
      return {
        ...updated,
        bounds: {
          x,
          y,
          width: Math.max(group.bounds.x + group.bounds.width, ...boxes.map((box) => box.right + 18)) - x,
          height: Math.max(group.bounds.y + group.bounds.height, ...boxes.map((box) => box.bottom + 18)) - y,
        },
      }
    }))
  }

  function syncGroupAppearance(node: Node, id: string) {
    const preview = state.dropGroupIDs.includes(id)
    const active = state.selectedGroupID === id || preview
    const color = active ? "#0a59f7" : "#777"
    if (node.attr("label/fill") !== color) node.attr("label/fill", color)
    if (node.attr("iconColor/floodColor") !== color) node.attr("iconColor/floodColor", color)
    const stroke = active ? "#1e7bff" : "transparent"
    if (node.attr("body/stroke") !== stroke) node.attr("body/stroke", stroke)
    const fill = preview ? "#edf4ff" : "#fff"
    if (node.attr("body/fill") !== fill) node.attr("body/fill", fill)
    if (node.attr("body/strokeWidth") !== 1.5) node.attr("body/strokeWidth", 1.5)
  }
  function syncGroups() {
    if (!graph) return
    groupsDirty = false
    graph
      .getNodes()
      .filter(
        (node) => node.getData()?.boardGroup && !state.document.groups.some((group) => `group:${group.id}` === node.id),
      )
      .forEach((node) => graph!.removeCell(node))
    state.document.groups.forEach((group) => {
      if (drag?.id === `group:${group.id}` || groupResize?.id === group.id) return
      const boxes = group.bounds ? [] : group.cardIDs.flatMap((id) => {
        const cell = graph!.getCellById(id)
        return cell?.isNode() ? [cell.getBBox()] : []
      })
      const bounds = group.bounds ?? (boxes.length ? {
        x: Math.min(...boxes.map((box) => box.x)) - 18,
        y: Math.min(...boxes.map((box) => box.y)) - 18,
        width: Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.x)) + 36,
        height: Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.y)) + 36,
      } : { x: 0, y: 0, width: 320, height: 240 })
      // Legacy groups acquire a persistent frame once, using the rendered card sizes.
      if (!group.bounds) setState("document", "groups", (item) => item.id === group.id, "bounds", bounds)
      const x = bounds.x
      const y = bounds.y
      const width = bounds.width
      const height = bounds.height
      const cell = graph!.getCellById(`group:${group.id}`)
      const node = cell?.isNode()
        ? cell
        : graph!.addNode({
            id: `group:${group.id}`,
            shape: "rect",
            zIndex: -1,
            data: { boardGroup: group.id },
            x,
            y,
            width,
            height,
            markup: [
              { tagName: "rect", selector: "body" },
              {
                tagName: "defs",
                children: [{
                  tagName: "filter",
                  attrs: { id: `studio-board-group-icon-${group.id}`, x: 0, y: 0, width: "100%", height: "100%" },
                  children: [
                    { tagName: "feFlood", selector: "iconColor" },
                    { tagName: "feComposite", attrs: { in2: "SourceAlpha", operator: "in" } },
                  ],
                }],
              },
              { tagName: "image", selector: "groupIcon" },
              { tagName: "text", selector: "label" },
            ],
            attrs: {
              body: { fill: "#fff", stroke: "transparent", rx: 6, ry: 6 },
              groupIcon: {
                xlinkHref: "/studio/board-group-title.svg",
                x: 4,
                y: -22,
                width: 14,
                height: 14,
                filter: `url(#studio-board-group-icon-${group.id})`,
              },
              iconColor: { floodColor: "#777" },
              label: {
                text: group.title,
                fill: "#777",
                fontSize: 14,
                fontWeight: 400,
                fontFamily: '"HarmonyOS Sans SC", "PingFang SC", sans-serif',
                refX: 22,
                refY: -15,
                textAnchor: "start",
                textVerticalAnchor: "middle",
              },
            },
          })
      if (node.position().x !== x || node.position().y !== y) node.position(x, y)
      if (node.size().width !== width || node.size().height !== height) node.resize(width, height)
      if (node.attr("label/text") !== group.title) node.attr("label/text", group.title)
      syncGroupAppearance(node, group.id)
    })
  }
  // Selection styling must refresh even while group geometry is held by a drag.
  createEffect(() => {
    state.selectedGroupID
    state.dropGroupIDs.join()
    state.document.groups.forEach((group) => {
      const node = graph?.getCellById(`group:${group.id}`)
      if (node?.isNode()) syncGroupAppearance(node, group.id)
    })
  })
  createEffect(() => {
    state.document.groups.forEach((group) => {
      group.id
      group.title
      group.cardIDs.join()
      group.bounds?.x
      group.bounds?.y
      group.bounds?.width
      group.bounds?.height
    })
    groupsDirty = true
    updateAnchor()
  })
  const canGroupSelection = createMemo(() =>
    !state.selectedGroupID &&
    state.selectedIDs.length >= 2 &&
    !state.document.groups.some((group) => group.cardIDs.some((id) => state.selectedIDs.includes(id))),
  )
  function groupSelection() {
    if (awaitingRecovery() || !canGroupSelection()) return
    if (state.document.groups.length >= BOARD_CARD_LIMIT) {
      notify("画布最多支持 500 个编组")
      return
    }
    change(() => {
      const id = crypto.randomUUID()
      setState("document", "groups", (groups) => [
        ...groups,
        { id, title: `编组 ${groups.length + 1}`, cardIDs: [...state.selectedIDs] },
      ])
      setState("selectedGroupID", id)
    })
    syncGroups()
  }
  function ungroup() {
    if (awaitingRecovery()) return
    finishGroupResize(true)
    change(() => {
      setState("document", "groups", (groups) => groups.filter((group) => group.id !== state.selectedGroupID))
      setState("selectedGroupID", "")
    })
    syncGroups()
  }
  const canArrangeSelection = createMemo(() =>
    state.selectedIDs.length > 0 &&
    (!!state.selectedGroupID || !state.document.groups.some((group) =>
      group.cardIDs.some((id) => state.selectedIDs.includes(id)) &&
      !group.cardIDs.every((id) => state.selectedIDs.includes(id)),
    )),
  )
  function arrange(direction: "horizontal" | "vertical") {
    if (awaitingRecovery() || !canArrangeSelection()) return
    const box = selectionBounds()
    if (!box) return
    const cards = state.document.cards
      .filter((card) => state.selectedIDs.includes(card.id))
    if (!cards.length) return
    const groups = state.selectedGroupID ? [] : state.document.groups.filter((group) =>
      group.cardIDs.length > 0 && group.cardIDs.every((id) => state.selectedIDs.includes(id)),
    )
    const items = [
      ...groups.flatMap((group) => {
        if (!group.bounds) return []
        const boxes = [group.bounds, ...cards.filter((card) => group.cardIDs.includes(card.id)).map((card) => ({
          x: card.position.x,
          y: card.position.y,
          width: cardSizes.get(card.id)?.width ?? WIDTH,
          height: cardSizes.get(card.id)?.height ?? HEIGHT,
        }))]
        const x = Math.min(...boxes.map((box) => box.x))
        const y = Math.min(...boxes.map((box) => box.y))
        return [{
          groupID: group.id,
          cardIDs: group.cardIDs,
          frame: { ...group.bounds },
          x,
          y,
          width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
          height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
        }]
      }),
      ...cards.filter((card) => !groups.some((group) => group.cardIDs.includes(card.id))).map((card) => ({
        groupID: "",
        cardIDs: [card.id],
        frame: undefined,
        x: card.position.x,
        y: card.position.y,
        width: cardSizes.get(card.id)?.width ?? WIDTH,
        height: cardSizes.get(card.id)?.height ?? HEIGHT,
      })),
    ].sort((a, b) => direction === "horizontal" ? a.x - b.x : a.y - b.y)
    if (!items.length) return
    const origin = state.selectedGroupID ? { x: box.x + 18, y: box.y + 18 } : {
      x: Math.min(...items.map((item) => item.x)),
      y: Math.min(...items.map((item) => item.y)),
    }
    change(() => {
      items.forEach((item, index) => {
        const offset = items
          .slice(0, index)
          .reduce(
            (sum, item) => sum + (direction === "horizontal" ? item.width + 40 : item.height + 36),
            0,
          )
        const x = origin.x + (direction === "horizontal" ? offset : 0)
        const y = origin.y + (direction === "vertical" ? offset : 0)
        item.cardIDs.forEach((id) => {
          const card = cards.find((card) => card.id === id)!
          const position = { x: card.position.x + x - item.x, y: card.position.y + y - item.y }
          editCard(id, { position })
          const node = graph?.getCellById(id)
          if (node?.isNode()) node.position(position.x, position.y)
        })
        if (item.frame) {
          setState("document", "groups", (group) => group.id === item.groupID, "bounds", {
            x: item.frame.x + x - item.x,
            y: item.frame.y + y - item.y,
            width: item.frame.width,
            height: item.frame.height,
          })
        }
      })
      if (state.selectedGroupID) {
        const boxes = cards.flatMap((card) => {
          const node = graph?.getCellById(card.id)
          return node?.isNode() ? [node.getBBox()] : []
        })
        if (!boxes.length) return
        const x = Math.min(...boxes.map((item) => item.x)) - 18
        const y = Math.min(...boxes.map((item) => item.y)) - 18
        setState("document", "groups", (group) => group.id === state.selectedGroupID, "bounds", {
          x,
          y,
          width: Math.max(...boxes.map((item) => item.right)) - x + 18,
          height: Math.max(...boxes.map((item) => item.bottom)) - y + 18,
        })
      }
    })
    syncGroups()
    setState("layoutMenu", false)
  }
  function copySelection() {
    if (!state.selectedIDs.length && !state.selectedGroupID) return
    if (
      state.document.cards.some(
        (card) =>
          state.selectedIDs.includes(card.id) &&
          (card.operation || card.regeneration) &&
          !boardDisplayedMedia(card, state.results),
      )
    ) {
      notify("请等待派生节点的结果就绪后再复制")
      return
    }
    const document = boardDocumentSnapshot(state.document)
    document.cards = document.cards.map((card) => {
      if (!state.selectedIDs.includes(card.id) || card.uploadedImage || card.mediaSource) return card
      const ref = boardCardMediaRef(card)
      const image = boardDisplayedMedia(card, state.results)
      return ref && image
        ? {
            ...card,
            [card.operation || card.regeneration ? "mediaSource" : "initialMedia"]: {
              ...ref,
              sourceID: card.id,
              title: card.title,
              image: image.remoteUrl ?? image.url,
              role: "reference" as const,
            },
          }
        : card
    })
    clipboard = { document, ids: [...state.selectedIDs], groupIDs: state.selectedGroupID ? [state.selectedGroupID] : [], count: 0 }
    setState("context", undefined)
    notify(state.selectedGroupID ? "已复制编组" : `已复制 ${state.selectedIDs.length} 个节点`)
  }
  function paste(point?: { x: number; y: number }) {
    if (!clipboard || awaitingRecovery() || state.undoing || state.importing || state.pendingImport) return
    if (state.document.cards.length + clipboard.ids.length > BOARD_CARD_LIMIT) {
      notify("画布最多支持 500 张卡片")
      return
    }
    clipboard.count++
    const cards = clipboard.document.cards.filter((card) => clipboard!.ids.includes(card.id))
    const frames = clipboard.document.groups.filter((group) => clipboard!.groupIDs.includes(group.id) || (group.cardIDs.length > 0 && group.cardIDs.every((id) => clipboard!.ids.includes(id)))).flatMap((group) => group.bounds ? [group.bounds] : [])
    const content = copyBoardCards(
      clipboard.document,
      clipboard.ids,
      point ?? {
        x: Math.min(...cards.map((card) => card.position.x), ...frames.map((frame) => frame.x)) + clipboard.count * 40,
        y: Math.min(...cards.map((card) => card.position.y), ...frames.map((frame) => frame.y)) + clipboard.count * 40,
      },
      undefined,
      clipboard.groupIDs,
    )
    if (state.document.groups.length + content.groups.length > BOARD_CARD_LIMIT) {
      notify("画布最多支持 500 个编组")
      return
    }
    change(() => {
      setState("document", "cards", (cards) => [...cards, ...content.cards])
      setState("document", "draftEdges", (edges) => [...edges, ...content.edges])
      setState("document", "groups", (groups) => [...groups, ...content.groups])
    })
    rebuild()
    setState(
      "selectedIDs",
      content.cards.map((card) => card.id),
    )
    if (clipboard.groupIDs.length && content.groups.length === 1) setState("selectedGroupID", content.groups[0].id)
    setState("context", undefined)
    notify(!content.cards.length && content.groups.length ? "已粘贴编组" : `已粘贴 ${content.cards.length} 个节点`)
  }
  function deleteSelection() {
    if (awaitingRecovery() || state.undoing || state.importing || state.pendingImport) return
    finishGroupResize(true)
    const groupID = state.selectedGroupID
    const cards = state.document.cards.filter((card) => state.selectedIDs.includes(card.id))
    if (
      cards.some(
        (card) =>
          locked(card) ||
          state.document.draftEdges.some(
            (edge) =>
              edge.sourceID === card.id && locked(state.document.cards.find((item) => item.id === edge.targetID)!),
          ),
      )
    ) {
      notify("请先确认活动任务结束")
      return
    }
    change(() => {
      cards.forEach((card) => removeCard(card.id, false))
      if (groupID) setState("document", "groups", (groups) => groups.filter((group) => group.id !== groupID))
    })
    select("")
    syncGroups()
    setState("context", undefined)
    notify(groupID ? "已删除编组" : `已删除 ${cards.length} 个节点`)
  }
  async function undo() {
    if (!history.length || awaitingRecovery() || state.undoing || busy()) return
    finishGroupResize(true)
    setState("undoing", true)
    await Promise.resolve()
      .then(async () => {
        if (!props.demo) await save()
        if (disposed) return
        const edit = history[history.length - 1]
        setState("document", undoBoardEdit(boardDocumentSnapshot(state.document), edit))
        rebuild()
        if (!props.demo) await save()
        history.pop()
        setState("historyCount", history.length)
        setState("context", undefined)
        notify("已撤销")
      })
      .catch((error: unknown) => notify(boardErrorMessage(error)))
      .finally(() => {
        if (!disposed) setState("undoing", false)
      })
  }
  function setCanvasCover() {
    const card = selected()
    const ref = card && boardCardMediaRef(card)
    if (!card || card.kind !== "image" || !ref || !boardDisplayedMedia(card, state.results)) return
    change(() =>
      setState("document", "canvasCover", { cardID: card.id, generationID: ref.generationID, mediaID: ref.mediaID }),
    )
    setState("context", undefined)
    notify("已设为画布封面")
  }
  function addResults(card: BoardCard, refs: { generationID: string; mediaID: string; media: StudioImage }[]) {
    if (awaitingRecovery() || state.document.cards.length + refs.length > BOARD_CARD_LIMIT) {
      notify("画布最多支持 500 张卡片")
      return
    }
    const size = cardSizes.get(card.id) ?? { width: WIDTH, height: HEIGHT }
    const before = boardDocumentSnapshot(state.document)
    refs.forEach((ref, index) => {
      const resultSize = boardCardSize(ref.media.width, ref.media.height)
      const result = newBoardCard(
        crypto.randomUUID(),
        card.kind,
        boardNextCardPosition(
          refs.length === 1
            ? { ...card.position, width: size.width }
            : { x: card.position.x - 120, y: card.position.y + size.height + 90, width: 0 },
          state.document.cards.map((item) => ({
            ...item.position,
            ...(cardSizes.get(item.id) ?? { width: WIDTH, height: HEIGHT }),
          })),
          resultSize,
        ),
      )
      result.title = `${card.title} ${index + 1}`.slice(0, BOARD_CARD_TITLE_LIMIT)
      result.mediaSource = {
        sourceID: card.id,
        generationID: ref.generationID,
        mediaID: ref.mediaID,
        title: card.title,
        image: ref.media.remoteUrl ?? ref.media.url,
        role: "reference",
      }
      cardSizes.set(result.id, resultSize)
      setState("document", "cards", (cards) => [...cards, result])
      mountCard(result)
    })
    remember(before)
    if (refs.length > 1) {
      setState("resultsCardID", "")
      select("")
      changeZoom("fit")
    }
    notify(`已添加 ${refs.length} 个节点至画布`)
  }
  async function downloadSelection(cards = state.document.cards.filter((card) => state.selectedIDs.includes(card.id))) {
    setState("context", undefined)
    const sources = cards.flatMap((card) => {
      const media = boardDisplayedMedia(card, state.results)
      const source = media && mediaURL(originalMediaSrc(media))
      return source ? [{ source, kind: card.kind }] : []
    })
    await Promise.resolve()
      .then(async () => {
        const entries = await Array.from({ length: Math.ceil(sources.length / 4) }, (_, index) =>
          sources.slice(index * 4, index * 4 + 4),
        ).reduce(
          async (previous, batch) => [
            ...(await previous),
            ...(await Promise.all(
              batch.map(async (item) => ({
                source: item.source,
                ...(await prepareStudioMediaDownload({
                  source: item.source,
                  fallbackMime: item.kind === "video" ? "video/mp4" : "image/png",
                })),
              })),
            )),
          ],
          Promise.resolve([] as { source: string; label: string; blob?: Blob }[]),
        )
        if (!entries.length || disposed) return
        const result = await batchSaveStudioMedia({ entries })
        if (disposed || result.cancelled) return
        notify(
          result.fallback
            ? `已下载 ${result.saved} 个文件，另有 ${result.fallback} 个已转交浏览器下载`
            : `已下载 ${result.saved} 个文件`,
        )
      })
      .catch((error: unknown) => {
        if (!disposed) notify(`下载失败：${boardErrorMessage(error)}`)
      })
  }
  function openContext(x: number, y: number, blank: boolean) {
    if (!graph || awaitingRecovery()) return
    closeMenu()
    setState({
      resultsCardID: "",
      menuTab: "",
      context: {
        x: Math.max(8, Math.min(board.clientWidth - 208, x - board.getBoundingClientRect().left)),
        y: Math.max(64, Math.min(board.clientHeight - 268, y - board.getBoundingClientRect().top)),
        point: graph.clientToLocal(x, y),
        blank,
      },
    })
    queueMicrotask(() => board.querySelector<HTMLButtonElement>(".studio-board-context button:not(:disabled)")?.focus())
  }
  let assetsViewport: HTMLDivElement | undefined
  let assetsRequest = 0

  function maybeLoadMoreAssets() {
    const viewport = assetsViewport
    if (!viewport?.clientHeight || !state.assetsOpen || !state.assetsCursor || state.assetsError) return
    if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 200) {
      void openAssetLibrary(undefined, true)
    }
  }

  createEffect(() => {
    if (!state.assetsOpen || state.assetsLoading || state.assetsLoadingMore || !state.assetsCursor || state.assetsError) return
    const frame = requestAnimationFrame(maybeLoadMoreAssets)
    const observer = new ResizeObserver(maybeLoadMoreAssets)
    if (assetsViewport) observer.observe(assetsViewport)
    onCleanup(() => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    })
  })

  async function openAssetLibrary(point?: { x: number; y: number }, more = false) {
    if (awaitingRecovery() || state.assetsLoading || (more && state.assetsLoadingMore)) return
    const id = ++assetsRequest
    const cursor = more ? state.assetsCursor : undefined
    if (!more) {
      if (point) uploadPoint = point
      closeMenu()
      setState({ assets: [], assetsCursor: undefined })
    }
    setState({ assetsOpen: true, assetsLoading: !more, assetsLoadingMore: more, assetsError: "" })
    await request<{ items: HistoryMedia[]; nextCursor?: string }>(
      `/studio/history?kind=image&limit=48${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    )
      .then((page) => {
        if (disposed || id !== assetsRequest) return
        const visible = page.items.filter((item) => item.capability !== "image.layer-separation")
        setState("assets", (items) =>
          more ? [...items, ...visible.filter((item) => !items.some((old) => old.id === item.id))] : visible,
        )
        setState("assetsCursor", page.nextCursor === cursor ? undefined : page.nextCursor)
      })
      .catch((error: unknown) => {
        if (!disposed && id === assetsRequest) setState("assetsError", boardErrorMessage(error))
      })
      .finally(() => {
        if (!disposed && id === assetsRequest) setState(more ? "assetsLoadingMore" : "assetsLoading", false)
      })
  }
  // 资产库置入。修图产物（变清晰/抠图/重绘/扩图）不是普通生图的产物：下载后作为上传图片卡片置入，
  // 没有输入区，也不能再次生成。普通生图先准备全部参考图，再原子提交任务副本和完整卡片。
  async function importAsset(item: HistoryMedia) {
    if (state.assetsLoading || busy() || awaitingRecovery() || state.exiting || state.saveError) return
    setState("assetsLoading", true)
    await Promise.resolve()
      .then(async () => {
        const result = await request<StudioGenerationResult>(
          `/studio/generations/${encodeURIComponent(item.generationID)}`,
        )
        const media = result.images.find((image) => image.id === item.id)
        if (!media) throw new Error("素材媒体不可用，请重试")
        if (disposed) return
        if (isEditorGenerationCapability(result.capability)) {
          const blob = await fetchAssetBlob(item.url)
          await uploadImages([new File([blob], `素材-${item.id}.${extension(blob.type)}`, { type: blob.type })])
          if (!disposed) setState("assetsOpen", false)
          return
        }
        if (state.document.cards.length >= BOARD_CARD_LIMIT) throw new Error("画布最多支持 500 张卡片")
        if (result.restorationError) throw new Error(result.restorationError)
        setState("importing", true)
        await enqueueWrite(async () => {
          // Save existing edits, never a placeholder card. Keep all revision-changing
          // writes serialized through preparation and the final import request.
          await persistBoard(false)
          if (disposed || !state.sessionID) return
          if (!result.restorationInput && result.request && typeof result.request === "object" && !("input" in result.request))
            throw new Error("原任务缺少可恢复的生成输入，请更新服务后重试")
          const restoration = result.restorationInput ? { input: result.restorationInput } : result.request
          const metadata = templateUsageMetadata(restoration)
          const saved = restoreStyleTemplateUsage(restoration)
          const usage = saved ?? (metadata ? restoreStyleTemplateUsage(restoration, StudioTemplateDefinition.parse(await request<unknown>(`/studio/template-detail/${encodeURIComponent(metadata.id)}?user_id=${encodeURIComponent(props.userIdx ?? "")}`))) : undefined)
          if (metadata && !usage) throw new Error("原任务模板不可用，无法恢复模板输入")
          const fixedCount = usage ? templateFixedImages(usage.definition).length : 0
          const urls = templateReferenceImageUrls(restoration, result.referenceImageUrls ?? [])
          const assets = await uploadReferenceImages(fixedCount ? urls.slice(0, Math.max(0, urls.length - fixedCount)) : urls, result.styleModel ?? result.model)
          if (disposed) return
          const body = boardImportRequest.parse({
            revision: state.revision,
            cardID: crypto.randomUUID(),
            submissionID: crypto.randomUUID(),
            generationID: item.generationID,
            mediaID: media.id,
            position: assetCardPosition(),
            styleTemplate: usage,
            assets,
          })
          setState("pendingImport", body)
          if (!(await writeBackup())) {
            setState("pendingImport", undefined)
            throw new Error("无法备份导入操作，请重试")
          }
          if (!disposed) await commitImport(body)
        })
      })
      .catch((error: unknown) => {
        if (!disposed) showFloatingNotice("error", state.pendingImport ? "素材导入结果尚未确认，请核对导入结果" : boardErrorMessage(error))
      })
      .finally(() => {
        if (!disposed) setState({ assetsLoading: false, importing: false })
      })
  }
  async function commitImport(body: BoardImportRequest) {
    if (!state.sessionID || disposed) return
    const before = boardDocumentSnapshot(state.document)
    await request(`/studio/sessions/${encodeURIComponent(state.sessionID)}/board/imports`, "POST", body)
      .then(async (value) => {
        const imported = boardImportResponse.parse(value)
        if (disposed) return
        batch(() => {
          setState("pendingImport", undefined)
          setState("savedDocumentJSON", boardDocumentJSON(imported.document))
          setState("revision", imported.revision)
          setState("document", { ...imported.document, viewport: { ...state.document.viewport } })
          setState("assetsOpen", false)
          setState("assetsError", "")
        })
        rebuild()
        const card = state.document.cards.find((card) => card.id === body.cardID)
        if (card) {
          remember(before)
          focusCreatedCard(card)
          poll(imported.generationID)
        }
        await writeBackup()
      })
      .catch(async (error: unknown) => {
        if (disposed) return
        // Only a definitive rejection can release the write barrier. A failed
        // response may hide a committed transaction; replay the same ID to reconcile.
        if (error instanceof BoardRequestError && error.status >= 400 && error.status < 500)
          setState("pendingImport", undefined)
        await writeBackup()
        showFloatingNotice("error", state.pendingImport ? "素材导入结果尚未确认，请核对导入结果" : boardErrorMessage(error))
        throw error
      })
  }
  function reconcileImport() {
    const body = state.pendingImport
    if (!body || state.importing || awaitingRecovery()) return
    setState("importing", true)
    void enqueueWrite(() => commitImport(body))
      .catch((error: unknown) => showFloatingNotice("error", boardErrorMessage(error)))
      .finally(() => !disposed && setState("importing", false))
  }
  function restoreContinuation() {
    const source = selected()
    if (!source?.continuation || editingBlocked(source) || busy() || state.saveError) return
    if (state.document.cards.length >= BOARD_CARD_LIMIT) {
      notify("画布最多支持 500 张卡片，历史草稿已保留")
      return
    }
    if (!boardDisplayedMedia(source, state.results)) {
      notify("来源图片不可用，历史草稿已保留")
      return
    }
    if (source.continuation.assets.length + 1 > referenceImageLimit(source.continuation.settings.styleModel)) {
      notify("历史草稿参考图数量超过模型上限，草稿已保留")
      return
    }
    const before = boardDocumentSnapshot(state.document)
    const card = newBoardCard(crypto.randomUUID(), "image", nextCardPosition(source))
    card.draft = BoardDraft.parse(source.continuation)
    setState("document", "cards", (cards) => [...cards, card])
    mountCard(card)
    if (!connect(source.id, card.id, "reference", undefined, "create")) {
      removeCard(card.id, false)
      return
    }
    editCard(source.id, { continuation: undefined })
    remember(before)
    focusCreatedCard(card)
    void writeBackup()
  }
  function extension(mime: string) {
    return mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png"
  }
  function fetchAssetBlob(url: string) {
    const source = mediaURL(url)
    if (!source) return Promise.reject(new Error("素材地址不可用"))
    const headers =
      scope.http.password && new URL(source, scope.http.url).origin === new URL(scope.http.url).origin
        ? {
            Authorization: `Basic ${authTokenFromCredentials({ username: scope.http.username, password: scope.http.password })}`,
          }
        : undefined
    return fetch(source, { headers }).then((response) => {
      if (!response.ok) throw new Error("素材读取失败，请重试")
      return response.blob().then((blob) => boardAssetImageFile(blob, source))
    })
  }
  // Preserve order and fail the whole preparation rather than silently changing generation inputs.
  async function uploadReferenceImages(urls: string[], styleModel: string) {
    if (urls.length > referenceImageLimit(styleModel)) throw new Error("原任务参考图数量超过当前模型上限，无法完整导入")
    const assets: BoardCard["draft"]["assets"] = []
    for (const [index, url] of urls.entries()) {
      const asset = await fetchAssetBlob(url)
        .then((blob) => prepareBoardImageUpload(new File([blob], `参考图-${crypto.randomUUID()}`, { type: blob.type })))
        .then(async (image) => {
          if (disposed) throw new Error("画布已关闭")
          const uploaded = props.demo
            ? { path: image.url }
            : await request<{ path: string }>("/artifact/upload", "POST", {
                sessionId: state.sessionID,
                filename: `board-${image.id}.${extension(image.mime)}`,
                content: image.url.slice(image.url.indexOf(",") + 1),
              })
          if (!uploaded.path) throw new Error("上传失败，未返回素材路径")
          return { id: image.id, name: image.name, url: uploaded.path, role: "reference" as const }
        })
        .catch((error: unknown) => {
          throw new Error(`参考图 ${index + 1} 导入失败：${boardErrorMessage(error)}`)
        })
      assets.push(asset)
    }
    return assets
  }
  function assetCardPosition() {
    const bounds = board.getBoundingClientRect()
    const origin =
      uploadPoint ??
      (graph ? graph.clientToLocal(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2) : { x: 0, y: 0 })
    uploadPoint = undefined
    return boardNextCardPosition(
      {
        x: origin.x - WIDTH / 2,
        y: origin.y - HEIGHT / 2,
        width: WIDTH,
      },
      state.document.cards.map((card) => ({
        ...card.position,
        ...(cardSizes.get(card.id) ?? { width: WIDTH, height: HEIGHT }),
      })),
    )
  }
  function updateMarquee() {
    if (!selectionStart || !graph) return
    // The origin belongs to the canvas; the other corner stays under the pointer.
    const start = graph.localToClient(selectionStart.x, selectionStart.y)
    if (!state.marquee && Math.hypot(selectionStart.clientX - start.x, selectionStart.clientY - start.y) < 4) return
    const bounds = board.getBoundingClientRect()
    setState("marquee", {
      x: Math.min(start.x, selectionStart.clientX) - bounds.left,
      y: Math.min(start.y, selectionStart.clientY) - bounds.top,
      width: Math.abs(selectionStart.clientX - start.x),
      height: Math.abs(selectionStart.clientY - start.y),
    })
  }
  createEffect(() => {
    const id = state.resultsCardID
    if (id) {
      setState("resultsDisplayID", id)
      return
    }
    const timer = setTimeout(() => setState("resultsDisplayID", ""), 160)
    onCleanup(() => clearTimeout(timer))
  })
  createEffect(() => {
    const id = state.resultsCardID
    const view = id && graph?.findViewByCell(id)?.container
    if (!view) return
    view.classList.add("studio-board-history-replaced")
    view.setAttribute("aria-hidden", "true")
    hosts.get(id)?.setAttribute("inert", "")
    onCleanup(() => {
      view.classList.remove("studio-board-history-replaced")
      view.removeAttribute("aria-hidden")
      hosts.get(id)?.removeAttribute("inert")
    })
  })
  function fitResults(width: number, height: number) {
    if (!graph || !state.resultsCardID || state.resultsFitLocked) return
    if (state.resultsOffset && state.resultsFitSize?.width === width && state.resultsFitSize.height === height) return
    const node = graph.getCellById(state.resultsCardID)
    if (!node?.isNode()) return
    const bounds = board.getBoundingClientRect()
    if (bounds.width <= 32 || bounds.height <= 156) return
    const zoom = Math.max(
      BOARD_MIN_ZOOM,
      Math.min(graph.zoom(), (bounds.width - 32) / width, (bounds.height - 156) / height),
    )
    setState("resultsOffset", { x: -width / 2, y: 0 })
    setState("resultsFitSize", { width, height })
    fittingResults = true
    graph.zoomTo(zoom)
    const point = graph.localToClient(node.getBBox().topCenter)
    const left = point.x - bounds.left - width * zoom / 2
    const top = point.y - bounds.top
    const position = graph.translate()
    graph.translate(
      position.tx + Math.max(16, Math.min(bounds.width - width * zoom - 16, left)) - left,
      position.ty + Math.max(76, Math.min(bounds.height - height * zoom - 80, top)) - top,
    )
    fittingResults = false
    updateAnchor()
  }
  function updateAnchor() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!graph || disposed) return
      if (groupsDirty) syncGroups()
      if (geometryDirty) {
        geometryDirty = false
        setState("geometry", (value) => value + 1)
      }
      setState("zoom", graph.zoom())
      const result = state.resultsDisplayID && graph.getCellById(state.resultsDisplayID)
      if (result && result.isNode()) {
        const bounds = board.getBoundingClientRect()
        const point = graph.localToClient({
          x: result.getBBox().topCenter.x + (state.resultsOffset?.x ?? -state.resultsWidth / 2),
          y: result.getBBox().topCenter.y + (state.resultsOffset?.y ?? 0),
        })
        setState("resultsAnchor", { left: point.x - bounds.left, top: point.y - bounds.top })
      }
      const node = selected() && graph.getCellById(selected()!.id)
      if (!node?.isNode()) return
      const bounds = board.getBoundingClientRect()
      const point = graph.localToClient(node.getBBox().bottomCenter)
      const width = Math.min(544, bounds.width - 32)
      setState("anchor", {
        left: Math.max(16, Math.min(bounds.width - width - 16, point.x - bounds.left - width / 2)),
        top: Math.max(76, Math.min(bounds.height - (composer?.offsetHeight || 164) - 16, point.y - bounds.top + 16)),
        width,
      })
      const bottomLeft = graph.localToClient(node.getBBox().bottomLeft)
      const inpaintWidth = Math.min(488, bounds.width - 32)
      setState("inpaintAnchor", {
        left: Math.max(16, Math.min(bounds.width - inpaintWidth - 16, bottomLeft.x - bounds.left)),
        top: Math.max(80, Math.min(bounds.height - 202, bottomLeft.y - bounds.top + 12)),
        width: inpaintWidth,
      })
      const outpaintWidth = Math.min(440, bounds.width - 32)
      setState("outpaintAnchor", {
        left: Math.max(16, Math.min(bounds.width - outpaintWidth - 16, bottomLeft.x - bounds.left)),
        top: Math.max(80, Math.min(bounds.height - 130, bottomLeft.y - bounds.top + 12)),
        width: outpaintWidth,
      })
      const top = graph.localToClient(node.getBBox().topCenter)
      const toolbarMargin = Math.min((selected()?.kind === "video" ? 176 : 581) / 2 + 16, bounds.width / 2)
      setState("mediaToolbarAnchor", {
        left: Math.max(toolbarMargin, Math.min(bounds.width - toolbarMargin, top.x - bounds.left)),
        top: Math.max(116, top.y - bounds.top - 30),
      })
      updateDropdown()
    })
  }
  function updateDropdown() {
    const button = menuButtons.get(state.menuTab)
    if (!dropdown || !composer || !button || disposed) return
    const bounds = board.getBoundingClientRect()
    const anchor = button.getBoundingClientRect()
    const origin = composer.getBoundingClientRect()
    dropdown.style.maxWidth = `${bounds.width - 32}px`
    const menu = dropdown.firstElementChild
    if (menu instanceof HTMLElement) menu.style.maxHeight = `${bounds.height - 100}px`
    const popup = dropdown.getBoundingClientRect()
    const above = anchor.top - popup.height - 8
    const below = anchor.bottom + 8
    const fitsVertically = above >= bounds.top + 80 || below + popup.height <= bounds.bottom - 16
    const side =
      origin.right + popup.width + 24 <= bounds.right
        ? origin.right + 8
        : origin.left - popup.width - 24 >= bounds.left
          ? origin.left - popup.width - 8
          : undefined
    const left = !fitsVertically && side !== undefined ? side : anchor.left
    const top =
      above >= bounds.top + 80
        ? above
        : below + popup.height <= bounds.bottom - 16
          ? below
          : side !== undefined
            ? anchor.top - popup.height / 2
            : bounds.top + 80
    dropdown.style.left = `${Math.max(bounds.left + 16, Math.min(bounds.right - popup.width - 16, left)) - origin.left}px`
    dropdown.style.top = `${Math.max(bounds.top + 80, Math.min(bounds.bottom - popup.height - 16, top)) - origin.top}px`
    dropdown.style.visibility = "visible"
  }
  function select(id: string, multiple = false) {
    setState("dropGroupIDs", [])
    setState("selectedGroupID", "")
    setState("layoutMenu", false)
    setState("context", undefined)
    if (state.resultsCardID !== id || multiple) setState("resultsCardID", "")
    if (selected()?.id !== id || multiple) {
      setState("upscaleCardID", "")
      setState("cutoutCardID", "")
      setState("video", undefined)
      setState("inpaint", undefined)
      setState("outpaint", undefined)
    }
    if (!multiple) setState("selectedIDs", id ? [id] : [])
    if (multiple)
      setState("selectedIDs", (ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]))
    setState("menuTab", "")
    updateAnchor()
  }
  function updateCard(id: string, change: Partial<BoardCard>) {
    setState("document", "cards", (card) => card.id === id, change)
    updatePorts([id])
  }
  function editCard(id: string, change: Partial<BoardCard>) {
    if (awaitingRecovery() || state.importing || state.pendingImport) return
    updateCard(id, change)
  }
  function applyDraftChange(document: BoardDocument, cardID: string) {
    const before = boardDocumentSnapshot(state.document)
    stopFlow()
    before.draftEdges.filter((edge) => !document.draftEdges.some((next) => next.id === edge.id)).forEach((edge) => graph?.removeCell(edge.id))
    batch(() => {
      setState("document", reconcileStore({
        ...document,
        cards: document.cards.map((card) => card.id !== cardID ? card : { ...card, draft: { ...card.draft, settings: normalizeBoardSettings(card.draft.settings) } }),
      }))
      setState("menuTab", "")
    })
    remember(before)
    updateAnchor()
  }
  function draftSetting<K extends keyof BoardSettings>(id: string, key: K, value: BoardSettings[K]) {
    const card = state.document.cards.find((card) => card.id === id)
    if (!card || editingBlocked(card)) return
    if (card.kind === "video" && key === "videoInputMode" && (value === "first-last-frame" || value === "multi-reference")) {
      applyDraftChange(changeBoardVideoInputMode(state.document, id, value, boardReferences(state.document, id, state.results)), id)
      return
    }
    setState("document", "cards", (card) => card.id === id, "draft", "settings", key, value)
    updateAnchor()
  }
  function swapVideoFrames(card: BoardCard) {
    if (editingBlocked(card)) return
    const swap = (role: "reference" | "firstFrame" | "lastFrame") =>
      role === "firstFrame" ? ("lastFrame" as const) : role === "lastFrame" ? ("firstFrame" as const) : role
    batch(() => {
      setState(
        "document",
        "cards",
        (item) => item.id === card.id,
        "draft",
        "references",
        (references) => references?.map((reference) => ({ ...reference, role: swap(reference.role) })),
      )
      setState(
        "document",
        "cards",
        (item) => item.id === card.id,
        "draft",
        "assets",
        (assets) => assets.map((asset) => ({ ...asset, role: swap(asset.role) })),
      )
      setState("document", "draftEdges", (edges) =>
        edges.map((edge) =>
          edge.targetID === card.id
            ? {
                ...edge,
                role: swap(edge.role),
                reference: edge.reference ? { ...edge.reference, role: swap(edge.reference.role) } : undefined,
              }
            : edge,
        ),
      )
    })
  }
  function closeMenu() {
    if (temporaryEdge) graph?.removeCell(temporaryEdge)
    temporaryEdge = undefined
    setState("menu", undefined)
  }
  function changeZoom(value: number | "in" | "out" | "fit") {
    if (!graph || awaitingRecovery() || state.exiting || inpaintDrawing.state.drawing || outpaintEditor.state.dragging)
      return
    if (state.zoomMenu) {
      setState("zoomMenu", false)
      zoomTrigger.focus({ preventScroll: true })
    }
    if (value === "fit") {
      graph.zoomToFit({
        padding: { top: 100, right: 80, bottom: 260, left: 80 },
        minScale: BOARD_MIN_ZOOM,
        maxScale: 1,
      })
      return
    }
    graph.zoomTo(
      Math.max(
        BOARD_MIN_ZOOM,
        Math.min(BOARD_MAX_ZOOM, typeof value === "number" ? value : graph.zoom() * (value === "in" ? 1.25 : 0.8)),
      ),
    )
  }
  createEffect(() => {
    if (!state.zoomMenu) return
    const dismiss = (event: Event) => {
      if (event.target instanceof window.Node && !zoomTools.contains(event.target)) setState("zoomMenu", false)
    }
    document.addEventListener("pointerdown", dismiss, true)
    document.addEventListener("focusin", dismiss, true)
    onCleanup(() => {
      document.removeEventListener("pointerdown", dismiss, true)
      document.removeEventListener("focusin", dismiss, true)
    })
  })
  function changeTool(tool: "select" | "pan") {
    setState("dropGroupIDs", [])
    finishGroupResize(true)
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
    closeMenu()
    setState("toolMenu", false)
    stopFlow()
    selectionStart = undefined
    batch(() => {
      setState("tool", tool)
      setState("marquee", undefined)
      setState("draggingCard", false)
      setState("guides", { x: undefined, y: undefined })
    })
    updatePanning()
  }
  function updatePanning() {
    if (!graph) return
    graph.options.panning.eventTypes = panning() ? ["leftMouseDown", "mouseWheelDown"] : ["mouseWheelDown"]
    graph.enablePanning()
  }
  function holdPan(source: "middlePan" | "spacePan") {
    if (state[source]) return
    // 按住空格/中键只是临时平移：清理只针对选择模式下的进行中操作，不改动用户选定的平移工具。
    if (!state.middlePan && !state.spacePan && state.tool === "select") changeTool("select")
    setState(source, true)
    updatePanning()
  }
  function menuKeydown(event: KeyboardEvent, menu: HTMLElement, close: () => void) {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      close()
      board.focus({ preventScroll: true })
      return
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    items[
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowUp"
            ? (index + items.length - 1) % items.length
            : (index + 1) % items.length
    ]?.focus()
  }
  function linkTarget(x: number, y: number) {
    if (!graph || !linking) return
    if (document.elementsFromPoint(x, y).some((element) => element.closest(LINK_OVERLAYS))) return
    const point = graph.clientToLocal(x, y)
    return [...state.document.cards].reverse().find((card) => {
      const cell = graph!.getCellById(card.id)
      return card.id !== linking!.id && cell?.isNode() && cell.getBBox().containsPoint(point)
    })
  }
  function linkDirection(target: BoardCard) {
    const sourceID = linking!.side === "right" ? linking!.id : target.id
    const targetID = linking!.side === "right" ? target.id : linking!.id
    const role =
      targetID === linking!.id && ["firstFrame", "lastFrame"].includes(linking!.port)
        ? (linking!.port as "firstFrame" | "lastFrame")
        : boardConnectionRole(state.document, targetID)
    return { sourceID, targetID, role }
  }
  function openMenu(
    x: number,
    y: number,
    sourceID?: string,
    previewID?: string,
    side: "left" | "right" = "right",
    role?: "reference" | "firstFrame" | "lastFrame",
  ) {
    if (!graph || awaitingRecovery()) return
    const bounds = board.getBoundingClientRect()
    setState("menu", {
      x: Math.max(12, Math.min(bounds.width - 187, x - bounds.left + (sourceID ? (side === "left" ? -187 : 12) : 0))),
      y: Math.max(76, Math.min(bounds.height - (sourceID ? 132 : 243), y - bounds.top)),
      point: graph.clientToLocal(x, y),
      sourceID,
      previewID,
      side,
      role,
    })
    queueMicrotask(() => board.querySelector<HTMLButtonElement>(".studio-board-create-menu button")?.focus())
  }
  function finishBlankEdge(edge: Edge) {
    if (awaitingRecovery()) {
      graph?.removeCell(edge)
      return
    }
    if (!graph?.getCellById(edge.id) || edge.getTargetCellId() || state.menu?.previewID === edge.id) return
    const sourceID = edge.getSourceCellId()

    const point = graph!.localToClient(edge.getTargetPoint())
    const bounds = board.getBoundingClientRect()
    const invalid =
      point.x < bounds.left ||
      point.x > bounds.right ||
      point.y < bounds.top ||
      point.y > bounds.bottom ||
      document
        .elementsFromPoint(point.x, point.y)
        .some((element) =>
          element.closest(
            ".x6-node, .studio-board-composer, .studio-board-tools, .studio-board-header, .studio-board-results",
          ),
        )
    if (invalid) {
      graph?.removeCell(edge)
      return
    }
    temporaryEdge = edge
    openMenu(point.x, point.y, sourceID, edge.id)
    return
  }
  function connect(
    sourceID: string,
    targetID: string,
    role: "reference" | "firstFrame" | "lastFrame" = "reference",
    edge?: Edge,
    mode: "single" | "create" | "batch" = "single",
  ) {
    if (awaitingRecovery()) {
      if (edge) graph?.removeCell(edge)
      return false
    }
    const error = boardConnectionError(state.document, state.results, sourceID, targetID, role)
    const target = state.document.cards.find((card) => card.id === targetID)
    if (error || (target && editingBlocked(target))) {
      if (edge) graph?.removeCell(edge)
      showFloatingNotice("info", error ?? "请等待目标操作结束后修改引用")
      return false
    }
    const connection =
      edge ??
      graph?.addEdge({
        ...edgeStyle,
        source: { cell: sourceID, port: "output" },
        target: { cell: targetID, port: role },
      })
    if (!connection) return false
    const before = mode === "single" ? boardDocumentSnapshot(state.document) : undefined
    connection.setSource(cardTerminal(sourceID, "output"))
    connection.setTarget(cardTerminal(targetID, role))
    setState("document", "draftEdges", (edges) => [...edges, { id: connection.id, sourceID, targetID, role }])
    if (role !== "reference") draftSetting(targetID, "videoMode", "first_last_frame")
    if (mode === "batch") return true
    select(targetID)
    notify(
      `已连接：「${state.document.cards.find((card) => card.id === sourceID)?.title}」作为「${target?.title}」的参考图`,
    )
    if (before) remember(before)
    return true
  }
  function addCard(kind: BoardCard["kind"] = "image", from: "center" | "menu" | "selection" = "center") {
    if (!graph || !state.ready || awaitingRecovery() || state.uploadingImages || state.importing || state.pendingImport)
      return
    if (kind === "video" && (props.demo || !studioPermissionState.video)) return
    if (state.document.cards.length >= BOARD_CARD_LIMIT) {
      notify("画布最多支持 500 张卡片")
      return
    }
    const box = from === "selection" ? selectionBounds() : undefined
    const sources = box ? selectionImages() : []
    if (from === "selection" && (!box || !sources.length)) return
    const before = boardDocumentSnapshot(state.document)
    const menu = from === "menu" ? state.menu : undefined
    const bounds = board.getBoundingClientRect()
    const center = menu?.point ?? graph.clientToLocal(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
    const origin = {
      x: menu?.sourceID ? center.x + (menu.side === "left" ? -24 - WIDTH : 24) : menu ? center.x : center.x - WIDTH / 2,
      y: menu?.sourceID ? center.y - HEIGHT / 2 : menu ? center.y : center.y - HEIGHT / 2,
    }
    // Allow overlapping cards; only stagger nearly identical top-left positions.
    const point = box
      ? boardNextCardPosition({ x: box.x, y: box.y + (box.height - HEIGHT) / 2, width: box.width }, minimapGeometry().cards)
      : Array.from({ length: state.document.cards.length + 1 }, (_, index) => ({
          x: origin.x + index * 24,
          y: origin.y + index * 24,
        })).find((item) =>
          state.document.cards.every(
            (card) => Math.abs(item.x - card.position.x) >= 12 || Math.abs(item.y - card.position.y) >= 12,
          ),
        )!
    const card = newBoardCard(crypto.randomUUID(), kind, point)
    const seedream = !!props.demo || (studioPermissionState.status === "ready" && studioPermissionState.seedream)
    const settings = recentSettings.read(kind, seedream)
    card.draft.settings = !box
      ? settings
      : kind === "video"
        ? { ...settings, videoInputMode: "multi-reference" }
        : normalizeBoardSettings({ ...settings, styleModel: seedream ? "seedream-5-pro" : "qwen" })
    card.title = `${kind === "image" ? "图片" : "视频"} ${String(state.document.cards.filter((item) => item.kind === kind).length + 1).padStart(2, "0")}`
    setState("document", "cards", (cards) => [...cards, card])
    mountCard(card)
    graph.getCellById(card.id)?.toFront()
    if (
      menu?.sourceID &&
      !connect(
        menu.side === "left" ? card.id : menu.sourceID,
        menu.side === "left" ? menu.sourceID : card.id,
        menu.side === "left" ? (menu.role ?? boardConnectionRole(state.document, menu.sourceID)) : boardConnectionRole(state.document, card.id),
        undefined,
        "create",
      )
    ) {
      removeCard(card.id, false)
      closeMenu()
      return
    }
    closeMenu()
    changeTool("select")
    if (!box) select(card.id)
    if (box) {
      const limit = kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardTemplateReferenceLimit(card.draft)
      const count = batch(() =>
        sources.slice(0, limit).filter((source) => connect(source.id, card.id, "reference", undefined, "batch")).length,
      )
      if (sources.length > limit) showFloatingNotice("info", `参考图最多支持 ${limit} 张，已连接 ${count} 张`)
      focusCreatedCard(card)
    }
    remember(before)
    if (!props.demo && !state.saveError) void save(false).catch(() => {})
  }
  function removeEdge(id: string) {
    removeEdges([id])
  }
  function removeEdges(ids: string[], record = true) {
    if (awaitingRecovery()) return
    const edges = state.document.draftEdges.filter((edge) => ids.includes(edge.id))
    if (!edges.length) return
    if (edges.some((edge) => {
      const target = state.document.cards.find((card) => card.id === edge.targetID)
      return target && locked(target)
    })) {
      notify("请等待任务结束后修改引用")
      return
    }
    stopFlow()
    const before = boardDocumentSnapshot(state.document)
    edges.forEach((edge) => graph?.removeCell(edge.id))
    setState("document", "draftEdges", (edges) => edges.filter((item) => !ids.includes(item.id)))
    if (record) remember(before)
  }
  function removeCard(id: string, record = true) {
    if (awaitingRecovery() || state.derivedPreparing) return
    const card = state.document.cards.find((item) => item.id === id)
    if (!card || locked(card)) {
      notify("请先确认活动任务结束")
      return
    }
    if (
      state.document.draftEdges.some(
        (edge) => edge.sourceID === id && locked(state.document.cards.find((item) => item.id === edge.targetID)!),
      )
    ) {
      notify("下游任务进行中，请稍后移除来源")
      return
    }
    const before = record ? boardDocumentSnapshot(state.document) : undefined
    setState("selectedIDs", (ids) => ids.filter((item) => item !== id))
    setState("document", "draftEdges", (edges) => edges.filter((edge) => edge.sourceID !== id && edge.targetID !== id))
    graph?.removeCell(id)
    roots.get(id)?.()
    roots.delete(id)
    cardSizes.delete(id)
    hosts.delete(id)
    setState("document", "cards", (cards) => cards.filter((item) => item.id !== id))
    if (boardDocumentSnapshot(JSON.parse(state.savedDocumentJSON)).cards.some((card) => card.id === id))
      setState("document", "removedCardIDs", (ids) => [...new Set([...ids, id])])
    setState("document", "groups", (groups) =>
      groups
        .map((group) => ({ ...group, cardIDs: group.cardIDs.filter((member) => member !== id) })),
    )
    if (state.document.canvasCover?.cardID === id) setState("document", "canvasCover", undefined)
    if (state.resultsCardID === id) setState("resultsCardID", "")
    if (before) remember(before)
    syncGroups()
    closeMenu()
  }
  function updatePorts(ids?: string[]) {
    // Track selection even before X6 cells exist during board initialization.
    const selection = new Set(state.selectedIDs)
    state.document.cards
      .filter((card) => !ids || ids.includes(card.id))
      .forEach((card) => {
        const node = graph?.getCellById(card.id)
        if (!node?.isNode()) return
        const key = [
          card.kind,
          !!card.uploadedImage,
          !!card.mediaSource,
          !!card.operation,
          editingBlocked(card),
          card.draft.settings.videoInputMode,
          card.draft.styleTemplate?.definition.reference_image_setting,
          card.kind === "video" && boardFrameSourceCount(state.document, card.id, "firstFrame"),
          card.kind === "video" && boardFrameSourceCount(state.document, card.id, "lastFrame"),
        ].join("|")
        if (portStates.get(node) === key) return
        portStates.set(node, key)
        if (card.kind === "image")
          node.portProp("output", "attrs/circle", {
            magnet: true,
            opacity: 1,
          })
        node
          .getPorts()
          .filter((port) => port.id !== "output")
          .forEach((port) => {
            const blocked =
              !!card.uploadedImage ||
              !!card.mediaSource ||
              !!card.operation ||
              card.draft.styleTemplate?.definition.reference_image_setting === "not_supported" ||
              editingBlocked(card) ||
              !boardReferenceActive(card.kind, card.draft.settings, port.id!) ||
              (port.id !== "reference" && !!boardFrameSourceCount(state.document, card.id, port.id!))
            node.portProp(port.id!, "attrs/circle", {
              magnet: blocked ? false : "passive",
              opacity: blocked ? 0.35 : 1,
              display:
                !card.uploadedImage &&
                !card.mediaSource &&
                boardReferenceActive(card.kind, card.draft.settings, port.id!)
                  ? ""
                  : "none",
            })
            node.portProp(
              port.id!,
              "attrs/plus/display",
              !card.uploadedImage && !card.mediaSource && boardReferenceActive(card.kind, card.draft.settings, port.id!)
                ? ""
                : "none",
            )
          })
      })
    state.document.draftEdges.forEach((edge) => {
      const cell = graph?.getCellById(edge.id)
      const card = state.document.cards.find((card) => card.id === edge.targetID)
      if (!cell?.isEdge() || !card) return
      const role = boardEdgeRole(card.kind, card.draft.settings, edge)
      if (cell.getTargetPortId() !== role) cell.setTarget(cardTerminal(card.id, role))
      const active = boardReferenceActive(card.kind, card.draft.settings, role)
      if (cell.isVisible() !== active) cell.setVisible(active)
      const highlighted = selection.has(edge.sourceID) || selection.has(edge.targetID)
      if (cell.attr("line/stroke") !== (highlighted ? "#2f6bff" : "#C2C2C2"))
        cell.attr("line/stroke", highlighted ? "#2f6bff" : "#C2C2C2")
      if (cell.attr("line/strokeWidth") !== 1.5) cell.attr("line/strokeWidth", 1.5)
    })
  }
  function mountCard(card: BoardCard) {
    if (!graph) return
    const id = card.id
    const host = document.createElement("div")
    hosts.set(id, host)
    roots.set(
      id,
      runWithOwner(owner, () =>
        render(() => {
          const item = () => state.document.cards.find((value) => value.id === id)!
          return (
            <Show when={item()}>
              {(value) => (
                <StudioBoardCardView
                  card={value()}
                  results={state.results}
                  operation={operations.state[id]}
                  selected={!state.selectedGroupID && state.selectedIDs.includes(id)}
                  locked={locked(value())}
                  editingBlocked={editingBlocked(value())}
                  showFailure={showFailure(value())}
                  rebootBlocked={generationBlocked(value())}
                  mediaURL={mediaURL}
                  playerMount={() => board}
                  canvasCover={state.document.canvasCover?.cardID === id}
                  onRename={(title) => change(() => editCard(id, { title }))}
                  onSize={(size) => {
                    cardSizes.set(id, size)
                    const node = graph?.getCellById(id)
                    if (!node?.isNode()) return
                    if (node.size().width === size.width && node.size().height === size.height) return
                    node.resize(size.width, size.height)
                    updateAnchor()
                  }}
                  onOperate={(action) => void operate(id, action)}
                  onRefresh={() => void reconcile(id)}
                  onRemove={() => removeCard(id)}
                  submissionError={submissionError(value())}
                  onRetry={() => (value().operation ? retryDerived(value()) : void generate(id, true))}
                  inpaint={state.inpaint?.cardID === id ? inpaintDrawing : undefined}
                  outpaint={state.outpaint?.cardID === id ? outpaintEditor : undefined}
                  outpaintSource={state.outpaint?.cardID === id ? state.outpaint.url : undefined}
                  zoom={state.zoom}
                  onResults={() => {
                    select(id)
                    setState("resultsOffset", undefined)
                    setState("resultsFitLocked", false)
                    setState("resultsFitSize", undefined)
                    setState("resultsCardID", state.resultsCardID === id ? "" : id)
                    setState("inspectGenerationID", "")
                  }}
                  onPlay={(current) =>
                    board.querySelectorAll("video").forEach((video) => {
                      if (video !== current) video.pause()
                    })
                  }
                />
              )}
            </Show>
          )
        }, host),
      )!,
    )
    const port = (position: "left" | "right") => ({
      position: {
        name: position,
        args: {
          dx: position === "left" ? -21 : 21,
        },
      },
      markup: [
        { tagName: "circle", selector: "circle" },
        { tagName: "path", selector: "plus" },
      ],
      attrs: {
        circle: {
          r: 13,
          magnet: position === "left" ? "passive" : false,
          stroke: "#e1e1e1",
          strokeWidth: 1,
          fill: "#fff",
        },
        plus: {
          d: "M -5.25 0 L 5.25 0 M 0 -5.25 L 0 5.25",
          stroke: "#777",
          strokeWidth: 0.875,
          strokeLinecap: "round",
          pointerEvents: "none",
        },
      },
    })
    graph.addNode({
      id,
      shape: "studio-board-card",
      width: cardSizes.get(id)?.width ?? WIDTH,
      height: cardSizes.get(id)?.height ?? HEIGHT,
      x: card.position.x,
      y: card.position.y,
      zIndex: 1,
      ports: {
        groups: { input: port("left"), output: port("right"), firstFrame: port("left"), lastFrame: port("left") },
        items:
          card.kind === "image"
            ? [
                { id: "reference", group: "input" },
                { id: "output", group: "output" },
              ]
            : [
                { id: "reference", group: "input" },
                { id: "firstFrame", group: "firstFrame", args: { y: "35%" } },
                { id: "lastFrame", group: "lastFrame", args: { y: "65%" } },
              ],
      },
    })
    updatePorts([id])
  }
  function rebuild() {
    stopFlow()
    closeMenu()
    // Reset synchronously removes old views and queued jobs before reusing cell IDs.
    // clearCells() queues removals that same-ID additions can overwrite in X6.
    graph?.resetCells([])
    roots.forEach((dispose, id) => {
      dispose()
      hosts.delete(id)
    })
    roots.clear()
    state.document.cards.forEach(mountCard)
    state.document.draftEdges.forEach((edge) =>
      graph?.addEdge({
        ...edgeStyle,
        id: edge.id,
        source: cardTerminal(edge.sourceID, "output"),
        target: cardTerminal(edge.targetID, edge.role),
      }),
    )
    updatePorts()
    graph?.zoomTo(state.document.viewport.zoom)
    graph?.translate(state.document.viewport.x, state.document.viewport.y)
    syncGroups()
    select("")
  }
  function mergeBoard(value: unknown, replace = false, submission?: BoardSubmission, verified = false) {
    const response = boardResponse.parse(value)
    if (replace) {
      const document = normalizeBoardDraft(response.document)
      clearLegacyHistory(state.document, document)
      const cards = new Set(response.document.cards.map((card) => card.id))
      const generations = new Set(
        response.document.cards.flatMap((card) => [
          ...card.taskLinks.map((link) => link.generationID),
          ...[card.mediaSource, card.initialMedia].flatMap((ref) => (ref ? [ref.generationID] : [])),
        ]),
      )
      Object.keys(operations.state)
        .filter((id) => !cards.has(id))
        .forEach((id) => operations.finish(id))
      reboots.forEach((_, id) => {
        if (!cards.has(id)) reboots.delete(id)
      })
      pending.forEach((item, id) => {
        const accepted = response.document.cards.some((card) =>
          card.taskLinks.some((link) => link.submissionID === item.board.submissionID),
        )
        if (cards.has(id) && !accepted) return
        pending.delete(id)
        if (!reboots.has(id)) operations.finish(id)
      })
      tokens.forEach((token, id) => {
        if (generations.has(id)) return
        tokens.set(id, token + 1)
        clearTimeout(timers.get(id))
        timers.delete(id)
      })
      setState(
        "results",
        reconcileStore(Object.fromEntries(Object.entries(state.results).filter(([id]) => generations.has(id)))),
      )
      setState("suppressedFailureIDs", (ids) => ids.filter((id) => generations.has(id)))
      setState(
        "historyCovers",
        reconcileStore(Object.fromEntries(Object.entries(state.historyCovers).filter(([id]) => cards.has(id)))),
      )
      setState("savedDocumentJSON", boardDocumentJSON(response.document))
      setState("revision", response.revision)
      setState("document", document)
      rebuild()
      response.pendingReboots.forEach((operation) => {
        reboots.set(operation.cardID, operation.operationID)
        operations.start(operation.cardID, "unknown")
      })
      return
    }
    const replay =
      submission &&
      response.revision === state.revision &&
      state.document.cards.some((card) =>
        card.id === submission.cardID && card.taskLinks.some((link) => link.submissionID === submission.submissionID),
      )
    const conflict = !verified && !replay && (!submission || response.revision !== submission.revision + 1)
    batch(() => {
      if (conflict) setState("saveError", "画板已被其他窗口更新，请重新加载后恢复修改")
      if (!conflict) {
        setState("savedDocumentJSON", boardDocumentJSON(response.document))
        setState("revision", response.revision)
      }
      setState("document", "cards", (cards) =>
        cards.map((card) => {
          const remote = response.document.cards.find((item) => item.id === card.id)
          return remote
            ? { ...card, taskLinks: remote.taskLinks, currentGenerationID: remote.currentGenerationID }
            : card
        }),
      )
    })
  }
  function accept(result: StudioGenerationResult) {
    if (disposed || (state.results[result.id]?.updatedAt ?? 0) > (result.updatedAt ?? 0)) return
    if (
      !state.document.cards.some(
        (card) =>
          card.mediaSource?.generationID === result.id ||
          card.initialMedia?.generationID === result.id ||
          card.taskLinks.some((link) => link.generationID === result.id),
      )
    )
      return
    const wasBusy = boardBusy(state.results[result.id])
    setState("results", result.id, result)
    state.document.cards
      .filter((card) => card.taskLinks.some((link) => link.visible && link.generationID === result.id))
      .forEach((card) => {
        if (result.status === "succeeded" && result.images.some((image) => (image.kind ?? "image") !== card.kind))
          notify("部分生成结果的媒体类型与卡片不匹配，已保留原任务并排除异常媒体")
        const images = boardMedia(card, state.results)
        const first = images.find((image) => image.generationID === result.id)
        if (first && !card.cover)
          updateCard(card.id, { cover: { generationID: first.generationID, mediaID: first.mediaID } })
        if (
          first &&
          card.currentGenerationID === result.id &&
          card.preview?.generationID !== result.id &&
          (!card.preview || wasBusy)
        )
          updateCard(card.id, { preview: { generationID: first.generationID, mediaID: first.mediaID } })
      })
    updatePorts()
  }
  function poll(id: string) {
    clearTimeout(timers.get(id))
    const token = tokens.get(id) ?? 0
    const tick = () =>
      request<StudioGenerationResult>(`/studio/generations/${encodeURIComponent(id)}`)
        .then((result) => {
          if (disposed || tokens.get(id) !== token) return
          accept(result)
          if (boardBusy(result) && result.status !== "abnormal") timers.set(id, setTimeout(tick, 2000))
        })
        .catch((error: unknown) => {
          if (!disposed && tokens.get(id) === token) {
            notify(`状态读取失败：${boardErrorMessage(error)}`)
            timers.set(id, setTimeout(tick, 5000))
          }
        })
    tokens.set(id, token)
    void tick()
  }
  async function ensureSession() {
    if (state.sessionID) return state.sessionID
    if (!creating)
      creating = props
        .createSession(state.creationID)
        .then((id) => {
          if (!id) throw new Error("创建画布会话失败")
          if (disposed) return
          const oldKey = backupKey()
          setState("sessionID", id)
          writeBackup()
          localStorage.removeItem(oldKey)
          props.onSessionCreated(id)
          return id
        })
        .finally(() => {
          creating = undefined
        })
    return creating
  }
  function writeBackup() {
    if (props.demo || disposed || !state.ready || awaitingRecovery()) return Promise.resolve(false)
    const key = backupKey()
    const value = {
      creationID: state.creationID,
      revision: state.revision,
      document: { ...documentContent(), viewport: { ...state.document.viewport } },
      pending: [...pending.values()],
      pendingImport: state.pendingImport,
      reboots: [...reboots].map(([cardID, operationID]) => ({ cardID, operationID })),
      suppressed: state.suppressedFailureIDs,
      historyCovers: state.historyCovers,
    }
    return Promise.resolve()
      .then(() => {
        localStorage.setItem(key, JSON.stringify(value))
        return true
      })
      .catch(() => {
        notify("本地草稿备份失败，请及时保存")
        return false
      })
  }
  function enqueueWrite(work: () => Promise<void>) {
    const operation = saveChain.catch(() => {}).then(work)
    saveChain = operation.catch(() => {})
    return operation
  }
  function save(retry = true) {
    clearTimeout(saveTimer)
    if (props.demo || !state.ready) return Promise.resolve()
    return enqueueWrite(() => persistBoard(retry))
  }
  function rename(title: string) {
    if (props.demo) return Promise.resolve()
    const change = enqueueWrite(async () => {
      const id = await ensureSession()
      if (!id || disposed) throw new Error("创建画布会话失败")
      if (props.onRenameSession) {
        await props.onRenameSession(id, title)
        return
      }
      await request(`/session/${encodeURIComponent(id)}`, "PATCH", { title })
    })
    titleChange = change
    return change.finally(() => {
      if (titleChange === change) titleChange = undefined
    })
  }
  function leave(action: () => void | Promise<void>) {
    if (state.exiting) return
    if (state.importing) {
      notify("正在导入素材，请稍候")
      return
    }
    const changingTitle = titleChange
    setState("menuTab", "")
    setState("exiting", true)
    clearTimeout(saveTimer)
    void enqueueWrite(async () => {
      if (disposed) return
      await changingTitle
      if (awaitingRecovery() || props.demo || (!state.sessionID && !state.document.cards.length && !state.document.groups.length)) {
        if (!props.demo && !state.sessionID && !awaitingRecovery()) localStorage.removeItem(backupKey())
        await action()
        return
      }
      if (pending.size || reboots.size || state.pendingImport) {
        if ((await writeBackup()) && !disposed) await action()
        return
      }
      await persistBoard(true)
      if (!disposed) await action()
    })
      .catch((error: unknown) => notify(`无法离开画布：${boardErrorMessage(error)}`))
      .finally(() => {
        if (!disposed) setState("exiting", false)
      })
  }
  async function persistBoard(retry = false, concurrent = false) {
    if (disposed) return
    if (awaitingRecovery()) throw new Error("请先完成画板读取与草稿恢复")
    // Ordinary saves wait for uncertain operations; another card's generation verifies attachments below.
    if ((!concurrent && (pending.size || reboots.size)) || state.pendingImport)
      throw new Error("请先核对未确认的生成或导入操作，再保存画板")
    if (state.saveError && !retry) throw new Error(state.saveError)
    if (concurrent && state.sessionID && (pending.size || reboots.size)) {
      // Synchronize only known task attachments before another card changes the revision.
      // An uncertain card keeps its original request and lock; unrelated remote edits still conflict.
      const response = boardResponse.parse(await request(`/studio/sessions/${encodeURIComponent(state.sessionID)}/board`))
      if (disposed) return
      const baseline = boardDocumentSnapshot(JSON.parse(state.savedDocumentJSON))
      const attached = [...pending.values()].flatMap((item) => {
        const link = response.document.cards
          .find((card) => card.id === item.board.cardID)?.taskLinks
          .find((link) => link.submissionID === item.board.submissionID)
        if (!link || baseline.cards.some((card) => card.taskLinks.some((value) => value.submissionID === link.submissionID)))
          return []
        return [{ submission: item.board, link }]
      })
      const expected = {
        ...baseline,
        cards: baseline.cards.map((card) => {
          const task = attached.find((item) => item.submission.cardID === card.id)
          if (!task) return card
          return {
            ...card,
            currentGenerationID: task.link.generationID,
            taskLinks: [
              ...card.taskLinks.map((link) =>
                link.generationID === task.submission.replacedGenerationID ? { ...link, visible: false } : link,
              ),
              task.link,
            ],
          }
        }),
      }
      if (
        response.revision !== state.revision + attached.length ||
        boardDocumentJSON(response.document) !== boardDocumentJSON(expected)
      ) {
        setState("saveError", "画板已被其他窗口更新，请重新加载后恢复修改")
        throw new Error(state.saveError)
      }
      mergeBoard(response, false, undefined, true)
      attached.forEach((item) => poll(item.link.generationID))
    }
    setState("saving", true)
    await ensureSession()
      .then(async (id) => {
        if (!id || disposed) return
        const document = boardDocumentSnapshot(state.document)
        const response = boardResponse.parse(
          await request(`/studio/sessions/${encodeURIComponent(id)}/board`, "PUT", {
            revision: state.revision,
            document,
          }),
        )
        if (disposed) return
        setState("savedDocumentJSON", boardDocumentJSON(response.document))
        setState("document", "archivedCards", reconcileStore(response.document.archivedCards))
        setState("document", "removedCardIDs", response.document.removedCardIDs)
        setState("document", "restoreRequests", [])
        setState("revision", response.revision)
        setState("saveError", "")
        writeBackup()
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setState("saveError", boardErrorMessage(error))
          writeBackup()
        }
        throw error
      })
      .finally(() => {
        if (!disposed) setState("saving", false)
      })
  }
  function restoreInitialBackup() {
    const backup = initialBackup
    if (!backup) return
    initialBackup = undefined
    setState("creationID", backup.creationID)
    setState("suppressedFailureIDs", backup.suppressed)
    setState("historyCovers", reconcileStore(backup.historyCovers))
    const imported = backup.pendingImport
    if (imported) {
      const accepted = state.document.cards.some((card) =>
        card.taskLinks.some((link) => link.submissionID === imported.submissionID),
      )
      if (!accepted) setState("pendingImport", imported)
      // Import backups are taken after saving all edits, before the atomic commit.
      // Do not offer the pre-import document as a newer editable draft.
      if (state.revision === backup.revision || (accepted && state.revision === backup.revision + 1)) {
        writeBackup()
        return
      }
    }
    if (state.sessionID && boardDocumentJSON(backup.document) !== state.savedDocumentJSON)
      setState("recovery", boardDocumentJSON(backup.document))
    backup.reboots.forEach((item) => {
      if (!state.document.cards.some((card) => card.id === item.cardID) || reboots.has(item.cardID)) return
      reboots.set(item.cardID, item.operationID)
      operations.start(item.cardID, "unknown")
    })
    backup.pending.forEach((item) => {
      if (!state.document.cards.some((card) => card.id === item.board.cardID)) return
      if (
        state.document.cards.some((card) =>
          card.taskLinks.some((link) => link.submissionID === item.board.submissionID),
        )
      )
        return
      pending.set(item.board.cardID, item)
      operations.start(item.board.cardID, "unknown")
    })
    if (pending.size) notify("有提交结果尚未确认，请点击对应卡片的刷新状态核对")
  }
  async function initialize() {
    if (disposed || (props.demo && !initialCard) || state.initializing || state.loading) return
    setState({ initializing: true, error: "" })
    await Promise.resolve()
      .then(async () => {
        if (initialCard) {
          const sessionID = props.demo ? undefined : await ensureSession()
          if (disposed) return
          const card = initialCard
          const assets = await Promise.all(
            card.draft.assets.map(async (asset) => {
              if (props.demo) return asset
              const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(asset.url)
              if (!match) throw new Error("参考图需要是 PNG、JPEG 或 WebP 图片")
              const uploaded = await request<{ path: string }>("/artifact/upload", "POST", {
                sessionId: sessionID,
                filename: `board-${asset.id}.${match[1] === "image/jpeg" ? "jpg" : match[1] === "image/webp" ? "webp" : "png"}`,
                content: match[2],
              })
              if (!uploaded.path) throw new Error("上传失败，未返回素材路径")
              return { ...asset, url: uploaded.path }
            }),
          )
          if (disposed) return
          setState("document", { ...emptyBoard(), cards: [{ ...card, draft: { ...card.draft, assets } }] })
          rebuild()
          setState("ready", true)
          select(card.id)
          const node = graph?.getCellById(card.id)
          if (node) graph!.centerCell(node)
          return
        }
        if (!initialBackup) initialBackup = await readBoardBackup(backupKey())
        if (disposed) return
        if (state.sessionID) {
          await reload()
          return
        }
        if (initialBackup && !window.confirm("发现尚未保存的画布草稿，是否恢复？")) initialBackup = undefined
        if (initialBackup) {
          setState("document", normalizeBoardDraft(initialBackup.document))
          rebuild()
          restoreInitialBackup()
        }
        setState("ready", true)
      })
      .catch((error: unknown) => {
        if (!disposed) setState("error", boardErrorMessage(error))
      })
      .finally(() => {
        if (!disposed) setState("initializing", false)
      })
    if (!disposed && !state.error && initialCard) {
      const id = initialCard.id
      initialCard = undefined
      await generate(id)
    }
  }
  async function reload(preserveDraft = false) {
    if (!state.sessionID || state.loading) return
    setState("menuTab", "")
    await Promise.resolve()
    const draft = preserveDraft ? documentJSON() : undefined
    if (draft) setState("recovery", draft)
    setState({ loading: true, error: "" })
    await request(`/studio/sessions/${encodeURIComponent(state.sessionID)}/board`)
      .then((response) => {
        if (disposed) return
        mergeBoard(response, true)
        if (draft === state.savedDocumentJSON) setState("recovery", "")
        setState({ ready: true, saveError: "" })
        restoreInitialBackup()
        ;[
          ...new Set(
            state.document.cards.flatMap((card) => [
              ...card.taskLinks.map((link) => link.generationID),
              ...[card.mediaSource, card.initialMedia].flatMap((ref) => (ref ? [ref.generationID] : [])),
            ]),
          ),
        ].forEach(poll)
      })
      .catch((error: unknown) => {
        if (!disposed) setState("error", boardErrorMessage(error))
      })
    if (!disposed) setState("loading", false)
  }
  async function reconcile(cardID: string) {
    const item = pending.get(cardID)
    if (item) {
      await enqueueWrite(() => submit(item))
      return
    }
    if (reboots.has(cardID)) {
      await operate(cardID, "reboot", reboots.get(cardID))
      return
    }
    const card = state.document.cards.find((value) => value.id === cardID)
    if (!card?.currentGenerationID) return
    const id = card.currentGenerationID
    tokens.set(id, (tokens.get(id) ?? 0) + 1)
    await request<StudioGenerationResult>(
      `/studio/generations/${encodeURIComponent(id)}${state.results[id]?.status === "abnormal" ? "/refresh" : ""}`,
      state.results[id]?.status === "abnormal" ? "POST" : "GET",
    )
      .then((result) => {
        if (disposed) return
        accept(result)
        operations.finish(cardID)
        poll(id)
      })
      .catch((error: unknown) => notify(boardErrorMessage(error)))
  }
  async function submit(body: BoardGenerationRequest) {
    const submission = body.board
    const cardID = submission.cardID
    pending.set(cardID, body)
    let accepted = false
    writeBackup()
    operations.start(cardID, "creating")
    await request<StudioGenerationResult>("/studio/generations", "POST", body)
      .then(async (result) => {
        accepted = true
        if (body.capability === "image.generate" || body.capability === "video.generate")
          recentSettings.write(body.capability === "image.generate" ? "image" : "video", submission.snapshot.settings)
        if (disposed || pending.get(cardID)?.board.submissionID !== submission.submissionID) return
        await request(`/studio/sessions/${encodeURIComponent(body.sessionID)}/board`).then(
          (value) =>
            !disposed &&
            pending.get(cardID)?.board.submissionID === submission.submissionID &&
            mergeBoard(value, false, submission),
        )
        if (disposed || pending.get(cardID)?.board.submissionID !== submission.submissionID) return
        pending.delete(cardID)
        operations.finish(cardID)
        accept(result)
        poll(result.id)
        writeBackup()
      })
      .catch((error: unknown) => {
        if (disposed || pending.get(cardID)?.board.submissionID !== submission.submissionID) return
        if (!accepted && error instanceof BoardRequestError && error.status >= 400 && error.status < 500) {
          pending.delete(cardID)
          operations.finish(cardID)
          setState("suppressedFailureIDs", (ids) => ids.filter((id) => id !== submission.replacedGenerationID))
        } else operations.start(cardID, "unknown")
        writeBackup()
        notify(boardErrorMessage(error))
      })
  }
  function pickUpload(role: "reference" | "firstFrame" | "lastFrame") {
    const card = selected()
    if (!card || editingBlocked(card)) return
    if (card.draft.styleTemplate?.definition.reference_image_setting === "not_supported") {
      showFloatingNotice("info", "该风格模板不支持上传参考图")
      return
    }
    const limit = card.kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardTemplateReferenceLimit(card.draft)
    if (role === "reference" && boardReferenceSlots(state.document, card.id, boardReferences(state.document, card.id, state.results)).length >= limit) {
      showFloatingNotice("info", `上传失败：最多上传 ${limit} 张参考图。`)
      return
    }
    setState("menuTab", "")
    uploadRole = role
    uploadCardID = selected()?.id
    if (!uploadInput) return
    uploadInput.multiple = role === "reference"
    uploadInput.click()
  }
  function pickBoardUpload() {
    if (busy() || awaitingRecovery() || state.exiting || state.saveError) return
    closeMenu()
    setState("menuTab", "")
    boardUploadInput.click()
  }
  async function uploadImages(files: File[]) {
    if (!graph || !files.length || busy() || awaitingRecovery() || state.exiting || state.saveError) return
    const error = boardImageUploadError(files, state.document.cards.length)
    if (error) {
      notify(error)
      return
    }
    const bounds = board.getBoundingClientRect()
    const origin = uploadPoint ?? graph.clientToLocal(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
    uploadPoint = undefined
    const before = boardDocumentSnapshot(state.document)
    setState("uploadingImages", true)
    notify("正在上传图片…")
    await enqueueWrite(async () => {
      const sessionID = props.demo ? undefined : await ensureSession()
      if (disposed) return
      if (!props.demo && !sessionID) throw new Error("无法创建画布会话")
      const uploads = await Promise.allSettled(
        files.map(async (file) => {
          const image = await prepareBoardImageUpload(file)
          if (disposed) throw new Error("画布已关闭")
          if (props.demo) return image
          const uploaded = await request<{ path: string }>("/artifact/upload", "POST", {
            sessionId: sessionID,
            filename: `board-${image.id}.${image.mime === "image/jpeg" ? "jpg" : image.mime === "image/webp" ? "webp" : "png"}`,
            content: image.url.slice(image.url.indexOf(",") + 1),
          })
          if (!uploaded.path) throw new Error("上传失败，未返回素材路径")
          return { ...image, url: uploaded.path }
        }),
      )
      if (disposed) return
      const cards: BoardCard[] = []
      batch(() => {
        uploads
          .flatMap((upload) => (upload.status === "fulfilled" ? [upload.value] : []))
          .forEach((image, index) => {
            const size = boardCardSize(image.width, image.height)
            const card = newBoardCard(
              crypto.randomUUID(),
              "image",
              boardNextCardPosition(
                {
                  x: origin.x - WIDTH / 2 + (index % 4) * (WIDTH + 40) - WIDTH - 120,
                  y: origin.y - HEIGHT / 2 + Math.floor(index / 4) * (HEIGHT + 40),
                  width: WIDTH,
                },
                state.document.cards.map((card) => ({
                  ...card.position,
                  ...(cardSizes.get(card.id) ?? { width: WIDTH, height: HEIGHT }),
                })),
                size,
              ),
            )
            card.title = image.name.slice(0, BOARD_CARD_TITLE_LIMIT)
            card.uploadedImage = image
            cardSizes.set(card.id, size)
            cards.push(card)
            setState("document", "cards", (items) => [...items, card])
            mountCard(card)
          })
        changeTool("select")
        if (cards[0]) focusCreatedCard(cards[0])
      })
      if (cards.length) {
        remember(before)
        await writeBackup()
        if (!props.demo) await persistBoard(false)
      }
      const failure = uploads.find((upload) => upload.status === "rejected")
      notify(
        failure
          ? `已上传 ${cards.length} 张，${uploads.length - cards.length} 张失败：${boardErrorMessage(failure.reason)}`
          : `已上传 ${cards.length} 张图片`,
      )
    })
      .catch((error: unknown) => {
        if (!disposed) notify(boardErrorMessage(error))
      })
      .finally(() => {
        if (!disposed) setState("uploadingImages", false)
      })
  }
  async function upload(files: File[]) {
    const card = state.document.cards.find((item) => item.id === uploadCardID)
    if (!card || editingBlocked(card) || !files.length) return
    const role = uploadRole
    const refs = boardReferences(state.document, card.id, state.results)
    if (card.draft.styleTemplate?.definition.reference_image_setting === "not_supported") {
      showFloatingNotice("info", "该风格模板不支持上传参考图")
      return
    }
    const fileError = files.map((file) => studioImageFileError(file)).find(Boolean)
    if (fileError) {
      showFloatingNotice("info", fileError)
      return
    }
    if (!boardReferenceActive(card.kind, card.draft.settings, role)) return
    if (
      role !== "reference" &&
      boardFrameSourceCount(state.document, card.id, role) &&
      !refs.some((ref) => ref.role === role)
    ) {
      showFloatingNotice("info", "该帧引用不可用，请先移除后替换")
      return
    }
    if (role !== "reference" && files.length > 1) {
      showFloatingNotice("info", "每个首尾帧槽位仅支持一张图片")
      return
    }
    const limit = card.kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardTemplateReferenceLimit(card.draft)
    if (files.length + boardReferenceSlots(state.document, card.id, refs).filter((ref) => role === "reference" || ref.role !== role).length > limit) {
      showFloatingNotice("info", `上传失败：最多上传 ${limit} 张参考图。`)
      return
    }
    operations.start(card.id, "uploading")
    await enqueueWrite(async () => {
      if (disposed) return
      await Promise.resolve()
        .then(async () => {
          const sessionID = props.demo ? undefined : await ensureSession()
          if (!props.demo && !sessionID) throw new Error("无法创建画布会话")
          const images = await Promise.all(
            files.map(async (file) => {
              const image = await prepareBoardImageUpload(file)
              const dimensionError = studioImageDimensionError(image.width, image.height)
              if (dimensionError) throw new Error(dimensionError)
              return image
            }),
          )
          if (disposed) return
          const uploads = await Promise.allSettled(
            images.map(async (image) => {
              const persisted = props.demo
                ? undefined
                : await request<{ path: string }>("/artifact/upload", "POST", {
                    sessionId: sessionID,
                    filename: `board-${image.id}.${image.mime === "image/jpeg" ? "jpg" : image.mime === "image/webp" ? "webp" : "png"}`,
                    content: image.url.slice(image.url.indexOf(",") + 1),
                  })
              if (!props.demo && !persisted?.path) throw new Error("上传失败，未返回素材路径")
              return { ...image, url: persisted?.path ?? image.url, role }
            }),
          )
          if (disposed) return
          const assets = uploads.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
          batch(() => {
            setState(
              "document",
              "cards",
              (item) => item.id === card.id,
              "draft",
              "assets",
              (items) => {
                const next = [...items.filter((item) => role === "reference" || !assets.length || item.role !== role), ...assets]
                return card.kind === "image" ? studioReferenceNames(next, items) : next
              },
            )
            if (role !== "reference" && assets.length) {
              setState(
                "document",
                "cards",
                (item) => item.id === card.id,
                "draft",
                "references",
                (references) => references?.filter((reference) => reference.role !== role),
              )
              const removed = state.document.draftEdges.filter(
                (edge) => edge.targetID === card.id && edge.role === role,
              )
              setState("document", "draftEdges", (edges) =>
                edges.filter((edge) => !removed.some((item) => item.id === edge.id)),
              )
              removed.forEach((edge) => graph?.removeCell(edge.id))
            }
            if (role !== "reference" && assets.length)
              setState(
                "document",
                "cards",
                (item) => item.id === card.id,
                "draft",
                "settings",
                "videoMode",
                "first_last_frame",
              )
          })
          const failure = uploads.find((result) => result.status === "rejected")
          if (failure?.status === "rejected") throw failure.reason
        })
        .catch((error: unknown) => showFloatingNotice("error", boardErrorMessage(error)))
      if (!disposed) {
        operations.finish(card.id)
        updateAnchor()
      }
    })
  }
  async function generate(cardID?: string, retry = false) {
    // ImageSettings commits its local size inputs when the popup is disposed.
    setState("menuTab", "")
    await Promise.resolve()
    const card = cardID ? state.document.cards.find((card) => card.id === cardID) : selected()
    if (
      disposed ||
      state.exiting ||
      !card ||
      !!card.uploadedImage ||
      !!card.mediaSource ||
      generationBlocked(card) ||
      !state.ready ||
      awaitingRecovery() ||
      (state.saveError && !retry) ||
      (card.kind !== "video" && !card.draft.styleTemplate && !card.draft.prompt.trim() && !boardReferencesPending(state.document, card, state.results))
    )
      return
    const settings = card.draft.settings
    const unavailableModelMessage = card.kind === "image" && studioModelUnavailableMessage(settings.styleModel)
    if (unavailableModelMessage) {
      showFloatingNotice("info", unavailableModelMessage)
      return
    }
    if (!props.demo && !boardCanGenerate(card, studioPermissionState)) {
      showFloatingNotice("info", "请先加载模型权限或选择有权限的模型")
      return
    }
    const capacity = referenceCapacityWarning(card)
    if (capacity) {
      showFloatingNotice("info", capacity)
      return
    }
    if (boardReferencesPending(state.document, card, state.results)) {
      showFloatingNotice("info", "请完成上游生成")
      return
    }
    const warning = referenceWarning(card)
    if (warning) {
      showFloatingNotice("info", warning)
      return
    }
    const refs = boardReferences(state.document, card.id, state.results)
    const error = boardGenerationError(card.kind, {
      prompt: card.draft.prompt,
      styleTemplate: card.draft.styleTemplate,
      settings: { ...settings, styleModel: styleModelId(settings.styleModel) ?? settings.styleModel },
      references: refs,
    })
    if (error) {
      showFloatingNotice("info", error)
      return
    }
    const prompt = (() => {
      try {
        return card.draft.styleTemplate ? boardTemplateContent(card.draft.styleTemplate, refs, true) : card.kind === "image" ? boardPrompt(card.draft, refs, true) : { prompt: card.draft.prompt }
      } catch (error) {
        showFloatingNotice("info", boardErrorMessage(error))
      }
    })()
    if (!prompt) return
    if (card.kind === "image" && !prompt.prompt.trim()) {
      showFloatingNotice("info", "请输入提示词。")
      return
    }
    const snapshot = BoardSnapshot.parse({ prompt: prompt.prompt.trim(), settings, references: refs, styleTemplate: card.draft.styleTemplate })
    await sendGeneration(card, snapshot, retry)
  }
  async function sendGeneration(card: BoardCard, snapshot: BoardSnapshot, retry = false) {
    setState("historyCovers", card.id, undefined)
    if (props.demo) {
      simulate(card.id, snapshot)
      return
    }
    tracker.interaction({
      module: "studio",
      name: "send-message",
      extend: JSON.stringify({
        mode: "canvas",
        capability: snapshot.operation?.capability ?? (card.kind === "image" ? "image.generate" : "video.generate"),
        aspectRatio: snapshot.settings.aspectRatio,
        count: snapshot.settings.count,
        styleModel: snapshot.settings.styleModel,
        hasReferenceImage: snapshot.references.length > 0,
        ...(card.kind === "video" ? { generateAudio: snapshot.settings.generateAudio ?? false } : {}),
      }),
    })
    setState("submissionErrors", card.id, "")
    operations.start(card.id, "creating")
    const replacedGenerationID = boardFailed(current(card)) ? card.currentGenerationID : undefined
    if (replacedGenerationID) setState("suppressedFailureIDs", (ids) => [...new Set([...ids, replacedGenerationID])])
    await enqueueWrite(async () => {
      await persistBoard(retry, true)
      if (disposed) return
      if (!state.sessionID) throw new Error("无法创建画布会话")
      await submit({
        sessionID: state.sessionID,
        capability: snapshot.operation?.capability ?? (card.kind === "image" ? "image.generate" : "video.generate"),
        prompt: snapshot.prompt,
        extra: { userIdx: props.userIdx },
        board: {
          cardID: card.id,
          submissionID: crypto.randomUUID(),
          revision: state.revision,
          snapshot,
          replacedGenerationID,
        },
      })
      if (!state.document.cards.find((item) => item.id === card.id)?.currentGenerationID && !pending.has(card.id))
        setState("submissionErrors", card.id, "任务提交失败，可重新提交")
    }).catch((error: unknown) => {
      operations.finish(card.id)
      setState("submissionErrors", card.id, boardErrorMessage(error))
      setState("suppressedFailureIDs", (ids) => ids.filter((id) => id !== replacedGenerationID))
      writeBackup()
      notify(boardErrorMessage(error))
    })
  }
  function simulate(cardID: string, snapshot: BoardSnapshot, reuseID?: string) {
    const card = state.document.cards.find((item) => item.id === cardID)!
    const id = reuseID ?? `demo_${crypto.randomUUID()}`
    const token = (tokens.get(id) ?? 0) + 1
    tokens.set(id, token)
    if (!reuseID)
      updateCard(cardID, {
        currentGenerationID: id,
        taskLinks: [
          ...card.taskLinks.map((link) =>
            boardFailed(current(card)) && link.generationID === card.currentGenerationID
              ? { ...link, visible: false }
              : link,
          ),
          { generationID: id, submissionID: crypto.randomUUID(), visible: true, snapshot },
        ],
      })
    accept({
      id,
      status: "running",
      capability: snapshot.operation?.capability ?? "image.generate",
      prompt: snapshot.prompt,
      provider: "internel",
      taskId: id,
      model: snapshot.settings.styleModel,
      aspectRatio: snapshot.settings.aspectRatio,
      images: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      progress: 0,
    })
    const tick = () => {
      if (disposed || tokens.get(id) !== token) return
      const progress = Math.min(100, (state.results[id]?.progress ?? 0) + 5)
      accept({
        ...state.results[id],
        progress,
        updatedAt: Date.now(),
        status: progress === 100 ? "succeeded" : "running",
        images:
          progress === 100
            ? Array.from({ length: snapshot.settings.count }, (_, index) => ({
                id: `${id}_${index}`,
                kind: "image" as const,
                url: `/studio/board-demo/${["landscape", "still-life", "architecture"][index % 3]}.svg`,
              }))
            : [],
      })
      if (progress < 100) timers.set(id, setTimeout(tick, 180))
    }
    timers.set(id, setTimeout(tick, 180))
  }
  async function operate(cardID: string, action: "cancel" | "reboot", previousOperationID?: string) {
    if (action === "reboot") {
      // Commit the popup's local inputs before the card becomes locked.
      setState("menuTab", "")
      await Promise.resolve()
    }
    if (disposed) return
    const card = state.document.cards.find((item) => item.id === cardID)
    const result = card && current(card)
    if (
      !card ||
      !result ||
      (operations.state[cardID] && !previousOperationID) ||
      (action === "reboot" && !previousOperationID && awaitingRecovery()) ||
      (action === "reboot" && !previousOperationID && (!boardRebootable(result) || generationBlocked(card)))
    )
      return
    setState("historyCovers", cardID, undefined)
    if (props.demo) {
      tokens.set(result.id, (tokens.get(result.id) ?? 0) + 1)
      clearTimeout(timers.get(result.id))
      if (action === "cancel") {
        accept({ ...result, status: "failed", rawStatus: 4, error: "用户取消生成", updatedAt: Date.now() })
        return
      }
      simulate(cardID, card.taskLinks.find((link) => link.generationID === result.id)!.snapshot, result.id)
      return
    }
    const operationID = action === "reboot" ? (previousOperationID ?? crypto.randomUUID()) : undefined
    if (operationID) reboots.set(cardID, operationID)
    operations.start(cardID, action === "cancel" ? "cancelling" : "rebooting")
    writeBackup()
    tokens.set(result.id, (tokens.get(result.id) ?? 0) + 1)
    const token = tokens.get(result.id)
    clearTimeout(timers.get(result.id))
    await request<StudioGenerationResult>(
      `/studio/generations/${encodeURIComponent(result.id)}/${action}${operationID ? `?operationID=${encodeURIComponent(operationID)}` : ""}`,
      "POST",
    )
      .then((next) => {
        if (disposed || tokens.get(result.id) !== token) return
        reboots.delete(cardID)
        accept(next)
        operations.finish(cardID)
        poll(result.id)
        writeBackup()
      })
      .catch((error: unknown) => {
        if (!disposed && tokens.get(result.id) === token) {
          if (error instanceof BoardRequestError && error.status === 400) {
            reboots.delete(cardID)
            operations.finish(cardID)
          } else operations.start(cardID, "unknown")
          writeBackup()
          notify(boardErrorMessage(error))
        }
      })
  }
  function flow(edge: Edge) {
    stopFlow()
    if (panning()) return
    if (!state.document.draftEdges.some((item) => item.id === edge.id)) return
    const view = graph?.findViewByCell(edge)
    if (!view) return
    view.container.classList.add("studio-board-edge-hover")
    edge.attr("line/stroke", "#2f6bff")
    const reset = () => {
      view.container.classList.remove("studio-board-edge-hover")
      const highlighted =
        state.selectedIDs.includes(edge.getSourceCellId()) || state.selectedIDs.includes(edge.getTargetCellId())
      edge.attr("line/stroke", highlighted ? "#2f6bff" : "#C2C2C2")
    }
    stopFlow = reset
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const path = view.container.querySelector<SVGPathElement>("path[data-selector=line], path.connection")
    if (!path) return
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g")
    group.style.pointerEvents = "none"
    const dots = Array.from({ length: 24 }, (_, index) => {
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle")
      dot.setAttribute("r", String(2.3 - index / 35))
      dot.setAttribute("fill", `rgb(${92 + index * 3}, ${110 - index}, 238)`)
      dot.setAttribute("opacity", String((1 - index / 24) * 0.95))
      group.append(dot)
      return dot
    })
    view.container.append(group)
    let animation = 0
    const start = performance.now()
    const draw = (now: number) => {
      if (!path.isConnected) return
      const length = path.getTotalLength()
      const progress = ((now - start) / 1800) % 1
      dots.forEach((dot, index) => {
        const point = path.getPointAtLength(((progress - index / 140 + 1) % 1) * length)
        dot.setAttribute("cx", String(point.x))
        dot.setAttribute("cy", String(point.y))
      })
      animation = requestAnimationFrame(draw)
    }
    animation = requestAnimationFrame(draw)
    stopFlow = () => {
      cancelAnimationFrame(animation)
      group.remove()
      reset()
    }
  }
  onMount(() => {
    graph = new Graph({
      container: canvas,
      autoResize: true,
      scaling: { min: BOARD_MIN_ZOOM, max: BOARD_MAX_ZOOM },
      background: { color: "transparent" },
      grid: { visible: false, size: 1 },
      panning: { enabled: true, eventTypes: ["mouseWheelDown"] },
      mousewheel: { enabled: false },
      interacting: (view) => ({
        edgeMovable: false,
        arrowheadMovable: false,
        nodeMovable: false,
        magnetConnectable: !panning() && !awaitingRecovery(),
      }),
      connecting: {
        allowBlank: true,
        allowLoop: false,
        allowNode: false,
        allowEdge: false,
        allowMulti: true,
        snap: { radius: 24 },
        connector: edgeStyle.connector,
        createEdge: () => new Shape.Edge(edgeStyle),
        validateMagnet: ({ cell, magnet }) => {
          if (panning() || awaitingRecovery() || magnet.closest("[port]")?.getAttribute("port") !== "output") return false
          const card = state.document.cards.find((card) => card.id === cell.id && card.kind === "image")
          return !!card
        },
        validateConnection: ({ sourceCell, targetCell, sourcePort, targetPort }) =>
          !awaitingRecovery() &&
          (!targetCell ||
            !!(
              sourceCell &&
              sourcePort === "output" &&
              targetPort &&
              state.document.cards.some((card) => card.id === targetCell.id && !editingBlocked(card)) &&
              !boardConnectionError(state.document, state.results, sourceCell.id, targetCell.id, targetPort)
            )),
      },
    })
    // World geometry changes independently of viewport transforms. Pan and zoom
    // only move screen anchors; they must not scan or rewrite all group nodes.
    const geometryChanged = ({ node }: { node: Node }) => {
      if (node.getData()?.boardGroup) {
        setState("geometry", (value) => value + 1)
        return
      }
      geometryDirty = true
      groupsDirty = true
      updateAnchor()
    }
    graph.on("node:added", geometryChanged)
    graph.on("node:removed", geometryChanged)
    graph.on("node:change:position", geometryChanged)
    graph.on("node:change:size", geometryChanged)
    graph.on("node:mousedown", ({ node, e }) => {
      if (panning() || e.button !== 0) return
      if (e.target instanceof Element && e.target.closest("button, input, textarea, [contenteditable]")) return
      const group = state.document.groups.find((group) => group.id === node.getData()?.boardGroup)
      if (group) {
        setState({ selectedIDs: [...group.cardIDs], selectedGroupID: group.id, resultsCardID: "" })
      }
      if (
        !group &&
        (state.selectedGroupID || !state.selectedIDs.includes(node.id)) &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey
      )
        select(node.id)
      if (awaitingRecovery() || state.importing || state.pendingImport || state.outpaint?.cardID === node.id) return
      drag = {
        before: boardDocumentSnapshot(state.document),
        id: node.id,
        x: e.clientX,
        y: e.clientY,
        moved: false,
        origin: node.position(),
        positions: state.document.cards
          .filter((card) => state.selectedIDs.includes(card.id))
          .map((card) => ({ id: card.id, ...card.position })),
      }
    })
    graph.on("node:click", ({ node, e }) => {
      if (suppressClick || panning() || e.button !== 0) return
      const group = state.document.groups.find((group) => group.id === node.getData()?.boardGroup)
      if (group) {
        setState({ selectedIDs: [...group.cardIDs], selectedGroupID: group.id, resultsCardID: "" })
        updateAnchor()
        return
      }
      select(node.id, e.shiftKey || e.ctrlKey || e.metaKey)
    })
    graph.on("node:mouseup", () => {
      if (drag && !drag.moved) drag = undefined
    })
    graph.on("node:dblclick", ({ node, e }) => {
      const group = state.document.groups.find((group) => group.id === node.getData()?.boardGroup)
      if (!group || awaitingRecovery() || state.importing || state.pendingImport) return
      e.stopPropagation()
      setState({ renameGroupID: group.id, groupTitle: group.title })
      queueMicrotask(() => board.querySelector<HTMLInputElement>(".studio-board-group-name")?.select())
    })
    graph.on("node:contextmenu", ({ node, e }) => {
      e.preventDefault()
      const group = state.document.groups.find((group) => group.id === node.getData()?.boardGroup)
      if (group) setState({ selectedIDs: [...group.cardIDs], selectedGroupID: group.id })
      if (!group && !state.selectedIDs.includes(node.id)) select(node.id)
      openContext(e.clientX, e.clientY, false)
    })
    graph.on("blank:click", ({ e }) => {
      if (suppressClick || (e && e.button !== 0) || state.marquee || panning()) return
      if (state.context) {
        setState("context", undefined)
        return
      }
      select("")
      setState({ resultsCardID: "", zoomMenu: false })
      closeMenu()
    })
    graph.on("blank:dblclick", ({ e }) => {
      if (panning() || e.button !== 0) return
      select("")
      openMenu(e.clientX, e.clientY)
    })
    graph.on("blank:contextmenu", ({ e }) => {
      e.preventDefault()
      openContext(e.clientX, e.clientY, true)
    })
    const endDrag = () => {
      setState("dropGroupIDs", [])
      setState("draggingCard", false)
      setState("guides", { x: undefined, y: undefined })
    }
    const snapMove = (positions: { id: string; x: number; y: number }[], delta: { x: number; y: number }) => {
      const targets = graph!.getNodes().filter((node) =>
        !node.getData()?.boardGroup && !positions.some((item) => item.id === node.id),
      )
      const matches = positions.flatMap((item) => targets.map((node) => ({
        x: node.position().x,
        y: node.position().y,
        dx: node.position().x - item.x - delta.x,
        dy: node.position().y - item.y - delta.y,
      })))
      const x = matches.filter((item) => Math.abs(item.dx) < 6 / graph!.zoom())
        .sort((a, b) => Math.abs(a.dx) - Math.abs(b.dx))[0]
      const y = matches.filter((item) => Math.abs(item.dy) < 6 / graph!.zoom())
        .sort((a, b) => Math.abs(a.dy) - Math.abs(b.dy))[0]
      const point = graph!.localToClient(x?.x ?? 0, y?.y ?? 0)
      const bounds = board.getBoundingClientRect()
      setState("guides", {
        x: x ? point.x - bounds.left : undefined,
        y: y ? point.y - bounds.top : undefined,
      })
      return { x: delta.x + (x?.dx ?? 0), y: delta.y + (y?.dy ?? 0) }
    }
    graph.on("node:moving", ({ node }) => {
      setState("draggingCard", true)
      if (!drag) {
        const position = node.position()
        const delta = snapMove([{ id: node.id, ...position }], { x: 0, y: 0 })
        node.position(position.x + delta.x, position.y + delta.y)
        if (!node.getData()?.boardGroup) previewGroupDrop([node.id])
        return
      }
      if (drag.id !== node.id) return
      const position = node.position()
      drag.positions
        .filter((item) => item.id !== node.id)
        .forEach((item) => {
          const member = graph!.getCellById(item.id)
          if (member?.isNode())
            member.position(item.x + position.x - drag!.origin.x, item.y + position.y - drag!.origin.y)
        })
      if (!node.getData()?.boardGroup) previewGroupDrop(drag.positions.map((item) => item.id))
      updateAnchor()
    })
    graph.on("node:moved", ({ node }) => {
      if (!drag) {
        change(() => {
          editCard(node.id, { position: node.position() })
          updateGroupMembership([node.id])
        })
        endDrag()
        updateAnchor()
        return
      }
      if (drag.id !== node.id) return
      const current = drag
      drag = undefined
      batch(() => {
        current.positions.forEach((item) => {
          const member = graph!.getCellById(item.id)
          if (member?.isNode()) editCard(item.id, { position: member.position() })
        })
        if (node.getData()?.boardGroup) {
          const box = node.getBBox()
          setState("document", "groups", (group) => `group:${group.id}` === node.id, "bounds", { x: box.x, y: box.y, width: box.width, height: box.height })
        }
        if (!node.getData()?.boardGroup) updateGroupMembership(current.positions.map((item) => item.id))
      })
      const before = current.before
      remember(before)
      suppressClick = true
      setTimeout(() => {
        suppressClick = false
      }, 0)
      endDrag()
      updateAnchor()
    })
    const viewport = () => {
      // Once the user moves the camera, late metadata must not take control back.
      if (state.resultsCardID && !fittingResults) setState("resultsFitLocked", true)
      if (state.marquee) updateMarquee()
      closeMenu()
      setState("context", undefined)
      if (!awaitingRecovery())
        setState("document", "viewport", { x: graph!.translate().tx, y: graph!.translate().ty, zoom: graph!.zoom() })
      updateAnchor()
    }
    graph.on("scale", viewport)
    graph.on("translate", viewport)
    graph.on("resize", updateAnchor)
    graph.on("edge:connected", ({ edge }) => {
      const sourceID = edge.getSourceCellId()
      const targetID = edge.getTargetCellId()
      if (!targetID) {
        finishBlankEdge(edge)
        return
      }
      connect(sourceID, targetID, edge.getTargetPortId() as "reference" | "firstFrame" | "lastFrame", edge)
    })
    // X6 omits edge:connected when the first drag movement already reaches the drop point.
    graph.on("edge:mouseup", ({ edge }) =>
      queueMicrotask(() => {
        if (!disposed && !state.document.draftEdges.some((item) => item.id === edge.id)) finishBlankEdge(edge)
      }),
    )
    graph.on("edge:click", ({ edge, e }) => {
      if (
        panning() ||
        e.button !== 0 ||
        !graph?.findViewByCell(edge)?.container.classList.contains("studio-board-edge-hover")
      )
        return
      removeEdge(edge.id)
    })
    graph.on("edge:mouseenter", ({ edge }) => flow(edge))
    graph.on("edge:mouseleave", () => stopFlow())
    const wheel = (event: WheelEvent) => {
      if (minimapNavigation.drag) {
        event.preventDefault()
        return
      }
      if (
        awaitingRecovery() ||
        state.exiting ||
        state.fullscreenMedia ||
        state.assetsOpen ||
        board.querySelector(".studio-board-results.fullscreen") ||
        inpaintDrawing.state.drawing ||
        outpaintEditor.state.dragging
      )
        return
      const zooming = event.ctrlKey || event.metaKey
      if (zooming ? Math.abs(event.deltaY) < 0.1 : event.deltaX === 0 && event.deltaY === 0) return
      event.preventDefault()
      if (gesture || groupResize) return
      if (zooming) event.stopPropagation()
      closeMenu()
      setState("zoomMenu", false)
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? board.clientHeight : 1)
      if (!zooming) {
        const position = graph!.translate()
        graph!.translate(
          position.tx - event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? board.clientWidth : 1),
          position.ty - delta,
        )
        return
      }
      wheelZoom = boardWheelZoom(wheelZoom ?? graph!.zoom(), delta, 0, board.clientHeight)
      wheelPoint = { x: event.clientX, y: event.clientY }
      if (wheelFrame) return
      wheelFrame = requestAnimationFrame(() => {
        wheelFrame = 0
        const next = wheelZoom ?? graph!.zoom()
        // Without a scroller, X6 expects the zoom center in graph viewport coordinates.
        const center = graph!.clientToGraph(wheelPoint.x, wheelPoint.y)
        graph!.zoomTo(next, { center })
        wheelZoom = undefined
      })
    }
    const surfaceWheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest(".studio-board-results")) {
        if (event.ctrlKey || event.metaKey) event.preventDefault()
        return
      }
      if ((event.ctrlKey || event.metaKey) && Math.abs(event.deltaY) >= 0.1) event.preventDefault()
      if (event.ctrlKey || event.metaKey || (event.target instanceof Element && canvas.contains(event.target)))
        wheel(event)
    }
    board.addEventListener("wheel", surfaceWheel, { passive: false, capture: true })
    const pinch = (event: Event) => {
      if (event.type === "gestureend") {
        event.preventDefault()
        gesture = undefined
        return
      }
      if (!("scale" in event) || typeof event.scale !== "number" || !Number.isFinite(event.scale) || event.scale <= 0)
        return
      event.preventDefault()
      if (
        awaitingRecovery() ||
        !!groupResize ||
        state.exiting ||
        state.fullscreenMedia ||
        state.assetsOpen ||
        board.querySelector(".studio-board-results.fullscreen")
      ) {
        gesture = undefined
        return
      }
      const bounds = board.getBoundingClientRect()
      if (event.type === "gesturestart") {
        cancelAnimationFrame(wheelFrame)
        wheelFrame = 0
        wheelZoom = undefined
        closeMenu()
        gesture = {
          zoom: graph!.zoom(),
          scale: event.scale,
          x: "clientX" in event && typeof event.clientX === "number" ? event.clientX : bounds.left + bounds.width / 2,
          y: "clientY" in event && typeof event.clientY === "number" ? event.clientY : bounds.top + bounds.height / 2,
        }
        return
      }
      if (!gesture) return
      graph!.zoomTo(Math.max(BOARD_MIN_ZOOM, Math.min(BOARD_MAX_ZOOM, (gesture.zoom * event.scale) / gesture.scale)), {
        center: graph!.clientToGraph(gesture.x, gesture.y),
      })
    }
    ;["gesturestart", "gesturechange", "gestureend"].forEach((type) =>
      board.addEventListener(type, pinch, { passive: false }),
    )
    const dismissDropdown = (event: Event) => {
      const target = event.target
      if (
        !state.menuTab ||
        !(target instanceof Element) ||
        dropdown?.contains(target) ||
        (composer?.contains(target) && target.closest(".studio-composer-icon-at")) ||
        Array.from(menuButtons.values()).some((button) => button.contains(target))
      )
        return
      setState("menuTab", "")
    }
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".studio-board-minimap")) return
      const handle = event.target instanceof Element ? event.target.closest<HTMLElement>(".studio-board-group-resize-handle") : undefined
      if (handle) {
        if (event.button !== 0 || panning() || awaitingRecovery() || state.exiting || state.fullscreenMedia || state.assetsOpen || state.undoing || state.importing || state.pendingImport || !graph) return
        const node = graph.getCellById(`group:${state.selectedGroupID}`)
        if (!node?.isNode()) return
        const point = graph.clientToLocal(event.clientX, event.clientY)
        const box = node.getBBox()
        groupResize = { id: state.selectedGroupID, handle: handle.dataset.handle!, x: point.x, y: point.y, bounds: { x: box.x, y: box.y, width: box.width, height: box.height } }
        graph.disablePanning()
        board.focus({ preventScroll: true })
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (state.fullscreenMedia || board.querySelector(".studio-video-player.fullscreen")) return
      dismissDropdown(event)
      if (!(event.target instanceof Element) || !event.target.closest(".studio-board-selection-tools"))
        setState("layoutMenu", false)
      if (event.button === 0 && event.target instanceof Element && !panning() && !awaitingRecovery()) {
        const port = event.target.closest("[port]")
        const id = port?.closest("[data-cell-id]")?.getAttribute("data-cell-id")
        const card = state.document.cards.find((card) => card.id === id)
        const name = port?.getAttribute("port")
        if (
          card &&
          name &&
          !editingBlocked(card) &&
          !(name !== "output" && (card.uploadedImage || card.mediaSource || card.operation))
        ) {
          event.preventDefault()
          event.stopPropagation()
          closeMenu()
          setState("context", undefined)
          linking = {
            id: card.id,
            port: name,
            side: name === "output" ? "right" : "left",
            x: event.clientX,
            y: event.clientY,
            moved: false,
          }
          return
        }
      }
      if (
        event.target instanceof Element &&
        event.target.closest(
          "button, input, textarea, [contenteditable], .studio-board-create-menu, .studio-board-results",
        )
      )
        return
      closeMenu()
      if (!(event.target instanceof Element) || !event.target.closest(".studio-board-graph")) return
      board.focus({ preventScroll: true })
      if (event.button === 1) {
        holdPan("middlePan")
        return
      }
      if (panning() || event.button !== 0 || awaitingRecovery() || event.target.closest(".x6-node, .x6-edge")) return
      graph?.disablePanning()
      const point = graph!.clientToLocal(event.clientX, event.clientY)
      selectionStart = {
        x: point.x,
        y: point.y,
        clientX: event.clientX,
        clientY: event.clientY,
        selectedIDs: event.shiftKey || event.ctrlKey || event.metaKey ? [...state.selectedIDs] : [],
      }
    }
    const move = (event: PointerEvent) => {
      if (groupResize && graph) {
        const node = graph.getCellById(`group:${groupResize.id}`)
        if (!node?.isNode()) return
        const point = graph.clientToLocal(event.clientX, event.clientY)
        const bounds = groupResize.bounds
        const left = groupResize.handle.includes("w") ? Math.min(bounds.x + bounds.width - 64, bounds.x + point.x - groupResize.x) : bounds.x
        const top = groupResize.handle.includes("n") ? Math.min(bounds.y + bounds.height - 64, bounds.y + point.y - groupResize.y) : bounds.y
        const right = groupResize.handle.includes("e") ? Math.max(bounds.x + 64, bounds.x + bounds.width + point.x - groupResize.x) : bounds.x + bounds.width
        const bottom = groupResize.handle.includes("s") ? Math.max(bounds.y + 64, bounds.y + bounds.height + point.y - groupResize.y) : bounds.y + bounds.height
        node.position(left, top)
        node.resize(right - left, bottom - top)
        updateAnchor()
        return
      }
      if (drag && graph) {
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
        drag.moved = true
        setState("draggingCard", true)
        closeMenu()
        const current = drag
        const delta = snapMove(current.positions, {
          x: (event.clientX - current.x) / graph.zoom(),
          y: (event.clientY - current.y) / graph.zoom(),
        })
        current.positions.forEach((item) => {
          const node = graph!.getCellById(item.id)
          if (node?.isNode())
            node.position(
              item.x + delta.x,
              item.y + delta.y,
            )
        })
        const node = graph.getCellById(current.id)
        if (node?.isNode() && node.getData()?.boardGroup)
          node.position(
            current.origin.x + delta.x,
            current.origin.y + delta.y,
          )
        if (!node?.getData()?.boardGroup) previewGroupDrop(current.positions.map((item) => item.id))
        updateAnchor()
        return
      }
      if (linking && graph) {
        if (!linking.moved && Math.hypot(event.clientX - linking.x, event.clientY - linking.y) < 6) return
        linking.moved = true
        const point = graph.clientToLocal(event.clientX, event.clientY)
        if (!linking.edge)
          linking.edge = graph.addEdge({
            ...edgeStyle,
            source: graph.clientToLocal(linking.x, linking.y),
            target: point,
            attrs: {
              line: {
                stroke: "#2f6bff",
                strokeWidth: 1.5,
                strokeDasharray: "6 4",
                sourceMarker: null,
                targetMarker: { name: "circle", r: 5, fill: "white" },
              },
            },
          })
        linking.edge.setTarget(point)
        board
          .querySelectorAll(".studio-board-link-target")
          .forEach((element) => element.classList.remove("studio-board-link-target"))
        const target = linkTarget(event.clientX, event.clientY)
        if (target) {
          const direction = linkDirection(target)
          if (!boardConnectionError(state.document, state.results, direction.sourceID, direction.targetID, direction.role)) {
            const element = graph.findViewByCell(target.id)?.container
            element?.classList.add("studio-board-link-target")
            element
              ?.querySelector(".studio-board-card-title")
              ?.setAttribute("data-link-hint", direction.sourceID === target.id ? "松开后作为输入" : "松开后作为输出")
          }
        }
        return
      }
      if (!selectionStart) return
      selectionStart.clientX = event.clientX
      selectionStart.clientY = event.clientY
      updateMarquee()
    }
    const up = (event: PointerEvent) => {
      if (groupResize) {
        finishGroupResize()
        return
      }
      if (drag && graph) {
        const current = drag
        if (current.moved) {
          const node = graph.getCellById(current.id)
          if (node?.isNode())
            graph.trigger("node:moved", { node, e: event, x: node.position().x, y: node.position().y })
        }
        drag = undefined
      }
      if (linking && graph) {
        const target = linking.moved ? linkTarget(event.clientX, event.clientY) : undefined
        const direction = target && linkDirection(target)
        const link = linking
        linking = undefined
        board
          .querySelectorAll(".studio-board-link-target")
          .forEach((element) => element.classList.remove("studio-board-link-target"))
        suppressClick = true
        setTimeout(() => {
          suppressClick = false
        }, 0)
        if (direction) {
          if (link.edge) graph.removeCell(link.edge)
          connect(direction.sourceID, direction.targetID, direction.role)
          return
        }
        const bounds = board.getBoundingClientRect()
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom ||
          (event.target instanceof Element && event.target.closest(LINK_OVERLAYS))
        ) {
          if (link.edge) graph.removeCell(link.edge)
          return
        }
        const node = graph.getCellById(link.id)
        if (!node?.isNode()) return
        const point = link.moved
          ? { x: event.clientX, y: event.clientY }
          : graph.localToClient(
              link.side === "left" ? node.getBBox().x - 50 / state.zoom : node.getBBox().right + 50 / state.zoom,
              node.getBBox().center.y,
            )
        temporaryEdge =
          link.edge ??
          graph.addEdge({
            ...edgeStyle,
            source: node.getBBox().center,
            target: graph.clientToLocal(point.x, point.y),
            attrs: {
              line: {
                stroke: "#2f6bff",
                strokeWidth: 1.5,
                strokeDasharray: "6 4",
                sourceMarker: null,
                targetMarker: { name: "circle", r: 5, fill: "white" },
              },
            },
          })
        if (!link.edge)
          temporaryEdge.setSource({
            x: link.side === "left" ? node.getBBox().left : node.getBBox().right,
            y: node.getBBox().center.y,
          })
        openMenu(
          point.x,
          point.y,
          link.id,
          temporaryEdge.id,
          link.side,
          link.port === "lastFrame" ? "lastFrame" : link.port === "firstFrame" ? "firstFrame" : undefined,
        )
        return
      }
      endDrag()
      if (event.button === 1) setState("middlePan", false)
      updatePanning()
      if (!selectionStart) return
      const rect = state.marquee
      const bounds = board.getBoundingClientRect()
      if (rect) {
        setState("selectedGroupID", "")
        setState("selectedIDs", [
          ...new Set([
            ...selectionStart.selectedIDs,
            ...graph!
              .getNodes()
              .filter((node) => {
                const box = graph!.localToClient(node.getBBox())
                return (
                  state.document.cards.some((card) => card.id === node.id) &&
                  box.x < bounds.left + rect.x + rect.width &&
                  box.y < bounds.top + rect.y + rect.height &&
                  box.right > bounds.left + rect.x &&
                  box.bottom > bounds.top + rect.y
                )
              })
              .map((node) => node.id),
          ]),
        ])
      }
      selectionStart = undefined
      graph?.enablePanning()
      setTimeout(() => setState("marquee", undefined), 0)
      updateAnchor()
    }
    const cancel = () => {
      finishGroupResize(true)
      gesture = undefined
      if (linking?.edge) graph?.removeCell(linking.edge)
      linking = undefined
      if (drag?.moved && graph) {
        const node = graph.getCellById(drag.id)
        if (node?.isNode())
          graph.trigger("node:moved", {
            node,
            e: new MouseEvent("mouseup"),
            x: node.position().x,
            y: node.position().y,
          })
      }
      drag = undefined
      board
        .querySelectorAll(".studio-board-link-target")
        .forEach((element) => element.classList.remove("studio-board-link-target"))
      // Release X6's mouse-based drag handlers when a pointer gesture is interrupted.
      document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
      endDrag()
      selectionStart = undefined
      setState("middlePan", false)
      setState("spacePan", false)
      setState("marquee", undefined)
      updatePanning()
    }
    const keyup = (event: KeyboardEvent) => {
      if ((event.code !== "Space" && event.key !== " ") || !state.spacePan) return
      if (!state.middlePan) document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
      setState("spacePan", false)
      updatePanning()
    }
    board.addEventListener("pointerdown", down, true)
    board.addEventListener("focusin", dismissDropdown, true)
    document.addEventListener("pointermove", move)
    document.addEventListener("pointerup", up, true)
    document.addEventListener("pointercancel", cancel, true)
    document.addEventListener("keyup", keyup, true)
    window.addEventListener("blur", cancel)
    const observer = new ResizeObserver(() => {
      setState("size", { width: board.clientWidth, height: board.clientHeight })
      updateAnchor()
    })
    observer.observe(board)
    if (!props.demo || initialCard) void initialize()
    board.focus({ preventScroll: true })
    onCleanup(() => {
      finishGroupResize(true)
      disposed = true
      stopFlow()
      observer.disconnect()
      cancelAnimationFrame(frame)
      cancelAnimationFrame(wheelFrame)
      clearTimeout(saveTimer)
      clearTimeout(noticeTimer)
      timers.forEach(clearTimeout)
      board.removeEventListener("wheel", surfaceWheel, true)
      ;["gesturestart", "gesturechange", "gestureend"].forEach((type) => board.removeEventListener(type, pinch))
      board.removeEventListener("pointerdown", down, true)
      board.removeEventListener("focusin", dismissDropdown, true)
      document.removeEventListener("pointermove", move)
      document.removeEventListener("pointerup", up, true)
      document.removeEventListener("pointercancel", cancel, true)
      document.removeEventListener("keyup", keyup, true)
      window.removeEventListener("blur", cancel)
      graph?.dispose()
      roots.forEach((dispose, id) => {
        dispose()
        hosts.delete(id)
      })
      roots.clear()
    })
  })
  createEffect(() => {
    clearTimeout(saveTimer)
    if (awaitingRecovery()) return
    state.document.cards
      .filter((card) => card.kind === "video")
      .forEach((card) => {
        const mode =
          (card.draft.references ?? []).some((reference) =>
            boardReferenceActive(
              card.kind,
              card.draft.settings,
              boardEdgeRole(card.kind, card.draft.settings, { role: reference.role, reference }),
            ),
          ) ||
          card.draft.assets.some((asset) => boardReferenceActive(card.kind, card.draft.settings, asset.role)) ||
          state.document.draftEdges.some(
            (edge) =>
              edge.targetID === card.id &&
              boardReferenceActive(card.kind, card.draft.settings, boardEdgeRole(card.kind, card.draft.settings, edge)),
          )
            ? "first_last_frame"
            : "text"
        if (card.draft.settings.videoMode !== mode) draftSetting(card.id, "videoMode", mode)
      })
    if (state.ready && !state.recovery) writeBackup()
    if (
      !props.demo &&
      state.ready &&
      !awaitingRecovery() &&
      (state.sessionID || state.document.cards.length > 0 || state.document.groups.length > 0) &&
      dirty() &&
      !state.saveError &&
      !state.saving &&
      !operations.busy() &&
      !state.importing &&
      !state.pendingImport
    ) {
      saveTimer = setTimeout(() => {
        void save(false).catch(() => {})
      }, 500)
    }
  })
  createEffect(() => {
    if (state.menuTab === "references" && !showMentionEntry()) {
      setState("menuTab", "")
      return
    }
    if (!state.menuTab || !selected()) return
    queueMicrotask(updateDropdown)
    const observer = new ResizeObserver(updateDropdown)
    if (dropdown) observer.observe(dropdown)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    state.document.cards.forEach((card) => {
      if (card.draft.styleTemplate && !(card.regeneration && !card.taskLinks.length) && !editingBlocked(card) && !boardReferencesPending(state.document, card, state.results)) {
        const content = (() => {
          try {
            return boardTemplateContent(card.draft.styleTemplate!, boardReferences(state.document, card.id, state.results))
          } catch {
            // Keep malformed historical ranges editable, as for ordinary card prompts.
            return
          }
        })()
        if (!content) return
        if (JSON.stringify(content.input) !== JSON.stringify(card.draft.styleTemplate.input) || (["custom", "mainPrompt", "extraPrompt"] as const).some((field) => JSON.stringify(content.mentions[field] ?? []) !== JSON.stringify(card.draft.styleTemplate!.mentions?.[field] ?? []))) {
          setState("document", "cards", (item) => item.id === card.id, "draft", "styleTemplate", { input: content.input, mentions: content.mentions })
          setState("document", "cards", (item) => item.id === card.id, "draft", { prompt: content.input.custom, mentions: content.mentions.custom })
        }
      }
      // Own reference normalization here, including cards without an open editor.
      if (card.kind !== "image" || card.draft.styleTemplate || editingBlocked(card) || (!card.draft.mentions && !card.draft.prompt.includes("@")))
        return
      const refs = boardReferences(state.document, card.id, state.results)
      if (
        (!card.draft.mentions &&
          Array.from(card.draft.prompt.matchAll(/@参考图(\d+)(?!\d|\u200B)/g)).some(
            (match) => !refs[Number(match[1]) - 1],
          )) ||
        boardReferencesPending(state.document, card, state.results)
      )
        return
      const value = (() => {
        try {
          return boardPrompt(card.draft, refs)
        } catch {
          // Keep invalid historical input available for correction and submission feedback.
          return
        }
      })()
      if (!value) return
      if (value.prompt === card.draft.prompt && JSON.stringify(value.mentions) === JSON.stringify(card.draft.mentions))
        return
      setState("document", "cards", (item) => item.id === card.id, "draft", value)
    })
  })
  createEffect(() => updatePorts())
  createEffect(() => {
    const id = state.sessionID
    if (id) props.onBusy?.(id, busy())
  })
  const latestSuccess = createMemo(
    () =>
      Object.values(state.results)
        .filter((result) => result.status === "succeeded" && result.images.length)
        .sort(
          (a, b) => (b.completedAt ?? b.updatedAt ?? b.createdAt) - (a.completedAt ?? a.updatedAt ?? a.createdAt),
        )[0],
  )
  createEffect(() => {
    if (!props.onBoardThumbnail || !state.sessionID || !state.ready || awaitingRecovery()) return
    const cover = selectBoardThumbnail(state.document, (id) => state.results[id])
    const sessionID = state.sessionID
    untrack(() => props.onBoardThumbnail?.(sessionID, cover))
  })
  createEffect(() => {
    const cover = state.document.canvasCover
    if (!state.sessionID) return
    const card = cover && state.document.cards.find((card) => card.id === cover.cardID)
    const media =
      card &&
      cover &&
      boardMedia(card, state.results).find(
        (ref) => ref.generationID === cover.generationID && ref.mediaID === cover.mediaID,
      )?.media
    if (!cover || media) props.onCanvasCover?.(state.sessionID, media)
  })
  createEffect(() => {
    const result = latestSuccess()
    if (state.sessionID && result && !state.document.canvasCover) props.onThumbnail?.(state.sessionID, result)
  })

  return (
    <div
      ref={board}
      inert={state.exiting || state.undoing}
      class="studio-board"
      data-tool={panning() ? "pan" : "select"}
      data-grabbing={state.middlePan ? "" : undefined}
      data-dragging={state.draggingCard ? "" : undefined}
      tabindex={-1}
      aria-label="Studio 画布"
      onKeyDown={(event) => {
        if (state.undoing) return
        if (state.fullscreenMedia || board.querySelector(".studio-video-player.fullscreen")) return
        if (state.assetsOpen) {
          if (event.key === "Escape") setState("assetsOpen", false)
          return
        }
        if (awaitingRecovery()) return
        if (event.key === "Escape" && state.menuTab) {
          setState("menuTab", "")
          event.stopPropagation()
          return
        }
        if (
          event.isComposing ||
          (event.target instanceof Element &&
            event.target.closest(
              "textarea, input, select, [contenteditable]:not([contenteditable=false]), [role=textbox]",
            ))
        )
          return
        if (event.key === "Escape") {
          if (state.toolMenu) {
            setState("toolMenu", false)
            return
          }
          if (state.context) {
            setState("context", undefined)
            return
          }
          changeTool(state.tool)
          setState("resultsCardID", "")
          select("")
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey) {
          const key = event.key.toLowerCase()
          if (["c", "v", "z"].includes(key)) {
            event.preventDefault()
            event.stopPropagation()
            if (key === "c") copySelection()
            if (key === "v") paste()
            if (key === "z" && !event.shiftKey) void undo()
            return
          }
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && ["+", "=", "-"].includes(event.key)) {
          event.preventDefault()
          event.stopPropagation()
          changeZoom(event.key === "-" ? "out" : "in")
          return
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.code === "Space" || event.key === " ")) {
          if (event.target instanceof Element && event.target.closest("button, video, [role=menu]")) return
          event.preventDefault()
          holdPan("spacePan")
          return
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          if (panning()) return
          event.preventDefault()
          deleteSelection()
        }
      }}
    >
      <div ref={canvas} class="studio-board-graph" />
      <Show when={state.selectedGroupID && !panning() && !awaitingRecovery()}>
        <div
          class="studio-board-group-resize"
          style={{ left: `${groupFrame().left}px`, top: `${groupFrame().top}px`, width: `${groupFrame().width}px`, height: `${groupFrame().height}px` }}
        >
          <For each={[
            { handle: "nw", label: "左上角" }, { handle: "ne", label: "右上角" },
            { handle: "sw", label: "左下角" }, { handle: "se", label: "右下角" },
            { handle: "n", label: "上边界" }, { handle: "e", label: "右边界" },
            { handle: "s", label: "下边界" }, { handle: "w", label: "左边界" },
          ]}>
            {(item) => <button type="button" class="studio-board-group-resize-handle" data-handle={item.handle} aria-label={`调整编组${item.label}`} />}
          </For>
        </div>
      </Show>
      <Show when={state.selectedIDs.length > 1 && !state.selectedGroupID}>
        <div
          class="studio-board-selection-box"
          style={{
            left: `${selectionRect().left}px`,
            top: `${selectionRect().top}px`,
            width: `${selectionRect().width}px`,
            height: `${selectionRect().height}px`,
          }}
        />
      </Show>
      <Show when={state.selectedIDs.length > 1 || state.selectedGroupID}>
        <div
          class="studio-board-selection-tools"
          role="toolbar"
          aria-label="选区操作"
          style={{ left: `${selectionAnchor().left}px`, top: `${selectionAnchor().top}px` }}
        >
          <button
            type="button"
            disabled={awaitingRecovery() || (!state.selectedGroupID && !canGroupSelection())}
            onClick={() => (state.selectedGroupID ? ungroup() : groupSelection())}
          >
            <img src="/studio/board-selection-group.svg" width={20} height={20} alt="" draggable={false} />
            {state.selectedGroupID ? "解除编组" : "创建编组"}
          </button>
          <span role="separator" />
          <button
            type="button"
            disabled={awaitingRecovery() || !selectionImages().length}
            onClick={() => addCard("image", "selection")}
          >
            <img class="studio-board-tool-icon" src="/studio/board-tool-image.svg" alt="" draggable={false} />
            图片生成
          </button>
          <Show when={showSelectionVideo()}>
            <span role="separator" />
            <button
              type="button"
              disabled={awaitingRecovery() || !selectionImages().length}
              onClick={() => addCard("video", "selection")}
            >
              <img class="studio-board-tool-icon" src="/studio/board-tool-video.svg" alt="" draggable={false} />
              视频生成
            </button>
          </Show>
          <span role="separator" />
          <button
            type="button"
            aria-haspopup="menu"
            disabled={awaitingRecovery() || !canArrangeSelection()}
            aria-expanded={state.layoutMenu}
            onClick={() => {
              setState("layoutMenu", (value) => !value)
              if (state.layoutMenu)
                queueMicrotask(() =>
                  board.querySelector<HTMLButtonElement>(".studio-board-layout-menu button")?.focus(),
                )
            }}
          >
            <img src="/studio/board-selection-arrange.svg" width={20} height={20} alt="" draggable={false} />
            <span>整理</span>
          </button>
          <Show when={state.layoutMenu}>
            <div
              class="studio-board-layout-menu"
              role="menu"
              aria-label="整理选区"
              onKeyDown={(event) => menuKeydown(event, event.currentTarget, () => setState("layoutMenu", false))}
            >
              <button type="button" role="menuitem" disabled={awaitingRecovery() || !canArrangeSelection()} onClick={() => arrange("horizontal")}>
                <img src="/studio/board-arrange-horizontal.svg" width={20} height={20} alt="" draggable={false} />
                水平排列
              </button>
              <button type="button" role="menuitem" disabled={awaitingRecovery() || !canArrangeSelection()} onClick={() => arrange("vertical")}>
                <img src="/studio/board-arrange-vertical.svg" width={20} height={20} alt="" draggable={false} />
                垂直排列
              </button>
            </div>
          </Show>
        </div>
      </Show>
      <Show when={state.renameGroupID}>
        <input
          class="studio-board-group-name"
          aria-label="编组名称"
          maxlength={BOARD_TITLE_LIMIT}
          value={state.groupTitle}
          style={{
            left: `${groupNameAnchor().left}px`,
            top: `${groupNameAnchor().top}px`,
            transform: `scale(${state.zoom})`,
            "transform-origin": "top left",
          }}
          onInput={(event) => setState("groupTitle", event.currentTarget.value)}
          onBlur={() => {
            if (!state.renameGroupID) return
            const title = state.groupTitle.trim().slice(0, BOARD_TITLE_LIMIT)
            if (title)
              change(() => setState("document", "groups", (group) => group.id === state.renameGroupID, "title", title))
            setState("renameGroupID", "")
          }}
          onKeyDown={(event) => {
            if (event.isComposing) return
            if (event.key === "Enter") event.currentTarget.blur()
            if (event.key === "Escape") {
              event.stopPropagation()
              setState("renameGroupID", "")
            }
          }}
        />
      </Show>
      <Show when={state.context}>
        {(context) => (
          <div
            class="studio-board-context"
            role="menu"
            aria-label="画布操作"
            style={{ left: `${context().x}px`, top: `${context().y}px` }}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
              event.preventDefault()
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
              )
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
              buttons[
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? buttons.length - 1
                    : (index + (event.key === "ArrowUp" ? buttons.length - 1 : 1)) % buttons.length
              ]?.focus()
            }}
          >
            <For
              each={[
                { label: "复制", shortcut: `${modifier}C`, disabled: !state.selectedIDs.length && !state.selectedGroupID, action: copySelection },
                {
                  label: "粘贴",
                  shortcut: `${modifier}V`,
                  disabled: !clipboard,
                  action: () => paste(context().blank ? context().point : undefined),
                },
                {
                  label: "设置为封面",
                  shortcut: "",
                  divider: true,
                  disabled:
                    !selected() || selected()?.kind !== "image" || !boardDisplayedMedia(selected()!, state.results),
                  action: setCanvasCover,
                },
                {
                  label: "下载",
                  shortcut: "",
                  disabled: !state.selectedIDs.some((id) => {
                    const card = state.document.cards.find((card) => card.id === id)
                    return card && boardDisplayedMedia(card, state.results)
                  }),
                  action: () => void downloadSelection(),
                },
                {
                  label: "撤销",
                  shortcut: `${modifier}Z`,
                  divider: true,
                  disabled: !state.historyCount || busy() || state.undoing,
                  action: () => void undo(),
                },
                {
                  label: "删除",
                  shortcut: "⌫",
                  disabled: (!state.selectedIDs.length && !state.selectedGroupID) || state.undoing,
                  action: deleteSelection,
                },
              ]}
            >
              {(item) => (
                <>
                  <Show when={item.divider}>
                    <hr />
                  </Show>
                  <button
                    type="button"
                    role="menuitem"
                    classList={{ danger: item.label === "删除" }}
                    disabled={item.disabled || awaitingRecovery()}
                    onClick={item.action}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path
                        d={
                          item.label === "复制"
                            ? "M8 8h12v12H8z M4 16V4h12"
                            : item.label === "粘贴"
                              ? "M8 5H5v16h14V5h-3 M8 3h8v5H8z"
                              : item.label === "设置为封面"
                                ? "M3 4h18v16H3z M3 16l6-6 5 5 3-3 4 4"
                                : item.label === "下载"
                                  ? "M12 3v13 M7 11l5 5 5-5 M4 20h16"
                                  : item.label === "撤销"
                                    ? "M8 4L3 9l5 5 M3 9h10a7 7 0 017 7v3"
                                    : "M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13"
                        }
                      />
                    </svg>
                    <span>{item.label}</span>
                    <kbd>{item.shortcut}</kbd>
                  </button>
                </>
              )}
            </For>
          </div>
        )}
      </Show>
      <header class="studio-board-header">
        <StudioBoardHeader
          title={props.title ?? (props.demo ? "演示画布" : "未命名画布")}
          sessionID={state.sessionID}
          status={
            state.saveError ||
            (state.uploadingImages
              ? "上传中…"
              : state.saving
                ? "保存中…"
                : state.sessionID
                  ? dirty()
                    ? "未保存"
                    : "已保存"
                  : "尚未保存")
          }
          pending={dirty() || state.uploadingImages || state.saving || !state.sessionID}
          failed={!!state.saveError}
          disabled={state.exiting}
          thumbnails={props.thumbnails}
          mediaURL={mediaURL}
          loadSessions={props.loadSessions}
          loadThumbnails={props.loadThumbnails}
          onSelect={
            !props.demo && props.onSelectSession
              ? (id) => {
                  if (id === state.sessionID && id) return
                  leave(() => props.onSelectSession?.(id))
                }
              : undefined
          }
          onRename={rename}
          onExit={() => leave(props.onExit)}
          onSave={() => void save().catch(() => {})}
        />
        <div class="studio-board-save" classList={{ "has-error": !!state.saveError }}>
          <span>
            {props.demo
              ? "模拟生成 · 退出或刷新后不保留内容"
              : state.saveError ||
                (state.uploadingImages
                  ? "上传中…"
                  : state.saving
                    ? "保存中…"
                    : state.sessionID
                      ? dirty()
                        ? "未保存"
                        : "已保存"
                      : "尚未保存")}
          </span>
          <Show when={!props.demo}>
            <button
              type="button"
              disabled={!state.ready || awaitingRecovery() || state.saving || busy()}
              onClick={() => void save().catch(() => {})}
            >
              {state.saveError ? "重试保存" : "保存"}
            </button>
          </Show>
          <Show
            when={
              state.saveError ||
              Object.values(operations.state).some((operation) => operation === "unknown" || operation === "rebooting")
            }
          >
            <button
              type="button"
              onClick={() => {
                void reload(true)
              }}
            >
              重新加载
            </button>
          </Show>
        </div>
      </header>
      <Show when={state.pendingImport}>
        <div class="studio-board-recovery" role="status">
          素材导入结果尚未确认，核对前已暂停编辑和保存
          <button type="button" disabled={state.importing || awaitingRecovery()} onClick={reconcileImport}>
            核对导入结果
          </button>
        </div>
      </Show>
      <Show when={selected()?.continuation && !editingBlocked(selected()!)}>
        <div class="studio-board-recovery" role="status">
          此素材保留了旧版续创草稿，可恢复为独立的生成卡片
          <button type="button" disabled={busy() || !!state.saveError} onClick={restoreContinuation}>
            恢复历史续创草稿
          </button>
        </div>
      </Show>
      <Show when={state.recovery && state.ready && !state.loading && !state.error}>
        <div class="studio-board-recovery" role="status">
          发现本地未保存的修改，恢复输入与布局时保留服务端任务结果
          <button
            type="button"
            onClick={() => {
              const document = boardDocumentSnapshot(JSON.parse(state.recovery))
              const recovered = normalizeBoardDraft(recoverBoardDraft(state.document, document))
              clearLegacyHistory(document, recovered)
              setState("document", recovered)
              setState("recovery", "")
              rebuild()
            }}
          >
            恢复草稿
          </button>
          <button type="button" onClick={() => setState("recovery", "")}>
            保留服务端版本
          </button>
        </div>
      </Show>
      <Show when={state.initializing || state.loading || state.error}>
        <div class="studio-board-loading" role="status">
          {state.error || "正在加载画板…"}
          <Show when={state.error}>
            <button type="button" onClick={() => void (state.ready ? reload() : initialize())}>
              重试
            </button>
          </Show>
        </div>
      </Show>
      <StudioBoardTools
        tool={panning() ? "pan" : "select"}
        open={state.toolMenu}
        disabled={
          !state.ready || awaitingRecovery() || state.uploadingImages || state.importing || !!state.pendingImport
        }
        uploadDisabled={busy() || state.exiting || !!state.saveError}
        onUpload={pickBoardUpload}
        onAssets={() => void openAssetLibrary()}
        onToggle={() => {
          closeMenu()
          setState("menuTab", "")
          setState("toolMenu", (open) => !open)
        }}
        videoDisabled={!!props.demo || !studioPermissionState.video}
        videoHint={
          props.demo ? "演示模式暂不支持视频" : !studioPermissionState.video ? "暂无视频生成权限" : "新建视频卡片"
        }
        onSelect={changeTool}
        onImage={() => addCard()}
        onVideo={() => addCard("video")}
      />
      <Show when={!state.initializing && !state.loading && !state.error && !state.document.cards.length && !state.document.groups.length}>
        <div class="studio-board-empty">
          <img src="/studio/board-empty-create.svg" width={24} height={24} alt="" draggable={false} />
          <span>双击画布开启创作</span>
        </div>
      </Show>
      <Show when={state.menu}>
        {(menu) => (
          <div
            class="studio-board-create-menu"
            role="menu"
            aria-label="添加节点"
            style={{ left: `${menu().x}px`, top: `${menu().y}px` }}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => menuKeydown(event, event.currentTarget, closeMenu)}
          >
            <div class="studio-board-create-menu-title" role="presentation">
              添加节点
            </div>
            <button type="button" role="menuitem" onClick={() => addCard("image", "menu")}>
              <span class="studio-board-create-menu-icon" aria-hidden="true">
                <img src="/studio/board-tool-image.svg" alt="" draggable={false} />
              </span>
              图片生成
            </button>
            <Show when={!props.demo && studioPermissionState.video && !(menu().sourceID && menu().side === "left")}>
              <button type="button" role="menuitem" onClick={() => addCard("video", "menu")}>
                <span class="studio-board-create-menu-icon" aria-hidden="true">
                  <img src="/studio/board-tool-video.svg" alt="" draggable={false} />
                </span>
                视频生成
              </button>
            </Show>
            <Show when={!menu().sourceID}>
              <div class="studio-board-create-menu-title">添加素材</div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  uploadPoint = menu().point
                  pickBoardUpload()
                }}
              >
                <span class="studio-board-create-menu-icon" aria-hidden="true">
                  <img src="/studio/board-tool-upload.svg" alt="" />
                </span>
                本地上传
              </button>
              <button type="button" role="menuitem" onClick={() => void openAssetLibrary(menu().point)}>
                <span class="studio-board-create-menu-icon" aria-hidden="true">
                  <img src="/studio/board-tool-assets.svg" alt="" />
                </span>
                资产库
              </button>
            </Show>
            <div class="studio-board-create-menu-end" aria-hidden="true" />
          </div>
        )}
      </Show>
      <Show when={selected()}>
        {(card) => (
          <Show
            when={
              !locked(card()) &&
              (!boardFailed(current(card())) ||
                historyCover(card()) ||
                state.suppressedFailureIDs.includes(card().currentGenerationID ?? "")) &&
              boardMedia(card(), state.results).length > 0
            }
          >
            <StudioBoardMediaToolbar
              kind={card().kind}
              anchor={state.mediaToolbarAnchor}
              hidden={state.draggingCard || !!state.resultsCardID}
              onDownload={() => void downloadMedia(card())}
              regenerateBlocked={
                !!card().uploadedImage ||
                !!card().mediaSource ||
                generationBlocked(card()) ||
                !!state.saveError ||
                !card().taskLinks.some((link) => link.generationID === boardCardMediaRef(card())?.generationID)
              }
              onRegenerate={() => regenerate(card())}
              videoActive={state.video?.cardID === card().id}
              videoBlocked={
                !!props.demo ||
                generationBlocked(card()) ||
                !!state.saveError ||
                studioPermissionState.status !== "ready" ||
                !studioPermissionState.video
              }
              onVideo={toggleVideo}
              upscaleActive={state.upscaleCardID === card().id}
              upscaleBlocked={editingBlocked(card())}
              onUpscale={toggleUpscale}
              cutoutActive={state.cutoutCardID === card().id}
              cutoutBlocked={generationBlocked(card()) || !!state.saveError}
              onCutout={() => generateDerived("image.cutout")}
              inpaintActive={state.inpaint?.cardID === card().id}
              inpaintBlocked={generationBlocked(card()) || !!state.saveError}
              onInpaint={toggleInpaint}
              outpaintActive={state.outpaint?.cardID === card().id}
              outpaintBlocked={generationBlocked(card()) || !!state.saveError}
              onOutpaint={toggleOutpaint}
            />
          </Show>
        )}
      </Show>
      <Show when={selected() && state.upscaleCardID === selected()!.id}>
        <StudioBoardUpscale
          anchor={state.anchor}
          mode={state.upscaleMode}
          hidden={state.draggingCard}
          blocked={generationBlocked(selected()) || !!state.saveError}
          preparing={state.derivedPreparing}
          onMode={(mode) => setState("upscaleMode", mode)}
          onGenerate={() => generateDerived("image.upscale")}
        />
      </Show>
      <Show when={selected() && state.inpaint?.cardID === selected()!.id}>
        <StudioBoardInpaint
          anchor={state.inpaintAnchor}
          drawing={inpaintDrawing}
          mode={state.inpaintMode}
          brushSize={state.inpaintBrush}
          prompt={state.inpaintPrompt}
          hidden={state.draggingCard}
          blocked={generationBlocked(selected()) || !!state.saveError}
          preparing={state.derivedPreparing}
          error={state.inpaintError}
          onMode={(mode) => setState("inpaintMode", mode)}
          onBrush={(size) => setState("inpaintBrush", size)}
          onPrompt={(prompt) => setState("inpaintPrompt", prompt)}
          onCancel={() => setState("inpaint", undefined)}
          onGenerate={generateInpaint}
        />
      </Show>
      <Show when={state.video} keyed>
        {(video) => (
          <StudioBoardVideo
            audioBadge={props.audioBadge}
            source={video.source}
            settings={recentSettings.read("video", studioPermissionState.seedream)}
            anchor={state.anchor}
            hidden={state.draggingCard}
            blocked={generationBlocked(selected()) || !!state.saveError}
            canGenerate={studioPermissionState.status === "ready" && studioPermissionState.video}
            bounds={() => board}
            mediaURL={mediaURL}
            onUpload={uploadVideoFiles}
            onGenerate={generateVideo}
            onError={(message) => showFloatingNotice("info", message)}
            onRetryPermission={props.onRetryPermission}
          />
        )}
      </Show>
      <Show when={selected() && state.outpaint?.cardID === selected()!.id}>
        <StudioBoardOutpaint
          anchor={state.outpaintAnchor}
          editor={outpaintEditor}
          prompt={state.outpaintPrompt}
          hidden={state.draggingCard}
          blocked={generationBlocked(selected()) || !!state.saveError}
          preparing={state.derivedPreparing}
          error={state.outpaintError}
          onPrompt={(prompt) => setState("outpaintPrompt", prompt)}
          onCancel={() => setState("outpaint", undefined)}
          onGenerate={generateOutpaint}
        />
      </Show>
      <Show
        when={
          selected() &&
          !selected()!.uploadedImage &&
          !selected()!.mediaSource &&
          !selected()!.operation &&
          state.upscaleCardID !== selected()!.id &&
          state.cutoutCardID !== selected()!.id &&
          state.inpaint?.cardID !== selected()!.id &&
          state.outpaint?.cardID !== selected()!.id &&
          state.video?.cardID !== selected()!.id
            ? selected()
            : undefined
        }
        keyed
      >
        {(card) => (
          <StudioBoardComposer
            audioBadge={props.audioBadge}
            card={card}
            onListStyleTemplates={props.onListStyleTemplates}
            styleTemplateListRevision={props.styleTemplateListRevision}
            onSelectStyleTemplate={(template) => {
              if (editingBlocked(card)) return
              const model = styleTemplateTargetModel(!!props.demo || studioPermissionState.seedream, card.draft.settings.styleModel)
              if (!model) { notify("当前模型已下架不可用，请选择其他模型。"); return }
              applyDraftChange(changeBoardTemplate(state.document, card.id, references(), StudioTemplateDefinition.parse(template), model), card.id)
            }}
            onClearStyleTemplate={() => {
              if (editingBlocked(card)) return
              applyDraftChange(changeBoardTemplate(state.document, card.id, references()), card.id)
            }}
            onTemplateInput={(field, value, mentions) => {
              if (editingBlocked(card) || !card.draft.styleTemplate) return
              batch(() => {
                setState("document", "cards", (item) => item.id === card.id, "draft", "styleTemplate", "input", field, value)
                setState("document", "cards", (item) => item.id === card.id, "draft", "styleTemplate", "mentions", (current) => ({ ...current, [field]: mentions }))
                if (field === "custom") setState("document", "cards", (item) => item.id === card.id, "draft", { prompt: value, mentions })
              })
            }}
            onTemplateDescription={(field, value) => {
              const usage = card.draft.styleTemplate
              if (editingBlocked(card) || usage?.definition.template_type !== "extract_style") return
              const original = usage.definition.style_description
              setState("document", "cards", (item) => item.id === card.id, "draft", "styleTemplate", "descriptionDraft", (current) => ({
                ...(current ?? original),
                [field]: value ?? original[field] ?? "",
              }))
            }}
            document={state.document}
            references={references()}
            referencesPending={boardReferencesPending(state.document, card, state.results)}
            referenceCapacityWarning={referenceCapacityWarning(card)}
            anchor={state.anchor}
            hidden={state.draggingCard || state.resultsCardID === card.id}
            blocked={editingBlocked(card)}
            canGenerate={
              !generationBlocked(card) &&
              state.ready &&
              !awaitingRecovery() &&
              !state.saveError &&
              !referenceWarning(card) &&
              (boardReferencesPending(state.document, card, state.results) || boardVideoInputReady(card, references()))
            }
            menusBlocked={awaitingRecovery()}
            menuTab={state.menuTab}
            showMentionEntry={showMentionEntry()}
            demo={props.demo}
            mediaURL={mediaURL}
            elements={{
              composer: (element) => {
                composer = element
                updateAnchor()
              },
              uploadInput: (element) => {
                uploadInput = element
              },
              dropdown: (element) => {
                dropdown = element
              },
              menuButton: (tab, element) => menuButtons.set(tab, element),
            }}
            onUpload={(files) => void upload(files)}
            onDropUpload={(files, role) => {
              uploadRole = role
              uploadCardID = card.id
              void upload(files)
            }}
            onPickUpload={pickUpload}
            onSwapFrames={() => swapVideoFrames(card)}
            onRemovePendingReference={(id) => {
              const edge = state.document.draftEdges.find((edge) => edge.id === id)
              if (!edge) return
              removeEdges(state.document.draftEdges.filter((item) => item.targetID === card.id && item.sourceID === edge.sourceID &&
                item.purpose !== "derivation" && !item.reference &&
                boardEdgeRole(card.kind, card.draft.settings, item) === boardEdgeRole(card.kind, card.draft.settings, edge)).map((item) => item.id))
            }}
            onRemoveReference={(reference) => {
              if (editingBlocked(card)) return
              change(() => {
                removeEdges(state.document.draftEdges.filter((item) => {
                  if (item.targetID !== card.id || item.sourceID !== reference.sourceID || item.purpose === "derivation" ||
                    boardEdgeRole(card.kind, card.draft.settings, item) !== reference.role) return false
                  const source = state.document.cards.find((card) => card.id === item.sourceID)
                  const media = item.reference ?? (source && boardCardMediaRef(source))
                  return media?.generationID === reference.generationID && media.mediaID === reference.mediaID
                }).map((item) => item.id), false)
                setState(
                  "document",
                  "cards",
                  (item) => item.id === card.id,
                  "draft",
                  "references",
                  (items) =>
                    items?.filter(
                      (item) =>
                        item.sourceID !== reference.sourceID ||
                        item.generationID !== reference.generationID ||
                        item.mediaID !== reference.mediaID ||
                        boardEdgeRole(card.kind, card.draft.settings, { role: item.role, reference: item }) !==
                          reference.role,
                    ),
                )
                if (reference.sourceID.startsWith("upload:"))
                  setState(
                    "document",
                    "cards",
                    (item) => item.id === card.id,
                    "draft",
                    "assets",
                    (assets) => assets.filter((asset) => asset.id !== reference.mediaID),
                  )
              })
            }}
            onPrompt={(value, mentions) => {
              if (!editingBlocked(card))
                setState("document", "cards", (item) => item.id === card.id, "draft", { prompt: value, mentions })
            }}
            onMenuTab={(tab) => setState("menuTab", tab)}
            onStyleModel={(value) => {
              if (editingBlocked(card)) return
              applyDraftChange(changeBoardTemplate(state.document, card.id, references(), undefined, value), card.id)
            }}
            onSetting={(key, value) => draftSetting(card.id, key, value)}
            onGenerate={() => void generate()}
            onRetryPermission={props.onRetryPermission}
          />
        )}
      </Show>
      <Show when={state.resultsDisplayID}>
        {(id) => {
          const card = () => state.document.cards.find((item) => item.id === id())
          return (
            <Show when={card()}>
              {(item) => (
                <StudioBoardResults
                  card={item()}
                  results={state.results}
                  blocked={awaitingRecovery()}
                  anchor={state.resultsAnchor}
                  zoom={state.zoom}
                  closing={state.resultsCardID !== item().id}
                  onSize={fitResults}
                  onWidth={(width) => {
                    if (state.resultsWidth === width) return
                    setState("resultsWidth", width)
                    updateAnchor()
                  }}
                  onAdd={(refs) => addResults(item(), refs)}
                  onDownload={(refs) => {
                    void downloadSelection(
                      refs.map((ref) => ({
                        ...newBoardCard(crypto.randomUUID(), item().kind),
                        mediaSource: {
                          sourceID: item().id,
                          generationID: ref.generationID,
                          mediaID: ref.mediaID,
                          title: item().title,
                          image: ref.media.remoteUrl ?? ref.media.url,
                          role: "reference",
                        },
                      })),
                    )
                  }}
                  mediaURL={mediaURL}
                  onClose={() => setState("resultsCardID", "")}
                  onInspect={(generationID) => setState("inspectGenerationID", generationID)}
                  onPreview={(media) => {
                    board.querySelectorAll("video").forEach((video) => video.pause())
                    setState("fullscreenMedia", media)
                  }}
                  onCover={(cover) => {
                    if (awaitingRecovery()) return
                    setState(
                      "historyCovers",
                      item().id,
                      !locked(item()) && (boardFailed(current(item())) || state.submissionErrors[item().id])
                        ? { generationID: item().currentGenerationID, cover }
                        : undefined,
                    )
                    change(() => editCard(item().id, { cover, preview: cover }))
                    void writeBackup()
                  }}
                />
              )}
            </Show>
          )
        }}
      </Show>
      <Show when={state.assetsOpen}>
        <div
          class="studio-board-assets-overlay"
          onClick={(event) => {
            if (event.target === event.currentTarget) setState("assetsOpen", false)
          }}
        >
          <section
            ref={assetsPanel}
            tabindex={-1}
            class="studio-board-assets"
            role="dialog"
            aria-modal="true"
            aria-label="资产库"
          >
            <header>
              <strong>资产库</strong>
              <span>从最近生成的图片中添加素材</span>
              <button type="button" aria-label="关闭资产库" onClick={() => setState("assetsOpen", false)}>
                ×
              </button>
            </header>
            <ScrollView
              class="studio-board-assets-scroll"
              viewportRef={(el) => (assetsViewport = el)}
              onScroll={maybeLoadMoreAssets}
            >
              <div class="studio-board-assets-grid">
                <For each={state.assets}>
                  {(item) => (
                    <button
                      type="button"
                      disabled={state.assetsLoading || busy()}
                      aria-label="添加素材图片"
                      onClick={() => void importAsset(item)}
                    >
                      <img src={mediaURL(item.thumbnailUrl ?? item.url)} alt="素材图片" loading="lazy" />
                    </button>
                  )}
                </For>
              </div>
              <Show when={state.assetsLoading || state.assetsLoadingMore}>
                <p role="status">正在加载素材…</p>
              </Show>
              <Show when={!state.assetsLoading && !state.assetsCursor && !state.assets.length && !state.assetsError}>
                <p>暂无图片素材，可通过本地上传添加。</p>
              </Show>
              <Show when={state.assetsError}>
                <p role="alert">
                  {state.assetsError}{" "}
                  <button type="button" onClick={() => void openAssetLibrary(undefined, !!state.assetsCursor)}>
                    重试
                  </button>
                </p>
              </Show>
            </ScrollView>
          </section>
        </div>
      </Show>
      <Show when={state.fullscreenMedia} keyed>
        {(media) => (
          <Show
            when={media.kind === "video"}
            fallback={
              <StudioFullscreenImage
                src={mediaURL(originalMediaSrc(media)) ?? ""}
                mount={() => board}
                onClose={() => setState("fullscreenMedia", undefined)}
              />
            }
          >
            <StudioVideoPlayer
              src={mediaURL(originalMediaSrc(media)) ?? ""}
              poster={mediaURL(media.thumbnailUrl)}
              mount={() => board}
              inline
              initialFullscreen
              onExitFullscreen={() => setState("fullscreenMedia", undefined)}
            />
          </Show>
        )}
      </Show>
      <Show when={state.marquee}>
        {(rect) => (
          <div
            class="studio-board-marquee"
            style={{
              left: `${rect().x}px`,
              top: `${rect().y}px`,
              width: `${rect().width}px`,
              height: `${rect().height}px`,
            }}
          />
        )}
      </Show>
      <Show when={state.guides.x !== undefined}>
        <div class="studio-board-guide vertical" style={{ left: `${state.guides.x}px` }} />
      </Show>
      <Show when={state.guides.y !== undefined}>
        <div class="studio-board-guide horizontal" style={{ top: `${state.guides.y}px` }} />
      </Show>
      <Show when={state.notice}>
        <div class="studio-board-notice" role="status">
          {state.notice}
        </div>
      </Show>
      <input
        ref={boardUploadInput!}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        aria-label="上传画布图片"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          void uploadImages(files)
        }}
      />
      <footer class="studio-board-footer">
        <div
          ref={zoomTools}
          class="studio-board-zoom"
          onKeyDown={(event) => {
            if (!state.zoomMenu) return
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
              setState("zoomMenu", false)
              zoomTrigger.focus({ preventScroll: true })
              return
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
            event.preventDefault()
            event.stopPropagation()
            const buttons = Array.from(
              zoomTools.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
            )
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
            buttons[
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : event.key === "ArrowUp"
                    ? index < 0
                      ? buttons.length - 1
                      : (index + buttons.length - 1) % buttons.length
                    : (index + 1) % buttons.length
            ]?.focus()
          }}
        >
          <Show when={state.zoomMenu}>
            <div id={zoomMenuID} class="studio-board-zoom-menu" role="menu" aria-label="画布缩放选项">
              <button
                type="button"
                role="menuitem"
                disabled={state.zoom >= BOARD_MAX_ZOOM}
                onClick={() => changeZoom("in")}
              >
                <span>放大</span>
                <kbd>{modifier} +</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={state.zoom <= BOARD_MIN_ZOOM}
                onClick={() => changeZoom("out")}
              >
                <span>缩小</span>
                <kbd>{modifier} -</kbd>
              </button>
              <button type="button" role="menuitem" onClick={() => changeZoom("fit")}>
                显示画布所有元素
              </button>
              <div class="studio-board-zoom-menu-divider" role="separator" />
              {[0.5, 1, 2].map((zoom) => (
                <button type="button" role="menuitem" onClick={() => changeZoom(zoom)}>
                  缩放至{zoom * 100}%
                </button>
              ))}
            </div>
          </Show>
          <Tooltip value="小地图" placement="top-start" gutter={8} contentClass="studio-board-history-tooltip">
            <button
              type="button"
              class="studio-board-zoom-map"
              aria-label="小地图"
              aria-pressed={state.mini}
              onClick={() => setState("mini", (value) => !value)}
            >
              <img src="/studio/board-zoom-map.svg" alt="" draggable={false} />
            </button>
          </Tooltip>
          <div class="studio-board-zoom-controls" role="group" aria-label="画布缩放">
            <button
              type="button"
              aria-label="缩小画布"
              title="缩小画布"
              disabled={awaitingRecovery() || state.zoom <= BOARD_MIN_ZOOM}
              onClick={() => changeZoom("out")}
            >
              <img src="/studio/board-zoom-out.svg" alt="" draggable={false} />
            </button>
            <span class="studio-board-zoom-divider" aria-hidden="true" />
            <button
              ref={zoomTrigger}
              type="button"
              class="studio-board-zoom-percentage"
              aria-label="缩放选项"
              title="缩放选项"
              aria-haspopup="menu"
              aria-expanded={state.zoomMenu}
              aria-controls={zoomMenuID}
              disabled={awaitingRecovery()}
              onClick={() => {
                closeMenu()
                setState("toolMenu", false)
                setState("menuTab", "")
                setState("zoomMenu", (open) => !open)
              }}
            >
              {Math.round(state.zoom * 100)}%
            </button>
            <span class="studio-board-zoom-divider" aria-hidden="true" />
            <button
              type="button"
              aria-label="放大画布"
              title="放大画布"
              disabled={awaitingRecovery() || state.zoom >= BOARD_MAX_ZOOM}
              onClick={() => changeZoom("in")}
            >
              <img src="/studio/board-zoom-in.svg" alt="" draggable={false} />
            </button>
          </div>
        </div>
        <Show when={state.mini}>
          <div
            class="studio-board-minimap"
            aria-label="画布小地图"
            onPointerDown={(event) => event.stopPropagation()}
            onDblClick={(event) => event.stopPropagation()}
          >
            <svg
              viewBox={`${minimap().x} ${minimap().y} ${minimap().width} ${minimap().height}`}
              aria-hidden="true"
              onPointerDown={(event) => {
                if (minimapNavigation.drag) return
                setMinimapNavigation("suppressClick", false)
                if (event.button !== 0 || minimapBlocked() || !graph) return
                if (!(event.target instanceof Element) || !event.target.closest(".studio-board-minimap-viewport")) return
                const matrix = event.currentTarget.getScreenCTM()
                if (!matrix) return
                event.preventDefault()
                event.currentTarget.setPointerCapture(event.pointerId)
                setMinimapNavigation({
                  bounds: { x: minimap().x, y: minimap().y, width: minimap().width, height: minimap().height },
                  drag: {
                    pointer: event.pointerId,
                    matrix: matrix.inverse(),
                    clientX: event.clientX,
                    clientY: event.clientY,
                    x: graph.translate().tx,
                    y: graph.translate().ty,
                    zoom: graph.zoom(),
                  },
                })
                setState("zoomMenu", false)
              }}
              onPointerMove={(event) => {
                const drag = minimapNavigation.drag
                if (!drag || drag.pointer !== event.pointerId || !graph) return
                if (minimapBlocked()) {
                  setMinimapNavigation({ drag: undefined, suppressClick: true })
                  return
                }
                if (!minimapNavigation.suppressClick && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 3) return
                event.preventDefault()
                setMinimapNavigation("suppressClick", true)
                const start = new DOMPoint(drag.clientX, drag.clientY).matrixTransform(drag.matrix)
                const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(drag.matrix)
                if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
                graph.translate(drag.x - (point.x - start.x) * drag.zoom, drag.y - (point.y - start.y) * drag.zoom)
              }}
              onPointerUp={(event) => {
                if (minimapNavigation.drag?.pointer !== event.pointerId) return
                setMinimapNavigation("drag", undefined)
                if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
              }}
              onPointerCancel={() => setMinimapNavigation({ drag: undefined, suppressClick: true })}
              onLostPointerCapture={() => setMinimapNavigation("drag", undefined)}
              onClick={(event) => {
                event.stopPropagation()
                if (minimapNavigation.suppressClick || event.button !== 0 || minimapBlocked() || !graph) return
                const matrix = event.currentTarget.getScreenCTM()
                if (!matrix) return
                const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
                if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
                setState("zoomMenu", false)
                graph.translate(
                  state.size.width / 2 - point.x * graph.zoom(),
                  state.size.height / 2 - point.y * graph.zoom(),
                )
              }}
            >
              <For each={minimap().cards}>
                {(card) => <rect x={card.x} y={card.y} width={card.width} height={card.height} rx={6} fill="#e3e6ec" />}
              </For>
              <rect
                class="studio-board-minimap-viewport"
                x={minimap().view.x}
                y={minimap().view.y}
                width={minimap().view.width}
                height={minimap().view.height}
                fill="none"
                pointer-events="all"
                stroke="#2f6bff"
                stroke-width={1.5}
                vector-effect="non-scaling-stroke"
              />
            </svg>
          </div>
        </Show>
        <span class="studio-board-help">
          按住空格或中键平移 · 滚轮 / 触控板平移 · 拖动空白框选 · Ctrl / ⌘ + 滚轮缩放 · Shift 多选 · 悬停连线后单击剪断
        </span>
      </footer>
    </div>
  )
}
