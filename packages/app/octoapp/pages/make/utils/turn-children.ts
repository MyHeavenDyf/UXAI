/**
 * 子代理结论收集(需求:主会话推送时把本轮出过结论的子代理的最终文本一并推送)。
 *
 * 「本轮子代理」判定:主会话最后一个 user 消息的 time.created = 轮起点;
 * 后代会话(parentID 链可达主会话,含孙代)的最后一个 assistant 消息
 * time.completed ≥ 轮起点 → 本轮出过结论。各取最终文本(extractReplyText 同口径:
 * 最后非 synthetic text part、剥 artifact 块),按完成时间升序——子结论推送顺序即此序。
 *
 * 消息缺失的后代(session 重启后未同步)经 missingMessages 上报——调用方决定
 * 补拉(MakeContent 两段式:sync 后重收)或跳过(Runner 兜底降级,不阻塞主文本)。
 */

import { extractReplyText, type ReplyPartLike } from "./reply-text"

export type TurnSessionLike = { id: string; parentID?: string | null }

export type TurnMessageLike = {
  id: string
  role: string
  error?: unknown
  time?: { created?: number; completed?: number }
}

export type ChildConclusion = { sessionID: string; text: string }

/** 主会话轮起点:最后一个 user 消息的 time.created(无 user 消息/无时间 → 0 全量放宽) */
function turnStartTime(messages: readonly TurnMessageLike[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const created = messages[i].time?.created
      return typeof created === "number" ? created : 0
    }
  }
  return 0
}

/** 会话的最后 assistant 消息完成时间(无 assistant/无完成时间 → undefined) */
function lastAssistantCompleted(messages: readonly TurnMessageLike[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "assistant") continue
    const completed = messages[i].time?.completed
    return typeof completed === "number" ? completed : undefined
  }
  return undefined
}

/**
 * 收集本轮子代理结论。
 * 返回:conclusions(按完成时间升序,{sessionID, text})+ missingMessages
 * (消息缺失/为空的后代会话——调用方补拉后重收,或直接跳过)。
 */
export function collectChildConclusions(input: {
  sessions: readonly TurnSessionLike[]
  messagesOf: (sessionID: string) => TurnMessageLike[] | undefined
  partsOf: (messageID: string) => ReplyPartLike[] | undefined
  mainSessionID: string
}): { conclusions: ChildConclusion[]; missingMessages: string[] } {
  // 后代识别:parentID → children 映射,自主会话 BFS(parentID 链可达,含孙代)
  const childrenOf = new Map<string, string[]>()
  for (const session of input.sessions) {
    if (!session.parentID) continue
    const list = childrenOf.get(session.parentID) ?? []
    list.push(session.id)
    childrenOf.set(session.parentID, list)
  }
  const descendants: string[] = []
  const queue = [input.mainSessionID]
  const seen = new Set([input.mainSessionID])
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const child of childrenOf.get(current) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      descendants.push(child)
      queue.push(child)
    }
  }

  const mainMessages = input.messagesOf(input.mainSessionID) ?? []
  const startAt = turnStartTime(mainMessages)

  const conclusions: Array<ChildConclusion & { completedAt: number }> = []
  const missingMessages: string[] = []
  for (const childID of descendants) {
    const messages = input.messagesOf(childID)
    if (!messages || messages.length === 0) {
      missingMessages.push(childID)
      continue
    }
    const completed = lastAssistantCompleted(messages)
    // 无完成时间(未完成/异常)或早于本轮起点(上轮的子会话)→ 不推
    if (completed === undefined || completed < startAt) continue
    const text = extractReplyText(messages, input.partsOf)
    if (!text) continue
    conclusions.push({ sessionID: childID, text, completedAt: completed })
  }
  conclusions.sort((a, b) => a.completedAt - b.completedAt)
  return { conclusions, missingMessages }
}
