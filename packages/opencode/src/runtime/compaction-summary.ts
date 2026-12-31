import { CompactionSummary } from "@/session/compaction-summary"
import { Token } from "@/util/token"

/**
 * The in-tree compaction summarization, served to DSH's `compaction-basic`.
 *
 * DSH sends one auxiliary request (`purpose: "compaction"`) that replays the
 * conversation prefix and appends its own four-bullet instruction. The in-tree
 * engine instead summarizes into a fixed eight-section structure, validates it,
 * retries once when it is incomplete or over budget, and shrinks the transcript
 * when the provider refuses it for size. The host model bridge reuses that
 * contract here, so a DSH session lands the same kind of summary an in-tree one
 * does. Only the request shape differs: the conversation stays a message list
 * (DSH's transcript) instead of one serialized prompt.
 */

/** Mirror of the in-tree `SUMMARY_TEMPLATE` (`session/compaction.ts`, frozen). */
export const SUMMARY_TEMPLATE = `Output exactly the Markdown structure shown inside <template> and keep the section order unchanged. Do not include the <template> tags in your response.
<template>
## Goal
- [single-sentence task summary]

## Constraints & Preferences
- [user constraints, preferences, specs, or "(none)"]

## Progress
### Done
- [completed work or "(none)"]

### In Progress
- [current work or "(none)"]

### Blocked
- [blockers or "(none)"]

## Key Decisions
- [decision and why, or "(none)"]

## Next Steps
- [ordered next actions or "(none)"]

## Critical Context
- [important technical facts, errors, open questions, or "(none)"]

## Relevant Files
- [file or directory path: why it matters, or "(none)"]
</template>

Rules:
- Keep every section, even when empty.
- Use terse bullets, not prose paragraphs.
- Preserve exact file paths, commands, error strings, and identifiers when known.
- Do not mention the summary process or that context was compacted.`

/** Opening words of DSH's own instruction; the transcript's last message carries it. */
const DSH_INSTRUCTION_MARKER = "CONTEXT CHECKPOINT COMPACTION"

/** In-tree shrink steps for a summary request the provider refuses for size. */
export const SUMMARY_SHRINK_STEPS = [0.85, 0.7, 0.5, 0.35] as const
/** The in-tree summary reserve: output room kept aside from the summary model's input cap. */
export const SUMMARY_RESERVE_MIN = 16_000
const SUMMARY_RESERVE_SHARE = 0.15
const SUMMARY_BUDGET_MIN = 2_000
const SUMMARY_BUDGET_CAP = 6_000
const SUMMARY_OVER_BUDGET = 1.25

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function textOf(content: unknown) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => {
      const record = asRecord(block)
      return record.type === "text" ? String(record.text ?? "") : ""
    })
    .join("")
}

function roleOf(message: unknown) {
  return asRecord(message).role
}

/** A transcript with every tool result replaced by a one-line placeholder (the in-tree "user-only" level). */
function withoutToolOutputs(messages: readonly unknown[]) {
  return messages.map((raw) => {
    const message = asRecord(raw)
    if (message.role !== "tool") return raw
    const callId = String(message.toolCallId ?? "")
    return { ...message, content: [{ type: "text", text: `[tool result omitted for compaction: ${callId}]` }] }
  })
}

/** Index of the first message of each user turn, used to drop the oldest turns last. */
function userTurnStarts(messages: readonly unknown[]) {
  return messages.flatMap((message, index) => (roleOf(message) === "user" ? [index] : []))
}

/**
 * The in-tree transcript pre-check: fit the summary request into the summary
 * model's input cap before sending it, degrading `full → without tool outputs
 * → oldest turns dropped` instead of waiting for the provider to refuse it
 * (the in-tree `conversationWithin`). The budget keeps the in-tree output
 * reserve aside. `undefined` means even the newest turn does not fit.
 */
export function transcriptWithin(messages: unknown[], inputLimit: number | undefined, fixedTokens: number) {
  const estimate = (value: unknown[]) => Token.estimateValue(value)
  if (inputLimit !== undefined && !(inputLimit > 0)) return { messages, degraded: false }
  const reserve =
    inputLimit === undefined ? undefined : Math.max(SUMMARY_RESERVE_MIN, Math.floor(inputLimit * SUMMARY_RESERVE_SHARE))
  const budget = reserve === undefined ? undefined : inputLimit! - reserve - fixedTokens
  if (budget === undefined || estimate(messages) <= budget) return { messages, degraded: false }
  const users = withoutToolOutputs(messages)
  if (estimate(users) <= budget) return { messages: users, degraded: true }
  const starts = userTurnStarts(users)
  for (const start of starts.slice(1)) {
    const candidate = users.slice(start)
    if (estimate(candidate) <= budget) return { messages: candidate, degraded: true }
  }
  return { messages: undefined, degraded: true }
}

