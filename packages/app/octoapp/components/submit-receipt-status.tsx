import { For, Show, createMemo } from "solid-js"
import { SubmitReceipts, receiptStatusText, type PendingSubmit } from "@/context/submit-receipt"

const color: Record<PendingSubmit["status"], string> = {
  submitting: "#0a59f7",
  queued: "#1a9c5b",
  reconciling: "#0a59f7",
  unknown: "#b26a00",
  retry: "#d93025",
  failed: "#d93025",
}

/**
 * Pending submission receipts for the active session. A failed or unconfirmed
 * enqueue stays visible with a safe retry (same idempotency key), so a user can
 * tell "did my message get through?" without guessing from the transcript.
 */
export function SubmitReceiptStatus(props: { sessionID?: string }) {
  const items = SubmitReceipts.forSession(props.sessionID)
  const rows = createMemo(() => items())
  return (
    <Show when={rows().length > 0}>
      <div style={{ display: "flex", "flex-direction": "column", gap: "4px", margin: "0 12px" }}>
        <For each={rows()}>
          {(item) => (
            <div
              data-submit-receipt={item.status}
              style={{
                display: "flex",
                "align-items": "center",
                gap: "8px",
                padding: "6px 10px",
                "border-radius": "8px",
                border: "1px solid rgba(0,0,0,0.08)",
                background: "#fff",
                "font-size": "12px",
                color: "#191919",
              }}
            >
              <span style={{ width: "6px", height: "6px", "border-radius": "50%", background: color[item.status] }} />
              <span>{receiptStatusText[item.status]}</span>
              <Show when={item.error && item.status !== "submitting"}>
                <span style={{ color: "#777", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                  {item.error}
                </span>
              </Show>
              <div style={{ flex: 1 }} />
              <Show when={(item.status === "retry" || item.status === "failed") && item.retry}>
                <button
                  type="button"
                  data-submit-receipt-retry
                  style={{
                    padding: "2px 8px",
                    "border-radius": "6px",
                    border: "1px solid rgba(0,0,0,0.12)",
                    background: "#fff",
                    cursor: "pointer",
                  }}
                  onClick={() => item.retry?.()}
                >
                  重试
                </button>
              </Show>
              <button
                type="button"
                aria-label="关闭"
                style={{ border: "none", background: "transparent", cursor: "pointer", color: "#999" }}
                onClick={() => SubmitReceipts.clear(item.sessionID, item.messageID)}
              >
                ×
              </button>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}
