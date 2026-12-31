import { describe, expect, test } from "bun:test"
import { foldRuntimeCompaction } from "../../src/runtime/compaction-fold"
import { toWithParts } from "../../src/runtime/memory"
import type { MessageV2 } from "../../src/session/message-v2"

const user = (seq: number, id: string, time: number) => ({
  type: "user/message",
  seq,
  time,
  data: { id, source: { kind: "user" }, content: [{ type: "text", text: id }] },
})
const assistant = (seq: number, id: string, time: number) => ({
  type: "assistant/message",
  seq,
  time,
  data: { message: { id, source: { kind: "model", provider: "p", model: "m" }, content: [{ type: "text", text: id }] } },
})
const compaction = (id: string, shadowedSeqs: number[], startSeq: number, time: number, error?: string) => {
  const events: unknown[] = [
    { type: "compaction/start", seq: startSeq, time, data: { compactionId: id, turn: 1 } },
    {
      type: "compaction/summary",
      seq: startSeq + 1,
      time: time + 1,
      data: {
        compactionId: id,
        provider: "p",
        model: "m",
        summary: [{ type: "text", text: "summary" }],
        shadowedRange: { start: shadowedSeqs[0]!, end: shadowedSeqs.at(-1)! },
        shadowedSeqs,
        shadowedTokenCount: 100,
      },
    },
  ]
  if (error === undefined) {
    events.push({
      type: "user/message",
      seq: startSeq + 2,
      time: time + 2,
      data: { id: `checkpoint-${id}`, source: { kind: "compact-checkpoint", compactionId: id }, content: [] },
    })
  }
  events.push({ type: "compaction/end", seq: startSeq + 3, time: time + 3, data: { compactionId: id, turn: 1, ...(error ? { error } : {}) } })
  return events
}
const ids = (rows: MessageV2.WithParts[]) => rows.map((row) => row.info.id as string)

describe("folding a DSH session's history at its compaction anchor", () => {
  test("drops everything before the latest completed anchor and keeps log order", () => {
    const rows = toWithParts(
      [
        user(1, "u1", 10),
        assistant(2, "a1", 11),
        user(3, "u2", 12),
        assistant(4, "a2", 13),
        ...compaction("cmp1", [1, 2, 3, 4], 5, 14),
        user(9, "u3", 18),
        assistant(10, "a3", 19),
      ],
      "ses_runtime",
    )
    expect(ids(foldRuntimeCompaction(rows))).toEqual([
      "msg_checkpoint-cmp1",
      "msg_compaction_summary_cmp1",
      "msg_u3",
      "msg_a3",
    ])
  })

  test("folds at the latest anchor only, so a second compaction still shows its own summary", () => {
    const rows = toWithParts(
      [
        user(1, "u1", 10),
        assistant(2, "a1", 11),
        ...compaction("cmp1", [1, 2], 3, 12),
        user(6, "u2", 16),
        assistant(7, "a2", 17),
        ...compaction("cmp2", [6, 7], 8, 18),
        user(11, "u3", 22),
      ],
      "ses_runtime",
    )
    expect(ids(foldRuntimeCompaction(rows))).toEqual([
      "msg_checkpoint-cmp2",
      "msg_compaction_summary_cmp2",
      "msg_u3",
    ])
  })

  test("keeps the full history when the latest compaction failed", () => {
    const rows = toWithParts([user(1, "u1", 10), assistant(2, "a1", 11), ...compaction("cmp1", [1, 2], 3, 12, "failed"), user(6, "u2", 16)], "ses_runtime")
    expect(ids(foldRuntimeCompaction(rows))).toEqual(ids(rows))
  })

  test("keeps the full history when the anchor names no retained row", () => {
    const rows = toWithParts([user(1, "u1", 10), ...compaction("cmp1", [1], 2, 12)], "ses_runtime")
    expect(ids(foldRuntimeCompaction(rows))).toEqual(ids(rows))
  })

  test("returns a copy when there is nothing to fold", () => {
    const rows = toWithParts([user(1, "u1", 10), assistant(2, "a1", 11)], "ses_runtime")
    const folded = foldRuntimeCompaction(rows)
    expect(folded).not.toBe(rows)
    expect(ids(folded)).toEqual(["msg_u1", "msg_a1"])
  })
})