/**
 * The summary budget the in-tree prompt states: a quarter of the transcript,
 * clamped to the in-tree floor and cap. The in-tree value also subtracts the
 * fixed system/tool cost and the retained tail, which the bridge cannot see.
 */
export function summaryBudget(transcript: readonly unknown[]) {
  const tokens = Token.estimateValue(transcript)
  return Math.min(SUMMARY_BUDGET_CAP, Math.max(SUMMARY_BUDGET_MIN, Math.floor(tokens * 0.25)))
}

/** The in-tree summary instruction, with DSH's own anchoring sentence kept. */
export function summaryInstruction(budget: number) {
  return [
    SUMMARY_TEMPLATE,
    "If the conversation contains an earlier <compacted-summary> block, treat it as the current anchored summary: preserve details that are still true, remove stale ones and merge the newer history into this summary instead of copying it forward.",
    `Keep the total summary under ~${budget} tokens. Prefer fewer, denser bullets.`,
  ].join("\n\n")
}

/** The one-shot repair instruction the in-tree engine sends after a bad summary. */
export function summaryRepairInstruction(input: { summary: string; missing: readonly string[]; budget: number }) {
  return [
    ...(input.missing.length > 0
      ? ["Your previous summary was missing required sections.", `Missing sections: ${input.missing.join(", ")}`]
      : []),
    ...(input.missing.length === 0
      ? [
          `Your previous summary was about ${Token.estimate(input.summary)} tokens, over the ~${input.budget}-token budget.`,
          "Shorten it to under the budget while keeping every required section. Prefer fewer, denser bullets.",
        ]
      : []),
    "Return a corrected complete summary with every required heading, using (none) for empty sections.",
    "<invalid-summary>",
    input.summary,
    "</invalid-summary>",
    SUMMARY_TEMPLATE,
  ].join("\n\n")
}

/**
 * DSH's transcript with its own final instruction replaced by `instruction`
 * (appended when the transcript does not end with DSH's instruction).
 */
export function withSummaryInstruction(messages: readonly unknown[], instruction: string) {
  const out = [...messages]
  const last = asRecord(out.at(-1))
  if (last.role === "user" && textOf(last.content).includes(DSH_INSTRUCTION_MARKER)) {
    out[out.length - 1] = { ...last, content: [{ type: "text", text: instruction }] }
    return out
  }
  out.push({ role: "user", content: [{ type: "text", text: instruction }] })
  return out
}

/**
 * Keep the leading system head and the newest `share` of the conversation, or
 * `undefined` when that would not drop anything. Tool results whose call fell
 * out of the kept range are dropped too, so the request stays well formed.
 */
export function shrinkTranscript(messages: readonly unknown[], share: number) {
  const head = messages.length > 0 && asRecord(messages[0]).role === "system" ? 1 : 0
  const body = messages.slice(head)
  const keep = Math.floor(body.length * share)
  if (keep >= body.length || keep <= 0) return undefined
  const kept = body.slice(body.length - keep)
  while (kept.length > 0 && asRecord(kept[0]).role === "tool") kept.shift()
  if (kept.length === 0) return undefined
  return [...messages.slice(0, head), ...kept]
}

/** Whether one summary still needs the in-tree repair attempt. */
export function needsSummaryRepair(summary: string, budget: number) {
  const validation = CompactionSummary.validate(summary)
  return {
    validation,
    retry: validation.missingCore.length > 0 || Token.estimate(summary) > Math.ceil(budget * SUMMARY_OVER_BUDGET),
  }
}

/** The summary the in-tree engine would land, or the reason it refuses it. */
export function finalizeSummary(summary: string) {
  const repaired = CompactionSummary.repair(summary).summary
  const validation = CompactionSummary.validate(repaired)
  if (validation.valid) return { summary: repaired as string }
  return {
    error: repaired
      ? `Context compaction returned an invalid summary. Missing sections: ${validation.missing.join(", ")}`
      : "Context compaction returned an empty summary.",
  }
}
