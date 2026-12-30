import { createMemo, createSignal, createEffect, on, onCleanup, Show, Switch, Match, For, untrack } from "solid-js"
import type { JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Markdown } from "@opencode-ai/ui/markdown"
import { showOctoToast } from "../octo-toast"
import type { ResultTab } from "./tab-store"
import type { ViewportPreset, PaletteId, InspectTarget } from "./html-renderer"
import type { VersionEntry } from "../../utils/history-store"
import { TabBar } from "./tab-bar"
import { ActionBar } from "./action-bar"
import { TableRenderer } from "./table-renderer"
import { HtmlRenderer } from "./html-renderer"
import { DeckRenderer } from "./deck-renderer"
import { SvgRenderer } from "./svg-renderer"
import { ReactComponentRenderer } from "./react-component-renderer"
import { DiagramRenderer } from "./diagram-renderer"
import { ImageRenderer } from "./image-renderer"
import { VideoRenderer } from "./video-renderer"
import { AudioRenderer } from "./audio-renderer"
import { PdfRenderer } from "./pdf-renderer"
import { TextRenderer } from "./text-renderer"
import { DesignPlanRenderer } from "./design-plan-renderer"
import { StrategyFormRenderer } from "./strategy-form-renderer"
import { AssetUploadDialog, type AssetUploadRequest } from "./asset-upload-dialog"
import { PrototypeCtxMenu } from "./prototype-ctx-menu"
import { PrototypePropertyEditor } from "./prototype-property-editor"
import type { StrategyFormData } from "../../utils/strategy-form-scanner"
import { annotateElementsWithIds } from "../../utils/srcdoc-builder"
import { DesignFilesPanel } from "../design-files"
import { useGlobalSDK } from "@/context/global-sdk"
import { useWorkspaceKind } from "@/hooks/use-workspace-kind"
import { artifactFileToOutputCard, type ArtifactFile, getArtifactRelativePath, pathToLocalUrl } from "../../utils/artifact-file-api"
import { saveArtifactContent } from "../../utils/artifact-auto-save"
import type { OutputCard } from "../insight-turn"
import { tracker } from "@/utils/tracker"
import { usePixsoTransport } from "@/utils/useZipTransport"
import { getDesktopApi } from "../../lib/electron-api"
import { isCriticPath } from "../../utils/critic-review"
import { criticReviewBusy } from "../../utils/critic-review-state"
import { useFeatureMutex } from "../../utils/use-feature-mutex"
import { pauseAssessment } from "../../utils/assessment-state"
import { getSubtypeHandler } from "../../utils/subtype-registry"
import { isCanvasEditingEnabled } from "../../utils/subtype-config"
import type { LocalEditSavePayload } from "../../subtype-handlers/types"
import { sendTextToAgent } from "../../utils/agent-events"
import type { ModelEditElement, ModelEditConfig } from "../model-edit-items/types"
import { disposeAllPrototypeSessions, disposePrototypeSession, getSessionById } from "../../utils/prototype-utils"
import { AgentExecutionPanel } from "../../utils/page-utils/agent-execution-panel"
import { agentExecution, setAgentExecution } from "../../utils/page-utils/agent-execution-state"

function extractCodeBlock(text: string, lang: string): string {
  const re = new RegExp("```" + lang + "\\s*\\n([\\s\\S]*?)\\n?```", "i")
  const m = text.match(re)
  return m ? m[1].trim() : text.trim()
}

function JsonRenderer(props: { content: string }): JSX.Element {
  const code = createMemo(() => {
    const raw = extractCodeBlock(props.content, "json")
    try {
      return JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      return raw
    }
  })
  return (
    <div class="p-4 h-full overflow-auto">
      <pre
        class="text-sm text-[var(--octo-text-primary)] p-4 rounded-lg overflow-auto"
        style={{ background: "rgba(243,244,246,1)", "font-family": "monospace" }}
      >
        {code()}
      </pre>
    </div>
  )
}

function MarkdownRenderer(props: { content: string }): JSX.Element {
  return (
    <div class="p-4 h-full overflow-auto prose prose-sm max-w-none">
      <Markdown text={props.content} />
    </div>
  )
}

