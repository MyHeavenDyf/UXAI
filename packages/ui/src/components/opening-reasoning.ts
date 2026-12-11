import type { Part, ReasoningPart } from "@opencode-ai/sdk/v2"

export function openingReasoning(parts: readonly Part[]): ReasoningPart[] {
  const opening: ReasoningPart[] = []
  let firstTextID: string | undefined

  for (const part of parts) {
    if (part.type === "step-start" || part.type === "step-finish") continue
    if (part.type === "text") {
      if (!part.text.trim()) continue
      if (firstTextID) break
      firstTextID = part.id
      continue
    }
    if (part.type !== "reasoning") break
    if (!part.text.trim()) continue
    // A split from the start of the first text part keeps that part's earlier position.
    if (firstTextID && part.metadata?.leadingTextPartID !== firstTextID) break
    opening.push(part)
  }

  return opening
}

export function openingReasoningElapsed(
  parts: readonly ReasoningPart[],
  messageTime: { created: number; completed?: number },
  sourceTextStartedAt?: number,
) {
  const first = parts[0]
  const end = parts.at(-1)?.time.end ?? messageTime.completed
  if (!first || end === undefined) return

  // Extracted thinking receives its timestamps only when the text stream is split.
  const start = first.metadata?.leadingTextPartID
    ? (sourceTextStartedAt ?? messageTime.created)
    : first.time.start
  return Math.max(0, end - start)
}
