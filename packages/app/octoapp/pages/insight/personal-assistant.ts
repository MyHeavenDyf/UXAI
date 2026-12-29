import { createEffect, createMemo, onCleanup } from "solid-js"
import { INSIGHT_AGENT } from "@/constants/agent"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { assistantRootSession } from "@/utils/assistant-session"
import { getAuthGeneration } from "@/utils/auth-generation"
import { assistantRunningAccount, assistantSend, currentAccount, readAssistantPhase, registerAssistantHandler } from "@/utils/personal-assistant"
import { sessionTitle } from "@/utils/session-title"
import { isAssetLibraryLoggedIn } from "../make/utils/asset-upload"
import { formatQuestionRequest } from "../make/utils/question-bridge"
import { createReportedSet } from "../make/utils/track-dedup"
import { createAssistantDelivery } from "./utils/assistant-delivery"
import { insightAssistantSession, insightQuestionAnswers, loadAssistantTurn } from "./utils/assistant-turn"

/** 和个人助手连接同生命周期，切换项目、关闭 Insight 页面均不影响收发。 */
export function createInsightAssistant(sdk: ReturnType<typeof useGlobalSDK>, sync: ReturnType<typeof useGlobalSync>) {
  const deliver = createAssistantDelivery(sdk, sync)
  const reported = createReportedSet("octo:insight:assistant-reported")
  const account = createMemo(() => readAssistantPhase() === "off" ? undefined : assistantRunningAccount())
  const lifetime = createMemo(() => {
    const owner = account()
    if (!owner) return
    const generation = getAuthGeneration()
    const controller = new AbortController()
    // 首次激活才允许归档，同账号短暂重连时链接由 assistantSend 排队。
    const ready = Promise.withResolvers<boolean>()
    createEffect(() => {
      if (readAssistantPhase() === "ACTIVE") ready.resolve(true)
    })
    onCleanup(() => {
      controller.abort()
      ready.resolve(false)
    })
    const active = () => !controller.signal.aborted && owner === assistantRunningAccount()
      && generation === getAuthGeneration() && owner === currentAccount() && isAssetLibraryLoggedIn()
    return { active, signal: controller.signal, ready: ready.promise }
  })

  createEffect(() => {
    const service = lifetime()
    if (!service) return
    const turns = new Map<string, string>()
    // 定时执行的 idle 早于 Worker 补存卡片。仅首轮等待对应 run 完成，后续追问照常推送。
    const runs = new Map<string, { sessionID: string; finish?: () => void }>()
    const off = sdk.event.listen(({ name: directory, details: event }) => {
      if (directory === "global") return
      if (event.type === "schedule.run.session") {
        runs.set(event.properties.runID, { sessionID: event.properties.sessionID })
        return
      }
      if (event.type === "schedule.run.finished") {
        runs.get(event.properties.runID)?.finish?.()
        runs.delete(event.properties.runID)
        return
      }
      if (event.type === "message.updated") {
        const info = event.properties.info
        // 仅本次登录期间观察到的用户消息可以建立归属，旧轮次的回复不能认领会话。
        if (info.role === "user" && info.agent === INSIGHT_AGENT && service.active()) turns.set(info.sessionID, info.id)
        return
      }
      if (event.type !== "session.idle" && event.type !== "question.asked") return
      if (!service.active()) return
      const sessionID = event.properties.sessionID
      const messageID = turns.get(sessionID)
      if (event.type === "session.idle") {
        turns.delete(sessionID)
        if (!messageID || reported.has(messageID)) return
      }
      const [store] = sync.peek(directory, { bootstrap: false })
      const cached = store.session.find(item => item.id === sessionID)
      if (event.type === "session.idle" && cached && !insightAssistantSession(cached, directory)) return
      const client = sdk.createClient({ directory, throwOnError: true })
      const load = async (id: string) => store.session.find(item => item.id === id)
        ?? (await client.session.get({ sessionID: id })).data
      const push = async () => {
        const session = event.type === "question.asked"
          ? await assistantRootSession(sessionID, load)
          : cached ?? await load(sessionID)
        if (!insightAssistantSession(session, directory) || !service.active()) return
        const ctx = {
          agent: INSIGHT_AGENT,
          sessionId: session.id,
          sessionTitle: sessionTitle(session.title)?.trim() || "New session",
          folder: session.directory,
        }
        if (event.type === "question.asked") {
          const request = event.properties
          if (!turns.has(session.id) || reported.has(request.id)) return
          const sent = assistantSend({ ...ctx, questionId: request.id }, formatQuestionRequest(request))
          if (sent.accepted) reported.add(request.id)
          return
        }
        const pending = Array.from(runs).find(([, run]) => run.sessionID === sessionID && !run.finish)
        if (pending) {
          const [id, run] = pending
          // SSE 断线可能错过 finished，超过桌面端 30 秒下载时限后仍可发送已有结果。
          const done = Promise.withResolvers<void>()
          run.finish = () => done.resolve()
          const timer = setTimeout(run.finish, 60_000)
          service.signal.addEventListener("abort", run.finish, { once: true })
          await done.promise
          clearTimeout(timer)
          service.signal.removeEventListener("abort", run.finish)
          runs.delete(id)
          if (!service.active()) return
        }
        const turn = await loadAssistantTurn(client, sessionID, messageID, service.signal)
        if (!turn || !service.active() || reported.has(turn.messageID)) return
        if (turn.text && !assistantSend(ctx, turn.text).accepted) return
        reported.add(turn.messageID)
        if (!await service.ready) return
        const active = () => service.active() && ["ACTIVE", "connecting"].includes(readAssistantPhase())
        if (!active()) return
        const [{ resolveAssistantArtifacts }, { archiveAssistantArtifact }] = await Promise.all([
          import("./utils/assistant-artifacts"),
          import("./utils/assistant-archive"),
        ])
        const paths = await resolveAssistantArtifacts({ directory, sessionID, messageID: turn.messageID, parts: turn.parts, active })
        await Promise.all(paths.map(async filePath => {
          const link = await archiveAssistantArtifact({
            directory, sessionID, filePath, sessionTitle: ctx.sessionTitle, active, signal: service.signal,
          })
          if (link && active()) assistantSend(ctx, link)
        }))
      }
      void push().catch(err => {
        if (!service.signal.aborted) console.warn("[insight] 个人助手推送失败", err)
      })
    })
    onCleanup(off)
  })

  // 只在全局 onMessage 分发一次。session.get 按 ID 全局查，目录必须用本地会话核对。
  const incoming = new Map<string, Promise<void>>()
  return async (text: string, ctx: Record<string, unknown>) => {
    const service = lifetime()
    const sessionID = ctx.sessionId
    if (!service?.active() || !text.trim() || ctx.agent !== INSIGHT_AGENT || typeof sessionID !== "string" || !sessionID) return
    const dispatch = async () => {
      if (!service.active()) return
      const session = (await sdk.client.session.get({ sessionID })).data
      if (session?.id !== sessionID || !insightAssistantSession(session, ctx.folder) || !service.active()) return
      if (ctx.questionId === undefined) return deliver(session, text, service.active)
      const id = ctx.questionId
      if (typeof id !== "string" || !id) return
      const client = sdk.createClient({ directory: session.directory, throwOnError: true })
      const request = (await client.question.list()).data?.find(item => item.id === id)
      if (!request) return
      const root = await assistantRootSession(request.sessionID, async sid =>
        sid === sessionID ? session : (await client.session.get({ sessionID: sid })).data,
      )
      if (root?.id !== sessionID) return
      const answers = insightQuestionAnswers(request, text)
      if (answers && service.active()) await client.question.reply({ requestID: id, answers })
    }
    // 同会话按收到帧的顺序完成校验和入队，其他会话独立执行。
    const previous = incoming.get(sessionID)
    const next = previous ? previous.then(dispatch, dispatch) : dispatch()
    incoming.set(sessionID, next)
    try {
      await next
    } finally {
      if (incoming.get(sessionID) === next) incoming.delete(sessionID)
    }
  }
}

/**
 * Insight 个人助手桥（headless，octo.tsx 挂载于 insight headless runner 簇）：
 * 向个人助手分发中枢注册 INSIGHT_AGENT 的下行 message 裁决权（registerAssistantHandler
 * ——§8 补充接口），Make 侧 Runner 不再 import 本文件、域接入不再改其源码。
 * 注册独占（失败 warn 并保留既有注册，防双投递）；remount 时 cleanup 旧注册、
 * 以新上下文重注册。 */
export function InsightAssistantBridge() {
  const handleInsightMessage = createInsightAssistant(useGlobalSDK(), useGlobalSync())
  const unregister = registerAssistantHandler(INSIGHT_AGENT, (message) => handleInsightMessage(message.text, message.ctx))
  onCleanup(() => {
    if (typeof unregister === "function") unregister()
  })
  return null
}
