import { octoInfo, octoLog, octoLogLazy, octoWarn } from "@/utils/octo-log"
import "./octo-tokens.css"
import type { FilePartInput, Message, Part, Session, SessionStatus, TextPartInput, UserMessage } from "@opencode-ai/sdk/v2/client"
import { DataProvider } from "@opencode-ai/ui/context/data"
import { unwrapMetaTool } from "@opencode-ai/ui/message-part"
import { createAutoScroll } from "@opencode-ai/ui/hooks"
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  ErrorBoundary,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js"
import { createStore, produce } from "solid-js/store"
import { useNavigate, useParams } from "@solidjs/router"
import { useGlobalSDK } from "@/context/global-sdk"
import { getMappingStore } from "@/hooks/use-session-groups"
import { useGlobalSync } from "@/context/global-sync"
import { useServer } from "@/context/server"
import { reconcileSubmitReceipt } from "@/context/submit-receipt"
import { useLayout } from "@/context/layout"
import { Binary } from "@opencode-ai/core/util/binary"
import { useProjectDir } from "@/hooks/use-project-dir"
import { SDKProvider, useSDK } from "@/context/sdk"
import { SyncProvider, useSync } from "@/context/sync"
import { TerminalProvider } from "@/context/terminal"
import { INSIGHT_AGENT } from "@/constants/agent"
import { encodeFilePath } from "@/context/file/path"
import { Identifier } from "@/utils/id"
import { createAgentTaskClient } from "@/utils/agent-task-client"
import { projectionUnit, useRuntimeComposition } from "@/utils/runtime-composition"
import { same } from "@/utils/same"
import { createSessionSingleFlight } from "@/utils/create-session"
import { consumePendingSessionJump } from "@/utils/open-session"
import { Icon } from "@opencode-ai/ui/icon"
import { IconNotepad } from "@/pages/_shell/icons"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useTheme } from "@opencode-ai/ui/theme/context"
import { resolveThemeVariant, themeToCss } from "@opencode-ai/ui/theme"
import { LocalProvider, useLocal } from "@/context/local"
import { getCommandRequest } from "@/context/model-variant"
import { useTabModel } from "@/hooks/use-tab-model"
import { syncSessionModel } from "@/pages/session/session-model-helpers"
import { useLanguage } from "@/context/language"
import { useProviders } from "@/hooks/use-providers"
import { MODEL_TRIGGER_BASE_CLASS, ModelSelectorPopover, ModelTriggerLabel } from "@/components/dialog-select-model"
import { createPermissionApprovalDraft, PermissionApprovalSelect } from "@/components/permission-approval-select"
import { usePermission } from "@/context/permission"
import { MakeModelRiskDialog } from "@/pages/make/make-model-risk-dialog"
import { ComplianceNotice } from "@/components/compliance-notice"
import { useUploadRiskGate } from "@/components/upload-risk-gate"
import { AttachmentBar, type Attachment } from "./components/attachment-bar"
import { InsightNoticeHost, showInsightNotice } from "./components/insight-notice"
import { ConversationHeader } from "./components/conversation-header"
import { InsightSidebar, initialSidebarWidth } from "./sidebar"
import { MakeGroupsProvider, useMakeGroupsContext, consumePendingGroup, clearPendingGroup } from "@/context/make-groups"
import { SidebarFooter } from "./components/sidebar-footer"
import { ProjectInfo } from "@/components/project-info"
import { InsightTurn, type OutputCard, type UserAttachment } from "./components/insight-turn"
import { useSharedSessionImportContext } from "@/components/shared-session-import-context"
import { DialogPreviewUnavailable } from "../make/components/dialog-preview-unavailable"
import { TurnAnchorNav } from "../make/components/turn-anchor-nav"
import { InsightPermissionDock } from "./components/permission-dock"
import { InsightQuestionDock } from "./components/question-dock"
import { InsightAddonMenu } from "./components/insight-addon-menu"
import { McpModeBadge } from "./components/mcp-tool-menu"
import { useProjectSelection } from "@/hooks/use-project-selection"
import { migrateAssetMentions } from "./utils/product-asset-import"
import { containsProductAssetPath, prepareAssetReferences } from "./utils/asset-references"
import { createPromptPersistence } from "./utils/prompt-persistence"
import { ResultViewer } from "./components/result-viewer/index"
import { createTabStore } from "./components/result-viewer/tab-store"
import { materializeUriCardToOutputs } from "./utils/local-resource"
import { notifyMaterializeFailure } from "./utils/materialize-notify"
import {
  buildChipDeclaration,
  buildChipTemplate,
  buildToolGate,
  mcpToolKey,
  type McpSelection,
} from "./store/mcp-trigger"
import { IllustrationInsightEmpty, IconSendBlue, IconStopBlue } from "./icons/illustrations"
import { NewSessionView } from "@/components/session"
import { SessionLoadErrorGate, SessionLoadErrorPanel } from "@/components/session-load-error"
import { SessionTaskPlanDock } from "@/components/agent-task-center/session-task-plan"
import { NativeCollabPanel, NativeGoalBar, NativePlanStatus, NativeTeamToggle, NewSessionTeamToggle, useSessionEngine } from "@/components/native-agent-panel"
import { NativeWorkflowPanel } from "@/components/native-workflow-panel"
import { NativeQueueDock } from "@/components/native-queue-dock"
import { NativePermissionControl } from "@/components/native-permission-control"
import { DialogSettings } from "@/components/dialog-settings"
import { SessionTodoPanel } from "@/components/session-todo-panel"
import { SubmitReceiptStatus } from "@/components/submit-receipt-status"
import { QueuedModelSwitchHint } from "@/components/queued-model-switch-hint"
import { TerminalPanel } from "@/pages/session/terminal-panel"
import { useTerminalCommands } from "@/pages/session/use-terminal-commands"
import { TerminalToggleButton } from "@/components/terminal-toggle-button"
import { isRuntimeSession, reasoningEffortRefusalOf } from "@/utils/runtime-capability"
import { isPureControlCommand, modelSupportsCommandImages } from "@/utils/command-dispatch"
import {
  interpretSessionCommandResult,
  verifyCommandState,
  type SessionCommandOutcome,
} from "@/utils/command-receipt"
import { PluginToolChip } from "@/components/plugin-tool-menu"
import { WorkflowIntentChip } from "@/components/workflow-intent-chip"
import { pluginToolIntentPart, pluginToolIntentText, type PluginToolSelection } from "@/utils/plugin-tool-intent"
import { workflowIntentPart, workflowIntentText, type WorkflowIntent } from "@/utils/workflow-intent"
import { createWorkflowAvailability } from "@/utils/workflow-availability"
import { requestPluginInstall } from "@/utils/plugin-install-intent"
import { validateInsightFile, validateFileForExternal, externalUploadErrorMessage, insightUploadErrorMessage, formatUploadsForPrompt, formatMentionedFilesForPrompt, formatDispatchNote, parseUploadedFiles, isImageFile, imageMimeFor, getExt, MENTION_BLOCK_HEADER } from "./lib/upload"
import { importFileToWorktree } from "./utils/worktree-import"
import { installInsightDebug, type SendRecord } from "./lib/debug-observer"
import { getDesktopApi } from "./lib/electron-api"
import { copyLastError, recordError, setBeaconContext } from "./lib/error-beacon"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { aggregateTaskCards, readTaskInfo, toolDisplayName, type TaskCardEntry } from "./utils/task-detect"
import { tracker } from "@/utils/tracker"
import { MANUAL_CONTINUE_HEADERS } from "@/utils/manual-interaction"
import { beginInsightOperation, trackInsight } from "./utils/interaction-tracking"
import { linkToOutputType } from "./utils/resource-link"
import { markRefreshed, isInCooldown } from "./utils/task-refresh"
import { sessionQueue, updateSessionQueue } from "./utils/send-queue"
import { assembleInsightParts, decideInlineStrategy, INLINE_BUDGET, SINGLE_DOC_LIMIT } from "./utils/build-prompt-parts"
import { buildInsightPromptExtra } from "./utils/prompt-extra"
import { sendQueuedItem, snapshotAttachmentsForQueue } from "./utils/queue-drain"
import { splitMentions, queuedMentions, queuedDoc } from "./utils/mention"
import { createMentionFiles } from "./utils/mention-files"
import { formatPromptLocalDocuments, resolvePromptLocalDocuments } from "./utils/prompt-local-files"
import { showToast } from "@opencode-ai/ui/toast"
import { compressImageWithNotice, ImageCompressNotice } from "@/components/image-compress-notice"
import { resolveOutputType, isPreviewableMedia } from "./utils/output-type"
import { isPendingUploadPath } from "./utils/worktree-layout"
import type { InsightFile, InsightFileEntry } from "./utils/insight-file-api"
import { mimeForName, pathToLocalUrl, fetchInsightContent } from "./utils/insight-file-api"
import { type FileReference, type MentionSelection, type MentionSkill } from "./components/mention-popover"
import { ProseMirrorEditor, type InsightEditorRef, type MentionAttrs } from "./components/prosemirror-editor"
import type { InsightSlashCommand } from "./components/prosemirror-editor/slash-popover"
import { loadSkillsFromPanel } from "@/utils/skill-config"
import { lookupDisplayName, type SkillConfig } from "../make/components/skill-config-types"
import { isContextEstimateForMessage, isContextEstimateForModel, resolveContextEstimateModel, getSessionContextMetrics } from "@/components/session/session-context-metrics"
import { showOctoToast } from "../make/components/octo-toast"
import { createVoiceInput, VoiceInputButton, VoiceWave } from "../make/components/voice-input"
import { sessionErrorMessage } from "@/utils/session-delete"
import {
  insightContextCommandName,
  insightContextTokens,
  isInsightSendDisabled,
  isMessageAbortedError,
  isSuccessfulCompaction,
} from "./utils/context-usage"
import { parseInsightSlashCommand } from "./utils/slash-command"

// 稳定空数组:作为 userMessages memo 的初值与无 id 时的返回,配合 equals:same 避免每帧吐新空数组
const EMPTY_MESSAGES: Message[] = []

function contextCommandErrorMessage(error: unknown) {
  if (!error || typeof error !== "object") return
  const data = Reflect.get(error, "data")
  if (data && typeof data === "object") {
    const message = Reflect.get(data, "message")
    if (typeof message === "string") return message
  }
  const message = Reflect.get(error, "message")
  if (typeof message === "string") return message
}

/**
 * InsightPage —— 用研 agent 页面
 *
 * 数据层完全复用 opencode 原生 globalSync / sync.session.sync / event-reducer，
 * 不再自建本地 dataStore + SSE listener。详见 SPEC-INS-005
 * (docs/specs/ui/insight-data-layer-reuse.md)。
 *
 * 外层 InsightPage：负责拼装 SDKProvider + SyncProvider（依赖 projectDir 就绪）。
 * 内层 InsightContent：所有业务逻辑，可读写 useSync() / useSDK()。
 */
export default function InsightPage() {
  // 数据/事件层、建会话、列表三处必须用同一个目录(= 用户所选目录),否则白屏 / 列表空。
  // 关键事实(已核对服务端):event.directory = AppFileSystem.resolve(客户端传入 directory),
  // 与 VCS worktree 无关(instance-store.ts boot:ctx.directory = input.directory);session.list
  // 也按该 directory 解析出的 project 过滤。只要三处传同一个目录:事件就路由到同一 child store、
  // 会话建在该目录下、列表也查得到。之前白屏是因数据层喂了 worktree(≠建会话用的目录),key 对不上;
  // 之前"记录建到根目录"是因数据层/建会话用 home 而列表用所选目录,两边项目不同。
  // 用 useProjectDir():跟随所选项目目录(insight 路由无 :dir → 取 server.projects.last(),回退 home),
  // 与 session-list 的 useProjectDir() 完全同源,保证三处一致。
  const projectDir = useProjectDir()

  // 切目录后回新建空态的守卫不在这里:旧方案在此监听 server.projects.last() 过渡再 navigate,
  // 但 effect 跑在 render(keyed 重挂)之后,且 prev 判空在 store 水合时序下会吞掉首个过渡、
  // 在 make/_shell 切目录时本组件未挂载监听不存在 → 偶现旧目录会话串台。
  // 现改为 InsightContent 挂载时对比模块级 lastInsightDir 的确定性守卫(见 InsightContent 顶部)。

  // projectDir 异步就绪(home/projects 来自 globalSync)。等就绪再挂 SDK/Sync providers,
  // 否则 useSDK 拿到空字符串 directory 会异常。keyed: dir 变化时整体重挂,确保状态干净。
  return (
    <Show when={projectDir()} keyed>
      {(dir) => (
        <MakeGroupsProvider namespace="insight">
          <SDKProvider directory={() => dir}>
            <TerminalProvider>
            <SyncProvider>
            {/* 模型选择统一走 useLocal().model(SPEC-INS-010 D2):自带
                会话级→agent 默认→全局兜底 回退链,初次进入不再"显示未选却可发送"。
                原 InsightModelSelectionProvider/隔离 store 已删除。
                这里不再套自己的 <ModelsProvider>:模型可见性(设置-模型 switch)持久化是
                全局的(Persist.global("model")),但每个 ModelsProvider 是独立的 createStore
                实例,运行期不互相响应。insight 已在 RouterRoot 外层 ModelsProvider 之内
                (octo.tsx),且设置弹窗经 dialog.show 以调用处 owner 运行(runWithOwner),
                若此处再嵌套一层,insight 的设置开关会绑到这层隔离 store,与 design/chat
                的外层 store 不打通。复用外层 ModelsProvider 即三端共享同一 store。 */}
            <LocalProvider>
              {/* §SPEC-INS-011 §9 钩子3:整页崩兜底。fallback 记 beacon + 给「复制错误」按钮——
                  整页崩时 console 往往够不着(白屏),这是唯一带 UI 的地方(§9.5 对 §0 的有意例外)。 */}
              <ErrorBoundary fallback={(err) => <InsightCrashFallback error={err} />}>
                <InsightContent />
              </ErrorBoundary>
              <InsightNoticeHost />
            </LocalProvider>
            </SyncProvider>
            </TerminalProvider>
          </SDKProvider>
        </MakeGroupsProvider>
      )}
    </Show>
  )
}

// 单轮对话最多上传文件数(超出提示分多轮处理)
const MAX_ATTACHMENTS = 10

// insight 图片专用上限:图片走 base64 落库+每轮重发(膨胀 ~33%),且多数 provider 单图 base64 有
// 硬上限,超限发送必失败且消息已落库。2026-10 起统一 1MB,超过即自动压缩(对齐 design 页)。
const INSIGHT_IMAGE_MAX = 1024 * 1024

// 与 Design 一致，文件选择器允许任意格式；外网模型限制由上传入口校验。
const UPLOAD_ACCEPT = "*/*"

// 添加附件按钮的 tooltip 提示:支持的文件类型 + 大小 + 数量上限(均从常量派生)。

// 刷新保路由:打包态 Electron 走 file://(dev 的 electron reload 同样不走 SPA 兜底),整页
// 重载会丢失 /insight/:id 路由、回退到首页。这里把"当前所在对话"持久化,boot 落在无 id 的
// 首页态时恢复到上次位置——实现浏览器式"原地刷新"。
// 值为 JSON {dir, id}(id 空串 = 上次在新建空态):id 绑定其所属目录,恢复时目录不符不跳——
// 服务端 session.get 按 id 全局查(不按 project 过滤),仅靠存在性校验拦不住跨目录复活旧会话。
const LAST_SESSION_KEY = "octo:insight:last-session"
const PROMPT_KEY_PREFIX = "octo:insight:prompt:"
// 兼容历史纯 id 字符串记录:无目录信息无法校验归属,视为无记录(宁可落空态,不串台)。
function readLastSession(): { dir: string; id: string } | undefined {
  const raw = localStorage.getItem(LAST_SESSION_KEY)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as { dir?: string; id?: string }
    if (typeof parsed?.dir === "string" && typeof parsed?.id === "string") return { dir: parsed.dir, id: parsed.id }
  } catch { /* 历史格式/损坏 → 视为无记录 */ }
  return undefined
}
// 每次整页加载只恢复一次(模块级,页面 reload 时自然重置);避免 keyed 重挂导致重复跳转。
let didBootRestore = false
// 上次挂载 InsightContent 时的目录:keyed 重挂时与之对比,检测"用户切了项目目录"。
// 整页 reload 时自然重置为 undefined → 首挂不触发守卫,不影响上面的刷新保路由。
let lastInsightDir: string | undefined

// §SPEC-INS-011 §9.5:整页崩兜底 UI。组件体在错误被捕获那一刻执行一次 → 记 boundary beacon;
// 「复制错误」= lastError(),让用户在崩溃态(console 够不着)也能一键带出,用于问题排查。
function InsightCrashFallback(props: { error: unknown }) {
  recordError("boundary", props.error)
  const language = useLanguage()
  const [copied, setCopied] = createSignal(false)
  const message = (props.error as { message?: string })?.message ?? String(props.error)
  const onCopy = () => {
    copyLastError(1)
    setCopied(true)
    showToast({ title: language.t("toast.insight.errorCopied") })
  }
  return (
    <div style={{ padding: "32px", display: "flex", "flex-direction": "column", gap: "12px", "max-width": "640px", margin: "0 auto" }}>
      <div style={{ "font-size": "16px", "font-weight": "600" }}>{language.t("insight.crash.title")}</div>
      <div style={{ "font-size": "13px", color: "#666", "word-break": "break-word" }}>{message}</div>
      <div style={{ display: "flex", gap: "8px" }}>
        <button type="button" onClick={onCopy} style={{ padding: "6px 14px", "border-radius": "6px", border: "1px solid #ccc", cursor: "pointer" }}>
          {copied() ? language.t("insight.crash.copied") : language.t("insight.crash.copy")}
        </button>
        <button type="button" onClick={() => location.reload()} style={{ padding: "6px 14px", "border-radius": "6px", border: "1px solid #ccc", cursor: "pointer" }}>
          {language.t("insight.crash.retry")}
        </button>
      </div>
    </div>
  )
}