export function ResultViewer(props: {
  tabs: ResultTab[]
  activeId: string | null
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onContentChange?: (id: string, content: string, op?: { label: string; before: string; after: string }) => Promise<void>
  /** 画布直接编辑：撤销 / 重做（active tab） */
  onCanvasUndo?: () => void
  onCanvasRedo?: () => void
  onCanvasManualSave?: (name?: string) => void
  onObservedUrls?: (tabId: string, urls: string[]) => void
  canUndo?: () => boolean
  canRedo?: () => boolean
  canvasDirtyCount?: () => number
  /** 关键节点前先保存（分享/下载/归档前 preSave，docs/07 二.4） */
  onPreCanvasSave?: () => Promise<unknown>
  /** 画布直接编辑：评论统计（ActionBar 评论 ▾ 数据源；HtmlRenderer 上抛） */
  onCanvasCommentStats?: (stats: { total: number; unresolved: number; unread: number; allOpen: boolean; modeActive: boolean } | null) => void
  sessionId?: string
  onOpenArtifact?: (card: OutputCard) => void
  viewMode: "tabs" | "files" | "plan"
  fileDropDivider?: HTMLDivElement
  onViewModeChange: (mode: "tabs" | "files" | "plan") => void
  onAddArtifactToSession?: (file: ArtifactFile) => void
  onAddArtifactToNewSession?: (file: ArtifactFile) => void
  onRemoveAttachmentsByPath?: (paths: string[]) => void
  onRenameTabByPath?: (oldPath: string, newPath: string, newTitle: string) => void
  onRenameAttachmentPath?: (oldPath: string, newPath: string, newFilename: string) => void
  sdkDirectory?: string
  focusMode?: boolean
  onFocusModeToggle?: () => void
  onHistoryToggle?: () => void
  historyEntries?: VersionEntry[]
  currentVersionId?: string | null
  onHistorySwitch?: (entry: VersionEntry) => void
  onConfirmPlan?: (identifier?: string) => void
  onAdjustPlan?: () => void
  isPlanConfirmed?: () => boolean
  filesRefreshKey?: number
  onFilesRefresh?: () => void
  /** 设计规划内容 (plan 模式使用) */
  planCard?: OutputCard | null
  /** 两步走工作流：当前阶段 */
  planPhase?: "strategy" | "generate"
  /** 策略表单数据 */
  strategyFormData?: StrategyFormData
  /** 策略表单字段变更回调 */
  onStrategyFieldChange?: (field: keyof StrategyFormData, value: string) => void
  /** 策略生成按钮回调 */
  onGenerateStrategy?: () => void
  /** 返回策略准备阶段回调 */
  onBackToStrategy?: () => void
  /** 策略是否正在生成中 */
  isGenerating?: boolean
  /** 确认后等待主 agent 响应的过渡状态 */
  planConfirmPending?: boolean
  /** 子 agent 最终确认状态（基于 childSessionIDs 消息流扫描） */
  childPlanConfirmed?: boolean
  /** 右侧面板抽屉展开时,头部右侧收起按钮回调 */
  onCollapseDrawer?: () => void
  /** 子 session 的 session_status（用于检测子 agent 是否已完成但未输出有效 plan） */
  childSessionStatus?: { type: string }
  /** 子 session 是否正在生成中（模型输出期间禁用按钮和表单） */
  childBusy?: boolean
  /** 设计规划是否已结束（退出或确认），plan 视图只读 */
  planEnded?: boolean
  /** 设计规划流程是否活跃（即使 plan artifact 尚未生成） */
  planActive?: boolean
  disabled?: boolean
  skillConfig?: import("../skill-config-types").SkillConfig
  artifactFiles?: { generated: import("../../utils/artifact-file-api").ArtifactFile[]; uploaded: import("../../utils/artifact-file-api").ArtifactFile[] } | null
  productId?: number
  onDownloadProductAsset?: (file: import("../addon-menu/asset-library").AssetFile, onProgress: (pct: number) => void, signal?: AbortSignal) => Promise<string>
  onUpdateMentionPath?: (id: string, path: string) => void
  onFilesTabOpen?: () => void
  onAssetConfirm?: (args: import("../model-edit-items/types").AssetConfirmArgs) => string | Promise<string>
  /** DMG 评审报告发来的消息(SPEC-DES-014);reply 把回执发回同一个 iframe */
  onCriticMessage?: (tab: ResultTab, data: Record<string, unknown>, reply: (message: unknown) => void) => void
}): JSX.Element {
  const globalSDK = useGlobalSDK()
  // 代码工作区:文件面板不依赖 session 挂载、标注/serve 走项目级 (传给 HtmlRenderer 与 subtype ctx)
  const workspaceKind = useWorkspaceKind()
  const projectScope = () => workspaceKind() === "code"
  const activeTab = createMemo(() =>
    props.tabs.find((t) => t.id === props.activeId) ?? null
  )
  const activeAgentExec = createMemo(() =>
    props.activeId ? agentExecution()[props.activeId] : undefined
  )

  /**
   * 取设计规划的实际内容（优先 tabStore 中该 plan tab 的最新编辑，
   * 回退到消息流扫描的 planCard）。编辑走 handleContentChange 会更新
   * tabStore，再点 [预览] 时若不读 tabStore，编辑会丢失。
   */
  const planContent = createMemo(() => {
    const plan = props.planCard
    if (!plan?.id) return ""
    const tab = props.tabs.find((t) => t.id === plan.id)
    return tab ? tab.content : (plan.content ?? "")
  })

  /**
   * 当前激活的 plan tab（编辑态时优先用它在 tabStore 中的最新内容）。
   * 用于 tab 栏点击 design-plan tab 后切换到 tabs 模式渲染，保证编辑不被回退。
   */
  const activePlanTab = createMemo(() => {
    const tab = activeTab()
    if (tab?.type === "design-plan") return tab
    return null
  })

  const [htmlModes, setHtmlModes] = createSignal<Record<string, "preview" | "edit">>({})
  const [viewport, setViewport] = createSignal<ViewportPreset>("desktop")
  const [palette, setPalette] = createSignal<PaletteId | null>(null)
  const featureMutex = useFeatureMutex()
  // ── 画布直接编辑状态（canvasEditing subtype 专用；未启用的 subtype 不消费）──────────
  // interactionMode: 编辑视图（默认）/ 交互预览（P）；bottomTool: 底部工具 V/H/C；
  // zoom: 0.25–2；selection: 当前选中（画布干净 = null）。
  // interactionMode 与 zoom 是用户偏好（跨 tab 保留）；selection/bottomTool 切 tab 重置。
  const [canvasState, setCanvasState] = createStore<{
    interactionMode: "edit" | "play"
    bottomTool: "select" | "hand" | "comment"
    zoom: number
    selection: ModelEditElement | null
  }>({
    interactionMode: "edit",
    bottomTool: "select",
    zoom: 1,
    selection: null,
  })
  const [canvasCommentStats, setCanvasCommentStats] = createSignal<{ total: number; unresolved: number; unread: number; allOpen: boolean; modeActive: boolean } | null>(null)
  /** 当前激活 tab 是否启用画布直接编辑（阶段一仅 _default） */
  const canvasEditing = createMemo(() => isCanvasEditingEnabled(activeTab()?.subtype))
  const toggleInteractionMode = () => setCanvasState("interactionMode", canvasState.interactionMode === "edit" ? "play" : "edit")
  createEffect(on(() => props.activeId, () => {
    disposeAllPrototypeSessions()
    featureMutex.disableAll()
    setCanvasState({ bottomTool: "select", selection: null })
  }, { defer: true }))
  // ActionBar 切换到其它功能(局部修改/框选编辑/标注/归档等):暂停待修改评估。
  createEffect(() => {
    const s = featureMutex.state
    if (s.editing || s.modelEditing || s.scene3dEditing || s.drawing || s.commenting || s.archiving || s.assetPicking) {
      untrack(() => pauseAssessment())
    }
  })
  const [inspectTarget, setInspectTarget] = createSignal<InspectTarget | null>(null)
  const [refreshKey, setRefreshKey] = createSignal(0)
  // ★ 每个 HTML tab 的 iframe 句柄,按 tabId 索引(切换 tab 时不再销毁 iframe,所以句柄要分开存)
  // 由 HtmlRenderer onMount 注册,onCleanup 时清除
  const observedUrlsGetters: Record<string, () => string[]> = {}
  const iframePostMessages: Record<string, (data: unknown) => void> = {}
  const iframeElementGetters: Record<string, () => HTMLIFrameElement | undefined> = {}
  const combinedRefreshKey = createMemo(() => refreshKey() + (props.filesRefreshKey ?? 0))

  // ── 评审报告、修改稿等 .critic 文件只在自身内容变化时重新加载(SPEC-DES-014 §4.1)──
  // 其他 tab 任何文件一改就全部重载(combinedRefreshKey);报告跟着重载的话,用户在报告里的勾选会全部丢失。
  // 报告由 skill 脚本经 bash 覆盖时没有文件事件,所以在切换 tab、其他文件变化、评审开始 / 结束时比对
  // 修改时间和大小。
  const [criticFileKeys, setCriticFileKeys] = createSignal<Record<string, number>>({})
  const criticFileStamps = new Map<string, string>()
  const bumpCriticFile = (id: string) => setCriticFileKeys((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
  const refreshKeyOf = (tab: ResultTab) =>
    isCriticPath(tab.filePath) ? (criticFileKeys()[tab.id] ?? 0) : combinedRefreshKey()
  createEffect(
    on([() => props.activeId, combinedRefreshKey, criticReviewBusy, () => props.tabs.length], () => {
      const statFile = getDesktopApi()?.statFile
      if (!statFile) return
      for (const tab of props.tabs) {
        if (tab.type !== "html" || !tab.filePath || !isCriticPath(tab.filePath)) continue
        const { id, filePath } = tab
        void statFile(filePath)
          .then((stat) => {
            if (!stat) return
            const stamp = `${stat.mtimeMs}:${stat.size}`
            const known = criticFileStamps.get(filePath)
            criticFileStamps.set(filePath, stamp)
            if (known !== undefined && known !== stamp) bumpCriticFile(id)
          })
          .catch(() => {})
      }
    }),
  )

  // ★ LRU 驱逐:最多同时挂载 N 个 HTML tab 的 iframe,超出则卸载最久未访问的。
  //   被驱逐的 tab 仍在标签栏(display:none),切回时 iframe 重新挂载,内容从 tab.content 还原。
  //   驱逐时机:activate/openTab 更新 lastActivatedAt → memo 重算 → <Show> 切换 → HtmlRenderer onCleanup。
  //   注意:effect 在 memo 之后跑,disposePrototypeSession 调用时 iframe 已销毁,
  //   buildSubtypeCtx 的 postMessageToIframe 用 ?. 防御(见下方)。
  const MAX_MOUNTED_HTML_TABS = 5
  const isCanvasEditableLocalHtml = (t: ResultTab) =>
    t.type === "local-file" && isCanvasEditingEnabled(t.subtype) && /\.html?$/i.test(t.title || "")
  const mountedHtmlTabIds = createMemo(() => {
    const activeId = props.activeId
    const htmlTabs = props.tabs
      .filter(t => t.type === "html" || isCanvasEditableLocalHtml(t))
      .sort((a, b) => (b.lastActivatedAt ?? 0) - (a.lastActivatedAt ?? 0))
    const result = new Set<string>()
    for (const t of htmlTabs) {
      // 激活 tab 始终挂载,即使超出上限
      if (result.size >= MAX_MOUNTED_HTML_TABS && t.id !== activeId) continue
      result.add(t.id)
    }
    return result
  })
  let prevMountedIds = new Set<string>()
  createEffect(() => {
    const mounted = mountedHtmlTabIds()
    // 只 dispose 从"已挂载"变为"未挂载"的 tab(含被关闭的 tab),避免对无 session 的 tab 重复 dispose
    for (const id of prevMountedIds) {
      if (!mounted.has(id)) disposePrototypeSession(id)
    }
    prevMountedIds = mounted
  })

  const handleViewportChange = (vp: ViewportPreset) => {
    tracker.interaction({ module: "design", name: "change-viewport", extend: JSON.stringify({ viewport: vp }) })
    setViewport(vp)
    featureMutex.disableAll()
  }

  const buildSubtypeCtx = () => {
    const tab = activeTab()
    if (!tab) return null
    const tid = tab.id
    return {
      tab,
      sessionId: tab.sessionId ?? props.sessionId,
      showOctoToast,
      tracker,
      getDesktopApi,
      extractCodeBlock,
      observedUrlsGetter: observedUrlsGetters[tid] ? () => observedUrlsGetters[tid]?.() ?? [] : undefined,
      usePixsoTransport,
      postMessageToIframe: iframePostMessages[tid] ? (data: unknown) => { iframePostMessages[tid]?.(data) } : undefined,
      iframeElementGetter: iframeElementGetters[tid] ? () => iframeElementGetters[tid]?.() : undefined,
      sdkDirectory: props.sdkDirectory,
      workspaceKind: workspaceKind(),
    }
  }

  createEffect(on(() => featureMutex.state.editing, (editing, prev) => {
    if (prev && !editing) {
      const ctx = buildSubtypeCtx()
      const handler = ctx && getSubtypeHandler(ctx.tab.subtype)
      if (handler?.handleLocalEditDisable) void handler.handleLocalEditDisable(ctx!)
    }
  }))

  const handleLocalEditToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (!ctx) return
    const handler = getSubtypeHandler(ctx.tab.subtype)
    const enabling = handler?.handleLocalEdit
      ? !getSessionById(ctx.tab.id)?.editing
      : !featureMutex.state.editing
    if (handler?.handleLocalEdit) {
      const handled = await handler.handleLocalEdit(ctx)
      if (handled === true) return
    }
    const nextEditing = !featureMutex.state.editing
    featureMutex.toggleFeature('editing')
    tracker.interaction({ module: "design", name: "toggle-edit-mode", extend: JSON.stringify({ action: nextEditing ? "open" : "close" }) })
  }

  const handleDrawToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (!ctx) return
    const handler = getSubtypeHandler(ctx.tab.subtype)
    if (handler?.handleDrawEdit) {
      const handled = await handler.handleDrawEdit(ctx)
      if (handled === true) return
    }
    const nextDrawing = !featureMutex.state.drawing
    featureMutex.toggleFeature('drawing')
    tracker.interaction({ module: "design", name: "toggle-draw-mode", extend: JSON.stringify({ action: nextDrawing ? "open" : "close" }) })
  }

  const handleCommentToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (!ctx) return
    const handler = getSubtypeHandler(ctx.tab.subtype)
    if (handler?.handleComment) {
      const handled = await handler.handleComment(ctx)
      if (handled === true) return
    }
    const nextCommenting = !featureMutex.state.commenting
    featureMutex.toggleFeature('commenting')
    tracker.interaction({ module: "design", name: "toggle-comment-mode", extend: JSON.stringify({ action: nextCommenting ? "open" : "close" }) })
  }

  const handleArchiveToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (!ctx) return
    // 归档前先保存手动修改（docs/07 二.4，canvasEditing tab）
    await props.onPreCanvasSave?.()
    const handler = getSubtypeHandler(ctx.tab.subtype)
    if (handler?.handleArchive) {
      const handled = await handler.handleArchive(ctx)
      if (handled === true) return
    }
    const nextArchiving = !featureMutex.state.archiving
    featureMutex.toggleFeature('archiving')
    tracker.interaction({ module: "design", name: "toggle-archive-mode", extend: JSON.stringify({ action: nextArchiving ? "open" : "close" }) })
  }

  const handleLocalEditSave = async (payload: LocalEditSavePayload): Promise<boolean> => {
    const tab = activeTab()
    if (!tab) {
      return false
    }

    const handler = getSubtypeHandler(tab.subtype)
    if (!handler?.handleLocalEditSave) {
      return false
    }

    const ctx = {
      tab,
      showOctoToast,
      tracker,
      getDesktopApi,
      extractCodeBlock,
      usePixsoTransport,
      edit: payload,
    }

    const handled = await handler.handleLocalEditSave(ctx)
    return handled === true
  }

  const handleModelEditToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (!ctx) return
    const handler = getSubtypeHandler(ctx.tab.subtype)
    if (!handler?.modelEditConfig) return
    const nextModelEditing = !featureMutex.state.modelEditing
    featureMutex.toggleFeature('modelEditing')
    tracker.interaction({ module: "design", name: "toggle-model-edit-mode", extend: JSON.stringify({ action: nextModelEditing ? "open" : "close" }) })
  }

  /** 「保存到资产库(局部)」元素选择模式开关（与其他交互模式互斥）。
   *  subtype 可经 handler.handleAssetPick 接管（返回 true 跳过通用 edit-bridge 选择流程）。 */
  const handleAssetPickToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (ctx) {
      const handled = await getSubtypeHandler(ctx.tab.subtype)?.handleAssetPick?.(ctx)
      if (handled === true) return
    }
    const nextPicking = !featureMutex.state.assetPicking
    featureMutex.toggleFeature('assetPicking')
    tracker.interaction({ module: "design", name: "toggle-asset-pick-mode", extend: JSON.stringify({ action: nextPicking ? "open" : "close" }) })
  }

  /** 资产库保存进行中（全页面 / 局部共用）：ActionBar 下载按钮据此禁用 + hover「保存中」 */
  const [assetSaving, setAssetSaving] = createSignal(false)

  /** 「保存到资产库」上传弹窗请求（ActionBar 全页面 / HtmlRenderer 局部两处上报） */
  const [assetUploadRequest, setAssetUploadRequest] = createSignal<AssetUploadRequest | null>(null)
  const handleAssetUploadRequest = (req: AssetUploadRequest) => setAssetUploadRequest(req)

  /** 关闭上传弹窗（取消 / 成功共用）：下载按钮退出激活态；局部变体同时退出元素选择模式 */
  const closeAssetUploadDialog = () => {
    const req = assetUploadRequest()
    setAssetUploadRequest(null)
    if (req?.variant === "partial") featureMutex.disableAll()
  }

  const handleModelEditSave = async (element: ModelEditElement, prev: Record<string, any>, current: Record<string, any>, ctx: any): Promise<boolean | void> => {
    const tab = activeTab()
    if (!tab) return false
    const handler = getSubtypeHandler(tab.subtype)
    if (!handler?.modelEditConfig) return false
    const result = await handler.modelEditConfig.saveCallback({
      ...ctx,
      prev, current,
    })
    const prompt = typeof result === 'string' ? result : ''
    if (prompt) await sendTextToAgent(prompt, { source: 'model-edit' })
    tracker.interaction({ module: "design", name: "save-model-edit-changes", extend: JSON.stringify({ type: tab.type }) })
    return prompt ? undefined : true
  }

  const handleModelEditDelete = async (element: ModelEditElement, ctx: any): Promise<boolean | void> => {
    const tab = activeTab()
    if (!tab) return false
    const handler = getSubtypeHandler(tab.subtype)
    if (!handler?.modelEditConfig) return false
    const result = await handler.modelEditConfig.deleteCallback(ctx)
    const prompt = typeof result === 'string' ? result : ''
    if (prompt) await sendTextToAgent(prompt, { source: 'model-edit' })
    tracker.interaction({ module: "design", name: "delete-model-edit-element", extend: JSON.stringify({ type: tab.type }) })
    return prompt ? undefined : true
  }

  const handleScene3dEditToggle = async () => {
    const ctx = buildSubtypeCtx()
    if (!ctx) return
    const handler = getSubtypeHandler(ctx.tab.subtype)
    if (!handler?.scene3dEditConfig) return
    const nextScene3dEditing = !featureMutex.state.scene3dEditing
    // 切态:进入时 HtmlRenderer 的 iframeSrc 给 iframe URL 加 ?edit=1,entry.ts 分流到
    // edit-main.ts 挂载内置 3D 编辑面板;退出时去掉参数回到 main.ts 预览态。
    // 保存不在 toggle 里处理——iframe 内置编辑器点保存时通过 postMessage(od:scene3d-save)
    // 回传 payload,由 handleScene3dSave 接收并发给 AI。
    featureMutex.toggleFeature('scene3dEditing')
    tracker.interaction({ module: "design", name: "toggle-scene3d-edit-mode", extend: JSON.stringify({ action: nextScene3dEditing ? "open" : "close" }) })
  }

  // iframe 内置 3D 编辑器保存时回传 scene3d-changes 文本 → 包装 prompt 发 AI → 退出编辑态回预览
  const handleScene3dSave = async (payload: string) => {
    const tab = activeTab()
    if (!tab) return
    const handler = getSubtypeHandler(tab.subtype)
    if (!handler?.scene3dEditConfig) return
    try {
      const prompt = await handler.scene3dEditConfig.buildPrompt({ filePath: tab.filePath ?? '', payload })
      if (activeTab()?.id !== tab.id) return
      await sendTextToAgent(prompt, { source: 'scene3d-edit' })
    } catch (error) {
      showOctoToast({ title: '无法提交场景修改', description: String(error), variant: 'error' })
      return
    }
    if (activeTab()?.id !== tab.id) return
    tracker.interaction({ module: "design", name: "save-scene3d-edit-changes", extend: JSON.stringify({ type: tab.type }) })
    featureMutex.toggleFeature('scene3dEditing')
  }

  const getHtmlMode = (id: string) => htmlModes()[id] ?? "preview"

  const toggleHtmlMode = (id: string) => {
    const current = getHtmlMode(id)
    const nextMode = current === "preview" ? "edit" : "preview"
    tracker.interaction({ module: "design", name: "toggle-preview-source", extend: JSON.stringify({ mode: nextMode }) })
    setHtmlModes((prev) => ({ ...prev, [id]: nextMode }))
    if (nextMode === "edit") {
      featureMutex.disableAll()
    }
  }

  const canToggleMode = (tab: ResultTab) => tab.type === "html"

  createEffect(() => {
    const activeTabIds = new Set(props.tabs.map(t => t.id))
    const currentModes = htmlModes()
    const cleanedModes: Record<string, "preview" | "edit"> = {}
    
    for (const [id, mode] of Object.entries(currentModes)) {
      if (activeTabIds.has(id)) {
        cleanedModes[id] = mode
      }
    }
    
    if (Object.keys(currentModes).length !== Object.keys(cleanedModes).length) {
      setHtmlModes(cleanedModes)
    }
  })

  const handleRefresh = () => {
    tracker.interaction({ module: "design", name: "refresh-preview" })
    const tab = activeTab()
    // 刷新别的页面时不带上后台的评审报告(会丢勾选);激活的就是报告时只刷新它自己。
    // .critic 下的图片、文本等不走单独的刷新计数
    if (tab?.type === "html" && isCriticPath(tab.filePath)) bumpCriticFile(tab.id)
    else setRefreshKey((prev) => prev + 1)
  }

  const handleFocusModeToggle = () => {
    tracker.interaction({ module: "design", name: "toggle-focus-mode", extend: JSON.stringify({ action: props.focusMode ? "close" : "open" }) })
    props.onFocusModeToggle?.()
  }

