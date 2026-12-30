import { createMemo, createSignal, createResource, createEffect, on, onMount, onCleanup, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import type { JSX } from "solid-js"
import { buildSrcdoc, annotateElementsWithIds } from "../../utils/srcdoc-builder"
import { cleanBridgeContent } from "../../utils/bridge-cleaner"
import { createResourceTracker, type ResourceTracker } from "../../utils/resource-tracker"
import { getArtifactServeUrl, getArtifactRelativePath, getProjectRelativePath, pathToLocalUrl, isElectronDesktop, extractCommentFilePath } from "../../utils/artifact-file-api"
import { directoryHeader } from "@/utils/headers"
import { getDesktopApi } from "../../lib/electron-api"
import { usePixsoTransport } from "@/utils/useZipTransport"
import { decodeHtmlBytes } from "@opencode-ai/core/bridge-scripts"
import { PreviewOverlay } from "../preview-overlay"
import { InspectPanel } from "./inspect-panel"
import { ManualEditPanel, emptyManualEditDraft, type ManualEditDraft } from "./manual-edit-panel"
import { AssetPickPopup } from "./asset-pick-popup"
import type { AssetUploadRequest } from "./asset-upload-dialog"
import { ModelEditPanel } from "./model-edit-panel"
import { ModelEditAreaDialog } from "./model-edit-area-dialog"
import type { ModelEditElement, ModelEditConfig, ConfigGroup, ModelEditContext, ModelEditModeContext } from "../model-edit-items/types"
import { getDefaultNativeConfig, readNativeDefaults } from "../model-edit-items/registry"
import { HUI_COLOR_TOKENS } from "../model-edit-items/icon-data/hui-color-tokens"
import { DrawOverlay } from "./draw-overlay"
import { CommentHoverTooltip } from "./comment-hover-tooltip"
import { CommentPopover, type FileComment } from "./comment-popover"
import { ArchiveDialog, type ArchiveConfirmData } from "@/components/dialog-archive"
import { DialogArchiveSuccess } from "@/components/dialog-archive-success"
import { createArchiveZip, capturePageScreenshot, transformCommentsForArchive, buildArchivePath, createDeliverable, uploadCover, uploadVersion, getArchiveBaseUrl, getNextAvailableFileName } from "../../utils/archive-utils"
import { createPrototypeArchiveZip } from "../../utils/archive-prototype"
import { dirname, basename, joinPath } from "../../utils/references"
import { hasExecutableScript, hasDocumentWrite, renderedDiffersFromSource } from "../../utils/is-static-html"
import { attachCanvasKeymap } from "../../utils/canvas-keymap"
import { sendTextToAgent } from "../../utils/agent-events"
import { relativePathToId, type VersionEntry } from "../../utils/history-store"
import type { VersionPreviewPayload } from "./canvas-version-panel"
import { SelectionOverlay, type HoverTargetLite, type CanvasBox } from "./selection-overlay"
import { ContextToolbar } from "./context-toolbar"
import { PropsPanel } from "./props-panel"
import { AskBar } from "./ask-bar"
import { CanvasToolbar } from "./canvas-toolbar"
import { ZoomControl } from "./zoom-control"
import { OnboardingTip } from "./onboarding-tip"
import { AllCommentsPanel } from "./all-comments-panel"
import { isLocalPreviewUrl, parseFastuiPreview } from "../../utils/fastui-export"
import { createFastuiPreviewController, type FastuiPreviewError, type FastuiPreviewState } from "../../utils/fastui-preview"
import type { ManualEditTarget, ManualEditPatch, ManualEditStyles } from "../../edit-mode/source-patches"

import { readManualEditFields, readManualEditAttributes, readManualEditOuterHtml, inspectorManualEditStyles, applyManualEditPatch, emptyManualEditStyles, MANUAL_EDIT_STYLE_PROPS } from "../../edit-mode/source-patches"
import type { LocalEditSavePayload, LocalEditChange } from "../../subtype-handlers/types"
import { buildLocalEditPayload } from "../../subtype-handlers/shadcn"
import { showOctoToast } from "../octo-toast"
import { assessmentStatus, pendingAssessment } from "../../utils/assessment-state"
import { dispatchAssessmentPinActivated, onAssessmentActivatePin } from "../../utils/assessment-events"
import { AssessmentPinPopup, AssessmentPinDropdown } from "./assessment-pin-popup"
import { AssessmentResultPanel } from "./assessment-result-panel"
import { tracker } from "@/utils/tracker"
import { TaskStore } from "@/context/task"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useLocal } from "@/context/local"
import { getSubtypeHandler } from "../../utils/subtype-registry"
import type { SubtypeHandlerContext } from "../../subtype-handlers/types"
import { getA2uiDataRelativePaths } from "../../utils/prototype-utils"
import type { ResultTab } from "./tab-store"
import "./inspect-panel.css"
import "./manual-edit-panel.css"

// Helper: Extract artifact filename from absolute or relative path
function getArtifactFilename(filePath: string | undefined): string {
  if (!filePath) return ''
  // Handle both Windows (D:\path\file.html) and Unix (/path/file.html) paths
  const parts = filePath.split(/[/\\]/)
  return parts[parts.length - 1] || ''
}

// Helper: Extract a fenced code block of given lang from text (matches impl in index.tsx / action-bar.tsx)
function extractCodeBlock(text: string, lang: string): string {
  const re = new RegExp("```" + lang + "\\s*\\n([\\s\\S]*?)\\n?```", "i")
  const m = text.match(re)
  return m ? m[1].trim() : text.trim()
}

// Helper: Get commenter info from localStorage.userInfo
function getCommenterInfo(): { commenterName: string; commenterAccount: string; commenterAvatar: string } {
  try {
    const userInfoStr = localStorage.getItem("userInfo")
    if (!userInfoStr) {
      return { commenterName: "用户名", commenterAccount: "", commenterAvatar: "" }
    }
    const obj = JSON.parse(userInfoStr)
    const nickName = obj.nickName || "用户名"
    const account = obj.account || ""
    const avatarUrl = account
      ? `https://octo.hdesign.huawei.com/w3lab/rest/yellowpage/face/${account.replace(/^[a-zA-Z]/, '')}/120?ts=${Date.now()}`
      : ""
    return { commenterName: nickName, commenterAccount: account, commenterAvatar: avatarUrl }
  } catch {
    return { commenterName: "用户名", commenterAccount: "", commenterAvatar: "" }
  }
}

// History management for Undo/Redo
interface HistoryState {
  html: string
  description: string
}

const MAX_HISTORY = 50

// ★ Cache annotated HTML (ensure element IDs match between iframe and flush)
const [annotatedHtmlCache, setAnnotatedHtmlCache] = createSignal<string>("")

export type InspectTarget = {
  elementId: string | null
  tag: string
  selector: string
  text: string
  position: { x: number; y: number; width: number; height: number }
  style: Record<string, string>
  htmlHint: string
}

export type PaletteId = "coral" | "electric" | "acid-forest" | "risograph" | "mono-noir"

export type ViewportPreset =
  | "desktop"
  | "desktop-1920"
  | "desktop-1680"
  | "desktop-1440"
  | "desktop-1366"
  | "tablet"
  | "mobile"

export const PALETTE_PRESETS: { id: PaletteId; label: string; colors: string[] }[] = [
  { id: "coral", label: "Coral", colors: ["#ff5a3c", "#ff7a5c", "#fde2d6"] },
  { id: "electric", label: "Electric", colors: ["#7c3aed", "#a855f7", "#e9d5ff"] },
  { id: "acid-forest", label: "Acid Forest", colors: ["#16a34a", "#22c55e", "#bbf7d0"] },
  { id: "risograph", label: "Risograph", colors: ["#e11d48", "#2563eb", "#fde68a"] },
  { id: "mono-noir", label: "Mono Noir", colors: ["#0a0a0a", "#262626", "#e5e5e5"] },
]

