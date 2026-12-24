import { createEffect, createSignal, onCleanup } from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import { useNavigate } from "@solidjs/router"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useServer } from "@/context/server"
import { useSettings } from "@/context/settings"
import { tracker } from "@/utils/tracker"
import { assistantRunningAccount, assistantSend, currentAccount, isAssistantServiceRunning, isMakeCtxAgent, mapCtxAgent, readAssistantPhase, startAssistantService, stopAssistantService, type AssistantPhaseSignal } from "@/utils/personal-assistant"
import { sessionQuestionRequest } from "@/pages/session/composer/session-request-tree"
import { parseQuestionAnswers } from "./utils/question-bridge"
import { collectChildConclusions, type TurnMessageLike } from "./utils/turn-children"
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
 * 模型回复推送（上行 send）不在此处：触发面在 Make 页全局 SSE 的 session.idle
 * （需要 sync store 提取回复文本），见 make/index.tsx pushReplyToAssistant。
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

  /** 下行 message 分发 */
  const handleAssistantMessage = (text: string, ctx: Record<string, unknown>) => {
    if (!text) return
    const sessionId = typeof ctx.sessionId === "string" ? ctx.sessionId : ""
    const agent = typeof ctx.agent === "string" ? ctx.agent : ""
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
    // 入站 prompt 使用 Make 页选择器当前模型（内存桥）；未命中回落服务端默认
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
    if (makeCtxAgent && sessionId) {
      const model = getSessionModel(sessionId)
      trackDispatch("session", !!model)
      client.session
        .prompt({
          sessionID: sessionId,
          agent: "octo_make",
          parts: [{ type: "text", text }],
          ...promptModel(model),
        })
        .catch((err: unknown) => console.warn("[assistant] 下行消息发送失败", { sessionId, err }))
      return
    }
    if (!agent || !sessionId) {
      // 新建对话使用草稿态选择器模型（"" key = Make 页无会话时的选择器显示值）
      const model = getSessionModel("")
      trackDispatch("create", !!model)
      void (async () => {
        try {
          const created = await client.session.create({ directory, agent: "octo_make" })
          const newId = created.data?.id
          if (!newId) {
            console.warn("[assistant] 新建 session 失败（无 id）")
            return
          }
          await client.session.prompt({ sessionID: newId, agent: "octo_make", parts: [{ type: "text", text }], ...promptModel(model) })
          // 跨页（MakeContent 卸载期间）只建会话不跳转——不打断用户当前页面
          if (isMakeContentMounted()) navigate(`/make/${newId}`)
        } catch (err) {
          console.warn("[assistant] 新建 session 发送失败", { err })
        }
      })()
      return
    }
    trackDispatch("dropped")
    console.warn("[assistant] 下行消息 agent 非 Make 域（Design/octo_make/octo_design），丢弃", { agent, sessionId })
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

  createEffect(() => {
    const directory = server.projects.last()
    if (!directory) return
    const off = globalSDK.event.on(directory, (event: { type?: string; properties?: unknown }) => {
      if (event.type !== "session.idle") return
      const sessionID = (event.properties as { sessionID?: string } | undefined)?.sessionID
      if (!sessionID) return
      void pushReplyWhileUnmounted(sessionID, directory)
    })
    onCleanup(off)
  })

  // 启停 effect：**转换驱动**。enabled（开关 + 登录态）只在真实翻转时动作——
  let prevEnabled: boolean | undefined
  let generation = 0
  createEffect(() => {
    const enabled = settings.general.cloudSyncPush() && loggedIn()
    const changed = prevEnabled !== enabled
    prevEnabled = enabled
    if (!changed) return
    if (!enabled) {
      if (isAssistantServiceRunning()) stopAssistantService()
      return
    }
    if (isAssistantServiceRunning() && assistantRunningAccount() === currentAccount()) return
    // 代际守卫：快速切开关时旧异步（等 MAC）不得启动过时连接——占代只发生在
    // 真正要启动时（无动作的重估不得取消在途启动）
    const gen = ++generation
    void (async () => {
      const mac = (await getDesktopApi()?.getMacAddress?.()) ?? null
      if (gen !== generation) return
      if (!mac) {
        console.info("[assistant] 非 Electron 桌面环境或无法获取网卡 MAC，不启动个人助手服务")
        return
      }
      startAssistantService({
        account: currentAccount(),
        mac,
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
