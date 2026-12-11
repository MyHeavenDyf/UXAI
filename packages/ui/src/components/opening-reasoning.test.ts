import { describe, expect, test } from "bun:test"
import type { ReasoningPart, TextPart, ToolPart } from "@opencode-ai/sdk/v2"
import { openingReasoning } from "./opening-reasoning"

const message = { messageID: "assistant", sessionID: "session" }

function reasoning(id: string, leadingTextPartID?: string): ReasoningPart {
  return {
    ...message,
    id,
    type: "reasoning",
    text: "thinking",
    time: { start: 1 },
    metadata: leadingTextPartID ? { leadingTextPartID } : undefined,
  }
}

function text(id: string): TextPart {
  return { ...message, id, type: "text", text: "answer" }
}

describe("openingReasoning", () => {
  test("collects opening reasoning but leaves reasoning between paragraphs in place", () => {
    const first = reasoning("r1")
    const second = reasoning("r2")
    expect(openingReasoning([first, second, text("t1"), reasoning("r3"), text("t2")])).toEqual([first, second])
  })

  test("collects reasoning split from the beginning of the first text part", () => {
    const extracted = reasoning("r1", "t1")
    expect(openingReasoning([text("t1"), extracted, text("t2"), reasoning("r2", "t2")])).toEqual([extracted])
  })

  test("keeps reasoning after a tool step or an existing unmarked answer in place", () => {
    const tool: ToolPart = {
      ...message,
      id: "tool",
      type: "tool",
      callID: "call",
      tool: "read",
      state: { status: "pending", input: {}, raw: "" },
    }
    expect(openingReasoning([tool, text("t1"), reasoning("r1", "t1")])).toEqual([])
    expect(openingReasoning([text("t1"), reasoning("r1")])).toEqual([])
  })
})
