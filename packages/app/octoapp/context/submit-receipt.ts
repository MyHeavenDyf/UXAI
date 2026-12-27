import { createStore } from "solid-js/store"
import type { AgentTaskClient } from "@/utils/agent-task-client"

/**
 * Product-visible state of one prompt submission.
 *
 * `submitting` → request in flight; `queued` → the server accepted it;
 * `reconciling`/`unknown`/`retry` → the client could not confirm the enqueue
 * and is reconciling against the durable receipt; `failed` → the enqueue
 * request failed and may be retried with the same idempotency key;
 * `needs-operator` → automatic reconciliation gave up after the attempt cap
 * and a human has to decide (retry with the same idempotency key, or discard).
 */
export type SubmitReceiptStatus =
  | "submitting"
  | "queued"
  | "reconciling"
  | "unknown"
  | "retry"
  | "failed"
  | "needs-operator"

export type PendingSubmit = {
  sessionID: string
  messageID: string
  status: SubmitReceiptStatus
  messageId?: string
  /** User-visible draft carried by the queue dock while the submission is in flight. */
  text?: string
  /** Whether the draft carried a file/image attachment; text-only receipts may use text matching. */
  hasAttachments?: boolean
  error?: string
  /**
   * M10-D-1: the reason this receipt is in its state, as an i18n key. A reason
   * the store itself produced (`RECEIPT_REASONS`) must be translatable; a raw
   * `error` string from a caller stays verbatim.
   */
  reasonKey?: ReceiptTextKey
  reasonParams?: Record<string, string | number>
  /** Automatic reconciliation attempts already spent on this receipt. */
  attempts?: number
  startedAt: number
  updatedAt: number
  /** Re-submits the same idempotency key (never creates a second turn). */
  retry?: () => void
}

const [store, setStore] = createStore({ items: [] as PendingSubmit[] })

/**
 * M10-D-9: reconcilers still polling. Callers create one per submit attempt and
 * keep it in a local variable (`pages/make/index.tsx` has no `onCleanup` for
 * it), so a torn-down owner used to keep polling `/session/:id/receipt` and
 * writing rows nobody reads. The store owns the registry so teardown has one
 * entry point (`SubmitReceipts.dispose()`).
 */
const reconcilerKey = (sessionID: string, messageID: string) => `${sessionID}\u0000${messageID}`
const liveReconcilers = new Map<string, { cancel: () => void }>()

const indexOf = (sessionID: string, messageID: string) =>
  store.items.findIndex((item) => item.sessionID === sessionID && item.messageID === messageID)

const upsert = (sessionID: string, messageID: string, patch: Partial<PendingSubmit>) => {
  const index = indexOf(sessionID, messageID)
  if (index === -1) {
    setStore("items", (items) => [
      ...items,
      {
        sessionID,
        messageID,
        status: "submitting",
        startedAt: Date.now(),
        updatedAt: Date.now(),
        ...patch,
      },
    ])
    return
  }
  setStore("items", index, { ...patch, updatedAt: Date.now() })
}

export const SubmitReceipts = {
  start(sessionID: string, messageID: string, retry?: () => void, text?: string, hasAttachments?: boolean) {
    upsert(sessionID, messageID, {
      status: "submitting",
      retry,
      error: undefined,
      ...(text === undefined ? {} : { text }),
      ...(hasAttachments === undefined ? {} : { hasAttachments }),
    })
  },
  submitting(sessionID: string, messageID: string) {
    upsert(sessionID, messageID, { status: "submitting" })
  },
  queued(sessionID: string, messageID: string, messageId?: string) {
    upsert(sessionID, messageID, { status: "queued", ...(messageId === undefined ? {} : { messageId }) })
  },
  reconciling(sessionID: string, messageID: string) {
    upsert(sessionID, messageID, { status: "reconciling" })
  },
  unknown(sessionID: string, messageID: string, attempts?: number) {
    upsert(sessionID, messageID, { status: "unknown", ...(attempts === undefined ? {} : { attempts }) })
  },
  retry(sessionID: string, messageID: string, error: string, reason?: { key: ReceiptTextKey; params?: Record<string, string | number> }) {
    upsert(sessionID, messageID, {
      status: "retry",
      error,
      ...(reason === undefined ? {} : { reasonKey: reason.key, ...(reason.params === undefined ? {} : { reasonParams: reason.params }) }),
    })
  },
  failed(sessionID: string, messageID: string, error: string) {
    upsert(sessionID, messageID, { status: "failed", error })
  },
  needsOperator(
    sessionID: string,
    messageID: string,
    error: string,
    reason?: { key: ReceiptTextKey; params?: Record<string, string | number> },
  ) {
    upsert(sessionID, messageID, {
      status: "needs-operator",
      error,
      ...(reason === undefined ? {} : { reasonKey: reason.key, ...(reason.params === undefined ? {} : { reasonParams: reason.params }) }),
    })
  },
  clear(sessionID: string, messageID: string) {
    // A discarded receipt must not be written back by a reconciler that is
    // still polling (M12-0-5): stop the owner before dropping the row.
    const key = reconcilerKey(sessionID, messageID)
    const reconciler = liveReconcilers.get(key)
    if (reconciler !== undefined) {
      liveReconcilers.delete(key)
      reconciler.cancel()
    }
    const index = indexOf(sessionID, messageID)
    if (index !== -1) setStore("items", (items) => items.filter((_, i) => i !== index))
  },
  /** Drop terminal/queued rows for a session once the transcript shows the turn. */
  clearQueued(sessionID: string) {
    setStore("items", (items) => items.filter((item) => item.sessionID !== sessionID || item.status !== "queued"))
  },
  forSession(sessionID: string | undefined) {
    return () => (sessionID === undefined ? [] : store.items.filter((item) => item.sessionID === sessionID))
  },
  get(sessionID: string, messageID: string) {
    const index = indexOf(sessionID, messageID)
    return index === -1 ? undefined : store.items[index]
  },
  needsOperatorCount() {
    return store.items.filter((item) => item.status === "needs-operator").length
  },
  needsOperatorItems() {
    return store.items.filter((item) => item.status === "needs-operator")
  },
  reset() {
    setStore("items", [])
  },
  /** M10-D-9: stop every live reconciler and drop every row (owner teardown). */
  dispose() {
    for (const reconciler of [...liveReconcilers.values()]) reconciler.cancel()
    liveReconcilers.clear()
    setStore("items", [])
  },
  /** Reconcilers that still own timers; 0 once everything settled or was disposed. */
  liveReconcilers() {
    return liveReconcilers.size
  },
}

