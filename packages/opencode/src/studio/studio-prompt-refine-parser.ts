import { PromptRefineFailure } from "./studio-prompt-refine-failure"
import { Effect, Result, Schema, Stream } from "effect"
import type { LLM } from "@/session/llm"
import { expansionOutputContext } from "./prompt-expansion-context"

export function isMeaninglessStudioPromptRefineText(value?: string) {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return true
  if (["null", "undefined", "none", "n/a", "na"].includes(normalized)) return true
  return /^[\s.。…·、,，;；:：!！?？~～_\-]+$/.test(normalized)
}

// Only model output is checked. Never filter these words from the user's original prompt.
function invalidBody(text: string) {
  return text.trim() === "完整生成描述" || isMeaninglessStudioPromptRefineText(text)
}

function replyText(value: unknown) {
  if (typeof value !== "string" || value.trim() === "简短回复" || isMeaninglessStudioPromptRefineText(value)) return ""
  return value.trim()
}

const decodeLegacy = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      refinedPrompt: Schema.String,
      assistantText: Schema.optional(Schema.Unknown),
    }),
  ),
)

function legacy(text: string) {
  const json = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? text
  const parsed = decodeLegacy(json)
  if (!Result.isSuccess(parsed)) return "invalid_output"
  const value = parsed.success
  if (invalidBody(value.refinedPrompt)) return "meaningless_prompt"
  return {
    refinedPrompt: value.refinedPrompt.trim(),
    assistantText: replyText(value.assistantText),
    protocol: "json",
  }
}

// Only attribute quotes can hide a tag terminator. Never scan into the next tag on malformed input.
function tagEnd(text: string, start: number) {
  let quote = ""
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = ""
      continue
    }
    if (char === ">") return index
    if (char === "<") return -1
    if (char === '"' || char === "'") quote = char
  }
  return -1
}

function parseOutput(text: string) {
  const context = expansionOutputContext(text.replace(/\r\n?/g, "\n").trim())
  const raw = context.content.trim()
  if (/^(?:[\[{]|```(?:json)?\s*\{)/i.test(raw)) return legacy(raw)

  const mask = (part: string) => " ".repeat(part.length)
  const syntax = context.syntax.replace(/<!--[\s\S]*?(?:-->|$)/g, mask).replace(/^[ \t]*>.*$/gm, mask)
  // Ignore quoted examples outside fields. Inside fields, punctuation is literal text.
  const outside =
    /"(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}])'[^'\n]*'|“[^“”]*”|‘[^‘’]*’|「[^「」]*」|『[^『』]*』|<\s*(\/?)\s*([a-z][\w:-]*)(?=[\s/>])/giu
  // A quoted sign such as “<SALE>” is literal text. Keep the match local to one tag.
  const inside = /["'“‘「『]<[a-z][\w:-]*>["'”’」』]|<\s*(\/?)\s*([a-z][\w:-]*)(?=[\s/>])/gi
  const stack: string[] = []
  const fields: { name: string; start: number; end: number; ignored: boolean }[] = []
  let cursor = 0
  while (cursor < syntax.length) {
    const scanner = stack.length ? inside : outside
    scanner.lastIndex = cursor
    const match = scanner.exec(syntax)
    if (!match) break
    const prefix = syntax.slice(cursor, match.index)
    cursor = scanner.lastIndex
    if (!match[2]) continue
    const end = tagEnd(syntax, cursor)
    if (end < 0) break
    cursor = end + 1
    if (syntax[end - 1] === "/") continue
    const name = match[2].toLowerCase()
    const field = fields.at(-1)
    if (match[1]) {
      if (!stack.length && name === "refinedprompt" && fields.at(-2)?.name === "recovered") {
        // An explicit outer close makes the reply nested, not a recovery boundary.
        fields[fields.length - 2].ignored = true
      }
      if (stack.at(-1) !== name) continue
      stack.pop()
      if (!stack.length && field?.name === name && field.end < 0) field.end = match.index
      continue
    }
    if (stack.length && field && field.end < 0) {
      // A sibling reply is the only recovery boundary for a missing body close.
      if (stack.length === 1 && stack[0] === "refinedprompt" && name === "assistanttext") {
        field.end = match.index
        field.name = "recovered"
        stack.pop()
      } else field.ignored = true
    }
    if (!stack.length && (name === "refinedprompt" || name === "assistanttext")) {
      const label = prefix.replace(/[*_\[\]【】]/g, "")
      const example = /(?:示例|例如|举例|\bexamples?\b|\be\.g\.)\s*\d*\s*[:：]?\s*$/i.test(label)
      fields.push({ name, start: cursor, end: -1, ignored: example })
    }
    stack.push(name)
  }

  let meaningless = false
  const candidates = fields.flatMap((field, index) => {
    if (field.name === "assistanttext" || field.ignored || field.end < 0) return []
    const refinedPrompt = context.content.slice(field.start, field.end).trim()
    if (invalidBody(refinedPrompt)) {
      meaningless = true
      return []
    }
    if (/<\s*\/?\s*(refinedPrompt|assistantText)\b/i.test(refinedPrompt)) return []
    const reply = fields[index + 1]
    const assistantText =
      reply?.name === "assistanttext" && !reply.ignored && reply.end >= 0
        ? replyText(context.content.slice(reply.start, reply.end))
        : ""
    return [{ refinedPrompt, assistantText, protocol: field.name === "recovered" ? "recovered" : "tags" }]
  })
  return (
    candidates.findLast((item) => item.protocol === "tags" && item.assistantText) ??
    candidates.findLast((item) => item.protocol === "tags") ??
    candidates.at(-1) ??
    (meaningless ? "meaningless_prompt" : "invalid_output")
  )
}

export function parsePromptRefineText(text: string) {
  const result = parseOutput(text)
  return typeof result === "string" ? undefined : result
}

export function readPromptRefineLLMStream(stream: Stream.Stream<LLM.Event, unknown>) {
  return Effect.gen(function* () {
    let text = ""
    let finished = false
    yield* stream.pipe(
      Stream.runForEach((part) => {
        if (part.type === "error" || part.type === "abort")
          return Effect.fail(new PromptRefineFailure("model_request_failed"))
        if (part.type === "finish") {
          if (part.finishReason !== "stop") return Effect.fail(new PromptRefineFailure("stream_incomplete"))
          finished = true
        }
        if (part.type === "text-delta") text += part.text
        if (text.length > 65536) return Effect.fail(new PromptRefineFailure("output_limit_exceeded"))
        return Effect.void
      }),
    )
    if (!finished) return yield* Effect.fail(new PromptRefineFailure("stream_incomplete"))
    const parsed = parseOutput(text)
    if (typeof parsed === "string") return yield* Effect.fail(new PromptRefineFailure(parsed))
    return { ...parsed, effectivePrompt: parsed.refinedPrompt }
  })
}