const VIEWPORT_DIMS: Record<ViewportPreset, { width: number | null; height: number | null }> = {
  desktop: { width: null, height: null },
  "desktop-1920": { width: 1920, height: 1080 },
  "desktop-1680": { width: 1680, height: 1050 },
  "desktop-1440": { width: 1440, height: 1080 },
  "desktop-1366": { width: 1366, height: 768 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
}

function extractHtmlContent(text: string): string {
  const re = /```html\s*\n([\s\S]*?)\n?```/i
  const m = text.match(re)
  if (m) return m[1].trim()
  if (/<!DOCTYPE\s+html/i.test(text) || /<html[\s>]/i.test(text)) return text.trim()
  return text.trim()
}

function wrapHtmlContent(html: string, originalText: string): string {
  const re = /```html\s*\n([\s\S]*?)\n?```/i
  const m = originalText.match(re)
  if (m && m.index !== undefined) {
    const before = originalText.slice(0, m.index)
    const after = originalText.slice(m.index + m[0].length)
    return `${before}\`\`\`html\n${html}\n\`\`\`${after}`
  }
  return html
}

function effectiveScale(
  preset: ViewportPreset,
  canvasW: number,
  canvasH: number,
): number {
  const dims = VIEWPORT_DIMS[preset]
  if (!dims.width || !dims.height) return 1
  const pad = 48
  const availW = Math.max(1, canvasW - pad)
  const availH = Math.max(1, canvasH - pad)
  return Math.min(1, availW / dims.width, availH / dims.height)
}

export function HtmlRenderer(props: {
  content: string
  mode: "preview" | "edit"
  /** 画布直接编辑启用（canvasEditing subtype）：bridge 默认启用选择、渲染编辑浮层 */
  canvasEditing?: boolean
  /** 画布直接编辑：编辑视图（默认）/ 交互预览（bridge 关闭选择、隐藏浮层） */
  interactionMode?: "edit" | "play"
  /** 画布直接编辑：切换 编辑视图/交互预览（P / 视图下拉） */
  onInteractionModeChange?: () => void
  /** 画布直接编辑：选中变化上抛（含 null=点空白取消）——ResultViewer 的 selection 状态源 */
  onSelectionChange?: (target: ModelEditElement | null) => void
  /** 画布直接编辑：撤销（删除 toast 的「撤销」按钮用） */
  onCanvasUndo?: () => void
  onCanvasRedo?: () => void
  onCanvasManualSave?: (name?: string) => void
  onObservedUrls?: (urls: string[]) => void
  /** 未保存修改计数（ask-bar 提示用） */
  canvasDirtyCount?: () => number
  /** 该 tab 是否激活（画布直接编辑的 window 事件与统计上抛仅激活 tab 响应） */
  tabActive?: boolean
  /** 画布直接编辑：评论统计上抛（ActionBar 评论 ▾ 的数据源） */
  onCanvasCommentStats?: (stats: { total: number; unresolved: number; unread: number; allOpen: boolean; modeActive: boolean }) => void
  /** 画布直接编辑：版本面板「回到此版本」确认后的切换（透传 make/index 的 handleHistorySwitch） */
  onHistorySwitch?: (entry: VersionEntry) => void
  viewport?: ViewportPreset
  palette?: PaletteId | null
  inspecting?: boolean
  editing?: boolean
  /** 「保存到资产库(局部)」元素选择模式（复用 od:edit-mode 选择态） */
  assetPicking?: boolean
  /** 小弹窗确认后上报「保存到资产库(局部)」上传请求（result-viewer 打开上传弹窗） */
  onAssetUploadRequest?: (req: AssetUploadRequest) => void
  modelEditing?: boolean
  modelEditConfig?: ModelEditConfig
  scene3dEditing?: boolean
  /** iframe 内置 3D 编辑器保存时触发(payload 为 scene3d-changes 文本);host 包装 prompt 发 AI */
  onScene3dSave?: (payload: string) => void
  onModelEditSave?: (element: ModelEditElement, prev: Record<string, any>, current: Record<string, any>, ctx: ModelEditContext) => Promise<boolean | void>
  onModelEditDelete?: (element: ModelEditElement, ctx: ModelEditContext) => Promise<boolean | void>
  drawing?: boolean
  commenting?: boolean
  archiving?: boolean
  onDrawActiveChange?: (active: boolean) => void
  onResetArchiving?: () => void
  inspectPanel?: boolean
  onInspectTarget?: (target: InspectTarget | null) => void
  onSaveOverrides?: (overrides: Array<{ elementId: string; prop: string; value: string }>) => void
  onContentChange?: (content: string, op?: { label: string; before: string; after: string }) => Promise<void>
  refreshKey?: number
  filePath?: string
  commentFilePath?: string
  sessionId?: string
  /** 工作区分类:"code"(代码工作区)时标注按项目级存储 (.octo/comments/)、serve 走项目根 */
  workspaceKind?: import("@/context/server").WorkspaceKind
  sdkUrl?: string
  sdkDirectory?: string
  onSaveFile?: (content: string) => Promise<void>
  onRefreshNeeded?: () => void
  tabTitle?: string
  onSaveLocalEdit?: (payload: LocalEditSavePayload) => Promise<boolean>
  /** 注册一个获取当前 iframe 已加载资源 URL 的 getter */
  observedUrlsGetter?: (getter: () => string[]) => void
  /** 注册一个向当前 iframe contentWindow 发送 postMessage 的函数 */
  registerIframePostMessage?: (fn: (data: unknown) => void) => void
  /** 注册一个获取当前 iframe 元素的 getter（用于坐标换算 / source 匹配） */
  iframeElementGetter?: (getter: () => HTMLIFrameElement | undefined) => void
  /** DMG 评审报告发来的消息(od:critic-hello / od:critic-fix,SPEC-DES-014) */
  onCriticMessage?: (data: Record<string, unknown>) => void
  /** 当前 tab 的 subtype（用于调用 subtype handler 的归档钩子） */
  subtype?: string
  /** 当前 tab 的 id（用于构造 SubtypeHandlerContext） */
  tabId?: string
  disabled?: boolean
  skillConfig?: import("../skill-config-types").SkillConfig
  artifactFiles?: { generated: import("../../utils/artifact-file-api").ArtifactFile[]; uploaded: import("../../utils/artifact-file-api").ArtifactFile[] } | null
  productId?: number
  onDownloadProductAsset?: (file: import("../addon-menu/asset-library").AssetFile, onProgress: (pct: number) => void, signal?: AbortSignal) => Promise<string>
  onUpdateMentionPath?: (id: string, path: string) => void
  onFilesTabOpen?: () => void
}): JSX.Element {
  const sdk = useSDK()
  const sync = useSync()
  const local = useLocal()
  // ── 代码工作区 (project scope):标注按项目级存储 (.octo/comments/ 共享)、serve 走项目根 ──
  const projectScope = () => props.workspaceKind === "code"
  /** 标注定位键:代码工作区按项目根推导 (普通工作区走 .octo/<sid>/ 前缀,原行为) */
  const commentKeyFor = (filePath: string) =>
    props.commentFilePath || extractCommentFilePath(filePath, props.sessionId || '', projectScope() ? props.sdkDirectory : undefined)
  /** 标注请求的公共 query 参数 (sessionId + scope) */
  const commentQueryString = (extra: Record<string, string> = {}) => {
    const params = new URLSearchParams(extra)
    if (props.sessionId) params.set("sessionId", props.sessionId)
    if (projectScope()) params.set("scope", "project")
    return params.toString()
  }
  /** 标注请求 body 的公共字段 (sessionId + scope) */
  const commentBodyFields = () => ({
    sessionId: props.sessionId ?? "",
    ...(projectScope() ? { scope: "project" as const } : {}),
  })
  let iframeRef: HTMLIFrameElement | undefined
  /** fastui 预览卡片的产物名;null 表示不是 fastui 卡片(SPEC-DES-004) */
  const fastuiName = createMemo(() => parseFastuiPreview(props.filePath))
  const resourceTracker: ResourceTracker = createResourceTracker()
  const [inspectTarget, setInspectTarget] = createSignal<InspectTarget | null>(null)
  const [hoveringInspectPanel, setHoveringInspectPanel] = createSignal(false)
  const [savedOverrides, setSavedOverrides] = createSignal<Array<{ elementId: string; prop: string; value: string }>>([])
  const [editTarget, setEditTarget] = createSignal<ManualEditTarget | null>(null)
  const [editDraft, setEditDraft] = createSignal<ManualEditDraft>(emptyManualEditDraft(props.content))
  const [diskContent] = createResource(
    () => ({ path: props.filePath, key: props.refreshKey ?? 0 }),
    async (src) => {
      if (!src.path) return ""
      const api = getDesktopApi()
      if (typeof api?.readFileBuffer !== "function") return ""
      const buf = await api.readFileBuffer(src.path)
      if (!buf) return ""
      return decodeHtmlBytes(new Uint8Array(buf))
    },
  )
  const [editStyleVersion, setEditStyleVersion] = createSignal(0)
  const [editPanelPosition, setEditPanelPosition] = createSignal<{ left: number; top: number } | null>(null)
  const [assetPickTarget, setAssetPickTarget] = createSignal<ManualEditTarget | null>(null)
  const [modelEditTarget, setModelEditTarget] = createSignal<ModelEditElement | null>(null)
  const [modelEditPanelConfig, setModelEditPanelConfig] = createSignal<ConfigGroup[]>([])
  const [modelEditPanelData, setModelEditPanelData] = createSignal<Record<string, string>>({})
  const [modelEditPanelTitle, setModelEditPanelTitle] = createSignal('')
  const [modelEditPanelInfo, setModelEditPanelInfo] = createSignal('')
  const [modelEditPanelPosition, setModelEditPanelPosition] = createSignal<{ left: number; top: number } | null>(null)
  const [modelEditPrevData, setModelEditPrevData] = createSignal<Record<string, string>>({})
  const [mentionPanelOpen, setMentionPanelOpen] = createSignal(false)
  const [closeMentionTrigger, setCloseMentionTrigger] = createSignal(0)
  const [pendingModelEditClose, setPendingModelEditClose] = createSignal(false)
  const [pendingLocalEditClose, setPendingLocalEditClose] = createSignal(false)

  // 静态页面判定（modelEdit direct 模式专用）：
  //   null = 待运行时判定（源码含脚本，观察窗未出结果；按动态处理，保存走 prompt 降级）
  //   false = 静态（源码无脚本，或 bridge 观察窗内无脚本变更）
  //   true  = 动态（bridge 观察到脚本发起的结构性 DOM 变更）
  // iframe 每次 load 重置现测；直接写回 HTML 仅对静态页面生效。
  const [pageDynamic, setPageDynamic] = createSignal<boolean | null>(null)

  // bridge 观察窗判静态后的二次验证：比对"渲染后 body"与"源码 body"，
  // 补解析期 inline 脚本（readyState=loading 阶段执行，observer 为排除 parser 噪音不可见）
  // 与 document.write 的判定缺口——解析期渲染必然造成 DOM ≠ 源码。
  const verifyStaticByDiff = async () => {
    try {
      const source = cleanBridgeContent(props.content)
      const first = cleanBridgeContent(await getIframeSnapshot())
      if (!renderedDiffersFromSource(source, first)) {
        setPageDynamic(false)
        return
      }
      await new Promise((r) => setTimeout(r, 1000))
      const second = cleanBridgeContent(await getIframeSnapshot())
      setPageDynamic(renderedDiffersFromSource(source, second))
    } catch {
      setPageDynamic(true) // 验证异常 → 保守判动态（保存走 prompt 降级）
    }
  }

  // modelEdit 收起状态（panel=属性面板, area=修改选中区域弹窗）
  const [modelEditCollapsed, setModelEditCollapsed] = createStore({ panel: false, area: false })

  // ── 画布直接编辑（canvasEditing）的 UI 状态 ─────────────────────────────────
  const [hoverTarget, setHoverTarget] = createSignal<HoverTargetLite | null>(null)
  const [trackedRect, setTrackedRect] = createSignal<{ x: number; y: number; width: number; height: number } | null>(null)
  const [textEditing, setTextEditing] = createSignal(false)
  const [propsPanelOpen, setPropsPanelOpen] = createSignal(false)
  const [askBarOpen, setAskBarOpen] = createSignal(false)
  const [canvasTool, setCanvasTool] = createSignal<"select" | "hand" | "comment">("select")
  const [zoomLevel, setZoomLevel] = createSignal(1)
  const [allCommentsOpen, setAllCommentsOpen] = createSignal(false)
  const [unreadComments, setUnreadComments] = createSignal<Set<string>>(new Set())
  let propsCommitTimer: ReturnType<typeof setTimeout> | null = null

  // ── 版本预览（M10.5，12/29 重构）：srcdoc（注入 <base> 指向原产物目录）+ 同容器同尺寸覆盖 ──
  const [versionPreview, setVersionPreview] = createSignal<{ entry: VersionEntry; n: number; doc: string } | null>(null)
  const [versionConfirm, setVersionConfirm] = createSignal<{ entry: VersionEntry; n: number } | null>(null)
  const [versionRestoring, setVersionRestoring] = createSignal(false)

  // ── 坐标换算与缩放（M11.2）──────────────────────────────────────────────────
  const canvasZoom = () => (props.canvasEditing ? zoomLevel() : 1)
  const isZoomed = () => Math.abs(canvasZoom() - 1) > 0.001
  const canvasViewportScale = () => {
    const iframe = iframeRef
    if (!iframe) return 1
    const frame = iframe.closest(".octo-viewport-frame") ?? iframe
    try {
      const m = getComputedStyle(frame).transform.match(/matrix\(([^,]+)/)
      return (m && Math.abs(parseFloat(m[1]))) || 1
    } catch {
      return 1
    }
  }
  /** iframe 视口坐标 → 画布容器坐标（viewport scale / zoom / frame 偏移一并处理）*/
  const toCanvas = (r: { x: number; y: number; width: number; height: number }): CanvasBox => {
    const iframe = iframeRef
    const host = containerRef
    if (!iframe || !host) return { left: 0, top: 0, width: 0, height: 0 }
    const ir = iframe.getBoundingClientRect()
    const cr = host.getBoundingClientRect()
    const s = canvasViewportScale()
    return { left: ir.left - cr.left + host.scrollLeft + r.x * s, top: ir.top - cr.top + host.scrollTop + r.y * s, width: r.width * s, height: r.height * s }
  }

  // 选中元素的 rect 追踪（od:track-rect → od:rect-update）
  createEffect(() => {
    if (!props.canvasEditing) return
    const iframe = iframeRef
    if (!iframe) return
    const id = modelEditTarget()?.dataOdId
    if (id) iframe.contentWindow?.postMessage({ type: "od:track-rect", elementId: id }, "*")
    else {
      iframe.contentWindow?.postMessage({ type: "od:stop-track-rect" }, "*")
      setTrackedRect(null)
    }
  })
  createEffect(() => {
    if (!props.canvasEditing) return
    const iframe = iframeRef
    if (!iframe) return
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return
      const d = e.data
      if (d?.type === "od:rect-update" && d.elementId === modelEditTarget()?.dataOdId) {
        setTrackedRect(d.rect)
      }
    }
    window.addEventListener("message", onMsg)
    onCleanup(() => window.removeEventListener("message", onMsg))
  })

  // 评论工具（底部 C / ActionBar 评论图标）：直接驱动 comment bridge（不走 featureMutex 旧互斥态）。
  // independentPins=true：图钉显示不跟随评论模式，完全由 od:comment-pins-visible 驱动（评论模式内可独立隐藏）。
  // 注意：savedComments 必须 untrack——否则评论加载（信号变化）会重跑本 effect，
  // 把旧「标注」按钮刚开启的评论模式用 enabled:false 覆盖掉（修复标注失效 bug）。
  createEffect(() => {
    if (!props.canvasEditing) return
    const iframe = iframeRef
    if (!iframe) return
    const on = canvasTool() === "comment"
    iframe.contentWindow?.postMessage({ type: "od:comment-mode", enabled: on, independentPins: true }, "*")
    if (on) {
      untrack(() => {
        iframe.contentWindow?.postMessage({ type: "od:comment-saved-pins", comments: pinsPayload() }, "*")
      })
    }
  })

  // ── 图钉可见性（12/30 用户决策）：评论工具激活显示 pin，关闭评论（切走工具）隐藏；
  //    播放预览隐藏 ──
  const pinsVisible = () => canvasTool() === "comment" && props.interactionMode !== "play"
  createEffect(() => {
    if (!props.canvasEditing) return
    const iframe = iframeRef
    if (!iframe) return
    iframe.contentWindow?.postMessage({ type: "od:comment-pins-visible", visible: pinsVisible() }, "*")
  })
  /** 推给 bridge 的评论数据：附加未读标记（_unread 为客户端态，不入库） */
  const pinsPayload = () => {
    const unread = unreadComments()
    if (unread.size === 0) return savedComments()
    return savedComments().map((c) => (unread.has(c.id) ? { ...c, _unread: true } as FileComment : c))
  }
  /** 重推图钉（评论变化/未读变化后的统一出口） */
  const pushPins = () => {
    if (!props.canvasEditing) return
    iframeRef?.contentWindow?.postMessage({ type: "od:comment-saved-pins", comments: pinsPayload() }, "*")
  }
  createEffect(() => {
    if (!props.canvasEditing) return
    untrack(() => {
      // savedComments/unreadComments 变化即重推（读取在此建立依赖）
      void savedComments().length
      void unreadComments().size
      pushPins()
    })
  })

  // 打开全部评论 / 图钉开关（ActionBar 评论 ▾ 的 window 事件；仅激活 tab 响应）
  createEffect(() => {
    if (!props.canvasEditing) return
    const onToggleAll = () => {
      if (!props.tabActive) return
      setAllCommentsOpen((v) => !v)
    }
    const onToggleMode = () => {
      if (!props.tabActive) return
      // ActionBar 评论图标 = 评论拾取模式的工具开关（底栏工具组同款语义）
      setCanvasTool((v) => (v === "comment" ? "select" : "comment"))
    }
    window.addEventListener("octo:toggle-all-comments", onToggleAll)
    window.addEventListener("octo:toggle-comment-mode", onToggleMode)
    onCleanup(() => {
      window.removeEventListener("octo:toggle-all-comments", onToggleAll)
      window.removeEventListener("octo:toggle-comment-mode", onToggleMode)
    })
  })
  // 全部评论与属性浮窗互斥（M7.6：开全部评论收属性浮窗）
  createEffect(() => {
    if (allCommentsOpen()) setPropsPanelOpen(false)
  })
  // 全部评论 ↔ 评论工具（12/30 用户决策）：
  // 面板打开 → 评论工具激活（ActionBar 评论按钮亮，底栏 select/hand 自然全灭）；
  // 工具离开 comment（取消评论按钮/切底栏工具）→ 关闭面板；面板关闭（X/点外）不改变工具
  createEffect(() => {
    if (allCommentsOpen()) setCanvasTool("comment")
  })
  createEffect(() => {
    if (canvasTool() !== "comment") setAllCommentsOpen(false)
  })
  // 全部评论打开时批量检测评论目标元素是否已被删除（od:element-exists；free-pin（elementId 空）不检测）
  const [goneCommentElementIds, setGoneCommentElementIds] = createSignal<Set<string>>(new Set())
  createEffect(() => {
    if (!props.canvasEditing || !allCommentsOpen()) return
    const iframe = iframeRef
    if (!iframe) return
    const ids = untrack(() => savedComments()).map((c) => c.elementId).filter(Boolean)
    if (ids.length === 0) return
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return
      const d = e.data
      if (d?.type === "od:element-exists-result" && d.exists === false && d.elementId) {
        setGoneCommentElementIds((prev) => new Set(prev).add(String(d.elementId)))
      }
    }
    window.addEventListener("message", onMsg)
    onCleanup(() => window.removeEventListener("message", onMsg))
    for (const id of ids) iframe.contentWindow?.postMessage({ type: "od:element-exists", elementId: id }, "*")
  })

   // Octo 回复写回（M7.7）：make/index 在 session.idle 后派发 octo:comment-reply。
   // 走 updateCommentThread（POST 持久化 + savedComments + 线程同步 + 重推图钉一站式）——
   // 此前只更新内存信号，弹窗重开后从服务器读不到回复（已修）。
   createEffect(() => {
    if (!props.canvasEditing) return
    const onReply = (e: Event) => {
      const d = (e as CustomEvent<{ commentId: string; commentFilePath: string; text: string }>).detail
      if (!d?.commentId || !d.text) return
      const target = savedComments().find((c) => c.id === d.commentId)
      if (!target) return
      const now = Date.now()
      // 线程当前未打开 → 标记未读（图钉蓝点 + 全部评论「新回复」）
      if (editingComment()?.id !== target.id) setUnreadComments((prev) => new Set(prev).add(target.id))
      void updateCommentThread(target, (cur) => ({
        ...cur,
        msgs: [...(cur.msgs || []), { id: `m-${now}`, who: "Octo", text: d.text, t: now }],
        updatedAt: now,
      }))
    }
    window.addEventListener("octo:comment-reply", onReply)
    onCleanup(() => window.removeEventListener("octo:comment-reply", onReply))
  })

  // 评论统计上抛（ActionBar 评论 ▾ 数据源；仅激活 tab）
  createEffect(() => {
    if (!props.canvasEditing || !props.tabActive) return
    const all = savedComments()
    props.onCanvasCommentStats?.({
      total: all.length,
      unresolved: all.filter((c) => !c.resolved).length,
      unread: unreadComments().size,
      allOpen: allCommentsOpen(),
      modeActive: canvasTool() === "comment",
    })
  })

  // ── 版本预览事件（M10.5）：面板（canvas-version-panel）派发；仅激活 tab 响应 ──
  createEffect(() => {
    if (!props.canvasEditing) return
    const onStart = (e: Event) => {
      if (!props.tabActive) return
      const d = (e as CustomEvent<VersionPreviewPayload>).detail
      if (!d?.entry || !props.filePath) return
    
      void (async () => {
        try {
          const api = getDesktopApi()
          const buf = await api?.readFileBuffer?.(`${d.entry.folderPath}/self.html`)
          if (!buf) {
            showOctoToast({ title: "预览失败", description: "读取版本文件失败", variant: "error" })
            return
          }
          let doc = new TextDecoder().decode(buf)
          try {
            const mBuf = await api?.readFileBuffer?.(`${d.entry.folderPath}/__manifest.json`)
            const files = mBuf ? (JSON.parse(new TextDecoder().decode(mBuf)) as { files?: string[] }).files : undefined
            for (const rel of files ?? []) {
              if (!rel || rel === "." || rel === "./") continue
              const lastSlash = Math.max(rel.lastIndexOf("/"), rel.lastIndexOf("\\"))
              const lastDot = rel.lastIndexOf(".")
              if (lastDot <= lastSlash) continue
              const ext = rel.slice(lastDot + 1) // 与 recordVersion 的 id+ext 命名一致
              const versionFile = `${relativePathToId(rel)}.${ext}`
              doc = doc.split(`"${rel}"`).join(`"${versionFile}"`).split(`'${rel}'`).join(`'${versionFile}'`)
            }
          } catch { /* manifest 缺失/损坏：跳过重写，回退 base 指原目录的旧行为 */ }
          const baseHref = `${pathToLocalUrl(d.entry.folderPath)}/`
          doc = /<head[^>]*>/i.test(doc)
            ? doc.replace(/<head[^>]*>/i, (m) => `${m}<base href="${baseHref}">`)
            : `<base href="${baseHref}">${doc}`
          setVersionPreview({ entry: d.entry, n: d.n, doc })
        } catch (err) {
          console.warn("[canvas] version preview failed", err)
          showOctoToast({ title: "预览失败", description: String(err), variant: "error" })
        }
      })()
    }
    const onConfirm = (e: Event) => {
      if (!props.tabActive) return
      const d = (e as CustomEvent<{ entry: VersionEntry; n: number }>).detail
      if (d?.entry) setVersionConfirm(d)
    }
    window.addEventListener("octo:version-preview-start", onStart)
    window.addEventListener("octo:version-confirm-request", onConfirm)
    onCleanup(() => {
      window.removeEventListener("octo:version-preview-start", onStart)
      window.removeEventListener("octo:version-confirm-request", onConfirm)
    })
  })
  // Esc 退出版本预览（预览态优先于画布其它 Esc 语义）
  createEffect(() => {
    if (!versionPreview()) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setVersionPreview(null)
      }
    }
    window.addEventListener("keydown", onKey, true)
    onCleanup(() => window.removeEventListener("keydown", onKey, true))
  })

  // mod+wheel 缩放
  createEffect(() => {
    if (!props.canvasEditing) return
    const el = containerRef
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const cur = zoomLevel()
      const next = Math.max(0.25, Math.min(2, Math.round(cur * (1 - Math.sign(e.deltaY) * 0.08) * 100) / 100))
      if (next !== cur) setZoomLevel(next)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    onCleanup(() => el.removeEventListener("wheel", onWheel))
  })

  // 抓手工具：拖拽平移（滚动容器）+ pan-mode 推送（bridge 转发 iframe 内滚轮）
  let canvasPan: { x: number; y: number; sl: number; st: number } | null = null
  const onCanvasPointerDown = (e: PointerEvent) => {
    if (!props.canvasEditing || canvasTool() !== "hand" || e.button !== 0) return
    const el = containerRef
    if (!el) return
    if ((e.target as HTMLElement).closest("button, input, textarea, [contenteditable='true']")) return
    canvasPan = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop }
    e.preventDefault()
  }
  const onCanvasPointerMove = (e: PointerEvent) => {
    if (!canvasPan) return
    const el = containerRef
    if (!el) return
    if (isZoomed()) {
      el.scrollLeft = canvasPan.sl - (e.clientX - canvasPan.x)
      el.scrollTop = canvasPan.st - (e.clientY - canvasPan.y)
    }
  }
  const onCanvasPointerUp = () => {
    canvasPan = null
  }
  // pan-mode 推送（抓手激活时 bridge 转发 iframe 内滚轮给父窗口）
  createEffect(() => {
    if (!props.canvasEditing) return
    const iframe = iframeRef
    if (!iframe) return
    iframe.contentWindow?.postMessage({ type: "od:pan-mode", enabled: canvasTool() === "hand" }, "*")
  })
  createEffect(() => {
    if (!props.canvasEditing) return
    window.addEventListener("pointermove", onCanvasPointerMove)
    window.addEventListener("pointerup", onCanvasPointerUp)
    onCleanup(() => {
      window.removeEventListener("pointermove", onCanvasPointerMove)
      window.removeEventListener("pointerup", onCanvasPointerUp)
    })
  })

  /** 属性浮窗编辑项变化：preview（复用 subtype 的 direct onChange）+ 防抖 commit */
  const onPropsItemChange = (key: string, value: string, prev: string) => {
    const target = modelEditTarget()
    if (!target) return
    // UI 状态缓存（效果隐藏等，与旧链路同款）
    panelStateCache[target.selector] = { ...(panelStateCache[target.selector] ?? {}), [key]: value }
    // 实时预览：复用 subtype 的 onChange（direct 模式 od:edit-preview-style）
    const ctx = modelEditContext()
    if (ctx) props.modelEditConfig?.onChange?.({ ...ctx, key, value, prev })
    // 防抖 commit（连续控件拖动只落一次盘）
    if (propsCommitTimer) clearTimeout(propsCommitTimer)
    propsCommitTimer = setTimeout(() => {
      propsCommitTimer = null
      void commitContent(`${target.label || target.tagName} · ${key}`)
    }, 700)
  }

  createEffect(() => {
    if (!props.modelEditing || !modelEditTarget()) setModelEditCollapsed({ panel: false, area: false })
  })

  // 修改选中区域收起气泡的锚点（相对容器右上角 right/top）：
  //   属性面板收起 → 面板气泡(right16/top16/45px)左侧 16px，顶部对齐
  //   属性面板展开未被拖拽 → 面板(right12/宽268)左侧 16px，顶部对齐
  //   属性面板展开且被拖动 → 页面右上角 16px（例外：锚点不跟随拖拽位置漂移）
  const modelEditAreaCollapseAnchor = createMemo(() => {
    if (modelEditCollapsed.panel) return { right: 77, top: 16 }
    if (modelEditPanelPosition()) return { right: 16, top: 16 }
    return { right: 296, top: 12 }
  })

  const [panelStateCache, setPanelStateCache] = createStore<Record<string, Record<string, string>>>({})

  const panelStatePath = () => {
    const fp = props.filePath
    if (!fp) return null
    return joinPath(dirname(fp), '.' + basename(fp) + '.panel-state.json')
  }

  const loadPanelState = async () => {
    const api = getDesktopApi()
    const sp = panelStatePath()
    if (!api?.readFileBuffer || !sp) return
    try {
      const buf = await api.readFileBuffer(sp)
      if (!buf) return
      const text = new TextDecoder().decode(new Uint8Array(buf))
      const data = JSON.parse(text) as Record<string, Record<string, string>>
      setPanelStateCache({ ...data })
    } catch { /* file not found or parse error — normal degradation */ }
  }

  const writePanelState = async () => {
    const api = getDesktopApi()
    const sp = panelStatePath()
    if (!api?.writeFileBuffer || !sp) return
    try {
      const json = JSON.stringify(panelStateCache)
      const buf = new TextEncoder().encode(json).buffer as ArrayBuffer
      await api.writeFileBuffer(sp, buf)
    } catch { /* silent fail — don't block save */ }
  }

  const handleIframeLoad = () => {
    if (!iframeRef) return
    // 每次加载现测静态性：源码无可执行脚本 → 必然静态；有脚本 → 待 bridge 运行时判定
    // 静态性现测：无脚本 → 静态；document.write（解析期注入，observer 盲区）→ 必然动态；其余 → 待运行时判定
    setPageDynamic(hasExecutableScript(props.content) ? (hasDocumentWrite(props.content) ? true : null) : false)
    // 子资源上报（延时两档：子资源在 document load 后陆续到达，1s 覆盖常规、4s 兜底慢加载）
    const collect = () => {
      if (!iframeRef) return
      const urls = resourceTracker.getPaths(iframeRef)
      if (urls.length > 0) props.onObservedUrls?.(urls)
    }
    setTimeout(collect, 1000)
    setTimeout(collect, 4000)
    // fastui 预览:地址挂上之后的 load 才算真正出了页面(SPEC-DES-004 §3.6)
    if (fastuiName() !== null) fastuiPreview.frameLoaded(!!iframeRef.getAttribute("src"))
    if (!shouldUseExternalUrl()) resourceTracker.observe(iframeRef)
    if (props.editing) {
      iframeRef.contentWindow?.postMessage({ type: "od:edit-mode", enabled: true }, "*")
    }
    if (props.inspecting) {
      iframeRef.contentWindow?.postMessage({ type: "od:inspect-mode", enabled: true }, "*")
    }
    if (props.commenting) {
      iframeRef.contentWindow?.postMessage({ type: "od:comment-mode", enabled: true }, "*")
      const comments = savedComments()
      iframeRef.contentWindow?.postMessage({ type: "od:comment-saved-pins", comments }, "*")
    }
    if (props.modelEditing || (props.canvasEditing && props.interactionMode !== "play" && canvasTool() === "select")) {
      const config = props.modelEditConfig
      iframeRef.contentWindow?.postMessage({
        type: "od:model-edit-mode",
        enabled: true,
        canvasMode: props.canvasEditing === true,
        dynamic: pageDynamic() === true,
        componentFlag: config?.componentFlag || null,
        htmlFlag: config?.htmlFlag || null,
      }, "*")
    } else if (props.canvasEditing) {
      // 交互预览 / 抓手 / 评论工具：禁用选择（hover 轮廓 CSS 与点击选中一并失效）
      iframeRef.contentWindow?.postMessage({ type: "od:model-edit-mode", enabled: false }, "*")
    }
    // 画布直接编辑：重发图钉常显 + 图钉数据 + 评论拾取模式（iframe 重载后 bridge 是全新实例）
    if (props.canvasEditing) {
      iframeRef.contentWindow?.postMessage({ type: "od:comment-pins-visible", visible: pinsVisible() }, "*")
      iframeRef.contentWindow?.postMessage({ type: "od:comment-saved-pins", comments: pinsPayload() }, "*")
      if (canvasTool() === "comment") {
        iframeRef.contentWindow?.postMessage({ type: "od:comment-mode", enabled: true, independentPins: true }, "*")
      }
    }
    if (props.palette) {
      iframeRef.contentWindow?.postMessage({ type: "od:palette", palette: props.palette }, "*")
    }
    const overrides = savedOverrides()
    if (overrides.length > 0) {
      overrides.forEach((override) => {
        iframeRef.contentWindow?.postMessage(
          { type: "od:inspect-set", elementId: override.elementId, prop: override.prop, value: override.value },
          "*"
        )
      })
    }
    void loadPanelState()
  }

  const modelEditModeContext = (): ModelEditModeContext => ({
    postMessageToIframe: (data: unknown) => iframeRef?.contentWindow?.postMessage(data, '*'),
    getIframeSnapshot: () => getIframeSnapshot(),
    onContentChange: (content: string) => props.onContentChange?.(content) ?? Promise.resolve(),
    onRefreshNeeded: () => props.onRefreshNeeded?.(),
    custom: props.modelEditConfig?.customContext?.() ?? {},
  })

  const modelEditContext = createMemo((): ModelEditContext | undefined => {
    const target = modelEditTarget()
    if (!target) return undefined
    return {
      dom: target,
      filePath: props.filePath || '',
      type: target.componentType || target.htmlType || 'default',
      postMessageToIframe: (data: unknown) => iframeRef?.contentWindow?.postMessage(data, '*'),
      getIframeSnapshot: () => getIframeSnapshot(),
      onContentChange: (content: string) => props.onContentChange?.(content) ?? Promise.resolve(),
      onRefreshNeeded: () => props.onRefreshNeeded?.(),
      cleanBridgeContent: (html: string) => cleanBridgeContent(html),
      applyPatch: (html: string, patch: ManualEditPatch) => applyManualEditPatch(html, patch),
      wrapHtmlContent: (html: string) => wrapHtmlContent(html, props.content),
      custom: { ...(props.modelEditConfig?.customContext?.() ?? {}), isStaticPage: pageDynamic() === false },
    }
  })
  const [inspectPanelPosition, setInspectPanelPosition] = createSignal<{ left: number; top: number } | null>(null)
  const [commentHoverTarget, setCommentHoverTarget] = createSignal<{
    elementId: string | null
    tag: string
    selector: string
    text: string
    position: { x: number; y: number; w: number; h: number }
    htmlHint: string
    label: string
    note?: string
    pinPosition?: { left: number; top: number; width: number; height: number }
    commenterAvatar?: string
    commenterName?: string
    createdAt?: number
    commentId?: string
    showOverlap?: boolean
  } | null>(null)
  const [commentTarget, setCommentTarget] = createSignal<{
    elementId: string | null
    tag: string
    selector: string
    contentSignature?: string
    nativeId?: string
    text: string
    position: { x: number; y: number; w: number; h: number }
    htmlHint: string
    label: string
    hoverPoint?: { x: number; y: number }
    pinPosition?: { left: number; top: number; width: number; height: number }
  } | null>(null)
  const [editingComment, setEditingComment] = createSignal<FileComment | null>(null)
  const [savedComments, setSavedComments] = createSignal<FileComment[]>([])
  const [commentReadOnly, setCommentReadOnly] = createSignal(false)
  const sortedComments = createMemo(() => {
    const all = savedComments()
    return [...all].sort((a, b) => a.createdAt - b.createdAt)
  })
  const currentCommentIndex = createMemo(() => {
    const comment = editingComment()
    if (!comment) return -1
    return sortedComments().findIndex(c => c.id === comment.id)
  })
  const [commentPanelPosition, setCommentPanelPosition] = createSignal<{ left: number; top: number } | null>(null)
  const [externalClickSignal, setExternalClickSignal] = createSignal(0)

  // ── 评估待修改状态(assessment pins):本 tab 是否为被评估文件,以及 pin 点击/位置信号 ──
  const assessmentActiveHere = createMemo(() => {
    const p = pendingAssessment()
    return !!p && !!props.filePath && p.fileKey === props.filePath
  })
  const assessmentItemsForIframe = createMemo(() => {
    const p = pendingAssessment()
    return assessmentActiveHere()
      ? p!.reviewData.map((it, i) => ({ index: i, locator: it.xpath, pin: it.pin }))
      : []
  })
  /** 当前激活的评审项 index（父侧持有——data 重推/iframe 重载后重申激活态，参照标注功能激活态归属显式事件的设计）;null = 无 */
  const [assessmentActivePin, setAssessmentActivePin] = createSignal<number | null>(null)
  /** 激活/重置 pin */
  const activateAssessmentPin = (index: number | null) => {
    setAssessmentActivePin(index)
    iframeRef?.contentWindow?.postMessage({ type: "od:assessment-pin-active", index, selected: true }, "*")
  }
  const [assessmentDropdown, setAssessmentDropdown] = createSignal<{
    indices: number[]
    pinPosition: { left: number; top: number; width: number; height: number } | null
  } | null>(null)
  /** pin 弹窗：当前展示的评审项 index + 锚定矩形（pin 点击或下拉选择后的 pin-position） */
  const [assessmentPopupIndex, setAssessmentPopupIndex] = createSignal<number | null>(null)
  const [assessmentPopupAnchor, setAssessmentPopupAnchor] = createSignal<{ left: number; top: number; width: number; height: number } | null>(null)

  let assessmentPopupFromSelect: { index: number; fromPin: boolean } | null = null
  const closeAssessmentPopup = () => {
    setAssessmentPopupIndex(null)
    setAssessmentPopupAnchor(null)
    setAssessmentDropdown(null)
    assessmentPopupFromSelect = null
    activateAssessmentPin(null)
  }
  const [archiveDialogOpen, setArchiveDialogOpen] = createSignal(false)
  const [archiveSuccessOpen, setArchiveSuccessOpen] = createSignal(false)
  const [archiveSuccessPath, setArchiveSuccessPath] = createSignal("")
  const [archiveSuccessUniqueId, setArchiveSuccessUniqueId] = createSignal("")
  /** 自定义归档上传(archiveUpload)成功后的查看链接;为 null 时成功弹窗仍按 uniqueId 拼 HTML 交付件的预览地址 */
  const [archiveSuccessLink, setArchiveSuccessLink] = createSignal<{ url?: string } | null>(null)
  const [saving, setSaving] = createSignal(false)
  
  // Pending style storage for Cancel/Save logic
  let manualEditPendingStyle: { id: string; styles: ManualEditStyles; label: string } | null = null
  
  // Pending text storage for Cancel/Save logic (tracks text/href changes)
  let manualEditPendingText: { id: string; text: string; href: string } | null = null
  
  // Snapshot of normalized styles captured at selection time (used as "before" in local-edit payload)
  let manualEditInitialStyles: ManualEditStyles | null = null
  
  // History management for Undo/Redo
  let historyStack: HistoryState[] = []
  let historyIndex = -1
  let historyInitialized = false
  
  // Initialize history with current content
  function initHistory(html: string) {
    if (historyInitialized) return
    historyStack = [{ html, description: "Initial state" }]
    historyIndex = 0
    historyInitialized = true
  }
  
  // Push new state to history
  function pushHistory(html: string, description: string) {
    // Truncate future history if we're not at the end
    if (historyIndex < historyStack.length - 1) {
      historyStack = historyStack.slice(0, historyIndex + 1)
    }
    // Add new state
    historyStack.push({ html, description })
    // Limit history size
    if (historyStack.length > MAX_HISTORY) {
      historyStack.shift()
    } else {
      historyIndex++
    }
  }
  
  // Undo: go back in history
  function undo(): boolean {
    if (historyIndex > 0) {
      historyIndex--
      const state = historyStack[historyIndex]
      void props.onContentChange?.(wrapHtmlContent(state.html, props.content))
      return true
    }
    return false
  }
  
  // Redo: go forward in history
  function redo(): boolean {
    if (historyIndex < historyStack.length - 1) {
      historyIndex++
      const state = historyStack[historyIndex]
      void props.onContentChange?.(wrapHtmlContent(state.html, props.content))
      return true
    }
    return false
}
  
  // Sync archiving prop with dialog state
  createEffect(() => {
    setArchiveDialogOpen(props.archiving ?? false)
  })
  
  // subtype 自定义归档上传(SPEC-DES-007 §7.2):handler 实现了 archiveUpload 才走这里,
  // 其他 subtype 仍走下面的 handleArchiveConfirm,行为不变
  const archiveUpload = createMemo(() => getSubtypeHandler(props.subtype)?.archiveUpload)

  async function handleArchiveUploadConfirm(data: ArchiveConfirmData): Promise<void> {
    const upload = archiveUpload()
    if (!upload) return
    const m = local.model.current()
    const ctx: SubtypeHandlerContext = {
      tab: {
        id: props.tabId ?? "",
        title: props.tabTitle ?? "",
        type: "html",
        subtype: props.subtype,
        content: props.content,
        filePath: props.filePath,
        commentFilePath: props.commentFilePath,
        sessionId: props.sessionId,
        createdAt: new Date(),
      } as ResultTab,
      showOctoToast,
      tracker,
      getDesktopApi,
      extractCodeBlock,
      usePixsoTransport,
      sdk,
      sync,
      modelKey: m ? { providerID: m.provider.id, modelID: m.id } : undefined,
      sessionId: props.sessionId,
      sdkDirectory: props.sdkDirectory,
      workspaceKind: props.workspaceKind,
    }
    const result = await upload.onConfirm(ctx, data)
    if (!result) return
    setArchiveSuccessPath(result.path)
    setArchiveSuccessLink({ url: result.viewUrl })
    setArchiveSuccessOpen(true)
  }

  /** 成功弹窗的查看链接:自定义归档用它返回的链接(可能没有),否则是 HTML 交付件的预览地址 */
  const archiveShareLink = (): string | undefined => {
    const custom = archiveSuccessLink()
    if (custom) return custom.url
    return `${getArchiveBaseUrl()}/developerPreview/designAgent/index.html?uniqueId=${archiveSuccessUniqueId()}`
  }

  // Handle archive confirm
  async function handleArchiveConfirm(data: ArchiveConfirmData): Promise<void> {
    const isLoggedIn = !!localStorage.getItem("uiplusToken")
    const fileName = getArtifactFilename(props.filePath).replace(/\.html?$/i, "")
    const taskId = `archive-${Date.now()}`
    
    // 创建任务
    TaskStore.add([{
      key: taskId,
      taskId,
      type: "archive",
      serviceType: "octo_archive",
      name: fileName,
      size: 0,
      status: "in_progress",
      hasProgress: false,
      canCancel: false,
      createdAt: Date.now(),
    }])
    
    tracker.interaction({ 
      module: "design", 
      name: "confirm-archive", 
      extend: JSON.stringify({ 
        isLoggedIn,
        isOverwrite: data.isOverwrite,
        spaceType: data.spaceType 
      }) 
    })
    
    const overlay = document.querySelector('.archive-dialog-overlay') as HTMLElement | null
    const collisionOverlay = document.querySelector('.archive-collision-overlay') as HTMLElement | null
    
    try {
      if (!iframeRef) {
        TaskStore.error([{ key: taskId, status: "error" }])
        showOctoToast({ title: "归档失败", description: "无法获取页面内容" })
        return
      }
      if (shouldUseExternalUrl()) {
        TaskStore.error([{ key: taskId, status: "error" }])
        showOctoToast({ title: "归档失败", description: "外部 URL 不支持归档" })
        return
      }

      if (overlay) {
        overlay.style.display = 'none'
      }
      if (collisionOverlay) {
        collisionOverlay.style.display = 'none'
      }

      await new Promise(resolve => requestAnimationFrame(resolve))
      await new Promise(resolve => requestAnimationFrame(resolve))

      const screenshotBlob = await capturePageScreenshot(iframeRef)
      
      if (overlay) {
        overlay.style.display = ''
      }
      
      const comments = savedComments()
      
      // 从文件系统读取最新 HTML 内容
      const api = getDesktopApi()
      let htmlContent: string
      
      if (api?.readFileBuffer && props.filePath) {
        const buffer = await api.readFileBuffer(props.filePath)
        if (buffer) {
          htmlContent = decodeHtmlBytes(new Uint8Array(buffer))
        } else {
          htmlContent = props.content
        }
      } else {
        htmlContent = props.content
      }
      
      htmlContent = extractHtmlContent(htmlContent)
      
      // 归档钩子：subtype 可提供要塞进 src/ 的代码包（如 prototype 的 eview-react 产物）
      let srcFiles: { path: string; content: string | Uint8Array }[] | null = null
      let previewExtraRels: string[] = []
      const handler = getSubtypeHandler(props.subtype)
      if (handler?.buildArchiveSrc && props.tabId) {
        const m = local.model.current()
        const modelKey = m ? { providerID: m.provider.id, modelID: m.id } : undefined
        const ctx: SubtypeHandlerContext = {
          tab: {
            id: props.tabId,
            title: props.tabTitle ?? "",
            type: "html",
            subtype: props.subtype,
            content: props.content,
            filePath: props.filePath,
            commentFilePath: props.commentFilePath,
            sessionId: props.sessionId,
            createdAt: new Date(),
          } as ResultTab,
          showOctoToast,
          tracker,
          getDesktopApi,
          extractCodeBlock,
          observedUrlsGetter: () => iframeRef ? resourceTracker.getPaths(iframeRef) : [],
          usePixsoTransport,
          sdk,
          sync,
          modelKey,
          sessionId: props.sessionId,
          sdkDirectory: props.sdkDirectory,
          workspaceKind: props.workspaceKind,
        }
        // 混合 prototype 的 a2ui-data 以 dataPath: './...' JS 字面量引用，静态正则抓不到、
        // 运行时 observedUrls 时序不稳定——按 getA2uiDataRelativePaths 显式列出，确定性地补进 preview/。
        if (props.subtype === "prototype") {
          try {
            previewExtraRels = await getA2uiDataRelativePaths(ctx)
          } catch (err) {
            console.warn("[Archive] getA2uiDataRelativePaths failed:", err)
          }
        }
        try {
          const r = await handler.buildArchiveSrc(ctx)
          if (r) {
            srcFiles = r.files
          } else if (props.subtype === "prototype") {
            showOctoToast({ title: "代码包生成失败，已跳过 src/" })
          }
        } catch (err) {
          console.warn("[Archive] buildArchiveSrc failed:", err)
          if (props.subtype === "prototype") showOctoToast({ title: "代码包生成失败，已跳过 src/" })
        }
      }
      
      // prototype 归档补 preview/ 本地资源目录（绕过静态正则 + observedUrls 时序局限）：
      //  ① htmlDir/assets —— 顶层 assets 软链布局（HTML 引用 ./assets/index.js，无 hash）；不存在则 archive-utils 逐目录 try/catch 跳过。
      //  ② previewdist 运行时 —— 混合/previewdist 布局（HTML 引用 ./previewdist/PreviewRenderer.js，distPath='./previewdist'，
      //     PreviewRenderer 运行时再动态加载 ./previewdist/assets/index.js + CSS + 字体 + index.prototype.html）。
      //     兼容真实目录与软链两种形态：优先页内 htmlDir/previewdist（内容与其 PreviewRenderer.js 自洽）；
      //     若 listDirectory 不跟随软链 / 目录不存在导致拿不到文件，回退 getPreviewDistDir() 真实路径
      //     （开发态 packages/previewdist、安装态 resources/previewdist；pattern 归档同此路径，见 pattern-archive-utils.ts）。
      //     两者经 previewExtraDirs 的 relativeTo(htmlDir, …) → 'previewdist' 写到 preview/previewdist/，对上 HTML 的 ./previewdist/ 引用。
      const htmlDir = props.filePath ? dirname(props.filePath).replace(/\\/g, "/") : ""
      const previewExtraDirs: string[] = []
      if (props.subtype === "prototype" && htmlDir) {
        previewExtraDirs.push(joinPath(htmlDir, "assets"))
        const desktopApi = getDesktopApi()
        // 仅当页引用 ./previewdist/ 时才补 previewdist 运行时（避免顶层-assets 布局无谓打包共享运行时）：
        if (/\.\/previewdist\//i.test(htmlContent)) {
          const previewdistDir = joinPath(htmlDir, "previewdist")
          const listDirectory = desktopApi?.listDirectory
          let usePreviewdistDir = false
          if (listDirectory) {
            try {
              const entries = await listDirectory(previewdistDir)
              usePreviewdistDir = entries.some(e => e.type === "file")
            } catch { /* 软链未跟随 / 目录不存在 → 走回退 */ }
          }
          if (usePreviewdistDir) {
            previewExtraDirs.push(previewdistDir)
          } else {
            const getPreviewDistDir = desktopApi?.getPreviewDistDir
            if (getPreviewDistDir) {
              try { previewExtraDirs.push(await getPreviewDistDir()) } catch {}
            }
          }
        }
      }

      // prototype：抓 iframe 实时 DOM 快照，用于在 data/components.json 记录
      // [dom-picker-component] 元素的精准选择器（该属性由 Vue 运行时注入，磁盘 HTML 没有）
      const prototypeSnapshotHtml = props.subtype === "prototype" ? await getIframeSnapshot() : undefined

      // 归档按子类型走独立入口：prototype → archive-prototype.ts（components.json +
      // 旧引用放置逻辑）；其余 → archive-utils.ts（NCA 引用镜像）
      const archiveOptions = {
        comments,
        screenshotBlob,
        htmlContent,
        htmlFileName: getArtifactFilename(props.filePath),
        htmlFilePath: props.filePath || "",
        sessionId: props.sessionId || "",
        projectDir: props.sdkDirectory || "",
        observedUrls: iframeRef ? resourceTracker.getPaths(iframeRef) : [],
        srcFiles,
        previewExtraDirs,
        previewExtraRels,
      }
      const zipBlob = props.subtype === "prototype"
        ? await createPrototypeArchiveZip({ ...archiveOptions, prototypeSnapshotHtml })
        : await createArchiveZip(archiveOptions)
      
      if (isLoggedIn) {
        let uploadResult: { success: boolean }
        let uniqueId: string = ""
        
        if (data.isOverwrite && data.existingDeliverableId && data.existingDocId) {
          await uploadCover(data.existingDeliverableId, screenshotBlob)
          uploadResult = await uploadVersion(data.existingDocId, zipBlob)
          uniqueId = data.existingDocId
        } else {
          const existingNames = data.existingDeliverables.map(d => d.fileName)
          const newFileName = getNextAvailableFileName(fileName, existingNames)
          const newDeliverable = await createDeliverable(data.teamId, newFileName)
          await uploadCover(newDeliverable.deliverableId, screenshotBlob)
          uploadResult = await uploadVersion(newDeliverable.uniqueId, zipBlob)
          uniqueId = newDeliverable.uniqueId
        }
        
        if (!uploadResult.success) {
          throw new Error("归档上传失败")
        }
        
        TaskStore.finish([{ key: taskId, status: "completed" }])
        
        const pathStr = buildArchivePath({
          spaceType: data.spaceType,
          productName: data.productName,
          versionDeliveryName: data.versionDeliveryName,
          folderName: data.folderName
        })
        setArchiveSuccessPath(pathStr)
        setArchiveSuccessUniqueId(uniqueId)
        setArchiveSuccessOpen(true)
        showOctoToast({ title: "归档成功" })
      } else {
        const zipFileName = `${fileName}-archive.zip`
        const url = URL.createObjectURL(zipBlob)
        const a = document.createElement("a")
        a.href = url
        a.download = zipFileName
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        
        TaskStore.finish([{ key: taskId, status: "completed" }])
        showOctoToast({ title: "归档完成", description: "ZIP文件已下载" })
      }
    } catch (err) {
      if (overlay) {
        overlay.style.display = ''
      }
      if (collisionOverlay) {
        collisionOverlay.style.display = ''
      }
      console.error("[Archive] Failed:", err)
      TaskStore.error([{ key: taskId, status: "error" }])
      showOctoToast({ title: "归档失败", description: err instanceof Error ? err.message : String(err) })
      throw err
    }
  }
  
