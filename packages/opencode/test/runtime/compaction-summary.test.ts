import { describe, expect, test } from "bun:test"
import {
  finalizeSummary,
  needsSummaryRepair,
  shrinkTranscript,
  transcriptWithin,
  SUMMARY_TEMPLATE,
  summaryBudget,
  summaryInstruction,
  summaryRepairInstruction,
  withSummaryInstruction,
} from "../../src/runtime/compaction-summary"
import { CompactionSummary } from "../../src/session/compaction-summary"

const complete = `## Goal
- ship the compaction parity

## Constraints & Preferences
- (none)

## Progress
### Done
- projection

### In Progress
- summary takeover

### Blocked
- (none)

## Key Decisions
- keep DSH untouched

## Next Steps
- run the tests

## Critical Context
- boundary charter

## Relevant Files
- src/runtime/memory.ts: projection`

const dshInstruction = {
  role: "user",
  content: [{ type: "text", text: "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary." }],
}

describe("the in-tree summary contract served to DSH", () => {
  test("keeps every heading of the in-tree template", () => {
    for (const heading of CompactionSummary.REQUIRED_HEADINGS) expect(SUMMARY_TEMPLATE).toContain(heading)
    expect(CompactionSummary.validate(SUMMARY_TEMPLATE).missing).toEqual([])
  })

  test("replaces DSH's own instruction and appends one when it is absent", () => {
    const replaced = withSummaryInstruction([{ role: "user", content: [{ type: "text", text: "hi" }] }, dshInstruction], "INSTRUCTION")
    expect(replaced).toHaveLength(2)
    expect(replaced[1]).toEqual({ role: "user", content: [{ type: "text", text: "INSTRUCTION" }] })

    const appended = withSummaryInstruction([{ role: "user", content: [{ type: "text", text: "hi" }] }], "INSTRUCTION")
    expect(appended).toHaveLength(2)
    expect(appended[1]).toEqual({ role: "user", content: [{ type: "text", text: "INSTRUCTION" }] })
  })

  test("states a budget inside the in-tree floor and cap", () => {
    expect(summaryBudget([])).toBe(2_000)
    expect(summaryBudget([{ role: "user", content: [{ type: "text", text: "x".repeat(400_000) }] }])).toBe(6_000)
    expect(summaryInstruction(4_000)).toContain("under ~4000 tokens")
  })

  test("asks for one repair when a core section is missing or the summary is over budget", () => {
    expect(needsSummaryRepair(complete, 6_000).retry).toBe(false)
    const missing = complete.replace("## Next Steps\n- run the tests\n\n", "")
    expect(needsSummaryRepair(missing, 6_000)).toMatchObject({ retry: true, validation: { missing: ["## Next Steps"] } })
    const overBudget = `${complete}\n${"- filler detail that does not matter\n".repeat(600)}`
    expect(needsSummaryRepair(overBudget, 2_000).retry).toBe(true)
    expect(summaryRepairInstruction({ summary: missing, missing: ["## Next Steps"], budget: 6_000 })).toContain(
      "Missing sections: ## Next Steps",
    )
  })

  test("repairs a missing section and refuses an empty summary", () => {
    const missing = complete.replace("## Relevant Files\n- src/runtime/memory.ts: projection", "")
    const finalized = finalizeSummary(missing)
    expect("summary" in finalized && finalized.summary).toContain("## Relevant Files")
    expect(finalizeSummary("")).toEqual({ error: "Context compaction returned an empty summary." })
    // Every missing heading is filled, so only an empty answer is refused.
    expect(finalizeSummary("## Goal\n- only one section")).toMatchObject({ summary: expect.stringContaining("## Progress") })
  })

  test("shrinks to the newest share without leaving an orphan tool result", () => {
    const transcript = [
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "user", content: [{ type: "text", text: "one" }] },
      { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: [{ type: "text", text: "result" }] },
      { role: "assistant", content: [{ type: "text", text: "two" }] },
      { role: "user", content: [{ type: "text", text: "three" }] },
    ]
    expect(shrinkTranscript(transcript, 0.5)).toEqual([
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "assistant", content: [{ type: "text", text: "two" }] },
      { role: "user", content: [{ type: "text", text: "three" }] },
    ])
    expect(shrinkTranscript(transcript, 1)).toBeUndefined()
    expect(shrinkTranscript([{ role: "tool", toolCallId: "c1", content: [] }], 0.5)).toBeUndefined()
  })

  test("fits the transcript into the summary model's budget before sending it", () => {
    const turn = (index: number, size: number) => [
      { role: "user", content: [{ type: "text", text: `question ${index} `.repeat(size) }] },
      { role: "assistant", content: [{ type: "tool-call", id: `c${index}`, name: "read", arguments: "{}" }] },
      { role: "tool", toolCallId: `c${index}`, content: [{ type: "text", text: "x".repeat(size * 80) }] },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
    ]
    const messages = [...turn(1, 400), ...turn(2, 400), ...turn(3, 400)]
    // Each turn: ~900 tokens of question + ~8_000 tokens of tool output.
    // A 128k cap keeps 19_200 aside (15%); a 100k cap keeps 16_000 (the floor).
    // Without tool outputs the whole transcript is ~3_400 tokens, one turn ~2_300.

    // Everything fits: the transcript is sent unchanged.
    expect(transcriptWithin(messages, 128_000, 1_000)).toEqual({ messages, degraded: false })
    // Tool outputs alone exceed the budget: they are replaced, nothing is dropped.
    const users = transcriptWithin(messages, 40_000, 1_000)
    expect(users.degraded).toBe(true)
    expect(users.messages).toHaveLength(messages.length)
    expect((users.messages![2] as { content: Array<{ text: string }> }).content[0]!.text).toContain("omitted for compaction")
    // Still too large with outputs omitted (budget ~3_000): the oldest turn goes.
    const dropped = transcriptWithin(messages, 145_000, 120_250)
    expect(dropped.degraded).toBe(true)
    expect(dropped.messages!.length).toBeLessThan(messages.length)
    // Only as many turns are dropped as needed to fit: two remain.
    expect(dropped.messages).toHaveLength(8)
    expect((dropped.messages![0] as { content: Array<{ text: string }> }).content[0]!.text).toContain("question 2")
    // Nothing fits, not even the newest turn.
    expect(transcriptWithin(messages, 18_000, 1_000)).toEqual({ messages: undefined, degraded: true })
    // An unknown input cap disables the pre-check.
    expect(transcriptWithin(messages, undefined, 1_000)).toEqual({ messages, degraded: false })
  })
})
