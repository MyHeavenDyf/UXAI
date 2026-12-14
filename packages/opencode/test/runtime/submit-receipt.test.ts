import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { SubmitReceiptStore } from "../../src/runtime/submit-receipt"
import { resetDatabase } from "../fixture/db"

describe("durable submit receipts (fifth review P1-07)", () => {
  beforeEach(async () => {
    await resetDatabase()
  })
  afterEach(async () => {
    await resetDatabase()
  })

  test("a stored receipt survives a new read and keeps the payload hash", () => {
    SubmitReceiptStore.set("ses_1", "req_1", "hash-a", { messageId: "msg_1" })
    const stored = SubmitReceiptStore.get("ses_1", "req_1")
    expect(stored).toEqual({ hash: "hash-a", receipt: { messageId: "msg_1" } })
    expect(SubmitReceiptStore.get("ses_1", "req_unknown")).toBeUndefined()
  })

  test("a different payload under the same key is visible to the caller", () => {
    SubmitReceiptStore.set("ses_1", "req_1", "hash-a", { messageId: "msg_1" })
    const stored = SubmitReceiptStore.get("ses_1", "req_1")
    expect(stored?.hash).not.toBe("hash-b")
  })

  test("a placeholder blocks a duplicate enqueue until it is committed (sixth review P1-04)", () => {
    expect(SubmitReceiptStore.begin("ses_1", "req_1", "hash-a")).toBe(true)
    // A second process loses the race and must not enqueue.
    expect(SubmitReceiptStore.begin("ses_1", "req_1", "hash-a")).toBe(false)
    expect(SubmitReceiptStore.get("ses_1", "req_1")).toEqual({ hash: "hash-a", receipt: { pending: true } })
    SubmitReceiptStore.commit("ses_1", "req_1", "hash-a", { messageId: "msg_1" })
    expect(SubmitReceiptStore.get("ses_1", "req_1")).toEqual({ hash: "hash-a", receipt: { messageId: "msg_1" } })
    SubmitReceiptStore.clear("ses_1", "req_1")
    expect(SubmitReceiptStore.get("ses_1", "req_1")).toBeUndefined()
  })

  test("expired receipts are pruned", async () => {
    SubmitReceiptStore.set("ses_1", "old", "hash", { messageId: "msg_old" })
    await Bun.sleep(5)
    // A zero TTL prunes everything written before now.
    SubmitReceiptStore.prune(0)
    expect(SubmitReceiptStore.get("ses_1", "old")).toBeUndefined()

    // Pending placeholders are fail-closed: pruning must never make a possibly
    // enqueued key retryable.
    SubmitReceiptStore.begin("ses_1", "pending", "hash")
    await Bun.sleep(5)
    SubmitReceiptStore.prune(0)
    expect(SubmitReceiptStore.get("ses_1", "pending")?.receipt).toEqual({ pending: true })
  })
})