// ★ Cache annotated HTML when content changes (ensure element IDs match)
createEffect(on(() => props.content, () => {
  const html = extractHtmlContent(props.content)
  const annotated = annotateElementsWithIds(html)
  setAnnotatedHtmlCache(annotated)
}))
  
// Initialize floating position on first edit
createEffect(() => {
    if (props.editing && editTarget() && !editPanelPosition()) {
      // Calculate initial position (right side with padding)
      const canvasWidth = iframeRef?.parentElement?.getBoundingClientRect()?.width || 800
      const panelWidth = 268
      const padding = 12
      setEditPanelPosition({
        left: Math.max(padding, canvasWidth - panelWidth - padding),
        top: padding
      })
    }
  })

// Initialize floating position on first inspect
createEffect(() => {
  if (props.inspectPanel && inspectTarget() && !inspectPanelPosition()) {
    const canvasWidth = iframeRef?.parentElement?.getBoundingClientRect()?.width || 800
    const panelWidth = 320
    const padding = 12
    setInspectPanelPosition({
      left: Math.max(padding, canvasWidth - panelWidth - padding),
      top: padding
    })
  }
})

/** Request selected element outerHTML from iframe bridge (od:get-element-html → od:element-html) */
const requestElementHtml = (id: string): Promise<string | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMsg)
      resolve(null)
    }, 3000)
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframeRef?.contentWindow) return
      const d = e.data
      if (!d || d.type !== "od:element-html" || d.id !== id) return
      clearTimeout(timer)
      window.removeEventListener("message", onMsg)
      resolve(typeof d.html === "string" ? d.html : null)
    }
    window.addEventListener("message", onMsg)
    iframeRef?.contentWindow?.postMessage({ type: "od:get-element-html", id }, "*")
  })

/** 小弹窗确认：上报「保存到资产库(局部)」上传请求，ZIP 在上传弹窗确认时才构建 */
const requestAssetUpload = (target: ManualEditTarget, name: string) => {
  props.onAssetUploadRequest?.({
    variant: "partial",
    title: "保存到资产库(局部)",
    name: `${name}.zip`,
    buildZip: async () => {
      tracker.interaction({ module: "design", name: "save-to-asset-partial" })
      // 并行拉取：元素 outerHTML + 完整页面快照（live DOM，含运行时注入的样式）
      const [html, snapshot] = await Promise.all([requestElementHtml(target.id), getIframeSnapshot()])
      if (!html) throw new Error("无法读取选中元素内容")
      const { createPartialAssetsZip } = await import("../../utils/html-assets-zip")
      return await createPartialAssetsZip({
        fragmentHtml: html,
        // 快照失败（超时/无 iframe）回退 props.content 提取的源 HTML，样式尽力而为
        pageHtml: snapshot || extractHtmlContent(props.content),
        htmlFilePath: props.filePath || "",
        fileNameInZip: `${name}.html`,
      })
    },
  })
}

