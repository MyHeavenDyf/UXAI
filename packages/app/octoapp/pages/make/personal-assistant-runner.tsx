import { octoInfo } from "@/utils/octo-log"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import { useNavigate } from "@solidjs/router"
import { unwrapMetaTool } from "@opencode-ai/ui/message-part"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useServer } from "@/context/server"
import { useSettings } from "@/context/settings"
import { INSIGHT_AGENT } from "@/constants/agent"
import { assistantRootSession } from "@/utils/assistant-session"
import { tracker } from "@/utils/tracker"
import { kindOf } from "@/components/workspace-switcher"
import { assistantHandlerFor, assistantRunningAccount, assistantSend, currentAccount, isAssistantServiceRunning, isMakeCtxAgent, isSessionPushedByService, mapCtxAgent, readAssistantPhase, startAssistantService, stopAssistantService, type AssistantPhaseSignal } from "@/utils/personal-assistant"
import { sessionQuestionRequest } from "@/pages/session/composer/session-request-tree"
import { parseQuestionAnswers } from "./utils/question-bridge"
import { collectChildConclusions, type TurnMessageLike } from "./utils/turn-children"
import { archiveCodeHtmlFile, isArchivableHtmlWrite } from "./utils/archive-core"
import type { AutoArchiveResult } from "./utils/auto-archive"
import { getSessionModel } from "./utils/make-model-bridge"
import { isMakeContentMounted, markPendingAddressSession } from "./utils/make-mount-bridge"
import { extractReplyText, isTurnAborted, type ReplyMessageLike, type ReplyPartLike } from "./utils/reply-text"
import { sessionTitle } from "@/utils/session-title"
import type { ModelKey } from "@/context/local"
import { isAssetLibraryLoggedIn } from "./utils/asset-upload"
import { getDesktopApi } from "./lib/electron-api"
import { showOctoToast } from "./components/octo-toast"

/**
 * 个人助手服务运行器——headless，挂在 octo.tsx
 * RouterRoot 内（SettingsProvider 之下，与 ChatFollowupQueueRunner 同一常驻模式）。
 *
 * 职责：
 *   - 随「云同步&推送」开关 + 登录态启停 WS 连接（settings 响应式；登录态经
 *     window focus tick 重估——登录发生在 iframe 弹窗，回来时 focus 触发重判）
 *   - MAC 经 desktop IPC getMacAddress 获取；非 Electron / 拿不到 → 不启动
 *     （init 帧 mac 缺省会 INVALID_PARAMS，无意义）
 *   - init 握手 error 帧 → toast 错误 + 关开关 + 停服务（需求方语义）
 *   - 个人助手 message 下行 → 按 ctx.sessionId 直接 prompt 对应 session
 *     （agent octo_make，参照对话框发送方式；对未查看 session 亦有效——
 *     先例 make/index.tsx sendMessage / insight queue-drain 的 scoped client 模式）
 *
 * 模型回复文本推送（上行 send）的挂载态触发面在 Make 页全局 SSE 的 session.idle
 * （需要 sync store 提取回复文本），见 make/index.tsx pushReplyToAssistant；
 * 跨页文本兜底 + 跨页归档在本文件（见上 createEffect 的 drainCodeArchives）。
 */
