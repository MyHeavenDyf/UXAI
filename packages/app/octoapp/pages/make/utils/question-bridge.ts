/**
 * question tool ↔ WeLink 桥接。
 */

import type { QuestionAnswer, QuestionInfo, QuestionRequest } from "@opencode-ai/sdk/v2"

/** 单个问题的选项列表行("1. 标签") */
function optionLines(info: QuestionInfo): string {
  return info.options.map((option, i) => `${i + 1}. ${option.label}`).join("\n")
}

/**
 * 问题推送文本(默认格式):
 *   [等待你的选择] {header}
 *   {question}
 *   1. 选项A
 *   2. 选项B
 *
 *   请直接回复序号或选项内容
 * 多问题请求:每问一段,回复提示改「按行回复,第 i 行对应第 i 问」。
 */
export function formatQuestionRequest(request: QuestionRequest): string {
  const sections = request.questions.map((info) => {
    const header = info.header ? info.header : "需要你确认"
    const lines = [`[等待你的选择] ${header}`, info.question]
    if (info.options.length > 0) lines.push(optionLines(info))
    return lines.filter(Boolean).join("\n")
  })
  const hint =
    request.questions.length > 1
      ? "请按行回复(第 1 行对应第 1 问,依此类推;多个选择用逗号分隔)"
      : "请直接回复序号或选项内容"
  return [...sections, hint].join("\n\n")
}

/**
 * 单 token 匹配选项(两级数字匹配 + label)。
 */
export function matchOption(info: QuestionInfo, globalStart: number, token: string): string | undefined {
  const trimmed = token.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  if (Number.isInteger(num) && num >= 1) {
    if (num <= info.options.length) return info.options[num - 1].label
    const globalIndex = num - 1 - globalStart
    if (globalIndex >= 0 && globalIndex < info.options.length) return info.options[globalIndex].label
  }
  const lower = trimmed.toLowerCase()
  const found = info.options.find((option) => option.label.trim().toLowerCase() === lower)
  return found?.label
}

/** 单问题一行文本 → 该问答案(命中项集合;全未命中 → 整行原样自定义兜底) */
function parseLine(info: QuestionInfo, globalStart: number, line: string): QuestionAnswer {
  if (!line.trim()) return []
  const tokens = line.split(/[,，、;；]/)
  const matched = tokens.map((token) => matchOption(info, globalStart, token)).filter((label): label is string => !!label)
  if (matched.length > 0) return matched
  return [line.trim()]
}

/**
 * WeLink 回复文本 → answers(与 request.questions 逐问对应):
 * 换行拆分,第 i 行对应第 i 问;行数不足 → 空数组(未选);多行时忽略多余行。
 */
export function parseQuestionAnswers(questions: QuestionInfo[], text: string): QuestionAnswer[] {
  const lines = text.split(/\r?\n/)
  let globalStart = 0
  return questions.map((info, i) => {
    const start = globalStart
    globalStart += info.options.length
    return parseLine(info, start, lines[i] ?? "")
  })
}
