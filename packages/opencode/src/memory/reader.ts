import { MessageV2 } from "@/session/message-v2"
import type { SessionID } from "@/session/schema"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "memory.reader" })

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

// 已完成消息的稳定水位:只排除「会话最新一条仍是流式生成中的 assistant」(无 finish 且无
// time.completed)及其 parent 用户消息,保证增量读取不会消费未完成消息、不会把游标推进到它们上。
// atTail=false(窗口之后还有更新的消息)时不做水位:历史中间的孤儿未完成 assistant(进程被杀
// 或落库后异常导致永不收尾)若也当水位,会让它之后的全部新消息被永久挡在游标之外。
function stableMessages(messages: MessageV2.WithParts[], atTail: boolean): MessageV2.WithParts[] {
  const last = messages[messages.length - 1]
  if (!atTail || !last || last.info.role !== "assistant") return messages
  if (last.info.finish !== undefined || last.info.time.completed !== undefined) return messages
  let cutoff = messages.length - 1
  for (let j = cutoff - 1; j >= 0; j--) {
    const parent = messages[j]!.info
    if (parent.role === "user" && parent.id === last.info.parentID) {
      cutoff = j
      break
    }
  }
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
    // 回填窗口取的是会话最新 N 条,窗口末尾即会话末尾
    const messages = stableMessages(page.items, true)
    warnIfBlocked(sessionID, page.items.length, messages.length)
    return {
      messages,
      cursorStatus: input.cursor ? "missing" : "initial",
      hasMore: page.more && messages.length > 0,
      enoughMessages,
      latestUser,
    }
  }

  const page = MessageV2.readWindow({ sessionID, after: at, limit: input.limit, textOnlyParts: true })
  // page.more 表示窗口之后还有更新的消息:窗口末尾不是会话末尾,孤儿不算水位
  const messages = stableMessages(page.items, !page.more)
  warnIfBlocked(sessionID, page.items.length, messages.length)
  return {
    messages,
    cursorStatus: "valid",
    hasMore: page.more && messages.length > 0,
    enoughMessages,
    latestUser,
  }
}

// 水位把非空窗口全部挡掉时不静默:提取会返回 no-new-messages,日志是唯一的现场
function warnIfBlocked(sessionID: string, items: number, kept: number) {
  if (items > 0 && kept === 0) log.warn("memory read blocked by unfinished tail", { sessionID, items })
}

export * as MemoryReader from "./reader"
