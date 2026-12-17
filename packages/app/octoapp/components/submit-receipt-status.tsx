import { For, Show, createMemo } from "solid-js"
import { SubmitReceipts, receiptStatusText, type PendingSubmit } from "@/context/submit-receipt"

const color: Record<PendingSubmit["status"], string> = {
  submitting: "var(--octo-brand, #0a59f7)",
  queued: "var(--octo-success, #1a9c5b)",
  reconciling: "var(--octo-brand, #0a59f7)",
  unknown: "var(--octo-warning, #b26a00)",
  retry: "var(--octo-danger, #d93025)",
  failed: "var(--octo-danger, #d93025)",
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
                "border-radius": "var(--octo-radius-md, 8px)",
                border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
                background: "var(--octo-surface-page, #fff)",
                "font-size": "12px",
                color: "var(--octo-text-primary, #191919)",
              }}
            >
              <span style={{ width: "6px", height: "6px", "border-radius": "50%", background: color[item.status] }} />
              <span>{receiptStatusText[item.status]}</span>
              <Show when={item.error && item.status !== "submitting"}>
                <span
                  style={{
                    color: "var(--octo-text-secondary, #777)",
                    overflow: "hidden",
                    "text-overflow": "ellipsis",
                    "white-space": "nowrap",
                  }}
                >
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
                    "border-radius": "var(--octo-radius-md, 6px)",
                    border: "1px solid var(--octo-border-default, rgba(0,0,0,0.12))",
                    background: "var(--octo-surface-page, #fff)",
                    color: "var(--octo-text-primary, #191919)",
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
                style={{
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  color: "var(--octo-text-tertiary, #999)",
                }}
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
