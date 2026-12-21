import { describe, expect, test } from "bun:test"
import { isSharedSession, markSharedSession, resetSharedSessions } from "./shared-session-marks"

describe("M12-2-8 imported session marks", () => {
  test("only marked sessions are reported as shared", () => {
    resetSharedSessions()
    expect(isSharedSession("ses_a")).toBe(false)
    expect(isSharedSession(undefined)).toBe(false)
    markSharedSession("ses_a")
    expect(isSharedSession("ses_a")).toBe(true)
    expect(isSharedSession("ses_b")).toBe(false)
    markSharedSession("ses_a")
    expect(isSharedSession("ses_a")).toBe(true)
    resetSharedSessions()
    expect(isSharedSession("ses_a")).toBe(false)
  })
})