// Initialize floating position on first comment
createEffect(() => {
  // canvasEditing 下评论不经过旧互斥态（canvasTool 直驱 bridge），门控同步放开
  if ((props.commenting || props.canvasEditing) && commentTarget() && !commentPanelPosition()) {
    const canvasWidth = iframeRef?.parentElement?.getBoundingClientRect()?.width || 800
    const panelWidth = 340
    const padding = 12
    setCommentPanelPosition({
      left: Math.max(padding, canvasWidth - panelWidth - padding),
      top: padding
    })
  }
})

  /** 线程回复/解决：读-改-写已有评论（POST /comment/file 整条覆盖）后重载图钉 */
  const updateCommentThread = async (base: FileComment, update: (c: FileComment) => FileComment) => {
    if (!props.sdkUrl || !props.sdkDirectory) return
    const updated = update({ ...base })
    try {
      const res = await fetch(`${props.sdkUrl}/comment/file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...directoryHeader(props.sdkDirectory) },
        body: JSON.stringify({ ...commentBodyFields(), commentFilePath: commentKeyFor(updated.filePath), comment: { ...updated, updatedAt: Date.now() } }),
      })
      if (!res.ok) throw new Error(`Update comment failed: ${res.status}`)
      setSavedComments(prev => prev.map(c => c.id === updated.id ? updated : c))
      if (editingComment()?.id === updated.id) setEditingComment(updated)
      pushPins()
    } catch (err) {
      console.error('[Comment] Update thread failed:', err)
      showOctoToast({ title: "评论更新失败", variant: "error" })
    }
  }
  /** @Octo 发送后登记待写回（make/index 在 session.idle 后回填 Octo 回复，M7.7） */
  const dispatchCommentSent = (commentId: string, filePath: string) => {
    // sessionId 空串归一为 undefined（避免下游 "" ?? 不回退的坑）
    window.dispatchEvent(new CustomEvent("octo:comment-sent", { detail: { commentId, commentFilePath: commentKeyFor(filePath), sessionId: props.sessionId || undefined } }))
  }
  const handleCommentReply = (text: string, sendToOcto: boolean) => {
    const now = Date.now()
    const c = editingComment()
    if (!c) return
    void updateCommentThread(c, (cur) => ({
      ...cur,
      msgs: [...(cur.msgs || []), { id: `m-${now}`, who: getCommenterInfo().commenterName || "me", text, at: sendToOcto, t: now, state: sendToOcto ? "sent" : undefined }],
      resolved: false,
    })).then(() => {
      if (sendToOcto) {
        dispatchCommentSent(c.id, c.filePath)
        void sendTextToAgent(
          `[来自评论「${c.label}」 · 选择器: ${c.selector}]\\n${text}\\n（回复请写回评论线程）`,
          { source: "comment-octo" },
        )
      }
    })
  }
  const handleCommentResolve = (resolved: boolean) => {
    const c = editingComment()
    if (!c) return
    void updateCommentThread(c, (cur) => ({
      ...cur,
      resolved,
      resolvedAt: resolved ? Date.now() : undefined,
      resolvedBy: resolved ? getCommenterInfo().commenterName : undefined,
    }))
  }
  /** 全部评论浮窗的解决入口（不依赖线程是否打开） */
  const resolveComment = (c: FileComment, resolved: boolean) => {
    void updateCommentThread(c, (cur) => ({
      ...cur,
      resolved,
      resolvedAt: resolved ? Date.now() : undefined,
      resolvedBy: resolved ? getCommenterInfo().commenterName : undefined,
    }))
  }
  // 打开线程时清除该评论的未读标记
  createEffect(() => {
    const c = editingComment()
    if (!c) return
    if (unreadComments().has(c.id)) {
      setUnreadComments((prev) => {
        const next = new Set(prev)
        next.delete(c.id)
        return next
      })
    }
  })

// Load comments when file path or session ID changes
createEffect(() => {
  if (!props.filePath) return
  if (!props.sessionId && !projectScope()) return
  if (shouldUseExternalUrl()) return

  const loadComments = async () => {
    if (!props.sdkUrl || !props.sdkDirectory) return
    if (!props.sessionId && !projectScope()) return

    try {
      const res = await fetch(`${props.sdkUrl}/comment/file?${commentQueryString({ commentFilePath: commentKeyFor(props.filePath || '') })}`, {
        headers: { ...directoryHeader(props.sdkDirectory) }
      })
      if (!res.ok) {
        if (res.status === 404) {
          setSavedComments([])
          return
        }
        throw new Error(`Load comments failed: ${res.status}`)
      }

      const data = await res.json()
      const comments: FileComment[] = data.comments || []
      setSavedComments(comments)

      iframeRef?.contentWindow?.postMessage(
        { type: "od:comment-saved-pins", comments },
        "*"
      )
    } catch (err) {
      console.error('[Comment] Load failed:', err)
    }
  }


  loadComments()
})
  
  // Flush pending styles to HTML (Save button) - uses iframe snapshot for ID match
  async function flushManualEditStyleSave(): Promise<boolean> {
    const pending = manualEditPendingStyle
    const target = editTarget()
    const draft = editDraft()

    if (!target) return true

    // Subtypes that delegate saving to the agent must not write the file directly.
    // Esc / element-switch revert the pending preview instead of saving.
    if (props.onSaveLocalEdit) {
      cancelManualEditStyleDraft()
      return true
    }
    
    // ★ Get HTML snapshot from iframe (guaranteed ID match)
    const html = await getIframeSnapshot()

    // Apply all patches (styles + text/href if changed)
    let result: { ok: boolean; source: string; error?: string } = { ok: true, source: html }
    let hasChanges = false
    let description = "Edit styles"

    // Apply styles if pending
    if (pending && pending.styles) {
      result = applyManualEditPatch(result.source, {
        id: target.id,
        kind: 'set-style',
        styles: pending.styles
      })
      manualEditPendingStyle = null
      hasChanges = true
      description = `Edit ${pending.label || target.label} styles`
    }
    
    // Apply text content if pending (for text/mixed elements)
    const pendingText = manualEditPendingText
    if (result.ok && pendingText && pendingText.id === target.id && (target.kind === 'text' || target.kind === 'mixed')) {
      result = applyManualEditPatch(result.source, {
        id: target.id,
        kind: 'set-text',
        value: pendingText.text
      })
      manualEditPendingText = null
      hasChanges = true
      description = `Edit ${target.label} text`
    }
    
    // Apply link if pending (for link elements)
    if (result.ok && pendingText && pendingText.id === target.id && target.kind === 'link') {
      result = applyManualEditPatch(result.source, {
        id: target.id,
        kind: 'set-link',
        text: pendingText.text || '',
        href: pendingText.href || ''
      })
      manualEditPendingText = null
      hasChanges = true
      description = `Edit ${target.label} link`
    }
    
    if (result.ok) {
      const cleanSource = cleanBridgeContent(result.source)
      const wrapped = wrapHtmlContent(cleanSource, props.content)
      await props.onContentChange?.(wrapped)
      if (hasChanges) {
        pushHistory(cleanSource, description)
        // 文字/链接修改只在 HTML source 层面应用,不像样式那样通过 postMessage 实时预览到 DOM。
        props.onRefreshNeeded?.()
      }
      return true
    }
    
    console.error('[Edit] Flush failed:', result.error)
    return false
  }
  
  // Get HTML snapshot from iframe (Promise wrapper for async usage)
  function getIframeSnapshot(): Promise<string> {
    return new Promise((resolve) => {
      const iframe = iframeRef
      if (!iframe?.contentWindow) {
        resolve("")
        return
      }

      const handleSnapshot = (e: MessageEvent) => {
        if (e.source !== iframe.contentWindow) return
        const d = e.data
        if (d && d.type === "od:html-snapshot") {
          window.removeEventListener("message", handleSnapshot)
          resolve(d.html)
        }
      }

      window.addEventListener("message", handleSnapshot)
      iframe.contentWindow.postMessage({ type: "od:get-html-snapshot" }, "*")

      // Timeout fallback
      setTimeout(() => {
        window.removeEventListener("message", handleSnapshot)
        resolve("")
      }, 500)
    })
  }

  // ── 画布直接编辑：提交管线（结构操作/双击文字共用）────────────────────────
  // DOM 变更落定后取全量快照 → 剥 bridge → 包回 markdown code block → 连同 EditOp 上抛。
  // 父级（make/index）负责：写文件 + editSession.recordOp（撤销/自动保存）。
  let pendingDuplicate: string | null = null
  /** 动态页面统一拦截：toast 提示走评论/问 Octo（返回 true = 已拦截） */
  const blockDynamicEdit = (): boolean => {
    if (props.canvasEditing && pageDynamic() === true) {
      showOctoToast({ title: "动态内容", description: "手改刷新后会丢，请用评论或问 Octo 修改" })
      return true
    }
    return false
  }

  async function commitContent(label: string) {
    if (!props.canvasEditing) return
    if (blockDynamicEdit()) return
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const after = await getIframeSnapshot()
    if (!after) return
    const clean = cleanBridgeContent(after)
    const wrapped = wrapHtmlContent(clean, props.content)
    await props.onContentChange?.(wrapped, { label, before: props.content, after: wrapped })
  }

  function cutText(t: string, n = 10) {
    const s = (t ?? "").replace(/\s+/g, " ").trim()
    return s.length > n ? s.slice(0, n) + "…" : s
  }

  /** 删除选中元素（bridge 已处理 DOM remove）——动态页面拦截 */
  function commitDeleteSelection() {
    if (blockDynamicEdit()) return
    const target = modelEditTarget()
    if (!target) return
    iframeRef?.contentWindow?.postMessage({ type: "od:delete-element", elementId: target.dataOdId }, "*")
    setModelEditTarget(null)
    props.onSelectionChange?.(null)
    void commitContent(`删除 ${target.label || target.tagName}`).then(() => {
      showOctoToast({ title: `已删除「${target.label || target.tagName}」`, action: { label: "撤销", onClick: () => props.onCanvasUndo?.() } })
    })
  }

  /** 复制选中元素（bridge 回报 od:element-created 后选中副本并提交）——动态页面拦截 */
  function commitDuplicateSelection() {
    if (blockDynamicEdit()) return
    const target = modelEditTarget()
    if (!target) return
    const name = target.label || target.tagName
    pendingDuplicate = name
    iframeRef?.contentWindow?.postMessage({ type: "od:duplicate-element", elementId: target.dataOdId }, "*")
  }

  /** 上移/下移选中元素——动态页面拦截 */
  function commitMoveSelection(dir: "up" | "down") {
    if (blockDynamicEdit()) return
    const target = modelEditTarget()
    if (!target) return
    iframeRef?.contentWindow?.postMessage({ type: "od:move-element", elementId: target.dataOdId, dir }, "*")
    iframeRef?.contentWindow?.postMessage({ type: "od:track-rect", elementId: target.dataOdId }, "*")
    void commitContent(`${target.label || target.tagName} ${dir === "up" ? "上移" : "下移"}`)
  }
  
  // Cancel pending changes (reset iframe to original)
  function cancelManualEditStyleDraft() {
    const pendingStyle = manualEditPendingStyle
    const pendingText = manualEditPendingText
    const target = editTarget()
    
    manualEditPendingStyle = null
    manualEditPendingText = null
    
    if (!target) return
    
    // Reset styles in iframe
    if (pendingStyle) {
      const html = extractHtmlContent(props.content)
      const sourceStyles = inspectorManualEditStyles(target, html)
      
      const resetStyles: Partial<ManualEditStyles> = {}
      MANUAL_EDIT_STYLE_PROPS.forEach(key => {
        resetStyles[key] = sourceStyles[key] ?? ''
      })
      
      iframeRef?.contentWindow?.postMessage(
        { type: "od:edit-preview-style", id: pendingStyle.id, styles: resetStyles, version: 999 },
        "*"
      )
    }
    
    // Reset draft text to original
    if (pendingText) {
      const html = extractHtmlContent(props.content)
      const fields = readManualEditFields(html, target.id)
      const originalText = fields.text ?? target.fields.text ?? target.text ?? ''
      setEditDraft(prev => ({
        ...prev,
        text: originalText,
        href: fields.href ?? target.fields.href ?? '',
      }))
      // Revert live text preview in iframe
      if (target.kind === 'text' || target.kind === 'mixed') {
        iframeRef?.contentWindow?.postMessage(
          { type: "od:edit-text", elementId: target.id, value: originalText },
          "*"
        )
      }
    }
  }
  
  // Reapply saved overrides after iframe loads
  createEffect(() => {
    const iframe = iframeRef
    const overrides = savedOverrides()
    if (!iframe || overrides.length === 0) return
    
    const reapplyOverrides = () => {
      overrides.forEach((override: { elementId: string; prop: string; value: string }) => {
        iframe.contentWindow?.postMessage(
          { type: "od:inspect-set", elementId: override.elementId, prop: override.prop, value: override.value },
          "*"
        )
      })
    }
    
    reapplyOverrides()
    iframe.addEventListener("load", reapplyOverrides)
    onCleanup(() => iframe.removeEventListener("load", reapplyOverrides))
  })
  
  // Keyboard shortcuts (Undo/Redo always available, Escape only in edit mode)
  createEffect(() => {
    if (props.canvasEditing) return
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+Z: Undo (global - always available when history exists)
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
        return
      }

      // Ctrl+Y or Ctrl+Shift+Z: Redo (global - always available when future history exists)
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        e.preventDefault()
        redo()
        return
      }

      // Escape: Exit edit mode (only when editing AND editTarget is set)
      if (props.editing && editTarget() && e.key === 'Escape') {
        e.preventDefault()
        void (async () => {
          const ok = await flushManualEditStyleSave()
          if (ok) {
            setEditTarget(null)
            manualEditPendingStyle = null
          }
        })()
      }
    }
    
    window.addEventListener('keydown', handleKeyDown)
    onCleanup(() => window.removeEventListener('keydown', handleKeyDown))
  })
  
  // Initialize history on mount (before any keyboard events)
  onMount(() => {
    initHistory(extractHtmlContent(props.content))
    if (iframeRef && !shouldUseExternalUrl()) resourceTracker.observe(iframeRef)
    if (!shouldUseExternalUrl()) {
      props.observedUrlsGetter?.(() => iframeRef ? resourceTracker.getPaths(iframeRef) : [])
    }
    props.registerIframePostMessage?.((data) => iframeRef?.contentWindow?.postMessage(data, "*"))
    props.iframeElementGetter?.(() => iframeRef)
  })

  const zoomStepKey = (dir: 1 | -1) => setZoomLevel((z) => Math.max(0.25, Math.min(2, Math.round(z * (1 + dir * 0.08) * 100) / 100)))
  createEffect(() => {
    if (!props.canvasEditing) return
    onCleanup(attachCanvasKeymap(
      window,
      {
        onToggleInteractionMode: () => props.onInteractionModeChange?.(),
        onUndo: () => props.onCanvasUndo?.(),
        onRedo: () => props.onCanvasRedo?.(),
        onManualSave: () => window.dispatchEvent(new CustomEvent("octo:version-open-save")),
        onEscape: () => props.onSelectionChange?.(null),
        onSetTool: (t) => setCanvasTool(t),
        onOpenAsk: () => setAskBarOpen(true),
        onTogglePropsPanel: () => setPropsPanelOpen((v) => !v),
        onEnter: () => {
          const id = untrack(() => modelEditTarget())?.dataOdId
          if (id) iframeRef?.contentWindow?.postMessage({ type: "od:select-descendant", elementId: id }, "*")
        },
        onDeleteSelection: () => {
          if (untrack(() => modelEditTarget())) commitDeleteSelection()
        },
        onDuplicateSelection: () => commitDuplicateSelection(),
        onMoveSelection: (dir) => commitMoveSelection(dir),
        onZoomIn: () => zoomStepKey(1),
        onZoomOut: () => zoomStepKey(-1),
        onZoomReset: () => setZoomLevel(1),
      },
      (e) => {
        if (!props.tabActive || props.disabled) return false
        // 播放预览中仅 P（退出播放）可用——demo 同款 if(k==='p')…if(playing)return
        if (props.interactionMode === "play") {
          const key = e.key.toLowerCase()
          const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
          if (!(plain && key === "p")) return false
        }
        return true
      },
    ))
  })

  // refreshKey 变化时清空资源 URL 集合（旧数据来自上一次加载）
  createEffect(on(() => props.refreshKey, () => {
    if (iframeRef && !shouldUseExternalUrl()) resourceTracker.reset(iframeRef)
  }))

  onCleanup(() => {
    resourceTracker.disposeAll()
  })

  const srcdoc = createMemo(() => {
    const html = extractHtmlContent(props.content)
    const key = props.refreshKey ?? 0
    return buildSrcdoc(html, {
      focusGuard: true,
      palette: !!props.palette,
      initialPalette: props.palette ?? null,
      picker: true,
      inspectBridge: true,
      editBridge: true,
      modelEditBridge: true,
      snapshotBridge: true,
      commentBridge: true,
      assessmentBridge: true,
      resourceCollectorBridge: true,
      annotateElements: true,
    }) + (key > 0 ? `<script data-refresh-key="${key}"></script>` : "")
  })

  const shouldUseExternalUrl = createMemo(() => {
    return /^https?:\/\//i.test(props.filePath || "") || fastuiName() !== null
  })

  // ── fastui 预览(SPEC-DES-004)──────────────────────────────────────
  // 卡片只记产物(fastui://<产物名>),不记端口。打开时向主进程当场取地址;状态迁移、超时与
  // 「刷新不闪」都在 utils/fastui-preview.ts 里(有单测),这里只负责接线。
  const [fastui, setFastui] = createSignal<FastuiPreviewState>({ phase: "resolving" })
  const fastuiPreview = createFastuiPreviewController({ onState: setFastui })
  onCleanup(() => fastuiPreview.dispose())
  const [fastuiAttempt, setFastuiAttempt] = createSignal(0)
  /** 下一次取地址走「结束当前服务并重起」;由「重新编译」按钮置位 */
  let fastuiRestartNext = false

  createEffect(
    // 工作区与会话也在依赖里:目标是「会话 + 产物」,不能只看产物名(不同对话可以有同名产物)
    on(
      [fastuiName, () => props.sessionId, () => props.sdkDirectory, () => props.refreshKey ?? 0, fastuiAttempt],
      ([name]) => {
        if (name === null) return
        const restart = fastuiRestartNext
        fastuiRestartNext = false
        fastuiPreview.request({
          api: getDesktopApi(),
          workspaceDir: props.sdkDirectory || null,
          sessionId: props.sessionId || null,
          name,
          restart,
        })
      },
    ),
  )

  const recompileFastui = () => {
    fastuiRestartNext = true
    setFastuiAttempt((n) => n + 1)
  }

  // ── 本地预览服务的就绪门禁(SPEC-DES-001 §8.6.5)─────────────────────
  // 重启后点预览卡片白屏、切走再切回就好:iframe 早于 dev server listen 就挂了 src,
  // 拿到 ERR_CONNECTION_REFUSED 之后**不会自己重试**,就一直白着。
  // 修法是端口没通就先别挂 src —— 跨源 iframe 的加载失败未必触发 onerror,拿不到可靠信号,
  // 主动探测端口才是确定的判据。只管 127.0.0.1/localhost,其他外链行为完全不变。
  //
  // **门禁必须是"尽力而为的等待",不能是"通不过就锁死"**:渲染进程的 origin 是自定义
  // scheme,向 loopback 发跨源子资源请求还要过 Chromium 的 Private Network Access
  // 那一关(no-cors 不豁免)。万一探测在真机上根本不可用,恒不放行就把"白屏但切 tab
  // 能恢复"变成了"永远打不开",比改动前更糟。所以超时后降级为直接挂 src,让 iframe
  // 自己去撞 —— 最坏等价于改动前的行为。
  //
  // 门禁范围比 fastui 宽(任意 loopback URL 都走),因为"等本地服务起来再挂 iframe"
  // 对任何本地预览都成立;所以覆盖层文案保持中性,不写 fastui 专属的说法。
  // fastui 卡片有自己的一套(见上),这里只管其他本地服务
  const needsReadyGate = createMemo(
    () => shouldUseExternalUrl() && fastuiName() === null && isLocalPreviewUrl(props.filePath),
  )
  const [previewReady, setPreviewReady] = createSignal(false)
  const [previewTimedOut, setPreviewTimedOut] = createSignal(false)

  // 首次编译 1–3 分钟(§8.6.1),上限取同量级
  const PROBE_INTERVAL_MS = 1000
  const PROBE_TIMEOUT_MS = 3 * 60 * 1000
  const PROBE_ATTEMPT_TIMEOUT_MS = 5000

  createEffect(on([needsReadyGate, () => props.filePath], ([gate, url]) => {
    if (!gate || !url) {
      setPreviewReady(true)
      setPreviewTimedOut(false)
      return
    }
    setPreviewReady(false)
    setPreviewTimedOut(false)

    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let inflight: AbortController | undefined
    const deadline = Date.now() + PROBE_TIMEOUT_MS

    const probe = async () => {
      if (disposed) return
      const controller = new AbortController()
      inflight = controller
      // 端口开着但不回应时 fetch 会一直挂,不设上限就再也不会重试
      const abortTimer = setTimeout(() => controller.abort(), PROBE_ATTEMPT_TIMEOUT_MS)
      try {
        // no-cors 拿到的是 opaque response,读不了内容 —— 但"连上了"这件事已经确定
        await fetch(url, { method: "GET", mode: "no-cors", cache: "no-store", signal: controller.signal })
        if (!disposed) setPreviewReady(true)
        return
      } catch {
        /* 还没 listen(或本次探测超时),继续等 */
      } finally {
        clearTimeout(abortTimer)
        if (inflight === controller) inflight = undefined
      }
      if (disposed) return
      if (Date.now() >= deadline) {
        // 降级:放行 src、撤掉覆盖层。之后要么正常渲染(探测机制不可用但服务其实是通的),
        // 要么显示浏览器自己的错误页 —— 后者就是改动前的行为,不是回归。
        // 重试入口用 action bar 现成的刷新按钮:它 bump refreshKey,externalUrl 会重算出
        // 带新 _octo_v 的地址,iframe 重新加载。
        console.warn("[fastui] 本地预览端口探测超时,降级为直接加载", url)
        setPreviewTimedOut(true)
        return
      }
      timer = setTimeout(probe, PROBE_INTERVAL_MS)
    }
    void probe()

    onCleanup(() => {
      disposed = true
      if (timer) clearTimeout(timer)
      inflight?.abort()
    })
  }))

  const externalUrl = createMemo(() => {
    if (!shouldUseExternalUrl()) return undefined
    // 没通之前不挂 src:挂上去就是一次拿不回来的 ERR_CONNECTION_REFUSED。
    // 但超时之后一定要放行,否则探测不可用时就彻底进不去了(见上面的门禁说明)。
    if (needsReadyGate() && !previewReady() && !previewTimedOut()) return undefined
    let base = props.filePath!
    if (fastuiName() !== null) {
      // 地址还没取到就不挂 src:挂上去就是一次拿不回来的连接失败
      const fu = fastui()
      if (fu.phase !== "loading" && fu.phase !== "ready") return undefined
      base = fu.url
    }
    const key = props.refreshKey ?? 0
    if (key === 0) return base
    try {
      const u = new URL(base)
      u.searchParams.set("_octo_v", String(key))
      return u.toString()
    } catch {
      return base
    }
  })

  const shouldUseLocalUrl = createMemo(() => {
    return isElectronDesktop() && !!props.filePath && !shouldUseExternalUrl()
  })

  const localUrl = createMemo(() => {
    if (!shouldUseLocalUrl()) return undefined
    const key = props.refreshKey ?? 0
    return `${pathToLocalUrl(props.filePath!)}?v=${key}`
  })

  const shouldUseServeUrl = createMemo(() => {
    if (isElectronDesktop()) return false  // Electron 环境优先使用 local://
    if (!props.filePath || !props.sdkUrl) return false
    // 代码工作区:项目根内文件走项目级 serve (scope=project)
    if (projectScope()) {
      return !!props.sdkDirectory && getProjectRelativePath(props.filePath, props.sdkDirectory) !== null
    }
    if (!props.sessionId) return false
    const artifactInfo = getArtifactRelativePath(props.filePath)
    if (!artifactInfo) return false
    return artifactInfo.sessionId === props.sessionId
  })

  const serveUrl = createMemo(() => {
    if (!shouldUseServeUrl()) return undefined
    if (!props.sdkDirectory) return undefined
    if (projectScope()) {
      const rel = getProjectRelativePath(props.filePath!, props.sdkDirectory)
      if (rel === null) return undefined
      return getArtifactServeUrl(props.sdkUrl!, props.sdkDirectory, props.sessionId ?? "", rel, "project")
    }
    const artifactInfo = getArtifactRelativePath(props.filePath!)
    if (!artifactInfo) return undefined
    return getArtifactServeUrl(props.sdkUrl!, props.sdkDirectory, props.sessionId!, artifactInfo.relativePath)
  })

  // 3D 场景编辑态:?edit=1 让 index.3d.html 的 entry.ts 分流到 edit-main.ts,挂载内置编辑面板。
  // 仅对走真实 URL 的产物生效(localUrl/externalUrl/serveUrl);srcdoc 不支持。
  const iframeSrc = createMemo(() => {
    const base = shouldUseExternalUrl() ? externalUrl() : (shouldUseLocalUrl() ? localUrl() : (shouldUseServeUrl() ? serveUrl() : undefined))
    if (!base) return undefined
    if (!props.scene3dEditing) return base
    try {
      const u = new URL(base)
      u.searchParams.set('edit', '1')
      return u.toString()
    } catch (e) {
      console.warn('[scene3d] iframeSrc URL parse failed:', e, base)
      return base
    }
  })

  const iframeSandbox = () => {
    // Keep desktop 3D previews isolated while loading their relative assets through local://.
    if (props.subtype === '3d' && !props.scene3dEditing && shouldUseLocalUrl()) return "allow-scripts"
    return shouldUseExternalUrl()
      ? "allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
      : "allow-same-origin allow-scripts"
  }

  const [serveKey, setServeKey] = createSignal(0)

  createEffect(on(() => props.mode, async (mode) => {
    // Electron 环境不需要自动保存（local:// 直接读取文件）
    if (isElectronDesktop()) return
    if (!props.content?.trim()) return
    if (mode === "preview" && shouldUseServeUrl() && props.onSaveFile) {
      try {
        await props.onSaveFile(props.content)
        setServeKey(k => k + 1)
      } catch (err) {
        console.error("[HtmlRenderer] Failed to save file before preview:", err)
        showOctoToast({ title: "保存失败", description: "无法保存文件到磁盘" })
      }
    }
  }))

  // Send palette change via postMessage (avoids full re-render)
  const sendPalette = (id: PaletteId | null) => {
    iframeRef?.contentWindow?.postMessage({ type: "od:palette", palette: id }, "*")
  }

  // Sync palette on prop change
  createEffect(() => {
    if (props.mode === "preview" && iframeRef) {
      sendPalette(props.palette ?? null)
    }
  })

  // Listen to inspect messages from iframe
  createEffect(() => {
    const iframe = iframeRef
    if (!iframe || !props.inspecting) return

const handleMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow) return
    const d = e.data
    if (!d || typeof d !== "object") return

      if (d.type === "od:inspect-target" && d.clicked === true) {
        const target: InspectTarget = {
          elementId: d.elementId || null,
          tag: d.tag,
          selector: d.selector,
          text: d.text,
          position: d.position,
          style: d.style,
          htmlHint: d.htmlHint,
        }
        setInspectTarget(target)
        props.onInspectTarget?.(target)
      }

      if (d.type === "od:inspect-leave") {
        // Don't clear target while inspecting mode is active
        // User can click elsewhere to select new element or click Close button
        // This prevents panel from closing when mouse moves between iframe and panel
      }
    }

    window.addEventListener("message", handleMessage)
    onCleanup(() => window.removeEventListener("message", handleMessage))
  })

// Listen to edit messages from iframe
createEffect(() => {
  const iframe = iframeRef
  if (!iframe || (!props.editing && !props.assetPicking)) return

  const handleMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow) return
    const d = e.data
    if (!d || typeof d !== "object") return

    // ★ Handle in-place text edit commit
    if (d.type === "od-edit-text-commit") {
      const id = String(d.id)
      const value = String(d.value)
      
      // ★ Use iframe snapshot for ID match
      void (async () => {
        if (props.onSaveLocalEdit) {
          const target = d.target as ManualEditTarget | undefined
          if (target) {
            const before = typeof d.before === 'string' ? d.before : (target.fields.text ?? target.text ?? '')
            await props.onSaveLocalEdit({
              target,
              changes: [{ kind: 'text', before, after: value }],
            })
          }
          return
        }

        const html = await getIframeSnapshot()
        
        // Apply text patch
        const result = applyManualEditPatch(html, {
          id: id,
          kind: 'set-text',
          value: value
        })
        
        if (result.ok) {
          const cleanSource = cleanBridgeContent(result.source)
          props.onContentChange?.(wrapHtmlContent(cleanSource, props.content))
          pushHistory(cleanSource, `Edit text in-place`)
        } else {
          console.error("[Edit] In-place text edit failed:", result.error)
        }
      })()
      return
    }

    // ★ Handle focus transfer request from in-place editing
    if (d.type === "od:edit-focus-transfer") {
      // Move focus to outer document (enable HTML undo/redo)
      iframeRef?.blur()
      window.focus()
      return
    }

    if (d.type === "od:edit-selected") {
      if (mentionPanelOpen() || pendingLocalEditClose() || props.disabled) {
        if (mentionPanelOpen()) setCloseMentionTrigger(n => n + 1)
        return
      }
      window.dispatchEvent(new CustomEvent("design:element-selected"))
      const target: ManualEditTarget = d.target

      // 资产库局部选择：只记录目标并弹「保存到资产库(局部)」弹窗，不走 ManualEdit 草稿逻辑
      if (props.assetPicking) {
        setAssetPickTarget(target)
        iframe.contentWindow?.postMessage({ type: "od:edit-selected-target", id: target.id }, "*")
        return
      }

      // Save previous element's pending changes before switching
      const prevId = editTarget()?.id
      if (prevId && prevId !== target.id) {
        if (manualEditPendingStyle?.id === prevId || manualEditPendingText?.id === prevId) {
          const flushOk = flushManualEditStyleSave()
          if (!flushOk) {
            console.error("[Edit] Failed to flush pending changes before switch")
            return
          }
        }
      }
      
      setEditTarget(target)
      manualEditPendingStyle = null
      manualEditPendingText = null

      // Initialize draft from target + source
      const html = extractHtmlContent(props.content)
      const fields = readManualEditFields(html, target.id)
      manualEditInitialStyles = inspectorManualEditStyles(target, html)
      setEditDraft({
        text: fields.text ?? target.fields.text ?? target.text,
        href: fields.href ?? target.fields.href ?? '',
        src: fields.src ?? target.fields.src ?? '',
        alt: fields.alt ?? target.fields.alt ?? '',
        styles: manualEditInitialStyles,
        attributesText: JSON.stringify(readManualEditAttributes(html, target.id), null, 2),
        outerHtml: readManualEditOuterHtml(html, target.id) || target.outerHtml,
        fullSource: html,
      })
      
      // Send selected-target message to set persistent outline
      iframe.contentWindow?.postMessage(
        { type: "od:edit-selected-target", id: target.id },
        "*"
      )
    }

  }

  window.addEventListener("message", handleMessage)
  onCleanup(() => window.removeEventListener("message", handleMessage))
})

// Listen to 3D editor save messages from iframe (scene3d edit mode)
createEffect(() => {
  const iframe = iframeRef
  if (!iframe || !props.scene3dEditing || !props.onScene3dSave) return

  const handleMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow) return
    const d = e.data
    if (!d || typeof d !== "object") return
    if (d.type === "od:scene3d-save" && typeof d.payload === "string") {
      props.onScene3dSave!(d.payload)
    }
  }

  window.addEventListener("message", handleMessage)
  onCleanup(() => window.removeEventListener("message", handleMessage))
})
createEffect(() => {
  const iframe = iframeRef
  // 画布直接编辑（canvasEditing）常驻监听；旧链路仅在 modelEditing 态监听
  if (!iframe || !(props.modelEditing || props.canvasEditing)) return

  const handleMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow) return
    const d = e.data
    if (!d || typeof d !== "object") return

    if (d.type === "od:model-edit-selected") {
      if (mentionPanelOpen() || pendingModelEditClose() || props.disabled) {
        if (mentionPanelOpen()) setCloseMentionTrigger(n => n + 1)
        return
      }
      const target: ModelEditElement | null = d.target ?? null
      // 点空白处取消选中：清面板状态并上抛
      if (!target) {
        setModelEditTarget(null)
        props.onSelectionChange?.(null)
        return
      }
      const config = props.modelEditConfig
      if (!config) {
        // 无面板配置（canvasEditing 基础选择）：仅上抛选中
        setModelEditTarget(target)
        props.onSelectionChange?.(target)
        return
      }

      const styleConfig = config.selectionStyle?.(target)
      iframe.contentWindow?.postMessage({ type: 'od:selection-style', style: styleConfig ?? null }, '*')

      window.dispatchEvent(new CustomEvent("design:element-selected"))

      let panelConfig: ConfigGroup[] = []
      let panelData: Record<string, string> = {}

      if (target.selectionKind === 'component' && target.componentType && config.componentConfig?.[target.componentType]) {
        const compConfig = config.componentConfig[target.componentType]
        panelConfig = compConfig.config
        panelData = compConfig.data(target)
        setModelEditPanelTitle(compConfig.title)
        const info = compConfig.info ? compConfig.info(target) : ''
        setModelEditPanelInfo(info)
      } else {
        const defaultConfig = getDefaultNativeConfig(target.elementKind, target.isLayoutContainer)
        const defaultData = readNativeDefaults(target.elementKind, target)

        if (target.selectionKind === 'native' && target.htmlType && config.htmlConfig?.[target.htmlType]) {
          const htmlConfig = config.htmlConfig[target.htmlType]
          panelConfig = htmlConfig.config(defaultConfig)
          panelData = htmlConfig.data(defaultData, target)
        } else {
          panelConfig = defaultConfig
          panelData = defaultData
        }

        setModelEditPanelTitle(target.tagName)
        setModelEditPanelInfo(target.htmlHint)
      }

      const cached = panelStateCache[target.selector]
      if (cached) {
        panelData = { ...panelData, ...cached }
      }

      setModelEditPrevData({ ...panelData })
      setModelEditTarget(target)
      setModelEditPanelConfig(panelConfig)
      setModelEditPanelData(panelData)
      props.onSelectionChange?.(target)
      return
    }

    // 画布直接编辑：hover 上报（淡框 + 语义名标签数据源）；hover 到已选中的元素时不再画淡框
    if (d.type === "od:me-hover" && props.canvasEditing) {
      const t = d.target ?? null
      setHoverTarget(t && t.dataOdId === modelEditTarget()?.dataOdId ? null : t)
      return
    }

    // 画布直接编辑：iframe 内滚轮转发（mod+wheel 缩放——跨 origin 事件不冒泡，由 bridge 转发）
    if (d.type === "od:me-wheel" && props.canvasEditing) {
      if (d.ctrl) {
        const cur = zoomLevel()
        const next = Math.max(0.25, Math.min(2, Math.round(cur * (1 - Math.sign(d.deltaY) * 0.08) * 100) / 100))
        if (next !== cur) setZoomLevel(next)
      }
      return
    }

    // 画布直接编辑：抓手拖拽平移（bridge 在 iframe 内已滚动文档；此处同步父容器——zoom>1 溢出时生效。
    if (d.type === "od:pan-delta" && props.canvasEditing) {
      const el = containerRef
      if (el && isZoomed()) {
        el.scrollLeft += (d.dx || 0) as number
        el.scrollTop += (d.dy || 0) as number
      }
      return
    }

    // 画布直接编辑：键盘导航（Esc 选父级，根节点时上抛 null 由 ResultViewer 清选中；Enter 选第一个子元素；
    // Delete 删除；mod+D 复制；Alt+↑↓ 移动）
    if (d.type === "od:me-key" && props.canvasEditing) {
      if (d.key === "Escape") {
        const id = modelEditTarget()?.dataOdId
        if (id) iframe.contentWindow?.postMessage({ type: "od:select-ancestor", elementId: id }, "*")
        else props.onSelectionChange?.(null)
      } else if (d.key === "Enter") {
        const id = modelEditTarget()?.dataOdId
        if (id) iframe.contentWindow?.postMessage({ type: "od:select-descendant", elementId: id }, "*")
      } else if (d.key === "Delete" || d.key === "Backspace") {
        if (modelEditTarget()) commitDeleteSelection()
      } else if (d.key === "ArrowUp" && d.alt) {
        commitMoveSelection("up")
      } else if (d.key === "ArrowDown" && d.alt) {
        commitMoveSelection("down")
      } else if ((d.key === "d" || d.key === "D") && d.mod) {
        commitDuplicateSelection()
      } else if ((d.key === "z" || d.key === "Z") && d.mod) {
        // 12/30：bridge 扩展转发（iframe 焦点下的撤销/重做/保存/工具键）
        if (d.shift) props.onCanvasRedo?.()
        else props.onCanvasUndo?.()
      } else if ((d.key === "y" || d.key === "Y") && d.mod) {
        props.onCanvasRedo?.()
      } else if ((d.key === "s" || d.key === "S") && d.mod) {
        window.dispatchEvent(new CustomEvent("octo:version-open-save"))
      } else if (!d.mod && !d.alt && !d.shift) {
        const k = (d.key || "").toLowerCase()
        if (k === "v") setCanvasTool("select")
        else if (k === "h") setCanvasTool("hand")
        else if (k === "c") setCanvasTool("comment")
        else if (k === "p") props.onInteractionModeChange?.()
        else if (k === "i") setPropsPanelOpen((v) => !v)
        else if (d.key === "/") setAskBarOpen(true)
      }
      return
    }

    // 画布直接编辑：双击原位改文字提交（DOM 已写入，快照落盘）
    if (d.type === "od:me-text-commit" && props.canvasEditing) {
      const t = modelEditTarget()
      const name = t?.label ? `${t.label} · ` : ""
      void commitContent(`${name}文字：${cutText(d.before)} → ${cutText(d.value)}`)
      return
    }

    // 画布直接编辑：复制元素完成（bridge 回报副本 id）→ 提交并选中新副本
    if (d.type === "od:element-created" && props.canvasEditing) {
      const name = pendingDuplicate ?? "元素"
      pendingDuplicate = null
      void commitContent(`复制 ${name}`).then(() => {
        if (d.elementId) iframe.contentWindow?.postMessage({ type: "od:select-element", elementId: d.elementId }, "*")
      })
      return
    }

    // Forward unhandled bridge messages to onBridgeMessage
    // (covers drag reorder, state sync, and any custom protocol)
    if (typeof d.type === "string" && d.type !== "od:rect-update") {
      props.modelEditConfig?.onBridgeMessage?.(d, modelEditModeContext())
    }
  }

  window.addEventListener("message", handleMessage)
  onCleanup(() => window.removeEventListener("message", handleMessage))
})


onMount(() => {
  const handleMessage = (e: MessageEvent) => {
    const iframe = iframeRef
    if (!iframe) return
    if (e.source !== iframe.contentWindow) return
    const d = e.data
    if (!d || typeof d !== "object") return
    if (d.type === "od:critic-hello" || d.type === "od:critic-fix") {
      props.onCriticMessage?.(d)
      return
    }
    if (d.type === "od:page-dynamic") {
      // 动态：直接采信（粘性）。静态：二次验证（DOM vs 源码比对）后才采信；
      // 已确定为动态（如 document.write 源码级判定）时不再降级——比对可能因源码被
      // 历史写回污染（烤入渲染 DOM）而误判静态
      if (d.dynamic === true) setPageDynamic(true)
      else if (pageDynamic() !== true) void verifyStaticByDiff()
    }
  }
  window.addEventListener("message", handleMessage)
  onCleanup(() => window.removeEventListener("message", handleMessage))
})

// Listen to comment messages from iframe (always registered, not dependent on props.commenting)
createEffect(() => {
  const handleMessage = (e: MessageEvent) => {
    const currentIframe = iframeRef
    if (!currentIframe) return
    if (e.source !== currentIframe.contentWindow) return
    const d = e.data
    if (!d || typeof d !== "object") return

    if (d.type === "od:comment-request-pins") {
      const comments = savedComments()
      iframeRef?.contentWindow?.postMessage(
        { type: "od:comment-saved-pins", comments },
        "*"
      )
    }

    if (d.type === "od:comment-pin-hover") {
      const commentId = d.commentId
      const comment = savedComments().find(c => c.id === commentId)
      if (comment) {
        setCommentHoverTarget({
          elementId: comment.elementId,
          tag: comment.elementId.split('-')[0] || 'div',
          selector: comment.selector,
          text: comment.text,
          position: comment.position,
          htmlHint: comment.htmlHint,
          label: comment.label,
          note: comment.note,
          pinPosition: transformRect(d.position),
          commenterAvatar: comment.commenterAvatar,
          commenterName: comment.commenterName,
          createdAt: comment.createdAt,
          commentId: comment.id,
          showOverlap: d.showOverlap,
        })
      }
    }

    if (d.type === "od:comment-external-click") {
      setExternalClickSignal(prev => prev + 1)
    }

    if (d.type === "od:comment-target") {
      setCommentTarget({
        elementId: d.elementId || null,
        tag: d.tag,
        selector: d.selector,
        contentSignature: d.contentSignature || '',
        nativeId: d.nativeId,
        text: d.text,
        position: d.position,
        htmlHint: d.htmlHint,
        label: d.label,
        hoverPoint: transformPoint(d.hoverPoint),
      })
      setEditingComment(null)
      setCommentReadOnly(false)
      setCommentHoverTarget(null)
    }

    if (d.type === "od:comment-pin-click") {
      const commentId = d.commentId
      const comment = savedComments().find(c => c.id === commentId)
      if (comment) {
        setEditingComment(comment)
        setCommentReadOnly(true)
        const pinPos = transformRect(d.pinPosition)
        setCommentTarget({
          elementId: comment.elementId,
          tag: comment.elementId.split('-')[0] || 'div',
          selector: comment.selector,
          contentSignature: comment.contentSignature,
          nativeId: comment.nativeId,
          text: comment.text,
          position: comment.position,
          htmlHint: comment.htmlHint,
          label: comment.label,
          hoverPoint: pinPos ? {
            x: pinPos.left + pinPos.width + 8,
            y: pinPos.top
          } : undefined,
          pinPosition: pinPos,
        })
      }
    }
    
    if (d.type === "od:comment-pin-position") {
      const commentId = d.commentId
      const pinPos = transformRect(d.pinPosition)
      const comment = savedComments().find(c => c.id === commentId)
      if (comment && pinPos) {
        setEditingComment(comment)
        setCommentReadOnly(true)
        setCommentTarget({
          elementId: comment.elementId,
          tag: comment.elementId.split('-')[0] || 'div',
          selector: comment.selector,
          contentSignature: comment.contentSignature,
          nativeId: comment.nativeId,
          text: comment.text,
          position: comment.position,
          htmlHint: comment.htmlHint,
          label: comment.label,
          hoverPoint: {
            x: pinPos.left + pinPos.width + 8,
            y: pinPos.top
          },
          pinPosition: pinPos,
        })
      }
    }
  }

  window.addEventListener("message", handleMessage)
  onCleanup(() => window.removeEventListener("message", handleMessage))
})

  // Switch to previous/next pin in sorted order
  const switchToPrevPin = () => {
    const sorted = sortedComments()
    const idx = currentCommentIndex()
    if (idx <= 0) return
    const prevComment = sorted[idx - 1]
    iframeRef?.contentWindow?.postMessage({
      type: 'od:comment-set-active',
      elementId: prevComment.elementId,
      selector: prevComment.selector,
      contentSignature: prevComment.contentSignature,
      nativeId: prevComment.nativeId,
      position: prevComment.position,
      commentId: prevComment.id
    }, '*')
  }

  const switchToNextPin = () => {
    const sorted = sortedComments()
    const idx = currentCommentIndex()
    if (idx < 0 || idx >= sorted.length - 1) return
    const nextComment = sorted[idx + 1]
    iframeRef?.contentWindow?.postMessage({
      type: 'od:comment-set-active',
      elementId: nextComment.elementId,
      selector: nextComment.selector,
      contentSignature: nextComment.contentSignature,
      nativeId: nextComment.nativeId,
      position: nextComment.position,
      commentId: nextComment.id
    }, '*')
  }

  // Send edit-mode toggle to iframe (局部修改 / 资产库局部选择共用选择态)
  createEffect(() => {
    if (iframeRef && props.mode === "preview") {
      const enabled = !!props.editing || !!props.assetPicking
      iframeRef.contentWindow?.postMessage(
        { type: "od:edit-mode", enabled, svgRoot: !!props.assetPicking },
        "*"
      )
      if (!props.editing) {
        setEditTarget(null)
      }
      if (!props.assetPicking) {
        setAssetPickTarget(null)
      }
    }
  })

  // Send model-edit-mode toggle to iframe
  createEffect(() => {
    if (iframeRef && props.mode === "preview") {
      const config = props.modelEditConfig
      // 画布直接编辑（canvasEditing）：选择工具（V，默认）可编辑；交互预览（play）与
      // 抓手（H）/评论（C）工具下禁用——hover 轮廓 CSS 与点击选中一并失效；
      // 旧链路：仅在 modelEditing 态开启
      const enabled = props.canvasEditing
        ? props.interactionMode !== "play" && canvasTool() === "select"
        : !!props.modelEditing
      iframeRef.contentWindow?.postMessage(
        {
          type: "od:model-edit-mode",
          enabled,
          canvasMode: props.canvasEditing === true,
          dynamic: pageDynamic() === true,
          componentFlag: config?.componentFlag || null,
          htmlFlag: config?.htmlFlag || null,
        },
        "*"
      )
      if (!enabled) {
        setModelEditTarget(null)
        setHoverTarget(null)
        setTrackedRect(null)
      }
    }
  })

  // Model edit mode lifecycle hooks: onEnter/onExit fire on modelEditing transitions
  createEffect(on(() => !!props.modelEditing, (editing, prev) => {
    if (prev === editing) return
    const config = props.modelEditConfig
    if (!config?.onEnter && !config?.onExit) return
    const ctx = modelEditModeContext()
    if (editing) {
      void config?.onEnter?.(ctx)
    } else {
      void config?.onExit?.(ctx)
    }
  }, { defer: true }))

  // Watch for model reply completion after save/delete/confirm
  createEffect(on(() => props.disabled, (disabled, prev) => {
    if (prev && !disabled && pendingModelEditClose()) {
      setPendingModelEditClose(false)
      setModelEditTarget(null)
      iframeRef?.contentWindow?.postMessage({ type: 'od:model-edit-clear' }, '*')
      props.onRefreshNeeded?.()
      /** 模型回复完成的确定时机：补一次历史检查。components 等页面的产物由构建进程重新产出，
       *  SSE 的 tool/step 事件时点上不一定能读到新文件，导致「模型编辑」版本漏记；
       *  index.tsx 监听后跑 onFileRefresh（hash 未变时是空操作，幂等） */
      if (props.filePath) {
        window.dispatchEvent(new CustomEvent("model-edit:reply-done", { detail: { filePath: props.filePath } }))
      }
    }
    if (prev && !disabled && pendingLocalEditClose()) {
      setPendingLocalEditClose(false)
      cancelManualEditStyleDraft()
      setEditTarget(null)
      manualEditPendingStyle = null
      manualEditPendingText = null
      setEditDraft(emptyManualEditDraft(props.content))
      props.onRefreshNeeded?.()
    }
  }))

// Send inspect-mode toggle to iframe
  createEffect(() => {
    if (iframeRef && props.mode === "preview") {
      iframeRef.contentWindow?.postMessage(
        { type: "od:inspect-mode", enabled: !!props.inspecting },
        "*"
      )
      if (!props.inspecting) {
        setInspectTarget(null)
        props.onInspectTarget?.(null)
      }
    }
  })
  
  // Send comment-mode toggle to iframe
  createEffect(() => {
    if (iframeRef && props.mode === "preview") {
      iframeRef.contentWindow?.postMessage(
        { type: "od:comment-mode", enabled: !!props.commenting },
        "*"
      )
      if (props.commenting) {
        const comments = savedComments()
        iframeRef.contentWindow?.postMessage(
          { type: "od:comment-saved-pins", comments },
          "*"
        )
      }
      if (!props.commenting) {
        setCommentHoverTarget(null)
        setCommentTarget(null)
        setEditingComment(null)
        iframeRef.contentWindow?.postMessage({ type: 'od:comment-clear' }, '*')
      }
    }
  })

  // ── 评估待修改状态:向 iframe 推送/隐藏/清除评审数据 pins ──
  // pending → mode on + 数据;paused → mode off(pin 隐藏,数据保留,恢复无需重推);
  // 非本文件/已退出 → clear。iframe 重载由 bridge 自请求(od:assessment-request-data)兜底。
  createEffect(() => {
    if (!iframeRef || props.mode !== "preview") return
    if (!assessmentActiveHere()) {
      iframeRef.contentWindow?.postMessage({ type: "od:assessment-clear" }, "*")
      closeAssessmentPopup()
      return
    }
    iframeRef.contentWindow?.postMessage(
      { type: "od:assessment-mode", enabled: assessmentStatus() === "pending" },
      "*",
    )
    iframeRef.contentWindow?.postMessage(
      { type: "od:assessment-data", items: assessmentItemsForIframe() },
      "*",
    )
    // data 推送后重申父侧持有的激活态（bridge 全新实例/重置后恢复；selected:false 仅恢复激活不切显示态）
    const assessmentActive = assessmentActivePin()
    if (assessmentActive !== null) {
      iframeRef.contentWindow?.postMessage(
        { type: "od:assessment-pin-active", index: assessmentActive, selected: false },
        "*",
      )
    }
  })

  // Listen to assessment bridge messages from iframe
  createEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      const currentIframe = iframeRef
      if (!currentIframe) return
      if (e.source !== currentIframe.contentWindow) return
      const d = e.data
      if (!d || typeof d !== "object") return

      if (d.type === "od:assessment-request-data") {
        iframeRef?.contentWindow?.postMessage(
          { type: "od:assessment-mode", enabled: assessmentActiveHere() && assessmentStatus() === "pending" },
          "*",
        )
        if (assessmentActiveHere()) {
          iframeRef?.contentWindow?.postMessage(
            { type: "od:assessment-data", items: assessmentItemsForIframe() },
            "*",
          )
          // iframe 重载后 bridge 为全新实例——重申父侧持有的激活态（selected:false 仅恢复激活不切显示态）
          const assessmentActive = assessmentActivePin()
          if (assessmentActive !== null) {
            iframeRef?.contentWindow?.postMessage(
              { type: "od:assessment-pin-active", index: assessmentActive, selected: false },
              "*",
            )
          }
        }
        return
      }

      if (d.type === "od:assessment-pin-click") {
        const pinPosition = transformRect(d.pinPosition)
        if (d.multi) {
          // 多值 pin 第一步：bridge 已激活本组代表项（payload.activeIndex = 最小 pin 值项）——
          // 同步父侧持有的激活项，避免后续 pin-active 重放（推送/重载恢复）覆写回旧项
          setAssessmentActivePin(typeof d.activeIndex === "number" ? d.activeIndex : null)
          setAssessmentDropdown({
            indices: Array.isArray(d.indices) ? d.indices : [],
            pinPosition,
          })
          setAssessmentPopupIndex(null)
          setAssessmentPopupAnchor(null)
        } else {
          // 单值 pin：bridge 已激活，直接开弹窗 + 联动面板
          const index = typeof d.index === "number" ? d.index : null
          setAssessmentDropdown(null)
          setAssessmentPopupIndex(index)
          setAssessmentPopupAnchor(pinPosition)
          if (index !== null) {
            setAssessmentActivePin(index)
            dispatchAssessmentPinActivated(index)
          }
        }
        return
      }

      if (d.type === "od:assessment-pin-position") {
        // 激活后拿到 pin 位置打开弹窗（多值下拉选中的第二步/面板行点击的锚定）。
        const sel = assessmentPopupFromSelect
        if (sel && sel.index === d.index) {
          assessmentPopupFromSelect = null
          setAssessmentPopupIndex(d.index)
          setAssessmentPopupAnchor(transformRect(d.pinPosition))
          if (sel.fromPin) dispatchAssessmentPinActivated(d.index)
        }
        return
      }

      if (d.type === "od:assessment-external-click") {
        if (assessmentPopupIndex() !== null || assessmentDropdown()) closeAssessmentPopup()
        return
      }
    }
    window.addEventListener("message", handleMessage)
    onCleanup(() => window.removeEventListener("message", handleMessage))
  })

  // 面板行点击 → 激活 pin + 打开 pin 弹窗：openPopup 时置 fromSelect 标记，
  // 复用"pin-position 回报后锚定弹窗"的机制（锚点取 scrollIntoView 之后的 pin 位置）
  createEffect(() => {
    if (!assessmentActiveHere()) return
    onCleanup(onAssessmentActivatePin((index, opts) => {
      if (opts.openPopup) assessmentPopupFromSelect = { index, fromPin: false }
      activateAssessmentPin(index)
    }))
  })

  // 点击父窗口中的弹窗外区域 → 关闭弹窗并取消 pin 激活
  createEffect(() => {
    if (assessmentPopupIndex() === null && !assessmentDropdown()) return
    const handler = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (t.closest(".od-assessment-popup") || t.closest(".od-assessment-pin-dropdown")) return
      if (t.closest(".od-assessment-panel")) return
      closeAssessmentPopup()
    }
    document.addEventListener("mousedown", handler, true)
    onCleanup(() => document.removeEventListener("mousedown", handler, true))
  })
  
  // Re-send edit/inspect/palette mode after iframe reloads (fixes Undo/Redo outline issue)
  createEffect(() => {
    const iframe = iframeRef
    if (!iframe || props.mode !== "preview") return
    
    const handleLoad = () => {
      // Re-send edit mode if still editing or asset-picking
      if (props.editing || props.assetPicking) {
        iframe.contentWindow?.postMessage(
          { type: "od:edit-mode", enabled: true, svgRoot: !!props.assetPicking },
          "*"
        )
      }
      // Re-send inspect mode if still inspecting
      if (props.inspecting) {
        iframe.contentWindow?.postMessage(
          { type: "od:inspect-mode", enabled: true },
          "*"
        )
      }
      // Re-send comment mode if still commenting
      if (props.commenting) {
        iframe.contentWindow?.postMessage(
          { type: "od:comment-mode", enabled: true },
          "*"
        )
        const comments = savedComments()
        iframe.contentWindow?.postMessage(
          { type: "od:comment-saved-pins", comments },
          "*"
        )
      }
      // Re-send palette if set
      if (props.palette) {
        iframe.contentWindow?.postMessage(
          { type: "od:palette", palette: props.palette },
          "*"
        )
      }
      // Re-send saved overrides
      const overrides = savedOverrides()
      if (overrides.length > 0) {
        overrides.forEach((override) => {
          iframe.contentWindow?.postMessage(
            { type: "od:inspect-set", elementId: override.elementId, prop: override.prop, value: override.value },
            "*"
          )
        })
      }
    }
    
    iframe.addEventListener("load", handleLoad)
    onCleanup(() => iframe.removeEventListener("load", handleLoad))
  })

  const [canvasSize, setCanvasSize] = createSignal({ w: 0, h: 0 })
  let containerRef: HTMLDivElement | undefined

  const observer = new ResizeObserver((entries) => {
    const e = entries[0]
    if (e) setCanvasSize({ w: e.contentRect.width, h: e.contentRect.height })
  })

  onMount(() => {
    if (containerRef) observer.observe(containerRef)
  })
  onCleanup(() => observer.disconnect())

  const isResponsive = () => {
    const vp = props.viewport ?? "desktop"
    return vp !== "desktop" && props.mode === "preview"
  }

  const viewportTransform = createMemo(() => {
    if (!isResponsive()) return { scale: canvasZoom(), offsetX: 0, offsetY: 0 }
    const vp = props.viewport!
    const dims = VIEWPORT_DIMS[vp]
    const { w, h } = canvasSize()
    // 画布直接编辑的 zoom 折进 frame scale（overlay 坐标换算统一走 computed transform）
    const scale = effectiveScale(vp, w, h) * canvasZoom()
    const pad = 24
    return {
      scale,
      offsetX: pad + Math.max(0, (w - pad * 2 - dims.width! * scale) / 2),
      offsetY: pad + Math.max(0, (h - pad * 2 - dims.height! * scale) / 2),
    }
  })

  const transformPoint = (point: { x: number; y: number }) => {
    const t = viewportTransform()
    return {
      x: t.offsetX + point.x * t.scale,
      y: t.offsetY + point.y * t.scale,
    }
  }

  const transformRect = (rect: { left: number; top: number; width: number; height: number }) => {
    const t = viewportTransform()
    return {
      left: t.offsetX + rect.left * t.scale,
      top: t.offsetY + rect.top * t.scale,
      width: rect.width * t.scale,
      height: rect.height * t.scale,
    }
  }

  const containerStyle = createMemo(() => {
    if (!isResponsive() && !isZoomed()) return {}
    const t = viewportTransform()
    const dims = isResponsive() ? VIEWPORT_DIMS[props.viewport!] : null
    return {
      ...(dims ? { "--octo-vp-width": `${dims.width}px`, "--octo-vp-height": `${dims.height}px` } : {}),
      "--octo-vp-scale": t.scale,
      "--octo-vp-offset-x": `${t.offsetX}px`,
      "--octo-vp-offset-y": `${t.offsetY}px`,
    } as JSX.CSSProperties
  })

  const frameStyle = createMemo(() => {
    if (!isResponsive()) return {}
    const vp = props.viewport!
    const dims = VIEWPORT_DIMS[vp]
    return {
      width: `${dims.width}px`,
      height: `${dims.height}px`,
      transform: `scale(var(--octo-vp-scale, 1))`,
      "transform-origin": "0 0",
      position: "absolute",
      left: "var(--octo-vp-offset-x, 0)",
      top: "var(--octo-vp-offset-y, 0)",
    } as JSX.CSSProperties
  })

return (
    <div
      ref={containerRef}
      class="h-full w-full"
      style={{
        overflow: isZoomed() && props.interactionMode !== "play" ? "auto" : "hidden",
        background: isResponsive() ? "var(--octo-shell-bg, #F3F6FB)" : "white",
        position: "relative",
        ...containerStyle(),
        cursor: canvasTool() === "hand" ? (canvasPan ? "grabbing" : "grab") : (pendingModelEditClose() || pendingLocalEditClose()) ? "wait" : undefined,
      }}
      onPointerDown={onCanvasPointerDown}
    >
      {/* fastui 预览:编译中 / 出错两种覆盖层(SPEC-DES-004 §3.6)。出页面之前一直盖着,不让用户看到白屏 */}
      <Show when={props.mode === "preview" && fastuiName() !== null && fastui().phase !== "ready"}>
        <div
          style={{
            position: "absolute",
            inset: "0",
            display: "flex",
            "flex-direction": "column",
            "align-items": "center",
            "justify-content": "center",
            gap: "10px",
            padding: "24px",
            background: "var(--octo-shell-bg, #F3F6FB)",
            "z-index": "20",
          }}
        >
          <Show
            when={fastui().phase === "error" ? (fastui() as FastuiPreviewError) : undefined}
            fallback={
              <Show
                when={fastui().phase !== "preparing"}
                fallback={
                  // 分享导入的工程在本机接手(octo-agent SPEC-DES-009 §3.5);首装可能要几分钟,不沿用「通常十几秒」
                  <div style={{ "font-size": "13px", color: "var(--octo-text-primary)" }}>首次在本机打开，正在准备预览环境…</div>
                }
              >
                <div style={{ "font-size": "13px", color: "var(--octo-text-primary)" }}>正在编译预览…</div>
                <div style={{ "font-size": "12px", color: "var(--octo-text-secondary, #8a8a8a)", "text-align": "center", "max-width": "320px" }}>
                  首次打开需要启动本地服务，通常十几秒，请稍候。
                </div>
              </Show>
            }
          >
            {(err) => (
              <>
                <div style={{ "font-size": "13px", color: "var(--octo-text-primary)", "text-align": "center", "max-width": "420px" }}>
                  {err().message}
                </div>
                <Show when={err().logTail}>
                  <pre
                    style={{
                      margin: "0",
                      "max-width": "min(640px, 100%)",
                      "max-height": "200px",
                      overflow: "auto",
                      padding: "8px 10px",
                      "font-size": "11px",
                      "line-height": "16px",
                      "white-space": "pre-wrap",
                      "word-break": "break-all",
                      color: "var(--octo-text-secondary, #8a8a8a)",
                      background: "rgba(0,0,0,0.04)",
                      "border-radius": "6px",
                    }}
                  >
                    {err().logTail}
                  </pre>
                </Show>
                <button
                  type="button"
                  onClick={recompileFastui}
                  style={{
                    "margin-top": "4px",
                    padding: "5px 14px",
                    "font-size": "13px",
                    "border-radius": "6px",
                    border: "1px solid var(--octo-border, #d9d9d9)",
                    background: "white",
                    cursor: "pointer",
                  }}
                >
                  重新编译
                </button>
              </>
            )}
          </Show>
        </div>
      </Show>
      {/* 本地服务还没 listen 时盖住空 iframe,别让用户看到白屏(SPEC-DES-001 §8.6.5)。
          超时后整体撤掉 —— 那时 src 已放行,盖着反而挡住真正的画面 */}
      <Show when={props.mode === "preview" && needsReadyGate() && !previewReady() && !previewTimedOut()}>
        <div
          style={{
            position: "absolute",
            inset: "0",
            display: "flex",
            "flex-direction": "column",
            "align-items": "center",
            "justify-content": "center",
            gap: "8px",
            background: "var(--octo-shell-bg, #F3F6FB)",
            "z-index": "20",
          }}
        >
          <div style={{ "font-size": "13px", color: "var(--octo-text-primary)" }}>正在等待本地预览服务…</div>
          <div style={{ "font-size": "12px", color: "var(--octo-text-secondary, #8a8a8a)", "text-align": "center", "max-width": "320px" }}>
            服务就绪后会自动加载，首次启动可能需要几分钟。
          </div>
        </div>
      </Show>
      {props.mode === "preview" ? (
        <>
        <DrawOverlay
          active={props.drawing ?? false}
          onActiveChange={props.onDrawActiveChange}
          sendDisabled={false}
          tabContext={props.tabTitle ? { title: props.tabTitle, filePath: props.filePath } : undefined}
        >
          {/* ── 画布直接编辑：hover 淡框 + 选中框（浮层，坐标系同 iframe 视口） ── */}
          <Show when={props.canvasEditing && props.interactionMode !== "play" && !versionPreview()}>
            <SelectionOverlay
              hover={hoverTarget}
              selection={() => modelEditTarget()}
              selectionRect={() => trackedRect()}
              toCanvas={toCanvas}
              editingText={() => textEditing()}
            />
            <ContextToolbar
              selection={() => modelEditTarget()}
              selectionRect={() => trackedRect()}
              toCanvas={toCanvas}
              containerWidth={() => containerRef?.clientWidth ?? 800}
              visibleRange={() => ({ top: containerRef?.scrollTop ?? 0, bottom: (containerRef?.scrollTop ?? 0) + (containerRef?.clientHeight ?? 600) })}
              postMessageToIframe={(data) => iframeRef?.contentWindow?.postMessage(data, "*")}
              commit={commitContent}
              onAsk={() => setAskBarOpen(true)}
              onComment={() => setCanvasTool("comment")}
              propsPanelOpen={() => propsPanelOpen()}
              onTogglePropsPanel={() => setPropsPanelOpen(!propsPanelOpen())}
              onDuplicate={commitDuplicateSelection}
              onDelete={commitDeleteSelection}
              dynamic={() => pageDynamic() === true}
            />
            <PropsPanel
              element={() => modelEditTarget()}
              config={() => modelEditPanelConfig()}
              data={() => modelEditPanelData()}
              title={() => modelEditPanelInfo() || modelEditPanelTitle()}
              colors={() => props.modelEditConfig?.colors}
              open={propsPanelOpen()}
              onToggle={() => setPropsPanelOpen(false)}
              onItemChange={onPropsItemChange}
              dynamic={() => pageDynamic() === true}
            />
            <AskBar
              open={askBarOpen()}
              onClose={() => setAskBarOpen(false)}
              selection={() => modelEditTarget()}
              filePath={props.filePath}
              disabled={props.disabled}
              dirtyCount={() => props.canvasDirtyCount?.() ?? 0}
              onSent={() => setAskBarOpen(false)}
            />
            <CanvasToolbar
              tool={canvasTool}
              onSetTool={(t) => {
                // 工具切换离开 comment 时效应会关面板；这里手动关是「点当前工具信号不变」的兜底
                setAllCommentsOpen(false)
                setCanvasTool(t)
              }}
              onAsk={() => setAskBarOpen(true)}
            />
            <ZoomControl zoom={zoomLevel} onZoom={(z) => setZoomLevel(z)} />
            <OnboardingTip />
            <Show when={allCommentsOpen()}>
              <AllCommentsPanel
                comments={savedComments().map((c) => (c.elementId && goneCommentElementIds().has(c.elementId) ? ({ ...c, elementGone: true } as FileComment) : c))}
                unread={() => unreadComments()}
                onClose={() => setAllCommentsOpen(false)}
                onLocate={(c) => {
                  iframeRef?.contentWindow?.postMessage({ type: "od:locate-element", elementId: c.elementId || undefined, selector: c.selector }, "*")
                }}
                onOpenThread={(c) => {
                  // 合成 CommentPopoverTarget 打开线程（与点图钉同款只读视图）
                  setCommentTarget({
                    elementId: c.elementId || null,
                    tag: (c.htmlHint.match(/^<([a-zA-Z][\w-]*)/)?.[1] ?? "div"),
                    selector: c.selector,
                    contentSignature: c.contentSignature,
                    nativeId: c.nativeId,
                    label: c.label,
                    text: c.text,
                    position: c.position,
                    htmlHint: c.htmlHint,
                  })
                  setEditingComment(c)
                  setCommentReadOnly(true)
                  // 点 pin 的完整效果：bridge 侧元素高亮（[data-od-comment-active] 蓝色轮廓）
                  iframeRef?.contentWindow?.postMessage({
                    type: "od:comment-set-active",
                    commentId: c.id,
                    elementId: c.elementId,
                    selector: c.selector,
                    contentSignature: c.contentSignature,
                    nativeId: c.nativeId,
                  }, "*")
                }}
                onResolve={(c, resolved) => resolveComment(c, resolved)}
              />
            </Show>
          </Show>
          {isResponsive() ? (
            <div
              class="octo-viewport-frame"
              style={{
                ...frameStyle(),
                background: "white",
                "border-radius": "var(--octo-radius-lg, 8px)",
                "box-shadow": "var(--octo-shadow-md, 0 4px 16px rgba(0,0,0,0.08))",
                overflow: "hidden",
                position: "relative",
              }}
            >
              {/*
                Electron 桌面环境使用 allow-same-origin allow-scripts：
                - allow-same-origin: 保留 local: origin，支持加载外部 CDN 资源（Tailwind、Google Fonts 等）
                - allow-scripts: 让 iframe 内脚本（含注入的 bridge）能执行
                - 父窗口 oc://renderer 与 iframe local:// 跨 origin，iframe 无法读父窗口
              */}
              <iframe
                ref={iframeRef}
                src={iframeSrc()}
                {...(iframeSrc() === undefined ? { srcdoc: srcdoc() } : {})}
                sandbox={iframeSandbox()}
                style={{
                  width: `${VIEWPORT_DIMS[props.viewport!].width}px`,
                  height: `${VIEWPORT_DIMS[props.viewport!].height}px`,
                  border: "none",
                }}
                onLoad={handleIframeLoad}
              />
              {/* 版本预览（M10.5，12/29 重构）：与主 iframe 同容器同尺寸覆盖；srcdoc + <base> 解析相对资源 */}
              <Show when={versionPreview()}>
                <iframe
                  srcdoc={versionPreview()!.doc}
                  sandbox={iframeSandbox()}
                  style={{ position: "absolute", inset: "0", width: "100%", height: "100%", border: 0, background: "#fff", "z-index": 3 } as JSX.CSSProperties}
                />
              </Show>
            </div>
          ) : (
            <div style={{ height: "100%", overflow: "auto", position: "relative" }}>
              {/*
                Electron 桌面环境使用 allow-same-origin allow-scripts：
                - allow-same-origin: 保留 local: origin，支持加载外部 CDN 资源
                - allow-scripts: 让 iframe 内脚本（含注入的 bridge）能执行
              */}
              <iframe
                ref={iframeRef}
                src={iframeSrc()}
                {...(iframeSrc() === undefined ? { srcdoc: srcdoc() } : {})}
                sandbox={iframeSandbox()}
                class="w-full h-full border-0"
                style={{
                  "min-height": "200px",
                  ...(isZoomed() ? { transform: `scale(${canvasZoom()})`, "transform-origin": "0 0" } : {}),
                }}
                onLoad={handleIframeLoad}
              />
              {/* 版本预览（desktop 分支）：同容器同尺寸覆盖（iframe 是替换元素，必须显式 width/height） */}
              <Show when={versionPreview()}>
                <iframe
                  srcdoc={versionPreview()!.doc}
                  sandbox={iframeSandbox()}
                  style={{ position: "absolute", inset: "0", width: "100%", height: "100%", border: 0, background: "#fff", "z-index": 3 } as JSX.CSSProperties}
                />
              </Show>
            </div>
          )}
          <Show when={props.inspecting}>
            <PreviewOverlay iframeRef={iframeRef} inspecting={!!props.inspecting} />
          </Show>
          <Show when={props.inspectPanel && inspectTarget()}>
            <InspectPanel
              target={inspectTarget()}
              iframeRef={iframeRef}
              onApplyStyle={(elementId, prop, value) => {
                iframeRef?.contentWindow?.postMessage(
                  { type: "od:inspect-set", elementId, prop, value },
                  "*"
                )
              }}
              onResetElement={(elementId) => {
                iframeRef?.contentWindow?.postMessage(
                  { type: "od:inspect-reset", elementId },
                  "*"
                )
              }}
              onSaveToContent={() => {
                // Step 1: Get HTML snapshot from iframe (guaranteed ID match)
                iframeRef?.contentWindow?.postMessage(
                  { type: "od:get-html-snapshot" },
                  "*"
                )
                const handleSnapshot = (e: MessageEvent) => {
                  if (e.source !== iframeRef?.contentWindow) return
                  const d = e.data
                  if (d && d.type === "od:html-snapshot") {
                    const html = d.html
                    // Step 2: Extract overrides from iframe
                    iframeRef?.contentWindow?.postMessage(
                      { type: "od:inspect-extract" },
                      "*"
                    )
                    const handleOverrides = (e2: MessageEvent) => {
                      if (e2.source !== iframeRef?.contentWindow) return
                      const d2 = e2.data
                      if (d2 && d2.type === "od:inspect-overrides") {
                        const overrides = d2.overrides
                        // Step 3: Apply overrides to snapshot (IDs match iframe)
                        const parser = new DOMParser()
                        const doc = parser.parseFromString(html, "text/html")
                        for (const { elementId, prop, value } of overrides) {
                          const el = doc.querySelector(`[data-od-id="${elementId}"]`)
                          if (el && el instanceof HTMLElement) {
                            el.style.setProperty(prop, value, "important")
                          }
                        }
                        const cleanHtml = cleanBridgeContent(doc.documentElement.outerHTML)
                        props.onContentChange?.(wrapHtmlContent(cleanHtml, props.content))
                        tracker.interaction({ module: "design", name: "save-inspect-changes" })
                        // Close inspect panel
                        setInspectTarget(null)
                        setSavedOverrides([])
                        window.removeEventListener("message", handleOverrides)
                      }
                    }
                    window.addEventListener("message", handleOverrides)
                    window.removeEventListener("message", handleSnapshot)
                  }
                }
                window.addEventListener("message", handleSnapshot)
              }}
              onClose={() => setInspectTarget(null)}
              floatingStyle={inspectPanelPosition() ?? undefined}
              onFloatingPositionChange={setInspectPanelPosition}
            />
          </Show>
          <Show when={props.editing && editTarget()}>
            <ManualEditPanel
                selectedTarget={editTarget()}
                draft={editDraft()}
                error={null}
                busy={saving()}
                floatingStyle={editPanelPosition() ?? undefined}
                onDraftChange={(newDraft) => {
                  const target = editTarget()
                  setEditDraft(newDraft)
                  
                  // Track text/href changes for pending save
                  if (target && (target.kind === 'text' || target.kind === 'link' || target.kind === 'mixed')) {
                    manualEditPendingText = {
                      id: target.id,
                      text: newDraft.text,
                      href: newDraft.href,
                    }
                  }
                }}
                onStyleChange={(id, styles, label) => {
                  const baseStyles = manualEditPendingStyle?.styles ?? editDraft().styles
                  const mergedStyles = { ...baseStyles, ...styles }
                  manualEditPendingStyle = { id, styles: mergedStyles, label }

                  // Send preview to iframe
                  const version = editStyleVersion() + 1
                  setEditStyleVersion(version)
                  iframeRef?.contentWindow?.postMessage(
                    { type: "od:edit-preview-style", id, styles, version },
                    "*"
                  )
                }}
                onTextPreview={(id, text) => {
                  iframeRef?.contentWindow?.postMessage(
                    { type: "od:edit-text", elementId: id, value: text },
                    "*"
                  )
                }}
onApplyPatch={async (patch: ManualEditPatch, label: string) => {
              if (props.onSaveLocalEdit) {
                const target = editTarget()
                let change: LocalEditChange | null = null
                if (patch.kind === 'remove-element') {
                  change = { kind: 'remove-element' }
                } else if (patch.kind === 'set-image') {
                  change = { kind: 'image', src: patch.src, alt: patch.alt }
                }
                if (target && change) {
                  const handled = await props.onSaveLocalEdit({ target, changes: [change] })
                  if (handled && patch.kind === 'remove-element') {
                    setEditTarget(null)
                    manualEditPendingStyle = null
                    manualEditPendingText = null
                    setEditDraft(emptyManualEditDraft(props.content))
                  }
                }
                return
              }
              const html = await getIframeSnapshot()
              const result = applyManualEditPatch(html, patch)
              if (result.ok) {
                const cleanSource = cleanBridgeContent(result.source)
                const updatedContent = wrapHtmlContent(cleanSource, props.content)
                await props.onContentChange?.(updatedContent)
                props.onRefreshNeeded?.()
                pushHistory(cleanSource, label)
                if (patch.kind === 'remove-element') {
                  setEditTarget(null)
                }
              } else {
                console.error("[Edit] Patch failed:", result.error)
              }
            }}
                onPickImage={async (file: File): Promise<string | null> => {
                  // Convert file to dataUrl (simple implementation)
                  return new Promise((resolve) => {
                    const reader = new FileReader()
                    reader.onload = (ev) => {
                      const dataUrl = ev.target?.result as string
                      resolve(dataUrl)
                    }
                    reader.onerror = () => {
                      console.error('[Edit] Failed to read image file')
                      resolve(null)
                    }
                    reader.readAsDataURL(file)
                  })
                }}
onError={(message) => console.error("[Edit] Error:", message)}
onSaveDraft={async () => {
                    if (saving()) return
                    setSaving(true)
                    try {
                      if (props.onSaveLocalEdit) {
                        const payload = buildLocalEditPayload(editTarget()!, manualEditPendingStyle, manualEditPendingText, manualEditInitialStyles)
                        if (payload.changes.length === 0) {
                          setEditTarget(null)
                          manualEditPendingStyle = null
                          manualEditPendingText = null
                          manualEditInitialStyles = null
                          setEditDraft(emptyManualEditDraft(props.content))
                          return
                        }
                        const handled = await props.onSaveLocalEdit(payload)
                        if (handled) {
                          tracker.interaction({ module: "design", name: "save-edit-changes" })
                          setEditTarget(null)
                          manualEditPendingStyle = null
                          manualEditPendingText = null
                          manualEditInitialStyles = null
                          setEditDraft(emptyManualEditDraft(props.content))
                        }
                        return
                      }
                      const ok = await flushManualEditStyleSave()
                      if (ok) {
                        tracker.interaction({ module: "design", name: "save-edit-changes" })
                        setEditTarget(null)
                        manualEditPendingStyle = null
                        manualEditPendingText = null
                      } else {
                        showOctoToast({ title: "保存失败", description: "无法保存样式修改，请重试" })
                      }
                    } finally {
                      setSaving(false)
                    }
                  }}
                onCancelDraft={() => {
                  cancelManualEditStyleDraft()
                  setEditTarget(null)
                  manualEditPendingStyle = null
                  manualEditPendingText = null
                  setEditDraft(emptyManualEditDraft(props.content))
                }}
onExit={() => {
  cancelManualEditStyleDraft()
  setEditTarget(null)
  manualEditPendingStyle = null
  manualEditPendingText = null
  setEditDraft(emptyManualEditDraft(props.content))
}}
onFloatingPositionChange={setEditPanelPosition}
                />
              </Show>
          <Show when={props.assetPicking && assetPickTarget()}>
            <AssetPickPopup
              element={assetPickTarget()!}
              iframeRef={iframeRef}
              viewportScale={isResponsive() ? viewportTransform().scale : 1}
              pageName={(props.tabTitle || "").replace(/\.html$/i, "")}
              onCancel={() => {
                iframeRef?.contentWindow?.postMessage({ type: "od:edit-deselect" }, "*")
                setAssetPickTarget(null)
              }}
              onConfirm={(name) => requestAssetUpload(assetPickTarget()!, name)}
            />
          </Show>
          <Show when={props.editing && editTarget()}>
            <ModelEditAreaDialog
              element={editTarget()}
              iframeRef={iframeRef}
              viewportScale={isResponsive() ? viewportTransform().scale : 1}
              filePath={props.filePath || ''}
              tabTitle={props.tabTitle || ''}
              disabled={props.disabled}
              sessionId={props.sessionId}
              skillConfig={props.skillConfig}
              artifactFiles={props.artifactFiles}
              productId={props.productId}
              onDownloadProductAsset={props.onDownloadProductAsset}
              onUpdateMentionPath={props.onUpdateMentionPath}
              onFilesTabOpen={props.onFilesTabOpen}
              onClose={() => {
                cancelManualEditStyleDraft()
                setEditTarget(null)
                manualEditPendingStyle = null
                manualEditPendingText = null
                setEditDraft(emptyManualEditDraft(props.content))
                setMentionPanelOpen(false)
                tracker.interaction({ module: "design", name: "cancel-local-edit-area" })
              }}
              onSubmitStart={() => setPendingLocalEditClose(true)}
              onMentionActiveChange={setMentionPanelOpen}
              closeMentionTrigger={closeMentionTrigger()}
            />
          </Show>
          <Show when={props.modelEditing && modelEditTarget()}>
            <ModelEditPanel
              element={modelEditTarget()}
              config={modelEditPanelConfig()}
              panelData={modelEditPanelData()}
              panelTitle={modelEditPanelTitle()}
              panelInfo={modelEditPanelInfo()}
              filePath={props.filePath || ''}
              disabled={props.disabled}
              colors={props.modelEditConfig?.colors ?? HUI_COLOR_TOKENS}
              onChange={(args) => {
                const selector = args.dom.selector
                if (selector) setPanelStateCache(selector, (prev: Record<string, string>) => ({ ...prev, [args.key]: args.value }))
                props.modelEditConfig?.onChange?.(args)
              }}
              context={modelEditContext()}
              iconConfig={props.modelEditConfig?.iconConfig}
              assetConfig={props.modelEditConfig?.assetConfig}
              productId={props.productId}
              onDownloadProductAsset={props.onDownloadProductAsset}
              onUpdateMentionPath={props.onUpdateMentionPath}
              floatingStyle={modelEditPanelPosition() ?? undefined}
              collapsible
              collapsed={modelEditCollapsed.panel}
              onCollapseChange={(collapsed) => {
                setModelEditCollapsed('panel', collapsed)
                // 展开时恢复到未拖拽时的初始（右侧停靠）位置
                if (!collapsed) setModelEditPanelPosition(null)
              }}
              onSubmitStart={() => setPendingModelEditClose(true)}
              onSave={async (current) => {
                await writePanelState()
                const target = modelEditTarget()
                const ctx = modelEditContext()
                if (target && ctx) {
                  return await props.onModelEditSave?.(target, modelEditPrevData(), current, ctx) ?? undefined
                }
              }}
              onDelete={async () => {
                const target = modelEditTarget()
                const ctx = modelEditContext()
                if (target && ctx) {
                  return await props.onModelEditDelete?.(target, ctx) ?? undefined
                }
              }}
              onExit={() => {
                setModelEditTarget(null)
                iframeRef?.contentWindow?.postMessage({ type: 'od:model-edit-clear' }, '*')
                tracker.interaction({ module: "design", name: "close-model-edit-panel" })
              }}
              onFloatingPositionChange={setModelEditPanelPosition}
            />
          </Show>
          <Show when={props.modelEditing && modelEditTarget()}>
            <ModelEditAreaDialog
              element={modelEditTarget()}
              iframeRef={iframeRef}
              viewportScale={isResponsive() ? viewportTransform().scale : 1}
              filePath={props.filePath || ''}
              tabTitle={props.tabTitle || ''}
              disabled={props.disabled}
              sessionId={props.sessionId}
              skillConfig={props.skillConfig}
              artifactFiles={props.artifactFiles}
              productId={props.productId}
              onDownloadProductAsset={props.onDownloadProductAsset}
              onUpdateMentionPath={props.onUpdateMentionPath}
              onFilesTabOpen={props.onFilesTabOpen}
              onClose={() => {
                setModelEditTarget(null)
                iframeRef?.contentWindow?.postMessage({ type: 'od:model-edit-clear' }, '*')
                tracker.interaction({ module: "design", name: "cancel-model-edit-area" })
              }}
              onSubmitStart={() => setPendingModelEditClose(true)}
              onMentionActiveChange={setMentionPanelOpen}
              closeMentionTrigger={closeMentionTrigger()}
              promptCallback={props.modelEditConfig?.promptCallback}
              collapsible
              collapsed={modelEditCollapsed.area}
              onCollapseChange={(collapsed) => setModelEditCollapsed('area', collapsed)}
              collapseAnchor={modelEditAreaCollapseAnchor()}
            />
          </Show>
<Show when={props.commenting && commentHoverTarget() && commentHoverTarget()!.commentId !== editingComment()?.id}>
                <CommentHoverTooltip
                  target={commentHoverTarget()!}
                  iframeBounds={(() => {
                    const vp = props.viewport ?? "desktop"
                    const dims = VIEWPORT_DIMS[vp]
                    return { width: dims.width || iframeRef?.getBoundingClientRect()?.width || 800, height: dims.height || iframeRef?.getBoundingClientRect()?.height || 600 }
                  })()}
                  onClose={() => setCommentHoverTarget(null)}
                  onClick={() => {
                    const hoverTarget = commentHoverTarget()
                    const comment = savedComments().find(c => c.id === hoverTarget?.commentId)
                    if (comment && hoverTarget?.pinPosition) {
setEditingComment(comment)
                       setCommentReadOnly(true)
                       setCommentTarget({
                         elementId: comment.elementId,
                         tag: comment.elementId.split('-')[0] || 'div',
                         selector: comment.selector,
                         contentSignature: comment.contentSignature,
                         nativeId: comment.nativeId,
                         text: comment.text,
                         position: comment.position,
                         htmlHint: comment.htmlHint,
                         label: comment.label,
                         hoverPoint: {
                           x: hoverTarget.pinPosition.left + hoverTarget.pinPosition.width + 8,
                           y: hoverTarget.pinPosition.top
                         },
                         pinPosition: hoverTarget.pinPosition,
                       })
                      iframeRef?.contentWindow?.postMessage({
                        type: 'od:comment-set-active',
                        elementId: comment.elementId,
                        selector: comment.selector,
                        contentSignature: comment.contentSignature,
                        nativeId: comment.nativeId,
                        position: comment.position,
                        commentId: comment.id
                      }, '*')
                      setCommentHoverTarget(null)
                    }
                  }}
                />
              </Show>
<Show when={(props.commenting || props.canvasEditing) && (commentTarget() || editingComment())}>
<CommentPopover
                    iframeBounds={(() => {
                      const vp = props.viewport ?? "desktop"
                      const dims = VIEWPORT_DIMS[vp]
                      return { width: dims.width || iframeRef?.getBoundingClientRect()?.width || 800, height: dims.height || iframeRef?.getBoundingClientRect()?.height || 600 }
                    })()}
 target={editingComment() ? {
                      elementId: editingComment()!.elementId,
                      selector: editingComment()!.selector,
                      contentSignature: editingComment()!.contentSignature,
                      nativeId: editingComment()!.nativeId,
                      label: editingComment()!.label,
                      text: editingComment()!.text,
                      position: editingComment()!.position,
                      htmlHint: editingComment()!.htmlHint,
                      hoverPoint: commentTarget()?.hoverPoint || (() => {
                        const vp = props.viewport ?? "desktop"
                        const dims = VIEWPORT_DIMS[vp]
                        return transformPoint({
                          x: editingComment()!.position.x * (dims.width || 800),
                          y: editingComment()!.position.y * (dims.height || 600)
                        })
                      })(),
                      pinPosition: commentTarget()?.pinPosition,
                    } : {
                      elementId: commentTarget()!.elementId,
                      selector: commentTarget()!.selector,
                      contentSignature: commentTarget()!.contentSignature,
                      nativeId: commentTarget()!.nativeId,
                      label: commentTarget()!.label,
                      text: commentTarget()!.text,
                      position: commentTarget()!.position,
                      htmlHint: commentTarget()!.htmlHint,
                      hoverPoint: commentTarget()!.hoverPoint,
                      pinPosition: commentTarget()?.pinPosition,
                    }}
comment={editingComment()}
  externalClickSignal={externalClickSignal()}
  allComments={sortedComments()}
  readOnly={commentReadOnly()}
  onPrevPin={switchToPrevPin}
  onNextPin={switchToNextPin}
  onReply={handleCommentReply}
  onResolve={handleCommentResolve}
   onLocateElement={() => {
     // ⋯ 菜单「定位元素」：滚动到元素并闪烁（复用 locate 协议）
     const c = editingComment()
     if (c) iframeRef?.contentWindow?.postMessage({ type: "od:locate-element", elementId: c.elementId || undefined, selector: c.selector }, "*")
   }}
onSave={(note, attachments, pendingFiles, opts) => {
                      const existing = editingComment()
                      const target = commentTarget()

                      const commenterInfo = existing ? {
                        commenterName: existing.commenterName,
                        commenterAccount: existing.commenterAccount,
                        commenterAvatar: existing.commenterAvatar,
                      } : getCommenterInfo()

                      const sendToOcto = opts?.sendToOcto === true
                      const now = Date.now()
                      const firstMsg = {
                        id: `m-${now}`,
                        who: commenterInfo.commenterName || "me",
                        text: note,
                        at: sendToOcto,
                        t: existing?.createdAt || now,
                        state: sendToOcto ? "sent" : undefined,
                      }

const comment: FileComment = {
                          id: existing?.id || `comment-${now}`,
                          filePath: props.filePath || '',
                          elementId: existing?.elementId || target?.elementId || '',
                          selector: existing?.selector || target?.selector || '',
                          contentSignature: existing?.contentSignature || target?.contentSignature || '',
                          nativeId: existing?.nativeId || target?.nativeId,
                          label: existing?.label || target?.label || '',
                          text: existing?.text || target?.text || '',
                          position: existing?.position || target?.position || { x: 0, y: 0, w: 0, h: 0 },
                          htmlHint: existing?.htmlHint || target?.htmlHint || '',
                          note,
                          attachments,
                          createdAt: existing?.createdAt || now,
                          updatedAt: now,
                          commenterName: commenterInfo.commenterName,
                          commenterAccount: commenterInfo.commenterAccount,
                          commenterAvatar: commenterInfo.commenterAvatar,
                          msgs: [firstMsg],
                          resolved: false,
                          section: existing?.section,
                        }

                    // @Octo 发表即发送（12/22 决策：不经过「待发送/清空」确认）
                    if (sendToOcto) {
                      dispatchCommentSent(comment.id, comment.filePath)
                      void sendTextToAgent(
                        `[来自评论「${comment.label}」 · 选择器: ${comment.selector}${comment.filePath ? ` · 文件: ${comment.filePath}` : ''}]\n${note}\n（回复请写回评论线程）`,
                        { source: "comment-octo" },
                      ).then((r) => {
                        if (!r.ok) showOctoToast({ title: "发送给 Octo 失败", description: r.message, variant: "error" })
                      })
                    }
                    
                    // Save to backend API
                    if (!props.sdkUrl || !props.sdkDirectory) {
                      showOctoToast({ title: "保存失败", description: "缺少 SDK 配置" })
                      return
                    }
                    
fetch(`${props.sdkUrl}/comment/file`, {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          ...directoryHeader(props.sdkDirectory)
                        },
body: JSON.stringify({
                              ...commentBodyFields(),
                              commentFilePath: commentKeyFor(comment.filePath),
                              comment: {
                                id: comment.id,
                               filePath: comment.filePath,
                              elementId: comment.elementId,
                              selector: comment.selector,
                              contentSignature: comment.contentSignature,
                              nativeId: comment.nativeId,
                              label: comment.label,
                              text: comment.text,
                              position: comment.position,
                              htmlHint: comment.htmlHint,
                              note: comment.note,
                              attachments: comment.attachments || [],
                              createdAt: comment.createdAt,
                              updatedAt: comment.updatedAt,
                              commenterName: comment.commenterName,
                              commenterAccount: comment.commenterAccount,
                              commenterAvatar: comment.commenterAvatar,
                              msgs: comment.msgs || [],
                              resolved: comment.resolved ?? false,
                              resolvedAt: comment.resolvedAt,
                              resolvedBy: comment.resolvedBy,
                              section: comment.section,
                            }
                          })
                      })
                     .then(res => {
                      if (!res.ok) throw new Error(`Save comment failed: ${res.status}`)
                      return res.json()
                    })
                    .then(async data => {
                      if (!data.ok) throw new Error('Save comment failed')
                      
                      // Batch upload pending files
                      if (pendingFiles && pendingFiles.length > 0) {
                        const api = getDesktopApi()
                        if (!api?.getPathForFile) {
                          showOctoToast({ title: "附件添加失败", description: "需要在 Electron 环境中运行" })
                        } else {
                          try {
                            const uploadPromises = pendingFiles.map(async file => {
                              const sourceFilePath = api.getPathForFile!(file)
                              
                              const uploadRes = await fetch(`${props.sdkUrl}/comment/file/attachment`, {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  ...directoryHeader(props.sdkDirectory!)
                                },
                                body: JSON.stringify({
                                  ...commentBodyFields(),
                                  commentFilePath: commentKeyFor(comment.filePath),
                                  commentId: comment.id,
                                  sourceFilePath,
                                  filename: file.name,
                                  mime: file.type,
                                  size: file.size,
                                })
                              })
                              
                              if (!uploadRes.ok) throw new Error(`Upload failed: ${uploadRes.status}`)
                              
                              const uploadData = await uploadRes.json()
                              if (!uploadData.ok || !uploadData.attachment) throw new Error('Upload failed')
                              
                              return uploadData.attachment
                            })
                            
                            const uploadedAttachments = await Promise.all(uploadPromises)

                            // Update comment with all attachments
                            const allAttachments = [...(comment.attachments || []), ...uploadedAttachments]
                            
await fetch(`${props.sdkUrl}/comment/file`, {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  ...directoryHeader(props.sdkDirectory!)
                                },
body: JSON.stringify({
                                   ...commentBodyFields(),
                                   commentFilePath: commentKeyFor(comment.filePath),
                                   comment: {
                                    ...comment,
                                    filePath: comment.filePath,
                                    attachments: allAttachments,
                                    updatedAt: Date.now(),
                                  }
                                })
                              })
                            .then(res => {
                              if (!res.ok) throw new Error(`Second save failed: ${res.status}`)
                              return res.json()
                            })
                            .then(data => {
                              if (!data.ok) throw new Error('Second save failed')
                            })
                            
                            showOctoToast({ title: "评论已保存", description: `添加了 ${uploadedAttachments.length} 个附件` })
                          } catch (uploadErr) {
                            console.error('[Comment] Upload attachments error:', uploadErr)
                            showOctoToast({ title: "附件添加失败", description: "评论已保存，但部分附件添加失败" })
                          }
                        }
                      } else {
                        showOctoToast({ title: "评论已保存" })
                      }
                      
// Reload comments to get server-generated ID
                        fetch(`${props.sdkUrl}/comment/file?${commentQueryString({ commentFilePath: commentKeyFor(comment.filePath) })}`, {
                          headers: { ...directoryHeader(props.sdkDirectory!) }
                        })
                        .then(res => res.json())
 .then(serverData => {
                           const serverComments: FileComment[] = serverData.comments || []
                           setSavedComments(serverComments)
                           
                           iframeRef?.contentWindow?.postMessage(
                            { type: "od:comment-saved-pins", comments: serverComments },
                            "*"
                          )
                          
 setCommentTarget(null)
                           setEditingComment(null)
                           setExternalClickSignal(0)
                           iframeRef?.contentWindow?.postMessage({ type: 'od:comment-clear' }, '*')
                          tracker.interaction({ module: "design", name: "save-comment" })
                        })
                   })
                   .catch(err => {
                     console.error('[Comment] Save failed:', err)
                     showOctoToast({ title: "保存失败", description: "无法保存评论到后端" })
                   })
                 }}
                 onDelete={() => {
                   const commentId = editingComment()?.id
                   if (!commentId) return
                   
                   if (!props.sdkUrl || !props.sdkDirectory) {
                     showOctoToast({ title: "删除失败", description: "缺少 SDK 配置" })
                     return
                   }
                   
// Delete from backend API
                      fetch(`${props.sdkUrl}/comment/file?${commentQueryString({ commentFilePath: commentKeyFor(props.filePath || ''), commentId })}`, {
                       method: 'DELETE',
                       headers: { ...directoryHeader(props.sdkDirectory) }
                     })
                   .then(res => {
                     if (!res.ok) throw new Error(`Delete comment failed: ${res.status}`)
                     return res.json()
                   })
                   .then(data => {
                     if (!data.ok) throw new Error('Delete comment failed')
                     
                     setSavedComments(prev => prev.filter(c => c.id !== commentId))
                     iframeRef?.contentWindow?.postMessage(
                       { type: "od:comment-saved-pins", comments: savedComments() },
                       "*"
                     )
setCommentTarget(null)
                      setEditingComment(null)
                      iframeRef?.contentWindow?.postMessage({ type: 'od:comment-clear' }, '*')
                      showOctoToast({ title: "标注已删除" })
                     tracker.interaction({ module: "design", name: "delete-comment" })
                   })
                   .catch(err => {
                     console.error('[Comment] Delete failed:', err)
                     showOctoToast({ title: "删除失败", description: "无法删除评论" })
                   })
                 }}
onClose={() => {
                      setCommentTarget(null)
                      setEditingComment(null)
                      setExternalClickSignal(0)
                      setCommentHoverTarget(null)
                      // 清 bridge 侧元素高亮/pin 激活态（全部评论点击经 set-active 设置的轮廓随之清除）
                      iframeRef?.contentWindow?.postMessage({ type: "od:comment-clear" }, "*")
                      iframeRef?.contentWindow?.postMessage({ type: 'od:comment-clear' }, '*')
                    }}
onUploadAttachment={(file) => {
                     const existingComment = editingComment()
                     
                     if (!existingComment) {
                       showOctoToast({ title: "请先保存评论", description: "新评论需要先保存才能添加附件" })
                       return
                     }
                     
                     const api = getDesktopApi()
                     if (!api?.getPathForFile) {
                       showOctoToast({ title: "不支持", description: "需要在 Electron 环境中运行" })
                       return
                     }
                     
                     const sourceFilePath = api.getPathForFile(file)
                     
                      fetch(`${props.sdkUrl}/comment/file/attachment`, {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          ...directoryHeader(props.sdkDirectory!)
                        },
body: JSON.stringify({
                            ...commentBodyFields(),
                            commentFilePath: commentKeyFor(props.filePath || ''),
                            commentId: existingComment.id,
                           sourceFilePath,
                           filename: file.name,
                           mime: file.type,
                           size: file.size,
                         })
                      })
                     .then(res => {
                       if (!res.ok) throw new Error(`Upload failed: ${res.status}`)
                       return res.json()
                     })
.then(data => {
                        if (!data.ok || !data.attachment) throw new Error('Upload failed')
                        
const updatedComment = {
                           ...existingComment,
                           attachments: [...(existingComment.attachments || []), data.attachment],
                           updatedAt: Date.now(),
                         }
                         
                         setEditingComment(updatedComment)
                         
                          fetch(`${props.sdkUrl}/comment/file`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...directoryHeader(props.sdkDirectory!) },
                            body: JSON.stringify({
                              ...commentBodyFields(),
                              commentFilePath: commentKeyFor(updatedComment.filePath),
                              comment: updatedComment
                            })
                          })
                         .then(res => {
                           if (!res.ok) throw new Error(`Auto-save failed: ${res.status}`)
                           return res.json()
                         })
                         .then(saveData => {
                           if (!saveData.ok) throw new Error('Auto-save failed')
                           
                            fetch(`${props.sdkUrl}/comment/file?${commentQueryString({ commentFilePath: commentKeyFor(updatedComment.filePath) })}`, {
                             headers: { ...directoryHeader(props.sdkDirectory!) }
                           })
                          .then(res => res.json())
                          .then(serverData => {
                            const serverComments: FileComment[] = serverData.comments || []
                            setSavedComments(serverComments)
                            
                            iframeRef?.contentWindow?.postMessage(
                              { type: "od:comment-saved-pins", comments: serverComments },
                              "*"
                            )
                            
                            showOctoToast({ title: "附件添加成功", description: file.name })
                          })
                          .catch(reloadErr => {
                            console.error('[Comment] Reload error:', reloadErr)
                            showOctoToast({ title: "附件添加成功（数据同步失败）", description: reloadErr.message })
                          })
                        })
                        .catch(saveErr => {
                          console.error('[Comment] Auto-save error:', saveErr)
                          showOctoToast({ title: "附件添加成功（评论同步失败）", description: saveErr.message })
                        })
                      })
                     .catch(err => {
                       console.error('[Comment] Upload error:', err)
                       showOctoToast({ title: "附件添加失败", description: err.message })
                     })
                   }}
onDeleteAttachment={(attachmentId) => {
                     const existingComment = editingComment()

                      if (!existingComment) {
                        showOctoToast({ title: "删除失败", description: "评论不存在" })
                        return
                      }

                        fetch(`${props.sdkUrl}/comment/file/attachment/${attachmentId}?${commentQueryString({ commentFilePath: commentKeyFor(props.filePath || ''), commentId: existingComment.id })}`, {
                         method: 'DELETE',
                         headers: { ...directoryHeader(props.sdkDirectory!) }
                       })
                     .then(res => {
                       if (!res.ok) throw new Error(`Delete failed: ${res.status}`)
                       return res.json()
                     })
.then(data => {
                        if (!data.ok) throw new Error('Delete failed')
                        
                        // Update editingComment's attachments
                        const currentAttachments = existingComment.attachments || []
                        const newAttachments = currentAttachments.filter(a => a.id !== attachmentId)
                        
                        const updatedComment = {
                          ...existingComment,
                          attachments: newAttachments,
                          updatedAt: Date.now(),
                        }
                        
                        setEditingComment(updatedComment)
                        
// Auto-save comment after attachment deletion
                          fetch(`${props.sdkUrl}/comment/file`, {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              ...directoryHeader(props.sdkDirectory!)
                            },
                            body: JSON.stringify({
                              ...commentBodyFields(),
                              commentFilePath: commentKeyFor(updatedComment.filePath),
                              comment: {
                                ...updatedComment,
                                filePath: getArtifactFilename(updatedComment.filePath),
                              }
                            })
                          })
                        .then(res => {
                          if (!res.ok) throw new Error(`Auto-save failed: ${res.status}`)
                          return res.json()
                        })
.then(saveData => {
                           if (!saveData.ok) throw new Error('Auto-save failed')

fetch(`${props.sdkUrl}/comment/file?${commentQueryString({ commentFilePath: commentKeyFor(updatedComment.filePath) })}`, {
                               headers: { ...directoryHeader(props.sdkDirectory!) }
                             })
                           .then(res => res.json())
                           .then(serverData => {
                             const serverComments: FileComment[] = serverData.comments || []
                             setSavedComments(serverComments)
                             
                             iframeRef?.contentWindow?.postMessage(
                               { type: "od:comment-saved-pins", comments: serverComments },
                               "*"
                             )
                             
                             showOctoToast({ title: "附件删除成功" })
                           })
                           .catch(reloadErr => {
                             console.error('[Comment] Reload error:', reloadErr)
                             showOctoToast({ title: "附件删除成功（数据同步失败）", description: reloadErr.message })
                           })
                         })
                        .catch(saveErr => {
                          console.error('[Comment] Auto-save error:', saveErr)
                          showOctoToast({ title: "附件删除成功（评论同步失败）", description: saveErr.message })
                        })
                      })
                     .catch(err => {
                       console.error('[Comment] Delete error:', err)
                       showOctoToast({ title: "附件删除失败", description: err.message })
                     })
}}
                />
              </Show>
              <Show when={archiveDialogOpen()}>
                <ArchiveDialog
                  open={archiveDialogOpen()}
                  onClose={() => setArchiveDialogOpen(false)}
                  onResetArchiving={props.onResetArchiving}
                  onConfirm={archiveUpload() ? handleArchiveUploadConfirm : handleArchiveConfirm}
                  sessionId={props.sessionId || ""}
                  filePath={props.filePath || ""}
                  tabTitle={getArtifactFilename(props.filePath)}
                  showDeliverables={archiveUpload()?.showDeliverables}
                />
              </Show>
              <Show when={archiveSuccessOpen()}>
                <DialogArchiveSuccess
                  open={archiveSuccessOpen()}
                  onClose={() => {
                    setArchiveSuccessOpen(false)
                    setArchiveSuccessLink(null)
                  }}
                  archivePath={archiveSuccessPath()}
                  shareLink={archiveShareLink()}
                  onViewClick={() => {
                    const url = archiveShareLink()
                    if (url) getDesktopApi()?.openLink?.(url)
                  }}
                />
              </Show>
              {/* ── 评估待修改状态：结果面板 + pin 弹窗/多值下拉（仅本 tab 为被评估文件）── */}
              <Show when={assessmentActiveHere() && assessmentStatus() === "pending"}>
                <AssessmentResultPanel />
              </Show>
              <Show when={assessmentDropdown()}>
                <AssessmentPinDropdown
                  items={pendingAssessment()?.reviewData ?? []}
                  indices={assessmentDropdown()!.indices}
                  anchorRect={assessmentDropdown()!.pinPosition}
                  onSelect={(index) => {
                    assessmentPopupFromSelect = { index, fromPin: true }
                    setAssessmentDropdown(null)
                    activateAssessmentPin(index)
                  }}
                  onClose={closeAssessmentPopup}
                />
              </Show>
              <Show when={assessmentPopupIndex() !== null && pendingAssessment()?.reviewData[assessmentPopupIndex()!]}>
                {(item) => (
                  <AssessmentPinPopup
                    item={item()}
                    anchorRect={assessmentPopupAnchor()}
                    onClose={closeAssessmentPopup}
                  />
                )}
              </Show>
          </DrawOverlay>

          {/* ── 版本预览条 + 回到此版本确认（M10.5，12/29 重构：画布区域内渲染，非全屏）── */}
          <Show when={versionPreview()}>
            <div class="octo-version-preview-bar">
              <span>
                正在预览 <b>v{versionPreview()!.n}</b>{versionPreview()!.entry.name ? `「${versionPreview()!.entry.name}」` : ""} · 只读
              </span>
              <button
                type="button"
                onClick={() => {
                  const p = versionPreview()
                  setVersionPreview(null)
                  if (p) setVersionConfirm({ entry: p.entry, n: p.n })
                }}
              >
                回到此版本
              </button>
              <button type="button" class="ghost" onClick={() => setVersionPreview(null)}>
                关闭预览
              </button>
            </div>
          </Show>
          <Show when={versionConfirm()}>
            <div
              style={{ position: "fixed", inset: 0, "z-index": 41, background: "rgba(20,25,40,.4)", display: "flex", "align-items": "center", "justify-content": "center" } as JSX.CSSProperties}
              onClick={(e) => {
                if (e.target === e.currentTarget && !versionRestoring()) setVersionConfirm(null)
              }}
            >
              <div style={{ background: "#fff", "border-radius": "16px", padding: "22px 24px 18px", width: "min(380px, 92vw)", display: "flex", "flex-direction": "column", gap: "10px", "font-size": "13px" } as JSX.CSSProperties}>
                <b style={{ "font-size": "16px" }}>
                  回到 v{versionConfirm()!.n}「{versionConfirm()!.entry.name ?? "此版本"}」？
                </b>
                <div style={{ color: "#5b6170" }}>当前内容会保留在版本历史里，随时可以再回来。</div>
                <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end" }}>
                  <button
                    type="button"
                    disabled={versionRestoring()}
                    style={{ border: "1px solid #2f6bff", background: "#fff", color: "#2f6bff", "border-radius": "8px", padding: "6px 12px", cursor: "pointer" } as JSX.CSSProperties}
                    onClick={() => setVersionConfirm(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={versionRestoring()}
                    style={{ border: 0, background: "#2f6bff", color: "#fff", "border-radius": "8px", padding: "6px 14px", "font-weight": 600, cursor: "pointer" } as JSX.CSSProperties}
                    onClick={async () => {
                      const c = versionConfirm()
                      if (!c) return
                      setVersionRestoring(true)
                      try {
                        await props.onHistorySwitch?.(c.entry)
                      } finally {
                        setVersionRestoring(false)
                        setVersionConfirm(null)
                      }
                    }}
                  >
                    {versionRestoring() ? "恢复中…" : "确认"}
                  </button>
                </div>
              </div>
            </div>
          </Show>
        </>
       ) : (
        <textarea
          readonly={true}
          value={diskContent() ?? extractHtmlContent(props.content)}
          class="w-full h-full resize-none p-4 text-sm font-mono outline-none"
          style={{
            background: "rgba(243,244,246,1)",
            color: "var(--octo-text-primary)",
            "tab-size": 2,
          }}
          spellcheck={false}
        />
      )}
    </div>
  )
}
