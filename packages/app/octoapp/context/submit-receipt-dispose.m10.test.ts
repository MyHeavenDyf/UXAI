import { beforeEach, describe, expect, test } from "bun:test"
import { SubmitReceipts, createReceiptReconciler, type ReconcileOutcome } from "./submit-receipt"

// M10-D-9：收据 store 与 reconciler 在卸载时无人清理。
// reconciler 由页面提交时创建（`pages/make/index.tsx` 的 `activeReconciler` 是局部变量，
// 没有 onCleanup），卸载后仍会按退避继续轮询 `/session/:id/receipt` 并写回一个
// 已经没有读者的模块级 store。这里验证 store 提供的统一卸载出口。

beforeEach(() => {
  // 其他套件可能留下仍在轮询的 reconciler；这里按卸载路径统一清场。
  SubmitReceipts.dispose()
})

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
    size: () => pending.size,
    async fire() {
      const entry = [...pending.entries()][0]
      if (!entry) throw new Error("no pending timer")
      pending.delete(entry[0])
      entry[1].fn()
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    },
  }
}

describe("M10-D-9 receipt store teardown", () => {
  test("dispose stops every live reconciler and empties the store", async () => {
    const clock = manualTimers()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_1",
      messageID: "msg_1",
      fetch: async () => {
        calls += 1
        return { status: "unknown" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_1", "msg_1")
    reconciler.start()
    expect(clock.size()).toBe(1)
    expect(SubmitReceipts.forSession("ses_1")()).toHaveLength(1)

    SubmitReceipts.dispose()

    // 卸载后不得再有定时器、不得再轮询、也不得留下无人阅读的行。
    expect(clock.size()).toBe(0)
    expect(SubmitReceipts.forSession("ses_1")()).toHaveLength(0)
    await clock.fire().catch(() => {})
    expect(calls).toBe(0)
  })

  test("dispose also stops a pending submit timeout", () => {
    const clock = manualTimers()
    const reconciler = createReceiptReconciler({
      sessionID: "ses_2",
      messageID: "msg_2",
      fetch: async () => ({ status: "unknown" }) satisfies ReconcileOutcome,
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_2", "msg_2")
    reconciler.armSubmitTimeout()
    expect(clock.size()).toBe(1)

    SubmitReceipts.dispose()
    expect(clock.size()).toBe(0)
  })

  test("a reconciler created after dispose works normally", async () => {
    const clock = manualTimers()
    SubmitReceipts.dispose()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_3",
      messageID: "msg_3",
      fetch: async () => {
        calls += 1
        return { status: "queued", messageId: "srv_3" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_3", "msg_3")
    reconciler.start()
    await clock.fire()
    expect(calls).toBe(1)
    expect(SubmitReceipts.get("ses_3", "msg_3")?.status).toBe("queued")
  })

  test("a settled reconciler is not kept alive by the registry", async () => {
    const clock = manualTimers()
    const reconciler = createReceiptReconciler({
      sessionID: "ses_4",
      messageID: "msg_4",
      fetch: async () => ({ status: "queued", messageId: "srv_4" }) satisfies ReconcileOutcome,
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_4", "msg_4")
    reconciler.start()
    await clock.fire()
    expect(SubmitReceipts.get("ses_4", "msg_4")?.status).toBe("queued")
    expect(SubmitReceipts.liveReconcilers()).toBe(0)

    // 终态之后 dispose 不得把它当作仍在轮询的 reconciler 复活或报错。
    SubmitReceipts.dispose()
    expect(clock.size()).toBe(0)
    expect(SubmitReceipts.forSession("ses_4")()).toHaveLength(0)
  })

  test("clearing a receipt stops its reconciler so the row cannot come back", async () => {
    const clock = manualTimers()
    let calls = 0
    const reconciler = createReceiptReconciler({
      sessionID: "ses_6",
      messageID: "msg_6",
      fetch: async () => {
        calls += 1
        return { status: "unknown" } satisfies ReconcileOutcome
      },
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_6", "msg_6")
    reconciler.start()
    expect(clock.size()).toBe(1)

    SubmitReceipts.clear("ses_6", "msg_6")

    expect(clock.size()).toBe(0)
    expect(SubmitReceipts.get("ses_6", "msg_6")).toBeUndefined()
    expect(SubmitReceipts.liveReconcilers()).toBe(0)
    await clock.fire().catch(() => {})
    expect(calls).toBe(0)
  })

  test("dispose is idempotent", () => {
    const clock = manualTimers()
    const reconciler = createReceiptReconciler({
      sessionID: "ses_5",
      messageID: "msg_5",
      fetch: async () => ({ status: "unknown" }) satisfies ReconcileOutcome,
      timers: clock.timers,
    })
    SubmitReceipts.start("ses_5", "msg_5")
    reconciler.start()
    SubmitReceipts.dispose()
    SubmitReceipts.dispose()
    expect(clock.size()).toBe(0)
    expect(SubmitReceipts.liveReconcilers()).toBe(0)
  })
})