export function PersonalAssistantRunner() {
  const settings = useSettings()
  const server = useServer()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()

  // 登录态（uiplusToken + userInfo.account）非响应式：focus/storage 时 tick 重估
  const [loginTick, setLoginTick] = createSignal(0)
  makeEventListener(window, "focus", () => setLoginTick((v) => v + 1))
  makeEventListener(window, "storage", () => setLoginTick((v) => v + 1))
  makeEventListener(window, "octo:auth-transition", () => setLoginTick((v) => v + 1))

  const loggedIn = () => loginTick() >= 0 && isAssetLibraryLoggedIn() && !!currentAccount()

  const openWebUrl = (url: string) => {
    const api = getDesktopApi()
    if (typeof api?.openLink === "function") api.openLink(url)
    else window.open(url, "_blank", "noopener")
  }

  const handleInitError = (error: string, msg: string) => {
    tracker.interaction({
      module: "design",
      name: "assistant-fatal-error",
      extend: JSON.stringify({ error, msg: msg.slice(0, 100) }),
    })
    showOctoToast({ title: "云同步&推送连接失败", description: msg || error })
    settings.general.setCloudSyncPush(false)
    stopAssistantService()
  }

  const handleUnbindResult = (ok: boolean, msg: string) => {
    tracker.interaction({
      module: "design",
      name: "assistant-unbind-result",
      extend: JSON.stringify({ ok, msg: msg.slice(0, 100) }),
    })
    if (!ok) {
      showOctoToast({ title: "解绑失败", description: msg || "解绑失败，请稍后重试", variant: "error", persistent: true })
    }
  }

  let prevPhase: AssistantPhaseSignal | undefined
  createEffect(() => {
    const phase = readAssistantPhase()
    if (prevPhase !== undefined && prevPhase !== phase) {
      tracker.interaction({
        module: "design",
        name: "assistant-phase",
        extend: JSON.stringify({ from: prevPhase, to: phase }),
      })
    }
    prevPhase = phase
  })

  const navigate = useNavigate()

  /** question 桥接入站：WeLink 回复回填 pending 问题 */
  const handleQuestionReply = async (questionId: string, sessionId: string, text: string) => {
    const directory = server.projects.last()
    if (!directory) {
      tracker.interaction({ module: "design", name: "assistant-question-miss", extend: JSON.stringify({ questionId }) })
      console.warn("[assistant] 无关联本地文件夹，无法应答问题", { questionId })
      return
    }
    const [store] = globalSync.peek(directory, { bootstrap: true })
    const request = sessionQuestionRequest(store.session, store.question, sessionId, (item) => item.id === questionId)
    if (!request) {
      tracker.interaction({ module: "design", name: "assistant-question-miss", extend: JSON.stringify({ questionId }) })
      console.warn("[assistant] 问题回声迟到（pending 不存在），忽略", { questionId, sessionId })
      return
    }
    const answers = parseQuestionAnswers(request.questions, text)
    const matched = answers.some((answer) => answer.length > 0)
    try {
      await globalSDK.createClient({ directory }).question.reply({ requestID: questionId, answers })
      tracker.interaction({
        module: "design",
        name: "assistant-question-answer",
        extend: JSON.stringify({ questionId, matched }),
      })
    } catch (err) {
      console.warn("[assistant] 问题应答失败", { questionId, err })
      tracker.interaction({
        module: "design",
        name: "assistant-question-answer",
        extend: JSON.stringify({ questionId, matched, error: String(err).slice(0, 100) }),
      })
    }
  }

  /** 入站 prompt 使用 Make 页选择器当前模型（内存桥）；未命中回落服务端默认 */
  const promptModel = (model: ModelKey | undefined) =>
    model
      ? {
          model: {
            providerID: model.providerID,
            modelID: model.modelID,
            ...(model.candidates !== undefined ? { candidates: model.candidates } : {}),
            ...(model.variant ? { variant: model.variant } : {}),
          },
          ...(model.autoCandidates !== undefined ? { autoCandidates: model.autoCandidates } : {}),
        }
      : {}

  /** 下行 message 分发（agent 注册表一级路由 + Make 域逻辑）。 */
  const handleAssistantMessage = (text: string, ctx: Record<string, unknown>, timestamp?: string) => {
    if (!text) return
    const sessionId = typeof ctx.sessionId === "string" ? ctx.sessionId : ""
    const agent = typeof ctx.agent === "string" ? ctx.agent : ""
    // 一级路由：注册表查表（各域经 registerAssistantHandler 认领自己 agent 的裁决权
    // ——Insight 等域不再改本文件源码，独占语义防双投递）。异常隔离：handler 挂掉
    // 不影响连接与观察通道（subscribe 照常多播）。
    const domainHandler = assistantHandlerFor(agent)
    if (domainHandler) {
      void Promise.resolve(domainHandler({ text, ctx, timestamp })).catch((err) =>
        console.warn("[assistant] 域 handler 执行失败", agent, err))
      return
    }
    const questionId = typeof ctx.questionId === "string" ? ctx.questionId : ""
    if (questionId) {
      void handleQuestionReply(questionId, sessionId, text)
      return
    }

    // 入站分发判定:Make 域 ctx.agent(出站统一映射为 "Design";旧帧兼容 octo_make/octo_design)
    const makeCtxAgent = isMakeCtxAgent(agent)
    const trackDispatch = (branch: "session" | "create" | "dropped", hasModel = false) =>
      tracker.interaction({
        module: "design",
        name: "assistant-message",
        extend: JSON.stringify({ branch, agent, hasModel }),
      })
    const directory = server.projects.last()
    if (!directory) {
      trackDispatch("dropped")
      console.warn("[assistant] 无关联本地文件夹，无法分发下行消息", { sessionId })
      return
    }
    // scoped client 必须带 directory（不带会跑在 home 实例、事件落错 store，见 queue-drain 注释）
    const client = globalSDK.createClient({ directory })
    if (makeCtxAgent && sessionId) {
      // 路由目标校验（防幽灵会话）
      void (async () => {
        const [store] = globalSync.peek(directory, { bootstrap: true })
        let target = store.session.find((s) => s.id === sessionId)
        if (!target) {
          try {
            target = (await client.session.get({ sessionID: sessionId })).data
          } catch {
            // 会话已删除/不可达：同样落新建分支（prompt 到已删除会话只会静默失败丢消息）
          }
        }
        const ghost =
          (!target || (target.title ?? "").startsWith("Scheduled:")) && !isSessionPushedByService(sessionId)
        if (ghost) {
          await createAndPrompt(text, promptModel(getSessionModel("")))
          return
        }
        const model = getSessionModel(sessionId)
        trackDispatch("session", !!model)
        await client.session
          .prompt({
            sessionID: sessionId,
            agent: "octo_make",
            parts: [{ type: "text", text }],
            ...promptModel(model),
          })
          .catch((err: unknown) => console.warn("[assistant] 下行消息发送失败", { sessionId, err }))
        // 会话分支补导航：消息落进非当前查看的会话时用户无感知（幽灵感的一半来源）——
        // 回复推送目标的会话被带到前台，看得见、可继续（跨页不跳转，与新建分支同守卫）
        if (isMakeContentMounted()) navigate(`/make/${sessionId}`)
      })()
      return
    }
    if (!agent || !sessionId) {
      void createAndPrompt(text, promptModel(getSessionModel("")))
      return
    }
    trackDispatch("dropped")
    console.warn("[assistant] 下行消息 agent 非 Make 域（Design/octo_make/octo_design），丢弃", { agent, sessionId })
  }

  /** 新建可见会话并发送（缺 ctx / 幽灵会话防路由的共同落点）：草稿态选择器模型；
   *  跨页（MakeContent 卸载期间）只建会话不跳转——不打断用户当前页面。 */
  const createAndPrompt = async (text: string, promptExtra: ReturnType<typeof promptModel>) => {
    const directory = server.projects.last()
    if (!directory) {
      console.warn("[assistant] 新建 session 失败：无关联本地文件夹")
      return
    }
    tracker.interaction({
      module: "design",
      name: "assistant-message",
      extend: JSON.stringify({ branch: "create", agent: "", hasModel: !!Object.keys(promptExtra).length }),
    })
    const client = globalSDK.createClient({ directory })
    try {
      const created = await client.session.create({ directory, agent: "octo_make" })
      const newId = created.data?.id
      if (!newId) {
        console.warn("[assistant] 新建 session 失败（无 id）")
        return
      }
      await client.session.prompt({ sessionID: newId, agent: "octo_make", parts: [{ type: "text", text }], ...promptExtra })
      if (isMakeContentMounted()) navigate(`/make/${newId}`)
    } catch (err) {
      console.warn("[assistant] 新建 session 发送失败", { err })
    }
  }

  const pushReplyWhileUnmounted = async (sessionID: string, directory: string) => {
    if (!isAssistantServiceRunning()) return
    if (isMakeContentMounted()) return
    const client = globalSDK.createClient({ directory })
    const [store] = globalSync.peek(directory, { bootstrap: true })
    // 会话信息：store 命中优先；未命中（服务端创建、客户端未打开——如定时任务会话）拉详情兜底
    let info = store.session.find((s) => s.id === sessionID)
    if (!info) {
      try {
        info = (await client.session.get({ sessionID })).data
      } catch {
        return
      }
    }
    if (!info || info.parentID || info.agent !== "octo_make") return
    // 消息与 parts：store 优先（SSE 实时写入的桶）；空则拉取（ReplyMessageLike 结构等价即可——
    // 提取/中断判定只依赖 id/role/error 字段）
    let messages = (store.message[sessionID] ?? []) as ReplyMessageLike[]
    let partsOf: (mid: string) => ReplyPartLike[] | undefined = (mid) => store.part[mid] as ReplyPartLike[] | undefined
    if (messages.length === 0) {
      try {
        const result = await client.session.messages({ sessionID, limit: 50 })
        const items = (result.data ?? []).filter((x) => !!x?.info?.id) as Array<{
          info: { id: string; role: string; error?: unknown }
          parts: ReplyPartLike[]
        }>
        messages = items.map((x) => x.info)
        partsOf = (mid) => items.find((x) => x.info.id === mid)?.parts
      } catch {
        return
      }
    }
    if (messages.length === 0) return
    if (isTurnAborted(messages)) return
    const prose = extractReplyText(messages, partsOf)
    // 子代理结论(store-only:后台生成期间 SSE 实时写入;重启后缺失的后代跳过——
    // 降级不阻塞主文本)
    const children = collectChildConclusions({
      sessions: store.session,
      messagesOf: (sid) => (sid === sessionID ? messages : (store.message[sid] as TurnMessageLike[] | undefined)),
      partsOf,
      mainSessionID: sessionID,
    })
    if (!prose && children.conclusions.length === 0) return
    const selection = server.projects.lastSelection()
    const ctx = {
      sessionId: sessionID,
      sessionTitle: sessionTitle(info.title) ?? "New session",
      agent: mapCtxAgent(info.agent),
      project: selection?.product?.name ?? "",
      version: selection?.version?.name ?? "",
      folder: directory,
    }
    // 推送序同挂载态:主结论 → 子结论(时序,独立消息,纯文本);无地址(跨页归档休眠,标记待补)
    let sent = prose ? assistantSend(ctx, prose).accepted : false
    for (const child of children.conclusions) {
      sent = assistantSend(ctx, child.text).accepted || sent
    }
    if (sent) {
      markPendingAddressSession(sessionID)
      tracker.interaction({
        module: "design",
        name: "assistant-push",
        extend: JSON.stringify({ sessionId: sessionID, replyLength: prose.length, childCount: children.conclusions.length, archiveCount: 0, fallback: true }),
      })
    }
  }


  // 版本基线（recordArtifactInit/recordToolVersionsAfter）为 MakeContent 专属,此处不做。
  createEffect(() => {
    const directory = server.projects.last()
    if (!directory) return
    const [store] = globalSync.peek(directory, { bootstrap: true })
    const projectScope = () => kindOf(server.projects.list().find((p) => p.worktree === directory)) === "code"
    const archiveRootSid = (sid: string): string => {
      let current = sid
      for (let depth = 0; depth < 5; depth++) {
        const parentID = store.session.find((s) => s.id === current)?.parentID
        if (!parentID) break
        current = parentID
      }
      return current
    }
    const rootSessionTitle = (rootSid: string) => sessionTitle(store.session.find((s) => s.id === rootSid)?.title) ?? "New session"
    /** 归档终态带 path → 实时推送地址消息（ctx 与兜底文本推送同源——pushedSessionIds
     *  自动记录,WeLink 回复路由连续；每地址一条独立消息,URL only——需求 §6） */
    const pushArchiveAddress = (rootSid: string) => (result: AutoArchiveResult) => {
      if (!result.success || !result.path) return
      if (!isAssistantServiceRunning()) return
      const selection = server.projects.lastSelection()
      assistantSend(
        {
          sessionId: rootSid,
          sessionTitle: rootSessionTitle(rootSid),
          agent: mapCtxAgent("octo_make"),
          project: selection?.product?.name ?? "",
          version: selection?.version?.name ?? "",
          folder: directory,
        },
        result.path,
      )
      tracker.interaction({
        module: "design",
        name: "assistant-address-push",
        extend: JSON.stringify({ sessionId: rootSid, crossPage: !isMakeContentMounted() }),
      })
    }
    const toolCallMap = new Map<string, { tool: string; path?: string }>()
    const doneToolPaths = new Map<string, Set<string>>()
    const pendingCodePaths = new Map<string, Set<string>>()
    const accumulateArchivableWrite = (toolName: string, toolPath: string, eventSessionID: string) => {
      if (!isArchivableHtmlWrite(toolName, toolPath, directory, projectScope())) return
      const rootSid = archiveRootSid(eventSessionID)
      const set = pendingCodePaths.get(rootSid) ?? new Set<string>()
      set.add(toolPath)
      pendingCodePaths.set(rootSid, set)
    }
    /** Insight 会话守卫（对齐 MakeContent 的 outsideInsight——dev 合入的语义）：同一目录
     *  的 SSE 含所有 Agent 的工具事件，Insight 会话（octo_insight）的 write 产物由
     *  Insight 助手自建链归档推送（insight/utils/assistant-archive），Design 侧跨页链
     *  不得重复处理（双推 + 身份错乱）。store 命中即判；未命中经 assistantRootSession
     *  拉详情兜底后判定（dev 同款）。 */
    const outsideInsight = (sid: string, run: () => void) => {
      if (!isAssistantServiceRunning()) return
      const root = store.session.find((s) => s.id === archiveRootSid(sid))
      if (root && !root.parentID) {
        if (root.agent !== INSIGHT_AGENT) run()
        return
      }
      const client = globalSDK.createClient({ directory })
      void assistantRootSession(sid, async (sessionID) =>
        store.session.find((s) => s.id === sessionID) ?? (await client.session.get({ sessionID })).data,
      ).then((session) => {
        if (session && session.agent !== INSIGHT_AGENT && isAssistantServiceRunning()) run()
      }).catch((err) => console.warn("[assistant] 无法确认会话归属", err))
    }
    // 与 MakeContent 同款「本轮」边界:子会话 idle 时根主会话仍 busy → 继续累积不
    // drain（防主 turn 内多子会话 idle 分段归档同一文件中间态）;根自身 idle 直接 drain
    const drainCodeArchives = (eventSessionID: string) => {
      const rootSid = archiveRootSid(eventSessionID)
      doneToolPaths.delete(eventSessionID)
      if (rootSid !== eventSessionID && (store.session_status[rootSid]?.type ?? "idle") === "busy") return
      const paths = pendingCodePaths.get(rootSid)
      pendingCodePaths.delete(rootSid)
      if (!paths || paths.size === 0) return
      outsideInsight(rootSid, () => {
        for (const filePath of paths) {
          archiveCodeHtmlFile({
            filePath,
            rootSid,
            sessionTitle: () => rootSessionTitle(rootSid),
            enabled: () => settings.general.cloudSyncPush() && readAssistantPhase() === "ACTIVE",
            onSettled: pushArchiveAddress(rootSid),
          })
        }
      })
    }
    const off = globalSDK.event.on(directory, (event: { type?: string; properties?: unknown }) => {
      const props = (event.properties ?? {}) as Record<string, unknown>
      const eventSessionID = props.sessionID as string | undefined
      if (event.type === "session.idle") {
        if (!eventSessionID) return
        void pushReplyWhileUnmounted(eventSessionID, directory)
        drainCodeArchives(eventSessionID)
        return
      }
      if (!eventSessionID) return
      // v2 工具事件 + v1 partUpdated 双格式（与 MakeContent 全局 SSE 监听器同构;
      // execute_tool 渐进式披露按内层工具名/入参解包）
      if (event.type === "session.next.tool.called") {
        const callID = props.callID as string | undefined
        const rawToolName = props.tool as string | undefined
        const rawInput = (props.input ?? {}) as Record<string, unknown>
        const unwrapped = rawToolName ? unwrapMetaTool(rawToolName, rawInput) : undefined
        const toolName = unwrapped?.tool ?? rawToolName
        const input = (unwrapped?.input ?? rawInput) as Record<string, unknown>
        const toolPath = ((input.path ?? input.filepath ?? input.filePath ?? "") as string) || undefined
        if (callID && toolName) toolCallMap.set(callID, { tool: toolName, path: toolPath })
      } else if (event.type === "session.next.tool.success") {
        const callID = props.callID as string | undefined
        if (!callID) return
        const entry = toolCallMap.get(callID)
        toolCallMap.delete(callID)
        if (!entry?.path) return
        const doneSet = doneToolPaths.get(eventSessionID) ?? new Set<string>()
        if (doneSet.has(entry.path)) return
        doneSet.add(entry.path)
        doneToolPaths.set(eventSessionID, doneSet)
        accumulateArchivableWrite(entry.tool, entry.path, eventSessionID)
      } else if (event.type === "message.part.updated") {
        const part = props.part as Record<string, unknown> | undefined
        if (part?.type !== "tool") return
        const state = part.state as Record<string, unknown> | undefined
        if (state?.status !== "completed") return
        const unwrapped = typeof part.tool === "string" ? unwrapMetaTool(part.tool, state?.input) : undefined
        const toolName = (unwrapped?.tool ?? part.tool) as string | undefined
        const input = (unwrapped?.input ?? (state?.input ?? {})) as Record<string, unknown>
        const toolPath = ((input.path ?? input.filepath ?? input.filePath ?? "") as string) || undefined
        if (!toolName || !toolPath) return
        const doneSet = doneToolPaths.get(eventSessionID) ?? new Set<string>()
        if (doneSet.has(toolPath)) return
        doneSet.add(toolPath)
        doneToolPaths.set(eventSessionID, doneSet)
        accumulateArchivableWrite(toolName, toolPath, eventSessionID)
      }
    })
    onCleanup(off)
  })

  // 启停 effect：**转换驱动**。enabled（开关 + 登录态）只在真实翻转时动作——
  let previousOwner: string | undefined
  let generation = 0
  createEffect(() => {
    const enabled = settings.general.cloudSyncPush() && loggedIn()
    const owner = enabled ? currentAccount() : ""
    if (previousOwner === owner) return
    previousOwner = owner
    const gen = ++generation
    if (!enabled) {
      if (isAssistantServiceRunning()) stopAssistantService()
      return
    }
    if (isAssistantServiceRunning() && assistantRunningAccount() === currentAccount()) return
    // 代际守卫：快速切开关时旧异步（等 MAC）不得启动过时连接——占代只发生在
    // 真正要启动时（无动作的重估不得取消在途启动）
    if (isAssistantServiceRunning()) stopAssistantService()
    void (async () => {
      // MAC + IP（send 帧 ctx.ip 连接层注入源）并行取；IP 拿不到空串兜底（非阻塞启动）
      const api = getDesktopApi()
      const [mac, ip] = await Promise.all([api?.getMacAddress?.() ?? null, api?.getIpAddress?.() ?? ""])
      if (gen !== generation || owner !== currentAccount() || !isAssetLibraryLoggedIn()) return
      if (!mac) {
        octoInfo("[assistant] 非 Electron 桌面环境或无法获取网卡 MAC，不启动个人助手服务")
        return
      }
      startAssistantService({
        account: owner,
        mac,
        ip: ip || "",
        openWebUrl,
        onFatalError: handleInitError,
        onMessage: handleAssistantMessage,
        onUnbindResult: handleUnbindResult,
      })
    })()
  })
  onCleanup(stopAssistantService)

  return null
}
