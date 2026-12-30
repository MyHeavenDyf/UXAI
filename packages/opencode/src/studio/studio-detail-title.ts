import { Effect, Result, Schema, Stream } from "effect"
import type { LLM } from "@/session/llm"
import { isMeaninglessStudioPromptRefineText } from "./studio-prompt-refine-parser"

const decodeTitle = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Struct({ title: Schema.String })))

export function shortTitle(text?: string) {
  const line = text
    ?.split("\n")
    .map((item) => item.replace(/[^\p{L}\p{N}\p{M}\p{So}]+/gu, " ").trim())
    .find((item) => /[\p{L}\p{N}]/u.test(item))
  return line ? Array.from(line).slice(0, 16).join("").trim() : undefined
}

export function normalizeStudioDetailTitle(text?: string) {
  const line = text
    ?.split("\n")
    .map((item) => item.trim())
    .find((item) => /[\p{L}\p{N}]/u.test(item))
    ?.replace(/^[#*_`"“‘'\s]+/u, "")
    .replace(/^(?:标题|title)\s*[:：]\s*/i, "")
  if (
    !line ||
    /^(?:标题$|简短标题$|中文标题$|无标题$|以下是|根据(?:用户|提示|以上)|这是|我(?:将|会|认为)|说明[:：]|解释[:：]|title$)/i.test(
      line,
    )
  )
    return
  const title = shortTitle(line)
  if (isMeaninglessStudioPromptRefineText(title)) return
  return title
}

export function parseStudioDetailTitle(text: string) {
  const raw = text
    .replace(/\r\n?/g, "\n")
    .replace(/<(think|thinking)\s*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/^[\s\S]*?<\/(?:think|thinking)\s*>/i, "")
    .replace(/```\s*(?:thinking|think)\b[\s\S]*?(?:```|$)/gi, "")
    .trim()
  const json = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? raw
  if (/^(?:[\[{]|```)/.test(raw)) {
    const parsed = decodeTitle(json)
    if (!Result.isSuccess(parsed)) return
    const title = normalizeStudioDetailTitle(parsed.success.title)
    if (title) return { title, protocol: "json" }
    return
  }
  if (/^<|["']title["']\s*:/i.test(raw)) return
  const title = normalizeStudioDetailTitle(raw)
  if (title) return { title, protocol: "text" }
}

// Only transport errors reject the attempt. A completed but unusable answer keeps the temporary title.
export function readStudioDetailTitleStream(stream: Stream.Stream<LLM.Event, unknown>) {
  return Effect.gen(function* () {
    let text = ""
    let finished = false
    yield* stream.pipe(
      Stream.runForEach((part) => {
        if (part.type === "error") return Effect.fail(new Error("title_request_failed"))
        if (part.type === "abort") return Effect.fail(new Error("title_stream_aborted"))
        if (part.type === "finish") finished = part.finishReason === "stop"
        if (part.type === "text-delta" && text.length <= 65536) text += part.text
        return Effect.void
      }),
    )
    if (!finished || text.length > 65536) return
    return parseStudioDetailTitle(text)
  })
}

export const titleBudget = { total: 20_000, dedicated: 8_000 }

export async function runTitleStages<T>(
  signal: AbortSignal,
  dedicated: boolean,
  attempt: (dedicated: boolean, signal: AbortSignal) => Promise<T>,
  budget = titleBudget,
) {
  const total = new AbortController()
  const first = new AbortController()
  const overall = AbortSignal.any([signal, total.signal])
  const deadline = setTimeout(() => total.abort("total_timeout"), budget.total)
  const cutoff = setTimeout(() => first.abort("dedicated_timeout"), budget.dedicated)
  try {
    if (dedicated && !overall.aborted) {
      const stage = AbortSignal.any([overall, first.signal])
      const result = await attempt(true, stage).then(
        (value) => ({ value }),
        () => undefined,
      )
      if (result && !stage.aborted) return result.value
    }
    if (overall.aborted) return
    const result = await attempt(false, overall)
    if (!overall.aborted) return result
  } finally {
    clearTimeout(cutoff)
    clearTimeout(deadline)
  }
}
