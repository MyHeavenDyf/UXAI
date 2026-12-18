import { beforeEach, describe, expect, test } from "bun:test"
import { SubmitReceipts, createReceiptReconciler, RECEIPT_POLICY, type ReconcileOutcome } from "./submit-receipt"

beforeEach(() => {
  SubmitReceipts.reset()
})

/** Deterministic clock: timers only fire when the test runs them. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>()
  let next = 0
  return {
    timers: {
      set: (fn: () => void, ms: number) => {
        const handle = ++next
        pending.set(handle, { fn, ms })
        return handle
      },
      clear: (handle: unknown) => {
        pending.delete(handle as number)
      },
    },
    delays: () => [...pending.values()].map((entry) => entry.ms),
    size: () => pending.size,
    async fire() {
      const entry = [...pending.entries()][0]
      if (!entry) throw new Error("no pending timer")
      pending.delete(entry[0])
      entry[1].fn()
      await flush()
    },
  }
}

async function flush() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const statusOf = (sessionID: string, messageID: string) =>
  SubmitReceipts.forSession(sessionID)().find((item) => item.messageID === messageID)?.status

describe("M10-0-5 receipt reconciler", () => {
  test("submitting times out into unknown and enters reconciliation", async () => {
    const clock = manualTimers()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_1",
      fetch: async () => {
        calls += 1
        return { status: "queued", messageId: "srv_1" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_1")
    reconciler.armSubmitTimeout()

    expect(clock.delays()).toEqual([RECEIPT_POLICY.submitTimeoutMs])
    expect(statusOf("ses_1", "msg_1")).toBe("submitting")

    await clock.fire()
    // the timeout must not silently keep the row in `submitting`
    expect(statusOf("ses_1", "msg_1")).not.toBe("submitting")
    expect(calls).toBe(1)
    expect(statusOf("ses_1", "msg_1")).toBe("queued")
  })

  test("a submit that resolves in time never leaves the submitting state by timeout", async () => {
    const clock = manualTimers()
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_2",
      fetch: async () => ({ status: "unknown" }) satisfies ReconcileOutcome,
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_2")
    reconciler.armSubmitTimeout()
    SubmitReceipts.queued("ses_1", "msg_2")

    await clock.fire()
    expect(statusOf("ses_1", "msg_2")).toBe("queued")
  })

  test("unknown reconciles repeatedly with exponential backoff until the attempt cap", async () => {
    const clock = manualTimers()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_3",
      fetch: async () => {
        calls += 1
        return { status: "unknown" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_3")
    SubmitReceipts.unknown("ses_1", "msg_3")
    reconciler.start()
    await flush()

    const seen: number[] = []
    for (let i = 0; i < RECEIPT_POLICY.maxAttempts; i++) {
      expect(statusOf("ses_1", "msg_3")).not.toBe("needs-operator")
      seen.push(clock.delays()[0]!)
      await clock.fire()
    }

    expect(calls).toBe(RECEIPT_POLICY.maxAttempts)
    // more than the historical single reconcile: the loop keeps going while unknown
    expect(calls).toBeGreaterThan(1)
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!)
    expect(seen[0]).toBe(RECEIPT_POLICY.firstDelayMs)
    expect(Math.max(...seen)).toBeLessThanOrEqual(RECEIPT_POLICY.maxDelayMs)
    expect(statusOf("ses_1", "msg_3")).toBe("needs-operator")
    // terminal: no further automatic attempts
    expect(clock.size()).toBe(0)
  })

  test("a resolved receipt stops the loop", async () => {
    const clock = manualTimers()
    const outcomes: ReconcileOutcome[] = [{ status: "unknown" }, { status: "retry" }]
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_4",
      fetch: async () => outcomes[calls++] ?? { status: "unknown" },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_4")
    reconciler.start()
    await flush()

    await clock.fire()
    expect(statusOf("ses_1", "msg_4")).toBe("unknown")
    expect(clock.size()).toBe(1)

    await clock.fire()
    expect(statusOf("ses_1", "msg_4")).toBe("retry")
    expect(clock.size()).toBe(0)
    expect(calls).toBe(2)
  })

  test("a fetch failure stays unknown and still counts against the cap", async () => {
    const clock = manualTimers()
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_5",
      fetch: async () => {
        throw new Error("network down")
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_5")
    reconciler.start()
    await flush()

    await clock.fire()
    expect(statusOf("ses_1", "msg_5")).toBe("unknown")
    expect(clock.size()).toBe(1)
  })

  test("cancel stops the loop and a dismissed receipt is never resurrected", async () => {
    const clock = manualTimers()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_6",
      fetch: async () => {
        calls += 1
        return { status: "unknown" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_6")
    reconciler.start()
    await flush()
    reconciler.cancel()
    expect(clock.size()).toBe(0)

    SubmitReceipts.clear("ses_1", "msg_6")
    const reconciler2 = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_6",
      fetch: async () => {
        calls += 1
        return { status: "unknown" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    reconciler2.start()
    await flush()
    expect(clock.size()).toBe(0)
    expect(calls).toBe(0)
  })

  // 集成复核（lead）：提交成功后的那一次确认必须真的打到服务端。
  // confirm() 若用默认 allowQueued=false 调 attempt()，settled("queued") 会让它
  // 直接返回 —— 收据永远停在 queued、既不对账也不自动清除（等于把旧 800ms 对账丢了）。
  test("confirm reconciles an already queued receipt against the server", async () => {
    const clock = manualTimers()
    let calls = 0
    let queuedCalls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_7",
      fetch: async () => {
        calls += 1
        return { status: "queued", messageId: "srv_7" } satisfies ReconcileOutcome
      },
      onQueued: () => {
        queuedCalls += 1
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_7")
    SubmitReceipts.queued("ses_1", "msg_7")
    reconciler.confirm()

    expect(clock.delays()).toEqual([RECEIPT_POLICY.firstDelayMs])
    await clock.fire()
    expect(calls).toBe(1)
    expect(queuedCalls).toBe(1)
    expect(statusOf("ses_1", "msg_7")).toBe("queued")
    expect(clock.size()).toBe(0)
  })

  test("a confirm the server disagrees with falls back into the backoff loop", async () => {
    const clock = manualTimers()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_8",
      fetch: async () => {
        calls += 1
        return { status: "unknown" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_8")
    SubmitReceipts.queued("ses_1", "msg_8")
    reconciler.confirm()

    await clock.fire()
    expect(calls).toBe(1)
    expect(statusOf("ses_1", "msg_8")).toBe("unknown")
    expect(clock.size()).toBe(1)
  })
})