export type ReconcileOutcome = { status: "queued" | "unknown" | "retry" | "missing"; messageId?: string }

export async function reconcileSubmitReceipt(
  client: AgentTaskClient,
  sessionID: string,
  messageID: string,
): Promise<ReconcileOutcome> {
  const response = await client.get({
    url: `/session/${encodeURIComponent(sessionID)}/receipt`,
    query: { messageID },
  })
  return response.data as ReconcileOutcome
}

/**
 * M10-0-5: an unconfirmed receipt may not be discarded silently — dropping it
 * removes the only evidence of whether the message reached the queue.
 */
export const RECEIPT_UNCONFIRMED: readonly SubmitReceiptStatus[] = [
  "submitting",
  "reconciling",
  "unknown",
  "retry",
  "needs-operator",
]

export type ReceiptTextKey =
  | "submit.receipt.submitting"
  | "submit.receipt.queued"
  | "submit.receipt.reconciling"
  | "submit.receipt.unknown"
  | "submit.receipt.retry"
  | "submit.receipt.failed"
  | "submit.receipt.needsOperator"
  | "submit.receipt.action.retry"
  | "submit.receipt.action.close"
  | "submit.receipt.action.confirmDiscard"
  | "submit.receipt.action.cancel"
  | "submit.receipt.reason.retry"
  | "submit.receipt.reason.needsOperator"

export const receiptTextKey = {
  submitting: "submit.receipt.submitting",
  queued: "submit.receipt.queued",
  reconciling: "submit.receipt.reconciling",
  unknown: "submit.receipt.unknown",
  retry: "submit.receipt.retry",
  failed: "submit.receipt.failed",
  "needs-operator": "submit.receipt.needsOperator",
} as const satisfies Record<SubmitReceiptStatus, ReceiptTextKey>

/** zh fallbacks used when no translator is provided (i18n keys live in octoapp/i18n). */
export const receiptTextFallback: Record<ReceiptTextKey, string> = {
  "submit.receipt.submitting": "正在提交…",
  "submit.receipt.queued": "已入队，等待模型回复",
  "submit.receipt.reconciling": "正在对账提交结果…",
  "submit.receipt.unknown": "提交结果未知，正在自动对账…",
  "submit.receipt.retry": "未确认入队，可安全重试",
  "submit.receipt.failed": "提交失败",
  "submit.receipt.needsOperator": "自动对账已达上限，需人工处理",
  "submit.receipt.action.retry": "重试",
  "submit.receipt.action.close": "关闭",
  "submit.receipt.action.confirmDiscard": "确认丢弃",
  "submit.receipt.action.cancel": "取消",
  "submit.receipt.reason.retry": "服务端未找到该消息，可安全重试",
  "submit.receipt.reason.needsOperator": "已自动对账 {{attempts}} 次仍未确认，需人工处理",
}

/** Retry/needs-operator reasons kept next to the store (server still owns the truth). */
export const RECEIPT_REASONS = {
  retry: {
    text: "服务端未找到该消息，可安全重试",
    key: "submit.receipt.reason.retry" as const,
  },
  needsOperator: (attempts: number) => ({
    text: `已自动对账 ${attempts} 次仍未确认，需人工处理`,
    key: "submit.receipt.reason.needsOperator" as const,
    params: { attempts },
  }),
} as const

export const RECEIPT_POLICY = {
  /** A submission that never settles stops pretending to be in flight. */
  submitTimeoutMs: 15_000,
  /** Automatic reconciliation attempts before a human has to decide. */
  maxAttempts: 6,
  firstDelayMs: 800,
  maxDelayMs: 30_000,
} as const

