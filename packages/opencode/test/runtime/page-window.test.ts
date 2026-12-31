import { describe, expect, test } from "bun:test"
import { pageWindowNeedsGrowth } from "../../src/runtime/session-view"

describe("L-03 history page window", () => {
  test("a tail window with no row older than the cursor keeps growing", () => {
    // 20,003-event session, cursor already below the 5,000-event tail window:
    // the window holds plenty of newer rows and still no older one.
    expect(pageWindowNeedsGrowth({ olderRows: 0, limit: 20, from: 15_003, windowSize: 5_000 })).toBe(true)
    expect(pageWindowNeedsGrowth({ olderRows: 20, limit: 20, from: 15_003, windowSize: 5_000 })).toBe(true)
  })

  test("growth stops once the window holds more older rows than the page needs", () => {
    expect(pageWindowNeedsGrowth({ olderRows: 21, limit: 20, from: 15_003, windowSize: 5_000 })).toBe(false)
  })

  test("growth stops at the start of the log and at the event ceiling", () => {
    expect(pageWindowNeedsGrowth({ olderRows: 3, limit: 20, from: 0, windowSize: 5_000 })).toBe(false)
    expect(pageWindowNeedsGrowth({ olderRows: 3, limit: 20, from: 1, windowSize: 100_000 })).toBe(false)
  })
})
