import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  PENDING_RECEIPT,
  SubmitReceiptStore,
  decideReceiptReconciliation,
  placeholderFor,
  reconcilePendingReceipt,
  scanForPlaceholderMessage,
  textHashOf,
} from "../../src/runtime/submit-receipt"
import { resetDatabase } from "../fixture/db"

const userMessage = (id: string, text: string, time: number, source = "user") => ({
  type: "user/message",
  seq: time,
  time,
  data: { id, source: { kind: source }, content: [{ type: "text", text }] },
})

/** DSH's durable enqueue record: the prompt was accepted, no turn materialized it yet. */
const spliced = (id: string, text: string, time: number, source = "user") => ({
  type: "agent/inbox/spliced",
  seq: time,
  time,
  data: { target: "next-turn", start: 0, inserted: [{ id, source: { kind: source }, content: [{ type: "text", text }] }] },
})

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
    expect(stored).toEqual({ hash: "hash-a", receipt: { messageId: "msg_1" }, createdAt: expect.any(Number) })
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
    expect(SubmitReceiptStore.get("ses_1", "req_1")?.receipt).toEqual({ pending: true })
    SubmitReceiptStore.commit("ses_1", "req_1", "hash-a", { messageId: "msg_1" })
    expect(SubmitReceiptStore.get("ses_1", "req_1")?.receipt).toEqual({ messageId: "msg_1" })
    SubmitReceiptStore.clear("ses_1", "req_1")
    expect(SubmitReceiptStore.get("ses_1", "req_1")).toBeUndefined()
  })

  test("markQueued records the enqueue id and keeps what a retry needs to recognise the turn", () => {
    const placeholder = placeholderFor([{ type: "text", text: "deploy the fix" }])
    SubmitReceiptStore.begin("ses_1", "req_1", "hash-a", placeholder)
    SubmitReceiptStore.markQueued("ses_1", "req_1", "hash-a", "msg_1", placeholder)
    expect(SubmitReceiptStore.get("ses_1", "req_1")?.receipt).toEqual({
      ...placeholder,
      messageId: "msg_1",
    })
    expect(textHashOf([{ type: "text", text: "deploy the fix" }])).toBe(placeholder.textHash)
  })

  test("pending reconciliation: visible enqueue commits, absent idle retries, active stays unknown", () => {
    const events = [userMessage("msg_1", "earlier", 10)]
    expect(decideReceiptReconciliation({ receipt: { pending: true, messageId: "msg_1" }, events, sessionActive: false })).toBe("queued")
    // No prompt was logged since the reservation and the session is idle.
    expect(decideReceiptReconciliation({ receipt: { pending: true, messageId: "msg_missing" }, events, sessionActive: false })).toBe("retry")
    expect(decideReceiptReconciliation({ receipt: { pending: true, messageId: "msg_missing" }, events, sessionActive: true })).toBe("unknown")
  })

  test("a placeholder without an enqueue id is recognised by its text logged after the reservation", () => {
    const placeholder = placeholderFor([{ type: "text", text: "continue the plan" }])
    expect(placeholder.createdAt).toBeNumber()
    expect(placeholder.textHash).toBeString()
    const { textHash, createdAt } = placeholder as { textHash: string; createdAt: number }
    const mine = userMessage("msg_9", "continue the plan", createdAt + 5)
    // The same prompt sent earlier does not belong to this reservation.
    const earlier = userMessage("msg_3", "continue the plan", createdAt - 60_000)
    expect(decideReceiptReconciliation({ receipt: placeholder, events: [earlier, mine], sessionActive: true })).toBe("queued")
    // Another prompt since the reservation is not ours: absence is unprovable.
    expect(decideReceiptReconciliation({ receipt: placeholder, events: [earlier, userMessage("msg_8", "something else", createdAt + 1)], sessionActive: false })).toBe("unknown")
    // Nothing since the reservation, session idle: safe to retry.
    expect(decideReceiptReconciliation({ receipt: placeholder, events: [earlier], sessionActive: false })).toBe("retry")
    // DSH's injected context is never mistaken for the prompt.
    const injected = userMessage("msg_ctx", "continue the plan", createdAt + 5, "runtime-context")
    expect(decideReceiptReconciliation({ receipt: placeholder, events: [injected], sessionActive: false })).toBe("retry")
  })

  test("a placeholder from before text hashes existed is released once nothing was logged since its row was created", () => {
    const createdAt = Date.now()
    const events = [userMessage("msg_old", "earlier prompt", createdAt - 60_000)]
    const reconcile = (sessionActive: boolean) =>
      reconcilePendingReceipt({
        read: async () => events,
        sessionActive: async () => sessionActive,
        pending: { ...PENDING_RECEIPT, createdAt },
      })
    return Promise.all([reconcile(false), reconcile(true)]).then(([idle, active]) => {
      expect(idle.decision).toBe("retry")
      expect(active.decision).toBe("unknown")
    })
  })

  test("reconciliation fails closed when the session state cannot be read", async () => {
    const outcome = await reconcilePendingReceipt({
      read: async () => [],
      sessionActive: async () => {
        throw new Error("control plane down")
      },
      pending: { ...PENDING_RECEIPT, createdAt: Date.now() },
    })
    expect(outcome.decision).toBe("unknown")
  })

  test("a queued placeholder is never pruned (eighth review P1-A)", async () => {
    SubmitReceiptStore.begin("ses_1", "req_1", "hash-a")
    SubmitReceiptStore.markQueued("ses_1", "req_1", "hash-a", "msg_1")
    await Bun.sleep(5)
    SubmitReceiptStore.prune(0)
    expect(SubmitReceiptStore.get("ses_1", "req_1")?.receipt).toEqual({ pending: true, messageId: "msg_1" })
    SubmitReceiptStore.commit("ses_1", "req_1", "hash-a", { messageId: "msg_1" })
    await Bun.sleep(5)
    SubmitReceiptStore.prune(0)
    expect(SubmitReceiptStore.get("ses_1", "req_1")).toBeUndefined()
  })

  test("reconciliation pages the whole log (eighth review P1-B)", async () => {
    const total = 300_000
    const pageSize = 5000
    const events = Array.from({ length: total }, (_, index) => ({ type: "assistant/message", seq: index, time: index, data: {} }))
    events[250_000] = { ...userMessage("msg_late", "late", 250_000), seq: 250_000 }
    const read = async (from: number, limit: number) => events.slice(from, from + limit)
    expect((await scanForPlaceholderMessage(read, { messageId: "msg_late" }, { pageSize })).outcome).toBe("found")
    expect((await scanForPlaceholderMessage(read, { messageId: "msg_missing" }, { pageSize })).outcome).toBe("missing")
    const failing = async (from: number, limit: number) => {
      if (from >= 15_000) throw new Error("boom")
      return events.slice(from, from + limit)
    }
    expect((await scanForPlaceholderMessage(failing, { messageId: "msg_missing" }, { pageSize })).outcome).toBe("incomplete")
  })

  test("a durable enqueue record without a materialized turn is never sent again (M10-A-9)", () => {
    const placeholder = placeholderFor([{ type: "text", text: "deploy the fix" }])
    const createdAt = placeholder.createdAt!
    // Recognised by its text, the way a crash before `markQueued` leaves it.
    expect(
      decideReceiptReconciliation({
        receipt: placeholder,
        events: [spliced("msg_1", "deploy the fix", createdAt + 5)],
        sessionActive: false,
      }),
    ).toBe("unknown")
    // Recognised by the enqueue id, the way a crash before `commit` leaves it.
    expect(
      decideReceiptReconciliation({
        receipt: { ...placeholder, messageId: "msg_1" },
        events: [spliced("msg_1", "a different text", createdAt + 5)],
        sessionActive: false,
      }),
    ).toBe("unknown")
    // A materialized turn still proves the submission was accepted.
    expect(
      decideReceiptReconciliation({
        receipt: placeholder,
        events: [spliced("msg_1", "deploy the fix", createdAt + 5), userMessage("msg_1", "deploy the fix", createdAt + 6)],
        sessionActive: false,
      }),
    ).toBe("queued")
    // DSH's injected context is not an enqueue of ours.
    expect(
      decideReceiptReconciliation({
        receipt: placeholder,
        events: [spliced("msg_ctx", "deploy the fix", createdAt + 5, "runtime-context")],
        sessionActive: false,
      }),
    ).toBe("retry")
    // An enqueue record from before the reservation is not ours either.
    expect(
      decideReceiptReconciliation({
        receipt: placeholder,
        events: [spliced("msg_0", "deploy the fix", createdAt - 60_000)],
        sessionActive: false,
      }),
    ).toBe("retry")
  })

  test("the paged scan reports a durable enqueue record (M10-A-9)", async () => {
    const placeholder = placeholderFor([{ type: "text", text: "deploy the fix" }])
    const createdAt = placeholder.createdAt!
    const events = [spliced("msg_1", "deploy the fix", createdAt + 5)]
    const scan = await scanForPlaceholderMessage(async () => events, placeholder)
    expect({ outcome: scan.outcome, enqueued: scan.enqueued?.type, found: scan.found }).toEqual({
      outcome: "missing",
      enqueued: "agent/inbox/spliced",
      found: undefined,
    })
    const outcome = await reconcilePendingReceipt({
      read: async () => events,
      sessionActive: async () => false,
      pending: placeholder,
    })
    expect(outcome.decision).toBe("unknown")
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
