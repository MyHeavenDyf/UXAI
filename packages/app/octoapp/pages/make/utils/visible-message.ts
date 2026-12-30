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
export function isHiddenTaskPromptMessage(message: Message | undefined, mainSessionID: string | undefined): boolean {
  // 空消息容错:卸载竞态中 InsightTurn 的 hideUserBubble prop getter 会在
  // userMessages 清空后重求值,拿到 undefined 时这里返回 false 而非抛错。
  if (!message || !mainSessionID) return false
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
  // 自动压缩生成的 compaction 消息（auto=true）属于当前逻辑轮次，不产生新的顶层轮次，
  // 也不能截断后续 assistant 收集。手动 /compact（auto=false）仍保持独立展示。
  if (isAutoCompactionTurn(list)) return true
  if (list.some((part) => part.type === "compaction")) return false
  return list.some(
    (part) =>
      part.type === "text" &&
      part.synthetic === true &&
      (hasMarker(part.metadata, "compaction_continue") || hasMarker(part.metadata, "continue_recovery")),
  )
}

/** 自动压缩注入的 compaction user 消息（手动 /compact 为 auto=false）。 */
export function isAutoCompactionTurn(parts: readonly PartLike[] | undefined): boolean {
  return (parts ?? []).some((part) => part.type === "compaction" && (part as { auto?: unknown }).auto === true)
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

/**
 * 收集逻辑用户轮次内的 assistant 消息分段。
 *
 * 手动继续生成（continue_recovery）、压缩续跑（compaction_continue/replay）和自动压缩
 * 注入消息都是续跑边界：它们不结束逻辑轮次，但会把前后的 assistant 回复切成不同恢复段。
 * 普通工具执行循环产生的多条 assistant 消息留在同一段内。
 */
export function collectAssistantTurnSegments(
  messages: readonly Message[],
  partsOf: (messageID: string) => readonly PartLike[] | undefined,
  rootMessageID: string,
): Message[][] {
  const index = messages.findIndex((message) => message.id === rootMessageID)
  if (index === -1) return []
  const segments: Message[][] = []
  let current: Message[] = []
  for (let i = index + 1; i < messages.length; i++) {
    const message = messages[i]
    if (message.role === "assistant") {
      current.push(message)
      continue
    }
    if (message.role !== "user") continue
    if (isContinuationUserMessage(partsOf(message.id))) {
      if (current.length > 0) segments.push(current)
      current = []
      continue
    }
    break
  }
  if (current.length > 0) segments.push(current)
  return segments
}

function isSummaryAssistant(message: Message) {
  return (message as { summary?: unknown }).summary === true
}

function finalReplyTextOfAssistant(message: Message, parts: readonly PartLike[] | undefined): string {
  if (message.role !== "assistant" || isSummaryAssistant(message)) return ""
  const list = parts ?? []
  let lastTool = -1
  for (let i = 0; i < list.length; i++) {
    if (list[i].type === "tool") lastTool = i
  }
  let text = ""
  for (let i = lastTool + 1; i < list.length; i++) {
    const part = list[i]
    if (part.type !== "text") continue
    if (part.synthetic === true || part.ignored === true) continue
    if (typeof part.text === "string") text += part.text
  }
  return text
}

/**
 * 一个恢复段只取最后一条非摘要 assistant 消息的最终正文：
 * - 最后一条 assistant 里工具调用前的过程说明不进入最终回复；
 * - 自动续写已直接追加到原 text part，不会重复拼接；
 * - compaction summary 消息不进入正文。
 */
export function finalReplyTextOfSegment(
  segment: readonly Message[],
  partsOf: (messageID: string) => readonly PartLike[] | undefined,
): string {
  const last = [...segment].reverse().find((message) => message.role === "assistant" && !isSummaryAssistant(message))
  if (!last) return ""
  return finalReplyTextOfAssistant(last, partsOf(last.id))
}

function hasMeaningfulOverlap(overlap: string) {
  if (!overlap) return false
  if (/^[\s\p{P}\p{S}]+$/u.test(overlap)) return false
  if (/^\d+$/.test(overlap)) return true
  if (/[\u4e00-\u9fff]/.test(overlap)) return overlap.length >= 2
  return overlap.length >= 3
}

function hasOpenCodeFence(text: string) {
  let open = false
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) open = !open
  }
  return open
}

