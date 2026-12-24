import type { Message, OpencodeClient, Part, QuestionRequest, Session } from "@opencode-ai/sdk/v2/client"
import { INSIGHT_AGENT } from "@/constants/agent"
import { pathKey } from "@/utils/path-key"
import { parseQuestionAnswers } from "../../make/utils/question-bridge"
import { extractReplyText } from "../../make/utils/reply-text"

export function insightAssistantSession(session: Session | undefined, directory: unknown): session is Session {
  return !!session && session.agent === INSIGHT_AGENT && !session.parentID && !session.time.archived
    && typeof directory === "string" && !!directory && pathKey(directory) === pathKey(session.directory)
}

/** idle 到达后队列可能已发出下一条，始终取触发本次 idle 的那轮。 */
export function insightAssistantTurn(items: { info: Message; parts: Part[] }[], messageID?: string) {
  const user = items.findLast(({ info }) => info.role === "user" && (!messageID || info.id === messageID))
  if (!user || user.parts.some(part => part.type === "compaction")) return
  const replies = items.filter(({ info }) =>
    info.role === "assistant" && info.parentID === user.info.id && !info.summary,
  )
  if (!replies.length || replies.some(({ info }) => info.role === "assistant" && info.error)) return
  const parts = replies.flatMap(item => item.parts)
  const byID = new Map(replies.map(item => [item.info.id, item.parts]))
  const text = extractReplyText(replies.map(item => item.info), id => byID.get(id))
  return { messageID: user.info.id, text, parts }
}

/** 后台 store 的工具结果可能不全。仅回溯到本轮用户消息，长轮次跨页读取。 */
export async function loadAssistantTurn(client: OpencodeClient, sessionID: string, messageID: string | undefined, signal: AbortSignal) {
  const items: { info: Message; parts: Part[] }[] = []
  let before: string | undefined
  do {
    const page = await client.session.messages({ sessionID, limit: 50, before }, { signal })
    const batch = page.data ?? []
    items.unshift(...batch)
    if (batch.some(({ info }) => info.role === "user" && (!messageID || info.id === messageID))) break
    const cursor = page.response.headers.get("x-next-cursor")
    if (!cursor || cursor === before || !batch.length) return
    before = cursor
  } while (!signal.aborted)
  if (!signal.aborted) return insightAssistantTurn(items, messageID)
}

export function insightQuestionAnswers(request: QuestionRequest, text: string) {
  if (text.trim().split(/\r?\n/).length !== request.questions.length) return
  const answers = parseQuestionAnswers(request.questions, text.trim())
  const valid = request.questions.every((question, index) => {
    const selected = answers[index]
    if (!selected.length || (!question.multiple && selected.length > 1)) return false
    return question.custom !== false || selected.every(label => question.options.some(option => option.label === label))
  })
  if (valid) return answers
}
