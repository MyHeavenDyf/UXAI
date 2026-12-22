import { describe, expect, test } from "bun:test"
import { SessionRecovery } from "../../src/session/recovery"

const base = {
  aborted: false,
  committed: false,
  streamIncomplete: true,
  streamIncompleteRetries: 0,
  maxStreamIncompleteRetries: 1,
}

describe("session.recovery.manualRecoveryDecision", () => {
  test("allows an uncommitted stream-incomplete retry within its category budget", () => {
    expect(SessionRecovery.manualRecoveryDecision(base)).toEqual({ retry: true, observation: "retry" })
  })

  test("does not replay after any committed progress, including generic errors", () => {
    expect(SessionRecovery.manualRecoveryDecision({ ...base, committed: true, streamIncomplete: false })).toEqual({
      retry: false,
      observation: "blocked_progress",
    })
  })

  test("stops stream-incomplete retries when the category budget is exhausted", () => {
    expect(
      SessionRecovery.manualRecoveryDecision({ ...base, streamIncompleteRetries: 1 }),
    ).toEqual({ retry: false, observation: "exhausted" })
  })

  test("keeps a shared budget after switching to a generic error", () => {
    expect(
      SessionRecovery.manualRecoveryDecision({ ...base, streamIncomplete: false, streamIncompleteRetries: 1 }),
    ).toEqual({ retry: false, observation: "exhausted" })
    expect(SessionRecovery.manualRecoveryDecision({ ...base, streamIncomplete: false })).toEqual({ retry: true })
  })

  test("never retries after user cancellation", () => {
    expect(SessionRecovery.manualRecoveryDecision({ ...base, aborted: true })).toEqual({
      retry: false,
      observation: "cancelled",
    })
    expect(
      SessionRecovery.manualRecoveryDecision({ ...base, aborted: true, streamIncomplete: false }),
    ).toEqual({ retry: false })
  })
})
