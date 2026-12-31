import { describe, expect, test } from "bun:test"
import { collectStopSessionIDs, isActiveSessionStatus } from "./session-abort"

describe("session abort scope", () => {
  test("treats busy and retry as active, idle as inactive", () => {
    expect(isActiveSessionStatus({ type: "busy" })).toBe(true)
    expect(isActiveSessionStatus({ type: "retry" })).toBe(true)
    expect(isActiveSessionStatus({ type: "idle" })).toBe(false)
    expect(isActiveSessionStatus(undefined)).toBe(false)
  })

  test("collects main, plan, active pattern and all active child sessions without early return", () => {
    const statuses: Record<string, { type: string }> = {
      main: { type: "busy" },
      plan: { type: "idle" },
      code: { type: "busy" },
      design: { type: "retry" },
      pattern: { type: "busy" },
      idleChild: { type: "idle" },
      other: { type: "busy" },
    }
    const targets = collectStopSessionIDs({
      mainSessionID: "main",
      childSessionIDs: ["plan", "code", "design", "pattern", "idleChild"],
      activePlanSessionID: "plan",
      activePatternSessionID: "pattern",
      patternParentSessionID: "main",
      statusOf: (id) => statuses[id],
    })

    expect(new Set(targets)).toEqual(new Set(["main", "plan", "code", "design", "pattern"]))
    expect(targets).not.toContain("idleChild")
    expect(targets).not.toContain("other")
  })

  test("does not include a pattern child that belongs to another session", () => {
    const targets = collectStopSessionIDs({
      mainSessionID: "main",
      childSessionIDs: [],
      activePatternSessionID: "pattern",
      patternParentSessionID: "other",
      statusOf: () => undefined,
    })
    expect(targets).toEqual(["main"])
  })
})
