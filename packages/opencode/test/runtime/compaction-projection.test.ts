import { describe, expect, test } from "bun:test"
import { withCompactionHeads } from "../../src/runtime/session-view"
import { compactionEstimates, resolveModelLimit, withCompactionEstimates } from "../../src/runtime/compaction-estimate"
import { toWithParts } from "../../src/runtime/memory"
import { tmpdir } from "../fixture/fixture"

const log = [
  {
    type: "user/message",
    seq: 1,
    time: 10,
    data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
  },
  { type: "compaction/start", seq: 2, time: 20, data: { compactionId: "cmp1", turn: 1 } },
  {
    type: "compaction/summary",
    seq: 3,
    time: 21,
    data: {
      compactionId: "cmp1",
      provider: "p",
      model: "m",
      summary: [{ type: "text", text: "summary text" }],
      shadowedRange: { start: 1, end: 1 },
      shadowedSeqs: [1],
      shadowedTokenCount: 100,
    },
  },
  {
    type: "user/message",
    seq: 4,
    time: 22,
    data: { id: "checkpoint", source: { kind: "compact-checkpoint", compactionId: "cmp1" }, content: [] },
  },
  { type: "compaction/end", seq: 5, time: 23, data: { compactionId: "cmp1", turn: 1 } },
]

function fakeControl() {
  const reads: Array<{ from: number; limit: number }> = []
  return {
    reads,
    events: async (_sessionID: string, from = 0, limit = 500) => {
      reads.push({ from, limit })
      return { events: log.filter((event) => event.seq >= from).slice(0, limit) }
    },
  }
}

describe("a tail window that begins inside a compaction transaction", () => {
  test("gets the transaction head prepended, so the summary survives", async () => {
    const control = fakeControl()
    // The window starts at the summary: `compaction/start` is older than it.
    const events = await withCompactionHeads(control, "ses_dsh", 3, log.slice(2))
    expect(events.map((event) => (event as { type: string }).type)).toEqual([
      "compaction/start",
      "compaction/summary",
      "user/message",
      "compaction/end",
    ])
    const rows = toWithParts(events, "ses_runtime")
    expect(rows.map((row) => row.info.role)).toEqual(["user", "assistant"])
    expect(rows[1]!.info).toMatchObject({ summary: true, finish: "stop" })
    expect(rows[1]!.parts[0]).toMatchObject({ type: "text", text: "summary text" })
  })

  test("recovers a failed attempt whose whole body is older than the window", async () => {
    const failed: Array<{ type: string; seq: number; time: number; data: Record<string, unknown> }> = [
      log[0]!,
      { type: "compaction/start", seq: 2, time: 20, data: { compactionId: "cmp2", turn: null } },
      { type: "compaction/end", seq: 3, time: 21, data: { compactionId: "cmp2", turn: null, error: "summarization failed" } },
    ]
    const control = {
      events: async (_sessionID: string, from = 0, limit = 500) => ({
        events: failed.filter((event) => event.seq >= from).slice(0, limit),
      }),
    }
    const events = await withCompactionHeads(control, "ses_dsh", 3, failed.slice(2))
    const rows = toWithParts(events, "ses_runtime")
    expect(rows.map((row) => row.info.role)).toEqual(["user", "assistant"])
    expect(rows[1]!.info).toMatchObject({ summary: true, finish: "error" })
  })

  test("reads nothing when the window already carries the whole transaction", async () => {
    const control = fakeControl()
    expect(await withCompactionHeads(control, "ses_dsh", 0, log)).toBe(log)
    expect(await withCompactionHeads(control, "ses_dsh", 2, log.slice(1))).toEqual(log.slice(1))
    expect(control.reads).toEqual([])
  })
})

describe("the post-compaction estimate gets the product's own model limit", () => {
  const provider = {
    "octo-estimate": {
      npm: "@ai-sdk/openai-compatible",
      name: "Octo Estimate",
      options: { baseURL: "http://127.0.0.1:1/v1", apiKey: "estimate-key" },
      models: {
        "m-input": { name: "M Input", limit: { context: 200_000, input: 150_000, output: 8_000 } },
        "m-context": { name: "M Context", limit: { context: 128_000, output: 8_000 } },
      },
    },
  }

  test("prefers the input cap and falls back to the context window", async () => {
    await using tmp = await tmpdir({ config: { provider } })
    expect(await resolveModelLimit(tmp.path, "octo-estimate", "m-input")).toBe(150_000)
    expect(await resolveModelLimit(tmp.path, "octo-estimate", "m-context")).toBe(128_000)
    expect(await resolveModelLimit(tmp.path, "octo-estimate", "missing")).toBeUndefined()
  })

  test("fills the limit only on compaction parts that carry a token estimate", async () => {
    await using tmp = await tmpdir({ config: { provider } })
    const rows = toWithParts(
      [
        {
          type: "assistant/message",
          seq: 1,
          time: 10,
          data: {
            message: { id: "a1", source: { kind: "model", provider: "octo-estimate", model: "m-input" }, content: [] },
            usage: { inputTokens: 140_000, outputTokens: 100 },
          },
        },
        { type: "compaction/start", seq: 2, time: 20, data: { compactionId: "cmp1", turn: 1 } },
        {
          type: "compaction/summary",
          seq: 3,
          time: 21,
          data: {
            compactionId: "cmp1",
            provider: "octo-estimate",
            model: "m-input",
            summary: [{ type: "text", text: "summary text" }],
            shadowedRange: { start: 1, end: 1 },
            shadowedSeqs: [1],
            shadowedTokenCount: 120_000,
          },
        },
        {
          type: "user/message",
          seq: 4,
          time: 22,
          data: { id: "checkpoint", source: { kind: "compact-checkpoint", compactionId: "cmp1" }, content: [] },
        },
        { type: "compaction/end", seq: 5, time: 23, data: { compactionId: "cmp1", turn: 1 } },
      ],
      "ses_runtime",
    )
    expect(compactionEstimates(rows)).toEqual([])
    await withCompactionEstimates(tmp.path, rows)
    expect(compactionEstimates(rows)).toEqual([
      {
        messageID: rows[1]!.info.id,
        tokens: 20_000 + Math.ceil("summary text".length / 4),
        limit: 150_000,
        providerID: "octo-estimate",
        modelID: "m-input",
      },
    ])
  })
})
