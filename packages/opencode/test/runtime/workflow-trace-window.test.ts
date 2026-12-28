import { describe, expect, test } from "bun:test"
import { workflowTraceWindow } from "../../src/runtime/session-view"

describe("workflow trace window", () => {
  test("the tail includes the newest event and reports older history", () => {
    expect(workflowTraceWindow(4, 2)).toEqual({ fromSeq: 3, count: 2, hasMore: true })
    expect(workflowTraceWindow(4, 5)).toEqual({ fromSeq: 0, count: 5, hasMore: false })
  })

  test("an explicit cursor reads strictly older events without overlap", () => {
    expect(workflowTraceWindow(9, 3)).toEqual({ fromSeq: 7, count: 3, hasMore: true })
    expect(workflowTraceWindow(9, 3, 7)).toEqual({ fromSeq: 4, count: 3, hasMore: true })
    expect(workflowTraceWindow(9, 3, 4)).toEqual({ fromSeq: 1, count: 3, hasMore: true })
    expect(workflowTraceWindow(9, 3, 1)).toEqual({ fromSeq: 0, count: 1, hasMore: false })
    expect(workflowTraceWindow(9, 3, 0)).toEqual({ fromSeq: 0, count: 0, hasMore: false })
  })
})
