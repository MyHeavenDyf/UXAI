import type { Message, Session, UserMessage } from "@opencode-ai/sdk/v2/client"
import { createSignal, runWithOwner } from "solid-js"
import { INSIGHT_AGENT } from "@/constants/agent"
import type { useGlobalSDK } from "@/context/global-sdk"
import type { useGlobalSync } from "@/context/global-sync"
import type { State } from "@/context/global-sync/types"
import { sendQueuedItem } from "./queue-drain"
import { sessionQueue, updateSessionQueue, type QueuedSend } from "./send-queue"

type GlobalSDK = ReturnType<typeof useGlobalSDK>

function sessionModel(messages: Message[], saved: Session["model"]) {
  const latest = messages.reduce<UserMessage | undefined>((last, msg) => {
    if (msg.role !== "user") return last
    if (!last || msg.time.created > last.time.created) return msg
    return msg.time.created === last.time.created && msg.id > last.id ? msg : last
  }, undefined)
  if (!latest?.model) return saved && {
    model: { providerID: saved.providerID, modelID: saved.id },
    variant: saved.variant,
  }
  const model = latest.model
  return {
    model: { providerID: model.providerID, modelID: model.modelID, candidates: model.candidates },
    variant: model.variant,
    autoCandidates: model.autoCandidates,
  }
}

// promptAsync 受理后到 SSE 首个状态之间仍可能收到下一条回复，暂时拦住同会话后续发送。
const [pending, setPending] = createSignal(new Map<string, () => void>())

export function assistantWaiting(sid: string, store: Pick<State, "session_status" | "status" | "sessionStatusReady">) {
  const status = store.session_status[sid]?.type
  // 冷启动时目录快照尚未返回，不能把未知状态当作空闲。
  return pending().has(sid) || status === "busy" || status === "retry" ||
    (!status && !store.sessionStatusReady && store.status !== "complete")
}

export async function sendAssistantItem(sdk: GlobalSDK, sid: string, item: QueuedSend) {
  const directory = item.directory
  if (!directory || !item.assistantActive?.()) return
  const release = () => {
    clearTimeout(timeout)
    off?.()
    setPending((prev) => {
      if (prev.get(sid) !== release) return prev
      const next = new Map(prev)
      next.delete(sid)
      return next
    })
  }
  setPending((prev) => new Map(prev).set(sid, release))
  // 队列 effect 在出队时会立即重跑，监听器须独立存活到状态到达。
  const off = runWithOwner(null, () => sdk.event.on(directory, (event) => {
    if (event.type !== "session.status" && event.type !== "session.error") return
    if (event.properties.sessionID === sid) release()
  }))
  const timeout = setTimeout(release, 8000)
  await sendQueuedItem(sdk, sid, item).catch((err) => {
    release()
    throw err
  })
}

export function createAssistantDelivery(globalSDK: GlobalSDK, globalSync: ReturnType<typeof useGlobalSync>) {
  return async (session: Session, text: string, active: () => boolean) => {
    if (!active() || !text.trim() || !session.directory || session.agent !== INSIGHT_AGENT || session.parentID) return
    const sid = session.id
    const [store] = globalSync.peek(session.directory, { bootstrap: true })
    const item: QueuedSend = {
      text,
      directory: session.directory,
      assistantActive: active,
      ...sessionModel(store.message[sid] ?? [], session.model),
    }
    if (assistantWaiting(sid, store) || sessionQueue(sid).length) {
      updateSessionQueue(sid, (queue) => [...queue, item])
      return
    }
    await sendAssistantItem(globalSDK, sid, item)
  }
}
