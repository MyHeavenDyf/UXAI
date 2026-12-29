import { describe, expect, test } from "bun:test"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { isActiveSessionStatus, staleBusySessionIDs } from "./session-status-reconcile"

const busy: SessionStatus = { type: "busy" }
const idle: SessionStatus = { type: "idle" }
const retry: SessionStatus = { type: "retry", attempt: 1, message: "retrying", next: 1000 }

describe("isActiveSessionStatus", () => {
  test("treats busy and retry as active", () => {
    expect(isActiveSessionStatus(busy)).toBe(true)
    expect(isActiveSessionStatus(retry)).toBe(true)
  })

  test("treats idle and absent as inactive", () => {
    expect(isActiveSessionStatus(idle)).toBe(false)
    expect(isActiveSessionStatus(undefined)).toBe(false)
  })
})

describe("staleBusySessionIDs", () => {
  test("clears local busy/retry entries missing or idle in the server snapshot", () => {
    expect(
      staleBusySessionIDs({
        local: {
          running: busy,
          retrying: retry,
          idle: idle,
          finished: busy,
          idleServer: busy,
        },
        server: {
          running: busy,
          idle: idle,
          idleServer: idle,
        },
      }),
    ).toEqual(["retrying", "finished", "idleServer"])
  })

  test("keeps a local busy entry that the server still reports as busy or retrying", () => {
    expect(
      staleBusySessionIDs({
        local: { busy: busy, retry: busy },
        server: { busy: busy, retry },
      }),
    ).toEqual([])
  })
})
