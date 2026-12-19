import { MessageV2 } from "@/session/message-v2"
import type { SessionID } from "@/session/schema"

// 记忆提取专用的有界增量读取(M02)。
// 现状问题:extract 直接调用 sessions.messages({sessionID})(未传 limit),
// 内部 Array.from(MessageV2.stream(...)) 物化整个会话与全部 Parts,再用 findIndex
// 按游标过滤——工作量随历史总长度线性增长。
// 本模块把读取改为数据库端 keyset:只读游标之后(或最近 N 条回填窗口)的消息,
// 并在 SQL 层只投影 text 类型 Part(工具输出/附件不进入内存)。

export type CursorStatus = "valid" | "initial" | "missing"

export type ReadInput = {
  sessionID: string
  /** 持久化游标(裸 messageID;旧格式,读取时解析为 keyset 排序键) */
  cursor?: string
  /** 常规批次上限(消息条数) */
  limit: number
  /** 首次提取 / 游标丢失时的有界回填窗口 */
  backfillLimit: number
}

export type ReadOutput = {
  /** 升序消息(仅 text parts);可能为空 */
  messages: MessageV2.WithParts[]
  cursorStatus: CursorStatus
  /** 本窗口之外是否还有更多消息(用于续提判断与埋点) */
  hasMore: boolean
  /** 会话是否已有对话(≥2 条消息);false 时提取直接结束(no-messages) */
  enoughMessages: boolean
  /** 最后一条用户消息(模型回退选择用,独立有界查询) */
  latestUser?: MessageV2.Info
}

// 已完成消息的稳定水位:排除尾部仍在流式生成的 assistant 消息(无 finish 且无 time.completed)
// 及其对应的 parent 用户消息,保证增量读取不会消费未完成消息、不会把游标推进到它们上
function stableMessages(messages: MessageV2.WithParts[]): MessageV2.WithParts[] {
  let cutoff = messages.length
  for (let i = messages.length - 1; i >= 0; i--) {
    const info = messages[i]!.info
    if (info.role !== "assistant") continue
    if (info.finish !== undefined || info.time.completed !== undefined) continue
    cutoff = i
    for (let j = i - 1; j >= 0; j--) {
      const parent = messages[j]!.info
      if (parent.role === "user" && parent.id === info.parentID) {
        cutoff = Math.min(cutoff, j)
        break
      }
    }
  }
  if (cutoff === messages.length) return messages
  return messages.slice(0, cutoff)
}

export function read(input: ReadInput): ReadOutput {
  const sessionID = input.sessionID as SessionID
  const enoughMessages = MessageV2.countUpTo(sessionID, 2) >= 2
  const latestUser = MessageV2.latestUserMessage(sessionID)

  // 无游标(首次)或游标指向的消息已删除:有界回填最近 backfillLimit 条,绝不回退全量扫描
  const at = input.cursor ? MessageV2.locateMessage({ sessionID, messageID: input.cursor }) : undefined
  if (!input.cursor || !at) {
    const page = MessageV2.readWindow({ sessionID, limit: input.backfillLimit, textOnlyParts: true })
    const messages = stableMessages(page.items)
    return {
      messages,
      cursorStatus: input.cursor ? "missing" : "initial",
      hasMore: page.more && messages.length > 0,
      enoughMessages,
      latestUser,
    }
  }

  const page = MessageV2.readWindow({ sessionID, after: at, limit: input.limit, textOnlyParts: true })
  const messages = stableMessages(page.items)
  return {
    messages,
    cursorStatus: "valid",
    hasMore: page.more && messages.length > 0,
    enoughMessages,
    latestUser,
  }
}

export * as MemoryReader from "./reader"
