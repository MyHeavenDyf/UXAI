import type { Message, OpencodeClient, Part, QuestionRequest, Session } from "@opencode-ai/sdk/v2/client"
import { INSIGHT_AGENT } from "@/constants/agent"
import { pathKey } from "@/utils/path-key"
import { matchOption } from "../../make/utils/question-bridge"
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
  const lines = text.trim().split(/\r?\n/)
  if (lines.length !== request.questions.length) return
  const answers: string[][] = []
  let offset = 0
  for (const [index, question] of request.questions.entries()) {
    const line = lines[index].trim()
    if (!line) return
    const start = offset
    offset += question.options.length
    const whole = matchOption(question, start, line)
    if (whole) {
      answers.push([whole])
      continue
    }
    const tokens = line.split(/[,，、;；]/).map(token => token.trim())
    const choices = tokens.map(token => matchOption(question, start, token))
    // 一整行自由回答可包含标点。混合选择则逐项校验，不能只提交命中的子集。
    if (question.custom !== false && choices.every(choice => !choice)) {
      answers.push([line])
      continue
    }
    if (!question.multiple && tokens.length > 1) return
    const selected: string[] = []
    for (const [i, token] of tokens.entries()) {
      if (!token || (!choices[i] && (question.custom === false || /^\d+$/.test(token)))) return
      selected.push(choices[i] ?? token)
    }
    answers.push(selected)
  }
  return answers
}
