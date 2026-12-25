import { For, Show, createMemo, createSignal } from "solid-js"
import {
  RECEIPT_UNCONFIRMED,
  SubmitReceipts,
  receiptTextFallback,
  receiptTextKey,
  type PendingSubmit,
  type ReceiptTextKey,
} from "@/context/submit-receipt"

const color: Record<PendingSubmit["status"], string> = {
  submitting: "var(--octo-brand, #0a59f7)",
  queued: "var(--octo-success, #1a9c5b)",
  reconciling: "var(--octo-brand, #0a59f7)",
  unknown: "var(--octo-warning, #b26a00)",
  retry: "var(--octo-danger, #d93025)",
  failed: "var(--octo-danger, #d93025)",
  "needs-operator": "var(--octo-danger, #d93025)",
}

/**
 * M10-D-4: below 400px the row must wrap instead of pushing its actions out of
 * the viewport. CSS only — no resize listener.
 */
const NARROW_STYLE = `
@media (max-width: 400px) {
  [data-submit-receipt] { flex-wrap: wrap; row-gap: 4px; }
  [data-submit-receipt] span { min-width: 0; overflow-wrap: anywhere; }
  [data-submit-receipt] button { min-width: 0; }
}
`

/** Same `{{ name }}` template contract as `@solid-primitives/i18n`. */
const resolve = (template: string, params?: Record<string, string | number>) => {
  if (!params) return template
  return Object.entries(params).reduce(
    (text, [key, value]) => text.replace(new RegExp(`{{\\s*${key}\\s*}}`, "g"), String(value)),
    template,
  )
}

/**
 * Pending submission receipts for the active session. A failed or unconfirmed
 * enqueue stays visible with a safe retry (same idempotency key), so a user can
 * tell "did my message get through?" without guessing from the transcript.
 *
 * M10-0-5: an unconfirmed receipt (submitting / reconciling / unknown / retry /
 * needs-operator) cannot be dismissed in one click — discarding it would remove
 * the only evidence of whether the message was enqueued, so it takes a second,
 * explicit confirmation.
 */
export function SubmitReceiptStatus(props: {
  sessionID?: string
  t?: (key: ReceiptTextKey, params?: Record<string, string | number>) => string
  /** Native sessions show accepted/pending submissions in the queue dock instead. */
  hideAccepted?: boolean
}) {
  const items = SubmitReceipts.forSession(props.sessionID)
  const rows = createMemo(() => {
    const current = items()
    if (!props.hideAccepted) return current
    return current.filter((item) => item.status !== "submitting" && item.status !== "queued")
  })
  const [confirming, setConfirming] = createSignal<string | undefined>(undefined)
  const text = (key: ReceiptTextKey, params?: Record<string, string | number>) =>
    props.t?.(key, params) ?? resolve(receiptTextFallback[key], params)
  const dismiss = (item: PendingSubmit) => {
    setConfirming(undefined)
    SubmitReceipts.clear(item.sessionID, item.messageID)
  }
  return (
    <Show when={rows().length > 0}>
      <div style={{ display: "flex", "flex-direction": "column", gap: "4px", margin: "0 12px" }}>
        <style>{NARROW_STYLE}</style>
        <For each={rows()}>
          {(item) => (
            <div
              data-submit-receipt={item.status}
              // M10-D-2: a status change the user did not make must be announced.
              role="status"
              aria-live="polite"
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
              <span aria-hidden="true" style={{ width: "6px", height: "6px", "border-radius": "50%", background: color[item.status] }} />
              <span>{text(receiptTextKey[item.status])}</span>
              <Show when={(item.reasonKey !== undefined || item.error) && item.status !== "submitting"}>
                <span
                  style={{
                    color: "var(--octo-text-secondary, #777)",
                    overflow: "hidden",
                    "text-overflow": "ellipsis",
                    "white-space": "nowrap",
                  }}
                >
                  {item.reasonKey === undefined ? item.error : text(item.reasonKey, item.reasonParams)}
                </span>
              </Show>
              <div style={{ flex: 1 }} />
              <Show
                when={
                  (item.status === "retry" || item.status === "failed" || item.status === "needs-operator") && item.retry
                }
              >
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
                  {text("submit.receipt.action.retry")}
                </button>
              </Show>
              <Show
                when={RECEIPT_UNCONFIRMED.includes(item.status)}
                fallback={
                  <button
                    type="button"
                    aria-label={text("submit.receipt.action.close")}
                    style={{
                      border: "none",
                      background: "transparent",
                      cursor: "pointer",
                      color: "var(--octo-text-tertiary, #999)",
                    }}
                    onClick={() => dismiss(item)}
                  >
                    ×
                  </button>
                }
              >
                <Show
                  when={confirming() === item.messageID}
                  fallback={
                    <button
                      type="button"
                      aria-label={text("submit.receipt.action.close")}
                      style={{
                        border: "none",
                        background: "transparent",
                        cursor: "pointer",
                        color: "var(--octo-text-tertiary, #999)",
                      }}
                      onClick={() => setConfirming(item.messageID)}
                    >
                      ×
                    </button>
                  }
                >
                  <button
                    type="button"
                    data-submit-receipt-confirm
                    style={{
                      padding: "2px 8px",
                      "border-radius": "var(--octo-radius-md, 6px)",
                      border: "1px solid var(--octo-border-default, rgba(0,0,0,0.12))",
                      background: "var(--octo-surface-page, #fff)",
                      color: "var(--octo-text-primary, #191919)",
                      cursor: "pointer",
                    }}
                    onClick={() => dismiss(item)}
                  >
                    {text("submit.receipt.action.confirmDiscard")}
                  </button>
                  <button
                    type="button"
                    data-submit-receipt-cancel
                    style={{
                      padding: "2px 8px",
                      "border-radius": "var(--octo-radius-md, 6px)",
                      border: "1px solid var(--octo-border-default, rgba(0,0,0,0.12))",
                      background: "var(--octo-surface-page, #fff)",
                      color: "var(--octo-text-primary, #191919)",
                      cursor: "pointer",
                    }}
                    onClick={() => setConfirming(undefined)}
                  >
                    {text("submit.receipt.action.cancel")}
                  </button>
                </Show>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}