const backoffDelay = (attempts: number, policy: typeof RECEIPT_POLICY) =>
  Math.min(policy.firstDelayMs * 2 ** (attempts - 1), policy.maxDelayMs)

/**
 * M10-0-5 terminal states for one receipt: either the enqueue is confirmed,
 * the server proved a retry is safe, or automatic reconciliation gave up.
 * A `queued` receipt is terminal unless the caller explicitly asks to confirm
 * it against the server (the historical post-submit confirmation).
 */
const settled = (status: SubmitReceiptStatus | undefined, allowQueued: boolean) =>
  status === undefined ||
  status === "retry" ||
  status === "needs-operator" ||
  (status === "queued" && !allowQueued)

/**
 * Drives one receipt to a terminal state: a `submitting` timeout turns into
 * `unknown`, and `unknown` keeps reconciling with exponential backoff until
 * the attempt cap, after which it becomes `needs-operator`.
 */
export function createReceiptReconciler(input: {
  sessionID: string
  messageID: string
  fetch: () => Promise<ReconcileOutcome>
  /** Called once the server confirms the enqueue (e.g. to auto-clear the row). */
  onQueued?: (messageId?: string) => void
  policy?: Partial<typeof RECEIPT_POLICY>
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
}) {
  const policy = { ...RECEIPT_POLICY, ...input.policy }
  const timers = input.timers ?? {
    set: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }
  let attempts = 0
  let running = false
  let stopped = false
  let loopHandle: unknown
  let timeoutHandle: unknown
  const handle = { cancel: () => {} }
  const key = reconcilerKey(input.sessionID, input.messageID)
  const release = () => {
    // A newer reconciler for the same receipt may have replaced this one.
    if (liveReconcilers.get(key) === handle) liveReconcilers.delete(key)
  }

  const current = () => SubmitReceipts.get(input.sessionID, input.messageID)
  const clearLoop = () => {
    if (loopHandle === undefined) return
    timers.clear(loopHandle)
    loopHandle = undefined
  }

  const attempt = async (allowQueued = false) => {
    loopHandle = undefined
    if (stopped || running || settled(current()?.status, allowQueued)) return
    running = true
    SubmitReceipts.reconciling(input.sessionID, input.messageID)
    const outcome = await input.fetch().then(
      (value) => value,
      () => ({ status: "unknown" as const }),
    )
    running = false
    // A receipt dismissed while the request was in flight must not come back.
    if (stopped || !current()) {
      release()
      return
    }
    if (outcome.status === "queued") {
      SubmitReceipts.queued(input.sessionID, input.messageID, outcome.messageId)
      input.onQueued?.(outcome.messageId)
      release()
      return
    }
    if (outcome.status === "retry") {
      SubmitReceipts.retry(input.sessionID, input.messageID, RECEIPT_REASONS.retry.text, {
        key: RECEIPT_REASONS.retry.key,
      })
      release()
      return
    }
    attempts += 1
    if (attempts >= policy.maxAttempts) {
      const reason = RECEIPT_REASONS.needsOperator(attempts)
      SubmitReceipts.needsOperator(input.sessionID, input.messageID, reason.text, { key: reason.key, params: reason.params })
      release()
      return
    }
    SubmitReceipts.unknown(input.sessionID, input.messageID, attempts)
    loopHandle = timers.set(() => void attempt(), backoffDelay(attempts, policy))
  }

  const cancel = () => {
    stopped = true
    clearLoop()
    if (timeoutHandle !== undefined) {
      timers.clear(timeoutHandle)
      timeoutHandle = undefined
    }
    release()
  }
  handle.cancel = cancel
  liveReconcilers.set(key, handle)

  return {
    attempts: () => attempts,
    /** Enter (or resume) the backoff loop; the first attempt waits `firstDelayMs`. */
    start() {
      if (stopped || running || loopHandle !== undefined || settled(current()?.status, false)) return
      loopHandle = timers.set(() => void attempt(), policy.firstDelayMs)
    },
    /**
     * Confirm an already-`queued` receipt against the server once; if the
     * server disagrees the row falls back into the backoff loop.
     */
    confirm() {
      if (stopped || running || loopHandle !== undefined || current()?.status !== "queued") return
      // `allowQueued`: a queued row is settled for the backoff loop, but this one
      // confirmation must still reach the server — otherwise a receipt the server
      // never accepted would stay `queued` forever and never be cleared.
      loopHandle = timers.set(() => void attempt(true), policy.firstDelayMs)
    },
    /** A submission that never settles becomes `unknown` and reconciles at once. */
    armSubmitTimeout() {
      if (stopped) return
      if (timeoutHandle !== undefined) timers.clear(timeoutHandle)
      timeoutHandle = timers.set(() => {
        timeoutHandle = undefined
        if (stopped || current()?.status !== "submitting") return
        SubmitReceipts.unknown(input.sessionID, input.messageID)
        void attempt()
      }, policy.submitTimeoutMs)
    },
    cancel,
  }
}
