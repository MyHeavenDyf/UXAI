import { createStore } from "solid-js/store"
import type { AgentTaskClient } from "@/utils/agent-task-client"

/**
 * Product-visible state of one prompt submission.
 *
 * `submitting` → request in flight; `queued` → the server accepted it;
 * `reconciling`/`unknown`/`retry` → the client could not confirm the enqueue
 * and is reconciling against the durable receipt; `failed` → the enqueue
 * request failed and may be retried with the same idempotency key.
 */
export type SubmitReceiptStatus = "submitting" | "queued" | "reconciling" | "unknown" | "retry" | "failed"

export type PendingSubmit = {
  sessionID: string
  messageID: string
  status: SubmitReceiptStatus
  messageId?: string
  error?: string
  startedAt: number
  updatedAt: number
  /** Re-submits the same idempotency key (never creates a second turn). */
  retry?: () => void
}

const [store, setStore] = createStore({ items: [] as PendingSubmit[] })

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
  start(sessionID: string, messageID: string, retry?: () => void) {
    upsert(sessionID, messageID, { status: "submitting", retry, error: undefined })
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
  unknown(sessionID: string, messageID: string) {
    upsert(sessionID, messageID, { status: "unknown" })
  },
  retry(sessionID: string, messageID: string, error: string) {
    upsert(sessionID, messageID, { status: "retry", error })
  },
  failed(sessionID: string, messageID: string, error: string) {
    upsert(sessionID, messageID, { status: "failed", error })
  },
  clear(sessionID: string, messageID: string) {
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
  reset() {
    setStore("items", [])
  },
}

export async function reconcileSubmitReceipt(
  client: AgentTaskClient,
  sessionID: string,
  messageID: string,
): Promise<{ status: "queued" | "unknown" | "retry" | "missing"; messageId?: string }> {
  const response = await client.get({
    url: `/session/${encodeURIComponent(sessionID)}/receipt`,
    query: { messageID },
  })
  return response.data as { status: "queued" | "unknown" | "retry" | "missing"; messageId?: string }
}

export const receiptStatusText: Record<SubmitReceiptStatus, string> = {
  submitting: "正在提交…",
  queued: "已入队，等待模型回复",
  reconciling: "正在对账提交结果…",
  unknown: "提交结果未知，稍后会自动对账",
  retry: "未确认入队，可安全重试",
  failed: "提交失败",
}