function InsightContent() {
  useTerminalCommands()
  useSharedSessionImportContext("insight")
  const routeParams = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const sdk = useSDK()
  const permission = usePermission()
  const approvalDraft = createPermissionApprovalDraft()
  const [creatingSession, setCreatingSession] = createSignal(false)
  const sync = useSync()
  const routeSession = createMemo(() => (routeParams.id ? sync.session.get(routeParams.id) : undefined))
  const isChildSession = createMemo(() => !!routeSession()?.parentID)
  const activeSessionID = createMemo(() => (isChildSession() ? undefined : routeSession()?.id))
  const params = {
    get id() {
      return activeSessionID()
    },
  }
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
  const local = useLocal()
  useTabModel("insight")
  const language = useLanguage()
  const providers = useProviders()
  const dialog = useDialog()
  const themeCtx = useTheme()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const server = useServer()
  const composition = useRuntimeComposition(sdk)
  const layout = useLayout()
  const groupsCtx = useMakeGroupsContext()

  createEffect(on(() => params.id, (id) => {
    if (id) clearPendingGroup(groupsCtx?.namespace ?? "insight")
  }, { defer: true }))

  // §SPEC-INS-011 阶段1:旁路观测层(自包含;不动上游;无 UI 入口)
  const insightDebug = installInsightDebug({
    globalSDK: {
      url: globalSDK.url,
      event: globalSDK.event as unknown as Parameters<typeof installInsightDebug>[0]["globalSDK"]["event"],
    },
    syncData: sync.data as unknown as Parameters<typeof installInsightDebug>[0]["syncData"],
    currentSessionID: () => params.id,
  })
  onCleanup(() => insightDebug.dispose())

  // §SPEC-INS-011 §9:错误信标随响应式上下文更新,使自动捕获的 beacon 带当时 directory/session
  createEffect(() => setBeaconContext({ directory: sdk.directory, sessionID: params.id }))

  // Insight 暂不适配暗色模式：mount 时注入全局亮色 token 覆盖（selector 为 html 自身），
  // 使 portal（模型选择弹窗等）也能被覆盖到；insight 是全屏页，不影响其他页面。
  // html[data-color-scheme="dark"] 比 :root 优先级高（attribute selector），可覆盖 ThemeProvider。
  // 覆盖 token 来自 oc-2 light variant，与 ThemeProvider 写入 :root 的来源一致。
  onMount(() => {
    const oc2 = themeCtx.themes()["oc-2"]
    if (!oc2) return
    const css = themeToCss(resolveThemeVariant(oc2.light, false))
    const style = document.createElement("style")
    style.id = "oc-insight-force-light"
    style.textContent = [
      `html[data-color-scheme="dark"] {`,
      `  color-scheme: light;`,
      `  --text-mix-blend-mode: multiply;`,
      `  ${css}`,
      `}`,
    ].join("\n")
    document.head.appendChild(style)
    onCleanup(() => { document.getElementById("oc-insight-force-light")?.remove() })
  })

  onMount(() => { tracker.page({ module: "insight", name: "insight-page" }) })

  // 数据/事件层目录:直接用 SDKProvider 注入的 sdk.directory(= keyed 的所选项目目录),
  // 保证与数据层 child store、以及所有 sdk.client 请求的 directory 是同一个值。
  // 关键:会话操作(create/prompt/abort/get)必须走 scoped sdk.client —— 它带 directory;
  // 绝不能用 globalSDK.client(不带 directory),否则 promptAsync 会跑在 cwd(=home)实例,
  // 事件 event.directory=home 落到 home 的 store 而非所选目录的 store → 聊天区收不到回复 → 白屏。
  // 这正是 insight 之前在非 home 目录白屏、而 make(用 scoped sdk)无此问题的根因。
  const projectSelection = useProjectSelection()
  const [addonState, setAddonState] = createStore({ pending: false })
  const assetsPending = () => addonState.pending
  const movedAssetRoots = new Map<string, string>()
  const projectDir = () => sdk.directory

  // ── 切目录守卫:回新建空态(确定性,取代旧的 last() 过渡监听)────
  // 切换项目目录只触发 keyed 重挂(render 阶段),不会自动改路由——url 仍停在旧目录的
  // /insight/:oldId;而服务端 session.get 按 id 全局查,旧会话在新目录下照样加载 → 串台。
  // 这里只看"重挂 + 目录确实变了"这一确定事实:不依赖 store 水合时序,也覆盖在
  // make/_shell 切目录后返回 insight 的路径。目录变了且 url 还带旧会话 id → 立即 replace 回空态。
  // 注:重挂首帧下方 sync effect 可能仍对旧 id 多发一次请求,无害(数据进 store 但已不渲染)。
  const prevInsightDir = lastInsightDir
  lastInsightDir = sdk.directory
  onMount(() => {
    if (prevInsightDir === undefined || prevInsightDir === sdk.directory || !routeParams.id) return
    // 记忆弹窗等入口的跨项目跳转:路由上的会话本就属于新目录,放行(凭证一次性消费)
    if (consumePendingSessionJump(sdk.directory, routeParams.id)) return
    octoLog("[octo:sync] dir-switched", { from: prevInsightDir, to: sdk.directory, staleSessionID: routeParams.id })
    navigate("/insight", { replace: true })
  })

  // 直接访问或从 Cowork 页签恢复 URL 时，等会话元数据就绪后才激活对话。
  createEffect(() => {
    if (isChildSession()) navigate("/insight", { replace: true })
  })

  // ── 刷新保路由 ─────────────────────────────────────────────
  // bootSaved:在下方 save effect 覆盖前,同步捕获"刷新前"存的记录。
  const bootSaved = readLastSession()
  onMount(() => {
    if (didBootRestore) return
    didBootRestore = true
    // 仅当本次整页加载落在"无 id 首页态"且上次确实在某对话时才尝试恢复。
    // 若上次就在新建空态(id 为空串)→ 不跳,保持空态(浏览器式原地刷新)。
    if (routeParams.id || !bootSaved?.id || layout.lastSessionPerTab.newConversation("cowork")) return
    const dir = projectDir() // InsightContent 仅在 sdk.directory 就绪后挂载,理论恒有值
    if (!dir) return
    // 目录不符不恢复:上次对话属于别的目录(如在其他页面切过目录后整页重载),
    // 跨目录复活旧会话即串台 → 保持新目录的空态。
    if (bootSaved.dir !== dir) return
    // 先校验上次会话仍存在再跳(replace 不污染历史):避免跳到已删会话卡在加载态。
    // directory 由 sdk.client 注入,无需显式传。
    void sdk.client.session
      .get({ sessionID: bootSaved.id })
      .then((r: { data?: unknown }) => {
        if (routeParams.id) return
        const session = r?.data as Session | undefined
        // parentID 有值 = task 子会话:不恢复(SPEC-INS-021 §1 追加)。导航拦截之外的兜底——
        // 历史遗留记录 / 直接 URL 仍可能把子会话写进 LAST_SESSION_KEY,恢复进去就是"没有记录的对话"。
        if (session && !session.parentID) navigate(`/insight/${bootSaved.id}`, { replace: true })
        else localStorage.removeItem(LAST_SESSION_KEY) // 已删/子会话 → 留首页 + 清记录
      })
      .catch(() => { /* 网络/未知错误:不跳,保持首页,记录留待下次 */ })
  })
  // 记录当前所在对话(id 空 = 新建空态)及其所属目录,供下次整页加载恢复。
  createEffect(() => {
    if (routeParams.id && !params.id) return
    localStorage.setItem(LAST_SESSION_KEY, JSON.stringify({ dir: projectDir(), id: params.id ?? "" }))
  })

  // 记录当前对话到 cowork tab 的"上次会话",供顶栏切回 Cowork(insight)时恢复最后对话窗口。
  // 与 studio/make/chat 各 tab 一致(它们都调用 setStudio/setMake/setChat)。
  createEffect(() => {
    const id = params.id
    if (routeParams.id && !id) return
    if (id) {
      layout.lastSessionPerTab.setCowork(id)
      layout.lastSessionPerTab.setNewConversation("cowork", false)
    } else {
      layout.lastSessionPerTab.clearCowork()
    }
  })

  // 切 session 时触发原生 sync 加载（带 inflight 去重 + cache + optimistic 合并）
  // event-reducer 已在 GlobalSyncProvider 内部全局唯一注册，无需我们再监听 SSE
  //
  // 依赖同时取路由 ID 和「会话元数据或消息是否缺失」：
  // - 切到新 id → message[id] 为 undefined → 触发 sync
  // - 放置一段时间后 sync 缓存被清（连接重置/驱逐），message[id] 变回 undefined 但 id 未变
  //   → 这里仍会重新触发 sync，避免中间聊天区永久空白（白屏 bug）。
  //   sync.session.sync 自带 inflight 去重，重复调用安全；加载完 message[id] 有值后不再触发。
  const needsSessionSync = createMemo(() => !routeSession() || sync.data.message[routeParams.id ?? ""] === undefined)
  const [sessionLoadFailed, setSessionLoadFailed] = createSignal(false)
  const [sessionLoadAttempt, setSessionLoadAttempt] = createSignal(0)
  // M10-0-6 / AT-18：加载失败必须可见，且失败页不得显示为空会话。
  // sync.session.error(id) 由 <SessionLoadErrorGate> 消费（见下方渲染分支）。
  const retrySessionLoad = () => {
    const id = routeParams.id
    if (!id) return
    setSessionLoadFailed(false)
    setSessionLoadAttempt((attempt) => attempt + 1)
  }
  createEffect(
    on(
      () => [routeParams.id, needsSessionSync(), isChildSession(), sessionLoadAttempt()] as const,
      ([id, missing, child]) => {
        setSessionLoadFailed(false)
        if (!id || !missing || child) return
        let cancelled = false
        onCleanup(() => { cancelled = true })
        octoLog("[octo:sync] session.sync", { sessionID: id })
        void sync.session.sync(id)
          .catch(error => { console.warn("[octo:sync] session load failed", { sessionID: id, error }) })
          .then(() => {
            // sync 也可能正常返回但未填充缓存，例如会话已被删除。
            if (!cancelled && routeParams.id === id && !isChildSession() && needsSessionSync()) setSessionLoadFailed(true)
          })
      },
    ),
  )

  // equals: same — 生成回复时 sync.data.message[id] 每个 token 都会变,若不做浅比较,
  // 这个 memo 每帧都吐新数组,下游 <Show>/<For>/各 memo 全部空转重算 → 闪烁。
  // 按 time.created 排序:event-reducer 的 Binary.search 按 string ID 插入,历史 session
  // 旧 ID 格式与当前 Identifier.ascending() 不兼容,新消息可能插到数组前面而非末尾。
  const userMessages = createMemo(
    (): Message[] => {
      const id = params.id
      if (!id) return EMPTY_MESSAGES
      const msgs = ((sync.data.message[id] ?? []) as Message[]).filter((message) => {
        if (message.role !== "user") return false
        const parts = sync.data.part[message.id] ?? []
        if (!parts.some((part) => part.type === "compaction")) return true
        // 手动 /compact 带 synthetic text，用于在对话流中回显；内部自动压缩没有 text，保持隐藏。
        return parts.some((part) => part.type === "text")
      })
      // 按 time.created 排序（以 id 作 tiebreaker），避免依赖 sync.data.message 底层数组顺序。
      // Binary.search 用字符串 ID 比较插入位置，旧 session 的 48-bit ID 溢出后 hex 前缀顺序
      // 错乱（'0' < 'f'），新消息被插入到数组开头，导致 lastUserMessage 取错、消息显示在顶部。
      return msgs.sort((a, b) => {
        const aTime = (a as any).time?.created ?? 0
        const bTime = (b as any).time?.created ?? 0
        if (aTime !== bTime) return aTime - bTime
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      })
    },
    EMPTY_MESSAGES,
    { equals: same },
  )

  // 消息列表按**稳定的 messageID 字符串**迭代(对齐上游 message-timeline 的 rendered):
  // <For> 用引用做 key,直接迭代 message 对象时,流式更新一旦换了对象引用就会整轮 DOM 重建,
  // 滚动容器内容塌掉再重建 → scrollTop 归零(弹回顶部)+ 闪烁。改用 id 字符串值做 key 即稳定。
  const userMessageIDs = createMemo(
    () => userMessages().map((m) => m.id),
    [] as string[],
    { equals: same },
  )

  // Sync session model when last user message changes (same as session.tsx).
  // Populates saved.session[session] so scope() returns the correct model per conversation.
  const lastUserMessage = createMemo(() => userMessages().at(-1) as UserMessage | undefined)

  createEffect(
    on(
      () => lastUserMessage()?.id,
      () => {
        const msg = lastUserMessage()
        if (!msg) return
        syncSessionModel(local, msg)
        // Sync tab key so new conversations inherit this session's model.
        if (msg.model?.providerID && msg.model?.modelID) {
          local.model.set(msg.model, { recent: true })
        }
      },
    ),
  )

  // Populate saved.session[session] from user messages immediately.
  // syncSessionModel only runs when lastUserMessage changes; this effect
  // runs on every params.id change and checks if messages are already loaded.
  createEffect(
    on(
      () => params.id,
      (id) => {
        if (!id) return
        // userMessages 已按 time.created 排序,at(-1) 即最新 user
        const lastUser = userMessages().at(-1) as UserMessage | undefined
        if (!lastUser?.model) return
        local.session.restore({
          sessionID: id,
          agent: lastUser.agent ?? "",
          model: {
            providerID: lastUser.model.providerID,
            modelID: lastUser.model.modelID,
            variant: lastUser.model.variant,
          },
        })
        // Sync tab key so new conversations inherit this session's model.
        local.model.set(
          { providerID: lastUser.model.providerID, modelID: lastUser.model.modelID },
          { recent: true },
        )
      },
    ),
  )

  // Reset draft when switching from session to new conversation.
  createEffect(
    on(
      () => ({ dir: sdk.directory, id: params.id }),
      (next, prev) => {
        if (!prev) return
        if (next.dir === prev.dir && next.id === prev.id) return
        if (prev.id && !next.id) local.session.reset()
      },
      { defer: true },
    ),
  )

  // 会话消息是否已加载:切到"未加载过的已存在会话"时 message[id] 为 undefined,
  // 期间不渲染首页空态(否则会闪一下 Octo Insight 首页),等加载完再按是否为空决定。
  // 无 id(全新/首页)视作已加载,正常显示首页空态。
  const sessionMessagesLoaded = createMemo(() => {
    const id = params.id
    return !routeParams.id || (!!id && sync.data.message[id] !== undefined)
  })

  // ── 长任务卡片聚合(spec: docs/specs/ui/task-card.md §3.3)──
  // 扫所有 assistant message 的 part,按 task_id 分组取最新状态;锚点 = 最早 part 所在 user message
  // 按 time.created 排序后遍历配对 user→assistant,否则历史 session 旧 ID 格式导致
  // Binary.search 插入顺序错乱,assistant 的 anchor userMsgID 会指向错误的 user。
  const taskCards = createMemo((): Map<string, TaskCardEntry> => {
    const id = params.id
    if (!id) return new Map()
    const raw = (sync.data.message[id] ?? []) as Message[]
    const messages = [...raw].sort((a, b) => {
      const at = (a as { time?: { created?: number } }).time?.created ?? 0
      const bt = (b as { time?: { created?: number } }).time?.created ?? 0
      if (at !== bt) return at - bt
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const items: Parameters<typeof aggregateTaskCards>[0] = []
    let lastUserMsgID = ""
    for (const msg of messages) {
      if (msg.role === "user") {
        lastUserMsgID = msg.id
        continue
      }
      if (msg.role !== "assistant" || !lastUserMsgID) continue
      const parts = sync.data.part[msg.id] ?? []
      const msgTime = (msg as { time?: { created?: number } }).time?.created ?? Date.now()
      for (const part of parts) {
        const info = readTaskInfo(part)
        if (!info) continue
        items.push({
          taskId: info.taskId,
          status: info.status,
          message: info.message,
          toolName: info.toolName,
          resultText: info.resultText,
          resourceLinks: info.resourceLinks,
          userMsgID: lastUserMsgID,
          time: msgTime,
        })
      }
    }
    return aggregateTaskCards(items)
  })

  // 按 anchor userMessageID 分组,InsightTurn 接收"挂在自己 turn 下"的卡片
  const taskCardsByAnchor = createMemo((): Map<string, TaskCardEntry[]> => {
    const out = new Map<string, TaskCardEntry[]>()
    for (const card of taskCards().values()) {
      const arr = out.get(card.anchorUserMessageID) ?? []
      arr.push(card)
      out.set(card.anchorUserMessageID, arr)
    }
    return out
  })

  const sessionStatus = createMemo((): SessionStatus => {
    const id = params.id
    if (!id) return { type: "idle" }
    return sync.data.session_status[id] ?? { type: "idle" }
  })

  // 状态变化日志：busy ↔ idle 切换观测点
  createEffect(
    on(
      sessionStatus,
      (status) => {
        octoLog("[octo:sync] status", { sessionID: params.id, type: status.type })
      },
      { defer: true },
    ),
  )

  const isBusy = createMemo(() => sessionStatus().type === "busy")

  // AI 正在工作(busy 或 retry):retry 也算"忙"——否则重试期间停止键会置灰,
  // 一旦无限重试就再也无法终止该轮、对话彻底卡死。停止/排队判定都用它。
  const isWorking = createMemo(() => {
    const t = sessionStatus().type
    return t === "busy" || t === "retry"
  })

  const contextMetrics = createMemo(() => {
    const messages = params.id ? [...(sync.data.message[params.id] ?? [])] : []
    messages.sort((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))
    return getSessionContextMetrics(messages, providers.all()).context
  })
  const [liveContextEstimate, setLiveContextEstimate] = createSignal<{
    sessionID: string; messageID: string; providerID: string; modelID: string; tokens: number; limit: number
  }>()
  onCleanup(sdk.event.listen((event) => {
    if (event.details.type === "session.compaction.estimated" && event.details.properties.sessionID === params.id) {
      setLiveContextEstimate(event.details.properties)
    }
  }))
  const compactedContextEstimate = createMemo(() => {
    const context = contextMetrics()
    if (!context || !isSuccessfulCompaction(context.message)) return
    const part = (sync.data.part[context.message.parentID] ?? []).find((item) => item.type === "compaction")
    if (!part || part.estimated_tokens === undefined || part.estimated_limit === undefined) return
    const model = local.model.current()
    const selected = model && { providerID: model.provider.id, modelID: model.id }
    const live = liveContextEstimate()
    if (live?.sessionID === params.id && isContextEstimateForMessage(live, context.message.parentID) && isContextEstimateForModel(live, selected)) return live
    if (!isContextEstimateForModel(
      resolveContextEstimateModel(
        { providerID: part.estimated_provider_id, modelID: part.estimated_model_id },
        context.message,
      ),
      selected,
    )) return
    return { tokens: part.estimated_tokens, limit: part.estimated_limit }
  })
  const contextLimit = createMemo(() =>
    [
      compactedContextEstimate()?.limit,
      local.model.current()?.limit.input,
      local.model.current()?.limit.context,
      contextMetrics()?.limit,
    ].find((limit) => typeof limit === "number" && limit > 0),
  )
  const contextTokens = createMemo(() => {
    return insightContextTokens(contextMetrics(), compactedContextEstimate())
  })
  const contextUsage = createMemo(() => {
    const limit = contextLimit()
    const tokens = contextTokens()
    return limit && tokens !== undefined ? Math.round((tokens / limit) * 100) : undefined
  })
  const [contextCommandPending, setContextCommandPending] = createSignal(false)
  const [abortPending, setAbortPending] = createSignal(false)
  const sessionSettling = createMemo(() => contextCommandPending() || abortPending())
  const contextCompactionDisabled = createMemo(() => isWorking() || sessionSettling())

  async function compactContext(sessionID: string, command: "compact" | "summarize" = "compact") {
    const request = local.model.request()
    if (sessionID !== params.id || contextCompactionDisabled()) return

    const finish = beginInsightOperation("context-compact", { sessionId: sessionID, command })
    const runtimeSession = isRuntimeSession(sync.session.get(sessionID))
    setContextCommandPending(true)
    try {
      const result = await sdk.client.session.command({
        sessionID,
        command,
        arguments: "",
        agent: sync.session.get(sessionID)?.agent ?? INSIGHT_AGENT,
        ...getCommandRequest(request),
      })
      const info = result.data?.info
      if (info && isSuccessfulCompaction(info)) {
        finish("success")
        showOctoToast({ title: language.t("toast.insight.compact.done") })
        return
      }
      const error = info?.error ?? result.error
      // DSH 的 /compact 由 session/query 受理并返回 { kind: "command" }，
      // 不会像 in-tree 那样带回 info.summary；请求被受理即算提交成功。
      if (runtimeSession && !error && info === undefined) {
        finish("success")
        showOctoToast({ title: language.t("toast.insight.compact.submitted") })
        return
      }
      finish(isMessageAbortedError(error) ? "cancelled" : "failure", { reason: "command-result" })
      showOctoToast({
        title: language.t("toast.insight.compact.failed"),
        description: contextCommandErrorMessage(error) ?? language.t("toast.insight.tryAgain"),
        variant: "error",
      })
    } catch (error) {
      finish(isMessageAbortedError(error) ? "cancelled" : "failure", { reason: "command-request" })
      console.error(`[InsightPage] command /${command} failed`, error)
      showOctoToast({
        title: language.t("toast.insight.compact.failed"),
        description: sessionErrorMessage(error, language.t("toast.insight.tryAgain")),
        variant: "error",
      })
    } finally {
      setContextCommandPending(false)
    }
  }

  function confirmCompactContext() {
    const sessionID = params.id
    if (!sessionID || contextCompactionDisabled()) return
    dialog.show(() => (
      <Dialog title="压缩上下文" fit class="delete-dialog">
        <div class="flex flex-col gap-4">
          <span class="text-14-regular text-text-strong">当前上下文将压缩为摘要，以释放更多上下文空间。是否继续？</span>
          <div class="flex justify-end gap-2">
            <Button variant="ghost" size="large" class="delete-dialog-btn" onClick={() => dialog.close()}>取消</Button>
            <Button variant="primary" size="large" class="delete-dialog-btn delete-dialog-btn-primary" onClick={() => {
              dialog.close()
              void compactContext(sessionID)
            }}>确认压缩</Button>
          </div>
        </div>
      </Dialog>
    ))
  }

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

  const insightSlashCommands = createMemo<InsightSlashCommand[]>(() => {
    const list: InsightSlashCommand[] = [
      {
        trigger: "goal",
        title: language.t("prompt.slash.goal.title"),
        description: language.t("prompt.slash.goal.description"),
      },
      {
        trigger: "plan",
        title: language.t("prompt.slash.plan.title"),
        description: language.t("prompt.slash.plan.description"),
      },
      {
        trigger: "compact",
        title: language.t("prompt.slash.compact.title"),
        description: language.t("prompt.slash.compact.description"),
        execute: true,
      },
      // C02: no workflow tool in the session, no /workflow entry.
      ...(workflowEntryAvailable()
        ? [
            {
              trigger: "workflow",
              title: language.t("prompt.workflow.title"),
              description: language.t("prompt.workflow.description"),
              execute: true,
            },
          ]
        : []),
    ]
    const builtin = new Set(["goal", "plan", "compact", "workflow"])
    for (const command of sync.data.command ?? []) {
      // 技能改走 @ 引用，`/` 菜单只保留 MCP 命令；内置命令由下方产品内置项提供。
      if (command.source !== "mcp" || builtin.has(command.name)) continue
      list.push({
        trigger: command.name,
        title: command.name,
        description: command.description,
        sourceLabel: language.t("prompt.plugins.tools.sourceUnknown"),
      })
    }
    const known = new Set(list.map((item) => item.trigger))
    for (const command of dshCommands() ?? []) {
      if (known.has(command.name)) continue
      known.add(command.name)
      list.push({
        trigger: command.name,
        title: command.name,
        description: command.description,
        ...(command.input?.hint === undefined ? {} : { hint: command.input.hint }),
        sourceLabel: language.t("prompt.plugins.tools.sourceUnknown"),
      })
    }
    return list
  })

  function handleSlashExecute(trigger: string) {
    if (trigger === "workflow") {
      if (!workflowEntryAvailable()) return
      toggleWorkflowIntent()
      return
    }
    if (trigger !== "compact") return
    const sessionID = params.id
    if (!sessionID) {
      showToast({ title: language.t("toast.insight.noCompactSession") })
      return
    }
    if (contextCompactionDisabled()) {
      showOctoToast({
        title: language.t("toast.insight.compactUnavailable.title"),
        description: language.t("toast.insight.compactUnavailable.description"),
      })
      return
    }
    void compactContext(sessionID)
  }

  async function executeInsightCommand(
    sessionID: string,
    command: string,
    args: string,
    parts?: Array<TextPartInput | FilePartInput>,
  ): Promise<SessionCommandOutcome> {
    const request = local.model.request()
    const verifiable = ["plan", "goal", "permission"].includes(command)
    const settleAmbiguous = async (): Promise<SessionCommandOutcome> => {
      if (!verifiable) {
        showOctoToast({
          title: language.t("toast.insight.command.pending", { command }),
          description: language.t("toast.insight.command.pending.description"),
          variant: "warn",
        })
        return "unknown"
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      const state = await verifyCommandState(
        { sessionID, command, arguments: args },
        {
          plan: async (id) =>
            projectionUnit<{ active?: boolean }>(await composition.projection(id, "plan"), "plan"),
          goal: (id) => composition.goal(id),
          permissions: async (id) =>
            projectionUnit<{ currentValue?: string }>(
              await composition.projection(id, "permissions"),
              "permissions",
            ),
        },
      )
      if (state === "accepted") {
        showOctoToast({ title: language.t("toast.insight.command.applied", { command }) })
        return "accepted"
      }
      showOctoToast({
        title: language.t("toast.insight.command.pending", { command }),
        description: language.t("toast.insight.command.pending.description"),
        variant: "warn",
      })
      return "unknown"
    }

    setContextCommandPending(true)
    try {
      const call = sdk.client.session.command({
        sessionID,
        command,
        arguments: args,
        agent: sync.session.get(sessionID)?.agent ?? INSIGHT_AGENT,
        model: request.model ? `${request.model.providerID}/${request.model.modelID}` : undefined,
        variant: request.variant,
        ...(parts && parts.length > 0 ? { parts } : {}),
      })
      const result = verifiable
        ? await Promise.race([
            call,
            new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 12_000)),
          ])
        : await call
      if (result === "timeout") return await settleAmbiguous()
      const interpretation = interpretSessionCommandResult(result)
      if (interpretation.outcome === "rejected") {
        showOctoToast({
          title: language.t("toast.insight.command.failed", { command }),
          description: interpretation.error ?? language.t("toast.insight.tryAgain"),
          variant: "error",
        })
        return "rejected"
      }
      if (interpretation.outcome === "unknown") return await settleAmbiguous()
      return "accepted"
    } catch (error) {
      console.error(`[InsightPage] command /${command} failed`, error)
      return await settleAmbiguous()
    } finally {
      setContextCommandPending(false)
    }
  }

  /**
   * M15 T2.2: a plugin/native command is only a command when the current
   * session's loaded command list says so. Unknown slash text and inline text
   * remain ordinary messages; no name-based guessing.
   */
  function parseHostSlashCommand(raw: string) {
    const match = raw.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/)
    if (!match) return undefined
    const name = match[1]!
    const known = (sync.data.command ?? []).some((command) => command.name === name && command.source === "command")
    if (!known) return undefined
    return { name, args: (match[2] ?? "").trim() }
  }

  // busy → idle 时:把刚结束的最新 assistant 消息原始内容完整 dump 到 console。
  // 内网无法抓 SSE network 时,把这条 console 粘到外网即可定位"LLM 究竟返回了什么"。
  createEffect(on(isBusy, (busy, prev) => {
    if (busy || !prev) return  // 只在 idle 切换那一刻打,不在初始 idle 打
    const sid = params.id
    if (!sid) return
    const messages = (sync.data.message[sid] ?? []) as Message[]
    let lastAssistant: Message | undefined
    let lastAssistantTime = -1
    for (const m of messages) {
      if (m.role !== "assistant") continue
      const t = (m as { time?: { created?: number } }).time?.created ?? 0
      if (t >= lastAssistantTime) {
        lastAssistantTime = t
        lastAssistant = m
      }
    }
    if (!lastAssistant) return
    const parts = (sync.data.part[lastAssistant.id] ?? []) as Part[]

    const textParts = parts.filter((p) => p.type === "text") as Array<Part & { text?: string }>
    const toolParts = parts.filter((p) => p.type === "tool") as Array<
      Part & { tool?: string; state?: { status?: string; output?: string; metadata?: unknown; input?: unknown } }
    >

    octoLogLazy(() => ["[octo:assistant] turn-complete", {
      sessionID: sid,
      msgID: lastAssistant.id,
      partsCount: parts.length,
      textPartsCount: textParts.length,
      toolPartsCount: toolParts.length,
      toolNames: toolParts.map((p) => p.tool),
    }])

    // 每个 text part 单独打,完整内容(不截断)
    for (let i = 0; i < textParts.length; i++) {
      const p = textParts[i]
      octoLog("[octo:assistant] text-part-detail", {
        msgID: lastAssistant.id,
        partIdx: i,
        partID: p.id,
        textLen: typeof p.text === "string" ? p.text.length : 0,
        text: p.text,
      })
    }

    // 每个 tool part 单独打,含完整 state(output JSON + metadata + status)
    for (let i = 0; i < toolParts.length; i++) {
      const p = toolParts[i]
      const state = p.state ?? {}
      let parsedOutput: unknown
      try {
        parsedOutput = typeof state.output === "string" ? JSON.parse(state.output) : state.output
      } catch {
        parsedOutput = state.output  // 非 JSON,保持原样
      }
      octoLog("[octo:assistant] tool-part-detail", {
        msgID: lastAssistant.id,
        partIdx: i,
        partID: p.id,
        toolName: p.tool,
        status: state.status,
        metadata: state.metadata,
        outputRaw: state.output,
        outputParsed: parsedOutput,
      })
    }

    // SPEC-INS-017 §5:本地解析失败埋点(extract_document 按失败原因分布,本地线缺口输入)
    // 渐进式披露:工具经 execute_tool 执行时 part 记外层形态,按内层工具名解包后匹配
    for (const p of toolParts) {
      const tool = unwrapMetaTool(p.tool ?? "", p.state?.input)?.tool ?? p.tool
      if (!tool || !(tool === "extract_document" || tool.endsWith("_extract_document"))) continue
      const meta = (p.state?.metadata ?? {}) as { error?: string; chars?: number }
      const reason = meta.error ?? (meta.chars === 0 ? "empty-text" : undefined)
      if (reason) {
        tracker.interaction({ module: "insight", name: "extract-failure", extend: JSON.stringify({ reason }) })
      }
    }

    // SPEC-INS-017 §5:chip turn 工具调用结果对账(是否调用/成败;「args 是否被插件矫正」在
    // server 端 [octo:inject] chip-declaration 日志,前端拿不到,两处合看)
    if (pendingChipResult) {
      const pending = pendingChipResult
      pendingChipResult = null
      const uIdx = messages.findIndex((m) => m.id === pending.messageID)
      if (uIdx >= 0) {
        const states: string[] = []
        for (let i = uIdx + 1; i < messages.length; i++) {
          const m = messages[i]
          if (m.role === "user") break
          if (m.role !== "assistant") continue
          const mParts = (sync.data.part[m.id] ?? []) as Array<Part & { tool?: string; state?: { status?: string } }>
          for (const p of mParts) {
            if (p.type !== "tool") continue
            // 渐进式披露:MCP 工具经 execute_tool 执行,part 记外层形态,解包后与 toolKey 对账
            const tool = unwrapMetaTool(p.tool ?? "", (p.state as { input?: unknown } | undefined)?.input)?.tool ?? p.tool
            if (tool === pending.toolKey) states.push(p.state?.status ?? "unknown")
          }
        }
        const called = states.length > 0
        // not-called 不一定是失败:调用与否归模型判断(可能在向用户要材料/确认分桶/回应别的意图),
        // 埋点原样上报,命中率结论交给内网评测(结合用户是否复述"你调一下"看)。激活态不做任何自动清除。
        const status = states.includes("error") ? "error" : called ? "completed" : "not-called"
        octoLog("[octo:chip] chip-result", { functionId: pending.functionId, toolKey: pending.toolKey, called, status })
        tracker.interaction({
          module: "insight",
          name: "mcp-chip-result",
          extend: JSON.stringify({ functionId: pending.functionId, called, status }),
        })
      }
    }
  }, { defer: true }))

  const [prompt, setPrompt] = createSignal("")
  type InsightPromptDoc = Exclude<Parameters<InsightEditorRef["replaceDoc"]>[0], undefined>
  const promptStorageKey = (sessionId: string | undefined) => PROMPT_KEY_PREFIX + (sessionId ?? "__draft__")
  function loadPromptDoc(sessionId: string | undefined) {
    const raw = localStorage.getItem(promptStorageKey(sessionId))
    if (!raw) return undefined
    try {
      const parsed = JSON.parse(raw) as { doc?: unknown }
      if (!parsed.doc || typeof parsed.doc !== "object") return undefined
      const doc = parsed.doc as { type?: unknown; content?: unknown }
      if (doc.type !== "doc" || !Array.isArray(doc.content)) return undefined
      return parsed.doc as InsightPromptDoc
    } catch {
      return undefined
    }
  }
  function savePromptDoc(sessionId: string | undefined, doc: InsightPromptDoc) {
    localStorage.setItem(promptStorageKey(sessionId), JSON.stringify({ v: 1, doc }))
  }
  const promptPersistence = createPromptPersistence(savePromptDoc)
  onMount(() => {
    const flushWhenHidden = () => { if (document.hidden) promptPersistence.flush() }
    window.addEventListener("pagehide", promptPersistence.flush)
    document.addEventListener("visibilitychange", flushWhenHidden)
    onCleanup(() => {
      window.removeEventListener("pagehide", promptPersistence.flush)
      document.removeEventListener("visibilitychange", flushWhenHidden)
    })
  })
  onCleanup(promptPersistence.flush)
  const [promptDoc, setPromptDoc] = createSignal<InsightPromptDoc | undefined>(loadPromptDoc(params.id))
  let currentSessionIdForPrompt = params.id
  function handleComposerContentChange(doc: InsightPromptDoc, text: string) {
    setPromptDoc(doc)
    setPrompt(text)
    promptPersistence.schedule(currentSessionIdForPrompt, doc)
  }
  // MCP「研究工具」chip 选择(SPEC-INS-017):非空 = 解析模式开启——若模型发起 MCP 业务调用,
  // 只能是所选工具(范围限制);是否调用由模型按用户消息判断。纯常驻:只有手动 × 才取消,
  // 无任何自动清除副作用(重复提交由模板判断规则 + 查询仪式防,非客户端状态机)。
  const [mcpSelection, setMcpSelection] = createSignal<McpSelection | null>(null)
  // chip turn 结果对账记录:chip 发送后记 user messageID,busy→idle 时对账工具调用结果(spec §5 埋点)。
  let pendingChipResult: { messageID: string; functionId: string; toolKey: string } | null = null
  // queue:busy 期间用户继续发送,先入队,idle 后按 FIFO 逐条自动 flush(SPEC-INS-007 §3.3.3)
  // 多容量:入队 push 追加(不再覆盖);abort 只停止当前轮,排队消息保留。
  // 存储提到模块级(utils/send-queue):按 sessionID 分桶,跨 session 且跨顶层 tab
  // (chat/design/insight)切换常驻——insight 页切走 tab 会卸载,组件内 signal 会被销毁
  // 导致排队丢失;天然隔离,A 的排队不会错发到 B(SPEC-INS-007 §3.3.5)。
  // 当前所视 session 的队列(空 id 视为空队列)
  const queue = createMemo(() => sessionQueue(params.id))
  const [steeringQueue, setSteeringQueue] = createSignal(false)
  const [pendingTeamEnabled, setPendingTeamEnabled] = createSignal(false)
  createEffect(on(() => params.id, (id) => {
    if (id) setPendingTeamEnabled(false)
  }, { defer: true }))
  const setQueueFor = updateSessionQueue
  const [attachments, setAttachments] = createSignal<Attachment[]>([])
  const [pluginToolSelection, setPluginToolSelection] = createSignal<PluginToolSelection | null>(null)
  const [workflowIntent, setWorkflowIntent] = createSignal<WorkflowIntent | null>(null)

  function toggleWorkflowIntent() {
    if (!workflowEntryAvailable()) return
    setWorkflowIntent((current) => (current ? null : { mode: "foreground" }))
  }

  function toggleWorkflowMode() {
    setWorkflowIntent((current) =>
      current ? { mode: current.mode === "foreground" ? "background" : "foreground" } : current,
    )
  }

  /** The intent the composer may actually send; unavailable means "no intent". */
  const activeWorkflowIntent = () => (workflowEntryAvailable() ? workflowIntent() : null)

  createEffect(() => {
    if (!workflowEntryAvailable() && workflowIntent() !== null) setWorkflowIntent(null)
  })
  const [isDragOver, setIsDragOver] = createSignal(false)
  // 首次带附件发送会 createAndNavigate 改 params.id,触发下方 session 切换 effect 清空附件草稿。
  // 但首次发送的这批附件要留给 doSendPrompt consume,不能被 effect 抢清 → 用此 flag 标记
  // "发送导致的导航",effect 消费一次后跳过清空(其余新建/切换 session 正常清)。
  let sendingNavigation = false

  // ── 三列布局(对齐 Design make-layout)──────────────────────────
  // 中栏(会话)/右栏(文件管理)按 cRatio 比例分,默认 0.5;最小宽 360/500;持久化为比例(非像素)。
  const CENTER_MIN = 360
  const RIGHT_MIN = 500
  const CRATIO_DEFAULT = 0.5
  const CRATIO_KEY = "octo:insight:split-ratio"

  function loadCRatio(): number {
    try {
      const n = parseFloat(localStorage.getItem(CRATIO_KEY) ?? "")
      if (!isNaN(n) && n >= 0.05 && n <= 0.95) return n
    } catch { /* ignore */ }
    return CRATIO_DEFAULT
  }
  const [cRatio, setCRatioRaw] = createSignal(loadCRatio())

  // cRatio 钳制 + 持久化(镜像 make-layout.setCRatio):保证中栏≥CENTER_MIN、右栏≥RIGHT_MIN。
  // free 由调用方(handleDividerPointerDown 的 onMove)按实测 rect.width 传入,与 ratio 分母同源;
  // 不在此处用 windowW()−sidebarW() 推算,避免引用下方才声明的信号(TDZ)且两源不一致。
  const setCRatio = (r: number, free: number) => {
    let lo = 0.05
    let hi = 0.95
    if (free > 0) {
      lo = Math.max(lo, CENTER_MIN / free)
      hi = Math.min(hi, (free - RIGHT_MIN) / free)
    }
    if (lo > hi) lo = hi = CRATIO_DEFAULT
    const clamped = Math.max(lo, Math.min(hi, r))
    setCRatioRaw(clamped)
    try { localStorage.setItem(CRATIO_KEY, String(clamped)) } catch { /* ignore */ }
  }

  let gridEl: HTMLDivElement | undefined
  // 分隔线拖拽:按"指针 X / 容器宽"换算成 cRatio(对齐 make.handleDividerMouseDown)。
  function handleDividerPointerDown(e: PointerEvent) {
    e.preventDefault()
    if (!gridEl) return
    const rect = gridEl.getBoundingClientRect()
    const free = rect.width
    if (free <= 0) return
    const target = e.currentTarget as HTMLElement
    // pointer capture:确保 pointermove / pointerup 即使光标移出 webview 也照常派发到本元素,
    // 避免 mouseup 丢失导致 body 样式(userSelect/cursor/overflow) stuck
    target.setPointerCapture(e.pointerId)
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    document.body.style.overflow = "hidden"
    const onMove = (ev: PointerEvent) => setCRatio((ev.clientX - rect.left) / free, free)
    const cleanup = () => {
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      document.body.style.overflow = ""
      target.removeEventListener("pointermove", onMove)
      target.removeEventListener("pointerup", cleanup)
      target.removeEventListener("pointercancel", cleanup)
      try { target.releasePointerCapture(e.pointerId) } catch { /* noop */ }
    }
    target.addEventListener("pointermove", onMove)
    target.addEventListener("pointerup", cleanup)
    target.addEventListener("pointercancel", cleanup)
  }

  const tabStore = createTabStore()

  // SPEC-INS-014 §10:tabs/files 页面级切换,默认 files——进入会话就有"文件管理"可看,
  // 不必等第一个产物 tab 打开(Make 模块同款默认)。
  const [resultViewMode, setResultViewMode] = createSignal<"tabs" | "files">("files")
  const [fileDropDivider, setFileDropDivider] = createSignal<HTMLDivElement>()

  // 文件管理表格外部刷新触发:对话上传文件落地会话目录(insight/<sid>/uploads/)后递增,
  // 驱动 ResultViewer → InsightFileManager 的 refreshKey effect 重拉文件列表(对齐 make 模块的 filesRefreshKey)。
  const [filesRefreshKey, setFilesRefreshKey] = createSignal(0)

  // working → idle(agent 一轮真正结束,含 retry 重试):刷新文件视图。对齐 make 模块
  // index.tsx turn-end 的 filesRefreshKey bump —— make 用 effectiveBusy(type !== "idle")的落沿,
  // 此处 isWorking(busy || retry)与「非 idle」等价(SessionStatus 只有 idle/busy/retry 三态)。
  // 模型常直接用 bash 在 outputs/ 里产文件(如 `python -c "open('a.txt','w')..."`),这条通道不经过
  // 任务 OutputCard 的 materializeUriCardToOutputs 兑现(那只在 card.source === "uri" 时 bump refreshKey,
  // 见下方 effect),所以面板不会自动重拉、看不到刚落的文件。在回合结束统一刷一次,覆盖所有产文件的
  // 工具(bash / write / edit),不漏不重(幂等 fetch,无文件即空列)。用 isWorking 而非 isBusy:
  // busy → retry 是同一轮内的重试,不是一轮结束;用 isBusy 会在 retry 中途多刷一次。
  // 从工作中的会话切到空闲会话时，新会话挂载文件管理器已刷新一次。
  createEffect(on([activeSessionID, isWorking], ([id, working], prev) => {
    if (!prev || id !== prev[0] || working || !prev[1]) return
    setFilesRefreshKey((k) => k + 1)
  }))

  // ── @ 引用面板(SPEC-INS-023,方案 B:ProseMirror 行内胶囊)────────────────
  // 已选引用(技能 / 文件):由编辑器 syncPlugin 从 doc 中的 mention 节点派生,发送时拆桶注入;发送后随清空。
  const [mentionSelections, setMentionSelections] = createSignal<MentionSelection[]>([])
  // 两处输入框各持一个编辑器引用(welcome 态 / 对话态,同一时刻只挂载一个);发送后清空、排队回填走它。
  let pmRefWelcome: InsightEditorRef | undefined
  let pmRefConv: InsightEditorRef | undefined
  /** 清空当前输入框(两个 ref 都调,未挂载/已销毁的被 isConnected 守卫跳过) */
  function clearComposers() {
    pmRefWelcome?.clear()
    pmRefConv?.clear()
    setPrompt("")
  }
  /** 覆盖回填输入框(排队项回填):文本 + 引用一起还原,@名 重新变回胶囊 */
  function setComposerContent(text: string, mentions: MentionAttrs[]) {
    pmRefWelcome?.setContent(text, mentions)
    pmRefConv?.setContent(text, mentions)
  }
  /** 聚焦当前输入框(模型选择器关闭等场景回焦) */
  function focusComposer() {
    requestAnimationFrame(() => {
      pmRefWelcome?.focus()
      pmRefConv?.focus()
    })
  }
  // 语音听写(与 design 页同一套组件;转写文本插入当前存活编辑器,页面各自实例、数据隔离)
  const voice = createVoiceInput({
    getTarget: () => (pmRefWelcome?.isAlive() ? pmRefWelcome : pmRefConv?.isAlive() ? pmRefConv : undefined),
  })
  // 切换 session 时停止上一个 session 的听写,避免语音文本落进新会话输入框
  createEffect(on(() => params.id, () => {
    voice.stop()
  }))
  // 技能面板数据:平台(octo_insight)+ 自定义(common),挂载时预加载以支持新建会话自动注入。
  const [insightSkills, setInsightSkills] = createSignal<{ platform: MentionSkill[]; custom: MentionSkill[] }>({
    platform: [],
    custom: [],
  })
  let skillsLoaded = false
  const [autoInjectMentions, setAutoInjectMentions] = createSignal<MentionSelection[]>([])
  onMount(() => void loadInsightSkills())
  // 加载态单独暴露:首次 @ 唤起时列表还没到,面板要显示「正在加载」而不是「暂无技能」(后者是错误陈述)
  const [skillsLoading, setSkillsLoading] = createSignal(false)
  async function loadInsightSkills() {
    if (skillsLoaded) return
    skillsLoaded = true
    setSkillsLoading(true)
    try {
      const api = (window as unknown as { api?: { getSkillConfig?: () => Promise<SkillConfig> } }).api
      const [platform, custom, config] = await Promise.all([
        loadSkillsFromPanel("octo_insight"),
        loadSkillsFromPanel("common"),
        api?.getSkillConfig?.(),
      ])
      setInsightSkills({ platform, custom })
      setAutoInjectMentions((config?.panel?.octo_insight ?? [])
        .filter(s => s.autoInject === true && s.enable !== false)
        .map(s => ({ type: "skill", name: s.label, label: lookupDisplayName(config?.skill, s.label) ?? s.label })))
    } catch (err) {
      skillsLoaded = false
      console.error("[octo:mention] load skills failed", err)
    } finally {
      setSkillsLoading(false)
    }
  }

  const mentionFiles = createMentionFiles(() => ({
    sessionId: params.id,
    url: sdk.url,
    directory: sdk.directory,
    refreshKey: filesRefreshKey(),
  }))

  // 打点:面板首次唤起 / 选中一项(编辑器内部触发回调,transition 判据在编辑器里)
  function trackMentionOpen() {
    tracker.interaction({ module: "insight", name: "mention-open" })
  }
  function trackMentionSelect(sel: MentionSelection) {
    tracker.interaction({ module: "insight", name: "mention-select", extend: JSON.stringify({ type: sel.type }) })
  }

  // ── 任务面板按需弹出 + 过渡动画 (SPEC-INS-009;v2 常驻可见改动见 SPEC-INS-014 §10) ────
  // panelCollapsed:用户手动收起(保留 tab,仅隐藏容器);与"无产物"区分两种收起来源。
  // panelInline = 有会话 且 未手动收起 且 未响应式收起(v2:不再要求 tabs.length>0——文件管理常驻,
  // 进入会话就有内容可看,不必等第一个产物 tab 打开)。无会话时聊天居中铺满。
  const [panelCollapsed, setPanelCollapsed] = createSignal(false)

  // ── 三列响应式(对齐 Design make-layout)──────────────────────────
  // 全部断点动态(随侧栏拖拽自适应),不用固定 media-query 数值:
  //   1) 右栏收起:窗口宽 ≤ 侧栏宽 + 360 + 500 → 右栏转抽屉,顶栏按钮唤出;
  //   2) 侧栏收起:窗口宽 ≤ 侧栏宽 + 360 → 侧栏转抽屉,汉堡唤出。
  const [sidebarOverlayOpen, setSidebarOverlayOpen] = createSignal(false)
  const [panelOverlayOpen, setPanelOverlayOpen] = createSignal(false)

  const [sidebarW, setSidebarW] = createSignal(initialSidebarWidth())
  const [windowW, setWindowW] = createSignal(typeof window !== "undefined" ? window.innerWidth : 1920)
  onMount(() => {
    let raf = 0
    const update = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setWindowW((prev) => (prev !== window.innerWidth ? window.innerWidth : prev)))
    }
    update()
    window.addEventListener("resize", update)
    onCleanup(() => { cancelAnimationFrame(raf); window.removeEventListener("resize", update) })
  })

  // 侧栏收起(对齐 make-layout.leftCollapsed)
  const sidebarCollapsed = createMemo(() => windowW() > 0 && windowW() <= sidebarW() + CENTER_MIN)
  // 右栏收起(对齐 make-layout.rightCollapsed)
  const rightCollapsed = createMemo(() => windowW() > 0 && windowW() <= sidebarW() + CENTER_MIN + RIGHT_MIN)
  createEffect(on(rightCollapsed, (c) => { if (!c) setPanelOverlayOpen(false) }))
  createEffect(on(sidebarCollapsed, (hidden) => { if (!hidden) setSidebarOverlayOpen(false) }))

  // 导航切换会话时关闭两个抽屉
  createEffect(on(() => params.id, () => { setSidebarOverlayOpen(false); setPanelOverlayOpen(false) }))

  // 中栏宽度(像素,用于分隔线定位;镜像 make-layout.centerW)。
  // freeW = 中栏+右栏可用宽(= 窗口 − 侧栏;侧栏收起时取满窗)。
  // 前提:page-area 实测宽 == windowW − sidebarW(外层只有纵向 titlebar,无横向壳/padding)。
  //   分隔线 left=centerW()(推算)定位在实测 gridEl——一旦外层加横向壳/padding 或复用本布局,
  //   推算值会偏离实测,需改回 ResizeObserver 实测 page-area 宽。
  const freeW = createMemo(() => sidebarCollapsed() ? windowW() : Math.max(0, windowW() - sidebarW()))
  const centerW = createMemo(() => {
    const f = freeW()
    // 右栏不 inline(收起/手动隐藏)时,中栏撑满
    if (rightCollapsed() || panelCollapsed()) return f
    const cIdeal = cRatio() * f
    if (cIdeal < CENTER_MIN) return CENTER_MIN
    if (f - cIdeal < RIGHT_MIN) return f - RIGHT_MIN
    return cIdeal
  })

  // 右栏 inline 可见:有会话 且 未手动收起 且 未响应式收起
  const panelInline = createMemo(() => !!params.id && !panelCollapsed() && !rightCollapsed())

  // 两个抽屉互斥:同时被唤起时开一个自动关另一个,避免透明点击层跨容器叠加
  const toggleSidebarDrawer = () => { setPanelOverlayOpen(false); setSidebarOverlayOpen((v) => !v) }
  const togglePanelDrawer = () => { setSidebarOverlayOpen(false); setPanelOverlayOpen((v) => !v) }

  function toggleFilesPanel() {
    if (rightCollapsed()) {
      togglePanelDrawer()
      trackInsight("toggle-right-panel", { action: panelOverlayOpen() ? "open" : "close" })
      return
    }
    setPanelCollapsed((v) => !v)
    trackInsight("toggle-right-panel", { action: panelCollapsed() ? "close" : "open" })
  }

  // 面板挂载/聊天宽度直接跟 panelInline(无过渡动画,鲁棒性优先,状态无从 desync)。

  /** 打开/激活产物时统一清掉手动收起态,确保面板滑入(即便之前被收起) */
  function revealPanel() {
    if (panelCollapsed()) setPanelCollapsed(false)
    // 窄屏收起态(面板不 inline)下打开产物 → 唤起右侧抽屉,避免"点了卡片没反应"的不可用
    if (rightCollapsed()) { setSidebarOverlayOpen(false); setPanelOverlayOpen(true) }
  }

  // 打开产物 tab 后统一切到 tabs 视图并展开面板。viewMode 默认停在「文件管理」(files),
  // 若只 revealPanel 不切 viewMode,tab 虽已加入却不显示——用户点对话产物卡片后仍停在文件管理
  // 空态、看不到内容(SPEC-INS-014 §10 引入 viewMode 后的回归)。凡"打开+激活 tab"都走这里。
  function focusResultTabs() {
    setResultViewMode("tabs")
    revealPanel()
  }

  // SPEC-INS-014 §10:文件管理面板里点文件 → 复用 tabStore.openTab 的 (filePath,type) 去重逻辑
  // (重复打开同一文件只会激活已有 tab),再切回 tabs 视图、确保面板展开可见。
  function openFileFromManager(file: InsightFileEntry) {
    // resolveOutputType 已将 png/jpg/gif/svg 等映射到 "image"(走 ImageRenderer),
    // psd/ai/sketch/fig 等不可浏览器渲染的归 "file"(走 FileFallback),其余分流到 file/code。
    // 与对话入口卡走的是**同一个函数**(§4.2)——两个入口结论一致,tab 才去得掉重。
    const type = resolveOutputType(file.name)
    // fileName / mimeType 必须带上:FileFallback 的类型图标按这两者派生(fileTypeIconUrl),
    // 缺失会让 xlsx/docx 等一律落到「其他」兜底图标(title 只用于标签页文案,不参与图标)。
    const mime = mimeForName(file.name)
    tabStore.openTab({
      id: crypto.randomUUID(),
      title: file.name,
      type,
      source: "path",
      filePath: file.path,
      fileName: file.name,
      mimeType: mime,
      size: file.size,
      createdAt: new Date(),
    })
    focusResultTabs()
  }

  /** 点击会话区附件 → 右侧 ResultViewer 预览(对齐 Design 页 handleOpenLocalFile)。
   *  URL → html tab;本地文件 → resolveOutputType 推断类型,走 path source 读盘。 */
  function referenceMember(member: { sessionID: string; name: string; path: string }) {
    const ref = pmRefWelcome?.isAlive() ? pmRefWelcome : pmRefConv
    if (!ref) return
    ref.insertText(`@${member.path || member.name} (member: ${member.sessionID}) `)
    ref.focus()
  }

  /**
   * C11: the host cannot retry a failed subtask on its own, so the alternative
   * is a ready-made instruction the user can review and send.
   */
  function redeliverMember(member: { sessionID: string; name: string; path: string }) {
    const ref = pmRefWelcome?.isAlive() ? pmRefWelcome : pmRefConv
    if (!ref) return
    ref.insertText(
      `只重新派发失败的子任务 @${member.path || member.name} (member: ${member.sessionID})；已成功的成果不要重跑，汇总沿用现有结果。`,
    )
    ref.focus()
  }

  function handleOpenLocalFile(filePath: string) {
    if (/^https?:\/\//i.test(filePath)) {
      handleOpenResult({
        id: `local-file-${filePath.replace(/[/\\:?#&=]/g, "-")}`,
        title: filePath,
        type: "html",
        source: "uri",
        uri: filePath,
        content: "",
        createdAt: new Date(),
        fromAttachment: true,
      })
      return
    }

    const normalizedPath = filePath.replace(/\\/g, "/")
    const isAbsolute = /^([A-Za-z]:[/\\]|\/)/.test(filePath)
    const dir = projectDir()
    if (!isAbsolute && !dir) return
    let absolutePath = normalizedPath
    if (!isAbsolute && dir) {
      const normalizedDir = dir.replace(/\\/g, "/")
      absolutePath = (normalizedDir.endsWith("/") || normalizedPath.startsWith("/"))
        ? normalizedDir + normalizedPath
        : normalizedDir + "/" + normalizedPath
      absolutePath = absolutePath.replace(/\/+/g, "/")
    }
    const fileName = filePath.split(/[/\\]/).pop() ?? filePath
    // 可渲染类型(html/markdown/json/code/image)+ 媒体(video/audio/pdf)→ 右侧预览;
    // office/二进制等不可预览 → 遮罩层下载弹窗
    if (!isPreviewableMedia(fileName)) {
      dialog.show(() => (
        <DialogPreviewUnavailable
          filename={fileName}
          filePath={absolutePath}
          sdkUrl={sdk.url}
          sdkDirectory={sdk.directory || ""}
        />
      ))
      tracker.interaction({ module: "insight", name: "preview-local-file", extend: JSON.stringify({ type: "unavailable", ext: filePath.split('.').pop() }) })
      return
    }
    handleOpenResult({
      id: `local-file-${absolutePath.replace(/[/\\:]/g, "-")}`,
      title: fileName,
      type: resolveOutputType(fileName),
      source: "path",
      filePath: absolutePath,
      fileName,
      mimeType: mimeForName(fileName),
      content: "",
      createdAt: new Date(),
      fromAttachment: true,
    })
  }

  // SPEC-INS-014 §10.1:文件管理面板操作回调(对齐 Design)。
  /** 添加至会话区:作为已就绪附件加入输入区。图片与非图片同链路(2026-09 去 S3):已落盘、有 path
   *  → done;发送时图片产 FilePart{url:file://…}(服务端读盘转 base64)、非图片进 [附件] 清单。
   *  超限图片(>1MB)不能直接挂原图路径——vision FilePart 受 1MB 硬限制必失败;与 addAttachments
   *  同口径改走自动压缩(对齐 design 页 2026-11 修复),不再「图片过大」一拒了之。 */
  function addInsightFileToSession(file: InsightFile) {
    if (attachments().some((a) => a.path === file.path)) {
      showToast({ title: language.t("toast.insight.attached"), description: file.name })
      return
    }
    if (maxAttachments()) {
      showToast({
        title: language.t("toast.insight.attachmentLimit.title"),
        description: language.t("toast.insight.attachmentLimit.description", { count: MAX_ATTACHMENTS }),
      })
      return
    }
    if (isImageFile(file.name) && file.size > INSIGHT_IMAGE_MAX) {
      void addOversizedInsightImageToSession(file)
      return
    }
    const id = crypto.randomUUID()
    // 图片给 local:// 缩略图(附件条 FileTypeIcon 有 previewUrl 时渲染缩略图);非图片走类型图标。
    setAttachments((prev) => [...prev, {
      id,
      filename: file.name,
      mime: file.mime || imageMimeFor(file.name),
      size: file.size,
      status: "done",
      path: file.path,
      ...(file.kind === "image" ? { previewUrl: pathToLocalUrl(file.path) } : {}),
    }])
    showToast({ title: language.t("toast.insight.attachmentAdded"), description: file.name, variant: "success", duration: 2000 })
  }

  /** 超限产物图添加至会话:读盘成 File → 复用上传链路 compressOversizedImage(压缩 → 重新导入换新路径)。
   *  先挂 uploading chip(缩略图用原图 objectURL),压缩成功由 compressOversizedImage 更新元数据并 doImport;
   *  GIF/压不动回退超限报错 chip,与 picker/drop/paste 入口完全同一条链路。 */
  async function addOversizedInsightImageToSession(file: InsightFile) {
    const raw = await readInsightImageFile(file)
    if (!raw) {
      showToast({
        title: language.t("toast.insight.addFailed"),
        description: language.t("toast.insight.originalReadFailed"),
        variant: "error",
      })
      return
    }
    const id = crypto.randomUUID()
    setAttachments((prev) => [...prev, {
      id,
      filename: file.name,
      mime: file.mime || imageMimeFor(file.name),
      size: file.size,
      status: "uploading",
      previewUrl: URL.createObjectURL(raw),
    }])
    void compressOversizedImage(id, raw, INSIGHT_IMAGE_MAX)
  }

  /** 读字节成 File:优先桌面 readFileBuffer IPC(与文件管理下载同源),无 IPC/读失败降级 HTTP artifact/content(base64)。 */
  async function readInsightImageFile(file: { name: string; path: string; mime?: string }): Promise<File | null> {
    const mime = file.mime || imageMimeFor(file.name)
    const buffer = await getDesktopApi()?.readFileBuffer?.(file.path).catch(() => null)
    if (buffer) return new File([buffer], file.name, { type: mime })
    const content = await fetchInsightContent(sdk.url, sdk.directory || "", file.path).catch(() => null)
    if (!content?.content) return null
    const bytes = content.encoding === "base64"
      ? Uint8Array.from(atob(content.content), (c) => c.charCodeAt(0))
      : new TextEncoder().encode(content.content)
    return new File([bytes], file.name, { type: content.mimeType || mime })
  }

  /** @引用 mention chip 的超限图片自动压缩(对齐 design 页 2026-11 修复):
   *  chip 发送时进 [引用文件]/读取<path>,模型 read 后产出 >1MB 视觉附件,与附件入口受同一硬限制必失败。
   *  选中即读盘压缩,产物经 importFileToWorktree 落 .octo/tmps(撞名自动加后缀,不动原图),
   *  再回写 chip 路径;读不到/压不动保留原路径并 toast。 */
  async function compressInsightMentionImageIfNeeded(selection: MentionSelection) {
    if (selection.type !== "file" || selection.isFolder || !isImageFile(selection.filename)) return
    const listed = mentionFiles().value
    const size = (listed ? [...listed.generated, ...listed.uploaded] : []).find(f => f.path === selection.path)?.size
      ?? (await getDesktopApi()?.statFile?.(selection.path).catch(() => null))?.size
    if (size === undefined || size <= INSIGHT_IMAGE_MAX) return
    const raw = await readInsightImageFile({ name: selection.filename, path: selection.path })
    if (!raw) {
      showToast({
        title: language.t("toast.insight.imageCompressFailed"),
        description: language.t("toast.insight.imageCompressReadFailed", { filename: selection.filename }),
        variant: "error",
      })
      return
    }
    const compressed = await compressImageWithNotice(raw, INSIGHT_IMAGE_MAX)
    if (!compressed) {
      showToast({
        title: language.t("toast.insight.imageTooLarge.title"),
        description: language.t("toast.insight.imageTooLarge.description", {
          filename: selection.filename,
          limit: Math.round(INSIGHT_IMAGE_MAX / 1024 / 1024),
        }),
        variant: "error",
      })
      return
    }
    const dest = await importFileToWorktree({ filename: compressed.name, file: compressed }, { baseDir: projectDir(), api: getDesktopApi() })
    if (!dest) {
      showToast({
        title: language.t("toast.insight.imageCompressFailed"),
        description: language.t("toast.insight.imageCompressWriteFailed"),
        variant: "error",
      })
      return
    }
    tracker.interaction({ module: "insight", name: "image-auto-compress", extend: JSON.stringify({ before: raw.size, after: compressed.size, format: compressed.type }) })
    const editor = pmRefWelcome?.isAlive() ? pmRefWelcome : pmRefConv?.isAlive() ? pmRefConv : undefined
    editor?.updateMentionPath(selection.path, dest)
  }

  /** @面板选中(编辑器内部回调):打点 + 超限图片引用自动压缩。 */
  function handleMentionSelect(sel: MentionSelection) {
    trackMentionSelect(sel)
    void compressInsightMentionImageIfNeeded(sel)
  }

  /** 按路径关闭 ResultViewer tab(删除文件后清理已打开的同路径 tab)。 */
  function closeTabsByPath(paths: string[]) {
    const set = new Set(paths.map((p) => p.replace(/\\/g, "/")))
    for (const tab of tabStore.tabs()) {
      if (tab.filePath && set.has(tab.filePath.replace(/\\/g, "/"))) tabStore.closeTab(tab.id)
    }
  }

  /** 按路径移除输入区附件(删除文件后清理已添加的同路径附件)。 */
  function removeAttachmentsByPath(paths: string[]) {
    const set = new Set(paths.map((p) => p.replace(/\\/g, "/")))
    setAttachments((prev) => prev.filter((a) => !a.path || !set.has(a.path.replace(/\\/g, "/"))))
  }

  /** 切 tab:仅在切到不同 tab 时打点(避免重复点击当前 tab 也计数) */
  function handleActivateTab(id: string) {
    if (tabStore.activeId() !== id) {
      const tab = tabStore.tabs().find((t) => t.id === id)
      tracker.interaction({ module: "insight", name: "result-tab-switch", extend: JSON.stringify({ tabType: tab?.type }) })
    }
    tabStore.activate(id)
  }

  /** 关 tab:若关掉的是最后一个,复位 collapsed 以便下次产物干净滑入,并落回文件视图(SPEC-INS-014 §10) */
  function handleCloseTab(id: string) {
    const tab = tabStore.tabs().find((t) => t.id === id)
    tracker.interaction({ module: "insight", name: "result-tab-close", extend: JSON.stringify({ tabType: tab?.type }) })
    tabStore.closeTab(id)
    if (tabStore.tabs().length === 0) {
      setPanelCollapsed(false)
      setResultViewMode("files")
    }
  }

  // 自动滚动：session busy 时保持对话区随新内容跟随到底部
  const autoScroll = createAutoScroll({ working: isBusy })

  // 切换 session 时重置 ResultViewer tabs / 自动 openTab 记录 / 未发送附件，并恢复目标会话输入草稿
  // queue 不清:已按 sessionID 分桶,切走再切回同一 session 必须延续其排队;
  //   分桶天然隔离,A 的排队不会错发到 B(SPEC-INS-007 §3.3.5)。
  // 附件草稿仍按原逻辑清理；输入框草稿按 session 分桶持久化，切回原 session / agent 后恢复。
  //   例外:首次发送触发的导航(sendingNavigation)——那批附件留给 doSendPrompt consume,跳过一次。
  // 任务卡片刷新冷却(task-refresh)不清:per task_id 全局唯一,切走再切回必须延续倒计时
  //   (否则切换 session 可绕过 3 分钟防抖,spec task-card.md §7.1)。
  createEffect(on(() => params.id, () => {
    promptPersistence.flush()
    currentSessionIdForPrompt = params.id
    const doc = loadPromptDoc(params.id)
    setPromptDoc(doc)
    setPrompt("")
    setMentionSelections([])
    requestAnimationFrame(() => {
      const ref = pmRefWelcome?.isAlive() ? pmRefWelcome : (pmRefConv?.isAlive() ? pmRefConv : undefined)
      ref?.replaceDoc(doc)
    })
    tabStore.reset()
    setPanelCollapsed(false)
    setResultViewMode("files")
    autoOpenedTaskIds.clear()
    lastTaskSnapshot = new Map()
    if (sendingNavigation) {
      sendingNavigation = false
    } else {
      revokeAllPreviews()
      filesById.clear()
      setAttachments([])
      setMcpSelection(null)
    }
    octoLog("[octo:task] session switched, view state reset (refresh cooldown preserved)", { sessionID: params.id })
  }, { defer: true }))

  // 切换 / 打开 session 后把对话区滚到底部：消息异步加载(message[id] 先 undefined),
  // 必须等 sessionMessagesLoaded 翻真、InsightTurn 的 parts 渲染撑开高度后再定位,
  // 否则会滚到尚为空的容器。
  //
  // 单次 rAF 不够:切到"已完成会话"时任务卡片/各类 part renderer(图表/mermaid/html)
  // 渐进撑高,高度在首帧之后还在涨;而 session 非 busy → autoScroll 的 ResizeObserver
  // 不会再补滚(它只在 active() 时跟随)。所以这里自己盯一个 settle 窗口:每帧强制贴底,
  // 直到 scrollHeight 连续两帧不再变化(高度稳定),或超时兜底。切换/卸载时取消上一轮。
  let scrollContainerEl: HTMLElement | undefined
  const [chatElements, setChatElements] = createStore({
    viewport: undefined as HTMLElement | undefined,
    content: undefined as HTMLElement | undefined,
  })
  let settleScrollRAF: number | undefined
  const cancelSettleScroll = () => {
    if (settleScrollRAF !== undefined) {
      cancelAnimationFrame(settleScrollRAF)
      settleScrollRAF = undefined
    }
  }
  onCleanup(cancelSettleScroll)
  createEffect(on(
    () => [params.id, sessionMessagesLoaded()] as const,
    ([id, loaded]) => {
      cancelSettleScroll()
      if (!id || !loaded) return
      const SETTLE_MS = 600
      const start = performance.now()
      let lastHeight = -1
      let stableFrames = 0
      const step = () => {
        const height = scrollContainerEl?.scrollHeight ?? 0
        autoScroll.forceScrollToBottom()
        stableFrames = height === lastHeight ? stableFrames + 1 : 0
        lastHeight = height
        // 连续两帧高度不变 = 内容已稳定;或超时兜底,停止盯防
        if (stableFrames >= 2 || performance.now() - start > SETTLE_MS) {
          settleScrollRAF = undefined
          return
        }
        settleScrollRAF = requestAnimationFrame(step)
      }
      settleScrollRAF = requestAnimationFrame(step)
    },
  ))

  // ── session 操作 ──────────────────────────────────────────

  async function createAndNavigate(): Promise<string | undefined> {
    const dir = projectDir()
    if (!dir) return
    const autoAccept = approvalDraft.value
    setCreatingSession(true)
    try {
      // 单飞 key 与侧栏「新建对话」一致:双击/跨入口并发只创建一次
      const result = await createSessionSingleFlight(`insight:${dir}`, () =>
        sdk.client.session.create({ agent: INSIGHT_AGENT }),
      )
      const session = result.data as Session | undefined
      if (session) {
        // 导航前先把新会话 seed 进 sync store。否则 navigate 触发的 sync.session.sync
        // 会发出 REST session.get,其返回的默认标题可能晚于 SSE session.updated 到达,
        // 把 LLM 已生成的标题覆盖回默认值(标题偶发不更新的竞态)。seed 后 hasSession=true,
        // 该 REST 请求被跳过,标题完全由 SSE 驱动。插入逻辑与原生 session.get 命中分支一致。
        sync.set(
          "session",
          produce((draft) => {
            const match = Binary.search(draft, session.id, (s) => s.id)
            if (!match.found) draft.splice(match.index, 0, session)
          }),
        )
        permission.initializeSession(session.id, dir, autoAccept)
        approvalDraft.set(undefined)
        local.session.promote(dir, session.id)

        // Auto-assign to pending group (from "新建对话" in group context menu)
        const pendingGroupId = consumePendingGroup(groupsCtx?.namespace ?? "insight", dir, groupsCtx?.groups ?? [])
        if (pendingGroupId) {
          const ns = groupsCtx?.namespace ?? "insight"
          const { setMapping } = getMappingStore(ns)
          setMapping(produce((draft) => { draft[session.id] = { groupId: pendingGroupId, position: 0 } }))
          void globalSDK.createClient({ directory: dir }).sessionGroup.mapSession({ sessionId: session.id, groupId: pendingGroupId })
          groupsCtx?.expandGroup(pendingGroupId)
        }

        navigate(`/insight/${session.id}`)
        tracker.interaction({ module: "insight", name: "new-session" })
        return session.id
      }
    } catch (err) {
      console.error("[InsightPage] session.create failed", err)
      showToast({
        title: language.t("toast.insight.createSessionFailed"),
        description: errorDescription(err),
      })
    } finally {
      setCreatingSession(false)
    }
    return undefined
  }

  /**
   * 错误信息提取(参考 packages/app/src/components/prompt-input/submit.ts errorMessage)
   * SDK 错误通常带 data.message,其次取 err.message,最后回落到通用提示
   */
  function errorDescription(err: unknown): string {
    return sessionErrorMessage(err, language.t("toast.insight.tryAgain"))
  }

  // 发送后"无反馈"探测:promptAsync 成功返回后启动,NO_FEEDBACK_WATCHDOG_MS 内若 session
  // 既未进入 busy、也无新 assistant 响应,打一条显眼 warning —— 专门定位"发消息后既无思考中、
  // 也无回复"的现象。状态没翻 busy 多半是 SSE/event 没到或 server 未启动该轮,据此分流排查。
  const NO_FEEDBACK_WATCHDOG_MS = 8000
  function armNoFeedbackWatchdog(sessionId: string, messageID: string) {
    const assistantBefore = ((sync.data.message[sessionId] ?? []) as Message[]).filter((m) => m.role === "assistant").length
    window.setTimeout(() => {
      const status = sync.data.session_status[sessionId]?.type ?? "idle"
      const msgs = (sync.data.message[sessionId] ?? []) as Message[]
      const assistantNow = msgs.filter((m) => m.role === "assistant").length
      if (status !== "busy" && assistantNow <= assistantBefore) {
        console.warn(
          `[octo:prompt] no-feedback ⚠️ 发送后 ${NO_FEEDBACK_WATCHDOG_MS}ms 内 session 未进入 busy 且无新 assistant 响应`,
          {
            sessionID: sessionId,
            messageID,
            status,
            messageCount: msgs.length,
            assistantBefore,
            assistantNow,
            hint: "status 没翻 busy → 查 globalSync 事件流(SSE)是否在收 / server 是否启动了该轮;若 model 为 undefined 且 agent 无默认模型也可能不启动",
          },
        )
      } else {
        octoLog("[octo:prompt] feedback-ok", { sessionID: sessionId, messageID, status, assistantBefore, assistantNow })
      }
    }, NO_FEEDBACK_WATCHDOG_MS)
  }

  /**
   * 共享的 prompt 调用底层(SPEC-INS-007 §3.2 改用 promptAsync + optimistic)
   *   - consumeAttachments=true(用户手动发送):附件随消息发送,发送后清空附件状态
   *   - consumeAttachments=false(刷新/终止/follow-up 按钮 inject):不消费附件,保留用户正在选的附件状态
   * spec: docs/specs/ui/task-card.md §6.1 + docs/specs/ui/insight-prompt-redesign.md §3.2
   */
  async function doSendPrompt(
    sessionId: string,
    text: string,
    opts: {
      consumeAttachments: boolean
      source: string
      throwOnError?: boolean
      /** SPEC-INS-017 chip turn:注入 [MCP解析模式] 模板 + [MCP声明],tools gate 只放行所选工具。
       *  text 参数即用户键入原文(空输入不可发送,气泡文案 = user_prompt 原文,无回落) */
      chip?: { selection: McpSelection }
      /** SPEC-INS-023 @ 引用:技能 → 注入 SKILL.md synthetic;文件 → 注入 [引用文件] synthetic(均气泡不显) */
      mentions?: { skills: string[]; files: FileReference[] }
    },
  ) {
    const request = local.model.request()
    if (opts.mentions?.files.length && getDesktopApi()?.movePendingUploadToSession) {
      const files = await migrateAssetMentions(
        opts.mentions.files, projectDir(), sessionId, getDesktopApi()!.movePendingUploadToSession!, movedAssetRoots,
      ).catch(error => {
        showToast({
          title: language.t("toast.insight.assetMigrateFailed"),
          description: error instanceof Error ? error.message : String(error),
        })
        if (params.id === sessionId && !prompt().trim()) {
          setComposerContent(text, queuedMentions({ text, skills: opts.mentions?.skills, files: opts.mentions?.files }))
        }
        return undefined
      })
      if (!files) return
      opts = { ...opts, mentions: { ...opts.mentions, files } }
      setFilesRefreshKey(k => k + 1)
    }
    const pluginIntent = opts.consumeAttachments ? pluginToolIntentText(pluginToolSelection()) : undefined
    const workflowIntentValue = opts.consumeAttachments ? workflowIntentText(activeWorkflowIntent()) : undefined
    const workflowIntentSnapshot = activeWorkflowIntent()
    const assetPrompt = prepareAssetReferences(text, opts.mentions?.files ?? [])
    const mentionFiles = assetPrompt.files
    // SPEC-INS-015 文件传参路由:发送时按「文件类 × 用途」分流(spec docs/specs/infra/insight-file-passing.md)。
    const done = opts.consumeAttachments ? attachments().filter((a) => a.status === "done") : []
    // 非图片(已导入 worktree、有本地 path):进 [附件] 清单(给 ②extract_document 拿路径 / ④MCP 引用)。
    // 降级场景(无 projectDir/非桌面)拿不到 path → 不进清单(本地读 + MCP 都用不了)。
    const localFiles = done.filter((a) => !isImageFile(a.filename) && a.path)
    // 图片(已导入 worktree 拿到本地 path):走 ③ vision FilePart{url:file://…}(2026-09 去 S3),
    // 不进 [附件] 清单。服务端 prompt.ts resolvePart 读盘转 base64 落库,历史轮用持久化的 data: URL。
    const imageFiles = done.filter((a) => isImageFile(a.filename) && a.path)

    // SPEC-INS-014 §4.1.2(v2 新增):发送前把还落在预会话落地区(.octo/tmps/)的附件
    // rename 进真实会话目录(.octo/<sessionId>/uploads/)——此时 sessionId 已经 resolve。
    // 图片与非图片同链路落 tmps(2026-09 起),一样要搬。rename 是本地文件系统原子操作,
    // 失败(源文件在拷贝完成后被删/移动,极少见)不阻断发送,该附件退化为指向预会话区的旧路径,仍可读。
    const movedPaths = new Map<string, string>()
    {
      const api = getDesktopApi()
      const baseDir = projectDir()
      if (baseDir && typeof api?.movePendingUploadToSession === "function") {
        await Promise.all(
          done
            .filter((a) => a.path && isPendingUploadPath(a.path))
            .map(async (a) => {
              try {
                const newPath = await api.movePendingUploadToSession!(a.path!, baseDir, sessionId)
                movedPaths.set(a.id, newPath)
              } catch (err) {
                octoWarn("[octo:worktree] upload-move failed, keep pending path", { id: a.id, path: a.path, err })
              }
            }),
        )
        if (movedPaths.size > 0) {
          setAttachments((prev) => prev.map((x) => (movedPaths.has(x.id) ? { ...x, path: movedPaths.get(x.id) } : x)))
        }
      }
    }
    const resolvedPath = (a: Attachment) => movedPaths.get(a.id) ?? a.path!

    // 这次发送带了本地附件 → 通知文件管理表格重拉(挂载只刷一次的回归)。
    // gate 在「有无本地附件」而非「movedPaths 是否非空」:刷新只依赖可靠事实(有附件),不耦合到
    // 搬迁判据(isPendingUploadPath)是否为真——判据一旦再脱节(如 v7 那次),附件进不去已是 bug,
    // 不该连带把可见性刷新也一起哑掉、放大故障。刷新幂等且廉价(纯文本发送 localFiles 为空、不触发)。
    // 图片 2026-09 起也落 uploads 目录,同样触发刷新。
    if (localFiles.length > 0 || imageFiles.length > 0) setFilesRefreshKey(k => k + 1)

    // [附件] 清单:独立 synthetic text part(server toModelMessages 不过滤 → 模型可见;上游气泡不渲染
    // synthetic;InsightTurn 解析渲染成文件卡片)。清单只给文件名+本地路径,**不触发上传**。
    const uploadBlock = formatUploadsForPrompt(
      localFiles.map((a) => ({ filename: a.filename, path: resolvedPath(a) })),
    )

    // SPEC-INS-032 §2.3:内联分层判定 —— 附件、@引用和正文里已确认存在的本地文件一起判定；
    // 文本材料总字节超预算或 office/pdf 达到份数阈值时，改由父代理逐份派 insight_reader 通读。
    // 字节数:附件直接用 Attachment.size;`@` 引用的会话文件没有 size 字段,用 stat-file 补
    // (只 stat 拿 size,不把整份文件读进内存再跨 IPC 传;stat 失败按未知计 → 计 0 字节,
    // 该文件本就内联不进上下文,不该因此把整批拖进分治)。
    const mentionBytes = new Map<string, number>()
    if (mentionFiles.length > 0) {
      const api = getDesktopApi()
      await Promise.all(
        mentionFiles.map(async (f) => {
          const stat = await api?.statFile?.(f.path).catch((err: unknown) => {
            octoWarn("[octo:attach] mention file size unavailable", { path: f.path, err })
            return null
          })
          if (stat) mentionBytes.set(f.path, stat.size)
        }),
      )
    }
    const promptLocalDocuments = (await resolvePromptLocalDocuments(text, getDesktopApi(), globalSync.data.path.home))
      .filter(file => !containsProductAssetPath(file.path, assetPrompt.assets))
    const inlineFiles = [
      ...localFiles.map((a) => ({ filename: a.filename, path: resolvedPath(a), bytes: a.size })),
      ...mentionFiles.map((f) => ({ ...f, bytes: mentionBytes.get(f.path) })),
      ...promptLocalDocuments,
    ]
    const inlineDecision = decideInlineStrategy(inlineFiles)
    if (inlineDecision.mode === "dispatch") {
      octoLogLazy(() => ["[octo:attach] 内联预算超限,转子代理分治", {
        count: inlineDecision.files.length,
        totalBytes: inlineDecision.totalBytes,
        budget: INLINE_BUDGET,
        docCount: inlineDecision.docs.length,
        reasons: inlineDecision.reasons,
        oversized: inlineDecision.oversized.map((f) => f.filename),
        largeDocs: inlineDecision.largeDocs.map((f) => f.filename),
        unknownCount: inlineDecision.unknownCount,
      }])
    }
    if (inlineDecision.oversized.length > 0) {
      // SPEC-INS-032 §2.4 v3：单份超上界**不再拦截、不再让用户拆文件**。
      // 「建议拆分后重新上传」是把工程问题甩给用户——用户传文件恰恰是不想干这个，
      // 而这件事本地完全兜得住：extract_document 精确知道字数、落盘正文又是折行的，
      // 按行切段是纯算术；子代理按段读、父代理按段派，中间没有一步需要用户参与。
      // 故这里只留观测，用户侧不再弹错误提示。
      octoLogLazy(() => ["[octo:attach] 单份超出单次通读量,将走切段", {
        files: inlineDecision.oversized.map((f) => ({ filename: f.filename, bytes: f.bytes })),
        limit: SINGLE_DOC_LIMIT,
      }])
    }
    const dispatchNote =
      inlineDecision.mode === "dispatch"
        ? formatDispatchNote({
            count: inlineDecision.files.length,
            totalBytes: inlineDecision.totalBytes,
            docCount: inlineDecision.docs.length,
            oversized: inlineDecision.oversized,
          })
        : ""
    // 落点重定向:write 产物进 .octo/<sessionId>/outputs/ 由服务端插件 octo-session-workdir 确定性完成
    // (相对路径 → 会话 outputs/,只对 octo_insight 会话生效)。此前这里每轮注入 `[输出目录] 绝对路径`
    // synthetic 指令纠偏,弱模型会把它当当前任务复述(空问候"你好"也触发、把路径暴露给用户),故删除。
    // SPEC-INS-017 chip turn:模板(功能指令 + 文件名 + 迁入的 MCP 仪式段落)与机器可读声明段,
    // 均为 synthetic(气泡不显示、模型可见;声明由 server 端 octo-upload-inject 读取并强制对齐文件参数)。
    // 注意顺序:必须在 [附件] 清单之后 —— InsightTurn 按 "[附件]" 头定位清单渲染文件卡片。
    const chipTemplate = opts.chip ? buildChipTemplate(opts.chip.selection, text) : undefined
    const chipDeclaration = opts.chip ? buildChipDeclaration(opts.chip.selection, text) : undefined
    // SPEC-INS-023 @ 引用注入:技能读 SKILL.md、文件列引用清单,均 synthetic(模型可见、气泡不显、不暴露路径)。
    // 3b:不走 session.command,自读 SKILL.md 作 synthetic 注入 → 技能指令每轮确定进上下文。
    const mentionBlocks: string[] = []
    // 读不到 SKILL.md 的技能要显式告知:胶囊已在气泡里,若静默跳过,用户会以为技能已生效(实际没进上下文)。
    // 覆盖三种失败:SKILL.md 缺失({success:false})、IPC 抛错、非 Electron 渠道(getSkillContent 不存在 → res undefined)。
    const failedSkills: string[] = []
    // SPEC-INS-029:随 promptAsync 的 extra.skills 上报,服务端据此发 skill.used(3b 不经服务端技能概念,
    // 两个既有发布点都不触发)。**只报注入成功的**——failedSkills 那批没进上下文,报了会让统计虚高,
    // 也和用户看到的「技能未生效」toast 自相矛盾。
    const injectedSkills: string[] = []
    if (opts.mentions?.skills.length) {
      const api = getDesktopApi()
      for (const name of opts.mentions.skills) {
        try {
          const res = await api?.getSkillContent?.(name)
          if (res?.success && res.content) {
            mentionBlocks.push(`<skill_content name="${name}">\n${res.content}\n</skill_content>`)
            injectedSkills.push(name)
          } else {
            failedSkills.push(name)
            octoWarn("[octo:mention] skill content missing, skip inject", { name, ok: res?.success })
          }
        } catch (err) {
          failedSkills.push(name)
          octoWarn("[octo:mention] getSkillContent failed, skip inject", { name, err })
        }
      }
    }
    if (failedSkills.length) {
      showToast({
        title: language.t("toast.insight.skillFailed.title"),
        description: language.t("toast.insight.skillFailed.description", {
          skills: failedSkills.map((name) => `「${name}」`).join(""),
        }),
        variant: "error",
        duration: 4000,
      })
    }
    if (mentionFiles.length) {
      mentionBlocks.push(formatMentionedFilesForPrompt(mentionFiles))
    }
    const promptLocalDocumentBlock =
      inlineDecision.mode === "dispatch" ? formatPromptLocalDocuments(promptLocalDocuments) : ""
    // SPEC-INS-027:组 parts 走公共骨架 assembleInsightParts(与排队 drain sendQueuedItem 共用,防两套漂移)。
    // uploadBlock / chipTemplate / chipDeclaration / mentionBlocks 仍在上方各自算好(optimistic 镜像与日志继续引用),
    // 此处只按既定顺序组装 + 映射可内联文件·图片 FilePart。顺序:cleanText → [附件] → chip → @技能/@文件 → 内联文件 → 图片。
    // dispatchNote(SPEC-INS-032)排在**末尾**:附件/@引用/正文路径清单都出现后再给总述；
    // drain 路径同样放末尾(那边是 push 式构建),防两套漂移。
    const syntheticTexts = [uploadBlock, chipTemplate, chipDeclaration, ...mentionBlocks, promptLocalDocumentBlock, dispatchNote, pluginIntent, workflowIntentValue].filter(
      (t): t is string => !!t,
    )
    // 2026-08-20:`@` 引用的文件与附件走**同一条**内联路径(SPEC-INS-023 §7.2 修订)——用户 `@` 一个
    // 文件就是明确要它进上下文,不该让模型再多跑一轮 extract_document(上游 opencode 的 @ 引用同样
    // 是发送即内联)。非文本类由 decideInlineStrategy 内的 isTextInlineFile 反向排除掉。
    // chip turn **不特殊处理**:内联只涉及文本类且有 50KB 截断,2026-08-19 那次的上下文炸弹源头是
    // extract_document 对 office 全文回灌(已单独关掉),与本路径无关;chip 是纯常驻的,关掉内联会让
    // 用户在选中研究工具期间对文件内容彻底失明。
    // (同一文件既在本轮附件里、又被 `@` 引用时,由 decideInlineStrategy 按 path 去重,只内联一次)
    // SPEC-INS-032:inlineDecision 在上方算好(uploadBlock 之后需要它组 dispatchNote),此处传入
    // 复用同一份判定,避免「说明说没内联、实际却内联了」这种两套判定漂移。
    const { parts } = assembleInsightParts({
      text: assetPrompt.text,
      textMetadata: assetPrompt.metadata,
      syntheticTexts,
      textInlineFiles: inlineFiles,
      inlineDecision,
      imageFiles: imageFiles.map((a) => ({ filename: a.filename, mime: a.mime, path: resolvedPath(a) })),
    })
    const messageID = Identifier.ascending("message")
    const agent = INSIGHT_AGENT

    // 当前选中模型(useLocal().model.current():会话级→agent 默认→全局兜底 回退链)
    const model = request.model

    // optimistic user message —— 立即写入 sync.data,UI 瞬时反馈
    // directory 不传 → 走 scoped sdk.client 注入的所选目录;model 不传 → 服务端按 agent 默认配置
    const optimisticMessage: Message = {
      id: messageID,
      sessionID: sessionId,
      role: "user",
      time: { created: Date.now() },
      model: model ? { ...model, variant: request.variant } : undefined,
    } as Message
    // optimistic 镜像发送的 parts:干净文本 + (有附件时)synthetic 上传块。
    // synthetic part 同样写入 optimistic,使乐观渲染就与 server 回传一致(气泡只显示干净文本)。
    const optimisticParts: Part[] = [
      {
        id: Identifier.ascending("part"),
        sessionID: sessionId,
        messageID,
        type: "text",
        text,
      } as Part,
    ]
    if (uploadBlock) {
      optimisticParts.push({
        id: Identifier.ascending("part"),
        sessionID: sessionId,
        messageID,
        type: "text",
        text: uploadBlock,
        synthetic: true,
      } as Part)
    }
    // chip 模板/声明 + @ 引用块镜像进 optimistic:与 server 回传同构,替换无闪烁(气泡本就不渲染 synthetic)
    for (const t of [chipTemplate, chipDeclaration, ...mentionBlocks, pluginIntent, workflowIntentValue]) {
      if (!t) continue
      optimisticParts.push({
        id: Identifier.ascending("part"),
        sessionID: sessionId,
        messageID,
        type: "text",
        text: t,
        synthetic: true,
      } as Part)
    }
    // 图片 FilePart **不**镜像进 optimistic(2026-09 去 S3):server 落库后是 data: URL,与本地
    // file:// 形态不同,insight-turn 按 url 去重会失效 → 同一张图画两遍。缩略图由 server part
    // 事件(SSE)到达后渲染(本地 sidecar,延迟 <1s);txt/md FilePart 本就不镜像(由 [附件] 卡片覆盖)。

    octoLogLazy(() => ["[octo:prompt] send", {
      source: opts.source,
      sessionID: sessionId,
      messageID,
      agent,
      model,                          // undefined ⇒ 服务端按 agent 默认配置;无默认时可能不启动该轮
      modelResolved: !!model,
      statusAtSend: sync.data.session_status[sessionId]?.type ?? "idle",
      text: text.length > 120 ? `${text.slice(0, 120)}…` : text,
      textLen: text.length,
      attachmentsCount: done.length,
      localFiles: localFiles.map((a) => ({ name: a.filename, path: resolvedPath(a) })),
      images: imageFiles.map((a) => ({ name: a.filename, path: resolvedPath(a) })),
    }])
    // 完整 text 单独 dump(不截断),便于内网把怪 case 粘到外网定位
    octoLog("[octo:prompt] send-full", {
      source: opts.source,
      messageID,
      cleanText: text,         // 用户可见文本
      uploadBlock,             // synthetic 上传块(喂给 LLM,气泡不显示)
      chipTemplate,            // SPEC-INS-017 chip 注入模板(非 chip turn 为 undefined)
      chipDeclaration,         // SPEC-INS-017 机器可读声明段
    })

    // turn 级工具 gate(SPEC-INS-017 §3 方案 A):每次发送都带,非 chip turn 隐藏全部 MCP 业务工具,
    // chip turn 只放行所选那一个。服务端会把它转成 session.permission,逐 turn 覆盖。
    const toolGate = buildToolGate(opts.chip?.selection.preset.expectedTool)
    if (opts.chip) {
      octoLog("[octo:chip] chip-send", {
        sessionID: sessionId,
        messageID,
        functionId: opts.chip.selection.preset.id,
        textLen: text.length,
        toolGate,
      })
    }

    // 回灌 send 记录到 debug-observer 环形缓冲（§SPEC-INS-011）
    insightDebug.recordSend({
      ts: Date.now(),
      source: opts.source,
      sessionID: sessionId,
      messageID,
      model,
      modelResolved: !!model,
      statusAtSend: sync.data.session_status[sessionId]?.type ?? "idle",
      cleanText: text,
      uploadBlock,
      attachmentsCount: done.length,
      endpoint: `${sdk.url}/session/${sessionId}/prompt_async`,
    } satisfies SendRecord)

    // 即时发送与排队 drain 共用同一个 extra 构建器，保留 skills/account/userId/artifactTracking，
    // 并带上本次手动选模来源标记；服务端读取后会从 sessionExtras 剥离，不污染后续请求。
    const promptExtra = buildInsightPromptExtra({ skills: injectedSkills })

    sync.session.optimistic.add({
      sessionID: sessionId,
      message: optimisticMessage,
      parts: optimisticParts,
    })
    octoLog("[octo:prompt] optimistic added", { messageID, partsCount: optimisticParts.length })

    if (opts.consumeAttachments) {
      revokeAllPreviews()
      filesById.clear()
      setAttachments([])
      setPluginToolSelection(null)
      setWorkflowIntent(null)
    }

    try {
      const result = await sdk.client.session.promptAsync({
        sessionID: sessionId,
        agent,
        ...request,
        parts,
        messageID,
        tools: toolGate,
        // extra 是共享自由字段(服务端按 sessionID 存进 sessionExtras,再原样铺进工具的 ctx.extra):
        //   - skills(SPEC-INS-029):本轮激活的技能,服务端据此 publish skill.used。
        //   - account(SPEC-INS-030 §5):当前登录工号,供 knowledge_search 按真实用户调内网知识库。
        //   - userId(SPEC-INS-033):当前登录用户 ID,供 get_session_identity 原样交给模型。
        //   - artifactTracking:交付件跟踪上下文。
        //   - octoInteraction:本次用户主动发送的恢复来源,服务端读取后剥离,不进入 sessionExtras。
        // **每轮都传,字段都没有时也传对象**(SPEC-INS-033 §1),否则服务端会沿用上一轮的值。
        extra: promptExtra,
      })
      // chip turn 结果对账登记(spec §5:chip turn 工具调用结果):busy→idle 时消费
      if (opts.chip) {
        pendingChipResult = {
          messageID,
          functionId: opts.chip.selection.preset.id,
          toolKey: mcpToolKey(opts.chip.selection.preset.expectedTool),
        }
      }
      octoLog("[octo:prompt] sent (async)", {
        messageID,
        sessionID: sessionId,
        statusAfterSend: sync.data.session_status[sessionId]?.type ?? "idle",
        response: (result as { data?: unknown })?.data ?? result,
      })
      // server 已受理,启动无反馈探测(8s 内未 busy 且无 assistant 响应 → warn)
      armNoFeedbackWatchdog(sessionId, messageID)
    } catch (err) {
      console.error("[octo:prompt] failed", { source: opts.source, messageID, err })
      sync.session.optimistic.remove({ sessionID: sessionId, messageID })
      if (workflowIntentSnapshot && workflowIntent() === null) setWorkflowIntent(workflowIntentSnapshot)
      if (opts.throwOnError) throw err
      const refusal = reasoningEffortRefusalOf(err)
      showToast({
        title: refusal ? language.t("toast.reasoningEffort.title") : language.t("toast.sendFailed"),
        description: refusal
          ? language.t("toast.reasoningEffort.description", {
              effort: refusal.reasoningEffort ?? "-",
              supported: refusal.supported?.length
                ? refusal.supported.join(", ")
                : language.t("toast.reasoningEffort.none"),
            })
          : errorDescription(err),
      })
    }
  }

  function sendMessage(
    sessionId: string,
    text: string,
    chip?: { selection: McpSelection },
    mentions?: { skills: string[]; files: FileReference[] },
  ) {
    return doSendPrompt(sessionId, text, { consumeAttachments: true, source: chip ? "mcp-chip" : "user", chip, mentions })
  }

  /** 任务卡片"刷新 / 终止 / follow-up"按钮通过本函数 inject prompt;不消费附件状态 */
  function sendInjectedPrompt(sessionId: string, text: string, source: string) {
    return doSendPrompt(sessionId, text, { consumeAttachments: false, source })
  }

  // ── MCP chip(SPEC-INS-017)─────────────────────────────────
  // 可引用文件 = 会话历史所有文件清单聚合(`[附件]` + `@` 的 `[引用文件]`)+ 本次待发送的非图片附件
  // (按文件名去重)。名集与 server 端 octo-upload-inject 的引用键表同源(两个头都收,见 lib/upload.ts
  // MENTION_BLOCK_HEADER),声明只写这些名 → 插件必精确命中。
  const mcpCandidateFiles = createMemo((): string[] => {
    const seen = new Set<string>()
    const names: string[] = []
    const add = (name: string) => {
      if (name && !seen.has(name)) {
        seen.add(name)
        names.push(name)
      }
    }
    for (const m of userMessages()) {
      const parts = (sync.data.part[m.id] ?? []) as Array<{ type?: string; synthetic?: boolean; text?: string }>
      for (const p of parts) {
        if (p.type !== "text" || !p.synthetic || typeof p.text !== "string") continue
        if (!p.text.startsWith("[附件]") && !p.text.startsWith(MENTION_BLOCK_HEADER)) continue
        for (const f of parseUploadedFiles(p.text)) add(f.filename)
      }
    }
    for (const a of attachments()) {
      if (a.status === "done" && !isImageFile(a.filename) && a.path) add(a.filename)
    }
    return names
  })

  function handleMcpSelect(sel: McpSelection) {
    setMcpSelection(sel)
    octoLog("[octo:chip] chip-select", {
      functionId: sel.preset.id,
      candidateCount: mcpCandidateFiles().length,
    })
    // spec §5 chip 点击:功能 + 所选文件 token 估算。客户端估算只覆盖本次待发送附件(有字节数);
    // 历史轮文件客户端拿不到大小,不计入 —— 精确值以 server 端 [octo:extract] 为准。
    const pendingBytes = attachments()
      .filter((a) => a.status === "done" && !isImageFile(a.filename) && a.path)
      .reduce((sum, a) => sum + a.size, 0)
    tracker.interaction({
      module: "insight",
      name: "mcp-chip-select",
      extend: JSON.stringify({
        functionId: sel.preset.id,
        fileCount: mcpCandidateFiles().length,
        pendingBytes,
        tokenEstimate: Math.round(pendingBytes / 4),
      }),
    })
    focusComposer()
  }

  function handleMcpClear() {
    const sel = mcpSelection()
    if (!sel) return
    setMcpSelection(null)
    octoLog("[octo:chip] chip-clear", { functionId: sel.preset.id })
    tracker.interaction({ module: "insight", name: "mcp-chip-clear", extend: JSON.stringify({ functionId: sel.preset.id }) })
  }

  async function handleSubmit(trigger: "button" | "enter" = "button") {
    if (creatingSession()) return
    const text = prompt().trim()
    const chipSel = mcpSelection()
    // SPEC-INS-023 @ 引用:发送前拆桶(技能 / 文件),清空选择;可见文本保持 @名 原样(text 已含,不额外处理)。
    const { skills: mentionSkills, files: mentionFileRefs } = splitMentions(mentionSelections())
    const mentionsPayload =
      mentionSkills.length || mentionFileRefs.length ? { skills: mentionSkills, files: mentionFileRefs } : undefined
    // 空输入一律不可发送(与业界一致,chip 选中也不豁免):气泡与 user_prompt 恒为用户原话。
    // @引用会把 @名 留在 text 里,故有引用时 text 必非空,无需额外豁免。
    if (!text || hasUploadingAttachments() || assetsPending()) return

    if (sessionSettling()) {
      showToast({
        title: language.t("toast.insight.compactInProgress.title"),
        description: language.t("toast.insight.compactInProgress.description"),
      })
      return
    }

    const contextCommand = insightContextCommandName(text)
    if (contextCommand) {
      if (!params.id) {
        showToast({ title: language.t("toast.insight.noCompactSession") })
        return
      }
      if (contextCompactionDisabled()) {
        showOctoToast({
          title: language.t("toast.insight.compactUnavailable.title"),
          description: language.t("toast.insight.compactUnavailable.description"),
        })
        return
      }
      clearComposers()
      await compactContext(params.id, contextCommand)
      return
    }

    const slashCommand = parseInsightSlashCommand(text) ?? parseHostSlashCommand(text)
    // C16: an unknown `/name` stays an ordinary message (see parseHostSlashCommand),
    // but it must not go out silently.
    if (!slashCommand) {
      const unknown = /^\/([A-Za-z][\w-]*)(?:\s|$)/.exec(text.trim())
      if (unknown) {
        showOctoToast({
          title: "未识别的命令",
          description: `/${unknown[1]} 不在当前会话的可用命令中，已按普通消息发送。`,
          variant: "warn",
        })
      }
    }
    if (slashCommand) {
      // M14 T2: the DSH command plane can carry images but not arbitrary files
      // or @ references. Keep those in the composer and explain; never drop
      // them silently or pretend a filename was read.
      const commandAttachments = attachments().filter((a) => a.status === "done")
      const commandImages = commandAttachments.filter((a) => isImageFile(a.filename) && a.path)
      const commandFiles = commandAttachments.filter((a) => !isImageFile(a.filename))
      if (mentionSkills.length > 0 || mentionFileRefs.length > 0) {
        showToast({
          title: "命令暂不支持引用",
          description: "请先移除 @引用或技能后重试，目标与规划命令不会消费这些引用",
          variant: "error",
        })
        return
      }
      if (commandFiles.length > 0) {
        showToast({
          title: "命令暂不支持该附件",
          description: `${commandFiles.map((a) => a.filename).join("、")} 未发送，请先移除或改用普通消息发送`,
          variant: "error",
        })
        return
      }
      if (isPureControlCommand(slashCommand.name, slashCommand.args) && commandImages.length > 0) {
        showToast({
          title: "控制命令不消费附件",
          description: "请先移除图片，或将图片作为普通消息发送",
          variant: "error",
        })
        return
      }
      // DSH advertises image input through the provider model's `attachment`
      // capability. A text-only model would silently omit the image, so keep
      // the command input in place and ask for an image-capable model.
      if (commandImages.length > 0 && !modelSupportsCommandImages(local.model.current())) {
        showToast({
          title: "当前模型不支持图像输入",
          description: "请切换到支持图像输入的模型后再发送命令，输入已保留",
          variant: "error",
        })
        return
      }

      // M14 T2: snapshot the full composer before clearing it, so a rejected
      // command can be restored while a new message typed during the request is
      // never overwritten.
      const commandDraft = {
        text: prompt(),
        doc: promptDoc(),
        mentions: mentionSelections(),
        skills: mentionSkills,
        files: mentionFileRefs,
        pluginTool: pluginToolSelection(),
        workflow: activeWorkflowIntent(),
        images: commandImages.map((image) => ({ ...image })),
      }
      const commandImageIDs = new Set(commandImages.map((image) => image.id))
      const commandEditor = pmRefWelcome?.isAlive() ? pmRefWelcome : pmRefConv?.isAlive() ? pmRefConv : undefined
      const discardCommandImages = () => {
        for (const image of commandDraft.images) {
          if (image.previewUrl) URL.revokeObjectURL(image.previewUrl)
          filesById.delete(image.id)
        }
      }
      const restoreCommandDraft = () => {
        if (prompt().trim().length > 0 || attachments().length > 0) {
          discardCommandImages()
          return
        }
        if (commandDraft.doc && commandEditor?.isAlive()) commandEditor.replaceDoc(commandDraft.doc)
        else
          setComposerContent(
            commandDraft.text,
            queuedMentions({
              text: commandDraft.text,
              skills: commandDraft.skills,
              files: commandDraft.files,
            }),
          )
        setPrompt(commandDraft.text)
        if (commandDraft.doc) setPromptDoc(commandDraft.doc)
        setMentionSelections(commandDraft.mentions)
        setPluginToolSelection(commandDraft.pluginTool)
        setWorkflowIntent(commandDraft.workflow)
        if (commandDraft.images.length > 0) setAttachments([...commandDraft.images])
      }

      // Clear the submitted input now so the next message can be typed while
      // the command is in flight.
      clearComposers()
      setMentionSelections([])
      setPluginToolSelection(null)
      setWorkflowIntent(null)
      if (commandImageIDs.size > 0) {
        setAttachments((prev) => prev.filter((attachment) => !commandImageIDs.has(attachment.id)))
      }

      let sid = params.id
      if (!sid) {
        sendingNavigation = true
        sid = await createAndNavigate()
        if (!sid) {
          sendingNavigation = false
          restoreCommandDraft()
          return
        }
      }

      // M14 T2: reuse the normal attachment move so a pending image points at
      // the session's durable upload before the command reads it.
      const movedPaths = new Map<string, string>()
      if (commandImages.length > 0) {
        const api = getDesktopApi()
        const baseDir = projectDir()
        if (api?.movePendingUploadToSession && baseDir) {
          await Promise.all(
            commandImages
              .filter((a) => a.path && isPendingUploadPath(a.path))
              .map(async (a) => {
                try {
                  const next = await api.movePendingUploadToSession!(a.path!, baseDir, sid)
                  movedPaths.set(a.id, next)
                } catch (err) {
                  console.warn("[octo:command] upload-move failed, keep pending path", { id: a.id, path: a.path, err })
                }
              }),
          )
          if (movedPaths.size > 0) {
            for (const image of commandDraft.images) {
              const next = movedPaths.get(image.id)
              if (next !== undefined) image.path = next
            }
            setFilesRefreshKey((k) => k + 1)
          }
        }
      }
      const parts: Array<TextPartInput | FilePartInput> = commandImages.map((a) => ({
        type: "file" as const,
        mime: a.mime || imageMimeFor(a.filename),
        filename: a.filename,
        url: `file://${encodeFilePath(movedPaths.get(a.id) ?? a.path!)}`,
      }))
      const pluginIntent = !isPureControlCommand(slashCommand.name, slashCommand.args)
        ? pluginToolIntentPart(commandDraft.pluginTool)
        : undefined
      if (pluginIntent) parts.push(pluginIntent)
      const workflowPart = !isPureControlCommand(slashCommand.name, slashCommand.args)
        ? workflowIntentPart(commandDraft.workflow)
        : undefined
      if (workflowPart) parts.push(workflowPart)
      const outcome = await executeInsightCommand(sid, slashCommand.name, slashCommand.args, parts)
      if (outcome === "rejected") {
        restoreCommandDraft()
        return
      }
      if (outcome === "unknown") return
      discardCommandImages()
      return
    }

    // 未选模型时提示并中止,与 chat 一致(prompt-input/submit.ts handleSubmit);输入内容保留不清空
    if (!local.model.current()) {
      tracker.interaction({
        module: "insight",
        name: "message-send-blocked",
        extend: JSON.stringify({ reason: "no_model" }),
      })
      showToast({
        title: language.t("prompt.toast.modelAgentRequired.title"),
        description: language.t("prompt.toast.modelAgentRequired.description"),
      })
      return
    }

    // ── chip turn(SPEC-INS-017):不设文件门槛——缺材料由模型在对话里向用户索取(我们做的是
    // Agent 不是表单);多角色分桶归模型(拿不准时先向用户确认)。chip 是常驻模式,busy 时照常
    // 入队,chip 选择态在入队那一刻固化进队列项(SPEC-INS-027),drain 时原样携带,无需特殊拦截。──
    const chipPayload = chipSel ? { selection: chipSel } : undefined

    // welcome 入口(无会话或会话尚无用户消息)vs 对话内继续追问,用 source 区分
    const source = params.id && userMessages().length > 0 ? "conversation" : "welcome"
    tracker.interaction({
      module: "insight",
      name: "message-send",
      extend: JSON.stringify({
        trigger,
        source,
        attachmentCount: attachments().length,
        textLength: text.length,
        mcpFunction: chipPayload?.selection.preset.id,
      }),
    })

    const doc = promptDoc()
    clearComposers()
    setMentionSelections([]) // @引用已拆桶进 mentionsPayload,清空选择态
    // chip 不随发送复位(纯常驻,对齐 GPT/Gemini 工具模式,只手动 × 取消)

    // busy/retry 时入队(SPEC-INS-007 §3.3.3):FIFO 多容量,push 追加,idle 后逐条 flush。
    // SPEC-INS-023:队列项带 skills/files,flush 时重新注入,排队不丢 @引用。
    // SPEC-INS-027:drain 已迁到全局 runner(insight 页可能已卸载),故入队即固化发送所需的
    // directory / model / chip——不能再等到 flush 时读页面态(那时可能没有页面)。
    if (isWorking()) {
      const request = local.model.request()
      // SPEC-INS-027 §3.7:把**上传的附件**快照进这条排队消息(搬进会话目录 + 从共享附件栏移除),
      // 使其随该条消息一起 drain——不再靠 flush 时从附件栏顺手抓(多条排队会绑错、且页面无关 runner
      // 读不到附件栏 → 文件丢失,正是内网测出的回归)。附件此刻必为 done(上方 hasUploadingAttachments 拦截)。
      const done = attachments().filter((a) => a.status === "done")
      const snap = await snapshotAttachmentsForQueue(done, params.id, projectDir())
      if (done.length > 0) {
        revokeAllPreviews()
        filesById.clear()
        setAttachments([])
        if (snap.uploads.length > 0) setFilesRefreshKey((k) => k + 1)
      }
      setQueueFor(params.id, (q) => [
        ...q,
        {
          text,
          doc,
          skills: mentionSkills,
          files: mentionFileRefs,
          directory: projectDir(),
          ...request,
          chip: chipPayload,
          pluginTool: pluginToolSelection(),
          workflow: activeWorkflowIntent(),
          uploads: snap.uploads.length ? snap.uploads : undefined,
          images: snap.images.length ? snap.images : undefined,
        },
      ])
      octoLog("[octo:queue] enqueued", {
        sessionID: params.id,
        len: text.length,
        depth: queue().length,
        hasChip: !!chipPayload,
        uploads: snap.uploads.length,
        images: snap.images.length,
      })
      setPluginToolSelection(null)
      setWorkflowIntent(null)
      return
    }

    const teamOnFirstTurn = !params.id && pendingTeamEnabled()
    let sid = params.id
    if (!sid) {
      // 首次发送:navigate 会触发 session 切换 effect,标记一下让它别抢清这批待发送附件
      sendingNavigation = true
      sid = await createAndNavigate()
      if (!sid) { sendingNavigation = false; return }
    }
    if (teamOnFirstTurn) {
      try {
        await composition.teamTaskEnabled(sid, true)
        setPendingTeamEnabled(false)
      } catch (error) {
        setComposerContent(
          text,
          queuedMentions({ text, skills: mentionsPayload?.skills, files: mentionsPayload?.files }),
        )
        setPrompt(text)
        showToast({
          title: language.t("native.team.enableFailed"),
          description: language.t("native.team.enableFailedDescription"),
        })
        return
      }
    }
    autoScroll.forceScrollToBottom()
    await sendMessage(sid, text, chipPayload, mentionsPayload)
  }

  // SPEC-INS-027:队列 flush(drain)已迁到应用根常驻的全局 runner(pages/insight/queue-runner.tsx +
  // octoapp/utils/session-queue-runner.ts)。此前这里有两处 in-page flush 触发器——
  //   ① `on(isBusy,…,{defer})` busy→idle 边沿触发;② `on(()=>params.id,…)` 切会话补触发——
  // 都随 insight 页面卸载被 dispose,导致「切到 /skills 或相邻 agent tab 后会话跑完、排队卡死」
  // (根因/方案见 SPEC-INS-027)。现由全局 runner level-triggered + per-session in-flight 守卫接管,
  // 页面组件只负责入队(handleSubmit)/ 展示(队列条)/ 取消(removeQueued / handleAbort)。

  // 单条移除:剔除该条;输入框为空时回填便于编辑,非空则直接丢弃不覆盖草稿(SPEC-INS-007 §3.3.4)
  function removeQueued(index: number) {
    if (steeringQueue()) return
    const item = queue()[index]
    if (item === undefined) return
    setQueueFor(params.id, (q) => q.filter((_, i) => i !== index))
    trackInsight("message-queue-remove", { sessionId: params.id, remainingCount: queue().length })
    // 输入框为空才回填(编辑器覆盖式);非空不覆盖草稿。
    // 引用随文本一并还原成胶囊 —— 只回填文本会让 @名 变成失效的纯文本残留,用户无从察觉引用已丢。
    if (!prompt().trim()) {
      const doc = queuedDoc(item)
      pmRefWelcome?.replaceDoc(doc, "end")
      pmRefConv?.replaceDoc(doc, "end")
      if (pluginToolSelection() === null && item.pluginTool) setPluginToolSelection(item.pluginTool)
      if (workflowEntryAvailable() && workflowIntent() === null && item.workflow) setWorkflowIntent(item.workflow)
    }
    // SPEC-INS-027 §3.7:取消排队 = 回到编辑态,把随这条消息快照走的附件也还原到附件栏(栏为空才还原,
    // 不覆盖用户正在选的附件),使编辑后可原样重发;文件本就在会话目录、不会丢,这里补回可见的 chip。
    if (attachments().length === 0 && (item.uploads?.length || item.images?.length)) {
      const restored: Attachment[] = [
        ...(item.uploads ?? []).map((u) => ({
          id: crypto.randomUUID(),
          filename: u.filename,
          mime: "",
          // SPEC-INS-032:还原入队时快照的字节数,**不能退化成 0** —— size 是内联分层判定
          // (decideInlineStrategy)的输入,归零会让「排队 10 份大文档 → 取消 → 重发」这条路径
          // 算出 totalBytes=0、误判成可内联,把本该分治的材料全塞进上下文,而且是静默的。
          size: u.bytes ?? 0,
          status: "done" as const,
          path: u.path,
        })),
        ...(item.images ?? []).map((im) => ({
          id: crypto.randomUUID(),
          filename: im.filename,
          mime: im.mime ?? imageMimeFor(im.filename),
          size: 0,
          status: "done" as const,
          path: im.path,
          // 还原后的缩略图走 local://(文件仍在会话 uploads 目录);原 S3 url 链路已移除。
          previewUrl: pathToLocalUrl(im.path),
        })),
      ]
      setAttachments(restored)
    }
    octoLog("[octo:queue] removed", { index, remaining: queue().length })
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
      if (lastUser?.id !== messageID) return
      if (!last || last.role !== "assistant" || last.parentID !== messageID) return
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

  // M15 T8: turn one local queued item into native guidance. The local row is
  // removed first so the global queue runner cannot deliver it a second time.
  // The native runtime's queue is the single delivery party for the steered
  // message; a failed prompt send puts the original local row back.
  async function steerQueued(index: number) {
    const item = queue()[index]
    const sessionID = params.id
    if (!item || !sessionID || nativeEngine() !== "native" || !isBusy() || steeringQueue()) return
    setSteeringQueue(true)
    setQueueFor(sessionID, (q) => q.filter((_, i) => i !== index))
    let accepted = false
    let steerError: unknown
    try {
      const currentServer = server.current
      const reconcileClient = currentServer
        ? createAgentTaskClient({ ...currentServer.http, directory: sdk.directory })
        : undefined
      await sendQueuedItem(globalSDK, sessionID, item, globalSync.data.path.home, async (messageID) => {
        accepted = true
        try {
          if (!reconcileClient) throw new Error(language.t("insight.queue.steerFailed"))
          let outcome = await reconcileSubmitReceipt(reconcileClient, sessionID, messageID)
          for (let attempt = 0; attempt < 10 && (outcome.status === "unknown" || outcome.status === "retry"); attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 200))
            outcome = await reconcileSubmitReceipt(reconcileClient, sessionID, messageID)
          }
          if (outcome.status !== "queued" || !outcome.messageId) {
            throw new Error(language.t("insight.queue.steerFailed"))
          }
          await composition.queueAction(sessionID, { itemId: outcome.messageId, action: "steer" })
        } catch (error) {
          steerError = error
        }
      })
    } catch (error) {
      setQueueFor(sessionID, (q) => {
        const next = [...q]
        next.splice(Math.min(index, next.length), 0, item)
        return next
      })
      setSteeringQueue(false)
      showToast({
        title: language.t("insight.queue.steerFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
      return
    }
    setSteeringQueue(false)
    if (steerError) {
      showToast({
        title: language.t("insight.queue.steerFailed"),
        description: language.t("insight.queue.steerQueued"),
      })
      return
    }
    if (accepted) trackInsight("message-queue-steer", { sessionId: sessionID })
  }

  async function handleAbort() {
    const sid = params.id
    if (!sid || abortPending()) return
    tracker.interaction({ module: "insight", name: "message-abort" })
    // 只停止当前轮；队列保留，由全局 runner 在回到 idle 后继续下一条。
    setAbortPending(true)
    try {
      await sdk.client.session.abort({ sessionID: sid })
    } catch (error) {
      // C05: a failed stop must not look like a finished one; the stop key
      // stays available while the turn is busy, so the user can try again.
      showOctoToast({
        title: language.t("native.stop.turnFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "error",
      })
    } finally {
      setAbortPending(false)
    }
  }

  // 输入框空 + AI 忙(含 retry)→ 发送键变为停止键;retry 期间同样可点终止
  const stopping = createMemo(() => isWorking() && !prompt().trim() && !hasUploadingAttachments())

  // 发送键禁用:空输入或附件上传中(chip 选中不豁免——空输入一律不可发送,与业界一致)
  const sendDisabled = createMemo(() =>
    isInsightSendDisabled({
      stopping: stopping(),
      settling: sessionSettling(),
      contextBlocked: false,
      text: prompt(),
      uploading: hasUploadingAttachments() || assetsPending(),
    }),
  )

  // 注:方案 B 换 ProseMirror 后,输入法合成、Enter 发送、退格删胶囊、@ 面板开关均由编辑器内部处理
  // (Enter keymap → onSubmit;atomKeymap 退格删原子节点;mention-trigger 插件管面板);此处不再需要 textarea 版键盘/合成逻辑。

  // ── 附件管理 ─────────────────────────────────────────────

  let fileInputRef!: HTMLInputElement
  // id -> File，保留原 File 引用以支持重传（不进 Attachment 类型避免污染 chip 渲染）
  const filesById = new Map<string, File>()

  // 释放当前所有图片附件的缩略图 objectURL（避免内存泄漏）。清空附件前调用。
  function revokeAllPreviews() {
    for (const a of attachments()) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl)
  }

  function addAttachments(files: File[], method: "picker" | "drop" | "paste") {
    // 外网模型:仅允许 .txt .html .md .png .jpg .jpeg,单文件 ≤ 2MB;白名单内图片超 1MB 放行走自动压缩,
    // 非图片与白名单外格式(含 gif/webp)仍按原校验拒绝并 toast 提示
    const isExternal = !!local.model.current()?.isExternal
    const accepted = isExternal
      ? files.filter((file) => {
          const compressible = file.size > INSIGHT_IMAGE_MAX && ["png", "jpg", "jpeg"].includes(getExt(file.name))
          const err = compressible ? null : validateFileForExternal(file)
          if (err) {
            showInsightNotice(
              "info",
              language.t("toast.insight.uploadFailed", {
                name: file.name,
                message: externalUploadErrorMessage(err, language.t),
              }),
            )
            return false
          }
          return true
        })
      : files
    const slots = MAX_ATTACHMENTS - attachments().length
    // 超过 10 个:提示并截断到剩余槽位(单次超额取前 N 个);已满则只提示不新增
    if (accepted.length > slots) {
      showToast(language.t("toast.insight.maxUploadFiles", { count: MAX_ATTACHMENTS }))
    }
    if (slots <= 0) return
    const toAdd = accepted.slice(0, slots)
    for (const rawFile of toAdd) {
      // 不再做客户端文件名清洗（原为防内网上传服务把原始名拼进 URL）：字符集安全改由服务端
      // 合同 v2 保证（uuid key + 下载走自有域名，见 file-upload.md 顶部提案）。
      const file = rawFile
      const id = crypto.randomUUID()
      const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : ""
      // mime 兜底按**扩展名**查表(imageMimeFor,评审 P2 修复):粘贴/某些拖拽源 file.type 为空,
      // 笼统给 image/png 会把 jpg/gif/webp 错标成 png,落库 media_type 与实际字节不符。
      const mime = file.type || imageMimeFor(file.name)
      tracker.interaction({
        module: "insight",
        name: "attachment-add",
        extend: JSON.stringify({ method, fileType: ext, fileSize: file.size }),
      })
      // 外网模型已在上方完成校验；内网允许任意格式，保留文件校验。图片 5MB 上限改走自动压缩(对齐 design 页)。
      const validationErr = isExternal ? null : validateInsightFile(file)
      if (validationErr) {
        // 客户端校验失败:不存 File,标 retriable=false → chip 不显示重试,只能删除重选
        octoWarn("[octo:upload] client-validate rejected", {
          id, filename: file.name, code: validationErr.code, message: validationErr.message,
        })
        setAttachments((prev) => [
          ...prev,
          { id, filename: file.name, mime, size: file.size, status: "error", error: insightUploadErrorMessage(validationErr, language.t), retriable: false },
        ])
        continue
      }
      // SPEC-INS-015 路由分流(spec docs/specs/infra/insight-file-passing.md):
      //   图片(③)与非图片同链路导入 worktree 拿本地 path(2026-09 去 S3)——图片不再 change 即传,
      //   发送时产出 vision FilePart{url:file://…},服务端读盘转 base64。区别只在图片给即时
      //   objectURL 缩略图(附件条 FileTypeIcon 有 previewUrl 时渲染)。
      // filesById 存原始 rawFile:导入靠它取真实本地路径,重试复用。展示名走 filename。
      const image = isImageFile(file.name)
      // 超限图片静默压缩(对齐 design 页):上限统一 1MB(内外网一致),产物保持原格式;
      // 先挂 uploading chip,压缩成功更新元数据再导入;GIF/压不动回退超限报错。previewUrl 用原图,压缩不影响缩略图。
      if (image && file.size > INSIGHT_IMAGE_MAX) {
        setAttachments((prev) => [
          ...prev,
          { id, filename: file.name, mime, size: file.size, status: "uploading", previewUrl: URL.createObjectURL(rawFile) },
        ])
        void compressOversizedImage(id, rawFile, INSIGHT_IMAGE_MAX)
        continue
      }
      filesById.set(id, rawFile)
      const previewUrl = image ? URL.createObjectURL(rawFile) : undefined
      setAttachments((prev) => [
        ...prev,
        { id, filename: file.name, mime, size: file.size, status: "uploading", previewUrl },
      ])
      // 不 eager 上传:只拷进 .octo/tmps(预会话落地区本地副本,SPEC-INS-014 §4.1.2)。
      // done 带 path,发送时非图片进 [附件] 清单、图片产 FilePart{url:file://},
      // 都 rename 进 .octo/<sessionId>/uploads(见 doSendPrompt);插件在模型调 MCP 时才按需上传(④)。
      void doImport(id, rawFile, file.name)
    }
  }

  /** 超限图片压缩导入(对齐 design 页):计数驱动输入框上方提示,压缩产物回写 filesById 供 retryUpload 复用。
   *  maxSizeBytes 为目标上限(当前统一 1MB);产物保持原格式,外网白名单(png/jpg/jpeg)天然兼容。 */
  async function compressOversizedImage(id: string, rawFile: File, maxSizeBytes: number) {
    const compressed = await compressImageWithNotice(rawFile, maxSizeBytes)
    if (!compressed) {
      setAttachments((prev) => prev.map((a) => a.id === id
        ? { ...a, status: "error", error: `图片超过 ${Math.round(maxSizeBytes / 1024 / 1024)}MB 上限，请压缩后重新上传`, retriable: false }
        : a))
      return
    }
    // retryUpload 从 filesById 取文件,必须换成压缩产物,重试才不会拿原图再撞限制
    filesById.set(id, compressed)
    tracker.interaction({ module: "insight", name: "image-auto-compress", extend: JSON.stringify({ before: rawFile.size, after: compressed.size, format: compressed.type }) })
    setAttachments((prev) => prev.map((a) => a.id === id
      ? { ...a, filename: compressed.name, mime: compressed.type, size: compressed.size }
      : a))
    void doImport(id, compressed, compressed.name)
  }

  // 把源文件(图片与非图片同链路)导入 worktree 的 .octo/tmps/(SPEC-INS-014 §4.1 磁盘流式拷贝,
  // 原样不转格式,预会话落地区),拿到本地绝对路径写进附件(SPEC-INS-015:非图片供 [附件] 清单/
  // 插件按需上传 S3;图片发送时产 FilePart{url:file://},服务端读盘转 base64)。
  //   - 成功:status=done + path(磁盘来源走拷贝;剪贴板内存 blob 走 writeFileToWorktree 字节写入)
  //   - 真失败(拷贝/写入抛错):status=error + retriable(瞬态错误,重试有意义),打点 success:false
  //   - 降级(无 projectDir / 非桌面 / preload 未暴露写入 IPC)——环境性条件,重试必然同错:
  //     非图片 → done 但无 path,不报错(不破坏 __dev),该文件不进清单、MCP 不可用,打点 localized:false;
  //     图片   → 标 error + retriable:false(无 path = 发送必静默丢,响亮失败;引导改走文件选择器),
  //              打点 success:false + reason 对齐 UI(2026-09 修复:此前报 success:true 与 error chip 矛盾)
  async function doImport(id: string, rawFile: File, filename: string) {
    const kind = isImageFile(filename) ? ("image" as const) : ("file" as const)
    try {
      const dest = await copySourceToWorktree(filename, rawFile)
      if (!dest) {
        octoWarn("[octo:upload] imported without local path (degraded: no projectDir / non-desktop / old preload)", {
          id, filename,
        })
        if (isImageFile(filename)) {
          tracker.interaction({
            module: "insight",
            name: "attachment-import-result",
            extend: JSON.stringify({ success: false, kind, reason: "no-local-path" }),
          })
          setAttachments((prev) =>
            prev.map((a) =>
              a.id === id
                ? {
                    ...a,
                    status: "error",
                    error: "当前环境无法导入该图片，请从文件选择器选择文件",
                    retriable: false,
                  }
                : a,
            ),
          )
          return
        }
        // 非图片降级:done 但无 path(UI 与打点口径一致——导入"成功"但未本地化)
        tracker.interaction({
          module: "insight",
          name: "attachment-import-result",
          extend: JSON.stringify({ success: true, localized: false, kind }),
        })
      } else {
        tracker.interaction({
          module: "insight",
          name: "attachment-import-result",
          extend: JSON.stringify({ success: true, localized: true, kind }),
        })
      }
      // 展示名/清单名对齐磁盘落地名(sanitize + 撞名后缀以磁盘为准)。三名不一致时,模型可能从
      // extract_document 的路径里抄到磁盘 basename,而插件键表里只有清单名 → 不替换、裸文件名直通 MCP。
      // split 兼容 Windows 反斜杠路径(渲染进程无 node:path)。
      const landedName = dest?.split(/[\\/]/).pop()
      setAttachments((prev) =>
        prev.map((a) =>
          a.id === id
            ? { ...a, status: "done", path: dest ?? undefined, filename: landedName || a.filename, error: undefined }
            : a,
        ),
      )
    } catch (err) {
      console.error("[octo:upload] import to worktree failed", { id, filename, err })
      tracker.interaction({
        module: "insight",
        name: "attachment-import-result",
        extend: JSON.stringify({ success: false, kind, reason: "write-failed" }),
      })
      // 已发起过导入(rawFile 在 filesById):标 retriable=true → chip 显示重试
      setAttachments((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status: "error", error: "导入失败，请重试", retriable: true } : a)),
      )
    }
  }

  // 把源文件拷贝进 worktree 的 .octo/tmps/(预会话落地区),返回本地绝对路径。不需要 sessionId
  // (选中时可能还没有真实会话,发送时统一由 doSendPrompt rename 进真会话目录 §4.1.2)。
  // 实现在 utils/worktree-import.ts(注入依赖的纯函数,四分支有单测覆盖,评审 P2-2);
  // 本函数只是注入 getDesktopApi()/projectDir() 的薄壳。
  async function copySourceToWorktree(filename: string, srcFile: File): Promise<string | null> {
    return importFileToWorktree({ filename, file: srcFile }, { baseDir: projectDir(), api: getDesktopApi() })
  }

  function removeAttachment(id: string) {
    const att = attachments().find((a) => a.id === id)
    tracker.interaction({
      module: "insight",
      name: "attachment-remove",
      extend: JSON.stringify({ stage: att?.status === "done" ? "uploaded" : "pending" }),
    })
    if (att?.previewUrl) URL.revokeObjectURL(att.previewUrl) // 释放图片缩略图 objectURL
    filesById.delete(id)
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }

  function retryUpload(id: string) {
    const file = filesById.get(id)
    const att = attachments().find((a) => a.id === id)
    if (!file || !att) {
      // 客户端 validate 失败的 chip 没有原 File，无法重试；用户应删除重新选。
      // 正常情况下这类 chip 已隐藏重试按钮(retriable=false),走到这里属兜底,打日志便于排查。
      octoWarn("[octo:upload] retry skipped: no original File (client-validation chip)", { id })
      return
    }
    tracker.interaction({ module: "insight", name: "attachment-retry" })
    setAttachments((prev) =>
      prev.map((a) => (a.id === id ? { ...a, status: "uploading", error: undefined, retriable: undefined } : a)),
    )
    // 图片与非图片同链路:重新导入 worktree(2026-09 起图片不再有独立的 S3 重传路径)。
    octoLog("[octo:upload] retry import", { id, filename: att.filename })
    void doImport(id, file, att.filename)
  }

  function handleFileInputChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    if (input.files?.length) {
      addAttachments(Array.from(input.files), "picker")
      input.value = ""
    }
  }

  // 拖动页面内 <img>/网页图片时 Chromium 也会把图片本体塞进 dataTransfer.files,
  // drop 时靠 files 无法与外部文件区分;只能在 types 上判别——从 OS 拖文件进来
  // 只有 "Files",页面元素/网页图片拖动会附带 text/uri-list。带 uri-list 的一律拒收。
  function isExternalFileDrag(e: DragEvent) {
    const types = e.dataTransfer?.types ?? []
    return types.includes("Files") && !types.includes("text/uri-list")
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault()
    if (!isExternalFileDrag(e)) {
      // dropEffect=none:显示禁止光标,且 drop 不触发,顺带挡掉 textarea 默认的 URI 文本插入
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none"
      return
    }
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"
    setIsDragOver(true)
  }

  function handleDragLeave() {
    setIsDragOver(false)
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault()
    setIsDragOver(false)
    if (!isExternalFileDrag(e)) return
    // 同步取出 File 对象引用(drop 结束后 DataTransfer 会被清空);File 对象本身仍有效。
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    request(() => addAttachments(files, "drop"))
  }

  // 粘贴文件与拖拽/选择器共用 addAttachments 的校验和导入链路。
  // 纯文本/含文字的粘贴没有 file item,不拦截,交给 textarea 默认行为。
  function handlePaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (files.length === 0) return
    e.preventDefault()
    request(() => addAttachments(files, "paste"))
  }

  async function handleOpenResult(card: OutputCard) {
    tracker.interaction({
      module: "insight",
      name: "result-card-open",
      extend: JSON.stringify({ cardType: card.type }),
    })
    if (card.source === "path" && card.filePath) {
      const api = getDesktopApi()
      if (api?.fileExists && !(await api.fileExists(card.filePath))) {
        showToast({
          title: language.t("toast.insight.fileNotFound"),
          description: card.fileName ?? card.title,
          variant: "error",
          duration: 3000,
        })
        return
      }
    }
    tabStore.openTab(card)
    focusResultTabs()
  }

  /** 点击会话区附件(文件卡片 / 图片缩略图)→ 右侧 ResultViewer tab 预览(对齐 Design 页)。
   *  本地附件 → handleOpenLocalFile;URL 附件(FilePart)→ 按 resolveOutputType 路由。 */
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
      tracker.interaction({ module: "insight", name: "preview-attachment", extend: JSON.stringify({ type: "unavailable", ext }) })
      return
    }
    if (att.isLocal && att.path) {
      handleOpenLocalFile(att.path)
      return
    }
    if (!att.url) return
    handleOpenResult({
      id: `att-url-${att.url}`,
      title: att.filename,
      type: resolveOutputType(att.filename, att.mime),
      source: "uri",
      uri: att.url,
      fileName: att.filename,
      mimeType: att.mime,
      content: "",
      createdAt: new Date(),
      fromAttachment: true,
    })
  }

  // ── 长任务卡片操作(spec: docs/specs/ui/task-card.md §6) ──────

  function handleTaskRefresh(taskId: string) {
    const sid = params.id
    if (!sid) return
    if (isBusy()) {
      octoLog("[octo:task] refresh blocked: busy", { taskId })
      return
    }
    if (isInCooldown(taskId)) {
      octoLog("[octo:task] refresh blocked: cooldown", { taskId })
      return
    }
    markRefreshed(taskId)
    tracker.interaction({ module: "insight", name: "task-refresh", extend: JSON.stringify({ taskId }) })
    void sendInjectedPrompt(sid, `查询任务 ${taskId} 的进度`, "task-refresh")
  }

  function handleTaskStop(taskId: string) {
    const sid = params.id
    if (!sid) return
    if (isBusy()) {
      octoLog("[octo:task] stop blocked: busy", { taskId })
      return
    }
    tracker.interaction({ module: "insight", name: "task-stop", extend: JSON.stringify({ taskId }) })
    void sendInjectedPrompt(sid, `终止任务 ${taskId}`, "task-stop")
  }

  /**
   * 把 completed task 转成 1~N 个 OutputCard,每个 resource_link 一张;
   * 无 resource_link 但有 resultText 时,fallback 为单张 markdown inline 卡;
   * 无任何产物时返回空数组(尚未 completed 或异常)。
   */
  function buildOutputCardsFromTask(card: TaskCardEntry): OutputCard[] {
    if (card.status !== "completed") return []
    const baseTitle = `${toolDisplayName(card.toolName)} 结果`
    if (card.resourceLinks.length > 0) {
      return card.resourceLinks.map((link, idx) => ({
        id: `task-${card.taskId}-${idx}`,
        title: link.name || `${baseTitle} ${idx + 1}`,
        type: linkToOutputType(link),
        source: "uri" as const,
        uri: link.uri,
        mimeType: link.mimeType,
        fileName: link.name,
        description: link.description,
        createdAt: card.lastUpdatedAt,
      }))
    }
    if (card.resultText && card.resultText.length > 0) {
      return [{
        id: `task-${card.taskId}`,
        title: baseTitle,
        type: "markdown",
        source: "inline",
        content: card.resultText,
        createdAt: card.lastUpdatedAt,
      }]
    }
    return []
  }

  // 「查看结果」点击时本地还没有产物 → 记下待兑现的 taskId,异步查询拿回文件后由下方 effect 打开
  const [pendingOpenTaskId, setPendingOpenTaskId] = createSignal<string | null>(null)

  function handleTaskOpenResult(taskId: string) {
    const card = taskCards().get(taskId)
    if (!card) {
      octoWarn("[octo:task] openResult: card not found", { taskId })
      return
    }
    const ocs = buildOutputCardsFromTask(card)
    if (ocs.length === 0) {
      // completed 但本地无交付物:典型场景是「对已完成任务点过终止」,拿回的是 stop_task 控制响应而非文件,
      // 用户也从未调过 get_task_result。此时主动发起一次查询,产物到达后由 pendingOpen effect 兑现打开,
      // 而不是让右侧栏空白或显示控制文案。(需求 #72)
      // completed 仍无产物属于异常缺失，保留 warn；其余状态属于正常等待。
      const log = card.status === "completed" ? octoWarn : octoInfo
      log("[octo:task] openResult: no deliverable yet, querying", { taskId, status: card.status })
      const sid = params.id
      if (sid && card.status === "completed" && !isBusy()) {
        setPendingOpenTaskId(taskId)
        tracker.interaction({ module: "insight", name: "task-open-result", extend: JSON.stringify({ taskId, deferred: true }) })
        void sendInjectedPrompt(sid, `查询任务 ${taskId} 的进度`, "task-open-result")
      }
      return
    }
    octoLogLazy(() => ["[octo:task] openResult", {
      taskId,
      count: ocs.length,
      tabs: ocs.map((oc) => ({ type: oc.type, source: oc.source, file: oc.fileName })),
    }])
    tracker.interaction({ module: "insight", name: "task-open-result", extend: JSON.stringify({ taskId }) })
    // 多文件:全部 openTab,激活第一张。
    // 注意:openTab 会按 (uri,type) 去重,ocs[0].id 不一定真进了 tabs(可能命中已有 tab),
    // 故用 openTab 返回的「实际生效 id」激活,避免 activate 指向不存在的 tab 导致右侧栏空白。
    const openedIds = ocs.map((oc) => tabStore.openTab(oc))
    tabStore.activate(openedIds[0])
    focusResultTabs()
  }

  // ── eager 落地(SPEC-INS-014 v4):completed 任务的 MCP 产物「出卡即落」进 outputs,不等用户点开 ──
  // 文件管理「生成文件」段列的是 outputs 磁盘真实文件;此前 uri 产物只在点开渲染时才(部分)落盘,
  // 导致「生成了但没点开」的产物(典型:思维导图 json)在文件管理查无此文件。这里在 taskCards 拿到
  // completed 产物 links 时就落盘,与 UI 是否打开解耦。inline / path 卡不在此列(见 v4:inline 不落盘;
  // path/write 产物由 agent 提示词约定直接写 outputs,前端不搬运)。
  const eagerMaterializedCardIds = new Set<string>()
  createEffect(() => {
    const dir = projectDir()
    const sid = params.id
    // taskCards() 必须先读:早退在它之前会让 Solid 追踪不到该依赖,后续任务产物到达时 effect 不重跑
    // (与 insight-turn outputCards memo 里 parts 先读同一个道理)。
    const cards = [...taskCards().values()]
    if (!dir || !sid) return
    for (const card of cards) {
      if (card.status !== "completed") continue
      for (const oc of buildOutputCardsFromTask(card)) {
        if (oc.source !== "uri" || !oc.uri) continue
        if (eagerMaterializedCardIds.has(oc.id)) continue
        eagerMaterializedCardIds.add(oc.id)
        // 落盘后通知文件管理表格重拉:否则任务产物进了 outputs 目录,列表仍要手动切面板才看得到。
        void materializeUriCardToOutputs(oc, dir, sid).then((r) => {
          notifyMaterializeFailure(r, language.t)
          if (!r.ok || params.id !== sid) return
          // 身份转正(§6.2):任务产物在 pending 期间被点开时,tab 用的是临时 id,此刻绑定磁盘路径
          tabStore.bindLocalPath(r.cardId, r.path)
          setFilesRefreshKey((k) => k + 1)
        })
      }
    }
  })

  // ── 兑现「查看结果」:上面的查询返回真实产物后,把 pendingOpen 的那张任务结果打开并激活 ──
  createEffect(() => {
    const tid = pendingOpenTaskId()
    if (!tid) return
    const card = taskCards().get(tid)
    if (!card) return
    const ocs = buildOutputCardsFromTask(card)
    if (ocs.length === 0) return // 仍未拿到产物,等下一次 taskCards 更新
    setPendingOpenTaskId(null)
    octoLog("[octo:task] openResult fulfilled after query", { taskId: tid, count: ocs.length })
    const openedIds = ocs.map((oc) => tabStore.openTab(oc))
    tabStore.activate(openedIds[0])
    focusResultTabs()
  })

  // ── 自动 openTab(ResultViewer 当前为空时,把会话内所有 completed 任务的产物一次性全开;spec §8.3)──
  // 一进对话右侧栏就铺满本会话生成的全部文件(x,y,m,n…),而不是只开第一个任务、要求用户逐个叉掉
  // 才看到下一个。autoOpenedTaskIds 已记录开过的 task,用户手动关掉后不会再被重新弹开。
  const autoOpenedTaskIds = new Set<string>()
  createEffect(() => {
    if (tabStore.tabs().length > 0) return
    let firstOpenedId: string | undefined
    for (const card of taskCards().values()) {
      if (card.status !== "completed") continue
      if (autoOpenedTaskIds.has(card.taskId)) continue
      const ocs = buildOutputCardsFromTask(card)
      if (ocs.length === 0) continue
      autoOpenedTaskIds.add(card.taskId)
      octoLogLazy(() => ["[octo:task] auto-openResult (viewer empty)", {
        taskId: card.taskId,
        count: ocs.length,
        tabs: ocs.map((oc) => ({ type: oc.type, file: oc.fileName })),
      }])
      const openedIds = ocs.map((oc) => tabStore.openTab(oc))
      if (firstOpenedId === undefined) firstOpenedId = openedIds[0]
    }
    if (firstOpenedId !== undefined) {
      tabStore.activate(firstOpenedId)  // 激活首个任务的首张,其余作为待选 tab 并存
      focusResultTabs()
    }
  })

  // ── 全链路 console diff:taskCards 变化时打快照 ──────────────
  let lastTaskSnapshot = new Map<string, string>()
  createEffect(() => {
    const current = taskCards()
    const currentSnap = new Map<string, string>()
    for (const [id, card] of current) {
      currentSnap.set(id, `${card.status}|${card.message ?? ""}`)
    }
    // diff:状态变化的卡片
    const changes: Array<{ taskId: string; from: string | null; to: string }> = []
    for (const [id, sig] of currentSnap) {
      const prev = lastTaskSnapshot.get(id) ?? null
      if (prev !== sig) changes.push({ taskId: id, from: prev, to: sig })
    }
    for (const id of lastTaskSnapshot.keys()) {
      if (!currentSnap.has(id)) changes.push({ taskId: id, from: lastTaskSnapshot.get(id)!, to: "gone" })
    }
    if (changes.length > 0) {
      octoLogLazy(() => ["[octo:task] aggregate diff", {
        sessionID: params.id,
        total: current.size,
        changes,
        snapshot: Array.from(current.values()).map((c) => ({
          taskId: c.taskId,
          tool: c.toolName,
          status: c.status,
          message: c.message,
          anchor: c.anchorUserMessageID,
          resourceLinkCount: c.resourceLinks.length,
          hasResultText: !!c.resultText,
        })),
      }])
    }
    lastTaskSnapshot = currentSnap
  })

  // (方案 B)ProseMirror 编辑器自带 min/max-height + overflow 自适应,不再需要 textarea 版高度计算。

  const maxAttachments = () => attachments().length >= MAX_ATTACHMENTS
  function hasUploadingAttachments() {
    return attachments().some((a) => a.status === "uploading")
  }

  const { request, gate } = useUploadRiskGate({ module: "insight" })
  const [lastOpenedPopover, setLastOpenedPopover] = createSignal<"addon" | "model">()
  const addonScope = () => JSON.stringify([projectDir(), params.id, projectSelection()?.product?.id])
  const renderAddonMenu = () => (
    <Show when={addonScope()} keyed>{_scope =>
      <InsightAddonMenu
        closeWhen={lastOpenedPopover() === "model"} onOpen={() => setLastOpenedPopover("addon")}
        directory={projectDir()} sessionId={params.id} productId={projectSelection()?.product?.id}
        editor={() => pmRefWelcome?.isAlive() ? pmRefWelcome : pmRefConv?.isAlive() ? pmRefConv : undefined}
        skills={insightSkills()} skillsLoading={skillsLoading()} loadSkills={loadInsightSkills}
        selections={mentionSelections()}
        maxAttachments={maxAttachments()} onAttachment={() => { if (!maxAttachments()) fileInputRef.click() }}
        onPending={pending => setAddonState("pending", pending)}
        mcpSelection={mcpSelection()} onMcpSelect={handleMcpSelect} onMcpClear={handleMcpClear}
        onOpenPlugins={(pluginTab) =>
          dialog.show(() => <DialogSettings initialTab="plugins" initialPluginTab={pluginTab} />)
        }
        pluginToolSelection={pluginToolSelection()}
        onPluginToolSelect={(selection) => setPluginToolSelection(selection)}
        onPluginToolClear={() => setPluginToolSelection(null)}
        onWorkflowIntent={() => toggleWorkflowIntent()}
        workflowAvailable={workflowEntryAvailable()}
      />
    }</Show>
  )

  // ResultViewer 渲染在两处复用:常态 inline(不传 onCollapse,TabBar 无收起按钮;收起由会话 header「文件管理」按钮触发)与窄屏抽屉(收起按钮=关抽屉)。
  // 二者按宽度互斥挂载(抽屉仅在 rightCollapsed 时可开,此时 inline 的 panelInline 恒为 false)。
  const renderResultViewer = (onCollapse?: () => void) => (
    <ResultViewer
      productId={projectSelection()?.product?.id}
      onEditPrompt={async (sessionId, prompt, source) => {
        if (params.id !== sessionId || isWorking()) throw new Error("会话状态已变化，请重试")
        await doSendPrompt(sessionId, prompt, { consumeAttachments: false, source, throwOnError: true })
      }}
      working={isWorking()}
      tabs={tabStore.tabs()}
      activeId={tabStore.activeId()}
      onActivate={handleActivateTab}
      onClose={handleCloseTab}
      onCacheContent={tabStore.cacheContent}
      onCollapse={onCollapse}
      onSetViewMode={tabStore.setViewMode}
      viewMode={resultViewMode()}
      fileDropDivider={onCollapse ? undefined : fileDropDivider()}
      onViewModeChange={setResultViewMode}
      onOpenLocalFile={openFileFromManager}
      onAddToSession={addInsightFileToSession}
      onCloseTabsByPath={closeTabsByPath}
      onRemoveAttachmentsByPath={removeAttachmentsByPath}
      refreshKey={filesRefreshKey()}
      onFilesRefresh={() => setFilesRefreshKey((k) => k + 1)}
      onRefresh={() => setFilesRefreshKey((k) => k + 1)}
    />
  )

  // DataProvider 不传 onNavigateToSession / onSessionHref(SPEC-INS-021 §1 追加):这两个回调在上游
  // 只被 message-part 的 task 卡片消费,而 insight 里 task 的目标必然是子会话 —— 它不是用户级对话,
  // 不在侧栏列表里(会话列表按类型过滤掉了子代理会话),跳进去就是"没有记录的对话"。两个 prop 都缺席时
  // 上游 clickable() 恒 false → 卡片不渲染 ↗、不生成 <a>,点击与 cmd/中键两条腿一起断在渲染层;
  // 过程仍由 turn 内联的 task 卡片透明展示(§4)。侧栏导航走 session-list 自己的 useNavigate,不经这里。
  // ⚠️ 早先这里传的是"查 sync.data.session 的 parentID 再决定拦不拦"的版本,会漏:会话列表只拉 root
  // (session-load.ts `roots: true`),子会话仅当轮 SSE session.created 才进 store —— 刷新或重开后回看
  // 历史 turn,子会话查不到 → 判定返回 false → 当成根会话放行。别改回那种依赖 store 的写法。
  return (
    <DataProvider data={sync.data} directory={projectDir() || ""}>
      <div class="size-full flex overflow-hidden relative">
        {/* 左侧会话栏(SPEC-INS-010 §11:侧栏归 insight,单独第一列,不混入对话↔面板的 flex) */}
        {/* top 槽注入 UXAI 自家的项目/产品切换器(走 ProjectInfo → DialogProjectOnboarding,
            与 _shell/sidebar.tsx + make/sidebar.tsx 同一实例,onboarding 元数据持久化共用)。
            octo-agent 同位置注入的是同事 fcd100b 那套简版 ProjectInfo(在 project-selector/),
            两仓注入物不同但 InsightSidebar 接口相同,不影响同步。*/}
        <Show when={!sidebarCollapsed()}>
          <InsightSidebar top={<ProjectInfo onOpen={() => trackInsight("navigation-open", { sessionId: params.id, target: "project", source: "sidebar" })} />} bottom={<SidebarFooter />} onWidthChange={setSidebarW} />
        </Show>
        {/* 窄屏左侧栏抽屉:经汉堡唤出,贴左侧;透明点击层兜住抽屉外点击 → 点空白/导航/再点汉堡都关闭。 */}
        <Show when={sidebarCollapsed() && sidebarOverlayOpen()}>
          <div class="absolute inset-0 z-20" onClick={() => setSidebarOverlayOpen(false)} />
          <div class="absolute left-0 top-0 bottom-0 z-30" style={{ "box-shadow": "8px 0 24px rgba(0,0,0,0.12)" }}>
            <InsightSidebar top={<ProjectInfo onOpen={() => trackInsight("navigation-open", { sessionId: params.id, target: "project", source: "sidebar" })} />} bottom={<SidebarFooter />} onWidthChange={setSidebarW} />
          </div>
        </Show>

        {/* 对话↔文件管理区(data-page 作用域;拖拽分隔线相对它左边缘绝对定位,故侧栏必须在它之外) */}
        <div ref={(el) => { gridEl = el }} class="flex-1 min-w-0 flex overflow-hidden relative" data-page="insight">

        {/* ── 中栏:对话面板(对齐 make)────
             面板 inline 时:flex = cRatio;面板不 inline(收起/无会话)时:flex=1 撑满。
             分隔线按 centerW 定位,跟手。 */}
        <div
          class="flex flex-col overflow-hidden relative"
          style={{
            flex: panelInline() ? `${cRatio()} 1 0%` : "1 1 0%",
            "min-width": `${CENTER_MIN}px`,
            background: isDragOver() ? "var(--octo-brand-a3)" : "var(--octo-surface-page)",
            outline: isDragOver() ? "inset 0 0 0 2px var(--octo-brand-a25)" : "none",
          }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
            <Show when={sidebarCollapsed() && !(params.id && userMessages().length > 0)}>
              <button
                type="button"
                onClick={toggleSidebarDrawer}
                title="侧栏"
                class="absolute top-3 left-3 z-10 flex items-center justify-center size-8 rounded-md transition-colors"
                style={{ color: "var(--octo-text-secondary)", background: sidebarOverlayOpen() ? "var(--octo-surface-hover)" : "transparent" }}
              >
                <IconNotepad size={16} />
              </button>
            </Show>
            <Show
              when={params.id && userMessages().length > 0}
              fallback={
                <Show
                  when={sessionMessagesLoaded()}
                  fallback={
                    /* 已有 id 但消息缓存未就绪：显示加载占位,绝不渲染空白。
                       否则切回已存在会话、缓存被清时中间区会整块空白(白屏 bug)。 */
                    <div class="size-full flex items-center justify-center">
                      <SessionLoadErrorGate sessionID={routeParams.id ?? ""} onRetry={retrySessionLoad}>
                        <Show when={sessionLoadFailed()} fallback={<div class="octo-spinner" />}>
                          <SessionLoadErrorPanel onRetry={retrySessionLoad} />
                        </Show>
                      </SessionLoadErrorGate>
                    </div>
                  }
                >
                {/* M10-0-6：加载失败且没有任何已加载消息时，错误态顶替空态（失败页不得显示为空会话）。 */}
                <SessionLoadErrorGate sessionID={routeParams.id ?? ""} onRetry={retrySessionLoad}>
                <div class="size-full flex flex-col items-center justify-center px-8 py-10 overflow-y-auto">
                  <NewSessionView worktree="" title="Octo Insight" subtitle="AI辅助用户洞察研究" />

                  <div style={{ width: "100%", "max-width": "800px" }}>
                    {/* 超限图片自动压缩提示(输入框上方) */}
                    <ImageCompressNotice />

                    {/* @ 面板走 Portal + fixed(编辑器内),脱离本胶囊裁剪 → 胶囊可保留 overflow-hidden 圆角 */}
                    <div
                      class="rounded-[24px] transition-all duration-300 relative group flex flex-col overflow-hidden"
                      style={{
                        border: "1px solid transparent",
                        background: `
                          linear-gradient(var(--octo-surface-page), var(--octo-surface-page)) padding-box,
                          linear-gradient(135deg,
                            rgba(246, 97, 23, 1) 1%,
                            rgba(95, 45, 255, 1) 8%,
                            rgba(61, 93, 255, 1) 22%,
                            rgba(104, 138, 255, 1) 43%,
                            rgba(28, 171, 111, 1) 54%,
                            rgba(61, 93, 255, 1) 87%,
                            rgba(206, 7, 232, 1) 92%) border-box`,
                        "box-shadow": "0 0 5px rgba(0, 0, 0, 0.08), 0 0 10px rgba(74, 81, 255, 0.18), 0 0 20px rgba(89, 74, 255, 0.12)",
                        "min-height": "150px",
                      }}
                    >
                      {/* 附件条在胶囊内部顶部:单行横向滚动,不撑开胶囊 */}
                      <AttachmentBar
                        attachments={attachments()}
                        onRemove={removeAttachment}
                        onRetry={retryUpload}
                      />
                      {/* SPEC-INS-023 方案 B:ProseMirror 编辑器(行内 @ 灰胶囊 + 内置 @ 面板) */}
                      <McpModeBadge selection={mcpSelection()} onClear={() => { handleMcpClear(); focusComposer() }} />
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
                        ref={(el) => (pmRefWelcome = el)}
                        autoInjectMentions={autoInjectMentions()}
                        autofocus
                        platformSkills={insightSkills().platform}
                        customSkills={insightSkills().custom}
                        files={mentionFiles()}
                        skillsLoading={skillsLoading()}
                        mentionSelections={mentionSelections()}
                        setMentionSelections={setMentionSelections}
                        initialDocJSON={promptDoc()}
                        placeholder={mcpSelection()?.preset.placeholder ?? language.t("insight.composer.placeholder")}
                        onContentChange={handleComposerContentChange}
                        onInitialContent={setPrompt}
                        onSubmit={() => void handleSubmit("enter")}
                        onTriggerMention={loadInsightSkills}
                        onMentionOpen={trackMentionOpen}
                        onMentionSelect={handleMentionSelect}
                        onPaste={handlePaste}
                        slashCommands={insightSlashCommands()}
                        onSlashExecute={handleSlashExecute}
                        slashPopoverTitle={language.t("prompt.slash.title")}
                        slashPopoverHint={language.t("prompt.slash.hint")}
                      />

                      <div class="prompt-approval-toolbar flex items-center gap-2 px-4 pb-4 relative z-10">
                        <Show when={!voice.recording()}>
                          <input
                            ref={fileInputRef!}
                            type="file"
                            multiple
                            class="hidden"
                            accept={UPLOAD_ACCEPT}
                            onChange={handleFileInputChange}
                          />
                          {renderAddonMenu()}

                          <ModelSelectorPopover
                            closeWhen={lastOpenedPopover() === "addon"}
                            onOpen={() => setLastOpenedPopover("model")}
                            onModelSelect={(model) => trackInsight("model-select", { sessionId: params.id, ...model })}
                            model={local.model} riskDialog={MakeModelRiskDialog}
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
                              class: `${MODEL_TRIGGER_BASE_CLASS} max-w-[200px]`,
                              "data-action": "prompt-model",
                            }}
                            onClose={() => focusComposer()}
                          >
                            {/* 不渲染 ProviderIcon:内网自部署的 provider id 不在 ui sprite 内会落到
                                synthetic 占位图标,跟 UXAI chat 一致(屏蔽 icon 只显示模型名)。 */}
                            <ModelTriggerLabel model={local.model} />
                          </ModelSelectorPopover>
                          <PermissionApprovalSelect sessionID={params.id} draft={approvalDraft} creatingSession={creatingSession()} />
                        </Show>
                        <VoiceWave input={voice} />

                        <div class="flex items-center gap-1 flex-shrink-0 relative ml-auto">
                          <VoiceInputButton input={voice} />
                          <button
                            type="button"
                            onClick={() => stopping() ? void handleAbort() : void handleSubmit("button")}
                            disabled={sendDisabled()}
                            title={stopping() ? "停止生成" : ((hasUploadingAttachments() || assetsPending()) ? "请等待附件或资产导入完成" : (isWorking() ? "LLM 响应中,发送会进入排队" : undefined))}
                            class="flex-shrink-0"
                            style={{
                              "width": "32px",
                              "height": "32px",
                              "border-radius": "50%",
                              "background-image": stopping() ? "url(/pauseIcon.svg)" : "url(/IconSend-blue.svg)",
                              "background-size": "48.4px auto",
                              "background-position": "-8px -3.5px",
                              "background-repeat": "no-repeat",
                              "background-color": "transparent",
                              "border": "none",
                              "opacity": sendDisabled() ? "0.6" : "1",
                              "cursor": sendDisabled() ? "not-allowed" : "pointer",
                            }}
                          />
                        </div>
                      </div>
                    </div>
                    <Show when={local.model.current()?.isExternal}>
                      <ComplianceNotice />
                    </Show>
                  </div>
                </div>
                </SessionLoadErrorGate>
                </Show>
              }
            >
              {/* 对话面板顶部标题栏（会话标题 + 改名 + 删除） */}
              {/* 收起态唤回浮标：放进 header 行内，与三点菜单同行，避免绝对定位遮挡三点按钮 */}
              <ConversationHeader
                context={{
                  tokens: contextTokens(),
                  limit: contextLimit(),
                  usage: contextUsage(),
                  disabled: contextCompactionDisabled(),
                  onCompact: confirmCompactContext,
                }}
                sidebarToggle={sidebarCollapsed() ? (
                  <button
                    type="button"
                    onClick={toggleSidebarDrawer}
                    title="侧栏"
                    class="flex items-center justify-center size-6 cursor-pointer rounded-md transition-colors"
                    style={{ color: "var(--octo-text-secondary)", background: sidebarOverlayOpen() ? "var(--octo-surface-hover)" : "transparent" }}
                  >
                    <IconNotepad size={16} />
                  </button>
                ) : undefined}
                panelToggle={!!params.id ? (
                  <button
                    type="button"
                    onClick={toggleFilesPanel}
                    title={language.t("fileManager.title")}
                    class="flex items-center justify-center size-6 rounded-md transition-colors cursor-pointer hover:bg-black/5 active:bg-black/10"
                    style={{ color: "var(--octo-text-secondary)" }}
                  >
                    <IconNotepad size={16} />
                  </button>
                ) : undefined}
                terminalToggle={
                  <TerminalToggleButton
                    class="flex items-center justify-center size-6 rounded-md transition-colors cursor-pointer hover:bg-black/5 active:bg-black/10"
                    style={{ color: "var(--octo-text-secondary)" }}
                  />
                }
              />

              {/* 消息列表（autoScroll 挂在 scrollRef 容器，contentRef 挂在内容 div） */}
              <div class="relative flex-1 min-h-0">
                <ScrollView
                  class="h-full"
                  style={{ background: "var(--octo-surface-page)", padding: "0 12px" }}
                  viewportRef={(el) => {
                    scrollContainerEl = el
                    setChatElements("viewport", el)
                    autoScroll.scrollRef(el)
                  }}
                  onScroll={autoScroll.handleScroll}
                  onMouseUp={autoScroll.handleInteraction}
                >
                  <div
                    ref={(el) => {
                      setChatElements("content", el)
                      autoScroll.contentRef(el)
                    }}
                    class="py-3 flex flex-col gap-0 w-full mx-auto"
                    style={{ "max-width": "800px" }}
                  >
                    <For each={userMessageIDs()}>
                      {(msgID) => (
                        <InsightTurn
                          sessionID={params.id!}
                          messageID={msgID}
                          status={sessionStatus()}
                          active={isBusy()}
                          compactDisabled={contextCompactionDisabled()}
                          onCompact={confirmCompactContext}
                          onSessionContinue={() => continueSession(params.id!, msgID)}
                          onOpenResult={handleOpenResult}
                          onOpenAttachment={handleOpenAttachment}
                          onPluginInstall={(intent) => {
                            requestPluginInstall(intent)
                            dialog.show(() => <DialogSettings initialTab="plugins" />)
                          }}
                          taskCards={taskCardsByAnchor().get(msgID) ?? []}
                          onTaskRefresh={handleTaskRefresh}
                          onTaskStop={handleTaskStop}
                          onTaskOpenResult={handleTaskOpenResult}
                          resolveTaskLinks={(taskId) => taskCards().get(taskId)?.resourceLinks}
                          onFilesRefresh={() => setFilesRefreshKey(k => k + 1)}
                          onMaterialized={(cardId, localPath) => tabStore.bindLocalPath(cardId, localPath)}
                        />
                      )}
                    </For>
                  </div>
                </ScrollView>
                <TurnAnchorNav
                  messages={userMessages()}
                  sessionID={params.id}
                  viewport={() => chatElements.viewport}
                  content={() => chatElements.content}
                />
                <div
                  class="absolute bottom-0 left-0 right-0 pointer-events-none z-[1]"
                  style={{
                    height: "24px",
                    background: "linear-gradient(180deg, rgba(255,255,255,0) 0%, rgba(255,255,255,1) 100%)",
                  }}
                />
              </div>

              {/* 输入区(居中 reading-width,与消息列表对齐) */}
              <div class="flex flex-col min-h-0 p-4 w-full mx-auto" style={{ "max-width": "800px" }}>
                {/* 阻塞 Dock(权限 + 答题)与队列条同处一个可滚动区(6px 细滚动条):
                    question 工具与队列同时出现、总高溢出时由此区吸收,不再挤压下方 composer
                    输入框(shrink-0 始终完整可见)。 */}
                <div class="flex-1 min-h-0 overflow-y-auto octo-input-docks">
                  {/* 权限询问 Dock(SPEC-INS-021 §2):如读取工作区以外的文件需用户确认,
                      否则服务端 ask 阻塞、界面停在「正在探索」(spec §0.2 贴路径卡死) */}
                  <InsightPermissionDock sessionID={params.id} />
                  {/* 答题 Dock(SPEC-INS-025):模型调 question 工具时服务端阻塞等答复,
                      此前 insight 无答题入口 → 会话永久挂起。与上面的权限 Dock 是同级兄弟节点,
                      两者可同时 pending(并行 tool call / task 子代理),正常纵向堆叠、不重叠。 */}
                  <InsightQuestionDock sessionID={params.id} />
                  {/* 队列提示条:busy 时点了发送会先入队,FIFO 多条逐行列出 (SPEC-INS-007 §3.3.4)。
                      与答题/权限 Dock 同处一个滚动区(6px 细滚动条),总高溢出时随 Dock 一起滚动。
                      列表内部(>12 条)另以 4px 滚动条单独滚动。 */}
                  <Show when={nativeEngine() === "native"}>
                    <NativeQueueDock sessionID={params.id ?? ""} />
                  </Show>
                  <Show when={queue().length > 0}>
                    <div class="octo-queue-banner">
                      <span class="octo-queue-banner-label">
                        {steeringQueue() ? language.t("insight.queue.steering") : `排队中 ${queue().length}`}
                      </span>
                      <span
                        data-insight-queue-stop-hint
                        style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #999)" }}
                      >
                        {language.t("insight.queue.stopHint")}
                      </span>
                      <div class="octo-queue-banner-list">
                        <For each={queue()}>
                          {(item, i) => (
                            <div class="octo-queue-banner-item">
                              <span class="octo-queue-banner-index">{i() + 1}</span>
                              <span class="octo-queue-banner-text">{item.text}</span>
                              <Show when={nativeEngine() === "native" && isBusy()}>
                                <button
                                  type="button"
                                  onClick={() => void steerQueued(i())}
                                  class="octo-queue-banner-steer"
                                  disabled={steeringQueue()}
                                  title={language.t("insight.queue.steer")}
                                  aria-label={language.t("insight.queue.steer")}
                                >
                                  {language.t("insight.queue.steerShort")}
                                </button>
                              </Show>
                              <button
                                type="button"
                                onClick={() => removeQueued(i())}
                                class="octo-queue-banner-cancel"
                                disabled={steeringQueue()}
                                title="移除这条(输入框为空时回填,便于编辑)"
                                aria-label="移除排队项"
                              >
                                ×
                              </button>
                            </div>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>
                </div>

                {/* 超限图片自动压缩提示(输入框上方) */}
                <ImageCompressNotice />

                <NativeGoalBar sessionID={params.id ?? ""} onOpenFile={(path) => handleOpenLocalFile(path)} />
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
                    onOpenSession={(id, kind) => navigate(kind === "child" ? `/make/${id}` : `/insight/${id}`)}
                    onOpenFile={handleOpenLocalFile}
                    onReferenceMember={referenceMember}
                    onRedeliverMember={redeliverMember}
                  />
                </Show>
                <Show when={nativeEngine() === "legacy"}>
                  <SessionTaskPlanDock sessionID={params.id} sessionIDs={params.id ? [params.id] : []} />
                </Show>
                <SessionTodoPanel sessionID={params.id ?? ""} />

                {/* @ 面板走 Portal + fixed(编辑器内),脱离本胶囊裁剪 → 胶囊可保留 overflow-hidden 圆角 */}
                <div
                  class="rounded-[16px] shrink-0 transition-all duration-300 relative group flex flex-col overflow-hidden"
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
                    "margin-top": attachments().length > 0 ? "6px" : "0",
                  }}
                >
                  {/* 附件条在胶囊内部顶部:单行横向滚动,不撑开胶囊 */}
                  <SubmitReceiptStatus sessionID={params.id} t={language.t} />
                  <QueuedModelSwitchHint sessionID={params.id} busy={isBusy()} t={language.t} />
                  <AttachmentBar
                    attachments={attachments()}
                    onRemove={removeAttachment}
                    onRetry={retryUpload}
                  />
                  {/* SPEC-INS-023 方案 B:ProseMirror 编辑器(行内 @ 灰胶囊 + 内置 @ 面板) */}
                  <McpModeBadge selection={mcpSelection()} onClear={() => { handleMcpClear(); focusComposer() }} />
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
                    ref={(el) => (pmRefConv = el)}
                    autofocus
                    platformSkills={insightSkills().platform}
                    customSkills={insightSkills().custom}
                    files={mentionFiles()}
                    skillsLoading={skillsLoading()}
                    mentionSelections={mentionSelections()}
                    setMentionSelections={setMentionSelections}
                    initialDocJSON={promptDoc()}
                    placeholder={mcpSelection()?.preset.placeholder ?? language.t("insight.composer.placeholder")}
                    onContentChange={handleComposerContentChange}
                    onInitialContent={setPrompt}
                    onSubmit={() => void handleSubmit("enter")}
                    onTriggerMention={loadInsightSkills}
                    onMentionOpen={trackMentionOpen}
                    onMentionSelect={handleMentionSelect}
                    onPaste={handlePaste}
                    slashCommands={insightSlashCommands()}
                    onSlashExecute={handleSlashExecute}
                    slashPopoverTitle={language.t("prompt.slash.title")}
                    slashPopoverHint={language.t("prompt.slash.hint")}
                  />

                   <div class="prompt-approval-toolbar flex items-center gap-2 px-4 pb-4 relative z-10">
                     <Show when={!voice.recording()}>
                       <input
                         ref={fileInputRef!}
                         type="file"
                         multiple
                         class="hidden"
                         accept={UPLOAD_ACCEPT}
                         onChange={handleFileInputChange}
                       />
                       {renderAddonMenu()}

                       <ModelSelectorPopover
                         closeWhen={lastOpenedPopover() === "addon"}
                         onOpen={() => setLastOpenedPopover("model")}
                         onModelSelect={(model) => trackInsight("model-select", { sessionId: params.id, ...model })}
                         model={local.model} riskDialog={MakeModelRiskDialog}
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
                           class: `${MODEL_TRIGGER_BASE_CLASS} max-w-[200px]`,
                           "data-action": "prompt-model",
                         }}
                         onClose={() => focusComposer()}
                       >
                         {/* 不渲染 ProviderIcon:内网自部署的 provider id 不在 ui sprite 内会落到
                             synthetic 占位图标,跟 UXAI chat 一致(屏蔽 icon 只显示模型名)。 */}
                         <ModelTriggerLabel model={local.model} />
                       </ModelSelectorPopover>
                       <PermissionApprovalSelect sessionID={params.id} draft={approvalDraft} creatingSession={creatingSession()} />
                     </Show>
                     <VoiceWave input={voice} />

                     <div class="flex items-center gap-1 flex-shrink-0 relative ml-auto">
                       <VoiceInputButton input={voice} />
                       <button
                         type="button"
                         onClick={() => stopping() ? void handleAbort() : void handleSubmit()}
                         disabled={sendDisabled()}
                         title={stopping() ? "停止生成" : ((hasUploadingAttachments() || assetsPending()) ? "请等待附件或资产导入完成" : (isWorking() ? "LLM 响应中,发送会进入排队" : undefined))}
                         class="flex-shrink-0"
                         style={{
                           "width": "32px",
                           "height": "32px",
                           "border-radius": "50%",
                           "background-image": stopping() ? "url(/pauseIcon.svg)" : "url(/IconSend-blue.svg)",
                           "background-size": "48.4px auto",
                           "background-position": "-8px -3.5px",
                           "background-repeat": "no-repeat",
                           "background-color": "transparent",
                           "border": "none",
                           "opacity": sendDisabled() ? "0.6" : "1",
                           "cursor": sendDisabled() ? "not-allowed" : "pointer",
                         }}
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

        {/* ── 右栏:文件管理(对齐 make)────
             inline 时:flex = 1−cRatio;收起(响应式/手动)时转抽屉。 */}
        <Show when={panelInline()}>
          {/* 聊天/结果 拖拽分隔线(半侧贴边热区)。
              top/bottom 缩进 20px:避免与 Windows classic 滚动条两端箭头(~17px)热区重合 */}
          <div
            class="absolute flex items-center justify-center group"
            style={{ top: "20px", bottom: "20px", left: `${centerW() - 4}px`, width: "8px", cursor: "col-resize", "z-index": 10 }}
            ref={setFileDropDivider}
            onPointerDown={handleDividerPointerDown}
          />

          {/* ResultViewer:flex:1 跟随 1−cRatio 重排;inline 不传 onCollapse → TabBar 无「收起面板」按钮
              (收起改由会话 header「文件管理」按钮 setPanelCollapsed),仅抽屉态显示该按钮(对齐 make) */}
          <div class="flex min-h-0 min-w-0" style={{ flex: `${1 - cRatio()} 1 0%`, "min-width": `${RIGHT_MIN}px` }}>
            {renderResultViewer()}
          </div>
        </Show>

        {/* 窄屏右栏抽屉——遮罩限在 page-area(absolute inset-0,只盖中栏区):侧栏不在 page-area 内、
            仍可点 → 切会话由 params.id effect 关抽屉,与注释"点空白/切会话/再点按钮都关闭"自洽。
            抽屉本体挂 root(见下),absolute 逃 page-area 的 overflow:hidden、盖在侧栏之上(满足"不被侧栏遮住")。 */}
        <Show when={rightCollapsed() && panelOverlayOpen()}>
          <div class="absolute inset-0 z-20" onClick={() => setPanelOverlayOpen(false)} />
        </Show>
        </div>

        {/* 右栏抽屉本体:挂 root(非 page-area),absolute right:0 top:0 bottom:0 →
            root 在 titlebar 之下流式排列,top:0 即 titlebar 底,不与 titlebar 重叠/争 z(无需硬编码 top);
            脱离 page-area 的 overflow:hidden。宽 = min(650, freeW−24):恒给 page-area 遮罩留 24px 可点
            (窄屏主场景 656<windowW≤946 时,固定 650 会整块盖住遮罩致"点空白关不掉")。 */}
        <Show when={rightCollapsed() && panelOverlayOpen()}>
          <div
            class="absolute right-0 top-0 bottom-0 flex"
            style={{ width: `${Math.min(650, Math.max(0, freeW() - 24))}px`, background: "var(--octo-surface-page)", "box-shadow": "-11px 0 20px 0 rgba(0,0,0,0.08)", "z-index": "32" }}
          >
            {renderResultViewer(() => setPanelOverlayOpen(false))}
          </div>
        </Show>
      </div>

      {gate}
    </DataProvider>
  )
}
