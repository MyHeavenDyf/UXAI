/**
 * 个人助手回复推送的文本提取。
 *
 * 从一轮消息里提取「模型回复的最终文本，不包括思考过程」：
 *   - 轮次边界 = 最后一条 user 消息之后的 assistant 消息（一轮可有多条——先
 *     reasoning+tool calls、后 artifact 输出，见 insight-turn assistantMsgs）
 *   - reasoning 是独立 part 类型（type === "reasoning"），只取 text part 天然排除
 *   - 取**最后一个**非 synthetic/ignored 且非空的 text part（proseText 同口径：
 *     最终回复；synthetic 过滤沿用 utils/prompt.ts textPartValue——sendMessage 会
 *     注入 [Artifact Folder]/[附件] manifest 等合成 text part）
 *   - 经 createArtifactParser 剥 <artifact> 块，并在最终输入阶段释放普通正文缓冲
 *     （不完整的 <artifact 前缀仍不会回显）
 *
 * 结构化类型（不依赖 SDK 类型），供 make/index.tsx SSE idle 推送与单测共用。
 */

import { createArtifactParser } from "./artifact-parser"

export type ReplyMessageLike = {
  id: string
  role: string
  error?: unknown
}

export type ReplyPartLike = {
  type: string
  text?: string
  synthetic?: boolean
  ignored?: boolean
  [key: string]: unknown
}

/** 一轮 assistant 消息是否被用户中断（MessageAbortedError 与 insight-turn isAborted 同口径） */
/**
 * 本轮是否被用户中断（MessageAbortedError）——**轮次作用域**：只看最后一条 user
 * 之后的消息（与 extractReplyText 同款边界）。历史轮的中断不影响后续轮推送
 * （原实现扫全量消息，一次中断毒化该会话全部后续推送——实测：中断后续聊永不推送）。
 */
export function isTurnAborted(messages: readonly ReplyMessageLike[]): boolean {
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIdx = i
      break
    }
  }
  for (const msg of messages.slice(lastUserIdx + 1)) {
    if (msg.error && typeof msg.error === "object" && (msg.error as Record<string, unknown>).name === "MessageAbortedError") {
      return true
    }
  }
  return false
}

/**
 * 提取一轮回复的最终文本（trim 后返回；无有效文本返回空串）。
 * partsOf 按 messageID 取该消息的 parts 列表。
 */
export function extractReplyText(
  messages: readonly ReplyMessageLike[],
  partsOf: (messageID: string) => ReplyPartLike[] | undefined,
): string {
  // 定位最后一条 user 消息（轮次边界；无 user 消息 = 整个列表都是 assistant）
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIdx = i
      break
    }
  }
  const parts: ReplyPartLike[] = []
  for (const msg of messages.slice(lastUserIdx + 1)) {
    if (msg.role !== "assistant") continue
    parts.push(...(partsOf(msg.id) ?? []))
  }
  const raw = [...parts].reverse().find((p) => p.type === "text" && p.text && !p.synthetic && !p.ignored)?.text
  if (!raw) return ""
  const parser = createArtifactParser()
  let prose = ""
  for (const ev of parser.feed(raw)) {
    if (ev.type === "text") prose += ev.delta
  }
  // 最终输入阶段安全释放普通正文缓冲（完整代码块/中断后的正文），但隐藏残缺的
  // <artifact 前缀；真实 artifact 内容仍不会进入正文。
  for (const ev of parser.finish()) {
    if (ev.type === "text") prose += ev.delta
  }
  return prose.trim()
}
