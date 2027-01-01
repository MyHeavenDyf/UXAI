import "./octo-tokens.css"
import "./components/slash-popover.css"
import "../pattern/assets/style/chat/intent-confirm-card.css"
import { type MentionSelection } from "./components/mention-popover"
import { ProseMirrorEditor, getDocTextWithMentions, extractMentionsFromDoc, docJSONFromPlainText, docFromJSON, type MentionAttrs } from "./components/prosemirror-editor"
import { AddonMenu } from "./components/addon-menu"
import { DesignStrategyIcon } from "./components/addon-menu/icons"
import { encodeAssetUrl, getAssetDisplayName, hasAssetParseSource, isAssetArchiveDocPath, joinUrl } from "./components/addon-menu/asset-library"
import { showOctoToast, dismissOctoToast } from "./components/octo-toast"
import { createVoiceInput, VoiceInputButton, VoiceWave } from "./components/voice-input"
import { type PanelSkill, type SkillConfig, lookupDisplayName } from "./components/skill-config-types"
import { loadSkillsFromPanel } from "@/utils/skill-config"
import { MANUAL_CONTINUE_HEADERS, MANUAL_INTERACTION } from "@/utils/manual-interaction"
import { lastSessionUserMessage, syncSessionModel } from "@/pages/session/session-model-helpers"
import {
  fetchArtifactList,
  fetchArtifactContent,
  formatFileSize,
  uploadArtifactFile,
  type ArtifactFile,
  type ArtifactFileKind,
  type ArtifactFiles,
} from "./utils/artifact-file-api"
import type { Message, Session, SessionStatus, UserMessage } from "@opencode-ai/sdk/v2/client"
import type { FilePartInput, TextPartInput } from "@opencode-ai/sdk/v2/client"
import { Binary } from "@opencode-ai/core/util/binary"
import { DataProvider } from "@opencode-ai/ui/context/data"
import { unwrapMetaTool } from "@opencode-ai/ui/message-part"
import { createFollowScroll, useFilteredList } from "@opencode-ai/ui/hooks"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { InlineInput } from "@opencode-ai/ui/inline-input"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useCommand } from "@/context/command"
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  untrack,
  type JSX,
} from "solid-js"
import { tracker } from "@/utils/tracker"
import { octoInfo, octoLog, octoLogLazy, octoWarn } from "@/utils/octo-log"
import { createSessionSingleFlight } from "@/utils/create-session"
import { createSkillUsageTracker } from "@/utils/skill-usage-tracker"
import { compressImageWithNotice, ImageCompressNotice } from "@/components/image-compress-notice"
import { closePrototypePanels } from "./utils/prototype-utils"
import { createStore, produce } from "solid-js/store"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { useGlobalSync } from "@/context/global-sync"
import { dropSessionCaches } from "@/context/global-sync/session-cache"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import { SubmitReceipts, createReceiptReconciler, reconcileSubmitReceipt } from "@/context/submit-receipt"
import { createAgentTaskClient } from "@/utils/agent-task-client"
import { SDKProvider, useSDK } from "@/context/sdk"
import { Identifier } from "@/utils/id"
import { captureSourceSnapshot, redactDeliveryError, type SourceBaseline } from "./utils/fastui-delivery-notice"
import { SyncProvider, useSync } from "@/context/sync"
import { TerminalProvider } from "@/context/terminal"
import { TerminalPanel } from "@/pages/session/terminal-panel"
import { useTerminalCommands } from "@/pages/session/use-terminal-commands"
import { TerminalToggleButton } from "@/components/terminal-toggle-button"

import { LocalProvider, useLocal } from "@/context/local"
import { getCommandRequest, getModelRequest } from "@/context/model-variant"
import { useTabModel } from "@/hooks/use-tab-model"
import { useLayout } from "@/context/layout"
import { useMakeLayout, MAKE_CENTER_MIN, MAKE_RIGHT_MIN, MAKE_CRATIO_DEFAULT } from "@/context/make-layout"
import { useLanguage } from "@/context/language"
import { useSettings } from "@/context/settings"
import { useProviders } from "@/hooks/use-providers"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useScheduleSessions } from "@/hooks/use-schedule-sessions"
import { ScheduleCreateDialog } from "@/components/schedule-create-dialog"
import { IconScheduleAlarm } from "@/components/schedule-icons"
import { useWorkspaceKind } from "@/hooks/use-workspace-kind"
import { useProjectSelection } from "@/hooks/use-project-selection"
import { sessionTitle } from "@/utils/session-title"
import {
  createChildSessionRestorer,
  createChildRestoreFailures,
  decideCachedChildRestore,
  VISIBLE_CHILD_AGENTS,
  type RestorableChildSession,
} from "@/utils/child-session-restore"
import { pickNextSession, sessionErrorMessage, sortedActiveSessions } from "@/utils/session-delete"
import { useSessionDelete } from "@/hooks/use-session-delete"
import { useSessionPin, peekRecentPositionBeforePin, orderRecentIds, recentAnchor, reinsertRecent } from "@/hooks/use-session-pin"
import { DialogDeleteSession } from "@/components/dialog-delete-session"
import { DialogCreateGroup } from "@/components/dialog-create-group"
import { SessionContextMenu } from "@/components/session-context-menu"
import { useSharedSessionImportContext } from "@/components/shared-session-import-context"
import { kindOf } from "@/components/workspace-switcher"
import { useMakeGroupsContext, consumePendingGroup, clearPendingGroup } from "@/context/make-groups"
import { getMappingStore } from "@/hooks/use-session-groups"
import { DialogPreviewUnavailable } from "./components/dialog-preview-unavailable"
import { DialogSessionInsights } from "@/pages/insight/components/session-insights"
import { isRuntimeSession, reasoningEffortRefusalOf } from "@/utils/runtime-capability"
import {
  commandContextPart,
  isPureControlCommand,
  modelSupportsCommandImages,
  stripHostCommand,
  uploadManifestContextPart,
} from "@/utils/command-dispatch"
import { PluginToolChip, PluginToolMenu } from "@/components/plugin-tool-menu"
import { WorkflowIntentChip } from "@/components/workflow-intent-chip"
import { pluginToolIntentPart, type PluginToolSelection } from "@/utils/plugin-tool-intent"
import { workflowIntentPart, type WorkflowIntent } from "@/utils/workflow-intent"
import { createWorkflowAvailability } from "@/utils/workflow-availability"
import { requestPluginInstall } from "@/utils/plugin-install-intent"
import { interpretSessionCommandResult, verifyCommandState, type SessionCommandOutcome } from "@/utils/command-receipt"
import { projectionUnit, useRuntimeComposition } from "@/utils/runtime-composition"
import { clearForkBoundary as clearStoredForkBoundary, loadForkBoundary as loadStoredForkBoundary, saveForkBoundary as saveStoredForkBoundary } from "./utils/fork-boundary"
import { directoryHeader, serverAuthHeaders } from "@/utils/headers"
import { staleBusySessionIDs } from "@/utils/session-status-reconcile"
import { AttachmentBar, type Attachment, type AttachmentStatus, type AttachmentSource } from "./components/attachment-bar"
import { validateFile, validateFileForExternal, formatUploadsForPrompt, isImageFile, imageMimeFor, getExt } from "../insight/lib/upload"
import { importFileToWorktree } from "../insight/utils/worktree-import"
import { isBlockedLocalFile, isPreviewableMedia } from "../insight/utils/output-type"
import { encodeFilePath } from "@/context/file/path"
import { InsightTurn, type OutputCard, type OutputCardType, type DeltaLogEntry, type UserAttachment } from "./components/insight-turn"
import { SessionTaskPlanDock } from "@/components/agent-task-center/session-task-plan"
import { NativeCollabPanel, NativeGoalBar, NativePlanStatus, NativeTeamToggle, NewSessionTeamToggle, useSessionEngine } from "@/components/native-agent-panel"
import { NativeWorkflowPanel } from "@/components/native-workflow-panel"
import { NativePermissionControl } from "@/components/native-permission-control"
import { DialogSettings } from "@/components/dialog-settings"
import { NativeQueueDock } from "@/components/native-queue-dock"
import { SessionTodoPanel } from "@/components/session-todo-panel"
import { SubmitReceiptStatus } from "@/components/submit-receipt-status"
import { QueuedModelSwitchHint } from "@/components/queued-model-switch-hint"
import { Virtualizer, type VirtualizerHandle } from "virtua/solid"
import { CriticReviewCard } from "./components/critic-review-card"
import {
  createCriticSnapshot,
  criticBlocksLaunch,
  criticErrorText,
  criticRawError,
  criticTurnMessageID,
  deriveCriticState,
  fileNameFromCriticTitle,
  fileNameOf,
  isCriticPath,
  readCriticMeta,
  selectCriticChildren,
  type CriticLoad,
  type CriticReviewMeta,
  type CriticState,
} from "./utils/critic-review"
import {
  CRITIC_REVIEW_EVENT,
  criticSourceOf,
  rememberCriticSource,
  setCriticPageLocks,
  setCriticReviewBusy,
  criticPageLockMessage,
  criticStartErrorOf,
  rememberCriticStartError,
  type CriticReviewEventDetail,
} from "./utils/critic-review-state"
import { createCriticLauncher } from "./utils/critic-launch"
import { createCriticFixer } from "./utils/critic-fix-launch"
import {
  CRITIC_FIX_AGENT,
  FIX_LOCK_MESSAGE,
  FIX_MESSAGE,
  deriveFixState,
  fileNameFromFixTitle,
  findReportSource,
  fixLockOfPage,
  fixLockOfReport,
  isFixablePage,
  normalizePath as normalizeFixPath,
  outputDirOfSnapshot,
  placeOfReport,
  readFixRecord,
  readFixRecords,
  saveFixRecord,
  type CriticFixFiles,
  type CriticFixItem,
  type CriticFixMeta,
  type CriticFixState,
  type CriticFixSupport,
} from "./utils/critic-fix"
import { CriticFixCard } from "./components/critic-fix-card"
import { CriticFixAdoptDialog, CriticFixConfirmDialog, askDialog } from "./components/critic-fix-dialog"
import { TurnAnchorNav } from "./components/turn-anchor-nav"
import { type ToolCallInfo, toolFamily } from "./components/tool-call-card"
import { MakeQuestionDock } from "./components/make-question-dock"
import { sessionQuestionRequest, sessionPermissionRequest } from "@/pages/session/composer/session-request-tree"
import { useReconciledQuestions } from "@/utils/pending-questions"
import type { PermissionRequest, QuestionRequest } from "@opencode-ai/sdk/v2"
import { usePermission } from "@/context/permission"
import { SessionPermissionDock } from "@/pages/session/composer/session-permission-dock"
import { PermissionWaitingNotice } from "@/components/permission-dialog"
import { ResultViewer } from "./components/result-viewer/index"
import { PlanEntryBanner } from "./components/result-viewer/plan-entry-banner"
import { createTabStore, type ResultTab } from "./components/result-viewer/tab-store"
import { TemplatePicker } from "./components/template-picker"
import { NewSessionView } from "@/components/session"
import { SessionLoadErrorGate } from "@/components/session-load-error"
import { Spinner } from "@opencode-ai/ui/spinner"
import { ContextUsageTrigger } from "@/components/context-usage-trigger"
import { Icon } from "@opencode-ai/ui/icon"
import { IconNotepad } from "@/pages/_shell/icons"
import { createSnapshotStore } from "./utils/snapshot-store"
import { createBgCompareGuard } from "./utils/bg-compare-guard"
import { VersionPanel } from "./components/result-viewer/version-panel"
import { MODEL_TRIGGER_BASE_CLASS, ModelSelectorPopover, ModelTriggerLabel } from "@/components/dialog-select-model"
import { createPermissionApprovalDraft, PermissionApprovalSelect } from "@/components/permission-approval-select"
import { MakeModelRiskDialog } from "./make-model-risk-dialog"
import { ComplianceNotice } from "@/components/compliance-notice"
import { DesignSystemSelector, DESIGN_SYSTEM_NONE } from "./components/design-system-selector"
import { useUploadRiskGate } from "@/components/upload-risk-gate"
import { showInsightNotice, InsightNoticeHost } from "@/pages/insight/components/insight-notice"
import { ANNOTATION_EVENT, type AnnotationEventDetail } from "./components/result-viewer/draw-overlay"
import { SEND_TEXT_EVENT, type SendTextEventDetail, APPEND_TO_COMPOSER_EVENT, type AppendToComposerEventDetail, SUBMIT_COMPOSER_EVENT } from "./utils/agent-events"
import { setAssessmentContext, harvestAssessmentReview, pauseAssessment, pendingAssessment } from "./utils/assessment-state"
import { processMentions } from "./utils/mention-processor"
import { composerPrimary } from "./utils/composer-submit"
import { buildRevertDraft, collectRevertedFiles, collectWriteEditFiles, recordWriteEvidence, revertSkillsFromConfig, type RevertDraft, type RevertDraftPart, type WriteEvidence } from "./utils/restore-draft"
import { autoSaveArtifact, inferArtifactFilePath, sanitizeFilename, extractFileContent } from "./utils/artifact-auto-save"
import { parseAllArtifactsFromText, dedupeArtifactCards } from "./utils/artifact-cards"
import { getFileIcon as getFileKindIcon } from "./icons/file-type-icons"
import { persistTabChanges, tabToOutputCard } from "./utils/tab-persistence"
import { saveSessionTabs, loadSessionTabs, flushPendingTabWrites } from "./utils/tab-state-store"
import { keepMountedRowIndices } from "./utils/keep-mounted-rows"
import { createExpandedTurnRows } from "./utils/expanded-turn-rows"
import { modelBlockSeconds, modelBlockTimerActive } from "./utils/model-block-timer"
import { scanDesignPlanFromMessages, isPlanConfirmed } from "./utils/design-plan-scanner"
import { scanStrategyFields, EMPTY_STRATEGY_FORM, type StrategyFormData } from "./utils/strategy-form-scanner"
import { useMakeCommands } from "./use-make-commands"
import { useDialogIframe } from '@/context/dialog-iframe'
import { getDesktopApi, type AssetsConfig } from "./lib/electron-api"
import { extractSubtypeFromFilename } from "./utils/subtype-extractor"
import { fnv1aHash, type VersionEntry } from "./utils/history-store"
import { createHistoryController, removePersistedCurrentBySession } from "./subtype-handlers/history-controller"
import branchIcon from "./icons/branch.svg"
import { getPageArtifactZip, hasPageArtifactZip, isPageArtifactZipPending, triggerPageArtifactZip } from "./subtype-handlers/page"
import {
  getSessionContextMetrics,
  isContextEstimateForMessage,
  isContextEstimateForModel,
  resolveContextEstimateModel,
  selectContextEstimateModel,
} from "@/components/session/session-context-metrics"
import { IntentConfirmCard, type IntentConfirmAnswers } from "../pattern/modules/chat/intent-confirm-card"
import { type IntentConfirmResult } from "../pattern/agents/proto-intent-confirm"
import { type BlockModuleItem, getPagePatternResource, readPagePatternMd, getBlockPatternResource, getBlockContent } from "../pattern/utils/pattern-resource"
import { scanPatternMatchFromMessages, scanModuleListFromMessages, isPatternSubConfirmed, type ModuleListResult } from "./utils/pattern-sub-scanner"
import { fastuiPreviewUrl, fastuiTargetOf, hasFastuiProject, isLocalPreviewUrl, parseFastuiPreview, absoluteLinkPath } from "./utils/fastui-export"
import {
  isVisibleUserMessage,
  isHiddenCompactionTurn,
  isHiddenTaskPromptMessage,
  isTaskChildAgent,
  logicalRootUserMessageID,
  selectLogicalUserMessages,
} from "./utils/visible-message"
import { createReportedSet } from "./utils/track-dedup"
import { uploadZipPackage, sendFastuiDeliveryNotification, codeArchiveDedupKey, pageArchiveDedupKey, startArchivePoll, pauseArchivePolls, resumeArchivePolls, enqueueArchiveTask, type AutoArchiveResult, type PendingArchivePoll } from "./utils/auto-archive"
import { assistantSend, isAssistantServiceRunning, mapCtxAgent, readAssistantPhase } from "@/utils/personal-assistant"
import { archiveCodeHtmlFile, archivableCodeWrite, archivableFolderWrite, archivePollTerminal as handleArchiveTerminal, autoArchiveReported, clearCodeArchiveDebounce, reportArchiveResult as reportAutoArchiveResult } from "./utils/archive-core"
import { assistantRootSession } from "@/utils/assistant-session"
import { INSIGHT_AGENT } from "@/constants/agent"
import { extractReplyText, isTurnAborted } from "./utils/reply-text"
import { formatQuestionRequest } from "./utils/question-bridge"
import { collectChildConclusions, type TurnMessageLike } from "./utils/turn-children"
import { rememberSessionModel } from "./utils/make-model-bridge"
import { consumePendingAddressSession, markPendingAddressSession, setMakeContentMounted } from "./utils/make-mount-bridge"
import { isAssetLibraryLoggedIn } from "./utils/asset-upload"
import { createIndexHtmlZip } from "./utils/html-assets-zip"
import { getSubtypeConfig } from "./utils/subtype-config"

// 图片走 base64 落库+每轮重发（膨胀 ~33%），且多数 provider 单图 base64 有硬上限;
// 2026-10 起图片上限统一 1MB,超过即自动压缩(见 addImageAttachment / utils/image-compression)
const MAKE_IMAGE_MAX = 1024 * 1024

// 本地文件读入 tab content 的字节上限(与 result-viewer/text-renderer.tsx 的 MAX_PREVIEW_BYTES 同值):
// 超过此规模的文本不做 decode/渲染,防止巨型文件撑爆 store 与渲染器
const MAX_LOCAL_PREVIEW_BYTES = 1024 * 1024

/** 真分页:切换 session 的初始消息页大小(此前一次性拉 800 = 全量)。更早的历史由
 *  maybeLoadHistory 在滚动接近顶部时经 history.loadMore 增量拉取;SSE 重连的 force
 *  重取沿用 meta.initial 记录的本值,不会把分页会话扩回全量。 */
const MAKE_INITIAL_MESSAGE_PAGE = 20

// 跟踪已上报的设计方案打点（localStorage 持久化去重，跨重启不重报）
const planTrackReported = createReportedSet("octo:make:design-plan-reported")

// 自动归档：已上传产物去重（key = card.id / code 路径键 / page 键，localStorage 持久化——
// InsightTurn 重挂载/刷新/切 session 后 auto-save effect 会重跑，防止同一产物重复上传）。
// 集合本体在 archive-core（B/C 管线与 Runner 跨页链共用同一实例），此处经 import 引入。
const fastuiNotificationReported = createReportedSet("octo:make:fastui-notification-reported")
const fastuiNotificationsInFlight = new Set<string>()

export default function MakePage() {
  const layout = useLayout()
  const projectDir = useProjectDir({ mode: "project" })
  const params = useParams<{ id?: string }>()
  const navigate = useNavigate()
  
  let lastProjectDir: string | undefined
  
  createEffect(() => {
    const dir = projectDir()
    if (lastProjectDir && dir && lastProjectDir !== dir && params.id && layout.lastSessionPerTab.make(dir) !== params.id) {
      navigate("/make", { replace: true })
    }
    lastProjectDir = dir
  })

  return (
    <Show when={projectDir()} keyed>
      {(dir) => (
        <SDKProvider directory={() => dir}>
          <TerminalProvider>
          <SyncProvider>
            <LocalProvider>
              <Suspense fallback={<div class="size-full bg-background-base" />}>
                <MakeContent />
              </Suspense>
            </LocalProvider>
          </SyncProvider>
          </TerminalProvider>
        </SDKProvider>
      )}
    </Show>
  )
}

let lastMakeDir: string | undefined

function MakeContent() {
  useTerminalCommands()
  const [lastOpenedPopover, setLastOpenedPopover] = createSignal<"addon" | "model">()
  useSharedSessionImportContext("design")
  const params = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const command = useCommand()
  const sync = useSync()
  const nativeEngine = useSessionEngine(() => params.id ?? "")
  const hasWorkflowToolCall = createMemo(() => {
    const sid = params.id
    if (!sid) return false
    const messages = (sync.data.message?.[sid] ?? []) as Message[]
    return messages.some((message) => {
      const parts = (sync.data.part?.[message.id] ?? []) as Array<{ type?: string; tool?: string }>
      return parts.some((part) => part.type === "tool" && part.tool === "workflow")
    })
  })
  const layout = useLayout()
  const ml = useMakeLayout()
  const language = useLanguage()
  const settings = useSettings()
  onMount(() => octoInfo("[Design 交付通知] 00 Design 已加载 Semi 分步日志"))
  const baselines = new Map<string, SourceBaseline>()
  async function prepareDelivery(sessionId: string, workspaceDir?: string) {
    const snapshot = getDesktopApi()?.fastuiSourceSnapshot
    if (!workspaceDir || !snapshot || !settings.general.cloudSyncPush()) return
    const started = Date.now()
    const projects = await captureSourceSnapshot(() => snapshot({ workspaceDir, sessionId }))
    if (!projects) {
      octoWarn("[Design 交付通知] 00 读取源码基线失败或超时，跳过本轮磁盘比对")
      return
    }
    const messageID = Identifier.ascending("message")
    if (baselines.size >= 32) baselines.delete(baselines.keys().next().value!)
    baselines.set(messageID, { started, projects })
    octoInfo("[Design 交付通知]", sessionId + ":" + messageID, "00 源码基线工程数=" + projects.length)
    return messageID
  }
  const fastuiNotification = {
    baseline: (id: string) => baselines.get(id),
    messages: async (sessionID: string) => {
      const result = await sdk.client.session.messages({ sessionID })
      if (!result.data) throw new Error("子任务消息不可用")
      return result.data
    },
    // 只处理打开 Design 后完成的轮次，避免浏览历史对话时补发。
    since: Date.now(),
    enabled: () => settings.general.cloudSyncPush(),
    reported: (key: string) => fastuiNotificationReported.has(key),
    // 管道终态标记: 跑过一次(无论是否有工程变更)即写入,重挂不再重跑。catch 不标记(允许重试)
    mark: (key: string) => fastuiNotificationReported.add(key),
    send: handleFastuiNotification,
  }
  const dialog = useDialog()
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const server = useServer()
  const sdk = useSDK()
  const providers = useProviders()
  const permission = usePermission()
  const composition = useRuntimeComposition(sdk)
  const approvalDraft = createPermissionApprovalDraft()
  const removeSession = useSessionDelete()

  // Register Make slash commands
  useMakeCommands()

  // 消息时间追踪：sessionId → { startTime, inputText, firstTokenTime }
  const messageTimingMap = new Map<string, { startTime: number; inputText: string; firstTokenTime?: number }>()

  // 切换项目目录只触发 keyed 重挂，不会自动改路由——url 仍停在旧目录的
  // /make:oldId。这里用模块级变量检测"重挂 + 目录确实变了"，不依赖 store 水合时序。
  const prevMakeDir = lastMakeDir
  lastMakeDir = sdk.directory
  onMount(() => {
    if (prevMakeDir === undefined || prevMakeDir === sdk.directory || !params.id || layout.lastSessionPerTab.make(sdk.directory) === params.id) return
    navigate("/make", { replace: true })
  })

  onMount(() => { tracker.page({ module: "design", name: "design-page" }) })

  onMount(() => {
    // Guard against the async restore navigating after the user has left /make.
    let disposed = false
    onCleanup(() => { disposed = true })
    if (params.id) return
    if (layout.lastSessionPerTab.newConversation("make")) return
    const savedId = layout.lastSessionPerTab.make(sdk.directory)
    if (!savedId) return
    // Fast path: session already present in the sync store.
    if (sync.data.session.some((s) => s.id === savedId && s.agent === "octo_make")) {
      navigate(`/make/${savedId}`, { replace: true })
      return
    }
    // Otherwise confirm it still exists before restoring, so a stale id
    // (e.g. deleted elsewhere) doesn't navigate to a missing session.
    void sync.session.ensure(savedId)
      .then((info) => {
        if (disposed || params.id) return
        if (info?.id === savedId && info.agent === "octo_make") navigate(`/make/${savedId}`, { replace: true })
        else layout.lastSessionPerTab.setMake(sdk.directory, "")
      })
      .catch(() => layout.lastSessionPerTab.setMake(sdk.directory, ""))
  })

  const projectDir = useProjectDir()
  const workspaceKind = useWorkspaceKind()
  const projectSelection = useProjectSelection()
  // 代码类型工作区:session 只隔离对话不隔离产物 (统一文件树:产物/上传落项目根,标注走 .octo/comments)
  const isProjectScope = () => workspaceKind() === "code"

  // 评估状态上下文:assessment-state 按此推导评审文件路径与状态文件路径。
  
  createEffect(() => {
    const dir = projectDir()
    if (!dir) return
    const kind = workspaceKind()
    const sid = params.id ?? ""
    if (kind !== "code" && !sid) return
    setAssessmentContext({
      projectDir: dir,
      sessionId: sid,
      workspaceKind: kind,
      checkTurnEnded: (sessionID, sentAt) => {
        if (sync.data.session_status[sessionID]?.type !== "idle") return false
        const msgs = (sync.data.message?.[sessionID] ?? []) as Message[]
        return msgs.some((m) => m.role === "assistant" && typeof m.time.completed === "number" && m.time.created >= sentAt - 1000)
      },
    })
  })
  // 切换 session:暂停待修改评估(磁盘数据保留,重新激活时可恢复)
  createEffect(on(() => params.id, (id, prev) => {
    if (prev && id !== prev) pauseAssessment()
  }, { defer: true }))
  // 切到其它页面(路由卸载 Make 页):暂停待修改评估
  onCleanup(() => pauseAssessment())

  const local = useLocal()
  useTabModel("make")
  const currentModel = () => local.model.current()
  const [compactedContextEstimate, setCompactedContextEstimate] = createSignal<{
    sessionID: string
    messageID: string
    tokens: number
    limit: number
    providerID: string
    modelID: string
  }>()

  function findMultimodalModel() {
    const recent = local.model.recent().filter(m => m && local.model.visible({ providerID: m.provider.id, modelID: m.id }))
    for (const m of recent) {
      if (m?.capabilities?.input?.image === true) return m
    }
    return local.model.list()
      .filter(m => m.capabilities?.input?.image === true)
      .filter(m => local.model.visible({ providerID: m.provider.id, modelID: m.id }))[0]
  }

  function hasImageAttachments() {
    return attachments().some(a => a.mime?.startsWith('image/'))
  }

  function supportsImageInput() {
    return currentModel()?.capabilities?.input?.image === true
  }

  function ensureMultimodalModel(): boolean {
    if (supportsImageInput()) return true
    const multimodalModel = findMultimodalModel()
    if (multimodalModel) {
      local.model.set(
        { providerID: multimodalModel.provider.id, modelID: multimodalModel.id },
        { recent: true }
      )
      return true
    }
    return false
  }

  const dialogPop = useDialogIframe()
  const SPEC_SELECTOR_VISIBLE = false
  const [selectedSpecDisplay, setSelectedSpecDisplay] = createSignal<string | null>(null)
  const [selectedSpecName, setSelectedSpecName] = createSignal<string | null>(null)

  let configFetched = false

  // 获取存量配置并设置状态
  function fetchAndSetConfig() {
    if (!SPEC_SELECTOR_VISIBLE) return
    const api = getDesktopApi()
    if (!api?.getAssetsConfig) return
    api.getAssetsConfig()
      .then((data) => {
        const config = data as AssetsConfig
        if (config?.user) {
          const designSpec = config.user.designSpec
          const placeholder = config.user.placeholder
          if (designSpec && typeof designSpec === 'string') {
            setSelectedSpecName(designSpec)
          }
          if (placeholder && typeof placeholder === 'string') {
            setSelectedSpecDisplay(placeholder)
          }
          // 写入临时文件
          const projectDirValue = projectDir()
          if (projectDirValue && api?.writeFileBuffer) {
            const sep = projectDirValue.includes("\\") ? "\\" : "/"
            const configPath = [projectDirValue, ".octo", "tmps", "make", "resource", "assets_config.json"].join(sep)
            const encoder = new TextEncoder()
            const str = JSON.stringify(data)
            const buffer = encoder.encode(str).buffer as ArrayBuffer
            api.writeFileBuffer(configPath, buffer).catch(err => {
              console.error("[MakePage] Failed to save assets_config.json:", err)
            })
          }
        }
      })
      .catch((err) => {
        console.error("[MakePage] Failed to get assets config:", err)
      })
  }

  // 1. 挂载时获取（只在空态且未获取过时）
  onMount(() => {
    if (!params.id && !configFetched) {
      configFetched = true
      fetchAndSetConfig()
    }
  })

  // 2. 参数变化时获取（变为空态且未获取过时）
  createEffect(on(
    () => params.id,
    (id) => {
      // 离开空态时重置标志
      if (id) {
        configFetched = false
        return
      }
      // 变为空态时，如果未获取过，则获取
      if (!id && !configFetched) {
        configFetched = true
        fetchAndSetConfig()
      }
    }
  ))

  createEffect(
    on(
      () => globalSync.data.config.model,
      (modelStr) => {
        if (!modelStr) return
        const [providerID, modelID] = modelStr.split("/")
        if (!providerID || !modelID) return
        const cur = currentModel()
        if (cur && cur.provider.id === providerID && cur.id === modelID) return
        local.model.set({ providerID, modelID })
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => {
        const connectedStr = providers.connected().map((p) => p.id).sort().join(",")
        const model = currentModel()
        return {
          connected: connectedStr,
          key: model ? `${model.provider.id}/${model.id}` : null,
        }
      },
      (next, prev) => {
        if (next.key == null || prev === undefined) return
        if (next.key === prev.key) return
        const [providerID, modelID] = next.key.split("/")
        local.model.set({ providerID, modelID })
      },
      { defer: true },
    ),
  )

  // 追踪会话页面上的最新模型选择，在切换到空态（新建对话）时回填
  let lastSessionModel: { providerID: string; modelID: string } | null = null
  createEffect(() => {
    if (!params.id) return
    const m = currentModel()
    if (m) lastSessionModel = { providerID: m.provider.id, modelID: m.id }
  })
  createEffect(
    on(
      () => params.id,
      (id, prevId) => {
        // 只在真正切换 session 时重置（两个都不为 null）
        if (id !== prevId && prevId !== null) {
          setSelectedSpecDisplay(null)
          setSelectedSpecName(null)
        }
        
        // 回填模型选择
        if (!id && prevId && lastSessionModel) {
          local.model.set(lastSessionModel)
        }
      },
    ),
  )

  const activeModelKey = createMemo(() => {
    const m = currentModel()
    if (!m) return null
    return {
      providerID: m.provider.id,
      modelID: m.id,
      variant: local.model.variant.current(),
      ...("candidates" in m ? { candidates: m.candidates } : {}),
      autoCandidates: local.model.autoCandidates(),
    }
  })

  // ── 模型桥:Make 页选择器 → Runner 下行分发的内存桥 ──
  // Runner(消息帧分发)入站 prompt 使用选择器当前模型而非服务端默认:
  //  1) 重启水合——会话列表就绪时把各会话已持久化且有效的选择写入(forSession 内做
  //     validModel 校验,provider 掉线的陈旧选择跳过);
  //  2) 响应式——当前查看会话(或无会话时的草稿态)的选择器实时解析写入,切换模型即时生效。
  createEffect(() => {
    const autoCandidates = local.model.autoCandidates()
    for (const s of sync.data.session) {
      const model = local.model.forSession(s.id)
      rememberSessionModel(s.id, model ? { ...model, autoCandidates } : undefined)
    }
  })
  createEffect(() => {
    const sid = params.id ?? ""
    const key = activeModelKey()
    if (!key) return
    rememberSessionModel(sid, key)
  })

  // 当前 session 元数据（标题等）。统一走 Sync 层：缓存命中不发请求，
  // 未命中与 sync.session.sync 共用同一 in-flight 并写回同一 Store。
  const [sessionInfo, { refetch: refetchSession }] = createResource(
    () => params.id ?? "",
    async (id) => {
      if (!id) return null as Session | null
      try {
        return (await sync.session.ensure(id)) ?? null
      } catch {
        return null as Session | null
      }
    },
  )

  const [sessionInfoMirror, setSessionInfoMirror] = createSignal<Session | null>(null)
  createEffect(on(sessionInfo, (v) => setSessionInfoMirror(v ?? null), { defer: true }))

  const [overrideTitle, setOverrideTitle] = createSignal<string | null>(null)
  createEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { sessionID: string; title: string } | undefined
      if (detail && detail.sessionID === params.id) {
        setOverrideTitle(detail.title)
      }
      const id = params.id
      void (id ? sync.session.ensure(id, { force: true }) : Promise.resolve())
        .then(() => refetchSession())
        .then(() => setOverrideTitle(null))
        .catch(() => setOverrideTitle(null))
    }
    window.addEventListener("octo:make:session-renamed", handler)
    onCleanup(() => window.removeEventListener("octo:make:session-renamed", handler))
  })

  // 标题编辑状态
  const [titleState, setTitleState] = createStore({
    editing: false,
    draft: "",
    menuOpen: false,
  })
  let titleRef: HTMLInputElement | undefined

  /** 打开标题编辑模式 */
  function openTitleEditor() {
    const sInfo = sessionInfoMirror()
    setTitleState({ editing: true, draft: sessionTitle(overrideTitle() ?? info()?.title ?? sInfo?.title) ?? "" })
    requestAnimationFrame(() => {
      titleRef?.focus()
      titleRef?.select()
    })
  }

  /** 保存标题编辑 */
  async function saveTitleEditor() {
    const id = params.id
    if (!id) return
    const draft = titleState.draft.trim()
    if (!draft) { setTitleState("editing", false); return }
    try {
      await sdk.client.session.update({ sessionID: id, title: draft })
      tracker.interaction({ module: "design", name: "rename-session" })
      void sync.session.ensure(id, { force: true }).then(() => refetchSession()).catch(() => {})
    } catch (err) {
      showOctoToast({ title: "重命名失败", description: err instanceof Error ? err.message : String(err) })
    }
    setTitleState("editing", false)
  }

  // 删除对话
  /** 删除会话 */
  async function deleteSession(sessionID: string) {
    const listResult = await sdk.client.session.list({ directory: sdk.directory })
    const nextSession = pickNextSession(sortedActiveSessions((listResult.data ?? []) as Session[], "octo_make"), sessionID)

    const ok = await removeSession(sdk.client, sessionID)
    if (!ok) return
    sync.set("deleted", sessionID, true)

    if (projectDir()) removePersistedCurrentBySession(projectDir()!, sessionID)

    tracker.interaction({ module: "design", name: "delete-session" })
    sync.set(
      produce((draft) => {
        const i = draft.session.findIndex((s) => s.id === sessionID)
        if (i !== -1) draft.session.splice(i, 1)
      }),
    )
    if (layout.lastSessionPerTab.make(sdk.directory) === sessionID) layout.lastSessionPerTab.setMake(sdk.directory, "")
    navigate(nextSession ? `/make/${nextSession.id}` : "/make")
  }

  /** 弹出删除确认弹框 */
  function handleDeleteSession() {
    const id = params.id
    if (!id) return
    dialog.show(() => <DialogDeleteSession name={sessionTitle(sessionInfoMirror()?.title) ?? language.t("command.session.new")} onDelete={() => deleteSession(id)} />)
  }

  // ── 会话区三点菜单（与左侧栏 session 右键菜单一致）──
  const groupsCtx = useMakeGroupsContext()
  const [menuPos, setMenuPos] = createSignal({ x: 0, y: 0 })
  const [menuTriggerEl, setMenuTriggerEl] = createSignal<HTMLElement | undefined>(undefined)

  // The first reply can update the generated title after sessionInfo's one-time
  // request has completed. Use the live sync record so sharing immediately after
  // the reply sees the same title as the page header; keep the request as fallback.
  const menuSession = () => info() ?? sessionInfoMirror()
  const menuHasMessages = () => {
    const s = menuSession()
    return !!s && s.time.updated > s.time.created
  }

  function closeMenu() {
    setTitleState("menuOpen", false)
  }

  const { togglePin: togglePinSession } = useSessionPin()

  /** 置顶/取消置顶当前会话，逻辑与左侧栏 togglePin 一致（update + reorder） */
  async function togglePinCurrent(session: Session) {
    const newPinned = !session.pinned
    const isGrouped = (id: string) => !!groupsCtx?.mapping[id]
    const recentIds = () => orderRecentIds(sync.data.session.filter((s) => s.agent === "octo_make"), isGrouped)
    // Remember where it sits in "最近" so unpin can drop it back: sort_order
    // alone can't pin the slot because sessions sharing sort_order 0 are then
    // ordered by the activity time that pin/unpin itself bumps.
    const anchor = recentAnchor(recentIds(), session.id)
    const remembered = peekRecentPositionBeforePin(session.id)
    const restore = remembered?.order ?? 0
    setSessionInfoMirror((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        pinned: newPinned,
        sort_order: newPinned ? -1 : restore,
      }
    })
    try {
      await togglePinSession(
        session.id,
        newPinned,
        sdk.directory,
        newPinned
          ? { rememberRecentOrder: Number(session.sort_order), rememberNextId: anchor.nextId, rememberAtEnd: anchor.atEnd }
          : { restoreRecentOrder: restore },
      )
    } catch (err) {
      setSessionInfoMirror((prev) => {
        if (!prev) return prev
        return { ...prev, pinned: session.pinned, sort_order: session.sort_order }
      })
      throw err
    }
    // Cosmetic follow-up: a failure here must not revert an unpin that already
    // succeeded server-side.
    if (!newPinned) {
      try {
        const ids = reinsertRecent(recentIds(), session.id, remembered ?? { atEnd: false })
        if (ids) await sdk.client.session.reorder({ ids, directory: sdk.directory })
      } catch (err) {
        console.error("[make] restore unpinned session position failed", { id: session.id, error: String(err) })
      }
    }
    void refetchSession()
  }

  function handleMenuRename() {
    closeMenu()
    openTitleEditor()
  }

  function handleMenuTogglePin(session: Session) {
    closeMenu()
    tracker.interaction({ module: "design", name: session.pinned ? "unpin-session" : "pin-session" })
    void togglePinCurrent(session)
  }

  function handleMenuDelete() {
    closeMenu()
    handleDeleteSession()
  }

  function handleMenuMoveToGroup(session: Session, groupId: string) {
    closeMenu()
    tracker.interaction({ module: "design", name: "move-session-to-group" })
    if (session.pinned) void togglePinCurrent(session)
    void groupsCtx?.moveSessionToGroup(session.id, groupId)
    groupsCtx?.expandGroup(groupId)
  }

  function handleMenuRemoveFromGroup(session: Session) {
    closeMenu()
    tracker.interaction({ module: "design", name: "remove-session-from-group" })
    void groupsCtx?.removeSessionFromGroup(session.id)
  }

  function handleMenuCreateGroupForSession(session: Session) {
    closeMenu()
    if (session.pinned) void togglePinCurrent(session)
    dialog.show(() => (
      <DialogCreateGroup
        existingNames={groupsCtx?.groups.map(g => g.name) ?? []}
      onCreate={async (name) => {
        tracker.interaction({ module: "design", name: "create-group-for-session" })
        const id = await groupsCtx?.addGroup(name)
        if (id) {
          await groupsCtx?.moveSessionToGroup(session.id, id)
          groupsCtx?.expandGroup(id)
        }
      }}
      />
    ))
  }

// 监听项目切换，清理不属于新项目的 session
  createEffect(
    on(
      projectDir,
      (newDir, oldDir) => {
        if (!newDir || newDir === oldDir) return
        
        const currentId = params.id
        if (!currentId) return

        // 检查当前 session 是否属于新项目
        const client = globalSDK.createClient({ directory: newDir })
        void client.session.list().then((result) => {
          const sessions = (result.data ?? []) as Session[]
          const belongsToNewProject = sessions.some(s => s.id === currentId && s.agent === "octo_make")
          
          if (!belongsToNewProject) {
            // 清理旧 session 数据
            const [store, setStore] = globalSync.child(sdk.directory)
            dropSessionCaches(store, [currentId])
            setStore(
              produce((draft) => {
                delete draft.message[currentId]
                delete draft.session_status[currentId]
              }),
            )
            
            // 清理子 session 追踪状态
            loadedChildSessions.clear()
            setChildSessionIDs(new Set<string>())
            
            // 清除 lastSessionPerTab 记录，防止切换回来时恢复
            layout.lastSessionPerTab.setMake(sdk.directory, "")
            
            // 导航到空态
            navigate("/make")
          }
        })
      },
    ),
  )

const sessionMessagesLoaded = createMemo(() => {
    const id = params.id
    return !id || sync.data.message?.[id] !== undefined
  })

  createEffect(
    on(
      () => [params.id, !sync.session.synced(params.id ?? "")] as const,
      ([id, missing], prev) => {
        if (id) {
          layout.lastSessionPerTab.setMake(sdk.directory, id)
          layout.lastSessionPerTab.setNewConversation("make", false)
          // 之前用 `id !== prev?.[0]` 限制只在 session 切换时 sync,但 app 长时间放置后
          // 重新激活时,store 可能被 evict 导致 sync.data.message[id] 变 undefined,
          // 此时 session ID 没变但 missing=true,旧条件不会重新 sync → 永远卡在 spinner。
          // sync.session.sync 内部已有 cached 去重 + loading 防并发,重复调用安全。
          // 真分页:初始页 20 条,更早的历史滚到顶部时 loadMore 增量拉取(见 maybeLoadHistory)。
          if (missing) void sync.session.sync(id, { limit: MAKE_INITIAL_MESSAGE_PAGE }).catch(() => {})
        } else {
          layout.lastSessionPerTab.setMake(sdk.directory, "")
        }

        setSending(false)
        setComposing(false)

        // Fix 6: setDeltaLog([]) 已移至下方 params.id 切换 effect。
        // 此 effect 的依赖 () => [params.id, sync.data.message?.[...] === undefined]
        // 每次 Sync store 更新（如模型回复追加 message）都会触发,原逻辑会误清
        // streaming 期间累积的 deltaLog,导致 WaitingPill 预览闪烁。

        // 附件清空不在此处理：同上,Sync store 任何更新都会触发本 effect。


      },
    ),
  )

  // Fix 9: 切换 session 完整性校验。message[id] 已加载但无可见 user 消息时,可能是:
  // ① 修复前残留的污染状态(空数组/仅 assistant);② SSE gap 丢掉 message.part.updated
  // 而 message.updated 存活(parts 缺失被 visible 过滤)。两者都不会触发 missing 重取,
  // 切换后对话区永久空白。此处 view-time 强制重拉一次兜底(force sync 会重写消息+parts);
  // Set 防重复,失败时回退以便下次切换重试。
  const integrityForced = new Set<string>()
  createEffect(
    on(
      () => [params.id, sessionMessagesLoaded()] as const,
      ([id, loaded]) => {
        if (!id || !loaded || integrityForced.has(id)) return
        const messages = (sync.data.message?.[id] ?? []) as Message[]
        if (messages.some((m) => isVisibleUserMessage(m, sync.data.part[m.id]))) return
        integrityForced.add(id)
        sync.session.sync(id, { force: true, limit: MAKE_INITIAL_MESSAGE_PAGE }).catch(() => integrityForced.delete(id))
      },
    ),
  )

  // session 切换时清空附件（发送消息清空由 sendMessage 自身负责,见 2223 行）
  // 同时关闭 prototype 局部编辑浮层（mask/属性编辑器/右键菜单）：它们是挂在
  // ResultViewer 层级的单例,不随 tab 卸载而消失,需显式关闭。
  // Fix 6: setDeltaLog([]) 也在 session 切换时清空,而非每次 store 更新时。
  createEffect(on(() => params.id, () => {
    setAttachments([])
    setDeltaLog([])
    closePrototypePanels()
  }, { defer: true }))

  // 「添加至新会话区」:文件管理(仅会话视图可见)把文件带去新建对话界面挂附件。
  // 时序关键:上面 effect 在 params.id 变化时清空 attachments,所以必须先导航后添加——
  // 暂存文件,导航落地后由本 effect 补挂。本 effect 声明在清空 effect 之后,
  // Solid 按创建顺序执行,同一批次内先清空、再补上,不会被清掉。
  let pendingNewSessionFile: ArtifactFile | undefined
  createEffect(on(() => params.id, (id) => {
    const file = pendingNewSessionFile
    if (!id && file) {
      pendingNewSessionFile = undefined
      void addArtifactToSession(file)
    }
  }, { defer: true }))

  createEffect(on(() => params.id, (id) => {
    if (id) clearPendingGroup(groupsCtx?.namespace ?? "make")
  }, { defer: true }))

  // app 长时间放置后重新激活时,SSE 可能已断开 + 鉴权过期 + DNS 不可达(ERR_NAME_NOT_RESOLVED),
  // 此时 sync.session.sync 的请求可能失败被 .catch 吞掉,sync.data.message[id] 仍是 undefined,
  // 但 missing 状态没变化(从 true 到 true),上面的 createEffect 不会重新触发 → 卡在 spinner。
  // 监听 visibilitychange(切回前台)+ online(网络恢复):任一事件触发时,
  // 如果当前 session 仍 missing,主动重试 sync。
  // sync.session.sync 内部有 cached 去重 + loading 防并发,网络未恢复时请求会失败但不影响后续重试。
  onMount(() => {
    const retrySyncIfMissing = () => {
      const id = params.id
      if (!id) return
      if (sync.data.message?.[id] === undefined) {
        void sync.session.sync(id, { limit: MAKE_INITIAL_MESSAGE_PAGE }).catch(() => {})
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return
      retrySyncIfMissing()
    }
    document.addEventListener("visibilitychange", handleVisibility)
    window.addEventListener("online", retrySyncIfMissing)
    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibility)
      window.removeEventListener("online", retrySyncIfMissing)
    })
  })

  // ── Annotation event listener (from DrawOverlay) ────────────────────────────────
  createEffect(() => {
    const handleAnnotation = async (e: Event) => {
      const detail = (e as CustomEvent<AnnotationEventDetail>).detail
      
      let contextMessage = ""
      if (detail.tabContext?.title) {
        contextMessage = `[当前页面: ${detail.tabContext.title}]`
        if (detail.tabContext.filePath) {
          contextMessage += `\n[文件路径: ${detail.tabContext.filePath}]`
        }
        contextMessage += "\n\n"
      }
      const messageText = contextMessage + (detail.note || "")
      
      if (detail.action === 'send' && !sending()) {
        if (!ensureMultimodalModel()) {
          showOctoToast({ title: "当前模型不支持图像输入", description: "请手动切换到支持多模态的模型", variant: "error" })
          return
        }

        const sessionId = params.id
        const modelKey = activeModelKey()
        if (sessionId && modelKey) {
          if (detail.file) {
            const file = detail.file
            const id = crypto.randomUUID()
            const previewUrl = URL.createObjectURL(file)
            filesById.set(id, file)

            setAttachments(prev => [...prev, {
              id,
              filename: file.name,
              mime: 'image/png',
              size: file.size,
              status: 'uploading',
              source: 'pending',
              previewUrl
            }])

            const ok = await doImageImport(id, file, file.name)
            if (!ok) {
              setPrompt(messageText)
              return
            }
            await sendMessage(sessionId, messageText, modelKey)
            setAttachments([])
            setPrompt("")
          } else {
            await new Promise(resolve => setTimeout(resolve, 100))
            const att = attachments().find(a => a.id === filesById.keys().next().value)
            if (att?.status === 'done' || attachments().length === 0) {
              await sendMessage(sessionId, messageText, modelKey)
              setAttachments([])
              setPrompt("")
            }
          }
        }
      } else if (detail.action === 'queue') {
        if (detail.file) {
          const file = detail.file
          const id = crypto.randomUUID()
          const previewUrl = URL.createObjectURL(file)
          filesById.set(id, file)

          setAttachments(prev => [...prev, {
            id,
            filename: file.name,
            mime: 'image/png',
            size: file.size,
            status: 'uploading',
            source: 'pending',
            previewUrl
          }])

          void doImageImport(id, file, file.name)
        }
        
        if (messageText) {
          setPrompt(prev => prev ? prev + "\n" + messageText : messageText)
        }
      }
      
      if (detail.ack) {
        detail.ack({ ok: true })
      }
    }
    
    window.addEventListener(ANNOTATION_EVENT, handleAnnotation)
    onCleanup(() => window.removeEventListener(ANNOTATION_EVENT, handleAnnotation))
  })

  // ── Send-text event listener (direct text → agent) ────────────────────────────
  // 用户操作（资产库/图标/模型编辑保存）从 sendTextToAgent 开始到 model-edit:reply-done
  // 结束是一个完整单元。期间 history-controller 的 'turn' 模式只 coalesce 不记录，
  // 避免模型轮内多次写文件产生多条中间态版本；操作结束时 forceSettle 记一条最终态
  let userActionPending = false
  createEffect(() => {
    const handleSendText = async (e: Event) => {
      const detail = (e as CustomEvent<SendTextEventDetail>).detail

      if (sending()) {
        detail.ack?.({ ok: false, message: '正在发送中' })
        return
      }

      const sessionId = params.id
      const modelKey = activeModelKey()
      if (!sessionId || !modelKey) {
        detail.ack?.({ ok: false, message: '会话未就绪' })
        return
      }

      // 资产库/图标/模型编辑保存：标记用户操作进行中，等 reply-done/idle 时 forceSettle
      const isModelEditSource = detail.source === 'asset-confirm' || detail.source === 'icon-confirm' || detail.source === 'model-edit'
      if (isModelEditSource) userActionPending = true

      const ok = await sendMessage(sessionId, detail.text, modelKey, detail.mentions)
      if (!ok) {
        detail.ack?.({ ok: false, message: '发送失败' })
        if (isModelEditSource) userActionPending = false
        return
      }
      tracker.interaction({
        module: 'design',
        name: 'send-text-event',
        extend: JSON.stringify({
          textLength: detail.text.length,
          source: detail.source ?? 'unknown',
        }),
      })
      detail.ack?.({ ok: true })
    }

    window.addEventListener(SEND_TEXT_EVENT, handleSendText)
    onCleanup(() => window.removeEventListener(SEND_TEXT_EVENT, handleSendText))
  })

  // ── Append-to-composer event listener (from model-edit-area-dialog "下一项" / "确认") ──
  createEffect(() => {
    const handleAppend = (e: Event) => {
      const detail = (e as CustomEvent<AppendToComposerEventDetail>).detail
      const ref = hasSessionView() ? proseMirrorRef2 : proseMirrorRef1
      ref?.appendDoc?.(detail.docJSON, detail.prefix)
    }
    window.addEventListener(APPEND_TO_COMPOSER_EVENT, handleAppend)
    onCleanup(() => window.removeEventListener(APPEND_TO_COMPOSER_EVENT, handleAppend))
  })

  // ── Submit-composer event listener (from model-edit-area-dialog "确认") ──
  createEffect(() => {
    const handleSubmitEvent = () => {
      void handleSubmit()
    }
    window.addEventListener(SUBMIT_COMPOSER_EVENT, handleSubmitEvent)
    onCleanup(() => window.removeEventListener(SUBMIT_COMPOSER_EVENT, handleSubmitEvent))
  })


  // 调试日志：打印当前 session 相关的 SSE 事件
  createEffect(() => {
    const sid = params.id
    if (!sid) return
    const unsub = sdk.event.listen((evt) => {
      const e = evt.details
      const props = e.properties as Record<string, unknown> | undefined
      const eventSessionID = props?.sessionID as string | undefined

      const activePlanID = activePlanSessionId()
      const activePatternID = activePatternSessionId()
      const isCurrentPlanChild = !!activePlanID && planParentSessionId() === sid && eventSessionID === activePlanID
      const isCurrentPatternChild = !!activePatternID && patternSubParentSessionId() === sid && eventSessionID === activePatternID
      if (eventSessionID && eventSessionID !== sid && !isCurrentPlanChild && !isCurrentPatternChild) return
      
      if (e.type === "message.part.delta") {
        setLastDeltaTime(Date.now())
        setBlockTime(0)
        
        // 记录首次回复时间（只记录第一次）
        // fallback 到 sid (params.id)：plan 子 session 的事件 eventSessionID=planSid，
        // 但 timing 存在 params.id 下，需要 fallback 才能命中
        const targetSessionID = eventSessionID ?? sid
        const timing = messageTimingMap.get(targetSessionID) ?? messageTimingMap.get(sid)
        if (timing && !timing.firstTokenTime) {
          timing.firstTokenTime = Date.now()
        }
        
        setDeltaLog(prev => [
          ...prev.slice(-19),
          {
            timestamp: Date.now(),
            eventType: e.type,
            sessionID: eventSessionID ?? sid,
            messageID: props?.messageID as string,
            partID: props?.partID as string,
            field: (props as Record<string, unknown>)?.field as string,
            delta: (props as Record<string, unknown>)?.delta as string,
          }
        ])
      } else if (e.type === "session.next.reasoning.delta") {
        setLastDeltaTime(Date.now())
        setBlockTime(0)
        setDeltaLog(prev => [
          ...prev.slice(-19),
          {
            timestamp: Date.now(),
            eventType: e.type,
            sessionID: eventSessionID ?? sid,
            messageID: "",
            partID: props?.reasoningID as string,
            field: "reasoning",
            delta: (props as Record<string, unknown>)?.delta as string,
          }
        ])
      } else if (e.type === "message.part.updated") {
        const part = props?.part as Record<string, unknown> | undefined
        const partType = part?.type as string | undefined
        const partText = part?.text as string | undefined
        if (partType === "text" && partText && eventSessionID && eventSessionID !== sid) {
          setLastDeltaTime(Date.now())
          setBlockTime(0)
          setDeltaLog(prev => [
            ...prev.slice(-19),
            {
              timestamp: Date.now(),
              eventType: e.type,
              sessionID: eventSessionID,
              messageID: part?.messageID as string,
              partID: part?.id as string,
              field: "text",
              delta: partText,
            }
          ])
        } else if (partType === "reasoning" && partText && eventSessionID && eventSessionID !== sid) {
          setLastDeltaTime(Date.now())
          setBlockTime(0)
          setDeltaLog(prev => [
            ...prev.slice(-19),
            {
              timestamp: Date.now(),
              eventType: e.type,
              sessionID: eventSessionID,
              messageID: part?.messageID as string,
              partID: part?.id as string,
              field: "reasoning",
              delta: partText,
            }
          ])
        } else if (partType === "tool") {
          lastToolActivityAt = Date.now()
          setLastDeltaTime(Date.now())
          setBlockTime(0)
        }
      } else if (e.type === "session.next.tool.called") {
        const callID = props?.callID as string | undefined
        const rawToolName = props?.tool as string | undefined
        const rawInput = (props?.input ?? {}) as Record<string, unknown>
        // execute_tool(渐进式披露)按内层工具名/入参解包
        const unwrapped = rawToolName ? unwrapMetaTool(rawToolName, rawInput) : undefined
        const toolName = unwrapped?.tool ?? rawToolName
        const input = (unwrapped?.input ?? rawInput) as Record<string, unknown>
        const toolPath = ((input.path ?? input.filepath ?? input.filePath ?? "") as string) || undefined
        if (callID && toolName) {
          toolCallMap.set(callID, { tool: toolName, path: toolPath })
        }
      } else if (e.type === "session.next.tool.success") {
        const callID = props?.callID as string | undefined
        if (callID) {
          const entry = toolCallMap.get(callID)
          if (entry) {
            setFilesRefreshKey(k => k + 1)
            void historyController.onFileRefresh(tabStore.tabs())
            toolCallMap.delete(callID)
          }
        }
      } else if (e.type === "session.next.step.ended") {
        setFilesRefreshKey(k => k + 1)
        void historyController.onFileRefresh(tabStore.tabs(), { turnEnd: true })
      } else if (e.type === "session.idle") {
        // session.idle：用户操作的 fallback 结束信号（reply-done 没到达时兜底）。
        // forceSettle 把 'turn' 模式 pending 的 settle 强制结算，记一条最终态；
        // 不再额外调 onFileRefresh（forceSettle 已包含完整结算，重复调会产生重复记录）
        userActionPending = false
        historyController.forceSettle(tabStore.tabs())
        setFilesRefreshKey(k => k + 1)
      } else if (e.type === "file.edited" || e.type === "file.watcher.updated") {
        setFilesRefreshKey(k => k + 1)
        void historyController.onFileRefresh(tabStore.tabs())
      } else if (e.type === "session.compaction.estimated") {
        setCompactedContextEstimate(e.properties)
      } else if (e.type === "session.error") {
        // 助手消息会渲染分级提示；标准助手错误不再额外弹全局“生成失败”，避免同一请求重复提示。
        // 仅对无法匹配助手消息的字符串/未知事件保留兜底 Toast。
        const error = props?.error as { name?: string; data?: { message?: string } } | string | undefined
        const name = typeof error === "object" && error ? error.name : undefined
        if (
          name === "MessageAbortedError" ||
          name === "LocalInterruptionError" ||
          name === "StreamIncompleteError" ||
          name === "APIError" ||
          name === "UnknownError" ||
          name === "ContextOverflowError" ||
          name === "ProviderAuthError" ||
          name === "ContentFilterError"
        )
          return
        const description = sessionErrorMessage(error, "生成失败，请查看控制台")
        showOctoToast({ title: "生成失败", description, variant: "error" })
      } else {
        const partType = props?.part ? (props.part as Record<string, unknown>)?.type : undefined
        octoLog(`[make:event] ${e.type || partType}`, props) // eslint-disable-line
      }
    })
    onCleanup(unsub)
  })

  // ── 全局 SSE 监听器：版本基线记录（与当前视图无关）──
  // 上面的监听器是 session 作用域（params.id 变化即重订阅，非当前 session 的事件被过滤）——
  // 用户在模型回复中切走 session 会让该轮的伪 tab 基线（init/agent 版本）永久丢失。
  // 伪 tab 记录（recordArtifactInit / recordToolVersionsAfter）只依赖文件路径、不碰视图状态，
  // 挪到这里（mount 时订阅一次、不随 session 切换重订阅）即可切走也不丢基线。
  // code 模式 html 产物的 tab 打开推迟到 session.idle（回复完成）：正在看该 session 才开，
  // 切走了直接丢弃（基线已记录，用户可从文件面板手动打开）。
  const globalToolCallMap = new Map<string, { tool: string; path?: string }>()
  const pendingCodeArtifactTabs = new Map<string, Set<string>>()
  const doneToolPaths = new Map<string, Set<string>>()
  createEffect(() => {
    const unsub = sdk.event.listen((evt) => {
      const e = evt.details
      const props = e.properties as Record<string, unknown> | undefined
      const eventSessionID = props?.sessionID as string | undefined
      if (!eventSessionID) return

      if (e.type === "session.error") {
        handleCriticSessionError(eventSessionID, props?.error)
      } else if (e.type === "session.next.tool.called") {
        const callID = props?.callID as string | undefined
        const rawToolName = props?.tool as string | undefined
        const rawInput = (props?.input ?? {}) as Record<string, unknown>
        // execute_tool(渐进式披露)按内层工具名/入参解包
        const unwrapped = rawToolName ? unwrapMetaTool(rawToolName, rawInput) : undefined
        const toolName = unwrapped?.tool ?? rawToolName
        const input = (unwrapped?.input ?? rawInput) as Record<string, unknown>
        const toolPath = ((input.path ?? input.filepath ?? input.filePath ?? "") as string) || undefined
        if (callID && toolName) {
          globalToolCallMap.set(callID, { tool: toolName, path: toolPath })
        }
        // 写前基线（outputs 域 + code 模式 html 产物）：编辑场景在写盘前抢记 init = 修改前内容；
        // 新建文件此时不存在 → recordVersion 落空（success 后由 recordToolVersionsAfter 补 init）
        if (toolName && toolPath && isOutputsWriteTool(toolName, toolPath, eventSessionID)) {
          recordArtifactInit(toolPath)
        }
        if (toolName && toolPath && isArchivableHtmlWrite(toolName, toolPath)) {
          recordArtifactInit(toolPath)
        }
      } else if (e.type === "session.next.tool.success") {
        const callID = props?.callID as string | undefined
        if (!callID) return
        const entry = globalToolCallMap.get(callID)
        globalToolCallMap.delete(callID)
        if (!entry?.path) return
        const doneSet = doneToolPaths.get(eventSessionID) ?? new Set<string>()
        if (doneSet.has(entry.path)) return
        doneSet.add(entry.path)
        doneToolPaths.set(eventSessionID, doneSet)
        if (isOutputsWriteTool(entry.tool, entry.path, eventSessionID)) {
          void recordToolVersionsAfter(entry.path)
        }
        if (isArchivableHtmlWrite(entry.tool, entry.path)) {
          void recordToolVersionsAfter(entry.path)
          // 累积挂根主会话（子会话的写入经 archiveRootSid 归集）——「本轮」边界是主 turn
          // 而非子会话 idle，主 turn 结束时统一 drain（见 session.idle 分支）
          const rootSid = archiveRootSid(eventSessionID)
          const set = pendingCodeArtifactTabs.get(rootSid) ?? new Set<string>()
          set.add(entry.path)
          pendingCodeArtifactTabs.set(rootSid, set)
        }
      } else if (e.type === "message.part.updated") {
        const part = props?.part as Record<string, unknown> | undefined
        if (part?.type !== "tool") return
        const state = part.state as Record<string, unknown> | undefined
        const status = state?.status as string | undefined
        // execute_tool(渐进式披露)包裹的 write/edit:按内层工具名与入参识别
        const unwrapped = typeof part.tool === "string" ? unwrapMetaTool(part.tool, state?.input) : undefined
        const toolName = (unwrapped?.tool ?? part.tool) as string | undefined
        const input = (unwrapped?.input ?? (state?.input ?? {})) as Record<string, unknown>
        const toolPath = ((input.path ?? input.filepath ?? input.filePath ?? "") as string) || undefined
        if (!toolName || !toolPath) return
        if (status === "pending" || status === "running") {
          if (isOutputsWriteTool(toolName, toolPath, eventSessionID)) recordArtifactInit(toolPath)
          if (isArchivableHtmlWrite(toolName, toolPath)) recordArtifactInit(toolPath)
          return
        }
        if (status !== "completed") return
        const doneSet = doneToolPaths.get(eventSessionID) ?? new Set<string>()
        if (doneSet.has(toolPath)) return
        doneSet.add(toolPath)
        doneToolPaths.set(eventSessionID, doneSet)
        if (isOutputsWriteTool(toolName, toolPath, eventSessionID)) {
          void recordToolVersionsAfter(toolPath)
        }
        if (isArchivableHtmlWrite(toolName, toolPath)) {
          void recordToolVersionsAfter(toolPath)
          // 累积挂根主会话（同 tool.success 分支——主 turn 粒度归集）
          const rootSid = archiveRootSid(eventSessionID)
          const set = pendingCodeArtifactTabs.get(rootSid) ?? new Set<string>()
          set.add(toolPath)
          pendingCodeArtifactTabs.set(rootSid, set)
        }
      } else if (e.type === "question.asked") {
        const request = e.properties as QuestionRequest | undefined
        if (request?.id && request.questions) handleQuestionAsked(request)
      } else if (e.type === "session.idle") {
        // B/C 链「本轮」边界 = 主 turn 结束：子会话 idle 时若根主会话仍 busy（子代理
        // 轮转中），继续累积不 drain——防止主 turn 内多个子会话 idle 分段归档同一文件
        // 的不同中间态（实测：一轮推送两条细微差别的地址）。根会话自身的 idle 直接
        // drain（无竞态；stale busy 读只发生在子会话 idle，随后根 idle 必然补 drain）。
        const rootSid = archiveRootSid(eventSessionID)
        doneToolPaths.delete(eventSessionID)
        if (rootSid !== eventSessionID && (sync.data.session_status[rootSid]?.type ?? "idle") === "busy") return
        const paths = pendingCodeArtifactTabs.get(rootSid)
        pendingCodeArtifactTabs.delete(rootSid)
        if (paths && paths.size > 0) {
          // 自动归档不受视图切换守卫：后台 session 的 code 模式产物照常归档
          // （与版本基线全局监听同设计动机——切走不丢）
          outsideInsight(rootSid, () => {
            for (const path of paths) handleCodeHtmlArtifactArchive(path, rootSid)
          })
          // 切走的 session：tab 直接丢弃（基线已记录，不补开）
          if (params.id === rootSid) {
            for (const path of paths) {
              const normalized = path.replace(/\\/g, "/")
              // 过滤用户中途手动打开的 tab（避免无谓激活）
              if (tabStore.tabs().some((t) => t.filePath && t.filePath.replace(/\\/g, "/") === normalized)) continue
              handleOpenLocalFile(path)
            }
          }
        }
        // 回复推送个人助手（需求 §6）：主会话每轮都推，子会话内部轮次不推
        void pushReplyToAssistant(eventSessionID)
      }
    })
    onCleanup(unsub)
  })

  const [childSessionIDs, setChildSessionIDs] = createSignal<Set<string>>(new Set())
  const [planChildSessionIDs, setPlanChildSessionIDs] = createSignal<Set<string>>(new Set())
  const [deltaLog, setDeltaLog] = createSignal<DeltaLogEntry[]>([])
  // 已**成功**加载的子会话。必须加载成功后才标记，避免失败后被永久跳过。
  const loadedChildSessions = new Set<string>()
  const _childSessionCache = new Map<string, Set<string>>()
  // 同一子会话并发加载共享的 in-flight 表（ensureChildSession / syncChildSessionOnce /
  // restoreChildSessionsFor 三个入口共用），失败/取消后清理以允许重试。
  const childSyncInflight = new Map<string, Promise<unknown>>()
  const toolCallMap = new Map<string, { tool: string; path?: string }>()

  const PLAN_CHILD_LOCALSTORAGE_PREFIX = "octo_make_plan_child:"
  const PLAN_ENDED_LOCALSTORAGE_PREFIX = "octo_make_plan_ended:"
  const PLAN_SKILL_HANDOFF_LOCALSTORAGE_PREFIX = "octo_make_plan_skill_handoff:"

  type PlanSkillHandoff = {
    childSessionId: string
    skills: Array<{ name: string; label: string }>
  }

  function readPlanSkillHandoff(sessionId: string): PlanSkillHandoff | null {
    const value = localStorage.getItem(PLAN_SKILL_HANDOFF_LOCALSTORAGE_PREFIX + sessionId)
    if (!value) return null
    try {
      const parsed = JSON.parse(value) as PlanSkillHandoff
      if (!parsed.childSessionId || !Array.isArray(parsed.skills)) return null
      return parsed
    } catch {
      return null
    }
  }

  function savePlanSkillHandoff(sessionId: string, childSessionId: string, skills: Array<{ name: string; label: string }>) {
    if (skills.length === 0) {
      clearPlanSkillHandoff(sessionId)
      return
    }
    localStorage.setItem(
      PLAN_SKILL_HANDOFF_LOCALSTORAGE_PREFIX + sessionId,
      JSON.stringify({ childSessionId, skills } satisfies PlanSkillHandoff),
    )
  }

  function clearPlanSkillHandoff(sessionId: string) {
    localStorage.removeItem(PLAN_SKILL_HANDOFF_LOCALSTORAGE_PREFIX + sessionId)
  }

  /** 当前输入框中的设计规划胶囊状态，仅用于初始页待提交意图 */
  const [planComposerCapsule, setPlanComposerCapsule] = createSignal(false)
  const planComposerActive = () => !params.id && planComposerCapsule()

  function clearPlanComposerCapsule() {
    setPlanComposerCapsule(false)
  }

  function handleCancelPlanComposer() {
    clearPlanComposerCapsule()
    setOptimisticIntentResolved(false)
  }

  /** 当前活跃的设计规划子 session ID（存在时表示正在规划阶段） */
  const [activePlanSessionId, setActivePlanSessionId] = createSignal<string | null>(null)
  /** plan session 所属的主 session ID，用于 handleSubmit 校验（防止 session 切换后 planSid 污染） */
  const [planParentSessionId, setPlanParentSessionId] = createSignal<string | null>(null)
  /** 跨 session 切换缓存: { mainSessionId: childSessionId }，切回时立即恢复 */
  const _planChildSessionCache: Record<string, string> = {}

  /** 设计规划是否已结束（退出或确认），per-session 隔离，用于控制 plan 视图只读模式 */
  const [planEndedMap, setPlanEndedMap] = createSignal<Record<string, boolean>>(
    params.id ? { [params.id]: !!localStorage.getItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + params.id) } : {},
  )
  const currentSessionPlanEnded = createMemo(() => {
    const sid = params.id
    return sid ? !!planEndedMap()[sid] : false
  })

  /** 两步走工作流：当前阶段，per-session 隔离 */
  const [planPhaseMap, setPlanPhaseMap] = createSignal<Record<string, "strategy" | "generate">>({})
  const currentSessionPlanPhase = createMemo(() => {
    const sid = params.id
    return sid ? (planPhaseMap()[sid] ?? "strategy") : "strategy"
  })

  // ── PatternPage 模式状态（子 session 模式，类 plan 流程） ───
  const PATTERN_SUB_CHILD_LS = "ict_pattern_child:"
  const PATTERN_SUB_ENDED_LS = "ict_pattern_ended:"
  const PATTERN_SUB_USER_INPUT_LS = "ict_pattern_user_input:"
  const PATTERN_SUB_STEP_LS = "ict_pattern_step:"
  const [activePatternSessionId, setActivePatternSessionId] = createSignal<string | null>(null)
  const [patternSubParentSessionId, setPatternSubParentSessionId] = createSignal<string | null>(null)
  const [patternSubPhase, setPatternSubPhase] = createSignal<"match" | "module">("match")
  const _patternSubChildCache: Record<string, string> = {}
  const [showPatternPageConfirm, setShowPatternPageConfirm] = createSignal(false)
  const [patternMatches, setPatternMatches] = createSignal<IntentConfirmResult | null>(null)
  const [patternSubEnriching, setPatternSubEnriching] = createSignal(false)
  const [patternBlockMatches, setPatternBlockMatches] = createSignal<BlockModuleItem[]>([])
  const [patternBlockMatching, setPatternBlockMatching] = createSignal(false)
  const [patternBlockMatchError, setPatternBlockMatchError] = createSignal(false)
  const [patternUserInput, setPatternUserInput] = createSignal("")
  const [optimisticPatternIntent, setOptimisticPatternIntent] = createSignal(false)
  const [patternEnded, setPatternEnded] = createSignal(false)
  // 已 enrich 过的 match / module-list 消息 id：复用已结束子 session 继续对话时，
  // 跳过历史中已处理过的 <pattern-match>/<module-list>，避免旧匹配弹窗重新弹出。
  // 新建子 session 或恢复活跃子 session 时清空（恢复时需重新 enrich）。
  let lastEnrichedPatternMatchMsgId: string | null = null
  let lastEnrichedModuleListMsgId: string | null = null
  /** 输入框中的 PatternPage 胶囊状态，用户提交后才创建子 session */
  const [patternPageCapsule, setPatternPageCapsule] = createSignal(false)
  const patternPageCapsuleActive = () => patternPageCapsule() && !activePatternSessionId() && !patternEnded()

  // 用于跟踪用户是否手动切换了 phase，防止 effect 自动切回
  const [userChangedPhase, setUserChangedPhase] = createSignal(false)

  /** 策略表单数据（从子 agent artifact 中扫描 + 用户手动编辑） */
  const [manualStrategyFormData, setManualStrategyFormData] = createSignal<Partial<StrategyFormData>>({})

  const activePlanForCurrentSession = createMemo(() => {
    const planSid = activePlanSessionId()
    return params.id && planParentSessionId() === params.id ? planSid : null
  })

  const strategyFormData = createMemo(() => {
    // 优先从活跃的子 session 获取
    const activePlanSid = activePlanForCurrentSession()
    if (activePlanSid) {
      const messages = sync.data.message?.[activePlanSid]
      const parts = sync.data.part
      const scanned = scanStrategyFields(messages, parts)
      const manual = manualStrategyFormData()
      return { ...EMPTY_STRATEGY_FORM, ...scanned, ...manual }
    }
    // 对于已确认的 session，从 childSessionIDs 中找第一个有数据的
    const childIds = childSessionIDs()
    if (childIds.size > 0) {
      for (const childId of childIds) {
        const messages = sync.data.message?.[childId]
        const parts = sync.data.part
        const scanned = scanStrategyFields(messages, parts)
        const manual = manualStrategyFormData()
        const result = { ...EMPTY_STRATEGY_FORM, ...scanned, ...manual }
        // 如果有实际数据，返回
        if (Object.values(result).some(v => v)) {
          return result
        }
      }
    }
    return { ...EMPTY_STRATEGY_FORM }
  })

  const [hasChildPlanSession, setHasChildPlanSession] = createSignal(false)

  /** 加载子会话数据 */
  async function ensureChildSession(subSessionID: string) {
    const ownerSessionID = params.id
    // 注意不在此处检查 loadedChildSessions:标记可能失效
    if (!subSessionID || !ownerSessionID) return

    // plan 子代理会再派只读调研孙会话(explore/general)。这类孙会话不进消息流:agent 已知且
    // 不在可见清单(如 explore)时跳过 sync——消息流保持「路由转述 → 计划文本」,调研进度由
    // plan turn 内的子任务卡片展示(未 sync 的子会话卡片走完整内容形态,可展开调研摘要)。
    // store.session 由 session.created 事件自动填充,无需先 sync;agent 未知(事件竞态)则照旧
    // 加载,罕见情况下降级为内联渲染,功能无损。
    const knownAgent = sync.session.get(subSessionID)?.agent
    if (knownAgent && !VISIBLE_CHILD_AGENTS.has(knownAgent)) {
      loadedChildSessions.add(subSessionID)
      return
    }

    const ok = await syncChildSessionOnce(subSessionID, "ensure")
    if (!ok) return
    if (params.id !== ownerSessionID) {
      loadedChildSessions.delete(subSessionID)
      return
    }
    setChildSessionIDs((prev) => {
      const next = new Set(prev)
      next.add(subSessionID)
      return next
    })
  }

  // 子 Session 同步统一走这里：
  //  - 加载成功后才标记 loaded（之前是先 add 后 await，失败靠 catch 兜底）
  //  - 同一 id 的并发加载复用同一 Promise（之前 in-flight 期间直接返回伪成功 true，
  //    被 plan-create / pattern-create 的 await 放行）
  //  - 失败清理 in-flight 与 loaded 标记，允许重试
  // 轮次锚点自愈:子会话的可渲染轮次挂在它的 task-prompt user 消息上(userMessages 只收
  // user 消息,assistant 输出属于锚点轮次)。分页窗口只拉尾部 20 条——子 agent 输出超过
  // 20 条时锚点消息(会话历史的第一条)落在窗口外 → 整个轮次(含全部输出)不渲染(刷新后
  // 子 agent 内容消失的根因)。向前翻页直到锚点入窗或翻完(有界 10 页)。
  async function ensureChildTurnAnchor(id: string) {
    for (let page = 0; page < 10; page++) {
      const hasAnchor = untrack(() => (sync.data.message?.[id] ?? []).some((m) => m.role === "user"))
      if (hasAnchor) return
      if (!untrack(() => sync.session.history.more(id))) return
      // 2000/页(服务端 limit 无上限):锚点在会话头部,一页大请求直达——200/页时
      // 千级消息的子会话要 4-10 次串行游标请求(渲染关键路径上 = 4-5s 空窗)
      await sync.session.history.loadMore(id, 2000)
    }
  }

  function syncChildSessionOnce(id: string, source: string) {
    if (!id) return Promise.resolve(false)
    // 已标记加载但消息缓存已被 LRU 驱逐(message[id] === undefined):标记失效并重拉——
    // 否则该子会话的轮次会从时间线永久消失
    if (loadedChildSessions.has(id)) {
      if (sync.data.message?.[id] !== undefined) return Promise.resolve(true)
      loadedChildSessions.delete(id)
    }
    const pending = childSyncInflight.get(id)
    if (pending) return pending
    // 不传 limit:走系统默认页(800)——子会话的轮次整体内联渲染,一次拉全(锚点天然在窗)。
    // 此前 limit 20 与 restore 的 800 不一致:ensure 抢先时只拉尾部 20 条,锚点自愈被迫
    // 逐页补回(20/页,子会话 100 条 = 5 次串行请求),超长对话数百子会话 = 补页风暴。
    const promise = sync.session.sync(id).then(
      async () => {
        childSyncInflight.delete(id)
        loadedChildSessions.add(id)
        await ensureChildTurnAnchor(id)
        return true
      },
      (error) => {
        childSyncInflight.delete(id)
        loadedChildSessions.delete(id)
        console.warn("[MakePage] child session sync failed", {
          sessionID: id,
          source,
          error: String(error),
        })
        return false
      },
    )
    childSyncInflight.set(id, promise)
    return promise
  }

  // 统一子 session 恢复入口：一次 session.children 查询后分组、校验并同步。
  // 归档/不可见 agent 由 selectRestorableChildren 过滤；并发以同一 key 合并。
  const childSessionRestorer = createChildSessionRestorer()
  const restoreChildSessionsFor = (sid: string) => {
    const discovered: RestorableChildSession[] = []
    let discoveredFlush: undefined | (() => void)
    return childSessionRestorer(`${sdk.directory}\n${sid}`, {
      sessionID: sid,
      fetchChildren: async (sessionID) => {
        const result = await sdk.client.session.children({ sessionID })
        return { data: result.data as RestorableChildSession[] }
      },
      // restore 的 sync 保持原样(工具的 syncOne 语义:失败走 reject)——但附加同样的
      // 锚点自愈。不能换成 syncChildSessionOnce:它失败时 resolve false 而非 reject,
      // 会被 syncOne 当成功标记 loaded。
      syncSession: (childID) => sync.session.sync(childID).then(() => ensureChildTurnAnchor(childID)),
      isCurrent: () => !!sdk.directory && params.id === sid,
      loaded: loadedChildSessions,
      inflight: childSyncInflight,
      // loaded 标记自校验:标记在而消息缓存被清(bootstrap 风暴/trim) → 重新 sync——
      // 否则该子会话在本次页面会话内永远恢复不了(刷新后子会话内容消失且切不回来的根因)
      validate: (childID) => sync.data.message?.[childID] !== undefined,
      onDiscovered: (child) => {
        if (params.id !== sid) return
        if (!VISIBLE_CHILD_AGENTS.has(child.agent ?? "")) return
        discovered.push(child)
        if (discoveredFlush !== undefined) return
        discoveredFlush = () => {
          discoveredFlush = undefined
          const batch = discovered.splice(0)
          if (params.id !== sid) return
          setChildSessionIDs((prev) => {
            let changed = false
            const next = new Set(prev)
            for (const item of batch) {
              if (next.has(item.id)) continue
              next.add(item.id)
              changed = true
            }
            return changed ? next : prev
          })
          const plans = batch.filter((item) => item.agent === "octo_make_plan")
          if (plans.length === 0) return
          setPlanChildSessionIDs((prev) => {
            let changed = false
            const next = new Set(prev)
            for (const item of plans) {
              if (next.has(item.id)) continue
              next.add(item.id)
              changed = true
            }
            return changed ? next : prev
          })
        }
        queueMicrotask(discoveredFlush)
      },
    })
  }

  // M10-D-5：恢复失败的子会话（服务端存在但本次同步失败）必须可见且可手动重试。
  // 之前 `failed` 只用于保留缓存 ID，操作员看不到任何提示，只能刷新整页。
  // 重复点击「重试」共享同一次恢复（createChildRestoreFailures 单飞）。
  const childRestoreToasts = new Map<string, number>()
  const childRestoreFailures = createChildRestoreFailures({
    restore: (sid) => restoreChildSessionsFor(sid),
    onChange: (sid, status) => {
      const shown = childRestoreToasts.get(sid)
      if (shown !== undefined) {
        dismissOctoToast(shown)
        childRestoreToasts.delete(sid)
      }
      if (status.ids.length === 0 && !status.restoreFailed) return
      const id = showOctoToast({
        title: language.t("make.childRestore.failed.title"),
        description: status.restoreFailed
          ? language.t("make.childRestore.failed.query")
          : language.t("make.childRestore.failed.children", { count: status.ids.length }),
        variant: "error",
        persistent: true,
        action: {
          label: language.t("make.childRestore.failed.retry"),
          onClick: () => {
            void childRestoreFailures.retry(sid)
          },
        },
      })
      if (id >= 0) childRestoreToasts.set(sid, id)
    },
  })

  const sortMessages = (messages: Message[]) => messages.sort((a, b) => {
    const aTime = (a as any).time?.created ?? 0
    const bTime = (b as any).time?.created ?? 0
    if (aTime !== bTime) return aTime - bTime
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  const trackSkillUsage = createSkillUsageTracker({
    module: "design",
    scope: JSON.stringify([sdk.url, sdk.directory]),
    sessionIDs: () => [
      params.id,
      ...childSessionIDs(),
      planParentSessionId() === params.id ? activePlanSessionId() : undefined,
      patternSubParentSessionId() === params.id ? activePatternSessionId() : undefined,
    ].filter((id): id is string => !!id),
    message: (sessionID, messageID) => sync.data.message[sessionID]?.find((message) => message.id === messageID),
    report: (event) => tracker.interaction(event),
  })
  onCleanup(sdk.event.listen((event) => trackSkillUsage(event.details)))

  const userMessages = createMemo((): Message[] => {
    const sid = params.id
    if (!sid) return []
    const allMsgs: Message[] = []
    const addSession = (messages: Message[], taskChild: boolean) => {
      if (taskChild) return
      allMsgs.push(
        ...selectLogicalUserMessages(messages, (messageID) => sync.data.part[messageID] ?? []),
      )
    }
    addSession((sync.data.message?.[sid] ?? []) as Message[], false)
    for (const childId of childSessionIDs()) {
      const childMsgs = (sync.data.message?.[childId] ?? []) as Message[]
      const childAgent = sync.session.get(childId)?.agent
      // task 子会话的正文由任务卡片内联展示，不再作为顶层轮次；octo_make_plan/ict_pattern
      // 这类界面主动创建的子会话仍保留顶层展示。
      const taskChild =
        isTaskChildAgent(childAgent) ||
        (!childAgent && childMsgs.some((message) => message.role === "user" && isTaskChildAgent(message.agent)))
      addSession(childMsgs, taskChild)
    }
    const sorted = sortMessages(allMsgs)
    // 回退指针：id >= revert.messageID 的消息（含被回退轮次）不再渲染；发新消息时 server cleanup 会物理删除
    const revertID = sync.session.get(sid)?.revert?.messageID
    return revertID ? sorted.filter((m) => m.id < revertID) : sorted
  })

  const lastUserMessage = createMemo(() => userMessages().at(-1))

  const [resultViewerReady, setResultViewerReady] = createSignal(false)
  createEffect(
    on(
      () => [params.id, sessionMessagesLoaded()] as const,
      ([sid, loaded], prev) => {
        // 无 session(新建对话视图):没有会话主体需要优先渲染,直接放行
        if (!sid) {
          setResultViewerReady(true)
          return
        }
        const sidChanged = !prev || prev[0] !== sid
        if (!sidChanged && !(prev && !prev[1] && loaded)) return
        setResultViewerReady(false)
        if (!loaded) return // 消息未就绪:等 loaded 翻真再排 rAF
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (params.id === sid) setResultViewerReady(true)
          }),
        )
      },
    ),
  )


  // 锚点轨道只对「有用户气泡的真实输入」生成锚点:子会话内部消息(路由派发的 task
  // prompt/表单回填,气泡已隐藏)与压缩续跑注入不是用户输入,生成锚点会造成锚点与
  // 可见对话轮次不对应(hover 显示内部模板文本)。子任务内容归属发起它的那条输入,
  // 由 TurnAnchorNav 滚动侦测回落到最近的前一个锚点。
  const anchorMessages = createMemo(() =>
    userMessages().filter(
      (m) =>
        !isHiddenTaskPromptMessage(m, params.id) &&
        !isHiddenCompactionTurn(
          (sync.data.part[m.id] ?? []) as Array<{ type: string; synthetic?: boolean; metadata?: Record<string, unknown> }>,
        ),
    ),
  )

  // 最后一条可回退的用户消息（主会话、未被回退过滤）——回退按钮只显示在这一条上
  const lastMainMessageID = createMemo(() => {
    const sid = params.id
    if (!sid) return undefined
    return userMessages().filter((m) => (m.sessionID ?? sid) === sid).at(-1)?.id
  })

  // ── SPEC-DES-013:DMG 评审(octo_critic 独立子会话,与主对话并行) ─────────────────
  // critic 会话单独成集合,**不进 childSessionIDs**:后者的消费者(忙碌判断 / 计时与卡住提示 /
  // 回退清理 / HTML 自动归档 / 规划确认检测)都默认子会话属于当前这轮回复,放进去会锁住输入框、
  // 回退主对话时删掉评审结果、把报告当设计页面归档。只在渲染层合并进消息流(criticSlots)。
  // 服务端对应的回退 / 清理 / 分支按 Session.DETACHED_CHILD_AGENTS 跳过它。
  const [criticSessionIDs, setCriticSessionIDs] = createSignal<string[]>([])
  // SPEC-DES-014:修改会话(octo_critic_fix)。与评审会话分开成集合 —— 放在一起会让修改期间「DMG预审」
  // 不可点。下面按会话 id 存的状态(发起中 / 发起错误 / 加载进度 / 列表信息)两种会话共用
  const [fixSessionIDs, setFixSessionIDs] = createSignal<string[]>([])
  // 本端刚发起、命令请求尚未返回(会话进入 busy 之前的窗口也算评审中)
  const [criticStarting, setCriticStarting] = createSignal<ReadonlySet<string>>(new Set())
  // 命令请求直接报错(如命令找不到)时的错误信息,卡片作为未完成原因显示
  const [criticStartErrors, setCriticStartErrors] = createSignal<Record<string, string>>({})
  // 正在拍快照 / 建会话(会话还不在集合里):同样算评审中,防重复发起
  const [criticLaunching, setCriticLaunching] = createSignal(false)
  // 恢复卡片时评审记录的加载进度(加载完成即删除):卡片先出现、显示加载中,记录齐了再判断评审结果
  const [criticLoad, setCriticLoad] = createSignal<Record<string, CriticLoad>>({})
  // session.children 返回的会话信息:记录加载完之前,卡片靠它定位与取文件名
  const [criticListInfo, setCriticListInfo] = createSignal<Record<string, { created?: number; title?: string }>>({})

  // 正在查询本对话有哪些评审 / 修改(session.children):查回来之前不知道有没有进行中的修改,不能发起新的
  const [criticRestoring, setCriticRestoring] = createSignal(false)
  let criticRestoreSeq = 0

  const criticMessages = (id: string) => (sync.data.message?.[id] ?? []) as Message[]
  /** 消息缓存被清掉了:较早的对话里,新建任何会话都会触发裁剪(event-reducer 的 cleanupDroppedSessionCaches),
   *  空闲的子会话会被清空。此时不能判断结果,否则会显示成「评审未能开始」;下面的 effect 会重新加载 */
  const criticEvicted = (id: string) => sync.data.message?.[id] === undefined && !criticStarting().has(id)
  const criticLoadOf = (id: string): CriticLoad | undefined =>
    criticLoad()[id] ?? (criticEvicted(id) ? "loading" : undefined)
  const criticStateOf = (id: string): CriticState =>
    deriveCriticState({
      load: criticLoadOf(id),
      status: sync.data.session_status[id]?.type,
      starting: criticStarting().has(id),
      startError: criticStartErrors()[id] ?? criticStartErrorOf(id),
      messages: criticMessages(id),
      parts: (messageID) => sync.data.part[messageID] as Array<{ type: string; text?: string; synthetic?: boolean }> | undefined,
    })
  // 有评审在进行(或记录还在加载、无法确认)时不能再发起「DMG预审」
  const criticBlocking = createMemo(() =>
    criticSessionIDs().some((id) => criticBlocksLaunch(criticStateOf(id), sync.data.session_status[id]?.type)),
  )
  const criticBusy = () => criticLaunching() || criticBlocking()
  createEffect(() => setCriticReviewBusy(criticBusy()))
  onCleanup(() => setCriticReviewBusy(false))

  // 评审元数据:优先取命令用户消息上的 metadata,会话里没有消息时(命令在建消息前就失败)取本地发起记录
  const criticMetaOf = (id: string): CriticReviewMeta | undefined => {
    const first = criticMessages(id).find((m) => m.role === "user")
    const fromMessage = first
      ? readCriticMeta(sync.data.part[first.id] as Array<{ type: string; metadata?: Record<string, unknown> }> | undefined)
      : undefined
    return fromMessage ?? criticSourceOf(id)
  }
  const criticFileName = (id: string) =>
    fileNameOf(criticMetaOf(id)?.source ?? "") ||
    fileNameFromCriticTitle(sync.session.get(id)?.title ?? criticListInfo()[id]?.title) ||
    "页面"
  // 卡片按 critic 会话自身锚定(创建时间),不依赖第一条用户消息:会话里可能没有消息,
  // 长评审的第一条消息也可能不在首批加载的消息里
  const criticCreatedAt = (id: string) =>
    sync.session.get(id)?.time?.created ??
    criticListInfo()[id]?.created ??
    criticMessages(id).find((m) => m.role === "user")?.time.created
  // 评审卡片挂在「发起时刻之前的最后一个主对话轮次」之后;按会话 id(字符串)分组,For 不因消息更新重建卡片
  const criticSlots = createMemo(() => {
    const mains = userMessages()
    const slots = new Map<number, string[]>()
    for (const id of [...criticSessionIDs(), ...fixSessionIDs()].sort(
      (a, b) => (criticCreatedAt(a) ?? 0) - (criticCreatedAt(b) ?? 0),
    )) {
      const created = criticCreatedAt(id)
      if (created === undefined) continue
      let index = 0
      for (let i = 0; i < mains.length; i++) {
        if ((mains[i].time?.created ?? 0) <= created) index = i
      }
      slots.set(index, [...(slots.get(index) ?? []), id])
    }
    return slots
  })
  const criticIDsAfter = (index: number) => criticSlots().get(index) ?? []

  function resetCriticSessions() {
    setCriticSessionIDs([])
    setFixSessionIDs([])
    setFixFiles({})
    criticReports.clear()
    setCriticStarting(new Set<string>())
    setCriticStartErrors({})
    setCriticLoad({})
    setCriticListInfo({})
    criticRestoreSeq++
    setCriticRestoring(false)
  }

  function setCriticLoadOf(criticID: string, load: CriticLoad | undefined) {
    setCriticLoad((prev) => {
      const next = { ...prev }
      if (load) next[criticID] = load
      else delete next[criticID]
      return next
    })
  }

  function setCriticStartingOf(id: string, starting: boolean) {
    setCriticStarting((prev) => {
      const next = new Set(prev)
      if (starting) next.add(id)
      else next.delete(id)
      return next
    })
  }

  /** 发起失败的报错原文:会话里没有回复,存到本地,刷新或重启后卡片仍能显示 */
  function setCriticStartError(id: string, message: string) {
    setCriticStartErrors((prev) => ({ ...prev, [id]: message }))
    rememberCriticStartError(id, message)
  }
  function setFixStartError(id: string, message: string) {
    setCriticStartErrors((prev) => ({ ...prev, [id]: message }))
    const record = fixRecords()[id]
    if (record) setFixRecords((known) => saveFixRecord(id, { ...record, startError: message }, known))
  }
  /** 还没开始就出错时,修改的发送接口返回 200 和空内容,原因只在 session.error 事件里 */
  function handleCriticSessionError(id: string, error: unknown) {
    if ((error as { name?: string } | undefined)?.name === "MessageAbortedError") return
    if (criticMessages(id).some((m) => m.role === "assistant")) return
    if (criticSessionIDs().includes(id)) return setCriticStartError(id, criticRawError(error, "评审未能开始"))
    // 刚发起就切走了对话:不在当前集合里,原因照样存下来,切回时卡片能显示;不在别的对话里弹提示
    const inView = fixSessionIDs().includes(id)
    if (!inView && !fixRecords()[id]) return
    const message = criticRawError(error, "修改未能开始")
    octoWarn("[octo:critic-fix] prompt-failed", { id, message })
    setFixStartError(id, message)
    if (inView) showOctoToast({ title: "修改未能开始", description: criticErrorText(message), variant: "error" })
  }

  const criticLauncher = createCriticLauncher({
    currentSessionID: () => params.id,
    modelKey: () => activeModelKey() ?? undefined,
    isBusy: () => criticBlocking(),
    blockedBy: criticPageLockMessage,
    setLaunching: setCriticLaunching,
    snapshot: (filePath) => createCriticSnapshot(getDesktopApi() ?? {}, filePath),
    createSession: async (input) => {
      const result = await sdk.client.session.create({ directory: sdk.directory, ...input })
      const created = result.data as Session | undefined
      if (!created) throw new Error("创建评审会话失败")
      return created.id
    },
    remember: (criticID, meta) => rememberCriticSource(criticID, meta),
    track: (criticID) => setCriticSessionIDs((prev) => (prev.includes(criticID) ? prev : [...prev, criticID])),
    setStarting: setCriticStartingOf,
    syncSession: (criticID) => sync.session.sync(criticID),
    runCommand: async (input) => {
      const result = await sdk.client.session.command(input)
      return (result as { error?: unknown } | undefined)?.error
    },
    setStartError: setCriticStartError,
    hasStarted: (criticID) => criticMessages(criticID).some((m) => m.role === "assistant"),
    errorMessage: criticRawError,
    notify: (toast) => showOctoToast(toast),
    log: (event, data) => octoInfo(`[octo:critic] ${event}`, data),
    warn: (event, data) => console.warn(`[octo:critic] ${event}`, data),
    onSettled: (criticID) => octoInfo("[octo:critic] end", { criticID, state: criticStateOf(criticID).kind }),
  })

  function stopCriticReview(criticID: string) {
    octoInfo("[octo:critic] stop", { criticID })
    void sdk.client.session.abort({ sessionID: criticID }).catch(() => {})
  }

  createEffect(() => {
    const sid = params.id
    if (!sid) return
    for (const id of [...criticSessionIDs(), ...fixSessionIDs()]) {
      if (criticLoad()[id] || !criticEvicted(id)) continue
      octoInfo("[octo:critic] reload-evicted", { id })
      void loadCriticRecord(id, sid)
    }
  })

  // critic 会话补齐全部历史:首批只加载最近 80 条,卡片里的评审过程需要完整的一轮
  async function loadCriticHistory(criticID: string) {
    for (let page = 0; page < 20 && sync.session.history.more(criticID); page++) {
      await sync.session.history.loadMore(criticID)
    }
  }

  // 加载一个评审的记录(会话 + 全部消息);卡片在加载期间显示「加载中」,失败显示「加载失败」可重试。
  // 切换对话后迟到的结果不写状态(resetCriticSessions 已清空,写回会污染新对话)
  async function loadCriticRecord(criticID: string, sid: string) {
    setCriticLoadOf(criticID, "loading")
    try {
      await sync.session.sync(criticID)
      await loadCriticHistory(criticID)
      if (params.id !== sid) return
      // 没有加载出来就停在「加载失败」,可以手动重试;当成加载完会被上面的 effect 反复重新加载
      if (sync.data.message?.[criticID] === undefined) throw new Error("消息没有加载出来")
      setCriticLoadOf(criticID, undefined)
    } catch (err) {
      console.warn("[octo:critic] restore-sync-failed", { criticID, err: String(err) })
      if (params.id !== sid) return
      setCriticLoadOf(criticID, "failed")
    }
  }

  // 打开对话时找回本对话的评审子会话(刷新 / 重启 / 切回对话后卡片仍在):查到就先放出卡片,
  // 记录在卡片里异步加载,不等全部加载完才出现
  async function restoreCriticSessionsFor(sid: string) {
    const seq = ++criticRestoreSeq
    setCriticRestoring(true)
    let ids: string[] = []
    try {
      const result = await sdk.client.session.children({ sessionID: sid })
      if (params.id !== sid) return
      const reviews = selectCriticChildren(sid, (result.data ?? []) as Session[])
      const fixes = selectCriticChildren(sid, (result.data ?? []) as Session[], CRITIC_FIX_AGENT)
      const list = [...reviews, ...fixes]
      if (list.length === 0) return
      // 本次打开对话后刚发起的评审 / 修改已由发起流程登记、数据齐全,不再打回「加载中」
      const tracked = new Set([...criticSessionIDs(), ...fixSessionIDs()])
      ids = list.map((c) => c.id).filter((id) => !tracked.has(id))
      if (ids.length === 0) return
      setCriticListInfo((prev) => ({
        ...prev,
        ...Object.fromEntries(list.map((c) => [c.id, { created: c.time?.created, title: c.title }])),
      }))
      setCriticLoad((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, "loading" as const])) }))
      setCriticSessionIDs((prev) => [...new Set([...prev, ...reviews.map((c) => c.id)])])
      setFixSessionIDs((prev) => [...new Set([...prev, ...fixes.map((c) => c.id)])])
      octoInfo("[octo:critic] restore", { sessionID: sid, count: ids.length })
    } catch (err) {
      console.warn("[octo:critic] restore-failed", { sessionID: sid, err: String(err) })
    } finally {
      // 查询失败也放开:不能因为查不到就一直不让用户修改
      if (seq === criticRestoreSeq) setCriticRestoring(false)
    }
    await Promise.all(ids.map((id) => loadCriticRecord(id, sid)))
  }

  createEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<CriticReviewEventDetail>).detail
      if (detail?.filePath) void criticLauncher.launch(detail.filePath)
    }
    window.addEventListener(CRITIC_REVIEW_EVENT, handler)
    onCleanup(() => window.removeEventListener(CRITIC_REVIEW_EVENT, handler))
  })

  // ── SPEC-DES-014:评审报告里勾选问题,在修改稿上修改 ─────────────────────────────
  const [fixRecords, setFixRecords] = createSignal(readFixRecords())
  const [fixFiles, setFixFiles] = createSignal<Record<string, CriticFixFiles>>({})
  const fixUserParts = (id: string) => {
    const first = criticMessages(id).find((m) => m.role === "user")
    return first
      ? (sync.data.part[first.id] as Array<{ type: string; text?: string; metadata?: Record<string, unknown> }> | undefined)
      : undefined
  }
  const fixMetaOf = (id: string): CriticFixMeta | undefined =>
    readFixRecord(fixUserParts(id))?.meta ?? fixRecords()[id]?.meta
  const fixRunning = (id: string) => {
    const status = sync.data.session_status[id]?.type
    return status === "busy" || status === "retry" || criticStarting().has(id)
  }
  const fixStateOf = (id: string): CriticFixState =>
    deriveFixState({
      sessionID: id,
      load: criticLoadOf(id),
      status: sync.data.session_status[id]?.type,
      starting: criticStarting().has(id),
      startError: criticStartErrors()[id] ?? fixRecords()[id]?.startError,
      meta: fixMetaOf(id),
      decision: fixRecords()[id]?.decision,
      files: fixFiles()[id],
      messages: criticMessages(id),
    })

  async function hashFixFile(filePath: string): Promise<string | null> {
    const buffer = await getDesktopApi()?.readFileBuffer?.(filePath, true)
    return buffer ? fnv1aHash(buffer) : null
  }

  async function refreshFixFiles(id: string) {
    const meta = fixMetaOf(id)
    if (!meta) return
    try {
      const [draft, source] = await Promise.all([hashFixFile(meta.draft), hashFixFile(meta.source)])
      // 读文件期间才同步到「运行中」:内容还会变,丢弃,等结束后重读。留着的话,结束后会按旧内容判成「未改动」
      if (fixRunning(id)) return
      setFixFiles((prev) => ({ ...prev, [id]: { draft, source } }))
    } catch (err) {
      octoWarn("[octo:critic-fix] files-failed", { id, err: String(err) })
      // 显示「加载失败」,可以重试;否则没有结果会一直停在「加载中」
      setCriticLoadOf(id, "failed")
    }
  }

  // 修改结束(或恢复的记录加载完)后读一次修改稿与原页面,用来判断「待采用 / 未改动 / 已处理」。
  // 运行中清掉旧结果:刚刷新时运行状态还没同步到,可能已经按「空闲」读过一次
  createEffect(() => {
    for (const id of fixSessionIDs()) {
      const known = untrack(() => !!fixFiles()[id])
      if (fixRunning(id)) {
        if (known) setFixFiles(({ [id]: _, ...rest }) => rest)
        continue
      }
      if (known || criticLoad()[id] || fixRecords()[id]?.decision || !fixMetaOf(id)) continue
      void refreshFixFiles(id)
    }
  })

  /** 本对话里的修改(知道改的是哪个页面的) */
  const fixEntries = createMemo(() =>
    fixSessionIDs().flatMap((id) => {
      const meta = fixMetaOf(id)
      return meta ? [{ id, meta, state: fixStateOf(id) }] : []
    }),
  )
  const isSameFixPage = (a: string, b: string) => normalizeFixPath(a) === normalizeFixPath(b)
  /** 本对话的修改记录还没查回来。列表已查到、但记录还在加载且本地也没有元数据的,还不知道改的是哪个页面;
   *  加载失败的不拦 */
  const fixRestoring = () =>
    criticRestoring() || fixSessionIDs().some((id) => criticLoadOf(id) === "loading" && !fixMetaOf(id))
  /** 每个修改处于什么状态;变化时要重新答复已打开的报告 */
  const fixStages = createMemo(() =>
    fixRestoring() ? "restoring" : fixEntries().map((e) => `${e.id}:${e.state.kind}`).join("\n"),
  )
  createEffect(() => {
    const entries = fixEntries()
    const locks: Record<string, "modifying" | "pending"> = {}
    for (const { meta } of entries) {
      const lock = fixLockOfPage(meta.source, entries)
      if (lock) locks[normalizeFixPath(meta.source)] = lock
    }
    setCriticPageLocks(locks)
  })
  onCleanup(() => setCriticPageLocks({}))

  /** 正在进行的评审的输出目录 */
  const reviewingDirs = createMemo(() =>
    criticSessionIDs()
      .filter((id) => fixRunning(id))
      .map((id) => outputDirOfSnapshot(criticMetaOf(id)?.snapshot ?? "")?.toLowerCase() ?? "")
      .join("\n"),
  )

  /** 能不能修改这份报告对应的页面(SPEC-DES-014 §4.2)。原页面由报告路径推出,不信任报告给的信息 */
  async function criticFixSupport(report: string, multiPage: boolean): Promise<CriticFixSupport> {
    if (multiPage) return { ok: false, reason: "unsupported", message: FIX_MESSAGE.multiPage }
    const place = placeOfReport(report)
    const stat = getDesktopApi()?.statFile
    if (!place || !stat) return { ok: false, reason: "no-source", message: FIX_MESSAGE.noSource }
    const found = await findReportSource(place, async (filePath) => !!(await stat(filePath)))
    if (!found) return { ok: false, reason: "no-source", message: FIX_MESSAGE.noSource }
    const tab = pseudoHistoryTab(found.source)
    if (!isFixablePage(tab.subtype, await historyController.relatedFiles(tab))) {
      return { ok: false, reason: "unsupported", message: FIX_MESSAGE.unsupported }
    }
    if (reviewingDirs().split("\n").includes(place.outputDir.toLowerCase())) {
      return { ok: false, reason: "busy", message: FIX_MESSAGE.reviewing }
    }
    return { ok: true, ...found }
  }

  type CriticReportHost = { report: string; multiPage: boolean; reply: (message: unknown) => void; last: string; seq: number }
  /** 已打招呼的报告,按 tab 存:条件变化(评审结束、原页面被删除)时再回复一次 */
  const criticReports = new Map<string, CriticReportHost>()

  async function answerCriticHello(host: CriticReportHost, force: boolean) {
    const seq = ++host.seq
    const support = await criticFixSupport(host.report, host.multiPage).catch((err): CriticFixSupport => {
      octoWarn("[octo:critic-fix] support-failed", { report: host.report, err: String(err) })
      return { ok: false, reason: "no-source", message: FIX_MESSAGE.noSource }
    })
    if (seq !== host.seq) return
    // 还不知道这个页面有没有没处理完的修改:先不答复,避免先出现勾选再收起。查完后 fixStages 变化,会再答复
    const loading = (source: string) =>
      fixEntries().some((e) => e.state.kind === "loading" && isSameFixPage(e.meta.source, source))
    if (support.ok && (fixRestoring() || loading(support.source))) {
      host.last = ""
      return
    }
    const lock = support.ok ? fixLockOfReport(host.report, support.source, fixEntries()) : undefined
    const answer = !support.ok
      ? { features: [], message: support.message }
      : lock
        ? { features: [], lock, message: FIX_LOCK_MESSAGE[lock] }
        : { features: ["fix"] }
    const text = JSON.stringify(answer)
    if (!force && text === host.last) return
    host.last = text
    octoInfo("[octo:critic-fix] hello", { report: host.report, ...answer })
    host.reply({ type: "od:critic-hello-ack", version: 1, ...answer })
  }

  let criticHelloTimer: ReturnType<typeof setTimeout> | undefined
  /** 条件变了:重新答复已打开的报告(答复没变的不发) */
  function refreshCriticReports() {
    if (criticReports.size === 0) return
    clearTimeout(criticHelloTimer)
    criticHelloTimer = setTimeout(() => {
      const open = new Set(tabStore.tabs().map((t) => t.id))
      for (const [id, host] of criticReports) {
        if (open.has(id)) void answerCriticHello(host, false)
        else criticReports.delete(id)
      }
    }, 300)
  }
  createEffect(on([reviewingDirs, () => filesRefreshKey(), fixStages], refreshCriticReports, { defer: true }))
  onCleanup(() => clearTimeout(criticHelloTimer))

  function handleCriticMessage(tab: ResultTab, data: Record<string, unknown>, reply: (message: unknown) => void) {
    const report = tab.filePath
    if (!report) return
    if (data.type === "od:critic-hello") {
      const host: CriticReportHost = { report, multiPage: data.multiPage === true, reply, last: "", seq: 0 }
      criticReports.set(tab.id, host)
      void answerCriticHello(host, true)
      return
    }
    if (data.type === "od:critic-fix-focus") {
      void focusFixCard(report)
      return
    }
    if (data.type === "od:critic-re-review") {
      void reviewReportSource(report)
      return
    }
    void criticFixer.request({
      report,
      data,
      reply: (ack) => {
        reply({ type: "od:critic-fix-ack", version: 1, requestId: data.requestId, ...ack })
        // 报告收到 started 或 lock 会自己收起勾选。修改很快失败时,前后两次答复都是「可以修改」,会被当成没变而不发,
        // 报告就一直停在「正在修改」:清掉上次的答复,保证再发一次
        if (ack.status !== "started" && !ack.lock) return
        for (const host of criticReports.values()) if (host.report === report) host.last = ""
        refreshCriticReports()
      },
    })
  }

  async function sourceOfReport(report: string) {
    const place = placeOfReport(report)
    const stat = getDesktopApi()?.statFile
    if (!place || !stat) return undefined
    return (await findReportSource(place, async (filePath) => !!(await stat(filePath))))?.source
  }

  /** 报告提示条上的「重新评审」 */
  async function reviewReportSource(report: string) {
    if (effectiveBusy()) {
      showOctoToast({ title: "当前对话正在回复，请完成后再评审" })
      return
    }
    const sid = params.id
    const source = await sourceOfReport(report)
    // 查找期间切走了对话:不能把评审建到别的对话里
    if (params.id !== sid) return
    if (source) void criticLauncher.launch(source)
    else showOctoToast({ title: "评审发起失败", description: "找不到被评审的原页面", variant: "error" })
  }

  const [highlightedFix, setHighlightedFix] = createSignal<string>()
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(highlightTimer))

  /** 报告提示条上的「去处理」「查看进度」:滚动到这个页面的修改卡片 */
  async function focusFixCard(report: string) {
    const sid = params.id
    const source = await sourceOfReport(report)
    if (params.id !== sid) return
    const entry = fixEntries().findLast(
      (e) =>
        !!source &&
        isSameFixPage(e.meta.source, source) &&
        (e.state.kind === "running" || e.state.kind === "pending"),
    )
    if (!entry) {
      showOctoToast({ title: "没有找到需要处理的修改" })
      refreshCriticReports()
      return
    }
    octoInfo("[octo:critic-fix] focus", { id: entry.id, state: entry.state.kind })
    layout.focusMode.set(false)
    const index = [...criticSlots()].find(([, ids]) => ids.includes(entry.id))?.[0] ?? -1
    const message = userMessages()[index]
    const row = message ? timelineRows().findIndex((r) => r.kind === "turn" && r.msg.id === message.id) : -1
    autoScroll.release()
    // 卡片所在的行可能还没渲染,渲染后高度还会变:先跳到这一行,再对准卡片,直到位置稳定
    const selector = `[data-critic-fix-session="${entry.id}"]`
    for (let i = 0; i < 6; i++) {
      const card = chatViewportEl()?.querySelector<HTMLElement>(selector)
      if (card) (card.querySelector("[data-critic-fix-decide]") ?? card).scrollIntoView({ block: "center" })
      else if (row >= 0) timelineVirtualizer?.scrollToIndex(row, { align: "end", smooth: false })
      await new Promise((resolve) => setTimeout(resolve, 80))
      if (params.id !== sid) return
    }
    if (entry.state.kind !== "pending") return
    setHighlightedFix(entry.id)
    clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => setHighlightedFix(undefined), 2000)
  }

  // 确认面板、覆盖确认打开期间切走对话:关掉面板(等同取消)
  let criticFixAsking = 0
  async function askCriticFix(render: Parameters<typeof askDialog>[1]) {
    criticFixAsking++
    try {
      return await askDialog(dialog, render)
    } finally {
      criticFixAsking--
    }
  }
  createEffect(
    on(
      () => params.id,
      () => {
        if (criticFixAsking > 0) dialog.close()
      },
      { defer: true },
    ),
  )

  const tabsOfFile = (filePath: string) => {
    const key = normalizeFixPath(filePath)
    return tabStore.tabs().filter((t) => t.filePath && normalizeFixPath(t.filePath) === key)
  }

  const criticFixer = createCriticFixer({
    currentSessionID: () => params.id,
    modelKey: () => activeModelKey() ?? undefined,
    support: (report) =>
      criticFixSupport(report, [...criticReports.values()].some((h) => h.report === report && h.multiPage)),
    entries: fixEntries,
    restoring: fixRestoring,
    runningSessions: async () => {
      // 报告等 3 秒没有回执会提示「未能连接 Octo」,查询要在那之前有结果
      const result = await sdk.client.session.status({}, { signal: AbortSignal.timeout(2000) })
      if (!result.data) throw new Error("查询会话状态失败")
      return new Set(Object.entries(result.data).flatMap(([id, status]) => (status.type === "idle" ? [] : [id])))
    },
    confirmFix: async (input) => {
      let items: CriticFixItem[] | undefined
      const confirmed = await askCriticFix((confirm) => (
        <CriticFixConfirmDialog
          {...input}
          onConfirm={(answered) => {
            items = answered
            confirm()
          }}
        />
      ))
      return confirmed ? items : undefined
    },
    confirmAdopt: (kind, fileName) =>
      askCriticFix((confirm) => <CriticFixAdoptDialog kind={kind} fileName={fileName} onConfirm={confirm} />),
    mainBusy: () => effectiveBusy(),
    hashFile: hashFixFile,
    copyFile: async (from, to) => {
      const copy = getDesktopApi()?.copyFileTo
      if (!copy) throw new Error("当前环境不支持创建修改稿")
      await copy(from, to)
    },
    deleteFile: async (filePath) => {
      const remove = getDesktopApi()?.deleteFile
      if (!remove) throw new Error("当前环境不支持删除文件")
      await remove(filePath, true)
    },
    writeBack: async (source, draft) => {
      const api = getDesktopApi()
      const buffer = await api?.readFileBuffer?.(draft, true)
      if (!buffer || !api?.writeFileBuffer) throw new Error("无法读取修改稿")
      const tab = tabsOfFile(source)[0] ?? pseudoHistoryTab(source)
      await historyController.replaceContent(tab, async () => {
        await api.writeFileBuffer!(source, buffer)
        const content = new TextDecoder().decode(buffer)
        for (const open of tabsOfFile(source)) tabStore.updateTabContent(open.id, content)
      })
      setFilesRefreshKey((k) => k + 1)
    },
    closeTab: (filePath) => {
      for (const tab of tabsOfFile(filePath)) handleCloseTab(tab.id)
    },
    createSession: async (input) => {
      const result = await sdk.client.session.create({ directory: sdk.directory, ...input })
      const created = result.data as Session | undefined
      if (!created) throw new Error("创建修改会话失败")
      return created.id
    },
    record: (id) => fixRecords()[id],
    save: (id, record) => setFixRecords((known) => saveFixRecord(id, record, known)),
    instructionsOf: (id) => readFixRecord(fixUserParts(id))?.instructions || fixRecords()[id]?.instructions,
    track: (id) => setFixSessionIDs((prev) => (prev.includes(id) ? prev : [...prev, id])),
    setStarting: setCriticStartingOf,
    syncSession: (id) => sync.session.sync(id),
    runPrompt: async (input) => {
      const result = await sdk.client.session.prompt(input)
      return (result as { error?: unknown } | undefined)?.error
    },
    setStartError: setFixStartError,
    hasStarted: (id) => criticMessages(id).some((m) => m.role === "assistant"),
    refresh: (id) => void refreshFixFiles(id),
    errorMessage: criticRawError,
    notify: (toast) => showOctoToast(toast),
    log: (event, data) => octoInfo(`[octo:critic-fix] ${event}`, data),
    warn: (event, data) => octoWarn(`[octo:critic-fix] ${event}`, data),
  })

  const renderFixCard = (id: string) => (
    <CriticFixCard
      sessionID={id}
      messageID={criticTurnMessageID(criticMessages(id))}
      mainSessionID={params.id}
      fileName={
        fileNameOf(fixMetaOf(id)?.source ?? "") ||
        fileNameFromFixTitle(sync.session.get(id)?.title ?? criticListInfo()[id]?.title) ||
        "页面"
      }
      itemCount={fixMetaOf(id)?.items?.length ?? 0}
      state={fixStateOf(id)}
      status={sync.data.session_status[id] ?? { type: "idle" }}
      canAdopt={!effectiveBusy()}
      canReview={!criticBusy() && !effectiveBusy() && !criticPageLockMessage(fixMetaOf(id)?.source)}
      highlight={highlightedFix() === id}
      onStop={() => stopCriticReview(id)}
      onRetryLoad={() => {
        const sid = params.id
        if (sid) void loadCriticRecord(id, sid)
      }}
      onRetry={() => void criticFixer.retry(id)}
      onViewBefore={() => {
        const meta = fixMetaOf(id)
        if (meta) handleOpenLocalFile(meta.source)
      }}
      onViewAfter={() => {
        const meta = fixMetaOf(id)
        if (meta) handleOpenLocalFile(meta.draft)
      }}
      onAdopt={() => void criticFixer.adopt(id)}
      onDiscard={() => void criticFixer.discard(id)}
      onReview={() => {
        const meta = fixMetaOf(id)
        if (meta) void criticLauncher.launch(meta.source)
      }}
      onOpenResult={handleConversationCardOpen}
      onOpenLocalFile={handleOpenLocalFile}
      projectDir={projectDir()}
    />
  )

  // index 传函数,由 For 按会话 id 比对:userMessages 每次更新都会产生新数组,直接传数值会让卡片整个销毁重建。
  // 修改卡片里有多段说明,重建时高度会变,进而触发虚拟列表反复卸载、挂载,按钮点不中
  const renderCriticCards = (index: () => number) => (
    <For each={criticIDsAfter(index())}>
      {(criticID) => fixSessionIDs().includes(criticID) ? renderFixCard(criticID) : (
        <CriticReviewCard
          sessionID={criticID}
          messageID={criticTurnMessageID(criticMessages(criticID))}
          mainSessionID={params.id}
          fileName={criticFileName(criticID)}
          state={criticStateOf(criticID)}
          status={sync.data.session_status[criticID] ?? { type: "idle" }}
          canRerun={
            !criticBusy() &&
            !!criticMetaOf(criticID)?.source &&
            !criticPageLockMessage(criticMetaOf(criticID)?.source)
          }
          rerunBlockedBy={criticPageLockMessage(criticMetaOf(criticID)?.source)}
          onStop={() => stopCriticReview(criticID)}
          onRetryLoad={() => {
            const sid = params.id
            if (sid) void loadCriticRecord(criticID, sid)
          }}
          onRerun={() => {
            const source = criticMetaOf(criticID)?.source
            if (source) void criticLauncher.launch(source)
          }}
          onOpenResult={handleConversationCardOpen}
          onOpenLocalFile={handleOpenLocalFile}
          projectDir={projectDir()}
        />
      )}
    </For>
  )

  createEffect(
    on(
      () => lastUserMessage()?.id,
      () => {
        const msg = lastUserMessage()
        if (!msg) return
        // 子会话消息(task prompt/压缩注入)不拨动输入框模型选择,只跟随主会话消息
        const sid = params.id
        if (!sid || (msg.sessionID ?? sid) !== sid) return
        syncSessionModel(local, msg as UserMessage)
        // Sync tab key so new conversations inherit this session's model.
        if ((msg as UserMessage).model?.providerID && (msg as UserMessage).model?.modelID) {
          local.model.set((msg as UserMessage).model, { recent: true })
        }
      },
    ),
  )

  const info = createMemo(() => (params.id ? sync.session.get(params.id) : undefined))
  // 当前会话的定时任务:run.session_id → task 映射(任务删除后按钮消失;与
  // 侧栏「定时任务」分区、insight 头部闹钟入口同一套数据)
  const { bySession: scheduleTaskBySession } = useScheduleSessions(() => sdk.directory || undefined)
  const scheduleTask = createMemo(() => (params.id ? scheduleTaskBySession().get(params.id) : undefined))
  function openScheduleTaskDialog() {
    const task = scheduleTask()
    if (!task) return
    tracker.interaction({ module: "design", name: "schedule-task-edit-open", extend: JSON.stringify({ entry: "header" }) })
    dialog.show(() => <ScheduleCreateDialog directory={sdk.directory} task={task} onSaved={() => {}} />)
  }
  const contextMetrics = createMemo(
    () => getSessionContextMetrics(params.id ? (sync.data.message[params.id] ?? []) : [], providers.all()).context,
  )
  const persistedCompactedContextEstimate = createMemo(() => {
    const context = contextMetrics()
    if (!params.id || !context?.message.summary) return
    const part = (sync.data.part[context.message.parentID] ?? []).find((item) => item.type === "compaction")
    if (
      !part ||
      part.estimated_tokens === undefined ||
      part.estimated_limit === undefined
    ) return
    const model = resolveContextEstimateModel(
      { providerID: part.estimated_provider_id, modelID: part.estimated_model_id },
      { providerID: context.message.providerID, modelID: context.message.modelID },
    )
    return {
      sessionID: params.id,
      tokens: part.estimated_tokens,
      limit: part.estimated_limit,
      providerID: model.providerID,
      modelID: model.modelID,
    }
  })
  const currentCompactedContextEstimate = createMemo(() => {
    const current = currentModel()
    const main = lastSessionUserMessage(sync.data.message, params.id)?.model
    const model = selectContextEstimateModel({
      selected: current && { providerID: current.provider.id, modelID: current.id },
      main,
      hasActiveChild:
        !!activePlanForCurrentSession() || !!(activePatternSessionId() && patternSubParentSessionId() === params.id),
    })
    const estimate = compactedContextEstimate()
    if (
      estimate?.sessionID === params.id &&
      isContextEstimateForMessage(estimate, contextMetrics()?.message.parentID) &&
      isContextEstimateForModel(estimate, model)
    ) return estimate
    const persisted = persistedCompactedContextEstimate()
    if (isContextEstimateForModel(persisted, model)) return persisted
  })
  const contextLimit = createMemo(() => {
    const estimate = currentCompactedContextEstimate()
    if (contextMetrics()?.message.summary && estimate) return estimate.limit
    if (currentModel()?.limit.input) return currentModel()!.limit.input!
    if (currentModel()?.limit.context) return currentModel()!.limit.context
    if (contextMetrics()?.limit) return contextMetrics()!.limit!
  })
  const contextTokens = createMemo(() => {
    const context = contextMetrics()
    if (!context) return 0
    if (context.message.summary) {
      const estimate = currentCompactedContextEstimate()
      if (estimate) return estimate.tokens
      return
    }
    return context.total
  })
  const contextUsage = createMemo(() => {
    const limit = contextLimit()
    const tokens = contextTokens()
    return limit && tokens !== undefined ? Math.round((tokens / limit) * 100) : undefined
  })
  const sessionStatus = createMemo((): SessionStatus => {
    const id = params.id
    if (!id) return { type: "idle" }
    return sync.data.session_status[id] ?? { type: "idle" }
  })

  const isBusy = createMemo(() => sessionStatus().type !== "idle")

  const childBusy = createMemo(() => {
    const planSid = activePlanForCurrentSession()
    if (planSid && sync.data.session_status[planSid]?.type === "busy") return true
    // 兜底:任一子会话(design/code/pattern)仍在跑(SSE 断连/竞态下的孤儿运行)视为忙碌,
    // 正常流程主会话 task await 已 busy,这里只补防御缺口
    for (const id of childSessionIDs()) {
      if (sync.data.session_status[id]?.type === "busy") return true
    }
    return false
  })

  // pattern 子 session 是否正在工作（agent 处理 [模块匹配] 请求期间）
  // 切换 session 后 patternBlockMatching 本地信号会被清零，
  // 但 agent 可能仍在运行，用 session_status 派生真实忙碌状态
  const patternChildBusy = createMemo(() => {
    const sid = activePatternSessionId()
    return !!sid && sync.data.session_status[sid]?.type === "busy"
  })

  const effectiveBusy = createMemo(() => isBusy() || childBusy() || patternBlockMatching() || patternChildBusy())
  // The composer sends to the active Design/Pattern child when one owns the
  // input; the queue dock and delivery receipts must address that same session.
  const composerTargetSessionID = createMemo(() => {
    const planID = activePlanForCurrentSession()
    if (planID) return planID
    const patternID = activePatternSessionId()
    if (patternID && patternSubParentSessionId() === params.id) return patternID
    return params.id ?? ""
  })
  // retry 也是生成中状态：InsightTurn 的 active 需接受 retry，否则重试等待期间
  // 阻塞提示/已执行时间/生成中卡片全部隐藏，模型长时间重试时用户得不到任何反馈
  const sessionActive = (status: SessionStatus | undefined) => status?.type === "busy" || status?.type === "retry"
  const contextCompactionDisabled = effectiveBusy

  async function executeSessionCommand(
    input: Parameters<typeof sdk.client.session.command>[0],
    options: { verify?: boolean } = {},
  ): Promise<SessionCommandOutcome> {
    const compact = input.command === "compact" || input.command === "summarize"
    const settleAmbiguous = async (): Promise<SessionCommandOutcome> => {
      if (!options.verify) {
        showOctoToast({
          title: `命令 /${input.command} 结果待确认`,
          description: "请刷新会话状态后再决定是否重试。",
          variant: "warn",
        })
        return "unknown"
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      const state = await verifyCommandState(
        { sessionID: input.sessionID, command: input.command ?? "", arguments: input.arguments },
        {
          plan: async (sessionID) =>
            projectionUnit<{ active?: boolean }>(
              await composition.projection(sessionID, "plan"),
              "plan",
            ),
          goal: (sessionID) => composition.goal(sessionID),
          permissions: async (sessionID) =>
            projectionUnit<{ currentValue?: string }>(
              await composition.projection(sessionID, "permissions"),
              "permissions",
            ),
        },
      )
      if (state === "accepted") {
        showOctoToast({ title: `命令 /${input.command} 已生效` })
        return "accepted"
      }
      showOctoToast({
        title: `命令 /${input.command} 结果待确认`,
        description: "请刷新会话状态后再决定是否重试。",
        variant: "warn",
      })
      return "unknown"
    }

    try {
      const request = sdk.client.session.command(input)
      const result = options.verify
        ? await Promise.race([
            request,
            new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 12_000)),
          ])
        : await request
      if (result === "timeout") return await settleAmbiguous()

      const interpretation = interpretSessionCommandResult(result)
      if (interpretation.outcome === "rejected") {
        showOctoToast({
          title: compact ? "上下文压缩失败" : `命令 /${input.command} 执行失败`,
          description: interpretation.error ?? "请稍后重试",
          variant: "error",
        })
        return "rejected"
      }
      if (interpretation.outcome === "unknown") return await settleAmbiguous()
      if (!compact) return "accepted"

      const info = interpretation.info
      if (info && info.summary === true && info.finish && !info.error) {
        showOctoToast({ title: "上下文压缩完成" })
        return "accepted"
      }
      // DSH's session/query acknowledges a slash command with { kind: "command" }
      // instead of the in-tree assistant message carrying info.summary. Do not
      // report an accepted DSH compaction as a failure.
      const runtimeSession = (sync.session.get(input.sessionID)?.slug ?? "").startsWith("dsh-")
      if (runtimeSession && info === undefined) {
        showOctoToast({ title: "上下文压缩请求已提交" })
        return "accepted"
      }
      showOctoToast({
        title: "上下文压缩失败",
        description: "请稍后重试",
        variant: "error",
      })
      return "rejected"
    } catch (error) {
      console.error(`[MakePage] command /${input.command} failed`, error)
      return await settleAmbiguous()
    }
  }

  function compactContext(sessionID: string) {
    if (!sessionID || contextCompactionDisabled()) return
    return executeSessionCommand({
      sessionID,
      command: "compact",
      arguments: "",
      agent: sync.data.session.find((session) => session.id === sessionID)?.agent ?? "octo_make",
      ...getCommandRequest(getModelRequest(activeModelKey() ?? undefined)),
    })
  }

  function confirmCompactContext(sessionID: string) {
    if (contextCompactionDisabled()) return
    dialog.show(() => (
      <Dialog title="压缩上下文" fit class="delete-dialog">
        <div class="flex flex-col gap-4">
          <span class="text-14-regular text-text-strong">
            当前上下文将压缩为摘要，以释放更多上下文空间。是否继续？
          </span>
          <div class="flex justify-end gap-2">
            <Button variant="ghost" size="large" class="delete-dialog-btn" onClick={() => dialog.close()}>
              取消
            </Button>
            <Button
              variant="primary"
              size="large"
              class="delete-dialog-btn delete-dialog-btn-primary"
              onClick={() => {
                dialog.close()
                void compactContext(sessionID)
              }}
            >
              确认压缩
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  // ── 会话进度条动画状态 ────────────────────────────────────
  const [timeoutDone, setTimeoutDone] = createSignal(true)
  const workingStatus = createMemo<"hidden" | "showing" | "hiding">((prev) => {
    if (effectiveBusy()) return "showing"
    if (prev === "showing" || !timeoutDone()) return "hiding"
    return "hidden"
  })
  createEffect(() => {
    if (workingStatus() !== "hiding") return
    setTimeoutDone(false)
    const id = setTimeout(() => setTimeoutDone(true), 260)
    onCleanup(() => clearTimeout(id))
  })

  const [bar, setBar] = createStore({ ms: 1800 })

  // ── 执行计时器 ────────────────────────────────────────────
  const [elapsedText, setElapsedText] = createSignal("")
  let elapsedTimer: ReturnType<typeof setInterval> | undefined
  createEffect(() => {
    if (effectiveBusy()) {
      const id = params.id
      if (id) {
        const findPending = (sid: string) =>
          [...((sync.data.message?.[sid] ?? []) as Message[])].reverse().find((m) => m.role === "assistant" && typeof m.time.completed !== "number")
        // 主会话优先;主会话无 pending assistant(子会话孤儿运行)时取活跃子会话的 pending
        const pending = findPending(id) ?? [...childSessionIDs()]
          .filter((cid) => sync.data.session_status[cid]?.type === "busy")
          .map(findPending)
          .find((m): m is Message => !!m)
        if (pending) {
          const start = pending.time.created
          const fmt = () => {
            const secs = Math.round((Date.now() - start) / 1000)
            const m = Math.floor(secs / 60)
            const s = secs % 60
            setElapsedText(m > 0 ? `${m}分${s}秒` : `${s}秒`)
          }
          fmt()
          elapsedTimer = setInterval(fmt, 1000)
        }
      }
    } else {
      if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = undefined }
      setElapsedText("")
    }
    onCleanup(() => { if (elapsedTimer) clearInterval(elapsedTimer) })
  })

  // ── 消息完整耗时追踪（从发送到对话框恢复可发送）────────────
  let lastBusyState = false
  createEffect(on(effectiveBusy, (busy) => {
    const id = params.id
    
    // 检测从 busy → idle 的转换
    if (lastBusyState && !busy && id) {
      // agent 一轮结束：刷新文件视图，让 iframe 重载拿到最新磁盘内容（no-store 保证 data.js 不命中缓存）
      setFilesRefreshKey(k => k + 1)
      // 评估回合结束：5s 轮询）
      harvestAssessmentReview()
      const timing = messageTimingMap.get(id)
      if (timing) {
        const elapsed = Date.now() - timing.startTime
        const date = new Date()
        const timeStr = date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '')
        const elapsedStr = `${(elapsed / 1000).toFixed(1)}s`
        
        // 使用记录的首次回复时间
        if (timing.firstTokenTime) {
          const ttft = (timing.firstTokenTime - timing.startTime) / 1000
          const ttftStr = `${ttft.toFixed(1)}s`
          octoLog(`[${timeStr}] ${timing.inputText}, 总耗时 ${elapsedStr}, 首次回复 ${ttftStr}`)
        } else {
          octoLog(`[${timeStr}] ${timing.inputText}, 总耗时 ${elapsedStr}`)
        }

        messageTimingMap.delete(id)
      }

      // 会话一轮回复完成（busy→idle）：生成 page 产物 zip（index.page.html → index.html）
      void triggerPageArtifactZip(tabStore.tabs(), sdk.directory || "", params.id)
    }
    
    lastBusyState = busy
  }, { defer: true }))

  // 检测当前 session 及子 session 中是否有正在执行的工具（pending/running）
  // 用于阻塞检测排除：工具执行期间不应显示"模型响应较慢"
  const hasRunningTool = createMemo(() => {
    const sid = params.id
    if (!sid) return false
    const sessions = [sid, ...childSessionIDs()]
    for (const id of sessions) {
      const messages = (sync.data.message?.[id] ?? []) as Message[]
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]
        if (msg.role === "user") break
        if (msg.role !== "assistant") continue
        const parts = (sync.data.part?.[msg.id] ?? []) as Array<Record<string, unknown>>
        for (const p of parts) {
          if (p.type !== "tool") continue
          const status = (p.state as Record<string, unknown> | undefined)?.status
          if (status === "running" || status === "pending") return true
        }
      }
    }
    return false
  })

  // 当前主轮次是否有待用户处理的权限请求/等待授权。阻塞计时与提示都要排除这段等待。
  // Track insertions into the initially empty permission store on first send.
  const pendingPermissions = createMemo(() => ({ ...sync.data.permission }))
  const permissionRequest = createMemo<PermissionRequest | undefined>(() => {
    return sessionPermissionRequest(sync.data.session, pendingPermissions(), params.id, (item) => {
      return !permission.autoResponds(item, sdk.directory)
    })
  })

  const permissionWaiting = createMemo<PermissionRequest | undefined>(() => {
    return sessionPermissionRequest(sync.data.session, pendingPermissions(), params.id, (item) => {
      return permission.waiting(item, sdk.directory)
    })
  })

  // ── 阻塞检测计时器 ────────────────────────────────────────────
  const [lastDeltaTime, setLastDeltaTime] = createSignal(Date.now())
  const [blockTime, setBlockTime] = createSignal(0)

  // The status event is the fast path; this snapshot check is the recovery
  // path for when an idle event is lost or an optimistic busy write outlives
  // its run. `/session/status` omits idle sessions, so an absent key is idle.
  let sessionStatusProbeInFlight = false
  const reconcileSessionStatus = async () => {
    if (sessionStatusProbeInFlight) return
    sessionStatusProbeInFlight = true
    const local = { ...sync.data.session_status }
    const deltaAtProbe = lastDeltaTime()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5_000)
    try {
      const result = await sdk.client.session.status({ directory: sdk.directory }, { signal: controller.signal })
      // A new delta means a new attempt started while the snapshot was in
      // flight; the old snapshot must not clear its busy state.
      if (lastDeltaTime() !== deltaAtProbe) return
      const server = result.data ?? {}
      let cleared = false
      for (const sessionID of staleBusySessionIDs({ local, server })) {
        sync.set("session_status", sessionID, { type: "idle" })
        cleared = true
      }
      if (!cleared) return
      setLastDeltaTime(Date.now())
      setBlockTime(0)
    } catch {
      // A failed probe leaves the existing state alone; the next tick retries.
    } finally {
      clearTimeout(timeout)
      sessionStatusProbeInFlight = false
    }
  }

  const TOOL_STALE_MS = 300_000
  const [toolStale, setToolStale] = createSignal(false)
  let lastToolActivityAt = Date.now()
  let blockTimer: ReturnType<typeof setInterval> | undefined
  createEffect(() => {
    const hasQuestion = sessionQuestionRequest(sync.data.session, sync.data.question, params.id)
    const hasPermission = !!permissionRequest() || !!permissionWaiting()
    const active = modelBlockTimerActive({
      busy: effectiveBusy(),
      waitingForQuestion: !!hasQuestion,
      waitingForPermission: hasPermission,
    })
    if (active) {
      setLastDeltaTime(Date.now())
      let lastStatusProbeAt = 0
      blockTimer = setInterval(() => {
        const childActive = [...childSessionIDs()].some((id) => sync.data.session_status[id]?.type === "busy")
        if (hasRunningTool() && (childActive || Date.now() - lastToolActivityAt <= TOOL_STALE_MS)) {
          setBlockTime(0)
          setToolStale(false)
          return
        }
        setToolStale(hasRunningTool())
        const blockedMs = Date.now() - lastDeltaTime()
        setBlockTime(modelBlockSeconds({ now: Date.now(), lastDeltaTime: lastDeltaTime() }))
        if (blockedMs >= 30_000 && Date.now() - lastStatusProbeAt >= 15_000) {
          lastStatusProbeAt = Date.now()
          void reconcileSessionStatus()
        }
      }, 1000)
    } else {
      if (blockTimer) { clearInterval(blockTimer); blockTimer = undefined }
      setLastDeltaTime(Date.now())
      setBlockTime(0)
      setToolStale(false)
    }
    onCleanup(() => { if (blockTimer) clearInterval(blockTimer) })
  })

  const [prompt, setPrompt] = createSignal("")
  const [composing, setComposing] = createSignal(false)
  const [sending, setSending] = createSignal(false)
  const [pendingTeamEnabled, setPendingTeamEnabled] = createSignal(false)
  createEffect(on(() => params.id, (id) => {
    if (id) setPendingTeamEnabled(false)
  }, { defer: true }))
  const hasContent = () => !!(params.id && userMessages().length > 0)
  const hasSessionView = () => !!params.id
  // During session transition, keep split layout to avoid flash (messages not yet loaded)
  const gridHasContent = () => hasSessionView() || !!(params.id && !sessionMessagesLoaded())
  const [attachments, setAttachments] = createSignal<Attachment[]>([])
  const [pluginToolSelection, setPluginToolSelection] = createSignal<PluginToolSelection | null>(null)
  const [workflowIntent, setWorkflowIntent] = createSignal<WorkflowIntent | null>(null)
  /** M11-0-12 / D-9: receipts started by this page must stop when the page unmounts. */
  const activeReceiptReconcilers = new Set<ReturnType<typeof createReceiptReconciler>>()
  const filesById = new Map<string, File>()
  const maxAttachments = () => attachments().length >= 5
  // onboarding 版本选择支持「不选择」后 product 可为 undefined:禁用产品资产库入口并给 hover 提示(与 Insight 同一套)
  const productAssetsDisabledReason = () =>
    !projectSelection()?.product?.id
      ? "请先选择关联产品的项目"
      : !getDesktopApi()?.writeFileBuffer || !getDesktopApi()?.movePendingUploadToSession
        ? "请在桌面端导入产品资产"
        : undefined
  const [isDragOver, setIsDragOver] = createSignal(false)

  // ── Slash Command Popover State ──
  const [slashState, setSlashState] = createSignal<{ query: string; cursor: number } | null>(null)
  const [slashIndex, setSlashIndex] = createSignal(0)
  let textareaRef!: HTMLTextAreaElement
  let proseMirrorRef1: { getText: () => string; getMentions: () => MentionAttrs[]; getDocJSON: () => any; clear: () => void; insertText: (text: string) => void; replaceSlashCommand: (text: string) => void; closeSlash: () => void; insertMention: (selection: MentionSelection) => void; removeMention: (selection: MentionSelection) => void; updateMentionPath: (id: string, path: string) => void; isAlive: () => boolean; replaceDoc: (json: any) => void; appendDoc: (json: any, prefix?: string) => void; closeMention: () => void; focus: () => void } | undefined
  let proseMirrorRef2: { getText: () => string; getMentions: () => MentionAttrs[]; getDocJSON: () => any; clear: () => void; insertText: (text: string) => void; replaceSlashCommand: (text: string) => void; closeSlash: () => void; insertMention: (selection: MentionSelection) => void; removeMention: (selection: MentionSelection) => void; updateMentionPath: (id: string, path: string) => void; isAlive: () => boolean; replaceDoc: (json: any) => void; appendDoc: (json: any, prefix?: string) => void; closeMention: () => void; focus: () => void } | undefined

  // ── Mention (@) Popover State ──
  const [mentionState, setMentionState] = createSignal<{ query: string; cursor: number } | null>(null)
  const [mentionSelections, setMentionSelections] = createSignal<MentionSelection[]>([])
  const [mentionIndex, setMentionIndex] = createSignal(0)
  const [filesRefreshKey, setFilesRefreshKey] = createSignal(0)

  // 防抖镜像:文件编辑/工具成功等事件在模型流式输出期间高频 bump filesRefreshKey,
  // 直接驱动 artifactFiles resource 会造成 recursive=true 全树扫描请求风暴,
  // 直接传给 ResultViewer 又会高频重载文件列表与所有已挂载的预览(HTML/SVG/文本)。
  // leading(立即) + trailing(收尾) 双沿:首次 bump 立即刷新,窗口内后续 bump 合并为一次收尾。
  const [artifactRefreshKey, setArtifactRefreshKey] = createSignal(0)
  let artifactRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let artifactRefreshLast = 0
  createEffect(on(filesRefreshKey, (k) => {
    const elapsed = Date.now() - artifactRefreshLast
    if (elapsed >= 300) {
      clearTimeout(artifactRefreshTimer); artifactRefreshTimer = undefined
      artifactRefreshLast = Date.now()
      setArtifactRefreshKey(k)
    } else {
      clearTimeout(artifactRefreshTimer)
      artifactRefreshTimer = setTimeout(() => {
        artifactRefreshLast = Date.now()
        setArtifactRefreshKey(filesRefreshKey())
      }, 300 - elapsed)
    }
  }))

  // Mention selections are now managed by ProseMirrorEditor's sync plugin

  // ── Artifact Files Resource (for @ mention) ──
  // 代码工作区:scope=project 的单一项目文件树 (只拉 generated,uploaded 恒为空——附件/资产也落项目根,
  // 自然包含在树里),列表与 session 无关 (key 不含 sessionId,切换会话不重拉,无 session 也可用);
  // 普通工作区:按 session 拉取 generated+uploaded (原行为)。
  // 这里是全仓库唯一 recursive=true 的调用方:@ 面板需要跨子目录搜索文件,因此必须递归;
  // 服务端已排除依赖/构建目录、限制深度与数量,并在截断时返回 truncated。
  const [artifactFiles] = createResource(
    () => ({
      sessionId: isProjectScope() ? undefined : params.id,
      scope: isProjectScope() ? ("project" as const) : undefined,
      url: globalSDK.url,
      directory: sdk.directory,
      refreshKey: artifactRefreshKey(),
      ready: resultViewerReady(),
    }),
    async ({ sessionId, scope, url, directory, ready }) => {
      if (!ready) return null
      if (!sessionId && !scope) return null
      try {
        if (scope) {
          const gen = await fetchArtifactList(url, directory ?? "", "", "generated", undefined, true, scope)
          return { generated: gen.files.filter(f => !f.isFolder), uploaded: [], truncated: gen.truncated === true }
        }
        const [gen, upl] = await Promise.all([
          fetchArtifactList(url, directory ?? "", sessionId ?? "", "generated", undefined, true),
          fetchArtifactList(url, directory ?? "", sessionId ?? "", "uploaded", undefined, true),
        ])
        return {
          generated: gen.files.filter(f => !f.isFolder),
          uploaded: upl.files.filter(f => !f.isFolder),
          truncated: gen.truncated === true || upl.truncated === true,
        }
      } catch {
        return null
      }
    },
  )

  const [artifactFilesMirror, setArtifactFilesMirror] = createSignal<ArtifactFiles | null>(null)
  createEffect(on(artifactFiles, (v) => setArtifactFilesMirror(v ?? null), { defer: true }))

  const mentionFiles = createMemo(() => {
    const state = mentionState()
    if (!state) return null
    const query = state.query.toLowerCase()
    const data = artifactFilesMirror()
    if (!data) return null
    
    const generated = data.generated.filter(f => !f.isFolder && f.name.toLowerCase().includes(query))
    const uploaded = data.uploaded.filter(f => !f.isFolder && f.name.toLowerCase().includes(query))
    
    if (generated.length === 0 && uploaded.length === 0) return null
    return { generated, uploaded }
  })

  function getUploadFileDirectory(relativePath: string): string {
    const withoutPrefix = relativePath.replace(/^upload-files\//, "")
    const lastSlash = withoutPrefix.lastIndexOf("/")
    if (lastSlash === -1) return ""
    return withoutPrefix.slice(0, lastSlash + 1)
  }

  // ── Mention popover click-outside ──
  createEffect(() => {
    const state = mentionState()
    if (!state) return
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (!target.closest(".mention-popover-container") && !target.closest(".make-model-risk-overlay")) {
        setMentionState(null)
      }
    }
    document.addEventListener("mousedown", handler)
    onCleanup(() => document.removeEventListener("mousedown", handler))
  })

  // ── Skills Config (from skill_config.json) ──
  const [skillConfig, setSkillConfig] = createSignal<SkillConfig>({})
  const [skillsLoading, setSkillsLoading] = createSignal(false)
  const [skillsLoaded, setSkillsLoaded] = createSignal(false)
  const [skillToolCalls, setSkillToolCalls] = createSignal<ToolCallInfo[]>([])
  const [pendingSkill, setPendingSkill] = createSignal<{ name: string; content: string } | null>(null)

  async function loadSkillConfig() {
    if (skillsLoading()) return
    setSkillsLoading(true)

    try {
      const api = (window as unknown as { api?: { getSkillConfig?: () => Promise<import("./components/skill-config-types").SkillConfig> } }).api
      const fullConfig = await api?.getSkillConfig?.()
      
      if (fullConfig) {
        setSkillConfig(fullConfig)
      } else {
        // Fallback: only load panel if full config failed
        const platformSkills = await loadSkillsFromPanel("octo_make")
        const customSkills = await loadSkillsFromPanel("common")
        
        setSkillConfig({
          panel: {
            octo_make: platformSkills,
            common: customSkills
          }
        })
      }
    } catch (err) {
      console.error("[MakePage] Failed to load skill config:", err)
    } finally {
      setSkillsLoading(false)
      setSkillsLoaded(true)
    }
  }
  
  // 组件挂载时预加载 skill 配置（含新建 session 视图 — autoInject 需要）
  createEffect(() => {
    if (!skillsLoaded()) {
      loadSkillConfig()
    }
  })

  // 自动注入技能 chip（panel.octo_make 中 autoInject: true 的技能）
  // 仅用于新建 session 对话框（编辑器为空时注入，每次编辑器挂载注入一次）
  const autoInjectMentions = createMemo(() => {
    const cfg = skillConfig()
    return (cfg.panel?.octo_make ?? [])
      .filter(s => s.autoInject === true && s.enable !== false)
      .map(s => ({ type: 'skill' as const, name: s.label, label: lookupDisplayName(cfg.skill, s.label) ?? s.label }))
  })

  // ── Design System Selector（新建 session 对话框，数据来自 skill_config.json 的 designSystemSkills）──
  // undefined = 用户未手动选择（跟随 selectedSkillName 默认值），null = 手动选择“不使用设计系统”
  const [designSystemChoice, setDesignSystemChoice] = createSignal<string | null | undefined>(undefined)
  const designSystemOptions = createMemo(() => {
    const seen = new Set<string>()
    return (skillConfig().designSystemSkills?.skillList ?? []).map(s => s.label).filter(label => {
      if (seen.has(label)) return false
      seen.add(label)
      return true
    })
  })
  const designSystemSelected = createMemo(() => {
    const choice = designSystemChoice()
    if (choice !== undefined) return choice
    const preset = skillConfig().designSystemSkills?.selectedSkillName
    return preset && designSystemOptions().includes(preset) ? preset : null
  })

  // 存量对话页展示：最近生效的设计系统 —— 注入发送的消息 text part 带 metadata.designSystem 标记
  // （创建会话首条 + 历史会话中途变化后的注入条目均写标记），倒序取最后一条带标记的用户消息；
  // 仅选择器路径写标记，手动 @ / 模型调用不会伪造。
  const sessionDesignSystem = createMemo(() => {
    const sid = params.id
    if (!sid) return null
    const users = sortMessages(
      ((sync.data.message?.[sid] ?? []) as Message[]).filter((m) => isVisibleUserMessage(m, sync.data.part[m.id])),
    )
    for (let i = users.length - 1; i >= 0; i--) {
      const parts = (sync.data.part?.[users[i].id] ?? []) as Array<{ type?: string; metadata?: { designSystem?: string } }>
      const marker = parts.find((p) => p.type === "text" && p.metadata?.designSystem)?.metadata?.designSystem
      if (marker) return marker
    }
    return null
  })

  // 历史会话内的设计系统选择（仅本会话生效，不写全局默认）：
  // choice: undefined = 跟随 sessionDesignSystem() 标记；null = 手动选"不使用设计系统"；string = 手动选技能名
  // pending: 值变化后待注入，下一次真正发送时消费（在 setSending 之后清，避免 busy/空文本提前 return 吞掉）
  const [dsSession, setDsSession] = createStore({ choice: undefined as string | null | undefined, pending: false })

  // 历史视图显示值：手动选择 > 会话标记
  const sessionDesignSystemEffective = createMemo(() => {
    const choice = dsSession.choice
    return choice !== undefined ? choice : sessionDesignSystem()
  })

  // 切换会话重置（会话 A → B、新建 → 会话均不携带旧状态）
  createEffect(on(() => params.id, () => setDsSession({ choice: undefined, pending: false }), { defer: true }))

  // ── Slash Command List ──
  interface SlashCommand {
    trigger: string
    title: string
    description?: string
    id: string
    source: "builtin" | "command" | "mcp" | "skill"
    definitionId?: string
    /** Text inserted in place of the trigger instead of the slash token. */
    insert?: string
  }

  // M15 T2.2: DSH plugin commands are not in the product's command table.
  // Fetch the live session's native command descriptors and add them as
  // source-unknown entries; names already owned by product commands win.
  const [dshCommands, { refetch: refetchDshCommands }] = createResource(
    () => params.id,
    async (sessionID) => {
      if (!sessionID) return []
      try {
        const result = await composition.sessionCommands(sessionID)
        return result.live ? (result.commands ?? []) : []
      } catch {
        return []
      }
    },
  )

  // C02: the workflow entry only exists while the session really lists the
  // DSH workflow tool. DSH 0.4 removed the family, so an unconditional entry
  // would inject a hidden intent part for a tool that is not mounted.
  const { available: workflowEntryAvailable, refetch: refetchWorkflowAvailability } =
    createWorkflowAvailability(
      () => params.id,
      (sessionID) => composition.sessionTools(sessionID),
    )

  /** The intent the composer may actually send; unavailable means "no intent". */
  const activeWorkflowIntent = () => (workflowEntryAvailable() ? workflowIntent() : null)

  createEffect(() => {
    if (!workflowEntryAvailable() && workflowIntent() !== null) setWorkflowIntent(null)
  })

  createEffect(() => {
    if (!params.id) return
    const controller = new AbortController()
    void composition
      .pluginEvents((event) => {
        if (event === "plugin-manager/changed") {
          void refetchDshCommands()
          void refetchWorkflowAvailability()
        }
      }, controller.signal)
      .catch(() => {})
    onCleanup(() => controller.abort())
  })

  const slashCommands = createMemo<SlashCommand[]>(() => {
    const list: SlashCommand[] = []

    // Builtin commands - TEMPORARILY HIDDEN (keep system configuration intact)
    // const builtinCommands = command.options.filter(opt => opt.slash)
    // for (const opt of builtinCommands) {
    //   list.push({
    //     trigger: opt.slash!,
    //     title: opt.title,
    //     description: opt.description,
    //     id: opt.id,
    //     source: "builtin",
    //   })
    // }

    // Commands from the current session's native command list. The SDK does
    // not expose a plugin definition id, so a "command" source stays unknown
    // instead of guessing a plugin owner.
    // `/` 菜单不再引用 skill（技能改走 @ 引用）；内置/配置 command 已由下方
    // 产品内置项提供，这里只保留 MCP prompt 这类外部命令，避免同名重复。
    const builtin = new Set(["goal", "plan", "compact", "workflow", "preview"])
    const customCommands = sync.data?.command ?? []
    for (const cmd of customCommands) {
      if (cmd.source !== "mcp" || builtin.has(cmd.name)) continue
      list.push({
        trigger: cmd.name,
        title: cmd.name,
        description: cmd.description,
        id: cmd.name,
        source: cmd.source ?? "command",
      })
    }

    // DSH slash entries: goal / plan / compact (same trio as the Web GUI menu)
    list.push(
      {
        trigger: "goal",
        title: language.t("prompt.slash.goal.title"),
        description: language.t("prompt.slash.goal.description"),
        id: "builtin.goal",
        source: "builtin",
      },
      {
        trigger: "plan",
        title: language.t("prompt.slash.plan.title"),
        description: language.t("prompt.slash.plan.description"),
        id: "builtin.plan",
        source: "builtin",
      },
      {
        trigger: "compact",
        title: language.t("prompt.slash.compact.title"),
        description: language.t("prompt.slash.compact.description"),
        id: "builtin.compact",
        source: "builtin",
      },
      // C02: no workflow tool in the session, no /workflow entry.
      ...(workflowEntryAvailable()
        ? ([
            {
              trigger: "workflow",
              title: language.t("prompt.workflow.title"),
              description: language.t("prompt.workflow.description"),
              id: "builtin.workflow",
              source: "builtin",
            },
          ] as SlashCommand[])
        : []),
    )

    // Builtin: /preview command
    list.push({
      trigger: "preview",
      title: "预览文件",
      description: "预览本地 HTML 文件或 URL",
      id: "builtin.preview",
      source: "builtin",
    })

    for (const command of dshCommands() ?? []) {
      if (list.some((item) => item.trigger === command.name)) continue
      list.push({
        trigger: command.name,
        title: command.name,
        description: command.description,
        id: `dsh.${command.name}`,
        source: "command",
        ...(command.definitionId === undefined ? {} : { definitionId: command.definitionId }),
      })
    }

    // Sort alphabetically
    list.sort((a, b) => a.trigger.localeCompare(b.trigger))
    return list
  })

  const filteredSlash = createMemo(() => {
    const query = slashState()?.query ?? ""
    if (!query) return slashCommands()

    const lowerQuery = query.toLowerCase()
    return slashCommands().filter(cmd =>
      (cmd.trigger?.toLowerCase() ?? "").includes(lowerQuery) ||
      (cmd.title?.toLowerCase() ?? "").includes(lowerQuery) ||
      (cmd.description?.toLowerCase() ?? "").includes(lowerQuery)
    )
  })

  // Slash 面板键盘导航：ProseMirror 的 keymap 会把 Enter 当成分段/发送，
  // 所以在 capture 阶段先接管 ↑↓ / Enter / Tab / Esc（与 Insight 面板一致）。
  createEffect(() => {
    if (!slashState()) return
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      const commands = filteredSlash()
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        const ref = hasSessionView() ? proseMirrorRef2 : proseMirrorRef1
        ref?.closeSlash?.()
        setSlashState(null)
        return
      }
      if (commands.length === 0) return
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault()
          event.stopPropagation()
          setSlashIndex((index) => Math.min(index + 1, commands.length - 1))
          return
        case "ArrowUp":
          event.preventDefault()
          event.stopPropagation()
          setSlashIndex((index) => Math.max(index - 1, 0))
          return
        case "Enter":
        case "Tab": {
          event.preventDefault()
          event.stopPropagation()
          const command = commands[Math.min(slashIndex(), commands.length - 1)]
          if (command) pickSlash(command)
          return
        }
      }
    }
    document.addEventListener("keydown", handler, true)
    onCleanup(() => document.removeEventListener("keydown", handler, true))
  })

  // Get active skills from panel.octo_make array
  const activeSkills = createMemo(() => {
    const config = skillConfig()
    const panelSkills = config.panel?.octo_make ?? []

    return panelSkills
      .filter(skill => skill.enable !== false)
      .map(skill => ({
        name: skill.label,
        description: skill.description ?? "",
        path: skill.path ?? `skill/${skill.label}/SKILL.md`
      }))
  })

  const PROMPT_KEY_PREFIX = "octo:make:prompt:"

  /**
   * M14 T3: a revert boundary must survive a reload or a session switch. It is
   * the only piece of the "continue from here in a new fork" state that used
   * to live solely in the component signal.
   */
  const loadForkBoundary = (sessionId: string | undefined) => loadStoredForkBoundary(localStorage, sessionId)
  const saveForkBoundary = (sessionId: string, messageID: string) =>
    saveStoredForkBoundary(localStorage, sessionId, messageID)
  const clearForkBoundary = (sessionId: string | undefined) => clearStoredForkBoundary(localStorage, sessionId)

  createEffect(on(() => params.id, (id) => {
    if (!id) return
    // 代码工作区:session 不隔离产物,不预建 .octo/<id>/ 空目录,避免遗留垃圾 session 目录
    if (isProjectScope()) return
    const dir = projectDir()
    const api = getDesktopApi()
    if (!dir || !api?.writeFileBuffer) return
    const sep = dir.includes("\\") ? "\\" : "/"
    const sessionInitPath = [dir, ".octo", id, ".gitkeep"].join(sep)
    const outputsInitPath = [dir, ".octo", id, "outputs", ".gitkeep"].join(sep)
    const buffer = new TextEncoder().encode("").buffer as ArrayBuffer
    api.writeFileBuffer(sessionInitPath, buffer)
      .catch((err) => console.warn("[MakePage] failed to ensure session dir", err))
    api.writeFileBuffer(outputsInitPath, buffer)
      .catch((err) => console.warn("[MakePage] failed to ensure outputs dir", err))
    // fastui 预览服务不再在进会话时预挂(SPEC-DES-004):skill 需要服务时向主进程投请求,
    // 用户点卡片时再当场取服务。后台跑着的对话用户未必点开过,按进会话来挂会漏。
  }))

  // 保存/加载 prompt 为 ProseMirror doc JSON（含 mention chip 完整 attrs）
  // 新建对话（无 sid）用固定 __draft__ key 持久化草稿
  function loadDocJSONFromStorage(sessionId: string | undefined): any {
    const key = PROMPT_KEY_PREFIX + (sessionId ?? "__draft__")
    const raw = localStorage.getItem(key)
    if (!raw) return undefined
    if (raw.startsWith("{")) {
      try { return JSON.parse(raw).doc } catch { return undefined }
    }
    // 旧字符串格式迁移
    return docJSONFromPlainText(raw)
  }
  function saveDocJSONToStorage(sessionId: string | undefined, docJSON: any) {
    const key = PROMPT_KEY_PREFIX + (sessionId ?? "__draft__")
    if (docJSON?.content?.length) {
      localStorage.setItem(key, JSON.stringify({ v: 2, doc: docJSON }))
    } else {
      localStorage.removeItem(key)
    }
  }

  // promptDoc: ProseMirror doc JSON，权威源（持久化用）
  const [promptDoc, setPromptDoc] = createSignal<any>(loadDocJSONFromStorage(params.id))
  let currentSessionIdForPrompt: string | undefined = params.id
  // doc 变化时立即保存到当前 session
  createEffect(on(promptDoc, (json) => {
    saveDocJSONToStorage(currentSessionIdForPrompt, json)
  }, { defer: true }))
  // 切换 session：加载新 doc + 让 editor 重建
  createEffect(on(() => params.id, (newId) => {
    currentSessionIdForPrompt = newId
    const json = loadDocJSONFromStorage(newId)
    setPromptDoc(json)
    requestAnimationFrame(() => {
      const ref = proseMirrorRef1?.isAlive() ? proseMirrorRef1 : (proseMirrorRef2?.isAlive() ? proseMirrorRef2 : undefined)
      if (ref) {
        ref.replaceDoc(json ?? { type: "doc", content: [{ type: "paragraph" }] })
      }
    })
  }, { defer: true }))
  function restoreComposerText(text: string) {
    const doc = docJSONFromPlainText(text)
    const ref = proseMirrorRef1?.isAlive() ? proseMirrorRef1 : (proseMirrorRef2?.isAlive() ? proseMirrorRef2 : undefined)
    if (ref) ref.replaceDoc(doc)
    else {
      setPrompt(text)
      setPromptDoc(doc)
    }
  }

  /**
   * M14 T2: restore a rejected command's complete composer draft (text and
   * mention chips) only when the user has not started a new message. The
   * attachments were not cleared for commands, so they stay in place.
   */
  function restoreSubmittedDraft(docJSON: any, mentions: MentionAttrs[]) {
    const ref = proseMirrorRef2?.isAlive() ? proseMirrorRef2 : (proseMirrorRef1?.isAlive() ? proseMirrorRef1 : undefined)
    const currentText = ref?.getText?.() ?? prompt()
    if (currentText.trim().length > 0) return false
    if (ref) ref.replaceDoc(docJSON)
    else setPromptDoc(docJSON)
    setMentionSelections(
      mentions.flatMap((sel): MentionSelection[] => {
        if (sel.type === "skill") return [{ type: "skill", name: sel.name, label: sel.label }]
        if (!sel.path) return []
        return [
          {
            type: "file",
            filename: sel.label || sel.name,
            path: sel.path,
            ...(sel.id ? { id: sel.id } : {}),
            ...(sel.type === "folder" ? { isFolder: true } : {}),
          },
        ]
      }),
    )
    return true
  }

  // ── 对话回退（回退到本轮对话前）──
  const [revertPanelID, setRevertPanelID] = createSignal<string | null>(null)
  const [pendingNewChatAttachments, setPendingNewChatAttachments] = createSignal<Attachment[] | null>(null)
  const [pendingForkBoundary, setPendingForkBoundary] = createSignal<{
    sessionID: string
    messageID: string
  } | null>(null)
  const [pendingSessionAttachments, setPendingSessionAttachments] = createSignal<{
    sessionID: string
    attachments: Attachment[]
  } | null>(null)

  createEffect(on(() => params.id, (id) => {
    if (id) return
    const pending = pendingNewChatAttachments()
    if (!pending) return
    setPendingNewChatAttachments(null)
    setAttachments(pending)
  }, { defer: true }))

  createEffect(on(() => params.id, (id) => {
    const pending = pendingSessionAttachments()
    if (pending && pending.sessionID === id) {
      setPendingSessionAttachments(null)
      setAttachments(pending.attachments)
    }
    setPendingForkBoundary(loadForkBoundary(id))
  }, { defer: true }))

  // The deferred effect above skips the first run; load a persisted boundary on
  // the initial mount too, so reloading a session does not lose it.
  createEffect(on(() => params.id, (id) => setPendingForkBoundary(loadForkBoundary(id))))

  async function forkBeforeMessage(sessionID: string, messageID: string): Promise<Session | undefined> {
    try {
      const result = await sdk.client.session.fork({
        sessionID,
        messageID,
        before: true,
        directory: sdk.directory,
      })
      return result.data as Session | undefined
    } catch (err) {
      showOctoToast({ title: "创建分支失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
      return undefined
    }
  }

  // chip 重建用的技能表：name = skillName（斜杠命令名），label = displayName（气泡里显示的 @label）
  const revertSkills = createMemo(() => revertSkillsFromConfig(skillConfig()))

  /** 回退公共执行段：server revert（消息移除 + .gitignore 外项目文件恢复）→ store 合并 →
   *  前端文件恢复/.history 清理 → 打开 tab 刷新。返回重建草稿；busy/回退失败返回 null。回退与重新生成共用。 */
  async function executeRevert(msg: Message): Promise<RevertDraft | null> {
    const sid = params.id
    if (!sid || effectiveBusy()) return null
    const draft = buildRevertDraft((sync.data.part[msg.id] ?? []) as RevertDraftPart[], revertSkills())

    const cutoff = (msg as UserMessage).time?.created ?? Date.now()
    const mainMsgs = (sync.data.message?.[sid] ?? []) as Message[]
    const currentRevertID = sync.session.get(sid)?.revert?.messageID
    const liveMsgs = currentRevertID ? mainMsgs.filter((m) => m.id < currentRevertID) : mainMsgs
    const startIdx = liveMsgs.findIndex((m) => m.id === msg.id)
    const normalizePath = (p: string) => p.replace(/\\/g, "/")
    const involved = new Set<string>()
    // 路径 → 合并消息(主+子会话)里最早一次 write/edit 的证据:回退轮次内
    // write 新建(metadata.exists===false)的文件没有 .history 版本,兜底删除用
    const writeEvidence = new Map<string, WriteEvidence>()
    for (const m of liveMsgs) {
      recordWriteEvidence((sync.data.part[m.id] ?? []) as RevertDraftPart[], m.id, writeEvidence)
    }
    for (let i = startIdx; i < liveMsgs.length; i++) {
      for (const filePath of collectRevertedFiles(
        (sync.data.part[liveMsgs[i]?.id] ?? []) as RevertDraftPart[],
        { sessionId: sid, projectDir: projectDir(), kind: workspaceKind() },
      )) {
        involved.add(normalizePath(filePath))
      }
    }
    // 子任务子会话(octo_design/octo_code 等)回退点之后落盘的文件:write/edit 路径存在
    // 子会话 parts、<artifact> 产物由前端 autoSave 归档到主会话产物目录(mainSessionID
    // 归属),只扫主会话消息会漏掉,子任务文件回退后在文件管理器中残留
    for (const childId of childSessionIDs()) {
      const childMsgs = (sync.data.message?.[childId] ?? []) as Message[]
      const liveChildMsgs = currentRevertID ? childMsgs.filter((m) => m.id < currentRevertID) : childMsgs
      for (const m of liveChildMsgs) {
        recordWriteEvidence((sync.data.part[m.id] ?? []) as RevertDraftPart[], m.id, writeEvidence)
        if (m.id <= msg.id) continue
        for (const filePath of collectRevertedFiles(
          (sync.data.part[m.id] ?? []) as RevertDraftPart[],
          { sessionId: sid, projectDir: projectDir(), kind: workspaceKind() },
        )) {
          involved.add(normalizePath(filePath))
        }
      }
    }

    let revertResult: Awaited<ReturnType<typeof sdk.client.session.revert>>
    try {
      revertResult = await sdk.client.session.revert({
        sessionID: sid,
        messageID: msg.id,
        directory: sdk.directory,
      })
    } catch (err) {
      showOctoToast({ title: "回退失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
      return null
    }
    tracker.interaction({ module: "design", name: "revert-message" })
    if (revertResult.data) {
      sync.set(
        produce((draftState) => {
          const i = draftState.session.findIndex((s) => s.id === sid)
          if (i !== -1) draftState.session[i] = revertResult.data
        }),
      )
    }

    const api = getDesktopApi()
    if (api?.readFileBuffer) {
      // 本次回退实际删除的文件(.history 全版本在回退点后 → restore 删除 + 无版本兜底删除),完成后统一 toast 反馈
      const deletedFiles: string[] = []
      // 恢复失败的文件不能进 removeVersionsAfter——版本历史是唯一恢复来源,清了就永久丢失
      const restoreFailed = new Set<string>()
      // 产物在 .octo/{sid}/outputs（项目 .gitignore 内），服务端 snapshot/patch 不追踪 →
      // revert 拿不到 patch，文件内容必须由前端用 .history 版本自己恢复/删除
      for (const filePath of involved) {
        try {
          const realTab = tabStore.tabs().find((t) => t.filePath && normalizePath(t.filePath) === filePath)
          let outcome: "restored" | "deleted" | "none"
          if (realTab) {
            outcome = await historyController.restoreFilesBefore(realTab, cutoff)
          } else {
            const buffer = await api.readFileBuffer(filePath)
            const fileName = filePath.split(/[/\\]/).pop() ?? filePath
            const pseudoTab: ResultTab = {
              id: `revert-${filePath}`,
              title: fileName,
              type: "html",
              subtype: extractSubtypeFromFilename(fileName),
              content: buffer ? new TextDecoder().decode(buffer) : "",
              filePath,
              createdAt: new Date(),
            }
            outcome = await historyController.restoreFilesBefore(pseudoTab, cutoff)
          }
          if (outcome !== "none") {
            if (outcome === "deleted") deletedFiles.push(filePath)
            continue
          }
          // 兜底删除:子代理 write 工具服务端直接落盘的文件(非 git 项目拿不到
          // patch,没开过 tab 也没有 .history 版本)零版本时上面的恢复是 no-op。
          // write part 的 metadata.exists 记录写入时文件是否已存在:该路径最早的
          // 写在回退点之后且写入时不存在 → 文件是回退轮次新建的,直接删除;
          // 之前已存在的文件保持不动(无恢复来源,与既有行为一致)。
          const evidence = writeEvidence.get(filePath)
          if (evidence && evidence.existed === false && evidence.msgId > msg.id && api.deleteFile) {
            await api.deleteFile(filePath)
            deletedFiles.push(filePath)
          }
        } catch (error) {
          console.warn("[octo:make] revert file restore failed", filePath, error)
          restoreFailed.add(filePath)
          showOctoToast({
            title: "产物回退失败",
            description: `${filePath} — ${error instanceof Error ? error.message : String(error)}`,
            variant: "error",
          })
        }
      }
      for (const filePath of involved) {
        if (restoreFailed.has(filePath)) continue
        try {
          await historyController.removeVersionsAfter({ filePath }, cutoff)
          for (const openTab of [...tabStore.tabs()]) {
            if (!openTab.filePath || normalizePath(openTab.filePath) !== filePath) continue
            const buffer = await api.readFileBuffer(openTab.filePath)
            if (!buffer) {
              // 末尾的删除汇总 toast 已覆盖该文件时不再逐 tab 重复提示
              if (!deletedFiles.includes(filePath)) {
                showOctoToast({ title: "该页面已随回退删除", description: openTab.title })
              }
              handleCloseTab(openTab.id)
              continue
            }
            tabStore.updateTabContent(openTab.id, new TextDecoder().decode(buffer))
          }
        } catch (error) {
          console.warn("[octo:make] revert file refresh failed", filePath, error)
        }
      }
      setFilesRefreshKey((k) => k + 1)
      const activeTab = tabStore.tabs().find((tab) => tab.id === tabStore.activeId())
      if (activeTab?.filePath && involved.has(normalizePath(activeTab.filePath))) {
        await historyController.loadVersions(activeTab).catch((error) => {
          console.warn("[octo:make] revert history refresh failed", activeTab.filePath, error)
        })
      }
      if (deletedFiles.length > 0) {
        const names = deletedFiles.map((p) => p.split(/[/\\]/).pop() ?? p)
        const description =
          names.length > 5 ? `${names.slice(0, 5).join("、")} 等 ${names.length} 个文件` : names.join("、")
        showOctoToast({ title: `已删除 ${deletedFiles.length} 个文件`, description })
      }
    }

    return draft
  }

  /** Explicit file rollback: restores messages and files. Kept separate from continue-from-here. */
  async function handleRevertToMessage(msg: Message) {
    const sid = params.id
    if (!sid || effectiveBusy()) return

    const isFirst = userMessages()[0]?.id === msg.id

    if (isFirst) {
      const draft = await executeRevert(msg)
      if (!draft) return
      tracker.interaction({ module: "design", name: "revert-session-restart" })
      // M14 T3: reverting to before the first message continues in a new chat
      // but must not delete the source session or its history. Only an explicit
      // delete action may do that.
      clearForkBoundary(sid)
      if (layout.lastSessionPerTab.make(sdk.directory) === sid) layout.lastSessionPerTab.setMake(sdk.directory, "")
      saveDocJSONToStorage(undefined, draft.docJSON)
      setPendingNewChatAttachments(draft.attachments.length > 0 ? draft.attachments : null)
      setRevertPanelID(null)
      navigate("/make", { replace: true })
      showOctoToast({ title: "已回退，消息已恢复到输入框；原会话保留" })
      // 兜底：rAF 时序上晚于路由切换提交的全部 effect（含 :733 清空附件与上面的 pending effect），
      // pending effect 因任何时序问题未消费时由此直接应用；两者幂等（都先置 null 再应用，先到先得）
      requestAnimationFrame(() => {
        const pending = pendingNewChatAttachments()
        if (params.id) return
        if (!pending) return
        setPendingNewChatAttachments(null)
        setAttachments(pending)
      })
      return
    }

    const draft = await executeRevert(msg)
    if (!draft) return

    const runtimeSession = (sync.session.get(sid)?.slug ?? "").startsWith("dsh-")
    if (runtimeSession) {
      setPendingForkBoundary({ sessionID: sid, messageID: msg.id })
      saveForkBoundary(sid, msg.id)
    } else {
      clearForkBoundary(sid)
    }

    const ref = proseMirrorRef2?.isAlive() ? proseMirrorRef2 : (proseMirrorRef1?.isAlive() ? proseMirrorRef1 : undefined)
    if (ref) ref.replaceDoc(draft.docJSON)
    else setPromptDoc(draft.docJSON)
    setAttachments(draft.attachments)
    setRevertPanelID(null)
    showOctoToast({
      title: "已回退到此消息之前，消息已恢复到输入框",
      ...(runtimeSession ? { description: "下次发送会在新的分支会话中继续，原会话保留" } : {}),
    })
  }

  /**
   * M15 T4: continue from here builds a draft and a fork boundary only. It does
   * not call executeRevert, delete messages, or restore files. The source
   * session, its versions, and its attachments stay untouched.
   */
  async function handleContinueFromMessage(msg: Message) {
    const sid = params.id
    if (!sid || effectiveBusy()) return
    const draft = buildRevertDraft((sync.data.part[msg.id] ?? []) as RevertDraftPart[], revertSkills())
    const isFirst = userMessages()[0]?.id === msg.id
    if (isFirst) {
      clearForkBoundary(sid)
      if (layout.lastSessionPerTab.make(sdk.directory) === sid) layout.lastSessionPerTab.setMake(sdk.directory, "")
      saveDocJSONToStorage(undefined, draft.docJSON)
      setPendingNewChatAttachments(draft.attachments.length > 0 ? draft.attachments : null)
      setRevertPanelID(null)
      navigate("/make", { replace: true })
      showOctoToast({ title: "已构造分支草稿；原会话、文件和版本保持不变" })
      requestAnimationFrame(() => {
        const pending = pendingNewChatAttachments()
        if (params.id) return
        if (!pending) return
        setPendingNewChatAttachments(null)
        setAttachments(pending)
      })
      return
    }

    const runtimeSession = (sync.session.get(sid)?.slug ?? "").startsWith("dsh-")
    if (runtimeSession) {
      setPendingForkBoundary({ sessionID: sid, messageID: msg.id })
      saveForkBoundary(sid, msg.id)
    } else {
      clearForkBoundary(sid)
    }
    const ref = proseMirrorRef2?.isAlive() ? proseMirrorRef2 : (proseMirrorRef1?.isAlive() ? proseMirrorRef1 : undefined)
    if (ref) ref.replaceDoc(draft.docJSON)
    else setPromptDoc(draft.docJSON)
    setAttachments(draft.attachments)
    setRevertPanelID(null)
    showOctoToast({
      title: "已构造分支草稿；原会话、文件和版本保持不变",
      ...(runtimeSession ? { description: "发送后会在新的分支会话中继续" } : {}),
    })
  }


  async function handleRegenerateMessage(msg: Message) {
    const sid = params.id
    if (!sid || effectiveBusy() || sending()) return

    // 预构建草稿（纯函数）用于校验：附件-only 无文本的消息无法经 sendMessage 重发
    const draft0 = buildRevertDraft((sync.data.part[msg.id] ?? []) as RevertDraftPart[], revertSkills())
    const text = getDocTextWithMentions(docFromJSON(draft0.docJSON))
    if (!text.trim()) {
      showOctoToast({ title: "该消息没有文本内容，无法重新生成", variant: "warn" })
      return
    }

    const original = (msg as UserMessage).model
    const originalAvailable = !!original?.providerID && !!original?.modelID
      && providers.all().some((p) => p.id === original!.providerID && !!p.models?.[original!.modelID])
    if (!originalAvailable) {
      showOctoToast({
        title: "原消息的模型已不可用",
        description: `将使用当前选择的模型重新生成`,
      })
      // 回退当前选择：图片附件需多模态模型，与手动发送一致自动切换
      if (draft0.attachments.some((a) => a.mime?.startsWith("image/")) && !ensureMultimodalModel()) {
        showOctoToast({ title: "当前模型不支持图像输入", description: "请手动切换到支持多模态的模型后重试", variant: "error" })
        return
      }
    }
    const modelKey = originalAvailable && original
      ? {
          providerID: original.providerID,
          modelID: original.modelID,
          variant: original.variant,
          autoCandidates: activeModelKey()?.autoCandidates,
        }
      : activeModelKey()
    if (!modelKey) {
      showOctoToast({ title: "请先选择模型", variant: "warn" })
      return
    }

    setSending(true)
    try {
      // M14 T5: regenerate from a fork before this user message. The source
      // session, its files and its version history stay untouched; only the
      // new branch replays the instruction.
      const fork = await forkBeforeMessage(sid, msg.id)
      if (!fork) {
        const ref = proseMirrorRef2?.isAlive() ? proseMirrorRef2 : (proseMirrorRef1?.isAlive() ? proseMirrorRef1 : undefined)
        if (ref) ref.replaceDoc(draft0.docJSON)
        else setPromptDoc(draft0.docJSON)
        setAttachments(draft0.attachments)
        return
      }
      tracker.interaction({ module: "design", name: "regenerate-message" })
      const mentions = extractMentionsFromDoc(docFromJSON(draft0.docJSON))
      const ok = await sendMessage(fork.id, text, modelKey, mentions, undefined, draft0.attachments, fork.id, draft0.docJSON)
      if (!ok) {
        // The branch exists but the replay was rejected. Keep the message and
        // attachments in that branch's composer instead of dropping the draft.
        saveDocJSONToStorage(fork.id, draft0.docJSON)
        setPendingSessionAttachments({ sessionID: fork.id, attachments: draft0.attachments })
      }
      navigate(`/make/${fork.id}`)
    } finally {
      setSending(false)
    }
  }

  // 在新对话中继续(fork 分支):以该回复所属 turn 为分支点,服务端复制「会话树」到新会话并跳转。
  // 截止线 = 合并时间线(主+子会话按时间排序)中该轮之后的下一条可见 user 消息 id(排他,
  // 服务端同一根线切主会话与全部子会话);最后一轮不传 → 全量复制。
  const [branchPending, setBranchPending] = createSignal(false)
  async function handleBranchToMessage(msg: Message) {
    const sid = params.id
    if (!sid || branchPending()) return
    setBranchPending(true)
    try {
      // 截止线 = 下一轮「主会话」的 user 消息
      const list = userMessages().filter((m) => (m.sessionID ?? sid) === sid)
      const idx = list.findIndex((m) => m.id === msg.id)
      const cutoff = idx >= 0 ? list[idx + 1]?.id : undefined
      const result = await sdk.client.session.fork({
        sessionID: sid,
        messageID: cutoff,
        title: `分支·${sessionDisplayTitle(sid)}`,
        directory: sdk.directory,
      })
      if (!result.data) {
        showOctoToast({ title: "创建分支失败", description: "请稍后重试", variant: "error" })
        return
      }
      tracker.interaction({ module: "design", name: "branch-message" })
      navigate(`/make/${result.data.id}`)
    } catch (err) {
      showOctoToast({ title: "创建分支失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
    } finally {
      setBranchPending(false)
    }
  }

  /** 源会话页面级缓存:trimSessions 只保留最新 N 个根会话,最旧的源会话会被反复逐出
   *  store(写回的条目也会被下一次重裁剪再逐出)—— 懒加载结果缓存到这里兜底,
   *  每 from 只发一次 HTTP 请求,不受裁剪影响。null = 服务端确认已删除。
   *  ★ 必须声明在 forkedFromMarker 之前:该 memo 的函数体引用本 store,组件 setup
   *  期间求值(fork 源会话 + 消息已缓存的恢复场景)会先于下方声明执行 → TDZ
   *  ReferenceError(错误还会延迟到滚动交互时才在控制台显形)。组件体内
   *  createMemo/createEffect 引用后文 const 是潜伏炸弹,声明必须前置。 */
  const [forkedSourceCache, setForkedSourceCache] = createStore<Record<string, Session | null>>({})
  createEffect(() => {
    const marker = forkedFromMarker()
    if (!marker || marker.source || marker.deleted) return
    if (marker.from in forkedSourceCache) return
    const from = marker.from
    void sdk.client.session
      .get({ sessionID: from, directory: sdk.directory })
      .then((result) => setForkedSourceCache(from, result.data ?? null))
      .catch(() => setForkedSourceCache(from, null))
  })

  /** 「接续自」分割线定位:fork 复制的消息保留原始创建时间(必然早于分支会话创建时间),
   *  分支里新发的消息晚于它 —— 以此算出 fork 内容的末尾 turn 下标,分割线钉在该处。 */
  const forkedFromMarker = createMemo(() => {
    const sid = params.id
    if (!sid) return undefined
    const current = sync.session.get(sid)
    if (!current?.forkedFrom) return undefined
    const sessionCreated = current.time?.created ?? 0
    let count = 0
    for (const m of userMessages()) {
      if ((m.time?.created ?? 0) < sessionCreated) count++
      else break
    }
    if (count === 0) return undefined
    return {
      afterIndex: count - 1,
      from: current.forkedFrom,
      source: sync.session.get(current.forkedFrom) ?? forkedSourceCache[current.forkedFrom] ?? undefined,
      deleted: !!sync.data.deleted?.[current.forkedFrom] || forkedSourceCache[current.forkedFrom] === null,
    }
  })

  /** 「接续自」分割线:fork 历史的底部(复制内容与新对话之间),水平居中,点击标题跳回来源会话。
   * onClick 在点击时才读,永远拿当前值。 */
  const ForkedFromMarker = () => {
    const m = () => forkedFromMarker()
    return (
      <div class="flex items-center justify-center" style={{ margin: "26px 0" }}>
        <img src={branchIcon} width={16} height={16} alt="" />
        <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0,0,0,0.6)", margin: "0 6px" }}>接续自</span>
        <Show
          when={m()?.source && !m()?.deleted}
          fallback={<span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0,0,0,0.6)" }}>已删除的对话</span>}
        >
          <button
            type="button"
            class="cursor-pointer"
            title={m()?.source ? sessionTitle(m()?.source?.title) ?? "New session" : undefined}
            style={{
              background: "transparent",
              border: "none",
              padding: "0",
              "font-size": "14px",
              "line-height": "22px",
              color: "rgba(10,89,247,1)",
              // 标题上限:对话列最小宽 332 − 图标/「接续自」文案约 70px → 240px,
              // 超出省略;hover 时 title 属性显示完整标题
              "max-width": "240px",
              overflow: "hidden",
              "text-overflow": "ellipsis",
              "white-space": "nowrap",
            }}
            onClick={() => navigate(`/make/${m()!.from}`)}
          >
            {m()?.source ? sessionTitle(m()?.source?.title) ?? "New session" : ""}
          </button>
        </Show>
      </div>
    )
  }

  // ── P1: 轮次时间线虚拟化 ──
  // 行模型:用户消息轮次 + fork「接续自」分割线平铺为单一行数组,喂给 virtua Virtualizer。
  // DOM 只挂可见 ±overscan 轮次,切换 session 成本与历史长度无关。
  type TimelineTurnRow = { kind: "turn"; key: string; msg: Message }
  type TimelineRow = TimelineTurnRow | { kind: "fork-marker"; key: string }

  const turnRowCache = new WeakMap<Message, TimelineTurnRow>()
  const timelineRows = createMemo(() => {
    const msgs = userMessages()
    const marker = forkedFromMarker()
    const rows: TimelineRow[] = []
    for (let i = 0; i < msgs.length; i++) {
      const msg = msgs[i]
      let row = turnRowCache.get(msg)
      if (row === undefined) {
        row = { kind: "turn", key: `t:${msg.id}`, msg }
        turnRowCache.set(msg, row)
      }
      rows.push(row)
      if (marker && i === marker.afterIndex) rows.push({ kind: "fork-marker", key: `fm:${marker.afterIndex}` })
    }
    return rows
  })
  // 虚拟列表只挂可见行；用户展开主详情的轮次滚动离屏时保持挂载，回来不丢展开状态。
  const { rows: expandedTurnRows, setTurnExpanded } = createExpandedTurnRows(() => params.id)
  const keepMountedRows = createMemo(() =>
    keepMountedRowIndices(timelineRows(), expandedTurnRows()),
  )
  let timelineVirtualizer: VirtualizerHandle | undefined


  const focusMode = layout.focusMode.get
  const hideChat = () => focusMode()
  const showDivider = () => gridHasContent() && !hideChat() && !ml.rightCollapsed() && !ml.rightManuallyHidden()

  let gridEl: HTMLDivElement | undefined

  function handleDividerMouseDown(e: MouseEvent) {
    e.preventDefault()
    if (!gridEl) return
    const rect = gridEl.getBoundingClientRect()
    const free = rect.width
    if (free <= 0) return
    const overlay = document.createElement("div")
    overlay.style.cssText = "position:fixed;inset:0;z-index:9999;cursor:col-resize;background:transparent;"
    document.body.appendChild(overlay)
    const onMove = (ev: MouseEvent) => ml.setCRatio((ev.clientX - rect.left) / free)
    const onUp = () => {
      overlay.remove()
      overlay.removeEventListener("mousemove", onMove)
      overlay.removeEventListener("mouseup", onUp)
    }
    overlay.addEventListener("mousemove", onMove)
    overlay.addEventListener("mouseup", onUp)
  }

  // tab 结构变更时按当前 session 持久化,切换切回/刷新/跨页面(Make→Insight→Make)返回后恢复。
  // 空列表跳过:reset()/restoreTabs() 不触发 onPersist,但防御 activate 等空态调用误覆盖存档;
  // "用户关闭全部 tab"的空态由 handleCloseTab 显式保存。
  const tabStore = createTabStore({
    onPersist: () => persistTabsFor(params.id),
  })
  const snapshotStore = createSnapshotStore(() => params.id)
  const [showVersionPanel, setShowVersionPanel] = createSignal(false)
  const [snapshotList, setSnapshotList] = createSignal<import("./utils/snapshot-store").ArtifactSnapshot[]>([])
  const [snapshotVersion, setSnapshotVersion] = createSignal(0)
  const [versionList, setVersionList] = createSignal<VersionEntry[]>([])
  const [currentVersionId, setCurrentVersionId] = createSignal<string | null>(null)
  const [resultViewMode, setResultViewMode] = createSignal<"tabs" | "files" | "plan">("files")
  const [fileDropDivider, setFileDropDivider] = createSignal<HTMLDivElement>()

  createEffect(on(() => resultViewMode(), (mode) => {
    if (mode !== "tabs") layout.focusMode.set(false)
  }, { defer: true }))

  const historyController = createHistoryController({
    setVersionList: (updater) => setVersionList(updater),
    setCurrentVersionId: (updater) => setCurrentVersionId(updater),
    updateTabContent: (id, content) => tabStore.updateTabContent(id, content),
    setFilesRefreshKey: (updater) => setFilesRefreshKey(updater),
    isActiveTab: (id) => tabStore.activeId() === id,
    isUserActionPending: () => userActionPending,
  })


  function isOutputsWriteTool(toolName: string, filePath: string, sessionID: string): boolean {
    const lower = toolName.toLowerCase()
    if (!lower.includes("write") && !lower.includes("edit")) return false
    if (isCriticPath(filePath)) return false
    return filePath.replace(/\\/g, "/").includes(`.octo/${sessionID}/outputs/`)
  }

  // 归档写谓词本体在 archive-core（纯函数——Runner 跨页链共用）；此处组件内薄壳
  // 注入 projectDir()/isProjectScope()（原判定逻辑不变，见 archive-core 注释）
  function isCodeHtmlArtifactWrite(toolName: string, filePath: string): boolean {
    return archivableCodeWrite(toolName, filePath, projectDir(), isProjectScope())
  }

  function isArtifactFolderHtmlWrite(toolName: string, filePath: string): boolean {
    return archivableFolderWrite(toolName, filePath, isProjectScope())
  }

  /** 归档累积统一判定。评审与修改产生的文件(.critic/、.critic-*)不是产物:不自动打开、不上传云端 */
  function isArchivableHtmlWrite(toolName: string, filePath: string): boolean {
    if (isCriticPath(filePath)) return false
    return isCodeHtmlArtifactWrite(toolName, filePath) || isArtifactFolderHtmlWrite(toolName, filePath)
  }

  function pseudoHistoryTab(filePath: string): ResultTab {
    const fileName = filePath.split(/[/\\]/).pop() ?? filePath
    return {
      id: `history-${filePath}`,
      title: fileName,
      type: "html",
      subtype: extractSubtypeFromFilename(fileName),
      content: "",
      filePath,
      createdAt: new Date(),
    }
  }

  /** artifact 落盘 / 工具写前基线 → init（原始版本；已有历史则 controller 内部跳过） */
  function recordArtifactInit(filePath: string) {
    void historyController.recordInitIfNeeded(pseudoHistoryTab(filePath))
  }



  /** 归档标题来源会话：沿 sync.session.get(sid)?.parentID 向上找根主会话——
    */
  const archiveRootSid = (sid: string): string => {
    let current = sid
    for (let depth = 0; depth < 5; depth++) {
      const parentID = sync.session.get(current)?.parentID
      if (!parentID) break
      current = parentID
    }
    return current
  }

  // 同目录下后台运行的 Insight 会话自行处理归档和提问，避免再以 Design 身份发送。
  function outsideInsight(sid: string, run: () => void) {
    if (!isAssistantServiceRunning()) return
    const root = sync.session.get(archiveRootSid(sid))
    if (root && !root.parentID) {
      if (root.agent !== INSIGHT_AGENT) run()
      return
    }
    void assistantRootSession(sid, async (sessionID) =>
      sync.session.get(sessionID) ?? (await sdk.client.session.get({ sessionID })).data,
    ).then((session) => {
      if (session && session.agent !== INSIGHT_AGENT && isAssistantServiceRunning()) run()
    }).catch((err) => console.warn("[assistant] 无法确认会话归属", err))
  }

  /** 会话展示标题*/
  const sessionDisplayTitle = (sid: string) => sessionTitle(sync.session.get(sid)?.title) ?? "New session"

  // 归档结果上报 + 轮询终态处理已抽取 archive-core（reportAutoArchiveResult /
  // handleArchiveTerminal 经 import 别名引入——A/E 链、B/C 管线与挂载恢复共用）。

  function handleFastuiNotification(sessionID: string, key: string) {
    const log = (stage: string) => octoInfo("[Design 交付通知]", key, stage)
    if (!fastuiNotification.enabled()) return log("07 跳过：推送已关闭")
    if (fastuiNotificationReported.has(key)) return log("07 跳过：本轮已提交")
    if (fastuiNotificationsInFlight.has(key)) return log("07 跳过：本轮正在发送")
    log("07 去重通过")
    fastuiNotificationsInFlight.add(key)
    void (async () => {
      try {
        const sessionTitle = sessionDisplayTitle(archiveRootSid(sessionID))
        const result = await sendFastuiDeliveryNotification(sessionTitle, log)
        if (!result.success) {
          octoWarn("[Design 交付通知]", key, "12 通知失败，详情见页面提示")
          showOctoToast({ title: "交付通知推送失败", description: redactDeliveryError(result.message) })
          return
        }
        fastuiNotificationReported.add(key)
        log("12 服务端已受理，本轮已记录")
        showOctoToast({ title: "交付通知已提交", description: "代码交付完成" })
      } catch (error) {
        octoWarn("[Design 交付通知]", key, "12 通知流程异常，详情见页面提示")
        showOctoToast({ title: "交付通知推送失败", description: redactDeliveryError(error instanceof Error ? error.message : String(error)) })
      } finally {
        fastuiNotificationsInFlight.delete(key)
      }
    })()
  }

  // ── 回复推送：本轮归档流程追踪（key = 主会话 root sid）──
  // 个人助手推送在主会话 idle 等「本轮发起的全部归档流程」终态后拼接 path 一次性发送
  // （需求 §6：归档后的云推送地址拼到回复文本最后）。归档流程从触发到轮询终态是一个
  // 整体（10s 防抖 + ZIP 构建 + 上传 + 5s 轮询），故登记的是整段 Promise 而非仅
  // startArchivePoll——防抖期间的等待在 idle 时点自然覆盖。
  const turnArchivePromises = new Map<string, Set<Promise<AutoArchiveResult>>>()
  const turnArchiveSettlers: Array<(result: AutoArchiveResult) => void> = []

  /** 登记一个本轮归档流程；done 幂等（首个调用生效）。卸载时未终态流程按 abandoned 收尾
   *  （防抖计时器已清、流程永不到达），保证回复推送的 allSettled 不悬挂。 */
  function trackTurnArchive(rootSid: string): { done: (result: AutoArchiveResult) => void } {
    let settle!: (result: AutoArchiveResult) => void
    const promise = new Promise<AutoArchiveResult>((resolve) => {
      settle = resolve
    })
    const done = (result: AutoArchiveResult) => {
      settle(result)
      const i = turnArchiveSettlers.indexOf(settle)
      if (i >= 0) turnArchiveSettlers.splice(i, 1)
      // 跨页补发——仅当**未被 idle 推送认领**（turnArchivePromises 的集合被
      // pushReplyToAssistant 取走即视为已认领：推送会随文本发送此地址）。不判定的
      // 话，陈旧待补标记（早先 Runner 兜底推文本时设置、无 TTL）+ 挂载态推送等待
      // 中的同一归档 → 补发与推送双发同一地址（实测帧序：地址 → 文本 → 地址）。
      // has 判定置于 consume 之前：已认领时不烧标记，留给真正的未认领归档。
      if (
        result.success &&
        result.path &&
        turnArchivePromises.get(rootSid)?.has(promise) &&
        consumePendingAddressSession(rootSid)
      ) {
        const selection = projectSelection()
        assistantSend(
          {
            sessionId: rootSid,
            sessionTitle: sessionDisplayTitle(rootSid),
            agent: mapCtxAgent("octo_make"),
            project: selection?.product?.name ?? "",
            version: selection?.version?.name ?? "",
            folder: projectDir() ?? "",
          },
          result.path,
        )
      }
    }
    turnArchiveSettlers.push(settle)
    const set = turnArchivePromises.get(rootSid) ?? new Set()
    set.add(promise)
    turnArchivePromises.set(rootSid, set)
    return { done }
  }

  /** 后台会话的产物卡归档（idle 时点补齐渲染路径的缺口）：
   *  非当前打开的 Make 主会话，正常模式的 <artifact> 产物卡不经过 insight-turn 渲染
   *  （不落盘、不归档），idle 推送只带回复文本、产物链接丢失。code 模式（工具写盘）
   *  已有全局 SSE 归档（不受视图切换守卫），这里只补正常模式：按轮次边界
   *  （各会话最后一条 user 之后）提取本轮产物卡（与 insight-turn outputCards 同口径：
   *  自后向前找第一个含 artifact 的 text part、同 identifier 去重、id 沿用
   *  card-<messageID>-artifact-<i> 与渲染路径互斥），html 卡幂等落盘
   *  （autoSaveArtifact skip-existing）后走 handleHtmlArtifactSaved 登记本轮追踪，
   *  由 pushReplyToAssistant 的 allSettled 等齐后随回复推送链接。
   *  子会话（parentID 挂主会话）的产物卡同样收集——渲染路径经 userMessages 合并可见。
   *  当前会话已渲染归档过的卡经 autoArchiveReported(card.id) 去重，重复调用安全。 */
  async function archiveBackgroundArtifacts(eventSessionID: string): Promise<void> {
    const dir = projectDir()
    if (!dir) return
    const sids = [eventSessionID, ...sync.data.session.filter((s) => s.parentID === eventSessionID).map((s) => s.id)]
    for (const sid of sids) {
      if (!sync.data.message?.[sid]) await sync.session.sync(sid)
      const messages = (sync.data.message?.[sid] ?? []) as Message[]
      // 轮次边界：最后一条 user 之后的 assistant 消息（extractReplyText 同口径）
      let lastUserIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") {
          lastUserIdx = i
          break
        }
      }
      const textParts: Array<{ text: string; messageID: string }> = []
      for (const msg of messages.slice(lastUserIdx + 1)) {
        if (msg.role !== "assistant") continue
        for (const part of (sync.data.part?.[msg.id] ?? []) as Array<{ type?: string; text?: string }>) {
          if (part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0) {
            textParts.push({ text: part.text, messageID: msg.id })
          }
        }
      }
      // 自后向前找第一个含 artifact 的 text part（insight-turn outputCards 同口径）
      const hit = [...textParts].reverse().find((p) => /<artifact/i.test(p.text))
      if (!hit) continue
      const cards = dedupeArtifactCards(parseAllArtifactsFromText(hit.text))
      for (const [i, card] of cards.entries()) {
        // 只有 html 产物推送归档链接（onHtmlArtifactSaved 同口径）；legacy 下载 subtypes
        // 的产物由 code 模式全局链路或专用 handler 处理
        if (card.type !== "html") continue
        if (card.filePath?.includes(".octo/artifacts")) continue
        const full = { ...card, id: `card-${hit.messageID}-artifact-${i}`, createdAt: new Date() } as OutputCard
        const filePath = await autoSaveArtifact(eventSessionID, full, dir, workspaceKind())
        if (!filePath) continue
        handleHtmlArtifactSaved(full, filePath, sid)
      }
    }
  }

  /** 主会话 idle → 回复推送个人助手（需求 §6）：
   *  提取本轮最终文本（不含思考 / artifact 块；aborted 轮跳过），等本轮归档流程全部终态
   *  （成功项的云推送地址 = getDecompressStatus 返回的 path）。推送为多条消息（需求方更新）：
   *  回复文本在前；**每个归档地址一条独立消息、只放地址不加任何文本**。
   *  仅个人助手服务在跑（开关开 + 登录 + 桌面 MAC 就绪）时推送，否则静默跳过。
   *  已知边界：A/E 链产物地址跨页不补（物化依赖 MakeContent 渲染路径，回 Make catch-up
   *  时补发）；B/C 链（write 工具产物）跨页由 Runner 接管实时归档 + 推地址
   *  （personal-assistant-runner.tsx drainCodeArchives）；等待期间切走 → 未终态归档按
   *  abandoned 收尾、照常推送已有文本（不丢消息）。 */
  async function pushReplyToAssistant(eventSessionID: string) {
    if (!isAssistantServiceRunning()) return
    // 会话信息：store 命中优先；未命中兜底拉详情
    let info = sync.session.get(eventSessionID)
    if (!info) {
      try {
        info = (await sdk.client.session.get({ sessionID: eventSessionID })).data
      } catch {
        // 会话已删除/不可达：静默跳过
      }
    }
    // 仅 Make 主会话（agent octo_make 且无 parentID）的回复推送：
    // 全局 SSE 对目录内所有会话触发 idle——Insight/Chat 会话与 Make 子会话
    // （plan/octo_design/octo_code，parentID 挂主会话）的内部轮次均不推
    if (info?.parentID) return
    if (info?.agent !== "octo_make") return
    if (!sync.data.message?.[eventSessionID]) await sync.session.sync(eventSessionID)
    const messages = (sync.data.message?.[eventSessionID] ?? []) as Message[]
    if (messages.length === 0) return
    if (isTurnAborted(messages)) return
    const prose = extractReplyText(messages, (mid) => sync.data.part?.[mid])
    // 子代理结论收集(需求:主会话推送时把本轮出过结论的子代理的最终文本一并推送):
    // 后代(parentID 链可达)中最后 assistant completed ≥ 本轮 user 起点 → 本轮子代理。
    // 两段式:消息缺失的后代补 sync 后重收(与主会话同款兜底)。
    let children = collectChildConclusions({
      sessions: sync.data.session,
      messagesOf: (sid) => sync.data.message?.[sid] as TurnMessageLike[] | undefined,
      partsOf: (mid) => sync.data.part?.[mid],
      mainSessionID: eventSessionID,
    })
    if (children.missingMessages.length > 0) {
      await Promise.all(children.missingMessages.map((sid) => sync.session.sync(sid)))
      children = collectChildConclusions({
        sessions: sync.data.session,
        messagesOf: (sid) => sync.data.message?.[sid] as TurnMessageLike[] | undefined,
        partsOf: (mid) => sync.data.part?.[mid],
        mainSessionID: eventSessionID,
      })
    }
    // 后台会话的产物在 idle 时点补归档（渲染路径只在会话被打开时触发）：
    // 归档追踪在此同步登记，下方 allSettled 等齐后链接随回复一起推送
    await archiveBackgroundArtifacts(eventSessionID)
    // 取走本轮归档追踪集（下一轮重新累积；晚到的上轮归档会落到下一轮集，顺延一轮）
    const tracked = turnArchivePromises.get(eventSessionID)
    turnArchivePromises.delete(eventSessionID)
    const results = await Promise.allSettled(tracked ? [...tracked] : [])
    const archivePaths = results.flatMap((r) =>
      r.status === "fulfilled" && r.value.success && r.value.path ? [r.value.path] : [],
    )
    if (!prose && children.conclusions.length === 0 && archivePaths.length === 0) return
    const selection = projectSelection()
    const ctx = {
      sessionId: eventSessionID,
      sessionTitle: sessionDisplayTitle(eventSessionID),
      agent: mapCtxAgent(info?.agent ?? "octo_make"),
      project: selection?.product?.name ?? "",
      version: selection?.version?.name ?? "",
      folder: projectDir() ?? "",
    }

    // 推送序(需求方确认):主结论 → 子结论(时序,独立消息,纯文本) → 地址
    let sent = prose ? assistantSend(ctx, prose).accepted : false
    for (const child of children.conclusions) {
      sent = assistantSend(ctx, child.text).accepted || sent
    }
    for (const path of archivePaths) {
      sent = assistantSend(ctx, path).accepted || sent
    }
    // 本轮推送未带产物地址 → 埋待补标记：迟到的归档（如用户随后打开该会话经渲染触发，
    // 或本时点归档在 allSettled 后才终态）经 trackTurnArchive.done 的
    // consumePendingAddressSession 补推地址消息，不再静默丢失
    if (sent && archivePaths.length === 0) markPendingAddressSession(eventSessionID)
    if (sent) {
      tracker.interaction({
        module: "design",
        name: "assistant-push",
        extend: JSON.stringify({
          sessionId: eventSessionID,
          replyLength: prose.length,
          childCount: children.conclusions.length,
          archiveCount: archivePaths.length,
        }),
      })
    }
  }

  /** html 产物自动落盘后回调（insight-turn onHtmlArtifactSaved）：
   *  开关开启 + 非 legacy subtype 时打包 index.html ZIP → uploadZipPackage 归档上传，
   *  toast 反馈成败；非登录态提示后跳过（不记去重，登录后新生成的产物可正常归档）。 */
  function handleHtmlArtifactSaved(card: OutputCard, filePath: string, sessionID: string) {
    if (!settings.general.cloudSyncPush()) return
    if (readAssistantPhase() !== "ACTIVE") return
    if (getSubtypeConfig(card.subtype).features.downloadUI === "legacy") return
    if (!isAssetLibraryLoggedIn()) {
      reportAutoArchiveResult({ title: card.title, subtype: card.subtype, mode: "normal" }, { success: false, message: "未登录" })
      showOctoToast({ title: "自动同步云端失败", description: "未登录" })
      return
    }
    if (autoArchiveReported.has(card.id)) return
    // A+B 交叉去重桥接
    const crossKey = codeArchiveDedupKey(filePath, extractFileContent(card))
    if (autoArchiveReported.has(crossKey)) return
    autoArchiveReported.add(card.id)
    autoArchiveReported.add(crossKey)
    const title = card.title.replace(/\.html?$/i, "")
    const pageName = filePath.split(/[/\\]/).pop() ?? filePath
    // 登记本轮归档流程（供回复推送等待 path；失败/跳过路径也需收尾）
    const tracked = trackTurnArchive(archiveRootSid(sessionID))
    enqueueArchiveTask(async () => {
      tracker.interaction({ module: "design", name: "auto-archive-upload", extend: JSON.stringify({ mode: "normal" }) })
      let uploaded: AutoArchiveResult
      try {
        const zipBlob = await createIndexHtmlZip({ htmlContent: extractFileContent(card), htmlFilePath: filePath })
        uploaded = await uploadZipPackage({ name: `${title}.zip`, zipBlob, sessionTitle: sessionDisplayTitle(archiveRootSid(sessionID)), pageName })
      } catch (err) {
        uploaded = { success: false, message: err instanceof Error ? err.message : String(err) }
      }
      // 构建失败/上传失败即时提示（触发时必在 Make 页）；上传成功 → 轮询终态才 toast
      if (!uploaded.success) {
        reportAutoArchiveResult({ title: card.title, subtype: card.subtype, mode: "normal" }, uploaded)
        showOctoToast({ title: "自动同步云端失败", description: uploaded.message })
        tracked.done(uploaded)
        return
      }
      const poll = startArchivePoll({ id: uploaded.id!, name: title, mode: "normal", startedAt: Date.now() }, handleArchiveTerminal)
      if (poll) void poll.then(tracked.done)
      else tracked.done(uploaded)
    })
  }

  /** code 工作区 html 产物自动归档（B/C 链）——archive-core 共享管线薄壳：管线本体
   *  （门禁→10s 防抖→读盘→去重→ZIP→上传→轮询）与 Runner 跨页链共用同一模块级防抖，
   *  双路径对同一路径的触发合一次（后到者重置并 abandon 先到者，无重复上传/推送）。
   *  onSettled 经 settled 延迟绑定——门禁未过（started=false）不登记追踪，
   *  回复推送的 allSettled 不悬挂。 */
  function handleCodeHtmlArtifactArchive(filePath: string, sessionID: string, opts?: { skipSubtypeGate?: boolean }) {
    const rootSid = archiveRootSid(sessionID)
    let settled: ((result: AutoArchiveResult) => void) | undefined
    const started = archiveCodeHtmlFile({
      filePath,
      rootSid,
      sessionTitle: () => sessionDisplayTitle(rootSid),
      enabled: () => settings.general.cloudSyncPush() && readAssistantPhase() === "ACTIVE",
      onSettled: (result) => settled?.(result),
      onPollTerminal: handleArchiveTerminal,
      skipSubtypeGate: opts?.skipSubtypeGate,
    })
    if (!started) return
    settled = trackTurnArchive(rootSid).done
  }

  /** link 卡片 gts/gts-ep 归档 */
  function handleGtsLinkArtifact(link: string, sessionID: string) {
    const dir = projectDir()
    if (!dir) return
    handleCodeHtmlArtifactArchive(absoluteLinkPath(link, dir), sessionID, { skipSubtypeGate: true })
  }

  /** link 卡片 .page 归档。ZIP 来自
   *  busy→idle 的 triggerPageArtifactZip 按 sessionId 生成缓存（take-once 取走即清）。
   *  取 ZIP 为 pending-aware：有缓存或 in-flight 生成直接等，
   *  两者皆无才主动触发兜底——trigger 每条路径都 resolveWaiters，waiter 必然
   *  resolve，无超时需求。去重在拿到 ZIP 之后登记（无产物/失败不烧 key，下轮/登录后可重试）。 */
  function handlePageLinkArtifact(link: string, sessionID: string) {
    if (!settings.general.cloudSyncPush()) return
    if (readAssistantPhase() !== "ACTIVE") return
    const fileName = link.split(/[/\\]/).pop() ?? link
    const title = fileName.replace(/\.html?$/i, "")
    if (!isAssetLibraryLoggedIn()) {
      reportAutoArchiveResult({ title, mode: "page" }, { success: false, message: "未登录" })
      showOctoToast({ title: "自动同步云端失败", description: "未登录" })
      return
    }
    // 登记本轮归档流程（取 ZIP + 上传 + 轮询整体，E 链 ZIP 生成十几秒量级由等待覆盖）
    const tracked = trackTurnArchive(archiveRootSid(sessionID))
    void (async () => {
      // 取 ZIP（pending-aware，三探测一注册同一同步块，无 TOCTOU）：
      // 缓存命中 → take-once 直接取走；有 in-flight 生成 → 挂 waiter 等它完成；
      // 两者皆无（重挂载/无排程）→ 注册 waiter 后主动触发一次生成，确保有人 resolve 它。
      const hadCache = hasPageArtifactZip(sessionID)
      const zipPromise = getPageArtifactZip(sessionID)
      if (!hadCache && !isPageArtifactZipPending(sessionID)) {
        void triggerPageArtifactZip(tabStore.tabs(), sdk.directory || "", sessionID)
      }
      const zipBlob = await zipPromise
      // null → 生成失败或该 session 确无 page 产物（无 page tab 且 outputs 无 index.page.html），静默跳过
      if (!zipBlob) {
        octoWarn("[AutoArchive] page mode skipped: no page artifact zip", sessionID)
        tracked.done({ success: false, message: "no page zip" })
        return
      }
      // 卡片在队内由第一个任务登记 key、其余复核跳过）；轮询不占队列位，detached 喂 tracked
      enqueueArchiveTask(async () => {
        const dedupKey = pageArchiveDedupKey(sessionID, await zipBlob.text())
        if (autoArchiveReported.has(dedupKey)) {
          tracked.done({ success: false, message: "dedup" })
          return
        }
        autoArchiveReported.add(dedupKey)
        // 漏斗尝试打点
        tracker.interaction({ module: "design", name: "auto-archive-upload", extend: JSON.stringify({ mode: "page" }) })
        let uploaded: AutoArchiveResult
        try {
          uploaded = await uploadZipPackage({
            name: `${title}.zip`,
            zipBlob,
            sessionTitle: sessionDisplayTitle(archiveRootSid(sessionID)),
            pageName: fileName,
          })
        } catch (err) {
          uploaded = { success: false, message: err instanceof Error ? err.message : String(err) }
        }
        // 上传失败即时提示
        if (!uploaded.success) {
          reportAutoArchiveResult({ title, mode: "page" }, uploaded)
          showOctoToast({ title: "自动同步云端失败", description: uploaded.message })
          tracked.done(uploaded)
          return
        }
        const poll = startArchivePoll({ id: uploaded.id!, name: title, mode: "page", startedAt: Date.now() }, handleArchiveTerminal)
        if (poll) void poll.then(tracked.done)
        else tracked.done(uploaded)
      })
    })()
  }

  // code 模式产物补偿扫描（catch-up）
  createEffect(
    on(
      () => [params.id, sessionMessagesLoaded(), userMessages().length] as const,
      ([sid]) => {
        if (!sid || !sessionMessagesLoaded()) return
        const paths = new Set<string>()
        for (const sessionSid of [sid, ...childSessionIDs()]) {
          for (const msg of (sync.data.message?.[sessionSid] ?? []) as Message[]) {
            const parts = (sync.data.part?.[msg.id] ?? []) as RevertDraftPart[]
            for (const filePath of collectWriteEditFiles(parts)) {
              if (isArchivableHtmlWrite("write", filePath)) paths.add(filePath)
            }
          }
        }
        for (const path of paths) handleCodeHtmlArtifactArchive(path, sid)
      },
    ),
  )

  /** write-edit 工具落盘后（该文件无真实 tab 持有时）→ write 新建补 init + 记 agent（模型编辑）。
   *  有真实 tab 时走既有 onFileRefresh 路径，避免同一次编辑记两份。 */
  async function recordToolVersionsAfter(filePath: string) {
    const normalized = filePath.replace(/\\/g, "/")
    if (tabStore.tabs().some((t) => t.filePath && t.filePath.replace(/\\/g, "/") === normalized)) return
    const tab = pseudoHistoryTab(filePath)
    await historyController.recordInitIfNeeded(tab)
    await historyController.recordAgentIfNeeded(tab)
  }

  // 后台读盘比对的竞态守卫:激活已有 tab 后异步读盘期间,防止乱序完成 / 外部编辑导致旧内容覆盖新内容。
  const bgCompareGuard = createBgCompareGuard()

  /** 把当前 tabs 持久化到指定 session。
   *  allowEmpty=false(onPersist 路径):空态跳过,防止误覆盖存档;
   *  allowEmpty=true(切换/卸载兜底路径):空态也保存,保证存档与实际一致。 */
  function persistTabsFor(sid: string | null | undefined, allowEmpty = false) {
    if (!sid) return
    const current = tabStore.tabs()
    if (current.length === 0 && !allowEmpty) return
    saveSessionTabs(sid, current, tabStore.activeId())
  }

  // 卸载兜底(Make→Insight/Pattern 等跨页面导航时 MakeContent 会被卸载):
  // onCleanup 不保证在浏览器刷新时执行,刷新场景由每次 mutation 即存覆盖。
  // 大存档在 tab-state-store 里是「同步元数据 + 空闲帧补写完整内容」,卸载路径必须
  // 同步 flush,否则补写永远不会发生(组件已卸载,空闲回调仍会跑但会与本次兜底竞争)。
  onCleanup(() => {
    // C19: an empty tab list at unload time is almost always a session switch in
    // flight, not the user closing every tab — handleCloseTab saves that case
    // explicitly. Saving the empty list here would overwrite an already landed
    // large archive with empty content, so the unload path skips it.
    persistTabsFor(params.id)
    flushPendingTabWrites()
  })
  onCleanup(() => {
    for (const reconciler of activeReceiptReconcilers) reconciler.cancel()
    activeReceiptReconcilers.clear()
  })

  // 自动归档轮询生命周期：仅 Make 页挂载期间轮询——
  // 切走暂停(pauseArchivePolls 取消 in-flight)、切回/刷新恢复(resumeArchivePolls
  // 从 localStorage store 重启未终态任务,标 resumed),见 utils/auto-archive.ts。
  onMount(() => resumeArchivePolls(handleArchiveTerminal))
  onCleanup(pauseArchivePolls)
  // 挂载标记：Runner 的 idle 兜底推送防双发 + 跨页待补地址判定（make-mount-bridge）
  onMount(() => setMakeContentMounted(true))
  onCleanup(() => setMakeContentMounted(false))

  // code 模式归档防抖计时器随卸载清空（防抖 map 在 archive-core 模块级共享——
  // Runner 跨页链只在 MakeContent 卸载期间自建管线，不受此清理影响）。
  onCleanup(clearCodeArchiveDebounce)

  // 回复推送追踪集：卸载时未终态归档流程按 abandoned 收尾——推送等待中的
  // Promise.allSettled 不悬挂（防抖已清/流程永不到达的场景）。
  onCleanup(() => {
    for (const settle of turnArchiveSettlers) settle({ success: false, message: "abandoned" })
    turnArchiveSettlers.length = 0
    turnArchivePromises.clear()
  })

  /** 刷新版本快照列表 */
  function refreshSnapshots() {
    setSnapshotList(snapshotStore.snapshots())
    setSnapshotVersion((v) => v + 1)
  }

  // Tab 激活时加载版本列表（仅在 activeId 变化时触发，不追踪 tabs 内容变化）
  createEffect(on(tabStore.activeId, async (id) => {
    if (!id) return
    const tab = tabStore.tabs().find((t) => t.id === id)
    if (tab) await historyController.loadVersions(tab)
  }))

  // Prototype 用户编辑路径：applyPrototypeModify → 防抖 persistA2uiData 写 data.js 后
  // 派发 prototype:a2ui-persisted。这里监听并按 tab.filePath 定位对应 prototype tab，
  // 用 beginWrite/endWrite 包住，防止 SSE file.edited 把这次写入误记为 agent 编辑。
  // detail.history=true（源于 commitA2uiDoc 属性编辑/拖拽）才记 user 版本；
  // history=false（状态同步 A2UI_STATE_CHANGE / od:a2ui-state-snapshot / 退出 flush）
  // 仅落盘保活，不产生历史，但仍推进 lastFileHash 防止 onFileRefresh 误记 agent。
  createEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent<{ filePath: string; history?: boolean }>).detail
      if (!detail?.filePath) return
      const target = tabStore.tabs().find((t) => t.filePath === detail.filePath)
      if (!target || target.subtype !== "prototype") return
      historyController.beginWrite(target.id)
      try {
        if (detail.history) {
          await historyController.onUserEdit(target)
        } else {
          await historyController.syncFileHash(target)
        }
      } finally {
        historyController.endWrite(target.id)
      }
    }
    window.addEventListener("prototype:a2ui-persisted", handler)
    onCleanup(() => window.removeEventListener("prototype:a2ui-persisted", handler))
  })

  // 模型编辑回复完成（html-renderer 的 disabled→false 钩子派发）：用户操作结束。
  // forceSettle 把 'turn' 模式 pending 的 settle 强制结算，记一条最终态。
  // 之前 SSE 路径的 coalesce 只更新了预览、没记录版本；此刻模型已收工、产物已落盘，
  // forceSettle 必然命中最终态（hash 未变时 onFileRefresh 是空操作，幂等）。
  // session.idle 会先到达并 forceSettle；reply-done 到达时 userActionPending 已 false 则跳过
  createEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent<{ filePath?: string }>).detail
      if (!detail?.filePath) return
      const target = tabStore.tabs().find((t) => t.filePath === detail.filePath)
      if (!target) return
      if (!userActionPending) return
      userActionPending = false
      await historyController.forceSettle([target])
    }
    window.addEventListener("model-edit:reply-done", handler)
    onCleanup(() => window.removeEventListener("model-edit:reply-done", handler))
  })

  // ── 设计方案(design-plan)扫描 ─────────────────────────────
  // 方案 artifact 从子 session 的消息流中提取（如果存在子 session），
  // 否则回退到主 session（兼容旧流程）。
  // 方案 artifact 从子 session 的消息流中提取（如果存在子 session）。
  // 只在活跃的 plan 模式下回退到主 session 扫描，
  // 避免主 session 中 agent 输出的 design-plan artifact 被重复捕获。
  const planCard = createMemo(() => {
    const activePlanSid = activePlanForCurrentSession()
    if (activePlanSid) {
      const card = scanDesignPlanFromMessages(sync.data.message?.[activePlanSid], sync.data.part, activePlanSid)
      if (card) return card
    }
    // 从 childSessionIDs 中找第一个有 design-plan 的（已确认的 session 用此路径）
    const childIds = childSessionIDs()
    if (childIds.size > 0) {
      for (const childId of childIds) {
        const card = scanDesignPlanFromMessages(sync.data.message?.[childId], sync.data.part, childId)
        if (card) return card
      }
    }
    // 只有在活跃的 plan 模式下才回退到主 session 扫描
    if (!activePlanSid) return null
    const mainSid = params.id
    if (!mainSid) return null
    return scanDesignPlanFromMessages(sync.data.message?.[mainSid], sync.data.part, mainSid)
  })

  const planConfirmed = createMemo(() => {
    const ident = planCard()?.artifactIdentifier
    if (!ident) return false
    // 从 planCard 对应的 session 检测确认状态
    const planSid = planCard()?.id?.split(":")[1] || activePlanForCurrentSession() || params.id
    if (!planSid) return false
    return isPlanConfirmed(sync.data.message?.[planSid], sync.data.part, ident)
  })

  // 子 agent 最终状态：根据子 session 消息流检测 plan 是否已被确认。
  // 与 planConfirmed 不同，这个状态直接基于 childSessionIDs 中的消息扫描，
  // 不依赖 planCard / activePlanSessionId，跨重启后也能正确恢复。
  // 依赖消息内容变化，确保异步同步完成后自动更新。
  const childPlanConfirmed = createMemo(() => {
    const childIds = [...childSessionIDs()]
    for (const childId of childIds) {
      const messages = sync.data.message?.[childId]
      if (!messages) continue
      // 显式依赖消息内容，确保消息同步完成后重新计算
      const msgLen = messages.length
      const card = scanDesignPlanFromMessages(messages, sync.data.part, childId)
      if (!card) continue
      const ident = card.artifactIdentifier
      if (!ident) continue
      if (isPlanConfirmed(messages, sync.data.part, ident)) return true
    }
    // 如果 childSessionIDs 不为空但没有消息，返回 undefined 而不是 false，
    // 以便在消息加载前保持 pending 状态
    return childIds.length > 0 && childIds.every(id => !sync.data.message?.[id]) ? undefined : false
  })

  // 乐观锁:用户点 [确认开始生成] 后立即永久 disable,直到 childPlanConfirmed 翻为 true 或 session 切换。
  // 避免 sendMessage 飞行期间(session 还没进入 busy)用户连点重复发送。
  const [optimisticConfirmed, setOptimisticConfirmed] = createSignal(false)
  const planButtonDisabled = createMemo(() => {
    const confirmed = childPlanConfirmed()
    // 当 childPlanConfirmed 为 undefined（消息未加载完）时，返回当前 disabled 状态不变
    if (confirmed === undefined) return optimisticConfirmed()
    return confirmed || optimisticConfirmed()
  })

  // 确认后等待主 agent 响应的过渡状态
  const [planConfirmPending, setPlanConfirmPending] = createSignal(false)

  // Phase 2 异步检测子 session 期间阻止 banner 闪现（跨重启恢复时的过渡状态）
  const [phase2Pending, setPhase2Pending] = createSignal(false)

  /** 策略生成阶段按钮是否正在加载（phase 1 → phase 2 过渡） */
  const [isGenerating, setIsGenerating] = createSignal(false)

  // 切换 session 时复位乐观锁,允许新 session 重新走方案流程
  createEffect(on(() => params.id, () => setOptimisticConfirmed(false), { defer: true }))
  // 当新的 plan 出现(identifier 变化)时复位确认乐观锁,允许用户再次确认新方案
  createEffect(on(() => planCard()?.artifactIdentifier, (id, prev) => {
    if (id && id !== prev) {
      setOptimisticConfirmed(false)
      if (!planTrackReported.has(id)) {
        planTrackReported.add(id)
        tracker.interaction({ module: "design", name: "design-plan-generated" })
      }
    }
    if (id) setIsGenerating(false)  // plan 出现时复位 isGenerating
  }, { defer: true }))

  // 当模型输出 text/design-plan artifact 时，自动切换到 generate 阶段
  // 注意：不检测 [strategy-complete]（handleGenerateStrategy 已同步设置 phase，不需要自动检测）
  createEffect(on(
    () => {
      const planSid = activePlanForCurrentSession()
      if (!planSid) return null
      // 如果用户手动切换了 phase，不自动切换
      if (userChangedPhase()) return null
      const currentPhase = currentSessionPlanPhase()
      // 如果已经是 generate 阶段，不需要再检测
      if (currentPhase === "generate") return null
      const msgs = sync.data.message?.[planSid]
      if (!msgs) return null
      // 只检测助手消息中的 text/design-plan artifact
      for (const m of msgs) {
        if (m.role !== "assistant") continue
        const text = (sync.data.part?.[m.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
        if (text?.includes('type="text/design-plan"')) {
          return "generate"
        }
      }
      return null
    },
    (phase) => {
      if (phase === "generate") setPlanPhaseMap(prev => ({ ...prev, [params.id!]: "generate" }))
    },
    { defer: true }
  ))

  // ── ict_pattern 子 session memos + effects ──────────────
  const patternSubMatchScanned = createMemo(() => {
    const sid = activePatternSessionId(); if (!sid) return null
    return scanPatternMatchFromMessages(sync.data.message?.[sid], sync.data.part)
  })
  const moduleListScanned = createMemo(() => {
    const sid = activePatternSessionId(); if (!sid) return null
    return scanModuleListFromMessages(sync.data.message?.[sid], sync.data.part)
  })
  // <module-list> 出现时自动切到 module 阶段
  createEffect(on(() => {
    const sid = activePatternSessionId(); if (!sid || patternSubPhase() === "module") return null
    return moduleListScanned()
  }, (ml) => {
    if (!ml) return
    if (ml.matchedMessageId && ml.matchedMessageId === lastEnrichedModuleListMsgId) return
    setPatternSubPhase("module")
  }, { defer: true }))
  // [模块匹配] 已发送但 agent 未响应时，也恢复到 module 阶段
  // 覆盖场景：用户点"跳过"/"下一步"进入 Phase 2 后切换 session 或刷新页面，
  // agent 仍在处理中（无 <module-list> 输出），用 user 消息中的 [模块匹配] 标记恢复阶段
  // 只看最后一条用户消息：复用已结束子 session 继续对话时，历史中的旧 [模块匹配]
  // 不应再把 phase 拉回 module，避免新一轮 <pattern-match> 弹窗从「模块」步起
  createEffect(on(() => {
    const sid = activePatternSessionId()
    if (!sid || patternSubPhase() === "module") return false
    const msgs = sync.data.message?.[sid]
    if (!msgs || msgs.length === 0) return false
    let lastUser: Message | null = null
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "user") { lastUser = msgs[i]; break }
    }
    if (!lastUser) return false
    const text = (sync.data.part?.[lastUser.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
    return text?.includes("[模块匹配]") ?? false
  }, (hasPrompt) => { if (hasPrompt) setPatternSubPhase("module") }, { defer: true }))
  // <pattern-match> 扫描到后 enrich file/preview
  createEffect(on(() => patternSubMatchScanned(), async (scanned, prev) => {
    if (!scanned || scanned === prev) return
    if (scanned.results.length === 0) { setPatternMatches(null); return }
    if (scanned.matchedMessageId && scanned.matchedMessageId === lastEnrichedPatternMatchMsgId) return
    lastEnrichedPatternMatchMsgId = scanned.matchedMessageId ?? null
    // 新一轮匹配：重置到 match 阶段，避免复用继续对话时历史 [模块匹配] 把 phase 拉回 module 导致弹窗从「模块」步起
    setPatternSubPhase("match")
    setPatternSubEnriching(true)
    try {
      const enriched = await getPagePatternResource({ results: scanned.results })
      setPatternMatches({ results: enriched.results as any, current_step: "intent_confirm" })
    } catch (err) { console.error("[MakePage] enrich pattern match failed", err); setPatternMatches({ results: scanned.results as any, current_step: "intent_confirm" }) }
    finally { setPatternSubEnriching(false) }
  }, { defer: true }))
  // <module-list> 扫描到后调 getBlockPatternResource 搜索向量库补全预览图
  createEffect(on(() => moduleListScanned(), async (ml, prev) => {
    if (!ml || ml === prev) return
    if (ml.matchedMessageId && ml.matchedMessageId === lastEnrichedModuleListMsgId) return
    lastEnrichedModuleListMsgId = ml.matchedMessageId ?? null
    setPatternBlockMatching(true)
    setPatternBlockMatchError(false)
    setPatternBlockMatches([])
    try {
      const result = await getBlockPatternResource({ modules: ml.modules })
      setPatternBlockMatches(result.results ?? [])
    } catch (err) { console.error("[MakePage] block pattern resource failed", err); setPatternBlockMatchError(true) }
    finally { setPatternBlockMatching(false) }
  }, { defer: true }))

  /** 用户点击 [策略生成] → 把表单数据发给子 agent，切换到第二阶段 */
  async function handleGenerateStrategy() {
    const planSid = activePlanForCurrentSession()
    const key = activeModelKey()
    if (!planSid || !key) return
    setIsGenerating(true)  // 立即禁用按钮
    const data = strategyFormData()
    const prompt = `[strategy-complete]\n\n以下是已填写的设计策略信息：\n\n## 设计需求\n- 需求背景：${data.需求背景 || "（未填写）"}\n- 设计目标：${data.设计目标 || "（未填写）"}\n- 设计方法：${data.设计方法 || "（未填写）"}\n- 其他：${data.其他 || "（未填写）"}\n\n## 洞察&研究\n- 用户画像：${data.用户画像 || "（未填写）"}\n- 用户旅程：${data.用户旅程 || "（未填写）"}\n- 研究报告：${data.研究报告 || "（未填写）"}\n\n请根据以上信息输出完整的设计策略文档。`
    setUserChangedPhase(false)  // 重置手动切换标记
    setPlanPhaseMap(prev => ({ ...prev, [params.id!]: "generate" }))
    const ok = await sendMessage(planSid, prompt, key)
    if (!ok) {
      setIsGenerating(false)  // 失败时恢复
      setPlanPhaseMap(prev => ({ ...prev, [params.id!]: "strategy" }))  // 失败时回滚到策略准备阶段
    }
  }

  /** 用户点击 [上一步] / [返回策略准备] → 返回策略准备阶段 */
  function handleBackToStrategy() {
    const planSid = activePlanForCurrentSession()
    const key = activeModelKey()
    setUserChangedPhase(true)  // 标记用户手动切换
    setPlanPhaseMap(prev => ({ ...prev, [params.id!]: "strategy" }))
    setIsGenerating(false)  // 复位生成状态，让按钮可点击、表单可填写
    // 通知子 agent 回到策略准备阶段，让后续对话上下文正确
    if (planSid && key) {
      sendMessage(planSid, "[back-to-strategy]\n\n我们已回到策略准备阶段，之前的策略生成已取消，请忽略之前生成的设计规划文档，继续帮助用户填写策略表单字段。", key).catch(() => {})
    }
  }

  /** 用户点击 [确认开始生成] → 向主 session 发送确认指令，通知主 agent 设计规划已完成，开始生成 HTML */
  async function handleConfirmPlan(identifier?: string) {
    const planSid = activePlanForCurrentSession()
    const modelKey = activeModelKey()
    const mainSid = params.id
    if (!planSid || !modelKey || !mainSid) return
    if (planButtonDisabled()) return   // 防重复
    // 立即持久化"已结束"标记 + 设置 planEnded，防止用户在 await 期间切换 session 后切回时 plan 恢复为可交互
    localStorage.setItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + mainSid, "true")
    setPlanEndedForSession(mainSid)
    setPlanEndedMap(prev => ({ ...prev, [mainSid]: true }))
    setOptimisticConfirmed(true)
    setPlanConfirmPending(true)  // 过渡状态：保持 plan 视图显示"正在生成 HTML..."
    const cmd = identifier ? `[confirm-plan ${identifier}]` : `[confirm-plan]`

    // 获取方案内容，让主 agent 能看到方案上下文
    const plan = planCard()
    const planContent = plan?.content ?? ""
    const message = planContent
      ? `${cmd}\n\n以下是已确认的设计方案，请基于此方案生成 HTML：\n\n${planContent}`
      : cmd
    const handoff = readPlanSkillHandoff(mainSid)

    // 确认后的首轮生成消息直发主会话，绕过了 sendMessage 的每轮注入；
    // 补上 [Artifact Folder]，主 agent 生成 HTML 时不再依赖历史消息里碰巧存在的目录上下文。
    const artifactFolderPrefix = await buildArtifactFolderPrefix(mainSid)

    try {
      if (handoff && handoff.childSessionId === planSid && handoff.skills.length > 0) {
        const commandRequest = getCommandRequest(getModelRequest(modelKey))
        const skillPrompt = `${message}\n\n用户选择的 Skill：\n${handoff.skills.map((skill) => `/${skill.name}`).join("\n")}\n\n请执行并应用上述 Skill，同时严格遵循已确认的设计方案。`
        // 与 sendMessage 命令路径同款：前缀作为 synthetic part，服务端排在模板 parts 之后，
        // 渲染端只取第一个 text part（skill 模板文本），前缀不会显示。
        let prefixInjected = false
        for (const skill of handoff.skills) {
          // 记录发送开始时间（每次 skill 命令前重新设置，支持多 skill 逐条追踪）
          messageTimingMap.set(mainSid, {
            startTime: Date.now(),
            inputText: cmd.slice(0, 30)
          })
          await sdk.client.session.command({
            sessionID: mainSid,
            command: skill.name,
            arguments: skillPrompt,
            agent: "octo_make",
            ...commandRequest,
            parts: !prefixInjected && artifactFolderPrefix
              ? [{ type: "text" as const, text: artifactFolderPrefix, synthetic: true }]
              : undefined,
          })
          prefixInjected = true
        }
      } else {
        // 无 Skill 时走普通 prompt；避免确认消息被 command 分支误拆。
        // displayText 已写入 part metadata，渲染端从同步回来的 part 读取——
        // 产物目录前缀拼进 text 与方案内容走同一条隐藏通道，气泡仍只显示 [confirm-plan xxx]。
        const promptText = artifactFolderPrefix ? artifactFolderPrefix + "\n" + message : message
        await sdk.client.session.prompt({
          sessionID: mainSid,
          agent: "octo_make",
          ...getModelRequest(modelKey),
          extra: MANUAL_INTERACTION,
          parts: [{ type: "text", text: promptText, metadata: { displayText: cmd } }],
        })
      }
    } catch (err) {
      console.error("[MakePage] confirm plan to main session failed", err)
      setOptimisticConfirmed(false)
      setPlanConfirmPending(false)
      showOctoToast({ title: "确认方案发送失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
      return
    }

    clearPlanSkillHandoff(mainSid)
    clearPlanComposerCapsule()

    // 清理子 session 状态，保留子 session 的记录（不清理 childSessionIDs）
    localStorage.removeItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + mainSid)
    delete _planChildSessionCache[mainSid]
    const currentPhase = currentSessionPlanPhase()
    setActivePlanSessionId(null)
    setPlanParentSessionId(null)
    setHasChildPlanSession(false)
    setManualStrategyFormData({})
    setPlanPhaseMap(prev => ({ ...prev, [mainSid]: currentPhase }))
    // 不切视图：保持 plan 模式，让用户看到按钮已禁用的状态
    // 等到主 agent 进入 busy 状态后再自动切回 files 视图
  }

  /** 用户点击 [调整方案] → 焦点切到输入框,预填引导文字 */
  function handleAdjustPlan() {
    setPrompt("请按以下方向调整方案:")
    requestAnimationFrame(() => textareaRef?.focus())
  }

  /** 用户点击 [结束子agent] → 中止子 agent 运行 + 退出 plan 模式，保留子 session 的对话数据 */
  function handleEndPlan() {
    const currentChildId = activePlanForCurrentSession()
    if (currentChildId) {
      // 中止子 session 正在运行的 agent
      sdk.client.session.abort({ sessionID: currentChildId }).catch(() => {})
      // 注意：不归档子 session，保留其消息数据供后续查看
    }
    setActivePlanSessionId(null)
    setPlanParentSessionId(null)
    setHasChildPlanSession(false)
    setManualStrategyFormData({})
    setResultViewMode("files")
    setPlanPhaseMap(prev => ({ ...prev, [params.id!]: "strategy" }))
    setSending(false)
    // 提前退出规划时保留 Skill 暂存，只有确认成功后才清理。
    // 这样重新进入规划时可继续将当前方案与原 Skill 一起交接。
    setPlanEndedMap(prev => ({ ...prev, [params.id!]: true }))
    const mainSid = params.id
    if (mainSid) {
      localStorage.setItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + mainSid, "true")
    }
    clearPlanComposerCapsule()
    // 注意：不清除 localStorage 缓存和 _planChildSessionCache，
    // 保留子 session 的引用以便跨重启恢复和消息历史查看
    // end 不关闭规划通道，后续仍可再次触发设计规划
  }

  // ── PatternPage 模式（子 session 模式，agent = ict_pattern） ──
  // AddonMenu → 直接创建 ict_pattern 子 session（无确认弹窗）
  // Phase 1 (match): ict_pattern 输出 <pattern-match> → enrich → IntentConfirmCard Step 1
  // Phase 2 (module): 前端发 [模块匹配] + 页面规范 → ict_pattern 输出 <module-list> → getBlockPatternResource → IntentConfirmCard Step 2
  // 确认 → [confirm-pattern-page] + 模块列表 + block 内容发给主 agent

  /** AddonMenu「进入patternPage模式」→ 显示输入框胶囊，用户提交后才创建子 session */
  function handleOpenPatternPageConfirm() {
    if (activePatternSessionId() || patternPageCapsule()) return
    setPatternEnded(false)
    const sid = params.id
    if (sid) localStorage.removeItem(PATTERN_SUB_ENDED_LS + sid)
    setPatternPageCapsule(true)
    requestAnimationFrame(() => textareaRef?.focus())
  }

  function handleCancelPatternPageComposer() {
    setPatternPageCapsule(false)
    setOptimisticPatternIntent(false)
  }

  /** 用户点击 [进入] → 创建 ict_pattern 子 session */
  async function handleEnterPatternPage() {
    const sid = params.id
    const modelKey = activeModelKey()
    if (!sid || !modelKey) return
    if (optimisticPatternIntent()) return
    setOptimisticPatternIntent(true)
    setPatternEnded(false)
    if (sid) localStorage.removeItem(PATTERN_SUB_ENDED_LS + sid)
    try {
      const dir = sdk.directory
      if (!dir) throw new Error("No directory")
      const userMsgs = userMessages()
      // 跳过自动压缩回填轮(replay/continue),取真正的最后一条用户输入
      const lastUserMsg = userMsgs.findLast((m) => !isHiddenCompactionTurn(sync.data.part[m.id]))
      const rawText = lastUserMsg ? (sync.data.part[lastUserMsg.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n") : ""
      const userInput = rawText.replace(/^[\s\S]*?---\n/, "").trim()
      setPatternUserInput(userInput)
      if (userInput) localStorage.setItem(PATTERN_SUB_USER_INPUT_LS + sid, userInput)

      const result = await sdk.client.session.create({ directory: dir, parentID: sid, agent: "ict_pattern" })
      const childSession = result.data as Session | undefined
      if (!childSession) throw new Error("Failed to create ict_pattern session")
      setChildSessionIDs((prev) => { const n = new Set(prev); n.add(childSession.id); return n })
      setActivePatternSessionId(childSession.id)
      localStorage.setItem(PATTERN_SUB_CHILD_LS + sid, childSession.id)
      _patternSubChildCache[sid] = childSession.id
      setPatternSubParentSessionId(sid)
      setPatternSubPhase("match")
      localStorage.setItem(PATTERN_SUB_STEP_LS + sid, "patterns")
      setPatternMatches(null)
      setPatternBlockMatches([])
      setPatternBlockMatching(false)
      void syncChildSessionOnce(childSession.id, "pattern-create")

      // 有输入直接发，无输入等用户提交
      if (userInput) {
        sdk.client.session.prompt({ sessionID: childSession.id, agent: "ict_pattern", ...getModelRequest(modelKey), extra: MANUAL_INTERACTION, parts: [{ type: "text", text: userInput }] })
          .catch((err: any) => { console.error("[MakePage] prompt ict_pattern failed", err); setOptimisticPatternIntent(false); showOctoToast({ title: "发送失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" }) })
      } else {
        requestAnimationFrame(() => textareaRef?.focus())
      }
    } catch (err) { console.error("[MakePage] enter ict_pattern failed", err); setOptimisticPatternIntent(false); showOctoToast({ title: "进入 Pattern 失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" }) }
  }

  /** IntentConfirmCard onMatchPattern：用户选定 Pattern → 拉页面规范 MD → 发 [模块匹配] */
  async function handleMatchPattern(selectedItem: any) {
    const subSid = activePatternSessionId()
    const mk = activeModelKey()
    if (!subSid || !mk) return
    setPatternSubPhase("module")
    setPatternBlockMatching(true)
    setPatternBlockMatchError(false)
    setPatternBlockMatches([])
    let pageSpecMd = ""
    if (selectedItem?.file) {
      const mdResult = await readPagePatternMd(selectedItem.file)
      if (mdResult.success && mdResult.content) {
        // 输入完整数据
        const sepIdx = mdResult.content.indexOf('\n---\n');
        if(sepIdx === -1) {
          pageSpecMd = mdResult.content
        } else {
          const firstPart = mdResult.content.slice(0, sepIdx + 5);
          const rest = mdResult.content.slice(sepIdx + 5);
          pageSpecMd = firstPart + rest.replaceAll('\n---\n', '')
        }
      } 
    }
    const ui = patternUserInput() || selectedItem?.name || ""
    const prompt = `[模块匹配]\n\nPattern: ${selectedItem?.name ?? ""} (ID: ${selectedItem?.id ?? ""})\n\n【1.典型页面规范】\n${pageSpecMd || "（未获取到页面规范，请基于 Pattern 名称自行推演）"}\n\n【2.用户业务需求描述】\n${ui}`
    const ok = await sendMessage(subSid, prompt, mk)
    if (!ok) {
      console.error("[MakePage] select pattern sub failed")
      setPatternBlockMatching(false)
      setPatternSubPhase("match")
    }
  }

  /** IntentConfirmCard onConfirm：用户选定 block → 下载 content → 保存 pattern 数据到 outputs（不生成 HTML） */
  async function handleConfirmPatternPage(_answers?: IntentConfirmAnswers, _enrichedInput?: string, selectedBlocks?: BlockModuleItem[]) {
    const mainSid = patternSubParentSessionId() ?? params.id
    // 立即关闭弹框
    setPatternMatches(null)
    setPatternBlockMatches([])
    setPatternBlockMatching(false)
    if (!mainSid) { handleEndPatternPage(); return }
    let blocksToSend: BlockModuleItem[] = []
    if (selectedBlocks && selectedBlocks.length > 0) {
      try { blocksToSend = (await getBlockContent({ results: selectedBlocks }, mainSid)).results } catch (err) { console.error("[MakePage] getBlockContent failed", err) }
    }
    // 保存 pattern 数据到 session 的 outputs 目录（不生成 HTML，不调用 agent）
    const folderProjDir = projectDir()
    if (folderProjDir) {
      const api = getDesktopApi()
      if (api?.writeFileBuffer) {
        const sep = folderProjDir.includes("\\") ? "\\" : "/"
        const outputsDir = [folderProjDir, ".octo", mainSid, "outputs"].join(sep)
        const encoder = new TextEncoder()
        const payload = JSON.stringify({
          blocks: blocksToSend.map(({ id: _id, file: _file, preview: _preview, ...rest }) => rest),
        }, null, 2)
        try {
          const filePath = [outputsDir, "pattern.json"].join(sep)
          const buffer = encoder.encode(payload).buffer as ArrayBuffer
          await api.writeFileBuffer(filePath, buffer)
        } catch (err) { console.error("[MakePage] write pattern.json failed:", err) }
      }
    }
    // 保存完成后刷新右侧文件管理页面，显示新生成的 pattern.json
    setFilesRefreshKey(k => k + 1)
    void historyController.onFileRefresh(tabStore.tabs())
    // 结束 pattern 模式流程并退出
    handleEndPatternPage()
  }

  /** 用户点击 [退出] → 中止子 session + 退出 */
  function handleEndPatternPage() {
    const subSid = activePatternSessionId()
    if (subSid) sdk.client.session.abort({ sessionID: subSid }).catch(() => {})
    setActivePatternSessionId(null)
    setPatternSubParentSessionId(null)
    setPatternSubPhase("match")
    setOptimisticPatternIntent(false)
    setPatternMatches(null)
    setPatternBlockMatches([])
    setPatternBlockMatching(false)
    setPatternBlockMatchError(false)
    setPatternSubEnriching(false)
    setPatternEnded(true)
    setShowPatternPageConfirm(false)
    const sid = params.id
    if (sid) {
      localStorage.setItem(PATTERN_SUB_ENDED_LS + sid, "true")
      localStorage.removeItem(PATTERN_SUB_USER_INPUT_LS + sid)
      localStorage.removeItem(PATTERN_SUB_STEP_LS + sid)
    }
  }

  // ── 设计规划阶段引导 ─────────────────────────────
  // 进入设计规划：用户点击 AddonMenu「进入设计规划」→ 弹出确认弹窗 → 确认后创建子 session

  // 进入规划后立即置位，防止 API 请求期间重复创建子 session。
  const [optimisticIntentResolved, setOptimisticIntentResolved] = createSignal(false)
  // 记录用户已结束该 session 的规划状态,防止下次 AddonMenu 重新进入
  const [planEndedForSession, setPlanEndedForSession] = createSignal<string | null>(null)
  // 控制已有 session 的确认弹窗是否显示
  const [showPlanConfirm, setShowPlanConfirm] = createSignal(false)
  createEffect(on(() => params.id, () => {
    setOptimisticIntentResolved(false)
    setOptimisticPatternIntent(false)
    if (params.id) clearPlanComposerCapsule()
  }, { defer: true }))

  /** AddonMenu「进入设计规划」→ 初始页显示胶囊，已有 session 显示确认弹窗 */
  function handleOpenPlanConfirm() {
    if (!activeModelKey()) return
    if (!params.id) {
      if (planComposerActive()) return
      setPlanComposerCapsule(true)
      return
    }
    if (activePlanSessionId() || optimisticIntentResolved()) return
    setShowPlanConfirm(true)
  }

  /** 用户确认进入规划 → 创建已有主 session 的规划子 session */
  // 跟踪 handleEnterPlan 是否正在进行中，防止 sync.data.session 更新触发 effect 错误清除状态
  let _enteringPlan = false

  async function handleEnterPlan() {
    const sid = params.id
    const modelKey = activeModelKey()
    if (!sid || !modelKey) return
    if (optimisticIntentResolved()) return

    const editor = proseMirrorRef1?.isAlive() ? proseMirrorRef1 : proseMirrorRef2?.isAlive() ? proseMirrorRef2 : undefined
    const skills = editor?.getMentions?.().filter((mention) => mention.type === "skill") ?? []
    const composerText = editor?.getText?.() ?? ""

    setOptimisticIntentResolved(true)
    setPlanEndedMap(prev => ({ ...prev, [sid]: false }))
    localStorage.removeItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + sid)

    try {
      const dir = sdk.directory
      if (!dir) throw new Error("No directory")

      const userMsgs = userMessages()
      // 跳过自动压缩回填轮(replay/continue),取真正的最后一条用户输入
      const lastUserMsg = userMsgs.findLast((m) => !isHiddenCompactionTurn(sync.data.part[m.id]))
      const rawText = lastUserMsg
        ? (sync.data.part[lastUserMsg.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
        : composerText
      const userInput = rawText.replace(/^[\s\S]*?---\n/, "").trim()
      const initialPrompt = userInput
        ? `请分析以下用户需求，提取有用信息填写到策略表单字段中：\n\n${userInput}`
        : "请分析当前会话上下文，提取有用信息填写到策略表单字段中。"

      const result = await sdk.client.session.create({ directory: dir, parentID: sid, agent: "octo_make_plan" })
      const childSession = result.data as Session | undefined
      if (!childSession) throw new Error("Failed to create plan session")

      await sync.session.sync(childSession.id)
      loadedChildSessions.add(childSession.id)
      _enteringPlan = true
      setChildSessionIDs((prev) => {
        const next = new Set(prev)
        next.add(childSession.id)
        return next
      })
      setPlanChildSessionIDs((prev) => {
        const next = new Set(prev)
        next.add(childSession.id)
        return next
      })
      setActivePlanSessionId(childSession.id)
      localStorage.setItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + sid, childSession.id)
      _planChildSessionCache[sid] = childSession.id
      setPlanParentSessionId(sid)
      _enteringPlan = false
      savePlanSkillHandoff(sid, childSession.id, skills.map((skill) => ({ name: skill.name, label: skill.label })))

      setResultViewMode("plan")
      setPlanPhaseMap(prev => ({ ...prev, [sid]: "strategy" }))
      setUserChangedPhase(false)
      setManualStrategyFormData({})
      sdk.client.session.prompt({
        sessionID: childSession.id,
        agent: "octo_make_plan",
        ...getModelRequest(modelKey),
        extra: MANUAL_INTERACTION,
        parts: [{ type: "text", text: initialPrompt }],
      }).catch((err: any) => {
        console.error("[MakePage] prompt child agent failed", err)
        setOptimisticIntentResolved(false)
        showOctoToast({ title: "发送失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
      })
    } catch (err) {
      console.error("[MakePage] enter plan failed", err)
      setOptimisticIntentResolved(false)
      setActivePlanSessionId(null)
      setPlanParentSessionId(null)
      setPlanChildSessionIDs(new Set<string>())
      setHasChildPlanSession(false)
      showOctoToast({ title: "进入规划模式失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
    }
  }

  // 底部跟随:follow 默认开,只有真实用户输入(上滚 wheel/触摸/滚动条拖拽/滚动键/选中文字)
  // 能关闭;RO 在内容高度变化时同帧锁底。虚拟化器的程序化滚动修正(virtua 估算→实测调整、
  // 浏览器越界 clamp)不伴随输入,不可能误关 follow——旧 markAuto/isAuto 时间窗机制在
  // 刷新/切换 session 时反复出现"先落底又跳回顶部"的竞争,从根上消除。
  const autoScroll = createFollowScroll()

  // 数据就绪(session 切换/首次加载)即恢复跟随并锁底;settle=true 让首载收敛期把
  // 估算→实测的位置修正让给虚拟化器(RO 不与之互抢抽动),稳定后自动补终锁。
  // lockedFor 闩锁:同一 session 只锁一次。

  let lockedFor: string | undefined
  createEffect(
    on(
      () => [params.id, sessionMessagesLoaded()] as const,
      ([id, loaded]) => {
        if (!id || !loaded) return
        if (lockedFor === id) return
        lockedFor = id
        autoScroll.lockBottom(true)
      },
    ),
  )

  const [viewportOverflows, setViewportOverflows] = createSignal(true)
  createEffect(() => {
    const content = chatContentEl()
    if (!content) return
    const observer = new ResizeObserver(() => {
      const el = chatViewportEl()
      if (el) setViewportOverflows(el.scrollHeight > el.clientHeight + 100)
    })
    observer.observe(content)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    const id = params.id
    if (!id || !sessionMessagesLoaded()) return
    if (viewportOverflows()) return
    if (!untrack(() => sync.session.history.more(id))) return
    void sync.session.history.loadMore(id, 200)
  })

  createEffect(() => {
    const id = params.id
    if (!id) return
    sync.session.setActive(id, true)
    onCleanup(() => sync.session.setActive(id, false))
  })

  createEffect(
    on(childSessionIDs, (current, prev) => {
      for (const id of current) {
        if (!prev?.has(id)) sync.session.setActive(id, true)
      }
      for (const id of prev ?? []) {
        if (!current.has(id)) sync.session.setActive(id, false)
      }

    }),
  )
  // 组件卸载时统一注销子会话保护
  onCleanup(() => {
    for (const id of childSessionIDs()) sync.session.setActive(id, false)
  })

  // 对话区视口/内容元素（供 TurnAnchorNav 响应式读取；autoScroll.scrollRef 本身是 ref setter）
  const [chatViewportEl, setChatViewportEl] = createSignal<HTMLElement | undefined>(undefined)
  const [chatContentEl, setChatContentEl] = createSignal<HTMLElement | undefined>(undefined)

  // 真分页:滚动接近顶部时增量拉取更早的历史。prepend 在视口上方增长——浏览器保持绝对
  // scrollTop 会让正在看的内容被顶走,须按高度差补偿(loadMessages 的 Solid batch 同步
  // flush,await 返回时 DOM 已更新,立即补偿即可)。
  const [historyLoading, setHistoryLoading] = createSignal(false)
  const maybeLoadHistory = () => {
    // 只有用户主动离开底部(follow=false)才向上加载历史——顺带堵掉刷新时 scrollTop≈0
    // 瞬时 scroll 事件误触发 prepend 的隐患(跟随态下浏览器始终在底部,本来也不该加载)
    const sid = params.id
    const vp = chatViewportEl()
    if (autoScroll.follow()) return
    if (!sid || !vp || vp.scrollTop > 400) return
    if (!sync.session.history.more(sid)) return
    setHistoryLoading(true)
    // 手动 scrollTop 补偿保持视觉位置
    const prevHeight = vp.scrollHeight
    const prevTop = vp.scrollTop
    void sync.session.history
      .loadMore(sid, MAKE_INITIAL_MESSAGE_PAGE)
      .then(() => {
        const el = chatViewportEl()
        if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight)
      })
      .catch(() => {})
      .finally(() => setHistoryLoading(false))
  }

  // 回顶部(锚点轨道 ⤒):循环拉完全部剩余历史再跳顶。数据拉取是纯 IO(渲染由虚拟化
  // + Markdown 可见才解析兜底),拉完后 scrollToIndex(0) 跳顶。
  const [jumpToTopLoading, setJumpToTopLoading] = createSignal(false)
  const hasMoreHistory = createMemo(() => !!params.id && sync.session.history.more(params.id))
  const jumpToTop = async () => {
    const sid = params.id
    if (!sid || jumpToTopLoading()) return
    setJumpToTopLoading(true)
    setHistoryLoading(true)
    try {
      let guard = 0
      while (sync.session.history.more(sid) && guard++ < 100) {
        await sync.session.history.loadMore(sid, 200)
      }
      // 直接操作滚动元素跳顶(瞬时),让 Virtualizer 通过 scroll 事件感知并跟随。
      // release() 关闭 follow——RO 不再在 Virtualizer 为 TOP 行重渲染时把视图拉回底部。
      requestAnimationFrame(() => {
        const el = chatViewportEl()
        if (el) {
          autoScroll.release()
          el.scrollTo({ top: 0, behavior: "auto" })
        }
      })
    } finally {
      setHistoryLoading(false)
      setJumpToTopLoading(false)
    }
  }

  // Bug 修复 B：切换 session 时重置 ResultViewer 的 Tabs 和关闭 popover
  // 同时尝试恢复当前主 session 的设计规划子 session（包括初次渲染和切换时）
  // tabsRestoredFor:已恢复(或确认无存档)tabs 的 session id——latch 语义见下方恢复块
  let tabsRestoredFor: string | undefined
  createEffect(on(
    () => [params.id, sync.data.session, resultViewerReady()] as const,
    ([newSid, allSessions], prev) => {
      const prevSid = prev?.[0] ?? null
      // 导航到 /make（无 session）时清除规划状态,防止泄漏到新会话
      if (!newSid) {
        if (prevSid) {
          // tabs 保留在内存中(此分支不 reset),但仍保存一份最新状态:
          // 后续从 /make 直接进入其他 session 时 prevSid 为 null,无处再存
          persistTabsFor(prevSid, true)
          setActivePlanSessionId(null)
          setPlanParentSessionId(null)
          clearPlanComposerCapsule()
          setChildSessionIDs(new Set<string>())
          loadedChildSessions.clear()
          resetCriticSessions()
          setPlanChildSessionIDs(new Set<string>())
          setHasChildPlanSession(false)
          setResultViewMode("files")
          if (prevSid) setPlanPhaseMap(prev => ({ ...prev, [prevSid]: "strategy" }))
          setManualStrategyFormData({})
          setPhase2Pending(false)
          // 清理 patternPage 状态
          setActivePatternSessionId(null)
          setPatternSubParentSessionId(null)
          setPatternSubPhase("match")
          setPatternMatches(null)
          setPatternBlockMatches([])
          setPatternBlockMatching(false)
          setPatternBlockMatchError(false)
          setPatternSubEnriching(false)
          setPatternEnded(false)
          setPatternPageCapsule(false)
          setOptimisticPatternIntent(false)
          setShowPatternPageConfirm(false)
        }
        return
      }
      // 仅在 session 实际切换时重置 tabs:本 effect 还依赖 sync.data.session,
      // 同一 session 内后台列表更新(warmSessions/首次加载)替换引用也会重跑,无条件 reset 会清空已打开的 tabs
      if (newSid !== prevSid) {
        // 把当前 session 的 design-plan 编辑持久化到 snapshotStore（由 updateTabContent 覆盖），
        // 这样 tabStore.reset() 后，切回时 plan tab 能恢复用户上次的编辑，而不是被 agent 重新输出覆盖。
        persistActivePlanDraft()
        // 切走前保存 tab 状态(含空态),供切回时恢复
        persistTabsFor(prevSid, true)
        tabStore.reset()
      }
      // preservingPlanNavigation 时也要清理 patternPage 状态（新建 session 场景）
      if (newSid !== prevSid && _enteringPlan) {
        setPatternEnded(false)
        setPatternPageCapsule(false)
        setOptimisticPatternIntent(false)
        setActivePatternSessionId(null)
        setPatternSubParentSessionId(null)
        setPatternSubPhase("match")
        setPatternMatches(null)
        setPatternBlockMatches([])
        setPatternBlockMatching(false)
        setPatternBlockMatchError(false)
        setPatternSubEnriching(false)
      }
      // 仅在 session 实际切换时清理规划状态,避免 handleEnterPlan 等操作
      // 触发 sync.data.session 更新后重新进入此 effect 时错误地清除状态。
      if (newSid !== prevSid && !_enteringPlan) {
        // 缓存前一个 session 的规划子 session，切回时立即恢复
        if (prevSid && activePlanSessionId()) {
          _planChildSessionCache[prevSid] = activePlanSessionId()!
          localStorage.setItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + prevSid, activePlanSessionId()!)
        }
        // 缓存前一个 session 的 patternPage 子 session，切回时立即恢复
        if (prevSid && activePatternSessionId()) {
          _patternSubChildCache[prevSid] = activePatternSessionId()!
          localStorage.setItem(PATTERN_SUB_CHILD_LS + prevSid, activePatternSessionId()!)
          // 缓存用户输入，切回时恢复 patternPage 匹配弹窗所需的状态
          const cachedInput = patternUserInput()
          if (cachedInput) localStorage.setItem(PATTERN_SUB_USER_INPUT_LS + prevSid, cachedInput)
          else localStorage.removeItem(PATTERN_SUB_USER_INPUT_LS + prevSid)
        }
        // 清理前一个 session 的子 session 记录(按 session 缓存,切回时批量恢复消除级联)
        if (prevSid) _childSessionCache.set(prevSid, new Set(childSessionIDs()))
        const cachedChildren = newSid ? _childSessionCache.get(newSid) : undefined
        if (cachedChildren && cachedChildren.size > 0) {
          // 切回:一次性恢复子会话集(1 次 signal 写 = 1 次 userMessages 重算)
          // + 预标记 loadedChildSessions(ensureChildSession 全部跳过,不级联)
          // 子会话数据在 sync store 全局缓存里,无需重新 sync
          setChildSessionIDs(new Set(cachedChildren))
          for (const id of cachedChildren) loadedChildSessions.add(id)
        } else {
          // 首次进入:清空,由 ensureChildSession 逐个填充
          setChildSessionIDs(new Set<string>())
          loadedChildSessions.clear()
        }
        setActivePlanSessionId(null)
        setPlanParentSessionId(null)
        clearPlanComposerCapsule()
        setPlanChildSessionIDs(new Set<string>())
        setHasChildPlanSession(false)
        setResultViewMode("files")
        setPlanPhaseMap(prev => ({ ...prev, [newSid!]: "strategy" }))
        setUserChangedPhase(false)  // 重置手动切换标记
        setManualStrategyFormData({})
        setPhase2Pending(false)
        // 清理 patternPage 状态
        setActivePatternSessionId(null)
        setPatternSubParentSessionId(null)
        setPatternSubPhase("match")
        setPatternMatches(null)
        setPatternBlockMatches([])
        setPatternBlockMatching(false)
        setPatternBlockMatchError(false)
        setPatternSubEnriching(false)
        setPatternEnded(false)
        setShowPatternPageConfirm(false)
        setPatternPageCapsule(false)
          setPlanEndedMap(prev => ({ ...prev, [newSid!]: false }))  // 复位结束状态，新 session 的恢复逻辑会重新设置
      }
      // 恢复该 session 上次打开的 tabs(切换切回/刷新/跨页面返回均走此路径)。位于通用
      // 重置块(设 files)之后、plan 恢复之前:活跃 plan session 仍由下方 plan 恢复逻辑
      // 优先进 plan 视图(保持既有行为)。
      // (sync.data.session 引用替换)latch 已等 → 跳过,保留原有防误恢复语义。
      if (newSid && newSid !== tabsRestoredFor && resultViewerReady()) {
        const savedTabs = loadSessionTabs(newSid)
        if (savedTabs && savedTabs.tabs.length > 0) {
          tabStore.restoreTabs(savedTabs.tabs, savedTabs.activeId)
          setResultViewMode("tabs")
          tracker.interaction({ module: "design", name: "restore-tabs", extend: JSON.stringify({ count: savedTabs.tabs.length }) })
        }
        tabsRestoredFor = newSid
      }
      // 尝试恢复当前主 session 的设计规划子 session（仅在 session 实际切换时）
      let restoredPlanSid: string | null = null
      if (newSid !== prevSid) {
        // 从 session 切换缓存中恢复（即时恢复，无需等 Phase 2 异步）
        if (newSid && _planChildSessionCache[newSid]) {
          restoredPlanSid = _planChildSessionCache[newSid]
        }
        // 第一阶段：从 sync.data.session 同步扫描（同会话内切换生效）
        // 只恢复非归档的活跃子 session
        if (allSessions) {
          for (const s of allSessions) {
            if ((s as any).parentID === newSid && (s as any).agent === "octo_make_plan" && !(s as any).time?.archived) {
              setChildSessionIDs((prev) => { const next = new Set(prev); next.add(s.id); return next })
              void syncChildSessionOnce(s.id, "plan-scan")
              restoredPlanSid = s.id
              break
            }
          }
        }
        if (restoredPlanSid) {
          // 规划子 session 已被当前恢复流程识别，先恢复为进行中状态；只有明确的结束标记才进入只读状态。
          setPlanEndedForSession(null)
          setPlanEndedMap(prev => ({ ...prev, [newSid!]: false }))
          const planSid = restoredPlanSid
          // 检查是否已被用户退出（持久化标记）
          const isEnded = !!localStorage.getItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + newSid)
          if (isEnded) {
            // 已退出：只保留历史记录，不恢复为活跃状态；但不能阻止后续统一子 Session 恢复。
            if (!loadedChildSessions.has(planSid)) {
              setChildSessionIDs((prev) => { const next = new Set(prev); next.add(planSid); return next })
              void syncChildSessionOnce(planSid, "plan-ended")
            }
            setPlanEndedForSession(newSid)
            setPlanEndedMap(prev => ({ ...prev, [newSid!]: true }))
          }

          if (!isEnded) {
          if (!loadedChildSessions.has(planSid)) {
            setChildSessionIDs((prev) => { const next = new Set(prev); next.add(planSid); return next })
            void syncChildSessionOnce(planSid, "plan-restore")
          }
          // 检测子 session 是否已被确认
          // 已确认的子 session 只保留历史记录，不恢复为活跃状态
          const childMessages = sync.data.message?.[planSid]
          const childParts = sync.data.part

          // 扫描 design-plan artifact
          const planArtifact = scanDesignPlanFromMessages(childMessages, childParts, planSid)
          const planIdent = planArtifact?.artifactIdentifier

          // 使用 isPlanConfirmed 检测确认状态（包括 [confirm-plan] 和 text/html artifact）
          // [confirm-plan] 发送给主 session，需同时检查主 session 消息流
          let isConfirmed = planIdent ? isPlanConfirmed(childMessages, childParts, planIdent) : false
          if (!isConfirmed && planIdent && newSid) {
            isConfirmed = isPlanConfirmed(sync.data.message?.[newSid], sync.data.part, planIdent)
          }

          // 检测子 session 消息流中是否已有 design-plan artifact
          const hasDesignPlan = childMessages?.some((m: any) => {
            if (m.role !== "assistant") return false
            const text = (childParts?.[m.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
            return text?.includes('type="text/design-plan"')
          })

          if (isConfirmed) {
            // 已确认：只保留历史记录，不设为活跃
            setPlanChildSessionIDs(new Set<string>())
            setHasChildPlanSession(false)
            setPlanEndedForSession(newSid)
            setPlanEndedMap(prev => ({ ...prev, [newSid!]: true }))
            localStorage.setItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + newSid, "true")
            // 设置 planPhase 为 generate，以便用户点击 tab 时正确显示第二阶段内容
            setPlanPhaseMap(prev => ({ ...prev, [newSid!]: hasDesignPlan ? "generate" : "strategy" }))
            // 清理 localStorage 缓存
            localStorage.removeItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + newSid)
            delete _planChildSessionCache[newSid]
          } else {
            // 未确认：恢复为活跃状态
            setActivePlanSessionId(planSid)
            setPlanParentSessionId(newSid)
            setHasChildPlanSession(true)
            setResultViewMode("plan")
            setPlanPhaseMap(prev => ({ ...prev, [newSid!]: hasDesignPlan ? "generate" : "strategy" }))
          }
          }
        }
      }
      setMentionState(null)
      setSlashState(null)

      // ── ict_pattern 子 session 恢复 ──────────────────
      let restoredPatternSubSid: string | null = null
      if (newSid !== prevSid) {
      if (newSid && _patternSubChildCache[newSid]) restoredPatternSubSid = _patternSubChildCache[newSid]
      // 从 sync.data.session 同步扫描
      if (allSessions) {
        for (const s of allSessions) {
          if ((s as any).parentID === newSid && (s as any).agent === "ict_pattern" && !(s as any).time?.archived) {
            setChildSessionIDs((prev) => { const n = new Set(prev); n.add((s as any).id); return n })
            void syncChildSessionOnce((s as any).id, "pattern-scan")
            restoredPatternSubSid = (s as any).id
            break
          }
        }
      }
      if (restoredPatternSubSid) {
        const patternSid = restoredPatternSubSid
        // 检查是否已被用户退出（持久化标记）
        const isPatternEnded = !!localStorage.getItem(PATTERN_SUB_ENDED_LS + newSid)
        if (isPatternEnded) {
          // 已退出：只保留历史记录，不恢复为活跃状态（仍同步子 session 消息供查看）
          if (!loadedChildSessions.has(patternSid)) {
            setChildSessionIDs((prev) => { const n = new Set(prev); n.add(patternSid); return n })
            void syncChildSessionOnce(patternSid, "pattern-ended")
          }
          setPatternEnded(true)
        } else {
          // 确保子 session 消息已同步（类似 plan 模式恢复逻辑），
          // 这样 patternSubMatchScanned / moduleListScanned memo 才能重新计算，
          // 进而触发 enrich effect 恢复页面匹配弹窗 / 模块匹配弹窗数据
          if (!loadedChildSessions.has(patternSid)) {
            setChildSessionIDs((prev) => { const n = new Set(prev); n.add(patternSid); return n })
            void syncChildSessionOnce(patternSid, "pattern-restore")
          }
          lastEnrichedPatternMatchMsgId = null
          lastEnrichedModuleListMsgId = null
          setActivePatternSessionId(restoredPatternSubSid)
          setPatternSubParentSessionId(newSid)
          // 恢复用户输入（handleMatchPattern Phase 2 拼装所需）
          setPatternUserInput(localStorage.getItem(PATTERN_SUB_USER_INPUT_LS + newSid) ?? "")
          const subMsgs = sync.data.message?.[restoredPatternSubSid]
          const hasModuleList = subMsgs?.some((m: any) => {
            if (m.role !== "assistant") return false
            const text = (sync.data.part?.[m.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
            return text?.includes("<module-list>")
          })
          // agent 未响应 <module-list> 时，检查用户是否已发过 [模块匹配] 请求
          // 如果已发送（用户点"跳过"/"下一步"进入 Phase 2），也应恢复到 module 阶段
          const hasModuleMatchPrompt = subMsgs?.some((m: any) => {
            if (m.role !== "user") return false
            const text = (sync.data.part?.[m.id] ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
            return text?.includes("[模块匹配]")
          })
          setPatternSubPhase(hasModuleList || hasModuleMatchPrompt ? "module" : "match")
        }
      }
      }

      // 会话切换时统一恢复子 session：一次 session.children 查询完成发现、过滤与同步。
      // 同一 session 的 sync.data.session 更新不再重复触发网络恢复；新子 session 由创建流程直接登记。
      if (newSid !== prevSid) {
        const capturedSid = newSid!
        // M10-D-5：切换会话后，上一个会话的恢复失败提示不再属于当前界面。
        for (const [sid, toastId] of childRestoreToasts) {
          if (sid === capturedSid) continue
          dismissOctoToast(toastId)
          childRestoreToasts.delete(sid)
        }
        setPhase2Pending(true)
        resetCriticSessions()
        void restoreCriticSessionsFor(capturedSid)
        void restoreChildSessionsFor(capturedSid)
          .then((restored) => {
            // M10-D-5：先登记结果——存在但同步失败的子会话要提示并提供重试入口。
            childRestoreFailures.record(capturedSid, restored)
            if (params.id !== capturedSid || !restored) return

            // 缓存/同步扫描得到的 Plan/Pattern ID 必须经过当前子会话列表校验：
            // 过期 ID 回退到最近更新的有效子会话；结束状态只禁止激活，不阻止历史同步。
            const planDecision = decideCachedChildRestore({
              cachedID: restoredPlanSid,
              activeID: activePlanSessionId(),
              latest: restored.plan,
              ended: !!localStorage.getItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + capturedSid),
              syncFailed: !!restored.plan && restored.failed.has(restored.plan.id),
            })
            if (planDecision.action === "activate") {
              if (restoredPlanSid && activePlanSessionId() === restoredPlanSid) setActivePlanSessionId(null)
              localStorage.setItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + capturedSid, planDecision.id)
              _planChildSessionCache[capturedSid] = planDecision.id
              setPlanEndedForSession(null)
              setPlanEndedMap(prev => ({ ...prev, [capturedSid]: false }))
              setActivePlanSessionId(planDecision.id)
              setPlanParentSessionId(capturedSid)
              setHasChildPlanSession(true)
              setResultViewMode("plan")
              setPlanPhaseMap(prev => ({ ...prev, [capturedSid]: "strategy" }))
            } else if (planDecision.action === "ended") {
              if (restoredPlanSid && activePlanSessionId() === restoredPlanSid) setActivePlanSessionId(null)
              if (planDecision.id) {
                localStorage.setItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + capturedSid, planDecision.id)
                _planChildSessionCache[capturedSid] = planDecision.id
              }
              setPlanEndedForSession(capturedSid)
              setPlanEndedMap(prev => ({ ...prev, [capturedSid]: true }))
            } else if (planDecision.action === "clear") {
              if (activePlanSessionId() === restoredPlanSid) setActivePlanSessionId(null)
              setPlanParentSessionId(null)
              setHasChildPlanSession(false)
              localStorage.removeItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + capturedSid)
              delete _planChildSessionCache[capturedSid]
              if (resultViewMode() === "plan") setResultViewMode("files")
            }

            const patternDecision = decideCachedChildRestore({
              cachedID: restoredPatternSubSid,
              activeID: activePatternSessionId(),
              latest: restored.pattern,
              ended: !!localStorage.getItem(PATTERN_SUB_ENDED_LS + capturedSid),
              syncFailed: !!restored.pattern && restored.failed.has(restored.pattern.id),
            })
            if (patternDecision.action === "activate") {
              if (restoredPatternSubSid && activePatternSessionId() === restoredPatternSubSid) {
                setActivePatternSessionId(null)
              }
              localStorage.setItem(PATTERN_SUB_CHILD_LS + capturedSid, patternDecision.id)
              _patternSubChildCache[capturedSid] = patternDecision.id
              lastEnrichedPatternMatchMsgId = null
              lastEnrichedModuleListMsgId = null
              setActivePatternSessionId(patternDecision.id)
              setPatternSubParentSessionId(capturedSid)
              setPatternUserInput(localStorage.getItem(PATTERN_SUB_USER_INPUT_LS + capturedSid) ?? "")
            } else if (patternDecision.action === "ended") {
              if (restoredPatternSubSid && activePatternSessionId() === restoredPatternSubSid) {
                setActivePatternSessionId(null)
              }
              if (patternDecision.id) {
                localStorage.setItem(PATTERN_SUB_CHILD_LS + capturedSid, patternDecision.id)
                _patternSubChildCache[capturedSid] = patternDecision.id
              }
              setPatternEnded(true)
            } else if (patternDecision.action === "clear") {
              if (activePatternSessionId() === restoredPatternSubSid) {
                setActivePatternSessionId(null)
                setPatternSubParentSessionId(null)
              }
              localStorage.removeItem(PATTERN_SUB_CHILD_LS + capturedSid)
              delete _patternSubChildCache[capturedSid]
            }
          })
          .catch((error) => {
            console.warn("[MakePage] restore child sessions failed", {
              sessionID: capturedSid,
              error: String(error),
            })
            // M10-D-5：整次恢复抛错同样不能让操作员以为「没有子会话」。
            childRestoreFailures.failed(capturedSid)
          })
          .finally(() => {
            if (params.id === capturedSid) setPhase2Pending(false)
          })
      }
      return

    },
  ))

  // 当子 session 消息流更新时检测确认状态（异步恢复后的延迟检测）
  // 同时也用于 planConfirmPending 期间检测子 agent 的最终状态
  // 以及跨重启后子 agent 最终状态的持久化检测
  // 这个 effect 触发 childPlanConfirmed memo 重新计算
  createEffect(on(
    () => {
      // 依赖 childSessionIDs 中所有子 session 的消息流，确保跨重启也能检测到
      const childIds = [...childSessionIDs()]
      return childIds.map(id => sync.data.message?.[id]?.length).filter(v => v !== undefined)
    },
    () => {
      const mainSid = params.id
      if (!mainSid) return

      // 遍历所有子 session 检测确认状态
      const childIds = [...childSessionIDs()]
      for (const childId of childIds) {
        const messages = sync.data.message?.[childId]
        if (!messages) continue
        const planCardFromChild = scanDesignPlanFromMessages(messages, sync.data.part, childId)
        if (!planCardFromChild) continue
        const ident = planCardFromChild.artifactIdentifier
        if (!ident) continue
        const isConfirmed = isPlanConfirmed(messages, sync.data.part, ident)

        // 子 agent 最终状态已确认，清理状态
        // 无论 planConfirmPending 还是跨重启恢复，只要子 session 消息流中出现了确认标记就处理
        if (isConfirmed) {
          if (planConfirmPending()) {
            setPlanConfirmPending(false)
          }
          // 清除 localStorage 缓存，防止下次恢复时重新进入 plan 模式
          if (mainSid) {
            localStorage.removeItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + mainSid)
            delete _planChildSessionCache[mainSid]
          }
          setPlanChildSessionIDs(new Set<string>())
        setHasChildPlanSession(false)
          setPlanEndedForSession(mainSid)
          clearPlanComposerCapsule()
          if (activePlanSessionId() === childId) {
            setPlanEndedMap(prev => ({ ...prev, [mainSid!]: true }))
            setActivePlanSessionId(null)
            setPlanParentSessionId(null)
          }
          break
        }
      }
    }
  ))

  // 监控主 session 状态：确认后等待主 agent 进入 busy 再切换视图
  createEffect(on(
    () => sync.data.session_status[params.id ?? ""],
    (status) => {
      if (planConfirmPending() && status?.type === "busy") {
        // 主 agent 已开始工作，清理子 session 状态并切换视图
        const mainSid = params.id
        if (mainSid) {
          localStorage.removeItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + mainSid)
          delete _planChildSessionCache[mainSid]
        }
        setPlanConfirmPending(false)
        setPlanEndedForSession(mainSid ?? null)
        setPlanEndedMap(prev => ({ ...prev, [mainSid!]: true }))
        setActivePlanSessionId(null)
        setPlanParentSessionId(null)
        setPlanChildSessionIDs(new Set<string>())
        setHasChildPlanSession(false)
        setManualStrategyFormData({})
        setResultViewMode("files")
      }
    },
    { defer: true }
  ))

    // 监控子 session 状态：子 agent 空闲但无有效 plan 时复位 isGenerating（弱模型格式异常兜底）
  createEffect(on(
    () => {
      const planSid = activePlanForCurrentSession()
      return planSid ? sync.data.session_status[planSid]?.type : null
    },
    (statusType) => {
      if (statusType === "idle" && isGenerating()) {
        // 子 agent 空闲了但 isGenerating 仍为 true，说明模型未输出有效 design-plan
        // 检查是否确实没有 planCard
        const planSid = activePlanForCurrentSession()
        if (!planSid) return
        const card = scanDesignPlanFromMessages(sync.data.message?.[planSid], sync.data.part, planSid)
        if (!card) {
          // 无有效 plan，安全复位
          setIsGenerating(false)
          setPlanPhaseMap(prev => ({ ...prev, [params.id!]: "strategy" }))
          setUserChangedPhase(true)
        }
      }
    },
    { defer: true }
  ))

  // 设计方案(design-plan)显示策略:plan 不再自动占用右侧 ResultViewer。
  // 而是显示为输入框上方的横条(banner),用户主动点击后才把 plan 放进 ResultViewer。
  // 用户一旦查看过(plan tab 已存在),后续 plan 内容更新会通过 openTab 的 existing 分支自动刷新。

  /** 持久化当前 session 中 design-plan tab 的编辑内容到 snapshotStore，
   *  确保切换 session 再切回后用户编辑不被 agent 重新输出覆盖。 */
  function persistActivePlanDraft() {
    const planSid = activePlanSessionId()
    if (!planSid) return
    const planTabPrefix = `plan:${planSid}:`
    for (const tab of tabStore.tabs()) {
      if (tab.type === "design-plan" && tab.id.startsWith(planTabPrefix)) {
        snapshotStore.save(tab)
        refreshSnapshots()
        return
      }
    }
  }

  // ── Tab 激活即水合：有 filePath 的 tab 激活时从服务端读文件内容（复用 handleOpenResult
  //    Step 1 模式），并为 html tab 重建版本历史基线（镜像 handleOpenResult 的 onTabOpen 调用）。──
  const HYDRATE_SKIP_TYPES = ["image", "video", "audio", "pdf", "svg"]
  const hydratedTabs = new Set<string>()
  const hydratingTabs = new Set<string>()
  createEffect(
    on(
      () => [params.id, tabStore.activeId()] as const,
      ([sid, activeTabId]) => {
        if (!sid || !activeTabId) return
        const tab = tabStore.tabs().find((t) => t.id === activeTabId)
        if (!tab || !tab.filePath || /^https?:\/\//i.test(tab.filePath) || tab.subtype === "fastui") return
        if (!tab.content && !HYDRATE_SKIP_TYPES.includes(tab.type) && !hydratingTabs.has(tab.id)) {
          hydratingTabs.add(tab.id)
          void fetch(`${sdk.url}/file/content?path=${encodeURIComponent(tab.filePath)}`, {
            headers: { ...directoryHeader(sdk.directory || ""), ...serverAuthHeaders(sdk.url) },
          })
            .then((response) => (response.ok ? response.json() : null))
            .then((data) => {
              const content = (data as { content?: string } | null)?.content
              if (params.id === sid && content && typeof content === "string") {
                tabStore.updateTabContent(tab.id, content)
              }
            })
            .catch(() => { /* 读盘失败:保留 tab,内容为空(Electron 下 html 仍可经 local:// 预览) */ })
            .finally(() => hydratingTabs.delete(tab.id))
        }
        const historyKey = `${sid}:${tab.id}`
        if (tab.type === "html" && !hydratedTabs.has(historyKey)) {
          hydratedTabs.add(historyKey)
          void historyController.onTabOpen(tab, undefined)
        }
      },
    ),
  )
  /** 用户点击 plan 横条/TabBar 按钮 → 切换到 plan 模式,直接在 ResultViewer 渲染设计规划内容 */
  function handleViewPlan() {
    const plan = planCard()
    if (plan?.id) {
      // 确保 plan tab 存在于 tabStore,以便编辑内容能被持久化
      tabStore.addTabSilently(plan)
    }
    setResultViewMode("plan")
  }

  /** 处理 ResultViewer 内容编辑保存 */
  async function handleContentChange(tabId: string, content: string) {
    // design-plan 在 plan 模式下渲染时,tab 可能未通过 openTab 注册到 tabStore,
    // 导致 updateTabContent 是空操作。首次编辑时先注册。
    if (!tabStore.tabs().find((t) => t.id === tabId)) {
      const plan = planCard()
      if (plan?.id === tabId) {
        tabStore.addTabSilently(plan)
      }
    }
    // 先更新 tabStore
    tabStore.updateTabContent(tabId, content)
    const tab = tabStore.tabs().find((t) => t.id === tabId)

    if (tab) {
      const isDesignPlan = tab.type === "design-plan"
      historyController.beginWrite(tab.id)
      try {
        await persistTabChanges(tab, {
          sessionId: params.id!,
          projectDir: projectDir(),
          sdkUrl: sdk.url,
          sdkDirectory: sdk.directory || "",
          snapshotStore: snapshotStore,
          refreshSnapshots: refreshSnapshots,
          skipSnapshot: !isDesignPlan,
          workspaceKind: workspaceKind(),
        })
        if (!isDesignPlan) {
          await historyController.onUserEdit(tab)
        }
      } finally {
        historyController.endWrite(tab.id)
      }
    }
    // 注：design-plan tab 的编辑不走 persistTabChanges(finalContent 是 draft,
    // 且 agent 端没有对应的 [update-plan] 指令).编辑内容已存在 tabStore +
    // snapshotStore(见 persistActivePlanDraft),切回时从 snapshot 恢复即可,
    // 不需要发消息回灌给 agent,避免 agent 重写 artifact 覆盖用户编辑。
  }

  /** 切换历史版本：交由 controller 处理 */
  async function handleHistorySwitch(entry: VersionEntry) {
    if (effectiveBusy()) return
    const tab = tabStore.tabs().find((t) => t.id === tabStore.activeId())
    if (!tab) return
    tracker.interaction({ module: "design", name: "switch-version", extend: JSON.stringify({ actor: entry.actor }) })
    try {
      await historyController.switchVersion(entry, tab)
    } catch (error) {
      showOctoToast({
        title: "无法切换历史版本",
        description: error instanceof Error ? error.message : String(error),
        variant: "error",
      })
    }
  }

  /** 关闭 tab：关闭最后一个时切换到 files 视图 */
  function handleCloseTab(id: string) {
    const tab = tabStore.tabs().find((t) => t.id === id)
    if (tab) {
      tracker.interaction({ module: "design", name: "close-tab", extend: JSON.stringify({ type: tab.type }) })
      // 关闭被评估的 tab:暂停待修改评估(磁盘数据保留)
      if (tab.filePath && tab.filePath === pendingAssessment()?.fileKey) pauseAssessment()
    }
    tabStore.closeTab(id)
    if (tabStore.tabs().length === 0) {
      layout.focusMode.set(false)
      setResultViewMode("files")
      // 显式保存空态:onPersist 对空列表跳过,不存的话切回会复活已关闭的 tabs
      if (params.id) saveSessionTabs(params.id, [], null)
    }
  }

  // ── session 操作 ──────────────────────────────────────────

  /** 创建新 session 并导航 */
  async function createAndNavigate(): Promise<string | undefined> {
    const dir = sdk.directory
    octoLog("[MakePage] createAndNavigate dir:", dir)
    if (!dir) return
    setSending(true)
    try {
      // 单飞:卡顿期 create 可达 19s,重复触发只创建一次
      const result = await createSessionSingleFlight(`make:${dir}`, () =>
        sdk.client.session.create({ directory: dir, agent: "octo_make" }),
      )
      const session = result.data as Session | undefined
      octoLog("[MakePage] session created:", { id: session?.id, agent: session?.agent, directory: session?.directory })
      if (session) {
        tracker.interaction({ module: "design", name: "new-session" })
        navigate(`/make/${session.id}`)
        return session.id
      }
    } catch (err) {
      console.error("[MakePage] session.create failed", err)
    } finally {
      setSending(false)
    }
    return undefined
  }

  /**
   * 构建 [Artifact Folder] 上下文前缀：产物目录绝对路径 + 已有产物文件列表（供 edit 工具使用）。
   * 文件列表每次调用都重新扫盘，保证新鲜。
   * 代码工作区（workspace 分类 kind=code）不注入产物目录，改注入 [Workspace] 提示词：直接在本工作区内工作，
   * 产物目录声明为工作区目录本身，不注入产物文件列表，edit 的可操作范围不受列表限制；
   * 普通工作区:会话产物目录 + 会话内列表 (原行为)。
   * sendMessage 每轮注入；handleConfirmPlan 直发 prompt/command 绕过 sendMessage，同样用此函数补注入。
   */
  async function buildArtifactFolderPrefix(sessionId: string): Promise<string> {
    const folderProjDir = projectDir()
    if (!folderProjDir || !sessionId) return ""
    // 代码工作区：注入 [Workspace] 提示词（直接在本工作区内读写项目文件），不走产物目录规则。
    // 产物目录声明式映射为工作区目录本身,与 octo_make.txt 中按 [Workspace]/[Artifact Folder]
    // 前缀分流的输出规则一一对应。
    if (kindOf(layout.projects.list().find((x) => x.worktree === folderProjDir)) === "code") {
      return [
        `[Workspace]: ${folderProjDir}`,
        `这是一个代码工作区，用户的代码项目就在此目录中。请直接在本工作区内工作：用 read / write / edit / bash 等工具读写、创建与修改项目文件，相对路径相对工作区根目录解析。本工作区的产物目录（artifact folder）即本工作区目录本身——需要落盘的文件在项目内选择合适位置写入，不要写入 .octo 会话目录，也不要用 <artifact> 标签直接输出产物内容（write / edit 成功后用 <artifact type="text/link"> 返回文件路径除外）。`,
        `---`,
        ``,
      ].join("\n")
    }
    const sep = folderProjDir.includes("\\") ? "\\" : "/"
    const artifactFolder = [folderProjDir, ".octo", sessionId, "outputs"].join(sep)
    let existingList = ""
    try {
      const result = await sdk.client.file.list({ path: `.octo/${sessionId}/outputs` })
      const files = (result.data ?? []).filter((n) => n.type === "file" && !n.name.startsWith("."))
      if (files.length > 0) {
        existingList = [
          ``,
          `[Existing artifacts in this session]`,
          ...files.map((n) => `- ${n.absolute}`),
          `用户在本会话中要求修改此前生成的产物时，请对上面匹配的文件路径使用 edit 工具。若目标文件不在列表中，则改为重新输出完整的 <artifact>，不要编辑此列表之外的文件。`,
        ].join("\n")
      }
    } catch {
      // 目录可能还没创建(还没生成过产物),忽略
    }
    return [
      `[Artifact Folder]: ${artifactFolder}`,
      `优先使用 <artifact> 标签输出，默认不要使用 write 工具。仅当用户明确要求使用 write 工具时，才必须把文件写入此目录内，不得写到其他任何位置。`,
      existingList,
      `---`,
      ``,
    ].filter(Boolean).join("\n")
  }

  /** 发送消息：组装上下文前缀（[Artifact Folder] 等），调用 session.prompt */
  async function sendMessage(sessionId: string, text: string, modelKey: { providerID: string; modelID: string; variant?: string; candidates?: string[]; autoCandidates?: string[] }, mentions?: MentionAttrs[], designSystem?: string, attachmentSnapshot?: Attachment[], timingSessionID?: string, submittedDraft?: any) {
    try {
      const pluginTool = pluginToolSelection()
      // For file chips whose path is in tmps (new-conversation pending downloads), rename the
      // local file into the session's uploads directory and update the chip path before processing.
      const selections = mentions ?? []
      // 设计规划模式:目标会话是规划子会话。skill 不在规划会话执行(octo_make_plan 已禁用 skill),
      // 暂存进 handoff,等 [confirm-plan] 确认后在主会话(octo_make)统一执行。
      const inPlanSession = sessionId === activePlanSessionId()
      const planSkillStash: Array<{ name: string; label: string }> = []
      const baseDir = projectDir()
      const api = getDesktopApi()
      const moveFailed: string[] = []
      if (baseDir && api?.renameFile && api?.fileExists && sessionId) {
        const sep = baseDir.includes("\\") ? "\\" : "/"
        const tmpsMarker = [".octo", "tmps", "make", "uploads"].join(sep)
        const uploadsDir = [baseDir, ".octo", sessionId, "uploads"].join(sep)
        for (const sel of selections) {
          if (sel.type !== "file" && sel.type !== "folder") continue
          const p = sel.path
          if (!p || !p.includes(tmpsMarker)) continue
          try {
            const isFolder = sel.type === "folder"
            const filename = p.split(sep).pop() || sel.name
            let candidate = filename
            let i = 1
            if (isFolder) {
              // Folders: dedup with dirExists (fs.rename fails if target exists)
              while (await api.dirExists?.([uploadsDir, candidate].join(sep))) {
                candidate = `${filename} (${i})`
                i++
              }
            } else {
              // Files: dedup with fileExists
              const dot = filename.lastIndexOf(".")
              const base = dot > 0 ? filename.slice(0, dot) : filename
              const ext = dot > 0 ? filename.slice(dot) : ""
              while (await api.fileExists!([uploadsDir, candidate].join(sep))) {
                candidate = `${base} (${i})${ext}`
                i++
              }
            }
            const newPath = [uploadsDir, candidate].join(sep)
            await api.renameFile!(p, newPath)
            const ref = proseMirrorRef1 ?? proseMirrorRef2
            ref?.updateMentionPath?.(sel.id ?? sel.name, newPath)
            sel.path = newPath
          } catch (err) {
            console.warn("[octo:make] upload-move failed, keep tmps path", { name: sel.name, path: p, err })
            moveFailed.push(sel.name)
          }
        }
      }
      if (moveFailed.length > 0) {
        showOctoToast({ title: "附件迁移失败", description: `${moveFailed.join("、")} 将以原路径发送，可能无法被读取`, variant: "error" })
      }

      // Process mention selections: replace chip text with model format
      let processedText = text
      let displayText = text
      const explicitSkills: Array<{ name: string; label: string }> = []

      for (const sel of selections) {
        if (sel.type === 'skill') {
          if (inPlanSession) {
            planSkillStash.push({ name: sel.name, label: sel.label })
          } else {
            // M14 T2: an explicit @skill selection is a user command, not a
            // reason to scan the whole message for slash tokens. Remove the
            // chip text and keep the chosen skill separately.
            const mention = `@${sel.name}`
            if (processedText.includes(mention)) {
              processedText = processedText.replace(mention, " ")
              explicitSkills.push({ name: sel.name, label: sel.label })
            }
          }
          // chip 在输入框里渲染成 displayName,但 getText 返回的是 @skillName(getDocTextWithMentions 用 attrs.name)。
          // 这里把 displayText 里的 @skillName 同步替换成 @displayName,聊天记录里显示的就跟输入框一致。
          if (sel.label && sel.label !== sel.name) {
            displayText = displayText.replace(`@${sel.name}`, () => `@${sel.label}`)
          }
        } else {
          const noun = sel.type === "folder" ? "这个文件夹" : "这个文件"
          processedText = processedText.replace(`@${sel.name}`, ` 读取${sel.path} ${noun} `)
        }
      }
      // Strip zero-width space (​) used as the chip boundary. Keep a raw copy for
      // command bodies: DSH stores `/goal <objective>` verbatim and indentation
      // must survive, so command arguments must not go through the normal prompt
      // whitespace cleanup below.
      const commandText = processedText.replace(/​/g, "")
      processedText = commandText.replace(/  +/g, ' ').trim()
      
      octoLog("[sendMessage] displayText:", displayText)
      octoLog("[sendMessage] processedText:", processedText)

      // The editor is cleared on submit; clear the submitted mention selection
      // synchronously too. New selections typed while the request is in flight
      // are therefore never cleared by its response (M14 T2).
      setMentionSelections([])
      
      const done = (attachmentSnapshot ?? attachments()).filter(a => a.status === "done")

      // 附件从 tmps 搬进 session/uploads（原子 rename IPC，与 insight 一致）
      const movedPaths = new Map<string, string>()
      {
        const api = getDesktopApi()
        const baseDir = projectDir()
        if (baseDir && typeof api?.movePendingUploadToSession === "function" && sessionId) {
          const pendingFailed: string[] = []
          const pendingFiles = done.filter(a => a.source === 'pending' && a.path)
          await Promise.all(pendingFiles.map(async a => {
            try {
              const newPath = await api.movePendingUploadToSession!(a.path!, baseDir, sessionId)
              movedPaths.set(a.id, newPath)
            } catch (err) {
              console.warn("[octo:make] upload-move failed, keep pending path", { id: a.id, path: a.path, err })
              pendingFailed.push(a.filename)
            }
          }))
          if (movedPaths.size > 0) {
            setAttachments(prev => prev.map(x => movedPaths.has(x.id) ? { ...x, path: movedPaths.get(x.id)!, source: 'local' as const } : x))
          }
          if (pendingFailed.length > 0) {
            showOctoToast({ title: "附件迁移失败", description: `${pendingFailed.join("、")} 将以原路径发送，可能无法被读取`, variant: "error" })
          }
        }
      }
      const resolvedPath = (a: Attachment) => movedPaths.get(a.id) ?? a.path!

      // 非图片（有 path）→ [附件] 清单；图片（有 path）→ vision FilePart{url:file://…}
      const localFiles = done.filter(a => !isImageFile(a.filename) && a.path)
      const localManifest = localFiles.map(a => ({ filename: a.filename, path: resolvedPath(a) }))

      const imageFiles = done.filter(a => isImageFile(a.filename) && a.path)
      const fileParts: FilePartInput[] = imageFiles.map(a => ({
        type: "file",
        mime: a.mime || imageMimeFor(a.filename, "image/png"),
        filename: a.filename,
        url: `file://${encodeFilePath(resolvedPath(a))}`,
      }))

      // The attachments stay in the composer until the command/prompt outcome is
      // known. Command callers clear them only after every command was accepted;
      // the normal prompt path clears just before the request below (M14 T2).

      // ── Artifact folder context（无论命令还是 prompt 路径，都在最开头注入） ──
      // 规划子会话不注入:octo_make_plan 不产文件(write/edit 均 deny),code 工作区的
      // [Workspace] 段(禁 artifact 内容输出/授权改项目文件)与其 strategy-field/
      // design-plan 表单流程直接冲突,normal 的 [Artifact Folder] 对纯对话流程只是噪音。
      const artifactFolderPrefix = inPlanSession ? "" : await buildArtifactFolderPrefix(sessionId)

      // jk-j60099994-replace-with-60062650-octoapp-make-index-1-start
      // jk-j60099994-replace-with-60062650-octoapp-make-index-1-end

      // ── Explicit command / skill detection ──
      // M14 T2: a host command is recognized only when the raw message starts
      // with it, matching DSH's parseCommand boundary. Slash text inside prose,
      // quotes, code fences or URLs stays ordinary text. Explicit @skill chips
      // are commands because the user selected them, wherever they appear.
      octoLogLazy(() => ["[MakePage] slash-detect input:", {
        text,
        cmdCount: sync.data?.command?.length ?? 0,
        cmdNames: sync.data?.command?.map((c) => `${c.name}(${c.source})`) ?? [],
      }])

      // 命令名可能含空格 (chip 名带空格时,如 skillName="my skill"),
      // 按名字长度降序排,优先匹配最长命令,避免 "foo" 抢前缀于 "foo bar"。
      // `/plan` 是 DSH 的 host 命令，不在 in-tree 的 sync.data.command 里；补一个本地描述符，
      // 让命令检测把它交给 session.command（服务端会转发到 DSH 的 /plan）。
      const commandByName = new Map<string, { name: string; description?: string; source?: string }>()
      for (const command of sync.data.command) commandByName.set(command.name, command)
      if (!commandByName.has("plan")) {
        commandByName.set("plan", { name: "plan", description: "Enter or leave plan mode", source: "command" })
      }
      for (const command of dshCommands() ?? []) {
        if (!commandByName.has(command.name)) {
          commandByName.set(command.name, {
            name: command.name,
            description: command.description,
            source: "command",
          })
        }
      }
      const sortedCommands = [...commandByName.values()].sort((a, b) => b.name.length - a.name.length)

      const rawText = text.replace(/​/g, "")
      const hostMatch = (() => {
        if (!rawText.startsWith("/")) return undefined
        for (const c of sortedCommands) {
          const fullCmd = `/${c.name}`
          if (!rawText.startsWith(fullCmd)) continue
          const nextChar = rawText[fullCmd.length]
          if (nextChar === undefined || /\s/.test(nextChar)) return { cmd: c, start: 0, end: fullCmd.length }
        }
        return undefined
      })()

      // M14 T1: command bodies keep the raw newlines, indentation and repeated
      // spaces. Only the command name and its single separator are removed.
      let cleanPrompt = hostMatch ? stripHostCommand(commandText, hostMatch.cmd.name) : commandText

      const cmdSegments: { cmd: string; args: string; source: string }[] = []
      let hasCommand = false

      if (hostMatch) {
        // 规划模式:手输 /skill 也不在规划子会话执行,与 @ 路径一样暂存 handoff,文本走 prompt 兜底
        if (inPlanSession && hostMatch.cmd.source === "skill") {
          octoLog("[MakePage] slash-detect skill skipped in plan session:", {
            cmdName: hostMatch.cmd.name,
            args: cleanPrompt,
          })
          planSkillStash.push({ name: hostMatch.cmd.name, label: hostMatch.cmd.name })
        } else {
          octoLog("[MakePage] slash-detect matched command:", {
            cmdName: hostMatch.cmd.name,
            source: hostMatch.cmd.source,
            args: cleanPrompt,
          })
          cmdSegments.push({ cmd: hostMatch.cmd.name, args: cleanPrompt, source: hostMatch.cmd.source ?? "command" })
          hasCommand = true
        }
      }

      for (const skill of explicitSkills) {
        octoLog("[MakePage] slash-detect matched selected skill:", {
          cmdName: skill.name,
          args: cleanPrompt,
        })
        cmdSegments.push({ cmd: skill.name, args: cleanPrompt, source: "skill" })
        hasCommand = true
      }

      // 如果有识别到命令但在规划模式下全部被拦截（或没有可执行命令），则将 processedText 规整为 cleanPrompt 走 prompt 兜底
      if ((hostMatch !== undefined || explicitSkills.length > 0) && !hasCommand) {
        processedText = cleanPrompt.replace(/  +/g, ' ').trim()
      }

      octoLog("[MakePage] slash-detect result:", { hasCommand, cmdSegments, cleanPrompt })

      // C16: a leading `/name` that matches no available command must not go out
      // as an ordinary message without saying so. Paths (`/usr/local/bin`) and
      // stashed plan skills keep their current behaviour.
      if (!hasCommand && hostMatch === undefined) {
        const unknown = /^\/([A-Za-z][\w-]*)(?:\s|$)/.exec(rawText)
        if (unknown) {
          showOctoToast({
            title: "未识别的命令",
            description: `/${unknown[1]} 不在当前会话的可用命令中，已按普通消息发送。`,
            variant: "warn",
          })
        }
      }

      // 规划模式:@选择 或 手输 /skill 的技能都不进规划子会话,统一暂存 handoff
      // (与初始页进入规划时的 savePlanSkillHandoff 同源),由 handleConfirmPlan
      // 在确认方案后发到主会话(octo_make)执行
      if (inPlanSession && planSkillStash.length > 0 && params.id) {
        const existing = readPlanSkillHandoff(params.id)
        const merged = [...(existing?.skills ?? []), ...planSkillStash].filter(
          (s, i, arr) => arr.findIndex((x) => x.name === s.name) === i,
        )
        savePlanSkillHandoff(params.id, sessionId, merged)
      }

      if (hasCommand) {
        const commandRequest = getCommandRequest(getModelRequest(modelKey))
        
        // Find skill mentions to preserve display text for chips
        const skillMentions = selections.filter(s => s.type === 'skill')
        
        // Save full display text (contains all text and @mentions)
        const fullDisplayText = displayText
        let isFirstSkillCommand = true
        const manifestText = localManifest.length > 0 ? formatUploadsForPrompt(localManifest) : ""
        const commandContext = artifactFolderPrefix
        const manifestPart = uploadManifestContextPart(manifestText)
        const commandAttachments = attachmentSnapshot ?? attachments()
        const hasModelSegment = cmdSegments.some(
          (seg) => !(seg.source === "command" && isPureControlCommand(seg.cmd, seg.args)),
        )

        // M14 T2: a pure control command must not consume attachments. If this
        // submission contains no segment that can start a model turn, keep the
        // draft and explain instead of silently dropping the attachments.
        if (!hasModelSegment && commandAttachments.length > 0) {
          if (submittedDraft) restoreSubmittedDraft(submittedDraft, selections)
          else restoreComposerText(text)
          showOctoToast({
            title: "控制命令不消费附件",
            description: "请先移除附件，或将附件作为普通消息发送",
            variant: "warn",
          })
          return true
        }

        const commandImages = done.filter((attachment) => attachment.mime?.startsWith("image/"))
        if (commandImages.length > 0 && !modelSupportsCommandImages(currentModel())) {
          if (submittedDraft) restoreSubmittedDraft(submittedDraft, selections)
          else restoreComposerText(text)
          showOctoToast({
            title: "当前模型不支持图像输入",
            description: "请切换到支持图像输入的模型后重试，输入已保留",
            variant: "error",
          })
          return true
        }

        const failedCmds: string[] = []
        const unknownCmds: string[] = []
        for (const seg of cmdSegments) {
          if (!seg.cmd) continue
          const control = seg.source === "command" && isPureControlCommand(seg.cmd, seg.args)

          // M14 T1/T2: attachments and workspace context belong only to a
          // segment that can run a model turn. Context travels as a separate
          // session-context part, never as command input.
          const cmdParts: Array<FilePartInput | TextPartInput> = control ? [] : [...fileParts]
          if (!control) {
            const contextPart = commandContextPart(commandContext)
            if (contextPart) cmdParts.push(contextPart)
            if (manifestPart) cmdParts.push(manifestPart)
            const pluginIntent = pluginToolIntentPart(pluginTool)
            if (pluginIntent) cmdParts.push(pluginIntent)
            const workflowPart = workflowIntentPart(activeWorkflowIntent())
            if (workflowPart) cmdParts.push(workflowPart)
          }
          
          // If this command is a skill from @mention, add metadata for chip display
          const isSkillMention = skillMentions.some(s => s.name === seg.cmd)
          if (isSkillMention && !control) {
            cmdParts.push({
              type: "text",
              text: seg.args || " ",
              metadata: {
                displayText: isFirstSkillCommand ? fullDisplayText : "",
                command: seg.cmd,
                ...(designSystem ? { designSystem } : {}),
              }
            })
            isFirstSkillCommand = false
          }
          
          // 记录发送开始时间（每次命令前重新设置，支持多 skill chip 逐条追踪）
          // 使用 params.id ?? sessionId 作为 key：plan 子 session 时 params.id 是父 session，
          // 与 busy→idle 读取端一致
          messageTimingMap.set(timingSessionID ?? params.id ?? sessionId, {
            startTime: Date.now(),
            inputText: (fullDisplayText || text).slice(0, 30)
          })

          const outcome = await executeSessionCommand(
            {
              messageID: await prepareDelivery(sessionId, baseDir),
              sessionID: sessionId,
              command: seg.cmd,
              arguments: seg.args,
              agent: sessionId === activePlanSessionId() ? "octo_make_plan" : "octo_make",
              ...commandRequest,
              parts: cmdParts.length > 0 ? cmdParts : undefined,
            },
            { verify: seg.source === "command" && ["plan", "goal", "permission"].includes(seg.cmd) },
          )
          if (outcome === "rejected") failedCmds.push(seg.cmd)
          if (outcome === "unknown") unknownCmds.push(seg.cmd)
        }
        setPluginToolSelection(null)
        setWorkflowIntent(null)

        if (unknownCmds.length > 0) {
          if (failedCmds.length > 0) {
            restoreComposerText(failedCmds.map((cmd) => `/${cmd}`).join(" ") + (cleanPrompt ? ` ${cleanPrompt}` : ""))
          }
          showOctoToast({
            title: "命令结果待确认",
            description: `/${unknownCmds.join(", /")} 的执行结果尚未确认，请刷新会话状态后再决定是否重试。`,
            variant: "warn",
          })
          return true
        }

        if (failedCmds.length > 0) {
          // M14 T2: a fully rejected submission restores the complete draft
          // (including chips and attachments). If earlier commands in the same
          // submission already ran, restore only the unexecuted names so a
          // resend cannot replay a successful side effect.
          if (failedCmds.length === cmdSegments.length) {
            if (submittedDraft) restoreSubmittedDraft(submittedDraft, selections)
            else restoreComposerText(failedCmds.map((cmd) => `/${cmd}`).join(" ") + (cleanPrompt ? ` ${cleanPrompt}` : ""))
          } else {
            restoreComposerText(failedCmds.map((cmd) => `/${cmd}`).join(" ") + (cleanPrompt ? ` ${cleanPrompt}` : ""))
          }
          return true  // Handled above; do not let callers replay the text
        }
        const submittedAttachments = new Set(done.map((attachment) => attachment.id))
        for (const attachment of done) {
          if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl)
        }
        setAttachments((prev) => prev.filter((attachment) => !submittedAttachments.has(attachment.id)))
        // 命令已自包含执行（含技能命令流式跑回复）= 发送成功；失败命令已由上方
        // restoreSubmittedDraft + executeSessionCommand 内部 toast 处理。返回 true——
        // 否则 handleRegenerateMessage 的 !ok 会把草稿误回填输入框（命令明明执行了）
        return true  // Commands are self-contained, skip prompt
      }
      // ── End command detection ──

      let promptText = processedText

      const loadedSkills = skillToolCalls()
      if (loadedSkills.length > 0) {
        const skillPrefix = loadedSkills
          .filter(call => call.status === "done" && call.output)
          .map(call => [
            `<skill_content name="${call.input?.name}">`,
            call.output,
            "</skill_content>",
            ""
          ].join("\n"))
          .join("\n")
        
        promptText = skillPrefix + "\n" + processedText
        setSkillToolCalls([])
      }

      // Artifact folder injection（使用前面已构建的 artifactFolderPrefix）
      if (artifactFolderPrefix) {
        promptText = artifactFolderPrefix + "\n" + promptText
      }

      const textPart: TextPartInput = {
        type: "text",
        text: promptText,
        ...(displayText || designSystem ? { metadata: { ...(displayText ? { displayText } : {}), ...(designSystem ? { designSystem } : {}) } } : {}),
      }
      
      octoLog("[sendMessage] textPart:", textPart)
      octoLog("[sendMessage] displayText:", displayText)
      
      // 本地文件清单 (synthetic)
      const manifestPart = localManifest.length > 0 
        ? { type: "text" as const, text: formatUploadsForPrompt(localManifest), synthetic: true as const }
        : null
      
      if (!modelKey) return
      tracker.interaction({
        module: "design",
        name: "send-message",
        extend: JSON.stringify({
          hasAttachment: fileParts.length > 0 || localManifest.length > 0,
          ...(designSystem ? { designSystem } : {}),
        }),
      })
      
      const parts: Array<TextPartInput | FilePartInput> = [textPart]
      if (manifestPart) parts.push(manifestPart)
      parts.push(...fileParts)
      const pluginIntent = pluginToolIntentPart(pluginTool)
      if (pluginIntent) parts.push(pluginIntent)
      const workflowPart = workflowIntentPart(activeWorkflowIntent())
      if (workflowPart) parts.push(workflowPart)
      const workflowIntentSnapshot = activeWorkflowIntent()
      setPluginToolSelection(null)
      setWorkflowIntent(null)
      // Normal messages keep the prompt-facing prefix. Clear only the
      // attachments submitted with this message so anything added while the
      // request is in flight survives the response.
      const submittedAttachments = new Set(done.map((attachment) => attachment.id))
      for (const attachment of done) {
        if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl)
      }
      setAttachments((prev) => prev.filter((attachment) => !submittedAttachments.has(attachment.id)))
      
      // 记录发送开始时间
      // 使用 params.id ?? sessionId 作为 key：plan 子 session 时 params.id 是父 session，
      // 与 busy→idle 读取端一致
      messageTimingMap.set(timingSessionID ?? params.id ?? sessionId, {
        startTime: Date.now(),
        inputText: text.slice(0, 30)
      })
      
      // DSH sessions enqueue asynchronously so the durable receipt can be shown
      // (submitting → queued / reconciling / unknown / retry). The in-tree
      // backend keeps its streaming prompt.
      // A stable client id doubles as the idempotency key for the durable receipt
      // (even when the delivery snapshot is skipped because cloud sync is off).
      const messageID = (await prepareDelivery(sessionId, baseDir)) ?? Identifier.ascending("message")
      const payload = {
        messageID,
        sessionID: sessionId,
        agent: sessionId === activePlanSessionId() ? "octo_make_plan" : sessionId === activePatternSessionId() ? "ict_pattern" : "octo_make",
        ...getModelRequest(modelKey),
        extra: MANUAL_INTERACTION,
        parts,
      }
      const runtimeSession = (sync.session.get(sessionId)?.slug ?? "").startsWith("dsh-")
      const reconcileClient = (() => {
        const current = server.current
        return current ? createAgentTaskClient({ ...current.http, directory: sdk.directory }) : undefined
      })()
      // M10-0-5: one reconciler per submit attempt owns the terminal state of the
      // receipt — a submitting timeout becomes unknown, and unknown keeps
      // reconciling with backoff until the attempt cap (then needs-operator).
      let activeReconciler: ReturnType<typeof createReceiptReconciler> | undefined
      const submitQueued = () => {
        activeReconciler?.cancel()
        if (activeReconciler) activeReceiptReconcilers.delete(activeReconciler)
        const reconciler = createReceiptReconciler({
          sessionID: sessionId,
          messageID,
          fetch: () =>
            reconcileClient
              ? reconcileSubmitReceipt(reconcileClient, sessionId, messageID)
              : Promise.resolve({ status: "unknown" as const }),
          onQueued: () => window.setTimeout(() => SubmitReceipts.clear(sessionId, messageID), 6_000),
        })
        activeReconciler = reconciler
        activeReceiptReconcilers.add(reconciler)
        SubmitReceipts.submitting(sessionId, messageID)
        reconciler.armSubmitTimeout()
        return sdk.client.session.promptAsync(payload).then(() => {
          SubmitReceipts.queued(sessionId, messageID)
          reconciler.confirm()
        }).catch((error) => {
          SubmitReceipts.failed(sessionId, messageID, error instanceof Error ? error.message : String(error))
          reconciler.start()
          throw error
        })
      }
      if (runtimeSession) {
        SubmitReceipts.start(
          sessionId,
          messageID,
          () => void submitQueued().catch(() => {}),
          displayText,
          fileParts.length > 0 || done.length > 0,
        )
      }

      // 不 await 整个 stream:session.prompt 是 streaming API,await 在 stream 完成才 resolve。
      // 若 await,sending 会一直 true 到模型回复结束,输入框被全程禁用。
      // fire-and-forget + .catch:sendMessage 立即返回,handleSubmit 的 finally 把 sending 重置。
      // 提交期间靠 sending() 防重入；native 会话在模型运行期间允许排队 follow-up（handleSubmit）。
      const request = runtimeSession ? submitQueued() : sdk.client.session.prompt(payload)
      void request.catch(err => {
        console.error("[MakePage] prompt failed", err)
        if (workflowIntentSnapshot && workflowIntent() === null) setWorkflowIntent(workflowIntentSnapshot)
        const refusal = reasoningEffortRefusalOf(err)
        showOctoToast({
          title: refusal ? language.t("toast.reasoningEffort.title") : language.t("toast.sendFailed"),
          description: refusal
            ? language.t("toast.reasoningEffort.description", {
                effort: refusal.reasoningEffort ?? "-",
                supported: refusal.supported?.length
                  ? refusal.supported.join(", ")
                  : language.t("toast.reasoningEffort.none"),
              })
            : err instanceof Error
              ? err.message
              : String(err),
          variant: "error",
        })
      }).finally(() => {
        // Fix 8: 自愈校验。首条消息的 SSE 事件可能落在断线重连窗口内永久丢失
        // (服务端无事件回放),而空的 message store 又被视为已加载/已缓存,
        // 各处重取逻辑都不会触发 → InsightTurn 永久空白。
        // stream 结束时若目标 session 里没有可渲染的 user 消息,强制重新拉取兜底。
        const heal = () => {
          const messages = (sync.data.message?.[sessionId] ?? []) as Message[]
          if (messages.some((m) => isVisibleUserMessage(m, sync.data.part[m.id]))) return
          void sync.session.sync(sessionId, { force: true }).catch(() => {})
        }
        // The async enqueue returns before the turn starts; give the SSE bridge a
        // moment, then heal if the transcript is still empty.
        if (runtimeSession) window.setTimeout(heal, 2_500)
        else heal()
      })
      // 不在此清空附件：session.prompt 是 streaming API，await 在 stream 完成才 resolve。
      // 附件已在 sendMessage 开头（约 2223 行）快照后立即清空，此处再清会误清
      // "streaming 期间用户添加的新附件"。失败时也保留附件便于用户重试。
      // 发送即跟随:恢复 follow 并立即锁底(后续流式内容增长由 RO 持续锁底)
      autoScroll.lockBottom()
      return true
    } catch (err) {
      console.error("[MakePage] prompt failed", err)
      showOctoToast({ title: "发送失败", description: err instanceof Error ? err.message : String(err), variant: "error" })
      return false
    }
  }

  /** 提交 prompt：自动创建 session → 发送消息 */
  /** When the last send started; a stop that follows it too closely is a mis-click. */
  let lastSendAt = 0

  async function handleSubmit() {
    lastSendAt = Date.now()
    // 基于 hasSessionView() 选择正确的编辑器（与渲染逻辑一致）
    let text: string
    let mentions: MentionAttrs[]

    if (hasSessionView()) {
      text = proseMirrorRef2?.getText?.() || ""
      mentions = proseMirrorRef2?.getMentions?.() || []
    } else {
      text = proseMirrorRef1?.getText?.() || ""
      mentions = proseMirrorRef1?.getMentions?.() || []
    }

    // M14 T2: capture the editable draft before handleSubmit clears the editor.
    const submittedDraft = (hasSessionView() ? proseMirrorRef2 : proseMirrorRef1)?.getDocJSON?.() ?? promptDoc()
    
    // 注入 specSelector 的 skill
    const specName = selectedSpecName()
    const specDisplay = selectedSpecDisplay()
    if (SPEC_SELECTOR_VISIBLE && specName && specDisplay) {
      text = `@${specName} ` + text
      mentions = [{ type: 'skill', name: specName, label: specDisplay, id: specName, path: "" }, ...mentions]
    }

   
    let designSystem: string | undefined
    if (!hasSessionView()) {
      const selected = designSystemSelected()
      if (selected) {
        designSystem = selected
        if (!mentions.some(m => m.type === "skill" && m.name === selected)) {
          text = `​@${selected}​ ` + text
          mentions = [{ type: 'skill', name: selected, label: selected, id: selected, path: "" }, ...mentions]
          tracker.interaction({ module: "design", name: "send-design-system", extend: JSON.stringify({ designSystem: selected }) })
        }
      }
    } else if (dsSession.pending) {
      // 历史会话：值变化后的首次发送注入（\u200b 前后边界与新建路径同构；手动 @ 同名技能时跳过 chip，标记照写）
      const selected = sessionDesignSystemEffective()
      if (selected) {
        designSystem = selected
        if (!mentions.some(m => m.type === "skill" && m.name === selected)) {
          text = `\u200b@${selected}\u200b ` + text
          mentions = [{ type: 'skill', name: selected, label: selected, id: selected, path: "" }, ...mentions]
          tracker.interaction({ module: "design", name: "send-design-system", extend: JSON.stringify({ designSystem: selected, scope: "session" }) })
        }
      }
    }
    
    if (sending() || !activeModelKey()) return
    // DSH keeps a running session conversational: a native follow-up is queued
    // for the next turn. Legacy sessions keep their original busy guard.
    if (effectiveBusy() && nativeEngine() !== "native") return

    if (hasImageAttachments() && !ensureMultimodalModel()) {
      showOctoToast({ title: "当前模型不支持图像输入", description: "请手动切换到支持多模态的模型", variant: "error" })
      return
    }

    // 在异步操作前捕获 model key，避免后续被其他 effect 修改
    const capturedModelKey = activeModelKey()
    if (!capturedModelKey) return

    if (!text.trim()) return

    // M14 T5: after an explicit revert, the next send edits and resends the
    // instruction in a new fork instead of appending it to the source history.
    const boundary = pendingForkBoundary()
    if (
      boundary &&
      boundary.sessionID === params.id &&
      !activePlanSessionId() &&
      !activePatternSessionId()
    ) {
      const draftDoc = promptDoc()
      const draftAttachments = attachments()
      setSending(true)
      try {
        const fork = await forkBeforeMessage(boundary.sessionID, boundary.messageID)
        if (!fork) return
        setPendingForkBoundary(null)
        clearForkBoundary(boundary.sessionID)
        const ok = await sendMessage(
          fork.id,
          text,
          capturedModelKey,
          mentions,
          designSystem,
          draftAttachments,
          fork.id,
          submittedDraft,
        )
        if (!ok) {
          saveDocJSONToStorage(fork.id, draftDoc)
          setPendingSessionAttachments({ sessionID: fork.id, attachments: draftAttachments })
          navigate(`/make/${fork.id}`)
          return
        }
        proseMirrorRef1?.clear?.()
        proseMirrorRef2?.clear?.()
        setPrompt("")
        setPromptDoc({ type: "doc", content: [{ type: "paragraph" }] })
        navigate(`/make/${fork.id}`)
      } catch (err) {
        showOctoToast({
          title: "发送失败",
          description: sessionErrorMessage(err, "请稍后重试"),
          variant: "error",
        })
      } finally {
        setSending(false)
      }
      return
    }

    const shouldStartInitialPlan = !params.id && planComposerActive()
    const shouldStartPatternPage = patternPageCapsuleActive()
    setSending(true)
    // 发送真正走下去才消费设计系统注入 pending（busy/空文本等提前 return 不吞）
    if (hasSessionView()) setDsSession("pending", false)
    setPrompt("")
    if (shouldStartInitialPlan) clearPlanComposerCapsule()
    if (shouldStartPatternPage) setPatternPageCapsule(false)
    setPatternUserInput(text.replace(/^[\s\S]*?---\n/, "").trim())
    proseMirrorRef1?.clear()
    proseMirrorRef2?.clear()
    // 新建 session 时立即清除规划子 session 状态，防止旧 plan 会话的 SID 泄漏到新会话
    if (!params.id) {
      setActivePlanSessionId(null)
      setPlanParentSessionId(null)
      setChildSessionIDs(new Set<string>())
      loadedChildSessions.clear()
    }
    const planSid = activePlanSessionId() && planParentSessionId() === params.id ? activePlanSessionId() : null
    const patternSubSid = activePatternSessionId() && patternSubParentSessionId() === params.id ? activePatternSessionId() : null
    const submitSessionId = planSid || patternSubSid || params.id
    // patternPage 模式：记录用户输入用于后续 Phase 2 拼装
    if (patternSubSid) {
      setPatternUserInput(text)
      if (params.id) localStorage.setItem(PATTERN_SUB_USER_INPUT_LS + params.id, text)
    }
    try {
      let sid = submitSessionId
      let attachmentSnapshot: Attachment[] | undefined
      if (!sid) {
        const dir = sdk.directory
        if (!dir) {
          restoreComposerText(text)
          showOctoToast({ title: "发送失败", description: "项目目录未就绪，请重新选择项目目录", variant: "error" })
          return
        }
        const autoAccept = approvalDraft.value
        const result = await sdk.client.session.create({ directory: dir, agent: "octo_make" })
        const session = result.data as Session | undefined
        if (!session) {
          restoreComposerText(text)
          showOctoToast({ title: "发送失败", description: "创建会话失败，请稍后重试", variant: "error" })
          return
        }

        permission.initializeSession(session.id, dir, autoAccept)
        approvalDraft.set(undefined)

        // 新建对话并发送首条消息：重置中/右分栏比例为默认 0.5
        ml.setCRatio(MAKE_CRATIO_DEFAULT)

        const pendingGroupId = consumePendingGroup(groupsCtx?.namespace ?? "make", dir, groupsCtx?.groups ?? [])
        if (pendingGroupId) {
          const ns = groupsCtx?.namespace ?? "make"
          const { setMapping } = getMappingStore(ns)
          setMapping(produce((draft) => { draft[session.id] = { groupId: pendingGroupId, position: 0 } }))
          const gDir = sdk.directory
          if (gDir) {
            const groupClient = globalSDK.createClient({ directory: gDir })
            void groupClient.sessionGroup.mapSession({ sessionId: session.id, groupId: pendingGroupId })
          }
          groupsCtx?.expandGroup(pendingGroupId)
        }

        if (pendingTeamEnabled()) {
          try {
            await composition.teamTaskEnabled(session.id, true)
            setPendingTeamEnabled(false)
          } catch (error) {
            if (submittedDraft) restoreSubmittedDraft(submittedDraft, mentions)
            else restoreComposerText(text)
            showOctoToast({
              title: language.t("native.team.enableFailed"),
              description: language.t("native.team.enableFailedDescription"),
              variant: "error",
            })
            return
          }
        }

        if (shouldStartInitialPlan) {
          const dir = sdk.directory
          const skills = mentions
            .filter((mention) => mention.type === "skill")
            .map((skill) => ({ name: skill.name, label: skill.label }))
          const userInput = text.replace(/^[\s\S]*?---\n/, "").trim()
          const initialPrompt = userInput
            ? `请分析以下用户需求，提取有用信息填写到策略表单字段中：\n\n${userInput}`
            : "请分析当前会话上下文，提取有用信息填写到策略表单字段中。"

          await movePendingUploadsToSession(session.id)
          await moveAssetsConfigToSession(session.id)

          const planResult = await sdk.client.session.create({
            directory: dir,
            parentID: session.id,
            agent: "octo_make_plan",
          })
          const childSession = planResult.data as Session | undefined
          if (!childSession) throw new Error("Failed to create plan session")

          _enteringPlan = true
          setChildSessionIDs((prev) => {
            const next = new Set(prev)
            next.add(childSession.id)
            return next
          })
          setPlanChildSessionIDs((prev) => {
            const next = new Set(prev)
            next.add(childSession.id)
            return next
          })
          setActivePlanSessionId(childSession.id)
          setPlanParentSessionId(session.id)
          setPlanEndedForSession(null)
          setPlanEndedMap(prev => ({ ...prev, [session.id]: false }))
          localStorage.removeItem(PLAN_ENDED_LOCALSTORAGE_PREFIX + session.id)
          setPlanChildSessionIDs((prev) => { const next = new Set(prev); next.add(childSession.id); return next })
          localStorage.setItem(PLAN_CHILD_LOCALSTORAGE_PREFIX + session.id, childSession.id)
          _planChildSessionCache[session.id] = childSession.id
          savePlanSkillHandoff(session.id, childSession.id, skills)
          setResultViewMode("plan")
          setPlanPhaseMap(prev => ({ ...prev, [session.id]: "strategy" }))
          setUserChangedPhase(false)
          setManualStrategyFormData({})
          _enteringPlan = false

          local.session.promote(sdk.directory, session.id)
          if (!(await syncChildSessionOnce(childSession.id, "plan-create"))) {
            throw new Error("Failed to sync plan session")
          }
          navigate(`/make/${session.id}`)
          await sdk.client.session.prompt({
            sessionID: childSession.id,
            agent: "octo_make_plan",
            ...getModelRequest(capturedModelKey),
            extra: MANUAL_INTERACTION,
            parts: [{ type: "text", text: initialPrompt }],
          })
          return
        }

        // 无 session + PatternPage 胶囊：创建主 session + ict_pattern 子 session
        if (shouldStartPatternPage) {
          const dir2 = sdk.directory
          const userInput2 = text.replace(/^[\s\S]*?---\n/, "").trim()
          const patternChild = await sdk.client.session.create({ directory: dir2, parentID: session.id, agent: "ict_pattern" })
          const patternChildSession = patternChild.data as Session | undefined
          if (!patternChildSession) throw new Error("创建 Pattern 子会话失败")
          {
            lastEnrichedPatternMatchMsgId = null
            lastEnrichedModuleListMsgId = null
            setChildSessionIDs((prev) => { const n = new Set(prev); n.add(patternChildSession.id); return n })
            setActivePatternSessionId(patternChildSession.id)
            setPatternSubParentSessionId(session.id)
            localStorage.setItem(PATTERN_SUB_CHILD_LS + session.id, patternChildSession.id)
            _patternSubChildCache[session.id] = patternChildSession.id
            if (userInput2) localStorage.setItem(PATTERN_SUB_USER_INPUT_LS + session.id, userInput2)
            setPatternSubPhase("match")
            setPatternMatches(null)
            if (!(await syncChildSessionOnce(patternChildSession.id, "pattern-create"))) {
              throw new Error("Failed to sync pattern session")
            }
          }
          local.session.promote(sdk.directory, session.id)
          navigate(`/make/${session.id}`)
          if (userInput2) {
            await sdk.client.session.prompt({
              sessionID: patternChildSession.id, agent: "ict_pattern", ...getModelRequest(capturedModelKey),
              extra: MANUAL_INTERACTION,
              parts: [{ type: "text", text: userInput2 }],
            })
          }
          return
        }

        await movePendingUploadsToSession(session.id)
        attachmentSnapshot = attachments()

      // 如果用户没有手动选择 spec，检查是否有存量配置
      if (SPEC_SELECTOR_VISIBLE && !selectedSpecDisplay()) {
        const api = getDesktopApi()
        if (api?.getAssetsConfig) {
          try {
            const info = await api.getAssetsConfig() as AssetsConfig
            
            // 设置显示值和技能名称
            const designSpec = info?.user?.designSpec
            const placeholder = info?.user?.placeholder
            if (designSpec) setSelectedSpecName(designSpec)
            if (placeholder) setSelectedSpecDisplay(placeholder)
            
            // 保存 sessionJson 到临时文件
            const sessionJson = info?.user?.sessionJson
            const projectDirValue = projectDir()
            if (sessionJson && projectDirValue && api?.writeFileBuffer) {
              const sep = projectDirValue.includes("\\") ? "\\" : "/"
              const configPath = [projectDirValue, ".octo", "tmps", "make", "resource", "assets_config.json"].join(sep)
              const encoder = new TextEncoder()
              const buffer = encoder.encode(sessionJson).buffer as ArrayBuffer
              await api.writeFileBuffer(configPath, buffer)
            }
          } catch (err) {
            console.error("[handleSubmit] Failed to get assets config:", err)
          }
        }
      }
      
      await moveAssetsConfigToSession(session.id)

      local.session.promote(sdk.directory, session.id)
        navigate(`/make/${session.id}`)
        sid = session.id
      }
      // 有 session + PatternPage 胶囊：优先复用上一次已结束的 ict_pattern 子 session，
      // 保留会话上下文不清空历史，继续在下面输入输出；首次进入才创建新子 session。
      if (shouldStartPatternPage && sid && !shouldStartInitialPlan) {
        const dir2 = sdk.directory
        if (dir2) {
          // 复用本 session 上一次的 ict_pattern 子 session（已结束但未归档），保留会话上下文继续在下面输入输出
          const existingChildId = _patternSubChildCache[sid] ?? localStorage.getItem(PATTERN_SUB_CHILD_LS + sid) ?? null
          if (existingChildId) {
            if (!loadedChildSessions.has(existingChildId)) {
              setChildSessionIDs((prev) => { const n = new Set(prev); n.add(existingChildId); return n })
              void syncChildSessionOnce(existingChildId, "pattern-reuse")
            }
            setActivePatternSessionId(existingChildId)
            setPatternSubParentSessionId(sid)
            setPatternSubPhase("match")
            setPatternMatches(null)
            setPatternBlockMatches([])
            setPatternBlockMatching(false)
            // 不清空 lastEnriched*MsgId：跳过历史中已处理过的旧 <pattern-match>/<module-list>，
            // 仅当 agent 本轮输出新的 match/module-list 时才重新触发匹配弹窗
            await sendMessage(existingChildId, text, capturedModelKey, mentions, designSystem, undefined, undefined, submittedDraft)
          } else {
            // 首次进入：创建新的 ict_pattern 子 session
            lastEnrichedPatternMatchMsgId = null
            lastEnrichedModuleListMsgId = null
            const patternChild = await sdk.client.session.create({ directory: dir2, parentID: sid, agent: "ict_pattern" })
            const patternChildSession = patternChild.data as Session | undefined
            if (patternChildSession) {
              setChildSessionIDs((prev) => { const n = new Set(prev); n.add(patternChildSession.id); return n })
              setActivePatternSessionId(patternChildSession.id)
              setPatternSubParentSessionId(sid)
              localStorage.setItem(PATTERN_SUB_CHILD_LS + sid, patternChildSession.id)
              _patternSubChildCache[sid] = patternChildSession.id
              setPatternSubPhase("match")
              setPatternMatches(null)
              void syncChildSessionOnce(patternChildSession.id, "pattern-create")
              await sendMessage(patternChildSession.id, text, capturedModelKey, mentions, designSystem, undefined, undefined, submittedDraft)
            }
          }
        }
      } else {
        await sendMessage(sid, text, capturedModelKey, mentions, designSystem, attachmentSnapshot, undefined, submittedDraft)
      }
    } catch (err) {
      console.error("[MakePage] handleSubmit failed", err)
      restoreComposerText(text)
      showOctoToast({ title: "发送失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
    } finally {
      // 重置 sending：如果是主 session 或 plan 子 session 且未切换，则允许重置
      if (!submitSessionId || params.id === submitSessionId || (planSid && activePlanSessionId() === planSid) || (patternSubSid && activePatternSessionId() === patternSubSid)) {
        setSending(false)
      }
    }
  }

  const continuing = new Set<string>()
  async function continueSession(sessionID: string, messageID?: string) {
    if (!sessionID || continuing.has(sessionID)) return
    const status = sync.data.session_status[sessionID]?.type
    if (status === "busy" || status === "retry") return
    if (messageID) {
      const messages = (sync.data.message?.[sessionID] ?? []) as Message[]
      const last = messages.at(-1)
      const lastUser = [...messages].reverse().find((item) => item.role === "user")
      if (!lastUser) return
      const root = logicalRootUserMessageID(
        messages,
        (id) => sync.data.part[id] ?? [],
        lastUser.id,
      )
      if (root !== messageID) return
      if (!last || last.role !== "assistant") return
    }
    continuing.add(sessionID)
    try {
      await sdk.client.session.continue({ sessionID }, { headers: MANUAL_CONTINUE_HEADERS })
    } catch (error) {
      showOctoToast({
        title: "继续生成失败",
        description: error instanceof Error ? error.message : String(error),
        variant: "error",
      })
    } finally {
      continuing.delete(sessionID)
    }
  }

  const reportStopFailure = (error: unknown) => {
    showOctoToast({
      title: language.t("native.stop.turnFailed"),
      description: error instanceof Error ? error.message : String(error),
      variant: "error",
    })
  }

  /** 终止当前生成（只停当前轮，队列保留） */
  async function halt() {
    // The send button becomes the stop button as soon as a turn starts, so the
    // second click of a double click — or a click right after Enter — used to
    // abort the turn the user had just sent (F05). The window is short: a
    // deliberate stop while a permission dialog is already open must go through.
    if (Date.now() - lastSendAt < 400) return
    const childId = activePlanForCurrentSession()
    if (childId && childBusy()) {
      tracker.interaction({ module: "design", name: "stop-generation" })
      await sdk.client.session.abort({ sessionID: childId }).catch(reportStopFailure)
      return
    }
    const sid = params.id
    if (!sid) return
    tracker.interaction({ module: "design", name: "stop-generation" })
    // C05: a failed stop must not look like a finished one. The stop button
    // stays available while the turn is busy, so the user can try again.
    await sdk.client.session.abort({ sessionID: sid }).catch(reportStopFailure)
  }

  function handleCompositionStart() {
    setComposing(true)
  }
  function handleCompositionEnd() {
    setComposing(false)
  }

  /** Handle keyboard events including slash command navigation */
  function handleKeyDown(e: KeyboardEvent) {
    // 输入法合成期间(如拼音待选)的回车用于确认候选词,不应触发发送
    // isComposing / keyCode 229 兼容各平台输入法(macOS 拼音回车补偿尤其需要)
    if (e.isComposing || e.keyCode === 229) return

    // Backspace to delete chip markers
    if (e.key === "Backspace") {
      const ta = textareaRef
      const cursor = ta.selectionStart
      const text = prompt()
      
      // Check if cursor is right after a chip (@name format)
      const beforeCursor = text.slice(0, cursor)
      const chipMatch = beforeCursor.match(/@[^\s@]+\s*$/)
      if (chipMatch) {
        e.preventDefault()
        const chipStart = cursor - chipMatch[0]!.length
        const after = text.slice(cursor)
        const next = text.slice(0, chipStart) + after
        setPrompt(next)
        
        // Also remove from mentionSelections
        const chipName = chipMatch[0]!.replace(/@\s*/g, '').trim()
        setMentionSelections(prev => prev.filter(s => 
          s.type === 'skill' ? s.name !== chipName : s.filename !== chipName
        ))
        
        // Update cursor position
        requestAnimationFrame(() => {
          ta.focus()
          ta.setSelectionRange(chipStart, chipStart)
        })
        return
      }
    }

    const slash = slashState()
    const mention = mentionState()

    // Mention popover close on Escape
    if (mention && artifactFilesMirror()) {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setMentionState(null)
        return
      }
    }

    // Slash command navigation
    if (slash) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        e.stopPropagation()
        setSlashIndex(i => Math.min(i + 1, filteredSlash().length - 1))
        return
      }
      if (e.key === "ArrowUp") {
        e.preventDefault()
        e.stopPropagation()
        setSlashIndex(i => Math.max(i - 1, 0))
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        e.stopPropagation()
        const cmds = filteredSlash()
        if (cmds.length > 0) {
          pickSlash(cmds[slashIndex()])
        }
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setSlashState(null)
        return
      }
    }

    // Enter to send (only when both popovers are closed)
    if (e.key === "Enter" && !e.shiftKey && !slash && !mention) {
      if (e.isComposing || composing() || e.keyCode === 229) return
      e.preventDefault()

      // Check for /preview command
      const previewMatch = prompt().match(/^\/preview\s+(.+)$/)
      if (previewMatch) {
        const target = previewMatch[1].trim()
        handleOpenLocalFile(target)
        setPrompt("")
        return
      }

      void handleSubmit()
    }
  }

  /** Handle input changes and detect slash/@ mention trigger */
  function handleInput(e: InputEvent) {
    const ta = e.currentTarget as HTMLTextAreaElement
    const value = ta.value
    const cursor = ta.selectionStart

    setPrompt(value)

    // Detect slash trigger: /^\/([^\s/]*)$/
    const slashMatch = value.match(/^\/([^\s/]*)$/)
    if (slashMatch && cursor === value.length) {
      setSlashState({ query: slashMatch[1] ?? "", cursor })
      setSlashIndex(0)
      setMentionState(null)
      return
    }
    setSlashState(null)

    // Detect @ mention trigger: @ after word boundary
    const before = value.slice(0, cursor)
    const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(before)
    if (mentionMatch) {
      setMentionState({ query: mentionMatch[1] ?? "", cursor })
      loadSkillConfig()
    } else {
      setMentionState(null)
    }
  }

  /** Pick a slash command and insert into editor */
  function pickSlash(cmd: SlashCommand) {
    if (!slashState()) return

    const ref = hasSessionView() ? proseMirrorRef2 : proseMirrorRef1
    if (cmd.id === "builtin.workflow") {
      if (!workflowEntryAvailable()) {
        setSlashState(null)
        return
      }
      ref?.replaceSlashCommand?.("")
      setSlashState(null)
      toggleWorkflowIntent()
      return
    }
    if (cmd.insert !== undefined) {
      ref?.replaceSlashCommand?.(cmd.insert)
      setSlashState(null)
      return
    }
    if (cmd.id === "builtin.compact") {
      ref?.replaceSlashCommand?.("")
      setSlashState(null)
      if (!params.id) {
        showOctoToast({ title: "请先创建会话" })
        return
      }
      if (contextCompactionDisabled()) {
        showOctoToast({ title: "暂时无法压缩", description: "请等待当前回复结束后再试。" })
        return
      }
      void compactContext(params.id)
      return
    }
    ref?.replaceSlashCommand?.(`/${cmd.trigger} `)

    setSlashState(null)
  }

  /** Remove pending skill */
  function removePendingSkill() {
    setPendingSkill(null)
  }

  /** Handle addon menu selection (skill or file) — inserts a chip via ProseMirrorEditor ref */
  function getAliveEditor() {
    if (proseMirrorRef1?.isAlive()) return proseMirrorRef1
    if (proseMirrorRef2?.isAlive()) return proseMirrorRef2
    return undefined
  }

  function toggleWorkflowIntent() {
    if (!workflowEntryAvailable()) return
    setWorkflowIntent((current) => (current ? null : { mode: "foreground" }))
  }

  function toggleWorkflowMode() {
    setWorkflowIntent((current) =>
      current ? { mode: current.mode === "foreground" ? "background" : "foreground" } : current,
    )
  }

  const workflowAddonSlot = {
    key: "workflow",
    render: ({ closeMenu }: { closeMenu: () => void }) => (
      <button
        type="button"
        class="addon-menu-item"
        onClick={() => {
          closeMenu()
          toggleWorkflowIntent()
        }}
      >
        <span class="addon-menu-item-icon">
          <Icon name="fork" size="small" />
        </span>
        <span class="addon-menu-item-text">{language.t("prompt.workflow.menu")}</span>
      </button>
    ),
  }

  const pluginsAddonSlot = {
    key: "plugins",
    render: (ctx: { closeMenu: () => void; active: () => boolean; togglePanel: () => void }) => (
      <PluginToolMenu
        sessionId={params.id}
        selection={pluginToolSelection()}
        active={ctx.active()}
        onToggle={() => ctx.togglePanel()}
        onSelect={(selection) => setPluginToolSelection(selection)}
        onClear={() => setPluginToolSelection(null)}
        onOpenPlugins={(pluginTab) =>
          dialog.show(() => <DialogSettings initialTab="plugins" initialPluginTab={pluginTab} />)
        }
        onClose={() => ctx.closeMenu()}
      />
    ),
  }

  function handleAddonSelect(selection: MentionSelection) {
    getAliveEditor()?.insertMention(selection)
    // 设计资产超限图片:chip 仍先插原路径,压缩完成后回写新路径(见 compressMentionImageIfNeeded)
    void compressMentionImageIfNeeded(selection)
  }

  /** 设计资产/设计文件 mention chip 的超限图片自动压缩:
   *  chip 发送时转「读取 <path>」指令,模型 read 后产出 >1MB 视觉附件,与附件入口受同一硬限制必失败。
   *  选中即读盘压缩,产物落 .octo/tmps/make/uploads(发送时随 mention 搬进 session uploads),
   *  再回写 chip 路径(与 URL 下载附件同落点/同模式);读不到/压不动保留原路径并 toast。 */
  async function compressMentionImageIfNeeded(selection: MentionSelection) {
    if (selection.type !== "file" || selection.isFolder || !isImageFile(selection.filename)) return
    const mirror = artifactFilesMirror()
    const listed = mirror ? [...mirror.generated, ...mirror.uploaded].find(f => f.path === selection.path) : undefined
    const size = listed?.size ?? (await getDesktopApi()?.statFile?.(selection.path).catch(() => null))?.size
    if (size === undefined || size <= MAKE_IMAGE_MAX) return
    const raw = await readArtifactImageFile({ name: selection.filename, path: selection.path, mime: listed?.mime })
    if (!raw) {
      showOctoToast({ title: "图片压缩失败", description: `${selection.filename} 读取原图失败，将以原路径引用`, variant: "error" })
      return
    }
    const compressed = await compressImageWithNotice(raw, MAKE_IMAGE_MAX)
    if (!compressed) {
      showOctoToast({ title: "图片过大", description: `${selection.filename} 超过 ${Math.round(MAKE_IMAGE_MAX / 1024 / 1024)}MB 上限且无法自动压缩，请压缩后重新添加`, variant: "error" })
      return
    }
    const dest = await writeMentionImageCopy(compressed).catch(() => null)
    if (!dest) {
      showOctoToast({ title: "图片压缩失败", description: "压缩产物写入失败，将以原路径引用", variant: "error" })
      return
    }
    tracker.interaction({ module: "design", name: "image-auto-compress", extend: JSON.stringify({ before: raw.size, after: compressed.size, format: compressed.type }) })
    getAliveEditor()?.updateMentionPath(selection.path, dest)
  }

  /** 压缩产物落盘拿新路径:桌面写 .octo/tmps/make/uploads(与 tmps 附件同落点,发送时搬进 session uploads;
   *  原图在 session uploads/项目树,不同目录不会覆盖原图)。无 writeFileBuffer(纯 web)降级 HTTP
   *  artifact/upload(服务端撞名自动加后缀,同样不动原图)。 */
  async function writeMentionImageCopy(compressed: File): Promise<string> {
    const baseDir = projectDir()
    const api = getDesktopApi()
    if (baseDir && api?.writeFileBuffer) {
      const sep = baseDir.includes("\\") ? "\\" : "/"
      const dest = [baseDir, ".octo", "tmps", "make", "uploads", compressed.name].join(sep)
      await api.writeFileBuffer(dest, await compressed.arrayBuffer())
      return dest
    }
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        resolve(result.split(",")[1] || result)
      }
      reader.onerror = () => reject(new Error("读取文件失败"))
      reader.readAsDataURL(compressed)
    })
    const result = await uploadArtifactFile(
      globalSDK.url,
      sdk.directory || "",
      params.id ?? "",
      compressed.name,
      base64,
      undefined,
      isProjectScope() ? "project" : undefined,
    )
    return result.path
  }

  function handleAddonDeselect(selection: MentionSelection) {
    getAliveEditor()?.removeMention(selection)
  }

  function handleAddonUpdateMentionPath(id: string, path: string) {
    getAliveEditor()?.updateMentionPath(id, path)
  }

  /** Pick a Design Files file and add as attachment */
  async function pickMention(file: ArtifactFile) {
    const state = mentionState()
    if (!state) return

    const ta = textareaRef
    const value = prompt()

    // Remove @query text from prompt
    const before = value.slice(0, state.cursor - state.query.length - 1)
    const after = value.slice(ta.selectionStart)
    const next = before + after
    setPrompt(next)
    setMentionState(null)

    await addArtifactToSession(file)

    requestAnimationFrame(() => {
      ta.focus()
      ta.setSelectionRange(before.length, before.length)
    })
  }

  /** Add artifact file to session attachments (仅记录路径，不发内容)。
   *  图片超 1MB 不能直接挂原图路径——发送走 vision FilePart(file://)受 1MB 硬限制必失败;
   *  与 handleAddFiles 同口径:读盘成 File 复用 addImageAttachment 全链路(自动压缩 → 重新落盘换新路径)。 */
  async function addArtifactToSession(file: ArtifactFile) {
    if (attachments().some(a => a.path === file.path)) {
      showOctoToast({ title: "已添加", description: file.name })
      return
    }

    if (maxAttachments()) {
      showOctoToast({ title: "附件数量已达上限", description: "最多添加 5 个附件" })
      return
    }

    if (isImageFile(file.name) && file.size > MAKE_IMAGE_MAX) {
      const raw = await readArtifactImageFile(file)
      if (!raw) {
        showOctoToast({ title: "添加失败", description: "读取原图失败，无法自动压缩", variant: "error" })
        return
      }
      addImageAttachment(raw)
      return
    }

    setAttachments(prev => [...prev, {
      id: crypto.randomUUID(),
      filename: file.name,
      mime: file.mime || getMimeForKind(file.kind),
      size: file.size,
      status: 'done',
      source: 'local',
      path: file.path,
      kind: file.kind,
    }])
    showOctoToast({ title: "已添加附件", description: file.name })
  }

  /** 「添加至新会话区」:把文件管理中的文件作为附件带去新建对话界面。
   *  文件管理仅在会话视图可见,正常路径是暂存文件并 navigate("/make"),
   *  params.id 变化后由其上方的暂存 effect 在清空附件后补挂(见 823 行注释);
   *  已在新建对话界面(防御分支)则等同「添加至会话区」直接添加。 */
  function addArtifactToNewSession(file: ArtifactFile) {
    if (!hasSessionView()) {
      void addArtifactToSession(file)
      return
    }
    pendingNewSessionFile = file
    navigate("/make")
  }

  /** 超限产物图压缩前的读字节成 File:优先桌面 readFileBuffer IPC,无 IPC/读失败降级 HTTP artifact/content(base64)。 */
  async function readArtifactImageFile(file: { name: string; path: string; mime?: string }): Promise<File | null> {
    const mime = file.mime || imageMimeFor(file.name)
    const buffer = await getDesktopApi()?.readFileBuffer?.(file.path).catch(() => null)
    if (buffer) return new File([buffer], file.name, { type: mime })
    const content = await fetchArtifactContent(globalSDK.url, sdk.directory || "", file.path).catch(() => null)
    if (!content?.content) return null
    const bytes = content.encoding === "base64"
      ? Uint8Array.from(atob(content.content), c => c.charCodeAt(0))
      : new TextEncoder().encode(content.content)
    return new File([bytes], file.name, { type: content.mimeType || mime })
  }

  function getMimeForKind(kind: ArtifactFileKind): string {
    const map: Record<ArtifactFileKind, string> = {
      folder: "",
      image: "image/png",
      html: "text/html",
      svg: "image/svg+xml",
      markdown: "text/markdown",
      code: "text/plain",
      text: "text/plain",
      pdf: "application/pdf",
      document: "application/octet-stream",
      video: "video/mp4",
      audio: "audio/mp3",
      binary: "application/octet-stream",
    }
    return map[kind] ?? "application/octet-stream"
  }

  // ── 附件管理 ─────────────────────────────────────────────

  let fileInputRef!: HTMLInputElement

  function handleAddFiles(files: File[], method: "picker" | "drop" | "paste") {
    // 外网模型:仅允许 .txt .html .md .png .jpg .jpeg,单文件 ≤ 2MB;白名单内图片超 1MB 放行走自动压缩,
    // 非图片与白名单外格式(含 gif/webp)仍按原校验拒绝并 toast 提示
    const isExternal = !!local.model.current()?.isExternal
    const accepted = isExternal
      ? files.filter((file) => {
          const compressible = file.size > MAKE_IMAGE_MAX && ["png", "jpg", "jpeg"].includes(getExt(file.name))
          const err = compressible ? null : validateFileForExternal(file)
          if (err) {
            showInsightNotice("info", `上传失败：${file.name}（${err.message}）`)
            return false
          }
          return true
        })
      : files
    const slots = 5 - attachments().length
    if (accepted.length > slots) {
      showOctoToast({ title: "最多添加5个附件" })
    }
    const toAdd = accepted.slice(0, slots)
    for (const file of toAdd) {
      tracker.interaction({ 
        module: "design", 
        name: "add-attachment", 
        extend: JSON.stringify({ method, filename: file.name }) 
      })
      
      if (isImageFile(file.name)) {
        addImageAttachment(file)
      } else {
        addLocalFileAttachment(file)
      }
    }
  }

  async function addImageAttachment(file: File) {
    const id = crypto.randomUUID()
    filesById.set(id, file)

    // validateFile 把 100MB 绝对上限/格式白名单/空文件挡在压缩之前;10MB 图片限制改走下方自动压缩
    const validationErr = validateFile(file)
    if (validationErr) {
      setAttachments(prev => [...prev, {
        id, filename: file.name,
        mime: file.type || imageMimeFor(file.name),
        size: file.size, status: 'error', source: 'pending',
        error: validationErr.message, retriable: false,
      }])
      return
    }

    setAttachments(prev => [...prev, {
      id, filename: file.name,
      mime: file.type || imageMimeFor(file.name),
      size: file.size, status: 'uploading', source: 'pending',
      previewUrl: URL.createObjectURL(file),
    }])

    // 超限图片静默压缩(微信式):先挂 uploading chip 再压缩,期间有可见反馈;
    // GIF/压不动返回 null 时回退原报错文案。上限统一 1MB(内外网一致),产物保持原格式
    let uploadFile = file
    if (file.size > MAKE_IMAGE_MAX) {
      const compressed = await compressImageWithNotice(file, MAKE_IMAGE_MAX)
      if (!compressed) {
        setAttachments(prev => prev.map(a =>
          a.id === id
            ? { ...a, status: 'error', error: `图片超过 ${Math.round(MAKE_IMAGE_MAX / 1024 / 1024)}MB 上限，请压缩后重新上传`, retriable: false }
            : a
        ))
        return
      }
      uploadFile = compressed
      // retryUpload 从 filesById 取文件,必须换成压缩产物,重试才不会拿原图再撞限制
      filesById.set(id, compressed)
      tracker.interaction({ module: "design", name: "image-auto-compress", extend: JSON.stringify({ before: file.size, after: compressed.size, format: compressed.type }) })
      setAttachments(prev => prev.map(a =>
        a.id === id ? { ...a, filename: compressed.name, mime: compressed.type, size: compressed.size } : a
      ))
    }

    void doImageImport(id, uploadFile, uploadFile.name)
  }

  async function doImageImport(id: string, rawFile: File, filename: string): Promise<boolean> {
    try {
      // 代码工作区:图片直落项目根 (relDir="",统一文件树的一部分,source 直接 'local'),不走 tmps 暂存/pending 迁移。
      // 新 IPC 缺失(新旧版本错配的升级窗口)时落回下方普通链路——附件仍可发送,仅落点退化为 session uploads。
      if (isProjectScope()) {
        const base = projectDir()
        const api = getDesktopApi()
        let srcPath = ""
        try {
          srcPath = api?.getPathForFile?.(rawFile) ?? ""
        } catch {
          srcPath = ""
        }
        const dest = base && srcPath && typeof api?.copyFileToProjectDir === "function"
          ? await api.copyFileToProjectDir(srcPath, base, "", filename)
          : base && typeof api?.writeFileToProjectDir === "function"
            ? await api.writeFileToProjectDir(await rawFile.arrayBuffer(), base, "", filename)
            : null
        if (dest) {
          const landedName = dest.split(/[\\/]/).pop()
          setAttachments(prev => prev.map(a =>
            a.id === id ? { ...a, status: 'done', source: 'local', path: dest, filename: landedName || a.filename, error: undefined } : a
          ))
          tracker.interaction({ module: "design", name: "attachment-import-result", extend: JSON.stringify({ success: true, kind: "image" }) })
          return true
        }
      }
      const dest = await importFileToWorktree(
        { filename, file: rawFile },
        { baseDir: projectDir(), api: getDesktopApi() },
      )
      if (!dest) {
        setAttachments(prev => prev.map(a =>
          a.id === id ? { ...a, status: 'error', error: '当前环境无法导入该图片，请从文件选择器选择文件', retriable: false } : a
        ))
        tracker.interaction({ module: "design", name: "attachment-import-result", extend: JSON.stringify({ success: false, kind: "image" }) })
        return false
      }
      const landedName = dest.split(/[\\/]/).pop()
      setAttachments(prev => prev.map(a =>
        a.id === id ? { ...a, status: 'done', source: 'pending', path: dest, filename: landedName || a.filename, error: undefined } : a
      ))
      tracker.interaction({ module: "design", name: "attachment-import-result", extend: JSON.stringify({ success: true, kind: "image" }) })
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : '导入失败'
      setAttachments(prev => prev.map(a =>
        a.id === id ? { ...a, status: 'error', error: message, retriable: true } : a
      ))
      tracker.interaction({ module: "design", name: "attachment-import-result", extend: JSON.stringify({ success: false, kind: "image" }) })
      return false
    }
  }

  async function addLocalFileAttachment(file: File) {
    const id = crypto.randomUUID()
    const sid = params.id
    // 代码工作区:无 session 也直传项目根 (scope=project,dir 缺省=项目根,后端 sessionId 可缺省),不走 tmps 暂存
    const projectScope = isProjectScope()

    if (!sid && !projectScope) {
      setAttachments(prev => [...prev, {
        id,
        filename: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        status: 'uploading',
        source: 'pending',
      }])
      
      try {
        const projectDirValue = projectDir()
        if (!projectDirValue) {
          showOctoToast({ title: "无法添加附件", description: "未选择项目目录", variant: "error" })
          return
        }
        
        const api = getDesktopApi()
        if (!api?.writeFileBuffer) {
          showOctoToast({ title: "无法添加附件", description: "不支持文件操作", variant: "error" })
          return
        }
        
        const buffer = await file.arrayBuffer()
        const sep = projectDirValue.includes("\\") ? "\\" : "/"
        const tempPath = [projectDirValue, ".octo", "tmps", "make", "uploads", file.name].join(sep)
        
        await api.writeFileBuffer(tempPath, buffer)
        
        setAttachments(prev => prev.map(a => 
          a.id === id ? { 
            ...a, 
            status: 'done' as const,
            source: 'pending' as const,
            path: tempPath,
          } : a
        ))
        
        showOctoToast({ title: "已添加附件", description: file.name })
      } catch (err) {
        const message = err instanceof Error ? err.message : '保存失败'
        setAttachments(prev => prev.map(a =>
          a.id === id ? { ...a, status: 'error' as const, error: message } : a
        ))
      }
      return
    }
    
    setAttachments(prev => [...prev, {
      id,
      filename: file.name,
      mime: file.type || 'application/octet-stream',
      size: file.size,
      status: 'uploading',
      source: 'external',
    }])
    
    try {
      const reader = new FileReader()
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => {
          const result = reader.result as string
          resolve(result.split(",")[1] || result)
        }
        reader.onerror = () => reject(new Error("读取文件失败"))
        reader.readAsDataURL(file)
      })
      
      const result = await uploadArtifactFile(
        globalSDK.url,
        sdk.directory || "",
        sid ?? "",
        file.name,
        base64,
        undefined,
        projectScope ? "project" : undefined,
      )
      
      setAttachments(prev => prev.map(a => 
        a.id === id ? { 
          ...a, 
          status: 'done' as const, 
          source: 'local' as const,
          path: result.path,
        } : a
      ))
    } catch (err) {
      const message = err instanceof Error ? err.message : '上传失败'
      setAttachments(prev => prev.map(a =>
        a.id === id ? { ...a, status: 'error' as const, error: message } : a
      ))
    }
  }

  /**
   * Download a URL and save it into the current session's uploads directory,
   * then add it as an attachment. Reports progress via onProgress (0-100).
   * Filename is taken from the URL's hash fragment if present, else from pathname.
   */
  async function downloadUrlToSession(
    url: string,
    onProgress: (pct: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const sid = params.id

    const projectDirValue = projectDir()
    if (!projectDirValue) throw new Error("未选择项目目录")

    const api = getDesktopApi()
    if (!api?.writeFileBuffer) throw new Error("不支持文件操作")

    onProgress(0)
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error(`下载失败: ${response.status}`)
    const blob = await response.blob()
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError")
    const buffer = await blob.arrayBuffer()

    // Filename: prefer URL hash fragment, else pathname basename, else fallback
    const parsed = new URL(url)
    let filename: string
    if (parsed.hash && parsed.hash.length > 1) {
      filename = decodeURIComponent(parsed.hash.slice(1))
    } else {
      const basename = parsed.pathname.split("/").filter(Boolean).pop() || ""
      filename = basename || `download-${crypto.randomUUID().slice(0, 8)}`
    }
    // Strip any path separators in filename to prevent traversal
    filename = filename.split(/[\\/]/).pop() || filename

    const sep = projectDirValue.includes("\\") ? "\\" : "/"
    // No session yet → stage in tmps (same as addLocalFileAttachment); session ready → land in uploads/
    const destPath = sid
      ? [projectDirValue, ".octo", sid, "uploads", filename].join(sep)
      : [projectDirValue, ".octo", "tmps", "make", "uploads", filename].join(sep)

    await api.writeFileBuffer(destPath, buffer)
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError")

    onProgress(60)
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError")

    if (maxAttachments()) {
      showOctoToast({ title: "附件数量已达上限", description: "最多添加 5 个附件" })
      return
    }

    setAttachments(prev => [...prev, {
      id: crypto.randomUUID(),
      filename,
      mime: blob.type || 'application/octet-stream',
      size: blob.size,
      status: 'done',
      // pending = staged in tmps, moved into session uploads when session is created;
      // local = already in the session uploads directory
      source: sid ? 'local' : 'pending',
      path: destPath,
    }])

    // Refresh file management panel so the new file appears in the uploaded list
    setFilesRefreshKey(k => k + 1)

    onProgress(100)
    showOctoToast({ title: "已添加附件", description: filename })
  }

  /**
   * Download a product-asset-library file into the current session's uploads
   * directory (or tmps if no session yet), by type (spec line 71-85):
   * - type 30: fetch from baseUrl + '/main' + versionInfo[0].filePath + '/' + versionInfo[0].fileName
   * - type 40: EdmUtil.download([{ name, size, docId }]) (callback-based, wrapped as Promise)
   * ZIP files (by download name suffix) are extracted into the uploads dir and the
   * archive is not kept; the returned path is the extracted folder in that case.
   * Does NOT add as attachment — only downloads. Chip insertion is handled
   * separately by AddonMenu via insertMention.
   */
  async function downloadProductAsset(
    file: {
      type?: number
      fileName: string
      s3BaseUrl?: string
      docPath?: string
      parseS3BaseUrl?: string
      parseDocPath?: string
      docId?: string
      fileSize?: number
      versionInfo?: { filePath: string; fileName: string; fileSize: number }[] | null
    },
    onProgress: (pct: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const sid = params.id
    const projectDirValue = projectDir()
    if (!projectDirValue) throw new Error("未选择项目目录")
    const api = getDesktopApi()
    if (!api?.writeFileBuffer) throw new Error("不支持文件操作")

    onProgress(0)
    let buffer: ArrayBuffer
    let downloadName: string
    if (file.type === 40) {
      // type 40: 下载路径 = s3BaseUrl + '/' + docPath;带 parse 字段时改用 parse 源文件。
      const useParse = hasAssetParseSource(file) && !isAssetArchiveDocPath(file.docPath)
      const remotePath = useParse ? file.parseDocPath! : file.docPath
      if (!remotePath) throw new Error("缺少 docPath,无法下载")
      downloadName = remotePath
      const fileUrl = encodeAssetUrl(joinUrl(useParse ? file.parseS3BaseUrl! : file.s3BaseUrl, remotePath))
      const response = await fetch(fileUrl, { signal })
      if (!response.ok) throw new Error(`下载失败: ${response.status}`)
      const blob = await response.blob()
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError")
      buffer = await blob.arrayBuffer()
    } else {
      // type 30: versionInfo 下载路径(baseUrl + '/main' + filePath + '/' + fileName)
      const version = file.versionInfo?.[0]
      if (!version) throw new Error("缺少版本信息,无法下载")
      downloadName = version.fileName
      const baseUrl = import.meta.env.VITE_OCTO_BASE_URL || ""
      const remotePath = `/main${version.filePath}/${version.fileName}`
      const fileUrl = encodeAssetUrl(joinUrl(baseUrl, remotePath))
      const response = await fetch(fileUrl, { signal })
      if (!response.ok) throw new Error(`下载失败: ${response.status}`)
      const blob = await response.blob()
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError")
      buffer = await blob.arrayBuffer()
    }
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError")

    const sep = projectDirValue.includes("\\") ? "\\" : "/"
    // 代码工作区:直落项目根 (统一文件树的一部分,无 session 依赖,不走 tmps);
    // 普通工作区:有 session 落 .octo/<sid>/uploads,无 session 暂存 tmps(原行为)。
    const dir = isProjectScope()
      ? projectDirValue
      : sid
        ? [projectDirValue, ".octo", sid, "uploads"].join(sep)
        : [projectDirValue, ".octo", "tmps", "make", "uploads"].join(sep)

    const isZip = downloadName.toLowerCase().endsWith(".zip")

    if (isZip) {
      try {
        // Extract into uploads/<sanitized file.fileName> (dedup with (N) suffix via dirExists); archive not kept
        const JSZip = (await import("jszip")).default
        const zip = await JSZip.loadAsync(buffer)
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError")

        const safeBaseName = sanitizeFilename(file.fileName)
        let folderName = safeBaseName
        let counter = 1
        if (api.dirExists) {
          while (await api.dirExists([dir, folderName].join(sep))) {
            folderName = `${safeBaseName} (${counter})`
            counter++
          }
        }
        const folderPath = [dir, folderName].join(sep)

        for (const [relativePath, zipEntry] of Object.entries(zip.files)) {
          if (zipEntry.dir) continue
          const normalized = relativePath
            .split("/")
            .map((seg) => seg.replace(/[\\/:*?"<>|#%]/g, "_"))
            .join(sep)
          const content = await zipEntry.async("uint8array")
          await api.writeFileBuffer([folderPath, normalized].join(sep), content.buffer as ArrayBuffer)
        }
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError")

        onProgress(100)
        setFilesRefreshKey(k => k + 1)
        return folderPath
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err
        // Not a valid ZIP — fall through to save as regular file
      }
    }

    // Non-ZIP: type 40 的 fileName 自带后缀(spec line 77,带 parse 字段时后缀改 md),直接用;type 30 的 fileName 不含后缀,追加 version 的扩展名
    let saveName: string
    if (file.type === 40) {
      saveName = sanitizeFilename(getAssetDisplayName(file))
    } else {
      const dot = downloadName.lastIndexOf(".")
      const ext = dot > 0 ? downloadName.slice(dot) : ""
      saveName = sanitizeFilename(`${file.fileName}${ext}`)
    }
    const finalName = await resolveUniqueFilename(dir, saveName)
    const destPath = [dir, finalName].join(sep)
    await api.writeFileBuffer(destPath, buffer)
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError")

    onProgress(100)
    setFilesRefreshKey(k => k + 1)
    return destPath
  }

  async function resolveUniqueFilename(dir: string, filename: string): Promise<string> {
    const api = getDesktopApi()
    if (!api?.fileExists) return filename
    const dot = filename.lastIndexOf(".")
    const base = dot > 0 ? filename.slice(0, dot) : filename
    const ext = dot > 0 ? filename.slice(dot) : ""
    const sep = dir.includes("\\") ? "\\" : "/"
    let candidate = filename
    let i = 1
    while (await api.fileExists([dir, candidate].join(sep))) {
      candidate = `${base} (${i})${ext}`
      i++
    }
    return candidate
  }

  function handlePaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter(item => item.kind === "file")
      .map(item => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (files.length === 0) return
    e.preventDefault()
    request(() => handleAddFiles(files, "paste"))
  }

  function retryUpload(id: string) {
    const file = filesById.get(id)
    const att = attachments().find(a => a.id === id)
    if (!file || !att) return

    setAttachments(prev => prev.map(a =>
      a.id === id ? { ...a, status: 'uploading' as const, error: undefined } : a
    ))

    tracker.interaction({ module: "design", name: "attachment-retry", extend: JSON.stringify({ filename: att.filename }) })
    void doImageImport(id, file, att.filename)
  }

  function removeAttachment(id: string) {
    const att = attachments().find(a => a.id === id)
    if (att?.previewUrl) URL.revokeObjectURL(att.previewUrl)
    filesById.delete(id)
    setAttachments(prev => prev.filter(a => a.id !== id))
  }

  function removeAttachmentsByPath(paths: string[]) {
    const normalizedPaths = new Set(paths.map(p => p.replace(/\\/g, "/")))
    setAttachments(prev => prev.filter(a => {
      if (!a.path) return true
      return !normalizedPaths.has(a.path.replace(/\\/g, "/"))
    }))
  }

  function renameAttachmentPath(oldPath: string, newPath: string, newFilename: string) {
    const normalizedOld = oldPath.replace(/\\/g, "/")
    setAttachments(prev => prev.map(a => {
      if (!a.path || a.path.replace(/\\/g, "/") !== normalizedOld) return a
      return { ...a, path: newPath, filename: newFilename }
    }))
  }

  function handleSpecSelect() {
    dialogPop.show(async () => {
      const api = getDesktopApi()
      if (!api?.getAssetsConfig) return
      
      try {
        const info = await api.getAssetsConfig() as AssetsConfig
        
        // 设置显示值和技能名称
        const designSpec = info?.user?.designSpec
        const placeholder = info?.user?.placeholder
        if (designSpec) setSelectedSpecName(designSpec)
        if (placeholder) setSelectedSpecDisplay(placeholder)
        
        // 保存 sessionJson 到临时文件
        const sessionJson = info?.user?.sessionJson
        const projectDirValue = projectDir()
        if (sessionJson && projectDirValue && api?.writeFileBuffer) {
          const sep = projectDirValue.includes("\\") ? "\\" : "/"
          const configPath = [projectDirValue, ".octo", "tmps", "make", "resource", "assets_config.json"].join(sep)
          const encoder = new TextEncoder()
          const buffer = encoder.encode(sessionJson).buffer as ArrayBuffer
          await api.writeFileBuffer(configPath, buffer)
        }
      } catch (err) {
        console.error("[handleSpecSelect] Failed:", err)
      }
    })
  }

  // 把预会话(pending)附件搬进 session uploads。代码工作区下所有写入链路都直落项目根 (统一文件树)、
  // 不产生 pending 附件,此函数自然 no-op(仅在新旧版本错配的 IPC 缺失回退场景会产生少量 pending,
  // 此时退化为 session uploads 落点,文件仍可被 agent 读取)。
  async function movePendingUploadsToSession(sessionId: string) {
    const projectDirValue = projectDir()
    if (!projectDirValue) return

    const api = getDesktopApi()
    if (!api?.movePendingUploadToSession && !api?.readFileBuffer) return

    const pendingAttachments = attachments().filter(a => a.source === 'pending' && a.path)
    const failed: string[] = []

    for (const att of pendingAttachments) {
      try {
        let newPath: string | null = null
        if (api.movePendingUploadToSession) {
          newPath = await api.movePendingUploadToSession(att.path!, projectDirValue, sessionId)
        } else if (api.readFileBuffer && api.writeFileBuffer) {
          const buffer = await api.readFileBuffer(att.path!)
          if (!buffer) continue
          const sep = projectDirValue.includes("\\") ? "\\" : "/"
          newPath = [projectDirValue, ".octo", sessionId, "uploads", att.filename].join(sep)
          await api.writeFileBuffer(newPath, buffer)
        }
        if (newPath) {
          setAttachments(prev => prev.map(a =>
            a.id === att.id ? { ...a, path: newPath, source: 'local' as const } : a
          ))
        }
      } catch (err) {
        console.error(`[movePendingUploadsToSession] Failed to move ${att.filename}:`, err)
        failed.push(att.filename)
      }
    }
    if (failed.length > 0) {
      showOctoToast({ title: "附件迁移失败", description: `${failed.join("、")} 将以原路径发送，可能无法被读取`, variant: "error" })
    }
  }

  async function moveAssetsConfigToSession(sessionId: string) {
    const projectDirValue = projectDir()
    if (!projectDirValue) return

    const api = getDesktopApi()
    if (!api?.getAssetsConfig || !api?.writeFileBuffer) return

    const sep = projectDirValue.includes("\\") ? "\\" : "/"

    const finalPath = isProjectScope()
      ? [projectDirValue, ".octo", "resource", "assets_config.json"].join(sep)
      : [projectDirValue, ".octo", sessionId, "resource", "assets_config.json"].join(sep)

    try {
      const info = await api.getAssetsConfig() as AssetsConfig
      const encoder = new TextEncoder()
      const buffer = encoder.encode(JSON.stringify(info)).buffer as ArrayBuffer
      await api.writeFileBuffer(finalPath, buffer)
    } catch (err) {
      console.error("[moveAssetsConfigToSession] Failed:", err)
      showOctoToast({ title: "设计规范配置同步失败", description: sessionErrorMessage(err, "请稍后重试"), variant: "error" })
    }
  }

  function handleFileInputChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    if (input.files?.length) {
      handleAddFiles(Array.from(input.files), "picker")
      input.value = ""
    }
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"
    setIsDragOver(true)
  }

  function handleDragLeave() {
    setIsDragOver(false)
  }

  const { request, gate } = useUploadRiskGate({ module: "design" })

  function handleDrop(e: DragEvent) {
    e.preventDefault()
    setIsDragOver(false)
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    request(() => handleAddFiles(files, "drop"))
  }

  /** 对话区卡片点击：上报打点后转交 handleOpenResult */
  function handleConversationCardOpen(card: OutputCard) {
    tracker.interaction({
      module: "design",
      name: "result-card-open",
      extend: JSON.stringify({ type: card.type, subtype: card.subtype }),
    })
    void handleOpenResult(card)
  }

  /** 打开结果到 ResultViewer（优先恢复 localStorage 编辑版本） */
  async function handleOpenResult(card: OutputCard) {
    const fromAttachment = card.fromAttachment ?? false
    // 不支持预览的 file 类型:弹窗提示 + 提供下载入口,不打开 result-viewer tab。
    // 必须在 setResultViewMode/ml.showRight 之前拦截,否则会切到 tabs 模式显示空 ResultViewer。
    // link 类型的磁盘路径会经 inferOutputType 推断,只有真正无法预览的扩展名才会落到 'file'。
    if (card.type === "file") {
      dialog.show(() => (
        <DialogPreviewUnavailable
          filename={card.title}
          filePath={card.filePath}
          sdkUrl={sdk.url}
          sdkDirectory={sdk.directory || ""}
        />
      ))
      tracker.interaction({ module: "design", name: "preview-unavailable", extend: JSON.stringify({ title: card.title }) })
      return
    }

    // 根部收口:任何带本地 filePath 的卡片,扩展名属于不可预览集合(exe/office/压缩包等)
    // → 弹下载 dialog,不开 tab。覆盖 artifact 卡片/文件管理入口/未来新增打开入口;
    // http URL 不在此列(后续 URL 分支处理);link 卡片路径在 content 里(filePath 通常为空),
    // 由下方 link 校验块的守卫覆盖。
    if (card.filePath && !/^https?:\/\//i.test(card.filePath) && isBlockedLocalFile(card.filePath)) {
      const fp = card.filePath
      dialog.show(() => (
        <DialogPreviewUnavailable
          filename={fp.split(/[/\\]/).pop() ?? card.title}
          filePath={fp}
          sdkUrl={sdk.url}
          sdkDirectory={sdk.directory || ""}
        />
      ))
      tracker.interaction({ module: "design", name: "preview-unavailable", extend: JSON.stringify({ title: card.title }) })
      return
    }

    // link 类型先校验,打不开直接 toast 返回,不切 tabs 模式(否则右侧停留在无 tab 的 tabs 视图)
    if (card.type === "link") {
      const linkContent = (card.content ?? "").trim()
      if (!linkContent) {
        showOctoToast({ title: "打开失败", description: "链接内容为空", variant: "error" })
        tracker.interaction({ module: "design", name: "preview-link-failed", extend: JSON.stringify({ reason: "empty-content" }) })
        return
      }
      if (!/^([A-Za-z]:[/\\]|\/)/.test(linkContent) && !projectDir()) {
        showOctoToast({ title: "打开失败", description: "未选择项目目录，无法打开相对路径", variant: "error" })
        tracker.interaction({ module: "design", name: "preview-link-failed", extend: JSON.stringify({ reason: "no-project-dir" }) })
        return
      }
      // 磁盘路径(绝对/相对)指向不可预览扩展名(exe/office/压缩包等)→ 弹下载 dialog,不开 tab。
      if (!/^https?:\/\//i.test(linkContent) && isBlockedLocalFile(linkContent)) {
        const normalizedLink = linkContent.replace(/\\/g, "/")
        const dir = projectDir()
        const absolutePath = /^([A-Za-z]:[/\\]|\/)/.test(linkContent)
          ? normalizedLink.replace(/\/+/g, "/")
          : dir
            ? dir.replace(/\\/g, "/").replace(/\/+$/, "") + "/" + normalizedLink
            : normalizedLink
        dialog.show(() => (
          <DialogPreviewUnavailable
            filename={absolutePath.split("/").pop() ?? card.title}
            filePath={absolutePath}
            sdkUrl={sdk.url}
            sdkDirectory={sdk.directory || ""}
          />
        ))
        tracker.interaction({ module: "design", name: "preview-link-failed", extend: JSON.stringify({ reason: "unpreviewable-ext" }) })
        return
      }
    }

    setResultViewMode("tabs")
    ml.showRight()

    // link 类型:content 是 URL 或磁盘路径,不保存,直接打开
    // URL:        创建 html tab,filePath=URL(复用 preview URL 工作流,ActionBar 行为一致)
    // 磁盘路径:   转绝对路径,按扩展名推断 type(复用本地文件渲染逻辑)
    if (card.type === "link") {
      const linkContent = (card.content ?? "").trim()

      // fastui 预览(SPEC-DES-004):卡片只记产物,地址由预览面板打开时向主进程当场取。
      // 本方案之前生成的卡片是 http://127.0.0.1:<port> —— 端口早已过期,
      // 在 fastui 会话里一律按「产物未知」处理,交给主进程在对话只有一个工程时确定。
      const fastuiName = parseFastuiPreview(linkContent)
      const legacyFastui =
        fastuiName === null && isLocalPreviewUrl(linkContent) && params.id && projectDir()
          ? await hasFastuiProject(fastuiTargetOf(projectDir()!, params.id)!)
          : false
      if (fastuiName !== null || legacyFastui) {
        const previewUrl = fastuiPreviewUrl(fastuiName ?? "")
        const existingPreview = tabStore.tabs().find(t => t.type === "html" && t.filePath === previewUrl)
        if (existingPreview) {
          tabStore.activate(existingPreview.id)
          tracker.interaction({ module: "design", name: "preview-link", extend: JSON.stringify({ type: "fastui", reused: true }) })
          return
        }
        tabStore.openTab({
          id: `link-fastui-${params.id ?? ""}-${fastuiName ?? ""}`,
          title: fastuiName || card.title,
          type: "html",
          subtype: "fastui",
          content: "",
          filePath: previewUrl,
          artifactIdentifier: card.artifactIdentifier,
          createdAt: card.createdAt,
          fromAttachment,
        })
        tracker.interaction({ module: "design", name: "preview-link", extend: JSON.stringify({ type: "fastui", legacy: legacyFastui }) })
        return
      }

      if (/^https?:\/\//i.test(linkContent)) {
        // 去重:如果 ResultViewer 已有同 URL 的 html tab(可能由文件管理入口打开),直接激活
        const existingUrl = tabStore.tabs().find(t => t.type === "html" && t.filePath === linkContent)
        if (existingUrl) {
          tabStore.activate(existingUrl.id)
          tracker.interaction({ module: "design", name: "preview-link", extend: JSON.stringify({ type: "url", reused: true }) })
          return
        }
        const tabId = `link-url-${linkContent.replace(/[/\\:?#&=]/g, "-")}`
        tabStore.openTab({
          id: tabId,
          title: card.title,
          type: "html",
          subtype: "url",
          content: "",
          filePath: linkContent,
          artifactIdentifier: card.artifactIdentifier,
          createdAt: card.createdAt,
          fromAttachment,
        })
        tracker.interaction({ module: "design", name: "preview-link", extend: JSON.stringify({ type: "url" }) })
        return
      }

      // 磁盘路径:转绝对路径
      const normalizedPath = linkContent.replace(/\\/g, "/")
      const isAbsolute = /^([A-Za-z]:[/\\]|\/)/.test(linkContent)
      let absolutePath: string
      if (isAbsolute) {
        absolutePath = normalizedPath
      } else {
        const dir = projectDir()
        if (!dir) return
        const normalizedDir = dir.replace(/\\/g, "/")
        absolutePath = normalizedDir
        if (!absolutePath.endsWith("/") && !normalizedPath.startsWith("/")) {
          absolutePath += "/"
        }
        absolutePath += normalizedPath
      }
      absolutePath = absolutePath.replace(/\/+/g, "/")

      // 去重:如果 ResultViewer 已有同 filePath 的 tab(可能由文件管理入口打开),
      // 直接激活,并刷新内容(镜像 non-link 分支 3368-3389 的逻辑)
      // 注意:已有 tab 的 filePath 可能保留 Windows 反斜杠(来自 artifactFileToOutputCard
      // 的 file.path),而 absolutePath 已归一化为正斜杠,需两侧统一再比较
      const existingLocal = tabStore.tabs().find(t => {
        if (!t.filePath || t.type === "design-plan") return false
        return t.filePath.replace(/\\/g, "/") === absolutePath
      })
      if (existingLocal) {
        // ★ 先 activate,后台再比对磁盘内容(镜像 non-link 分支的优化)
        tabStore.activate(existingLocal.id)
        tracker.interaction({ module: "design", name: "preview-link", extend: JSON.stringify({ type: "local", reused: true }) })
        // 媒体类型跳过:二进制文件当文本解码无意义且耗 CPU; 不可预览扩展名也跳过
        if (!["image", "video", "audio", "pdf"].includes(existingLocal.type) && !isBlockedLocalFile(existingLocal.filePath ?? "")) {
          // ★ createStore 下 tab 是 proxy,需要快照做前后对比(同 non-link 分支)
          const existingBefore = { ...existingLocal } as ResultTab
          // ★ 版本号守卫:读盘期间若再次激活发起更新的比对,或 tab 内容已被外部(用户编辑 /
          //   agent 更新 / 更早完成的读盘)改动,较旧的读盘结果放弃更新,避免覆盖较新内容。
          const token = bgCompareGuard.issue(existingLocal.id)
          void (async () => {
            try {
              const api = getDesktopApi()
              const buf = await api?.readFileBuffer?.(existingLocal.filePath!)
              if (!buf) return
              const currentTab = tabStore.tabs().find(t => t.id === existingLocal.id)
              if (!currentTab) return
              if (!bgCompareGuard.canApply(existingLocal.id, token, currentTab.content, existingBefore.content)) return
              const fileContent = new TextDecoder().decode(buf)
              if (fileContent && fileContent !== existingBefore.content) {
                tabStore.updateTabContent(existingLocal.id, fileContent)
                const updated = tabStore.tabs().find(t => t.id === existingLocal.id)
                if (updated) {
                  await historyController.onTabOpen({ ...updated, content: fileContent }, existingBefore)
                }
              } else {
                // 内容未变:仍调用 onTabOpen 初始化 lastFileHash 基线,否则下次 onFileRefresh
                // 因 prevHash===undefined 把首次外部修改当基线跳过、不生成历史版本。
                await historyController.onTabOpen({ ...currentTab }, existingBefore)
              }
            } catch (err) {
              console.error("[handleOpenLocalFile] background content compare failed", err)
            }
          })()
        }
        return
      }

      const tabId = `link-file-${absolutePath.replace(/[/\\:]/g, "-")}`
      const inferredType = inferOutputType(absolutePath)
      tabStore.openTab({
        id: tabId,
        title: card.title,
        type: inferredType,
        subtype: card.subtype,
        content: "",
        filePath: absolutePath,
        artifactIdentifier: card.artifactIdentifier,
        createdAt: card.createdAt,
        fromAttachment,
      })

      if (inferredType !== "design-plan") {
        const api = getDesktopApi()
        const buf = await api?.readFileBuffer?.(absolutePath)
        // 超大文件跳过 decode:防止巨型文本撑爆 tab store 与下游渲染器
        if (buf && buf.byteLength <= MAX_LOCAL_PREVIEW_BYTES) {
          const fileContent = new TextDecoder().decode(buf)
          if (fileContent) {
            tabStore.updateTabContent(tabId, fileContent)
          }
        }
        const tab = tabStore.tabs().find((t) => t.id === tabId)
        if (tab) {
          await historyController.onTabOpen(tab, undefined)
        }
      }
      tracker.interaction({ module: "design", name: "preview-link", extend: JSON.stringify({ type: "local", ext: absolutePath.split(".").pop() }) })
      return
    }

    // URL 类型：跳过文件推断和加载
    const isUrl = card.filePath?.match(/^https?:\/\//i)

    // 标记：内容是否从文件加载（用于跳过不必要的持久化）
    let contentLoadedFromFile = false
    
    // ★ Step -1: 内容型 artifact 卡 → 确保磁盘文件存在 (每次点击复查,缺失即补写)
    // 背景: card.filePath 赋值后随 outputCards memo 缓存跨点击存活,旧门 (!card.filePath) 会让
    // 「赋值成功但落盘失败 / 文件事后被删」的卡片永久短路 → local:// 404 不再补写。
    // 代码工作区:推断/落盘到 output/<sid前缀>/<原名> (kind="code",与升级迁移落点一致);普通工作区:.octo/<sid>/outputs (原行为)
    if (!isUrl && projectDir() && params.id) {
      const saveable = ["html", "deck", "svg", "markdown-document", "markdown", "code-snippet"]
      if (saveable.includes(card.type)) {
        const kind = workspaceKind()
        const api = getDesktopApi()
        let targetPath = card.filePath
        let needsWrite = false
        if (targetPath) {
          needsWrite = typeof api?.fileExists === "function" ? !(await api.fileExists(targetPath)) : false
          if (needsWrite) octoLog("[MakePage] Artifact file missing on disk, will re-create:", targetPath)
        } else {
          const inferred = await inferArtifactFilePath(card.title, card.type, params.id!, projectDir()!, kind)
          targetPath = inferred.filePath
          needsWrite = !inferred.exists
          octoLog("[MakePage] Inferred filePath for artifact:", inferred.filePath, "exists:", inferred.exists)
        }
        if (targetPath) {
          card.filePath = targetPath
          if (needsWrite) {
            try {
              await autoSaveArtifact(params.id!, card, projectDir()!, kind)
              octoLog("[MakePage] Created new file for artifact:", targetPath)
            } catch (err) {
              // 典型成因:目录无写权限(EACCES)/Windows 保留名/超长路径。toast 给排障入口;
              // 下次点击门会复查存在性并自动重试
              console.error("[MakePage] Re-create artifact file failed:", targetPath, err)
              showOctoToast({
                title: "产物写入失败",
                description: `${targetPath}${err instanceof Error ? ` (${err.message})` : ""}`,
                variant: "error",
              })
            }
          }
        }
      }
    }

    // ★ Step -0.5: 等待文件落盘。正常情况第一次 fileExists 就返回 true;
    // 非媒体类型有 card.content 兜底,短轮询 5 次(750ms)即可,超时放行不阻断用户。
    // 媒体类型(图片/视频/音频/PDF)先开 tab 不阻塞,后台轮询落盘后 bump filesRefreshKey 触发重载。
    if (!isUrl && card.filePath) {
      const api = getDesktopApi()
      if (api?.fileExists) {
        const isMedia = ["image", "video", "audio", "pdf"].includes(card.type)
        if (!isMedia) {
          for (let i = 0; i < 5; i++) {
            if (await api.fileExists(card.filePath)) break
            await new Promise((r) => setTimeout(r, 150))
          }
        }
      }
    }
    
    // ★ Step 0: 如果已有匹配的 tab，直接激活；文件内容比对走后台异步,不阻塞 UI。
    if (card.filePath) {
      // 归一化:已有 tab 的 filePath 可能保留 Windows 反斜杠(来自 artifactFileToOutputCard
      // 的 file.path),card.filePath 也可能来自不同入口(handleOpenLocalFile 已归一化为正斜杠,
      // Design Files 保留原始反斜杠),两侧统一后再比较
      const normalizedCardPath = card.filePath.replace(/\\/g, "/")
      const existingTab = tabStore.tabs().find(t => {
        if (!t.filePath) return false
        const normalizedTPath = t.filePath.replace(/\\/g, "/")
        if (t.type === "html" && isUrl) return normalizedTPath === normalizedCardPath
        if (t.type === "html" || t.type === "svg") return normalizedTPath === normalizedCardPath
        if (["image", "video", "audio", "pdf", "text"].includes(t.type)) return normalizedTPath === normalizedCardPath
        return false
      })
      if (existingTab) {
        // ★ 先 activate:在新架构下 iframe 已挂载,切换瞬时完成。
        tabStore.activate(existingTab.id)
        // ★ 后台比对磁盘内容:若外部编辑导致内容变化,异步更新 tab(iframe srcdoc 会重算)。
        // 媒体类型(图片/视频/音频/PDF)渲染靠 local:// 直读文件,不用 tab.content → 跳过,避免二进制当文本解码。
        if (!isUrl && existingTab.type !== "design-plan" && !["image", "video", "audio", "pdf"].includes(existingTab.type)) {
          const tabId = existingTab.id
          const tabFilePath = existingTab.filePath!
          // ★ createStore 下 tab 是 proxy,openTab/updateTabContent 之后读 .content 会变。
          //   historyController.onTabOpen 用 (current, before) 做前后对比,所以这里快照一份。
          const existingBefore = { ...existingTab } as ResultTab
          // ★ 版本号守卫:读盘期间若再次激活发起更新的比对,或 tab 内容已被外部(用户编辑 /
          //   agent 更新 / 更早完成的读盘)改动,较旧的读盘结果放弃更新,避免覆盖较新内容。
          const token = bgCompareGuard.issue(tabId)
          void (async () => {
            try {
              const api = getDesktopApi()
              const buf = await api?.readFileBuffer?.(tabFilePath)
              if (!buf) return
              const currentTab = tabStore.tabs().find(t => t.id === tabId)
              if (!currentTab) return
              if (!bgCompareGuard.canApply(tabId, token, currentTab.content, existingBefore.content)) return
              const fileContent = new TextDecoder().decode(buf)
              if (fileContent && fileContent !== existingBefore.content) {
                tabStore.updateTabContent(tabId, fileContent)
                const updated = tabStore.tabs().find(t => t.id === tabId)
                if (updated) {
                  await historyController.onTabOpen({ ...updated, content: fileContent }, existingBefore)
                }
              } else {
                // 内容未变:仍调用 onTabOpen 初始化 lastFileHash 基线,否则下次 onFileRefresh
                // 因 prevHash===undefined 把首次外部修改当基线跳过、不生成历史版本。
                await historyController.onTabOpen({ ...currentTab }, existingBefore)
              }
            } catch (err) {
              console.error("[handleOpenResult] background content compare failed", err)
            }
          })()
        }
        return
      }
    }
    
    // ★ Step 1: 从文件加载内容（编辑已保存到文件）
    if (card.filePath && !isUrl) {
      const skipContentLoad = ["image", "video", "audio", "pdf", "svg"].includes(card.type)
      if (!skipContentLoad) {
        const filePath = card.filePath
        try {
          const response = await fetch(`${sdk.url}/file/content?path=${encodeURIComponent(filePath)}`, {
            headers: { ...directoryHeader(sdk.directory || ""), ...serverAuthHeaders(sdk.url) },
          })
          if (response.ok) {
            const data = await response.json()
            if (data.content && typeof data.content === "string") {
              card = { ...card, content: data.content }
              contentLoadedFromFile = true
              octoLog("[MakePage] Loaded from file:", card.filePath)
            }
          }
        } catch (err) {
          console.error("[MakePage] Failed to load file content:", err)
        }
        // HTTP 失败时(文件在项目目录外,服务端 File.read access-denied → 500)走
        // Electron IPC 读盘兜底,避免 code-snippet 等类型 tab 静默空白
        if (!contentLoadedFromFile) {
          const buf = await getDesktopApi()?.readFileBuffer?.(filePath)
          if (buf) {
            card = { ...card, content: new TextDecoder().decode(buf) }
            contentLoadedFromFile = true
            octoLog("[MakePage] Loaded from file (desktop):", filePath)
          } else {
            // 双通道都读不到内容,且 Step -0.5 的落盘轮询已结束 → 判定文件不存在
            // (涉及文件引用的产物可能已被用户/外部删除)→ 渲染层显示「文件不存在」占位。
            // 存在但内容为空的文件不会误判:空 ArrayBuffer 是 truthy,上方 if (buf) 已置 loaded。
            card = { ...card, fileMissing: true }
          }
        }
      }
    }
    
    const existingBeforeProxy = tabStore.tabs().find((t) => t.id === card.id)
    // ★ createStore 下 tab 是 proxy,openTab 之后读 existingBeforeProxy.content 会拿到最新值,
    //   破坏 historyController.onTabOpen 的"前后对比"逻辑。这里浅拷贝做快照。
    const existingBefore = existingBeforeProxy ? { ...existingBeforeProxy } as ResultTab : undefined
    tabStore.openTab({ ...card, fromAttachment })
    if (card.artifactIdentifier?.endsWith("-composed")) {
      tabStore.activate(card.id)
    }
    // ★ 媒体类型后台轮询文件落盘,就绪后 bump filesRefreshKey 触发渲染器重载(<img>/<video> 等重载 src)
    if (!isUrl && card.filePath && ["image", "video", "audio", "pdf"].includes(card.type)) {
      const mediaApi = getDesktopApi()
      const fileExists = mediaApi?.fileExists
      if (fileExists) {
        void (async () => {
          if (await fileExists(card.filePath!)) return
          for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 150))
            if (await fileExists(card.filePath!)) {
              if (tabStore.tabs().some(t => t.id === card.id)) setFilesRefreshKey(k => k + 1)
              return
            }
          }
        })()
      }
    }
    const tab = tabStore.tabs().find((t) => t.id === card.id)

    if (tab) {
      const isDesignPlan = tab.type === "design-plan"
      const shouldPersist = !["image", "video", "audio", "pdf", "text"].includes(tab.type)
      // 跳过从文件加载的内容（已存在于文件中，无需重复持久化）
      if (shouldPersist && !isUrl && tab.content && !contentLoadedFromFile) {
        await persistTabChanges(tab, {
          sessionId: params.id!,
          projectDir: projectDir(),
          sdkUrl: sdk.url,
          sdkDirectory: sdk.directory || "",
          snapshotStore: snapshotStore,
          refreshSnapshots: refreshSnapshots,
          skipSnapshot: !isDesignPlan,
          workspaceKind: workspaceKind(),
        })
      }
      if (!isDesignPlan) {
        await historyController.onTabOpen(tab, existingBefore)
      }
    }
  }

  function inferOutputType(filePath: string): OutputCardType {
    const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
    if (ext === 'html' || ext === 'htm') return 'html'
    if (ext === 'svg') return 'svg'
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico'].includes(ext)) return 'image'
    if (ext === 'pdf') return 'pdf'
    if (['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)) return 'video'
    if (['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext)) return 'audio'
    if (ext === 'md' || ext === 'markdown') return 'markdown'
    if (ext === 'json') return 'json'
    if (['ts', 'tsx', 'js', 'jsx', 'css', 'scss', 'less', 'py', 'go', 'rs', 'java', 'c', 'cpp', 'h'].includes(ext)) return 'code-snippet'
    return 'text'
  }

  function referenceMember(member: { sessionID: string; name: string; path: string }) {
    const ref = proseMirrorRef1 ?? proseMirrorRef2
    if (!ref) return
    ref.insertText(`@${member.path || member.name} (member: ${member.sessionID}) `)
    ref.focus()
  }

  /**
   * C11: the host cannot retry a failed subtask on its own, so the alternative
   * is a ready-made instruction the user can review and send.
   */
  function redeliverMember(member: { sessionID: string; name: string; path: string }) {
    const ref = proseMirrorRef1 ?? proseMirrorRef2
    if (!ref) return
    ref.insertText(
      `只重新派发失败的子任务 @${member.path || member.name} (member: ${member.sessionID})；已成功的成果不要重跑，汇总沿用现有结果。`,
    )
    ref.focus()
  }

  function handleOpenLocalFile(filePath: string, sessionArea = false) {
    const dir = projectDir()

    // URL 处理
    if (/^https?:\/\//i.test(filePath)) {
      const tabId = `local-file-${filePath.replace(/[/\\:?#&=]/g, '-')}`
      let title: string
      try {
        const url = new URL(filePath)
        const pathSegments = url.pathname.split('/').filter(Boolean)
        title = pathSegments.length > 0 ? `${url.host}/${pathSegments[pathSegments.length - 1]}` : url.host
      } catch {
        title = filePath
      }

      handleOpenResult({
        id: tabId,
        title,
        type: 'html',
        subtype: 'url',
        content: '',
        filePath,
        createdAt: new Date(),
        fromAttachment: sessionArea,
      })
      tracker.interaction({ module: "design", name: "preview-local-file", extend: JSON.stringify({ type: "url" }) })
      return
    }

    // 本地文件处理
    const normalizedPath = filePath.replace(/\\/g, '/')
    const isAbsolute = /^([A-Za-z]:[/\\]|\/)/.test(filePath)

    let absolutePath: string
    if (isAbsolute) {
      absolutePath = normalizedPath
    } else {
      if (!dir) {
        showOctoToast({ title: "打开失败", description: "未选择项目目录，无法打开相对路径", variant: "error" })
        return
      }
      const normalizedDir = dir.replace(/\\/g, '/')
      absolutePath = normalizedDir
      if (!absolutePath.endsWith('/') && !normalizedPath.startsWith('/')) {
        absolutePath += '/'
      }
      absolutePath += normalizedPath
    }
    absolutePath = absolutePath.replace(/\/+/g, '/')

    const tabId = `local-file-${absolutePath.replace(/[/\\:]/g, '-')}`
    const type = inferOutputType(filePath)
    const title = filePath.split(/[/\\]/).pop() ?? filePath
    const fileExt = filePath.split('.').pop()?.toLowerCase() ?? ''

    // office/二进制/压缩包/字体/可执行等不可预览 → 遮罩层下载弹窗
    if (!isPreviewableMedia(title)) {
      dialog.show(() => (
        <DialogPreviewUnavailable
          filename={title}
          filePath={absolutePath}
          sdkUrl={sdk.url}
          sdkDirectory={sdk.directory || ""}
        />
      ))
      tracker.interaction({ module: "design", name: "preview-local-file", extend: JSON.stringify({ type: "unavailable", ext: fileExt }) })
      return
    }

    handleOpenResult({
      id: tabId,
      title,
      type,
      subtype: extractSubtypeFromFilename(title),
      content: '',
      filePath: absolutePath,
      createdAt: new Date(),
      fromAttachment: sessionArea,
    })
    tracker.interaction({ module: "design", name: "preview-local-file", extend: JSON.stringify({ type: "local", ext: fileExt }) })
  }

  /** 打开用户消息附件预览(图片/视频/音频/PDF → 右侧预览;其余格式 → 遮罩层下载弹窗) */
  function handleOpenAttachment(att: UserAttachment) {
    const ext = att.filename.split('.').pop()?.toLowerCase() ?? ''

    // office/二进制/压缩包/字体/可执行等不可预览 → 遮罩层下载弹窗
    if (!isPreviewableMedia(att.filename, att.mime)) {
      dialog.show(() => (
        <DialogPreviewUnavailable
          filename={att.filename}
          filePath={att.path}
          url={att.url}
          sdkUrl={sdk.url}
          sdkDirectory={sdk.directory || ""}
        />
      ))
      tracker.interaction({ module: "design", name: "preview-attachment", extend: JSON.stringify({ type: "unavailable", ext }) })
      return
    }

    // 本地附件:复用本地文件预览流程(会话区入口 → 仅 图片/视频/音频/PDF 走预览)
    if (att.isLocal && att.path) {
      handleOpenLocalFile(att.path, true)
      return
    }
    if (!att.url) return

    const type: OutputCardType = att.mime?.startsWith("image/")
      ? "image"
      : att.mime?.startsWith("video/")
        ? "video"
        : att.mime?.startsWith("audio/")
          ? "audio"
          : att.mime === "application/pdf"
            ? "pdf"
            : inferOutputType(att.filename)

    void handleOpenResult({
      id: `att-url-${att.url ?? att.filename}`,
      title: att.filename,
      type,
      content: "",
      filePath: att.url,
      createdAt: new Date(),
      fromAttachment: true,
    })
    tracker.interaction({ module: "design", name: "preview-attachment", extend: JSON.stringify({ type, ext }) })
  }

  /** Continue generation (append truncated content as prompt) */
  function handleContinue(card: OutputCard) {
    tracker.interaction({ module: "design", name: "continue-generation" })
    const sid = params.id
    if (!sid) return
    const lastChars = card.content.slice(-300)
    setPrompt(`请继续完成上一个设计。上次的输出在以下位置被截断：\n\`\`\`\n${lastChars}\n\`\`\`\n\n请从截断点继续，输出完整 HTML。`)
    void handleSubmit()
  }

  const [answeredQuestions, setAnsweredQuestions] = createSignal<ReadonlySet<string>>(new Set())
  const questionStore = useReconciledQuestions({
    store: () => sync.data.question,
    sessionID: () => params.id,
    active: () => !!params.id && effectiveBusy(),
    answered: answeredQuestions,
    list: async () => (await sdk.client.question.list()).data,
  })

  const questionRequest = createMemo<QuestionRequest | undefined>(() => {
    // Read the reconciled store before the session check: the memo has to
    // depend on it from its very first run, or a question that arrives later
    // (by event or by poll) never reaches the dock.
    const reconciled = questionStore()
    if (!params.id) return
    return sessionQuestionRequest(sync.data.session, reconciled, params.id)
  })

  const questionPushReported = new Set<string>()

  /** 问题请求 → 格式化文本经 assistantSend 推送;ctx 带 questionId 自定义字段,
   *  WeLink 回复的 message 帧回声经 Runner 路由到 question.reply。 */
  function handleQuestionAsked(request: QuestionRequest) {
    if (!isAssistantServiceRunning()) return
    if (questionPushReported.has(request.id)) return
    questionPushReported.add(request.id)
    outsideInsight(request.sessionID, () => pushDesignQuestion(request))
  }

  function pushDesignQuestion(request: QuestionRequest) {
    const rootSid = archiveRootSid(request.sessionID)
    const sent = assistantSend(
      {
        sessionId: rootSid,
        sessionTitle: sessionDisplayTitle(rootSid),
        // 出站 ctx.agent 映射:octo_make → octo_design(需求方契约,见 mapCtxAgent)
        agent: mapCtxAgent("octo_make"),
        questionId: request.id,
      },
      formatQuestionRequest(request),
    )
    if (sent.accepted) {
      tracker.interaction({
        module: "design",
        name: "assistant-question-push",
        extend: JSON.stringify({
          questionId: request.id,
          questionCount: request.questions.length,
          sessionID: rootSid,
        }),
      })
    }
  }

  createEffect(on(questionRequest, (request) => {
    if (request) handleQuestionAsked(request)
  }))

  const [permissionResponding, setPermissionResponding] = createSignal(false)

  const decidePermission = (response: "once" | "always" | "reject") => {
    const perm = permissionRequest()
    if (!perm || permissionResponding()) return
    setPermissionResponding(true)
    permission
      .respond(perm, sdk.directory, response)
      .catch((err: unknown) => {
        const description = err instanceof Error ? err.message : String(err)
        console.error("[MakePage] permission respond failed:", description)
      })
      .finally(() => {
        setPermissionResponding(false)
      })
  }

  const composerBlocked = createMemo(() => !activeModelKey() || !!questionRequest() || !!permissionRequest())
  const inputDisabled = () => sending() || composerBlocked()
  const primaryAction = createMemo(() =>
    composerPrimary({
      busy: effectiveBusy(),
      sending: sending(),
      hasText: !!prompt().trim(),
      blocked: composerBlocked(),
      native: nativeEngine() === "native",
    }),
  )
  const composerLabel = createMemo(() => {
    if (sending()) return language.t("make.composer.sending")
    const state = primaryAction()
    if (state.action === "stop") return language.t("make.composer.stop")
    if (state.queueWhileBusy) return language.t("make.composer.sendQueued")
    return language.t("make.composer.send")
  })

  const voice = createVoiceInput({
    getTarget: () => getAliveEditor(),
    disabled: () => inputDisabled(),
  })
  createEffect(on(() => params.id, () => {
    voice.stop()
  }))

  return (
    <DataProvider data={sync.data} directory={sdk.directory || ""}>
      <div
        class="octo-make octo-split bg-background-base"
        data-focus={hideChat() ? "true" : undefined}
        ref={(el) => { gridEl = el }}
        style={{ display: "flex", position: "relative" }}
      >

        {/* ── 左栏：对话面板 ──── */}
        {/* 焦点模式改为 CSS 隐藏而非卸载：局部修改「确认/下一项」经 appendToMainComposer/
            submitMainComposer 依赖主 composer (proseMirrorRef1/2)，卸载后 ref 失活会静默丢消息 */}
          <div
            classList={{ "flex": true, "flex-col": true, "overflow-hidden": true, "make-chat-folded": ml.rightCollapsed() || ml.rightManuallyHidden() }}
            style={{
              display: hideChat() ? "none" : "flex",
              "z-index": 11,
              background: isDragOver() ? "var(--octo-brand-a3)" : "#fff",
              outline: isDragOver() ? "inset 0 0 0 2px var(--octo-brand-a25)" : "none",
              flex: (gridHasContent() && !ml.rightCollapsed() && !ml.rightManuallyHidden()) ? `${ml.cRatio()} 1 0%` : "1 1 0%",
              "min-width": `${MAKE_CENTER_MIN}px`,
            }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {/* 标题栏 */}
            <Show when={hasSessionView()}>
              <div style={{ position: "relative" }}>
                <Show when={workingStatus() !== "hidden" && settings.general.showSessionProgressBar()}>
                  <div
                    data-component="session-progress"
                    data-state={workingStatus()}
                    aria-hidden="true"
                    style={{
                      "--session-progress-color": "var(--octo-brand)",
                      "--session-progress-ms": `${bar.ms}ms`,
                    }}
                  >
                    <div data-component="session-progress-bar" />
                  </div>
                </Show>
                <div
                  class="shrink-0 flex items-center justify-between"
                  style={{ padding: "12px", height: "56px", background: "#fff", "border-bottom": "1px solid rgba(0,0,0,0.1)" }}
                >
                <div class="flex items-center gap-2 min-w-0 flex-1 pr-3">
                  <Show when={ml.leftCollapsed()}>
                    <button
                      type="button"
                      data-drawer-toggle="make-left"
                      class="make-icon-btn"
                      style={{ display: "flex", "align-items": "center", "justify-content": "center", width: "24px", height: "24px", cursor: "pointer", background: "none", border: "none", padding: "0", "border-radius": "4px", flex: "none" }}
                      onClick={ml.toggleLeftDrawer}
                      title="对话列表"
                    >
                      <IconNotepad size={16} />
                    </button>
                  </Show>
                  <Show when={effectiveBusy()}>
                    <div class="shrink-0 flex items-center gap-1.5">
                      <Spinner class="size-4" style={{ color: "#0a59f7" }} />
                    </div>
                  </Show>
                  <Show
                    when={!titleState.editing}
                    fallback={
                      <InlineInput
                        ref={(el) => { titleRef = el }}
                        value={titleState.draft}
                        class="text-14-medium text-text-strong grow-1 min-w-0 rounded-[6px] pl-1 -ml-1"
                        style={{ "font-weight": "600" }}
                        onInput={(e) => setTitleState("draft", e.currentTarget.value)}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === "Enter") { e.preventDefault(); void saveTitleEditor() }
                          if (e.key === "Escape") { e.preventDefault(); setTitleState("editing", false) }
                        }}
                        onBlur={() => void saveTitleEditor()}
                      />
                    }
                  >
                    <h1
                      class="truncate min-w-0"
                      style={{ "font-size": "14px", "line-height": "22px", "font-weight": "600", color: "#191919" }}
                      onDblClick={openTitleEditor}
                    >
                      {sessionTitle(overrideTitle() ?? info()?.title ?? sessionInfoMirror()?.title) ?? "Octo Design"}
                    </h1>
                  </Show>
                  <Show when={!titleState.editing && params.id}>
                    <ContextUsageTrigger
                      usage={contextUsage()}
                      tokens={contextTokens()}
                      limit={contextLimit()}
                      locale={language.intl()}
                      disabled={contextCompactionDisabled()}
                      onCompact={() => {
                        const sessionID = params.id
                        if (sessionID) confirmCompactContext(sessionID)
                      }}
                    />
                  </Show>
                  <Show when={params.id}>
                    <TerminalToggleButton class="make-icon-btn" />
                  </Show>
                  <Show when={info() && isRuntimeSession(info())}>
                    <button
                      type="button"
                      class="make-icon-btn"
                      style={{ display: "flex", "align-items": "center", "justify-content": "center", width: "24px", height: "24px", cursor: "pointer", background: "none", border: "none", padding: "0", "border-radius": "4px", flex: "none" }}
                      title={language.t("session.insights.entry.title")}
                      aria-label={language.t("session.insights.entry.label")}
                      onClick={() => {
                        const id = params.id
                        if (!id) return
                        tracker.interaction({
                          module: "design",
                          name: "session-insights-open",
                          extend: JSON.stringify({ entry: "header" }),
                        })
                        dialog.show(() => <DialogSessionInsights sessionID={id} />)
                      }}
                    >
                      <Icon name="info-circle" class="size-4" />
                    </button>
                  </Show>
                </div>
                  <Show when={scheduleTask()}>
                    <button
                      type="button"
                      class="make-icon-btn"
                      style={{ display: "flex", "align-items": "center", "justify-content": "center", width: "24px", height: "24px", cursor: "pointer", background: "none", border: "none", padding: "0", "border-radius": "4px", flex: "none" }}
                      title={language.t("session.schedule.title")}
                      aria-label={language.t("session.schedule.view")}
                      onClick={openScheduleTaskDialog}
                    >
                      <IconScheduleAlarm size={16} />
                    </button>
                  </Show>
                <button
                  type="button"
                  class="make-icon-btn flex items-center justify-center size-4"
                  aria-label={language.t("common.moreOptions")}
                  onClick={(e) => {
                    setMenuTriggerEl(e.currentTarget as HTMLElement)
                    setMenuPos({ x: e.clientX, y: e.clientY })
                    setTitleState("menuOpen", !titleState.menuOpen)
                  }}
                >
                  <Icon name="ellipsis" class="size-4" />
                </button>
                <Show when={scheduleTask()}>
                  <button
                    type="button"
                    class="make-icon-btn"
                    style={{ display: "flex", "align-items": "center", "justify-content": "center", width: "24px", height: "24px", cursor: "pointer", background: "none", border: "none", padding: "0", "border-radius": "4px", flex: "none" }}
                    title="定时任务"
                    aria-label="查看定时任务"
                    onClick={openScheduleTaskDialog}
                  >
                    <IconScheduleAlarm size={16} />
                  </button>
                </Show>
                <SessionContextMenu
                  show={titleState.menuOpen && !!menuSession()}
                  x={menuPos().x}
                  y={menuPos().y}
                  triggerEl={menuTriggerEl}
                  session={menuSession()}
                  hasMessages={menuHasMessages()}
                  groups={groupsCtx?.groups}
                  sessionGroupMapping={groupsCtx?.mapping}
                  trackerModule="design"
                  onClose={closeMenu}
                  onRename={handleMenuRename}
                  onTogglePin={handleMenuTogglePin}
                  onDelete={handleMenuDelete}
                  onMoveToGroup={handleMenuMoveToGroup}
                  onRemoveFromGroup={handleMenuRemoveFromGroup}
                  onCreateGroupForSession={handleMenuCreateGroupForSession}
                />
                <button
                  type="button"
                  data-drawer-toggle="make-right"
                  class="make-icon-btn"
                  style={{ display: "flex", "align-items": "center", "justify-content": "center", width: "24px", height: "24px", cursor: "pointer", background: "none", border: "none", padding: "0", "border-radius": "4px", flex: "none", "margin-left": "4px" }}
                  onClick={ml.toggleRight}
                  title="文件管理"
                >
                  <IconNotepad size={16} />
                </button>
              </div>
              </div>
            </Show>
              <Show when={hasSessionView()} fallback={
                <Show when={sessionMessagesLoaded()} fallback={
                // M10-0-6 / AT-18：会话加载失败时必须可见——失败页此前停在 spinner，用户无从判断。
                // 错误态顶替 spinner；重试走 sync.session.sync(id, { force: true })。
                <SessionLoadErrorGate sessionID={params.id ?? ""}>
                  <div class="size-full flex items-center justify-center">
                    <div class="octo-spinner" />
                  </div>
                </SessionLoadErrorGate>
              }>
                <div class="flex-1 flex flex-col items-center justify-center min-h-0 px-6 py-6">
                  <div class="w-full">
                    <NewSessionView worktree="" title="Octo Design" subtitle={language.t("make.newSession.subtitle")} />
                  </div>
                <div class="w-full max-w-[800px]">
                  {/* Pending skill tag */}
                    <Show when={pendingSkill()}>
                      {(skill) => (
                        <div class="flex items-center gap-2 px-4 pt-3">
                          <div class="flex items-center gap-1 px-2 py-1 bg-[#f1f1f1] rounded-full text-xs text-black/60">
                            <span>{skill().name}</span>
                            <button
                              type="button"
                              onClick={removePendingSkill}
                              class="hover:text-black/80"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      )}
                    </Show>

                    {/* IntentConfirmCard (prototype 弹窗) — 跨 match + module 两阶段 - empty state */}
                    <Show when={patternMatches() && !patternEnded()}>
                      <div class="ic-card-overlay">
                        <IntentConfirmCard
                          sessionId={params.id ?? ""}
                          result={patternMatches()!}
                          blockMatches={patternBlockMatches()}
                          blockMatching={patternBlockMatching() || patternChildBusy()}
                          blockMatchError={patternBlockMatchError()}
                          initialStep={(localStorage.getItem(PATTERN_SUB_STEP_LS + (params.id ?? "")) as "patterns" | "blocks" | null) ?? (patternSubPhase() === "module" ? "blocks" : "patterns")}
                          onMatchPattern={handleMatchPattern}
                          onConfirm={handleConfirmPatternPage}
                          onStepChange={(step) => { const sid = params.id; if (sid) localStorage.setItem(PATTERN_SUB_STEP_LS + sid, step) }}
                        />
                      </div>
                    </Show>

                    {/* 超限图片自动压缩提示(输入框上方) */}
                    <ImageCompressNotice />

                    <NativeGoalBar sessionID={params.id ?? ""} waitingPermission={!!permissionRequest() || !!permissionWaiting()} onOpenFile={(path) => handleOpenLocalFile(path)} />
                <NativePlanStatus sessionID={params.id ?? ""} />
                    <Show when={nativeEngine() === "native"}>
                      <NativeWorkflowPanel
                        sessionID={params.id ?? ""}
                        hasWorkflow={hasWorkflowToolCall()}
                        toolAvailable={workflowEntryAvailable()}
                        onOpenSession={(id) => navigate(`/make/${id}`)}
                      />
                      <NativeCollabPanel
                        sessionID={params.id ?? ""}
                        onOpenSession={(id) => navigate(`/make/${id}`)}
                        onOpenFile={handleOpenLocalFile}
                        onReferenceMember={referenceMember}
                        onRedeliverMember={redeliverMember}
                      />
                    </Show>
                    <Show when={nativeEngine() === "legacy"}>
                      <SessionTaskPlanDock sessionID={params.id} sessionIDs={[params.id, ...childSessionIDs()].filter(Boolean) as string[]} />
                    </Show>
                    <SessionTodoPanel sessionID={composerTargetSessionID()} />

                    <Show when={nativeEngine() === "native"}>
                      <NativeQueueDock sessionID={composerTargetSessionID()} />
                    </Show>
                    <div class="make-composer-receipt">
                      <SubmitReceiptStatus sessionID={composerTargetSessionID()} t={language.t} hideAccepted={nativeEngine() === "native"} />
                    </div>
                    <div
                      class="rounded-[24px] flex flex-col transition-all duration-300 relative group"
                    style={{
                      border: "1px solid transparent",
                      background: `
                        linear-gradient(var(--octo-surface-page), var(--octo-surface-page)) padding-box,
                        linear-gradient(135deg,
                          rgba(246, 97, 23, 0.7) 1%,
                          rgba(95, 45, 255, 0.7) 8%,
                          rgba(61, 93, 255, 0.7) 22%,
                          rgba(104, 138, 255, 0.7) 43%,
                          rgba(28, 171, 111, 0.7) 54%,
                          rgba(61, 93, 255, 0.7) 87%,
                          rgba(206, 7, 232, 0.7) 92%) border-box`,
                      "box-shadow": "0 0 5px rgba(0, 0, 0, 0.08), 0 0 10px rgba(74, 81, 255, 0.18), 0 0 20px rgba(89, 74, 255, 0.12)",
                      "min-height": "150px",
                    }}
                  >
                    <Show when={planComposerActive()}>
                      <div class="make-plan-capsule-row">
                        <button type="button" class="make-plan-capsule" onClick={handleCancelPlanComposer}>
                          <span class="make-plan-capsule-icon">✦</span>
                          <span>设计策略模式</span>
                          <span class="make-plan-capsule-close">×</span>
                        </button>
                      </div>
                    </Show>
                    <Show when={patternPageCapsuleActive()}>
                      <div class="make-plan-capsule-row">
                        <button type="button" class="make-plan-capsule" onClick={handleCancelPatternPageComposer}>
                          <span class="make-plan-capsule-icon">✦</span>
                          <span>Pattern 模式</span>
                          <span class="make-plan-capsule-close">×</span>
                        </button>
                      </div>
                    </Show>
                    {/* Slash Command Popover（新建对话） */}
                    <Show when={slashState() && filteredSlash().length > 0}>
                      <div class="slash-popover">
                        <div class="slash-popover-head">
                          <span class="slash-popover-title">命令</span>
                          <span class="slash-popover-hint">Esc 关闭</span>
                        </div>
                        <For each={filteredSlash()}>
                          {(cmd, i) => {
                            const active = i() === slashIndex()
                            return (
                              <button
                                type="button"
                                class={`slash-item ${active ? "active" : ""}`}
                                onMouseDown={(e) => e.preventDefault()}
                                onMouseEnter={() => setSlashIndex(i())}
                                onClick={() => pickSlash(cmd)}
                              >
                                <span class="slash-trigger">/{cmd.trigger}</span>
                                <span class="slash-desc">{cmd.description ?? cmd.title}</span>
                                <Show when={cmd.source !== "builtin"}>
                                  <span class={`slash-source badge-${cmd.source}`}>
                                    {cmd.source === "mcp"
                                      ? "MCP"
                                      : cmd.source === "skill"
                                        ? language.t("prompt.slash.badge.skill")
                                        : language.t("prompt.plugins.tools.sourceUnknown")}
                                  </span>
                                </Show>
                              </button>
                            )
                          }}
                        </For>
                      </div>
                    </Show>

                    <QueuedModelSwitchHint sessionID={params.id} busy={effectiveBusy()} t={language.t} />
                    <AttachmentBar
                      attachments={attachments()}
                      onRemove={removeAttachment}
                      onRetry={retryUpload}
                    />
                    <PluginToolChip
                      selection={pluginToolSelection()}
                      onClear={() => setPluginToolSelection(null)}
                    />
                    <WorkflowIntentChip
                      intent={activeWorkflowIntent()}
                      onToggleMode={toggleWorkflowMode}
                      onClear={() => setWorkflowIntent(null)}
                    />

                    <div class="flex-1 min-h-0 overflow-hidden rounded-[inherit]">
<ProseMirrorEditor
                        sessionId={params.id ?? ""}
                        skillConfig={skillConfig() ?? {}}
                        artifactFiles={artifactFilesMirror()}
                        mentionSelections={mentionSelections()}
                        setMentionSelections={setMentionSelections}
                        disabled={inputDisabled()}
                        busy={effectiveBusy()}
                        autofocus
                        placeholder={language.t("make.composer.placeholder")}
                        onTriggerMention={loadSkillConfig}
                        onContentChange={(json, text) => { setPromptDoc(json); setPrompt(text) }}
                        initialDocJSON={promptDoc()}
                        onSubmit={() => void handleSubmit()}
                        onPaste={handlePaste}
                        onSlashTrigger={(query) => {
                          setSlashState({ query, cursor: 0 })
                          setSlashIndex(0)
                        }}
                        onSlashClose={() => setSlashState(null)}
onPreview={(url) => {
                          handleOpenLocalFile(url)
                          proseMirrorRef1?.clear()
                          proseMirrorRef2?.clear()
                        }}
                        ref={(el) => { proseMirrorRef1 = el }}
                        autoInjectMentions={autoInjectMentions()}
                        onFilesTabOpen={() => setFilesRefreshKey(k => k + 1)}
                        productId={projectSelection()?.product?.id}
                        onDownloadProductAsset={downloadProductAsset}
                        onUpdateMentionPath={handleAddonUpdateMentionPath}
                        onFileMentionInsert={(sel) => void compressMentionImageIfNeeded(sel)}
                      />
                    </div>
                    <div class="prompt-approval-toolbar flex items-center justify-between px-4 pb-4 relative z-10 overflow-hidden">
                      <div class="flex items-center gap-1 min-w-0">
                        <Show when={!voice.recording()}>
                          <span class="hidden">
                           <TemplatePicker
                             onSelect={(content) => setPrompt((prev) => prev ? prev + "\n\n" + content : content)}
                           />
                         </span>
                         <input
                           ref={fileInputRef!}
                           type="file"
                           multiple
                           class="hidden"
                           accept="*/*"
                           onChange={handleFileInputChange}
                         />
                        <AddonMenu
                          closeWhen={lastOpenedPopover() === "model"}
                          onOpen={() => setLastOpenedPopover("addon")}
                          items={["skills", "assetLibrary", "designStrategy", "patternPage", ...(workflowEntryAvailable() ? ["workflow"] : []), "plugins", "addAttachment"]}
                          slots={[
                            {
                              key: "designStrategy",
                              render: ({ closeMenu }) => (
                                <button
                                  type="button"
                                  class="addon-menu-item"
                                  disabled={params.id ? activePlanForCurrentSession() !== null || activePatternSessionId() !== null : planComposerActive() || patternPageCapsuleActive()}
                                  onClick={() => {
                                    closeMenu()
                                    handleOpenPlanConfirm()
                                  }}
                                >
                                  <span class="addon-menu-item-icon"><DesignStrategyIcon /></span>
                                  <span class="addon-menu-item-text">进入设计策略模式</span>
                                </button>
                              ),
                            },
                            {
                              key: "patternPage",
                              render: ({ closeMenu }) => (
                                <button
                                  type="button"
                                  class="addon-menu-item"
                                  disabled={params.id ? activePlanForCurrentSession() !== null || activePatternSessionId() !== null : planComposerActive() || patternPageCapsuleActive()}
                                  onClick={() => {
                                    closeMenu()
                                    handleOpenPatternPageConfirm()
                                  }}
                                >
                                  <span class="addon-menu-item-icon"><DesignStrategyIcon /></span>
                                  <span class="addon-menu-item-text">进入Pattern模式</span>
                                </button>
                              ),
                            },
                            ...(workflowEntryAvailable() ? [workflowAddonSlot] : []),
                            pluginsAddonSlot,
                          ]}
                          selections={mentionSelections()}
                          onSelect={handleAddonSelect}
                          onDeselect={handleAddonDeselect}
                          skillConfig={skillConfig() ?? {}}
                          onSkillsOpen={loadSkillConfig}
                          artifactFiles={artifactFilesMirror()}
                          productId={projectSelection()?.product?.id}
                          productAssetsDisabledReason={productAssetsDisabledReason()}
                          productTabDisabledReason={productAssetsDisabledReason()}
                          onDownloadProductAsset={downloadProductAsset}
                          onUpdateMentionPath={handleAddonUpdateMentionPath}
                          onAddAttachment={() => { if (!maxAttachments()) fileInputRef.click() }}
                          maxAttachments={maxAttachments()}
                          trackerModule="design"
                        />
<ModelSelectorPopover
                           closeWhen={lastOpenedPopover() === "addon"}
                           onOpen={() => setLastOpenedPopover("model")}
                           model={local.model}
                           riskDialog={MakeModelRiskDialog}
                           teamControl={
                             <div class="flex flex-col gap-2">
                               <Show when={(!params.id || nativeEngine() === "native") && sync.session.get(params.id ?? "")?.parentID === undefined}>
                                 <Show
                                   when={params.id}
                                   fallback={
                                     <NewSessionTeamToggle
                                       enabled={pendingTeamEnabled()}
                                       onChange={(enabled) => setPendingTeamEnabled(enabled)}
                                     />
                                   }
                                 >
                                   <NativeTeamToggle sessionID={params.id ?? ""} />
                                 </Show>
                               </Show>
                               <Show when={nativeEngine() === "native"}>
                                 <NativePermissionControl sessionID={params.id ?? ""} />
                               </Show>
                             </div>
                           }
                           triggerAs="button"
                           triggerProps={{
                              class: `${MODEL_TRIGGER_BASE_CLASS} overflow-hidden focus-visible:outline-none`,
                              "data-action": "prompt-model",
                            }}
                           onModelSelect={(model) => {
                             tracker.interaction({ module: "design", name: "select-model", extend: JSON.stringify({ modelId: model.modelId, provider: model.providerId }) })
                           }}
                         >
                           <ModelTriggerLabel model={local.model} />
                          </ModelSelectorPopover>
                           <DesignSystemSelector
                             options={designSystemOptions()}
                             selected={designSystemSelected()}
                             onSelect={(label) => {
                               setDesignSystemChoice(label)
                               getDesktopApi()?.setDesignSystemSkillConfig?.(label ?? DESIGN_SYSTEM_NONE)?.catch((err) =>
                                 console.warn("[MakePage] setDesignSystemSkillConfig failed", err)
                               )
                                tracker.interaction({ module: "design", name: "select-design-system", extend: JSON.stringify({ designSystem: label ?? "none" }) })
                              }}
                             />
                           <PermissionApprovalSelect sessionID={params.id} draft={approvalDraft} creatingSession={sending() && !params.id} />
                         </Show>
                      </div>
                         <VoiceWave input={voice} />
                            <div class="flex items-center gap-1 flex-shrink-0 relative">
                           <VoiceInputButton input={voice} disabled={inputDisabled()} />
                             <Show when={effectiveBusy() && sending()}>
                               <IconButton
                                 data-action="prompt-stop"
                                 type="button"
                                 icon="stop"
                                 class="ml-1 size-8"
                                 onClick={() => void halt()}
                                 title={language.t("make.composer.stop")}
                                 aria-label={language.t("make.composer.stop")}
                               />
                             </Show>
                             <IconButton
                               data-action="prompt-submit"
                               type="submit"
                               icon={sending() ? "spinner" : primaryAction().action === "stop" ? "stop" : "arrow-up"}
                               class="ml-1 size-8"
                               data-sending={sending() ? "" : undefined}
                               aria-busy={sending() ? true : undefined}
                               onClick={() =>
                                 primaryAction().action === "stop" ? void halt() : void handleSubmit()
                               }
                               disabled={primaryAction().disabled}
                               title={composerLabel()}
                               aria-label={composerLabel()}
                             />
                          </div>
                     </div>
                   </div>
                   <Show when={local.model.current()?.isExternal}>
                     <ComplianceNotice />
                   </Show>
                 </div>
               </div>
             </Show>
           }>
              {/* 消息列表：消息按主 session 与所有子 session 的创建时间统一排序 */}
              <Show
                when={sessionMessagesLoaded()}
                fallback={
                  // M10-0-6 / AT-18：已有 session 但消息缓存未就绪（加载中或加载失败）时，
                  // 错误态必须可见，不能把整块对话区渲染成空白。
                  <div class="flex-1 min-h-0">
                    <SessionLoadErrorGate sessionID={params.id ?? ""}>
                      <div class="size-full flex items-center justify-center">
                        <div class="octo-spinner" />
                      </div>
                    </SessionLoadErrorGate>
                  </div>
                }
              >
              <div class="relative flex-1 min-h-0">
              <ScrollView
                class="h-full"
                style={{ background: "#fff", padding: "0 12px 16px 12px", }}
                viewportRef={(el) => {
                  setChatViewportEl(el)
                  autoScroll.scrollRef(el)
                }}
                onScroll={() => {
                  autoScroll.handleScroll()
                  maybeLoadHistory()
                }}
                onMouseUp={autoScroll.handleInteraction}
              >
                <div
                  ref={(el) => {
                    setChatContentEl(el)
                    autoScroll.contentRef(el)
                  }}
                  class="make-chat-content pt-4 flex flex-col gap-4"
                >
                    {/* 真分页:向上加载历史时的顶部指示(loadMore 进行中且消息已加载) */}
                    <Show when={historyLoading()}>
                      <div class="flex items-center justify-center" style={{ padding: "4px 0", "font-size": "12px", "line-height": "18px", color: "rgba(0,0,0,0.45)" }}>
                        加载历史消息…
                      </div>
                    </Show>
                    <Show when={resultViewMode() === "plan" && activePlanSessionId()}>
                      <div
                        class="flex items-center justify-between mx-3"
                        style={{
                          height: "48px",
                          padding: "0 16px",
                          "border-radius": "12px",
                          border: "1px solid rgba(0,0,0,0.1)",
                          "border-style": "solid",
                          "border-color": "rgba(0,0,0,0.1)",
                          background: "linear-gradient(90deg, rgb(245, 248, 255), rgb(255, 255, 255) 50%)",
                        }}
                      >
                        <div class="flex items-center gap-[8px]">
                          <svg width="24" height="24" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="shrink-0">
                            <path d="M3.66642 1.23337C3.63087 1.1667 3.59531 1.12892 3.55976 1.12003C3.5242 1.11114 3.48865 1.12003 3.45309 1.1467C3.42198 1.17337 3.40198 1.20225 3.39309 1.23337C3.27309 1.85114 2.9842 2.3867 2.52642 2.84003C2.06865 3.29337 1.5242 3.58892 0.89309 3.7267C0.85309 3.74003 0.824201 3.7667 0.806423 3.8067C0.79309 3.85114 0.795312 3.89114 0.81309 3.9267C0.835312 3.9667 0.861979 3.9867 0.89309 3.9867C1.5242 4.11114 2.06865 4.40448 2.52642 4.8667C2.9842 5.32448 3.27309 5.86226 3.39309 6.48003C3.41531 6.53337 3.44642 6.56892 3.48642 6.5867C3.53087 6.60003 3.56865 6.59559 3.59976 6.57337C3.63087 6.55559 3.65309 6.52448 3.66642 6.48003C3.8042 5.84892 4.09753 5.3067 4.54642 4.85337C4.99087 4.40003 5.52865 4.11114 6.15976 3.9867C6.2042 3.97337 6.23531 3.94892 6.25309 3.91337C6.27531 3.87337 6.27531 3.83559 6.25309 3.80003C6.23531 3.76448 6.2042 3.74003 6.15976 3.7267C5.54198 3.58892 5.00642 3.29337 4.55309 2.84003C4.09976 2.3867 3.8042 1.85114 3.66642 1.23337Z" fill="rgb(10,89,247)" />
                            <path d="M13.6664 9.55337C13.6531 9.50892 13.6353 9.48448 13.6131 9.48003C13.5953 9.47559 13.5775 9.48003 13.5598 9.49337C13.542 9.51114 13.5286 9.53114 13.5198 9.55337C13.4442 9.91337 13.2753 10.2245 13.0131 10.4867C12.7553 10.7489 12.4398 10.9223 12.0664 11.0067C12.0309 11.02 12.0109 11.0356 12.0064 11.0534C12.002 11.0756 12.0042 11.0978 12.0131 11.12C12.0264 11.1423 12.0442 11.1534 12.0664 11.1534C12.4264 11.2378 12.7398 11.4111 13.0064 11.6734C13.2731 11.9356 13.4442 12.2423 13.5198 12.5934C13.5286 12.6245 13.5442 12.6445 13.5664 12.6534C13.5886 12.6667 13.6109 12.6667 13.6331 12.6534C13.6553 12.6445 13.6664 12.6245 13.6664 12.5934C13.7509 12.2289 13.9242 11.9156 14.1864 11.6534C14.4442 11.3956 14.7553 11.2289 15.1198 11.1534C15.1509 11.1534 15.1731 11.14 15.1864 11.1134C15.1953 11.0867 15.1953 11.0623 15.1864 11.04C15.1731 11.0178 15.1509 11.0067 15.1198 11.0067C14.7553 10.9311 14.4442 10.76 14.1864 10.4934C13.9242 10.2267 13.7509 9.91337 13.6664 9.55337Z" fill="rgb(10,89,247)" />
                            <path d="M10.3864 12.5734C10.3731 12.5334 10.3531 12.5156 10.3264 12.52C10.2998 12.5245 10.282 12.5423 10.2731 12.5734C10.2286 12.8311 10.1131 13.0534 9.92642 13.24C9.73976 13.4267 9.51309 13.5467 9.24642 13.6C9.21531 13.6089 9.20198 13.6267 9.20642 13.6534C9.21087 13.68 9.2242 13.6934 9.24642 13.6934C9.5042 13.7467 9.72864 13.8711 9.91976 14.0667C10.1109 14.2578 10.2286 14.4756 10.2731 14.72C10.282 14.7645 10.2998 14.7823 10.3264 14.7734C10.3531 14.7689 10.3731 14.7511 10.3864 14.72C10.4398 14.4623 10.5598 14.24 10.7464 14.0534C10.9331 13.8667 11.1531 13.7467 11.4064 13.6934C11.4375 13.6934 11.4531 13.68 11.4531 13.6534C11.4531 13.6267 11.4375 13.6089 11.4064 13.6C11.1531 13.5467 10.9331 13.4267 10.7464 13.24C10.5598 13.0534 10.4398 12.8311 10.3864 12.5734Z" fill="rgb(10,89,247)" />
                            <path d="M12.4934 2.44669C12.1956 2.14003 11.8334 1.98669 11.4067 1.98669C10.9801 1.98669 10.6134 2.14003 10.3067 2.44669L2.92673 9.84003C2.82007 9.92447 2.72896 10.0578 2.6534 10.24L1.76007 12.48C1.63118 12.8 1.6334 13.1111 1.76673 13.4134C1.90007 13.72 2.11562 13.94 2.4134 14.0734C2.71562 14.2067 3.02673 14.2089 3.34673 14.08L5.58673 13.1667C5.75562 13.0911 5.8934 13.0067 6.00007 12.9134L13.3734 5.52003C13.5778 5.31558 13.7156 5.08003 13.7867 4.81336C13.8531 4.54669 13.8531 4.28447 13.7867 4.02669C13.7156 3.76447 13.5778 3.53114 13.3734 3.32669L12.4934 2.44669ZM11.0401 3.18669C11.1467 3.08003 11.269 3.02669 11.4067 3.02669C11.5445 3.02669 11.6623 3.08003 11.7601 3.18669L12.6401 4.06669C12.7467 4.16003 12.8001 4.28003 12.8001 4.42669C12.8001 4.56892 12.7467 4.68892 12.6401 4.78669L11.4534 5.92003L9.88673 4.33336L11.0401 3.18669Z" fill="rgb(10,89,247)" />
                          </svg>
                          <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0,0,0,0.9)" }}>进入设计策略模式</span>
                        </div>
                        <button type="button" onClick={handleEndPlan} class="shrink-0 transition-colors cursor-pointer" style={{ "font-size": "14px", "line-height": "22px", color: "#0a59f7", background: "transparent", border: "none" }}>
                          退出
                        </button>
                      </div>
                    </Show>

                    {/* Pattern 匹配模式 banner — 退出按钮才退出 pattern 模式 */}
                    <Show when={activePatternSessionId() && !patternEnded()}>
                      <div
                        class="flex items-center justify-between mx-3"
                        style={{
                          height: "48px",
                          padding: "0 16px",
                          "border-radius": "12px",
                          border: "1px solid rgba(0,0,0,0.1)",
                          background: "linear-gradient(90deg, rgb(245, 248, 255), rgb(255, 255, 255) 50%)",
                        }}
                      >
                        <div class="flex items-center gap-[8px]">
                          <span style={{ "font-size": "16px" }}>✦</span>
                          <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0,0,0,0.9)" }}>Pattern 匹配模式</span>
                        </div>
                        <button type="button" onClick={handleEndPatternPage} class="shrink-0 transition-colors cursor-pointer" style={{ "font-size": "14px", "line-height": "22px", color: "#0a59f7", background: "transparent", border: "none" }}>
                          退出
                        </button>
                      </div>
                    </Show>

                    <Show when={chatViewportEl()} keyed>
                      {(vp) => (
                        <Virtualizer
                          data={timelineRows()}
                          overscan={8}
                          itemSize={480}
                          scrollRef={vp}
                          keepMounted={keepMountedRows()}
                          ref={(handle) => { timelineVirtualizer = handle }}
                        >
                          {(row) => {
                            if (row.kind === "fork-marker") {
                              return <div style={{ "margin-bottom": "16px" }}><ForkedFromMarker /></div>
                            }
                            const msg = row.msg
                            const messageSessionID = msg.sessionID || params.id!
                            return (
                              <div style={{ "margin-bottom": "16px" }}>
                                <InsightTurn
                                  sessionID={messageSessionID}
                                  messageID={msg.id}
                                  status={sync.data.session_status[messageSessionID] ?? sessionStatus()}
                                  active={sessionActive(sync.data.session_status[messageSessionID])}
                                  sessionStatusReady={sync.data.sessionStatusReady}
                                  mainSessionID={params.id}
                                  childSessionIDs={[...childSessionIDs()]}
                                  hideUserBubble={isHiddenTaskPromptMessage(msg, params.id)}
                                  collapsibleDetails
                                  onExpandedChange={(expanded) => setTurnExpanded(row.key, expanded)}
                                  elapsedText={elapsedText()}
                                  blockTime={blockTime()}
                                  onAbort={halt}
                                  onSessionContinue={() => continueSession(messageSessionID, msg.id)}
                                  onOpenResult={handleConversationCardOpen}
                                  onOpenLocalFile={handleOpenLocalFile}
                                  onOpenAttachment={handleOpenAttachment}
                                  onPluginInstall={(intent) => {
                                    requestPluginInstall(intent)
                                    dialog.show(() => <DialogSettings initialTab="plugins" />)
                                  }}
                                  projectDir={projectDir()}
                                  onBranchMessage={(msg.sessionID ?? params.id) === params.id ? () => handleBranchToMessage(msg) : undefined}
                                onContinue={handleContinue}
                                onChildSession={ensureChildSession}
                                deltaLog={deltaLog()}
                                onFormSubmit={(text) => setPrompt(text)}
                                compactDisabled={contextCompactionDisabled()}
                                onCompact={() => confirmCompactContext(messageSessionID)}
                                onCompactSession={(sessionID) => confirmCompactContext(sessionID)}
                                hasQuestionRequest={!!questionRequest()}
                                hasPermissionRequest={!!permissionRequest() || !!permissionWaiting()}
                                hasRunningTool={hasRunningTool() && !toolStale()}
                                onFilesRefresh={() => {
                                  setFilesRefreshKey(k => k + 1)
                                  void historyController.onFileRefresh(tabStore.tabs())
                                }}
                                skillToolCalls={skillToolCalls()}
                                skillConfig={skillConfig()}
                                canRevert={!effectiveBusy() && (msg.sessionID ?? params.id) === params.id}
                                showRevert={msg.id === lastMainMessageID()}
                                showContinue
                                showRegenerate={msg.id === lastMainMessageID()}
                                revertPanelOpen={revertPanelID() === msg.id}
                                onRevertPanelOpenChange={(open) => setRevertPanelID(open ? msg.id : (revertPanelID() === msg.id ? null : revertPanelID()))}
                                onRevertToMessage={() => handleRevertToMessage(msg)}
                                onContinueFromMessage={() => handleContinueFromMessage(msg)}
                                onRegenerateMessage={() => handleRegenerateMessage(msg)}
                                onArtifactSaved={recordArtifactInit}
                                onHtmlArtifactSaved={handleHtmlArtifactSaved}
                                fastuiNotification={fastuiNotification}
                                onGtsLinkArtifact={handleGtsLinkArtifact}
                                onPageLinkArtifact={handlePageLinkArtifact}
                              />
                              {/* DMG 评审卡片:挂在「发起时刻之前的最后一个主对话轮次」之后。
                                  槽位索引 = 该轮在 userMessages 全列表中的下标(与 criticSlots
                                  的语义一致);indexOf 按引用匹配,仅对可见行执行,成本可忽略。 */}
                              {renderCriticCards(() => userMessages().indexOf(msg))}
                              </div>
                            )
                          }}
                        </Virtualizer>
                      )}
                    </Show>
                </div>
              </ScrollView>
              <div
                class="absolute bottom-0 left-0 right-0 pointer-events-none z-[1]"
                style={{
                  height: "24px",
                  background: "linear-gradient(180deg, rgba(255,255,255,0) 0%, rgba(255,255,255,1) 100%)",
                }}
              />
              <TurnAnchorNav
                messages={anchorMessages()}
                sessionID={params.id}
                viewport={chatViewportEl}
                content={chatContentEl}
                hasMore={hasMoreHistory()}
                jumpLoading={jumpToTopLoading()}
                onJumpToTop={() => void jumpToTop()}
                onAnchorClick={(msg) => {
                  // 虚拟化跳转:消息 → timelineRows 行下标 → scrollToIndex。
                  // release() 关闭 follow——跳转后视图不在底部,RO 不应再拉底
                  autoScroll.release()
                  const idx = timelineRows().findIndex((r) => r.kind === "turn" && r.msg.id === msg.id)
                  if (idx >= 0) timelineVirtualizer?.scrollToIndex(idx, { align: "start", smooth: false })
                }}
              />
              </div>
              </Show>

              {/* 输入区 */}
              <div class="shrink-0 relative" style={{ padding: "24px", background: "#fff" }}>

                  {/* Plan entry banner - AddonMenu 进入设计策略模式时的确认弹窗 */}
                  <Show when={showPlanConfirm() && !optimisticIntentResolved()}>
                    <PlanEntryBanner
                      onEnter={() => { setShowPlanConfirm(false); void handleEnterPlan() }}
                      onSkip={() => setShowPlanConfirm(false)}
                    />
                  </Show>

                  {/* IntentConfirmCard (prototype 弹窗) — 跨 match + module 两阶段 */}
                  <Show when={patternMatches() && !patternEnded()}>
                    <div class="ic-card-overlay">
                      <IntentConfirmCard
                        sessionId={params.id ?? ""}
                        result={patternMatches()!}
                        blockMatches={patternBlockMatches()}
                        blockMatching={patternBlockMatching() || patternChildBusy()}
                        blockMatchError={patternBlockMatchError()}
                        initialStep={(localStorage.getItem(PATTERN_SUB_STEP_LS + (params.id ?? "")) as "patterns" | "blocks" | null) ?? (patternSubPhase() === "module" ? "blocks" : "patterns")}
                        onMatchPattern={handleMatchPattern}
                        onConfirm={handleConfirmPatternPage}
                        onStepChange={(step) => { const sid = params.id; if (sid) localStorage.setItem(PATTERN_SUB_STEP_LS + sid, step) }}
                      />
                    </div>
                  </Show>

                  {/* Permission dock - 权限授权 UI */}
                  <Show when={permissionRequest()} keyed>
                    {(request) => (
                    <div class="w-full max-w-[800px] mx-auto pb-3">
                      <SessionPermissionDock
                        request={request}
                        currentSessionID={params.id}
                        responding={permissionResponding()}
                        onDecide={decidePermission}
                      />
                    </div>
                  )}
                </Show>

                <Show when={!permissionRequest() && permissionWaiting()}>
                  <div class="w-full max-w-[800px] mx-auto">
                    <PermissionWaitingNotice />
                  </div>
                </Show>

                {/* Question dock - 阻塞式提问 UI */}
                <Show when={questionRequest()} keyed>
                  {(request) => (
                    <div class="w-full pb-3">
                      <MakeQuestionDock
                        request={request}
                        currentSessionID={params.id}
                        onSubmitted={() => {
                          setAnsweredQuestions((previous) => new Set(previous).add(request.id))
                          sync.session.sync(params.id!)
                        }}
                      />
                    </div>
                  )}
                </Show>

                {/* Pending skill tag */}
                <Show when={pendingSkill()}>
                  {(skill) => (
                    <div class="flex items-center gap-2 px-4 pt-3">
                      <div class="flex items-center gap-1 px-2 py-1 bg-[#f1f1f1] rounded-full text-xs text-black/60">
                        <span>{skill().name}</span>
                        <button
                          type="button"
                          onClick={removePendingSkill}
                          class="hover:text-black/80"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  )}
                </Show>

                {/* 超限图片自动压缩提示(输入框上方) */}
                <ImageCompressNotice />

                <NativeGoalBar sessionID={params.id ?? ""} waitingPermission={!!permissionRequest() || !!permissionWaiting()} onOpenFile={(path) => handleOpenLocalFile(path)} />
                <NativePlanStatus sessionID={params.id ?? ""} />
                <Show when={nativeEngine() === "native"}>
                  <NativeWorkflowPanel
                    sessionID={params.id ?? ""}
                    hasWorkflow={hasWorkflowToolCall()}
                    toolAvailable={workflowEntryAvailable()}
                    onOpenSession={(id) => navigate(`/make/${id}`)}
                  />
                  <NativeCollabPanel
                    sessionID={params.id ?? ""}
                    onOpenSession={(id) => navigate(`/make/${id}`)}
                    onOpenFile={handleOpenLocalFile}
                    onReferenceMember={referenceMember}
                    onRedeliverMember={redeliverMember}
                  />
                </Show>
                <Show when={nativeEngine() === "legacy"}>
                  <SessionTaskPlanDock sessionID={params.id} sessionIDs={[params.id, ...childSessionIDs()].filter(Boolean) as string[]} />
                </Show>
                <SessionTodoPanel sessionID={composerTargetSessionID()} />

                <Show when={nativeEngine() === "native"}>
                  <NativeQueueDock sessionID={composerTargetSessionID()} />
                </Show>
                <div class="make-composer-receipt">
                  <SubmitReceiptStatus sessionID={composerTargetSessionID()} t={language.t} hideAccepted={nativeEngine() === "native"} />
                </div>
                <div
                  class="make-composer rounded-[16px] transition-all duration-300 relative group"
                  style={{
                    border: "1px solid transparent",
                    background: `
                      linear-gradient(var(--octo-surface-page), var(--octo-surface-page)) padding-box,
                      linear-gradient(135deg,
                        rgba(246, 97, 23, 0.7) 1%,
                        rgba(95, 45, 255, 0.7) 8%,
                        rgba(61, 93, 255, 0.7) 22%,
                        rgba(104, 138, 255, 0.7) 43%,
                        rgba(28, 171, 111, 0.7) 54%,
                        rgba(61, 93, 255, 0.7) 87%,
                        rgba(206, 7, 232, 0.7) 92%) border-box`,
                    "box-shadow": "0 0 5px rgba(0, 0, 0, 0.08), 0 0 10px rgba(74, 81, 255, 0.18), 0 0 20px rgba(89, 74, 255, 0.12)",
                  }}
                >
                  {/* PatternPage 模式胶囊 */}
                  <Show when={patternPageCapsuleActive()}>
                    <div class="make-plan-capsule-row">
                      <button type="button" class="make-plan-capsule" onClick={handleCancelPatternPageComposer}>
                        <span class="make-plan-capsule-icon">✦</span>
                        <span>Pattern 模式</span>
                        <span class="make-plan-capsule-close">×</span>
                      </button>
                    </div>
                  </Show>
                  {/* Slash Command Popover */}
                  <Show when={slashState() && filteredSlash().length > 0}>
                    <div class="slash-popover">
                      <div class="slash-popover-head">
                        <span class="slash-popover-title">命令</span>
                        <span class="slash-popover-hint">Esc 关闭</span>
                      </div>
                      <For each={filteredSlash()}>
                        {(cmd, i) => {
                          const active = i() === slashIndex()
                          return (
                            <button
                              type="button"
                              class={`slash-item ${active ? "active" : ""}`}
                              onMouseDown={(e) => e.preventDefault()}
                              onMouseEnter={() => setSlashIndex(i())}
                              onClick={() => pickSlash(cmd)}
                            >
                              <span class="slash-trigger">/{cmd.trigger}</span>
                              <span class="slash-desc">{cmd.description ?? cmd.title}</span>
                              <Show when={cmd.source !== "builtin"}>
                                <span class={`slash-source badge-${cmd.source}`}>
                                  {cmd.source === "mcp"
                                    ? "MCP"
                                    : cmd.source === "skill"
                                      ? language.t("prompt.slash.badge.skill")
                                      : language.t("prompt.plugins.tools.sourceUnknown")}
                                </span>
                              </Show>
                            </button>
                          )
                        }}
                      </For>
                    </div>
                  </Show>

                  <QueuedModelSwitchHint sessionID={params.id} busy={effectiveBusy()} t={language.t} />
                  <AttachmentBar
                    attachments={attachments()}
                    onRemove={removeAttachment}
                    onRetry={retryUpload}
                  />
                  <PluginToolChip
                    selection={pluginToolSelection()}
                    onClear={() => setPluginToolSelection(null)}
                  />
                  <WorkflowIntentChip
                    intent={activeWorkflowIntent()}
                    onToggleMode={toggleWorkflowMode}
                    onClear={() => setWorkflowIntent(null)}
                  />

<ProseMirrorEditor
                       sessionId={params.id ?? ""}
                       skillConfig={skillConfig() ?? {}}
                       artifactFiles={artifactFilesMirror()}
                       mentionSelections={mentionSelections()}
                       setMentionSelections={setMentionSelections}
                       disabled={inputDisabled()}
                       busy={effectiveBusy()}
                       autofocus
                       placeholder={language.t("make.composer.placeholder")}
                       onTriggerMention={loadSkillConfig}
                      onContentChange={(json, text) => { setPromptDoc(json); setPrompt(text) }}
                      initialDocJSON={promptDoc()}
                      onSubmit={() => void handleSubmit()}
                      onPaste={handlePaste}
 onSlashTrigger={(query) => {
                         setSlashState({ query, cursor: 0 })
                         setSlashIndex(0)
                       }}
                       onSlashClose={() => setSlashState(null)}
onPreview={(url) => {
                         handleOpenLocalFile(url)
                         proseMirrorRef1?.clear()
                         proseMirrorRef2?.clear()
                       }}
                        ref={(el) => { proseMirrorRef2 = el }}
                        onFilesTabOpen={() => setFilesRefreshKey(k => k + 1)}
                        productId={projectSelection()?.product?.id}
                       onDownloadProductAsset={downloadProductAsset}
                       onUpdateMentionPath={handleAddonUpdateMentionPath}
                       onFileMentionInsert={(sel) => void compressMentionImageIfNeeded(sel)}
                    />
                   <div class="prompt-approval-toolbar flex items-center justify-between px-4 pb-4 relative z-10 overflow-hidden">
                        <div class="flex items-center gap-1 min-w-0">
                        <Show when={!voice.recording()}>
                         <span class="hidden">
                           <TemplatePicker
                             onSelect={(content) => setPrompt((prev) => prev ? prev + "\n\n" + content : content)}
                           />
                         </span>
                       <input
                        ref={fileInputRef!}
                        type="file"
                        multiple
                        class="hidden"
                        accept="*/*"
                        onChange={handleFileInputChange}
                      />
                      <AddonMenu
                        closeWhen={lastOpenedPopover() === "model"}
                        onOpen={() => setLastOpenedPopover("addon")}
                        items={["skills", "assetLibrary", "designStrategy", "patternPage", ...(workflowEntryAvailable() ? ["workflow"] : []), "plugins", "addAttachment"]}
                        slots={[
                          {
                            key: "designStrategy",
                            render: ({ closeMenu }) => (
                              <button
                                type="button"
                                class="addon-menu-item"
                                disabled={params.id ? activePlanForCurrentSession() !== null || activePatternSessionId() !== null : planComposerActive() || patternPageCapsuleActive()}
                                onClick={() => {
                                  closeMenu()
                                  handleOpenPlanConfirm()
                                }}
                              >
                                <span class="addon-menu-item-icon"><DesignStrategyIcon /></span>
                                <span class="addon-menu-item-text">进入设计策略模式</span>
                              </button>
                            ),
                          },
                          {
                            key: "patternPage",
                            render: ({ closeMenu }) => (
                              <button
                                type="button"
                                class="addon-menu-item"
                                disabled={params.id ? activePlanForCurrentSession() !== null || activePatternSessionId() !== null : planComposerActive() || patternPageCapsuleActive()}
                                onClick={() => {
                                  closeMenu()
                                  handleOpenPatternPageConfirm()
                                }}
                              >
                                <span class="addon-menu-item-icon"><DesignStrategyIcon /></span>
                                <span class="addon-menu-item-text">进入Pattern模式</span>
                              </button>
                            ),
                          },
                          ...(workflowEntryAvailable() ? [workflowAddonSlot] : []),
                          pluginsAddonSlot,
                        ]}
                        selections={mentionSelections()}
                        onSelect={handleAddonSelect}
                        onDeselect={handleAddonDeselect}
                        skillConfig={skillConfig() ?? {}}
                        onSkillsOpen={loadSkillConfig}
                        artifactFiles={artifactFilesMirror()}
                        productId={projectSelection()?.product?.id}
                        productAssetsDisabledReason={productAssetsDisabledReason()}
                        productTabDisabledReason={productAssetsDisabledReason()}
                        onDownloadProductAsset={downloadProductAsset}
                        onUpdateMentionPath={handleAddonUpdateMentionPath}
                        onAddAttachment={() => { if (!maxAttachments()) fileInputRef.click() }}
                        maxAttachments={maxAttachments()}
                        trackerModule="design"
                      />
<ModelSelectorPopover
                         closeWhen={lastOpenedPopover() === "addon"}
                         onOpen={() => setLastOpenedPopover("model")}
                         model={local.model}
                         riskDialog={MakeModelRiskDialog}
                        teamControl={
                           <div class="flex flex-col gap-2">
                             <Show when={(!params.id || nativeEngine() === "native") && sync.session.get(params.id ?? "")?.parentID === undefined}>
                               <Show
                                 when={params.id}
                                 fallback={
                                   <NewSessionTeamToggle
                                     enabled={pendingTeamEnabled()}
                                     onChange={(enabled) => setPendingTeamEnabled(enabled)}
                                   />
                                 }
                               >
                                 <NativeTeamToggle sessionID={params.id ?? ""} />
                               </Show>
                             </Show>
                             <Show when={nativeEngine() === "native"}>
                               <NativePermissionControl sessionID={params.id ?? ""} />
                             </Show>
                           </div>
                         }
                         triggerAs="button"
                         triggerProps={{
                           class: `${MODEL_TRIGGER_BASE_CLASS} overflow-hidden`,
                           "data-action": "prompt-model",
                         }}
                         onModelSelect={(model) => {
                           tracker.interaction({ module: "design", name: "select-model", extend: JSON.stringify({ modelId: model.modelId, provider: model.providerId }) })
                         }}
                       >
                         <ModelTriggerLabel model={local.model} nameStyle="color: rgba(0, 0, 0, 0.9)" />
                       </ModelSelectorPopover>
                        <DesignSystemSelector
                          options={designSystemOptions()}
                          selected={sessionDesignSystemEffective()}
                          onSelect={(label) => {
                            if (label === sessionDesignSystemEffective()) return
                            setDsSession({ choice: label, pending: true })
                            tracker.interaction({ module: "design", name: "select-design-system", extend: JSON.stringify({ designSystem: label ?? "none", scope: "session" }) })
                          }}
                         />
                        <PermissionApprovalSelect sessionID={params.id} draft={approvalDraft} creatingSession={sending() && !params.id} />
                        </Show>
                         </div>
                         <VoiceWave input={voice} />
                            <div class="flex items-center gap-1 flex-shrink-0 relative">
                           <VoiceInputButton input={voice} disabled={inputDisabled()} />
                           <Show when={effectiveBusy() && sending()}>
                             <IconButton
                               data-action="prompt-stop"
                               type="button"
                               icon="stop"
                               variant="primary"
                               class="ml-1 size-8"
                               onClick={() => void halt()}
                               title={language.t("make.composer.stop")}
                               aria-label={language.t("make.composer.stop")}
                             />
                           </Show>
                           <IconButton
                             data-action="prompt-submit"
                             type="submit"
                             icon={sending() ? "spinner" : primaryAction().action === "stop" ? "stop" : "arrow-up"}
                             variant="primary"
                             class="ml-1 size-8"
                             data-sending={sending() ? "" : undefined}
                             aria-busy={sending() ? true : undefined}
                             onClick={() =>
                               primaryAction().action === "stop" ? void halt() : void handleSubmit()
                             }
                             disabled={primaryAction().disabled}
                             title={composerLabel()}
                             aria-label={composerLabel()}
                           />
                        </div>
                   </div>
                </div>
                <Show when={local.model.current()?.isExternal}>
                  <ComplianceNotice />
                </Show>
              </div>
            </Show>

            <TerminalPanel />
        </div>

        {/* ── 拖拽分隔线（Grid 中间列） ──── */}
        <Show when={showDivider()}>
          <div class="octo-split-handle" style={{ position: "absolute", left: `${ml.centerW() - 4}px`, top: "0", bottom: "0", width: "8px", margin: "0", "z-index": 20 }} ref={setFileDropDivider} onMouseDown={handleDividerMouseDown} />
        </Show>

        {/* ── 右栏：ResultViewer + Version Panel ──── */}
        <Show when={gridHasContent()}>
        <Show when={!focusMode()}>
          <div class="make-right-overlay" onClick={() => ml.toggleRightDrawer()} />
        </Show>
        <div
          class="flex flex-col overflow-hidden"
          classList={{ "make-right-panel": true, "is-collapsed": !hideChat() && (ml.rightCollapsed() || ml.rightManuallyHidden()) }}
          style={hideChat() ? { flex: "1", "min-width": "0" } : (ml.rightCollapsed() || ml.rightManuallyHidden()) ? { background: "#fff", "border-left": "1px solid var(--border-weak-base)" } : { flex: `${1 - ml.cRatio()} 1 0%`, "min-width": `${MAKE_RIGHT_MIN}px` }}
        >
          <div class="flex flex-1 min-h-0 min-w-0">
            <div class="flex flex-col flex-1 min-w-0">
              {/* 焦点模式 + 版本历史 切换按钮 */}
              <div class="flex hidden items-center justify-end px-2 shrink-0 gap-1" style={{ "min-height": "32px" }}>
                <button
                  type="button"
                  class="octo-focus-btn"
                  data-active={showVersionPanel() ? "true" : undefined}
                  onClick={() => { refreshSnapshots(); setShowVersionPanel(!showVersionPanel()) }}
                  title="版本历史"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                    <circle cx="8" cy="8" r="6" />
                    <path d="M8 5v3l2 2" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="octo-focus-btn"
                  data-active={focusMode() ? "true" : undefined}
                  onClick={() => layout.focusMode.toggle()}
                  title={focusMode() ? "退出焦点模式" : "焦点模式"}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                    <Show when={focusMode()} fallback={
                      <>
                        <path d="M2 2h3.5M2 2v3.5" stroke-linecap="round" stroke-linejoin="round" />
                        <path d="M14 2h-3.5M14 2v3.5" stroke-linecap="round" stroke-linejoin="round" />
                        <path d="M2 14h3.5M2 14v-3.5" stroke-linecap="round" stroke-linejoin="round" />
                        <path d="M14 14h-3.5M14 14v-3.5" stroke-linecap="round" stroke-linejoin="round" />
                      </>
                    }>
                      <path d="M5 5h6M5 5v6M5 5L11 11" stroke-linecap="round" stroke-linejoin="round" />
                    </Show>
                  </svg>
                </button>
              </div>
              <Show when={resultViewerReady()} fallback={
                <div class="flex items-center justify-center h-full">
                  <Spinner class="size-[20px]" />
                </div>
              }>
                <ResultViewer
                  tabs={tabStore.tabs()}
                  activeId={tabStore.activeId()}
                onActivate={(id) => {
                  const tab = tabStore.tabs().find((t) => t.id === id)
                  if (tab && id !== tabStore.activeId()) {
                    tracker.interaction({ module: "design", name: "switch-tab", extend: JSON.stringify({ type: tab.type }) })
                  }
                  tabStore.activate(id)
                }}
                onClose={handleCloseTab}
                onContentChange={handleContentChange}
                sessionId={params.id}
                onOpenArtifact={(card) => handleOpenResult({ ...card, fromAttachment: false })}
                viewMode={resultViewMode()}
                fileDropDivider={showDivider() ? fileDropDivider() : undefined}
                onViewModeChange={setResultViewMode}
                onAddArtifactToSession={addArtifactToSession}
                onAddArtifactToNewSession={addArtifactToNewSession}
                onRemoveAttachmentsByPath={removeAttachmentsByPath}
                onRenameTabByPath={tabStore.renameTabByPath}
                onRenameAttachmentPath={renameAttachmentPath}
                sdkDirectory={sdk.directory || ""}
                focusMode={focusMode()}
                onFocusModeToggle={() => layout.focusMode.toggle()}
                historyEntries={versionList()}
                currentVersionId={currentVersionId()}
                onHistorySwitch={handleHistorySwitch}
                onHistoryToggle={async () => {
                  if (effectiveBusy()) return
                  const tab = tabStore.tabs().find((t) => t.id === tabStore.activeId())
                  if (tab) await historyController.refreshVersions(tab)
                  tracker.interaction({ module: "design", name: "toggle-history-panel", extend: JSON.stringify({ action: "open" }) })
                }}
                onCollapseDrawer={
                  !focusMode() && ml.rightCollapsed() && ml.rightDrawerOpen()
                    ? ml.toggleRightDrawer
                    : undefined
                }
                onConfirmPlan={handleConfirmPlan}
                onAdjustPlan={handleAdjustPlan}
                isPlanConfirmed={planButtonDisabled}
                // 用防抖后的 key:文件事件风暴期间只有一次尾沿刷新,避免大量并发的
                // artifact/list、artifact/content 与 iframe 重载压垮浏览器网络资源。
                filesRefreshKey={artifactRefreshKey()}
                onCriticMessage={handleCriticMessage}
                onFilesRefresh={() => {
                  setFilesRefreshKey(k => k + 1)
                  void historyController.onFileRefresh(tabStore.tabs())
                }}
                planCard={planCard()}
                planPhase={currentSessionPlanPhase()}
                strategyFormData={strategyFormData()}
                onStrategyFieldChange={(field, value) => {
                  setManualStrategyFormData((prev) => ({ ...prev, [field]: value }))
                }}
                onGenerateStrategy={handleGenerateStrategy}
                onBackToStrategy={handleBackToStrategy}
                isGenerating={isGenerating()}
                planConfirmPending={planConfirmPending()}
                childPlanConfirmed={childPlanConfirmed()}
                childSessionStatus={sync.data.session_status[activePlanForCurrentSession() ?? ""]}
                childBusy={childBusy()}
                planEnded={currentSessionPlanEnded()}
                planActive={params.id ? activePlanForCurrentSession() !== null : planComposerActive()}
                disabled={effectiveBusy()}
                skillConfig={skillConfig() ?? {}}
                artifactFiles={artifactFilesMirror()}
                productId={projectSelection()?.product?.id}
                onDownloadProductAsset={downloadProductAsset}
                onUpdateMentionPath={handleAddonUpdateMentionPath}
                onFilesTabOpen={() => setFilesRefreshKey(k => k + 1)}
                />
              </Show>
            </div>
            <Show when={showVersionPanel()}>
              <VersionPanel
                snapshots={snapshotList()}
                onRestore={(id) => {
                  const tab = snapshotStore.restore(id)
                  if (tab && tab.type !== "local-file") {
                    tabStore.openTab({
                      id: tab.id,
                      title: tab.title,
                      type: tab.type as OutputCardType,
                      content: tab.content,
                      filePath: tab.filePath,
                      artifactIdentifier: tab.artifactIdentifier,
                      createdAt: tab.createdAt,
                    })
                  }
                }}
                onRemove={(id) => {
                  snapshotStore.remove(id)
                  refreshSnapshots()
                }}
                onClose={() => setShowVersionPanel(false)}
              />
            </Show>
          </div>
        </div>
        </Show>
      </div>

      {gate}
      <InsightNoticeHost />
    </DataProvider>
  )
}
