import { beforeEach, describe, expect, test } from "bun:test"
import { Dispatch } from "../../src/runtime/dispatch"
import { resetDatabase } from "../fixture/db"

describe("M12.1-3-3 dispatch generations", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  test("a newer recovery generation cannot open while an older accepted record is unreconciled", () => {
    const first = Dispatch.begin({ planId: "plan_epoch", kind: "auto-continue", recoveryEpoch: 0 })
    expect(first.claimed).toBe(true)
    expect(Dispatch.dispatching(first.record.actionId, first.owner)).toBe(true)
    expect(Dispatch.accepted(first.record.actionId, first.owner, "msg_1")).toBe(true)

    const next = Dispatch.begin({ planId: "plan_epoch", kind: "auto-continue", recoveryEpoch: 1 })
    expect(next.claimed).toBe(false)
    expect(next.record.actionId).toBe(first.record.actionId)
    expect(next.record.status).toBe("accepted")
  })
})
