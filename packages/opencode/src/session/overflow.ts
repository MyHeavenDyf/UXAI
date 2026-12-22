import type { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import type { MessageV2 } from "./message-v2"

const COMPACTION_THRESHOLD = 0.85
const DESIGN_AGENTS = new Set(["octo_make", "octo_make_plan", "ict_pattern", "octo_design", "octo_code"])

export const AUTOMATIC_COMPACTION_ENABLED = true
export const CONTEXT_OVERFLOW_MESSAGE = "系统的单次处理能力已满。请点击“新建对话”重置上下文。"

/** 单轮 loop(一次用户消息/手动 compact)内的自动压缩尝试上限:续跑轮回灌巨型工具输出
 * (如 skill 全量重读)的场景仍可再压 —— clip-only 必救且零请求;连续压 3 次仍超限说明
 * 压力落在不可压部分,此时诚实拒绝。循环安全兜底:no-op 分支全账核算(clip-only 救援/
 * 提纯止损计数/信号失真放行)+ prompt 侧 compaction_noop 防护。 */
export const MAX_COMPACTION_ATTEMPTS = 3

export function exceedsContext(input: { model: Provider.Model; input: number; agent?: string; parentAgent?: string }) {
  if (input.agent === "octo_insight") return false
  if (input.agent && DESIGN_AGENTS.has(input.agent)) return false
  if (input.agent === "proto_replanner" && input.parentAgent === "octo_make") return false
  const limit = input.model.limit.input ?? input.model.limit.context
  if (limit === 0) return false
  return input.input >= limit
}

export function usable(input: { cfg: Config.Info; model: Provider.Model }) {
  const context = input.model.limit.context
  if (context === 0) return 0

  const limit = input.model.limit.input ?? context
  const reserved = input.cfg.compaction?.reserved
  if (reserved !== undefined) return Math.max(0, limit - reserved)
  return Math.floor(limit * COMPACTION_THRESHOLD)
}

export function isOverflow(input: { cfg: Config.Info; tokens: MessageV2.Assistant["tokens"]; model: Provider.Model }) {
  if (input.cfg.compaction?.auto === false) return false
  if (input.model.limit.context === 0) return false

  const count = input.tokens.input + input.tokens.cache.read + input.tokens.cache.write
  return count >= usable(input)
}

export function preflight(input: {
  cfg: Config.Info
  model: Provider.Model
  estimatedInput: number
  unavoidableInput: number
  compactionAttempted?: number
}) {
  const full = isOverflow({
    cfg: input.cfg,
    model: input.model,
    tokens: {
      input: input.estimatedInput,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
  })
  if (!full) return "send" as const
  if ((input.compactionAttempted ?? 0) >= MAX_COMPACTION_ATTEMPTS) return "reject" as const
  if (input.unavoidableInput >= usable(input)) return "reject" as const
  return "compact" as const
}

/**
 * 这条助手消息的 token 数是不是在最近一次压缩之前量的。
 * 压缩后历史重排成「压缩请求、摘要、保留的尾部…」，倒着找到的最后一条已完成助手消息可能是尾部里压缩前的那条：
 * 它的用量按压缩前的上下文算，拿来判断溢出会立刻再压缩一次。这种情况跳过判断，等压缩后的第一次调用量出新的用量。
 */
export function measuredBeforeCompaction(lastFinished: MessageV2.Assistant | undefined, msgs: MessageV2.WithParts[]) {
  if (!lastFinished) return false
  const summary = msgs.findLast((m) => m.info.role === "assistant" && m.info.summary === true)
  return !!summary && lastFinished.time.created < summary.info.time.created
}

/**
 * 这一步是不是「思考把输出额度全用完了」：finish 为 length，而消息里除了 reasoning / step 之外什么都没有（没有文字、没有工具调用）。
 * 12-21 实测：模型在思考里把整页代码打完草稿，撞到 reasoning 上限，一个字没输出，会话就静悄悄结束了，界面还转着圈。
 */
export function thinkingBurnedBudget(msg: MessageV2.WithParts | undefined) {
  if (!msg || msg.info.role !== "assistant" || msg.info.finish !== "length") return false
  return !msg.parts.some((p) => p.type === "text" || p.type === "tool")
}

export const THINKING_BUDGET_RETRIES = 1
export const THINKING_BUDGET_NUDGE = [
  "<system-reminder>",
  "上一步你在思考里写了太多内容，撞到了长度上限，没有产生任何输出，这一步作废。",
  "现在不要在思考里打草稿、不要在思考里写代码：用两三句话定下页面分哪几块，然后直接调用 edit / write 工具把代码写进文件，一次只写一块，写完再写下一块。",
  "</system-reminder>",
].join("\n")

/** 这一轮（最后一条用户消息之后）已经为「思考用完额度」重试过几次 */
export function thinkingBudgetRetries(msgs: MessageV2.WithParts[], lastUser: MessageV2.User) {
  return msgs.filter((m) => m.info.role === "assistant" && m.info.time.created >= lastUser.time.created && thinkingBurnedBudget(m)).length
}