function startsCodeFence(text: string) {
  return /^\s*(`{3,}|~{3,})/.test(text)
}

/**
 * 续写分段是文本流在任意字符位置被切开后的重组，默认必须保留原始字符边界。
 * 只有下一段明确从 Markdown 块级结构或已知章节标题开始时才补分隔，避免把
 * 数字、代码、URL、JSON 和表格从中间拆成新段落。
 */
function recoveryBoundarySeparator(current: string, next: string) {
  if (current.endsWith("\n") || next.startsWith("\n")) return ""
  const trimmed = next.trimStart()
  if (!trimmed) return ""
  const openFence = hasOpenCodeFence(current)
  if (openFence) return startsCodeFence(trimmed) ? "\n" : ""
  const lastLine = current.slice(current.lastIndexOf("\n") + 1).trim()
  if (lastLine.startsWith("|") && !lastLine.endsWith("|")) return ""
  if (trimmed.startsWith("|")) {
    if (!lastLine.startsWith("|")) return "\n\n"
    return lastLine.endsWith("|") ? "\n" : ""
  }
  if (/^(?:[-*+]\s|\d+[.)]\s)/.test(trimmed)) {
    return /^(?:[-*+]\s|\d+[.)]\s)/.test(lastLine) ? "\n" : "\n\n"
  }
  if (trimmed.startsWith(">")) return lastLine.startsWith(">") ? "\n" : "\n\n"
  if (/^(?:#{1,6}\s|`{3,}|~{3,}|---+\s*$|\*\*\*+\s*$|___+\s*$)/.test(trimmed)) return "\n\n"
  if (/^第[0-9一二三四五六七八九十百千万零〇两]+[章节回部篇卷]/.test(trimmed)) return "\n\n"
  return ""
}

function longestSuffixPrefixOverlap(left: string, right: string, window = 8192) {
  const source = left.length > window ? left.slice(-window) : left
  const pattern = right.length > window ? right.slice(0, window) : right
  if (!source || !pattern) return 0
  const pi = new Array<number>(pattern.length).fill(0)
  for (let i = 1, j = 0; i < pattern.length; i++) {
    while (j > 0 && pattern[i] !== pattern[j]) j = pi[j - 1]!
    if (pattern[i] === pattern[j]) j += 1
    pi[i] = j
  }
  let j = 0
  for (let i = 0; i < source.length; i++) {
    while (j > 0 && source[i] !== pattern[j]) j = pi[j - 1]!
    if (source[i] === pattern[j]) j += 1
    if (j === pattern.length) {
      if (i === source.length - 1) return j
      j = pi[j - 1]!
    }
  }
  return j
}

/** 合并手动继续生成产生的多段正文：去重叠、保留原始字符边界，仅明确块级边界补分隔。 */
export function joinRecoveryReplyTexts(parts: readonly string[]): string {
  return parts.reduce((current, next) => {
    if (!next.trim()) return current
    if (!current.trim()) return next
    if (next.trim() === current.trim() && hasMeaningfulOverlap(current)) return current
    if (next.startsWith(current) && hasMeaningfulOverlap(current)) return next
    const closesOpenFence = hasOpenCodeFence(current) && startsCodeFence(next)
    if (current.startsWith(next) && !closesOpenFence && hasMeaningfulOverlap(next)) return current
    const overlap = longestSuffixPrefixOverlap(current, next)
    if (overlap > 0 && hasMeaningfulOverlap(next.slice(0, overlap))) {
      const added = next.slice(overlap)
      if (!added.trim()) return current
      return current + added
    }
    return current + recoveryBoundarySeparator(current, next) + next
  }, "")
}

/**
 * 收集逻辑轮次的最终回复正文：每个恢复段取最终正文，再按顺序合并。
 * 普通工具循环中的过程说明、压缩摘要、synthetic/ignored 文本都会被排除。
 */
export function collectRecoveryReplyText(
  segments: readonly (readonly Message[])[],
  partsOf: (messageID: string) => readonly PartLike[] | undefined,
): string {
  return joinRecoveryReplyTexts(
    segments.map((segment) => finalReplyTextOfSegment(segment, partsOf)).filter((text) => text.trim().length > 0),
  )
}

const TRIVIAL_ACKNOWLEDGEMENTS = new Set([
  "已完成",
  "完成",
  "已生成",
  "生成完成",
  "已处理",
  "处理完成",
  "已创建",
  "已输出",
  "已保存",
  "已执行",
  "任务完成",
  "任务已完成",
  "全部完成",
  "好的",
  "报告已生成",
  "报告已完成",
  "内容已生成",
  "内容已完成",
  "文件已生成",
  "文件已完成",
  "结果已生成",
  "文档已生成",
  "文档已完成",
  "已生成报告",
  "已完成报告",
  "已经完成",
  "已经生成",
])

const TRIVIAL_ACK_TOKENS = [
  "已经",
  "全部",
  "任务",
  "报告",
  "内容",
  "文件",
  "结果",
  "文档",
  "完成",
  "生成",
  "处理",
  "创建",
  "输出",
  "保存",
  "执行",
  "好的",
  "搞定",
  "做好",
  "已",
  "了",
  "的",
]

/** 父 Agent 仅回复「已完成」等简单确认时，不应据此折叠子 Agent 的主要交付内容。 */
export function isTrivialAcknowledgement(text: string): boolean {
  const normalized = text.replace(/[\s。.!！,，、:：;；~～-]+/g, "")
  if (!normalized) return true
  if (TRIVIAL_ACKNOWLEDGEMENTS.has(normalized)) return true
  if (normalized.length > 24) return false
  let rest = normalized
  for (const token of TRIVIAL_ACK_TOKENS) rest = rest.split(token).join("")
  return rest.length === 0
}
