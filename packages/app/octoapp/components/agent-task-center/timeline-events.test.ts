import { describe, expect, test } from "bun:test"
import type { RuntimeTraceEvent } from "@/utils/runtime-composition"
import { mergeTraceEvents, sortTraceEvents, traceEventKey } from "./timeline-events"

const event = (seq: number | undefined, agentID?: string, time?: number): RuntimeTraceEvent => ({
  type: "assistant/message",
  ...(seq === undefined ? {} : { seq }),
  ...(time === undefined ? {} : { time }),
  ...(agentID === undefined ? {} : { agentID }),
  data: {},
})

describe("M12-1-3 merged timeline events", () => {
  test("dedupes per source agent, not by seq across sources", () => {
    const merged = mergeTraceEvents([event(1, "a"), event(1, "b"), event(1, "a"), event(2, "b")])
    expect(merged.map((item) => `${item.agentID}:${item.seq}`)).toEqual(["a:1", "b:1", "b:2"])
  })

  test("keeps events without a sequence and events without an agent", () => {
    const merged = mergeTraceEvents([event(undefined), event(undefined), event(3)])
    expect(merged).toHaveLength(3)
    expect(traceEventKey(event(undefined))).toBeUndefined()
  })

  test("sorts stably by time, source agent and sequence", () => {
    const sorted = sortTraceEvents([event(2, "b", 10), event(1, "b", 10), event(1, "a", 10), event(9, "a", 5)])
    expect(sorted.map((item) => `${item.time}:${item.agentID}:${item.seq}`)).toEqual([
      "5:a:9",
      "10:a:1",
      "10:b:1",
      "10:b:2",
    ])
  })
})
