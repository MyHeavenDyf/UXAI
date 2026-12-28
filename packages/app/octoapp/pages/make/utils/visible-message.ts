import type { Message } from "@opencode-ai/sdk/v2/client"

/**
 * InsightTurn 可见 user 消息判定,与 userMessages memo 的过滤逻辑一致。
 * 供三处共用: userMessages 过滤、sendMessage 发送后自愈校验(Fix 8)、
 * 切换 session 完整性校验(Fix 9)。
 *
 * 手动 /compact 压缩消息带 synthetic text part(用户输入回显),需要显示;
 * 自动压缩(仅 compaction part,无 text part)保持隐藏。
 */
export function isVisibleUserMessage(message: Message, parts: readonly { type: string }[] | undefined): boolean {
  if (message.role !== "user") return false
  const list = parts ?? []
  if (list.length === 0) return false
  if (list.some((part) => part.type === "compaction")) return list.some((part) => part.type === "text")
  return true
}

/** make 页隐藏用户气泡的 task 子代理(路由派发的子会话) */
export const TASK_CHILD_AGENTS = new Set(["octo_design", "octo_code", "plan"])

export function isTaskChildAgent(agent: string | undefined): boolean {
  return TASK_CHILD_AGENTS.has(agent ?? "")
}

/**
 * task 子会话内部 user 消息判定:路由派发的 task prompt、question 表单回填等。
 * agent 是子代理且消息不属于主会话,非用户输入——与 make 页 InsightTurn
 * hideUserBubble 同口径,用户气泡与对话锚点都不应生成。
 */
export function isHiddenTaskPromptMessage(message: Message, mainSessionID: string | undefined): boolean {
  if (!mainSessionID) return false
  const sessionID = message.sessionID || mainSessionID
  return sessionID !== mainSessionID && isTaskChildAgent(message.agent)
}

/**
 * 自动压缩回填消息判定（服务端 compaction.ts replay 路径）。
 *
 * 上下文超限时自动压缩把 pending 用户消息折叠进摘要后,会以新 user message 回填原文续跑:
 * text part 带 metadata.compaction_replay（非 synthetic,与共享 UI UserMessageDisplay 同判定）。
 * 无 replay 时的续跑合成消息带 synthetic + metadata.compaction_continue。
 * 这两类消息不单独作为顶层轮次锚点，由 selectLogicalUserMessages 合并回原轮次；
 * 消息本身仍保留在会话历史中，供 assistantMsgs 继续收集续跑的 assistant 内容。
 *
 * 另覆盖 session.continue 注入的错误恢复合成消息(synthetic + metadata.continue_recovery,
 * 见 prompt.ts continueSession):同样合并回原轮次，不生成新的顶层回复区域。
 */
export type PartLike = { type: string; synthetic?: boolean; metadata?: unknown; [key: string]: unknown }

function hasMarker(metadata: unknown, key: string): boolean {
  return typeof metadata === "object" && metadata !== null && (metadata as Record<string, unknown>)[key] === true
}

export function isHiddenCompactionTurn(parts: readonly PartLike[] | undefined): boolean {
  const list = parts ?? []
  if (list.some((part) => part.type === "text" && hasMarker(part.metadata, "compaction_replay"))) return true
  if (list.some((part) => part.type === "compaction")) return false
  return list.some(
    (part) =>
      part.type === "text" &&
      part.synthetic === true &&
      (hasMarker(part.metadata, "compaction_continue") || hasMarker(part.metadata, "continue_recovery")),
  )
}

/** session.continue 注入的错误恢复合成轮(用于分割线文案区分)。 */
export function isContinueRecoveryTurn(parts: readonly PartLike[] | undefined): boolean {
  const list = parts ?? []
  return list.some(
    (part) => part.type === "text" && part.synthetic === true && hasMarker(part.metadata, "continue_recovery"),
  )
}

export const RECOVERY_ROOT_USER_MESSAGE_ID = "recovery_root_user_message_id"

/**
 * 自动续写/压缩续跑注入的合成用户消息。
 * 它应与原始用户轮次合并展示，而不是生成新的顶层回复区域。
 */
export function isContinuationUserMessage(parts: readonly PartLike[] | undefined): boolean {
  return isHiddenCompactionTurn(parts)
}

/**
 * 从同一会话的用户消息中选出逻辑轮次锚点：续跑注入消息合并回前一个真实轮次。
 * 如果会话第一条用户消息就是续跑注入（没有更早锚点），仍保留它，避免内容消失。
 */
export function selectLogicalUserMessages(
  messages: readonly Message[],
  partsOf: (messageID: string) => readonly PartLike[] | undefined,
): Message[] {
  const roots: Message[] = []
  for (const message of messages) {
    if (message.role !== "user") continue
    const parts = partsOf(message.id) ?? []
    if (!isVisibleUserMessage(message, parts)) continue
    if (isContinuationUserMessage(parts) && roots.length > 0) continue
    roots.push(message)
  }
  return roots
}

/** 找到某条用户消息所属的逻辑根用户消息，兼容 session.continue 的显式 root 标记与压缩续跑。 */
export function logicalRootUserMessageID(
  messages: readonly Message[],
  partsOf: (messageID: string) => readonly PartLike[] | undefined,
  userMessageID?: string,
): string | undefined {
  let root: string | undefined
  for (const message of messages) {
    if (message.role !== "user") continue
    const parts = partsOf(message.id) ?? []
    if (isContinuationUserMessage(parts)) {
      const explicit = parts.find((part) => {
        if (part.type !== "text") return false
        const metadata =
          typeof part.metadata === "object" && part.metadata !== null
            ? (part.metadata as Record<string, unknown>)
            : undefined
        return metadata?.continue_recovery === true && typeof metadata[RECOVERY_ROOT_USER_MESSAGE_ID] === "string"
      })
      const metadata =
        explicit && typeof explicit.metadata === "object" && explicit.metadata !== null
          ? (explicit.metadata as Record<string, unknown>)
          : undefined
      const id = metadata?.[RECOVERY_ROOT_USER_MESSAGE_ID]
      root = typeof id === "string" && id.length > 0 ? id : (root ?? message.id)
    } else {
      root = message.id
    }
    if (userMessageID && message.id === userMessageID) return root
  }
  return root
}