const applyInspectOverrides = async (tabId: string, overrides: Array<{ elementId: string; prop: string; value: string }>) => {
    const tab = props.tabs.find(t => t.id === tabId)
    if (!tab || overrides.length === 0) return

    const rawContent = tab.content
    const htmlContent = extractCodeBlock(rawContent, "html")
    const isMarkdown = rawContent.includes("```html")

    const annotatedHtml = annotateElementsWithIds(htmlContent)

    const parser = new DOMParser()
    const doc = parser.parseFromString(annotatedHtml, "text/html")

    for (const { elementId, prop, value } of overrides) {
      const el = doc.querySelector(`[data-od-id="${elementId}"]`)
      if (el && el instanceof HTMLElement) {
        el.style.setProperty(prop, value, "important")
      }
    }

    const isFullDocument = htmlContent.includes("<html") || htmlContent.includes("<body")
    const updatedHtml = isFullDocument
      ? doc.documentElement.outerHTML
      : doc.body.innerHTML

    const cleanHtml = updatedHtml.replace(/ data-od-id="[^"]*"/g, '')

    const finalContent = isMarkdown
      ? "```html\n" + cleanHtml + "\n```"
      : cleanHtml

    await props.onContentChange?.(tabId, finalContent)
  }

  const handleOpenArtifactFile = (file: ArtifactFile) => {
    const card = artifactFileToOutputCard(file)
    props.onOpenArtifact?.(card)
    // file 类型不支持预览,handleOpenResult 会弹窗提示,不打开 tab。
    // 这里不能切到 tabs 模式,否则右侧会停留在无 tab 的空白 tabs 视图。
    if (card.type !== "file") {
      props.onViewModeChange("tabs")
    }
  }

  const handleCloseTabsByPath = (paths: string[]) => {
    const normalizedPaths = paths.map(p => p.replace(/\\/g, "/"))
    const pathSet = new Set(normalizedPaths)
    
    for (const tab of props.tabs) {
      const normalizedAbsolute = tab.absoluteFilePath?.replace(/\\/g, "/")
      if (normalizedAbsolute && pathSet.has(normalizedAbsolute)) {
        props.onClose(tab.id)
        continue
      }
      
      const normalizedFile = tab.filePath?.replace(/\\/g, "/")
      if (normalizedFile && pathSet.has(normalizedFile)) {
        props.onClose(tab.id)
      }
    }
  }

  return (
    <div
      class="flex flex-col flex-1 min-w-0 min-h-0"
      style={{ background: "var(--octo-surface-result)" }}
    >
      <TabBar
        tabs={props.tabs}
        activeId={props.activeId}
        onActivate={props.onActivate}
        onClose={props.onClose}
        viewMode={props.viewMode}
        onViewModeChange={props.sessionId ? props.onViewModeChange : undefined}
        showPlanEntry={!!props.planCard}
        planActive={props.planActive}
        planConfirmed={props.isPlanConfirmed?.()}
        planEnded={props.planEnded}
        onCollapseDrawer={props.onCollapseDrawer}
      />

      {/* 代码工作区:文件面板与 session 无关,无 session (新对话) 也挂载 */}
      <Show when={props.sessionId || projectScope()}>
        <div
          class="flex flex-col flex-1 min-h-0"
          style={{ display: props.viewMode === "files" ? "flex" : "none" }}
        >
          <DesignFilesPanel
            fileDropDivider={props.viewMode === "files" ? props.fileDropDivider : undefined}
            sessionId={props.sessionId ?? ""}
            refreshKey={props.filesRefreshKey ?? 0}
            onOpenFile={handleOpenArtifactFile}
            onAddToSession={props.onAddArtifactToSession}
            onAddToNewSession={props.onAddArtifactToNewSession}
            onCloseTabsByPath={handleCloseTabsByPath}
            onRemoveAttachmentsByPath={props.onRemoveAttachmentsByPath}
            onFilesRefresh={props.onFilesRefresh}
          />
        </div>
      </Show>

      {/* plan 模式 — 已退出/已结束，只读显示 plan 内容 */}
      <Show when={props.viewMode === "plan" && props.planEnded && !props.planConfirmPending}>
        <Show when={props.planCard} keyed>
          {(plan) => (
            <div class="flex flex-col flex-1 min-h-0 overflow-hidden">
              <DesignPlanRenderer
                content={plan.content}
                title={plan.title}
                artifactIdentifier={plan.artifactIdentifier}
                confirmed={true}
                disabled={true}
                onConfirm={() => {}}
                onContentChange={undefined}
                onBackToStrategy={() => {}}
                currentStep={2}
              />
            </div>
          )}
        </Show>
        <Show when={!props.planCard}>
          <div class="flex flex-col items-center justify-center flex-1 gap-3" style="background: var(--octo-surface-result);">
            <span style="color: var(--octo-text-secondary); font-size: 14px;">设计规划已结束</span>
          </div>
        </Show>
      </Show>

      {/* plan 模式 — 策略准备阶段（排除已确认和已结束状态） */}
      <Show when={props.viewMode === "plan" && props.planPhase === "strategy" && !props.childPlanConfirmed && !props.planConfirmPending && !props.planEnded}>
        <div class="flex flex-col flex-1 min-h-0 overflow-hidden">
          <StrategyFormRenderer
            formData={props.strategyFormData ?? {
              需求背景: "", 设计目标: "", 设计方法: "", 其他: "",
              用户画像: "", 用户旅程: "", 研究报告: "",
            }}
            onFieldChange={(field, value) => props.onStrategyFieldChange?.(field, value)}
            onGenerate={() => props.onGenerateStrategy?.()}
            isGenerating={props.isGenerating}
            disabled={props.childBusy}
            currentStep={1}
          />
        </div>
      </Show>

      {/* plan 模式 — 设计规划生成阶段,有 planCard 时渲染（未确认/未结束状态） */}
      <Show when={props.viewMode === "plan" && props.planPhase !== "strategy" && !props.planConfirmPending && !props.childPlanConfirmed && !props.planEnded}>
        <Show when={props.planCard}>
          <div class="flex flex-col flex-1 min-h-0 overflow-hidden">
            <DesignPlanRenderer
              content={planContent()}  // 优先取 tabStore，保留编辑
              title={props.planCard?.title ?? ""}
              artifactIdentifier={props.planCard?.artifactIdentifier}
              confirmed={props.isPlanConfirmed?.() ?? false}
              disabled={props.childBusy}
              onConfirm={() => props.onConfirmPlan?.(props.planCard?.artifactIdentifier)}
              onContentChange={(content) => {
                if (props.onContentChange && props.planCard?.id) {
                  props.onContentChange(props.planCard.id, content)
                }
              }}
              onBackToStrategy={() => props.onBackToStrategy?.()}
              currentStep={2}
            />
          </div>
        </Show>
      </Show>

      {/* plan 模式 — 方案已确认，等待主 agent 生成 HTML（按钮禁用状态，内容只读） */}
      <Show when={props.viewMode === "plan" && props.planConfirmPending}>
        <Show when={props.planCard} keyed>
          {(plan) => (
            <div class="flex flex-col flex-1 min-h-0 overflow-hidden">
              <DesignPlanRenderer
                content={plan.content}
                title={plan.title}
                artifactIdentifier={plan.artifactIdentifier}
                confirmed={true}
                disabled={true}
                onConfirm={() => {}}
                onContentChange={undefined}
                onBackToStrategy={() => {}}
                currentStep={2}
              />
              <div class="flex items-center justify-center gap-2 shrink-0" style="padding: 12px 24px; border-top: 1px solid rgba(0,0,0,0.06); background: var(--octo-surface-page);">
                <span class="i-svg-spinners-clock size-4" />
                <span style="color: var(--octo-text-secondary); font-size: 13px;">方案已确认，正在通知主 agent 生成 HTML...</span>
              </div>
            </div>
          )}
        </Show>
        {/* planCard 尚未同步时的兜底 */}
        <Show when={!props.planCard}>
          <div class="flex flex-col items-center justify-center flex-1 gap-3" style="background: var(--octo-surface-result);">
            <div class="flex items-center gap-2">
              <span class="i-svg-spinners-clock size-5" />
              <span style="color: var(--octo-text-secondary); font-size: 14px;">方案已确认，正在生成 HTML...</span>
            </div>
          </div>
        </Show>
      </Show>

      {/* plan 模式 — 已确认的第二阶段（跨重启后/已结束），按钮禁用，内容只读 */}
      <Show when={props.viewMode === "plan" && props.childPlanConfirmed && !props.planConfirmPending}>
        <Show when={props.planCard} keyed>
          {(plan) => (
            <div class="flex flex-col flex-1 min-h-0 overflow-hidden">
              <DesignPlanRenderer
                content={plan.content}
                title={plan.title}
                artifactIdentifier={plan.artifactIdentifier}
                confirmed={true}
                disabled={true}
                onConfirm={() => {}}
                onContentChange={undefined}
                onBackToStrategy={() => {}}
                currentStep={2}
              />
            </div>
          )}
        </Show>
      </Show>

      {/* plan 模式 — 生成阶段等待子 agent 输出 design-plan（排除已确认/已结束状态） */}
      <Show when={props.viewMode === "plan" && props.planPhase !== "strategy" && !props.planCard && !props.childPlanConfirmed && !props.planConfirmPending && !props.planEnded}>
        <Show when={props.childSessionStatus?.type === "idle" && props.childSessionStatus !== undefined}
          fallback={
            <div class="flex flex-col items-center justify-center flex-1 gap-3" style="background: var(--octo-surface-result);">
              <div class="flex items-center gap-2">
                <span class="i-svg-spinners-clock size-5" />
                <span style="color: var(--octo-text-secondary); font-size: 14px;">设计规划子 agent 正在生成中...</span>
              </div>
            </div>
          }>
          <div class="flex flex-col items-center justify-center flex-1 gap-3" style="background: var(--octo-surface-result);">
            <div class="flex flex-col items-center gap-2">
              <span style="color: var(--octo-text-secondary); font-size: 14px;">模型生成的策略格式异常，请重新生成</span>
              <button
                type="button"
                onClick={() => props.onBackToStrategy?.()}
                class="text-[14px] font-medium rounded-[999px] transition-colors cursor-pointer"
                style={{
                  height: "32px",
                  padding: "0 16px",
                  "line-height": "22px",
                  background: "#0a59f7",
                  color: "white",
                  border: "none",
                  "margin-top": "8px",
                }}
              >
                返回策略准备
              </button>
            </div>
          </div>
        </Show>
      </Show>

        <Show when={props.viewMode === "tabs"}>
          {/* ★ 渲染所有已打开 tab,非激活的 display:none 隐藏。
              切换 tab 不再销毁/重建 iframe,HtmlRenderer 内部状态(滚动位置、
              编辑草稿等)保留。注意:prototype 编辑 session 仍在 activeId 变化时
              由 disposeAllPrototypeSessions() 销毁(见上方 createEffect),切回需
              重新进入编辑模式。 */}
          <For each={props.tabs}>
            {(tab) => {
              const tabId = tab.id
              const tabType = tab.type
              const canToggle = canToggleMode(tab)
              const htmlMode = createMemo(() => getHtmlMode(tabId))
              const showFocusToggle = tabType !== "design-plan"
              const isActive = () => tab.id === props.activeId
              // tab 被关闭时(<For> 移除该项),清理 per-tab 句柄 Map,避免持有已销毁 iframe 的引用
              onCleanup(() => {
                delete observedUrlsGetters[tabId]
                delete iframePostMessages[tabId]
                delete iframeElementGetters[tabId]
              })

              return (
                <div
                  class="flex flex-col flex-1 min-w-0 overflow-hidden"
                  style={{ display: isActive() ? "flex" : "none" }}
                >
                <Show when={tabType !== "design-plan"}>
<ActionBar
                    tab={tab}
                    mode={canToggle ? htmlMode() : undefined}
                    interactionMode={isCanvasEditingEnabled(tab.subtype) ? canvasState.interactionMode : undefined}
                    onInteractionModeChange={isCanvasEditingEnabled(tab.subtype) ? toggleInteractionMode : undefined}
                    canUndo={isCanvasEditingEnabled(tab.subtype) ? props.canUndo : undefined}
                    canRedo={isCanvasEditingEnabled(tab.subtype) ? props.canRedo : undefined}
                    onUndo={isCanvasEditingEnabled(tab.subtype) ? props.onCanvasUndo : undefined}
                    onRedo={isCanvasEditingEnabled(tab.subtype) ? props.onCanvasRedo : undefined}
                    dirtyCount={isCanvasEditingEnabled(tab.subtype) ? props.canvasDirtyCount : undefined}
                    onManualSave={isCanvasEditingEnabled(tab.subtype) ? props.onCanvasManualSave : undefined}
                    onPreSave={isCanvasEditingEnabled(tab.subtype) ? props.onPreCanvasSave : undefined}
                    commentStats={isCanvasEditingEnabled(tab.subtype) && isActive() ? () => canvasCommentStats() : undefined}
                    onModeChange={canToggle ? () => toggleHtmlMode(tabId) : undefined}
                    viewport={viewport()}
                    onViewportChange={handleViewportChange}
                    palette={palette()}
                    onPaletteChange={setPalette}
                    editing={featureMutex.state.editing}
                    onEditToggle={htmlMode() === "edit" ? undefined : handleLocalEditToggle}
                    modelEditing={featureMutex.state.modelEditing}
                    onModelEditToggle={htmlMode() === "edit" ? undefined : handleModelEditToggle}
                    scene3dEditing={featureMutex.state.scene3dEditing}
                    onScene3dEditToggle={htmlMode() === "edit" ? undefined : handleScene3dEditToggle}
                    drawing={featureMutex.state.drawing}
                    onDrawToggle={htmlMode() === "edit" ? undefined : handleDrawToggle}
                    commenting={featureMutex.state.commenting}
                    onCommentToggle={htmlMode() === "edit" ? undefined : handleCommentToggle}

archiving={featureMutex.state.archiving}
                     onArchiveToggle={htmlMode() === "edit" ? undefined : handleArchiveToggle}
                      assetPicking={featureMutex.state.assetPicking}
                      onAssetPickToggle={htmlMode() === "edit" ? undefined : handleAssetPickToggle}
                      assetDialogOpen={!!assetUploadRequest()}
                      onAssetUploadRequest={handleAssetUploadRequest}
                      assetSaving={assetSaving()}
                      onRefresh={handleRefresh}
                      observedResourceUrls={() => observedUrlsGetters[tabId]?.() || []}
                      focusMode={props.focusMode}
                      onFocusModeToggle={tabType !== "design-plan" ? handleFocusModeToggle : undefined}
                      historyEntries={props.historyEntries}
                      currentVersionId={props.currentVersionId}
                      onHistorySwitch={props.onHistorySwitch}
                       onHistoryToggle={props.onHistoryToggle}
                       onAssessmentActivate={() => featureMutex.disableAll()}
                        sessionId={props.sessionId}
                       sdkDirectory={props.sdkDirectory}
                        workspaceKind={workspaceKind()}
                        skillConfig={props.skillConfig}
                        postMessageToIframe={(data: unknown) => iframePostMessages[tabId]?.(data)}
                        iframeElementGetter={() => iframeElementGetters[tabId]?.()}
                       onFilesRefresh={props.onFilesRefresh}
                       disabled={props.disabled}
                      />





                </Show>
                <div class="flex-1 min-h-0 min-w-0 overflow-hidden">
                  <Switch
                    fallback={
                      <div class="p-4 overflow-auto h-full">
                        <pre class="text-sm text-[var(--octo-text-primary)] whitespace-pre-wrap font-mono">{tab.content}</pre>
                      </div>
                    }
                  >
                    <Match when={tabType === "table"}>
                      <TableRenderer content={tab.content} />
                    </Match>
                    <Match when={tabType === "markdown" || tabType === "markdown-document"}>
                      <MarkdownRenderer content={tab.content} />
                    </Match>
                    <Match when={tabType === "mindmap" || tabType === "diagram"}>
                      <DiagramRenderer content={tab.content} />
                    </Match>
                    <Match when={tabType === "json"}>
                      <JsonRenderer content={tab.content} />
                    </Match>
<Match when={tabType === "html" || (tabType === "local-file" && isCanvasEditableLocalHtml(tab))}>
<Show when={mountedHtmlTabIds().has(tabId)} fallback={<div class="flex-1 min-h-0" />}>
<HtmlRenderer
                            content={tab.content}
                            mode={htmlMode()}
                            canvasEditing={isCanvasEditingEnabled(tab.subtype) && htmlMode() === "preview"}
                            interactionMode={isCanvasEditingEnabled(tab.subtype) && htmlMode() === "preview" ? canvasState.interactionMode : undefined}
                            onSelectionChange={isCanvasEditingEnabled(tab.subtype) && htmlMode() === "preview" ? (t) => setCanvasState("selection", t) : undefined}
                            viewport={viewport()}
                            palette={palette()}
                            inspecting={false}
                            editing={isActive() && featureMutex.state.editing && !getSubtypeHandler(tab.subtype)?.handleLocalEdit}
                            modelEditing={isActive() && featureMutex.state.modelEditing}
                            modelEditConfig={getSubtypeHandler(tab.subtype)?.modelEditConfig}
                            onModelEditSave={handleModelEditSave}
                            onModelEditDelete={handleModelEditDelete}
                            scene3dEditing={isActive() && featureMutex.state.scene3dEditing}
                            onScene3dSave={handleScene3dSave}
                            drawing={isActive() && featureMutex.state.drawing}
                            commenting={isActive() && featureMutex.state.commenting}
                            archiving={isActive() && featureMutex.state.archiving}
                            assetPicking={isActive() && featureMutex.state.assetPicking}
                            onAssetUploadRequest={handleAssetUploadRequest}
                            onDrawActiveChange={(active) => active ? featureMutex.enableFeature('drawing') : featureMutex.toggleFeature('drawing')}
                            onResetArchiving={() => featureMutex.toggleFeature('archiving')}
                            inspectPanel={true}
                            onInspectTarget={setInspectTarget}
                            onSaveOverrides={(overrides) => applyInspectOverrides(tabId, overrides)}
                            onContentChange={async (content, op) => { await props.onContentChange?.(tabId, content, op) }}
                            onCanvasUndo={props.onCanvasUndo}
                            onCanvasRedo={props.onCanvasRedo}
                            onCanvasManualSave={props.onCanvasManualSave}
                            onObservedUrls={(urls) => props.onObservedUrls?.(tabId, urls)}
                            canvasDirtyCount={props.canvasDirtyCount}
                            tabActive={isActive()}
                            onCanvasCommentStats={(s) => { setCanvasCommentStats(s); props.onCanvasCommentStats?.(s) }}
                            onHistorySwitch={props.onHistorySwitch}
                            refreshKey={refreshKeyOf(tab)}
                            filePath={tab.filePath}
                            commentFilePath={tab.commentFilePath}
                            sessionId={tab.sessionId ?? props.sessionId}
                            workspaceKind={workspaceKind()}
                            sdkUrl={globalSDK.url}
                            sdkDirectory={props.sdkDirectory}
                            onSaveFile={async (content) => {
                              if (!tab.filePath) return
                              const html = extractCodeBlock(content, "html")
                              await saveArtifactContent(tab.filePath, html)
                            }}
                            onRefreshNeeded={handleRefresh}
                              tabTitle={tab.title}
                              onSaveLocalEdit={getSubtypeHandler(tab.subtype)?.handleLocalEditSave ? handleLocalEditSave : undefined}
                              observedUrlsGetter={(g) => { if (g) observedUrlsGetters[tabId] = g }}
                              registerIframePostMessage={(fn) => { if (fn) iframePostMessages[tabId] = fn }}
                              iframeElementGetter={(g) => { if (g) iframeElementGetters[tabId] = g }}
                              onCriticMessage={(data) => props.onCriticMessage?.(tab, data, (message) => iframePostMessages[tabId]?.(message))}
                              subtype={tab.subtype}
                              tabId={tab.id}
                              disabled={props.disabled}
                              skillConfig={props.skillConfig}
                              artifactFiles={props.artifactFiles}
                              productId={props.productId}
                              onDownloadProductAsset={props.onDownloadProductAsset}
                              onUpdateMentionPath={props.onUpdateMentionPath}
                              onFilesTabOpen={props.onFilesTabOpen}
                              />
                    </Show>
                    </Match>
                    <Match when={tabType === "deck"}>
                      <DeckRenderer content={tab.content} />
                    </Match>
                    <Match when={tabType === "svg"}>
                      <iframe
                        src={`${pathToLocalUrl(tab.filePath || "")}?v=${combinedRefreshKey()}`}
                        style={{ width: "100%", height: "100%", border: "none" }}
                      />
                    </Match>
                    <Match when={tabType === "react-component"}>
                      <ReactComponentRenderer content={tab.content} title={tab.title} />
                    </Match>
                    <Match when={tabType === "design-plan"}>
                      <DesignPlanRenderer
                        content={tab.content}
                        title={tab.title}
                        artifactIdentifier={tab.artifactIdentifier}
                        confirmed={props.isPlanConfirmed?.() ?? false}
                        disabled={props.planEnded}
                        onConfirm={() => props.onConfirmPlan?.(tab.artifactIdentifier)}
                        onContentChange={props.planEnded ? undefined : (content) => { props.onContentChange?.(tabId, content) }}
                      />
                    </Match>
                    <Match when={tabType === "local-file"}>
                      <iframe
                        src={tab.absoluteFilePath?.match(/^https?:\/\//i)
                          ? tab.absoluteFilePath
                          : pathToLocalUrl(tab.absoluteFilePath || "")}
                        style={{ width: "100%", height: "100%", border: "none" }}
                      />
                    </Match>
                    <Match when={tabType === "image"}>
                      <ImageRenderer filePath={tab.filePath!} refreshKey={combinedRefreshKey()} />
                    </Match>
                    <Match when={tabType === "video"}>
                      <VideoRenderer filePath={tab.filePath!} refreshKey={combinedRefreshKey()} />
                    </Match>
                    <Match when={tabType === "audio"}>
                      <AudioRenderer filePath={tab.filePath!} refreshKey={combinedRefreshKey()} />
                    </Match>
                    <Match when={tabType === "pdf"}>
                      <PdfRenderer filePath={tab.filePath!} refreshKey={combinedRefreshKey()} />
                    </Match>
                    <Match when={tabType === "text"}>
                      <TextRenderer filePath={tab.filePath!} refreshKey={combinedRefreshKey()} />
                    </Match>
                    <Match when={tabType === "file"}>
                      <div class="flex items-center justify-center h-full">
                        <span style={{ color: "var(--octo-text-secondary)", "font-size": "14px" }}>
                          此格式不支持预览
                        </span>
                      </div>
                    </Match>
                  </Switch>
                </div>
                </div>
              )
            }}
          </For>
        </Show>
    <PrototypeCtxMenu />
    <PrototypePropertyEditor
      sessionId={props.sessionId}
      skillConfig={props.skillConfig}
      artifactFiles={props.artifactFiles}
      productId={props.productId}
      onDownloadProductAsset={props.onDownloadProductAsset}
      onUpdateMentionPath={props.onUpdateMentionPath}
      onFilesTabOpen={props.onFilesTabOpen}
      onAssetConfirm={getSubtypeHandler(activeTab()?.subtype)?.onAssetConfirm ?? props.onAssetConfirm}
    />
    <Show when={activeAgentExec()?.visible}>
      <AgentExecutionPanel tabId={props.activeId!} />
    </Show>
    <Show when={activeAgentExec() && !activeAgentExec()!.visible}>
      <button
        type="button"
        onClick={() => setAgentExecution(prev => props.activeId && prev[props.activeId] ? { ...prev, [props.activeId]: { ...prev[props.activeId], visible: true } } : prev)}
        style={{
          position: "fixed",
          right: "16px",
          top: "50%",
          transform: "translateY(-50%)",
          "z-index": "100000",
          display: "flex",
          "align-items": "center",
          gap: "6px",
          padding: "8px 14px",
          "border-radius": "20px",
          border: "1px solid rgba(0,0,0,0.1)",
          background: "var(--octo-bg-primary, #fff)",
          "box-shadow": "0 2px 12px rgba(0,0,0,0.12)",
          cursor: "pointer",
          "font-size": "13px",
          color: "var(--octo-text-primary, #1a1a1a)",
        }}
      >
        <span class="agent-exec-spinner" style={{ width: "12px", height: "12px", "border-width": "2px" }} />
        查看 Agent
      </button>
    </Show>
    <Show when={assetUploadRequest()} keyed>
      {(req) => (
        <AssetUploadDialog
          request={req}
          productId={props.productId}
          saving={assetSaving()}
          onSavingChange={setAssetSaving}
          onCancel={closeAssetUploadDialog}
          onSuccess={closeAssetUploadDialog}
        />
      )}
    </Show>
  </div>
)
}
